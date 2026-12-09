package entity

import "time"

// Transaction reminder job states. One row per ordinary transaction exists
// while the reminder is deliverable; a terminal state keeps the history and
// frees the single active slot for the next reminder write.
const (
	TransactionReminderJobPending    = "pending"
	TransactionReminderJobProcessing = "processing"
	TransactionReminderJobRetry      = "retry"
	TransactionReminderJobSent       = "sent"
	TransactionReminderJobFailed     = "failed"
	TransactionReminderJobExpired    = "expired"
	TransactionReminderJobCancelled  = "cancelled"
)

// Transaction reminder per-subscription target states. A browser that
// accepted the push is terminal so a retry only reaches browsers that have
// not been alerted yet.
const (
	TransactionReminderTargetPending   = "pending"
	TransactionReminderTargetRetry     = "retry"
	TransactionReminderTargetSent      = "sent"
	TransactionReminderTargetRevoked   = "revoked"
	TransactionReminderTargetFailed    = "failed"
	TransactionReminderTargetCancelled = "cancelled"
)

// TransactionReminderJob is the durable due-queue row for one transaction
// reminder. It stores only the reminder instant, the row revision it was
// scheduled from and delivery state; the worker rebuilds all display content
// later, and no ledger or browser-secret value may live here. Only worker
// code reads this type; it is never serialized to clients.
type TransactionReminderJob struct {
	ID               string     `json:"-" gorm:"primaryKey"`
	OwnerID          string     `json:"-" gorm:"not null;index"`
	TransactionID    string     `json:"-" gorm:"not null;index"`
	ReminderRevision int64      `gorm:"not null"`
	RemindAt         time.Time  `gorm:"column:remind_at;not null"`
	State            string     `gorm:"not null;default:pending"`
	Attempts         int        `gorm:"not null;default:0"`
	AvailableAt      time.Time  `gorm:"not null"`
	LeaseUntil       *time.Time `gorm:"column:lease_until"`
	SentAt           *time.Time `gorm:"column:sent_at"`
	LastError        string     `gorm:"column:last_error;not null;default:''"`
	CreatedAt        time.Time  `gorm:"not null"`
	UpdatedAt        time.Time  `gorm:"not null"`
}

func (TransactionReminderJob) TableName() string { return "transaction_reminder_jobs" }

// TransactionReminderTarget is the per-browser delivery state of one job.
// The subscription is referenced by id only: an endpoint that transfers to
// another owner or is revoked stops matching the active-owner check at send
// time rather than rewriting history here.
type TransactionReminderTarget struct {
	JobID          string     `gorm:"primaryKey"`
	SubscriptionID string     `gorm:"primaryKey"`
	State          string     `gorm:"not null;default:pending"`
	Attempts       int        `gorm:"not null;default:0"`
	AvailableAt    time.Time  `gorm:"not null"`
	SentAt         *time.Time `gorm:"column:sent_at"`
	LastError      string     `gorm:"column:last_error;not null;default:''"`
	CreatedAt      time.Time  `gorm:"not null"`
	UpdatedAt      time.Time  `gorm:"not null"`
}

func (TransactionReminderTarget) TableName() string {
	return "transaction_reminder_targets"
}
