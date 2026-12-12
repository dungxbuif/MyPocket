package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
	"github.com/mypocket/backend/internal/usecase"
)

const (
	dailyReminderInvalidCode              = "DAILY_REMINDER_INVALID"
	dailyReminderSenderNotConfiguredCode  = "DAILY_REMINDER_SENDER_NOT_CONFIGURED"
	dailyReminderDeliveryUnavailableCode  = "DAILY_REMINDER_DELIVERY_UNAVAILABLE"
	dailyReminderSubscriptionRequiredCode = "DAILY_REMINDER_SUBSCRIPTION_REQUIRED"
	dailyReminderLoadFailedCode           = "DAILY_REMINDER_LOAD_FAILED"
	dailyReminderSaveFailedCode           = "DAILY_REMINDER_SAVE_FAILED"
	webPushEndpointInvalidCode            = "WEB_PUSH_ENDPOINT_INVALID"
	webPushSubscriptionInvalidCode        = "WEB_PUSH_SUBSCRIPTION_INVALID"
	webPushSubscriptionNotFoundCode       = "WEB_PUSH_SUBSCRIPTION_NOT_FOUND"
)

type DailyReminderHandler struct {
	Service *usecase.DailyReminderService
}

// GetDailyReminder godoc
// @Summary Read the owner's daily reminder preference and Web Push capability
// @Tags Notifications
// @Produce json
// @Security BearerAuth
// @Success 200 {object} Response{data=usecase.DailyReminderStatus}
// @Failure 401 {object} Problem
// @Failure 500 {object} Problem
// @Router /api/v1/notifications/daily-reminder [get]
func (h *DailyReminderHandler) GetDailyReminder(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	owner, ok := walletOwner(c)
	if !ok {
		dailyReminderUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil {
		dailyReminderUnavailable(c)
		return
	}
	status, err := h.Service.Status(c.Request.Context(), owner)
	if err != nil {
		dailyReminderFailure(c, err, dailyReminderLoadFailedCode)
		return
	}
	OK(c, status)
}

// UpdateDailyReminder godoc
// @Summary Enable or disable the owner's daily reminder
// @Description Enabling requires a configured Web Push sender, available delivery and at least one active owner subscription.
// @Tags Notifications
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param reminder body usecase.DailyReminderPreferenceInput true "Enabled state and minute since local midnight (0-1439)"
// @Success 200 {object} Response{data=usecase.DailyReminderStatus}
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/notifications/daily-reminder [put]
func (h *DailyReminderHandler) UpdateDailyReminder(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		dailyReminderUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil {
		dailyReminderUnavailable(c)
		return
	}
	var input usecase.DailyReminderPreferenceInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: dailyReminderInvalidCode, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	status, err := h.Service.UpdatePreference(c.Request.Context(), owner, input)
	if err != nil {
		dailyReminderFailure(c, err, dailyReminderSaveFailedCode)
		return
	}
	OK(c, status)
}

// RegisterWebPushSubscription godoc
// @Summary Register or refresh the current browser Web Push subscription
// @Description The endpoint must be HTTPS on a documented push service host. Endpoint and key material are stored server-side and never returned.
// @Tags Notifications
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param subscription body usecase.WebPushSubscriptionInput true "Browser PushSubscription"
// @Success 200 {object} Response{data=usecase.DailyReminderSubscriptionSummary}
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Router /api/v1/notifications/web-push-subscriptions [post]
func (h *DailyReminderHandler) RegisterWebPushSubscription(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		dailyReminderUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil {
		dailyReminderUnavailable(c)
		return
	}
	var input usecase.WebPushSubscriptionInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: webPushSubscriptionInvalidCode, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	input.UserAgent = c.Request.UserAgent()
	summary, err := h.Service.RegisterSubscription(c.Request.Context(), owner, input)
	if err != nil {
		dailyReminderFailure(c, err, dailyReminderSaveFailedCode)
		return
	}
	OK(c, summary)
}

// RevokeWebPushSubscription godoc
// @Summary Revoke one Web Push subscription owned by the authenticated owner
// @Tags Notifications
// @Produce json
// @Security BearerAuth
// @Param id path string true "Web Push subscription ID"
// @Success 204
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/notifications/web-push-subscriptions/{id} [delete]
func (h *DailyReminderHandler) RevokeWebPushSubscription(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		dailyReminderUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil {
		dailyReminderUnavailable(c)
		return
	}
	if err := h.Service.RevokeSubscription(c.Request.Context(), owner, c.Param("id")); err != nil {
		dailyReminderFailure(c, err, dailyReminderSaveFailedCode)
		return
	}
	NoContent(c)
}

// RevokeAllWebPushSubscriptions godoc
// @Summary Revoke all Web Push subscriptions and disable the daily reminder
// @Description Account-level revocation for browsers that cannot confirm a local unsubscribe.
// @Tags Notifications
// @Produce json
// @Security BearerAuth
// @Success 200 {object} Response{data=usecase.WebPushRevocationResult}
// @Failure 401 {object} Problem
// @Router /api/v1/notifications/web-push-subscriptions [delete]
func (h *DailyReminderHandler) RevokeAllWebPushSubscriptions(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		dailyReminderUnauthorized(c)
		return
	}
	if h == nil || h.Service == nil {
		dailyReminderUnavailable(c)
		return
	}
	revoked, err := h.Service.RevokeAllSubscriptions(c.Request.Context(), owner)
	if err != nil {
		dailyReminderFailure(c, err, dailyReminderSaveFailedCode)
		return
	}
	OK(c, usecase.WebPushRevocationResult{Revoked: revoked})
}

func dailyReminderUnauthorized(c *gin.Context) {
	Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: "chưa đăng nhập"})
}

func dailyReminderUnavailable(c *gin.Context) {
	Fail(c, http.StatusServiceUnavailable, Problem{Code: dailyReminderLoadFailedCode, Title: problemTitleInternalServer, Detail: "tính năng nhắc ghi chi tiêu chưa sẵn sàng"})
}

func dailyReminderFailure(c *gin.Context, err error, fallbackCode string) {
	switch {
	case errors.Is(err, entity.ErrDailyReminderMinuteInvalid), errors.Is(err, usecase.ErrDailyReminderInvalid):
		Fail(c, http.StatusBadRequest, Problem{Code: dailyReminderInvalidCode, Title: problemTitleBadRequest, Detail: "phút nhắc phải nằm trong khoảng 0 đến 1439"})
	case errors.Is(err, usecase.ErrWebPushEndpointInvalid):
		Fail(c, http.StatusBadRequest, Problem{Code: webPushEndpointInvalidCode, Title: problemTitleBadRequest, Detail: "địa chỉ đẩy không hợp lệ"})
	case errors.Is(err, usecase.ErrWebPushSubscriptionInvalid):
		Fail(c, http.StatusBadRequest, Problem{Code: webPushSubscriptionInvalidCode, Title: problemTitleBadRequest, Detail: "khóa đăng ký đẩy không hợp lệ"})
	case errors.Is(err, usecase.ErrDailyReminderSenderNotConfigured):
		Fail(c, http.StatusConflict, Problem{Code: dailyReminderSenderNotConfiguredCode, Title: "Conflict", Detail: "máy chủ chưa cấu hình dịch vụ gửi nhắc"})
	case errors.Is(err, usecase.ErrDailyReminderDeliveryUnavailable):
		Fail(c, http.StatusConflict, Problem{Code: dailyReminderDeliveryUnavailableCode, Title: "Conflict", Detail: "dịch vụ gửi nhắc chưa sẵn sàng"})
	case errors.Is(err, usecase.ErrDailyReminderSubscriptionRequired):
		Fail(c, http.StatusConflict, Problem{Code: dailyReminderSubscriptionRequiredCode, Title: "Conflict", Detail: "cần đăng ký trình duyệt nhận nhắc trước khi bật"})
	case errors.Is(err, repository.ErrNotFound):
		Fail(c, http.StatusNotFound, Problem{Code: webPushSubscriptionNotFoundCode, Title: problemTitleNotFound, Detail: "không tìm thấy đăng ký nhận nhắc"})
	default:
		Fail(c, http.StatusInternalServerError, Problem{Code: fallbackCode, Title: problemTitleInternalServer, Detail: "không thể xử lý nhắc ghi chi tiêu"})
	}
}
