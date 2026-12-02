package httpapi

// Mutation-Contract 2: replay-safe, version-checked writes for the offline client.
// Requests without the header must keep their previous behaviour for installed apps.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	postgresrepo "github.com/mypocket/backend/internal/infrastructure/repository"
)

func (f offlineHTTPFixture) versionedRouter(owner string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(contextUserIDKey, owner)
		c.Next()
	})
	h := NewTransactionHandler(postgresrepo.NewTransactionPostgresRepository(f.db), postgresrepo.NewWalletPostgresRepository(f.db), postgresrepo.NewCategoryPostgresRepository(f.db))
	h.Travel = postgresrepo.NewTravelPostgresRepository(f.db)
	registerTransactionRoutes(r.Group(""), h)
	r.GET("/sync/capabilities", h.SyncCapabilities)
	return r
}

func contractCall(r http.Handler, method, path, body, key string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, bytes.NewBufferString(body))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Mutation-Contract", "2")
	if key != "" {
		request.Header.Set("Idempotency-Key", key)
	}
	response := httptest.NewRecorder()
	r.ServeHTTP(response, request)
	return response
}

type contractEnvelope struct {
	Data json.RawMessage `json:"data"`
	Code string          `json:"code"`
	Meta struct {
		Mutation struct {
			Operation string `json:"operation"`
			Key       string `json:"idempotency_key"`
			Status    string `json:"status"`
			Replayed  bool   `json:"replayed"`
			Resources []struct {
				Type    string `json:"type"`
				ID      string `json:"id"`
				Version int64  `json:"version"`
			} `json:"resources"`
		} `json:"mutation"`
	} `json:"meta"`
}

func expectContract(t *testing.T, response *httptest.ResponseRecorder, status int) contractEnvelope {
	t.Helper()
	if response.Code != status {
		t.Fatalf("status = %d, want %d: %s", response.Code, status, response.Body.String())
	}
	var envelope contractEnvelope
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode %q: %v", response.Body.String(), err)
	}
	return envelope
}

func (f offlineHTTPFixture) seedExpense(t *testing.T, r http.Handler) entity.Transaction {
	t.Helper()
	response := offlineHTTPCall(r, "/transactions", f.datedBody(12000, 0), uuid.NewString())
	if response.Code != http.StatusCreated {
		t.Fatalf("seed: %d %s", response.Code, response.Body.String())
	}
	var row entity.Transaction
	if err := json.Unmarshal(decodeOfflineHTTP(t, response).Data, &row); err != nil {
		t.Fatal(err)
	}
	return row
}

func (f offlineHTTPFixture) datedBody(amount int, expectedVersion int64) string {
	version := ""
	if expectedVersion > 0 {
		version = fmt.Sprintf(`,"expected_version":%d`, expectedVersion)
	}
	return fmt.Sprintf(`{"wallet_id":%q,"category_id":%q,"type":"expense","amount":%d,"occurred_at":"2026-11-02T03:00:00Z","included_in_reports":true,"auto_link_travel":false%s}`, f.wallet, f.category, amount, version)
}

func (f offlineHTTPFixture) rows(t *testing.T) []entity.Transaction {
	t.Helper()
	var rows []entity.Transaction
	if err := f.db.Where("owner_id = ?", f.owner).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestContractUpdateReplaysWithoutAFalseConflict(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	row := f.seedExpense(t, r)
	key, path := uuid.NewString(), "/transactions/"+row.ID

	first := expectContract(t, contractCall(r, http.MethodPatch, path, f.datedBody(15000, 1), key), http.StatusOK)
	if first.Meta.Mutation.Operation != "transaction.update" || first.Meta.Mutation.Replayed || len(first.Meta.Mutation.Resources) != 1 || first.Meta.Mutation.Resources[0].Version != 2 {
		t.Fatalf("receipt = %+v", first.Meta.Mutation)
	}
	// The response was lost: the same request arrives again with the now-stale version.
	replay := expectContract(t, contractCall(r, http.MethodPatch, path, f.datedBody(15000, 1), key), http.StatusOK)
	if !replay.Meta.Mutation.Replayed || string(replay.Data) == "" {
		t.Fatalf("replay = %+v", replay.Meta.Mutation)
	}
	if rows := f.rows(t); len(rows) != 1 || rows[0].Version != 2 || rows[0].Amount != 15000 {
		t.Fatalf("rows = %+v", rows)
	}
	changed := expectContract(t, contractCall(r, http.MethodPatch, path, f.datedBody(99000, 1), key), http.StatusConflict)
	if changed.Code != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("code = %s", changed.Code)
	}
	stale := expectContract(t, contractCall(r, http.MethodPatch, path, f.datedBody(99000, 1), uuid.NewString()), http.StatusConflict)
	if stale.Code != "VERSION_CONFLICT" {
		t.Fatalf("code = %s", stale.Code)
	}
	expectContract(t, contractCall(r, http.MethodPatch, path, f.datedBody(99000, 0), uuid.NewString()), http.StatusBadRequest)
	expectContract(t, contractCall(r, http.MethodPatch, path, f.datedBody(99000, 2), ""), http.StatusBadRequest)
	expectContract(t, contractCall(f.versionedRouter(uuid.NewString()), http.MethodPatch, path, f.datedBody(99000, 2), uuid.NewString()), http.StatusNotFound)
	if rows := f.rows(t); rows[0].Amount != 15000 {
		t.Fatalf("a rejected write changed the row: %+v", rows)
	}
}

func TestContractDeleteReplaysAfterTheRowIsGone(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	row := f.seedExpense(t, r)
	path, key := "/transactions/"+row.ID, uuid.NewString()

	stale := expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":7}`, uuid.NewString()), http.StatusConflict)
	if stale.Code != "VERSION_CONFLICT" {
		t.Fatalf("code = %s", stale.Code)
	}
	first := expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":1}`, key), http.StatusOK)
	if first.Meta.Mutation.Operation != "transaction.delete" || first.Meta.Mutation.Replayed || first.Meta.Mutation.Resources[0].ID != row.ID {
		t.Fatalf("receipt = %+v", first.Meta.Mutation)
	}
	replay := expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":1}`, key), http.StatusOK)
	if !replay.Meta.Mutation.Replayed || len(f.rows(t)) != 0 {
		t.Fatalf("replay = %+v", replay.Meta.Mutation)
	}
	expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":1}`, uuid.NewString()), http.StatusNotFound)
	expectContract(t, contractCall(r, http.MethodDelete, path, ``, uuid.NewString()), http.StatusBadRequest)
}

func TestRequestsWithoutTheContractHeaderKeepLegacyResponses(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	row := f.seedExpense(t, r)
	send := func(method, path, body, key string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		if key != "" {
			request.Header.Set("Idempotency-Key", key)
		}
		response := httptest.NewRecorder()
		r.ServeHTTP(response, request)
		return response
	}
	updated := send(http.MethodPatch, "/transactions/"+row.ID, f.datedBody(13000, 0), "")
	if updated.Code != http.StatusOK || bytes.Contains(updated.Body.Bytes(), []byte(`"mutation"`)) {
		t.Fatalf("legacy update: %d %s", updated.Code, updated.Body.String())
	}
	if deleted := send(http.MethodDelete, "/transactions/"+row.ID, "", ""); deleted.Code != http.StatusNoContent {
		t.Fatalf("legacy delete: %d %s", deleted.Code, deleted.Body.String())
	}
	// The installed app sends a key, no version, and expects 204 for transfer deletion.
	transfer := fmt.Sprintf(`{"source_wallet_id":%q,"destination_wallet_id":%q,"amount":5000,"occurred_at":"2026-11-02T03:00:00Z"}`, f.wallet, f.destination)
	created := send(http.MethodPost, "/transactions/transfer", transfer, uuid.NewString())
	var rows []entity.Transaction
	if err := json.Unmarshal(decodeOfflineHTTP(t, created).Data, &rows); err != nil || len(rows) != 2 {
		t.Fatalf("transfer: %v %s", err, created.Body.String())
	}
	path := "/transactions/transfer/" + *rows[0].TransferID
	if patched := send(http.MethodPatch, path, `{"amount":6000,"occurred_at":"2026-11-02T03:00:00Z"}`, uuid.NewString()); patched.Code != http.StatusOK {
		t.Fatalf("legacy transfer update: %d %s", patched.Code, patched.Body.String())
	}
	if removed := send(http.MethodDelete, path, "", uuid.NewString()); removed.Code != http.StatusNoContent {
		t.Fatalf("legacy transfer delete: %d %s", removed.Code, removed.Body.String())
	}
}

func TestContractTransferUpdateAndDeleteCheckTheVersion(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	transferID, sourceID, destinationID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	body := fmt.Sprintf(`{"source_wallet_id":%q,"destination_wallet_id":%q,"amount":5000,"occurred_at":"2026-11-02T03:00:00Z","transfer_id":%q,"source_id":%q,"destination_id":%q}`, f.wallet, f.destination, transferID, sourceID, destinationID)
	if created := offlineHTTPCall(r, "/transactions/transfer", body, uuid.NewString()); created.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", created.Code, created.Body.String())
	}
	ids := map[string]bool{}
	for _, row := range f.rows(t) {
		ids[row.ID] = true
		if row.TransferID == nil || *row.TransferID != transferID {
			t.Fatalf("transfer id ignored: %+v", row)
		}
	}
	if !ids[sourceID] || !ids[destinationID] {
		t.Fatalf("client ids ignored: %v", ids)
	}
	path, key := "/transactions/transfer/"+transferID, uuid.NewString()
	update := `{"amount":7000,"occurred_at":"2026-11-02T03:00:00Z","expected_version":1}`
	first := expectContract(t, contractCall(r, http.MethodPatch, path, update, key), http.StatusOK)
	if first.Meta.Mutation.Operation != "transfer.update" || len(first.Meta.Mutation.Resources) != 2 || first.Meta.Mutation.Resources[0].Version != 2 {
		t.Fatalf("receipt = %+v", first.Meta.Mutation)
	}
	if replay := expectContract(t, contractCall(r, http.MethodPatch, path, update, key), http.StatusOK); !replay.Meta.Mutation.Replayed {
		t.Fatal("expected replay")
	}
	if stale := expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":1}`, uuid.NewString()), http.StatusConflict); stale.Code != "VERSION_CONFLICT" {
		t.Fatalf("code = %s", stale.Code)
	}
	deleteKey := uuid.NewString()
	removed := expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":2}`, deleteKey), http.StatusOK)
	if removed.Meta.Mutation.Operation != "transfer.delete" || len(removed.Meta.Mutation.Resources) != 2 {
		t.Fatalf("receipt = %+v", removed.Meta.Mutation)
	}
	if replay := expectContract(t, contractCall(r, http.MethodDelete, path, `{"expected_version":2}`, deleteKey), http.StatusOK); !replay.Meta.Mutation.Replayed || len(f.rows(t)) != 0 {
		t.Fatal("expected replay with no rows")
	}
}

func TestContractAdjustmentAppliesOnceEvenWhenSentConcurrently(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	id, key := uuid.NewString(), uuid.NewString()
	body := fmt.Sprintf(`{"id":%q,"wallet_id":%q,"amount":3000,"direction":"increase","occurred_at":"2026-11-02T03:00:00Z"}`, id, f.wallet)
	var group sync.WaitGroup
	codes := make([]int, 6)
	for index := range codes {
		group.Add(1)
		go func() {
			defer group.Done()
			codes[index] = contractCall(r, http.MethodPost, "/transactions/adjustment", body, key).Code
		}()
	}
	group.Wait()
	for _, code := range codes {
		if code != http.StatusOK && code != http.StatusCreated {
			t.Fatalf("codes = %v", codes)
		}
	}
	if rows := f.rows(t); len(rows) != 1 || rows[0].ID != id || rows[0].Amount != 3000 {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestClientSuppliedTransactionIDs(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	id, key := uuid.NewString(), uuid.NewString()
	body := fmt.Sprintf(`{"id":%q,`, id) + f.datedBody(8000, 0)[1:]
	if first := offlineHTTPCall(r, "/transactions", body, key); first.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", first.Code, first.Body.String())
	}
	if replay := offlineHTTPCall(r, "/transactions", body, key); replay.Code != http.StatusOK {
		t.Fatalf("replay: %d %s", replay.Code, replay.Body.String())
	}
	if rows := f.rows(t); len(rows) != 1 || rows[0].ID != id {
		t.Fatalf("rows = %+v", rows)
	}
	taken := offlineHTTPCall(r, "/transactions", body, uuid.NewString())
	if taken.Code != http.StatusConflict || !bytes.Contains(taken.Body.Bytes(), []byte("ID_CONFLICT")) {
		t.Fatalf("taken id: %d %s", taken.Code, taken.Body.String())
	}
	invalid := `{"id":"not-a-uuid",` + f.datedBody(8000, 0)[1:]
	if got := offlineHTTPCall(r, "/transactions", invalid, uuid.NewString()); got.Code != http.StatusBadRequest {
		t.Fatalf("invalid id: %d", got.Code)
	}
	unkeyed := fmt.Sprintf(`{"id":%q,`, uuid.NewString()) + f.datedBody(8000, 0)[1:]
	if got := offlineHTTPCall(r, "/transactions", unkeyed); got.Code != http.StatusBadRequest {
		t.Fatalf("id without key: %d", got.Code)
	}
}

func TestContractTravelLinkBumpsTheVersionAndReplays(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	r := f.versionedRouter(f.owner)
	row := f.seedExpense(t, r)
	key, path := uuid.NewString(), "/transactions/"+row.ID+"/travel"
	body := `{"event_id":null,"expected_version":1}`
	first := expectContract(t, contractCall(r, http.MethodPatch, path, body, key), http.StatusOK)
	if first.Meta.Mutation.Operation != "transaction.travel" || first.Meta.Mutation.Resources[0].Version != 2 {
		t.Fatalf("receipt = %+v", first.Meta.Mutation)
	}
	if replay := expectContract(t, contractCall(r, http.MethodPatch, path, body, key), http.StatusOK); !replay.Meta.Mutation.Replayed {
		t.Fatal("expected replay")
	}
	// A stale edit made before the travel change must now be detected.
	if stale := expectContract(t, contractCall(r, http.MethodPatch, "/transactions/"+row.ID, f.datedBody(15000, 1), uuid.NewString()), http.StatusConflict); stale.Code != "VERSION_CONFLICT" {
		t.Fatalf("code = %s", stale.Code)
	}
}

func TestCapabilitiesAdvertiseVersionedWrites(t *testing.T) {
	f := newOfflineHTTPFixture(t)
	response := httptest.NewRecorder()
	f.versionedRouter(f.owner).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/sync/capabilities", nil))
	var envelope struct {
		Data SyncCapabilitiesResponse `json:"data"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	want := []string{"transaction.create", "transfer.create", "transaction.update", "transaction.delete", "transaction.travel", "transfer.update", "transfer.delete", "adjustment.create",
		"travel.create", "travel.update", "travel.delete", "travel.activate", "travel.deactivate", "travel.complete", "travel.reopen"}
	if fmt.Sprint(envelope.Data.Operations) != fmt.Sprint(want) || !envelope.Data.ClientIDs || !envelope.Data.VersionedWrites ||
		!slices.Contains(envelope.Data.Features, "travel_offline_v1") {
		t.Fatalf("capabilities = %+v", envelope.Data)
	}
}
