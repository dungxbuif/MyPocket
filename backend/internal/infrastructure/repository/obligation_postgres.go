package repository

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	obligationrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ObligationPostgresRepository struct{ db *gorm.DB }

func NewObligationPostgresRepository(db *gorm.DB) obligationrepo.ObligationRepository {
	return &ObligationPostgresRepository{db: db}
}

func (r *ObligationPostgresRepository) List(ownerID string) ([]entity.Obligation, error) {
	return r.list(ownerID, false)
}

func (r *ObligationPostgresRepository) ListArchived(ownerID string) ([]entity.Obligation, error) {
	return r.list(ownerID, true)
}

func (r *ObligationPostgresRepository) list(ownerID string, archived bool) ([]entity.Obligation, error) {
	archivedClause := "o.archived_at IS NULL"
	if archived {
		archivedClause = "o.archived_at IS NOT NULL"
	}
	type obligationProjection struct {
		entity.Obligation
		AggregateRepaid int64 `gorm:"column:aggregate_repaid"`
	}
	projections := []obligationProjection{}
	err := r.db.Table("obligations AS o").
		Select("o.*, COALESCE(SUM(t.amount), 0) AS aggregate_repaid").
		Joins("LEFT JOIN obligation_repayments repayment ON repayment.obligation_id = o.id AND repayment.owner_id = o.owner_id").
		Joins("LEFT JOIN transactions t ON t.id = repayment.transaction_id AND t.owner_id = o.owner_id").
		Where("o.owner_id = ? AND "+archivedClause, strings.TrimSpace(ownerID)).
		Group("o.id").
		Order("o.due_on ASC, o.created_at DESC").
		Scan(&projections).Error
	if err != nil {
		return nil, err
	}
	rows := make([]entity.Obligation, len(projections))
	for i := range projections {
		rows[i] = projections[i].Obligation
		if err := rows[i].SetRepaidAmount(projections[i].AggregateRepaid); err != nil {
			return nil, err
		}
	}
	if err := fillRepaymentTransactionIDs(r.db, strings.TrimSpace(ownerID), rows); err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *ObligationPostgresRepository) Create(ownerID string, obligation *entity.Obligation) error {
	ownerID = strings.TrimSpace(ownerID)
	if obligation == nil || obligation.OwnerID != ownerID || obligation.Validate() != nil {
		return obligationrepo.ErrObligationInvalid
	}
	if obligation.ID == "" {
		obligation.ID = uuid.NewString()
	}
	obligation.Version = 1
	obligation.ArchivedAt = nil
	if err := r.db.Create(obligation).Error; err != nil {
		return err
	}
	return obligation.SetRepaidAmount(0)
}

// CreateIdempotent atomically creates an obligation and records its response in
// the shared mutation ledger. This gives the native form a stable retry
// boundary without creating a second debt when a network response is lost.
func (r *ObligationPostgresRepository) CreateIdempotent(ownerID string, obligation *entity.Obligation, idempotencyKey, requestHash string) (*entity.Obligation, bool, error) {
	ownerID = strings.TrimSpace(ownerID)
	if obligation == nil || obligation.OwnerID != ownerID || idempotencyKey == "" || requestHash == "" || obligation.Validate() != nil {
		return nil, false, obligationrepo.ErrObligationInvalid
	}
	var result entity.Obligation
	replayed := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		mutation := entity.TransactionMutation{ID: uuid.NewString(), OwnerID: ownerID, Operation: obligationrepo.ObligationCreateOperation, IdempotencyKey: idempotencyKey, RequestHash: requestHash, Status: "pending", ResponseJSON: "{}"}
		inserted := tx.Exec(`INSERT INTO transaction_mutations (id, owner_id, operation, idempotency_key, request_hash, status, response_json) VALUES (?, ?, ?, ?, ?, ?, ?::jsonb) ON CONFLICT (owner_id, operation, idempotency_key) DO NOTHING`, mutation.ID, mutation.OwnerID, mutation.Operation, mutation.IdempotencyKey, mutation.RequestHash, mutation.Status, mutation.ResponseJSON)
		if inserted.Error != nil {
			return inserted.Error
		}
		if inserted.RowsAffected == 0 {
			var persisted entity.TransactionMutation
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND operation = ? AND idempotency_key = ?", ownerID, mutation.Operation, idempotencyKey).First(&persisted).Error; err != nil {
				return err
			}
			if persisted.RequestHash != requestHash {
				return obligationrepo.ErrMutationConflict
			}
			if persisted.Status != obligationrepo.TransactionMutationCompleted {
				return obligationrepo.ErrMutationPending
			}
			if err := json.Unmarshal([]byte(persisted.ResponseJSON), &result); err != nil {
				return err
			}
			replayed = true
			return nil
		}

		if obligation.ID == "" {
			obligation.ID = uuid.NewString()
		}
		obligation.Version = 1
		obligation.ArchivedAt = nil
		if err := tx.Create(obligation).Error; err != nil {
			return err
		}
		if err := obligation.SetRepaidAmount(0); err != nil {
			return err
		}
		result = *obligation
		encoded, err := json.Marshal(result)
		if err != nil {
			return err
		}
		updated := tx.Model(&entity.TransactionMutation{}).Where("id = ?", mutation.ID).Updates(map[string]any{"status": obligationrepo.TransactionMutationCompleted, "response_json": string(encoded)})
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return obligationrepo.ErrMutationPending
		}
		return nil
	})
	if err != nil {
		return nil, replayed, err
	}
	return &result, replayed, nil
}

func (r *ObligationPostgresRepository) Update(ownerID, id string, update obligationrepo.ObligationUpdate) (*entity.Obligation, error) {
	ownerID, id = strings.TrimSpace(ownerID), strings.TrimSpace(id)
	candidate := entity.Obligation{OwnerID: ownerID, Direction: update.Direction, PrincipalAmount: update.PrincipalAmount, Counterparty: update.Counterparty, DueOn: update.DueOn, Note: update.Note}
	if update.ExpectedVersion <= 0 || candidate.Validate() != nil {
		return nil, obligationrepo.ErrObligationInvalid
	}
	var result *entity.Obligation
	err := r.db.Transaction(func(tx *gorm.DB) error {
		current, err := lockObligation(tx, ownerID, id)
		if err != nil {
			return err
		}
		if current.Version != update.ExpectedVersion {
			return obligationrepo.ErrObligationConflict
		}
		repaid, err := obligationRepaidAmount(tx, ownerID, id)
		if err != nil {
			return err
		}
		if repaid > candidate.PrincipalAmount {
			return obligationrepo.ErrObligationInvalid
		}
		if repaid > 0 && current.Direction != candidate.Direction {
			return obligationrepo.ErrObligationInvalid
		}
		updates := map[string]any{
			"direction": candidate.Direction, "principal_amount": candidate.PrincipalAmount,
			"counterparty": candidate.Counterparty, "due_on": candidate.DueOn,
			"note": candidate.Note, "version": gorm.Expr("version + 1"), "updated_at": time.Now().UTC(),
		}
		if err := tx.Model(&entity.Obligation{}).Where("id = ? AND owner_id = ? AND archived_at IS NULL", id, ownerID).Updates(updates).Error; err != nil {
			return err
		}
		result, err = obligationSummary(tx, ownerID, id)
		return err
	})
	return result, err
}

func (r *ObligationPostgresRepository) Archive(ownerID, id string, expectedVersion int64) error {
	ownerID, id = strings.TrimSpace(ownerID), strings.TrimSpace(id)
	if ownerID == "" || id == "" || expectedVersion <= 0 {
		return obligationrepo.ErrObligationInvalid
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		current, err := lockObligation(tx, ownerID, id)
		if err != nil {
			return err
		}
		if current.Version != expectedVersion {
			return obligationrepo.ErrObligationConflict
		}
		now := time.Now().UTC()
		return tx.Model(&entity.Obligation{}).
			Where("id = ? AND owner_id = ? AND archived_at IS NULL", id, ownerID).
			Updates(map[string]any{"archived_at": now, "updated_at": now, "version": gorm.Expr("version + 1")}).Error
	})
}

func (r *ObligationPostgresRepository) LinkRepayment(ownerID, obligationID, transactionID string) (*entity.Obligation, error) {
	ownerID, obligationID, transactionID = strings.TrimSpace(ownerID), strings.TrimSpace(obligationID), strings.TrimSpace(transactionID)
	if ownerID == "" || obligationID == "" || transactionID == "" {
		return nil, obligationrepo.ErrObligationRepayment
	}
	var result *entity.Obligation
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var transaction entity.Transaction
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, transactionID).First(&transaction).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return obligationrepo.ErrObligationRepayment
			}
			return err
		}
		obligation, err := lockObligation(tx, ownerID, obligationID)
		if err != nil {
			return err
		}
		var existing int64
		if err := tx.Model(&entity.ObligationRepayment{}).
			Where("owner_id = ? AND obligation_id = ? AND transaction_id = ?", ownerID, obligationID, transactionID).
			Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			result, err = obligationSummary(tx, ownerID, obligationID)
			return err
		}
		expectedType := entity.TransactionTypeExpense
		if obligation.Direction == entity.ObligationLent {
			expectedType = entity.TransactionTypeIncome
		}
		if transaction.Type != expectedType || transaction.TransferID != nil || transaction.CreditKind != nil || transaction.Type == entity.TransactionTypeAdjustment {
			return obligationrepo.ErrObligationRepayment
		}
		var linkedElsewhere int64
		if err := tx.Model(&entity.ObligationRepayment{}).
			Where("owner_id = ? AND transaction_id = ?", ownerID, transactionID).
			Count(&linkedElsewhere).Error; err != nil {
			return err
		}
		if linkedElsewhere > 0 {
			return obligationrepo.ErrObligationRepayment
		}
		repaid, err := obligationRepaidAmount(tx, ownerID, obligationID)
		if err != nil {
			return err
		}
		if repaid > obligation.PrincipalAmount || transaction.Amount > obligation.PrincipalAmount-repaid {
			return obligationrepo.ErrObligationRepayment
		}
		link := entity.ObligationRepayment{ObligationID: obligationID, OwnerID: ownerID, TransactionID: transactionID}
		if err := tx.Create(&link).Error; err != nil {
			return err
		}
		result, err = obligationSummary(tx, ownerID, obligationID)
		return err
	})
	return result, err
}

func (r *ObligationPostgresRepository) UnlinkRepayment(ownerID, obligationID, transactionID string) (*entity.Obligation, error) {
	ownerID, obligationID, transactionID = strings.TrimSpace(ownerID), strings.TrimSpace(obligationID), strings.TrimSpace(transactionID)
	if ownerID == "" || obligationID == "" || transactionID == "" {
		return nil, obligationrepo.ErrObligationRepayment
	}
	var result *entity.Obligation
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if _, err := lockObligation(tx, ownerID, obligationID); err != nil {
			return err
		}
		if err := tx.Where("owner_id = ? AND obligation_id = ? AND transaction_id = ?", ownerID, obligationID, transactionID).
			Delete(&entity.ObligationRepayment{}).Error; err != nil {
			return err
		}
		var err error
		result, err = obligationSummary(tx, ownerID, obligationID)
		return err
	})
	return result, err
}

func lockObligation(tx *gorm.DB, ownerID, id string) (*entity.Obligation, error) {
	var row entity.Obligation
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ? AND archived_at IS NULL", ownerID, id).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, obligationrepo.ErrObligationNotFound
		}
		return nil, err
	}
	return &row, nil
}

func obligationRepaidAmount(tx *gorm.DB, ownerID, id string) (int64, error) {
	var total int64
	err := tx.Table("obligation_repayments AS repayment").
		Select("COALESCE(SUM(t.amount), 0)").
		Joins("JOIN transactions t ON t.id = repayment.transaction_id AND t.owner_id = repayment.owner_id").
		Where("repayment.owner_id = ? AND repayment.obligation_id = ?", ownerID, id).
		Scan(&total).Error
	return total, err
}

func obligationSummary(tx *gorm.DB, ownerID, id string) (*entity.Obligation, error) {
	var row entity.Obligation
	if err := tx.Where("owner_id = ? AND id = ? AND archived_at IS NULL", ownerID, id).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, obligationrepo.ErrObligationNotFound
		}
		return nil, err
	}
	repaid, err := obligationRepaidAmount(tx, ownerID, id)
	if err != nil {
		return nil, err
	}
	if err := row.SetRepaidAmount(repaid); err != nil {
		return nil, err
	}
	if err := fillRepaymentTransactionIDs(tx, ownerID, []entity.Obligation{row}); err != nil {
		return nil, err
	}
	return &row, nil
}

func fillRepaymentTransactionIDs(db *gorm.DB, ownerID string, rows []entity.Obligation) error {
	if len(rows) == 0 {
		return nil
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		if row.ID != "" {
			ids = append(ids, row.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var links []entity.ObligationRepayment
	if err := db.Where("owner_id = ? AND obligation_id IN ?", ownerID, ids).
		Order("created_at ASC, transaction_id ASC").Find(&links).Error; err != nil {
		return err
	}
	byObligation := make(map[string][]string, len(ids))
	for _, link := range links {
		byObligation[link.ObligationID] = append(byObligation[link.ObligationID], link.TransactionID)
	}
	for i := range rows {
		rows[i].RepaymentTransactionIDs = byObligation[rows[i].ID]
	}
	return nil
}
