package repository

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/mypocket/backend/internal/entity"
	domain "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Owner preference changes, subscription registration/revocation and endpoint
// ownership transfer all mutate the same owner-level invariant: an enabled
// preference must have at least one active subscription. Every such operation
// takes a PostgreSQL transaction advisory lock keyed by the owner so the
// invariant cannot be checked against a concurrent uncommitted change. A
// transfer takes the previous and new owner locks in sorted order to keep a
// stable lock order.
const (
	dailyReminderOwnerLockKeyPrefix    = "mypocket:daily-reminder:owner:"
	dailyReminderEndpointLockKeyPrefix = "mypocket:daily-reminder:endpoint:"
)

type DailyReminderPostgresRepository struct{ db *gorm.DB }

func NewDailyReminderPostgresRepository(db *gorm.DB) *DailyReminderPostgresRepository {
	return &DailyReminderPostgresRepository{db: db}
}

func (r *DailyReminderPostgresRepository) GetPreference(ctx context.Context, ownerID string) (*entity.DailyReminderPreference, error) {
	var preference entity.DailyReminderPreference
	if err := r.db.WithContext(ctx).Where("owner_id = ?", ownerID).Take(&preference).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, domain.ErrNotFound
		}
		return nil, err
	}
	return &preference, nil
}

// SavePreference persists one owner preference. When requireActiveSubscription
// is set, the active-subscription check and the write share the owner advisory
// lock so an enable cannot race a concurrent revoke that would leave it
// unsendable.
func (r *DailyReminderPostgresRepository) SavePreference(ctx context.Context, preference *entity.DailyReminderPreference, requireActiveSubscription bool) error {
	if preference == nil || preference.OwnerID == "" {
		return gorm.ErrInvalidData
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockDailyReminderOwners(tx, preference.OwnerID); err != nil {
			return err
		}
		if requireActiveSubscription {
			count, err := countActiveSubscriptions(tx, preference.OwnerID)
			if err != nil {
				return err
			}
			if count == 0 {
				return domain.ErrDailyReminderSubscriptionRequired
			}
		}
		return tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "owner_id"}},
			DoUpdates: clause.AssignmentColumns([]string{
				"enabled", "minute_of_day", "updated_at",
			}),
		}).Create(preference).Error
	})
}

func (r *DailyReminderPostgresRepository) ListActiveSubscriptions(ctx context.Context, ownerID string) ([]entity.WebPushSubscription, error) {
	items := make([]entity.WebPushSubscription, 0)
	err := r.db.WithContext(ctx).
		Where("owner_id = ? AND revoked_at IS NULL", ownerID).
		Order("created_at DESC, id DESC").
		Find(&items).Error
	return items, err
}

func (r *DailyReminderPostgresRepository) CountActiveSubscriptions(ctx context.Context, ownerID string) (int, error) {
	return countActiveSubscriptions(r.db.WithContext(ctx), ownerID)
}

func countActiveSubscriptions(tx *gorm.DB, ownerID string) (int, error) {
	var count int64
	err := tx.Model(&entity.WebPushSubscription{}).
		Where("owner_id = ? AND revoked_at IS NULL", ownerID).
		Count(&count).Error
	return int(count), err
}

// UpsertSubscription registers or refreshes one browser endpoint. A Push
// endpoint is globally unique while active: if the endpoint still belongs to
// another owner, the row is transferred to the caller and the previous owner is
// disabled when this was its last active destination. A previously revoked row
// of the same owner is reactivated when the browser subscribes again.
func (r *DailyReminderPostgresRepository) UpsertSubscription(ctx context.Context, subscription *entity.WebPushSubscription) error {
	if subscription == nil || subscription.OwnerID == "" || subscription.Endpoint == "" {
		return gorm.ErrInvalidData
	}
	now := subscription.UpdatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	createdAt := subscription.CreatedAt
	if createdAt.IsZero() {
		createdAt = now
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockWebPushEndpoint(tx, subscription.Endpoint); err != nil {
			return err
		}

		// Read the current owner before taking owner locks so a transfer can
		// acquire every affected owner lock in deterministic order.
		var current entity.WebPushSubscription
		currentErr := tx.Where("endpoint = ? AND revoked_at IS NULL", subscription.Endpoint).Take(&current).Error
		if currentErr != nil && !errors.Is(currentErr, gorm.ErrRecordNotFound) {
			return currentErr
		}
		owners := []string{subscription.OwnerID}
		if currentErr == nil {
			owners = append(owners, current.OwnerID)
		}
		if err := lockDailyReminderOwners(tx, owners...); err != nil {
			return err
		}

		var active entity.WebPushSubscription
		activeErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("endpoint = ? AND revoked_at IS NULL", subscription.Endpoint).
			Take(&active).Error
		switch {
		case activeErr == nil:
			updates := map[string]any{
				"endpoint_host": subscription.EndpointHost,
				"p256dh_key":    subscription.P256DHKey,
				"auth_key":      subscription.AuthKey,
				"device_label":  subscription.DeviceLabel,
				"user_agent":    subscription.UserAgent,
				"failure_count": 0,
				"revoked_at":    nil,
				"updated_at":    now,
			}
			if active.OwnerID == subscription.OwnerID {
				if err := tx.Model(&active).Updates(updates).Error; err != nil {
					return err
				}
				subscription.ID = active.ID
				subscription.CreatedAt = active.CreatedAt
			} else {
				// The browser endpoint moved to a different signed-in owner.
				// Reassign the single active row and clear the previous owner's
				// delivery history so no stale state follows the device.
				previousOwner := active.OwnerID
				updates["owner_id"] = subscription.OwnerID
				updates["last_success_at"] = nil
				updates["created_at"] = createdAt
				if err := tx.Model(&active).Updates(updates).Error; err != nil {
					return err
				}
				subscription.ID = active.ID
				if err := disablePreferenceWithoutSubscriptions(tx, previousOwner, now); err != nil {
					return err
				}
			}
			return readStoredSubscription(tx, subscription)
		case errors.Is(activeErr, gorm.ErrRecordNotFound):
			var revoked entity.WebPushSubscription
			revokedErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
				Where("owner_id = ? AND endpoint = ? AND revoked_at IS NOT NULL", subscription.OwnerID, subscription.Endpoint).
				Order("updated_at DESC, id DESC").
				Take(&revoked).Error
			if revokedErr == nil {
				if err := tx.Model(&revoked).Updates(map[string]any{
					"endpoint_host": subscription.EndpointHost,
					"p256dh_key":    subscription.P256DHKey,
					"auth_key":      subscription.AuthKey,
					"device_label":  subscription.DeviceLabel,
					"user_agent":    subscription.UserAgent,
					"failure_count": 0,
					"revoked_at":    nil,
					"updated_at":    now,
				}).Error; err != nil {
					return err
				}
				subscription.ID = revoked.ID
				subscription.CreatedAt = revoked.CreatedAt
				return readStoredSubscription(tx, subscription)
			}
			if !errors.Is(revokedErr, gorm.ErrRecordNotFound) {
				return revokedErr
			}
			return tx.Create(subscription).Error
		default:
			return activeErr
		}
	})
}

func readStoredSubscription(tx *gorm.DB, subscription *entity.WebPushSubscription) error {
	var stored entity.WebPushSubscription
	if err := tx.Where("id = ?", subscription.ID).Take(&stored).Error; err != nil {
		return err
	}
	*subscription = stored
	return nil
}

// RevokeSubscription is idempotent for an already-revoked owner row and hides
// another owner's row as not found. It holds the owner lock while revoking and
// disabling, so it serializes with an enable and with endpoint transfer.
func (r *DailyReminderPostgresRepository) RevokeSubscription(ctx context.Context, ownerID, id string, now time.Time) error {
	if ownerID == "" || id == "" {
		return domain.ErrNotFound
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockDailyReminderOwners(tx, ownerID); err != nil {
			return err
		}
		var subscription entity.WebPushSubscription
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("owner_id = ? AND id = ?", ownerID, id).
			Take(&subscription).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return domain.ErrNotFound
			}
			return err
		}
		if subscription.RevokedAt == nil {
			if err := tx.Model(&subscription).Updates(map[string]any{
				"revoked_at": now.UTC(),
				"updated_at": now.UTC(),
			}).Error; err != nil {
				return err
			}
		}
		return disablePreferenceWithoutSubscriptions(tx, ownerID, now)
	})
}

// RevokeAllSubscriptions revokes every active browser row and disables the
// owner preference under the owner lock. It is safe to call repeatedly.
func (r *DailyReminderPostgresRepository) RevokeAllSubscriptions(ctx context.Context, ownerID string, now time.Time) (int, error) {
	if ownerID == "" {
		return 0, domain.ErrNotFound
	}
	var revoked int
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockDailyReminderOwners(tx, ownerID); err != nil {
			return err
		}
		result := tx.Model(&entity.WebPushSubscription{}).
			Where("owner_id = ? AND revoked_at IS NULL", ownerID).
			Updates(map[string]any{"revoked_at": now.UTC(), "updated_at": now.UTC()})
		if result.Error != nil {
			return result.Error
		}
		revoked = int(result.RowsAffected)
		return tx.Model(&entity.DailyReminderPreference{}).
			Where("owner_id = ? AND enabled = true", ownerID).
			Updates(map[string]any{"enabled": false, "updated_at": now.UTC()}).Error
	})
	return revoked, err
}

func disablePreferenceWithoutSubscriptions(tx *gorm.DB, ownerID string, now time.Time) error {
	count, err := countActiveSubscriptions(tx, ownerID)
	if err != nil || count > 0 {
		return err
	}
	return tx.Model(&entity.DailyReminderPreference{}).
		Where("owner_id = ? AND enabled = true", ownerID).
		Updates(map[string]any{"enabled": false, "updated_at": now.UTC()}).Error
}

// lockDailyReminderOwners takes transaction advisory locks for every owner
// involved in one operation. Sorted, de-duplicated keys keep transfers between
// two owners deadlock-free.
func lockDailyReminderOwners(tx *gorm.DB, ownerIDs ...string) error {
	unique := make(map[string]struct{}, len(ownerIDs))
	owners := make([]string, 0, len(ownerIDs))
	for _, ownerID := range ownerIDs {
		if ownerID == "" {
			continue
		}
		if _, exists := unique[ownerID]; exists {
			continue
		}
		unique[ownerID] = struct{}{}
		owners = append(owners, ownerID)
	}
	sort.Strings(owners)
	for _, ownerID := range owners {
		if err := tx.Exec(
			"SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
			dailyReminderOwnerLockKeyPrefix+ownerID,
		).Error; err != nil {
			return err
		}
	}
	return nil
}

// lockWebPushEndpoint serializes transfers of the same browser endpoint. The
// endpoint text is hashed server-side; only the hash enters the lock namespace.
func lockWebPushEndpoint(tx *gorm.DB, endpoint string) error {
	return tx.Exec(
		"SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
		dailyReminderEndpointLockKeyPrefix+endpoint,
	).Error
}

// ClaimDailyReminder inserts the owner+local-date claim. A duplicate insert is
// a normal false result, not an error, so overlapping workers and retries can
// call it without an additional lock.
func (r *DailyReminderPostgresRepository) ClaimDailyReminder(ctx context.Context, ownerID string, localDate time.Time, timezone string, now time.Time) (bool, error) {
	if ownerID == "" || timezone == "" || localDate.IsZero() {
		return false, gorm.ErrInvalidData
	}
	claim := &entity.DailyReminderClaim{
		OwnerID:     ownerID,
		LocalDate:   time.Date(localDate.Year(), localDate.Month(), localDate.Day(), 0, 0, 0, 0, time.UTC),
		Timezone:    timezone,
		ClaimedAt:   now.UTC(),
		State:       entity.DailyReminderDeliveryPending,
		AvailableAt: now.UTC(),
		UpdatedAt:   now.UTC(),
	}
	result := r.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(claim)
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected == 1, nil
}

// EnqueueDailyReminder inserts the durable owner/local-date delivery and one
// target row per currently active subscription. A row cancelled earlier the
// same local day is reopened, but sent/failed/expired rows stay terminal so a
// missed day is never blasted later. Duplicate calls are harmless.
func (r *DailyReminderPostgresRepository) EnqueueDailyReminder(ctx context.Context, ownerID string, localDate time.Time, timezone string, now time.Time) (bool, error) {
	if ownerID == "" || timezone == "" || localDate.IsZero() {
		return false, gorm.ErrInvalidData
	}
	date := time.Date(localDate.Year(), localDate.Month(), localDate.Day(), 0, 0, 0, 0, time.UTC)
	now = now.UTC()
	created := false
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Exec(`
			INSERT INTO daily_reminder_claims
				(owner_id, local_date, timezone, claimed_at, state, attempts, available_at, updated_at)
			VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)
			ON CONFLICT (owner_id, local_date) DO UPDATE
			SET timezone = EXCLUDED.timezone,
			    claimed_at = EXCLUDED.claimed_at,
			    state = 'pending',
			    attempts = 0,
			    available_at = EXCLUDED.available_at,
			    lease_until = NULL,
			    sent_at = NULL,
			    last_error = '',
			    updated_at = EXCLUDED.updated_at
			WHERE daily_reminder_claims.state = 'cancelled'`,
			ownerID, date, timezone, now, now, now)
		if result.Error != nil {
			return result.Error
		}
		created = result.RowsAffected > 0

		var state string
		if err := tx.Raw(
			`SELECT state FROM daily_reminder_claims WHERE owner_id = ? AND local_date = ?`,
			ownerID, date,
		).Scan(&state).Error; err != nil {
			return err
		}
		if state != entity.DailyReminderDeliveryPending && state != entity.DailyReminderDeliveryRetry {
			return nil
		}
		return tx.Exec(`
			INSERT INTO daily_reminder_delivery_targets
				(owner_id, local_date, subscription_id, state, attempts, available_at, created_at, updated_at)
			SELECT ?, ?, id, 'pending', 0, ?, ?, ?
			FROM web_push_subscriptions
			WHERE owner_id = ? AND revoked_at IS NULL
			ON CONFLICT (owner_id, local_date, subscription_id) DO UPDATE
			SET state = 'pending',
			    attempts = 0,
			    available_at = EXCLUDED.available_at,
			    sent_at = NULL,
			    last_error = '',
			    updated_at = EXCLUDED.updated_at
			WHERE daily_reminder_delivery_targets.state = 'cancelled'`,
			ownerID, date, now, now, now, ownerID).Error
	})
	return created, err
}

// ExpireStaleDailyReminderDeliveries retires queued/leased work for a local
// date before the owner's current local date. It is the explicit no-backfill
// guard: a morning worker must never send the previous evening's reminder.
func (r *DailyReminderPostgresRepository) ExpireStaleDailyReminderDeliveries(ctx context.Context, ownerID string, currentLocalDate time.Time, now time.Time) (int, error) {
	if ownerID == "" || currentLocalDate.IsZero() {
		return 0, gorm.ErrInvalidData
	}
	date := time.Date(currentLocalDate.Year(), currentLocalDate.Month(), currentLocalDate.Day(), 0, 0, 0, 0, time.UTC)
	now = now.UTC()
	expired := 0
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Exec(`
			UPDATE daily_reminder_claims
			SET state = 'expired', lease_until = NULL, last_error = 'stale_local_date', updated_at = ?
			WHERE owner_id = ?
			  AND local_date < ?
			  AND (state IN ('pending', 'retry')
			       OR (state = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?))
			  AND (lease_until IS NULL OR lease_until <= ?)`,
			now, ownerID, date, now, now)
		if result.Error != nil {
			return result.Error
		}
		expired = int(result.RowsAffected)
		return tx.Model(&entity.DailyReminderDeliveryTarget{}).
			Where("owner_id = ? AND local_date < ? AND state IN ?", ownerID, date,
				[]string{entity.DailyReminderTargetPending, entity.DailyReminderTargetRetry}).
			Updates(map[string]any{
				"state":      entity.DailyReminderTargetCancelled,
				"last_error": "stale_local_date",
				"updated_at": now,
			}).Error
	})
	return expired, err
}

// ClaimDailyReminderDeliveries leases due deliveries with SKIP LOCKED so
// overlapping workers never process the same owner/local-date row. An expired
// processing lease is reclaimable after a crash; updates are later fenced with
// the returned lease value.
func (r *DailyReminderPostgresRepository) ClaimDailyReminderDeliveries(ctx context.Context, now time.Time, limit int, lease time.Duration) ([]domain.DailyReminderDeliveryJob, error) {
	if limit <= 0 || lease <= 0 {
		return nil, gorm.ErrInvalidData
	}
	if limit > 100 {
		limit = 100
	}
	now = now.UTC()
	jobs := make([]domain.DailyReminderDeliveryJob, 0)
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Raw(`
			SELECT d.owner_id,
			       d.local_date,
			       d.timezone AS stored_timezone,
			       u.timezone AS timezone,
			       d.attempts + 1 AS attempts
			FROM daily_reminder_claims d
			JOIN "user" u ON u.id = d.owner_id
			WHERE (d.state IN ('pending', 'retry')
			       OR (d.state = 'processing' AND d.lease_until IS NOT NULL AND d.lease_until <= ?))
			  AND d.available_at <= ?
			  AND (d.lease_until IS NULL OR d.lease_until <= ?)
			ORDER BY d.available_at ASC, d.owner_id ASC
			LIMIT ?
			FOR UPDATE OF d SKIP LOCKED`, now, now, now, limit).Scan(&jobs).Error; err != nil {
			return err
		}
		if len(jobs) == 0 {
			return nil
		}
		until := now.Add(lease)
		for index := range jobs {
			job := &jobs[index]
			if err := tx.Exec(`
				UPDATE daily_reminder_claims
				SET state = 'processing', lease_until = ?, attempts = attempts + 1, updated_at = ?
				WHERE owner_id = ? AND local_date = ?`,
				until, now, job.OwnerID, job.LocalDate).Error; err != nil {
				return err
			}
			job.LeaseUntil = until
		}
		return nil
	})
	return jobs, err
}

// ListDailyReminderTargets returns every per-subscription row for one
// owner/date so the worker can decide which are ready and whether any remain.
func (r *DailyReminderPostgresRepository) ListDailyReminderTargets(ctx context.Context, ownerID string, localDate time.Time) ([]entity.DailyReminderDeliveryTarget, error) {
	items := make([]entity.DailyReminderDeliveryTarget, 0)
	if ownerID == "" || localDate.IsZero() {
		return items, gorm.ErrInvalidData
	}
	date := time.Date(localDate.Year(), localDate.Month(), localDate.Day(), 0, 0, 0, 0, time.UTC)
	err := r.db.WithContext(ctx).
		Where("owner_id = ? AND local_date = ?", ownerID, date).
		Order("created_at ASC, subscription_id ASC").
		Find(&items).Error
	return items, err
}

// LoadDailyReminderSubscription loads an active destination with exact owner
// scope. A subscription transferred to another owner, or revoked after the
// delivery was enqueued, is treated as not found and must not be sent.
func (r *DailyReminderPostgresRepository) LoadDailyReminderSubscription(ctx context.Context, ownerID, subscriptionID string) (*entity.WebPushSubscription, error) {
	if ownerID == "" || subscriptionID == "" {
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

// FinishDailyReminderDelivery atomically records target outcomes and the next
// delivery state under the worker lease. It also updates subscription delivery
// state, retires 404/410 rows and disables the preference when that was the
// owner's last active destination.
func (r *DailyReminderPostgresRepository) FinishDailyReminderDelivery(ctx context.Context, job domain.DailyReminderDeliveryJob, outcomes []domain.DailyReminderTargetOutcome, now time.Time) error {
	if job.OwnerID == "" || job.LocalDate.IsZero() || job.LeaseUntil.IsZero() {
		return gorm.ErrInvalidData
	}
	now = now.UTC()
	date := time.Date(job.LocalDate.Year(), job.LocalDate.Month(), job.LocalDate.Day(), 0, 0, 0, 0, time.UTC)
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var state string
		var leaseUntil sql.NullTime
		if err := tx.Raw(`
			SELECT state, lease_until FROM daily_reminder_claims
			WHERE owner_id = ? AND local_date = ?
			FOR UPDATE`, job.OwnerID, date).Row().Scan(&state, &leaseUntil); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return domain.ErrDailyReminderLeaseLost
			}
			return err
		}
		if state != entity.DailyReminderDeliveryProcessing || !leaseUntil.Valid || !leaseUntil.Time.Equal(job.LeaseUntil.UTC()) {
			return domain.ErrDailyReminderLeaseLost
		}
		if err := lockDailyReminderOwners(tx, job.OwnerID); err != nil {
			return err
		}

		firstReason := ""
		for _, outcome := range outcomes {
			if outcome.SubscriptionID == "" || outcome.State == "" {
				continue
			}
			updates := map[string]any{
				"state":      outcome.State,
				"attempts":   gorm.Expr("attempts + 1"),
				"last_error": safeDailyReminderReason(outcome.Reason),
				"updated_at": now,
			}
			switch outcome.State {
			case entity.DailyReminderTargetSent:
				updates["sent_at"] = now
			case entity.DailyReminderTargetRetry:
				available := outcome.AvailableAt.UTC()
				if available.IsZero() {
					available = now.Add(time.Minute)
				}
				updates["available_at"] = available
			}
			if err := tx.Model(&entity.DailyReminderDeliveryTarget{}).
				Where("owner_id = ? AND local_date = ? AND subscription_id = ? AND state IN ?",
					job.OwnerID, date, outcome.SubscriptionID,
					[]string{entity.DailyReminderTargetPending, entity.DailyReminderTargetRetry}).
				Updates(updates).Error; err != nil {
				return err
			}
			if firstReason == "" && outcome.Reason != "" {
				firstReason = safeDailyReminderReason(outcome.Reason)
			}
			if err := applyDailyReminderSubscriptionOutcome(tx, job.OwnerID, outcome, now); err != nil {
				return err
			}
		}

		var targets []entity.DailyReminderDeliveryTarget
		if err := tx.Where("owner_id = ? AND local_date = ?", job.OwnerID, date).Find(&targets).Error; err != nil {
			return err
		}
		remaining, sent, failed := 0, 0, 0
		var nextAvailable time.Time
		for _, target := range targets {
			switch target.State {
			case entity.DailyReminderTargetPending, entity.DailyReminderTargetRetry:
				remaining++
				if nextAvailable.IsZero() || target.AvailableAt.Before(nextAvailable) {
					nextAvailable = target.AvailableAt
				}
			case entity.DailyReminderTargetSent:
				sent++
			case entity.DailyReminderTargetRevoked, entity.DailyReminderTargetFailed, entity.DailyReminderTargetCancelled:
				failed++
			}
		}
		updates := map[string]any{
			"lease_until": nil,
			"last_error":  safeDailyReminderReason(firstReason),
			"updated_at":  now,
		}
		switch {
		case remaining > 0:
			if nextAvailable.IsZero() {
				nextAvailable = now.Add(time.Minute)
			}
			updates["state"] = entity.DailyReminderDeliveryRetry
			updates["available_at"] = nextAvailable.UTC()
		case sent > 0:
			updates["state"] = entity.DailyReminderDeliverySent
			updates["sent_at"] = now
		default:
			updates["state"] = entity.DailyReminderDeliveryFailed
			if failed == 0 {
				updates["last_error"] = "no_active_subscription"
			}
		}
		result := tx.Model(&entity.DailyReminderClaim{}).
			Where("owner_id = ? AND local_date = ? AND state = ? AND lease_until = ?",
				job.OwnerID, date, entity.DailyReminderDeliveryProcessing, job.LeaseUntil.UTC()).
			Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return domain.ErrDailyReminderLeaseLost
		}
		return nil
	})
}

func applyDailyReminderSubscriptionOutcome(tx *gorm.DB, ownerID string, outcome domain.DailyReminderTargetOutcome, now time.Time) error {
	switch outcome.State {
	case entity.DailyReminderTargetSent:
		return tx.Model(&entity.WebPushSubscription{}).
			Where("owner_id = ? AND id = ?", ownerID, outcome.SubscriptionID).
			Updates(map[string]any{
				"failure_count":   0,
				"last_success_at": now,
				"updated_at":      now,
			}).Error
	case entity.DailyReminderTargetRetry, entity.DailyReminderTargetFailed:
		return tx.Model(&entity.WebPushSubscription{}).
			Where("owner_id = ? AND id = ?", ownerID, outcome.SubscriptionID).
			Updates(map[string]any{
				"failure_count": gorm.Expr("failure_count + 1"),
				"updated_at":    now,
			}).Error
	case entity.DailyReminderTargetRevoked:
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

// CancelDailyReminderDelivery leaves a leased delivery terminal without a
// send. The lease fence prevents a worker whose lease was already reclaimed
// from overwriting newer state.
func (r *DailyReminderPostgresRepository) CancelDailyReminderDelivery(ctx context.Context, job domain.DailyReminderDeliveryJob, state, reason string, now time.Time) error {
	if job.OwnerID == "" || job.LocalDate.IsZero() || job.LeaseUntil.IsZero() {
		return gorm.ErrInvalidData
	}
	if state != entity.DailyReminderDeliveryCancelled && state != entity.DailyReminderDeliveryExpired {
		return gorm.ErrInvalidData
	}
	now = now.UTC()
	date := time.Date(job.LocalDate.Year(), job.LocalDate.Month(), job.LocalDate.Day(), 0, 0, 0, 0, time.UTC)
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&entity.DailyReminderClaim{}).
			Where("owner_id = ? AND local_date = ? AND state = ? AND lease_until = ?",
				job.OwnerID, date, entity.DailyReminderDeliveryProcessing, job.LeaseUntil.UTC()).
			Updates(map[string]any{
				"state":       state,
				"lease_until": nil,
				"last_error":  safeDailyReminderReason(reason),
				"updated_at":  now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return domain.ErrDailyReminderLeaseLost
		}
		return tx.Model(&entity.DailyReminderDeliveryTarget{}).
			Where("owner_id = ? AND local_date = ? AND state IN ?", job.OwnerID, date,
				[]string{entity.DailyReminderTargetPending, entity.DailyReminderTargetRetry}).
			Updates(map[string]any{
				"state":      entity.DailyReminderTargetCancelled,
				"last_error": safeDailyReminderReason(reason),
				"updated_at": now,
			}).Error
	})
}

// ListEnabledDailyReminderSchedules returns enabled owner schedules with their
// current account timezone. Owners without an active subscription are omitted
// so enabling state cannot outlive every destination.
func (r *DailyReminderPostgresRepository) ListEnabledDailyReminderSchedules(ctx context.Context) ([]domain.DailyReminderSchedule, error) {
	items := make([]domain.DailyReminderSchedule, 0)
	err := r.db.WithContext(ctx).Raw(`
		SELECT p.owner_id, p.minute_of_day, COALESCE(u.timezone, '') AS timezone
		FROM daily_reminder_preferences p
		JOIN "user" u ON u.id = p.owner_id
		WHERE p.enabled = true
		  AND EXISTS (
		    SELECT 1 FROM web_push_subscriptions s
		    WHERE s.owner_id = p.owner_id AND s.revoked_at IS NULL
		  )
		ORDER BY p.owner_id ASC`).Scan(&items).Error
	return items, err
}

func (r *DailyReminderPostgresRepository) RecordDailyReminderWorkerHeartbeat(ctx context.Context, now time.Time) error {
	now = now.UTC()
	return r.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "worker_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"heartbeat_at", "updated_at",
		}),
	}).Create(&entity.DailyReminderWorkerHeartbeat{
		WorkerID:    entity.DailyReminderWorkerID,
		HeartbeatAt: now,
		UpdatedAt:   now,
	}).Error
}

func (r *DailyReminderPostgresRepository) DailyReminderWorkerActive(ctx context.Context, now time.Time, maxAge time.Duration) (bool, error) {
	if maxAge <= 0 {
		maxAge = 3 * time.Minute
	}
	var count int64
	err := r.db.WithContext(ctx).Model(&entity.DailyReminderWorkerHeartbeat{}).
		Where("worker_id = ? AND heartbeat_at >= ?", entity.DailyReminderWorkerID, now.UTC().Add(-maxAge)).
		Count(&count).Error
	return count > 0, err
}

func safeDailyReminderReason(reason string) string {
	reason = strings.TrimSpace(reason)
	if reason == "" || len(reason) > 128 {
		return ""
	}
	for _, char := range reason {
		if (char < 'a' || char > 'z') && (char < 'A' || char > 'Z') &&
			(char < '0' || char > '9') && char != '_' && char != '-' && char != '.' {
			return "provider_error"
		}
	}
	return reason
}
