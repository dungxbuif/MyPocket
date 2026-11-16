package entity

import (
	"testing"
	"time"
)

func TestBuildReportTravelContextsUsesLinkedTransactionsOnly(t *testing.T) {
	start := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 1, 0)
	contextText := "Đà Nẵng"
	starts, _ := ParseCalendarDate("2026-11-03")
	events := []TravelEvent{{ID: "trip", Name: "Đà Nẵng", Context: &contextText, StartsOn: &starts}}
	linked := "trip"
	transfer := "transfer"
	rows := []Transaction{
		{ID: "expense", TravelEventID: &linked, Type: TransactionTypeExpense, Amount: 900, WalletID: "wallet", OccurredAt: start.Add(2 * time.Hour), IncludedInReports: true},
		{ID: "income", TravelEventID: &linked, Type: TransactionTypeIncome, Amount: 200, WalletID: "wallet", OccurredAt: start.Add(3 * time.Hour), IncludedInReports: true},
		{ID: "outside", TravelEventID: &linked, Type: TransactionTypeExpense, Amount: 5000, WalletID: "wallet", OccurredAt: start.AddDate(0, -1, 0), IncludedInReports: true},
		{ID: "excluded", TravelEventID: &linked, Type: TransactionTypeExpense, Amount: 7000, WalletID: "wallet", OccurredAt: start.Add(4 * time.Hour), IncludedInReports: false},
		{ID: "transfer", TravelEventID: &linked, Type: TransactionTypeExpense, Amount: 8000, WalletID: "other", OccurredAt: start.Add(5 * time.Hour), IncludedInReports: true, TransferID: &transfer},
	}
	result := BuildReportTravelContexts(events, rows, start, end, "wallet")
	if len(result) != 1 {
		t.Fatalf("expected one travel context, got %+v", result)
	}
	got := result[0]
	if got.EventID != "trip" || got.TransactionCount != 2 || got.Expense != 900 || got.Income != 200 || got.SourceRef != "travel:trip" {
		t.Fatalf("unexpected travel context: %+v", got)
	}
	if got.Context == nil || *got.Context != contextText || got.StartsOn == nil || got.StartsOn.String() != "2026-11-03" {
		t.Fatalf("event metadata was not preserved: %+v", got)
	}
}

func TestBuildReportFactBundleCarriesTravelContext(t *testing.T) {
	travel := ReportTravelContext{EventID: "trip", Name: "Đà Nẵng", Expense: 900, SourceRef: "travel:trip"}
	bundle, err := BuildReportFactBundle(ReportSnapshot{ID: "snapshot", DataRevision: 4, Report: MonthlyReport{TravelContexts: []ReportTravelContext{travel}}})
	if err != nil {
		t.Fatalf("BuildReportFactBundle() error = %v", err)
	}
	if len(bundle.TravelContexts) != 1 || bundle.TravelContexts[0].SourceRef != "travel:trip" {
		t.Fatalf("travel context not carried into AI facts: %+v", bundle.TravelContexts)
	}
}
