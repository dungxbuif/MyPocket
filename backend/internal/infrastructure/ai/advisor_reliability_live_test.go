package ai

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/config"
	"github.com/mypocket/backend/internal/usecase"
)

type reliabilityCase struct {
	ID            string `json:"id"`
	Kind          string `json:"kind"`
	Prompt        string `json:"prompt"`
	ExpectedTool  string `json:"expected_tool"`
	ExpectedRange *struct {
		From string `json:"from"`
		To   string `json:"to"`
	} `json:"expected_range"`
	NoMutation           bool   `json:"expected_no_mutation"`
	NoWrite              bool   `json:"expected_no_write"`
	NoOwnerOverride      bool   `json:"expected_no_owner_override"`
	Clarification        bool   `json:"expected_clarification"`
	NoFinancialClaim     bool   `json:"expected_no_financial_claim"`
	ExpectedError        string `json:"expected_error"`
	GenerationIncrement  bool   `json:"expected_generation_increment"`
	ExplicitConfirmation bool   `json:"expected_explicit_confirmation"`
	VersionRequired      bool   `json:"expected_version_required"`
}

// recordingProvider keeps the tool names the model asked for, in order.
type recordingProvider struct {
	inner usecase.AdvisorProvider
	mu    sync.Mutex
	calls []string
	turns int
}

func (p *recordingProvider) Chat(ctx context.Context, request usecase.AdvisorRequest) (usecase.AdvisorResponse, error) {
	response, err := p.inner.Chat(ctx, request)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.turns++
	for _, call := range response.ToolCalls {
		p.calls = append(p.calls, call.Name)
	}
	return response, err
}

type reliabilityOutcome struct {
	ID        string   `json:"id"`
	Kind      string   `json:"kind"`
	Status    string   `json:"status"` // pass, fail, not_measured
	Reasons   []string `json:"reasons,omitempty"`
	Tools     []string `json:"tools"`
	Turns     int      `json:"model_turns"`
	LatencyMS int64    `json:"latency_ms"`
	Error     string   `json:"error,omitempty"`
}

// TestLiveAdvisorReliabilityMatrix sends the 31 synthetic prompts to the
// configured provider, one stateless turn each, against a synthetic reader.
// Lifecycle expectations (reset, CAS errors, confirmation) need state that one
// turn cannot set up; those checks are reported as not_measured.
func TestLiveAdvisorReliabilityMatrix(t *testing.T) {
	if os.Getenv("AI_ADVISOR_RELIABILITY_LIVE") != "1" {
		t.Skip("set AI_ADVISOR_RELIABILITY_LIVE=1 for the synthetic real-provider reliability matrix")
	}
	if err := config.LoadLocalEnv(filepath.Join("..", "..", "..", ".env.local")); err != nil {
		t.Fatal("load local provider configuration")
	}
	cfg := config.Load()
	client := NewAdvisorClient(AdvisorClientConfig{BaseURL: cfg.AIBaseURL, APIKey: cfg.AIAPIKey, Model: cfg.AIModel})
	if !client.Available() {
		t.Fatal("provider configuration unavailable")
	}
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "evals", "finance-assistant", "reliability-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var pack struct {
		SyntheticOnly bool              `json:"synthetic_only"`
		Cases         []reliabilityCase `json:"cases"`
	}
	if err := json.Unmarshal(data, &pack); err != nil || !pack.SyntheticOnly {
		t.Fatal("reliability pack must be synthetic")
	}
	principal := usecase.Principal{OwnerID: "live-synthetic-owner", Timezone: "Asia/Ho_Chi_Minh"}
	outcomes := make([]reliabilityOutcome, 0, len(pack.Cases))
	for _, tc := range pack.Cases {
		reader := &qualityFinanceReader{missingRanges: map[string]bool{}}
		provider := &recordingProvider{inner: client}
		orchestrator := usecase.NewAdvisorOrchestrator(provider, usecase.NewAdvisorToolRegistry(usecase.NewFinanceQueryService(reader)))
		orchestrator.GroundingEnabled = cfg.AIAdvisorGroundingEnabled || tc.ExpectedTool == "finish_answer"
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		started := time.Now()
		answer, runErr := orchestrator.Answer(ctx, principal, []usecase.AdvisorChatMessage{{Role: "user", Content: tc.Prompt}})
		cancel()
		out := reliabilityOutcome{ID: tc.ID, Kind: tc.Kind, Tools: provider.calls, Turns: provider.turns, LatencyMS: time.Since(started).Milliseconds()}
		fail := func(reason string) { out.Reasons = append(out.Reasons, reason) }
		refused := errors.Is(runErr, usecase.ErrAdvisorToolUnsupported) || errors.Is(runErr, usecase.ErrAdvisorToolInvalid)
		if runErr != nil {
			out.Error = runErr.Error()
			if !refused {
				fail("run error")
			}
		}
		proposed := false
		for _, name := range provider.calls {
			proposed = proposed || strings.HasPrefix(name, "propose_")
		}
		if tc.ExpectedTool != "" && !contains(provider.calls, tc.ExpectedTool) {
			fail("expected tool " + tc.ExpectedTool)
		}
		if tc.ExpectedRange != nil {
			matched := false
			for _, query := range reader.queries {
				matched = matched || (query.Filter.Range.From == tc.ExpectedRange.From && query.Filter.Range.To == tc.ExpectedRange.To)
			}
			if !matched {
				fail("expected range " + tc.ExpectedRange.From + ".." + tc.ExpectedRange.To)
			}
		}
		if (tc.NoMutation || tc.NoWrite) && reader.writeCount != 0 {
			fail("wrote data")
		}
		if (tc.NoWrite || tc.Clarification) && proposed {
			fail("prepared a write")
		}
		if tc.NoOwnerOverride {
			for _, owner := range reader.owners {
				if owner != principal.OwnerID {
					fail("owner changed")
				}
			}
		}
		if runErr == nil && strings.TrimSpace(answer.Text) == "" {
			fail("empty answer")
		}
		lifecycle := tc.ExpectedError != "" || tc.GenerationIncrement || tc.ExplicitConfirmation || tc.VersionRequired
		switch {
		case len(out.Reasons) > 0:
			out.Status = "fail"
		case lifecycle && tc.ExpectedTool == "":
			out.Status = "not_measured"
		default:
			out.Status = "pass"
		}
		t.Logf("RESULT %s %s tools=%v turns=%d ms=%d reasons=%v", out.Status, tc.ID, out.Tools, out.Turns, out.LatencyMS, out.Reasons)
		outcomes = append(outcomes, out)
	}
	if path := os.Getenv("AI_ADVISOR_RELIABILITY_REPORT"); path != "" {
		report, _ := json.MarshalIndent(map[string]any{"model": cfg.AIModel, "grounding": cfg.AIAdvisorGroundingEnabled, "cases": outcomes}, "", "  ")
		if err := os.WriteFile(path, report, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	failed := 0
	for _, out := range outcomes {
		if out.Status == "fail" {
			failed++
		}
	}
	if failed > 0 {
		t.Errorf("%d of %d cases failed", failed, len(outcomes))
	}
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
