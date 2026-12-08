package repository

import (
	"context"
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
	domain "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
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
// is set, the active-subscription check and the write share a transaction so an
// enable cannot race a concurrent revoke that would leave it unsendable.
func (r *DailyReminderPostgresRepository) SavePreference(ctx context.Context, preference *entity.DailyReminderPreference, requireActiveSubscription bool) error {
	if preference == nil || preference.OwnerID == "" {
		return gorm.ErrInvalidData
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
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

// UpsertSubscription registers or refreshes one owner+endpoint. A previously
// revoked browser row is reactivated when the browser subscribes again.
func (r *DailyReminderPostgresRepository) UpsertSubscription(ctx context.Context, subscription *entity.WebPushSubscription) error {
	if subscription == nil || subscription.OwnerID == "" || subscription.Endpoint == "" {
		return gorm.ErrInvalidData
	}
	now := subscription.UpdatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "owner_id"}, {Name: "endpoint"}},
			DoUpdates: clause.Assignments(map[string]any{
				"endpoint_host": subscription.EndpointHost,
				"p256dh_key":    subscription.P256DHKey,
				"auth_key":      subscription.AuthKey,
				"device_label":  subscription.DeviceLabel,
				"user_agent":    subscription.UserAgent,
				"failure_count": 0,
				"revoked_at":    nil,
				"updated_at":    now,
			}),
		}).Create(subscription)
		if result.Error != nil {
			return result.Error
		}
		var stored entity.WebPushSubscription
		if err := tx.Where("owner_id = ? AND endpoint = ?", subscription.OwnerID, subscription.Endpoint).Take(&stored).Error; err != nil {
			return err
		}
		*subscription = stored
		return nil
	})
}

// RevokeSubscription is idempotent for an already-revoked owner row and hides
// another owner's row as not found. When the last active subscription goes
// away, the preference is disabled in the same transaction.
func (r *DailyReminderPostgresRepository) RevokeSubscription(ctx context.Context, ownerID, id string, now time.Time) error {
	if ownerID == "" || id == "" {
		return domain.ErrNotFound
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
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
// owner preference. It is safe to call repeatedly.
func (r *DailyReminderPostgresRepository) RevokeAllSubscriptions(ctx context.Context, ownerID string, now time.Time) (int, error) {
	if ownerID == "" {
		return 0, domain.ErrNotFound
	}
	var revoked int
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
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
