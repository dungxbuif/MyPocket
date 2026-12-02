package httpapi

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/mypocket/backend/internal/entity"
)

// A wallet with money rows must never be deleted, by the API or by the database itself.
func TestWalletWithTransactionsCannotBeDeleted(t *testing.T) {
	f := newMCPParityFixture(t)
	created := f.rest(t, "POST", "/api/v1/transactions", f.transactionArgs(5000), f.jwt, "")
	if created.Code != 201 {
		t.Fatalf("create transaction=%d %s", created.Code, created.Body.String())
	}
	var envelope struct {
		Data entity.Transaction `json:"data"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	count := func() (n int64) {
		if err := f.db.Model(&entity.Transaction{}).Where("owner_id = ? AND wallet_id = ?", f.owner, f.wallet).Count(&n).Error; err != nil {
			t.Fatal(err)
		}
		return n
	}

	refused := f.rest(t, "DELETE", "/api/v1/wallets/"+f.wallet, nil, f.jwt, "")
	if refused.Code != 409 || !bytes.Contains(refused.Body.Bytes(), []byte("WALLET_NOT_EMPTY")) {
		t.Fatalf("delete of a used wallet=%d %s", refused.Code, refused.Body.String())
	}
	if count() != 1 {
		t.Fatal("the refused delete changed the ledger")
	}
	var wallets int64
	if err := f.db.Model(&entity.Wallet{}).Where("id = ?", f.wallet).Count(&wallets).Error; err != nil || wallets != 1 {
		t.Fatalf("wallet vanished: %d %v", wallets, err)
	}

	// The database refuses it too, whatever code path tries.
	if err := f.db.Exec("DELETE FROM wallets WHERE id = ?", f.wallet).Error; err == nil || !isForeignKeyViolation(err) {
		t.Fatalf("database allowed deleting a wallet with transactions: %v", err)
	}

	if removed := f.rest(t, "DELETE", "/api/v1/transactions/"+envelope.Data.ID, nil, f.jwt, ""); removed.Code != 204 && removed.Code != 200 {
		t.Fatalf("delete transaction=%d %s", removed.Code, removed.Body.String())
	}
	if allowed := f.rest(t, "DELETE", "/api/v1/wallets/"+f.wallet, nil, f.jwt, ""); allowed.Code != 204 {
		t.Fatalf("delete of an empty wallet=%d %s", allowed.Code, allowed.Body.String())
	}
	if missing := f.rest(t, "DELETE", "/api/v1/wallets/"+f.wallet, nil, f.jwt, ""); missing.Code != 404 {
		t.Fatalf("second delete=%d", missing.Code)
	}
}
