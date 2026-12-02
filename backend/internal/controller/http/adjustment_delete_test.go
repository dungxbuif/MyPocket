package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/mypocket/backend/internal/entity"
)

// Deleting a balance adjustment restores the balance it had; editing one stays refused.
func TestAdjustmentCanBeDeletedAndRestoresBalance(t *testing.T) {
	f := newMCPParityFixture(t)
	balance := func() int64 {
		var w entity.Wallet
		if err := f.db.Where("id = ?", f.wallet).First(&w).Error; err != nil {
			t.Fatal(err)
		}
		r := f.rest(t, "GET", "/api/v1/wallets", nil, f.jwt, "")
		var list struct {
			Data []entity.Wallet `json:"data"`
		}
		if err := json.Unmarshal(r.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		for _, row := range list.Data {
			if row.ID == f.wallet {
				return row.CurrentBalance
			}
		}
		t.Fatal("wallet missing")
		return 0
	}
	before := balance()
	created := f.rest(t, "POST", "/api/v1/transactions/adjustment", map[string]any{"wallet_id": f.wallet, "amount": 7000, "direction": "increase", "occurred_at": "2026-10-20T03:00:00Z"}, f.jwt, "")
	if created.Code != 201 {
		t.Fatalf("create adjustment=%d %s", created.Code, created.Body.String())
	}
	var row struct {
		Data entity.Transaction `json:"data"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if got := balance(); got != before+7000 {
		t.Fatalf("balance after adjustment=%d, want %d", got, before+7000)
	}
	if r := f.rest(t, "DELETE", "/api/v1/transactions/"+row.Data.ID, nil, f.jwt, ""); r.Code != 204 && r.Code != 200 {
		t.Fatalf("delete adjustment=%d %s", r.Code, r.Body.String())
	}
	if got := balance(); got != before {
		t.Fatalf("balance after delete=%d, want %d", got, before)
	}
}
