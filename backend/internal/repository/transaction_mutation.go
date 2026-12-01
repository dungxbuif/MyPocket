package repository

import (
	"encoding/json"
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
)

const TransactionMutationCompleted = "completed"

var (
	ErrClientIDConflict = errors.New("client supplied id already exists")
	ErrMutationConflict = errors.New("idempotency key payload conflict")
	ErrMutationPending  = errors.New("idempotency mutation is pending")
	ErrMutationInvalid  = errors.New("invalid idempotent create mutation")
)

// TransactionCreateMutationRepository is the durable create boundary for the
// offline client. Callers hash the canonical request, excluding generated IDs.
// Both the financial write and replay envelope commit or roll back together.
type TransactionCreateMutationRepository interface {
	ReplayCreateReceipt(ownerID, operation, idempotencyKey, requestHash string) (json.RawMessage, bool, error)
	CreateIdempotent(transaction *entity.Transaction, idempotencyKey, requestHash string) (*entity.Transaction, bool, error)
	CreateTransferIdempotent(ownerID string, source, destination *entity.Transaction, idempotencyKey, requestHash string) ([]entity.Transaction, bool, error)
}

// VersionedWriter is the set of version-checked writes that may run inside a receipt.
type VersionedWriter interface {
	UpdateWithVersion(ownerID, id string, expectedVersion int64, updates map[string]any) (*entity.Transaction, error)
	DeleteWithVersion(ownerID, id string, expectedVersion int64) error
	CreateAdjustment(transaction *entity.Transaction) error
	LinkTravelWithVersion(ownerID, id string, eventID *string, expectedVersion int64) (*entity.Transaction, error)
	UpdateTransferWithVersion(ownerID, transferID string, expectedVersion int64, updates TransferUpdate) ([]entity.Transaction, error)
	DeleteTransferWithVersion(ownerID, transferID string, expectedVersion int64) ([]entity.Transaction, error)
	CreateCreditEntry(ownerID string, input CreditEntryInput) (*entity.Transaction, error)
	CreateCreditPayment(ownerID, creditWalletID, sourceWalletID string, amount int64, occurredAt time.Time, note *string) ([]entity.Transaction, error)
}

// MutationReceiptRepository commits a financial write and its replay envelope together.
// ReplayReceipt is consulted before any validation that depends on mutable rows, so a
// repeated request still succeeds after the row changed or disappeared.
type MutationReceiptRepository interface {
	ReplayReceipt(ownerID, operation, idempotencyKey, requestHash string) (json.RawMessage, bool, error)
	ApplyWithReceipt(ownerID, operation, idempotencyKey, requestHash string, apply func(VersionedWriter) (any, error)) (json.RawMessage, bool, error)
}

// TransferMutationRepository adds durable replay protection to transfer
// mutations without widening the ordinary transaction repository contract.
type TransferMutationRepository interface {
	UpdateTransferIdempotent(ownerID, transferID string, updates TransferUpdate, idempotencyKey, requestHash string) ([]entity.Transaction, bool, error)
	DeleteTransferIdempotent(ownerID, transferID, idempotencyKey, requestHash string) (bool, error)
}
