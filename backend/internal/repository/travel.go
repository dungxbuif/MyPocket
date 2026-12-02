package repository

import (
	"errors"

	"github.com/mypocket/backend/internal/entity"
)

var (
	ErrTravelInvalid     = errors.New("invalid travel event")
	ErrTravelNotFound    = errors.New("travel event not found")
	ErrTravelTransaction = errors.New("invalid travel transaction link")
	// ErrTravelConflict: a client supplied id already names a different event.
	ErrTravelConflict = errors.New("travel event id already in use")
	// ErrTravelCompleted: the event was completed, so it cannot be switched on until reopened.
	ErrTravelCompleted = errors.New("travel event is completed")
)

type TravelUpdate struct {
	Name        string
	Context     *string
	StartsOn    *entity.CalendarDate
	EndsOn      *entity.CalendarDate
	WalletID    *string
	WalletIDSet bool
	IconKey     *string
	IconKeySet  bool
}

// TravelLedger is the trip detail: the event, its totals and its transactions.
type TravelLedger struct {
	Event        entity.TravelEvent   `json:"event"`
	IncomeTotal  int64                `json:"income_total"`
	ExpenseTotal int64                `json:"expense_total"`
	Transactions []entity.Transaction `json:"transactions"`
}

type TravelRepository interface {
	List(ownerID string) ([]entity.TravelEvent, error)
	Find(ownerID, id string) (*entity.TravelEvent, error)
	Active(ownerID string) (*entity.TravelEvent, error)
	EligibleActive(ownerID, walletID string) ([]entity.TravelEvent, error)
	Create(ownerID string, event *entity.TravelEvent) error
	Update(ownerID, id string, updates TravelUpdate) (*entity.TravelEvent, error)
	Delete(ownerID, id string) error
	Ledger(ownerID, id string) (*TravelLedger, error)
	SetCompleted(ownerID, id string, completed bool) (*entity.TravelEvent, error)
	SetActive(ownerID, id string, active bool) (*entity.TravelEvent, error)
	LinkTransaction(ownerID, transactionID string, eventID *string) (*entity.Transaction, error)
}
