package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/mypocket/backend/internal/entity"
)

// The trip detail shows totals and the linked rows; completing stops auto-linking.
func TestTravelLedgerTotalsAndCompletion(t *testing.T) {
	f := newMCPParityFixture(t)
	created := f.rest(t, "POST", "/api/v1/travel/events", map[string]any{"name": "Đà Lạt", "icon_key": "airplane", "active": true}, f.jwt, "")
	if created.Code != 201 {
		t.Fatalf("create event=%d %s", created.Code, created.Body.String())
	}
	var event struct {
		Data entity.TravelEvent `json:"data"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &event); err != nil {
		t.Fatal(err)
	}
	if event.Data.IconKey == nil || *event.Data.IconKey != "airplane" {
		t.Fatalf("icon lost: %+v", event.Data)
	}

	// Active event auto-links the next expense.
	autoLinked := func(amount int64) map[string]any {
		args := f.transactionArgs(amount)
		delete(args, "auto_link_travel")
		return args
	}
	if r := f.rest(t, "POST", "/api/v1/transactions", autoLinked(7000), f.jwt, ""); r.Code != 201 {
		t.Fatalf("create transaction=%d %s", r.Code, r.Body.String())
	}
	ledger := func() (out struct {
		Data struct {
			Event        entity.TravelEvent   `json:"event"`
			ExpenseTotal int64                `json:"expense_total"`
			Transactions []entity.Transaction `json:"transactions"`
		} `json:"data"`
	}) {
		r := f.rest(t, "GET", "/api/v1/travel/events/"+event.Data.ID+"/transactions", nil, f.jwt, "")
		if r.Code != 200 {
			t.Fatalf("ledger=%d %s", r.Code, r.Body.String())
		}
		if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	got := ledger()
	if len(got.Data.Transactions) != 1 || got.Data.ExpenseTotal != 7000 || got.Data.Event.SpentTotal != 7000 || got.Data.Event.TransactionCount != 1 {
		t.Fatalf("unexpected ledger: %+v", got.Data)
	}

	filtered := f.rest(t, "GET", "/api/v1/transactions?travel_event_id="+event.Data.ID, nil, f.jwt, "")
	var list struct {
		Data []entity.Transaction `json:"data"`
	}
	if err := json.Unmarshal(filtered.Body.Bytes(), &list); err != nil || filtered.Code != 200 || len(list.Data) != 1 {
		t.Fatalf("travel_event_id filter=%d %s", filtered.Code, filtered.Body.String())
	}

	// Completed: deactivated, cannot be re-activated, no more auto-link; ledger stays.
	if r := f.rest(t, "POST", "/api/v1/travel/events/"+event.Data.ID+"/complete", nil, f.jwt, ""); r.Code != 200 {
		t.Fatalf("complete=%d %s", r.Code, r.Body.String())
	}
	if r := f.rest(t, "POST", "/api/v1/travel/events/"+event.Data.ID+"/activate", nil, f.jwt, ""); r.Code != 409 {
		t.Fatalf("activate completed=%d %s", r.Code, r.Body.String())
	}
	if r := f.rest(t, "POST", "/api/v1/transactions", autoLinked(3000), f.jwt, ""); r.Code != 201 {
		t.Fatalf("create after complete=%d %s", r.Code, r.Body.String())
	}
	after := ledger()
	if len(after.Data.Transactions) != 1 || after.Data.Event.CompletedAt == nil || after.Data.Event.Active {
		t.Fatalf("completed event kept linking or lost state: %+v", after.Data)
	}
	if r := f.rest(t, "POST", "/api/v1/travel/events/"+event.Data.ID+"/reopen", nil, f.jwt, ""); r.Code != 200 {
		t.Fatalf("reopen=%d %s", r.Code, r.Body.String())
	}
	if missing := f.rest(t, "GET", "/api/v1/travel/events/does-not-exist/transactions", nil, f.jwt, ""); missing.Code != 404 {
		t.Fatalf("missing ledger=%d", missing.Code)
	}
}
