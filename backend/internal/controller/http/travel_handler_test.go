package httpapi

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
)

type travelRepositoryStub struct {
	events   map[string]entity.TravelEvent
	activeID string
	linked   *string
}

func (s *travelRepositoryStub) List(string) ([]entity.TravelEvent, error) {
	rows := make([]entity.TravelEvent, 0, len(s.events))
	for _, row := range s.events {
		rows = append(rows, row)
	}
	return rows, nil
}
func (s *travelRepositoryStub) Find(_ string, id string) (*entity.TravelEvent, error) {
	row, ok := s.events[id]
	if !ok {
		return nil, repository.ErrTravelNotFound
	}
	return &row, nil
}
func (s *travelRepositoryStub) Active(_ string) (*entity.TravelEvent, error) {
	if s.activeID == "" {
		return nil, nil
	}
	row, ok := s.events[s.activeID]
	if !ok {
		return nil, repository.ErrTravelNotFound
	}
	return &row, nil
}
func (s *travelRepositoryStub) EligibleActive(_ string, walletID string) ([]entity.TravelEvent, error) {
	rows := []entity.TravelEvent{}
	for _, row := range s.events {
		if !row.Active || row.WalletID != nil && *row.WalletID != walletID {
			continue
		}
		rows = append(rows, row)
	}
	return rows, nil
}
func (s *travelRepositoryStub) Create(_ string, event *entity.TravelEvent) error {
	s.events[event.ID] = *event
	return nil
}
func (s *travelRepositoryStub) Update(_ string, id string, updates repository.TravelUpdate) (*entity.TravelEvent, error) {
	row, ok := s.events[id]
	if !ok {
		return nil, repository.ErrTravelNotFound
	}
	row.Name, row.Context, row.StartsOn, row.EndsOn = updates.Name, updates.Context, updates.StartsOn, updates.EndsOn
	if updates.WalletIDSet {
		row.WalletID = updates.WalletID
	}
	s.events[id] = row
	return &row, nil
}
func (s *travelRepositoryStub) Delete(_ string, id string) error {
	if _, ok := s.events[id]; !ok {
		return repository.ErrTravelNotFound
	}
	delete(s.events, id)
	if s.activeID == id {
		s.activeID = ""
	}
	return nil
}
func (s *travelRepositoryStub) SetActive(_ string, id string, active bool) (*entity.TravelEvent, error) {
	row, ok := s.events[id]
	if !ok {
		return nil, repository.ErrTravelNotFound
	}
	row.Active = active
	s.events[id] = row
	if active {
		s.activeID = id
	} else {
		s.activeID = ""
	}
	return &row, nil
}
func (s *travelRepositoryStub) Ledger(_ string, id string) (*repository.TravelLedger, error) {
	row, ok := s.events[id]
	if !ok {
		return nil, repository.ErrTravelNotFound
	}
	return &repository.TravelLedger{Event: row, Transactions: []entity.Transaction{}}, nil
}
func (s *travelRepositoryStub) SetCompleted(_ string, id string, completed bool) (*entity.TravelEvent, error) {
	row, ok := s.events[id]
	if !ok {
		return nil, repository.ErrTravelNotFound
	}
	if completed {
		now := time.Now()
		row.CompletedAt, row.Active = &now, false
	} else {
		row.CompletedAt = nil
	}
	s.events[id] = row
	return &row, nil
}
func (s *travelRepositoryStub) LinkTransaction(_ string, _ string, eventID *string) (*entity.Transaction, error) {
	s.linked = eventID
	return &entity.Transaction{TravelEventID: eventID}, nil
}

func travelTestRouter(handler *TravelHandler) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set(contextUserIDKey, "owner-1"); c.Next() })
	router.POST("/travel/events", handler.Create)
	router.POST("/travel/events/:id/activate", handler.Activate)
	router.PATCH("/travel/events/:id", handler.Update)
	return router
}

func TestTravelCreateParsesDateAndPreservesInactiveDefault(t *testing.T) {
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{}}
	request := httptest.NewRequest(http.MethodPost, "/travel/events", bytes.NewBufferString(`{"name":"Đà Lạt","starts_on":"2026-11-01","ends_on":"2026-11-05"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	travelTestRouter(&TravelHandler{Events: repo}).ServeHTTP(response, request)
	if response.Code != http.StatusCreated || len(repo.events) != 1 {
		t.Fatalf("unexpected create: status=%d body=%s events=%#v", response.Code, response.Body.String(), repo.events)
	}
	for _, event := range repo.events {
		if event.Active || event.StartsOn == nil || event.StartsOn.String() != "2026-11-01" {
			t.Fatalf("unexpected event: %#v", event)
		}
	}
}

func TestTravelActivateSwitchesActiveEvent(t *testing.T) {
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{
		"old": {ID: "old", OwnerID: "owner-1", Name: "Cũ", Active: true},
		"new": {ID: "new", OwnerID: "owner-1", Name: "Mới"},
	}, activeID: "old"}
	request := httptest.NewRequest(http.MethodPost, "/travel/events/new/activate", nil)
	response := httptest.NewRecorder()
	travelTestRouter(&TravelHandler{Events: repo}).ServeHTTP(response, request)
	if response.Code != http.StatusOK || repo.activeID != "new" || !repo.events["old"].Active || !repo.events["new"].Active {
		t.Fatalf("multiple active events failed: status=%d body=%s events=%#v", response.Code, response.Body.String(), repo.events)
	}
}

func TestTravelUpdatePreservesOrClearsWalletScopeExplicitly(t *testing.T) {
	walletID := "wallet-1"
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{
		"trip": {ID: "trip", OwnerID: "owner-1", Name: "Chuyến", WalletID: &walletID},
	}}
	for _, tc := range []struct {
		name string
		body string
		want *string
	}{
		{name: "omitted preserves", body: `{"name":"Mới"}`, want: &walletID},
		{name: "null clears", body: `{"name":"Mới","wallet_id":null}`, want: nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPatch, "/travel/events/trip", bytes.NewBufferString(tc.body))
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			travelTestRouter(&TravelHandler{Events: repo}).ServeHTTP(response, request)
			got := repo.events["trip"].WalletID
			if response.Code != http.StatusOK || (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
				t.Fatalf("wallet scope mismatch: status=%d body=%s got=%v want=%v", response.Code, response.Body.String(), got, tc.want)
			}
			if tc.want == nil {
				walletID = "wallet-1"
				repo.events["trip"] = entity.TravelEvent{ID: "trip", OwnerID: "owner-1", Name: "Chuyến", WalletID: &walletID}
			}
		})
	}
}

func TestEligibleActiveTravelEventsRequireExactlyOneMatchForAutoLink(t *testing.T) {
	wallet := "wallet-1"
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{
		"all":    {ID: "all", OwnerID: "owner-1", Name: "Tất cả", Active: true},
		"scoped": {ID: "scoped", OwnerID: "owner-1", Name: "Ví riêng", Active: true, WalletID: &wallet},
	}}
	rows, err := repo.EligibleActive("owner-1", wallet)
	if err != nil || len(rows) != 2 {
		t.Fatalf("expected two eligible events, got rows=%#v err=%v", rows, err)
	}
	if len(rows) == 1 {
		t.Fatalf("auto-link must remain unset when multiple events match")
	}
}

func TestCreateTransactionAutoAttachesActiveTravelEvent(t *testing.T) {
	transactions := &transactionRepositoryStub{}
	travel := &travelRepositoryStub{events: map[string]entity.TravelEvent{"trip": {ID: "trip", OwnerID: "owner-1", Name: "Chuyến", Active: true}}, activeID: "trip"}
	wallets := &transactionWalletRepositoryStub{wallets: map[string]entity.Wallet{"wallet": {ID: "wallet", OwnerID: "owner-1", Type: entity.WalletTypeBasic}}}
	request := httptest.NewRequest(http.MethodPost, "/transactions", bytes.NewBufferString(`{"wallet_id":"wallet","category_id":"category","type":"expense","amount":1000,"occurred_at":"2026-10-01T10:00:00+07:00"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router := transactionTestRouter(NewTransactionHandler(transactions, wallets, &transactionCategoryRepositoryStub{categories: []entity.Category{{ID: "category", Kind: entity.TransactionTypeExpense, IsActive: true}}}))
	transactionsHandler := NewTransactionHandler(transactions, wallets, &transactionCategoryRepositoryStub{categories: []entity.Category{{ID: "category", Kind: entity.TransactionTypeExpense, IsActive: true}}})
	transactionsHandler.Travel = travel
	router = transactionTestRouter(transactionsHandler)
	router.ServeHTTP(response, request)
	if response.Code != http.StatusCreated || transactions.created == nil || transactions.created.TravelEventID == nil || *transactions.created.TravelEventID != "trip" {
		t.Fatalf("active travel event was not attached: status=%d body=%s row=%#v", response.Code, response.Body.String(), transactions.created)
	}
}

func TestCreateTransactionLeavesTravelUnlinkedWhenMultipleEventsMatch(t *testing.T) {
	transactions := &transactionRepositoryStub{}
	wallets := &transactionWalletRepositoryStub{wallets: map[string]entity.Wallet{"wallet": {ID: "wallet", OwnerID: "owner-1", Type: entity.WalletTypeBasic}}}
	scopedWallet := "wallet"
	travel := &travelRepositoryStub{events: map[string]entity.TravelEvent{
		"all":    {ID: "all", OwnerID: "owner-1", Name: "Tất cả", Active: true},
		"scoped": {ID: "scoped", OwnerID: "owner-1", Name: "Ví", Active: true, WalletID: &scopedWallet},
	}}
	handler := NewTransactionHandler(transactions, wallets, &transactionCategoryRepositoryStub{categories: []entity.Category{{ID: "category", Kind: entity.TransactionTypeExpense, IsActive: true}}})
	handler.Travel = travel
	request := httptest.NewRequest(http.MethodPost, "/transactions", bytes.NewBufferString(`{"wallet_id":"wallet","category_id":"category","type":"expense","amount":1000}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	transactionTestRouter(handler).ServeHTTP(response, request)
	if response.Code != http.StatusCreated || transactions.created == nil || transactions.created.TravelEventID != nil {
		t.Fatalf("multiple matching events must remain unlinked: status=%d body=%s row=%#v", response.Code, response.Body.String(), transactions.created)
	}
}

func TestCreateTransactionRejectsTravelEventForAnotherWallet(t *testing.T) {
	transactions := &transactionRepositoryStub{}
	wallets := &transactionWalletRepositoryStub{wallets: map[string]entity.Wallet{"wallet-1": {ID: "wallet-1", OwnerID: "owner-1", Type: entity.WalletTypeBasic}}}
	walletID := "wallet-2"
	travel := &travelRepositoryStub{events: map[string]entity.TravelEvent{
		"trip": {ID: "trip", OwnerID: "owner-1", Name: "Ví khác", WalletID: &walletID},
	}}
	handler := NewTransactionHandler(transactions, wallets, &transactionCategoryRepositoryStub{categories: []entity.Category{{ID: "category", Kind: entity.TransactionTypeExpense, IsActive: true}}})
	handler.Travel = travel
	request := httptest.NewRequest(http.MethodPost, "/transactions", bytes.NewBufferString(`{"wallet_id":"wallet-1","category_id":"category","type":"expense","amount":1000,"travel_event_id":"trip"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	transactionTestRouter(handler).ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || transactions.created != nil {
		t.Fatalf("mismatched travel event should be rejected before write: status=%d body=%s row=%#v", response.Code, response.Body.String(), transactions.created)
	}
}

func TestTravelLinkStubKeepsClearSemantics(t *testing.T) {
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{}}
	if _, err := repo.Find("owner-1", "missing"); !errors.Is(err, repository.ErrTravelNotFound) {
		t.Fatalf("expected missing event error, got %v", err)
	}
	var cleared *string
	if _, err := repo.LinkTransaction("owner-1", "tx", cleared); err != nil || repo.linked != nil {
		t.Fatalf("expected clear link, err=%v linked=%v", err, repo.linked)
	}
}

func TestUpdateTransactionTravelClearsOrdinaryLink(t *testing.T) {
	transactions := &transactionRepositoryStub{}
	travel := &travelRepositoryStub{events: map[string]entity.TravelEvent{}}
	handler := NewTransactionHandler(transactions, &transactionWalletRepositoryStub{}, &transactionCategoryRepositoryStub{})
	handler.Travel = travel
	request := httptest.NewRequest(http.MethodPatch, "/transactions/tx-1/travel", bytes.NewBufferString(`{"event_id":null}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	transactionTestRouter(handler).ServeHTTP(response, request)
	if response.Code != http.StatusOK || travel.linked != nil {
		t.Fatalf("expected cleared travel link: status=%d body=%s linked=%v", response.Code, response.Body.String(), travel.linked)
	}
}

func postTravelCreate(router *gin.Engine, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPost, "/travel/events", bytes.NewBufferString(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func TestTravelCreateHonoursClientIDAndReplaysIdempotently(t *testing.T) {
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{}}
	router := travelTestRouter(&TravelHandler{Events: repo})
	const id = "7b0f3c3e-3f1d-4c1e-9a53-0a1d6c1f2b10"
	body := `{"id":"` + id + `","name":"Phú Quốc","starts_on":"2026-12-01","icon_key":"beach"}`
	if response := postTravelCreate(router, body); response.Code != http.StatusCreated || repo.events[id].Name != "Phú Quốc" {
		t.Fatalf("create with client id: status=%d body=%s", response.Code, response.Body.String())
	}
	if response := postTravelCreate(router, body); response.Code != http.StatusOK || len(repo.events) != 1 {
		t.Fatalf("replay must return the stored event without a second row: status=%d events=%d", response.Code, len(repo.events))
	}
	if response := postTravelCreate(router, `{"id":"`+id+`","name":"Khác"}`); response.Code != http.StatusConflict {
		t.Fatalf("same id with a different body must conflict, got %d", response.Code)
	}
	if response := postTravelCreate(router, `{"id":"not-a-uuid","name":"x"}`); response.Code != http.StatusBadRequest {
		t.Fatalf("malformed id must be rejected, got %d", response.Code)
	}
}

func TestTravelActivateCompletedEventIsAConflict(t *testing.T) {
	repo := &travelRepositoryStub{events: map[string]entity.TravelEvent{"done": {ID: "done", OwnerID: "owner-1", Name: "Xong"}}}
	handler := &TravelHandler{Events: &completedGuardStub{repo}}
	request := httptest.NewRequest(http.MethodPost, "/travel/events/done/activate", nil)
	response := httptest.NewRecorder()
	travelTestRouter(handler).ServeHTTP(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("activating a completed event must be 409, got %d", response.Code)
	}
}

type completedGuardStub struct{ *travelRepositoryStub }

func (s *completedGuardStub) SetActive(string, string, bool) (*entity.TravelEvent, error) {
	return nil, repository.ErrTravelCompleted
}
