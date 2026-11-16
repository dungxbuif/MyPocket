package repository

import (
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	bankrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var _ bankrepo.BankNotificationImportRepository = (*BankNotificationPostgresRepository)(nil)

type BankNotificationPostgresRepository struct{ db *gorm.DB }

func NewBankNotificationPostgresRepository(db *gorm.DB) bankrepo.BankNotificationImportRepository {
	return &BankNotificationPostgresRepository{db: db}
}

func (r *BankNotificationPostgresRepository) SubmitBankNotification(ownerID string, input bankrepo.BankNotificationImportInput, idempotencyKey, requestHash string) (*entity.BankNotificationImport, bool, error) {
	if strings.TrimSpace(ownerID) == "" || strings.TrimSpace(input.RequestID) == "" || strings.TrimSpace(idempotencyKey) == "" || len(idempotencyKey) > 128 || strings.TrimSpace(input.SourceApplication) == "" || strings.TrimSpace(input.NotificationText) == "" || len(input.NotificationText) > 4096 {
		return nil, false, bankrepo.ErrBankImportMappingInvalid
	}
	if input.Mode == "" {
		input.Mode = entity.BankImportModeReview
	}
	if input.Mode != entity.BankImportModeReview && input.Mode != entity.BankImportModeAutomatic {
		return nil, false, bankrepo.ErrBankImportMappingInvalid
	}
	parsed, parseErr := entity.ParseBankNotification(input.NotificationText)
	if strings.TrimSpace(input.AccountIdentifier) == "" {
		input.AccountIdentifier = parsed.AccountIdentifier
	}
	canonicalHash := entity.BankNotificationSourceHash(input.SourceApplication, input.AccountIdentifier, input.NotificationText)
	if requestHash != "" && requestHash != canonicalHash {
		return nil, false, bankrepo.ErrBankImportConflict
	}
	requestHash = canonicalHash
	occurredAt := time.Now().UTC()
	if input.OccurredAt != nil && !input.OccurredAt.IsZero() {
		occurredAt = input.OccurredAt.UTC()
	}
	included := true
	if input.IncludedInReports != nil {
		included = *input.IncludedInReports
	}
	var result entity.BankNotificationImport
	replayed := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		// Serialize retries for the same normalized notification source. This
		// closes the check-then-insert window for distinct request IDs.
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", ownerID+"|"+requestHash).Error; err != nil {
			return err
		}
		var existing entity.BankNotificationImport
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND request_id = ?", ownerID, input.RequestID).First(&existing).Error
		if err == nil {
			if existing.SourceHash != requestHash || existing.IdempotencyKey != idempotencyKey {
				return bankrepo.ErrBankImportConflict
			}
			result = existing
			replayed = true
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		var sourceExisting entity.BankNotificationImport
		err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND source_hash = ?", ownerID, requestHash).Order("created_at ASC").First(&sourceExisting).Error
		if err == nil {
			if sourceExisting.Status != entity.BankImportCommitted {
				result = sourceExisting
				replayed = true
				return nil
			}
			result = sourceExisting
			result.ID = uuid.NewString()
			result.RequestID = input.RequestID
			result.IdempotencyKey = idempotencyKey
			result.Status = entity.BankImportDuplicate
			result.TransactionID = sourceExisting.TransactionID
			result.ReviewReason = "suspected_duplicate"
			result.CreatedAt, result.UpdatedAt = time.Time{}, time.Time{}
			if err := tx.Create(&result).Error; err != nil {
				return err
			}
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		walletID, categoryID := input.WalletID, input.CategoryID
		mapping, mappingErr := r.mappingFor(tx, ownerID, input.SourceApplication, input.AccountIdentifier)
		if mappingErr != nil && !errors.Is(mappingErr, gorm.ErrRecordNotFound) {
			return mappingErr
		}
		if mappingErr == nil {
			if input.Mode == entity.BankImportModeAutomatic && mapping.Mode == entity.BankImportModeAutomatic {
				walletID = &mapping.WalletID
				categoryID = &mapping.CategoryID
			} else {
				if walletID == nil {
					walletID = &mapping.WalletID
				}
				if categoryID == nil {
					categoryID = &mapping.CategoryID
				}
			}
			if input.IncludedInReports == nil {
				included = mapping.IncludedInReports
			}
		}
		status := entity.BankImportPendingReview
		reason := ""
		automaticMapping := mappingErr == nil && mapping.Mode == entity.BankImportModeAutomatic
		if parseErr != nil {
			reason = "ambiguous_notification"
		} else if walletID == nil || categoryID == nil {
			reason = "wallet_category_mapping_required"
		} else if input.Mode == entity.BankImportModeReview {
			reason = "manual_review_required"
		} else if !automaticMapping {
			reason = "automatic_mapping_required"
		}
		if parseErr == nil && walletID != nil && categoryID != nil {
			if err := validateBankTransactionTargets(tx, ownerID, *walletID, *categoryID, parsed.Type); err != nil {
				return err
			}
		}
		if parseErr == nil && walletID != nil && categoryID != nil && input.Mode == entity.BankImportModeAutomatic && automaticMapping {
			var duplicate entity.BankNotificationImport
			if err := tx.Where("owner_id = ? AND source_hash = ? AND status = ?", ownerID, requestHash, entity.BankImportCommitted).First(&duplicate).Error; err == nil {
				status = entity.BankImportDuplicate
				reason = "suspected_duplicate"
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			} else {
				status = entity.BankImportCommitted
			}
		}
		result = entity.BankNotificationImport{
			ID: uuid.NewString(), OwnerID: ownerID, RequestID: input.RequestID,
			IdempotencyKey:    idempotencyKey,
			SourceApplication: strings.TrimSpace(input.SourceApplication), AccountIdentifier: strings.TrimSpace(input.AccountIdentifier),
			SourceHash: requestHash, SourceText: input.NotificationText, Mode: input.Mode, Status: status,
			OccurredAt: occurredAt, WalletID: walletID, CategoryID: categoryID, IncludedInReports: included,
			ReviewReason: reason, ExpiresAt: time.Now().UTC().Add(30 * 24 * time.Hour),
		}
		if parseErr == nil {
			result.Type, result.Amount = parsed.Type, parsed.Amount
		}
		if err := tx.Create(&result).Error; err != nil {
			return err
		}
		if err := tx.Model(&entity.BankNotificationImport{}).Where("id = ? AND owner_id = ?", result.ID, ownerID).UpdateColumn("included_in_reports", included).Error; err != nil {
			return err
		}
		if result.Status == entity.BankImportCommitted {
			transaction := bankNotificationTransaction(result)
			created, _, err := (&TransactionPostgresRepository{db: tx}).CreateIdempotent(&transaction, "bank-import:"+input.RequestID, requestHash)
			if err != nil {
				return err
			}
			result.TransactionID = &created.ID
			if err := tx.Model(&entity.BankNotificationImport{}).Where("id = ? AND owner_id = ?", result.ID, ownerID).Updates(map[string]any{"transaction_id": created.ID, "updated_at": time.Now().UTC(), "review_reason": ""}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	return &result, replayed, nil
}

func (r *BankNotificationPostgresRepository) ListBankNotificationImports(ownerID string, limit int) ([]entity.BankNotificationImport, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	var rows []entity.BankNotificationImport
	if err := r.db.Where("owner_id = ?", ownerID).Order("created_at DESC").Limit(limit).Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *BankNotificationPostgresRepository) PurgeExpiredBankNotificationSources(now time.Time, limit int) (int64, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	var ids []string
	if err := r.db.Model(&entity.BankNotificationImport{}).
		Where("expires_at <= ? AND source_text <> ''", now.UTC()).
		Order("expires_at ASC").Limit(limit).Pluck("id", &ids).Error; err != nil {
		return 0, err
	}
	if len(ids) == 0 {
		return 0, nil
	}
	result := r.db.Model(&entity.BankNotificationImport{}).Where("id IN ?", ids).
		Updates(map[string]any{"source_text": "", "updated_at": now.UTC()})
	return result.RowsAffected, result.Error
}

func (r *BankNotificationPostgresRepository) ApproveBankNotification(ownerID, importID string, walletID, categoryID *string, includedInReports *bool, idempotencyKey, requestHash string) (*entity.BankNotificationImport, bool, error) {
	if strings.TrimSpace(idempotencyKey) == "" || len(idempotencyKey) > 128 {
		return nil, false, bankrepo.ErrBankImportMappingInvalid
	}
	var result entity.BankNotificationImport
	replayed := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, importID).First(&result).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return bankrepo.ErrBankImportNotFound
			}
			return err
		}
		if result.Status == entity.BankImportCommitted {
			if result.ApprovalKey != idempotencyKey {
				return bankrepo.ErrBankImportConflict
			}
			replayed = true
			return nil
		}
		if result.Status != entity.BankImportPendingReview {
			return bankrepo.ErrBankImportStateConflict
		}
		if walletID == nil {
			walletID = result.WalletID
		}
		if categoryID == nil {
			categoryID = result.CategoryID
		}
		if walletID == nil || categoryID == nil || result.Type == "" || result.Amount <= 0 {
			return bankrepo.ErrBankImportMappingInvalid
		}
		if err := validateBankTransactionTargets(tx, ownerID, *walletID, *categoryID, result.Type); err != nil {
			return err
		}
		included := result.IncludedInReports
		if includedInReports != nil {
			included = *includedInReports
		}
		result.WalletID, result.CategoryID, result.IncludedInReports = walletID, categoryID, included
		if requestHash != "" && requestHash != result.SourceHash {
			return bankrepo.ErrBankImportConflict
		}
		if result.ApprovalKey != "" && result.ApprovalKey != idempotencyKey {
			return bankrepo.ErrBankImportConflict
		}
		requestHash = result.SourceHash
		transaction := bankNotificationTransaction(result)
		created, _, err := (&TransactionPostgresRepository{db: tx}).CreateIdempotent(&transaction, "bank-import:"+result.RequestID, requestHash)
		if err != nil {
			return err
		}
		result.Status, result.TransactionID, result.ReviewReason = entity.BankImportCommitted, &created.ID, ""
		return tx.Model(&entity.BankNotificationImport{}).Where("owner_id = ? AND id = ?", ownerID, result.ID).Updates(map[string]any{
			"wallet_id": *walletID, "category_id": *categoryID, "included_in_reports": included,
			"status": result.Status, "transaction_id": created.ID, "approval_idempotency_key": idempotencyKey, "review_reason": "", "updated_at": time.Now().UTC(),
		}).Error
	})
	if err != nil {
		return nil, false, err
	}
	return &result, replayed, nil
}

func (r *BankNotificationPostgresRepository) RejectBankNotification(ownerID, importID string) (*entity.BankNotificationImport, error) {
	var row entity.BankNotificationImport
	result := r.db.Model(&row).Where("owner_id = ? AND id = ? AND status = ?", ownerID, importID, entity.BankImportPendingReview).Updates(map[string]any{"status": entity.BankImportRejected, "updated_at": time.Now().UTC()})
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		if err := r.db.Where("owner_id = ? AND id = ?", ownerID, importID).First(&row).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, bankrepo.ErrBankImportNotFound
			}
			return nil, err
		}
		return nil, bankrepo.ErrBankImportStateConflict
	}
	if err := r.db.Where("owner_id = ? AND id = ?", ownerID, importID).First(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *BankNotificationPostgresRepository) ListBankNotificationMappings(ownerID string) ([]entity.BankNotificationMapping, error) {
	var rows []entity.BankNotificationMapping
	if err := r.db.Where("owner_id = ?", ownerID).Order("source_application, account_identifier").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *BankNotificationPostgresRepository) UpsertBankNotificationMapping(ownerID string, mapping entity.BankNotificationMapping) (*entity.BankNotificationMapping, error) {
	if strings.TrimSpace(mapping.SourceApplication) == "" || strings.TrimSpace(mapping.AccountIdentifier) == "" || strings.TrimSpace(mapping.WalletID) == "" || strings.TrimSpace(mapping.CategoryID) == "" || (mapping.Mode != entity.BankImportModeReview && mapping.Mode != entity.BankImportModeAutomatic) {
		return nil, bankrepo.ErrBankImportMappingInvalid
	}
	if err := validateBankWallet(r.db, ownerID, mapping.WalletID); err != nil {
		return nil, err
	}
	var category entity.Category
	if err := r.db.Where("id = ? AND (is_system = true OR owner_id = ?)", mapping.CategoryID, ownerID).First(&category).Error; err != nil || !category.IsActive {
		return nil, bankrepo.ErrBankImportCategoryInvalid
	}
	if mapping.ID == "" {
		mapping.ID = uuid.NewString()
	}
	var existing entity.BankNotificationMapping
	err := r.db.Where("owner_id = ? AND source_application = ? AND account_identifier = ?", ownerID, mapping.SourceApplication, mapping.AccountIdentifier).First(&existing).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		mapping.OwnerID = ownerID
		if err := r.db.Create(&mapping).Error; err != nil {
			return nil, err
		}
		if err := r.db.Model(&entity.BankNotificationMapping{}).Where("id = ? AND owner_id = ?", mapping.ID, ownerID).UpdateColumn("included_in_reports", mapping.IncludedInReports).Error; err != nil {
			return nil, err
		}
		return &mapping, nil
	}
	if err != nil {
		return nil, err
	}
	if err := r.db.Model(&existing).Updates(map[string]any{"wallet_id": mapping.WalletID, "category_id": mapping.CategoryID, "mode": mapping.Mode, "included_in_reports": mapping.IncludedInReports, "updated_at": time.Now().UTC()}).Error; err != nil {
		return nil, err
	}
	existing.WalletID, existing.CategoryID, existing.Mode, existing.IncludedInReports = mapping.WalletID, mapping.CategoryID, mapping.Mode, mapping.IncludedInReports
	return &existing, nil
}

func (r *BankNotificationPostgresRepository) DeleteBankNotificationMapping(ownerID, mappingID string) error {
	result := r.db.Where("owner_id = ? AND id = ?", ownerID, mappingID).Delete(&entity.BankNotificationMapping{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return bankrepo.ErrBankImportNotFound
	}
	return nil
}

func (r *BankNotificationPostgresRepository) mappingFor(tx *gorm.DB, ownerID, sourceApplication, accountIdentifier string) (entity.BankNotificationMapping, error) {
	var mapping entity.BankNotificationMapping
	err := tx.Where("owner_id = ? AND source_application = ? AND account_identifier = ?", ownerID, sourceApplication, accountIdentifier).First(&mapping).Error
	return mapping, err
}

func validateBankWallet(tx *gorm.DB, ownerID, walletID string) error {
	var wallet entity.Wallet
	if err := tx.Where("id = ? AND owner_id = ?", walletID, ownerID).First(&wallet).Error; err != nil {
		return bankrepo.ErrBankImportWalletInvalid
	}
	if wallet.Type == entity.WalletTypeCredit || wallet.Currency != entity.WalletCurrencyVND {
		return bankrepo.ErrBankImportWalletInvalid
	}
	return nil
}

func validateBankTransactionTargets(tx *gorm.DB, ownerID, walletID, categoryID, transactionType string) error {
	if err := validateBankWallet(tx, ownerID, walletID); err != nil {
		return err
	}
	var category entity.Category
	if err := tx.Where("id = ? AND (is_system = true OR owner_id = ?)", categoryID, ownerID).First(&category).Error; err != nil || !category.IsActive || category.Kind != transactionType {
		return bankrepo.ErrBankImportCategoryInvalid
	}
	var restricted int64
	if err := tx.Model(&entity.CategoryWallet{}).Where("category_id = ?", categoryID).Count(&restricted).Error; err != nil {
		return err
	}
	if restricted > 0 {
		var applicable int64
		if err := tx.Model(&entity.CategoryWallet{}).Where("category_id = ? AND wallet_id = ?", categoryID, walletID).Count(&applicable).Error; err != nil {
			return err
		}
		if applicable == 0 {
			return bankrepo.ErrBankImportCategoryInvalid
		}
	}
	return nil
}

func bankNotificationTransaction(row entity.BankNotificationImport) entity.Transaction {
	return entity.Transaction{ID: uuid.NewString(), OwnerID: row.OwnerID, WalletID: *row.WalletID, CategoryID: row.CategoryID, Type: row.Type, Amount: row.Amount, OccurredAt: row.OccurredAt, IncludedInReports: row.IncludedInReports, Note: bankNotificationNote(row.SourceApplication), AutoLinkTravel: boolPtr(true)}
}

func bankNotificationNote(source string) *string {
	note := "Imported from " + strings.TrimSpace(source) + " bank notification"
	return &note
}

func boolPtr(value bool) *bool { return &value }
