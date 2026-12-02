package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	obligationrepo "github.com/mypocket/backend/internal/repository"
)

type ObligationHandler struct {
	Obligations obligationrepo.ObligationRepository
}

const (
	obligationIdempotencyHeader     = "Idempotency-Key"
	obligationReplayHeader          = "X-Idempotent-Replay"
	obligationInvalidIdempotency    = "INVALID_IDEMPOTENCY_KEY"
	obligationIdempotencyConflict   = "IDEMPOTENCY_KEY_REUSED"
	obligationIdempotencyInProgress = "IDEMPOTENCY_MUTATION_PENDING"
	obligationInvalidKeyMessage     = "Idempotency-Key phải là một giá trị ASCII, dài từ 1 đến 128 byte."
	obligationConflictMessage       = "Idempotency-Key đã được dùng cho nội dung khác."
	obligationPendingMessage        = "Thao tác trước đó vẫn đang được xử lý; hãy thử lại cùng khóa."
	obligationConflictTitle         = "Conflict"
)

type obligationCreateHashInput struct {
	Direction       entity.ObligationDirection `json:"direction"`
	PrincipalAmount int64                      `json:"principal_amount"`
	Counterparty    string                     `json:"counterparty"`
	DueOn           string                     `json:"due_on"`
	Note            string                     `json:"note"`
}

type obligationInput struct {
	Direction       entity.ObligationDirection `json:"direction" binding:"required"`
	PrincipalAmount int64                      `json:"principal_amount" binding:"required"`
	Counterparty    string                     `json:"counterparty" binding:"required"`
	DueOn           string                     `json:"due_on" binding:"required"`
	Note            string                     `json:"note"`
	ExpectedVersion int64                      `json:"expected_version"`
}

type obligationVersionInput struct {
	ExpectedVersion int64 `json:"expected_version" binding:"required"`
}

func (r *Router) RegisterObligationRoutes(h *ObligationHandler) {
	g := r.Engine.Group("/api/v1/obligations")
	g.Use(r.AuthMiddleware.RequireAuth)
	g.GET("", h.List)
	g.POST("", h.Create)
	g.PATCH("/:id", h.Update)
	g.POST("/:id/archive", h.Archive)
	g.POST("/:id/repayments/:transaction_id", h.LinkRepayment)
	g.DELETE("/:id/repayments/:transaction_id", h.UnlinkRepayment)
}

// ListObligations godoc
// @Summary List active borrowing and lending obligations, or the archived ones
// @Tags Obligations
// @Produce json
// @Security BearerAuth
// @Param archived query bool false "true lists archived obligations (settled history) instead of the active ones"
// @Success 200 {array} entity.Obligation
// @Router /api/v1/obligations [get]
func (h *ObligationHandler) List(c *gin.Context) {
	owner, ok := obligationOwner(c)
	if !ok {
		return
	}
	if h.Obligations == nil {
		obligationUnavailable(c)
		return
	}
	var rows []entity.Obligation
	var err error
	if strings.EqualFold(strings.TrimSpace(c.Query("archived")), "true") {
		rows, err = h.Obligations.ListArchived(owner)
	} else {
		rows, err = h.Obligations.List(owner)
	}
	if err != nil {
		obligationFailure(c)
		return
	}
	OK(c, rows)
}

// CreateObligation godoc
// @Summary Create a borrowing or lending obligation
// @Tags Obligations
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param Idempotency-Key header string false "Stable printable ASCII key (1-128 bytes) reused to replay the same create"
// @Param obligation body obligationInput true "Obligation"
// @Success 201 {object} Response{data=entity.Obligation}
// @Success 200 {object} Response{data=entity.Obligation}
// @Failure 400 {object} Problem
// @Failure 409 {object} Problem
// @Header 200 {string} X-Idempotent-Replay "true when the response replays a prior create"
// @Router /api/v1/obligations [post]
func (h *ObligationHandler) Create(c *gin.Context) {
	owner, ok := obligationOwner(c)
	if !ok {
		return
	}
	if h.Obligations == nil {
		obligationUnavailable(c)
		return
	}
	input, due, ok := bindObligation(c, false)
	if !ok {
		return
	}
	row := &entity.Obligation{OwnerID: owner, Direction: input.Direction, PrincipalAmount: input.PrincipalAmount, Counterparty: input.Counterparty, DueOn: due, Note: input.Note}
	keyHeaders := c.Request.Header.Values(obligationIdempotencyHeader)
	if len(keyHeaders) > 1 {
		Fail(c, http.StatusBadRequest, Problem{Code: obligationInvalidIdempotency, Title: problemTitleBadRequest, Detail: obligationInvalidKeyMessage})
		return
	}
	idempotencyKey := ""
	if len(keyHeaders) == 1 {
		idempotencyKey = strings.TrimSpace(keyHeaders[0])
		if !validObligationIdempotencyKey(idempotencyKey) {
			Fail(c, http.StatusBadRequest, Problem{Code: obligationInvalidIdempotency, Title: problemTitleBadRequest, Detail: obligationInvalidKeyMessage})
			return
		}
	}
	if len(keyHeaders) == 1 {
		requestHash := hashMutationInput(obligationCreateHashInput{
			Direction: input.Direction, PrincipalAmount: input.PrincipalAmount,
			Counterparty: input.Counterparty, DueOn: strings.TrimSpace(input.DueOn), Note: input.Note,
		})
		persisted, replayed, err := h.Obligations.CreateIdempotent(owner, row, idempotencyKey, requestHash)
		if err != nil {
			if errors.Is(err, obligationrepo.ErrMutationConflict) {
				Fail(c, http.StatusConflict, Problem{Code: obligationIdempotencyConflict, Title: problemTitleBadRequest, Detail: obligationConflictMessage})
				return
			}
			if errors.Is(err, obligationrepo.ErrMutationPending) {
				Fail(c, http.StatusConflict, Problem{Code: obligationIdempotencyInProgress, Title: obligationConflictTitle, Detail: obligationPendingMessage})
				return
			}
			obligationMapError(c, err)
			return
		}
		if replayed {
			c.Header(obligationReplayHeader, "true")
			OK(c, persisted)
			return
		}
		Created(c, persisted)
		return
	}
	if err := h.Obligations.Create(owner, row); err != nil {
		obligationMapError(c, err)
		return
	}
	Created(c, row)
}

func validObligationIdempotencyKey(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r > 0x7e {
			return false
		}
	}
	return true
}

// UpdateObligation godoc
// @Summary Replace obligation fields using optimistic concurrency
// @Tags Obligations
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param id path string true "Obligation ID"
// @Param obligation body obligationInput true "Obligation fields and expected version"
// @Success 200 {object} entity.Obligation
// @Failure 400 {object} Problem
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/obligations/{id} [patch]
func (h *ObligationHandler) Update(c *gin.Context) {
	owner, ok := obligationOwner(c)
	if !ok {
		return
	}
	if h.Obligations == nil {
		obligationUnavailable(c)
		return
	}
	input, due, ok := bindObligation(c, true)
	if !ok {
		return
	}
	row, err := h.Obligations.Update(owner, strings.TrimSpace(c.Param("id")), obligationrepo.ObligationUpdate{
		Direction: input.Direction, PrincipalAmount: input.PrincipalAmount, Counterparty: input.Counterparty,
		DueOn: due, Note: input.Note, ExpectedVersion: input.ExpectedVersion,
	})
	if err != nil {
		obligationMapError(c, err)
		return
	}
	OK(c, row)
}

// ArchiveObligation godoc
// @Summary Archive an obligation using optimistic concurrency
// @Tags Obligations
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param id path string true "Obligation ID"
// @Param version body obligationVersionInput true "Expected version"
// @Success 204
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/obligations/{id}/archive [post]
func (h *ObligationHandler) Archive(c *gin.Context) {
	owner, ok := obligationOwner(c)
	if !ok {
		return
	}
	if h.Obligations == nil {
		obligationUnavailable(c)
		return
	}
	var input obligationVersionInput
	if err := c.ShouldBindJSON(&input); err != nil || input.ExpectedVersion <= 0 {
		transactionBadRequest(c, "expected_version dương là bắt buộc.")
		return
	}
	if err := h.Obligations.Archive(owner, strings.TrimSpace(c.Param("id")), input.ExpectedVersion); err != nil {
		obligationMapError(c, err)
		return
	}
	NoContent(c)
}

// LinkObligationRepayment godoc
// @Summary Link one existing transaction as a principal repayment
// @Tags Obligations
// @Produce json
// @Security BearerAuth
// @Param id path string true "Obligation ID"
// @Param transaction_id path string true "Transaction ID"
// @Success 200 {object} entity.Obligation
// @Failure 400 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/obligations/{id}/repayments/{transaction_id} [post]
func (h *ObligationHandler) LinkRepayment(c *gin.Context) {
	owner, ok := obligationOwner(c)
	if !ok {
		return
	}
	if h.Obligations == nil {
		obligationUnavailable(c)
		return
	}
	row, err := h.Obligations.LinkRepayment(owner, strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("transaction_id")))
	if err != nil {
		obligationMapError(c, err)
		return
	}
	OK(c, row)
}

// UnlinkObligationRepayment godoc
// @Summary Remove the link between a repayment transaction and an obligation
// @Description The transaction stays in the ledger; only the principal repaid on the obligation changes.
// @Tags Obligations
// @Produce json
// @Security BearerAuth
// @Param id path string true "Obligation ID"
// @Param transaction_id path string true "Transaction ID"
// @Success 200 {object} entity.Obligation
// @Failure 404 {object} Problem
// @Router /api/v1/obligations/{id}/repayments/{transaction_id} [delete]
func (h *ObligationHandler) UnlinkRepayment(c *gin.Context) {
	owner, ok := obligationOwner(c)
	if !ok {
		return
	}
	if h.Obligations == nil {
		obligationUnavailable(c)
		return
	}
	row, err := h.Obligations.UnlinkRepayment(owner, strings.TrimSpace(c.Param("id")), strings.TrimSpace(c.Param("transaction_id")))
	if err != nil {
		obligationMapError(c, err)
		return
	}
	OK(c, row)
}

func bindObligation(c *gin.Context, requireVersion bool) (obligationInput, entity.CalendarDate, bool) {
	var input obligationInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return obligationInput{}, entity.CalendarDate{}, false
	}
	input.Counterparty, input.Note = strings.TrimSpace(input.Counterparty), strings.TrimSpace(input.Note)
	due, err := entity.ParseCalendarDate(strings.TrimSpace(input.DueOn))
	row := entity.Obligation{OwnerID: "validation", Direction: input.Direction, PrincipalAmount: input.PrincipalAmount, Counterparty: input.Counterparty, DueOn: due, Note: input.Note}
	if err != nil || row.Validate() != nil || (requireVersion && input.ExpectedVersion <= 0) {
		transactionBadRequest(c, "Khoản vay cần chiều vay/cho vay, tiền gốc dương, đối tác, hạn YYYY-MM-DD và phiên bản hợp lệ.")
		return obligationInput{}, entity.CalendarDate{}, false
	}
	return input, due, true
}

func obligationOwner(c *gin.Context) (string, bool) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
	}
	return owner, ok
}

func obligationMapError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, obligationrepo.ErrObligationInvalid), errors.Is(err, obligationrepo.ErrObligationRepayment):
		transactionBadRequest(c, "Khoản vay hoặc giao dịch trả gốc không hợp lệ.")
	case errors.Is(err, obligationrepo.ErrObligationNotFound):
		Fail(c, http.StatusNotFound, Problem{Code: "obligation_not_found", Title: problemTitleNotFound, Detail: "Không tìm thấy khoản vay trong tài khoản."})
	case errors.Is(err, obligationrepo.ErrObligationConflict):
		Fail(c, http.StatusConflict, Problem{Code: "version_conflict", Title: "Conflict", Detail: "Khoản vay đã thay đổi; hãy tải lại trước khi sửa."})
	default:
		obligationFailure(c)
	}
}

func obligationFailure(c *gin.Context) {
	Fail(c, http.StatusInternalServerError, Problem{Code: "obligation_failed", Title: problemTitleInternalServer, Detail: "Không xử lý được khoản vay."})
}

func obligationUnavailable(c *gin.Context) {
	Fail(c, http.StatusServiceUnavailable, Problem{Code: "obligation_unavailable", Title: problemTitleInternalServer, Detail: "Dịch vụ khoản vay chưa sẵn sàng."})
}
