package marketdata

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

const GoldSourceBKey = "btmh"

const (
	BTMHRingProductID = "btmh-jewelry-ring-buy"
	BTMH24KProductID  = "btmh-jewelry-24k-buy"
)

type GoldSourceBProvider struct {
	*HTTPJSONProvider
}

func NewGoldSourceBProvider(endpoints ...string) *GoldSourceBProvider {
	endpoint := DefaultBTMHEndpoint
	if len(endpoints) > 0 && strings.TrimSpace(endpoints[0]) != "" {
		endpoint = strings.TrimSpace(endpoints[0])
	}
	provider, err := NewHTTPJSONProvider(GoldSourceBKey, endpoint, nil, decodeBTMHHTML)
	if err != nil {
		provider = &HTTPJSONProvider{ProviderKey: GoldSourceBKey, Endpoint: endpoint, Decode: decodeBTMHHTML}
	}
	provider.Headers = map[string]string{
		"User-Agent": "MyPocket-market-price/1.0",
		"Accept":     "text/html,application/xhtml+xml",
	}
	return &GoldSourceBProvider{HTTPJSONProvider: provider}
}

func decodeBTMHHTML(body []byte) ([]ProviderQuote, error) {
	observedAt, err := parseGoldTimestamp(cleanHTMLText(string(body)), `(?i)Cập nhật lúc\s+([0-9]{4}-[0-9]{2}-[0-9]{2}\s+[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?)`)
	if err != nil {
		return nil, err
	}
	listed, err := btmhListedBuyPrices(body)
	if err != nil {
		return nil, err
	}
	rows := []struct {
		name string
		id   string
	}{
		{name: "Trang sức - Nhẫn tròn BTMH", id: BTMHRingProductID},
		{name: "Vàng trang sức 24K (999.9)", id: BTMH24KProductID},
	}
	quotes := make([]ProviderQuote, 0, len(rows))
	missing := make([]string, 0)
	for _, row := range rows {
		buy, ok := listed[row.name]
		if !ok || buy <= 0 {
			missing = append(missing, row.id)
			continue
		}
		quotes = append(quotes, ProviderQuote{
			ExternalProductID: row.id,
			Price:             buy,
			Unit:              goldUnit,
			Currency:          goldCurrency,
			ObservedAt:        observedAt,
		})
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("%w: BTMH missing %s", ErrProviderPartial, strings.Join(missing, ", "))
	}
	return quotes, nil
}

// The table lists thousands of VND with a dot separator, e.g. 12.850.
var btmhListedPrice = regexp.MustCompile(`^\d{1,3}\.\d{3}$`)

// btmhListedBuyPrices reads the buy column of the visible price table, keyed by product name.
// The page also embeds chart history that repeats those names beside older prices, so script
// content is never a price source. An unusable row maps to zero; nothing is guessed.
func btmhListedBuyPrices(body []byte) (map[string]int64, error) {
	document, err := html.Parse(bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("%w: BTMH page is not HTML", ErrProviderBadResponse)
	}
	prices := map[string]int64{}
	headerSeen := false
	readRow := func(node *html.Node) {
		cells := htmlElementChildren(node)
		if len(cells) < 4 {
			return
		}
		// Cells by position: name, purity, buy, sell. A blank sell cell is normal.
		name, buy := htmlText(cells[0]), btmhPrice(htmlText(cells[2]))
		if sell := btmhPrice(htmlText(cells[3])); htmlText(cells[3]) != "" && (sell == 0 || buy > sell) {
			buy = 0
		}
		if previous, repeated := prices[name]; repeated && previous != buy {
			buy = 0
		}
		prices[name] = buy
	}
	// A table is the block holding the header and its rows; only rows under a valid header count.
	for _, table := range htmlFind(document, func(node *html.Node) bool {
		for _, child := range htmlElementChildren(node) {
			if btmhIsHeader(child) {
				return true
			}
		}
		return false
	}) {
		matched := false
		for _, child := range htmlElementChildren(table) {
			matched = matched || (btmhIsHeader(child) && btmhHeaderMatches(htmlText(child)))
		}
		if !matched {
			continue
		}
		headerSeen = true
		for _, row := range htmlFind(table, func(node *html.Node) bool { return htmlAttribute(node, "role") == "row" }) {
			readRow(row)
		}
	}
	if !headerSeen {
		return nil, fmt.Errorf("%w: BTMH price table header changed", ErrProviderBadResponse)
	}
	return prices, nil
}

func btmhIsHeader(node *html.Node) bool {
	for _, cell := range htmlElementChildren(node) {
		if htmlAttribute(cell, "role") == "columnheader" {
			return true
		}
	}
	return false
}

// htmlFind returns every element that matches, in document order.
func htmlFind(node *html.Node, match func(*html.Node) bool) []*html.Node {
	var found []*html.Node
	if node.Type == html.ElementNode && match(node) {
		found = append(found, node)
	}
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		found = append(found, htmlFind(child, match)...)
	}
	return found
}

// The unit and the buy-before-sell order are what give the two price cells their meaning.
func btmhHeaderMatches(text string) bool {
	unit := strings.Index(text, "Đơn giá (nghìn VNĐ)")
	buy, sell := strings.Index(text, "Mua vào"), strings.Index(text, "Bán ra")
	return unit >= 0 && buy > unit && sell > buy
}

func btmhPrice(value string) int64 {
	if !btmhListedPrice.MatchString(value) {
		return 0
	}
	thousands, err := strconv.ParseInt(strings.ReplaceAll(value, ".", ""), 10, 64)
	if err != nil {
		return 0
	}
	return thousands * 1_000
}

func htmlAttribute(node *html.Node, key string) string {
	for _, attribute := range node.Attr {
		if attribute.Key == key {
			return attribute.Val
		}
	}
	return ""
}

func htmlElementChildren(node *html.Node) []*html.Node {
	var children []*html.Node
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == html.ElementNode {
			children = append(children, child)
		}
	}
	return children
}

// htmlText joins the visible text under a node, leaving out script and style content.
func htmlText(node *html.Node) string {
	var parts []string
	var walk func(*html.Node)
	walk = func(current *html.Node) {
		if current.Type == html.TextNode {
			parts = append(parts, current.Data)
		}
		if current.Type == html.ElementNode && (current.Data == "script" || current.Data == "style") {
			return
		}
		for child := current.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
	}
	walk(node)
	return strings.Join(strings.Fields(strings.Join(parts, " ")), " ")
}
