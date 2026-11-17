package entity

import (
	"errors"
	"strings"
	"time"
)

type ObligationDirection string

const (
	ObligationBorrowed ObligationDirection = "borrowed"
	ObligationLent     ObligationDirection = "lent"
)

var (
	ErrObligationInvalid  = errors.New("invalid obligation")
	ErrObligationOverpaid = errors.New("obligation repayment exceeds principal")
)

type Obligation struct {
	ID              string              `json:"id" gorm:"primaryKey"`
	OwnerID         string              `json:"owner_id" gorm:"index;not null"`
	Direction       ObligationDirection `json:"direction" gorm:"not null"`
	PrincipalAmount int64               `json:"principal_amount" gorm:"not null"`
	Counterparty    string              `json:"counterparty" gorm:"not null"`
	DueOn           CalendarDate        `json:"due_on" gorm:"column:due_on;type:date;not null"`
	Note            string              `json:"note"`
	Version         int64               `json:"version" gorm:"not null;default:1"`
	ArchivedAt      *time.Time          `json:"-"`
	CreatedAt       time.Time           `json:"created_at"`
	UpdatedAt       time.Time           `json:"updated_at"`
	RepaidAmount    int64               `json:"repaid_amount" gorm:"-"`
	RemainingAmount int64               `json:"remaining_amount" gorm:"-"`
	// RepaymentTransactionIDs is a read-only projection used by clients to
	// avoid presenting a transaction that is already linked to an obligation.
	// It is never persisted on the obligation row.
	RepaymentTransactionIDs []string `json:"repayment_transaction_ids,omitempty" gorm:"-"`
}

func (o *Obligation) Validate() error {
	if o == nil || strings.TrimSpace(o.OwnerID) == "" ||
		(o.Direction != ObligationBorrowed && o.Direction != ObligationLent) ||
		o.PrincipalAmount <= 0 || o.PrincipalAmount > MaxSafeMoneyAmount ||
		strings.TrimSpace(o.Counterparty) == "" || o.DueOn.IsZero() {
		return ErrObligationInvalid
	}
	o.OwnerID = strings.TrimSpace(o.OwnerID)
	o.Counterparty = strings.TrimSpace(o.Counterparty)
	o.Note = strings.TrimSpace(o.Note)
	return nil
}

func (o *Obligation) SetRepaidAmount(repaid int64) error {
	if o == nil || repaid < 0 {
		return ErrObligationInvalid
	}
	if repaid > o.PrincipalAmount {
		return ErrObligationOverpaid
	}
	o.RepaidAmount = repaid
	o.RemainingAmount = o.PrincipalAmount - repaid
	return nil
}

type ObligationRepayment struct {
	ObligationID  string    `json:"obligation_id" gorm:"primaryKey"`
	OwnerID       string    `json:"owner_id" gorm:"index;not null"`
	TransactionID string    `json:"transaction_id" gorm:"primaryKey"`
	CreatedAt     time.Time `json:"created_at"`
}
