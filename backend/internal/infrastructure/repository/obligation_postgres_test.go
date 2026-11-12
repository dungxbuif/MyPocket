package repository

import (
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	contract "github.com/mypocket/backend/internal/repository"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestObligationLifecycleIsOwnerScopedAndVersioned(t *testing.T) {
	db, owner, foreign, wallet, category := obligationFixture(t)
	repo := NewObligationPostgresRepository(db)
	due, _ := entity.ParseCalendarDate("2026-12-31")
	row := &entity.Obligation{OwnerID: owner, Direction: entity.ObligationBorrowed, PrincipalAmount: 1_000, Counterparty: "A", DueOn: due}
	if err := repo.Create(owner, row); err != nil {
		t.Fatal(err)
	}
	if row.ID == "" || row.Version != 1 || row.RemainingAmount != 1_000 {
		t.Fatalf("created obligation = %+v", row)
	}
	if rows, err := repo.List(foreign); err != nil || len(rows) != 0 {
		t.Fatalf("foreign list = %+v, %v", rows, err)
	}

	repayment := obligationTransaction(t, db, owner, wallet, category, entity.TransactionTypeExpense, 400)
	linked, err := repo.LinkRepayment(owner, row.ID, repayment.ID)
	if err != nil || linked.RepaidAmount != 400 || linked.RemainingAmount != 600 {
		t.Fatalf("linked = %+v, %v", linked, err)
	}
	linked, err = repo.LinkRepayment(owner, row.ID, repayment.ID)
	if err != nil || linked.RepaidAmount != 400 {
		t.Fatalf("idempotent link = %+v, %v", linked, err)
	}

	if _, err = repo.Update(owner, row.ID, contract.ObligationUpdate{Direction: entity.ObligationBorrowed, PrincipalAmount: 300, Counterparty: "A", DueOn: due, ExpectedVersion: 1}); !errors.Is(err, contract.ErrObligationInvalid) {
		t.Fatalf("principal below repayments error = %v", err)
	}
	updated, err := repo.Update(owner, row.ID, contract.ObligationUpdate{Direction: entity.ObligationBorrowed, PrincipalAmount: 1_200, Counterparty: "B", DueOn: due, ExpectedVersion: 1})
	if err != nil || updated.Version != 2 || updated.Counterparty != "B" || updated.RemainingAmount != 800 {
		t.Fatalf("updated = %+v, %v", updated, err)
	}
	if _, err = repo.Update(owner, row.ID, contract.ObligationUpdate{Direction: entity.ObligationBorrowed, PrincipalAmount: 1_200, Counterparty: "C", DueOn: due, ExpectedVersion: 1}); !errors.Is(err, contract.ErrObligationConflict) {
		t.Fatalf("stale update error = %v", err)
	}
	if err = repo.Archive(foreign, row.ID, 2); !errors.Is(err, contract.ErrObligationNotFound) {
		t.Fatalf("foreign archive error = %v", err)
	}
	if err = repo.Archive(owner, row.ID, 1); !errors.Is(err, contract.ErrObligationConflict) {
		t.Fatalf("stale archive error = %v", err)
	}
	if err = repo.Archive(owner, row.ID, 2); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.LinkRepayment(owner, row.ID, repayment.ID); !errors.Is(err, contract.ErrObligationNotFound) {
		t.Fatalf("archived link error = %v", err)
	}
}

func TestObligationRepaymentRejectsWrongDirectionReuseSpecialRowsAndOverpayment(t *testing.T) {
	db, owner, _, wallet, category := obligationFixture(t)
	repo := NewObligationPostgresRepository(db)
	due, _ := entity.ParseCalendarDate("2026-12-31")
	borrowed := &entity.Obligation{OwnerID: owner, Direction: entity.ObligationBorrowed, PrincipalAmount: 500, Counterparty: "A", DueOn: due}
	lent := &entity.Obligation{OwnerID: owner, Direction: entity.ObligationLent, PrincipalAmount: 500, Counterparty: "B", DueOn: due}
	for _, row := range []*entity.Obligation{borrowed, lent} {
		if err := repo.Create(owner, row); err != nil {
			t.Fatal(err)
		}
	}
	expense := obligationTransaction(t, db, owner, wallet, category, entity.TransactionTypeExpense, 300)
	if _, err := repo.LinkRepayment(owner, borrowed.ID, expense.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.LinkRepayment(owner, lent.ID, expense.ID); !errors.Is(err, contract.ErrObligationRepayment) {
		t.Fatalf("reused repayment error = %v", err)
	}
	income := obligationTransaction(t, db, owner, wallet, category, entity.TransactionTypeIncome, 100)
	if _, err := repo.LinkRepayment(owner, borrowed.ID, income.ID); !errors.Is(err, contract.ErrObligationRepayment) {
		t.Fatalf("wrong direction error = %v", err)
	}
	over := obligationTransaction(t, db, owner, wallet, category, entity.TransactionTypeExpense, 201)
	if _, err := repo.LinkRepayment(owner, borrowed.ID, over.ID); !errors.Is(err, contract.ErrObligationRepayment) {
		t.Fatalf("overpayment error = %v", err)
	}
	transferID := uuid.NewString()
	special := obligationTransaction(t, db, owner, wallet, category, entity.TransactionTypeExpense, 1)
	if err := db.Model(special).Update("transfer_id", transferID).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := repo.LinkRepayment(owner, borrowed.ID, special.ID); !errors.Is(err, contract.ErrObligationRepayment) {
		t.Fatalf("special transaction error = %v", err)
	}
}

func obligationFixture(t *testing.T) (*gorm.DB, string, string, string, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated disposable TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner, foreign := uuid.NewString(), uuid.NewString()
	for _, id := range []string{owner, foreign} {
		if err = db.Create(&entity.User{ID: id, Email: id + "@obligation.test", GoogleSubject: id, Timezone: "UTC"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	wallet := entity.Wallet{ID: uuid.NewString(), OwnerID: owner, Name: "Debt test", Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND}
	if err = db.Create(&wallet).Error; err != nil {
		t.Fatal(err)
	}
	var category entity.Category
	if err = db.Where("is_system = true AND system_key = ?", "expense_general").First(&category).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = db.Where("owner_id IN ?", []string{owner, foreign}).Delete(&entity.ObligationRepayment{}).Error
		_ = db.Where("owner_id IN ?", []string{owner, foreign}).Delete(&entity.Obligation{}).Error
		_ = db.Where("owner_id IN ?", []string{owner, foreign}).Delete(&entity.Transaction{}).Error
		_ = db.Where("owner_id IN ?", []string{owner, foreign}).Delete(&entity.Wallet{}).Error
		_ = db.Where("id IN ?", []string{owner, foreign}).Delete(&entity.User{}).Error
	})
	return db, owner, foreign, wallet.ID, category.ID
}

func obligationTransaction(t *testing.T, db *gorm.DB, owner, wallet, category, kind string, amount int64) *entity.Transaction {
	t.Helper()
	row := &entity.Transaction{ID: uuid.NewString(), OwnerID: owner, WalletID: wallet, CategoryID: &category, Type: kind, Amount: amount, OccurredAt: time.Now().UTC(), IncludedInReports: false}
	if err := db.Create(row).Error; err != nil {
		t.Fatal(err)
	}
	return row
}
