package main

// Disposable real-PostgreSQL end-to-end proof for the transaction reminder
// sender slice (ADR-033): one worker pass against the migrated durable
// queue on schema 000064. It seeds an owner with an active browser
// subscription, one due transaction reminder and one reminder that already
// left the lateness window. The pass must expire the late row before any
// claim, deliver the due job exactly once with the fixed versioned payload
// plus opaque Topic and window-bounded TTL, leave the job/target terminal
// sent under the lease fence, and never re-claim a sent job on a second
// pass. It skips without TEST_DATABASE_URL; no row here stores financial
// display content.

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/infrastructure/push"
	repo "github.com/mypocket/backend/internal/infrastructure/repository"
	domain "github.com/mypocket/backend/internal/repository"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func openTransactionReminderWorkerFixture(t *testing.T) (*gorm.DB, domain.TransactionReminderDeliveryRepository, string, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	ownerID := uuid.NewString()
	subscriptionID := uuid.NewString()
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	if err := db.Create(&entity.User{
		ID: ownerID, Email: ownerID + "@worker-transaction-reminder.test",
		GoogleSubject: ownerID, Timezone: "Asia/Ho_Chi_Minh",
	}).Error; err != nil {
		t.Fatal(err)
	}
	walletID := uuid.NewString()
	if err := db.Create(&entity.Wallet{
		ID: walletID, OwnerID: ownerID, Name: "Ví kiểm thử",
		Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND,
	}).Error; err != nil {
		t.Fatal(err)
	}
	var expenseCategory entity.Category
	if err := db.Where("is_system = ? AND system_key = ?", true, "expense_general").First(&expenseCategory).Error; err != nil {
		t.Fatal(err)
	}
	subscription := &entity.WebPushSubscription{
		ID: subscriptionID, OwnerID: ownerID,
		Endpoint:     "https://fcm.googleapis.com/fcm/send/" + subscriptionID,
		EndpointHost: "fcm.googleapis.com",
		P256DHKey:    "p256dh", AuthKey: "auth",
		CreatedAt: now, UpdatedAt: now,
	}
	if err := db.Create(subscription).Error; err != nil {
		t.Fatal(err)
	}
	transactions := repo.NewTransactionPostgresRepository(db)
	t.Cleanup(func() {
		db.Exec("DELETE FROM transaction_reminder_jobs WHERE owner_id = ?", ownerID)
		db.Where("owner_id = ?", ownerID).Delete(&entity.Transaction{})
		db.Where("owner_id = ?", ownerID).Delete(&entity.WebPushSubscription{})
		db.Where("owner_id = ?", ownerID).Delete(&entity.Wallet{})
		db.Where("id = ?", ownerID).Delete(&entity.User{})
	})
	seed := func(remindAt time.Time) (string, string) {
		transaction := &entity.Transaction{
			ID: uuid.NewString(), OwnerID: ownerID, WalletID: walletID,
			CategoryID: &expenseCategory.ID, Type: entity.TransactionTypeExpense,
			Amount: 1000, OccurredAt: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC),
		}
		if err := transactions.Create(transaction); err != nil {
			t.Fatal(err)
		}
		if err := db.Exec("UPDATE transactions SET remind_at = ? WHERE id = ?", remindAt, transaction.ID).Error; err != nil {
			t.Fatal(err)
		}
		jobID := uuid.NewString()
		if err := db.Create(&entity.TransactionReminderJob{
			ID: jobID, OwnerID: ownerID, TransactionID: transaction.ID,
			ReminderRevision: 1, RemindAt: remindAt,
			State: entity.TransactionReminderJobPending, Attempts: 0,
			AvailableAt: remindAt, CreatedAt: remindAt, UpdatedAt: remindAt,
		}).Error; err != nil {
			t.Fatal(err)
		}
		return jobID, transaction.ID
	}
	dueJobID, _ := seed(now.Add(-3 * time.Minute))
	lateJobID, _ := seed(now.Add(-40 * time.Minute))
	return db, repo.NewTransactionReminderDeliveryPostgresRepository(db), dueJobID, lateJobID
}

func TestTransactionReminderWorkerPostgresDeliversDueOnceAndExpiresLate(t *testing.T) {
	db, queue, dueJobID, lateJobID := openTransactionReminderWorkerFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}

	result, err := runTransactionReminderPass(ctx, queue, transport, trtEndpointsFake{}, newTransactionReminderClock(now))
	if err != nil {
		t.Fatal(err)
	}
	if result.Expired != 1 || result.Claimed != 1 || result.Sent != 1 {
		t.Fatalf("result=%+v", result)
	}
	if transport.calls != 1 {
		t.Fatalf("send calls=%d", transport.calls)
	}
	tag := trtTag(dueJobID)
	if want := `{"version":1,"kind":"transaction_reminder","tag":"` + tag + `"}`; string(transport.lastBody) != want {
		t.Fatalf("payload=%s want=%s", transport.lastBody, want)
	}
	if transport.lastOpts.Topic != tag {
		t.Fatalf("topic=%s want=%s", transport.lastOpts.Topic, tag)
	}
	// Window end 10:12 minus the fixed 10:00 send clock is exactly 720s.
	if transport.lastOpts.TTL != 720 {
		t.Fatalf("ttl=%d want=720", transport.lastOpts.TTL)
	}
	if len(tag) != 32 {
		t.Fatalf("tag=%q must be 32 opaque URL-safe characters", tag)
	}

	var dueJob entity.TransactionReminderJob
	if err := db.Where("id = ?", dueJobID).Take(&dueJob).Error; err != nil {
		t.Fatal(err)
	}
	if dueJob.State != entity.TransactionReminderJobSent || dueJob.LeaseUntil != nil || dueJob.SentAt == nil {
		t.Fatalf("due job state=%s lease=%v sentAt=%v", dueJob.State, dueJob.LeaseUntil, dueJob.SentAt)
	}
	var target entity.TransactionReminderTarget
	if err := db.Where("job_id = ? AND state = ?", dueJobID, entity.TransactionReminderTargetSent).Take(&target).Error; err != nil {
		t.Fatalf("target row missing or not sent: %v", err)
	}
	var lateJob entity.TransactionReminderJob
	if err := db.Where("id = ?", lateJobID).Take(&lateJob).Error; err != nil {
		t.Fatal(err)
	}
	if lateJob.State != entity.TransactionReminderJobExpired {
		t.Fatalf("late job state=%s", lateJob.State)
	}

	// A second pass cannot re-claim or re-send the terminal job.
	if result, err := runTransactionReminderPass(ctx, queue, transport, trtEndpointsFake{}, newTransactionReminderClock(now.Add(time.Second))); err != nil || result.Claimed != 0 || result.Sent != 0 {
		t.Fatalf("second pass result=%+v err=%v", result, err)
	}
	if transport.calls != 1 {
		t.Fatalf("second pass re-sent: calls=%d", transport.calls)
	}
}
