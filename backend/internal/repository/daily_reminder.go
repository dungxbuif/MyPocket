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
