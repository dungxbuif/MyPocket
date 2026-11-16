package repository

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	portfoliorepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (r *PortfolioPostgresRepository) PreviewTradeCorrection(ownerID, assetID string, input portfoliorepo.PortfolioTradeCorrectionInput) (*portfoliorepo.PortfolioTradeCorrectionResult, error) {
	if r == nil || r.db == nil || strings.TrimSpace(ownerID) == "" || strings.TrimSpace(assetID) == "" {
		return nil, portfoliorepo.ErrPortfolioAssetInvalid
	}
	var asset entity.PortfolioAsset
	if err := r.db.Where("owner_id = ? AND id = ?", ownerID, assetID).First(&asset).Error; err != nil {
		return nil, portfolioCorrectionMapDBError(err)
	}
	return r.previewCorrection(r.db, ownerID, asset, input)
}

func (r *PortfolioPostgresRepository) CorrectTrade(ownerID, assetID string, input portfoliorepo.PortfolioTradeCorrectionInput, idempotencyKey, requestHash string) (*portfoliorepo.PortfolioTradeCorrectionResult, bool, error) {
	if r == nil || r.db == nil || strings.TrimSpace(ownerID) == "" || strings.TrimSpace(assetID) == "" || !validPortfolioCorrectionKey(idempotencyKey) || strings.TrimSpace(requestHash) == "" {
		return nil, false, portfoliorepo.ErrPortfolioCorrectionInvalid
	}
	var result portfoliorepo.PortfolioTradeCorrectionResult
	replayed := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		mutation, created, err := reservePortfolioCorrectionMutation(tx, ownerID, assetID, input, idempotencyKey, requestHash)
		if err != nil {
			return err
		}
		if !created {
			if mutation.Status != "completed" {
				return portfoliorepo.ErrPortfolioCorrectionPending
			}
			if err := json.Unmarshal([]byte(mutation.ResponseJSON), &result); err != nil {
				return err
			}
			replayed = true
			return nil
		}
		var asset entity.PortfolioAsset
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, assetID).First(&asset).Error; err != nil {
			return portfolioCorrectionMapDBError(err)
		}
		if err := validatePortfolioCorrectionVersion(input.ExpectedAssetVersion, asset.Version); err != nil {
			return err
		}
		preview, err := r.previewCorrection(tx, ownerID, asset, input)
		if err != nil {
			return err
		}
		var source entity.PortfolioTrade
		if err := tx.Where("owner_id = ? AND asset_id = ? AND id = ?", ownerID, assetID, input.SourceTradeID).First(&source).Error; err != nil {
			return portfolioCorrectionMapDBError(err)
		}
		var count int64
		if err := tx.Model(&entity.PortfolioTradeRevision{}).Where("owner_id = ? AND source_trade_id = ?", ownerID, input.SourceTradeID).Count(&count).Error; err != nil {
			return err
		}
		revision := entity.PortfolioTradeRevision{ID: uuid.NewString(), OwnerID: ownerID, AssetID: assetID, SourceTradeID: input.SourceTradeID, Revision: count + 1, Operation: input.Operation, Reason: strings.TrimSpace(input.Reason), ActorID: ownerID, CreatedAt: time.Now().UTC()}
		if input.Replacement != nil {
			revision.Side = input.Replacement.Side
			revision.QuantityScaled = input.Replacement.QuantityScaled
			revision.UnitPrice = input.Replacement.UnitPrice
			revision.Fee = input.Replacement.Fee
			revision.OccurredAt = input.Replacement.OccurredAt.UTC()
			revision.Note = input.Replacement.Note
		}
		if err := tx.Create(&revision).Error; err != nil {
			return err
		}
		if err := r.applyTradeSettlementCorrection(tx, ownerID, source, input); err != nil {
			return err
		}
		asset.Version++
		if err := tx.Model(&asset).Update("version", asset.Version).Error; err != nil {
			return err
		}
		preview.RevisionID, preview.AssetVersion = revision.ID, asset.Version
		result = *preview
		return completePortfolioMutation(tx, mutation.ID, result)
	})
	if err != nil {
		return nil, false, err
	}
	return &result, replayed, nil
}

// applyTradeSettlementCorrection keeps the optional cash rows in lockstep
// with an immutable trade revision. Historical portfolio-only trades have no
// link and are deliberately left untouched.
func (r *PortfolioPostgresRepository) applyTradeSettlementCorrection(tx *gorm.DB, ownerID string, source entity.PortfolioTrade, input portfoliorepo.PortfolioTradeCorrectionInput) error {
	var link entity.PortfolioTradeCashLink
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND trade_id = ?", ownerID, source.ID).First(&link).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	var principal entity.Transaction
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_id = ? AND id = ?", ownerID, link.PrincipalTransactionID).First(&principal).Error; err != nil {
		return err
	}
	if input.Operation == entity.PortfolioTradeRevisionVoid {
		if err := tx.Model(&entity.PortfolioTradeCashLink{}).Where("owner_id = ? AND trade_id = ?", ownerID, source.ID).Delete(&entity.PortfolioTradeCashLink{}).Error; err != nil {
			return err
		}
		if link.FeeTransactionID != nil {
			if err := tx.Where("owner_id = ? AND id = ?", ownerID, *link.FeeTransactionID).Delete(&entity.Transaction{}).Error; err != nil {
				return err
			}
		}
		return tx.Where("owner_id = ? AND id = ?", ownerID, link.PrincipalTransactionID).Delete(&entity.Transaction{}).Error
	}
	if input.Replacement == nil {
		return portfoliorepo.ErrPortfolioCorrectionInvalid
	}
	replacement := source
	replacement.Side = input.Replacement.Side
	replacement.QuantityScaled = input.Replacement.QuantityScaled
	replacement.UnitPrice = input.Replacement.UnitPrice
	replacement.Fee = input.Replacement.Fee
	replacement.OccurredAt = input.Replacement.OccurredAt
	principalAmount, feeAmount, err := entity.PortfolioTradeCashAmounts(replacement)
	if err != nil || principalAmount <= 0 {
		return portfoliorepo.ErrPortfolioSettlementInvalid
	}
	principalType := entity.TransactionTypeIncome
	if replacement.Side == entity.PortfolioTradeBuy {
		principalType = entity.TransactionTypeExpense
	}
	if err := validateSettlementCategory(tx, ownerID, link.WalletID, link.PrincipalCategoryID, principalType); err != nil {
		return err
	}
	if err := tx.Model(&entity.Transaction{}).Where("owner_id = ? AND id = ?", ownerID, principal.ID).Updates(map[string]any{
		"type": principalType, "amount": principalAmount, "occurred_at": replacement.OccurredAt.UTC(), "version": gorm.Expr("version + 1"),
	}).Error; err != nil {
		return err
	}
	if feeAmount == 0 {
		if link.FeeTransactionID == nil {
			return tx.Model(&entity.PortfolioTradeCashLink{}).Where("owner_id = ? AND trade_id = ?", ownerID, source.ID).Updates(map[string]any{"fee_category_id": nil, "fee_transaction_id": nil, "fee_included_in_reports": false}).Error
		}
		feeID := *link.FeeTransactionID
		if err := tx.Model(&entity.PortfolioTradeCashLink{}).Where("owner_id = ? AND trade_id = ?", ownerID, source.ID).Updates(map[string]any{"fee_category_id": nil, "fee_transaction_id": nil, "fee_included_in_reports": false}).Error; err != nil {
			return err
		}
		return tx.Where("owner_id = ? AND id = ?", ownerID, feeID).Delete(&entity.Transaction{}).Error
	}
	if link.FeeTransactionID == nil || link.FeeCategoryID == nil || strings.TrimSpace(*link.FeeCategoryID) == "" {
		return portfoliorepo.ErrPortfolioSettlementCategory
	}
	if err := validateSettlementCategory(tx, ownerID, link.WalletID, strings.TrimSpace(*link.FeeCategoryID), entity.TransactionTypeExpense); err != nil {
		return err
	}
	return tx.Model(&entity.Transaction{}).Where("owner_id = ? AND id = ?", ownerID, *link.FeeTransactionID).Updates(map[string]any{
		"amount": feeAmount, "occurred_at": replacement.OccurredAt.UTC(), "version": gorm.Expr("version + 1"),
	}).Error
}

func (r *PortfolioPostgresRepository) previewCorrection(db *gorm.DB, ownerID string, asset entity.PortfolioAsset, input portfoliorepo.PortfolioTradeCorrectionInput) (*portfoliorepo.PortfolioTradeCorrectionResult, error) {
	if err := validatePortfolioCorrectionVersion(input.ExpectedAssetVersion, asset.Version); err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.SourceTradeID) == "" || strings.TrimSpace(input.Reason) == "" || (input.Operation != entity.PortfolioTradeRevisionReplace && input.Operation != entity.PortfolioTradeRevisionVoid) {
		return nil, portfoliorepo.ErrPortfolioCorrectionInvalid
	}
	var trades []entity.PortfolioTrade
	if err := db.Where("owner_id = ? AND asset_id = ?", ownerID, asset.ID).Order("occurred_at ASC, created_at ASC, id ASC").Find(&trades).Error; err != nil {
		return nil, err
	}
	var revisions []entity.PortfolioTradeRevision
	if err := db.Where("owner_id = ? AND asset_id = ?", ownerID, asset.ID).Order("source_trade_id ASC, revision ASC").Find(&revisions).Error; err != nil {
		return nil, err
	}
	effective, err := entity.ApplyPortfolioTradeRevisions(trades, revisions)
	if err != nil {
		return nil, err
	}
	before, err := entity.ComputePortfolioPosition(effective)
	if err != nil {
		return nil, err
	}
	var source entity.PortfolioTrade
	found := false
	for _, row := range trades {
		if row.ID == input.SourceTradeID {
			source, found = row, true
			break
		}
	}
	if !found {
		return nil, portfoliorepo.ErrPortfolioTradeNotFound
	}
	proposal := entity.PortfolioTradeRevision{SourceTradeID: input.SourceTradeID, Revision: nextPortfolioRevision(revisions, input.SourceTradeID), Operation: input.Operation, Reason: input.Reason}
	if input.Replacement != nil {
		proposal.Side, proposal.QuantityScaled, proposal.UnitPrice, proposal.Fee, proposal.OccurredAt, proposal.Note = input.Replacement.Side, input.Replacement.QuantityScaled, input.Replacement.UnitPrice, input.Replacement.Fee, input.Replacement.OccurredAt, input.Replacement.Note
	}
	afterTrades, err := entity.ApplyPortfolioTradeRevisions(trades, append(revisions, proposal))
	if err != nil {
		return nil, err
	}
	after, err := entity.ComputePortfolioPosition(afterTrades)
	if err != nil {
		return nil, err
	}
	affected := make([]string, 0)
	for _, row := range trades {
		if row.ID != source.ID && !row.OccurredAt.Before(source.OccurredAt) {
			affected = append(affected, row.ID)
		}
	}
	return &portfoliorepo.PortfolioTradeCorrectionResult{AssetVersion: asset.Version, Before: before, After: after, AffectedTradeIDs: affected}, nil
}

func validatePortfolioCorrectionVersion(expected, actual int64) error {
	if expected <= 0 {
		return portfoliorepo.ErrPortfolioCorrectionInvalid
	}
	if actual != expected {
		return portfoliorepo.ErrPortfolioAssetConflictVersion
	}
	return nil
}

func nextPortfolioRevision(revisions []entity.PortfolioTradeRevision, sourceID string) int64 {
	var max int64
	for _, row := range revisions {
		if row.SourceTradeID == sourceID && row.Revision > max {
			max = row.Revision
		}
	}
	return max + 1
}

func reservePortfolioMutation(tx *gorm.DB, owner, operation, key, requestHash string) (entity.TransactionMutation, bool, error) {
	mutation := entity.TransactionMutation{ID: uuid.NewString(), OwnerID: owner, Operation: operation, IdempotencyKey: key, RequestHash: requestHash, Status: "pending", ResponseJSON: "{}"}
	result := tx.Exec(`INSERT INTO transaction_mutations (id,owner_id,operation,idempotency_key,request_hash,status,response_json) VALUES (?,?,?,?,?,?,'{}'::jsonb) ON CONFLICT (owner_id,operation,idempotency_key) DO NOTHING`, mutation.ID, owner, mutation.Operation, key, requestHash, mutation.Status)
	if result.Error != nil {
		return entity.TransactionMutation{}, false, result.Error
	}
	if result.RowsAffected == 1 {
		return mutation, true, nil
	}
	var persisted entity.TransactionMutation
	if err := tx.Where("owner_id = ? AND operation = ? AND idempotency_key = ?", owner, mutation.Operation, key).First(&persisted).Error; err != nil {
		return entity.TransactionMutation{}, false, err
	}
	if persisted.RequestHash != requestHash {
		return entity.TransactionMutation{}, false, portfoliorepo.ErrPortfolioCorrectionConflict
	}
	return persisted, false, nil
}

// reservePortfolioCorrectionMutation preserves replay compatibility for
// receipts written before correction hashes were asset-scoped. A legacy body
// hash is accepted only when its persisted revision belongs to this asset;
// changed bodies and cross-asset keys remain conflicts.
func reservePortfolioCorrectionMutation(tx *gorm.DB, owner, assetID string, input portfoliorepo.PortfolioTradeCorrectionInput, key, requestHash string) (entity.TransactionMutation, bool, error) {
	mutation, created, err := reservePortfolioMutation(tx, owner, "portfolio.trade_correction", key, requestHash)
	if err == nil || !errors.Is(err, portfoliorepo.ErrPortfolioCorrectionConflict) {
		return mutation, created, err
	}
	var persisted entity.TransactionMutation
	if lookupErr := tx.Where("owner_id = ? AND operation = ? AND idempotency_key = ?", owner, "portfolio.trade_correction", key).First(&persisted).Error; lookupErr != nil {
		return entity.TransactionMutation{}, false, err
	}
	if persisted.Status != "completed" {
		return entity.TransactionMutation{}, false, err
	}
	var receipt portfoliorepo.PortfolioTradeCorrectionResult
	if unmarshalErr := json.Unmarshal([]byte(persisted.ResponseJSON), &receipt); unmarshalErr != nil || receipt.RevisionID == "" {
		return entity.TransactionMutation{}, false, err
	}
	var revision entity.PortfolioTradeRevision
	if lookupErr := tx.Where("id = ? AND owner_id = ? AND asset_id = ?", receipt.RevisionID, owner, assetID).First(&revision).Error; lookupErr != nil {
		return entity.TransactionMutation{}, false, err
	}
	legacyHash := portfoliorepo.PortfolioCorrectionHash(input)
	if input.Replacement != nil {
		legacyInput := input
		replacement := *input.Replacement
		replacement.OccurredAt = revision.OccurredAt
		legacyInput.Replacement = &replacement
		legacyHash = portfoliorepo.PortfolioCorrectionHash(legacyInput)
	}
	if persisted.RequestHash != legacyHash {
		return entity.TransactionMutation{}, false, err
	}
	return persisted, false, nil
}

func completePortfolioMutation(tx *gorm.DB, id string, value any) error {
	encoded, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return tx.Model(&entity.TransactionMutation{}).Where("id = ?", id).Updates(map[string]any{"status": "completed", "response_json": string(encoded)}).Error
}

func validPortfolioCorrectionKey(key string) bool {
	if strings.TrimSpace(key) == "" || len(key) > 128 {
		return false
	}
	for _, c := range key {
		if c < 32 || c > 126 {
			return false
		}
	}
	return true
}

func portfolioCorrectionMapDBError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return portfoliorepo.ErrPortfolioAssetNotFound
	}
	return err
}
