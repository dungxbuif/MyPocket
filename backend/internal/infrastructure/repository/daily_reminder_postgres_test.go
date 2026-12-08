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

func TestDailyReminderPostgresOwnerScopeGateAndClaim(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	owner, other := uuid.NewString(), uuid.NewString()
	for _, id := range []string{owner, other} {
		if err := db.Create(&entity.User{ID: id, Email: id + "@daily-reminder.test", GoogleSubject: id, Timezone: "Asia/Ho_Chi_Minh"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		db.Where("owner_id IN ?", []string{owner, other}).Delete(&entity.DailyReminderClaim{})
		db.Where("owner_id IN ?", []string{owner, other}).Delete(&entity.WebPushSubscription{})
		db.Where("owner_id IN ?", []string{owner, other}).Delete(&entity.DailyReminderPreference{})
		db.Where("id IN ?", []string{owner, other}).Delete(&entity.User{})
	})

	repo := NewDailyReminderPostgresRepository(db)
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	preference := &entity.DailyReminderPreference{OwnerID: owner, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
	if err := repo.SavePreference(ctx, preference, true); !errors.Is(err, domain.ErrDailyReminderSubscriptionRequired) {
		t.Fatalf("enable without subscription err=%v", err)
	}

	subscription := &entity.WebPushSubscription{
		ID: uuid.NewString(), OwnerID: owner, Endpoint: "https://fcm.googleapis.com/fcm/send/" + uuid.NewString(),
		EndpointHost: "fcm.googleapis.com", P256DHKey: "p256dh", AuthKey: "auth",
		DeviceLabel: "browser", CreatedAt: now, UpdatedAt: now,
	}
	if err := repo.UpsertSubscription(ctx, subscription); err != nil {
		t.Fatal(err)
	}
	if count, err := repo.CountActiveSubscriptions(ctx, owner); err != nil || count != 1 {
		t.Fatalf("owner count=%d err=%v", count, err)
	}
	// A browser re-subscribing the same endpoint refreshes the row rather than
	// creating a second destination or changing its opaque ID.
	originalID := subscription.ID
	refreshed := *subscription
	refreshed.ID = uuid.NewString()
	refreshed.DeviceLabel = "browser rotated"
	refreshed.UpdatedAt = now.Add(time.Minute)
	if err := repo.UpsertSubscription(ctx, &refreshed); err != nil {
		t.Fatal(err)
	}
	if refreshed.ID != originalID || refreshed.DeviceLabel != "browser rotated" {
		t.Fatalf("refresh id=%s original=%s label=%q", refreshed.ID, originalID, refreshed.DeviceLabel)
	}
	if count, err := repo.CountActiveSubscriptions(ctx, owner); err != nil || count != 1 {
		t.Fatalf("refresh count=%d err=%v", count, err)
	}
	if count, err := repo.CountActiveSubscriptions(ctx, other); err != nil || count != 0 {
		t.Fatalf("foreign count=%d err=%v", count, err)
	}
	if err := repo.SavePreference(ctx, preference, true); err != nil {
		t.Fatal(err)
	}
	stored, err := repo.GetPreference(ctx, owner)
	if err != nil || !stored.Enabled {
		t.Fatalf("stored preference=%+v err=%v", stored, err)
	}
	if _, err := repo.GetPreference(ctx, other); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign preference err=%v", err)
	}

	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	if claimed, err := repo.ClaimDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", now); err != nil || !claimed {
		t.Fatalf("first claim=%v err=%v", claimed, err)
	}
	if claimed, err := repo.ClaimDailyReminder(ctx, owner, localDate, "Asia/Ho_Chi_Minh", now.Add(time.Minute)); err != nil || claimed {
		t.Fatalf("duplicate claim=%v err=%v", claimed, err)
	}
	if claimed, err := repo.ClaimDailyReminder(ctx, other, localDate, "Asia/Ho_Chi_Minh", now); err != nil || !claimed {
		t.Fatalf("same-date foreign claim=%v err=%v", claimed, err)
	}

	if err := repo.RevokeSubscription(ctx, other, subscription.ID, now); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign revoke err=%v", err)
	}
	if err := repo.RevokeSubscription(ctx, owner, subscription.ID, now); err != nil {
		t.Fatal(err)
	}
	// Idempotent retry after sign-out is a success.
	if err := repo.RevokeSubscription(ctx, owner, subscription.ID, now); err != nil {
		t.Fatalf("idempotent revoke err=%v", err)
	}
	stored, err = repo.GetPreference(ctx, owner)
	if err != nil || stored.Enabled {
		t.Fatalf("last revoke must disable preference: %+v err=%v", stored, err)
	}
}

func openDailyReminderTestRepository(t *testing.T) (*gorm.DB, *DailyReminderPostgresRepository) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	return db, NewDailyReminderPostgresRepository(db)
}

func createDailyReminderTestOwners(t *testing.T, db *gorm.DB) []string {
	t.Helper()
	owners := []string{uuid.NewString(), uuid.NewString()}
	for _, id := range owners {
		if err := db.Create(&entity.User{ID: id, Email: id + "@daily-reminder.test", GoogleSubject: id, Timezone: "Asia/Ho_Chi_Minh"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		db.Where("owner_id IN ?", owners).Delete(&entity.DailyReminderClaim{})
		db.Where("owner_id IN ?", owners).Delete(&entity.WebPushSubscription{})
		db.Where("owner_id IN ?", owners).Delete(&entity.DailyReminderPreference{})
		db.Where("id IN ?", owners).Delete(&entity.User{})
	})
	return owners
}

func dailyReminderTestSubscription(ownerID, endpoint, label string, now time.Time) *entity.WebPushSubscription {
	return &entity.WebPushSubscription{
		ID: uuid.NewString(), OwnerID: ownerID, Endpoint: endpoint,
		EndpointHost: "fcm.googleapis.com", P256DHKey: "p256dh-" + uuid.NewString(),
		AuthKey: "auth-" + uuid.NewString(), DeviceLabel: label,
		CreatedAt: now, UpdatedAt: now,
	}
}

func activeEndpointOwners(t *testing.T, db *gorm.DB, endpoint string) []string {
	t.Helper()
	owners := make([]string, 0)
	if err := db.Model(&entity.WebPushSubscription{}).
		Where("endpoint = ? AND revoked_at IS NULL", endpoint).
		Pluck("owner_id", &owners).Error; err != nil {
		t.Fatal(err)
	}
	return owners
}

func TestDailyReminderPostgresTransfersActiveEndpointBetweenOwners(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	ownerA, ownerB := owners[0], owners[1]
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	endpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()

	first := dailyReminderTestSubscription(ownerA, endpoint, "A browser", now)
	if err := repo.UpsertSubscription(ctx, first); err != nil {
		t.Fatal(err)
	}
	enabled := &entity.DailyReminderPreference{OwnerID: ownerA, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
	if err := repo.SavePreference(ctx, enabled, true); err != nil {
		t.Fatal(err)
	}

	// B signs in on the same browser and registers the still-active endpoint.
	// Ownership moves to B and A's last destination disappears in one commit.
	second := dailyReminderTestSubscription(ownerB, endpoint, "B browser", now.Add(time.Minute))
	if err := repo.UpsertSubscription(ctx, second); err != nil {
		t.Fatal(err)
	}
	if got := activeEndpointOwners(t, db, endpoint); len(got) != 1 || got[0] != ownerB {
		t.Fatalf("active endpoint owners=%v want only B", got)
	}
	duplicate := dailyReminderTestSubscription(ownerA, endpoint, "stale A browser", now.Add(time.Minute))
	if err := db.Create(duplicate).Error; err == nil {
		t.Fatal("database must reject a second active owner for the same endpoint")
	}
	if second.ID != first.ID {
		t.Fatalf("transfer must keep the single row id=%q original=%q", second.ID, first.ID)
	}
	if count, err := repo.CountActiveSubscriptions(ctx, ownerA); err != nil || count != 0 {
		t.Fatalf("owner A active count=%d err=%v", count, err)
	}
	if count, err := repo.CountActiveSubscriptions(ctx, ownerB); err != nil || count != 1 {
		t.Fatalf("owner B active count=%d err=%v", count, err)
	}
	storedA, err := repo.GetPreference(ctx, ownerA)
	if err != nil || storedA.Enabled {
		t.Fatalf("last endpoint transfer must disable A: %+v err=%v", storedA, err)
	}
	if err := repo.RevokeSubscription(ctx, ownerA, second.ID, now); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("A must not revoke a transferred endpoint: err=%v", err)
	}
	enabledB := &entity.DailyReminderPreference{OwnerID: ownerB, Enabled: true, MinuteOfDay: 1320, CreatedAt: now, UpdatedAt: now}
	if err := repo.SavePreference(ctx, enabledB, true); err != nil {
		t.Fatalf("B enable after transfer err=%v", err)
	}
	if revoked, err := repo.RevokeAllSubscriptions(ctx, ownerB, now.Add(2*time.Minute)); err != nil || revoked != 1 {
		t.Fatalf("B revoke all revoked=%d err=%v", revoked, err)
	}
}

func TestDailyReminderPostgresTransferKeepsPreviousOwnerEnabledWithAnotherEndpoint(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	ownerA, ownerB := owners[0], owners[1]
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	sharedEndpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()
	otherEndpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()

	for _, endpoint := range []string{sharedEndpoint, otherEndpoint} {
		if err := repo.UpsertSubscription(ctx, dailyReminderTestSubscription(ownerA, endpoint, "A browser", now)); err != nil {
			t.Fatal(err)
		}
	}
	enabled := &entity.DailyReminderPreference{OwnerID: ownerA, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
	if err := repo.SavePreference(ctx, enabled, true); err != nil {
		t.Fatal(err)
	}
	if err := repo.UpsertSubscription(ctx, dailyReminderTestSubscription(ownerB, sharedEndpoint, "B browser", now.Add(time.Minute))); err != nil {
		t.Fatal(err)
	}
	storedA, err := repo.GetPreference(ctx, ownerA)
	if err != nil || !storedA.Enabled {
		t.Fatalf("A still has another active endpoint: %+v err=%v", storedA, err)
	}
	if count, err := repo.CountActiveSubscriptions(ctx, ownerA); err != nil || count != 1 {
		t.Fatalf("owner A active count=%d err=%v", count, err)
	}
}

func TestDailyReminderPostgresSerializesEnableWithLastRevoke(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owner := createDailyReminderTestOwners(t, db)[0]
	ctx := context.Background()

	for i := 0; i < 25; i++ {
		now := time.Date(2026, 12, 8, 14, i, 0, 0, time.UTC)
		endpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()
		subscription := dailyReminderTestSubscription(owner, endpoint, "browser", now)
		if err := repo.UpsertSubscription(ctx, subscription); err != nil {
			t.Fatal(err)
		}
		preference := &entity.DailyReminderPreference{OwnerID: owner, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
		if err := repo.SavePreference(ctx, preference, true); err != nil {
			t.Fatal(err)
		}

		start := make(chan struct{})
		var wait sync.WaitGroup
		var enableErr, revokeErr error
		wait.Add(2)
		go func() {
			defer wait.Done()
			<-start
			enable, minute := true, 1261
			enableErr = repo.SavePreference(ctx, &entity.DailyReminderPreference{
				OwnerID: owner, Enabled: enable, MinuteOfDay: minute, CreatedAt: now, UpdatedAt: now,
			}, true)
		}()
		go func() {
			defer wait.Done()
			<-start
			_, revokeErr = repo.RevokeAllSubscriptions(ctx, owner, now.Add(time.Second))
		}()
		close(start)
		wait.Wait()
		if enableErr != nil && !errors.Is(enableErr, domain.ErrDailyReminderSubscriptionRequired) {
			t.Fatalf("iteration %d enable err=%v", i, enableErr)
		}
		if revokeErr != nil {
			t.Fatalf("iteration %d revoke err=%v", i, revokeErr)
		}
		stored, err := repo.GetPreference(ctx, owner)
		if err != nil {
			t.Fatal(err)
		}
		count, err := repo.CountActiveSubscriptions(ctx, owner)
		if err != nil {
			t.Fatal(err)
		}
		if stored.Enabled || count != 0 {
			t.Fatalf("iteration %d left enabled=%t active=%d after last revoke", i, stored.Enabled, count)
		}
	}
}

func TestDailyReminderPostgresSerializesEnableWithLastSubscriptionRevoke(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owner := createDailyReminderTestOwners(t, db)[0]
	ctx := context.Background()

	for i := 0; i < 25; i++ {
		now := time.Date(2026, 12, 8, 15, i, 0, 0, time.UTC)
		endpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()
		subscription := dailyReminderTestSubscription(owner, endpoint, "browser", now)
		if err := repo.UpsertSubscription(ctx, subscription); err != nil {
			t.Fatal(err)
		}
		preference := &entity.DailyReminderPreference{OwnerID: owner, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
		if err := repo.SavePreference(ctx, preference, true); err != nil {
			t.Fatal(err)
		}

		start := make(chan struct{})
		var wait sync.WaitGroup
		var enableErr, revokeErr error
		wait.Add(2)
		go func() {
			defer wait.Done()
			<-start
			enable, minute := true, 1262
			enableErr = repo.SavePreference(ctx, &entity.DailyReminderPreference{
				OwnerID: owner, Enabled: enable, MinuteOfDay: minute, CreatedAt: now, UpdatedAt: now,
			}, true)
		}()
		go func() {
			defer wait.Done()
			<-start
			revokeErr = repo.RevokeSubscription(ctx, owner, subscription.ID, now.Add(time.Second))
		}()
		close(start)
		wait.Wait()
		if enableErr != nil && !errors.Is(enableErr, domain.ErrDailyReminderSubscriptionRequired) {
			t.Fatalf("iteration %d enable err=%v", i, enableErr)
		}
		if revokeErr != nil {
			t.Fatalf("iteration %d revoke err=%v", i, revokeErr)
		}
		stored, err := repo.GetPreference(ctx, owner)
		if err != nil {
			t.Fatal(err)
		}
		count, err := repo.CountActiveSubscriptions(ctx, owner)
		if err != nil {
			t.Fatal(err)
		}
		if stored.Enabled || count != 0 {
			t.Fatalf("iteration %d left enabled=%t active=%d after last revoke", i, stored.Enabled, count)
		}
	}
}

func TestDailyReminderPostgresOwnerOperationsShareAdvisoryLock(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owner := createDailyReminderTestOwners(t, db)[0]
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 16, 0, 0, 0, time.UTC)
	endpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()
	if err := repo.UpsertSubscription(ctx, dailyReminderTestSubscription(owner, endpoint, "browser", now)); err != nil {
		t.Fatal(err)
	}
	preference := &entity.DailyReminderPreference{OwnerID: owner, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
	if err := repo.SavePreference(ctx, preference, true); err != nil {
		t.Fatal(err)
	}

	blocker := db.Begin()
	if blocker.Error != nil {
		t.Fatal(blocker.Error)
	}
	if err := blocker.Exec(
		"SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
		dailyReminderOwnerLockKeyPrefix+owner,
	).Error; err != nil {
		_ = blocker.Rollback()
		t.Fatal(err)
	}

	start := make(chan struct{})
	var wait sync.WaitGroup
	wait.Add(2)
	go func() {
		defer wait.Done()
		<-start
		enable, minute := true, 1263
		_ = repo.SavePreference(ctx, &entity.DailyReminderPreference{
			OwnerID: owner, Enabled: enable, MinuteOfDay: minute, CreatedAt: now, UpdatedAt: now,
		}, true)
	}()
	go func() {
		defer wait.Done()
		<-start
		_, _ = repo.RevokeAllSubscriptions(ctx, owner, now.Add(time.Second))
	}()
	close(start)

	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int64
		if err := db.Raw("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted").Scan(&waiting).Error; err != nil {
			_ = blocker.Rollback()
			t.Fatal(err)
		}
		if waiting >= 2 {
			break
		}
		if time.Now().After(deadline) {
			_ = blocker.Rollback()
			t.Fatalf("only %d owner operations waited on the shared advisory lock", waiting)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := blocker.Rollback().Error; err != nil {
		t.Fatal(err)
	}
	wait.Wait()

	stored, err := repo.GetPreference(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	count, err := repo.CountActiveSubscriptions(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Enabled || count != 0 {
		t.Fatalf("shared lock release left enabled=%t active=%d", stored.Enabled, count)
	}
}

func TestDailyReminderPostgresSerializesTransferWithPreviousOwnerEnable(t *testing.T) {
	db, repo := openDailyReminderTestRepository(t)
	owners := createDailyReminderTestOwners(t, db)
	ownerA, ownerB := owners[0], owners[1]
	ctx := context.Background()

	for i := 0; i < 20; i++ {
		now := time.Date(2026, 12, 8, 17, i, 0, 0, time.UTC)
		endpoint := "https://fcm.googleapis.com/fcm/send/" + uuid.NewString()
		if err := repo.UpsertSubscription(ctx, dailyReminderTestSubscription(ownerA, endpoint, "A browser", now)); err != nil {
			t.Fatal(err)
		}
		preference := &entity.DailyReminderPreference{OwnerID: ownerA, Enabled: true, MinuteOfDay: 1260, CreatedAt: now, UpdatedAt: now}
		if err := repo.SavePreference(ctx, preference, true); err != nil {
			t.Fatal(err)
		}

		start := make(chan struct{})
		var wait sync.WaitGroup
		var enableErr, transferErr error
		wait.Add(2)
		go func() {
			defer wait.Done()
			<-start
			enable, minute := true, 1264
			enableErr = repo.SavePreference(ctx, &entity.DailyReminderPreference{
				OwnerID: ownerA, Enabled: enable, MinuteOfDay: minute, CreatedAt: now, UpdatedAt: now,
			}, true)
		}()
		go func() {
			defer wait.Done()
			<-start
			transferErr = repo.UpsertSubscription(ctx, dailyReminderTestSubscription(ownerB, endpoint, "B browser", now.Add(time.Second)))
		}()
		close(start)
		wait.Wait()
		if enableErr != nil && !errors.Is(enableErr, domain.ErrDailyReminderSubscriptionRequired) {
			t.Fatalf("iteration %d enable err=%v", i, enableErr)
		}
		if transferErr != nil {
			t.Fatalf("iteration %d transfer err=%v", i, transferErr)
		}
		storedA, err := repo.GetPreference(ctx, ownerA)
		if err != nil {
			t.Fatal(err)
		}
		countA, err := repo.CountActiveSubscriptions(ctx, ownerA)
		if err != nil {
			t.Fatal(err)
		}
		countB, err := repo.CountActiveSubscriptions(ctx, ownerB)
		if err != nil {
			t.Fatal(err)
		}
		activeOwners := activeEndpointOwners(t, db, endpoint)
		if storedA.Enabled || countA != 0 || countB != 1 || len(activeOwners) != 1 || activeOwners[0] != ownerB {
			t.Fatalf("iteration %d transfer race left A enabled=%t activeA=%d activeB=%d owners=%v", i, storedA.Enabled, countA, countB, activeOwners)
		}
		if _, err := repo.RevokeAllSubscriptions(ctx, ownerB, now.Add(2*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
}
