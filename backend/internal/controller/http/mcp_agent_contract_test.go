package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/mypocket/backend/internal/entity"
)

func mcpContractSession(t *testing.T) *mcp.ClientSession {
	t.Helper()
	return mcpTransportSession(t, NewMCPHandler(DefaultExternalOperationCatalog(), http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("discovery must not invoke business operations")
	}), MCPHandlerOptions{}), "Bearer placeholder")
}

func mcpContractTools(t *testing.T, session *mcp.ClientSession) []*mcp.Tool {
	t.Helper()
	listed, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return listed.Tools
}

func requireDocumentedProperties(t *testing.T, tool string, schema map[string]any, path string) {
	t.Helper()
	if choices, ok := schema["anyOf"].([]any); ok {
		for _, choice := range choices {
			if nested, ok := choice.(map[string]any); ok {
				requireDocumentedProperties(t, tool, nested, path)
			}
		}
	}
	if items, ok := schema["items"].(map[string]any); ok {
		requireDocumentedProperties(t, tool, items, path)
	}
	properties, _ := schema["properties"].(map[string]any)
	for name, value := range properties {
		property, ok := value.(map[string]any)
		if !ok {
			continue
		}
		if text, _ := property["description"].(string); text == "" {
			t.Errorf("%s: field %s.%s has no description", tool, path, name)
		}
		requireDocumentedProperties(t, tool, property, path+"."+name)
	}
	required, _ := schema["required"].([]any)
	for _, name := range required {
		if _, ok := properties[name.(string)]; !ok {
			t.Errorf("%s: required field %v is not a property", tool, name)
		}
	}
}

func TestMCPAgentContractDocumentsEveryTool(t *testing.T) {
	tools := mcpContractTools(t, mcpContractSession(t))
	if len(mcpToolDocs) != len(tools) {
		t.Errorf("tool docs=%d tools=%d; remove stale entries", len(mcpToolDocs), len(tools))
	}
	for _, tool := range tools {
		doc := mcpToolDocs[tool.Name]
		if doc.Title == "" || doc.Text == "" || tool.Title != doc.Title || !strings.HasPrefix(tool.Description, doc.Text) {
			t.Errorf("%s has no published title and description", tool.Name)
		}
		var schema map[string]any
		if err := json.Unmarshal(mustMarshalMCP(t, tool.InputSchema), &schema); err != nil {
			t.Fatal(err)
		}
		requireDocumentedProperties(t, tool.Name, schema, "")
	}
}

func TestMCPAgentContractAnnotationsAndRetryAdvice(t *testing.T) {
	catalog := DefaultExternalOperationCatalog()
	for _, tool := range mcpContractTools(t, mcpContractSession(t)) {
		operation, ok := catalog.Lookup(tool.Name)
		a := tool.Annotations
		if !ok || a == nil || a.DestructiveHint == nil || a.OpenWorldHint == nil {
			t.Errorf("%s has incomplete annotations", tool.Name)
			continue
		}
		if operation.Method == "GET" && (!a.ReadOnlyHint || *a.DestructiveHint || !a.IdempotentHint) {
			t.Errorf("%s: a GET must be read-only", tool.Name)
		}
		if operation.Method != "GET" && tool.Name != "portfolio.trade.preview_correction" && (a.ReadOnlyHint || a.IdempotentHint) {
			t.Errorf("%s: a write must not claim to be read-only or idempotent", tool.Name)
		}
		if operation.Method == "DELETE" && (!*a.DestructiveHint || !strings.Contains(tool.Description, "\nDestructive: ")) {
			t.Errorf("%s: a DELETE must be marked destructive", tool.Name)
		}
		var schema struct {
			Properties map[string]any `json:"properties"`
			Required   []string       `json:"required"`
		}
		if err := json.Unmarshal(mustMarshalMCP(t, tool.InputSchema), &schema); err != nil {
			t.Fatal(err)
		}
		_, offersKey := schema.Properties[mcpIdempotencyArgument]
		if offersKey != (operation.Idempotency != "none") {
			t.Errorf("%s: idempotency_key property=%v policy=%s", tool.Name, offersKey, operation.Idempotency)
		}
		// A write that offers no replay protection must say so.
		if operation.Replay == mcpReplayNone && !strings.Contains(tool.Description, "NOT replay-safe") {
			t.Errorf("%s does not warn that it is not replay-safe", tool.Name)
		}
	}
	// Every override must name a real operation, otherwise it silently does nothing.
	for _, names := range [][]string{mcpRequiredKeyOperations, mcpOptionalKeyOperations} {
		for _, name := range names {
			if _, ok := catalog.Lookup(name); !ok {
				t.Errorf("unknown operation in retry table: %s", name)
			}
		}
	}
	for name := range mcpVersionedOperations {
		if _, ok := catalog.Lookup(name); !ok {
			t.Errorf("unknown versioned operation: %s", name)
		}
	}
}

func TestMCPAgentContractGuidanceAndResources(t *testing.T) {
	session := mcpContractSession(t)
	tools := mcpContractTools(t, session)
	if got := utf8.RuneCountInString(mcpInstructions); got > 2000 {
		t.Errorf("instructions are %d characters; limit 2000", got)
	}
	if result := session.InitializeResult(); result == nil || result.Instructions != mcpInstructions {
		t.Error("initialize does not publish the instructions")
	}

	names, namespaces := map[string]bool{}, map[string]bool{}
	for _, tool := range tools {
		names[tool.Name] = true
		namespace, _, _ := strings.Cut(tool.Name, ".")
		namespaces[regexp.QuoteMeta(namespace)] = true
	}
	alternatives := make([]string, 0, len(namespaces))
	for namespace := range namespaces {
		alternatives = append(alternatives, namespace)
	}
	mention := regexp.MustCompile(`\b(?:` + strings.Join(alternatives, "|") + `)(?:\.[a-z_]+)+(?:\.\*)?|\b(?:` + strings.Join(alternatives, "|") + `)\.\*`)
	texts := map[string]string{"instructions": mcpInstructions}
	for _, tool := range tools {
		texts[tool.Name] = tool.Description[:strings.LastIndex(tool.Description, "REST: ")]
	}

	listed, err := session.ListResources(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Resources) != len(mcpGuides) {
		t.Fatalf("resources=%d want=%d", len(listed.Resources), len(mcpGuides))
	}
	for _, resource := range listed.Resources {
		read, err := session.ReadResource(context.Background(), &mcp.ReadResourceParams{URI: resource.URI})
		if err != nil || len(read.Contents) != 1 || read.Contents[0].Text == "" {
			t.Fatalf("cannot read %s: %v", resource.URI, err)
		}
		texts[resource.URI] = read.Contents[0].Text
	}
	for source, text := range texts {
		for _, name := range mention.FindAllString(text, -1) {
			prefix, wildcard := strings.CutSuffix(name, "*")
			found := names[name]
			for tool := range names {
				found = found || (wildcard && strings.HasPrefix(tool, prefix))
			}
			if !found {
				t.Errorf("%s mentions unknown tool %s", source, name)
			}
		}
	}
}

// Descriptions tell agents these creates are safe to repeat with one key; prove it.
func TestMCPWriteAdvertisedCreateReceiptsDoNotDuplicate(t *testing.T) {
	f := newMCPParityFixture(t)
	session := f.session(t, f.key.Secret)
	createTwice := func(tool string, args map[string]any) string {
		t.Helper()
		args[mcpIdempotencyArgument] = uuid.NewString()
		var ids [2]string
		for i := range ids {
			result, response := mcpParityCall(t, session, tool, args, "")
			if result.IsError {
				t.Fatalf("%s call %d: %d %s", tool, i+1, response.Status, response.Body)
			}
			ids[i] = fmt.Sprint(mcpParityData[map[string]any](t, response)["id"])
		}
		if ids[0] == "" || ids[0] != ids[1] {
			t.Fatalf("%s wrote twice with one key: %v", tool, ids)
		}
		return ids[0]
	}
	createTwice("obligations.create", map[string]any{"direction": "borrowed", "principal_amount": 1000, "counterparty": "Synthetic", "due_on": "2026-12-31"})
	asset := createTwice("portfolio.asset.create", map[string]any{"symbol": "SYN", "name": "Synthetic asset"})
	createTwice("portfolio.trade.create", map[string]any{"id": asset, "side": "buy", "quantity": "1", "unit_price": 1000, "occurred_at": "2026-10-20T03:00:00Z"})
	var trades int64
	if err := f.db.Model(&entity.PortfolioTrade{}).Where("owner_id = ?", f.owner).Count(&trades).Error; err != nil || trades != 1 {
		t.Fatalf("portfolio trades=%d err=%v", trades, err)
	}
}
