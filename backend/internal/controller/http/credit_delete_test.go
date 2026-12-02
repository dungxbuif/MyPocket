package httpapi

import (
	"errors"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/entity"
	postgresrepo "github.com/mypocket/backend/internal/infrastructure/repository"
	"github.com/mypocket/backend/internal/repository"
)

// Deleting a credit entry removes that row; deleting a payment removes both of its legs.
func TestDeleteCreditEntryAndPayment(t *testing.T) {
	f := newCreditHTTPFixture(t)
	repo := postgresrepo.NewTransactionPostgresRepository(f.db).(repository.CreditRepository)
	count := func() (n int64) {
		if err := f.db.Model(&entity.Transaction{}).Where("owner_id = ?", f.owner).Count(&n).Error; err != nil {
			t.Fatal(err)
		}
		return n
	}
	start := count()
	category := f.category
	entry, err := repo.CreateCreditEntry(f.owner, repository.CreditEntryInput{WalletID: f.card, Kind: entity.CreditKindPurchase, CategoryID: &category, Amount: 5000, OccurredAt: time.Now()})
	if err != nil {
		t.Fatal(err)
	}
	pair, err := repo.CreateCreditPayment(f.owner, f.card, f.wallet, 2000, time.Now(), nil)
	if err != nil || len(pair) != 2 {
		t.Fatalf("payment: %v %d", err, len(pair))
	}
	if count() != start+3 {
		t.Fatalf("expected 3 new rows, got %d", count()-start)
	}
	var paymentCard string
	for _, row := range pair {
		if row.WalletID == f.card {
			paymentCard = row.ID
		}
	}
	deleted, err := repo.DeleteCreditEntry(f.owner, f.card, paymentCard)
	if err != nil || len(deleted) != 2 {
		t.Fatalf("payment delete: %v %v", err, deleted)
	}
	if deleted, err := repo.DeleteCreditEntry(f.owner, f.card, entry.ID); err != nil || len(deleted) != 1 {
		t.Fatalf("entry delete: %v %v", err, deleted)
	}
	if count() != start {
		t.Fatalf("rows left behind: %d", count()-start)
	}
	if _, err := repo.DeleteCreditEntry(f.owner, f.card, entry.ID); !errors.Is(err, repository.ErrCreditEntryNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	// An ordinary row of the owner is not a credit entry.
	if _, err := repo.DeleteCreditEntry(f.owner, f.wallet, "00000000-0000-0000-0000-000000000000"); !errors.Is(err, repository.ErrCreditEntryNotFound) {
		t.Fatalf("unknown id: %v", err)
	}
}
