package repository

import "testing"

func TestPortfolioCorrectionRequestHashScopesAsset(t *testing.T) {
	input := PortfolioTradeCorrectionInput{
		SourceTradeID:        "trade-1",
		ExpectedAssetVersion: 3,
		Operation:            "replace",
		Reason:               "receipt correction",
	}

	first := PortfolioCorrectionRequestHash("asset-1", input)
	if first == "" {
		t.Fatal("PortfolioCorrectionRequestHash returned an empty hash")
	}
	if got := PortfolioCorrectionRequestHash("asset-1", input); got != first {
		t.Fatalf("same asset and input must be deterministic: %q != %q", got, first)
	}
	if got := PortfolioCorrectionRequestHash("asset-2", input); got == first {
		t.Fatal("different assets must not share a correction request hash")
	}
}
