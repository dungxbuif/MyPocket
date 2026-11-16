package repository

import (
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

var (
	ErrBankImportConflict          = errors.New("bank notification import request conflicts with an existing request")
	ErrBankImportNotFound          = errors.New("bank notification import not found")
	ErrBankImportMappingInvalid    = errors.New("bank notification mapping is invalid")
	ErrBankImportWalletInvalid     = errors.New("bank notification wallet is invalid")
	ErrBankImportCategoryInvalid   = errors.New("bank notification category is invalid")
	ErrBankImportStateConflict     = errors.New("bank notification import is not awaiting review")
	ErrBankImportAutomaticDisabled = errors.New("automatic bank notification import is disabled")
)

// BankNotificationRetentionRepository is implemented by the durable store so
// the worker can remove expired raw notification bodies without exposing a
// second application-level cleanup path.
type BankNotificationRetentionRepository interface {
	PurgeExpiredBankNotificationSources(now time.Time, limit int) (int64, error)
}

type BankNotificationImportInput struct {
	RequestID         string
	SourceApplication string
	AccountIdentifier string
	NotificationText  string
	Mode              string
	WalletID          *string
	CategoryID        *string
	IncludedInReports *bool
	OccurredAt        *time.Time
}

type BankNotificationImportRepository interface {
	SubmitBankNotification(ownerID string, input BankNotificationImportInput, idempotencyKey, requestHash string) (*entity.BankNotificationImport, bool, error)
	ListBankNotificationImports(ownerID string, limit int) ([]entity.BankNotificationImport, error)
	ApproveBankNotification(ownerID, importID string, walletID, categoryID *string, includedInReports *bool, idempotencyKey, requestHash string) (*entity.BankNotificationImport, bool, error)
	RejectBankNotification(ownerID, importID string) (*entity.BankNotificationImport, error)
	ListBankNotificationMappings(ownerID string) ([]entity.BankNotificationMapping, error)
	UpsertBankNotificationMapping(ownerID string, mapping entity.BankNotificationMapping) (*entity.BankNotificationMapping, error)
	DeleteBankNotificationMapping(ownerID, mappingID string) error
}
