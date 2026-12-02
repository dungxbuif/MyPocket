package httpapi

// A repeated credit entry or card payment must never create a second ledger event.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	postgresrepo "github.com/mypocket/backend/internal/infrastructure/repository"
	"github.com/mypocket/backend/internal/repository"
)

type creditHTTPFixture struct {
	offlineHTTPFixture
	card string
}

func newCreditHTTPFixture(t *testing.T) creditHTTPFixture {
	t.Helper()
	f := creditHTTPFixture{offlineHTTPFixture: newOfflineHTTPFixture(t), card: uuid.NewString()}
	limit := int64(50_000_000)
	for _, item := range []any{
		&entity.Wallet{ID: f.card, OwnerID: f.owner, Name: "HTTP card", Type: entity.WalletTypeCredit, Currency: entity.WalletCurrencyVND, CreditLimit: &limit},
		&entity.CategoryWallet{CategoryID: f.category, WalletID: f.card},
	} {
		if err := f.db.Create(item).Error; err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func (f creditHTTPFixture) creditRouter(owner string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(contextUserIDKey, owner)
		c.Next()
	})
	h := &CreditHandler{Credits: postgresrepo.NewTransactionPostgresRepository(f.db).(repository.CreditRepository), Wallets: postgresrepo.NewWalletPostgresRepository(f.db), Categories: postgresrepo.NewCategoryPostgresRepository(f.db)}
	r.POST("/credit/wallets/:wallet_id/entries", h.CreateEntry)
	r.POST("/credit/wallets/:wallet_id/payments", h.CreatePayment)
	return r
}

func (f creditHTTPFixture) entryBody(amount int) string {
	return fmt.Sprintf(`{"kind":"purchase","category_id":%q,"amount":%d,"occurred_at":"2026-11-02T03:00:00Z","note":"card"}`, f.category, amount)
}

func (f creditHTTPFixture) paymentBody(amount int) string {
	return fmt.Sprintf(`{"source_wallet_id":%q,"amount":%d,"occurred_at":"2026-11-02T03:00:00Z"}`, f.wallet, amount)
}

func creditCall(r http.Handler, path, body string, keys ...string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
	request.Header.Set("Content-Type", "application/json")
	for _, key := range keys {
		request.Header.Add("Idempotency-Key", key)
	}
	response := httptest.NewRecorder()
	r.ServeHTTP(response, request)
	return response
}

func TestCreditWritesApplyOncePerKey(t *testing.T) {
	for _, tc := range []struct {
		name, suffix, operation string
		rows                    int
	}{
		{"entry", "entries", "credit.entry.create", 1},
		{"payment", "payments", "credit.payment.create", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newCreditHTTPFixture(t)
			r := f.creditRouter(f.owner)
			path := "/credit/wallets/" + f.card + "/" + tc.suffix
			body := f.entryBody
			if tc.suffix == "payments" {
				body = f.paymentBody
			}
			key := uuid.NewString()

			first := creditCall(r, path, body(40000), key)
			if first.Code != http.StatusCreated {
				t.Fatalf("first: %d %s", first.Code, first.Body.String())
			}
			// The response was lost and the same request arrives again.
			again := creditCall(r, path, body(40000), key)
			if again.Code != http.StatusOK {
				t.Fatalf("replay: %d %s", again.Code, again.Body.String())
			}
			original, replayed := decodeOfflineHTTP(t, first), decodeOfflineHTTP(t, again)
			if original.Meta.Mutation.Replayed || !replayed.Meta.Mutation.Replayed || replayed.Meta.Mutation.Operation != tc.operation || replayed.Meta.Mutation.Key != key {
				t.Fatalf("receipts: %+v then %+v", original.Meta.Mutation, replayed.Meta.Mutation)
			}
			if !sameJSON(t, original.Data, replayed.Data) {
				t.Fatalf("replay changed the result:\n%s\n%s", original.Data, replayed.Data)
			}
			if got := len(f.rows(t)); got != tc.rows {
				t.Fatalf("rows = %d, want %d", got, tc.rows)
			}

			changed := creditCall(r, path, body(41000), key)
			if changed.Code != http.StatusConflict || !bytes.Contains(changed.Body.Bytes(), []byte("IDEMPOTENCY_KEY_REUSED")) {
				t.Fatalf("changed body: %d %s", changed.Code, changed.Body.String())
			}
			if bad := creditCall(r, path, body(40000), "a", "b"); bad.Code != http.StatusBadRequest {
				t.Fatalf("two keys: %d", bad.Code)
			}
			if got := len(f.rows(t)); got != tc.rows {
				t.Fatalf("rejected requests wrote rows: %d", got)
			}

			// A deliberate second event uses a new key.
			if second := creditCall(r, path, body(40000), uuid.NewString()); second.Code != http.StatusCreated {
				t.Fatalf("second event: %d %s", second.Code, second.Body.String())
			}
			if got := len(f.rows(t)); got != 2*tc.rows {
				t.Fatalf("rows = %d, want %d", got, 2*tc.rows)
			}
		})
	}
}

func TestCreditWritesApplyOnceWhenSentConcurrently(t *testing.T) {
	f := newCreditHTTPFixture(t)
	r := f.creditRouter(f.owner)
	key := uuid.NewString()
	var group sync.WaitGroup
	codes := make([]int, 8)
	for index := range codes {
		group.Add(1)
		go func() {
			defer group.Done()
			codes[index] = creditCall(r, "/credit/wallets/"+f.card+"/payments", f.paymentBody(25000), key).Code
		}()
	}
	group.Wait()
	created := 0
	for _, code := range codes {
		switch code {
		case http.StatusCreated:
			created++
		case http.StatusOK:
		default:
			t.Fatalf("codes = %v", codes)
		}
	}
	if created != 1 || len(f.rows(t)) != 2 {
		t.Fatalf("created=%d rows=%d codes=%v", created, len(f.rows(t)), codes)
	}
}

func TestCreditReplaySurvivesLaterChangesAndStaysOwnerScoped(t *testing.T) {
	f := newCreditHTTPFixture(t)
	r := f.creditRouter(f.owner)
	path, key := "/credit/wallets/"+f.card+"/entries", uuid.NewString()
	if first := creditCall(r, path, f.entryBody(10000), key); first.Code != http.StatusCreated {
		t.Fatalf("first: %d %s", first.Code, first.Body.String())
	}
	if err := f.db.Model(&entity.Category{}).Where("id = ?", f.category).Update("is_active", false).Error; err != nil {
		t.Fatal(err)
	}
	if replay := creditCall(r, path, f.entryBody(10000), key); replay.Code != http.StatusOK {
		t.Fatalf("replay after the category was disabled: %d %s", replay.Code, replay.Body.String())
	}
	if foreign := creditCall(f.creditRouter(uuid.NewString()), path, f.entryBody(10000), key); foreign.Code != http.StatusNotFound {
		t.Fatalf("another owner: %d %s", foreign.Code, foreign.Body.String())
	}
}

func TestCreditRefusalLeavesNoReceipt(t *testing.T) {
	f := newCreditHTTPFixture(t)
	r := f.creditRouter(f.owner)
	path, key := "/credit/wallets/"+f.card+"/payments", uuid.NewString()
	// Paying a card from itself is refused inside the write.
	refused := fmt.Sprintf(`{"source_wallet_id":%q,"amount":1000,"occurred_at":"2026-11-02T03:00:00Z"}`, f.card)
	if got := creditCall(r, path, refused, key); got.Code < 400 || got.Code >= 500 {
		t.Fatalf("refused: %d %s", got.Code, got.Body.String())
	}
	if fixed := creditCall(r, path, f.paymentBody(1000), key); fixed.Code != http.StatusCreated {
		t.Fatalf("corrected request with the same key: %d %s", fixed.Code, fixed.Body.String())
	}
}

func TestCreditWritesWithoutAKeyKeepTheirResponses(t *testing.T) {
	f := newCreditHTTPFixture(t)
	r := f.creditRouter(f.owner)
	for _, call := range []struct{ suffix, body string }{{"entries", f.entryBody(1000)}, {"payments", f.paymentBody(1000)}} {
		got := creditCall(r, "/credit/wallets/"+f.card+"/"+call.suffix, call.body)
		if got.Code != http.StatusCreated || bytes.Contains(got.Body.Bytes(), []byte(`"mutation"`)) {
			t.Fatalf("%s without key: %d %s", call.suffix, got.Code, got.Body.String())
		}
	}
}

func sameJSON(t *testing.T, a, b json.RawMessage) bool {
	t.Helper()
	var left, right any
	if err := json.Unmarshal(a, &left); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &right); err != nil {
		t.Fatal(err)
	}
	x, _ := json.Marshal(left)
	y, _ := json.Marshal(right)
	return bytes.Equal(x, y)
}
