package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
	"github.com/mypocket/backend/internal/usecase"
)

const advisorRoute = "/api/v1/ai/advisor"

type AdvisorHandler struct {
	Service      *usecase.AdvisorService
	Entry        *usecase.AdvisorEntryService
	Users        repository.UserRepository
	Finance      *usecase.FinanceQueryService
	Wallets      repository.WalletRepository
	Jars         repository.JarRepository
	Budgets      repository.BudgetRepository
	Categories   repository.CategoryRepository
	Transactions repository.TransactionRepository
	Reports      *usecase.ReportAnalysisService
}

type advisorMessageInput struct {
	ClientRequestID string                         `json:"client_request_id"`
	Text            string                         `json:"text"`
	ReportContext   *usecase.ReportFollowUpRequest `json:"report_context,omitempty"`
	JarContext      *advisorJarContextInput        `json:"jar_context,omitempty"`
}

type advisorSubmitResponse struct {
	RunID          string `json:"run_id"`
	ConversationID string `json:"conversation_id"`
	Text           string `json:"text"`
	Status         string `json:"status"`
}

type advisorAsyncSubmitResponse struct {
	RunID          string `json:"run_id"`
	ConversationID string `json:"conversation_id"`
	Status         string `json:"status"`
}

// advisorRunEnvelope documents the public, credential-free run view returned
// by both lookup routes. The handler intentionally builds a map so lifecycle
// fields remain additive, while this DTO keeps generated agent docs typed.
// Python assistant deployments may populate run_id, last_event_seq and
// updated_at; Go deployments may populate owner/delegation-safe lifecycle
// fields such as deadline_at and retry_after_ms.
type advisorRunEnvelope struct {
	Data advisorRunView `json:"data"`
}

type advisorRunView struct {
	ID              string     `json:"id"`
	RunID           string     `json:"run_id,omitempty"`
	OwnerID         string     `json:"owner_id"`
	ConversationID  string     `json:"conversation_id"`
	Generation      int64      `json:"generation"`
	ClientRequestID string     `json:"client_request_id"`
	Status          string     `json:"status"`
	LastEventSeq    int        `json:"last_event_seq,omitempty"`
	ErrorCode       string     `json:"error_code,omitempty"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       *time.Time `json:"updated_at,omitempty"`
	FinishedAt      *time.Time `json:"finished_at,omitempty"`
	ServerTime      time.Time  `json:"server_time"`
	DeadlineAt      *time.Time `json:"deadline_at,omitempty"`
	RetryAfterMS    int        `json:"retry_after_ms,omitempty"`
}

type advisorConfirmActionInput struct {
	ConversationID string `json:"conversation_id"`
	Generation     int64  `json:"generation"`
}

type advisorReplaceActionInput struct {
	ConversationID string         `json:"conversation_id"`
	Generation     int64          `json:"generation"`
	Revision       int64          `json:"revision"`
	Patch          map[string]any `json:"patch"`
}

type advisorEntryDecisionInput struct {
	TaskID          string `json:"task_id"`
	BatchID         string `json:"batch_id"`
	BatchVersion    int64  `json:"batch_version"`
	ItemID          string `json:"item_id"`
	ItemVersion     int    `json:"item_version"`
	Decision        string `json:"decision"`
	ClientRequestID string `json:"client_request_id"`
}

func (r *Router) RegisterAdvisorRoutes(h *AdvisorHandler) {
	g := r.Engine.Group(advisorRoute)
	g.Use(r.AuthMiddleware.RequireAdvisorAuth)
	g.GET("/capabilities", h.Capabilities)
	g.GET("/overview", h.Overview)
	g.GET("/conversation/messages", h.Messages)
	g.POST("/conversation/reset", h.ResetConversation)
	g.POST("/messages", h.MessagesPost)
	g.POST("/messages/async", h.MessagesPostAsync)
	g.POST("/actions/:action_id/confirm", h.ConfirmAction)
	g.PATCH("/actions/:action_id/replace", h.ReplaceAction)
	g.POST("/entries", h.EntryPost)
	g.GET("/entries/:id", h.EntryGet)
	g.POST("/entries/:id/cancel", h.EntryCancel)
	g.POST("/entries/:id/decisions", h.EntryDecision)
	g.GET("/runs/by-request/*client_request_id", h.RunByRequest)
	g.GET("/runs/:id", h.Run)
	g.GET("/runs/:id/events", h.RunEvents)
	g.POST("/runs/:id/cancel", h.Cancel)
	g.GET("/fact-bundles/:id/transactions", h.FactBundleTransactions)
}

// ConfirmAction godoc
// @Summary Confirm a persisted Finance Assistant action
// @Tags AI Advisor
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param action_id path string true "Persisted action identity"
// @Param action body advisorConfirmActionInput true "Conversation binding"
// @Success 201 {object} map[string]any
// @Success 200 {object} map[string]any
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Failure 503 {object} Problem
// @Router /api/v1/ai/advisor/actions/{action_id}/confirm [post]
func (h *AdvisorHandler) ConfirmAction(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor action unavailable"))
		return
	}
	actionID := strings.TrimSpace(c.Param("action_id"))
	if !validAdvisorActionID(actionID) {
		advisorBadRequest(c)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8*1024)
	var input advisorConfirmActionInput
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || strings.TrimSpace(input.ConversationID) == "" || input.Generation <= 0 || len(input.ConversationID) > 128 {
		advisorBadRequest(c)
		return
	}
	var view map[string]any
	var found, stale bool
	var beforeSeq int64
	for {
		messages, err := h.Service.Store.ListMessages(c.Request.Context(), owner, input.ConversationID, beforeSeq, 50)
		if err != nil {
			advisorFailure(c, err)
			return
		}
		view, found, stale = findPreparedProposal(messages, actionID, input.ConversationID, input.Generation)
		if found || stale || len(messages) < 50 {
			break
		}
		// Confirmation cards remain actionable when history is paged. Move
		// backwards without retaining pages or expanding the model context.
		oldest := messages[0].Seq
		for _, message := range messages[1:] {
			if message.Seq < oldest {
				oldest = message.Seq
			}
		}
		if oldest <= 0 || beforeSeq > 0 && oldest >= beforeSeq {
			break
		}
		beforeSeq = oldest
	}
	if stale {
		Fail(c, http.StatusConflict, Problem{Code: "advisor_action_stale", Title: problemTitleBadRequest, Detail: "Đề xuất trợ lý đã hết hạn hoặc thuộc thế hệ hội thoại khác."})
		return
	}
	if !found {
		Fail(c, http.StatusNotFound, Problem{Code: "advisor_action_not_found", Title: problemTitleNotFound, Detail: "Không tìm thấy đề xuất trợ lý."})
		return
	}
	if status := stringValue(view["status"]); status == entity.AIProposalApplied {
		OK(c, map[string]any{"status": status, "receipt": view["receipt"], "resource_receipt": view["resource_receipt"]})
		return
	} else if status == entity.AIProposalRejected {
		OK(c, map[string]any{"status": status, "receipt": view["receipt"]})
		return
	} else if status == entity.AIProposalSuperseded || status == entity.AIProposalApplying {
		Fail(c, http.StatusConflict, Problem{Code: "advisor_action_conflict", Title: problemTitleBadRequest, Detail: "Đề xuất trợ lý đã được thay đổi hoặc đang được xử lý."})
		return
	}
	var actionStore repository.AdvisorActionRepository
	if candidate, ok := h.Service.Store.(repository.AdvisorActionRepository); ok {
		actionStore = candidate
		if err := actionStore.MarkAction(c.Request.Context(), owner, input.ConversationID, input.Generation, actionID, entity.AIProposalApplying, nil); err != nil {
			advisorFailure(c, err)
			return
		}
		defer func() {
			status := entity.AIProposalRejected
			if c.Writer.Status() >= http.StatusOK && c.Writer.Status() < http.StatusMultipleChoices {
				status = entity.AIProposalApplied
			}
			_ = actionStore.MarkAction(context.WithoutCancel(c.Request.Context()), owner, input.ConversationID, input.Generation, actionID, status, advisorActionReceipt(view, actionID))
		}()
	}
	// Versioned edits must carry the snapshot version captured when the card was
	// prepared. Without it, dispatching through a legacy handler would silently
	// re-read the current row and turn a stale AI card into an unconditional write.
	// Force regeneration instead of allowing an unsafe confirmation.
	if requiresAdvisorExpectedVersion(stringValue(view["action"])) && numberValue(view["expected_version"]) < 1 {
		Fail(c, http.StatusConflict, Problem{Code: "advisor_action_stale", Title: problemTitleBadRequest, Detail: "Đề xuất trợ lý thiếu phiên bản dữ liệu; hãy tạo lại đề xuất."})
		return
	}
	// Reuse the ordinary domain handler so validation and the durable mutation
	// ledger remain in one place. The proposal view is the source of truth;
	// request fields cannot override it.
	payload, err := json.Marshal(view)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	request := c.Request.Clone(c.Request.Context())
	request.Body = io.NopCloser(bytes.NewReader(payload))
	request.ContentLength = int64(len(payload))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Idempotency-Key", actionID)
	c.Request = request
	switch stringValue(view["action"]) {
	case "create_wallet":
		if h.Wallets == nil {
			advisorFailure(c, errors.New("wallet action unavailable"))
			return
		}
		(&WalletHandler{Wallets: h.Wallets}).CreateWallet(c)
	case "create_jar":
		if h.Jars == nil {
			advisorFailure(c, errors.New("jar action unavailable"))
			return
		}
		(&JarHandler{Jars: h.Jars, Users: h.Users}).Create(c)
	case "update_jar":
		if h.Jars == nil {
			advisorFailure(c, errors.New("jar action unavailable"))
			return
		}
		jarID := strings.TrimSpace(stringValue(view["jar_id"]))
		month := strings.TrimSpace(stringValue(view["month"]))
		if _, err := uuid.Parse(jarID); err != nil || month == "" {
			advisorBadRequest(c)
			return
		}
		// UpdateMonth is the canonical owner-scoped mutation path. Populate the
		// route params directly because this confirmation endpoint dispatches
		// without issuing a second HTTP request.
		c.Params = gin.Params{{Key: "jar_id", Value: jarID}, {Key: "month", Value: month}}
		(&JarHandler{Jars: h.Jars, Users: h.Users}).UpdateMonth(c)
	case "create_budget":
		if h.Budgets == nil {
			advisorFailure(c, errors.New("budget action unavailable"))
			return
		}
		(&BudgetHandler{Budgets: h.Budgets, Wallets: h.Wallets, Categories: h.Categories, Transactions: h.Transactions, Users: h.Users}).CreateBudget(c)
	case "update_budget":
		if h.Budgets == nil {
			advisorFailure(c, errors.New("budget action unavailable"))
			return
		}
		budgetID := strings.TrimSpace(stringValue(view["budget_id"]))
		if _, err := uuid.Parse(budgetID); err != nil {
			advisorBadRequest(c)
			return
		}
		c.Params = gin.Params{{Key: "id", Value: budgetID}}
		(&BudgetHandler{Budgets: h.Budgets, Wallets: h.Wallets, Categories: h.Categories, Transactions: h.Transactions, Users: h.Users}).UpdateBudget(c)
	case "create_transaction":
		if h.Transactions == nil || h.Wallets == nil || h.Categories == nil {
			advisorFailure(c, errors.New("transaction action unavailable"))
			return
		}
		NewTransactionHandler(h.Transactions, h.Wallets, h.Categories).CreateTransaction(c)
	case "update_transaction":
		if h.Transactions == nil || h.Wallets == nil || h.Categories == nil {
			advisorFailure(c, errors.New("transaction action unavailable"))
			return
		}
		transactionID := strings.TrimSpace(stringValue(view["transaction_id"]))
		existing, findErr := h.Transactions.Find(owner, transactionID)
		if findErr != nil || existing == nil {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
			return
		}
		// Rebuild the replacement payload from the current row so omitted
		// optional fields (occurred_at, note, included_in_reports) and
		// server-owned fields (jar_id) are preserved. Only an explicit
		// empty string "" on note clears the stored note. The persisted
		// expected_version still guards against stale cards.
		occurredAt := existing.OccurredAt.UTC().Format(time.RFC3339)
		if proposedInstant := strings.TrimSpace(stringValue(view["occurred_at"])); proposedInstant != "" {
			occurredAt = proposedInstant
		}
		var note any = existing.Note
		if rawNote, hasNote := view["note"]; hasNote && rawNote != nil {
			if text, ok := rawNote.(string); ok {
				if strings.TrimSpace(text) == "" {
					note = nil
				} else {
					note = text
				}
			}
		}
		includedInReports := existing.IncludedInReports
		if rawReport, hasReport := view["included_in_reports"]; hasReport {
			if flag, ok := rawReport.(bool); ok {
				includedInReports = flag
			}
		}
		payload, marshalErr := json.Marshal(map[string]any{
			"wallet_id":           stringValue(view["wallet_id"]),
			"category_id":         stringValue(view["category_id"]),
			"jar_id":              existing.JarID,
			"type":                stringValue(view["type"]),
			"amount":              numberValue(view["amount"]),
			"occurred_at":         occurredAt,
			"note":                note,
			"included_in_reports": includedInReports,
			"expected_version":    numberValue(view["expected_version"]),
		})
		if marshalErr != nil {
			advisorFailure(c, marshalErr)
			return
		}
		request.Body = io.NopCloser(bytes.NewReader(payload))
		request.ContentLength = int64(len(payload))
		c.Request = request
		c.Params = gin.Params{{Key: "id", Value: transactionID}}
		transactionHandler := NewTransactionHandler(h.Transactions, h.Wallets, h.Categories)
		transactionHandler.Users, transactionHandler.Jars = h.Users, h.Jars
		transactionHandler.UpdateTransaction(c)
	case "delete_transaction":
		if h.Transactions == nil {
			advisorFailure(c, errors.New("transaction action unavailable"))
			return
		}
		c.Params = gin.Params{{Key: "id", Value: strings.TrimSpace(stringValue(view["transaction_id"]))}}
		NewTransactionHandler(h.Transactions, h.Wallets, h.Categories).DeleteTransaction(c)
	case "transfer_wallet":
		if h.Transactions == nil || h.Wallets == nil || h.Categories == nil {
			advisorFailure(c, errors.New("transfer action unavailable"))
			return
		}
		NewTransactionHandler(h.Transactions, h.Wallets, h.Categories).CreateTransfer(c)
	case "create_category":
		if h.Categories == nil {
			advisorFailure(c, errors.New("category action unavailable"))
			return
		}
		(&CategoryHandler{Categories: usecase.NewCategoryInteractor(h.Categories)}).CreateCategory(c)
	case "update_category":
		if h.Categories == nil {
			advisorFailure(c, errors.New("category action unavailable"))
			return
		}
		categoryID := strings.TrimSpace(stringValue(view["category_id"]))
		existing, findErr := h.Categories.FindPersonal(owner, categoryID)
		if findErr != nil || existing == nil {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeCategoryNotFound, Title: problemTitleNotFound, Detail: categoryNotFoundMessage})
			return
		}
		// Preserve omitted optional fields (parent_id, wallet_ids, icon_key)
		// from the current personal category while honoring explicit clear
		// representations (parent_id: "", wallet_ids: []). expected_version
		// still guards against concurrent edits.
		var parentID any = existing.ParentID
		if rawParent, hasParent := view["parent_id"]; hasParent && rawParent != nil {
			if text, ok := rawParent.(string); ok {
				if trimmed := strings.TrimSpace(text); trimmed == "" {
					parentID = nil
				} else {
					parentID = trimmed
				}
			}
		}
		walletIDs := append([]string(nil), existing.WalletIDs...)
		if rawWallets, hasWallets := view["wallet_ids"]; hasWallets && rawWallets != nil {
			switch items := rawWallets.(type) {
			case []any:
				next := make([]string, 0, len(items))
				for _, item := range items {
					if id, ok := item.(string); ok {
						next = append(next, id)
					}
				}
				walletIDs = next
			case []string:
				walletIDs = append([]string(nil), items...)
			}
		}
		iconKey := existing.IconKey
		if rawIcon, hasIcon := view["icon_key"]; hasIcon && rawIcon != nil {
			if trimmed := strings.TrimSpace(stringValue(rawIcon)); trimmed != "" {
				iconKey = trimmed
			}
		}
		payload, marshalErr := json.Marshal(map[string]any{
			"name":             stringValue(view["name"]),
			"kind":             stringValue(view["kind"]),
			"parent_id":        parentID,
			"wallet_ids":       walletIDs,
			"icon_key":         iconKey,
			"expected_version": numberValue(view["expected_version"]),
		})
		if marshalErr != nil {
			advisorFailure(c, marshalErr)
			return
		}
		request.Body = io.NopCloser(bytes.NewReader(payload))
		request.ContentLength = int64(len(payload))
		c.Request = request
		c.Params = gin.Params{{Key: "id", Value: categoryID}}
		(&CategoryHandler{Categories: usecase.NewCategoryInteractor(h.Categories)}).UpdateCategory(c)
	case "assign_jar":
		h.applyJarAssignments(c, owner, view)
	case "recategorize_transaction":
		if h.Transactions == nil || h.Wallets == nil || h.Categories == nil {
			advisorFailure(c, errors.New("transaction action unavailable"))
			return
		}
		id := strings.TrimSpace(stringValue(view["transaction_id"]))
		existing, findErr := h.Transactions.Find(owner, id)
		if findErr != nil || existing == nil {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
			return
		}
		if existing.TransferID != nil || existing.CreditKind != nil || existing.Type == entity.TransactionTypeAdjustment {
			transactionBadRequest(c, "Chỉ có thể phân nhóm lại giao dịch thu/chi thông thường.")
			return
		}
		payload, marshalErr := json.Marshal(map[string]any{"wallet_id": existing.WalletID, "category_id": stringValue(view["category_id"]), "jar_id": existing.JarID, "type": existing.Type, "amount": existing.Amount, "occurred_at": existing.OccurredAt.UTC().Format(time.RFC3339), "note": existing.Note, "included_in_reports": existing.IncludedInReports, "expected_version": numberValue(view["expected_version"])})
		if marshalErr != nil {
			advisorFailure(c, marshalErr)
			return
		}
		request.Body = io.NopCloser(bytes.NewReader(payload))
		request.ContentLength = int64(len(payload))
		c.Request = request
		c.Params = gin.Params{{Key: "id", Value: id}}
		transactionHandler := NewTransactionHandler(h.Transactions, h.Wallets, h.Categories)
		transactionHandler.Users, transactionHandler.Jars = h.Users, h.Jars
		transactionHandler.UpdateTransaction(c)
	default:
		advisorBadRequest(c)
	}
}

// ReplaceAction replaces only the editable fields of one persisted proposal.
// @Summary Replace editable fields of a persisted advisor proposal
// @Tags AI Advisor
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param action_id path string true "Persisted action ID"
// @Param input body advisorReplaceActionInput true "Conversation, generation, revision and editable patch"
// @Success 200 {object} map[string]any
// @Router /api/v1/ai/advisor/actions/{action_id}/replace [patch]
// The old action remains in history as superseded; the returned action ID is
// the only identity that can later be confirmed.
func (h *AdvisorHandler) ReplaceAction(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor action unavailable"))
		return
	}
	store, ok := h.Service.Store.(repository.AdvisorActionRepository)
	if !ok {
		Fail(c, http.StatusNotImplemented, Problem{Code: "advisor_action_replace_unavailable", Title: "Finance Assistant action replacement unavailable", Detail: "chưa bật thay đổi đề xuất trợ lý"})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16*1024)
	var input advisorReplaceActionInput
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || strings.TrimSpace(input.ConversationID) == "" || len(input.ConversationID) > 128 || input.Generation <= 0 || input.Revision <= 0 || len(input.Patch) == 0 {
		advisorBadRequest(c)
		return
	}
	view, err := store.ReplaceAction(c.Request.Context(), owner, input.ConversationID, input.Generation, c.Param("action_id"), input.Revision, input.Patch)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, view)
}

// EntryPost accepts text and private files into a durable advisor entry.
// @Summary Accept a durable advisor entry
// @Tags AI Advisor
// @Accept multipart/form-data
// @Produce json
// @Security BearerAuth
// @Param client_request_id formData string true "Stable request ID for recovery"
// @Param conversation_id formData string false "Conversation ID; pair with generation or omit both"
// @Param generation formData int false "Conversation generation"
// @Param text formData string false "Entry text"
// @Param timezone formData string false "IANA timezone"
// @Param files formData file false "Ordered JPEG, PNG, PDF or XLSX files"
// @Success 202 {object} map[string]any
// @Router /api/v1/ai/advisor/entries [post]
func (h *AdvisorHandler) EntryPost(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Entry == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor entry unavailable"))
		return
	}
	principal := advisorPrincipal(c, owner)
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, aiMaxBody)
	if err := c.Request.ParseMultipartForm(6 * 1024 * 1024); err != nil {
		advisorFailure(c, repository.ErrAdvisorEntryInvalid)
		return
	}
	if c.Request.MultipartForm != nil {
		defer c.Request.MultipartForm.RemoveAll()
	}
	timezone := strings.TrimSpace(c.PostForm("timezone"))
	if timezone == "" {
		timezone = principal.Timezone
	}
	if timezone == "" {
		timezone = "Asia/Ho_Chi_Minh"
	}
	files, err := parseAIEntryFiles(c.Request.MultipartForm.File["files"], timezone)
	if err != nil {
		advisorFailure(c, repository.ErrAdvisorEntryInvalid)
		return
	}
	conversationID := strings.TrimSpace(c.PostForm("conversation_id"))
	generationText := strings.TrimSpace(c.PostForm("generation"))
	var generation int64
	if generationText != "" {
		generation, err = strconv.ParseInt(generationText, 10, 64)
		if err != nil {
			advisorBadRequest(c)
			return
		}
	}
	if conversationID == "" && generation == 0 {
		store, ok := h.Service.Store.(repository.AdvisorConversationRepository)
		if !ok {
			advisorFailure(c, repository.ErrAdvisorEntryInvalid)
			return
		}
		meta, ensureErr := store.EnsureAdvisorConversation(c.Request.Context(), principal.OwnerID)
		if ensureErr != nil {
			advisorFailure(c, ensureErr)
			return
		}
		conversationID = meta.ConversationID
		generation = meta.Generation
	} else if conversationID == "" || generation <= 0 {
		advisorBadRequest(c)
		return
	}
	task, err := h.Entry.Accept(c.Request.Context(), principal, usecase.AdvisorEntryInput{
		ClientRequestID: strings.TrimSpace(c.PostForm("client_request_id")), ConversationID: conversationID,
		Generation: generation, Text: c.PostForm("text"), Timezone: timezone, Files: files,
	})
	if err != nil {
		advisorFailure(c, err)
		return
	}
	c.JSON(http.StatusAccepted, Response{Data: task, Meta: nil})
}

// EntryGet recovers one durable owner entry.
// @Summary Read a durable advisor entry
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param id path string true "Entry task ID"
// @Success 200 {object} map[string]any
// @Router /api/v1/ai/advisor/entries/{id} [get]
func (h *AdvisorHandler) EntryGet(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Entry == nil {
		advisorFailure(c, errors.New("advisor entry unavailable"))
		return
	}
	view, err := h.Entry.Get(c.Request.Context(), owner, c.Param("id"))
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, view)
}

// EntryCancel cancels one durable owner entry.
// @Summary Cancel a durable advisor entry
// @Tags AI Advisor
// @Security BearerAuth
// @Param id path string true "Entry task ID"
// @Success 204
// @Router /api/v1/ai/advisor/entries/{id}/cancel [post]
func (h *AdvisorHandler) EntryCancel(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Entry == nil {
		advisorFailure(c, errors.New("advisor entry unavailable"))
		return
	}
	if err := h.Entry.Cancel(c.Request.Context(), owner, c.Param("id")); err != nil {
		advisorFailure(c, err)
		return
	}
	NoContent(c)
}

// EntryDecision applies one row from an accepted durable entry batch. The
// decision body carries the batch/item versions; the task path remains the
// owner-scoped recovery identity.
// @Summary Decide one proposal in a durable advisor entry
// @Tags AI Advisor
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param id path string true "Entry task ID"
// @Param input body advisorEntryDecisionInput true "Task, batch/item versions and decision"
// @Success 200 {object} map[string]any
// @Router /api/v1/ai/advisor/entries/{id}/decisions [post]
func (h *AdvisorHandler) EntryDecision(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Entry == nil {
		advisorFailure(c, errors.New("advisor entry unavailable"))
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16*1024)
	var input advisorEntryDecisionInput
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || strings.TrimSpace(input.TaskID) == "" || input.TaskID != c.Param("id") || strings.TrimSpace(input.BatchID) == "" || input.BatchVersion <= 0 || strings.TrimSpace(input.ItemID) == "" || input.ItemVersion <= 0 || strings.TrimSpace(input.ClientRequestID) == "" {
		advisorBadRequest(c)
		return
	}
	view, err := h.Entry.Decide(c.Request.Context(), owner, c.Param("id"), input.BatchID, input.BatchVersion, input.ItemID, input.ItemVersion, input.Decision)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, view)
}

func advisorActionReceipt(view map[string]any, actionID string) map[string]any {
	receipt := map[string]any{"action_id": actionID}
	if results, ok := view["assignment_results"]; ok {
		receipt["assignment_results"] = results
	}
	for _, key := range []string{"transaction_id", "wallet_id", "jar_id", "budget_id", "category_id"} {
		if value := stringValue(view[key]); value != "" {
			receipt["resource_id"] = value
			break
		}
	}
	return receipt
}

func requiresAdvisorExpectedVersion(action string) bool {
	switch action {
	case "update_transaction", "delete_transaction", "recategorize_transaction", "update_category":
		return true
	default:
		return false
	}
}

func validAdvisorActionID(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for _, character := range value {
		if character < 32 || character > 126 {
			return false
		}
	}
	return true
}

func findPreparedProposal(messages []entity.AdvisorMessage, actionID, conversationID string, generation int64) (map[string]any, bool, bool) {
	for _, message := range messages {
		if message.Role != entity.AdvisorRoleAssistant || message.ConversationID != conversationID {
			continue
		}
		for _, part := range message.Parts {
			if part.Type != "wallet_confirmation" && part.Type != "jar_confirmation" && part.Type != "budget_confirmation" && part.Type != "transaction_confirmation" && part.Type != "transfer_confirmation" && part.Type != "category_confirmation" && part.Type != "jar_assignment_confirmation" {
				continue
			}
			encoded, err := json.Marshal(part.Data)
			if err != nil {
				continue
			}
			var envelope map[string]any
			if json.Unmarshal(encoded, &envelope) != nil {
				continue
			}
			view, ok := envelope["view"].(map[string]any)
			if !ok || strings.TrimSpace(stringValue(view["action_id"])) != actionID || stringValue(view["conversation_id"]) != conversationID {
				continue
			}
			if !advisorActionAllowed(stringValue(view["action"])) {
				continue
			}
			// Bind the action to both the persisted message generation and the
			// generation echoed in its view. A stale generation is a conflict,
			// rather than an ambiguous not-found that invites a retry with new state.
			if message.Generation != generation || numberValue(view["generation"]) != generation {
				return nil, false, true
			}
			return view, true, false
		}
	}
	return nil, false, false
}

func advisorActionAllowed(action string) bool {
	switch action {
	case "create_wallet", "create_jar", "update_jar", "create_budget", "update_budget", "create_transaction", "update_transaction", "delete_transaction", "transfer_wallet", "create_category", "update_category", "recategorize_transaction", "assign_jar":
		return true
	default:
		return false
	}
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}

func numberValue(value any) int64 {
	switch number := value.(type) {
	case int64:
		return number
	case float64:
		return int64(number)
	case int:
		return int64(number)
	default:
		return 0
	}
}

// ResetConversation godoc
// @Summary Explicitly clear the owner's Finance Assistant conversation
// @Tags AI Advisor
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param Idempotency-Key header string true "Stable reset request key"
// @Success 200 {object} entity.AdvisorResetResult
// @Router /api/v1/ai/advisor/conversation/reset [post]
func (h *AdvisorHandler) ResetConversation(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	requestID := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if requestID == "" || len(requestID) > 128 {
		advisorBadRequest(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4*1024)
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		advisorBadRequest(c)
		return
	}
	hash := sha256.Sum256(body)
	result, err := h.Service.ResetConversation(c.Request.Context(), owner, requestID, hex.EncodeToString(hash[:]))
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, result)
}

// AdvisorCapabilities godoc
// @Summary Read Finance Assistant capabilities
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Success 200 {object} map[string]any
// @Router /api/v1/ai/advisor/capabilities [get]
func (h *AdvisorHandler) Capabilities(c *gin.Context) {
	OK(c, map[string]any{
		"enabled":               h != nil && h.Service != nil && h.Service.Enabled(),
		"write":                 false, // Backward-compatible alias: the model never performs direct writes.
		"direct_writes":         false,
		"proposal_actions":      true,
		"confirmation_required": true,
		"parts_version":         1,
		"run_timeout_seconds":   240,
		"grounding_version":     1,
		"tools":                 []string{"search_transactions", "get_transaction", "get_finance_summary", "compare_spending_periods", "get_wallet_balances", "get_budget_progress", "get_goal_progress", "get_jar_progress", "list_categories", "get_category", "get_product_help", "propose_create_wallet", "propose_create_jar", "propose_update_jar", "propose_create_budget", "propose_update_budget", "propose_create_transaction", "propose_update_transaction", "propose_delete_transaction", "propose_transfer_wallet", "propose_create_category", "propose_update_category", "propose_recategorize_transaction", "propose_assign_jar", "revise_pending_proposal"},
		"actions":               []string{"create_wallet", "create_jar", "update_jar", "create_budget", "update_budget", "create_transaction", "update_transaction", "delete_transaction", "transfer_wallet", "create_category", "update_category", "recategorize_transaction", "assign_jar"},
		"entry_integration":     h != nil && h.Entry != nil,
		"supported_part_kinds":  []string{"text", "metric_group", "transaction_list", "transaction_detail", "period_comparison", "wallet_balances", "budget_status", "goal_progress", "jar_progress", "product_help", "entry_batch", "wallet_confirmation", "jar_confirmation", "budget_confirmation", "transaction_confirmation", "transfer_confirmation", "category_confirmation", "jar_assignment_confirmation"},
		"action_kinds":          []string{"create_wallet", "create_jar", "update_jar", "create_budget", "update_budget", "create_transaction", "update_transaction", "delete_transaction", "transfer_wallet", "create_category", "update_category", "recategorize_transaction", "assign_jar"},
		"attachment_formats":    []string{"image/jpeg", "image/png", "application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
		"attachment_max_count":  20,
		"attachment_max_bytes":  5 * 1024 * 1024,
	})
}

// AdvisorOverview godoc
// @Summary Read Finance Assistant overview without calling the model
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param month query string false "Account-local calendar month YYYY-MM"
// @Success 200 {object} map[string]any
// @Router /api/v1/ai/advisor/overview [get]
func (h *AdvisorHandler) Overview(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Finance == nil || h.Users == nil {
		advisorFailure(c, errors.New("advisor overview unavailable"))
		return
	}
	user, err := h.Users.FindByID(owner)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	location, err := time.LoadLocation(user.Timezone)
	if err != nil || strings.TrimSpace(user.Timezone) == "" || user.Timezone == "Local" {
		advisorBadRequest(c)
		return
	}
	month := strings.TrimSpace(c.Query("month"))
	if month == "" {
		month = time.Now().In(location).Format("2006-01")
	}
	start, err := time.ParseInLocation("2006-01", month, location)
	if err != nil || start.Format("2006-01") != month {
		advisorBadRequest(c)
		return
	}
	end := start.AddDate(0, 1, -1)
	filter, err := entity.NormalizeFinanceFilter(entity.FinanceFilter{Range: entity.DateRange{From: start.Format("2006-01-02"), To: end.Format("2006-01-02")}}, location)
	if err != nil {
		advisorBadRequest(c)
		return
	}
	result, err := h.Finance.Execute(c.Request.Context(), owner, entity.NormalizedQuery{Key: "overview", Kind: "get_finance_summary", Filter: filter})
	if err != nil {
		advisorFailure(c, err)
		return
	}
	var view any
	if len(result.View) > 0 && json.Unmarshal(result.View, &view) != nil {
		advisorFailure(c, errors.New("advisor overview malformed"))
		return
	}
	OK(c, map[string]any{"view_kind": result.ViewKind, "view": view, "source": result.Source, "status": result.Status})
}

// AdvisorMessages godoc
// @Summary Read persisted Finance Assistant messages
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param conversation_id query string true "Conversation identifier"
// @Param before_seq query int false "Read messages before sequence"
// @Description The response keeps the message array in data. The envelope meta may include server-authoritative conversation_id, generation, last_user_message_at, expires_at and server_time.
// @Success 200 {array} entity.AdvisorMessage
// @Router /api/v1/ai/advisor/conversation/messages [get]
func (h *AdvisorHandler) Messages(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	conversationID := strings.TrimSpace(c.Query("conversation_id"))
	if conversationID == "" {
		advisorBadRequest(c)
		return
	}
	beforeSeq := int64(0)
	if rawBefore := strings.TrimSpace(c.Query("before_seq")); rawBefore != "" {
		parsed, parseErr := strconv.ParseInt(rawBefore, 10, 64)
		if parseErr != nil || parsed <= 0 {
			advisorBadRequest(c)
			return
		}
		beforeSeq = parsed
	}
	rows, err := h.Service.Store.ListMessages(c.Request.Context(), owner, conversationID, beforeSeq, 50)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	if h.Entry != nil && h.Entry.Entries != nil {
		rows, err = h.Entry.Entries.HydrateAdvisorMessages(c.Request.Context(), owner, rows)
		if err != nil {
			advisorFailure(c, err)
			return
		}
	}
	var meta any
	if metadataStore, ok := h.Service.Store.(repository.AdvisorHistoryMetadataRepository); ok {
		historyMeta, metaErr := metadataStore.AdvisorHistoryMeta(c.Request.Context(), owner, conversationID)
		if metaErr != nil {
			advisorFailure(c, metaErr)
			return
		}
		meta = historyMeta
	}
	// Empty or expired history is a successful empty collection, not JSON null.
	// Native clients decode the documented array contract before reading meta.
	if rows == nil {
		rows = []entity.AdvisorMessage{}
	}
	OKWithMeta(c, rows, meta)
}

// AdvisorMessagesPost godoc
// @Summary Submit a Finance Assistant read-only question
// @Tags AI Advisor
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param message body advisorMessageInput true "Question"
// @Success 200 {object} advisorSubmitResponse
// @Router /api/v1/ai/advisor/messages [post]
func (h *AdvisorHandler) MessagesPost(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Users == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16*1024)
	var input advisorMessageInput
	if c.ShouldBindJSON(&input) != nil || strings.TrimSpace(input.Text) == "" || len(input.Text) > 8192 {
		advisorBadRequest(c)
		return
	}
	if strings.TrimSpace(input.ClientRequestID) == "" {
		input.ClientRequestID = uuid.NewString()
	}
	if len(input.ClientRequestID) > 128 {
		advisorBadRequest(c)
		return
	}
	user, err := h.Users.FindByID(owner)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	principal := advisorPrincipal(c, owner)
	principal.Timezone = user.Timezone
	parts, hash, err := h.messageParts(c.Request.Context(), principal, input)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	answer, err := h.Service.Submit(c.Request.Context(), principal, repository.AdvisorRunInput{OwnerID: owner, CredentialKind: principal.CredentialKind, CredentialID: principal.CredentialID, ExpiresAt: timePtr(principal.ExpiresAt), RequestID: input.ClientRequestID, PayloadHash: hash, Parts: parts})
	if err != nil {
		advisorFailure(c, err)
		return
	}
	run, err := h.Service.Store.GetRunByRequest(c.Request.Context(), owner, input.ClientRequestID)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, advisorSubmitResponse{RunID: run.ID, ConversationID: run.ConversationID, Text: answer.Text, Status: run.Status})
}

// AdvisorMessagesPostAsync godoc
// @Summary Queue a Finance Assistant question and return its run immediately
// @Tags AI Advisor
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param message body advisorMessageInput true "Question"
// @Success 202 {object} advisorAsyncSubmitResponse
// @Success 200 {object} advisorAsyncSubmitResponse "Idempotent replay"
// @Router /api/v1/ai/advisor/messages/async [post]
func (h *AdvisorHandler) MessagesPostAsync(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Users == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16*1024)
	var input advisorMessageInput
	if c.ShouldBindJSON(&input) != nil || strings.TrimSpace(input.Text) == "" || len(input.Text) > 8192 {
		advisorBadRequest(c)
		return
	}
	if strings.TrimSpace(input.ClientRequestID) == "" {
		input.ClientRequestID = uuid.NewString()
	}
	if len(input.ClientRequestID) > 128 {
		advisorBadRequest(c)
		return
	}
	user, err := h.Users.FindByID(owner)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	principal := advisorPrincipal(c, owner)
	principal.Timezone = user.Timezone
	parts, hash, err := h.messageParts(c.Request.Context(), principal, input)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	run, replay, err := h.Service.Begin(c.Request.Context(), principal, repository.AdvisorRunInput{
		OwnerID: owner, CredentialKind: principal.CredentialKind, CredentialID: principal.CredentialID,
		ExpiresAt: timePtr(principal.ExpiresAt), RequestID: input.ClientRequestID,
		PayloadHash: hash, Parts: parts,
	})
	if err != nil {
		advisorFailure(c, err)
		return
	}
	response := advisorAsyncSubmitResponse{RunID: run.ID, ConversationID: run.ConversationID, Status: run.Status}
	if replay {
		if run.Status != entity.AdvisorStatusCompleted {
			advisorFailure(c, repository.ErrAdvisorBusy)
			return
		}
		OK(c, response)
		return
	}
	c.JSON(http.StatusAccepted, Response{Data: response, Meta: nil})
}

// AdvisorRun godoc
// @Summary Read one Finance Assistant run
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param id path string true "Run ID"
// @Success 200 {object} advisorRunEnvelope
// @Router /api/v1/ai/advisor/runs/{id} [get]
func (h *AdvisorHandler) Run(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	run, err := h.Service.Store.GetRun(c.Request.Context(), owner, c.Param("id"))
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, advisorRunResponse(run))
}

// AdvisorRunByRequest godoc
// @Summary Recover one Finance Assistant run by client request ID
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param client_request_id path string true "Idempotent client request identity"
// @Success 200 {object} advisorRunEnvelope
// @Failure 404 {object} Problem
// @Router /api/v1/ai/advisor/runs/by-request/{client_request_id} [get]
func (h *AdvisorHandler) RunByRequest(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	requestID := strings.TrimPrefix(c.Param("client_request_id"), "/")
	if requestID == "" || len(requestID) > 128 {
		advisorBadRequest(c)
		return
	}
	run, err := h.Service.Store.GetRunByRequest(c.Request.Context(), owner, requestID)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	OK(c, advisorRunResponse(run))
}

func advisorRunResponse(run *entity.AdvisorRun) map[string]any {
	// Lifecycle metadata is additive and server-authoritative. Keep persisted
	// credential/lease fields private while allowing clients to recover without
	// a device clock or a fixed poll cap.
	response := map[string]any{
		"id": run.ID, "owner_id": run.OwnerID, "conversation_id": run.ConversationID, "generation": run.Generation,
		"client_request_id": run.ClientRequestID, "status": run.Status,
		"error_code": run.ErrorCode, "created_at": run.CreatedAt,
		"finished_at": run.FinishedAt, "server_time": time.Now().UTC(),
	}
	deadline := run.DeadlineAt
	if deadline == nil && !run.CreatedAt.IsZero() {
		value := run.CreatedAt.Add(240 * time.Second)
		deadline = &value
	}
	if deadline != nil {
		response["deadline_at"] = deadline
	}
	if run.Status == entity.AdvisorStatusQueued || run.Status == entity.AdvisorStatusRunning {
		response["retry_after_ms"] = 3000
	}
	return response
}

// AdvisorRunEvents godoc
// @Summary Replay persisted Finance Assistant run events as SSE
// @Tags AI Advisor
// @Produce text/event-stream
// @Security BearerAuth
// @Param id path string true "Run ID"
// @Param after_seq query int false "Only return events after this sequence"
// @Success 200 {string} string "SSE event stream"
// @Failure 501 {object} Problem
// @Router /api/v1/ai/advisor/runs/{id}/events [get]
func (h *AdvisorHandler) RunEvents(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	eventsStore, ok := h.Service.Store.(repository.AdvisorEventRepository)
	if !ok {
		Fail(c, http.StatusNotImplemented, Problem{Code: "advisor_events_unavailable", Title: "Finance Assistant events unavailable", Detail: "luồng sự kiện trợ lý chưa khả dụng"})
		return
	}
	afterSeq := int64(0)
	if raw := strings.TrimSpace(c.Query("after_seq")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 0 {
			advisorBadRequest(c)
			return
		}
		afterSeq = parsed
	} else if raw := strings.TrimSpace(c.GetHeader("Last-Event-ID")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 0 {
			advisorBadRequest(c)
			return
		}
		afterSeq = parsed
	}
	runID := strings.TrimSpace(c.Param("id"))
	if _, err := h.Service.Store.GetRun(c.Request.Context(), owner, runID); err != nil {
		advisorFailure(c, err)
		return
	}
	events, err := eventsStore.ListEvents(c.Request.Context(), owner, runID, afterSeq, 100)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "no-cache, no-store")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	flusher, _ := c.Writer.(http.Flusher)
	for _, event := range events {
		payload, marshalErr := json.Marshal(map[string]any{"v": 1, "run_id": runID, "seq": event.Seq, "type": event.Type, "payload": event.Payload})
		if marshalErr != nil {
			advisorFailure(c, marshalErr)
			return
		}
		if _, writeErr := fmt.Fprintf(c.Writer, "id: %d\nevent: %s\ndata: %s\n\n", event.Seq, event.Type, payload); writeErr != nil {
			return
		}
		if flusher != nil {
			flusher.Flush()
		}
	}
}

// FactBundleTransactions godoc
// @Summary Open a fresh transaction drilldown from an advisor fact bundle
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param id path string true "Fact bundle ID"
// @Param scope_ref query string true "Original finance query reference"
// @Param cursor query string false "Keyset cursor"
// @Param limit query int false "Page size, 1-50"
// @Success 200 {object} Response
// @Failure 404 {object} Problem
// @Failure 501 {object} Problem
// @Router /api/v1/ai/advisor/fact-bundles/{id}/transactions [get]
func (h *AdvisorHandler) FactBundleTransactions(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil || h.Finance == nil {
		Fail(c, http.StatusNotImplemented, Problem{Code: "advisor_fact_drilldown_unavailable", Title: "Finance Assistant drilldown unavailable", Detail: "drilldown trợ lý chưa khả dụng"})
		return
	}
	bundles, ok := h.Service.Store.(repository.AdvisorFactBundleRepository)
	if !ok {
		Fail(c, http.StatusNotImplemented, Problem{Code: "advisor_fact_drilldown_unavailable", Title: "Finance Assistant drilldown unavailable", Detail: "drilldown trợ lý chưa khả dụng"})
		return
	}
	bundleID := strings.TrimSpace(c.Param("id"))
	scopeRef := strings.TrimSpace(c.Query("scope_ref"))
	if _, err := uuid.Parse(bundleID); err != nil || scopeRef == "" || len(scopeRef) > 128 {
		advisorBadRequest(c)
		return
	}
	limit := 50
	if raw := strings.TrimSpace(c.Query("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 50 {
			advisorBadRequest(c)
			return
		}
		limit = parsed
	}
	cursor := strings.TrimSpace(c.Query("cursor"))
	if len(cursor) > 256 {
		advisorBadRequest(c)
		return
	}
	bundle, err := bundles.GetFactBundle(c.Request.Context(), owner, bundleID)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	if bundle == nil {
		advisorFailure(c, repository.ErrNotFound)
		return
	}
	source, ok := factBundleSource(bundle.Scope, scopeRef)
	if !ok {
		advisorFailure(c, repository.ErrNotFound)
		return
	}
	query, err := normalizedFactDrilldownQuery(source, scopeRef, cursor, limit)
	if err != nil {
		advisorBadRequest(c)
		return
	}
	result, err := h.Finance.Execute(c.Request.Context(), owner, query)
	if err != nil {
		advisorFailure(c, err)
		return
	}
	var data any
	if len(result.View) == 0 || json.Unmarshal(result.View, &data) != nil {
		advisorFailure(c, errors.New("advisor drilldown view invalid"))
		return
	}
	OKWithMeta(c, data, map[string]any{
		"fact_bundle_id": bundle.ID,
		"scope_ref":      scopeRef,
		"snapshot_as_of": bundle.AsOf,
		"fresh":          true,
		"source_as_of":   result.Source.AsOf,
	})
}

func factBundleSource(raw any, scopeRef string) (entity.SourceScope, bool) {
	payload, err := json.Marshal(raw)
	if err != nil {
		return entity.SourceScope{}, false
	}
	var scope struct {
		QueryScopes map[string]entity.SourceScope `json:"query_scopes"`
	}
	if json.Unmarshal(payload, &scope) != nil {
		return entity.SourceScope{}, false
	}
	source, ok := scope.QueryScopes[scopeRef]
	return source, ok
}

func normalizedFactDrilldownQuery(source entity.SourceScope, scopeRef, cursor string, limit int) (entity.NormalizedQuery, error) {
	filter := source.Filter
	if source.StartAt != nil && source.EndExclusive != nil {
		if !source.EndExclusive.After(*source.StartAt) || strings.TrimSpace(source.Timezone) == "" {
			return entity.NormalizedQuery{}, entity.ErrFinanceRangeInvalid
		}
		location, err := time.LoadLocation(source.Timezone)
		if err != nil {
			return entity.NormalizedQuery{}, entity.ErrFinanceRangeInvalid
		}
		filter.Range = entity.DateRange{
			From: source.StartAt.In(location).Format("2006-01-02"),
			To:   source.EndExclusive.Add(-time.Nanosecond).In(location).Format("2006-01-02"),
		}
	}
	filter.Limit = limit
	location, err := time.LoadLocation(strings.TrimSpace(source.Timezone))
	if err != nil {
		return entity.NormalizedQuery{}, entity.ErrFinanceRangeInvalid
	}
	normalized, err := entity.NormalizeFinanceFilter(filter, location)
	if err != nil {
		return entity.NormalizedQuery{}, err
	}
	return entity.NormalizedQuery{Key: scopeRef, Kind: "search_transactions", Filter: normalized, Limit: limit, Cursor: cursor}, nil
}

// AdvisorCancel godoc
// @Summary Cancel a queued or running Finance Assistant run
// @Tags AI Advisor
// @Produce json
// @Security BearerAuth
// @Param id path string true "Run ID"
// @Success 204
// @Router /api/v1/ai/advisor/runs/{id}/cancel [post]
func (h *AdvisorHandler) Cancel(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil || h.Service.Store == nil {
		advisorFailure(c, errors.New("advisor unavailable"))
		return
	}
	if err := h.Service.Cancel(c.Request.Context(), owner, c.Param("id")); err != nil {
		advisorFailure(c, err)
		return
	}
	NoContent(c)
}

func advisorBadRequest(c *gin.Context) {
	Fail(c, http.StatusBadRequest, Problem{Code: "advisor_invalid", Title: "Invalid advisor request", Detail: "câu hỏi hoặc tham số không hợp lệ"})
}

func advisorPrincipal(c *gin.Context, ownerID string) usecase.Principal {
	if value, ok := c.Get(contextAdvisorPrincipalKey); ok {
		if principal, valid := value.(usecase.Principal); valid {
			return principal
		}
	}
	return usecase.Principal{OwnerID: ownerID, CredentialKind: "session", CredentialID: requestID(c)}
}

func timePtr(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	return &value
}

func advisorFailure(c *gin.Context, err error) {
	status := http.StatusInternalServerError
	code := "advisor_failed"
	if errors.Is(err, usecase.ErrAdvisorPrincipalInvalid) {
		status, code = http.StatusUnauthorized, "advisor_auth_invalid"
	} else if errors.Is(err, usecase.ErrAdvisorProviderUnavailable) {
		status, code = http.StatusServiceUnavailable, "advisor_unavailable"
	} else if errors.Is(err, repository.ErrAdvisorBusy) {
		status, code = http.StatusConflict, "advisor_busy"
	} else if errors.Is(err, repository.ErrAdvisorRequestConflict) {
		status, code = http.StatusConflict, "advisor_request_conflict"
	} else if errors.Is(err, repository.ErrAdvisorPurged) {
		status, code = http.StatusGone, "advisor_history_expired"
	} else if errors.Is(err, repository.ErrSnapshotExpired) {
		status, code = http.StatusGone, "advisor_report_expired"
	} else if errors.Is(err, repository.ErrNotFound) {
		status, code = http.StatusNotFound, "advisor_not_found"
	} else if errors.Is(err, repository.ErrAdvisorEntryInvalid) {
		status, code = http.StatusBadRequest, "advisor_entry_invalid"
	} else if errors.Is(err, repository.ErrAdvisorEntryConflict) || errors.Is(err, repository.ErrAdvisorEntryLeaseLost) {
		status, code = http.StatusConflict, "advisor_entry_conflict"
	} else if errors.Is(err, repository.ErrAIInvalid) {
		status, code = http.StatusBadRequest, "advisor_invalid"
	} else if errors.Is(err, repository.ErrAIConflict) {
		status, code = http.StatusConflict, "advisor_conflict"
	} else if errors.Is(err, usecase.ErrAdvisorToolInvalid) {
		status, code = http.StatusBadRequest, "advisor_invalid"
	}
	Fail(c, status, Problem{Code: code, Title: "Finance Assistant request failed", Detail: "không thể xử lý yêu cầu trợ lý tài chính"})
}
