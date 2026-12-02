package httpapi

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

const transactionPageMaxLimit = 500

var transactionPageParameters = []string{"from", "to", "wallet_id", "category_id", "travel_event_id", "type", "limit", "cursor"}

var errTransactionPage = errors.New("invalid transaction filter")

// transactionPage holds the optional filters of GET /transactions. Without any of
// these parameters the route keeps returning the whole ledger.
type transactionPage struct {
	from, to                                  *time.Time
	walletID, categoryID, travelEventID, kind string
	limit                                     int
	afterTime                                 time.Time
	afterID, fingerprint                      string
}

type transactionPageMeta struct {
	NextCursor string `json:"next_cursor,omitempty"`
}

// parseTransactionPage returns nil when the request uses none of the parameters.
func parseTransactionPage(query url.Values, jarFilter string) (*transactionPage, error) {
	used := false
	for _, name := range transactionPageParameters {
		used = used || query.Has(name)
	}
	if !used {
		return nil, nil
	}
	page := &transactionPage{
		walletID:      strings.TrimSpace(query.Get("wallet_id")),
		categoryID:    strings.TrimSpace(query.Get("category_id")),
		travelEventID: strings.TrimSpace(query.Get("travel_event_id")),
		kind:          strings.TrimSpace(query.Get("type")),
	}
	switch page.kind {
	case "", entity.TransactionTypeIncome, entity.TransactionTypeExpense, entity.TransactionTypeAdjustment:
	default:
		return nil, errTransactionPage
	}
	for name, target := range map[string]**time.Time{"from": &page.from, "to": &page.to} {
		if raw := strings.TrimSpace(query.Get(name)); raw != "" {
			parsed, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				return nil, errTransactionPage
			}
			*target = &parsed
		}
	}
	if page.from != nil && page.to != nil && !page.from.Before(*page.to) {
		return nil, errTransactionPage
	}
	if raw := query.Get("limit"); query.Has("limit") {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > transactionPageMaxLimit {
			return nil, errTransactionPage
		}
		page.limit = limit
	}
	// A cursor is only valid with the filters that produced it.
	fields := []string{jarFilter, page.walletID, page.categoryID, page.travelEventID, page.kind, query.Get("from"), query.Get("to")}
	sum := sha256.Sum256([]byte(strings.Join(fields, "\x00")))
	page.fingerprint = hex.EncodeToString(sum[:8])
	if raw := strings.TrimSpace(query.Get("cursor")); raw != "" {
		decoded, err := base64.RawURLEncoding.DecodeString(raw)
		if err != nil {
			return nil, errTransactionPage
		}
		parts := strings.SplitN(string(decoded), "|", 3)
		if len(parts) != 3 || parts[1] != page.fingerprint || parts[2] == "" {
			return nil, errTransactionPage
		}
		page.afterTime, err = time.Parse(time.RFC3339Nano, parts[0])
		if err != nil {
			return nil, errTransactionPage
		}
		page.afterID = parts[2]
	}
	return page, nil
}

// newer orders rows newest first with the identifier as a stable tie-breaker.
func newerTransaction(aTime time.Time, aID string, bTime time.Time, bID string) bool {
	if !aTime.Equal(bTime) {
		return aTime.After(bTime)
	}
	return aID > bID
}

func (page *transactionPage) apply(rows []entity.Transaction) ([]entity.Transaction, transactionPageMeta) {
	filtered := make([]entity.Transaction, 0, len(rows))
	for _, row := range rows {
		switch {
		case page.walletID != "" && row.WalletID != page.walletID,
			page.categoryID != "" && (row.CategoryID == nil || *row.CategoryID != page.categoryID),
			page.travelEventID != "" && (row.TravelEventID == nil || *row.TravelEventID != page.travelEventID),
			page.kind != "" && row.Type != page.kind,
			page.from != nil && row.OccurredAt.Before(*page.from),
			page.to != nil && !row.OccurredAt.Before(*page.to),
			page.afterID != "" && !newerTransaction(page.afterTime, page.afterID, row.OccurredAt, row.ID):
			continue
		}
		filtered = append(filtered, row)
	}
	sort.Slice(filtered, func(i, j int) bool {
		return newerTransaction(filtered[i].OccurredAt, filtered[i].ID, filtered[j].OccurredAt, filtered[j].ID)
	})
	var meta transactionPageMeta
	if page.limit > 0 && len(filtered) > page.limit {
		filtered = filtered[:page.limit]
		last := filtered[len(filtered)-1]
		meta.NextCursor = base64.RawURLEncoding.EncodeToString([]byte(last.OccurredAt.UTC().Format(time.RFC3339Nano) + "|" + page.fingerprint + "|" + last.ID))
	}
	return filtered, meta
}
