package main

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

func openDailyReminderWorkerTestRepository(t *testing.T) (*gorm.DB, *repo.DailyReminderPostgresRepository, string, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	ownerID, subscriptionID := uuid.NewString(), uuid.NewString()
	now := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	if err := db.Create(&entity.User{
		ID: ownerID, Email: ownerID + "@worker-daily-reminder.test",
		GoogleSubject: ownerID, Timezone: "Asia/Ho_Chi_Minh",
	}).Error; err != nil {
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
	if err := db.Create(&entity.DailyReminderPreference{
		OwnerID: ownerID, Enabled: true, MinuteOfDay: 1,
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Where("owner_id = ?", ownerID).Delete(&entity.DailyReminderClaim{})
		db.Where("owner_id = ?", ownerID).Delete(&entity.WebPushSubscription{})
		db.Where("owner_id = ?", ownerID).Delete(&entity.DailyReminderPreference{})
		db.Where("id = ?", ownerID).Delete(&entity.User{})
	})
	return db, repo.NewDailyReminderPostgresRepository(db), ownerID, subscriptionID
}

func claimDailyReminderTestJobs(ctx context.Context, queue domain.DailyReminderDeliveryRepository, now time.Time, limit int) ([]domain.DailyReminderDeliveryJob, error) {
	return queue.ClaimDailyReminderDeliveries(ctx, now, limit, 2*time.Minute)
}

// TestDailyReminderWorkerPostgresDeliversOnceAcrossOverlappingWorkers proves
// that two workers racing on the same owner/date lease the row exactly once and
// the winner sends to the browser exactly once.
func TestDailyReminderWorkerPostgresDeliversOnceAcrossOverlappingWorkers(t *testing.T) {
	db, queue, ownerID, subscriptionID := openDailyReminderWorkerTestRepository(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	if created, err := queue.EnqueueDailyReminder(ctx, ownerID, localDate, "Asia/Ho_Chi_Minh", now); err != nil || !created {
		t.Fatalf("enqueue created=%t err=%v", created, err)
	}

	type claimResult struct {
		jobs []domain.DailyReminderDeliveryJob
		err  error
	}
	start := make(chan struct{})
	results := make(chan claimResult, 2)
	for i := 0; i < 2; i++ {
		go func() {
			<-start
			jobs, err := claimDailyReminderTestJobs(ctx, queue, now, 10)
			results <- claimResult{jobs: jobs, err: err}
		}()
	}
	close(start)
	var leased []domain.DailyReminderDeliveryJob
	for i := 0; i < 2; i++ {
		result := <-results
		if result.err != nil {
			t.Fatal(result.err)
		}
		leased = append(leased, result.jobs...)
	}
	if len(leased) != 1 || leased[0].OwnerID != ownerID {
		t.Fatalf("overlapping workers leased %d job(s): %+v", len(leased), leased)
	}

	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	// A second worker cannot claim while the first lease is held.
	if extra, err := claimDailyReminderTestJobs(ctx, queue, now.Add(time.Second), 10); err != nil || len(extra) != 0 {
		t.Fatalf("concurrent claim during lease jobs=%+v err=%v", extra, err)
	}
	if result, err := processDailyReminderDeliveryResult(ctx, queue, transport, dailyReminderEndpointsFake{}, leased[0], now); err != nil || result.Sent != 1 {
		var debugClaim entity.DailyReminderClaim
		_ = db.Where("owner_id = ? AND local_date = ?", ownerID, localDate).Take(&debugClaim).Error
		t.Fatalf("process result=%+v err=%v claim=%+v", result, err, debugClaim)
	}
	if transport.calls != 1 {
		t.Fatalf("sent %d time(s) for one local day", transport.calls)
	}
	if transport.last.Endpoint == "" || transport.last.P256DHKey == "" || transport.last.AuthKey == "" {
		t.Fatalf("subscription material was not loaded server-side: %+v", transport.last)
	}

	var claim entity.DailyReminderClaim
	if err := db.Where("owner_id = ? AND local_date = ?", ownerID, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliverySent || claim.LeaseUntil != nil {
		t.Fatalf("claim state=%s lease=%v", claim.State, claim.LeaseUntil)
	}
	var target entity.DailyReminderDeliveryTarget
	if err := db.Where("owner_id = ? AND local_date = ? AND subscription_id = ?", ownerID, localDate, subscriptionID).Take(&target).Error; err != nil {
		t.Fatal(err)
	}
	if target.State != entity.DailyReminderTargetSent {
		t.Fatalf("target state=%s", target.State)
	}
	if jobs, err := claimDailyReminderTestJobs(ctx, queue, now.Add(2*time.Second), 10); err != nil || len(jobs) != 0 {
		t.Fatalf("already-sent delivery was reclaimed: jobs=%+v err=%v", jobs, err)
	}
}

// TestDailyReminderWorkerPostgresRetriesTransientThenSends proves a temporary
// provider failure is retried the same local day and a success stops retrying.
func TestDailyReminderWorkerPostgresRetriesTransientThenSends(t *testing.T) {
	db, queue, ownerID, _ := openDailyReminderWorkerTestRepository(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	if _, err := queue.EnqueueDailyReminder(ctx, ownerID, localDate, "Asia/Ho_Chi_Minh", now); err != nil {
		t.Fatal(err)
	}
	jobs, err := claimDailyReminderTestJobs(ctx, queue, now, 10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("first claim jobs=%+v err=%v", jobs, err)
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 503}}
	if result, err := processDailyReminderDeliveryResult(ctx, queue, transport, dailyReminderEndpointsFake{}, jobs[0], now); err != nil || result.Retried != 1 {
		t.Fatalf("transient result=%+v err=%v", result, err)
	}
	if transport.calls != 1 {
		t.Fatalf("transient send calls=%d", transport.calls)
	}

	var claim entity.DailyReminderClaim
	if err := db.Where("owner_id = ? AND local_date = ?", ownerID, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliveryRetry || claim.AvailableAt.Before(now.Add(dailyReminderRetryBase)) {
		t.Fatalf("retry claim state=%s available=%s", claim.State, claim.AvailableAt)
	}
	// Before the target's next availability nothing is claimable.
	if early, err := claimDailyReminderTestJobs(ctx, queue, now.Add(30*time.Second), 10); err != nil || len(early) != 0 {
		t.Fatalf("early retry jobs=%+v err=%v", early, err)
	}
	// After the backoff the same owner/date is retried and can succeed.
	jobs, err = claimDailyReminderTestJobs(ctx, queue, now.Add(2*time.Minute), 10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("retry claim jobs=%+v err=%v", jobs, err)
	}
	transport.response = push.WebPushResponse{StatusCode: 202}
	if result, err := processDailyReminderDeliveryResult(ctx, queue, transport, dailyReminderEndpointsFake{}, jobs[0], now.Add(2*time.Minute)); err != nil || result.Sent != 1 {
		t.Fatalf("retry send result=%+v err=%v", result, err)
	}
	if transport.calls != 2 {
		t.Fatalf("same-day total send calls=%d", transport.calls)
	}
	if err := db.Where("owner_id = ? AND local_date = ?", ownerID, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliverySent {
		t.Fatalf("final claim state=%s", claim.State)
	}
}

// TestDailyReminderWorkerPostgresRevokesGoneSubscription proves a 410 retires
// the browser subscription and disables the owner's last-destination reminder.
func TestDailyReminderWorkerPostgresRevokesGoneSubscription(t *testing.T) {
	db, queue, ownerID, subscriptionID := openDailyReminderWorkerTestRepository(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	if _, err := queue.EnqueueDailyReminder(ctx, ownerID, localDate, "Asia/Ho_Chi_Minh", now); err != nil {
		t.Fatal(err)
	}
	jobs, err := claimDailyReminderTestJobs(ctx, queue, now, 10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("claim jobs=%+v err=%v", jobs, err)
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 410}}
	if result, err := processDailyReminderDeliveryResult(ctx, queue, transport, dailyReminderEndpointsFake{}, jobs[0], now); err != nil || result.Revoked != 1 {
		t.Fatalf("gone result=%+v err=%v", result, err)
	}
	var subscription entity.WebPushSubscription
	if err := db.Where("id = ?", subscriptionID).Take(&subscription).Error; err != nil {
		t.Fatal(err)
	}
	if subscription.RevokedAt == nil {
		t.Fatal("410 must revoke the subscription")
	}
	var preference entity.DailyReminderPreference
	if err := db.Where("owner_id = ?", ownerID).Take(&preference).Error; err != nil {
		t.Fatal(err)
	}
	if preference.Enabled {
		t.Fatal("revoking the last destination must disable the reminder")
	}
	var target entity.DailyReminderDeliveryTarget
	if err := db.Where("owner_id = ? AND local_date = ? AND subscription_id = ?", ownerID, localDate, subscriptionID).Take(&target).Error; err != nil {
		t.Fatal(err)
	}
	if target.State != entity.DailyReminderTargetRevoked {
		t.Fatalf("target state=%s", target.State)
	}
}

// TestDailyReminderWorkerPostgresReopensCancelledSameDay proves a same-day
// re-enable reopens the cancelled target instead of leaving it terminal.
func TestDailyReminderWorkerPostgresReopensCancelledSameDay(t *testing.T) {
	db, queue, ownerID, subscriptionID := openDailyReminderWorkerTestRepository(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	if _, err := queue.EnqueueDailyReminder(ctx, ownerID, localDate, "Asia/Ho_Chi_Minh", now); err != nil {
		t.Fatal(err)
	}
	jobs, err := claimDailyReminderTestJobs(ctx, queue, now, 10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("claim jobs=%+v err=%v", jobs, err)
	}
	if err := queue.CancelDailyReminderDelivery(ctx, jobs[0], entity.DailyReminderDeliveryCancelled, "preference_disabled", now); err != nil {
		t.Fatal(err)
	}
	var target entity.DailyReminderDeliveryTarget
	if err := db.Where("owner_id = ? AND local_date = ? AND subscription_id = ?", ownerID, localDate, subscriptionID).Take(&target).Error; err != nil {
		t.Fatal(err)
	}
	if target.State != entity.DailyReminderTargetCancelled {
		t.Fatalf("cancelled target state=%s", target.State)
	}
	// The owner re-enables later the same day. Enqueue reopens the claim and
	// must also reopen the cancelled target, or the reopened delivery is dead.
	if _, err := queue.EnqueueDailyReminder(ctx, ownerID, localDate, "Asia/Ho_Chi_Minh", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := db.Where("owner_id = ? AND local_date = ? AND subscription_id = ?", ownerID, localDate, subscriptionID).Take(&target).Error; err != nil {
		t.Fatal(err)
	}
	if target.State != entity.DailyReminderTargetPending {
		t.Fatalf("reopened target state=%s", target.State)
	}
	jobs, err = claimDailyReminderTestJobs(ctx, queue, now.Add(2*time.Minute), 10)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("reopen claim jobs=%+v err=%v", jobs, err)
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	if result, err := processDailyReminderDeliveryResult(ctx, queue, transport, dailyReminderEndpointsFake{}, jobs[0], now.Add(2*time.Minute)); err != nil || result.Sent != 1 {
		t.Fatalf("reopen send result=%+v err=%v", result, err)
	}
	if transport.calls != 1 {
		t.Fatalf("reopen send calls=%d", transport.calls)
	}
}

// TestDailyReminderWorkerPostgresNeverBackfillsPriorLocalDate proves stale work
// is expired rather than sent on a later day.
func TestDailyReminderWorkerPostgresNeverBackfillsPriorLocalDate(t *testing.T) {
	_, queue, ownerID, _ := openDailyReminderWorkerTestRepository(t)
	ctx := context.Background()
	yesterday := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	now := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	if _, err := queue.EnqueueDailyReminder(ctx, ownerID, yesterday, "Asia/Ho_Chi_Minh", now.Add(-24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	today := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	if expired, err := queue.ExpireStaleDailyReminderDeliveries(ctx, ownerID, today, now); err != nil || expired != 1 {
		t.Fatalf("expire stale=%d err=%v", expired, err)
	}
	if jobs, err := claimDailyReminderTestJobs(ctx, queue, now, 10); err != nil || len(jobs) != 0 {
		t.Fatalf("stale delivery was claimed: jobs=%+v err=%v", jobs, err)
	}
}
