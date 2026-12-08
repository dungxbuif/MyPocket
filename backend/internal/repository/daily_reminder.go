package repository

import (
	"context"
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

// ErrDailyReminderSubscriptionRequired is returned when an owner tries to
// enable reminders without an active web push subscription.
var ErrDailyReminderSubscriptionRequired = errors.New("an active web push subscription is required")

// ErrDailyReminderLeaseLost is returned when a delivery update arrives after
// another worker reclaimed the expired lease. The caller must not retry the
// provider send under the stale lease.
var ErrDailyReminderLeaseLost = errors.New("daily reminder delivery lease lost")

// DailyReminderRepository owns the owner-scoped reminder preference,
// subscriptions and the durable per-local-date claim. Callers must always pass
// the authenticated owner.
type DailyReminderRepository interface {
	GetPreference(context.Context, string) (*entity.DailyReminderPreference, error)
	SavePreference(context.Context, *entity.DailyReminderPreference, bool) error
	ListActiveSubscriptions(context.Context, string) ([]entity.WebPushSubscription, error)
	CountActiveSubscriptions(context.Context, string) (int, error)
	UpsertSubscription(context.Context, *entity.WebPushSubscription) error
	RevokeSubscription(context.Context, string, string, time.Time) error
	RevokeAllSubscriptions(context.Context, string, time.Time) (int, error)
	ClaimDailyReminder(context.Context, string, time.Time, string, time.Time) (bool, error)
}

// DailyReminderDeliveryJob is one leased owner/local-date delivery. Timezone
// is the current account timezone read at claim time; StoredTimezone is the
// timezone used when the row was enqueued. The worker re-evaluates the current
// timezone and minute before sending so a preference/timezone edit has
// explicit same-day semantics.
type DailyReminderDeliveryJob struct {
	OwnerID        string    `gorm:"column:owner_id"`
	LocalDate      time.Time `gorm:"column:local_date"`
	Timezone       string    `gorm:"column:timezone"`
	StoredTimezone string    `gorm:"column:stored_timezone"`
	Attempts       int       `gorm:"column:attempts"`
	LeaseUntil     time.Time `gorm:"-"`
}

// DailyReminderTargetOutcome is the worker's result for one subscription.
// Reason must be a bounded machine code, never endpoint/key material.
type DailyReminderTargetOutcome struct {
	SubscriptionID string
	State          string
	Reason         string
	AvailableAt    time.Time
}

// DailyReminderSchedule is one enabled owner schedule with the current account
// timezone. It carries no endpoint or key material.
type DailyReminderSchedule = entity.DailyReminderSchedule

// DailyReminderDeliveryRepository is the durable queue/lease surface used by
// the worker. It also exposes the operational heartbeat used by the API
// capability gate. Implementations must fence every terminal/retry update with
// the lease returned by ClaimDailyReminderDeliveries.
type DailyReminderDeliveryRepository interface {
	ListEnabledDailyReminderSchedules(context.Context) ([]DailyReminderSchedule, error)
	GetPreference(context.Context, string) (*entity.DailyReminderPreference, error)
	EnqueueDailyReminder(context.Context, string, time.Time, string, time.Time) (bool, error)
	ExpireStaleDailyReminderDeliveries(context.Context, string, time.Time, time.Time) (int, error)
	ClaimDailyReminderDeliveries(context.Context, time.Time, int, time.Duration) ([]DailyReminderDeliveryJob, error)
	ListDailyReminderTargets(context.Context, string, time.Time) ([]entity.DailyReminderDeliveryTarget, error)
	LoadDailyReminderSubscription(context.Context, string, string) (*entity.WebPushSubscription, error)
	FinishDailyReminderDelivery(context.Context, DailyReminderDeliveryJob, []DailyReminderTargetOutcome, time.Time) error
	CancelDailyReminderDelivery(context.Context, DailyReminderDeliveryJob, string, string, time.Time) error
	RecordDailyReminderWorkerHeartbeat(context.Context, time.Time) error
	DailyReminderWorkerActive(context.Context, time.Time, time.Duration) (bool, error)
}
