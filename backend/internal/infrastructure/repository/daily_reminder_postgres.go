package repository

import (
	"context"
	"errors"
	"sort"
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
		OwnerID:   ownerID,
		LocalDate: time.Date(localDate.Year(), localDate.Month(), localDate.Day(), 0, 0, 0, 0, time.UTC),
		Timezone:  timezone,
		ClaimedAt: now.UTC(),
	}
	result := r.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(claim)
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected == 1, nil
}
