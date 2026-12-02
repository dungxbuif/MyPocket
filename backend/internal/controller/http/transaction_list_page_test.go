package httpapi

import (
	"net/url"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

func TestTransactionListWithoutParametersStaysUnpaged(t *testing.T) {
	page, err := parseTransactionPage(url.Values{"jar_id": {"unassigned"}}, "unassigned")
	if err != nil || page != nil {
		t.Fatalf("jar filter alone must keep the old behaviour: %v %v", page, err)
	}
}

func TestTransactionPagesWalkTheLedgerOnceIncludingTies(t *testing.T) {
	base := time.Date(2026, 3, 5, 12, 0, 0, 0, time.UTC)
	var rows []entity.Transaction
	for i, id := range []string{"a", "b", "c", "d", "e"} {
		at := base.Add(time.Duration(i/2) * time.Hour) // pairs share a timestamp
		rows = append(rows, entity.Transaction{ID: id, WalletID: "w", Type: entity.TransactionTypeExpense, OccurredAt: at})
	}
	rows = append(rows, entity.Transaction{ID: "other", WalletID: "x", Type: entity.TransactionTypeExpense, OccurredAt: base})
	seen, cursor := "", ""
	for range 10 {
		query := url.Values{"wallet_id": {"w"}, "limit": {"2"}}
		if cursor != "" {
			query.Set("cursor", cursor)
		}
		page, err := parseTransactionPage(query, "")
		if err != nil {
			t.Fatal(err)
		}
		got, meta := page.apply(rows)
		for _, row := range got {
			seen += row.ID
		}
		if cursor = meta.NextCursor; cursor == "" {
			break
		}
	}
	if seen != "edcba" {
		t.Fatalf("pages returned %q, want every wallet row once, newest first", seen)
	}
}

func TestTransactionPageRejectsBadInputAndForeignCursor(t *testing.T) {
	rows := []entity.Transaction{{ID: "a", WalletID: "w", OccurredAt: time.Now()}, {ID: "b", WalletID: "w", OccurredAt: time.Now()}}
	first, err := parseTransactionPage(url.Values{"wallet_id": {"w"}, "limit": {"1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	_, meta := first.apply(rows)
	for name, query := range map[string]url.Values{
		"cursor reused with another filter": {"wallet_id": {"x"}, "limit": {"1"}, "cursor": {meta.NextCursor}},
		"garbage cursor":                    {"cursor": {"!!"}},
		"zero limit":                        {"limit": {"0"}},
		"oversized limit":                   {"limit": {"501"}},
		"unknown type":                      {"type": {"transfer"}},
		"reversed range":                    {"from": {"2026-02-01T00:00:00Z"}, "to": {"2026-01-01T00:00:00Z"}},
		"date without time":                 {"from": {"2026-01-01"}},
	} {
		if _, err := parseTransactionPage(query, ""); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestTransactionRangeIsHalfOpen(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 1, 0)
	page, err := parseTransactionPage(url.Values{"from": {from.Format(time.RFC3339)}, "to": {to.Format(time.RFC3339)}}, "")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := page.apply([]entity.Transaction{{ID: "start", OccurredAt: from}, {ID: "end", OccurredAt: to}})
	if len(got) != 1 || got[0].ID != "start" {
		t.Fatalf("from is inclusive and to exclusive, got %v", got)
	}
}
