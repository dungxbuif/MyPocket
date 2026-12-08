package entity

import (
	"errors"
	"fmt"
	"time"
)

const (
	// DefaultDailyReminderMinuteOfDay is 21:00 in the account timezone. It
	// matches the native daily reminder default.
	DefaultDailyReminderMinuteOfDay = 21 * 60
	// MaxDailyReminderMinuteOfDay is 23:59.
	MaxDailyReminderMinuteOfDay = 24*60 - 1
)

var (
	ErrDailyReminderMinuteInvalid   = errors.New("daily reminder minute must be between 0 and 1439")
	ErrDailyReminderTimezoneInvalid = errors.New("daily reminder timezone is invalid")
	ErrDailyReminderClaimInvalid    = errors.New("daily reminder claim is invalid")
)

// DailyReminderPreference is one owner's local sending time. The minute is
// interpreted in the owner's current account timezone at send time; no
// timezone copy is stored here, so a timezone edit applies to later sends.
type DailyReminderPreference struct {
	OwnerID     string    `json:"-" gorm:"primaryKey"`
	Enabled     bool      `json:"enabled" gorm:"not null;default:false"`
	MinuteOfDay int       `json:"minute_of_day" gorm:"not null;default:1260"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

func (DailyReminderPreference) TableName() string { return "daily_reminder_preferences" }

// WebPushSubscription is an owner-scoped browser push destination. Endpoint
// and key material are deliberately omitted from JSON; only metadata is ever
// returned to a client. Delivery code reads the secrets server-side.
type WebPushSubscription struct {
	ID            string     `json:"id" gorm:"primaryKey"`
	OwnerID       string     `json:"-" gorm:"not null;index"`
	Endpoint      string     `json:"-" gorm:"not null"`
	EndpointHost  string     `json:"endpoint_host" gorm:"not null"`
	P256DHKey     string     `json:"-" gorm:"column:p256dh_key;not null"`
	AuthKey       string     `json:"-" gorm:"not null"`
	DeviceLabel   string     `json:"device_label" gorm:"not null;default:''"`
	UserAgent     string     `json:"-" gorm:"not null;default:''"`
	FailureCount  int        `json:"-" gorm:"not null;default:0"`
	LastSuccessAt *time.Time `json:"-" gorm:"column:last_success_at"`
	RevokedAt     *time.Time `json:"revoked_at,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

func (WebPushSubscription) TableName() string { return "web_push_subscriptions" }

// DailyReminderClaim is the durable idempotency key for one owner and one
// account-local calendar date. The unique primary key is the claim.
type DailyReminderClaim struct {
	OwnerID   string    `gorm:"primaryKey"`
	LocalDate time.Time `gorm:"type:date;primaryKey"`
	Timezone  string    `gorm:"not null"`
	ClaimedAt time.Time `gorm:"not null"`
}

func (DailyReminderClaim) TableName() string { return "daily_reminder_claims" }

// DailyReminderDue is the pure result of evaluating one owner's reminder
// schedule at an instant. LocalDate is the account-local YYYY-MM-DD label used
// as the claim key.
type DailyReminderDue struct {
	Due         bool
	LocalDate   string
	LocalMinute int
}

func ValidateDailyReminderMinute(minute int) error {
	if minute < 0 || minute > MaxDailyReminderMinuteOfDay {
		return ErrDailyReminderMinuteInvalid
	}
	return nil
}

// EvaluateDailyReminderDue decides whether today's reminder is a candidate.
// It deliberately does not catch up: before the selected minute it is not due,
// after it the rest of the same local day is late-but-due, and a missed local
// day is never replayed on a later day. A claim for the same local date wins
// over the clock. An empty lastClaimedLocalDate means no claim.
func EvaluateDailyReminderDue(now time.Time, timezone string, minuteOfDay int, lastClaimedLocalDate string) (DailyReminderDue, error) {
	if err := ValidateDailyReminderMinute(minuteOfDay); err != nil {
		return DailyReminderDue{}, err
	}
	location, err := time.LoadLocation(timezone)
	if err != nil || location == nil {
		return DailyReminderDue{}, fmt.Errorf("%w: %q", ErrDailyReminderTimezoneInvalid, timezone)
	}
	if lastClaimedLocalDate != "" {
		if _, err := time.Parse("2006-01-02", lastClaimedLocalDate); err != nil {
			return DailyReminderDue{}, ErrDailyReminderClaimInvalid
		}
	}
	local := now.In(location)
	localDate := local.Format("2006-01-02")
	localMinute := local.Hour()*60 + local.Minute()
	result := DailyReminderDue{LocalDate: localDate, LocalMinute: localMinute}
	if lastClaimedLocalDate != "" && lastClaimedLocalDate >= localDate {
		return result, nil
	}
	result.Due = localMinute >= minuteOfDay
	return result, nil
}
