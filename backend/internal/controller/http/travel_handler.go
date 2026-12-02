package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	travelrepo "github.com/mypocket/backend/internal/repository"
)

type TravelHandler struct {
	Events travelrepo.TravelRepository
}

type travelEventInput struct {
	// ID lets an offline client choose the event id so later queued writes can refer to it.
	ID          *string `json:"id"`
	Name        string  `json:"name"`
	Context     *string `json:"context"`
	StartsOn    *string `json:"starts_on"`
	EndsOn      *string `json:"ends_on"`
	WalletID    *string `json:"wallet_id" extensions:"x-nullable"`
	Active      *bool   `json:"active"`
	IconKey     *string `json:"icon_key" extensions:"x-nullable"`
	walletIDSet bool
	iconKeySet  bool
}

func (input *travelEventInput) UnmarshalJSON(data []byte) error {
	type wire travelEventInput
	var decoded wire
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*input = travelEventInput(decoded)
	_, input.walletIDSet = fields["wallet_id"]
	_, input.iconKeySet = fields["icon_key"]
	return nil
}

func (r *Router) RegisterTravelRoutes(h *TravelHandler) {
	g := r.Engine.Group("/api/v1/travel/events")
	g.Use(r.AuthMiddleware.RequireAuth)
	g.GET("", h.List)
	g.POST("", h.Create)
	g.PATCH("/:id", h.Update)
	g.DELETE("/:id", h.Delete)
	g.GET("/:id/transactions", h.Ledger)
	g.POST("/:id/complete", h.Complete)
	g.POST("/:id/reopen", h.Reopen)
	g.POST("/:id/activate", h.Activate)
	g.POST("/:id/deactivate", h.Deactivate)
}

// ListTravelEvents godoc
// @Summary List travel events
// @Tags Travel
// @Produce json
// @Security BearerAuth
// @Success 200 {array} entity.TravelEvent
// @Router /api/v1/travel/events [get]
func (h *TravelHandler) List(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	rows, err := h.Events.List(owner)
	if err != nil {
		travelFailure(c)
		return
	}
	OK(c, rows)
}

// CreateTravelEvent godoc
// @Summary Create a travel event
// @Tags Travel
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param event body travelEventInput true "Travel event"
// @Description An optional "id" (UUID) lets an offline client choose the event id; repeating the same create returns 200 with the stored event, a different body for the same id returns 409.
// @Success 201 {object} entity.TravelEvent
// @Success 200 {object} entity.TravelEvent
// @Failure 400 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/travel/events [post]
func (h *TravelHandler) Create(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	input, startsOn, endsOn, valid := bindTravelEvent(c, false, nil)
	if !valid {
		return
	}
	active := false
	if input.Active != nil {
		active = *input.Active
	}
	id := uuid.NewString()
	if input.ID != nil {
		parsed, err := uuid.Parse(strings.TrimSpace(*input.ID))
		if err != nil {
			transactionBadRequest(c, "Mã chuyến không hợp lệ.")
			return
		}
		id = parsed.String()
		if existing, err := h.Events.Find(owner, id); err == nil && existing != nil {
			if sameTravelCreate(existing, input, startsOn, endsOn) {
				OK(c, existing) // replay of a create that already landed
				return
			}
			travelConflict(c)
			return
		}
	}
	event := &entity.TravelEvent{ID: id, OwnerID: owner, WalletID: normalizeOptional(input.WalletID), Name: input.Name, Context: normalizeOptional(input.Context), StartsOn: startsOn, EndsOn: endsOn, Active: active, IconKey: normalizeOptional(input.IconKey)}
	if err := h.Events.Create(owner, event); err != nil {
		travelMapError(c, err)
		return
	}
	Created(c, event)
}

// UpdateTravelEvent godoc
// @Summary Update a travel event
// @Tags Travel
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Param event body travelEventInput true "Travel event"
// @Success 200 {object} entity.TravelEvent
// @Failure 400 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id} [patch]
func (h *TravelHandler) Update(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	current, err := h.Events.Find(owner, strings.TrimSpace(c.Param("id")))
	if err != nil {
		travelNotFound(c)
		return
	}
	input, startsOn, endsOn, valid := bindTravelEvent(c, true, current)
	if !valid {
		return
	}
	updated, err := h.Events.Update(owner, current.ID, travelrepo.TravelUpdate{Name: input.Name, Context: normalizeOptional(input.Context), StartsOn: startsOn, EndsOn: endsOn, WalletID: normalizeOptional(input.WalletID), WalletIDSet: input.walletIDSet, IconKey: normalizeOptional(input.IconKey), IconKeySet: input.iconKeySet})
	if err != nil {
		travelMapError(c, err)
		return
	}
	OK(c, updated)
}

// DeleteTravelEvent godoc
// @Summary Delete a travel event and clear its transaction links
// @Tags Travel
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Success 204
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id} [delete]
func (h *TravelHandler) Delete(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	if err := h.Events.Delete(owner, strings.TrimSpace(c.Param("id"))); err != nil {
		travelMapError(c, err)
		return
	}
	NoContent(c)
}

// ActivateTravelEvent godoc
// @Summary Activate one travel event
// @Tags Travel
// @Produce json
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Success 200 {object} entity.TravelEvent
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id}/activate [post]
func (h *TravelHandler) Activate(c *gin.Context) { h.setActive(c, true) }

// DeactivateTravelEvent godoc
// @Summary Deactivate a travel event
// @Tags Travel
// @Produce json
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Success 200 {object} entity.TravelEvent
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id}/deactivate [post]
func (h *TravelHandler) Deactivate(c *gin.Context) { h.setActive(c, false) }

// TravelEventLedger godoc
// @Summary Trip detail: totals and the transactions linked to one event
// @Tags Travel
// @Produce json
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Success 200 {object} travelrepo.TravelLedger
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id}/transactions [get]
func (h *TravelHandler) Ledger(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	ledger, err := h.Events.Ledger(owner, strings.TrimSpace(c.Param("id")))
	if err != nil {
		travelMapError(c, err)
		return
	}
	OK(c, ledger)
}

// CompleteTravelEvent godoc
// @Summary Mark a travel event completed (stops auto-linking, deactivates it)
// @Tags Travel
// @Produce json
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Success 200 {object} entity.TravelEvent
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id}/complete [post]
func (h *TravelHandler) Complete(c *gin.Context) { h.setCompleted(c, true) }

// ReopenTravelEvent godoc
// @Summary Reopen a completed travel event
// @Tags Travel
// @Produce json
// @Security BearerAuth
// @Param id path string true "Travel event ID"
// @Success 200 {object} entity.TravelEvent
// @Failure 404 {object} Problem
// @Router /api/v1/travel/events/{id}/reopen [post]
func (h *TravelHandler) Reopen(c *gin.Context) { h.setCompleted(c, false) }

func (h *TravelHandler) setCompleted(c *gin.Context, completed bool) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	row, err := h.Events.SetCompleted(owner, strings.TrimSpace(c.Param("id")), completed)
	if err != nil {
		travelMapError(c, err)
		return
	}
	OK(c, row)
}

func (h *TravelHandler) setActive(c *gin.Context, active bool) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Events == nil {
		travelUnavailable(c)
		return
	}
	row, err := h.Events.SetActive(owner, strings.TrimSpace(c.Param("id")), active)
	if err != nil {
		travelMapError(c, err)
		return
	}
	OK(c, row)
}

func bindTravelEvent(c *gin.Context, update bool, current *entity.TravelEvent) (travelEventInput, *entity.CalendarDate, *entity.CalendarDate, bool) {
	var input travelEventInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return travelEventInput{}, nil, nil, false
	}
	if update && current != nil {
		if strings.TrimSpace(input.Name) == "" {
			input.Name = current.Name
		}
		if input.Context == nil {
			input.Context = current.Context
		}
		if input.StartsOn == nil && current.StartsOn != nil {
			value := current.StartsOn.String()
			input.StartsOn = &value
		}
		if input.EndsOn == nil && current.EndsOn != nil {
			value := current.EndsOn.String()
			input.EndsOn = &value
		}
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" {
		transactionBadRequest(c, "Tên chuyến là bắt buộc.")
		return travelEventInput{}, nil, nil, false
	}
	starts, ends, valid := parseTravelDates(input.StartsOn, input.EndsOn)
	if !valid {
		transactionBadRequest(c, "Ngày chuyến phải có định dạng YYYY-MM-DD và ngày kết thúc không trước ngày bắt đầu.")
		return travelEventInput{}, nil, nil, false
	}
	return input, starts, ends, true
}

func parseTravelDates(startsRaw, endsRaw *string) (*entity.CalendarDate, *entity.CalendarDate, bool) {
	var starts, ends *entity.CalendarDate
	if startsRaw != nil && strings.TrimSpace(*startsRaw) != "" {
		parsed, err := entity.ParseCalendarDate(strings.TrimSpace(*startsRaw))
		if err != nil {
			return nil, nil, false
		}
		starts = &parsed
	}
	if endsRaw != nil && strings.TrimSpace(*endsRaw) != "" {
		parsed, err := entity.ParseCalendarDate(strings.TrimSpace(*endsRaw))
		if err != nil {
			return nil, nil, false
		}
		ends = &parsed
	}
	if starts != nil && ends != nil && ends.Time.Before(starts.Time) {
		return nil, nil, false
	}
	return starts, ends, true
}

func travelMapError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, travelrepo.ErrTravelNotFound):
		travelNotFound(c)
	case errors.Is(err, travelrepo.ErrTravelInvalid):
		transactionBadRequest(c, "Thông tin chuyến chưa hợp lệ.")
	case errors.Is(err, travelrepo.ErrTravelConflict):
		travelConflict(c)
	case errors.Is(err, travelrepo.ErrTravelCompleted):
		Fail(c, http.StatusConflict, Problem{Code: "travel_event_completed", Title: problemTitleBadRequest, Detail: "Chuyến đã hoàn tất; hãy mở lại trước khi bật."})
	case errors.Is(err, travelrepo.ErrTravelTransaction):
		transactionBadRequest(c, "Giao dịch không hỗ trợ liên kết chuyến.")
	default:
		travelFailure(c)
	}
}

func travelNotFound(c *gin.Context) {
	Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Không tìm thấy chuyến."})
}

func travelFailure(c *gin.Context) {
	Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "Không xử lý được Travel Mode."})
}

func travelUnavailable(c *gin.Context) {
	Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "Travel Mode chưa được cấu hình."})
}

func travelConflict(c *gin.Context) {
	Fail(c, http.StatusConflict, Problem{Code: "travel_event_conflict", Title: problemTitleBadRequest, Detail: "Mã chuyến đã được dùng cho một chuyến khác."})
}

// sameTravelCreate reports whether a repeated create carries the same fields as the stored event.
func sameTravelCreate(stored *entity.TravelEvent, input travelEventInput, startsOn, endsOn *entity.CalendarDate) bool {
	text := func(a, b *string) bool {
		x, y := "", ""
		if a != nil {
			x = *a
		}
		if b != nil {
			y = *b
		}
		return x == y
	}
	date := func(a, b *entity.CalendarDate) bool {
		if a == nil || a.IsZero() {
			return b == nil || b.IsZero()
		}
		return b != nil && !b.IsZero() && a.String() == b.String()
	}
	return stored.Name == input.Name && text(stored.Context, normalizeOptional(input.Context)) &&
		text(stored.WalletID, normalizeOptional(input.WalletID)) && text(stored.IconKey, normalizeOptional(input.IconKey)) &&
		date(stored.StartsOn, startsOn) && date(stored.EndsOn, endsOn)
}
