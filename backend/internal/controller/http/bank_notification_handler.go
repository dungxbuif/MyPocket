package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
	"github.com/mypocket/backend/internal/usecase"
	"gorm.io/gorm"
)

type BankNotificationImportHandler struct {
	Imports          repository.BankNotificationImportRepository
	Delegations      *usecase.AssistantDelegationService
	AutomaticEnabled bool
}

type bankNotificationDeviceAuthorityInput struct {
	TTLSeconds int `json:"ttl_seconds"`
}

type bankNotificationDeviceAuthorityOutput struct {
	ID                string     `json:"id"`
	Secret            string     `json:"secret"`
	AllowedOperations []string   `json:"allowed_operations"`
	ExpiresAt         *time.Time `json:"expires_at,omitempty"`
}

const bankNotificationDeviceAuthorityOperation = "POST /api/v1/notification-imports"

func sessionOwner(c *gin.Context) (string, bool) {
	principal, ok := advisorPrincipalFromContext(c)
	return principal.OwnerID, ok && principal.CredentialKind == "session" && strings.TrimSpace(principal.OwnerID) != ""
}

type bankNotificationImportInput struct {
	RequestID         string     `json:"request_id" binding:"required"`
	SourceApplication string     `json:"source_application" binding:"required"`
	AccountIdentifier string     `json:"account_identifier"`
	NotificationText  string     `json:"notification_text" binding:"required"`
	Mode              string     `json:"mode"`
	WalletID          *string    `json:"wallet_id"`
	CategoryID        *string    `json:"category_id"`
	IncludedInReports *bool      `json:"included_in_reports"`
	OccurredAt        *time.Time `json:"occurred_at"`
}

type bankNotificationApprovalInput struct {
	WalletID          *string `json:"wallet_id"`
	CategoryID        *string `json:"category_id"`
	IncludedInReports *bool   `json:"included_in_reports"`
}

type bankNotificationMappingInput struct {
	SourceApplication string `json:"source_application" binding:"required"`
	AccountIdentifier string `json:"account_identifier" binding:"required"`
	WalletID          string `json:"wallet_id" binding:"required"`
	CategoryID        string `json:"category_id" binding:"required"`
	Mode              string `json:"mode"`
	IncludedInReports *bool  `json:"included_in_reports"`
}

func (r *Router) RegisterBankNotificationImportRoutes(h *BankNotificationImportHandler) {
	g := r.Engine.Group("/api/v1/notification-imports")
	g.Use(r.AuthMiddleware.RequireAuth)
	g.POST("/device-authority", h.CreateDeviceAuthority)
	g.DELETE("/device-authority/:id", h.RevokeDeviceAuthority)
	g.GET("/mappings", h.ListMappings)
	g.POST("/mappings", h.UpsertMapping)
	g.DELETE("/mappings/:id", h.DeleteMapping)
	g.GET("", h.List)
	g.POST("", h.Submit)
	g.POST("/:id/approve", h.Approve)
	g.POST("/:id/reject", h.Reject)
}

// CreateDeviceAuthority godoc
// @Summary Issue a separately revocable device credential for notification ingestion
// @Tags NotificationImports
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param request body bankNotificationDeviceAuthorityInput false "Optional bounded TTL"
// @Success 201 {object} bankNotificationDeviceAuthorityOutput
// @Failure 400 {object} Problem
// @Router /api/v1/notification-imports/device-authority [post]
func (h *BankNotificationImportHandler) CreateDeviceAuthority(c *gin.Context) {
	owner, ok := sessionOwner(c)
	if !ok || h == nil || h.Delegations == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	var input bankNotificationDeviceAuthorityInput
	if c.Request.ContentLength != 0 && c.ShouldBindJSON(&input) != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: "BANK_NOTIFICATION_AUTHORITY_INVALID", Title: problemTitleBadRequest, Detail: "thời hạn quyền nhập không hợp lệ"})
		return
	}
	const (
		defaultAuthorityTTL = 30 * 24 * time.Hour
		maxAuthorityTTL     = 90 * 24 * time.Hour
	)
	ttl := defaultAuthorityTTL
	if input.TTLSeconds != 0 {
		if input.TTLSeconds < int(time.Hour/time.Second) || input.TTLSeconds > int(maxAuthorityTTL/time.Second) {
			if input.TTLSeconds > int(maxAuthorityTTL/time.Second) {
				Fail(c, http.StatusBadRequest, Problem{Code: "BANK_NOTIFICATION_AUTHORITY_INVALID", Title: problemTitleBadRequest, Detail: "thời hạn tối đa là 90 ngày"})
				return
			}
			Fail(c, http.StatusBadRequest, Problem{Code: "BANK_NOTIFICATION_AUTHORITY_INVALID", Title: problemTitleBadRequest, Detail: "thời hạn tối thiểu là 1 giờ"})
			return
		}
		ttl = time.Duration(input.TTLSeconds) * time.Second
	}
	created, err := h.Delegations.CreateScoped(c.Request.Context(), owner, ttl, []string{bankNotificationDeviceAuthorityOperation})
	if err != nil {
		Fail(c, http.StatusInternalServerError, Problem{Code: "BANK_NOTIFICATION_AUTHORITY_CREATE_FAILED", Title: problemTitleInternalServer, Detail: "không thể cấp quyền nhập thông báo"})
		return
	}
	Created(c, bankNotificationDeviceAuthorityOutput{ID: created.Delegation.ID, Secret: created.Secret, AllowedOperations: created.Delegation.AllowedOperations, ExpiresAt: created.Delegation.ExpiresAt})
}

// RevokeDeviceAuthority godoc
// @Summary Revoke a notification-ingestion device credential
// @Tags NotificationImports
// @Produce json
// @Security BearerAuth
// @Param id path string true "Device authority ID"
// @Success 204
// @Failure 404 {object} Problem
// @Router /api/v1/notification-imports/device-authority/{id} [delete]
func (h *BankNotificationImportHandler) RevokeDeviceAuthority(c *gin.Context) {
	owner, ok := sessionOwner(c)
	if !ok || h == nil || h.Delegations == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	if err := h.Delegations.RevokeScoped(c.Request.Context(), owner, c.Param("id"), bankNotificationDeviceAuthorityOperation); err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			Fail(c, http.StatusNotFound, Problem{Code: "BANK_NOTIFICATION_AUTHORITY_NOT_FOUND", Title: problemTitleNotFound, Detail: "không tìm thấy quyền nhập"})
			return
		}
		Fail(c, http.StatusInternalServerError, Problem{Code: "BANK_NOTIFICATION_AUTHORITY_REVOKE_FAILED", Title: problemTitleInternalServer, Detail: "không thể thu hồi quyền nhập"})
		return
	}
	NoContent(c)
}

// SubmitBankNotificationImport godoc
// @Summary Submit a bank notification for review or automatic import
// @Tags NotificationImports
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param Idempotency-Key header string true "Stable retry key"
// @Param request body bankNotificationImportInput true "Bank notification"
// @Success 201 {object} entity.BankNotificationImport
// @Failure 400 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/notification-imports [post]
func (h *BankNotificationImportHandler) Submit(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	var input bankNotificationImportInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: "BANK_NOTIFICATION_INVALID", Title: problemTitleBadRequest, Detail: "nội dung thông báo không hợp lệ"})
		return
	}
	if input.Mode == entity.BankImportModeAutomatic && !h.AutomaticEnabled {
		bankNotificationError(c, repository.ErrBankImportAutomaticDisabled)
		return
	}
	row, replayed, err := h.Imports.SubmitBankNotification(owner, repository.BankNotificationImportInput{
		RequestID: input.RequestID, SourceApplication: input.SourceApplication, AccountIdentifier: input.AccountIdentifier,
		NotificationText: input.NotificationText, Mode: input.Mode, WalletID: input.WalletID, CategoryID: input.CategoryID,
		IncludedInReports: input.IncludedInReports, OccurredAt: input.OccurredAt,
	}, c.GetHeader("Idempotency-Key"), c.GetHeader("X-Request-Hash"))
	if err != nil {
		bankNotificationError(c, err)
		return
	}
	if replayed {
		c.Header("X-Idempotent-Replay", "true")
	}
	if row.Status == entity.BankImportPendingReview {
		Created(c, row)
		return
	}
	if row.Status == entity.BankImportDuplicate {
		OK(c, row)
		return
	}
	Created(c, row)
}

// ListBankNotificationImports godoc
// @Summary List bank notification imports waiting for review or already committed
// @Tags NotificationImports
// @Produce json
// @Security BearerAuth
// @Param limit query int false "Maximum rows (1-100)"
// @Success 200 {array} entity.BankNotificationImport
// @Router /api/v1/notification-imports [get]
func (h *BankNotificationImportHandler) List(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	limit, _ := strconv.Atoi(c.Query("limit"))
	rows, err := h.Imports.ListBankNotificationImports(owner, limit)
	if err != nil {
		Fail(c, http.StatusInternalServerError, Problem{Code: "BANK_NOTIFICATION_LIST_FAILED", Title: problemTitleInternalServer, Detail: "không đọc được thông báo ngân hàng"})
		return
	}
	OK(c, rows)
}

// ApproveBankNotification godoc
// @Summary Approve a pending bank notification and create its ledger transaction
// @Tags NotificationImports
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param Idempotency-Key header string true "Stable retry key"
// @Param id path string true "Import ID"
// @Param request body bankNotificationApprovalInput false "Optional wallet/category overrides"
// @Success 200 {object} entity.BankNotificationImport
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/notification-imports/{id}/approve [post]
func (h *BankNotificationImportHandler) Approve(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	var input bankNotificationApprovalInput
	if c.Request.ContentLength != 0 && c.ShouldBindJSON(&input) != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: "BANK_NOTIFICATION_APPROVAL_INVALID", Title: problemTitleBadRequest, Detail: "thông tin duyệt không hợp lệ"})
		return
	}
	row, replayed, err := h.Imports.ApproveBankNotification(owner, c.Param("id"), input.WalletID, input.CategoryID, input.IncludedInReports, c.GetHeader("Idempotency-Key"), c.GetHeader("X-Request-Hash"))
	if err != nil {
		bankNotificationError(c, err)
		return
	}
	if replayed {
		c.Header("X-Idempotent-Replay", "true")
	}
	OK(c, row)
}

// RejectBankNotification godoc
// @Summary Reject a pending bank notification without changing the ledger
// @Tags NotificationImports
// @Produce json
// @Security BearerAuth
// @Param id path string true "Import ID"
// @Success 200 {object} entity.BankNotificationImport
// @Failure 404 {object} Problem
// @Router /api/v1/notification-imports/{id}/reject [post]
func (h *BankNotificationImportHandler) Reject(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	row, err := h.Imports.RejectBankNotification(owner, c.Param("id"))
	if err != nil {
		bankNotificationError(c, err)
		return
	}
	OK(c, row)
}

// ListBankNotificationMappings godoc
// @Summary List owner-scoped bank notification mappings
// @Tags NotificationImports
// @Produce json
// @Security BearerAuth
// @Success 200 {array} entity.BankNotificationMapping
// @Router /api/v1/notification-imports/mappings [get]
func (h *BankNotificationImportHandler) ListMappings(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	rows, err := h.Imports.ListBankNotificationMappings(owner)
	if err != nil {
		Fail(c, http.StatusInternalServerError, Problem{Code: "BANK_NOTIFICATION_MAPPING_LIST_FAILED", Title: problemTitleInternalServer, Detail: "không đọc được mapping"})
		return
	}
	OK(c, rows)
}

// UpsertBankNotificationMapping godoc
// @Summary Create or update an owner-scoped bank notification mapping
// @Tags NotificationImports
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param request body bankNotificationMappingInput true "Mapping"
// @Success 200 {object} entity.BankNotificationMapping
// @Router /api/v1/notification-imports/mappings [post]
func (h *BankNotificationImportHandler) UpsertMapping(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	var input bankNotificationMappingInput
	if c.ShouldBindJSON(&input) != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: "BANK_NOTIFICATION_MAPPING_INVALID", Title: problemTitleBadRequest, Detail: "mapping không hợp lệ"})
		return
	}
	included := true
	if input.IncludedInReports != nil {
		included = *input.IncludedInReports
	}
	row, err := h.Imports.UpsertBankNotificationMapping(owner, entity.BankNotificationMapping{SourceApplication: strings.TrimSpace(input.SourceApplication), AccountIdentifier: strings.TrimSpace(input.AccountIdentifier), WalletID: strings.TrimSpace(input.WalletID), CategoryID: strings.TrimSpace(input.CategoryID), Mode: input.Mode, IncludedInReports: included})
	if err != nil {
		bankNotificationError(c, err)
		return
	}
	OK(c, row)
}

// DeleteBankNotificationMapping godoc
// @Summary Delete an owner-scoped bank notification mapping
// @Tags NotificationImports
// @Produce json
// @Security BearerAuth
// @Param id path string true "Mapping ID"
// @Success 204
// @Failure 404 {object} Problem
// @Router /api/v1/notification-imports/mappings/{id} [delete]
func (h *BankNotificationImportHandler) DeleteMapping(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok || h == nil || h.Imports == nil {
		Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
		return
	}
	if err := h.Imports.DeleteBankNotificationMapping(owner, c.Param("id")); err != nil {
		bankNotificationError(c, err)
		return
	}
	NoContent(c)
}

func bankNotificationError(c *gin.Context, err error) {
	status, code, detail := http.StatusInternalServerError, "BANK_NOTIFICATION_FAILED", "không xử lý được thông báo ngân hàng"
	switch {
	case errors.Is(err, repository.ErrBankImportAutomaticDisabled):
		status, code, detail = http.StatusConflict, "BANK_NOTIFICATION_AUTOMATIC_DISABLED", "chế độ tự động chưa được bật sau khi hoàn tất kiểm thử thiết bị"
	case errors.Is(err, repository.ErrBankImportConflict):
		status, code, detail = http.StatusConflict, "BANK_NOTIFICATION_CONFLICT", "request_id đã được dùng cho nội dung khác"
	case errors.Is(err, repository.ErrBankImportNotFound), errors.Is(err, gorm.ErrRecordNotFound):
		status, code, detail = http.StatusNotFound, "BANK_NOTIFICATION_NOT_FOUND", "không tìm thấy bản ghi"
	case errors.Is(err, repository.ErrBankImportStateConflict):
		status, code, detail = http.StatusConflict, "BANK_NOTIFICATION_STATE_CONFLICT", "bản ghi không còn chờ duyệt"
	case errors.Is(err, repository.ErrBankImportMappingInvalid), errors.Is(err, repository.ErrBankImportWalletInvalid), errors.Is(err, repository.ErrBankImportCategoryInvalid), errors.Is(err, entity.ErrBankNotificationImportInvalid), errors.Is(err, entity.ErrBankNotificationAmbiguous):
		status, code, detail = http.StatusBadRequest, "BANK_NOTIFICATION_INVALID", "thông báo hoặc mapping chưa đủ dữ liệu"
	}
	Fail(c, status, Problem{Code: code, Title: http.StatusText(status), Detail: detail})
}
