package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
)

func legacyPatch(r http.Handler, path, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPatch, path, bytes.NewBufferString(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	r.ServeHTTP(response, request)
	return response
}

func (f offlineHTTPFixture) storedDetails(t *testing.T, id string) (string, *string, *string) {
	t.Helper()
	var row struct {
		With     string
		Location *string
		Remind   *string
	}
	if err := f.db.Raw(`SELECT with_people::text AS with, location_label AS location, to_char(remind_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS remind FROM transactions WHERE id = ? AND owner_id = ?`, id, f.owner).Scan(&row).Error; err != nil {
		t.Fatal(err)
	}
	return row.With, row.Location, row.Remind
}

func withDetails(body, details string) string {
	return strings.TrimSuffix(body, "}") + "," + details + "}"
}

func TestTransactionDetailsSurviveEditsFromOlderClients(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	details := `"with":["An","Bình"],"location_label":"Chợ Bến Thành","remind_at":"2026-11-05T02:00:00Z"`

	created := offlineHTTPCall(r, "/transactions", withDetails(f.datedBody(9000, 0), details), uuid.NewString())
	if created.Code != http.StatusCreated {
		t.Fatalf("create=%d %s", created.Code, created.Body.String())
	}
	var row entity.Transaction
	if err := json.Unmarshal(decodeOfflineHTTP(t, created).Data, &row); err != nil {
		t.Fatal(err)
	}
	if strings.Join(row.With, ",") != "An,Bình" || row.LocationLabel == nil || row.RemindAt == nil {
		t.Fatalf("create response lacks details: %+v", row)
	}

	// An installed app sends the full old payload without the new fields: nothing is lost.
	if response := legacyPatch(r, "/transactions/"+row.ID, f.datedBody(9500, 0)); response.Code != 200 {
		t.Fatalf("legacy edit=%d %s", response.Code, response.Body.String())
	}
	with, location, remind := f.storedDetails(t, row.ID)
	if with != `["An", "Bình"]` || location == nil || *location != "Chợ Bến Thành" || remind == nil || *remind != "2026-11-05T02:00" {
		t.Fatalf("legacy edit dropped details: %s %v %v", with, location, remind)
	}

	// Versioned edit without the fields keeps them too; null clears exactly the named ones.
	contract := contractCall(r, http.MethodPatch, "/transactions/"+row.ID, f.datedBody(9600, 2), uuid.NewString())
	expectContract(t, contract, 200)
	if with, _, _ := f.storedDetails(t, row.ID); with != `["An", "Bình"]` {
		t.Fatalf("versioned edit dropped people: %s", with)
	}
	cleared := contractCall(r, http.MethodPatch, "/transactions/"+row.ID, withDetails(f.datedBody(9600, 3), `"with":null,"remind_at":null`), uuid.NewString())
	expectContract(t, cleared, 200)
	with, location, remind = f.storedDetails(t, row.ID)
	if with != "[]" || remind != nil || location == nil {
		t.Fatalf("null did not clear only the named fields: %s %v %v", with, location, remind)
	}
	if response := legacyPatch(r, "/transactions/"+row.ID, withDetails(f.datedBody(9600, 0), `"location_label":null`)); response.Code != 200 {
		t.Fatalf("legacy clear=%d", response.Code)
	}
	if _, location, _ = f.storedDetails(t, row.ID); location != nil {
		t.Fatal("legacy null did not clear the location")
	}

	// Invalid details are refused without writing.
	bad := legacyPatch(r, "/transactions/"+row.ID, withDetails(f.datedBody(1, 0), `"with":["`+strings.Repeat("x", 81)+`"]`))
	if bad.Code != 400 {
		t.Fatalf("invalid details=%d", bad.Code)
	}
	var stored entity.Transaction
	if err := f.db.First(&stored, "id = ?", row.ID).Error; err != nil || stored.Amount != 9600 {
		t.Fatalf("refused edit wrote: %+v %v", stored, err)
	}
}

func TestTransactionDetailsDefaultForOtherWritePaths(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	transfer := fmt.Sprintf(`{"source_wallet_id":%q,"destination_wallet_id":%q,"amount":500,"occurred_at":"2026-11-02T03:00:00Z"}`, f.wallet, f.destination)
	if response := offlineHTTPCall(r, "/transactions/transfer", transfer, uuid.NewString()); response.Code != http.StatusCreated {
		t.Fatalf("transfer=%d %s", response.Code, response.Body.String())
	}
	adjustment := fmt.Sprintf(`{"wallet_id":%q,"amount":70,"direction":"increase","occurred_at":"2026-11-02T03:00:00Z"}`, f.wallet)
	if response := offlineHTTPCall(r, "/transactions/adjustment", adjustment); response.Code != http.StatusCreated {
		t.Fatalf("adjustment=%d %s", response.Code, response.Body.String())
	}
	if response := offlineHTTPCall(r, "/transactions", f.datedBody(100, 0)); response.Code != http.StatusCreated {
		t.Fatalf("plain create=%d %s", response.Code, response.Body.String())
	}
	var bad int64
	if err := f.db.Raw(`SELECT count(*) FROM transactions WHERE owner_id = ? AND (with_people <> '[]'::jsonb OR location_label IS NOT NULL OR remind_at IS NOT NULL)`, f.owner).Scan(&bad).Error; err != nil || bad != 0 {
		t.Fatalf("rows with unexpected details=%d err=%v", bad, err)
	}
	rows := f.rows(t)
	if len(rows) != 4 {
		t.Fatalf("rows=%d want 4", len(rows))
	}
	// Responses stay as before for rows without details.
	encoded, _ := json.Marshal(rows[0])
	if bytes.Contains(encoded, []byte(`"with"`)) || bytes.Contains(encoded, []byte("location_label")) || bytes.Contains(encoded, []byte("remind_at")) {
		t.Fatalf("empty details leak into JSON: %s", encoded)
	}
}
