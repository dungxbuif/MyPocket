package repository

import (
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	portfoliorepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func loadTradeSettlement(db *gorm.DB, ownerID, tradeID string) (*entity.PortfolioTradeSettlement, error) {
	var link entity.PortfolioTradeCashLink
	err := db.Where("owner_id = ? AND trade_id = ?", ownerID, tradeID).First(&link).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &entity.PortfolioTradeSettlement{
		WalletID: link.WalletID, PrincipalTransactionID: link.PrincipalTransactionID,
		FeeTransactionID: link.FeeTransactionID, PrincipalCategoryID: link.PrincipalCategoryID,
		PrincipalIncludedInReports: link.PrincipalIncludedInReports, FeeCategoryID: link.FeeCategoryID,
		FeeIncludedInReports: link.FeeIncludedInReports,
	}, nil
}

func createTradeSettlement(tx *gorm.DB, ownerID string, trade entity.PortfolioTrade, input portfoliorepo.PortfolioTradeSettlementInput) (*entity.PortfolioTradeSettlement, error) {
	input.WalletID = strings.TrimSpace(input.WalletID)
	input.PrincipalCategoryID = strings.TrimSpace(input.PrincipalCategoryID)
	if input.WalletID == "" || input.PrincipalCategoryID == "" {
		return nil, portfoliorepo.ErrPortfolioSettlementInvalid
	}
	var wallet entity.Wallet
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND owner_id = ?", input.WalletID, ownerID).First(&wallet).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, portfoliorepo.ErrPortfolioSettlementWallet
		}
		return nil, err
	}
	if wallet.Type == entity.WalletTypeCredit || wallet.Currency != entity.WalletCurrencyVND {
		return nil, portfoliorepo.ErrPortfolioSettlementWallet
	}
	principal, fee, err := entity.PortfolioTradeCashAmounts(trade)
	if err != nil || principal <= 0 {
		return nil, portfoliorepo.ErrPortfolioSettlementInvalid
	}
	principalType := entity.TransactionTypeIncome
	if trade.Side == entity.PortfolioTradeBuy {
		principalType = entity.TransactionTypeExpense
	}
	if err := validateSettlementCategory(tx, ownerID, input.WalletID, input.PrincipalCategoryID, principalType); err != nil {
		return nil, err
	}
	if fee > 0 && (input.FeeCategoryID == nil || strings.TrimSpace(*input.FeeCategoryID) == "") {
		return nil, portfoliorepo.ErrPortfolioSettlementCategory
	}
	if input.FeeCategoryID != nil {
		feeCategory := strings.TrimSpace(*input.FeeCategoryID)
		if fee == 0 || feeCategory == "" {
			return nil, portfoliorepo.ErrPortfolioSettlementCategory
		}
		if err := validateSettlementCategory(tx, ownerID, input.WalletID, feeCategory, entity.TransactionTypeExpense); err != nil {
			return nil, err
		}
	}

	principalTransaction := entity.Transaction{
		ID: uuid.NewString(), OwnerID: ownerID, WalletID: input.WalletID,
		CategoryID: &input.PrincipalCategoryID, Type: principalType, Amount: principal,
		OccurredAt: trade.OccurredAt.UTC(), IncludedInReports: input.PrincipalIncludedInReports,
	}
	if err := (&TransactionPostgresRepository{db: tx}).Create(&principalTransaction); err != nil {
		return nil, err
	}
	var feeTransactionID *string
	if fee > 0 {
		feeCategory := strings.TrimSpace(*input.FeeCategoryID)
		feeTransaction := entity.Transaction{
			ID: uuid.NewString(), OwnerID: ownerID, WalletID: input.WalletID,
			CategoryID: &feeCategory, Type: entity.TransactionTypeExpense, Amount: fee,
			OccurredAt: trade.OccurredAt.UTC(), IncludedInReports: input.FeeIncludedInReports,
		}
		if err := (&TransactionPostgresRepository{db: tx}).Create(&feeTransaction); err != nil {
			return nil, err
		}
		feeTransactionID = &feeTransaction.ID
	}
	feeCategoryID := input.FeeCategoryID
	link := entity.PortfolioTradeCashLink{
		OwnerID: ownerID, TradeID: trade.ID, WalletID: input.WalletID,
		PrincipalTransactionID: principalTransaction.ID, FeeTransactionID: feeTransactionID,
		PrincipalCategoryID: input.PrincipalCategoryID, PrincipalIncludedInReports: input.PrincipalIncludedInReports,
		FeeCategoryID: feeCategoryID, FeeIncludedInReports: input.FeeIncludedInReports,
	}
	if err := tx.Create(&link).Error; err != nil {
		return nil, err
	}
	return &entity.PortfolioTradeSettlement{
		WalletID: input.WalletID, PrincipalTransactionID: principalTransaction.ID,
		FeeTransactionID: feeTransactionID, PrincipalCategoryID: input.PrincipalCategoryID,
		PrincipalIncludedInReports: input.PrincipalIncludedInReports, FeeCategoryID: feeCategoryID,
		FeeIncludedInReports: input.FeeIncludedInReports,
	}, nil
}

func validateSettlementCategory(tx *gorm.DB, ownerID, walletID, categoryID, kind string) error {
	var category entity.Category
	if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Where("id = ? AND (is_system = true OR owner_id = ?)", categoryID, ownerID).First(&category).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return portfoliorepo.ErrPortfolioSettlementCategory
		}
		return err
	}
	if !category.IsActive || category.Kind != kind {
		return portfoliorepo.ErrPortfolioSettlementCategory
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
			return portfoliorepo.ErrPortfolioSettlementCategory
		}
	}
	return nil
}
