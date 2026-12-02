package repository

import (
	"errors"

	"github.com/mypocket/backend/internal/entity"
)

var (
	ErrObligationInvalid   = errors.New("invalid obligation")
	ErrObligationNotFound  = errors.New("obligation not found")
	ErrObligationConflict  = errors.New("obligation version conflict")
	ErrObligationRepayment = errors.New("invalid obligation repayment")
)

const ObligationCreateOperation = "obligation.create"

type ObligationUpdate struct {
	Direction       entity.ObligationDirection
	PrincipalAmount int64
	Counterparty    string
	DueOn           entity.CalendarDate
	Note            string
	ExpectedVersion int64
}

type ObligationRepository interface {
	List(ownerID string) ([]entity.Obligation, error)
	// ListArchived returns the archived (settled or put away) obligations with their repayment history.
	ListArchived(ownerID string) ([]entity.Obligation, error)
	Create(ownerID string, obligation *entity.Obligation) error
	CreateIdempotent(ownerID string, obligation *entity.Obligation, idempotencyKey, requestHash string) (*entity.Obligation, bool, error)
	Update(ownerID, id string, update ObligationUpdate) (*entity.Obligation, error)
	Archive(ownerID, id string, expectedVersion int64) error
	LinkRepayment(ownerID, obligationID, transactionID string) (*entity.Obligation, error)
	// UnlinkRepayment removes the link only; the transaction stays in the ledger.
	UnlinkRepayment(ownerID, obligationID, transactionID string) (*entity.Obligation, error)
}
