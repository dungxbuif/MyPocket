package repository

import (
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	travelrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type TravelPostgresRepository struct{ db *gorm.DB }

func NewTravelPostgresRepository(db *gorm.DB) travelrepo.TravelRepository {
	return &TravelPostgresRepository{db: db}
}

func (r *TravelPostgresRepository) List(ownerID string) ([]entity.TravelEvent, error) {
	rows := []entity.TravelEvent{}
	if err := r.db.Where("owner_id = ?", ownerID).Order("active DESC, starts_on NULLS LAST, created_at DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *TravelPostgresRepository) Find(ownerID, id string) (*entity.TravelEvent, error) {
	var row entity.TravelEvent
	if err := r.db.Where("owner_id = ? AND id = ?", ownerID, id).First(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *TravelPostgresRepository) Active(ownerID string) (*entity.TravelEvent, error) {
	var row entity.TravelEvent
	if err := r.db.Where("owner_id = ? AND active = true", ownerID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &row, nil
}

func (r *TravelPostgresRepository) EligibleActive(ownerID, walletID string) ([]entity.TravelEvent, error) {
	rows := []entity.TravelEvent{}
	query := r.db.Where("owner_id = ? AND active = true", ownerID)
	if strings.TrimSpace(walletID) != "" {
		query = query.Where("wallet_id IS NULL OR wallet_id = ?", walletID)
	} else {
		query = query.Where("wallet_id IS NULL")
	}
	if err := query.Order("starts_on NULLS LAST, created_at DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *TravelPostgresRepository) Create(ownerID string, event *entity.TravelEvent) error {
	if err := validateTravelEvent(ownerID, event); err != nil {
		return err
	}
	if event.ID == "" {
		event.ID = uuid.NewString()
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := lockTravelOwner(tx, ownerID); err != nil {
			return err
		}
		if err := validateWalletScope(tx, ownerID, event.WalletID); err != nil {
			return err
		}
		return tx.Create(event).Error
	})
}

func (r *TravelPostgresRepository) Update(ownerID, id string, updates travelrepo.TravelUpdate) (*entity.TravelEvent, error) {
	if strings.TrimSpace(updates.Name) == "" || !travelDatesValid(updates.StartsOn, updates.EndsOn) {
		return nil, travelrepo.ErrTravelInvalid
	}
	var result entity.TravelEvent
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := lockTravelOwner(tx, ownerID); err != nil {
			return err
		}
		var current entity.TravelEvent
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, id).First(&current).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return travelrepo.ErrTravelNotFound
			}
			return err
		}
		if updates.WalletIDSet && updates.WalletID != nil {
			if err := validateWalletScope(tx, ownerID, updates.WalletID); err != nil {
				return err
			}
		}
		changes := map[string]any{"name": strings.TrimSpace(updates.Name), "context": updates.Context, "starts_on": updates.StartsOn, "ends_on": updates.EndsOn}
		if updates.WalletIDSet {
			changes["wallet_id"] = updates.WalletID
		}
		if err := tx.Model(&current).Updates(changes).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", current.ID).First(&result).Error
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func validateWalletScope(tx *gorm.DB, ownerID string, walletID *string) error {
	if walletID == nil {
		return nil
	}
	var count int64
	if err := tx.Model(&entity.Wallet{}).Where("id = ? AND owner_id = ?", *walletID, ownerID).Count(&count).Error; err != nil {
		return err
	}
	if count != 1 {
		return travelrepo.ErrTravelInvalid
	}
	return nil
}

func lockTravelOwner(tx *gorm.DB, ownerID string) error {
	var owner entity.User
	return tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", ownerID).First(&owner).Error
}

func (r *TravelPostgresRepository) Delete(ownerID, id string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := lockTravelOwner(tx, ownerID); err != nil {
			return err
		}
		var event entity.TravelEvent
		if err := tx.Where("owner_id = ? AND id = ?", ownerID, id).First(&event).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return travelrepo.ErrTravelNotFound
			}
			return err
		}
		if err := tx.Model(&entity.Transaction{}).Where("owner_id = ? AND travel_event_id = ?", ownerID, id).Updates(map[string]any{"travel_event_id": nil, "version": gorm.Expr("version + 1")}).Error; err != nil {
			return err
		}
		return tx.Delete(&event).Error
	})
}

func (r *TravelPostgresRepository) SetActive(ownerID, id string, active bool) (*entity.TravelEvent, error) {
	var result entity.TravelEvent
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := lockTravelOwner(tx, ownerID); err != nil {
			return err
		}
		var event entity.TravelEvent
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, id).First(&event).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return travelrepo.ErrTravelNotFound
			}
			return err
		}
		if err := tx.Model(&event).Update("active", active).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", id).First(&result).Error
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func (r *TravelPostgresRepository) LinkTransaction(ownerID, transactionID string, eventID *string) (*entity.Transaction, error) {
	var result entity.Transaction
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := lockTravelOwner(tx, ownerID); err != nil {
			return err
		}
		var row entity.Transaction
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, transactionID).First(&row).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return travelrepo.ErrTravelTransaction
			}
			return err
		}
		if row.TransferID != nil || row.CreditKind != nil || row.Type == entity.TransactionTypeAdjustment {
			return travelrepo.ErrTravelTransaction
		}
		if eventID != nil {
			var event entity.TravelEvent
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, strings.TrimSpace(*eventID)).First(&event).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return travelrepo.ErrTravelNotFound
				}
				return err
			}
			if event.WalletID != nil && *event.WalletID != row.WalletID {
				return travelrepo.ErrTravelTransaction
			}
		}
		if err := tx.Model(&row).Updates(map[string]any{"travel_event_id": eventID, "version": gorm.Expr("version + 1")}).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", row.ID).First(&result).Error
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func validateTravelEvent(ownerID string, event *entity.TravelEvent) error {
	if event == nil || strings.TrimSpace(ownerID) == "" || event.OwnerID != ownerID || strings.TrimSpace(event.Name) == "" || !travelDatesValid(event.StartsOn, event.EndsOn) {
		return travelrepo.ErrTravelInvalid
	}
	return nil
}

func travelDatesValid(startsOn, endsOn *entity.CalendarDate) bool {
	if startsOn != nil && !startsOn.IsZero() && endsOn != nil && !endsOn.IsZero() && endsOn.Time.Before(startsOn.Time) {
		return false
	}
	return true
}
