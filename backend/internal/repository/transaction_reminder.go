package repository

import (
	"context"
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

// ErrTransactionReminderLeaseLost is returned when a finish, cancel or target
// materialization arrives after another worker reclaimed the expired lease,
// or after the reminder was rescheduled, cleared, expired or deleted. The
// caller must not retry the provider send under the stale lease.
var ErrTransactionReminderLeaseLost = errors.New("transaction reminder delivery lease lost")

const (
	// TransactionReminderDeliveryLateness is the fixed window after
	// remind_at inside which the worker may still deliver the reminder.
	// Later jobs are expired without ever sending so an old reminder is
	// never backfilled to a browser that registered after it was due.
	TransactionReminderDeliveryLateness = 15 * time.Minute

	// TransactionReminderTargetMaxAttempts bounds how many transient
	// failures one browser target may accumulate before it becomes
	// terminal and can never be retried again.
	TransactionReminderTargetMaxAttempts = 3

	// TransactionReminderClaimLimit bounds how many due jobs one worker
	// pass may lease and how many rows an expiry pass may retire.
	TransactionReminderClaimLimit = 100
)

// TransactionReminderDeliveryJob is the leased worker view of one due
// reminder job. LeaseUntil is the exact claim fence: every finish, cancel,
// target materialization and update must present the same job ID and lease
// to be applied. The type carries only the reminder instant and delivery
// state; no ledger display content belongs here.
type TransactionReminderDeliveryJob struct {
	ID               string    `gorm:"column:id"`
	OwnerID          string    `gorm:"column:owner_id"`
	TransactionID    string    `gorm:"column:transaction_id"`
	ReminderRevision int64     `gorm:"column:reminder_revision"`
	RemindAt         time.Time `gorm:"column:remind_at"`
	Attempts         int       `gorm:"column:attempts"`
	LeaseUntil       time.Time `gorm:"-"`
}

// TransactionReminderRecheck is the pre-send validation of the current
// financial row against the claimed job.
type TransactionReminderRecheck struct {
	Sendable bool
	// Reason is a bounded machine code: transaction_missing, owner_changed,
	// reminder_cleared, reminder_rescheduled, not_due, late or lease_lost.
	// It never carries provider, owner or ledger content.
	Reason string
}

// TransactionReminderTargetOutcome is the worker's terminal result for one
// browser target. State must be one of the entity target states sent,
// retry, failed or revoked; Reason must be a bounded machine code.
type TransactionReminderTargetOutcome struct {
	SubscriptionID string
	State          string
	Reason         string
	AvailableAt    time.Time
}

// TransactionReminderDeliveryRepository is the durable worker-facing queue
// surface for per-transaction browser reminders (ADR-033). A claim leases
// due jobs with FOR UPDATE SKIP LOCKED inside the fixed lateness window;
// every state change is fenced by the exact job ID and lease returned by
// that claim. Sender/transport wiring and the API capability gate are
// separate slices.
type TransactionReminderDeliveryRepository interface {
	// ExpireLateTransactionReminders retires jobs whose remind_at left the
	// lateness window without ever sending, including crashed processing
	// rows whose lease already expired. A processing row with a live lease
	// is never expired underneath its worker. It returns the number of
	// jobs newly expired.
	ExpireLateTransactionReminders(ctx context.Context, now time.Time, lateness time.Duration, limit int) (int, error)
	// ClaimDueTransactionReminders leases at most limit due jobs whose
	// remind_at instant is inside the lateness window, with SKIP LOCKED so
	// overlapping workers never share a job. A pending or retry row is
	// claimable when available, and a processing row only after its lease
	// expired. It increments attempts and returns the exact lease.
	ClaimDueTransactionReminders(ctx context.Context, now time.Time, lateness time.Duration, limit int, lease time.Duration) ([]TransactionReminderDeliveryJob, error)
	// MaterializeTransactionReminderTargets inserts one target row per
	// currently active subscription of the job owner and returns the
	// targets that are still actionable: pending or retry only, so a
	// browser that already accepted the push is never re-sent and is
	// deduplicated by the target primary key. New subscriptions appear on
	// the next pass; transferred or revoked ones are never returned. The
	// exact job ID and lease are required.
	MaterializeTransactionReminderTargets(ctx context.Context, job TransactionReminderDeliveryJob, now time.Time) ([]entity.TransactionReminderTarget, error)
	// RecheckTransactionReminder validates the current financial row
	// against the claimed job immediately before any send: the
	// transaction must still exist, still belong to the job owner and
	// still store exactly the claimed instant, and the instant must be due
	// inside the lateness window and still be leased. An unrelated edit
	// that bumps the transaction version must never fail this check.
	RecheckTransactionReminder(ctx context.Context, job TransactionReminderDeliveryJob, now time.Time) (TransactionReminderRecheck, error)
	// LoadTransactionReminderSubscription loads one active destination with
	// exact owner scope for the final pre-send check. A subscription that
	// was revoked or transferred to another owner is not found.
	LoadTransactionReminderSubscription(ctx context.Context, ownerID, subscriptionID string) (*entity.WebPushSubscription, error)
	// FinishTransactionReminderDelivery atomically records the target
	// outcomes and the next job state under the claimed lease. A target
	// that accepted the push stays terminal sent across later retries;
	// transient outcomes bound attempts and availability inside the
	// lateness window; revoked outcomes retire the subscription row only
	// under the job's owner scope. A stale lease fails with
	// ErrTransactionReminderLeaseLost.
	FinishTransactionReminderDelivery(ctx context.Context, job TransactionReminderDeliveryJob, outcomes []TransactionReminderTargetOutcome, now time.Time) error
	// CancelTransactionReminderDelivery leaves a claimed job terminal
	// without any send and cancels its still-actionable targets. The
	// exact job ID and lease are required.
	CancelTransactionReminderDelivery(ctx context.Context, job TransactionReminderDeliveryJob, reason string, now time.Time) error
}
