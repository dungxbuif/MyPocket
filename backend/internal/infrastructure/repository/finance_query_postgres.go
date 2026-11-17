package repository

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	contract "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
)

var (
	ErrFinanceUnsupported = errors.New("finance query is unsupported")
	ErrFinanceScope       = errors.New("finance query scope is invalid")
	ErrFinanceCursor      = errors.New("finance cursor is invalid")
)

type financeCursor struct {
	Version    int       `json:"v"`
	OccurredAt time.Time `json:"occurred_at"`
	ID         string    `json:"id"`
	ScopeHash  string    `json:"scope_hash"`
}

type categoryCursor struct {
	Version   int    `json:"v"`
	ID        string `json:"id"`
	ScopeHash string `json:"scope_hash"`
}

func encodeFinanceCursor(occurredAt time.Time, id, scopeHash string) (string, error) {
	if id == "" || scopeHash == "" {
		return "", ErrFinanceCursor
	}
	payload, err := json.Marshal(financeCursor{Version: 1, OccurredAt: occurredAt.UTC(), ID: id, ScopeHash: scopeHash})
	if err != nil {
		return "", ErrFinanceCursor
	}
	return base64.RawURLEncoding.EncodeToString(payload), nil
}

func decodeFinanceCursor(value, expectedScope string) (financeCursor, error) {
	if value == "" || len(value) > 2048 || expectedScope == "" {
		return financeCursor{}, ErrFinanceCursor
	}
	payload, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return financeCursor{}, ErrFinanceCursor
	}
	var cursor financeCursor
	if err := json.Unmarshal(payload, &cursor); err != nil || cursor.Version != 1 || cursor.ID == "" || cursor.ScopeHash != expectedScope || cursor.OccurredAt.IsZero() {
		return financeCursor{}, ErrFinanceCursor
	}
	return cursor, nil
}

func encodeCategoryCursor(id, scopeHash string) (string, error) {
	if id == "" || scopeHash == "" {
		return "", ErrFinanceCursor
	}
	payload, err := json.Marshal(categoryCursor{Version: 1, ID: id, ScopeHash: scopeHash})
	if err != nil {
		return "", ErrFinanceCursor
	}
	return base64.RawURLEncoding.EncodeToString(payload), nil
}

func decodeCategoryCursor(value, expectedScope string) (categoryCursor, error) {
	if value == "" || len(value) > 2048 || expectedScope == "" {
		return categoryCursor{}, ErrFinanceCursor
	}
	payload, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return categoryCursor{}, ErrFinanceCursor
	}
	var cursor categoryCursor
	if err := json.Unmarshal(payload, &cursor); err != nil || cursor.Version != 1 || cursor.ID == "" || cursor.ScopeHash != expectedScope {
		return categoryCursor{}, ErrFinanceCursor
	}
	return cursor, nil
}

func financeScopeHash(kind string, filter entity.NormalizedFinanceFilter) string {
	payload, _ := json.Marshal(struct {
		Kind   string                         `json:"kind"`
		Filter entity.NormalizedFinanceFilter `json:"filter"`
	}{Kind: kind, Filter: filter})
	digest := sha256.Sum256(payload)
	return fmt.Sprintf("%x", digest[:])
}

type FinanceQueryPostgresRepository struct{ db *gorm.DB }

func NewFinanceQueryPostgresRepository(db *gorm.DB) contract.FinanceReader {
	return &FinanceQueryPostgresRepository{db: db}
}

func (r *FinanceQueryPostgresRepository) ReadBundle(ctx context.Context, ownerID string, queries []entity.NormalizedQuery) (entity.FactBundle, error) {
	if r == nil || r.db == nil || strings.TrimSpace(ownerID) == "" || len(queries) == 0 {
		return entity.FactBundle{}, contract.ErrNotFound
	}
	bundle := entity.FactBundle{ID: uuid.NewString(), AsOf: time.Now().UTC(), Results: make([]entity.FinanceResult, 0, len(queries))}
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL statement_timeout = '2000ms'").Error; err != nil {
			return err
		}
		var user entity.User
		if err := tx.Where("id = ?", ownerID).First(&user).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return contract.ErrNotFound
			}
			return err
		}
		if strings.TrimSpace(user.Timezone) == "" || user.Timezone == "Local" {
			return ErrFinanceScope
		}
		location, err := time.LoadLocation(user.Timezone)
		if err != nil {
			return ErrFinanceScope
		}
		for _, query := range queries {
			result, err := r.readQuery(ctx, tx, ownerID, location, bundle.AsOf, query)
			if err != nil {
				return err
			}
			bundle.Results = append(bundle.Results, result)
		}
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return entity.FactBundle{}, err
	}
	return bundle, nil
}

type financeSummaryView struct {
	Income     int64                    `json:"income"`
	Expense    int64                    `json:"expense"`
	Net        int64                    `json:"net"`
	Count      int64                    `json:"count"`
	Categories []financeSummaryCategory `json:"categories"`
}

type financeSummaryCategory struct {
	CategoryID *string `json:"category_id,omitempty"`
	Name       string  `json:"name"`
	Amount     int64   `json:"amount"`
	Count      int64   `json:"count"`
	Bucket     string  `json:"bucket"`
}

type financeSummaryCategoryRow struct {
	CategoryID *string `gorm:"column:category_id"`
	Name       string  `gorm:"column:name"`
	Amount     int64   `gorm:"column:amount"`
	Count      int64   `gorm:"column:count"`
}

func (r *FinanceQueryPostgresRepository) readQuery(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	result := entity.FinanceResult{QueryKey: query.Key, Status: "ok", Facts: []entity.Fact{}, WarningCodes: []string{}}
	if query.Kind == "compare_spending_periods" {
		return r.readCompare(ctx, tx, ownerID, location, asOf, query)
	}
	if query.Kind != "get_finance_summary" {
		if query.Kind == "search_transactions" {
			return r.readSearch(ctx, tx, ownerID, location, asOf, query)
		}
		switch query.Kind {
		case "get_transaction":
			return r.readTransaction(ctx, tx, ownerID, location, asOf, query)
		case "get_wallet_balances":
			return r.readWalletBalances(ctx, tx, ownerID, location, asOf, query)
		case "get_goal_progress":
			return r.readGoalProgress(ctx, tx, ownerID, location, asOf, query)
		case "get_budget_progress":
			return r.readBudgetProgress(ctx, tx, ownerID, location, asOf, query)
		case "get_jar_progress":
			return r.readJarProgress(ctx, tx, ownerID, location, asOf, query)
		case "list_categories":
			return r.readCategories(ctx, tx, ownerID, location, asOf, query, false)
		case "get_category":
			return r.readCategories(ctx, tx, ownerID, location, asOf, query, true)
		}
		return entity.FinanceResult{QueryKey: query.Key, Status: "unsupported", Facts: []entity.Fact{}, WarningCodes: []string{"tool_unsupported"}}, nil
	}
	filter := query.Filter
	// Summary is a report view by contract; excluded ledger rows remain
	// searchable but never affect income/expense totals.
	filter.ReportScope = entity.FinanceReportIncluded
	if filter.Dates.StartAt.IsZero() || filter.Dates.EndExclusive.IsZero() {
		return entity.FinanceResult{}, entity.ErrFinanceRangeInvalid
	}
	result.Source = entity.SourceScope{Ref: query.Key, Timezone: location.String(), StartAt: &filter.Dates.StartAt, EndExclusive: &filter.Dates.EndExclusive, Filter: filter.FinanceFilter, AsOf: asOf}
	queryDB, err := r.scopedTransactions(ctx, tx, ownerID, filter)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	var aggregate struct {
		Income  int64 `gorm:"column:income"`
		Expense int64 `gorm:"column:expense"`
		Count   int64 `gorm:"column:count"`
	}
	selectSQL := `COALESCE(SUM(CASE WHEN type = ? THEN amount ELSE 0 END), 0) AS income,
        COALESCE(SUM(CASE WHEN type = ? THEN amount ELSE 0 END), 0) AS expense,
        COUNT(*) AS count`
	if err := queryDB.Select(selectSQL, entity.TransactionTypeIncome, entity.TransactionTypeExpense).Scan(&aggregate).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	categories, err := r.summaryCategories(ctx, queryDB)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	view := financeSummaryView{Income: aggregate.Income, Expense: aggregate.Expense, Net: aggregate.Income - aggregate.Expense, Count: aggregate.Count, Categories: categories}
	encoded, err := json.Marshal(view)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	result.ViewKind = "finance_summary"
	result.View = encoded
	currency := entity.WalletCurrencyVND
	result.Facts = []entity.Fact{
		{ID: query.Key + ".income", Kind: "money", Integer: int64Ptr(view.Income), Currency: &currency, SourceRef: query.Key},
		{ID: query.Key + ".expense", Kind: "money", Integer: int64Ptr(view.Expense), Currency: &currency, SourceRef: query.Key},
		{ID: query.Key + ".net", Kind: "money", Integer: int64Ptr(view.Net), Currency: &currency, SourceRef: query.Key},
	}
	for _, category := range view.Categories {
		key := category.Name
		if category.CategoryID != nil {
			key = *category.CategoryID
		}
		result.Facts = append(result.Facts, entity.Fact{ID: query.Key + ".category." + key + ".expense", Kind: "money", Integer: int64Ptr(category.Amount), Currency: &currency, SourceRef: query.Key})
	}
	return result, nil
}

func (r *FinanceQueryPostgresRepository) summaryCategories(ctx context.Context, query *gorm.DB) ([]financeSummaryCategory, error) {
	rows := make([]financeSummaryCategoryRow, 0, 8)
	if err := query.Session(&gorm.Session{}).
		Joins("LEFT JOIN categories ON categories.id = transactions.category_id").
		Where("transactions.type = ?", entity.TransactionTypeExpense).
		Select("transactions.category_id, COALESCE(categories.name, ?) AS name, COALESCE(SUM(transactions.amount), 0) AS amount, COUNT(*) AS count", "Khoản chi chưa phân nhóm").
		Group("transactions.category_id, categories.name").
		Order("amount DESC, name ASC").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return buildSummaryCategories(rows), nil
}

func buildSummaryCategories(rows []financeSummaryCategoryRow) []financeSummaryCategory {
	if len(rows) == 0 {
		return []financeSummaryCategory{}
	}
	items := make([]financeSummaryCategory, 0, minInt(6, len(rows)))
	otherAmount, otherCount := int64(0), int64(0)
	for index, row := range rows {
		bucket := "root"
		if row.CategoryID == nil {
			bucket = "uncategorized"
		}
		if index < 5 || row.CategoryID == nil {
			items = append(items, financeSummaryCategory{CategoryID: row.CategoryID, Name: row.Name, Amount: row.Amount, Count: row.Count, Bucket: bucket})
			continue
		}
		otherAmount += row.Amount
		otherCount += row.Count
	}
	if otherCount > 0 {
		items = append(items, financeSummaryCategory{Name: "Khác", Amount: otherAmount, Count: otherCount, Bucket: "other"})
	}
	return items
}

type financeComparisonView struct {
	CurrentExpense   int64  `json:"current_expense"`
	PreviousExpense  int64  `json:"previous_expense"`
	Delta            int64  `json:"delta"`
	ChangeBPS        *int64 `json:"change_bps,omitempty"`
	PreviousBaseline string `json:"previous_baseline"`
}

func (r *FinanceQueryPostgresRepository) readCompare(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	if query.CompareRange == nil {
		return entity.FinanceResult{}, entity.ErrFinanceRangeInvalid
	}
	current := query
	current.Kind = "get_finance_summary"
	current.Key = query.Key + ".current"
	previousFilter := query.Filter
	previousDates, err := entity.NormalizeDateRange(*query.CompareRange, location)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	previousFilter.Dates = previousDates
	previous := current
	previous.Key = query.Key + ".previous"
	previous.Filter = previousFilter
	currentResult, err := r.readQuery(ctx, tx, ownerID, location, asOf, current)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	previousResult, err := r.readQuery(ctx, tx, ownerID, location, asOf, previous)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	var currentView, previousView financeSummaryView
	if err := json.Unmarshal(currentResult.View, &currentView); err != nil {
		return entity.FinanceResult{}, err
	}
	if err := json.Unmarshal(previousResult.View, &previousView); err != nil {
		return entity.FinanceResult{}, err
	}
	change, err := entity.PercentBPS(currentView.Expense, previousView.Expense)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	view := financeComparisonView{CurrentExpense: currentView.Expense, PreviousExpense: previousView.Expense, Delta: currentView.Expense - previousView.Expense, ChangeBPS: change, PreviousBaseline: "expense"}
	encoded, err := json.Marshal(view)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	currency := entity.WalletCurrencyVND
	facts := []entity.Fact{
		{ID: query.Key + ".current_expense", Kind: "money", Integer: int64Ptr(view.CurrentExpense), Currency: &currency, SourceRef: query.Key},
		{ID: query.Key + ".previous_expense", Kind: "money", Integer: int64Ptr(view.PreviousExpense), Currency: &currency, SourceRef: query.Key},
		{ID: query.Key + ".delta", Kind: "money", Integer: int64Ptr(view.Delta), Currency: &currency, SourceRef: query.Key},
	}
	if view.ChangeBPS != nil {
		facts = append(facts, entity.Fact{ID: query.Key + ".change_bps", Kind: "basis_points", Integer: view.ChangeBPS, SourceRef: query.Key})
	}
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "spending_comparison", View: encoded, Facts: facts, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), StartAt: &query.Filter.Dates.StartAt, EndExclusive: &query.Filter.Dates.EndExclusive, Filter: query.Filter.FinanceFilter, AsOf: asOf}}, nil
}

type financeTransactionView struct {
	ID                  string    `json:"id"`
	WalletID            string    `json:"wallet_id"`
	CategoryID          *string   `json:"category_id,omitempty"`
	Type                string    `json:"type"`
	Amount              int64     `json:"amount"`
	AdjustmentDirection *string   `json:"adjustment_direction,omitempty"`
	OccurredAt          time.Time `json:"occurred_at"`
	Note                *string   `json:"note,omitempty"`
	JarID               *string   `json:"jar_id,omitempty"`
	JarName             string    `json:"jar_name,omitempty"`
	Version             int64     `json:"version"`
}

type financeSearchView struct {
	Items      []financeTransactionView `json:"items"`
	TotalCount int64                    `json:"total_count"`
	NextCursor string                   `json:"next_cursor,omitempty"`
}

type financeTransactionDetailView struct {
	ID                  string    `json:"id"`
	WalletID            string    `json:"wallet_id"`
	WalletName          string    `json:"wallet_name,omitempty"`
	CategoryID          *string   `json:"category_id,omitempty"`
	CategoryName        string    `json:"category_name,omitempty"`
	JarID               *string   `json:"jar_id,omitempty"`
	Type                string    `json:"type"`
	Amount              int64     `json:"amount"`
	AdjustmentDirection *string   `json:"adjustment_direction,omitempty"`
	OccurredAt          time.Time `json:"occurred_at"`
	Note                *string   `json:"note,omitempty"`
	IncludedInReports   bool      `json:"included_in_reports"`
	TransferID          *string   `json:"transfer_id,omitempty"`
	Version             int64     `json:"version"`
}

type financeCategoryView struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	ParentID  *string  `json:"parent_id,omitempty"`
	WalletIDs []string `json:"wallet_ids"`
	IconKey   string   `json:"icon_key"`
	IsActive  bool     `json:"is_active"`
	IsSystem  bool     `json:"is_system"`
	Editable  bool     `json:"editable"`
	Version   int64    `json:"version"`
}

type financeCategoryCatalogView struct {
	Items      []financeCategoryView `json:"items"`
	NextCursor string                `json:"next_cursor,omitempty"`
}

func categoryScopeHash(ownerID string, filter entity.CategoryCatalogFilter) string {
	payload, _ := json.Marshal(struct {
		OwnerID string                       `json:"owner_id"`
		Filter  entity.CategoryCatalogFilter `json:"filter"`
	}{OwnerID: ownerID, Filter: filter})
	digest := sha256.Sum256(payload)
	return fmt.Sprintf("%x", digest[:])
}

func (r *FinanceQueryPostgresRepository) readCategories(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery, detail bool) (entity.FinanceResult, error) {
	filter := entity.CategoryCatalogFilter{Limit: 50}
	if query.CategoryFilter != nil {
		filter = *query.CategoryFilter
	}
	filter.Kind = strings.TrimSpace(filter.Kind)
	if filter.Kind != "" && filter.Kind != "income" && filter.Kind != "expense" && filter.Kind != "debt" {
		return entity.FinanceResult{}, ErrFinanceScope
	}
	if len(filter.WalletIDs) > 20 {
		return entity.FinanceResult{}, ErrFinanceScope
	}
	for index, walletID := range filter.WalletIDs {
		filter.WalletIDs[index] = strings.TrimSpace(walletID)
		if _, err := uuid.Parse(filter.WalletIDs[index]); err != nil {
			return entity.FinanceResult{}, ErrFinanceScope
		}
	}
	if filter.Limit == 0 {
		filter.Limit = 50
	}
	if filter.Limit < 1 || filter.Limit > 100 {
		return entity.FinanceResult{}, ErrFinanceScope
	}
	base := tx.WithContext(ctx).Model(&entity.Category{}).Where("categories.owner_id = ? OR categories.owner_id IS NULL", ownerID)
	if filter.Kind != "" {
		base = base.Where("categories.kind = ?", filter.Kind)
	}
	if !filter.IncludeArchived {
		base = base.Where("categories.is_active = true")
	}
	if len(filter.WalletIDs) > 0 {
		var ownedWallets int64
		if err := tx.Model(&entity.Wallet{}).Where("owner_id = ? AND id IN ?", ownerID, filter.WalletIDs).Count(&ownedWallets).Error; err != nil {
			return entity.FinanceResult{}, err
		}
		if ownedWallets != int64(len(filter.WalletIDs)) {
			return entity.FinanceResult{}, ErrFinanceScope
		}
		base = base.Where("(NOT EXISTS (SELECT 1 FROM category_wallets cw_any WHERE cw_any.category_id = categories.id) OR EXISTS (SELECT 1 FROM category_wallets cw_match WHERE cw_match.category_id = categories.id AND cw_match.wallet_id IN ?))", filter.WalletIDs)
	}
	scopeHash := categoryScopeHash(ownerID, filter)
	if detail {
		if len(query.ObjectIDs) != 1 || !validUUID(query.ObjectIDs[0]) {
			return entity.FinanceResult{}, ErrFinanceScope
		}
		var category entity.Category
		if err := base.Where("categories.id = ?", query.ObjectIDs[0]).First(&category).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				encoded, marshalErr := json.Marshal(map[string]any{"found": false, "category_id": query.ObjectIDs[0]})
				if marshalErr != nil {
					return entity.FinanceResult{}, marshalErr
				}
				return entity.FinanceResult{QueryKey: query.Key, Status: "not_found", ViewKind: "category_detail", View: encoded, WarningCodes: []string{"category_not_found"}, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), AsOf: asOf}}, nil
			}
			return entity.FinanceResult{}, err
		}
		item, err := r.categoryView(ctx, tx, ownerID, category)
		if err != nil {
			return entity.FinanceResult{}, err
		}
		encoded, err := json.Marshal(item)
		if err != nil {
			return entity.FinanceResult{}, err
		}
		return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "category_detail", View: encoded, Facts: []entity.Fact{{ID: query.Key + ".version", Kind: "version", Integer: int64Ptr(category.Version), SourceRef: query.Key}}, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), AsOf: asOf}}, nil
	}
	if filter.Cursor != "" {
		cursor, err := decodeCategoryCursor(filter.Cursor, scopeHash)
		if err != nil {
			return entity.FinanceResult{}, err
		}
		base = base.Where("categories.id > ?", cursor.ID)
	}
	var total int64
	if err := base.Count(&total).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	var categories []entity.Category
	if err := base.Order("categories.id ASC").Limit(filter.Limit + 1).Find(&categories).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	view := financeCategoryCatalogView{Items: make([]financeCategoryView, 0, len(categories))}
	if len(categories) > filter.Limit {
		last := categories[filter.Limit-1]
		view.NextCursor, _ = encodeCategoryCursor(last.ID, scopeHash)
		categories = categories[:filter.Limit]
	}
	for _, category := range categories {
		item, err := r.categoryView(ctx, tx, ownerID, category)
		if err != nil {
			return entity.FinanceResult{}, err
		}
		view.Items = append(view.Items, item)
	}
	encoded, err := json.Marshal(view)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "category_catalog", View: encoded, Facts: []entity.Fact{{ID: query.Key + ".count", Kind: "count", Integer: int64Ptr(total), SourceRef: query.Key}}, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), AsOf: asOf}}, nil
}

func validUUID(value string) bool {
	_, err := uuid.Parse(strings.TrimSpace(value))
	return err == nil
}

func (r *FinanceQueryPostgresRepository) categoryView(ctx context.Context, tx *gorm.DB, ownerID string, category entity.Category) (financeCategoryView, error) {
	var links []entity.CategoryWallet
	if err := tx.WithContext(ctx).Where("category_id = ?", category.ID).Order("wallet_id ASC").Find(&links).Error; err != nil {
		return financeCategoryView{}, err
	}
	walletIDs := make([]string, 0, len(links))
	for _, link := range links {
		walletIDs = append(walletIDs, link.WalletID)
	}
	editable := !category.IsSystem && category.OwnerID != nil && *category.OwnerID == ownerID
	return financeCategoryView{ID: category.ID, Name: category.Name, Kind: category.Kind, ParentID: category.ParentID, WalletIDs: walletIDs, IconKey: category.IconKey, IsActive: category.IsActive, IsSystem: category.IsSystem, Editable: editable, Version: category.Version}, nil
}

func (r *FinanceQueryPostgresRepository) readTransaction(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	if len(query.ObjectIDs) != 1 || strings.TrimSpace(query.ObjectIDs[0]) == "" {
		return entity.FinanceResult{}, ErrFinanceScope
	}
	var row entity.Transaction
	if err := tx.WithContext(ctx).Where("id = ? AND owner_id = ?", query.ObjectIDs[0], ownerID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			encoded, marshalErr := json.Marshal(map[string]any{"found": false, "transaction_id": query.ObjectIDs[0]})
			if marshalErr != nil {
				return entity.FinanceResult{}, marshalErr
			}
			return entity.FinanceResult{QueryKey: query.Key, Status: "not_found", ViewKind: "transaction_detail", View: encoded, WarningCodes: []string{"transaction_not_found"}, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), AsOf: asOf}}, nil
		}
		return entity.FinanceResult{}, err
	}
	view := financeTransactionDetailView{ID: row.ID, WalletID: row.WalletID, CategoryID: row.CategoryID, JarID: row.JarID, Type: row.Type, Amount: row.Amount, AdjustmentDirection: row.AdjustmentDirection, OccurredAt: row.OccurredAt, Note: row.Note, IncludedInReports: row.IncludedInReports, TransferID: row.TransferID, Version: row.Version}
	var wallet entity.Wallet
	if err := tx.WithContext(ctx).Where("id = ? AND owner_id = ?", row.WalletID, ownerID).First(&wallet).Error; err == nil {
		view.WalletName = wallet.Name
	}
	if row.CategoryID != nil {
		var category entity.Category
		if err := tx.WithContext(ctx).Where("id = ? AND (owner_id = ? OR owner_id IS NULL)", *row.CategoryID, ownerID).First(&category).Error; err == nil {
			view.CategoryName = category.Name
		}
	}
	encoded, err := json.Marshal(view)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "transaction_detail", View: encoded, Facts: []entity.Fact{
		{ID: query.Key + ".amount", Kind: "money", Integer: int64Ptr(row.Amount), Currency: stringPtr(wallet.Currency), SourceRef: query.Key},
		{ID: query.Key + ".version", Kind: "version", Integer: int64Ptr(row.Version), SourceRef: query.Key},
	}, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), AsOf: asOf}}, nil
}

func (r *FinanceQueryPostgresRepository) readSearch(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	filter := query.Filter
	if filter.Limit == 0 {
		filter.Limit = 20
	}
	if filter.Limit < 1 || filter.Limit > 50 {
		return entity.FinanceResult{}, entity.ErrFinanceRangeInvalid
	}
	queryDB, err := r.scopedTransactions(ctx, tx, ownerID, filter)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	var total int64
	if err := queryDB.Count(&total).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	var totalAmount int64
	if err := queryDB.Session(&gorm.Session{}).Select("COALESCE(SUM(transactions.amount), 0)").Scan(&totalAmount).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	scopeHash := financeScopeHash(query.Kind, filter)
	if query.Cursor != "" {
		cursor, err := decodeFinanceCursor(query.Cursor, scopeHash)
		if err != nil {
			return entity.FinanceResult{}, err
		}
		queryDB = queryDB.Where("(transactions.occurred_at, transactions.id) < (?, ?)", cursor.OccurredAt, cursor.ID)
	}
	var rows []entity.Transaction
	if err := queryDB.Order("transactions.occurred_at DESC, transactions.id DESC").Limit(filter.Limit + 1).Find(&rows).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	view := financeSearchView{Items: make([]financeTransactionView, 0, len(rows)), TotalCount: total}
	if len(rows) > filter.Limit {
		last := rows[filter.Limit-1]
		cursor, err := encodeFinanceCursor(last.OccurredAt, last.ID, scopeHash)
		if err != nil {
			return entity.FinanceResult{}, err
		}
		view.NextCursor = cursor
		rows = rows[:filter.Limit]
	}
	jarNames := map[string]string{}
	var jarIDs []string
	for _, row := range rows {
		if row.JarID != nil {
			jarIDs = append(jarIDs, *row.JarID)
		}
	}
	if len(jarIDs) > 0 {
		// Additive: the latest configured name of each referenced jar, so the
		// Assistant can cite "similar rows already in jar X" without a second tool call.
		var named []struct{ JarID, Name string }
		if err := tx.Raw("SELECT DISTINCT ON (jar_id) jar_id, name FROM jar_month_configs WHERE owner_id = ? AND jar_id IN ? ORDER BY jar_id, month DESC", ownerID, jarIDs).Scan(&named).Error; err != nil {
			return entity.FinanceResult{}, err
		}
		for _, item := range named {
			jarNames[item.JarID] = item.Name
		}
	}
	for _, row := range rows {
		item := financeTransactionView{ID: row.ID, WalletID: row.WalletID, CategoryID: row.CategoryID, Type: row.Type, Amount: row.Amount, AdjustmentDirection: row.AdjustmentDirection, OccurredAt: row.OccurredAt, Note: row.Note, JarID: row.JarID, Version: row.Version}
		if row.JarID != nil {
			item.JarName = jarNames[*row.JarID]
		}
		view.Items = append(view.Items, item)
	}
	encoded, err := json.Marshal(view)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	result := entity.FinanceResult{
		QueryKey: query.Key,
		Status:   "ok",
		Facts:    []entity.Fact{{ID: query.Key + ".total_count", Kind: "count", Integer: int64Ptr(total), SourceRef: query.Key}, {ID: query.Key + ".total_amount", Kind: "money", Integer: int64Ptr(totalAmount), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key}},
		ViewKind: "transaction_search",
		View:     encoded,
		Source:   entity.SourceScope{Ref: query.Key, Timezone: location.String(), StartAt: &filter.Dates.StartAt, EndExclusive: &filter.Dates.EndExclusive, Filter: filter.FinanceFilter, AsOf: asOf},
	}
	return result, nil
}

type financeWalletView struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Type            string `json:"type"`
	Currency        string `json:"currency"`
	CurrentBalance  int64  `json:"current_balance"`
	OpeningBalance  int64  `json:"opening_balance"`
	TargetAmount    *int64 `json:"target_amount,omitempty"`
	TargetRemaining *int64 `json:"target_remaining,omitempty"`
	CreditLimit     *int64 `json:"credit_limit,omitempty"`
	AvailableCredit *int64 `json:"available_credit,omitempty"`
}

func (r *FinanceQueryPostgresRepository) readWalletBalances(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	var wallets []entity.Wallet
	walletQuery := tx.WithContext(ctx).Where("owner_id = ?", ownerID).Order("created_at ASC, id ASC")
	if len(query.ObjectIDs) > 0 {
		walletQuery = walletQuery.Where("id IN ?", query.ObjectIDs)
	}
	if err := walletQuery.Find(&wallets).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	var rows []entity.Transaction
	if err := tx.WithContext(ctx).Where("owner_id = ?", ownerID).Find(&rows).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	balances := make(map[string]int64, len(wallets))
	for _, wallet := range wallets {
		balances[wallet.ID] = wallet.OpeningBalance
	}
	for _, row := range rows {
		if _, ok := balances[row.WalletID]; !ok {
			continue
		}
		if row.Type == entity.TransactionTypeIncome {
			balances[row.WalletID] += row.Amount
		} else if row.Type == entity.TransactionTypeExpense {
			balances[row.WalletID] -= row.Amount
		} else if row.Type == entity.TransactionTypeAdjustment && row.AdjustmentDirection != nil {
			if *row.AdjustmentDirection == entity.AdjustmentDirectionIncrease {
				balances[row.WalletID] += row.Amount
			} else if *row.AdjustmentDirection == entity.AdjustmentDirectionDecrease {
				balances[row.WalletID] -= row.Amount
			}
		}
	}
	items := make([]financeWalletView, 0, len(wallets))
	for _, wallet := range wallets {
		item := financeWalletView{ID: wallet.ID, Name: wallet.Name, Type: wallet.Type, Currency: wallet.Currency, CurrentBalance: balances[wallet.ID], OpeningBalance: wallet.OpeningBalance, TargetAmount: wallet.TargetAmount, CreditLimit: wallet.CreditLimit}
		if wallet.CreditLimit != nil {
			available := *wallet.CreditLimit + item.CurrentBalance
			item.AvailableCredit = &available
		}
		if wallet.TargetAmount != nil {
			remaining := *wallet.TargetAmount - item.CurrentBalance
			if remaining < 0 {
				remaining = 0
			}
			item.TargetRemaining = &remaining
		}
		items = append(items, item)
	}
	view := map[string]any{"items": items, "scope": "selected"}
	encoded, err := json.Marshal(view)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	facts := []entity.Fact{{ID: query.Key + ".count", Kind: "count", Integer: int64Ptr(int64(len(items))), SourceRef: query.Key}}
	for _, item := range items {
		currency := item.Currency
		facts = append(facts, entity.Fact{ID: query.Key + ".wallet." + item.ID + ".balance", Kind: "money", Integer: int64Ptr(item.CurrentBalance), Currency: &currency, SourceRef: query.Key})
		if item.AvailableCredit != nil {
			facts = append(facts, entity.Fact{ID: query.Key + ".wallet." + item.ID + ".available_credit", Kind: "money", Integer: item.AvailableCredit, Currency: &currency, SourceRef: query.Key})
		}
		if item.TargetRemaining != nil {
			facts = append(facts, entity.Fact{ID: query.Key + ".wallet." + item.ID + ".target_remaining", Kind: "money", Integer: item.TargetRemaining, Currency: &currency, SourceRef: query.Key})
		}
	}
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "wallet_balances", View: encoded, Facts: facts, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), Filter: query.Filter.FinanceFilter, AsOf: asOf}}, nil
}

func (r *FinanceQueryPostgresRepository) readGoalProgress(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	goalQuery := tx.WithContext(ctx).Where("owner_id = ? AND type = ?", ownerID, entity.WalletTypeGoal).Order("created_at ASC, id ASC")
	if len(query.ObjectIDs) > 0 {
		goalQuery = goalQuery.Where("id IN ?", query.ObjectIDs)
	}
	var goals []entity.Wallet
	if err := goalQuery.Find(&goals).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	walletResult, err := r.readWalletBalances(ctx, tx, ownerID, location, asOf, query)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	var wallets struct {
		Items []financeWalletView `json:"items"`
	}
	if err := json.Unmarshal(walletResult.View, &wallets); err != nil {
		return entity.FinanceResult{}, err
	}
	goalIDs := make(map[string]struct{}, len(goals))
	for _, goal := range goals {
		goalIDs[goal.ID] = struct{}{}
	}
	items := make([]financeWalletView, 0, len(goals))
	for _, item := range wallets.Items {
		if _, ok := goalIDs[item.ID]; ok {
			items = append(items, item)
		}
	}
	encoded, err := json.Marshal(map[string]any{"items": items})
	if err != nil {
		return entity.FinanceResult{}, err
	}
	facts := []entity.Fact{{ID: query.Key + ".count", Kind: "count", Integer: int64Ptr(int64(len(items))), SourceRef: query.Key}}
	for _, item := range items {
		currency := item.Currency
		facts = append(facts, entity.Fact{ID: query.Key + ".goal." + item.ID + ".balance", Kind: "money", Integer: int64Ptr(item.CurrentBalance), Currency: &currency, SourceRef: query.Key})
		if item.TargetRemaining != nil {
			facts = append(facts, entity.Fact{ID: query.Key + ".goal." + item.ID + ".remaining", Kind: "money", Integer: item.TargetRemaining, Currency: &currency, SourceRef: query.Key})
		}
	}
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "goal_progress", View: encoded, Facts: facts, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), Filter: query.Filter.FinanceFilter, AsOf: asOf}}, nil
}

func (r *FinanceQueryPostgresRepository) readBudgetProgress(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	budgetQuery := tx.WithContext(ctx).Where("owner_id = ?", ownerID).Order("start_date ASC, id ASC")
	// Prior periods are needed to derive carryover, even for a single-budget tool
	// query. Apply output selection only after the full owned chain is calculated.
	var budgets []entity.Budget
	if err := budgetQuery.Find(&budgets).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	var transactions []entity.Transaction
	if err := tx.WithContext(ctx).Where("owner_id = ?", ownerID).Find(&transactions).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	var categories []entity.Category
	if err := tx.WithContext(ctx).Where("owner_id = ? OR owner_id IS NULL", ownerID).Find(&categories).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	// Selection is separate from calculation: historical periods must remain
	// available for carryover, but must not crowd the requested card list.
	month := strings.TrimSpace(query.Month)
	activeOn := strings.TrimSpace(query.ActiveOn)
	// A name search without a period looks across every period instead of the current month.
	if month == "" && activeOn == "" && len(query.ObjectIDs) == 0 && strings.TrimSpace(query.BudgetNameQuery) == "" {
		month = asOf.In(location).Format("2006-01")
	}
	var monthStart, monthEnd time.Time
	cutoff := asOf
	if month != "" {
		parsed, err := entity.ParseMonth(month)
		if err != nil {
			return entity.FinanceResult{}, entity.ErrFinanceDateInvalid
		}
		monthStart = time.Date(parsed.Year(), parsed.Month(), 1, 0, 0, 0, 0, location)
		monthEnd = monthStart.AddDate(0, 1, 0)
		if end := monthEnd.Add(-time.Nanosecond); end.Before(cutoff) {
			cutoff = end
		}
	}
	if activeOn != "" {
		parsed, err := time.ParseInLocation("2006-01-02", activeOn, location)
		if err != nil {
			return entity.FinanceResult{}, entity.ErrFinanceDateInvalid
		}
		// A date-only selection includes the whole local day, up to the
		// immutable bundle timestamp when the requested date is today/future.
		if end := parsed.AddDate(0, 0, 1).Add(-time.Nanosecond); end.Before(cutoff) {
			cutoff = end
		}
	}
	summary, err := entity.CalculateBudgetsChecked(budgets, transactions, categories, cutoff, location)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	selected := make(map[string]bool, len(query.ObjectIDs))
	for _, id := range query.ObjectIDs {
		selected[id] = true
	}
	items := []entity.Budget{}
	summary.LimitAmount, summary.Spent = 0, 0
	counted := map[string]bool{}
	for _, budget := range summary.Items {
		if name := strings.ToLower(strings.TrimSpace(query.BudgetNameQuery)); name != "" && !strings.Contains(strings.ToLower(budget.Name), name) {
			continue
		}
		if len(selected) > 0 && !selected[budget.ID] {
			continue
		}
		startLabel, endLabel := budget.StartDate.Format("2006-01-02"), budget.EndDate.Format("2006-01-02")
		if month != "" && (startLabel >= monthEnd.Format("2006-01-02") || endLabel < monthStart.Format("2006-01-02")) {
			continue
		}
		if activeOn != "" && (startLabel > activeOn || endLabel < activeOn) {
			continue
		}
		items = append(items, budget)
		// Totals describe the displayed selection, including ended weekly
		// periods and explicit historical IDs. Overlapping spend is counted once.
		for _, row := range entity.MatchBudgetTransactions(budget, transactions, categories, cutoff, location) {
			if counted[row.ID] {
				continue
			}
			counted[row.ID] = true
			if row.Amount < 0 || summary.Spent > entity.MaxSafeMoneyAmount-row.Amount {
				return entity.FinanceResult{}, entity.ErrFinanceAmountInvalid
			}
			summary.Spent += row.Amount
		}
	}
	limitTotal, err := budgetSelectionLimit(items)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	summary.LimitAmount = limitTotal
	summary.Items = items
	encoded, err := json.Marshal(summary)
	if err != nil {
		return entity.FinanceResult{}, err
	}
	remaining := summary.LimitAmount - summary.Spent
	facts := []entity.Fact{
		{ID: query.Key + ".limit", Kind: "money", Integer: int64Ptr(summary.LimitAmount), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key},
		{ID: query.Key + ".spent", Kind: "money", Integer: int64Ptr(summary.Spent), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key},
		{ID: query.Key + ".remaining", Kind: "money", Integer: int64Ptr(remaining), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key},
	}
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "budget_progress", View: encoded, Facts: facts, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), Filter: query.Filter.FinanceFilter, AsOf: asOf}}, nil
}

func (r *FinanceQueryPostgresRepository) readJarProgress(ctx context.Context, tx *gorm.DB, ownerID string, location *time.Location, asOf time.Time, query entity.NormalizedQuery) (entity.FinanceResult, error) {
	if query.Month == "" {
		return entity.FinanceResult{}, entity.ErrFinanceDateInvalid
	}
	month, err := entity.ParseMonth(query.Month)
	if err != nil {
		return entity.FinanceResult{}, entity.ErrFinanceDateInvalid
	}
	start := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, location)
	next := start.AddDate(0, 1, 0)
	var configs []entity.JarMonthConfig
	configQuery := tx.WithContext(ctx).Where("owner_id = ? AND month = ? AND active = true", ownerID, entity.CalendarDate{Time: month})
	if len(query.ObjectIDs) > 0 {
		configQuery = configQuery.Where("jar_id IN ?", query.ObjectIDs)
	}
	if err := configQuery.Order("jar_id ASC").Find(&configs).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	var transactions []entity.Transaction
	if err := tx.WithContext(ctx).Where("owner_id = ? AND occurred_at >= ? AND occurred_at < ? AND type = ? AND included_in_reports = true", ownerID, start.UTC(), next.UTC(), entity.TransactionTypeExpense).Find(&transactions).Error; err != nil {
		return entity.FinanceResult{}, err
	}
	spent := make(map[string]int64)
	for _, row := range transactions {
		if row.JarID != nil {
			spent[*row.JarID] += row.Amount
		}
	}
	type jarView struct {
		JarID            string `json:"jar_id"`
		Name             string `json:"name"`
		AllocationAmount *int64 `json:"allocation_amount,omitempty"`
		Spent            int64  `json:"spent"`
		ConfigOrigin     string `json:"config_origin"`
	}
	items := make([]jarView, 0, len(configs))
	for _, config := range configs {
		items = append(items, jarView{JarID: config.JarID, Name: config.Name, AllocationAmount: config.AllocationAmount, Spent: spent[config.JarID], ConfigOrigin: "stored"})
	}
	origin := "stored"
	if len(configs) == 0 {
		origin = "unconfigured"
	}
	encoded, err := json.Marshal(map[string]any{"month": query.Month, "timezone": location.String(), "config_origin": origin, "items": items})
	if err != nil {
		return entity.FinanceResult{}, err
	}
	var totalSpent, totalAllocated int64
	facts := []entity.Fact{{ID: query.Key + ".count", Kind: "count", Integer: int64Ptr(int64(len(items))), SourceRef: query.Key}}
	for _, item := range items {
		if item.Spent > 0 && totalSpent > entity.MaxSafeMoneyAmount-item.Spent {
			return entity.FinanceResult{}, entity.ErrFinanceAmountInvalid
		}
		totalSpent += item.Spent
		if item.AllocationAmount != nil {
			if *item.AllocationAmount < 0 || totalAllocated > entity.MaxSafeMoneyAmount-*item.AllocationAmount {
				return entity.FinanceResult{}, entity.ErrFinanceAmountInvalid
			}
			totalAllocated += *item.AllocationAmount
		}
		facts = append(facts, entity.Fact{ID: query.Key + ".jar." + item.JarID + ".spent", Kind: "money", Integer: int64Ptr(item.Spent), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key})
		if item.AllocationAmount != nil {
			facts = append(facts, entity.Fact{ID: query.Key + ".jar." + item.JarID + ".allocated", Kind: "money", Integer: item.AllocationAmount, Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key})
		}
	}
	facts = append(facts,
		entity.Fact{ID: query.Key + ".total_spent", Kind: "money", Integer: int64Ptr(totalSpent), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key},
		entity.Fact{ID: query.Key + ".total_allocated", Kind: "money", Integer: int64Ptr(totalAllocated), Currency: stringPtr(entity.WalletCurrencyVND), SourceRef: query.Key},
	)
	return entity.FinanceResult{QueryKey: query.Key, Status: "ok", ViewKind: "jar_progress", View: encoded, Facts: facts, Source: entity.SourceScope{Ref: query.Key, Timezone: location.String(), Filter: query.Filter.FinanceFilter, AsOf: asOf}}, nil
}

func (r *FinanceQueryPostgresRepository) scopedTransactions(ctx context.Context, tx *gorm.DB, ownerID string, filter entity.NormalizedFinanceFilter) (*gorm.DB, error) {
	query := tx.WithContext(ctx).Model(&entity.Transaction{}).
		Where("transactions.owner_id = ?", ownerID).
		Where("transactions.occurred_at >= ? AND transactions.occurred_at < ?", filter.Dates.StartAt, filter.Dates.EndExclusive)
	if filter.ReportScope == entity.FinanceReportIncluded {
		query = applyCanonicalReportEligibility(query, "transactions")
	} else if filter.ReportScope == entity.FinanceReportExcluded {
		query = query.Where("transactions.included_in_reports = false")
	}
	if filter.Type != entity.FinanceTypeAll {
		query = query.Where("transactions.type = ?", filter.Type)
	}
	if len(filter.WalletIDs) > 0 {
		query = query.Where("transactions.wallet_id IN ?", filter.WalletIDs)
	}
	if filter.MinAmount != nil {
		query = query.Where("transactions.amount >= ?", *filter.MinAmount)
	}
	if filter.MaxAmount != nil {
		query = query.Where("transactions.amount <= ?", *filter.MaxAmount)
	}
	if filter.NoteContains != "" {
		query = query.Where("strpos(lower(coalesce(transactions.note, '')), lower(?)) > 0", filter.NoteContains)
	}
	if len(filter.CategoryIDs) > 0 {
		ids, err := r.expandCategoryIDs(tx, ownerID, filter.CategoryIDs, filter.IncludeChildren)
		if err != nil {
			return nil, err
		}
		if len(ids) == 0 {
			return query.Where("1 = 0"), nil
		}
		query = query.Where("transactions.category_id IN ?", ids)
	}
	return query, nil
}

func (r *FinanceQueryPostgresRepository) expandCategoryIDs(tx *gorm.DB, ownerID string, roots []string, includeChildren bool) ([]string, error) {
	if !includeChildren {
		var count int64
		if err := tx.Model(&entity.Category{}).Where("id IN ? AND (owner_id = ? OR owner_id IS NULL)", roots, ownerID).Count(&count).Error; err != nil {
			return nil, err
		}
		if count != int64(len(roots)) {
			return nil, ErrFinanceScope
		}
		return roots, nil
	}
	var categories []entity.Category
	if err := tx.Where("owner_id = ? OR owner_id IS NULL", ownerID).Find(&categories).Error; err != nil {
		return nil, err
	}
	children := make(map[string][]string, len(categories))
	known := make(map[string]struct{}, len(categories))
	for _, category := range categories {
		known[category.ID] = struct{}{}
		if category.ParentID != nil {
			children[*category.ParentID] = append(children[*category.ParentID], category.ID)
		}
	}
	result := make([]string, 0, len(roots))
	seen := make(map[string]struct{}, len(roots))
	var visit func(string)
	visit = func(id string) {
		if _, ok := known[id]; !ok {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		result = append(result, id)
		for _, child := range children[id] {
			visit(child)
		}
	}
	for _, root := range roots {
		visit(root)
	}
	if len(result) == 0 {
		return nil, ErrFinanceScope
	}
	return result, nil
}

func int64Ptr(value int64) *int64 { return &value }

func stringPtr(value string) *string { return &value }

// budgetSelectionLimit totals the limits of a selection of budget periods. A period's
// effective limit already contains the previous period's leftover; when that previous period
// of the same series is also selected, only the base limit is added so carryover is not
// counted twice.
func budgetSelectionLimit(items []entity.Budget) (int64, error) {
	endsBefore := map[string]bool{}
	for _, item := range items {
		if item.SeriesID != nil {
			endsBefore[*item.SeriesID+"|"+item.EndDate.AddDate(0, 0, 1).Format("2006-01-02")] = true
		}
	}
	var total int64
	for _, item := range items {
		limit := item.EffectiveLimitAmount
		if item.SeriesID != nil && item.CarryoverAmount > 0 && endsBefore[*item.SeriesID+"|"+item.StartDate.Format("2006-01-02")] {
			limit = item.BaseLimitAmount
		}
		if total > entity.MaxSafeMoneyAmount-limit {
			return 0, entity.ErrFinanceAmountInvalid
		}
		total += limit
	}
	return total, nil
}
