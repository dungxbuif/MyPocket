package usecase

import (
	"context"
	"encoding/base64"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
)

type dailyReminderUserStub struct{ user *entity.User }

func (s dailyReminderUserStub) FindByID(string) (*entity.User, error) { return s.user, nil }

type dailyReminderActivationStub struct {
	active bool
	err    error
}

func (s dailyReminderActivationStub) DailyReminderWorkerActive(context.Context, time.Time, time.Duration) (bool, error) {
	return s.active, s.err
}

type dailyReminderRepoStub struct {
	preference    *entity.DailyReminderPreference
	subscriptions []entity.WebPushSubscription
	claims        map[string]bool
	saved         *entity.DailyReminderPreference
}

func (s *dailyReminderRepoStub) GetPreference(context.Context, string) (*entity.DailyReminderPreference, error) {
	if s.preference == nil {
		return nil, repository.ErrNotFound
	}
	copy := *s.preference
	return &copy, nil
}
func (s *dailyReminderRepoStub) SavePreference(_ context.Context, preference *entity.DailyReminderPreference, requireActive bool) error {
	if requireActive && len(s.activeSubscriptions()) == 0 {
		return repository.ErrDailyReminderSubscriptionRequired
	}
	copy := *preference
	s.preference = &copy
	s.saved = &copy
	return nil
}
func (s *dailyReminderRepoStub) ListActiveSubscriptions(context.Context, string) ([]entity.WebPushSubscription, error) {
	return s.activeSubscriptions(), nil
}
func (s *dailyReminderRepoStub) CountActiveSubscriptions(context.Context, string) (int, error) {
	return len(s.activeSubscriptions()), nil
}
func (s *dailyReminderRepoStub) UpsertSubscription(_ context.Context, subscription *entity.WebPushSubscription) error {
	s.subscriptions = append(s.subscriptions, *subscription)
	return nil
}
func (s *dailyReminderRepoStub) RevokeSubscription(_ context.Context, _, id string, _ time.Time) error {
	for i := range s.subscriptions {
		if s.subscriptions[i].ID == id {
			now := time.Now()
			s.subscriptions[i].RevokedAt = &now
			return nil
		}
	}
	return repository.ErrNotFound
}
func (s *dailyReminderRepoStub) RevokeAllSubscriptions(_ context.Context, _ string, _ time.Time) (int, error) {
	count := 0
	now := time.Now()
	for i := range s.subscriptions {
		if s.subscriptions[i].RevokedAt == nil {
			s.subscriptions[i].RevokedAt = &now
			count++
		}
	}
	if s.preference != nil {
		s.preference.Enabled = false
	}
	return count, nil
}
func (s *dailyReminderRepoStub) ClaimDailyReminder(_ context.Context, _ string, localDate time.Time, _ string, _ time.Time) (bool, error) {
	if s.claims == nil {
		s.claims = map[string]bool{}
	}
	key := localDate.Format("2006-01-02")
	if s.claims[key] {
		return false, nil
	}
	s.claims[key] = true
	return true, nil
}
func (s *dailyReminderRepoStub) activeSubscriptions() []entity.WebPushSubscription {
	result := make([]entity.WebPushSubscription, 0, len(s.subscriptions))
	for _, subscription := range s.subscriptions {
		if subscription.RevokedAt == nil {
			result = append(result, subscription)
		}
	}
	return result
}

func validWebPushInput(endpoint string) WebPushSubscriptionInput {
	p256dh := make([]byte, 65)
	p256dh[0] = 0x04
	return WebPushSubscriptionInput{
		Endpoint: endpoint,
		Keys: WebPushSubscriptionKeys{
			P256DH: base64.RawURLEncoding.EncodeToString(p256dh),
			Auth:   base64.RawURLEncoding.EncodeToString(make([]byte, 16)),
		},
	}
}

func newDailyReminderTestService(repo *dailyReminderRepoStub) *DailyReminderService {
	return &DailyReminderService{
		Preferences:       repo,
		Users:             dailyReminderUserStub{user: &entity.User{ID: "owner-1", Timezone: "Asia/Ho_Chi_Minh"}},
		Endpoints:         WebPushEndpointValidator{Resolve: func(context.Context, string) ([]net.IP, error) { return []net.IP{net.ParseIP("142.250.72.14")}, nil }},
		SenderConfigured:  true,
		DeliveryAvailable: true,
		Activation:        dailyReminderActivationStub{active: true},
		VAPIDPublicKey:    "public-key",
		Now:               func() time.Time { return time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC) },
	}
}

func TestDailyReminderStatusDefaultsAreOwnerScoped(t *testing.T) {
	repo := &dailyReminderRepoStub{}
	service := newDailyReminderTestService(repo)
	status, err := service.Status(context.Background(), "owner-1")
	if err != nil {
		t.Fatal(err)
	}
	if status.Enabled || status.MinuteOfDay != 1260 || status.Timezone != "Asia/Ho_Chi_Minh" || len(status.Subscriptions) != 0 || status.Capability.CanEnable {
		t.Fatalf("unexpected default status: %+v", status)
	}
	if status.Capability.Operational {
		t.Fatal("no subscription must not be operational")
	}
}

func TestDailyReminderEnableRequiresSenderAndSubscription(t *testing.T) {
	enabled, minute := true, 1260
	for _, tc := range []struct {
		name              string
		sender, delivery  bool
		subscriptionCount int
		want              error
	}{
		{"sender absent", false, true, 1, ErrDailyReminderSenderNotConfigured},
		{"delivery absent", true, false, 1, ErrDailyReminderDeliveryUnavailable},
		{"subscription absent", true, true, 0, ErrDailyReminderSubscriptionRequired},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &dailyReminderRepoStub{}
			for i := 0; i < tc.subscriptionCount; i++ {
				repo.subscriptions = append(repo.subscriptions, entity.WebPushSubscription{ID: "sub", OwnerID: "owner-1"})
			}
			service := newDailyReminderTestService(repo)
			service.SenderConfigured = tc.sender
			service.DeliveryAvailable = tc.delivery
			if !tc.sender {
				service.VAPIDPublicKey = ""
			}
			if _, err := service.UpdatePreference(context.Background(), "owner-1", DailyReminderPreferenceInput{Enabled: &enabled, MinuteOfDay: &minute}); !errors.Is(err, tc.want) {
				t.Fatalf("err=%v want=%v", err, tc.want)
			}
			if repo.saved != nil {
				t.Fatal("failed enable must not persist a preference")
			}
		})
	}
}

func TestDailyReminderEnablePersistsWhenSendCapable(t *testing.T) {
	repo := &dailyReminderRepoStub{subscriptions: []entity.WebPushSubscription{{ID: "sub-1", OwnerID: "owner-1"}}}
	service := newDailyReminderTestService(repo)
	enabled, minute := true, 22*60+15
	status, err := service.UpdatePreference(context.Background(), "owner-1", DailyReminderPreferenceInput{Enabled: &enabled, MinuteOfDay: &minute})
	if err != nil {
		t.Fatal(err)
	}
	if !status.Enabled || status.MinuteOfDay != minute || !status.Capability.CanEnable || !status.Capability.Operational {
		t.Fatalf("unexpected enabled status: %+v", status)
	}
	if repo.saved == nil || !repo.saved.Enabled {
		t.Fatal("preference was not persisted")
	}
}

func TestDailyReminderDeliveryFailsClosedWithoutFreshWorkerActivation(t *testing.T) {
	enabled, minute := true, 1260
	for _, tc := range []struct {
		name       string
		activation DailyReminderWorkerActivation
	}{
		{"heartbeat source absent", nil},
		{"heartbeat absent", dailyReminderActivationStub{}},
		{"heartbeat check errors", dailyReminderActivationStub{err: errors.New("database unavailable")}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &dailyReminderRepoStub{subscriptions: []entity.WebPushSubscription{{ID: "sub-1", OwnerID: "owner-1"}}}
			service := newDailyReminderTestService(repo)
			service.Activation = tc.activation
			status, err := service.Status(context.Background(), "owner-1")
			if err != nil {
				t.Fatal(err)
			}
			if !status.Capability.SenderConfigured || status.Capability.DeliveryAvailable || status.Capability.CanEnable || status.Capability.Operational {
				t.Fatalf("activation gate must fail closed: %+v", status.Capability)
			}
			if _, err := service.UpdatePreference(context.Background(), "owner-1", DailyReminderPreferenceInput{Enabled: &enabled, MinuteOfDay: &minute}); !errors.Is(err, ErrDailyReminderDeliveryUnavailable) {
				t.Fatalf("enable without activation err=%v", err)
			}
			if repo.saved != nil {
				t.Fatal("failed enable must not persist a preference")
			}
		})
	}

	repo := &dailyReminderRepoStub{subscriptions: []entity.WebPushSubscription{{ID: "sub-1", OwnerID: "owner-1"}}}
	service := newDailyReminderTestService(repo)
	service.Activation = dailyReminderActivationStub{active: true}
	status, err := service.Status(context.Background(), "owner-1")
	if err != nil {
		t.Fatal(err)
	}
	if !status.Capability.DeliveryAvailable || !status.Capability.CanEnable {
		t.Fatalf("fresh activation must be deliverable: %+v", status.Capability)
	}
}

func TestDailyReminderRejectsInvalidMinuteAndMissingFields(t *testing.T) {
	repo := &dailyReminderRepoStub{}
	service := newDailyReminderTestService(repo)
	for _, minute := range []int{-1, 1440} {
		enabled := false
		if _, err := service.UpdatePreference(context.Background(), "owner-1", DailyReminderPreferenceInput{Enabled: &enabled, MinuteOfDay: &minute}); !errors.Is(err, entity.ErrDailyReminderMinuteInvalid) {
			t.Fatalf("minute %d err=%v", minute, err)
		}
	}
	if _, err := service.UpdatePreference(context.Background(), "owner-1", DailyReminderPreferenceInput{}); !errors.Is(err, ErrDailyReminderInvalid) {
		t.Fatalf("missing fields err=%v", err)
	}
}

func TestDailyReminderDisableDoesNotRequireSubscription(t *testing.T) {
	repo := &dailyReminderRepoStub{preference: &entity.DailyReminderPreference{OwnerID: "owner-1", Enabled: true, MinuteOfDay: 1260}}
	service := newDailyReminderTestService(repo)
	enabled, minute := false, 1260
	status, err := service.UpdatePreference(context.Background(), "owner-1", DailyReminderPreferenceInput{Enabled: &enabled, MinuteOfDay: &minute})
	if err != nil || status.Enabled || status.Capability.Operational {
		t.Fatalf("disable status=%+v err=%v", status, err)
	}
}

func TestWebPushSubscriptionValidationStoresNoSecretsInSummary(t *testing.T) {
	repo := &dailyReminderRepoStub{}
	service := newDailyReminderTestService(repo)
	summary, err := service.RegisterSubscription(context.Background(), "owner-1", validWebPushInput("https://fcm.googleapis.com/fcm/send/device-1"))
	if err != nil {
		t.Fatal(err)
	}
	if summary.ID == "" || summary.EndpointHost != "fcm.googleapis.com" || summary.DeviceLabel != "Web browser" {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if len(repo.subscriptions) != 1 || repo.subscriptions[0].P256DHKey == "" || repo.subscriptions[0].AuthKey == "" {
		t.Fatal("subscription keys were not stored server-side")
	}
	for _, tc := range []struct {
		name  string
		input WebPushSubscriptionInput
		want  error
	}{
		{"http", validWebPushInput("http://fcm.googleapis.com/fcm/send/device-1"), ErrWebPushEndpointInvalid},
		{"arbitrary host", validWebPushInput("https://example.com/push"), ErrWebPushEndpointInvalid},
		{"loopback", validWebPushInput("https://127.0.0.1/push"), ErrWebPushEndpointInvalid},
		{"userinfo", validWebPushInput("https://user@fcm.googleapis.com/push"), ErrWebPushEndpointInvalid},
		{"wrong port", validWebPushInput("https://fcm.googleapis.com:8443/push"), ErrWebPushEndpointInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := newDailyReminderTestService(&dailyReminderRepoStub{}).RegisterSubscription(context.Background(), "owner-1", tc.input); !errors.Is(err, tc.want) {
				t.Fatalf("err=%v want=%v", err, tc.want)
			}
		})
	}
	badKeys := validWebPushInput("https://fcm.googleapis.com/fcm/send/device-1")
	badKeys.Keys.P256DH = base64.RawURLEncoding.EncodeToString(make([]byte, 64))
	if _, err := service.RegisterSubscription(context.Background(), "owner-1", badKeys); !errors.Is(err, ErrWebPushSubscriptionInvalid) {
		t.Fatalf("short p256dh err=%v", err)
	}
	badKeys = validWebPushInput("https://fcm.googleapis.com/fcm/send/device-1")
	badKeys.Keys.Auth = "not base64!"
	if _, err := service.RegisterSubscription(context.Background(), "owner-1", badKeys); !errors.Is(err, ErrWebPushSubscriptionInvalid) {
		t.Fatalf("bad auth err=%v", err)
	}
}

func TestWebPushEndpointValidatorRejectsPrivateDNSAndAllowsPushServices(t *testing.T) {
	base := WebPushEndpointValidator{Resolve: func(context.Context, string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("142.250.72.14")}, nil
	}}
	for _, endpoint := range []string{
		"https://fcm.googleapis.com/fcm/send/a",
		"https://sub.updates.push.services.mozilla.com/wpush/v2/a",
		"https://web.push.apple.com/QGVsbG8",
		"https://wns2-par02p.notify.windows.com/w/?token=a",
	} {
		if _, host, err := base.Validate(context.Background(), endpoint); err != nil || host == "" {
			t.Fatalf("allowed endpoint %q host=%q err=%v", endpoint, host, err)
		}
	}
	for _, endpoint := range []string{
		"https://fcm.googleapis.com.evil.example/push",
		"https://evilsuffixfcm.googleapis.com/push",
		"https://fcm.googleapis.com@evil.example/push",
		"https://fcm.googleapis.com:443.evil.example/push",
	} {
		if _, _, err := base.Validate(context.Background(), endpoint); !errors.Is(err, ErrWebPushEndpointInvalid) {
			t.Fatalf("endpoint %q err=%v", endpoint, err)
		}
	}
	for _, ip := range []string{"127.0.0.1", "10.0.0.1", "169.254.1.1", "100.64.0.1", "::1", "fe80::1"} {
		validator := WebPushEndpointValidator{Resolve: func(context.Context, string) ([]net.IP, error) {
			return []net.IP{net.ParseIP(ip)}, nil
		}}
		if _, _, err := validator.Validate(context.Background(), "https://fcm.googleapis.com/push"); !errors.Is(err, ErrWebPushEndpointInvalid) {
			t.Fatalf("destination %s err=%v", ip, err)
		}
	}
	if _, _, err := (WebPushEndpointValidator{Resolve: func(context.Context, string) ([]net.IP, error) {
		return nil, errors.New("dns failure")
	}}).Validate(context.Background(), "https://fcm.googleapis.com/push"); !errors.Is(err, ErrWebPushEndpointInvalid) {
		t.Fatalf("dns failure err=%v", err)
	}
}

func TestDailyReminderRevocationIsOwnerScopedAndDisablesPreference(t *testing.T) {
	repo := &dailyReminderRepoStub{
		preference:    &entity.DailyReminderPreference{OwnerID: "owner-1", Enabled: true, MinuteOfDay: 1260},
		subscriptions: []entity.WebPushSubscription{{ID: "sub-1", OwnerID: "owner-1"}},
	}
	service := newDailyReminderTestService(repo)
	if err := service.RevokeSubscription(context.Background(), "owner-1", "missing"); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("missing err=%v", err)
	}
	if revoked, err := service.RevokeAllSubscriptions(context.Background(), "owner-1"); err != nil || revoked != 1 {
		t.Fatalf("revoked=%d err=%v", revoked, err)
	}
	if repo.preference.Enabled {
		t.Fatal("revoke-all must disable the owner preference")
	}
}
