package repository

import (
	"context"
	"errors"
	"os"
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
