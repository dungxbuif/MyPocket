package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/mypocket/backend/internal/entity"
)

// A repayment can be linked, unlinked, and an archived debt keeps its history in the archived list.
func TestObligationUnlinkAndArchivedHistory(t *testing.T) {
	f := newMCPParityFixture(t)
	created := f.rest(t, "POST", "/api/v1/obligations", map[string]any{"direction": "borrowed", "principal_amount": 10000, "counterparty": "An", "due_on": "2026-12-31"}, f.jwt, "")
	if created.Code != 201 {
		t.Fatalf("create obligation=%d %s", created.Code, created.Body.String())
	}
	var debt struct {
		Data entity.Obligation `json:"data"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &debt); err != nil {
		t.Fatal(err)
	}
	tx := f.rest(t, "POST", "/api/v1/transactions", f.transactionArgs(4000), f.jwt, "")
	if tx.Code != 201 {
		t.Fatalf("create transaction=%d %s", tx.Code, tx.Body.String())
	}
	var row struct {
		Data entity.Transaction `json:"data"`
	}
	if err := json.Unmarshal(tx.Body.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	base := "/api/v1/obligations/" + debt.Data.ID + "/repayments/" + row.Data.ID
	if r := f.rest(t, "POST", base, nil, f.jwt, ""); r.Code != 200 {
		t.Fatalf("link=%d %s", r.Code, r.Body.String())
	}
	var after struct {
		Data entity.Obligation `json:"data"`
	}
	unlink := f.rest(t, "DELETE", base, nil, f.jwt, "")
	if unlink.Code != 200 {
		t.Fatalf("unlink=%d %s", unlink.Code, unlink.Body.String())
	}
	if err := json.Unmarshal(unlink.Body.Bytes(), &after); err != nil || after.Data.RepaidAmount != 0 || len(after.Data.RepaymentTransactionIDs) != 0 {
		t.Fatalf("unlink left repayment: %+v %v", after.Data, err)
	}
	var kept int64
	if err := f.db.Model(&entity.Transaction{}).Where("id = ?", row.Data.ID).Count(&kept).Error; err != nil || kept != 1 {
		t.Fatalf("unlink must keep the transaction: %d %v", kept, err)
	}

	// Link again, archive, and read it back from the archived list.
	if r := f.rest(t, "POST", base, nil, f.jwt, ""); r.Code != 200 {
		t.Fatalf("relink=%d %s", r.Code, r.Body.String())
	}
	if r := f.rest(t, "POST", "/api/v1/obligations/"+debt.Data.ID+"/archive", map[string]any{"expected_version": debt.Data.Version}, f.jwt, ""); r.Code != 204 && r.Code != 200 {
		t.Fatalf("archive=%d %s", r.Code, r.Body.String())
	}
	var active, archived struct {
		Data []entity.Obligation `json:"data"`
	}
	for path, out := range map[string]*struct {
		Data []entity.Obligation `json:"data"`
	}{"/api/v1/obligations": &active, "/api/v1/obligations?archived=true": &archived} {
		r := f.rest(t, "GET", path, nil, f.jwt, "")
		if r.Code != 200 {
			t.Fatalf("list %s=%d", path, r.Code)
		}
		if err := json.Unmarshal(r.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	if len(active.Data) != 0 || len(archived.Data) != 1 || archived.Data[0].RepaidAmount != 4000 || len(archived.Data[0].RepaymentTransactionIDs) != 1 {
		t.Fatalf("archived history wrong: active=%d archived=%+v", len(active.Data), archived.Data)
	}
	if r := f.rest(t, "DELETE", base, nil, f.jwt, ""); r.Code != 404 {
		t.Fatalf("unlink on archived debt=%d", r.Code)
	}
}
