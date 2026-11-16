package entity

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseBankNotificationSignedExpenseAndAccount(t *testing.T) {
	parsed, err := ParseBankNotification("-65,000 đ Tài khoản: 03****37 Thanh toán cho đơn hàng")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if parsed.Type != TransactionTypeExpense || parsed.Amount != 65000 || parsed.AccountIdentifier != "03****37" {
		t.Fatalf("unexpected parse: %+v", parsed)
	}
}

func TestParseBankNotificationRejectsBalanceOnly(t *testing.T) {
	if _, err := ParseBankNotification("Số dư tài khoản 03****37: 5,123,456 đ"); err != ErrBankNotificationAmbiguous {
		t.Fatalf("expected ambiguous balance, got %v", err)
	}
}

func TestParseBankNotificationIncome(t *testing.T) {
	parsed, err := ParseBankNotification("+1,000,000 VND nạp vào tài khoản 1234")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if parsed.Type != TransactionTypeIncome || parsed.Amount != 1000000 || parsed.AccountIdentifier != "1234" {
		t.Fatalf("unexpected parse: %+v", parsed)
	}
}

func TestParseBankNotificationRejectsMultipleSignedAmounts(t *testing.T) {
	if _, err := ParseBankNotification("+1,000 đ và -2,000 đ thanh toán"); err != ErrBankNotificationAmbiguous {
		t.Fatalf("expected ambiguous multi-amount notification, got %v", err)
	}
}

func TestParseBankNotificationHonorsExplicitPositiveSign(t *testing.T) {
	parsed, err := ParseBankNotification("+65,000 đ thanh toán hoàn tiền")
	if err != nil || parsed.Type != TransactionTypeIncome {
		t.Fatalf("explicit positive sign must win over wording: parsed=%+v err=%v", parsed, err)
	}
}

func TestMaskBankAccountIdentifier(t *testing.T) {
	if got := MaskBankAccountIdentifier("12345678"); got != "12****78" {
		t.Fatalf("masked account=%q", got)
	}
}

func TestBankNotificationJSONMasksAccountIdentifier(t *testing.T) {
	payload, err := json.Marshal(BankNotificationImport{ID: "import-1", AccountIdentifier: "12345678"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(payload), "12345678") || !strings.Contains(string(payload), "12****78") {
		t.Fatalf("account identifier was not masked: %s", payload)
	}
}
