package repository

import (
	"time"

	"github.com/mypocket/backend/internal/entity"
	"gorm.io/gorm"
)

type reportTravelContextRow struct {
	EventID          string              `gorm:"column:event_id"`
	Name             string              `gorm:"column:name"`
	Context          *string             `gorm:"column:context"`
	WalletID         *string             `gorm:"column:wallet_id"`
	StartsOn         entity.CalendarDate `gorm:"column:starts_on"`
	EndsOn           entity.CalendarDate `gorm:"column:ends_on"`
	TransactionCount int                 `gorm:"column:transaction_count"`
	Income           int64               `gorm:"column:income"`
	Expense          int64               `gorm:"column:expense"`
}

// readReportTravelContexts returns only event-linked rows that participate in
// the same canonical report predicate as totals and drilldowns. Event dates
// are descriptive metadata; transaction occurrence determines period scope.
func readReportTravelContexts(tx *gorm.DB, ownerID string, from, endExclusive time.Time, walletID string) ([]entity.ReportTravelContext, error) {
	rows := make([]reportTravelContextRow, 0)
	query := tx.Table("travel_events AS e").
		Joins("JOIN transactions AS t ON t.travel_event_id = e.id AND t.owner_id = e.owner_id").
		Where("e.owner_id = ? AND t.occurred_at >= ? AND t.occurred_at < ?", ownerID, from, endExclusive)
	query = applyCanonicalReportEligibility(query, "t")
	if walletID != "" {
		query = query.Where("t.wallet_id = ?", walletID)
	}
	if err := query.Select(`e.id AS event_id, e.name, e.context, e.wallet_id, e.starts_on, e.ends_on,
COUNT(t.id) AS transaction_count,
COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END), 0) AS income,
COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END), 0) AS expense`).
		Group("e.id, e.name, e.context, e.wallet_id, e.starts_on, e.ends_on").
		Order("expense DESC, income DESC, e.id ASC").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	result := make([]entity.ReportTravelContext, 0, len(rows))
	for _, row := range rows {
		context := entity.ReportTravelContext{EventID: row.EventID, Name: row.Name, Context: row.Context, WalletID: row.WalletID, TransactionCount: row.TransactionCount, Income: row.Income, Expense: row.Expense, SourceRef: "travel:" + row.EventID}
		if !row.StartsOn.IsZero() {
			value := row.StartsOn
			context.StartsOn = &value
		}
		if !row.EndsOn.IsZero() {
			value := row.EndsOn
			context.EndsOn = &value
		}
		result = append(result, context)
	}
	return result, nil
}
