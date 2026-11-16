package repository

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

var (
	ErrPortfolioAssetNotFound        = errors.New("portfolio asset not found")
	ErrPortfolioAssetConflict        = errors.New("portfolio asset already exists")
	ErrPortfolioAssetHasTrades       = errors.New("portfolio asset has trades")
	ErrPortfolioAssetInvalid         = errors.New("portfolio asset is invalid")
	ErrPortfolioAssetUnitInvalid     = entity.ErrPortfolioAssetUnitInvalid
	ErrPortfolioAssetUnitConflict    = errors.New("portfolio asset unit cannot change after trades")
	ErrPortfolioAssetAutomaticPrice  = errors.New("automatic portfolio price cannot be changed manually")
	ErrPortfolioTradeNotFound        = errors.New("portfolio trade not found")
	ErrPortfolioTradeInvalid         = errors.New("portfolio trade is invalid")
	ErrPortfolioInsufficientQuantity = errors.New("portfolio position is insufficient for sell")
	ErrPortfolioAssetConflictVersion = errors.New("portfolio asset version is stale")
	ErrPortfolioCorrectionConflict   = errors.New("portfolio correction conflicts with existing request")
	ErrPortfolioCorrectionPending    = errors.New("portfolio correction is still pending")
	ErrPortfolioCorrectionInvalid    = errors.New("portfolio correction is invalid")
	ErrPortfolioSettlementInvalid    = errors.New("portfolio settlement is invalid")
	ErrPortfolioSettlementWallet     = errors.New("portfolio settlement wallet is invalid")
	ErrPortfolioSettlementCategory   = errors.New("portfolio settlement category is invalid")
)

type PortfolioAssetInput struct {
	Symbol          string
	Name            string
	UnitLabel       *string
	MarketProductID *string
	PriceMode       string
}

// PortfolioAssetUpdate changes descriptive metadata only. Trades remain
// append-only and are never rewritten when an asset is renamed.
type PortfolioAssetUpdate struct {
	Symbol *string
	Name   *string
}

type PortfolioPriceUpdate struct {
	LatestPrice   *int64
	LatestPriceAt *time.Time
}

type PortfolioAssetUnitInput struct {
	ExpectedVersion int64
	UnitLabel       string
}

type PortfolioPriceSourceInput struct {
	ExpectedVersion int64
	PriceMode       string
	MarketProductID *string
}

type PortfolioTradeInput struct {
	Side           string
	QuantityScaled int64
	UnitPrice      int64
	Fee            int64
	OccurredAt     time.Time
	Note           *string
	Settlement     *PortfolioTradeSettlementInput
}

// PortfolioTradeSettlementInput opts a new trade into atomic wallet cash
// entries. It is intentionally absent from legacy requests so old trades and
// portfolio-only callers retain their existing behavior.
type PortfolioTradeSettlementInput struct {
	WalletID                   string
	PrincipalCategoryID        string
	PrincipalIncludedInReports bool
	FeeCategoryID              *string
	FeeIncludedInReports       bool
}

type PortfolioTradeCorrectionInput struct {
	SourceTradeID        string
	ExpectedAssetVersion int64
	Operation            string
	Reason               string
	Replacement          *PortfolioTradeInput
}

type PortfolioTradeCorrectionResult struct {
	RevisionID       string                   `json:"revision_id"`
	AssetVersion     int64                    `json:"asset_version"`
	Before           entity.PortfolioPosition `json:"before"`
	After            entity.PortfolioPosition `json:"after"`
	AffectedTradeIDs []string                 `json:"affected_trade_ids"`
}

func PortfolioCorrectionHash(input PortfolioTradeCorrectionInput) string {
	data, _ := json.Marshal(input)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// PortfolioCorrectionRequestHash binds an idempotency receipt to the asset
// being corrected as well as to the correction body. A client may reuse a
// transport-level key for different assets, but that must never replay a
// receipt from another ledger.
func PortfolioCorrectionRequestHash(assetID string, input PortfolioTradeCorrectionInput) string {
	data, _ := json.Marshal(struct {
		AssetID string                        `json:"asset_id"`
		Input   PortfolioTradeCorrectionInput `json:"input"`
	}{AssetID: assetID, Input: input})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func PortfolioMutationHash(input any) string {
	data, _ := json.Marshal(input)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

type PortfolioIdempotentRepository interface {
	CreateAssetIdempotent(ownerID string, input PortfolioAssetInput, idempotencyKey, requestHash string) (*entity.PortfolioAsset, bool, error)
	CreateTradeIdempotent(ownerID, assetID string, input PortfolioTradeInput, idempotencyKey, requestHash string) (*entity.PortfolioTrade, bool, error)
}

type PortfolioRepository interface {
	ListAssets(ownerID string) ([]entity.PortfolioAsset, error)
	CreateAsset(ownerID string, input PortfolioAssetInput) (*entity.PortfolioAsset, error)
	UpdateAsset(ownerID, assetID string, update PortfolioAssetUpdate) (*entity.PortfolioAsset, error)
	DeleteAsset(ownerID, assetID string) error
	ConfirmAssetUnit(ownerID, assetID string, expectedVersion int64, unitLabel string) (*entity.PortfolioAsset, error)
	UpdateAssetPriceSource(ownerID, assetID string, input PortfolioPriceSourceInput) (*entity.PortfolioAsset, error)
	UpdateAssetPrice(ownerID, assetID string, update PortfolioPriceUpdate) (*entity.PortfolioAsset, error)
	ListTrades(ownerID, assetID string) ([]entity.PortfolioTrade, error)
	CreateTrade(ownerID, assetID string, input PortfolioTradeInput) (*entity.PortfolioTrade, error)
	PreviewTradeCorrection(ownerID, assetID string, input PortfolioTradeCorrectionInput) (*PortfolioTradeCorrectionResult, error)
	CorrectTrade(ownerID, assetID string, input PortfolioTradeCorrectionInput, idempotencyKey, requestHash string) (*PortfolioTradeCorrectionResult, bool, error)
	Summary(ownerID string) (*entity.PortfolioSummary, error)
}
