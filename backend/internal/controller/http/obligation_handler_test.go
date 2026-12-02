package httpapi

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
)

type obligationRepositoryStub struct {
	rows           []entity.Obligation
	created        *entity.Obligation
	createCalls    int
	idempotencyKey string
	requestHash    string
	updated        *entity.Obligation
	archivedID     string
	linkedID       string
	err            error
}

func (s *obligationRepositoryStub) List(string) ([]entity.Obligation, error) { return s.rows, s.err }
func (s *obligationRepositoryStub) Create(_ string, row *entity.Obligation) error {
	if s.err != nil {
		return s.err
	}
	row.ID, row.Version, row.RemainingAmount = "obligation-1", 1, row.PrincipalAmount
	s.created = row
	s.createCalls++
	return nil
}
func (s *obligationRepositoryStub) CreateIdempotent(_ string, row *entity.Obligation, key string, hash string) (*entity.Obligation, bool, error) {
	if s.err != nil {
		return nil, false, s.err
	}
	if s.idempotencyKey != "" && (s.idempotencyKey != key || s.requestHash != hash) {
		return nil, false, repository.ErrMutationConflict
	}
	if s.created != nil {
		return s.created, true, nil
	}
	s.idempotencyKey, s.requestHash = key, hash
	if err := s.Create("owner-1", row); err != nil {
		return nil, false, err
	}
	return row, false, nil
}
func (s *obligationRepositoryStub) Update(_ string, _ string, update repository.ObligationUpdate) (*entity.Obligation, error) {
	if s.err != nil {
		return nil, s.err
	}
	s.updated = &entity.Obligation{ID: "obligation-1", Direction: update.Direction, PrincipalAmount: update.PrincipalAmount, Counterparty: update.Counterparty, DueOn: update.DueOn, Note: update.Note, Version: update.ExpectedVersion + 1}
	_ = s.updated.SetRepaidAmount(0)
	return s.updated, nil
}
func (s *obligationRepositoryStub) Archive(_ string, id string, _ int64) error {
	if s.err != nil {
		return s.err
	}
	s.archivedID = id
	return nil
}
func (s *obligationRepositoryStub) ListArchived(string) ([]entity.Obligation, error) {
	return []entity.Obligation{}, s.err
}
func (s *obligationRepositoryStub) UnlinkRepayment(_ string, _ string, _ string) (*entity.Obligation, error) {
	if s.err != nil {
		return nil, s.err
	}
	return &entity.Obligation{ID: "obligation-1", PrincipalAmount: 1000, RemainingAmount: 1000}, nil
}
func (s *obligationRepositoryStub) LinkRepayment(_ string, _ string, transactionID string) (*entity.Obligation, error) {
	if s.err != nil {
		return nil, s.err
	}
	s.linkedID = transactionID
	return &entity.Obligation{ID: "obligation-1", PrincipalAmount: 1000, RepaidAmount: 400, RemainingAmount: 600}, nil
}

func obligationTestRouter(handler *ObligationHandler, authenticated bool) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	if authenticated {
		router.Use(func(c *gin.Context) { c.Set(contextUserIDKey, "owner-1"); c.Next() })
	}
	router.GET("/obligations", handler.List)
	router.POST("/obligations", handler.Create)
	router.PATCH("/obligations/:id", handler.Update)
	router.POST("/obligations/:id/archive", handler.Archive)
	router.POST("/obligations/:id/repayments/:transaction_id", handler.LinkRepayment)
	return router
}

func TestObligationCreateValidatesAndReturnsEnvelope(t *testing.T) {
	repo := &obligationRepositoryStub{}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/obligations", bytes.NewBufferString(`{"direction":"borrowed","principal_amount":1000,"counterparty":"A","due_on":"2026-12-31","note":"test"}`))
	request.Header.Set("Content-Type", "application/json")
	obligationTestRouter(&ObligationHandler{Obligations: repo}, true).ServeHTTP(response, request)
	if response.Code != http.StatusCreated || repo.created == nil || repo.created.OwnerID != "owner-1" || !bytes.Contains(response.Body.Bytes(), []byte(`"remaining_amount":1000`)) {
		t.Fatalf("create status=%d body=%s row=%+v", response.Code, response.Body.String(), repo.created)
	}
}

func TestObligationCreateRejectsInvalidInputBeforeRepository(t *testing.T) {
	repo := &obligationRepositoryStub{}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/obligations", bytes.NewBufferString(`{"direction":"borrowed","principal_amount":0,"counterparty":"","due_on":"31/12/2026"}`))
	request.Header.Set("Content-Type", "application/json")
	obligationTestRouter(&ObligationHandler{Obligations: repo}, true).ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || repo.created != nil {
		t.Fatalf("invalid create status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestObligationCreateReplaysWithIdempotencyKey(t *testing.T) {
	repo := &obligationRepositoryStub{}
	router := obligationTestRouter(&ObligationHandler{Obligations: repo}, true)
	body := `{"direction":"borrowed","principal_amount":1000,"counterparty":"A","due_on":"2026-12-31","note":"test"}`
	var firstBody []byte
	for attempt := 0; attempt < 2; attempt++ {
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/obligations", bytes.NewBufferString(body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Idempotency-Key", "debt-create-1")
		router.ServeHTTP(response, request)
		if attempt == 0 {
			firstBody = append([]byte(nil), response.Body.Bytes()...)
		} else if !bytes.Contains(response.Body.Bytes(), []byte(`"id":"obligation-1"`)) {
			t.Fatalf("replay response lost original obligation: body=%s", response.Body.String())
		}
		if response.Code != http.StatusCreated && !(attempt == 1 && response.Code == http.StatusOK) {
			t.Fatalf("attempt %d status=%d body=%s", attempt, response.Code, response.Body.String())
		}
		if attempt == 1 && response.Header().Get("X-Idempotent-Replay") != "true" {
			t.Fatalf("replay response missing marker: headers=%v", response.Header())
		}
	}
	if repo.createCalls != 1 {
		t.Fatalf("replay created %d obligations", repo.createCalls)
	}
	if !bytes.Contains(firstBody, []byte(`"id":"obligation-1"`)) {
		t.Fatalf("first response lost created obligation: body=%s", string(firstBody))
	}
}

func TestObligationCreateRejectsChangedPayloadForIdempotencyKey(t *testing.T) {
	repo := &obligationRepositoryStub{}
	router := obligationTestRouter(&ObligationHandler{Obligations: repo}, true)
	first := httptest.NewRecorder()
	firstRequest := httptest.NewRequest(http.MethodPost, "/obligations", bytes.NewBufferString(`{"direction":"borrowed","principal_amount":1000,"counterparty":"A","due_on":"2026-12-31"}`))
	firstRequest.Header.Set("Content-Type", "application/json")
	firstRequest.Header.Set("Idempotency-Key", "debt-create-1")
	router.ServeHTTP(first, firstRequest)
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/obligations", bytes.NewBufferString(`{"direction":"lent","principal_amount":1000,"counterparty":"A","due_on":"2026-12-31"}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Idempotency-Key", "debt-create-1")
	router.ServeHTTP(response, request)
	if response.Code != http.StatusConflict || !bytes.Contains(response.Body.Bytes(), []byte(`"code":"IDEMPOTENCY_KEY_REUSED"`)) {
		t.Fatalf("conflict status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestObligationCreateRejectsBlankOrMultipleIdempotencyKeys(t *testing.T) {
	for name, configure := range map[string]func(*http.Request){
		"blank": func(request *http.Request) { request.Header.Set("Idempotency-Key", "   ") },
		"multiple": func(request *http.Request) {
			request.Header.Add("Idempotency-Key", "one")
			request.Header.Add("Idempotency-Key", "two")
		},
	} {
		t.Run(name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/obligations", bytes.NewBufferString("{\"direction\":\"borrowed\",\"principal_amount\":1000,\"counterparty\":\"A\",\"due_on\":\"2026-12-31\"}"))
			request.Header.Set("Content-Type", "application/json")
			configure(request)
			response := httptest.NewRecorder()
			obligationTestRouter(&ObligationHandler{Obligations: &obligationRepositoryStub{}}, true).ServeHTTP(response, request)
			if response.Code != http.StatusBadRequest || !bytes.Contains(response.Body.Bytes(), []byte("\"code\":\"INVALID_IDEMPOTENCY_KEY\"")) {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
		})
	}
}

func TestObligationUpdateMapsVersionConflict(t *testing.T) {
	repo := &obligationRepositoryStub{err: repository.ErrObligationConflict}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPatch, "/obligations/obligation-1", bytes.NewBufferString(`{"direction":"lent","principal_amount":1000,"counterparty":"B","due_on":"2026-12-31","expected_version":2}`))
	request.Header.Set("Content-Type", "application/json")
	obligationTestRouter(&ObligationHandler{Obligations: repo}, true).ServeHTTP(response, request)
	if response.Code != http.StatusConflict || !bytes.Contains(response.Body.Bytes(), []byte(`"code":"version_conflict"`)) {
		t.Fatalf("conflict status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestObligationArchiveAndRepaymentMapNotFoundAndSuccess(t *testing.T) {
	repo := &obligationRepositoryStub{err: repository.ErrObligationNotFound}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/obligations/missing/archive", bytes.NewBufferString(`{"expected_version":1}`))
	request.Header.Set("Content-Type", "application/json")
	obligationTestRouter(&ObligationHandler{Obligations: repo}, true).ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("archive status=%d body=%s", response.Code, response.Body.String())
	}
	repo.err = nil
	response = httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodPost, "/obligations/obligation-1/repayments/transaction-1", nil)
	obligationTestRouter(&ObligationHandler{Obligations: repo}, true).ServeHTTP(response, request)
	if response.Code != http.StatusOK || repo.linkedID != "transaction-1" || !bytes.Contains(response.Body.Bytes(), []byte(`"remaining_amount":600`)) {
		t.Fatalf("link status=%d body=%s linked=%s", response.Code, response.Body.String(), repo.linkedID)
	}
}

func TestObligationRoutesRequireOwner(t *testing.T) {
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/obligations", nil)
	obligationTestRouter(&ObligationHandler{Obligations: &obligationRepositoryStub{}}, false).ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestObligationRepaymentValidationErrorIsBadRequest(t *testing.T) {
	repo := &obligationRepositoryStub{err: repository.ErrObligationRepayment}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/obligations/obligation-1/repayments/transaction-1", nil)
	obligationTestRouter(&ObligationHandler{Obligations: repo}, true).ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("repayment status=%d body=%s err=%v", response.Code, response.Body.String(), errors.Unwrap(repo.err))
	}
}
