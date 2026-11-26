package repository

import (
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	contract "github.com/mypocket/backend/internal/repository"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func TestPortfolioDeleteCannotCascadeConcurrentTrade(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err = db.Create(&entity.User{ID: owner, Email: owner + "@portfolio.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Where("id = ?", owner).Delete(&entity.User{}).Error; err != nil {
			t.Error(err)
		}
	})
	repo := NewPortfolioPostgresRepository(db)
	asset, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "LOCK", Name: "Concurrent synthetic asset"})
	if err != nil {
		t.Fatal(err)
	}
	tradeTx := db.Begin()
	if tradeTx.Error != nil {
		t.Fatal(tradeTx.Error)
	}
	defer tradeTx.Rollback()
	var tradePID int
	if err = tradeTx.Raw("SELECT pg_backend_pid()").Scan(&tradePID).Error; err != nil {
		t.Fatal(err)
	}
	var locked entity.PortfolioAsset
	if err = tradeTx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&locked, "id = ?", asset.ID).Error; err != nil {
		t.Fatal(err)
	}
	deleted := make(chan error, 1)
	go func() { deleted <- repo.DeleteAsset(owner, asset.ID) }()
	// Observe actual database blocking, not an assumed scheduler delay. Before
	// the fix DELETE blocks after its stale count; after the fix SELECT blocks
	// before counting. Both paths resume after this trade commits.
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int64
		err = db.Raw("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND ? = ANY(pg_blocking_pids(pid))", tradePID).Scan(&waiting).Error
		if err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("delete never reached the held asset lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
	trade, err := NewPortfolioPostgresRepository(tradeTx).CreateTrade(owner, asset.ID, contract.PortfolioTradeInput{Side: entity.PortfolioTradeBuy, QuantityScaled: entity.QuantityScale, UnitPrice: 100, OccurredAt: time.Now().UTC()})
	if err != nil {
		t.Fatal(err)
	}
	if err = tradeTx.Commit().Error; err != nil {
		t.Fatal(err)
	}
	select {
	case err = <-deleted:
		if !errors.Is(err, contract.ErrPortfolioAssetHasTrades) {
			t.Errorf("delete must retain a committed trade and return conflict, got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("delete did not finish after trade commit")
	}
	var assets, trades int64
	if err = db.Model(&entity.PortfolioAsset{}).Where("id = ?", asset.ID).Count(&assets).Error; err != nil {
		t.Fatal(err)
	}
	if err = db.Model(&entity.PortfolioTrade{}).Where("id = ?", trade.ID).Count(&trades).Error; err != nil {
		t.Fatal(err)
	}
	if assets != 1 || trades != 1 {
		t.Fatalf("concurrent delete lost committed history: assets=%d trades=%d", assets, trades)
	}
}

func TestPortfolioCreateAssetAndTradeAreDurablyIdempotent(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err := db.Create(&entity.User{ID: owner, Email: owner + "@portfolio.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Where("id = ?", owner).Delete(&entity.User{}).Error })
	repo := NewPortfolioPostgresRepository(db)
	idempotent := repo.(contract.PortfolioIdempotentRepository)
	assetInput := contract.PortfolioAssetInput{Symbol: "IDEM", Name: "Idempotent asset"}
	assetHash := contract.PortfolioMutationHash(assetInput)
	firstAsset, replayed, err := idempotent.CreateAssetIdempotent(owner, assetInput, "asset-key", assetHash)
	if err != nil || replayed {
		t.Fatalf("first asset replayed=%v err=%v", replayed, err)
	}
	secondAsset, replayed, err := idempotent.CreateAssetIdempotent(owner, assetInput, "asset-key", assetHash)
	if err != nil || !replayed || secondAsset.ID != firstAsset.ID {
		t.Fatalf("asset replay=%+v replayed=%v err=%v", secondAsset, replayed, err)
	}
	tradeInput := contract.PortfolioTradeInput{Side: entity.PortfolioTradeBuy, QuantityScaled: entity.QuantityScale, UnitPrice: 100, OccurredAt: time.Now().UTC().Truncate(time.Second)}
	tradeHash := contract.PortfolioMutationHash(struct {
		AssetID string
		Input   contract.PortfolioTradeInput
	}{firstAsset.ID, tradeInput})
	firstTrade, replayed, err := idempotent.CreateTradeIdempotent(owner, firstAsset.ID, tradeInput, "trade-key", tradeHash)
	if err != nil || replayed {
		t.Fatalf("first trade replayed=%v err=%v", replayed, err)
	}
	secondTrade, replayed, err := idempotent.CreateTradeIdempotent(owner, firstAsset.ID, tradeInput, "trade-key", tradeHash)
	if err != nil || !replayed || secondTrade.ID != firstTrade.ID {
		t.Fatalf("trade replay=%+v replayed=%v err=%v", secondTrade, replayed, err)
	}
}

func TestPortfolioUpdateAssetMetadataDoesNotRewriteTrades(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err = db.Create(&entity.User{ID: owner, Email: owner + "@portfolio.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Where("id = ?", owner).Delete(&entity.User{}).Error })
	repo := NewPortfolioPostgresRepository(db)
	asset, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "META", Name: "Before"})
	if err != nil {
		t.Fatal(err)
	}
	trade, err := repo.CreateTrade(owner, asset.ID, contract.PortfolioTradeInput{Side: entity.PortfolioTradeBuy, QuantityScaled: entity.QuantityScale, UnitPrice: 100, OccurredAt: time.Now().UTC()})
	if err != nil {
		t.Fatal(err)
	}
	name := "After"
	updated, err := repo.UpdateAsset(owner, asset.ID, contract.PortfolioAssetUpdate{Name: &name})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Symbol != "META" || updated.Name != "After" {
		t.Fatalf("updated asset=%q/%q, want META/After", updated.Symbol, updated.Name)
	}
	var persisted entity.PortfolioTrade
	if err = db.First(&persisted, "id = ?", trade.ID).Error; err != nil {
		t.Fatal(err)
	}
	if persisted.AssetID != asset.ID || persisted.UnitPrice != 100 {
		t.Fatalf("metadata update changed immutable trade: %+v", persisted)
	}
}

func TestPortfolioUpdateAssetRejectsDuplicateSymbolAndForeignOwner(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	foreign := uuid.NewString()
	for _, id := range []string{owner, foreign} {
		if err = db.Create(&entity.User{ID: id, Email: id + "@portfolio.test", GoogleSubject: id, Timezone: "UTC"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = db.Where("id IN ?", []string{owner, foreign}).Delete(&entity.User{}).Error })
	repo := NewPortfolioPostgresRepository(db)
	first, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "ONE", Name: "One"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "TWO", Name: "Two"})
	if err != nil {
		t.Fatal(err)
	}
	symbol := "ONE"
	if _, err = repo.UpdateAsset(owner, second.ID, contract.PortfolioAssetUpdate{Symbol: &symbol}); !errors.Is(err, contract.ErrPortfolioAssetConflict) {
		t.Fatalf("duplicate symbol error=%v, want conflict", err)
	}
	name := "No cross-owner write"
	if _, err = repo.UpdateAsset(foreign, first.ID, contract.PortfolioAssetUpdate{Name: &name}); !errors.Is(err, contract.ErrPortfolioAssetNotFound) {
		t.Fatalf("foreign owner error=%v, want not found", err)
	}
}

func TestPortfolioCorrectionVersionGuard(t *testing.T) {
	tests := []struct {
		name     string
		expected int64
		actual   int64
		wantErr  error
	}{
		{name: "missing version", expected: 0, actual: 1, wantErr: contract.ErrPortfolioCorrectionInvalid},
		{name: "stale version", expected: 1, actual: 2, wantErr: contract.ErrPortfolioAssetConflictVersion},
		{name: "current version", expected: 2, actual: 2, wantErr: nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := validatePortfolioCorrectionVersion(tt.expected, tt.actual); !errors.Is(err, tt.wantErr) {
				t.Fatalf("validatePortfolioCorrectionVersion(%d, %d)=%v, want %v", tt.expected, tt.actual, err, tt.wantErr)
			}
		})
	}
}

func TestPortfolioCorrectionProjectsIntoTradeHistoryAndSummary(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err = db.Create(&entity.User{ID: owner, Email: owner + "@portfolio-read-model.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Where("id = ?", owner).Delete(&entity.User{}).Error })

	repo := NewPortfolioPostgresRepository(db)
	asset, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "READMODEL", Name: "Correction projection"})
	if err != nil {
		t.Fatal(err)
	}
	trade, err := repo.CreateTrade(owner, asset.ID, contract.PortfolioTradeInput{
		Side: entity.PortfolioTradeBuy, QuantityScaled: 5 * entity.QuantityScale,
		UnitPrice: 0, Fee: 17_110_000, OccurredAt: time.Date(2026, 4, 7, 5, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	replacement := contract.PortfolioTradeCorrectionInput{
		SourceTradeID: trade.ID, ExpectedAssetVersion: asset.Version,
		Operation: entity.PortfolioTradeRevisionReplace, Reason: "correct unit price",
		Replacement: &contract.PortfolioTradeInput{
			Side: entity.PortfolioTradeBuy, QuantityScaled: 5 * entity.QuantityScale,
			UnitPrice: 17_110_000, Fee: 0, OccurredAt: trade.OccurredAt,
		},
	}
	if _, replayed, err := repo.CorrectTrade(owner, asset.ID, replacement, "read-model-replace", contract.PortfolioCorrectionRequestHash(asset.ID, replacement)); err != nil || replayed {
		t.Fatalf("replace replayed=%v err=%v", replayed, err)
	}

	trades, err := repo.ListTrades(owner, asset.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trades) != 1 || trades[0].ID != trade.ID || trades[0].Quantity != "5" || trades[0].UnitPrice != 17_110_000 || trades[0].Fee != 0 {
		t.Fatalf("projected trades=%+v, want source ID with quantity 5, unit price 17110000 and fee 0", trades)
	}
	summary, err := repo.Summary(owner)
	if err != nil {
		t.Fatal(err)
	}
	if len(summary.Positions) != 1 || summary.Positions[0].CostBasis != 85_550_000 || summary.TotalCostBasis != 85_550_000 {
		t.Fatalf("projected summary=%+v, want cost basis 85550000", summary)
	}

	var current entity.PortfolioAsset
	if err := db.First(&current, "id = ?", asset.ID).Error; err != nil {
		t.Fatal(err)
	}
	void := contract.PortfolioTradeCorrectionInput{
		SourceTradeID: trade.ID, ExpectedAssetVersion: current.Version,
		Operation: entity.PortfolioTradeRevisionVoid, Reason: "void corrected trade",
	}
	if _, replayed, err := repo.CorrectTrade(owner, asset.ID, void, "read-model-void", contract.PortfolioCorrectionRequestHash(asset.ID, void)); err != nil || replayed {
		t.Fatalf("void replayed=%v err=%v", replayed, err)
	}
	trades, err = repo.ListTrades(owner, asset.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trades) != 0 {
		t.Fatalf("voided trade still projected: %+v", trades)
	}
	summary, err = repo.Summary(owner)
	if err != nil {
		t.Fatal(err)
	}
	if len(summary.Positions) != 1 || summary.Positions[0].QuantityScaled != 0 || summary.TotalCostBasis != 0 {
		t.Fatalf("voided summary=%+v, want zero position and cost basis", summary)
	}
	if _, err := repo.CreateTrade(owner, asset.ID, contract.PortfolioTradeInput{
		Side: entity.PortfolioTradeSell, QuantityScaled: entity.QuantityScale,
		UnitPrice: 20_000_000, OccurredAt: time.Date(2026, 4, 8, 5, 0, 0, 0, time.UTC),
	}); !errors.Is(err, contract.ErrPortfolioInsufficientQuantity) {
		t.Fatalf("sell after effective void error=%v, want insufficient quantity", err)
	}
}

func TestPortfolioSummaryProjectsRevisionsPerAsset(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err = db.Create(&entity.User{ID: owner, Email: owner + "@portfolio-multi-asset.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Where("id = ?", owner).Delete(&entity.User{}).Error })

	repo := NewPortfolioPostgresRepository(db)
	for _, symbol := range []string{"MULTI-A", "MULTI-B"} {
		asset, createErr := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: symbol, Name: symbol})
		if createErr != nil {
			t.Fatal(createErr)
		}
		if _, createErr = repo.CreateTrade(owner, asset.ID, contract.PortfolioTradeInput{
			Side: entity.PortfolioTradeBuy, QuantityScaled: 50_000_000_000 * entity.QuantityScale,
			UnitPrice: 1, OccurredAt: time.Date(2026, 4, 7, 5, 0, 0, 0, time.UTC),
		}); createErr != nil {
			t.Fatal(createErr)
		}
	}

	summary, err := repo.Summary(owner)
	if err != nil {
		t.Fatal(err)
	}
	if len(summary.Positions) != 2 || summary.TotalCostBasis != 100_000_000_000 {
		t.Fatalf("summary=%+v, want two independent positions and total cost basis 100000000000", summary)
	}
}

func TestPortfolioTradeSettlementIsAtomicAndIdempotent(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err := db.Create(&entity.User{ID: owner, Email: owner + "@settlement.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Where("id = ?", owner).Delete(&entity.User{}).Error })
	wallet := entity.Wallet{ID: uuid.NewString(), OwnerID: owner, Name: "Cash", Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND}
	principalCategory := entity.Category{ID: uuid.NewString(), OwnerID: &owner, Kind: entity.TransactionTypeExpense, Name: "Đầu tư", IconKey: "tag", IsActive: true}
	feeCategory := entity.Category{ID: uuid.NewString(), OwnerID: &owner, Kind: entity.TransactionTypeExpense, Name: "Phí đầu tư", IconKey: "tag", IsActive: true}
	for _, row := range []any{&wallet, &principalCategory, &feeCategory} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	repo := NewPortfolioPostgresRepository(db)
	asset, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "SETTLE", Name: "Settlement asset"})
	if err != nil {
		t.Fatal(err)
	}
	feeCategoryID := feeCategory.ID
	input := contract.PortfolioTradeInput{
		Side: entity.PortfolioTradeBuy, QuantityScaled: entity.QuantityScale, UnitPrice: 1_000, Fee: 25,
		OccurredAt: time.Date(2026, 11, 17, 8, 0, 0, 0, time.UTC),
		Settlement: &contract.PortfolioTradeSettlementInput{WalletID: wallet.ID, PrincipalCategoryID: principalCategory.ID, FeeCategoryID: &feeCategoryID},
	}
	idempotent := repo.(contract.PortfolioIdempotentRepository)
	hash := contract.PortfolioMutationHash(struct {
		AssetID string
		Input   contract.PortfolioTradeInput
	}{asset.ID, input})
	first, replayed, err := idempotent.CreateTradeIdempotent(owner, asset.ID, input, "settlement-key", hash)
	if err != nil || replayed {
		t.Fatalf("first create replayed=%v err=%v", replayed, err)
	}
	if first.Settlement == nil || first.Settlement.FeeTransactionID == nil {
		t.Fatalf("settlement projection missing: %+v", first.Settlement)
	}
	var transactions []entity.Transaction
	if err := db.Where("owner_id = ? AND wallet_id = ?", owner, wallet.ID).Order("amount DESC").Find(&transactions).Error; err != nil {
		t.Fatal(err)
	}
	if len(transactions) != 2 || transactions[0].Amount != 1_000 || transactions[1].Amount != 25 {
		t.Fatalf("settlement transactions=%+v, want principal 1000 and fee 25", transactions)
	}
	second, replayed, err := idempotent.CreateTradeIdempotent(owner, asset.ID, input, "settlement-key", hash)
	if err != nil || !replayed || second.ID != first.ID {
		t.Fatalf("replay trade=%+v replayed=%v err=%v", second, replayed, err)
	}
	var tradeCount, linkCount, transactionCount int64
	if err := db.Model(&entity.PortfolioTrade{}).Where("owner_id = ? AND asset_id = ?", owner, asset.ID).Count(&tradeCount).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&entity.PortfolioTradeCashLink{}).Where("owner_id = ? AND trade_id = ?", owner, first.ID).Count(&linkCount).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&entity.Transaction{}).Where("owner_id = ? AND wallet_id = ?", owner, wallet.ID).Count(&transactionCount).Error; err != nil {
		t.Fatal(err)
	}
	if tradeCount != 1 || linkCount != 1 || transactionCount != 2 {
		t.Fatalf("replay duplicated rows: trades=%d links=%d transactions=%d", tradeCount, linkCount, transactionCount)
	}
}

func TestPortfolioTradeSettlementFollowsCorrectionAndVoid(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner := uuid.NewString()
	if err := db.Create(&entity.User{ID: owner, Email: owner + "@correction.test", GoogleSubject: owner, Timezone: "UTC"}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Where("id = ?", owner).Delete(&entity.User{}).Error })
	wallet := entity.Wallet{ID: uuid.NewString(), OwnerID: owner, Name: "Cash", Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND}
	principalCategory := entity.Category{ID: uuid.NewString(), OwnerID: &owner, Kind: entity.TransactionTypeExpense, Name: "Đầu tư", IconKey: "tag", IsActive: true}
	feeCategory := entity.Category{ID: uuid.NewString(), OwnerID: &owner, Kind: entity.TransactionTypeExpense, Name: "Phí đầu tư", IconKey: "tag", IsActive: true}
	for _, row := range []any{&wallet, &principalCategory, &feeCategory} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	repo := NewPortfolioPostgresRepository(db)
	asset, err := repo.CreateAsset(owner, contract.PortfolioAssetInput{Symbol: "CORR", Name: "Correction asset"})
	if err != nil {
		t.Fatal(err)
	}
	feeCategoryID := feeCategory.ID
	trade, err := repo.CreateTrade(owner, asset.ID, contract.PortfolioTradeInput{
		Side: entity.PortfolioTradeBuy, QuantityScaled: entity.QuantityScale, UnitPrice: 1_000, Fee: 25,
		OccurredAt: time.Date(2026, 11, 17, 8, 0, 0, 0, time.UTC),
		Settlement: &contract.PortfolioTradeSettlementInput{WalletID: wallet.ID, PrincipalCategoryID: principalCategory.ID, FeeCategoryID: &feeCategoryID},
	})
	if err != nil {
		t.Fatal(err)
	}
	replacement := contract.PortfolioTradeCorrectionInput{SourceTradeID: trade.ID, ExpectedAssetVersion: asset.Version, Operation: entity.PortfolioTradeRevisionReplace, Reason: "reconcile", Replacement: &contract.PortfolioTradeInput{
		Side: entity.PortfolioTradeBuy, QuantityScaled: 2 * entity.QuantityScale, UnitPrice: 1_200, Fee: 40, OccurredAt: time.Date(2026, 11, 18, 8, 0, 0, 0, time.UTC),
	}}
	result, replayed, err := repo.CorrectTrade(owner, asset.ID, replacement, "correction-key", contract.PortfolioCorrectionRequestHash(asset.ID, replacement))
	if err != nil || replayed || result == nil {
		t.Fatalf("correction replayed=%v result=%+v err=%v", replayed, result, err)
	}
	var rows []entity.Transaction
	if err := db.Where("owner_id = ? AND wallet_id = ?", owner, wallet.ID).Order("amount ASC").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].Amount != 40 || rows[1].Amount != 2_400 {
		t.Fatalf("corrected settlement rows=%+v, want fee 40 and principal 2400", rows)
	}
	var current entity.PortfolioAsset
	if err := db.First(&current, "id = ?", asset.ID).Error; err != nil {
		t.Fatal(err)
	}
	voidInput := contract.PortfolioTradeCorrectionInput{SourceTradeID: trade.ID, ExpectedAssetVersion: current.Version, Operation: entity.PortfolioTradeRevisionVoid, Reason: "void"}
	if _, replayed, err := repo.CorrectTrade(owner, asset.ID, voidInput, "void-key", contract.PortfolioCorrectionRequestHash(asset.ID, voidInput)); err != nil || replayed {
		t.Fatalf("void replayed=%v err=%v", replayed, err)
	}
	var remainingTransactions, remainingLinks int64
	if err := db.Model(&entity.Transaction{}).Where("owner_id = ? AND wallet_id = ?", owner, wallet.ID).Count(&remainingTransactions).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&entity.PortfolioTradeCashLink{}).Where("owner_id = ? AND trade_id = ?", owner, trade.ID).Count(&remainingLinks).Error; err != nil {
		t.Fatal(err)
	}
	if remainingTransactions != 0 || remainingLinks != 0 {
		t.Fatalf("void left settlement rows: transactions=%d links=%d", remainingTransactions, remainingLinks)
	}
}
