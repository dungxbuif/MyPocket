package marketdata

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestGoldSourceAProviderMapsBTMCBuybackPrices(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_, _ = writer.Write([]byte(`<html><body>
<h2>VÀNG MIẾNG VRTL BẢO TÍN <br/>MINH CHÂU</h2><div>14.180</div><div>14.580</div>
<h2>NHẪN TRÒN TRƠN BẢO TÍN<br/> MINH CHÂU</h2><div>14.170</div><div>14.570</div>
<span>Cập nhật lúc 31/10/2026 13:06</span>
</body></html>`))
	}))
	defer server.Close()

	quotes, err := NewGoldSourceAProvider(server.URL).Fetch(context.Background())
	if err != nil {
		t.Fatalf("Fetch() error = %v", err)
	}
	if len(quotes) != 2 {
		t.Fatalf("quotes = %d, want 2", len(quotes))
	}
	if quotes[0].ExternalProductID != BTMCVRTLProductID || quotes[0].Price != 14180000 {
		t.Fatalf("first quote = %#v", quotes[0])
	}
	if quotes[1].ExternalProductID != BTMCRingProductID || quotes[1].Price != 14170000 {
		t.Fatalf("second quote = %#v", quotes[1])
	}
	if quotes[0].Unit != goldUnit || quotes[0].Currency != goldCurrency {
		t.Fatalf("quote identity = %#v", quotes[0])
	}
	want := time.Date(2026, 10, 31, 6, 6, 0, 0, time.UTC)
	if !quotes[0].ObservedAt.Equal(want) {
		t.Fatalf("ObservedAt = %s, want %s", quotes[0].ObservedAt, want)
	}
}

// Mirrors the live page: a div-based table priced in thousands of VND, plus a chart payload
// that repeats each product name in front of a series of older prices.
const (
	btmhHeader = `<div class="grid"><div role="columnheader">Tên sản phẩm</div><div role="columnheader">Hàm lượng (%)</div><div role="columnheader"><div>Đơn giá (nghìn VNĐ)</div><div><div>Mua vào</div><div>Bán ra</div></div></div><div role="columnheader">Biến động</div></div>`
	btmhStamp  = `<div><span>Cập nhật lúc<!-- --> <!-- -->2026-12-01 19:47:29.0<!-- -->)</span><span>Đơn vị tính (ĐVT): chỉ</span></div>`
	btmhChart  = `<script>self.__next_f.push([1,"\"Trang sức - Nhẫn tròn BTMH\",12900000,\"VND/\",[519],13250000,\"2026-12-01 09:16:30.0\",\"Vàng trang sức 24K (999.9)\",[533,533],13150000,13020000,12980000,13650000"])</script>`
)

func btmhRow(name, buy, sell string) string {
	price := func(value string) string {
		return `<div class="w-full"><div><span class="tabular-nums">` + value + `</span></div></div>`
	}
	return `<div role="row"><div role="cell"><span>` + name + `</span></div><div role="cell"><span>99.99</span></div>` + price(buy) + price(sell) + `<div role="cell"><span>0</span></div><div role="cell"><svg></svg></div></div>`
}

func btmhPage(header string, rows ...string) []byte {
	// A second table with another header must not lend its rows to this one.
	other := `<div><div class="grid"><div role="columnheader">Lịch sử</div></div><div role="rowgroup">` + btmhRow("Vàng trang sức 24K (999.9)", "11.000", "11.500") + `</div></div>`
	return []byte(`<html><body>` + btmhStamp + `<div>` + header + `<div role="rowgroup">` + strings.Join(rows, "") + `</div></div>` + other + btmhChart + `</body></html>`)
}

func TestGoldSourceBProviderMapsBTMHBuybackPrices(t *testing.T) {
	page := btmhPage(btmhHeader,
		btmhRow("Trang sức - Nhẫn tròn BTMH", "12.900", " "),
		btmhRow("Vàng trang sức 24K (999.9)", "12.850", "13.350"),
		btmhRow("Vàng trang sức 24K 999", "12.840", "13.340"))
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_, _ = writer.Write(page)
	}))
	defer server.Close()

	quotes, err := NewGoldSourceBProvider(server.URL).Fetch(context.Background())
	if err != nil {
		t.Fatalf("Fetch() error = %v", err)
	}
	if len(quotes) != 2 {
		t.Fatalf("quotes = %d, want 2", len(quotes))
	}
	if quotes[0].ExternalProductID != BTMHRingProductID || quotes[0].Price != 12_900_000 {
		t.Fatalf("ring quote = %#v", quotes[0])
	}
	if quotes[1].ExternalProductID != BTMH24KProductID || quotes[1].Price != 12_850_000 {
		t.Fatalf("24K quote = %#v, want the listed buy price, not chart history", quotes[1])
	}
	if want := time.Date(2026, 12, 1, 12, 47, 29, 0, time.UTC); !quotes[0].ObservedAt.Equal(want) {
		t.Fatalf("ObservedAt = %s, want %s", quotes[0].ObservedAt, want)
	}
}

// A page that no longer matches must yield no price rather than a guess.
func TestGoldSourceBRefusesAChangedPriceTable(t *testing.T) {
	ring := btmhRow("Trang sức - Nhẫn tròn BTMH", "12.900", " ")
	fine := btmhRow("Vàng trang sức 24K (999.9)", "12.850", "13.350")
	for name, page := range map[string][]byte{
		"chart data only":       btmhPage(btmhHeader),
		"missing row":           btmhPage(btmhHeader, ring),
		"empty buy column":      btmhPage(btmhHeader, ring, btmhRow("Vàng trang sức 24K (999.9)", " ", "13.350")),
		"columns swapped":       btmhPage(strings.NewReplacer("Mua vào", "Bán ra", "Bán ra", "Mua vào").Replace(btmhHeader), ring, fine),
		"unit changed":          btmhPage(strings.Replace(btmhHeader, "nghìn VNĐ", "triệu VNĐ", 1), ring, fine),
		"price format changed":  btmhPage(btmhHeader, ring, btmhRow("Vàng trang sức 24K (999.9)", "12.850.000", "13.350.000")),
		"buy above sell":        btmhPage(btmhHeader, ring, btmhRow("Vàng trang sức 24K (999.9)", "13.350", "12.850")),
		"conflicting duplicate": btmhPage(btmhHeader, ring, fine, btmhRow("Vàng trang sức 24K (999.9)", "12.000", "13.000")),
	} {
		if quotes, err := decodeBTMHHTML(page); !errors.Is(err, ErrProviderPartial) && !errors.Is(err, ErrProviderBadResponse) {
			t.Errorf("%s: quotes=%+v err=%v, want a refusal", name, quotes, err)
		}
	}
}

func TestGoldSourceProviderFailsClosedOnPartialResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_, _ = writer.Write([]byte(`<div>VÀNG MIẾNG VRTL BẢO TÍN MINH CHÂU</div><div>14.180</div><div>Cập nhật lúc 31/10/2026 13:06</div>`))
	}))
	defer server.Close()

	_, err := NewGoldSourceAProvider(server.URL).Fetch(context.Background())
	if err == nil || !errors.Is(err, ErrProviderPartial) {
		t.Fatalf("Fetch() error = %v, want ErrProviderPartial", err)
	}
}

func TestGoldSourceARejectsInvertedBuySellColumns(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`<html><body>Cập nhật lúc 13/12/2026 09:00
			VÀNG MIẾNG VRTL BẢO TÍN MINH CHÂU 13.500 13.200
			NHẪN TRÒN TRƠN BẢO TÍN MINH CHÂU 13.500 13.200
		</body></html>`))
	}))
	defer server.Close()

	_, err := NewGoldSourceAProvider(server.URL).Fetch(context.Background())
	if err == nil || !errors.Is(err, ErrProviderPartial) {
		t.Fatalf("Fetch() error = %v, want ErrProviderPartial when buy > sell", err)
	}
}

func TestGoldSourcesReadOnlyLiveContract(t *testing.T) {
	if os.Getenv("RUN_GOLD_SOURCE_LIVE") != "1" {
		t.Skip("set RUN_GOLD_SOURCE_LIVE=1 for the bounded external GET check")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, provider := range DefaultGoldProviders() {
		quotes, err := provider.Fetch(ctx)
		if err != nil {
			t.Fatalf("%s live fetch failed: %v", provider.Key(), err)
		}
		if len(quotes) != 2 {
			t.Fatalf("%s returned %d quotes, want 2", provider.Key(), len(quotes))
		}
		for _, quote := range quotes {
			if quote.Price <= 0 || quote.Unit != goldUnit || quote.Currency != goldCurrency || quote.ObservedAt.IsZero() || quote.ObservedAt.After(time.Now().UTC().Add(5*time.Minute)) {
				t.Fatalf("%s returned invalid quote %#v", provider.Key(), quote)
			}
		}
	}
}
