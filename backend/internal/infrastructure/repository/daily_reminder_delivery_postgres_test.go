package repository

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/entity"
	domain "github.com/mypocket/backend/internal/repository"
)

func enableDailyReminderTestPreference(t *testing.T, repo *DailyReminderPostgresRepository, ownerID string, now time.Time) {
	t.Helper()
	if err := repo.SavePreference(context.Background(), &entity.DailyReminderPreference{
		OwnerID: ownerID, Enabled: true, MinuteOfDay: 21 * 60, CreatedAt: now, UpdatedAt: now,
	}, true); err != nil {
		t.Fatal(err)
	}
}

func TestDailyReminderPostgresDeliveryQueueLeasesAndFencesUpdates(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	owner, other := owners[0], owners[1]
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)

	first := dailyReminderTestSubscription(owner, "https://fcm.googleapis.com/fcm/send/"+owner+"-a", "first", now)
	second := dailyReminderTestSubscription(owner, "https://fcm.googleapis.com/fcm/send/"+owner+"-b", "second", now)
	for _, subscription := range []*entity.WebPushSubscription{first, second} {
		if err := repo.UpsertSubscription(ctx, subscription); err != nil {
			t.Fatal(err)
		}
	}
	enableDailyReminderTestPreference(t, repo, owner, now)

	created, err := repo.EnqueueDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", now)
	if err != nil || !created {
		t.Fatalf("enqueue created=%v err=%v", created, err)
	}
	// Enqueue is idempotent per owner/local date and does not duplicate targets.
	created, err = repo.EnqueueDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", now.Add(time.Minute))
	if err != nil || created {
		t.Fatalf("duplicate enqueue created=%v err=%v", created, err)
	}
	targets, err := repo.ListDailyReminderTargets(ctx, owner, localDate)
	if err != nil || len(targets) != 2 {
		t.Fatalf("targets=%d err=%v", len(targets), err)
	}

	jobs, err := repo.ClaimDailyReminderDeliveries(ctx, now, 10, 2*time.Minute)
	if err != nil || len(jobs) != 1 || jobs[0].OwnerID != owner || jobs[0].Attempts != 1 {
		t.Fatalf("first claim=%+v err=%v", jobs, err)
	}
	staleLease := jobs[0]
	// The lease is exclusive: an overlapping worker sees no claimable row.
	if jobs, err := repo.ClaimDailyReminderDeliveries(ctx, now.Add(time.Second), 10, 2*time.Minute); err != nil || len(jobs) != 0 {
		t.Fatalf("overlapping claim=%+v err=%v", jobs, err)
	}
	// An expired processing lease is reclaimable after a crash and increments
	// the claim attempt under a new lease.
	jobs, err = repo.ClaimDailyReminderDeliveries(ctx, now.Add(3*time.Minute), 10, 2*time.Minute)
	if err != nil || len(jobs) != 1 || !jobs[0].LeaseUntil.After(staleLease.LeaseUntil) {
		t.Fatalf("reclaim=%+v err=%v", jobs, err)
	}
	freshLease := jobs[0]
	// A worker whose lease was reclaimed must not be able to finish or cancel.
	if err := repo.FinishDailyReminderDelivery(ctx, staleLease, nil, now.Add(3*time.Minute)); !errors.Is(err, domain.ErrDailyReminderLeaseLost) {
		t.Fatalf("stale finish err=%v", err)
	}
	if err := repo.CancelDailyReminderDelivery(ctx, staleLease, entity.DailyReminderDeliveryCancelled, "stale_worker", now.Add(3*time.Minute)); !errors.Is(err, domain.ErrDailyReminderLeaseLost) {
		t.Fatalf("stale cancel err=%v", err)
	}

	// One browser is sent, the second is gone. The sent target is terminal and
	// the gone subscription is revoked while the owner keeps another destination.
	if err := repo.FinishDailyReminderDelivery(ctx, freshLease, []domain.DailyReminderTargetOutcome{
		{SubscriptionID: first.ID, State: entity.DailyReminderTargetSent},
		{SubscriptionID: second.ID, State: entity.DailyReminderTargetRevoked, Reason: "subscription_gone"},
	}, now.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	targets, err = repo.ListDailyReminderTargets(ctx, owner, localDate)
	if err != nil || len(targets) != 2 {
		t.Fatalf("targets after finish=%+v err=%v", targets, err)
	}
	states := map[string]string{}
	for _, target := range targets {
		states[target.SubscriptionID] = target.State
	}
	if states[first.ID] != entity.DailyReminderTargetSent || states[second.ID] != entity.DailyReminderTargetRevoked {
		t.Fatalf("target states=%+v", states)
	}
	var claim entity.DailyReminderClaim
	if err := db.Where("owner_id = ? AND local_date = ?", owner, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliverySent || claim.SentAt == nil || claim.LeaseUntil != nil {
		t.Fatalf("claim after finish=%+v", claim)
	}
	if _, err := repo.LoadDailyReminderSubscription(ctx, owner, second.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("revoked subscription load err=%v", err)
	}
	// A different owner cannot load another owner's active subscription.
	if _, err := repo.LoadDailyReminderSubscription(ctx, other, first.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign subscription load err=%v", err)
	}
	preference, err := repo.GetPreference(ctx, owner)
	if err != nil || !preference.Enabled {
		t.Fatalf("preference with one active destination=%+v err=%v", preference, err)
	}

	// The next local day starts clean and does not resend the sent target.
	nextDate := localDate.AddDate(0, 0, 1)
	created, err = repo.EnqueueDailyReminder(ctx, owner, nextDate, "Asia/Ho_Chi_Minh", now.AddDate(0, 0, 1))
	if err != nil || !created {
		t.Fatalf("next day enqueue created=%v err=%v", created, err)
	}
	nextTargets, err := repo.ListDailyReminderTargets(ctx, owner, nextDate)
	if err != nil || len(nextTargets) != 1 || nextTargets[0].SubscriptionID != first.ID || nextTargets[0].State != entity.DailyReminderTargetPending {
		t.Fatalf("next day targets=%+v err=%v", nextTargets, err)
	}
}

func TestDailyReminderPostgresDeliveryRetriesOnlyTheFailedTarget(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	owner := owners[0]
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	first := dailyReminderTestSubscription(owner, "https://fcm.googleapis.com/fcm/send/"+owner+"-a", "first", now)
	second := dailyReminderTestSubscription(owner, "https://fcm.googleapis.com/fcm/send/"+owner+"-b", "second", now)
	for _, subscription := range []*entity.WebPushSubscription{first, second} {
		if err := repo.UpsertSubscription(ctx, subscription); err != nil {
			t.Fatal(err)
		}
	}
	enableDailyReminderTestPreference(t, repo, owner, now)
	if _, err := repo.EnqueueDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", now); err != nil {
		t.Fatal(err)
	}
	jobs, err := repo.ClaimDailyReminderDeliveries(ctx, now, 10, 2*time.Minute)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("claim=%+v err=%v", jobs, err)
	}
	if err := repo.FinishDailyReminderDelivery(ctx, jobs[0], []domain.DailyReminderTargetOutcome{
		{SubscriptionID: first.ID, State: entity.DailyReminderTargetSent},
		{SubscriptionID: second.ID, State: entity.DailyReminderTargetRetry, Reason: "provider_transient", AvailableAt: now.Add(time.Minute)},
	}, now); err != nil {
		t.Fatal(err)
	}
	var claim entity.DailyReminderClaim
	if err := db.Where("owner_id = ? AND local_date = ?", owner, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliveryRetry || !claim.AvailableAt.Equal(now.Add(time.Minute)) || claim.LeaseUntil != nil {
		t.Fatalf("retry claim=%+v", claim)
	}
	// The retry is not claimable before its available_at.
	if jobs, err := repo.ClaimDailyReminderDeliveries(ctx, now.Add(30*time.Second), 10, 2*time.Minute); err != nil || len(jobs) != 0 {
		t.Fatalf("early retry claim=%+v err=%v", jobs, err)
	}
	jobs, err = repo.ClaimDailyReminderDeliveries(ctx, now.Add(2*time.Minute), 10, 2*time.Minute)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("retry claim=%+v err=%v", jobs, err)
	}
	targets, err := repo.ListDailyReminderTargets(ctx, owner, localDate)
	if err != nil || len(targets) != 2 {
		t.Fatalf("targets=%+v err=%v", targets, err)
	}
	retried, sent := "", ""
	for _, target := range targets {
		switch target.SubscriptionID {
		case first.ID:
			sent = target.State
		case second.ID:
			retried = target.State
		}
	}
	if sent != entity.DailyReminderTargetSent || retried != entity.DailyReminderTargetRetry {
		t.Fatalf("sent=%s retried=%s", sent, retried)
	}
	// Only the retry target is attempted on the next pass; finishing without an
	// outcome for the already-sent target leaves it sent and settles the claim.
	if err := repo.FinishDailyReminderDelivery(ctx, jobs[0], []domain.DailyReminderTargetOutcome{
		{SubscriptionID: second.ID, State: entity.DailyReminderTargetSent},
	}, now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := db.Where("owner_id = ? AND local_date = ?", owner, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliverySent {
		t.Fatalf("final claim=%+v", claim)
	}
}

func TestDailyReminderPostgresExpiresStaleDateAndTracksWorkerHeartbeat(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	owner := owners[0]
	ctx := context.Background()
	now := time.Date(2026, 12, 9, 3, 0, 0, 0, time.UTC)
	yesterday := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	subscription := dailyReminderTestSubscription(owner, "https://fcm.googleapis.com/fcm/send/"+owner, "browser", now)
	if err := repo.UpsertSubscription(ctx, subscription); err != nil {
		t.Fatal(err)
	}
	enableDailyReminderTestPreference(t, repo, owner, now)
	if _, err := repo.EnqueueDailyReminder(ctx, owner, yesterday, "Asia/Ho_Chi_Minh", now.AddDate(0, 0, -1)); err != nil {
		t.Fatal(err)
	}
	expired, err := repo.ExpireStaleDailyReminderDeliveries(ctx, owner, time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC), now)
	if err != nil || expired != 1 {
		t.Fatalf("expired=%d err=%v", expired, err)
	}
	var claim entity.DailyReminderClaim
	if err := db.Where("owner_id = ? AND local_date = ?", owner, yesterday).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliveryExpired {
		t.Fatalf("stale claim state=%s", claim.State)
	}
	targets, err := repo.ListDailyReminderTargets(ctx, owner, yesterday)
	if err != nil || len(targets) != 1 || targets[0].State != entity.DailyReminderTargetCancelled {
		t.Fatalf("stale targets=%+v err=%v", targets, err)
	}
	// A stale row is never backfilled on the next day.
	if jobs, err := repo.ClaimDailyReminderDeliveries(ctx, now, 10, 2*time.Minute); err != nil || len(jobs) != 0 {
		t.Fatalf("stale claim=%+v err=%v", jobs, err)
	}

	t.Cleanup(func() {
		db.Where("worker_id = ?", entity.DailyReminderWorkerID).Delete(&entity.DailyReminderWorkerHeartbeat{})
	})
	if err := repo.RecordDailyReminderWorkerHeartbeat(ctx, now); err != nil {
		t.Fatal(err)
	}
	if active, err := repo.DailyReminderWorkerActive(ctx, now.Add(time.Minute), 3*time.Minute); err != nil || !active {
		t.Fatalf("fresh heartbeat active=%v err=%v", active, err)
	}
	if active, err := repo.DailyReminderWorkerActive(ctx, now.Add(10*time.Minute), 3*time.Minute); err != nil || active {
		t.Fatalf("stale heartbeat active=%v err=%v", active, err)
	}
}

func TestDailyReminderPostgresReopensCancelledSameDayDelivery(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	owner := owners[0]
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	subscription := dailyReminderTestSubscription(owner, "https://fcm.googleapis.com/fcm/send/"+owner, "browser", now)
	if err := repo.UpsertSubscription(ctx, subscription); err != nil {
		t.Fatal(err)
	}
	enableDailyReminderTestPreference(t, repo, owner, now)
	if _, err := repo.EnqueueDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", now); err != nil {
		t.Fatal(err)
	}
	jobs, err := repo.ClaimDailyReminderDeliveries(ctx, now, 10, 2*time.Minute)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("claim=%+v err=%v", jobs, err)
	}
	// The owner moved the selected minute later after the delivery was queued.
	if err := repo.CancelDailyReminderDelivery(ctx, jobs[0], entity.DailyReminderDeliveryCancelled, "preference_not_due", now); err != nil {
		t.Fatal(err)
	}
	targets, err := repo.ListDailyReminderTargets(ctx, owner, localDate)
	if err != nil || len(targets) != 1 || targets[0].State != entity.DailyReminderTargetCancelled {
		t.Fatalf("cancelled targets=%+v err=%v", targets, err)
	}
	// Once the new minute arrives the same day, enqueue reopens both the claim
	// and its cancelled browser target.
	later := now.Add(time.Hour)
	created, err := repo.EnqueueDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", later)
	if err != nil || !created {
		t.Fatalf("reopen created=%v err=%v", created, err)
	}
	targets, err = repo.ListDailyReminderTargets(ctx, owner, localDate)
	if err != nil || len(targets) != 1 || targets[0].State != entity.DailyReminderTargetPending || targets[0].Attempts != 0 {
		t.Fatalf("reopened targets=%+v err=%v", targets, err)
	}
	jobs, err = repo.ClaimDailyReminderDeliveries(ctx, later, 10, 2*time.Minute)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("reopened claim=%+v err=%v", jobs, err)
	}
	if err := repo.FinishDailyReminderDelivery(ctx, jobs[0], []domain.DailyReminderTargetOutcome{
		{SubscriptionID: subscription.ID, State: entity.DailyReminderTargetSent},
	}, later); err != nil {
		t.Fatal(err)
	}
	var claim entity.DailyReminderClaim
	if err := db.Where("owner_id = ? AND local_date = ?", owner, localDate).Take(&claim).Error; err != nil {
		t.Fatal(err)
	}
	if claim.State != entity.DailyReminderDeliverySent {
		t.Fatalf("reopened final claim=%+v", claim)
	}
}
