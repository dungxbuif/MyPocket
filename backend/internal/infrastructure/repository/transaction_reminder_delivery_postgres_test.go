package repository

import (
	"context"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	domain "github.com/mypocket/backend/internal/repository"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// Worker-facing per-transaction reminder delivery contract (ADR-033): due
// claims are leased with FOR UPDATE SKIP LOCKED inside the fixed 15-minute
// lateness window, every mutation is fenced by the exact job ID and lease,
// and delivery only reaches currently active subscriptions of the current
// transaction owner. The distant fixed instants below keep the window
// classification deterministic regardless of the wall clock. Tests never
// store or print transaction notes, amounts or push key material.
var (
	trrNow         = time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	trrDue         = trrNow.Add(-3 * time.Minute)
	trrDueLater    = trrNow.Add(-2 * time.Minute)
	trrLate        = trrNow.Add(-30 * time.Minute)
	trrFuture      = trrNow.Add(10 * time.Minute)
	trrWindowEnd   = trrDue.Add(15 * time.Minute)
	trrReschedule  = time.Date(2035, 6, 1, 1, 0, 0, 0, time.UTC)
	trrLateness    = 15 * time.Minute
	trrFarExceeded = trrNow.Add(20 * time.Minute)
)

type trrFixture struct {
	t    *testing.T
	db   *gorm.DB
	repo domain.TransactionReminderDeliveryRepository
	txs  *TransactionPostgresRepository
	subs *DailyReminderPostgresRepository
	a, b string
}

func openTransactionReminderDeliveryFixture(t *testing.T) *trrFixture {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	fixture := &trrFixture{
		t: t, db: db, txs: &TransactionPostgresRepository{db: db},
		subs: NewDailyReminderPostgresRepository(db),
	}
	fixture.repo = NewTransactionReminderDeliveryPostgresRepository(db)
	fixture.a, fixture.b = uuid.NewString(), uuid.NewString()
	var expenseCategory entity.Category
	if err := db.Where("is_system = ? AND system_key = ?", true, "expense_general").First(&expenseCategory).Error; err != nil {
		t.Fatal(err)
	}
	for _, owner := range []string{fixture.a, fixture.b} {
		if err := db.Create(&entity.User{ID: owner, Email: owner + "@reminder-delivery.test", GoogleSubject: owner, Timezone: "Asia/Ho_Chi_Minh"}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&entity.Wallet{ID: uuid.NewString(), OwnerID: owner, Name: "Ví nhắc nhở", Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND}).Error; err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		for _, owner := range []string{fixture.a, fixture.b} {
			db.Exec("DELETE FROM transaction_reminder_jobs WHERE owner_id = ?", owner)
			db.Where("owner_id = ?", owner).Delete(&entity.Transaction{})
			db.Where("owner_id = ?", owner).Delete(&entity.Wallet{})
		}
		db.Where("owner_id IN ?", []string{fixture.a, fixture.b}).Delete(&entity.WebPushSubscription{})
		db.Where("id IN ?", []string{fixture.a, fixture.b}).Delete(&entity.User{})
	})
	return fixture
}

func (f *trrFixture) wallet(owner string) entity.Wallet {
	var wallet entity.Wallet
	if err := f.db.Where("owner_id = ?", owner).First(&wallet).Error; err != nil {
		panic(err)
	}
	return wallet
}

func (f *trrFixture) category() entity.Category {
	var category entity.Category
	if err := f.db.Where("is_system = ? AND system_key = ?", true, "expense_general").First(&category).Error; err != nil {
		panic(err)
	}
	return category
}

// newTransaction creates a real ordinary transaction without a reminder so
// none of the write-path queue synchronization runs; due jobs are seeded
// explicitly because repository-level tests need exact instants the write
// path would classify as past.
func (f *trrFixture) newTransaction(owner string) *entity.Transaction {
	category := f.category()
	return &entity.Transaction{
		ID: uuid.NewString(), OwnerID: owner, WalletID: f.wallet(owner).ID,
		CategoryID: &category.ID, Type: entity.TransactionTypeExpense, Amount: 1000,
		OccurredAt: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC),
	}
}

// seedJob inserts one queue row for an existing transaction, optionally
// parking the transaction instant so RecheckTransactionReminder sees the
// state under test.
func (f *trrFixture) seedJob(owner, transactionID string, remindAt time.Time, state string, attempts int, availableAt time.Time, leaseUntil *time.Time) string {
	f.t.Helper()
	id := uuid.NewString()
	row := &entity.TransactionReminderJob{
		ID: id, OwnerID: owner, TransactionID: transactionID,
		ReminderRevision: 1, RemindAt: remindAt, State: state,
		Attempts: attempts, AvailableAt: availableAt, LeaseUntil: leaseUntil,
		CreatedAt: remindAt, UpdatedAt: remindAt,
	}
	if err := f.db.Create(row).Error; err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f *trrFixture) dueTransaction(owner string, remindAt time.Time) (*entity.Transaction, string) {
	f.t.Helper()
	transaction := f.newTransaction(owner)
	if err := f.txs.Create(transaction); err != nil {
		f.t.Fatal(err)
	}
	if err := f.db.Exec("UPDATE transactions SET remind_at = ? WHERE id = ?", remindAt, transaction.ID).Error; err != nil {
		f.t.Fatal(err)
	}
	return transaction, f.seedJob(owner, transaction.ID, remindAt, entity.TransactionReminderJobPending, 0, remindAt, nil)
}

func (f *trrFixture) jobRow(jobID string) entity.TransactionReminderJob {
	f.t.Helper()
	var row entity.TransactionReminderJob
	if err := f.db.Where("id = ?", jobID).Take(&row).Error; err != nil {
		f.t.Fatal(err)
	}
	return row
}

func (f *trrFixture) targetRows(jobID string) []entity.TransactionReminderTarget {
	f.t.Helper()
	rows := make([]entity.TransactionReminderTarget, 0)
	if err := f.db.Where("job_id = ?", jobID).Order("subscription_id ASC").Find(&rows).Error; err != nil {
		f.t.Fatal(err)
	}
	return rows
}

func (f *trrFixture) subscribe(owner, endpoint string, at time.Time) *entity.WebPushSubscription {
	f.t.Helper()
	subscription := &entity.WebPushSubscription{
		ID: uuid.NewString(), OwnerID: owner, Endpoint: endpoint,
		EndpointHost: "fcm.googleapis.com", P256DHKey: "p256dh", AuthKey: "auth",
		CreatedAt: at, UpdatedAt: at,
	}
	if err := f.subs.UpsertSubscription(context.Background(), subscription); err != nil {
		f.t.Fatal(err)
	}
	var stored entity.WebPushSubscription
	if err := f.db.Where("endpoint = ? AND revoked_at IS NULL", endpoint).Order("updated_at DESC").Take(&stored).Error; err != nil {
		f.t.Fatal(err)
	}
	return &stored
}

func (f *trrFixture) activeSubscription(endpoint string) *entity.WebPushSubscription {
	f.t.Helper()
	var stored entity.WebPushSubscription
	if err := f.db.Where("endpoint = ? AND revoked_at IS NULL", endpoint).Take(&stored).Error; err != nil {
		f.t.Fatal(err)
	}
	return &stored
}

func (f *trrFixture) claim(now time.Time, limit int, lease time.Duration) []domain.TransactionReminderDeliveryJob {
	f.t.Helper()
	jobs, err := f.repo.ClaimDueTransactionReminders(context.Background(), now, trrLateness, limit, lease)
	if err != nil {
		f.t.Fatal(err)
	}
	return jobs
}

func TestTransactionReminderDeliveryClaimOnlyInsideLatenessWindow(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	_, dueFirst := f.dueTransaction(f.a, trrDue)
	_, crashed := f.dueTransaction(f.a, trrDueLater)
	_, late := f.dueTransaction(f.a, trrLate)
	_, future := f.dueTransaction(f.a, trrFuture)
	// A worker that crashed mid-flight leaves a processing row with an
	// unexpired-at-claim-time lease: at trrNow it is still locked, later it
	// is reclaimable, and once the window passes it must be expired.
	if err := f.db.Model(&entity.TransactionReminderJob{}).Where("id = ?", crashed).Updates(map[string]any{
		"state": entity.TransactionReminderJobProcessing, "attempts": 1,
		"lease_until": trrNow.Add(time.Minute),
	}).Error; err != nil {
		t.Fatal(err)
	}
	subscription := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-sweep", trrNow)
	for _, job := range []string{late, crashed} {
		if err := f.db.Create(&entity.TransactionReminderTarget{
			JobID: job, SubscriptionID: subscription.ID,
			CreatedAt: trrNow, UpdatedAt: trrNow, AvailableAt: trrNow,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}

	// The pass leases only the single due, in-window job: the late row is
	// outside the window, the future row is not due yet, and the crashed
	// row's lease is still live.
	jobs := f.claim(trrNow, 10, 2*time.Hour)
	if len(jobs) != 1 || jobs[0].ID != dueFirst || jobs[0].Attempts != 1 {
		t.Fatalf("claim must return only the due in-window job, got %+v", jobs)
	}
	if !jobs[0].LeaseUntil.Equal(trrNow.Add(2 * time.Hour)) {
		t.Fatalf("claim lease=%v", jobs[0].LeaseUntil)
	}
	if jobs := f.claim(trrNow, 10, 2*time.Hour); len(jobs) != 0 {
		t.Fatalf("overlapping claim returned %+v", jobs)
	}

	// After the window passes, expiry retires the late pending row and the
	// crashed processing row whose lease lapsed, and cancels their
	// still-actionable targets, but never expires the live lease.
	expired, err := f.repo.ExpireLateTransactionReminders(context.Background(), trrFarExceeded, trrLateness, 100)
	if err != nil || expired != 2 {
		t.Fatalf("expired=%d err=%v", expired, err)
	}
	liveRow := f.jobRow(dueFirst)
	if liveRow.State != entity.TransactionReminderJobProcessing || liveRow.LeaseUntil == nil || !liveRow.LeaseUntil.UTC().Equal(trrNow.Add(2*time.Hour)) {
		t.Fatalf("live lease must survive the expiry sweep: %+v", liveRow)
	}
	for _, jobID := range []string{late, crashed} {
		row := f.jobRow(jobID)
		if row.State != entity.TransactionReminderJobExpired || row.LastError != "late" || row.LeaseUntil != nil {
			t.Fatalf("job %s must be expired without sending: %+v", jobID, row)
		}
		targets := f.targetRows(jobID)
		if len(targets) != 1 || targets[0].State != entity.TransactionReminderTargetCancelled || targets[0].LastError != "late" {
			t.Fatalf("job %s targets not cancelled: %+v", jobID, targets)
		}
	}
	if row := f.jobRow(future); row.State != entity.TransactionReminderJobPending {
		t.Fatalf("future job must stay pending: %+v", row)
	}
	// The expired rows can never be claimed again; only a job that is still
	// inside its own lateness window remains claimable afterwards.
	jobs = f.claim(trrFarExceeded, 10, 2*time.Hour)
	if len(jobs) != 1 || jobs[0].ID != future {
		t.Fatalf("only the still-in-window future job may be claimed=%+v", jobs)
	}
}

func TestTransactionReminderDeliveryRefusesExpiredLeaseAndWindowBoundary(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 1, time.Minute)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim=%+v", claimed)
	}
	job := claimed[0]
	check, err := f.repo.RecheckTransactionReminder(context.Background(), job, trrNow.Add(time.Minute))
	if err != nil || check.Sendable || check.Reason != "lease_lost" {
		t.Fatalf("expired lease without reclaim must not send: %+v err=%v", check, err)
	}
	boundary := trrDue.Add(domain.TransactionReminderDeliveryLateness)
	check, err = f.repo.RecheckTransactionReminder(context.Background(), job, boundary)
	if err != nil || check.Sendable || check.Reason != "late" {
		t.Fatalf("window end must not allow a zero-TTL send: %+v err=%v", check, err)
	}
	_, boundaryJob := f.dueTransaction(f.a, boundary.Add(-domain.TransactionReminderDeliveryLateness))
	jobs := f.claim(boundary, 10, time.Minute)
	for _, candidate := range jobs {
		if candidate.ID == boundaryJob {
			t.Fatalf("window-end job must not be claimed: %+v", candidate)
		}
	}
}

func TestTransactionReminderDeliveryTransferredTargetDoesNotHotRetry(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	endpoint := "https://fcm.googleapis.com/fcm/send/" + f.a + "-hot-loop"
	subscription := f.subscribe(f.a, endpoint, trrNow)
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 1, 2*time.Minute)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim=%+v", claimed)
	}
	if targets, err := f.repo.MaterializeTransactionReminderTargets(ctx, claimed[0], trrNow); err != nil || len(targets) != 1 {
		t.Fatalf("materialize=%+v err=%v", targets, err)
	}
	f.subscribe(f.b, endpoint, trrNow.Add(time.Second))
	if targets, err := f.repo.MaterializeTransactionReminderTargets(ctx, claimed[0], trrNow.Add(time.Second)); err != nil || len(targets) != 0 {
		t.Fatalf("transferred target must not be sendable: %+v err=%v", targets, err)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, claimed[0], nil, trrNow.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if row := f.jobRow(jobID); row.State != entity.TransactionReminderJobFailed {
		t.Fatalf("only transferred target must not keep retrying: %+v", row)
	}
	if rows := f.targetRows(jobID); len(rows) != 1 || rows[0].SubscriptionID != subscription.ID || rows[0].State != entity.TransactionReminderTargetCancelled {
		t.Fatalf("transferred target must be terminal: %+v", rows)
	}
}

func TestTransactionReminderDeliveryConcurrentClaimsAreDisjoint(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	seeded := make([]string, 0, 8)
	for index := 0; index < 8; index++ {
		_, jobID := f.dueTransaction(f.a, trrDue.Add(-time.Duration(index)*time.Second))
		seeded = append(seeded, jobID)
	}
	const workers = 2
	start := make(chan struct{})
	collected := make([][]domain.TransactionReminderDeliveryJob, workers)
	var wg sync.WaitGroup
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func(slot int) {
			defer wg.Done()
			<-start
			for {
				jobs, err := f.repo.ClaimDueTransactionReminders(context.Background(), trrNow, trrLateness, 4, 2*time.Hour)
				if err != nil {
					t.Errorf("concurrent claim err=%v", err)
					return
				}
				if len(jobs) == 0 {
					return
				}
				collected[slot] = append(collected[slot], jobs...)
			}
		}(worker)
	}
	close(start)
	wg.Wait()
	seen := map[string]bool{}
	total := 0
	for _, jobs := range collected {
		for _, job := range jobs {
			total++
			if seen[job.ID] {
				t.Fatalf("job %s was leased by two overlapping workers", job.ID)
			}
			seen[job.ID] = true
			if job.Attempts != 1 {
				t.Fatalf("job %s attempts=%d, expected exactly one lease", job.ID, job.Attempts)
			}
		}
	}
	if total != len(seeded) {
		t.Fatalf("expected all %d jobs leased exactly once, got %d over %v", len(seeded), total, seen)
	}
}

func TestTransactionReminderDeliveryLeaseReclaimAndStaleFencing(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	_, jobID := f.dueTransaction(f.a, trrDue)

	first := f.claim(trrNow, 10, 2*time.Minute)
	if len(first) != 1 || first[0].ID != jobID || first[0].Attempts != 1 {
		t.Fatalf("first claim=%+v", first)
	}
	staleJob := first[0]
	if jobs := f.claim(trrNow.Add(30*time.Second), 10, 2*time.Minute); len(jobs) != 0 {
		t.Fatalf("live lease must exclude overlapping claims, got %+v", jobs)
	}
	// A crashed worker's expired lease is reclaimable and increments attempts
	// under a fresh lease value.
	reclaimed := f.claim(trrNow.Add(3*time.Minute), 10, 2*time.Minute)
	if len(reclaimed) != 1 || reclaimed[0].ID != jobID || reclaimed[0].Attempts != 2 {
		t.Fatalf("reclaim=%+v", reclaimed)
	}
	if !reclaimed[0].LeaseUntil.After(staleJob.LeaseUntil) {
		t.Fatalf("reclaim lease must move forward: stale=%v fresh=%v", staleJob.LeaseUntil, reclaimed[0].LeaseUntil)
	}
	freshJob := reclaimed[0]

	ctx := context.Background()
	for name, call := range map[string]func() error{
		"finish": func() error {
			return f.repo.FinishTransactionReminderDelivery(ctx, staleJob, nil, trrNow.Add(3*time.Minute))
		},
		"cancel": func() error {
			return f.repo.CancelTransactionReminderDelivery(ctx, staleJob, "stale_worker", trrNow.Add(3*time.Minute))
		},
		"materialize": func() error {
			_, err := f.repo.MaterializeTransactionReminderTargets(ctx, staleJob, trrNow.Add(3*time.Minute))
			return err
		},
	} {
		if err := call(); !errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
			t.Fatalf("stale %s must fail with lease lost, got %v", name, err)
		}
	}
	if recheck, err := f.repo.RecheckTransactionReminder(ctx, staleJob, trrNow.Add(3*time.Minute)); err != nil || recheck.Sendable || recheck.Reason != "lease_lost" {
		t.Fatalf("stale recheck=%+v err=%v", recheck, err)
	}
	row := f.jobRow(jobID)
	if row.State != entity.TransactionReminderJobProcessing || row.Attempts != 2 {
		t.Fatalf("stale operations must not touch the reclaimed job: %+v", row)
	}
	if err := f.repo.CancelTransactionReminderDelivery(ctx, freshJob, "no_active_subscription", trrNow.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	row = f.jobRow(jobID)
	if row.State != entity.TransactionReminderJobCancelled || row.LeaseUntil != nil || row.LastError != "no_active_subscription" {
		t.Fatalf("fresh cancel must terminalize the job: %+v", row)
	}
}

func TestTransactionReminderDeliveryRescheduleAndDeleteAfterClaimFenceStaleWorker(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	rescheduled, rescheduledJobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 10, 2*time.Hour)
	if len(claimed) != 1 || claimed[0].ID != rescheduledJobID {
		t.Fatalf("claim=%+v", claimed)
	}
	staleJob := claimed[0]

	// A reminder reschedule through the real financial write path cancels
	// the in-flight job inside the same database transaction.
	updated, err := f.txs.UpdateWithVersion(f.a, rescheduled.ID, 1, map[string]any{"remind_at": &trrReschedule})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Version != 2 {
		t.Fatalf("reschedule must bump the transaction version, got %d", updated.Version)
	}
	cancelled := f.jobRow(staleJob.ID)
	if cancelled.State != entity.TransactionReminderJobCancelled || cancelled.LastError != "rescheduled" || cancelled.LeaseUntil != nil {
		t.Fatalf("in-flight job must be cancelled by the financial write: %+v", cancelled)
	}
	var replacement []transactionReminderJobRow
	if err := f.db.Raw(`
		SELECT id, owner_id, transaction_id, reminder_revision, remind_at, state
		FROM transaction_reminder_jobs WHERE owner_id = ? AND state = 'pending'`, f.a).Scan(&replacement).Error; err != nil || len(replacement) != 1 {
		t.Fatalf("replacement job=%+v err=%v", replacement, err)
	}
	if !replacement[0].RemindAt.UTC().Equal(trrReschedule) || replacement[0].ReminderRevision != 2 || replacement[0].TransactionID != rescheduled.ID {
		t.Fatalf("replacement job wrong: %+v", replacement[0])
	}
	// The stale worker can no longer finish, cancel or revalidate the job.
	if err := f.repo.FinishTransactionReminderDelivery(ctx, staleJob, nil, trrNow); !errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
		t.Fatalf("stale finish after reschedule err=%v", err)
	}
	if err := f.repo.CancelTransactionReminderDelivery(ctx, staleJob, "stale", trrNow); !errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
		t.Fatalf("stale cancel after reschedule err=%v", err)
	}
	if recheck, err := f.repo.RecheckTransactionReminder(ctx, staleJob, trrNow); err != nil || recheck.Sendable || recheck.Reason != "reminder_rescheduled" {
		t.Fatalf("recheck after reschedule=%+v err=%v", recheck, err)
	}

	// Deleting the transaction removes the job through its foreign key and
	// fences the stale worker the same way.
	deleted, deletedJobID := f.dueTransaction(f.a, trrDue)
	deletedClaim := f.claim(trrNow.Add(time.Second), 10, 2*time.Hour)
	if len(deletedClaim) != 1 || deletedClaim[0].ID != deletedJobID {
		t.Fatalf("delete-case claim=%+v", deletedClaim)
	}
	if err := f.txs.DeleteWithVersion(f.a, deleted.ID, 1); err != nil {
		t.Fatal(err)
	}
	count := int64(0)
	if err := f.db.Raw("SELECT count(*) FROM transaction_reminder_jobs WHERE id = ?", deletedJobID).Scan(&count).Error; err != nil || count != 0 {
		t.Fatalf("delete must cascade the job away: count=%d err=%v", count, err)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, deletedClaim[0], nil, trrNow); !errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
		t.Fatalf("stale finish after delete err=%v", err)
	}
	if recheck, err := f.repo.RecheckTransactionReminder(ctx, deletedClaim[0], trrNow); err != nil || recheck.Sendable || recheck.Reason != "transaction_missing" {
		t.Fatalf("recheck after delete=%+v err=%v", recheck, err)
	}
}

func TestTransactionReminderDeliveryRecheckValidatesOwnerInstantAndIgnoresVersion(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	transaction, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 10, 2*time.Hour)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim=%+v", claimed)
	}
	job := claimed[0]

	recheck, err := f.repo.RecheckTransactionReminder(ctx, job, trrNow)
	if err != nil || !recheck.Sendable || recheck.Reason != "" {
		t.Fatalf("baseline recheck=%+v err=%v", recheck, err)
	}
	// An unrelated edit bumps the transaction version while the reminder is
	// untouched: the claimed delivery must stay sendable, because the
	// worker validates the stored instant and owner, never the revision.
	if _, err := f.txs.UpdateWithVersion(f.a, transaction.ID, 1, map[string]any{"amount": int64(2000)}); err != nil {
		t.Fatal(err)
	}
	recheck, err = f.repo.RecheckTransactionReminder(ctx, job, trrNow)
	if err != nil || !recheck.Sendable || recheck.Reason != "" {
		t.Fatalf("recheck after unrelated version bump=%+v err=%v", recheck, err)
	}

	// A cleared instant must never be sent.
	if err := f.db.Exec("UPDATE transactions SET remind_at = NULL WHERE id = ?", transaction.ID).Error; err != nil {
		t.Fatal(err)
	}
	if recheck, err := f.repo.RecheckTransactionReminder(ctx, job, trrNow); err != nil || recheck.Sendable || recheck.Reason != "reminder_cleared" {
		t.Fatalf("recheck after clear=%+v err=%v", recheck, err)
	}
	// A changed instant must never be sent as the old claim.
	if err := f.db.Exec("UPDATE transactions SET remind_at = ? WHERE id = ?", trrDue.Add(-time.Minute), transaction.ID).Error; err != nil {
		t.Fatal(err)
	}
	if recheck, err := f.repo.RecheckTransactionReminder(ctx, job, trrNow); err != nil || recheck.Sendable || recheck.Reason != "reminder_rescheduled" {
		t.Fatalf("recheck after instant change=%+v err=%v", recheck, err)
	}
	if err := f.db.Exec("UPDATE transactions SET remind_at = ? WHERE id = ?", trrDue, transaction.ID).Error; err != nil {
		t.Fatal(err)
	}
	// A past-window pass must refuse to send even though the lease is fine.
	lateRecheck, err := f.repo.RecheckTransactionReminder(ctx, job, trrFarExceeded)
	if err != nil || lateRecheck.Sendable || lateRecheck.Reason != "late" {
		t.Fatalf("recheck past the lateness window=%+v err=%v", lateRecheck, err)
	}

	// A job claiming another owner's transaction can never be sendable,
	// even though the queue row itself references it legitimately.
	foreign := f.newTransaction(f.b)
	if err := f.txs.Create(foreign); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec("UPDATE transactions SET remind_at = ? WHERE id = ?", trrDue, foreign.ID).Error; err != nil {
		t.Fatal(err)
	}
	foreignJob := domain.TransactionReminderDeliveryJob{
		ID:      f.seedJob(f.a, foreign.ID, trrDue, entity.TransactionReminderJobPending, 0, trrDue, nil),
		OwnerID: f.a, TransactionID: foreign.ID, ReminderRevision: 1,
		RemindAt: trrDue, LeaseUntil: trrNow.Add(2 * time.Hour),
	}
	if recheck, err := f.repo.RecheckTransactionReminder(ctx, foreignJob, trrNow); err != nil || recheck.Sendable || recheck.Reason != "owner_changed" {
		t.Fatalf("cross-owner recheck=%+v err=%v", recheck, err)
	}
}

func TestTransactionReminderDeliveryTargetDedupeSentSuppressionAndNewSubscription(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	_, jobID := f.dueTransaction(f.a, trrDue)
	first := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-one", trrNow)
	second := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-two", trrNow)

	claimed := f.claim(trrNow, 10, 2*time.Minute)
	if len(claimed) != 1 {
		t.Fatalf("claim=%+v", claimed)
	}
	job := claimed[0]
	targets, err := f.repo.MaterializeTransactionReminderTargets(ctx, job, trrNow)
	if err != nil || len(targets) != 2 {
		t.Fatalf("materialize targets=%d err=%v", len(targets), err)
	}
	// A repeated materialization must not duplicate targets.
	targets, err = f.repo.MaterializeTransactionReminderTargets(ctx, job, trrNow)
	if err != nil || len(targets) != 2 || len(f.targetRows(jobID)) != 2 {
		t.Fatalf("duplicate materialize targets=%d rows=%d err=%v", len(targets), len(f.targetRows(jobID)), err)
	}

	outcomes := []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: first.ID, State: entity.TransactionReminderTargetSent},
		{SubscriptionID: second.ID, State: entity.TransactionReminderTargetRetry, Reason: "transient", AvailableAt: trrNow.Add(2 * time.Minute)},
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, job, outcomes, trrNow); err != nil {
		t.Fatal(err)
	}
	rows := f.targetRows(jobID)
	if len(rows) != 2 {
		t.Fatalf("finish must keep both target rows=%+v", rows)
	}
	states := map[string]entity.TransactionReminderTarget{}
	for _, row := range rows {
		states[row.SubscriptionID] = row
	}
	if states[first.ID].State != entity.TransactionReminderTargetSent || states[first.ID].Attempts != 1 ||
		states[first.ID].SentAt == nil || !states[first.ID].SentAt.UTC().Equal(trrNow) {
		t.Fatalf("first target not terminal sent: %+v", states[first.ID])
	}
	if states[second.ID].State != entity.TransactionReminderTargetRetry || states[second.ID].Attempts != 1 ||
		!states[second.ID].AvailableAt.UTC().Equal(trrNow.Add(2*time.Minute)) {
		t.Fatalf("second target not retry: %+v", states[second.ID])
	}
	jobRow := f.jobRow(jobID)
	if jobRow.State != entity.TransactionReminderJobRetry || jobRow.LeaseUntil != nil ||
		!jobRow.AvailableAt.UTC().Equal(trrNow.Add(2*time.Minute)) {
		t.Fatalf("job must retry with bounded availability: %+v", jobRow)
	}

	// A browser that registers while the job retries becomes one more
	// target; the already-sent browser is suppressed from the actionable
	// list and never gets a second row.
	third := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-three", trrNow)
	reclaimed := f.claim(trrNow.Add(2*time.Minute), 10, 2*time.Minute)
	if len(reclaimed) != 1 || reclaimed[0].ID != jobID || reclaimed[0].Attempts != 2 {
		t.Fatalf("reclaim=%+v", reclaimed)
	}
	targets, err = f.repo.MaterializeTransactionReminderTargets(ctx, reclaimed[0], trrNow.Add(2*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	actionable := map[string]bool{}
	for _, target := range targets {
		actionable[target.SubscriptionID] = true
		if target.State != entity.TransactionReminderTargetPending && target.State != entity.TransactionReminderTargetRetry {
			t.Fatalf("actionable target state=%+v", target)
		}
	}
	if len(f.targetRows(jobID)) != 3 || actionable[first.ID] || !actionable[second.ID] || !actionable[third.ID] {
		t.Fatalf("sent target must be suppressed and new one added: rows=%+v actionable=%v", f.targetRows(jobID), actionable)
	}

	outcomes = []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: second.ID, State: entity.TransactionReminderTargetSent},
		{SubscriptionID: third.ID, State: entity.TransactionReminderTargetSent},
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, reclaimed[0], outcomes, trrNow.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	jobRow = f.jobRow(jobID)
	if jobRow.State != entity.TransactionReminderJobSent || jobRow.SentAt == nil || jobRow.LeaseUntil != nil {
		t.Fatalf("job must be terminal sent: %+v", jobRow)
	}
	if rows := f.targetRows(jobID); len(rows) != 3 {
		t.Fatalf("terminal targets must be preserved=%+v", rows)
	}
}

func TestTransactionReminderDeliveryOwnerTransferAndRevocationSafety(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	endpoint := "https://fcm.googleapis.com/fcm/send/" + f.a + "-transfer"
	transferred := f.subscribe(f.a, endpoint, trrNow)
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 10, 2*time.Hour)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim=%+v", claimed)
	}
	job := claimed[0]
	targets, err := f.repo.MaterializeTransactionReminderTargets(ctx, job, trrNow)
	if err != nil || len(targets) != 1 || targets[0].SubscriptionID != transferred.ID {
		t.Fatalf("target materialization=%+v err=%v", targets, err)
	}

	// The same browser registers under owner B and the endpoint transfers.
	f.subscribe(f.b, endpoint, trrNow.Add(time.Minute))
	current := f.activeSubscription(endpoint)
	if current.OwnerID != f.b || current.ID != transferred.ID {
		t.Fatalf("transfer must keep the endpoint row for B: %+v", current)
	}
	// A target for a transferred browser must never be loaded for the old
	// owner, and repeated materialization stops returning it.
	if _, err := f.repo.LoadTransactionReminderSubscription(ctx, f.a, transferred.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("old owner must not load the transferred subscription, err=%v", err)
	}
	if _, err := f.repo.LoadTransactionReminderSubscription(ctx, f.b, transferred.ID); err != nil {
		t.Fatalf("new owner must load the transferred subscription, err=%v", err)
	}
	targets, err = f.repo.MaterializeTransactionReminderTargets(ctx, job, trrNow.Add(time.Minute))
	if err != nil || len(targets) != 0 {
		t.Fatalf("transferred target must disappear from the actionable list: %+v err=%v", targets, err)
	}

	// Recording the revocation outcome retires the stale target but must
	// never revoke B's row: 404/410 revocation is owner-scoped.
	outcomes := []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: transferred.ID, State: entity.TransactionReminderTargetRevoked, Reason: "subscription_gone"},
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, job, outcomes, trrNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	targetRow := f.targetRows(jobID)
	if len(targetRow) != 1 || targetRow[0].State != entity.TransactionReminderTargetRevoked {
		t.Fatalf("stale target must be revoked: %+v", targetRow)
	}
	row := f.jobRow(jobID)
	if row.State != entity.TransactionReminderJobFailed || row.LeaseUntil != nil {
		t.Fatalf("job with no deliverable destination must fail: %+v", row)
	}
	current = f.activeSubscription(endpoint)
	if current.OwnerID != f.b {
		t.Fatalf("owner-scoped revocation must not steal B's subscription: %+v", current)
	}

	// A genuinely revoked subscription is never materialized or loaded for
	// a later reminder of the same owner.
	kept := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-kept", trrNow.Add(2*time.Minute))
	_, keptJobID := f.dueTransaction(f.a, trrDue)
	keptClaim := f.claim(trrNow.Add(2*time.Minute), 10, 2*time.Hour)
	if len(keptClaim) != 1 || keptClaim[0].ID != keptJobID {
		t.Fatalf("kept-subscription claim=%+v", keptClaim)
	}
	targets, err = f.repo.MaterializeTransactionReminderTargets(ctx, keptClaim[0], trrNow.Add(2*time.Minute))
	if err != nil || len(targets) != 1 || targets[0].SubscriptionID != kept.ID {
		t.Fatalf("kept target materialization=%+v err=%v", targets, err)
	}
	if err := f.subs.RevokeSubscription(ctx, f.a, kept.ID, trrNow.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.repo.LoadTransactionReminderSubscription(ctx, f.a, kept.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("revoked subscription load err=%v", err)
	}
	targets, err = f.repo.MaterializeTransactionReminderTargets(ctx, keptClaim[0], trrNow.Add(3*time.Minute))
	if err != nil || len(targets) != 0 {
		t.Fatalf("revoked subscription must not stay actionable=%+v err=%v", targets, err)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, keptClaim[0], []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: kept.ID, State: entity.TransactionReminderTargetRevoked, Reason: "subscription_gone"},
	}, trrNow.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	keptTargets := f.targetRows(keptJobID)
	if len(keptTargets) != 1 || keptTargets[0].State != entity.TransactionReminderTargetRevoked {
		t.Fatalf("revoked target must stay terminal: %+v", keptTargets)
	}
	if keptRow := f.jobRow(keptJobID); keptRow.State != entity.TransactionReminderJobFailed || keptRow.LeaseUntil != nil {
		t.Fatalf("job with only a revoked destination must fail: %+v", keptRow)
	}
}

func TestTransactionReminderDeliveryLastRevocationDisablesDailyPreference(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	subscription := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-last", trrNow)
	if err := f.subs.SavePreference(ctx, &entity.DailyReminderPreference{
		OwnerID: f.a, Enabled: true, MinuteOfDay: 1260,
		CreatedAt: trrNow, UpdatedAt: trrNow,
	}, true); err != nil {
		t.Fatal(err)
	}
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 1, 2*time.Minute)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim count=%d", len(claimed))
	}
	if _, err := f.repo.MaterializeTransactionReminderTargets(ctx, claimed[0], trrNow); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, claimed[0], []domain.TransactionReminderTargetOutcome{{
		SubscriptionID: subscription.ID, State: entity.TransactionReminderTargetRevoked, Reason: "subscription_gone",
	}}, trrNow); err != nil {
		t.Fatal(err)
	}
	preference, err := f.subs.GetPreference(ctx, f.a)
	if err != nil {
		t.Fatal(err)
	}
	if preference.Enabled {
		t.Fatal("revoking the last browser from a transaction reminder must disable daily reminders")
	}
}

func TestTransactionReminderDeliveryRejectsMismatchedClaimTuple(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	f.subscribe(f.b, "https://fcm.googleapis.com/fcm/send/"+f.b+"-mismatch", trrNow)
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 1, 2*time.Minute)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim count=%d", len(claimed))
	}
	foreignOwner := claimed[0]
	foreignOwner.OwnerID = f.b
	if _, err := f.repo.MaterializeTransactionReminderTargets(ctx, foreignOwner, trrNow); !errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
		t.Fatalf("mismatched owner must fail the job fence, err=%v", err)
	}
	if rows := f.targetRows(jobID); len(rows) != 0 {
		t.Fatalf("mismatched owner inserted %d targets", len(rows))
	}
	if err := f.repo.CancelTransactionReminderDelivery(ctx, foreignOwner, "cancelled", trrNow); !errors.Is(err, domain.ErrTransactionReminderLeaseLost) {
		t.Fatalf("mismatched owner must not cancel the claimed job, err=%v", err)
	}
	other := f.newTransaction(f.a)
	if err := f.txs.Create(other); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec("UPDATE transactions SET remind_at = ? WHERE id = ?", trrDue, other.ID).Error; err != nil {
		t.Fatal(err)
	}
	otherTransaction := claimed[0]
	otherTransaction.TransactionID = other.ID
	recheck, err := f.repo.RecheckTransactionReminder(ctx, otherTransaction, trrNow)
	if err != nil || recheck.Sendable {
		t.Fatalf("mismatched transaction must not be sendable, sendable=%v err=%v", recheck.Sendable, err)
	}
}

func TestTransactionReminderDeliveryRetryBudgetBoundedAvailabilityAndTerminalOutcomes(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	subscription := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-budget", trrNow)
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 10, 2*time.Minute)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim=%+v", claimed)
	}
	job := claimed[0]
	targets, err := f.repo.MaterializeTransactionReminderTargets(ctx, job, trrNow)
	if err != nil || len(targets) != 1 || targets[0].SubscriptionID != subscription.ID {
		t.Fatalf("materialize=%+v err=%v", targets, err)
	}

	// A transient failure with an unbounded reason stays retryable while the
	// availability is strictly inside the lateness window.
	if err := f.repo.FinishTransactionReminderDelivery(ctx, job, []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: subscription.ID, State: entity.TransactionReminderTargetRetry, Reason: "transient network failure", AvailableAt: trrNow.Add(time.Minute)},
	}, trrNow); err != nil {
		t.Fatal(err)
	}
	rows := f.targetRows(jobID)
	if len(rows) != 1 || rows[0].State != entity.TransactionReminderTargetRetry || rows[0].Attempts != 1 ||
		rows[0].LastError != "provider_error" || !rows[0].AvailableAt.UTC().Equal(trrNow.Add(time.Minute)) {
		t.Fatalf("first retry must be sanitized and bounded: %+v", rows[0])
	}
	jobRow := f.jobRow(jobID)
	if jobRow.State != entity.TransactionReminderJobRetry || jobRow.LeaseUntil != nil ||
		!jobRow.AvailableAt.UTC().Equal(trrNow.Add(time.Minute)) || jobRow.LastError != "provider_error" {
		t.Fatalf("job must retry inside the window: %+v", jobRow)
	}

	// Second transient failure stays retryable inside the window.
	reclaimed := f.claim(trrNow.Add(time.Minute), 10, 2*time.Minute)
	if len(reclaimed) != 1 || reclaimed[0].ID != jobID || reclaimed[0].Attempts != 2 {
		t.Fatalf("window-end reclaim=%+v", reclaimed)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, reclaimed[0], []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: subscription.ID, State: entity.TransactionReminderTargetRetry, Reason: "server_busy"},
	}, trrNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	rows = f.targetRows(jobID)
	if rows[0].State != entity.TransactionReminderTargetRetry || rows[0].Attempts != 2 || rows[0].LastError != "server_busy" {
		t.Fatalf("second retry must stay bounded: %+v", rows[0])
	}

	// The target attempt budget is terminal: a third retryable failure can
	// never re-alert the same browser, and the job fails without any send.
	last := f.claim(trrNow.Add(2*time.Minute), 10, 2*time.Minute)
	if len(last) != 1 || last[0].ID != jobID || last[0].Attempts != 3 {
		t.Fatalf("budget reclaim=%+v", last)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, last[0], []domain.TransactionReminderTargetOutcome{
		{SubscriptionID: subscription.ID, State: entity.TransactionReminderTargetRetry, Reason: "server_busy"},
	}, trrNow.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	rows = f.targetRows(jobID)
	if len(rows) != 1 || rows[0].State != entity.TransactionReminderTargetFailed || rows[0].Attempts != 3 {
		t.Fatalf("third failure must be terminal: %+v", rows)
	}
	jobRow = f.jobRow(jobID)
	if jobRow.State != entity.TransactionReminderJobFailed || jobRow.SentAt != nil || jobRow.LeaseUntil != nil || jobRow.LastError != "server_busy" {
		t.Fatalf("exhausted job must fail: %+v", jobRow)
	}
	if jobs := f.claim(trrNow.Add(2*time.Minute), 10, 2*time.Minute); len(jobs) != 0 {
		t.Fatalf("terminal job must never be claimed again=%+v", jobs)
	}
}

func TestTransactionReminderDeliveryRetryAtWindowEndCannotBeSent(t *testing.T) {
	f := openTransactionReminderDeliveryFixture(t)
	ctx := context.Background()
	subscription := f.subscribe(f.a, "https://fcm.googleapis.com/fcm/send/"+f.a+"-window-retry", trrNow)
	_, jobID := f.dueTransaction(f.a, trrDue)
	claimed := f.claim(trrNow, 1, 2*time.Minute)
	if len(claimed) != 1 || claimed[0].ID != jobID {
		t.Fatalf("claim=%+v", claimed)
	}
	if _, err := f.repo.MaterializeTransactionReminderTargets(ctx, claimed[0], trrNow); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.FinishTransactionReminderDelivery(ctx, claimed[0], []domain.TransactionReminderTargetOutcome{{
		SubscriptionID: subscription.ID, State: entity.TransactionReminderTargetRetry,
		Reason: "provider_transient", AvailableAt: trrNow.Add(time.Hour),
	}}, trrNow); err != nil {
		t.Fatal(err)
	}
	if row := f.jobRow(jobID); row.State != entity.TransactionReminderJobRetry || !row.AvailableAt.UTC().Equal(trrWindowEnd) {
		t.Fatalf("retry must be bounded to the window end: %+v", row)
	}
	if jobs := f.claim(trrWindowEnd, 1, 2*time.Minute); len(jobs) != 0 {
		t.Fatalf("window-end retry cannot be sent: %+v", jobs)
	}
}
