package usecase

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/repository"
)

var (
	ErrDailyReminderInvalid              = errors.New("daily reminder preference is invalid")
	ErrDailyReminderSenderNotConfigured  = errors.New("web push sender is not configured")
	ErrDailyReminderDeliveryUnavailable  = errors.New("web push delivery is not available")
	ErrDailyReminderSubscriptionRequired = errors.New("an active web push subscription is required")
	ErrWebPushSubscriptionInvalid        = errors.New("web push subscription is invalid")
)

const (
	defaultWebPushDeviceLabel = "Web browser"
	maxWebPushDeviceLabelLen  = 64
	maxWebPushUserAgentLen    = 512
)

// DailyReminderUserReader is the narrow account read needed for the
// authoritative IANA timezone. repository.UserRepository satisfies it.
type DailyReminderUserReader interface {
	FindByID(string) (*entity.User, error)
}

// DailyReminderWorkerActivation proves an actual sender-capable worker is
// deployed and heartbeating. The API fails closed if the check errors or the
// heartbeat is stale, so a configured secret alone cannot advertise delivery.
type DailyReminderWorkerActivation interface {
	DailyReminderWorkerActive(context.Context, time.Time, time.Duration) (bool, error)
}

type DailyReminderPreferenceInput struct {
	Enabled     *bool `json:"enabled"`
	MinuteOfDay *int  `json:"minute_of_day"`
}

type WebPushSubscriptionKeys struct {
	P256DH string `json:"p256dh"`
	Auth   string `json:"auth"`
}

type WebPushSubscriptionInput struct {
	Endpoint    string                  `json:"endpoint"`
	Keys        WebPushSubscriptionKeys `json:"keys"`
	DeviceLabel string                  `json:"device_label"`
	UserAgent   string                  `json:"-"`
}

type DailyReminderSubscriptionSummary struct {
	ID           string     `json:"id"`
	EndpointHost string     `json:"endpoint_host"`
	DeviceLabel  string     `json:"device_label"`
	RevokedAt    *time.Time `json:"revoked_at,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

type DailyReminderCapability struct {
	SenderConfigured  bool   `json:"sender_configured"`
	DeliveryAvailable bool   `json:"delivery_available"`
	CanEnable         bool   `json:"can_enable"`
	Operational       bool   `json:"operational"`
	VAPIDPublicKey    string `json:"vapid_public_key,omitempty"`
}

type DailyReminderStatus struct {
	Enabled       bool                               `json:"enabled"`
	MinuteOfDay   int                                `json:"minute_of_day"`
	Timezone      string                             `json:"timezone"`
	Subscriptions []DailyReminderSubscriptionSummary `json:"subscriptions"`
	Capability    DailyReminderCapability            `json:"capability"`
}

type WebPushRevocationResult struct {
	Revoked int `json:"revoked"`
}

// DailyReminderService owns the owner-scoped preference and subscription
// contract. DeliveryAvailable is still gated by a fresh sender-worker
// heartbeat through Activation, so a configured secret alone cannot claim an
// operational background reminder.
type DailyReminderService struct {
	Preferences       repository.DailyReminderRepository
	Users             DailyReminderUserReader
	Endpoints         WebPushEndpointValidator
	SenderConfigured  bool
	DeliveryAvailable bool
	Activation        DailyReminderWorkerActivation
	VAPIDPublicKey    string
	Now               func() time.Time
}

const dailyReminderActivationMaxAge = 3 * time.Minute

func NewDailyReminderService(preferences repository.DailyReminderRepository, users DailyReminderUserReader) *DailyReminderService {
	return &DailyReminderService{
		Preferences: preferences,
		Users:       users,
		Endpoints:   NewWebPushEndpointValidator(),
		Now:         func() time.Time { return time.Now().UTC() },
	}
}

func (s *DailyReminderService) Status(ctx context.Context, ownerID string) (*DailyReminderStatus, error) {
	if s == nil || s.Preferences == nil || s.Users == nil || strings.TrimSpace(ownerID) == "" {
		return nil, ErrDailyReminderInvalid
	}
	user, err := s.Users.FindByID(ownerID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		return nil, repository.ErrNotFound
	}
	preference, err := s.Preferences.GetPreference(ctx, ownerID)
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return nil, err
	}
	if preference == nil {
		preference = &entity.DailyReminderPreference{
			OwnerID:     ownerID,
			Enabled:     false,
			MinuteOfDay: entity.DefaultDailyReminderMinuteOfDay,
		}
	}
	subscriptions, err := s.Preferences.ListActiveSubscriptions(ctx, ownerID)
	if err != nil {
		return nil, err
	}
	summaries := make([]DailyReminderSubscriptionSummary, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		summaries = append(summaries, subscriptionSummary(subscription))
	}
	timezone := strings.TrimSpace(user.Timezone)
	senderConfigured, deliveryAvailable := s.capability(ctx)
	canEnable := deliveryAvailable && len(summaries) > 0
	status := &DailyReminderStatus{
		Enabled:       preference.Enabled,
		MinuteOfDay:   preference.MinuteOfDay,
		Timezone:      timezone,
		Subscriptions: summaries,
		Capability: DailyReminderCapability{
			SenderConfigured:  senderConfigured,
			DeliveryAvailable: deliveryAvailable,
			CanEnable:         canEnable,
			Operational:       canEnable && preference.Enabled,
			VAPIDPublicKey:    strings.TrimSpace(s.VAPIDPublicKey),
		},
	}
	return status, nil
}

func (s *DailyReminderService) UpdatePreference(ctx context.Context, ownerID string, input DailyReminderPreferenceInput) (*DailyReminderStatus, error) {
	if s == nil || s.Preferences == nil || strings.TrimSpace(ownerID) == "" ||
		input.Enabled == nil || input.MinuteOfDay == nil {
		return nil, ErrDailyReminderInvalid
	}
	if err := entity.ValidateDailyReminderMinute(*input.MinuteOfDay); err != nil {
		return nil, err
	}
	if *input.Enabled {
		senderConfigured, deliveryAvailable := s.capability(ctx)
		if !senderConfigured {
			return nil, ErrDailyReminderSenderNotConfigured
		}
		if !deliveryAvailable {
			return nil, ErrDailyReminderDeliveryUnavailable
		}
	}
	now := s.now()
	preference := &entity.DailyReminderPreference{
		OwnerID:     ownerID,
		Enabled:     *input.Enabled,
		MinuteOfDay: *input.MinuteOfDay,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.Preferences.SavePreference(ctx, preference, *input.Enabled); err != nil {
		if errors.Is(err, repository.ErrDailyReminderSubscriptionRequired) {
			return nil, ErrDailyReminderSubscriptionRequired
		}
		return nil, err
	}
	return s.Status(ctx, ownerID)
}

func (s *DailyReminderService) RegisterSubscription(ctx context.Context, ownerID string, input WebPushSubscriptionInput) (*DailyReminderSubscriptionSummary, error) {
	if s == nil || s.Preferences == nil || strings.TrimSpace(ownerID) == "" {
		return nil, ErrWebPushSubscriptionInvalid
	}
	endpoint, host, err := s.Endpoints.Validate(ctx, input.Endpoint)
	if err != nil {
		return nil, err
	}
	p256dh, auth, err := validateWebPushKeys(input.Keys)
	if err != nil {
		return nil, err
	}
	label := strings.TrimSpace(input.DeviceLabel)
	if label == "" {
		label = defaultWebPushDeviceLabel
	}
	if len(label) > maxWebPushDeviceLabelLen {
		return nil, ErrWebPushSubscriptionInvalid
	}
	userAgent := strings.TrimSpace(input.UserAgent)
	if len(userAgent) > maxWebPushUserAgentLen {
		userAgent = userAgent[:maxWebPushUserAgentLen]
	}
	now := s.now()
	subscription := &entity.WebPushSubscription{
		ID:           uuid.NewString(),
		OwnerID:      ownerID,
		Endpoint:     endpoint,
		EndpointHost: host,
		P256DHKey:    p256dh,
		AuthKey:      auth,
		DeviceLabel:  label,
		UserAgent:    userAgent,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if err := s.Preferences.UpsertSubscription(ctx, subscription); err != nil {
		return nil, err
	}
	summary := subscriptionSummary(*subscription)
	return &summary, nil
}

func (s *DailyReminderService) RevokeSubscription(ctx context.Context, ownerID, id string) error {
	if s == nil || s.Preferences == nil || strings.TrimSpace(ownerID) == "" || strings.TrimSpace(id) == "" {
		return repository.ErrNotFound
	}
	return s.Preferences.RevokeSubscription(ctx, ownerID, strings.TrimSpace(id), s.now())
}

func (s *DailyReminderService) RevokeAllSubscriptions(ctx context.Context, ownerID string) (int, error) {
	if s == nil || s.Preferences == nil || strings.TrimSpace(ownerID) == "" {
		return 0, repository.ErrNotFound
	}
	return s.Preferences.RevokeAllSubscriptions(ctx, ownerID, s.now())
}

func (s *DailyReminderService) capability(ctx context.Context) (bool, bool) {
	senderConfigured := s.SenderConfigured && strings.TrimSpace(s.VAPIDPublicKey) != ""
	if !senderConfigured || !s.DeliveryAvailable {
		return senderConfigured, false
	}
	if s.Activation == nil {
		return true, false
	}
	active, err := s.Activation.DailyReminderWorkerActive(ctx, s.now(), dailyReminderActivationMaxAge)
	if err != nil {
		return true, false
	}
	return true, active
}

func (s *DailyReminderService) now() time.Time {
	if s.Now == nil {
		return time.Now().UTC()
	}
	return s.Now().UTC()
}

func subscriptionSummary(subscription entity.WebPushSubscription) DailyReminderSubscriptionSummary {
	return DailyReminderSubscriptionSummary{
		ID:           subscription.ID,
		EndpointHost: subscription.EndpointHost,
		DeviceLabel:  subscription.DeviceLabel,
		RevokedAt:    subscription.RevokedAt,
		CreatedAt:    subscription.CreatedAt,
		UpdatedAt:    subscription.UpdatedAt,
	}
}

// validateWebPushKeys accepts base64url-encoded PushSubscription keys. The
// P-256 DH key must be an uncompressed 65-byte point and the auth secret must
// be 16 bytes, as defined by the Web Push encryption contract.
func validateWebPushKeys(keys WebPushSubscriptionKeys) (string, string, error) {
	p256dh, err := decodeWebPushKey(keys.P256DH, 65)
	if err != nil || p256dh[0] != 0x04 {
		return "", "", ErrWebPushSubscriptionInvalid
	}
	auth, err := decodeWebPushKey(keys.Auth, 16)
	if err != nil {
		return "", "", ErrWebPushSubscriptionInvalid
	}
	return base64.RawURLEncoding.EncodeToString(p256dh), base64.RawURLEncoding.EncodeToString(auth), nil
}

func decodeWebPushKey(value string, expected int) ([]byte, error) {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 512 {
		return nil, ErrWebPushSubscriptionInvalid
	}
	for _, encoding := range []*base64.Encoding{base64.RawURLEncoding, base64.URLEncoding} {
		decoded, err := encoding.DecodeString(value)
		if err == nil && len(decoded) == expected {
			return decoded, nil
		}
	}
	return nil, ErrWebPushSubscriptionInvalid
}
