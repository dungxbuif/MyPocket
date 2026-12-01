package repository

import (
	"encoding/json"

	"github.com/mypocket/backend/internal/entity"
	transactionrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	_ transactionrepo.MutationReceiptRepository = (*TransactionPostgresRepository)(nil)
	_ transactionrepo.VersionedWriter           = (*TransactionPostgresRepository)(nil)
)

// ApplyWithReceipt reserves the key, runs the write and stores its result in one
// transaction. A concurrent duplicate waits on the reservation and then replays.
func (r *TransactionPostgresRepository) ApplyWithReceipt(owner, operation, key, requestHash string, apply func(transactionrepo.VersionedWriter) (any, error)) (json.RawMessage, bool, error) {
	if !validCreateReceipt(owner, key, requestHash) || operation == "" || apply == nil {
		return nil, false, transactionrepo.ErrMutationInvalid
	}
	var stored json.RawMessage
	replayed := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		mutation, created, err := r.reserveMutation(tx, owner, operation, key, requestHash)
		if err != nil {
			return err
		}
		if !created {
			stored, replayed = json.RawMessage(mutation.ResponseJSON), true
			return nil
		}
		result, err := apply(&TransactionPostgresRepository{db: tx})
		if err != nil {
			return err
		}
		encoded, err := json.Marshal(result)
		if err != nil {
			return err
		}
		stored = encoded
		return r.completeMutation(tx, mutation.ID, result)
	})
	if err != nil {
		return nil, false, err
	}
	return stored, replayed, nil
}

// LinkTravelWithVersion changes the travel link only if the row is unchanged.
func (r *TransactionPostgresRepository) LinkTravelWithVersion(owner, id string, eventID *string, expectedVersion int64) (*entity.Transaction, error) {
	var result *entity.Transaction
	err := r.db.Transaction(func(tx *gorm.DB) error {
		// Same lock order as the travel repository: owner first, then the row.
		if err := lockTravelOwner(tx, owner); err != nil {
			return err
		}
		var row entity.Transaction
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", owner, id).First(&row).Error; err != nil {
			return err
		}
		if maxVersion(row.Version) != expectedVersion {
			return transactionrepo.ErrTransactionVersionConflict
		}
		linked, err := (&TravelPostgresRepository{db: tx}).LinkTransaction(owner, id, eventID)
		result = linked
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// A transfer's two rows change together, so the pair version is the newer of the two.
func (r *TransactionPostgresRepository) checkTransferVersion(tx *gorm.DB, owner, transferID string, expectedVersion int64) ([]entity.Transaction, error) {
	_, source, destination, err := r.lockTransferPair(tx, owner, transferID)
	if err != nil {
		return nil, err
	}
	if max(maxVersion(source.Version), maxVersion(destination.Version)) != expectedVersion {
		return nil, transactionrepo.ErrTransactionVersionConflict
	}
	return []entity.Transaction{*source, *destination}, nil
}

func (r *TransactionPostgresRepository) UpdateTransferWithVersion(owner, transferID string, expectedVersion int64, updates transactionrepo.TransferUpdate) ([]entity.Transaction, error) {
	var result []entity.Transaction
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if _, err := r.checkTransferVersion(tx, owner, transferID, expectedVersion); err != nil {
			return err
		}
		rows, err := r.updateTransferPair(tx, owner, transferID, updates)
		result = rows
		return err
	})
	return result, err
}

// DeleteTransferWithVersion returns the removed rows so the receipt can name them.
func (r *TransactionPostgresRepository) DeleteTransferWithVersion(owner, transferID string, expectedVersion int64) ([]entity.Transaction, error) {
	var removed []entity.Transaction
	err := r.db.Transaction(func(tx *gorm.DB) error {
		rows, err := r.checkTransferVersion(tx, owner, transferID, expectedVersion)
		if err != nil {
			return err
		}
		removed = rows
		return r.deleteTransferPair(tx, owner, transferID)
	})
	return removed, err
}
