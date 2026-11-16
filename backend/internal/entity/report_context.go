package entity

import "time"

// ReportTravelContext is a factual, read-only summary of one travel event's
// linked report-eligible transactions in a report scope. It is separate from
// the user's month note and contains no generated prose.
type ReportTravelContext struct {
	EventID          string        `json:"event_id"`
	Name             string        `json:"name"`
	Context          *string       `json:"context,omitempty"`
	WalletID         *string       `json:"wallet_id,omitempty"`
	StartsOn         *CalendarDate `json:"starts_on,omitempty"`
	EndsOn           *CalendarDate `json:"ends_on,omitempty"`
	TransactionCount int           `json:"transaction_count"`
	Income           int64         `json:"income"`
	Expense          int64         `json:"expense"`
	SourceRef        string        `json:"source_ref"`
}

// BuildReportTravelContexts aggregates linked report-eligible transactions
// without guessing from notes, categories, or event dates.
func BuildReportTravelContexts(events []TravelEvent, transactions []Transaction, from, endExclusive time.Time, walletID string) []ReportTravelContext {
	byID := make(map[string]TravelEvent, len(events))
	for _, event := range events {
		byID[event.ID] = event
	}
	result := make(map[string]ReportTravelContext)
	for _, transaction := range transactions {
		if transaction.TravelEventID == nil || transaction.OccurredAt.Before(from) || !transaction.OccurredAt.Before(endExclusive) || !transaction.IncludedInReports || transaction.TransferID != nil {
			continue
		}
		if transaction.Type != TransactionTypeIncome && transaction.Type != TransactionTypeExpense {
			continue
		}
		if walletID != "" && transaction.WalletID != walletID {
			continue
		}
		event, ok := byID[*transaction.TravelEventID]
		if !ok {
			continue
		}
		context := result[event.ID]
		if context.EventID == "" {
			context = ReportTravelContext{EventID: event.ID, Name: event.Name, Context: event.Context, WalletID: event.WalletID, SourceRef: "travel:" + event.ID}
			if event.StartsOn != nil && !event.StartsOn.IsZero() {
				value := *event.StartsOn
				context.StartsOn = &value
			}
			if event.EndsOn != nil && !event.EndsOn.IsZero() {
				value := *event.EndsOn
				context.EndsOn = &value
			}
		}
		context.TransactionCount++
		if transaction.Type == TransactionTypeIncome {
			context.Income += transaction.Amount
		} else {
			context.Expense += transaction.Amount
		}
		result[event.ID] = context
	}
	rows := make([]ReportTravelContext, 0, len(result))
	for _, context := range result {
		rows = append(rows, context)
	}
	for i := 1; i < len(rows); i++ {
		for j := i; j > 0 && reportTravelContextBefore(rows[j], rows[j-1]); j-- {
			rows[j], rows[j-1] = rows[j-1], rows[j]
		}
	}
	return rows
}

func reportTravelContextBefore(left, right ReportTravelContext) bool {
	if left.Expense != right.Expense {
		return left.Expense > right.Expense
	}
	if left.Income != right.Income {
		return left.Income > right.Income
	}
	return left.EventID < right.EventID
}
