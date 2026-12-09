package repository

import (
	"time"

	"github.com/google/uuid"
	transactionrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
)

// The reminder queue is synchronized inside the caller's open database
// transaction so the financial row and the queue can never diverge
// (ADR-033). Migration 000064 must be applied before this code is deployed.
// Any queue error fails the financial write, because a stored reminder with
// no job would promise delivery that cannot happen.
func syncTransactionReminderJob(tx *gorm.DB, ownerID, transactionID string, remindAt *time.Time, revision int64, now time.Time) error {
	if tx == nil || ownerID == "" || transactionID == "" || revision < 1 || now.IsZero() {
		return transactionrepo.ErrTransactionReminderInvalid
	}
	now = now.UTC()
	if remindAt == nil || !remindAt.After(now) {
		reason := "reminder_in_past"
		if remindAt == nil {
			reason = "reminder_cleared"
		}
		return retireTransactionReminderJobs(tx, ownerID, transactionID, nil, reason, now)
	}
	instant := remindAt.UTC()
	// Retire an active job that points at a different instant. A job for the
	// same instant is left exactly as it is so an idempotent re-apply cannot
	// reset attempts or reopen a terminal delivery.
	if err := retireTransactionReminderJobs(tx, ownerID, transactionID, &instant, "rescheduled", now); err != nil {
		return err
	}
	err := tx.Exec(`
		INSERT INTO transaction_reminder_jobs
			(id, owner_id, transaction_id, reminder_revision, remind_at,
			 state, attempts, available_at, created_at, updated_at)
		SELECT ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?
		WHERE NOT EXISTS (
			SELECT 1 FROM transaction_reminder_jobs
			WHERE transaction_id = ? AND remind_at = ? AND state <> 'cancelled'
		)
		ON CONFLICT (transaction_id) WHERE state IN ('pending', 'processing', 'retry')
		DO NOTHING`,
		uuid.NewString(), ownerID, transactionID, revision, instant,
		instant, now, now,
		transactionID, instant).Error
	return err
}

// retireTransactionReminderJobs cancels every active job of one transaction,
// optionally only those whose instant differs, and cancels the still-retryable
// targets of the retired jobs in the same statement. The one data-modifying
// CTE keeps the two updates atomic behind the caller's transaction.
func retireTransactionReminderJobs(tx *gorm.DB, ownerID, transactionID string, exceptInstant *time.Time, reason string, now time.Time) error {
	query := `
		WITH retired AS (
			UPDATE transaction_reminder_jobs
			SET state = 'cancelled', lease_until = NULL, last_error = ?, updated_at = ?
			WHERE owner_id = ? AND transaction_id = ?
			  AND state IN ('pending', 'processing', 'retry')`
	args := []any{reason, now, ownerID, transactionID}
	if exceptInstant != nil {
		query += ` AND remind_at <> ?`
		args = append(args, exceptInstant.UTC())
	}
	query += `
			RETURNING id
		)
		UPDATE transaction_reminder_targets
		SET state = 'cancelled', last_error = ?, updated_at = ?
		WHERE state IN ('pending', 'retry')
		  AND job_id IN (SELECT id FROM retired)`
	args = append(args, reason, now)
	return tx.Exec(query, args...).Error
}
