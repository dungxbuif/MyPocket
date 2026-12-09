package repository

import (
	"database/sql"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// The per-transaction reminder persistence contract (ADR-033): the financial
// write and the queue row change in one database transaction. The instants
// below are far from the wall clock so the past/future classification is
// stable for any realistic test run. No amounts or notes are stored in the
// queue rows, and these tests print none.
var (
	transactionReminderPastInstant    = time.Date(2020, 1, 1, 8, 0, 0, 0, time.UTC)
	transactionReminderFutureInstant  = time.Date(2035, 6, 1, 1, 0, 0, 0, time.UTC)
	transactionReminderFutureInstant2 = time.Date(2035, 6, 3, 9, 30, 0, 0, time.UTC)
)

type transactionReminderFixture struct {
	db   *gorm.DB
	repo *TransactionPostgresRepository
	a, b string
}

func openTransactionReminderFixture(t *testing.T) *transactionReminderFixture {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	fixture := &transactionReminderFixture{db: db, repo: &TransactionPostgresRepository{db: db}}
	fixture.a, fixture.b = uuid.NewString(), uuid.NewString()
	var expenseCategory entity.Category
	if err := db.Where("is_system = ? AND system_key = ?", true, "expense_general").First(&expenseCategory).Error; err != nil {
		t.Fatal(err)
	}
	for _, owner := range []string{fixture.a, fixture.b} {
		if err := db.Create(&entity.User{ID: owner, Email: owner + "@reminder.test", GoogleSubject: owner, Timezone: "Asia/Ho_Chi_Minh"}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&entity.Wallet{ID: uuid.NewString(), OwnerID: owner, Name: "Ví nhắc nhở", Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND}).Error; err != nil {
			t.Fatal(err)
		}
	}
	var wallets []entity.Wallet
	if err := db.Where("owner_id IN ?", []string{fixture.a, fixture.b}).Find(&wallets).Error; err != nil || len(wallets) != 2 {
		t.Fatalf("fixture wallets=%d err=%v", len(wallets), err)
	}
	t.Cleanup(func() {
		for _, owner := range []string{fixture.a, fixture.b} {
			db.Exec("DELETE FROM transaction_reminder_jobs WHERE owner_id = ?", owner)
			db.Where("owner_id = ?", owner).Delete(&entity.Transaction{})
			db.Where("owner_id = ?", owner).Delete(&entity.Wallet{})
			db.Where("id = ?", owner).Delete(&entity.User{})
		}
	})
	return fixture
}

func (f *transactionReminderFixture) wallet(owner string) entity.Wallet {
	var wallet entity.Wallet
	if err := f.db.Where("owner_id = ?", owner).First(&wallet).Error; err != nil {
		panic(err)
	}
	return wallet
}

func (f *transactionReminderFixture) category() entity.Category {
	var category entity.Category
	if err := f.db.Where("is_system = ? AND system_key = ?", true, "expense_general").First(&category).Error; err != nil {
		panic(err)
	}
	return category
}

func (f *transactionReminderFixture) newTransaction(owner string, remindAt *time.Time) *entity.Transaction {
	category := f.category()
	return &entity.Transaction{
		ID: uuid.NewString(), OwnerID: owner, WalletID: f.wallet(owner).ID,
		CategoryID: &category.ID, Type: entity.TransactionTypeExpense, Amount: 1000,
		OccurredAt: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC), RemindAt: remindAt,
	}
}

type transactionReminderJobRow struct {
	ID               string
	OwnerID          string
	TransactionID    string
	ReminderRevision int64
	RemindAt         time.Time
	State            string
	Attempts         int
	AvailableAt      time.Time
	LastError        string
}

func (f *transactionReminderFixture) jobs(owners ...string) []transactionReminderJobRow {
	rows := make([]transactionReminderJobRow, 0)
	err := f.db.Raw(`
		SELECT id, owner_id, transaction_id, reminder_revision,
		       remind_at, state, attempts, available_at, last_error
		FROM transaction_reminder_jobs
		WHERE owner_id IN ?
		ORDER BY created_at ASC, id ASC`, owners).Scan(&rows).Error
	if err != nil {
		return nil
	}
	return rows
}

func (f *transactionReminderFixture) activeJobs(owners ...string) []transactionReminderJobRow {
	active := make([]transactionReminderJobRow, 0)
	for _, row := range f.jobs(owners...) {
		switch row.State {
		case "pending", "processing", "retry":
			active = append(active, row)
		}
	}
	return active
}

func (f *transactionReminderFixture) activeCount(owners ...string) int {
	return len(f.activeJobs(owners...))
}

func (f *transactionReminderFixture) update(owner, id string, expectedVersion int64, updates map[string]any) (*entity.Transaction, error) {
	return f.repo.UpdateWithVersion(owner, id, expectedVersion, updates)
}

func TestTransactionReminderCreateSchedulesExactlyOneFutureJob(t *testing.T) {
	f := openTransactionReminderFixture(t)
	transaction := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(transaction); err != nil {
		t.Fatal(err)
	}
	// The stored instant stays on the ledger row for native compatibility.
	var storedRemindAt *time.Time
	if err := f.db.Raw("SELECT remind_at FROM transactions WHERE id = ?", transaction.ID).Scan(&storedRemindAt).Error; err != nil || storedRemindAt == nil {
		t.Fatalf("transaction remind_at=%v err=%v", storedRemindAt, err)
	} else if !storedRemindAt.UTC().Equal(transactionReminderFutureInstant) {
		t.Fatalf("stored remind_at=%v", storedRemindAt.UTC())
	}
	rows := f.jobs(f.a)
	if len(rows) != 1 {
		t.Fatalf("expected one job, got %+v", rows)
	}
	job := rows[0]
	if job.OwnerID != f.a || job.TransactionID != transaction.ID || job.ReminderRevision != 1 ||
		!job.RemindAt.UTC().Equal(transactionReminderFutureInstant) || job.State != "pending" ||
		job.Attempts != 0 || !job.AvailableAt.UTC().Equal(transactionReminderFutureInstant) || job.LastError != "" {
		t.Fatalf("unexpected job %+v", job)
	}
	// A create without a reminder never enqueues anything.
	plain := f.newTransaction(f.a, nil)
	if err := f.repo.Create(plain); err != nil {
		t.Fatal(err)
	}
	if f.activeCount(f.a) != 1 || f.jobs(f.a)[0].TransactionID != transaction.ID {
		t.Fatalf("plain create changed jobs=%+v", f.jobs(f.a))
	}
}

func TestTransactionReminderQueueMissingFailsTheFinancialWrite(t *testing.T) {
	f := openTransactionReminderFixture(t)
	var queueError error
	_ = f.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL search_path TO pg_temp").Error; err != nil {
			return err
		}
		queueError = syncTransactionReminderJob(tx, f.a, uuid.NewString(), nil, 1, time.Now().UTC())
		return queueError
	})
	if queueError == nil {
		t.Fatal("a missing reminder queue must fail closed inside the financial write")
	}
}

func TestTransactionReminderCreateIdempotentReplayAddsNoSecondJob(t *testing.T) {
	f := openTransactionReminderFixture(t)
	item := f.newTransaction(f.a, &transactionReminderFutureInstant)
	key, hash := uuid.NewString(), uuid.NewString()
	created, replayed, err := f.repo.CreateIdempotent(item, key, hash)
	if err != nil || replayed || created == nil {
		t.Fatalf("create replayed=%v err=%v", replayed, err)
	}
	if jobs := f.jobs(f.a); len(jobs) != 1 {
		t.Fatalf("expected one job after create, got %+v", jobs)
	}
	// A replay of a committed create receipt must not touch the queue.
	again, replayed, err := f.repo.CreateIdempotent(f.newTransaction(f.a, &transactionReminderFutureInstant), key, hash)
	if err != nil || !replayed || again == nil {
		t.Fatalf("replay replayed=%v err=%v", replayed, err)
	}
	if again.ID != created.ID {
		t.Fatalf("replay must return the committed row %q, got %q", created.ID, again.ID)
	}
	rows := f.jobs(f.a)
	if len(rows) != 1 || rows[0].TransactionID != created.ID || rows[0].State != "pending" || rows[0].Attempts != 0 {
		t.Fatalf("replay changed the queue=%+v", rows)
	}
	// Neither a new key pushing the identical instant nor a re-apply after the
	// delivery went terminal may re-enable or reset that delivery.
	if err := f.db.Exec("UPDATE transaction_reminder_jobs SET state = 'sent', attempts = 2, sent_at = now() WHERE transaction_id = ?", created.ID).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := f.update(f.a, created.ID, 1, map[string]any{"amount": int64(2000), "remind_at": &transactionReminderFutureInstant}); err != nil {
		t.Fatal(err)
	}
	rows = f.jobs(f.a)
	if len(rows) != 1 || rows[0].State != "sent" || rows[0].Attempts != 2 {
		t.Fatalf("terminal delivery was reset or duplicated=%+v", rows)
	}
}

func TestTransactionReminderOmittedReminderEditPreservesTheJob(t *testing.T) {
	f := openTransactionReminderFixture(t)
	transaction := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(transaction); err != nil {
		t.Fatal(err)
	}
	before := f.jobs(f.a)
	updated, err := f.update(f.a, transaction.ID, 1, map[string]any{"amount": int64(4500), "note": nil})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Version != 2 {
		t.Fatalf("expected version bump, got %d", updated.Version)
	}
	if rows := f.jobs(f.a); len(rows) != 1 {
		t.Fatalf("omitted reminder must not touch the queue=%+v", rows)
	} else {
		after := rows[0]
		if after.State != before[0].State || after.ReminderRevision != before[0].ReminderRevision ||
			after.RemindAt.Format(time.RFC3339Nano) != before[0].RemindAt.Format(time.RFC3339Nano) ||
			after.Attempts != before[0].Attempts || after.LastError != before[0].LastError {
			t.Fatalf("job changed without a reminder write: before=%+v after=%+v", before[0], after)
		}
	}
}

func TestTransactionReminderRescheduleAndClearCancelAtomically(t *testing.T) {
	f := openTransactionReminderFixture(t)
	transaction := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(transaction); err != nil {
		t.Fatal(err)
	}
	updated, err := f.update(f.a, transaction.ID, 1, map[string]any{"remind_at": &transactionReminderFutureInstant2})
	if err != nil {
		t.Fatal(err)
	}
	rows := f.jobs(f.a)
	if len(rows) != 2 {
		t.Fatalf("reschedule must retire and replace, got %+v", rows)
	}
	if rows[0].State != "cancelled" || rows[0].LastError != "rescheduled" || !rows[0].RemindAt.UTC().Equal(transactionReminderFutureInstant) {
		t.Fatalf("original job not retired: %+v", rows[0])
	}
	if rows[1].State != "pending" || rows[1].ReminderRevision != updated.Version ||
		!rows[1].RemindAt.UTC().Equal(transactionReminderFutureInstant2) || rows[1].TransactionID != transaction.ID {
		t.Fatalf("replacement job wrong: %+v", rows[1])
	}
	if f.activeCount(f.a) != 1 {
		t.Fatalf("expected exactly one active job, got %+v", rows)
	}
	// Clearing omits nothing: an explicit null reminder cancels the active job.
	if _, err := f.update(f.a, transaction.ID, updated.Version, map[string]any{"remind_at": nil}); err != nil {
		t.Fatal(err)
	}
	rows = f.jobs(f.a)
	if len(rows) != 2 || f.activeCount(f.a) != 0 {
		t.Fatalf("clear must cancel without adding rows=%+v", rows)
	}
	if rows[1].State != "cancelled" || rows[1].LastError != "reminder_cleared" {
		t.Fatalf("active job not cancelled by clear: %+v", rows[1])
	}
	var cleared sql.NullTime
	if err := f.db.Raw("SELECT remind_at FROM transactions WHERE id = ?", transaction.ID).Scan(&cleared).Error; err != nil || cleared.Valid {
		t.Fatalf("clear must write null remind_at, got %v err=%v", cleared, err)
	}
}

func TestTransactionReminderPastInstantIsStoredButNeverQueued(t *testing.T) {
	f := openTransactionReminderFixture(t)
	transaction := f.newTransaction(f.a, &transactionReminderPastInstant)
	if err := f.repo.Create(transaction); err != nil {
		t.Fatal(err)
	}
	if rows := f.jobs(f.a); len(rows) != 0 {
		t.Fatalf("past instant must not create a job=%+v", rows)
	}
	var stored *time.Time
	if err := f.db.Raw("SELECT remind_at FROM transactions WHERE id = ?", transaction.ID).Scan(&stored).Error; err != nil || stored == nil || !stored.UTC().Equal(transactionReminderPastInstant) {
		t.Fatalf("past instant must stay stored for native compatibility: %v err=%v", stored, err)
	}
	// Rescheduling an active job to a past instant must retire it, not send it.
	rescheduled := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(rescheduled); err != nil {
		t.Fatal(err)
	}
	if _, err := f.update(f.a, rescheduled.ID, 1, map[string]any{"remind_at": &transactionReminderPastInstant}); err != nil {
		t.Fatal(err)
	}
	rows := f.jobs(f.a)
	if len(rows) != 1 || rows[0].State != "cancelled" || rows[0].LastError != "reminder_in_past" {
		t.Fatalf("past reschedule must cancel the active job=%+v", rows)
	}
}

func TestTransactionReminderDeleteAndBulkDeleteCancelTheJob(t *testing.T) {
	f := openTransactionReminderFixture(t)
	first := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(first); err != nil {
		t.Fatal(err)
	}
	if f.activeCount(f.a) != 1 {
		t.Fatalf("expected one active job before delete")
	}
	if err := f.repo.DeleteWithVersion(f.a, first.ID, 1); err != nil {
		t.Fatal(err)
	}
	if rows := f.jobs(f.a); len(rows) != 0 {
		t.Fatalf("delete must remove the job atomically=%+v", rows)
	}
	second := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(second); err != nil {
		t.Fatal(err)
	}
	if f.activeCount(f.a) != 1 {
		t.Fatalf("expected one active job before bulk delete")
	}
	if err := f.repo.BulkDelete(f.a, []string{second.ID}); err != nil {
		t.Fatal(err)
	}
	if rows := f.jobs(f.a); len(rows) != 0 {
		t.Fatalf("bulk delete must remove the job atomically=%+v", rows)
	}
}

func TestTransactionReminderOwnerIsolation(t *testing.T) {
	f := openTransactionReminderFixture(t)
	owned := f.newTransaction(f.a, &transactionReminderFutureInstant)
	if err := f.repo.Create(owned); err != nil {
		t.Fatal(err)
	}
	// A foreign owner cannot see the row, so it cannot reschedule or cancel
	// the reminder job either.
	if _, err := f.update(f.b, owned.ID, 1, map[string]any{"remind_at": nil}); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("foreign update err=%v", err)
	}
	// DeleteWithVersion reports the miss through a lookup after the delete
	// affects no rows; the not-found error proves the row was never visible.
	if err := f.repo.DeleteWithVersion(f.b, owned.ID, 1); err == nil || !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("foreign delete err=%v", err)
	}
	if rows := f.jobs(f.b); len(rows) != 0 {
		t.Fatalf("foreign owner has jobs=%+v", rows)
	}
	if rows := f.jobs(f.a); len(rows) != 1 || rows[0].State != "pending" || rows[0].OwnerID != f.a {
		t.Fatalf("owner A job must stay pending and owner-scoped=%+v", rows)
	}
	// The other owner's own reminder gets its own job and never touches A's.
	foreign := f.newTransaction(f.b, &transactionReminderFutureInstant2)
	if err := f.repo.Create(foreign); err != nil {
		t.Fatal(err)
	}
	if jobs := f.jobs(f.a, f.b); len(jobs) != 2 {
		t.Fatalf("expected one job per owner, got %+v", jobs)
	}
	if f.activeCount(f.a) != 1 || f.activeCount(f.b) != 1 || f.jobs(f.b)[0].OwnerID != f.b {
		t.Fatalf("jobs must stay owner-isolated: a=%+v b=%+v", f.jobs(f.a), f.jobs(f.b))
	}
}
