package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
	"github.com/mypocket/backend/internal/usecase"
)

type bankNotificationAuthorityRepoStub struct {
	value *entity.AssistantDelegation
}

func (r *bankNotificationAuthorityRepoStub) Create(_ context.Context, value *entity.AssistantDelegation) error {
	copy := *value
	r.value = &copy
	return nil
}

func (r *bankNotificationAuthorityRepoStub) FindByLookup(_ context.Context, lookup string) (*entity.AssistantDelegation, error) {
	if r.value == nil || r.value.LookupID != lookup {
		return nil, repository.ErrNotFound
	}
	copy := *r.value
	return &copy, nil
}

func (r *bankNotificationAuthorityRepoStub) FindByID(_ context.Context, id string) (*entity.AssistantDelegation, error) {
	if r.value == nil || r.value.ID != id {
		return nil, repository.ErrNotFound
	}
	copy := *r.value
	return &copy, nil
}

func (r *bankNotificationAuthorityRepoStub) ListByOwner(context.Context, string) ([]entity.AssistantDelegation, error) {
	return nil, nil
}

func (r *bankNotificationAuthorityRepoStub) Revoke(_ context.Context, owner, id string, at time.Time) error {
	if r.value == nil || r.value.OwnerID != owner || r.value.ID != id {
		return repository.ErrNotFound
	}
	r.value.RevokedAt = &at
	return nil
}

func (r *bankNotificationAuthorityRepoStub) TouchLastUsed(context.Context, string, time.Time) error {
	return nil
}

func TestBankNotificationDeviceAuthorityIsScopedAndOwnerRevocable(t *testing.T) {
	gin.SetMode(gin.TestMode)
	repo := &bankNotificationAuthorityRepoStub{}
	h := &BankNotificationImportHandler{Delegations: usecase.NewAssistantDelegationService(repo)}
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(contextUserIDKey, "owner-a")
		c.Set(contextAdvisorPrincipalKey, usecase.Principal{OwnerID: "owner-a", CredentialKind: "session"})
		c.Next()
	})
	router.POST("/notification-imports/device-authority", h.CreateDeviceAuthority)
	router.DELETE("/notification-imports/device-authority/:id", h.RevokeDeviceAuthority)

	issued := httptest.NewRecorder()
	router.ServeHTTP(issued, httptest.NewRequest(http.MethodPost, "/notification-imports/device-authority", nil))
	if issued.Code != http.StatusCreated {
		t.Fatalf("issue status=%d body=%s", issued.Code, issued.Body.String())
	}
	var envelope struct {
		Data struct {
			ID     string `json:"id"`
			Secret string `json:"secret"`
		} `json:"data"`
	}
	if err := json.Unmarshal(issued.Body.Bytes(), &envelope); err != nil || envelope.Data.ID == "" || envelope.Data.Secret == "" {
		t.Fatalf("authority response missing one-time secret: %s", issued.Body.String())
	}
	if _, err := h.Delegations.Authenticate(context.Background(), envelope.Data.Secret, http.MethodPost, "/api/v1/notification-imports"); err != nil {
		t.Fatalf("issued authority cannot submit import: %v", err)
	}
	if _, err := h.Delegations.Authenticate(context.Background(), envelope.Data.Secret, http.MethodGet, "/api/v1/notification-imports"); err == nil {
		t.Fatal("issued authority unexpectedly grants read access")
	}

	apiKeyRouter := gin.New()
	apiKeyRouter.Use(func(c *gin.Context) {
		c.Set(contextUserIDKey, "owner-a")
		c.Set(contextAdvisorPrincipalKey, usecase.Principal{OwnerID: "owner-a", CredentialKind: "user_api_key"})
		c.Next()
	})
	apiKeyRouter.POST("/notification-imports/device-authority", h.CreateDeviceAuthority)
	apiKeyResponse := httptest.NewRecorder()
	apiKeyRouter.ServeHTTP(apiKeyResponse, httptest.NewRequest(http.MethodPost, "/notification-imports/device-authority", nil))
	if apiKeyResponse.Code != http.StatusUnauthorized {
		t.Fatalf("api-key issue status=%d body=%s", apiKeyResponse.Code, apiKeyResponse.Body.String())
	}

	revoked := httptest.NewRecorder()
	router.ServeHTTP(revoked, httptest.NewRequest(http.MethodDelete, "/notification-imports/device-authority/"+envelope.Data.ID, nil))
	if revoked.Code != http.StatusNoContent {
		t.Fatalf("revoke status=%d body=%s", revoked.Code, revoked.Body.String())
	}
	if _, err := h.Delegations.Authenticate(context.Background(), envelope.Data.Secret, http.MethodPost, "/api/v1/notification-imports"); err == nil {
		t.Fatal("revoked device authority still authenticates")
	}
}
