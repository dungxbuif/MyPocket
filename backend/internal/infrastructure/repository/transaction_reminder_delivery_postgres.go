package repository

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/mypocket/backend/internal/entity"
	domain "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
)

// TransactionReminderDeliveryPostgresRepository implements the durable
// worker-facing reminder queue on PostgreSQL (ADR-033). Migration 000064
// must be applied before this code runs. Every lease-fenced mutation
// requires the exact job ID and lease returned by a claim, so a worker
// whose lease was reclaimed, or whose reminder was rescheduled, cleared,
// expired or deleted by the owning financial write, can never overwrite
// newer queue state. No endpoint, key material, owner label or financial
// content is ever written to this queue or its reasons.
type TransactionReminderDeliveryPostgresRepository struct{ db *gorm.DB }

func NewTransactionReminderDeliveryPostgresRepository(db *gorm.DB) domain.TransactionReminderDeliveryRepository {
	return &TransactionReminderDeliveryPostgresRepository{db: db}
}

func transactionReminderLateness(lateness time.Duration) time.Duration {
	if lateness <= 0 {
		return domain.TransactionReminderDeliveryLateness
	}
	return lateness
}

func transactionReminderLimit(limit int) int {
	if limit <= 0 {
		return domain.TransactionReminderClaimLimit
	}
	if limit > domain.TransactionReminderClaimLimit {
		return domain.TransactionReminderClaimLimit
	}
	return limit
}

// boundedTransactionReminderReason reduces a worker-provided reason to a
// bounded machine code. Provider bodies, endpoints or any other free text
// collapse to a generic provider_error so no secrets or private content
// reach the durable queue.
func boundedTransactionReminderReason(reason string) string {
	reason = strings.TrimSpace(reason)
	if reason == "" || len(reason) > 128 {
		return "provider_error"
	}
	for _, char := range reason {
		if (char < 'a' || char > 'z') && (char < 'A' || char > 'Z') &&
			(char < '0' || char > '9') && char != '_' && char != '-' && char != '.' {
			return "provider_error"
		}
	}
	return reason
}

func requireTransactionReminderLease(tx *gorm.DB, job domain.TransactionReminderDeliveryJob) error {
	if tx == nil || job.ID == "" || job.LeaseUntil.IsZero() {
		return gorm.ErrInvalidData
	}
	var state string
	var leaseUntil sql.NullTime
	if err := tx.Raw(`
		SELECT state, lease_until FROM transaction_reminder_jobs
		WHERE id = ? AND owner_id = ? AND transaction_id = ?
		  AND reminder_revision = ? AND remind_at = ?
		FOR UPDATE`, job.ID, job.OwnerID, job.TransactionID,
		job.ReminderRevision, job.RemindAt.UTC()).Row().Scan(&state, &leaseUntil); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrTransactionReminderLeaseLost
		}
		return err
	}
	if state != entity.TransactionReminderJobProcessing || !leaseUntil.Valid || !leaseUntil.Time.Equal(job.LeaseUntil.UTC()) {
		return domain.ErrTransactionReminderLeaseLost
	}
	return nil
}

// ExpireLateTransactionReminders retires jobs whose remind_at left the
// lateness window without a delivery. A processing row is only expired
// once its lease also lapsed, so a worker holding a live lease is never
// expired underneath; the pending/retry targets of expired jobs are
// cancelled in the same transaction so no later pass can backfill them.
func (r *TransactionReminderDeliveryPostgresRepository) ExpireLateTransactionReminders(ctx context.Context, now time.Time, lateness time.Duration, limit int) (int, error) {
	if r == nil || r.db == nil {
		return 0, gorm.ErrInvalidData
	}
	lateness = transactionReminderLateness(lateness)
	limit = transactionReminderLimit(limit)
	now = now.UTC().Truncate(time.Microsecond)
	cutoff := now.Add(-lateness)
	expired := 0
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Exec(`
			UPDATE transaction_reminder_jobs
			SET state = 'expired', lease_until = NULL, last_error = 'late', updated_at = ?
			WHERE id IN (
				SELECT id FROM transaction_reminder_jobs
			WHERE remind_at <= ?
				  AND (lease_until IS NULL OR lease_until <= ?)
				  AND (state IN ('pending', 'retry')
				       OR (state = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?))
				ORDER BY remind_at ASC, id ASC
				LIMIT ?
			)
			  AND (lease_until IS NULL OR lease_until <= ?)
			  AND (state IN ('pending', 'retry')
			       OR (state = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?))`,
			now, cutoff, now, now, limit, now, now)
		if result.Error != nil {
			return result.Error
		}
		expired = int(result.RowsAffected)
		if expired == 0 {
			return nil
		}
		return tx.Exec(`
			UPDATE transaction_reminder_targets t
			SET state = 'cancelled', last_error = 'late', updated_at = ?
			WHERE t.state IN ('pending', 'retry')
			  AND EXISTS (
				SELECT 1 FROM transaction_reminder_jobs j
				WHERE j.id = t.job_id AND j.state = 'expired'
			  )`, now).Error
	})
	return expired, err
}

// ClaimDueTransactionReminders leases due jobs with FOR UPDATE SKIP LOCKED
// so overlapping workers never share a job. A pending or retry row is
// claimable when its availability is due inside the fixed lateness window,
// and a processing row is reclaimable only after its lease expired, which
// models crash recovery. Attempts increment on every lease and the exact
// lease value is returned for later fencing.
func (r *TransactionReminderDeliveryPostgresRepository) ClaimDueTransactionReminders(ctx context.Context, now time.Time, lateness time.Duration, limit int, lease time.Duration) ([]domain.TransactionReminderDeliveryJob, error) {
	if r == nil || r.db == nil || lease <= 0 {
		return nil, gorm.ErrInvalidData
	}
	lateness = transactionReminderLateness(lateness)
	limit = transactionReminderLimit(limit)
	now = now.UTC().Truncate(time.Microsecond)
	cutoff := now.Add(-lateness)
	jobs := make([]domain.TransactionReminderDeliveryJob, 0)
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Raw(`
			SELECT id, owner_id, transaction_id, reminder_revision, remind_at, attempts + 1 AS attempts
			FROM transaction_reminder_jobs
			WHERE (
				(state IN ('pending', 'retry') AND (lease_until IS NULL OR lease_until <= ?))
				OR (state = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?)
			)
			  AND available_at <= ?
			  AND remind_at <= ?
			  AND remind_at > ?
			ORDER BY available_at ASC, id ASC
			LIMIT ?
			FOR UPDATE SKIP LOCKED`, now, now, now, now, cutoff, limit).Scan(&jobs).Error; err != nil {
			return err
		}
		if len(jobs) == 0 {
			return nil
		}
		until := now.Add(lease)
		ids := make([]string, 0, len(jobs))
		for _, job := range jobs {
			ids = append(ids, job.ID)
		}
		if err := tx.Model(&entity.TransactionReminderJob{}).Where("id IN ?", ids).Updates(map[string]any{
			"state":       entity.TransactionReminderJobProcessing,
			"lease_until": until,
			"attempts":    gorm.Expr("attempts + 1"),
			"updated_at":  now,
		}).Error; err != nil {
			return err
		}
		for index := range jobs {
			jobs[index].LeaseUntil = until
		}
		return nil
	})
	return jobs, err
}

// MaterializeTransactionReminderTargets creates one target row per
// currently active subscription of the job owner and returns only the
// actionable targets: a browser that already accepted the push, or one
// that transferred or was revoked, is never returned to the sender. The
// insert is idempotent on the target primary key, so repeated passes
// deduplicate and new subscriptions simply join the next pass.
func (r *TransactionReminderDeliveryPostgresRepository) MaterializeTransactionReminderTargets(ctx context.Context, job domain.TransactionReminderDeliveryJob, now time.Time) ([]entity.TransactionReminderTarget, error) {
	if r == nil || r.db == nil {
		return nil, gorm.ErrInvalidData
	}
	now = now.UTC().Truncate(time.Microsecond)
	targets := make([]entity.TransactionReminderTarget, 0)
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireTransactionReminderLease(tx, job); err != nil {
			return err
		}
		if err := tx.Exec(`
			INSERT INTO transaction_reminder_targets
				(job_id, subscription_id, state, attempts, available_at, created_at, updated_at)
			SELECT ?, s.id, 'pending', 0, ?, ?, ?
			FROM web_push_subscriptions s
			WHERE s.owner_id = ? AND s.revoked_at IS NULL
			ON CONFLICT (job_id, subscription_id) DO NOTHING`,
			job.ID, now, now, now, job.OwnerID).Error; err != nil {
			return err
		}
		return tx.Raw(`
			SELECT t.job_id, t.subscription_id, t.state, t.attempts, t.available_at,
			       t.sent_at, t.last_error, t.created_at, t.updated_at
			FROM transaction_reminder_targets t
			JOIN web_push_subscriptions s
			  ON s.id = t.subscription_id AND s.owner_id = ? AND s.revoked_at IS NULL
			WHERE t.job_id = ? AND t.state IN ('pending', 'retry')
			ORDER BY t.created_at ASC, t.subscription_id ASC`, job.OwnerID, job.ID).
			Scan(&targets).Error
	})
	if errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
		return nil, err
	}
	return targets, err
}

// RecheckTransactionReminder validates the current financial row against
// the claimed job immediately before any send. The transaction must still
// exist, still belong to the job owner and still store the exact claimed
// instant, and the send must happen inside the lateness window under the
// claimed lease. The current transaction version is deliberately not
// compared with the job's reminder_revision: an unrelated edit may bump
// the version while leaving the reminder untouched.
func (r *TransactionReminderDeliveryPostgresRepository) RecheckTransactionReminder(ctx context.Context, job domain.TransactionReminderDeliveryJob, now time.Time) (domain.TransactionReminderRecheck, error) {
	if r == nil || r.db == nil || job.ID == "" {
		return domain.TransactionReminderRecheck{}, gorm.ErrInvalidData
	}
	now = now.UTC()
	type recheckRow struct {
		TxOwner       string         `gorm:"column:tx_owner"`
		TxRemindAt    sql.NullTime   `gorm:"column:tx_remind_at"`
		JobState      sql.NullString `gorm:"column:job_state"`
		JobLeaseUntil sql.NullTime   `gorm:"column:job_lease_until"`
	}
	var row recheckRow
	err := r.db.WithContext(ctx).Raw(`
		SELECT t.owner_id AS tx_owner, t.remind_at AS tx_remind_at,
		       j.state AS job_state, j.lease_until AS job_lease_until
		FROM transactions t
		LEFT JOIN transaction_reminder_jobs j
		  ON j.id = ? AND j.owner_id = ? AND j.transaction_id = t.id
		 AND j.reminder_revision = ? AND j.remind_at = ?
		WHERE t.id = ?`, job.ID, job.OwnerID, job.ReminderRevision,
		job.RemindAt.UTC(), job.TransactionID).Scan(&row).Error
	if err != nil {
		return domain.TransactionReminderRecheck{}, err
	}
	if row.TxOwner == "" {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "transaction_missing"}, nil
	}
	if row.TxOwner != job.OwnerID {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "owner_changed"}, nil
	}
	if !row.TxRemindAt.Valid {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "reminder_cleared"}, nil
	}
	if !row.TxRemindAt.Time.UTC().Equal(job.RemindAt.UTC()) {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "reminder_rescheduled"}, nil
	}
	windowEnd := row.TxRemindAt.Time.UTC().Add(domain.TransactionReminderDeliveryLateness)
	if now.Before(row.TxRemindAt.Time.UTC()) {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "not_due"}, nil
	}
	if !now.Before(windowEnd) {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "late"}, nil
	}
	if row.JobState.String != entity.TransactionReminderJobProcessing || !row.JobLeaseUntil.Valid ||
		!row.JobLeaseUntil.Time.Equal(job.LeaseUntil.UTC()) || !row.JobLeaseUntil.Time.After(now) {
		return domain.TransactionReminderRecheck{Sendable: false, Reason: "lease_lost"}, nil
	}
	return domain.TransactionReminderRecheck{Sendable: true}, nil
}

// LoadTransactionReminderSubscription loads one active destination with
// exact owner scope for the final pre-send check. A subscription revoked or
// transferred to another owner is not found and must never be sent to.
func (r *TransactionReminderDeliveryPostgresRepository) LoadTransactionReminderSubscription(ctx context.Context, ownerID, subscriptionID string) (*entity.WebPushSubscription, error) {
	if r == nil || r.db == nil || ownerID == "" || subscriptionID == "" {
		return nil, domain.ErrNotFound
	}
	var subscription entity.WebPushSubscription
	err := r.db.WithContext(ctx).
		Where("owner_id = ? AND id = ? AND revoked_at IS NULL", ownerID, subscriptionID).
		Take(&subscription).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, domain.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &subscription, nil
}

func applyTransactionReminderSubscriptionOutcome(tx *gorm.DB, ownerID string, outcome domain.TransactionReminderTargetOutcome, now time.Time) error {
	switch outcome.State {
	case entity.TransactionReminderTargetSent:
		return tx.Model(&entity.WebPushSubscription{}).
			Where("owner_id = ? AND id = ?", ownerID, outcome.SubscriptionID).
			Updates(map[string]any{
				"failure_count":   0,
				"last_success_at": now,
				"updated_at":      now,
			}).Error
	case entity.TransactionReminderTargetRetry, entity.TransactionReminderTargetFailed:
		return tx.Model(&entity.WebPushSubscription{}).
			Where("owner_id = ? AND id = ?", ownerID, outcome.SubscriptionID).
			Updates(map[string]any{
				"failure_count": gorm.Expr("failure_count + 1"),
				"updated_at":    now,
			}).Error
	case entity.TransactionReminderTargetRevoked:
		// 404/410 revocation is strictly owner-scoped: a subscription that
		// already transferred to another owner belongs to that owner and
		// must not be revoked by the old owner's worker.
		if err := tx.Model(&entity.WebPushSubscription{}).
			Where("owner_id = ? AND id = ? AND revoked_at IS NULL", ownerID, outcome.SubscriptionID).
			Updates(map[string]any{
				"revoked_at": now,
				"updated_at": now,
			}).Error; err != nil {
			return err
		}
		return disablePreferenceWithoutSubscriptions(tx, ownerID, now)
	default:
		return nil
	}
}

// FinishTransactionReminderDelivery atomically records the target
// outcomes and the next job state under the claimed lease. A target that
// accepted the push stays terminal sent: terminal rows are excluded from
// every update, so no retry can re-alert the same browser. Transient
// outcomes are bounded by the target attempt budget and the lateness
// window. A stale lease fails with ErrTransactionReminderLeaseLost and
// nothing is written.
func (r *TransactionReminderDeliveryPostgresRepository) FinishTransactionReminderDelivery(ctx context.Context, job domain.TransactionReminderDeliveryJob, outcomes []domain.TransactionReminderTargetOutcome, now time.Time) error {
	if r == nil || r.db == nil {
		return gorm.ErrInvalidData
	}
	if job.ID == "" || job.LeaseUntil.IsZero() {
		return gorm.ErrInvalidData
	}
	for _, outcome := range outcomes {
		if outcome.SubscriptionID == "" || outcome.State == "" {
			continue
		}
		switch outcome.State {
		case entity.TransactionReminderTargetSent, entity.TransactionReminderTargetRetry,
			entity.TransactionReminderTargetFailed, entity.TransactionReminderTargetRevoked:
		default:
			return gorm.ErrInvalidData
		}
	}
	now = now.UTC().Truncate(time.Microsecond)
	windowEnd := job.RemindAt.UTC().Add(domain.TransactionReminderDeliveryLateness)
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireTransactionReminderLease(tx, job); err != nil {
			return err
		}
		// Transaction and daily reminders share browser subscriptions. Hold the
		// daily owner lock while a provider outcome can revoke the last one.
		if err := lockDailyReminderOwners(tx, job.OwnerID); err != nil {
			return err
		}
		firstReason := ""
		for _, outcome := range outcomes {
			if outcome.SubscriptionID == "" || outcome.State == "" {
				continue
			}
			reason := boundedTransactionReminderReason(outcome.Reason)
			if firstReason == "" && reason != "" {
				firstReason = reason
			}
			switch outcome.State {
			case entity.TransactionReminderTargetSent:
				if err := tx.Exec(`
					UPDATE transaction_reminder_targets
					SET state = 'sent', sent_at = ?, attempts = attempts + 1, last_error = '', updated_at = ?
					WHERE job_id = ? AND subscription_id = ? AND state IN ('pending', 'retry')`,
					now, now, job.ID, outcome.SubscriptionID).Error; err != nil {
					return err
				}
			case entity.TransactionReminderTargetRetry:
				available := outcome.AvailableAt.UTC()
				if available.IsZero() {
					available = now.Add(time.Minute)
				}
				if available.After(windowEnd) {
					available = windowEnd
				}
				if err := tx.Exec(`
					UPDATE transaction_reminder_targets
					SET state = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'retry' END,
					    attempts = attempts + 1,
					    available_at = ?,
					    last_error = ?,
					    updated_at = ?
					WHERE job_id = ? AND subscription_id = ? AND state IN ('pending', 'retry')`,
					domain.TransactionReminderTargetMaxAttempts, available, reason, now,
					job.ID, outcome.SubscriptionID).Error; err != nil {
					return err
				}
			case entity.TransactionReminderTargetFailed:
				if err := tx.Exec(`
					UPDATE transaction_reminder_targets
					SET state = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ?
					WHERE job_id = ? AND subscription_id = ? AND state IN ('pending', 'retry')`,
					reason, now, job.ID, outcome.SubscriptionID).Error; err != nil {
					return err
				}
			case entity.TransactionReminderTargetRevoked:
				if err := tx.Exec(`
					UPDATE transaction_reminder_targets
					SET state = 'revoked', attempts = attempts + 1, last_error = ?, updated_at = ?
					WHERE job_id = ? AND subscription_id = ? AND state IN ('pending', 'retry')`,
					reason, now, job.ID, outcome.SubscriptionID).Error; err != nil {
					return err
				}
			}
			if err := applyTransactionReminderSubscriptionOutcome(tx, job.OwnerID, outcome, now); err != nil {
				return err
			}
		}

		// A browser can be revoked or transferred between materialization and
		// finish. Retire its old target so it cannot keep the job in a hot retry
		// loop while remaining invisible to the owner-scoped materializer.
		if err := tx.Exec(`
			UPDATE transaction_reminder_targets t
			SET state = 'cancelled', last_error = 'subscription_inactive', updated_at = ?
			WHERE t.job_id = ? AND t.state IN ('pending', 'retry')
			  AND NOT EXISTS (
				SELECT 1 FROM web_push_subscriptions s
				WHERE s.id = t.subscription_id AND s.owner_id = ? AND s.revoked_at IS NULL
			  )`, now, job.ID, job.OwnerID).Error; err != nil {
			return err
		}

		var targets []entity.TransactionReminderTarget
		if err := tx.Where("job_id = ?", job.ID).Find(&targets).Error; err != nil {
			return err
		}
		remaining, sent := 0, 0
		var nextAvailable time.Time
		for _, target := range targets {
			switch target.State {
			case entity.TransactionReminderTargetPending, entity.TransactionReminderTargetRetry:
				remaining++
				if nextAvailable.IsZero() || target.AvailableAt.Before(nextAvailable) {
					nextAvailable = target.AvailableAt
				}
			case entity.TransactionReminderTargetSent:
				sent++
			}
		}
		updates := map[string]any{
			"lease_until": nil,
			"updated_at":  now,
		}
		switch {
		case remaining > 0:
			if nextAvailable.IsZero() {
				nextAvailable = now.Add(time.Minute)
			}
			if nextAvailable.After(windowEnd) {
				nextAvailable = windowEnd
			}
			updates["state"] = entity.TransactionReminderJobRetry
			updates["available_at"] = nextAvailable
			updates["last_error"] = firstReason
		case sent > 0:
			updates["state"] = entity.TransactionReminderJobSent
			updates["sent_at"] = now
			updates["last_error"] = ""
		default:
			updates["state"] = entity.TransactionReminderJobFailed
			if firstReason == "" {
				firstReason = "no_active_subscription"
			}
			updates["last_error"] = firstReason
		}
		result := tx.Model(&entity.TransactionReminderJob{}).
			Where("id = ? AND state = ? AND lease_until = ?",
				job.ID, entity.TransactionReminderJobProcessing, job.LeaseUntil.UTC()).
			Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return domain.ErrTransactionReminderLeaseLost
		}
		return nil
	})
}

// CancelTransactionReminderDelivery leaves a claimed job terminal without
// any send and cancels its still-actionable targets. The exact job ID and
// lease are required so a stale worker cannot overwrite a newer state.
func (r *TransactionReminderDeliveryPostgresRepository) CancelTransactionReminderDelivery(ctx context.Context, job domain.TransactionReminderDeliveryJob, reason string, now time.Time) error {
	if r == nil || r.db == nil {
		return gorm.ErrInvalidData
	}
	if job.ID == "" || job.LeaseUntil.IsZero() {
		return gorm.ErrInvalidData
	}
	reason = boundedTransactionReminderReason(reason)
	now = now.UTC()
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireTransactionReminderLease(tx, job); err != nil {
			return err
		}
		result := tx.Model(&entity.TransactionReminderJob{}).
			Where("id = ? AND state = ? AND lease_until = ?",
				job.ID, entity.TransactionReminderJobProcessing, job.LeaseUntil.UTC()).
			Updates(map[string]any{
				"state":       entity.TransactionReminderJobCancelled,
				"lease_until": nil,
				"last_error":  reason,
				"updated_at":  now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return domain.ErrTransactionReminderLeaseLost
		}
		return tx.Model(&entity.TransactionReminderTarget{}).
			Where("job_id = ? AND state IN ?", job.ID,
				[]string{entity.TransactionReminderTargetPending, entity.TransactionReminderTargetRetry}).
			Updates(map[string]any{
				"state":      entity.TransactionReminderTargetCancelled,
				"last_error": reason,
				"updated_at": now,
			}).Error
	})
}

var _ domain.TransactionReminderDeliveryRepository = (*TransactionReminderDeliveryPostgresRepository)(nil)
