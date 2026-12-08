package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
	"github.com/mypocket/backend/internal/usecase"
)

type dailyReminderHTTPUser struct{ user *entity.User }

func (u dailyReminderHTTPUser) FindByID(string) (*entity.User, error) { return u.user, nil }

type dailyReminderHTTPRepo struct {
	preference    *entity.DailyReminderPreference
	subscriptions []entity.WebPushSubscription
}

func (r *dailyReminderHTTPRepo) GetPreference(context.Context, string) (*entity.DailyReminderPreference, error) {
	if r.preference == nil {
		return nil, repository.ErrNotFound
	}
	copy := *r.preference
	return &copy, nil
}
func (r *dailyReminderHTTPRepo) SavePreference(_ context.Context, preference *entity.DailyReminderPreference, requireActive bool) error {
	if requireActive && len(r.active()) == 0 {
		return repository.ErrDailyReminderSubscriptionRequired
	}
	copy := *preference
	r.preference = &copy
	return nil
}
func (r *dailyReminderHTTPRepo) ListActiveSubscriptions(context.Context, string) ([]entity.WebPushSubscription, error) {
	return r.active(), nil
}
func (r *dailyReminderHTTPRepo) CountActiveSubscriptions(context.Context, string) (int, error) {
	return len(r.active()), nil
}
func (r *dailyReminderHTTPRepo) UpsertSubscription(_ context.Context, subscription *entity.WebPushSubscription) error {
	r.subscriptions = append(r.subscriptions, *subscription)
	return nil
}
func (r *dailyReminderHTTPRepo) RevokeSubscription(_ context.Context, owner, id string, _ time.Time) error {
	for index := range r.subscriptions {
		if r.subscriptions[index].ID == id && r.subscriptions[index].OwnerID == owner {
			now := time.Now()
			r.subscriptions[index].RevokedAt = &now
			return nil
		}
	}
	return repository.ErrNotFound
}
func (r *dailyReminderHTTPRepo) RevokeAllSubscriptions(_ context.Context, _ string, _ time.Time) (int, error) {
	return len(r.active()), nil
}
func (r *dailyReminderHTTPRepo) ClaimDailyReminder(context.Context, string, time.Time, string, time.Time) (bool, error) {
	return true, nil
}
func (r *dailyReminderHTTPRepo) active() []entity.WebPushSubscription {
	result := []entity.WebPushSubscription{}
	for _, subscription := range r.subscriptions {
		if subscription.RevokedAt == nil {
			result = append(result, subscription)
		}
	}
	return result
}

func dailyReminderHTTPInput(endpoint string) usecase.WebPushSubscriptionInput {
	p256dh := make([]byte, 65)
	p256dh[0] = 0x04
	return usecase.WebPushSubscriptionInput{
		Endpoint: endpoint,
		Keys: usecase.WebPushSubscriptionKeys{
			P256DH: base64.RawURLEncoding.EncodeToString(p256dh),
			Auth:   base64.RawURLEncoding.EncodeToString(make([]byte, 16)),
		},
	}
}

func dailyReminderHTTPRouter(service *usecase.DailyReminderService) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set(contextUserIDKey, "owner-1"); c.Next() })
	handler := &DailyReminderHandler{Service: service}
	router.GET("/notifications/daily-reminder", handler.GetDailyReminder)
	router.PUT("/notifications/daily-reminder", handler.UpdateDailyReminder)
	router.POST("/notifications/web-push-subscriptions", handler.RegisterWebPushSubscription)
	router.DELETE("/notifications/web-push-subscriptions", handler.RevokeAllWebPushSubscriptions)
	router.DELETE("/notifications/web-push-subscriptions/:id", handler.RevokeWebPushSubscription)
	return router
}

type dailyReminderHTTPActivation struct{}

func (dailyReminderHTTPActivation) DailyReminderWorkerActive(context.Context, time.Time, time.Duration) (bool, error) {
	return true, nil
}

func dailyReminderHTTPService(repo *dailyReminderHTTPRepo) *usecase.DailyReminderService {
	return &usecase.DailyReminderService{
		Preferences: repo,
		Users:       dailyReminderHTTPUser{user: &entity.User{ID: "owner-1", Timezone: "Asia/Ho_Chi_Minh"}},
		Endpoints: usecase.WebPushEndpointValidator{Resolve: func(context.Context, string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("142.250.72.14")}, nil
		}},
		SenderConfigured:  true,
		DeliveryAvailable: true,
		Activation:        dailyReminderHTTPActivation{},
		VAPIDPublicKey:    "public-key",
		Now:               func() time.Time { return time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC) },
	}
}

func TestDailyReminderRoutesAreAuthenticatedAndComplete(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := &Router{Engine: gin.New(), AuthMiddleware: &AuthMiddleware{}}
	router.RegisterDailyReminderRoutes(&DailyReminderHandler{})
	routes := map[string]bool{}
	for _, route := range router.Engine.Routes() {
		routes[route.Method+" "+route.Path] = true
	}
	for _, expected := range []string{
		"GET /api/v1/notifications/daily-reminder",
		"PUT /api/v1/notifications/daily-reminder",
		"POST /api/v1/notifications/web-push-subscriptions",
		"DELETE /api/v1/notifications/web-push-subscriptions",
		"DELETE /api/v1/notifications/web-push-subscriptions/:id",
	} {
		if !routes[expected] {
			t.Fatalf("missing route %s", expected)
		}
	}
}

func TestDailyReminderHandlerReturnsCapabilityAndStableErrors(t *testing.T) {
	repo := &dailyReminderHTTPRepo{}
	service := dailyReminderHTTPService(repo)
	router := dailyReminderHTTPRouter(service)

	get := httptest.NewRecorder()
	router.ServeHTTP(get, httptest.NewRequest(http.MethodGet, "/notifications/daily-reminder", nil))
	if get.Code != http.StatusOK || !strings.Contains(get.Body.String(), `"minute_of_day":1260`) || !strings.Contains(get.Body.String(), `"timezone":"Asia/Ho_Chi_Minh"`) {
		t.Fatalf("status response: %d %s", get.Code, get.Body.String())
	}

	invalid := httptest.NewRecorder()
	router.ServeHTTP(invalid, httptest.NewRequest(http.MethodPut, "/notifications/daily-reminder", strings.NewReader(`{"enabled":true,"minute_of_day":1440}`)))
	if invalid.Code != http.StatusBadRequest || !strings.Contains(invalid.Body.String(), dailyReminderInvalidCode) {
		t.Fatalf("invalid minute response: %d %s", invalid.Code, invalid.Body.String())
	}

	service.SenderConfigured = false
	service.VAPIDPublicKey = ""
	blocked := httptest.NewRecorder()
	router.ServeHTTP(blocked, httptest.NewRequest(http.MethodPut, "/notifications/daily-reminder", strings.NewReader(`{"enabled":true,"minute_of_day":1260}`)))
	if blocked.Code != http.StatusConflict || !strings.Contains(blocked.Body.String(), dailyReminderSenderNotConfiguredCode) || repo.preference != nil {
		t.Fatalf("sender gate response: %d %s", blocked.Code, blocked.Body.String())
	}

	service.SenderConfigured = true
	service.VAPIDPublicKey = "public-key"
	missingSubscription := httptest.NewRecorder()
	router.ServeHTTP(missingSubscription, httptest.NewRequest(http.MethodPut, "/notifications/daily-reminder", strings.NewReader(`{"enabled":true,"minute_of_day":1260}`)))
	if missingSubscription.Code != http.StatusConflict || !strings.Contains(missingSubscription.Body.String(), dailyReminderSubscriptionRequiredCode) {
		t.Fatalf("subscription gate response: %d %s", missingSubscription.Code, missingSubscription.Body.String())
	}
}

func TestDailyReminderSubscriptionHandlerNeverEchoesSecrets(t *testing.T) {
	repo := &dailyReminderHTTPRepo{}
	service := dailyReminderHTTPService(repo)
	router := dailyReminderHTTPRouter(service)

	bad := dailyReminderHTTPInput("http://example.com/push")
	badBody, _ := json.Marshal(bad)
	badResponse := httptest.NewRecorder()
	router.ServeHTTP(badResponse, httptest.NewRequest(http.MethodPost, "/notifications/web-push-subscriptions", bytes.NewReader(badBody)))
	if badResponse.Code != http.StatusBadRequest || !strings.Contains(badResponse.Body.String(), webPushEndpointInvalidCode) {
		t.Fatalf("bad endpoint response: %d %s", badResponse.Code, badResponse.Body.String())
	}

	input := dailyReminderHTTPInput("https://fcm.googleapis.com/fcm/send/device-1")
	body, _ := json.Marshal(input)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/notifications/web-push-subscriptions", bytes.NewReader(body)))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"endpoint_host":"fcm.googleapis.com"`) {
		t.Fatalf("register response: %d %s", response.Code, response.Body.String())
	}
	for _, forbidden := range []string{input.Endpoint, input.Keys.P256DH, input.Keys.Auth, "p256dh", "auth"} {
		if strings.Contains(response.Body.String(), forbidden) {
			t.Fatalf("registration echoed server-only material %q: %s", forbidden, response.Body.String())
		}
	}

	foreign := httptest.NewRecorder()
	router.ServeHTTP(foreign, httptest.NewRequest(http.MethodDelete, "/notifications/web-push-subscriptions/missing", nil))
	if foreign.Code != http.StatusNotFound || !strings.Contains(foreign.Body.String(), webPushSubscriptionNotFoundCode) {
		t.Fatalf("foreign revoke response: %d %s", foreign.Code, foreign.Body.String())
	}

	all := httptest.NewRecorder()
	router.ServeHTTP(all, httptest.NewRequest(http.MethodDelete, "/notifications/web-push-subscriptions", nil))
	if all.Code != http.StatusOK || !strings.Contains(all.Body.String(), `"revoked":1`) {
		t.Fatalf("revoke-all response: %d %s", all.Code, all.Body.String())
	}
}
