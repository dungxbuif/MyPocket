package entity

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	BankImportModeReview    = "review"
	BankImportModeAutomatic = "automatic"

	BankImportPendingReview = "pending_review"
	BankImportCommitted     = "committed"
	BankImportDuplicate     = "duplicate"
	BankImportRejected      = "rejected"
)

var (
	ErrBankNotificationImportInvalid = errors.New("bank notification import is invalid")
	ErrBankNotificationAmbiguous     = errors.New("bank notification amount or direction is ambiguous")
)

// BankNotificationImport is a bounded, owner-scoped inbox item. SourceText is
// intentionally not exposed in JSON responses and is deleted after expiry.
type BankNotificationImport struct {
	ID                string    `json:"id" gorm:"primaryKey"`
	OwnerID           string    `json:"-" gorm:"index;not null"`
	RequestID         string    `json:"request_id" gorm:"not null"`
	IdempotencyKey    string    `json:"-" gorm:"not null"`
	ApprovalKey       string    `json:"-" gorm:"column:approval_idempotency_key"`
	SourceApplication string    `json:"source_application" gorm:"not null"`
	AccountIdentifier string    `json:"account_identifier,omitempty"`
	SourceHash        string    `json:"-" gorm:"not null"`
	SourceText        string    `json:"-" gorm:"type:text;not null"`
	Mode              string    `json:"mode" gorm:"not null"`
	Status            string    `json:"status" gorm:"not null"`
	Type              string    `json:"type,omitempty"`
	Amount            int64     `json:"amount,omitempty"`
	OccurredAt        time.Time `json:"occurred_at"`
	WalletID          *string   `json:"wallet_id,omitempty"`
	CategoryID        *string   `json:"category_id,omitempty"`
	TransactionID     *string   `json:"transaction_id,omitempty"`
	IncludedInReports bool      `json:"included_in_reports" gorm:"not null;default:true"`
	ReviewReason      string    `json:"review_reason,omitempty"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
	ExpiresAt         time.Time `json:"expires_at" gorm:"index"`
}

func (BankNotificationImport) TableName() string { return "bank_notification_imports" }

func (row BankNotificationImport) MarshalJSON() ([]byte, error) {
	type alias BankNotificationImport
	return json.Marshal(struct {
		alias
		AccountIdentifier string `json:"account_identifier,omitempty"`
	}{alias: alias(row), AccountIdentifier: MaskBankAccountIdentifier(row.AccountIdentifier)})
}

// BankNotificationMapping is an explicit owner setting used by automatic
// imports. A mapping never contains an owner credential or raw notification.
type BankNotificationMapping struct {
	ID                string    `json:"id" gorm:"primaryKey"`
	OwnerID           string    `json:"-" gorm:"index;not null"`
	SourceApplication string    `json:"source_application" gorm:"not null"`
	AccountIdentifier string    `json:"account_identifier" gorm:"not null"`
	WalletID          string    `json:"wallet_id" gorm:"not null"`
	CategoryID        string    `json:"category_id" gorm:"not null"`
	Mode              string    `json:"mode" gorm:"not null;default:review"`
	IncludedInReports bool      `json:"included_in_reports" gorm:"not null;default:true"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
}

func (BankNotificationMapping) TableName() string { return "bank_notification_mappings" }

func (row BankNotificationMapping) MarshalJSON() ([]byte, error) {
	type alias BankNotificationMapping
	return json.Marshal(struct {
		alias
		AccountIdentifier string `json:"account_identifier"`
	}{alias: alias(row), AccountIdentifier: MaskBankAccountIdentifier(row.AccountIdentifier)})
}

func MaskBankAccountIdentifier(value string) string {
	value = strings.TrimSpace(value)
	if len(value) <= 4 {
		return value
	}
	return value[:2] + strings.Repeat("*", len(value)-4) + value[len(value)-2:]
}

type BankNotificationParse struct {
	Type              string
	Amount            int64
	AccountIdentifier string
}

var bankAmountPattern = regexp.MustCompile(`(?i)([+-]?)\s*([0-9][0-9.,]*)\s*(?:đ|vnd)(?:\s|$|[^[:alpha:]])`)
var bankAmountValuePattern = regexp.MustCompile(`^[0-9]+(?:[.,][0-9]{3})*$`)
var bankAccountPattern = regexp.MustCompile(`(?i)(?:tài khoản|tai khoan|tk|account)\s*[:#-]?\s*([0-9*]{4,})`)

// ParseBankNotification intentionally remains conservative. It chooses a
// signed amount first and otherwise requires explicit direction words; a
// balance-only notification is never silently imported as a transaction.
func ParseBankNotification(raw string) (BankNotificationParse, error) {
	text := strings.TrimSpace(raw)
	if text == "" || len(text) > 4096 {
		return BankNotificationParse{}, ErrBankNotificationImportInvalid
	}
	matches := bankAmountPattern.FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return BankNotificationParse{}, ErrBankNotificationAmbiguous
	}
	selected := matches[0]
	signedCount := 0
	for _, match := range matches {
		if match[1] == "+" || match[1] == "-" {
			signedCount++
			selected = match
		}
	}
	if signedCount > 1 || (signedCount == 0 && len(matches) != 1) {
		return BankNotificationParse{}, ErrBankNotificationAmbiguous
	}
	amount, err := parseBankAmount(selected[2])
	if err != nil || amount <= 0 || amount > MaxSafeMoneyAmount {
		return BankNotificationParse{}, ErrBankNotificationAmbiguous
	}
	lower := strings.ToLower(text)
	typeForImport := ""
	switch {
	case selected[1] == "-":
		typeForImport = TransactionTypeExpense
	case selected[1] == "+":
		typeForImport = TransactionTypeIncome
	case containsAny(lower, "thanh toán", "thanh toan", "chi ", "trừ", "tru ", "debit", "mua"):
		typeForImport = TransactionTypeExpense
	case containsAny(lower, "nhận", "nhan ", "nạp", "nap ", "cộng", "cong ", "credit"):
		typeForImport = TransactionTypeIncome
	default:
		return BankNotificationParse{}, ErrBankNotificationAmbiguous
	}
	account := ""
	if match := bankAccountPattern.FindStringSubmatch(text); len(match) == 2 {
		account = strings.TrimSpace(match[1])
	}
	return BankNotificationParse{Type: typeForImport, Amount: amount, AccountIdentifier: account}, nil
}

func parseBankAmount(raw string) (int64, error) {
	if !bankAmountValuePattern.MatchString(raw) {
		return 0, ErrBankNotificationAmbiguous
	}
	digits := strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, raw)
	if digits == "" {
		return 0, ErrBankNotificationAmbiguous
	}
	value, err := strconv.ParseInt(digits, 10, 64)
	if err != nil {
		return 0, ErrBankNotificationAmbiguous
	}
	return value, nil
}

func containsAny(value string, needles ...string) bool {
	for _, needle := range needles {
		if strings.Contains(value, needle) {
			return true
		}
	}
	return false
}

func BankNotificationSourceHash(sourceApplication, accountIdentifier, sourceText string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(sourceApplication) + "\x00" + strings.TrimSpace(accountIdentifier) + "\x00" + strings.TrimSpace(sourceText)))
	return hex.EncodeToString(sum[:])
}
