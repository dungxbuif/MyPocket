package entity

import (
	"errors"
	"testing"
	"time"
)

func TestEvaluateDailyReminderDueUsesAccountLocalMinute(t *testing.T) {
	// 14:00 UTC is 21:00 in Asia/Ho_Chi_Minh.
	due, err := EvaluateDailyReminderDue(time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC), "Asia/Ho_Chi_Minh", 21*60, "")
	if err != nil || !due.Due || due.LocalDate != "2026-12-08" || due.LocalMinute != 21*60 {
		t.Fatalf("due=%+v err=%v", due, err)
	}
	// One minute earlier is not due.
	due, err = EvaluateDailyReminderDue(time.Date(2026, 12, 8, 13, 59, 59, 0, time.UTC), "Asia/Ho_Chi_Minh", 21*60, "")
	if err != nil || due.Due || due.LocalMinute != 20*60+59 {
		t.Fatalf("before-time due=%+v err=%v", due, err)
	}
	// A late worker can still send later the same local day.
	due, err = EvaluateDailyReminderDue(time.Date(2026, 12, 8, 15, 30, 0, 0, time.UTC), "Asia/Ho_Chi_Minh", 21*60, "")
	if err != nil || !due.Due || due.LocalDate != "2026-12-08" {
		t.Fatalf("late due=%+v err=%v", due, err)
	}
	// Once claimed for the local date, retries are not due.
	due, err = EvaluateDailyReminderDue(time.Date(2026, 12, 8, 15, 30, 0, 0, time.UTC), "Asia/Ho_Chi_Minh", 21*60, "2026-12-08")
	if err != nil || due.Due {
		t.Fatalf("claimed due=%+v err=%v", due, err)
	}
	// A missed local day is not replayed the next day before the selected time.
	due, err = EvaluateDailyReminderDue(time.Date(2026, 12, 9, 13, 0, 0, 0, time.UTC), "Asia/Ho_Chi_Minh", 21*60, "2026-12-08")
	if err != nil || due.Due || due.LocalDate != "2026-12-09" {
		t.Fatalf("next-day catch-up due=%+v err=%v", due, err)
	}
}

func TestEvaluateDailyReminderDueHandlesDSTAndRepeatedLocalTime(t *testing.T) {
	// Europe/Berlin springs forward at 01:00 UTC on 2026-03-29. Both instants
	// are the same local date, and the schedule remains comparable by minute.
	for _, now := range []time.Time{
		time.Date(2026, 3, 29, 0, 30, 0, 0, time.UTC),
		time.Date(2026, 3, 29, 1, 30, 0, 0, time.UTC),
	} {
		due, err := EvaluateDailyReminderDue(now, "Europe/Berlin", 21*60, "")
		if err != nil || due.LocalDate != "2026-03-29" || due.Due {
			t.Fatalf("spring now=%s due=%+v err=%v", now, due, err)
		}
	}
	// On the autumn fallback the local 02:30 occurs twice. The local-date claim
	// still allows at most one send for 2026-10-25.
	first, err := EvaluateDailyReminderDue(time.Date(2026, 10, 25, 0, 30, 0, 0, time.UTC), "Europe/Berlin", 2*60+30, "")
	if err != nil || !first.Due || first.LocalDate != "2026-10-25" {
		t.Fatalf("first fallback due=%+v err=%v", first, err)
	}
	second, err := EvaluateDailyReminderDue(time.Date(2026, 10, 25, 1, 30, 0, 0, time.UTC), "Europe/Berlin", 2*60+30, first.LocalDate)
	if err != nil || second.Due || second.LocalDate != first.LocalDate {
		t.Fatalf("repeated local hour due=%+v err=%v", second, err)
	}
}

func TestEvaluateDailyReminderDueRejectsInvalidInputAndClockRollback(t *testing.T) {
	for _, minute := range []int{-1, 1440, 5000} {
		if _, err := EvaluateDailyReminderDue(time.Now(), "UTC", minute, ""); !errors.Is(err, ErrDailyReminderMinuteInvalid) {
			t.Fatalf("minute %d err=%v", minute, err)
		}
	}
	if _, err := EvaluateDailyReminderDue(time.Now(), "Not/AZone", 60, ""); !errors.Is(err, ErrDailyReminderTimezoneInvalid) {
		t.Fatalf("timezone err=%v", err)
	}
	if _, err := EvaluateDailyReminderDue(time.Now(), "UTC", 60, "2026-13-01"); !errors.Is(err, ErrDailyReminderClaimInvalid) {
		t.Fatalf("claim date err=%v", err)
	}
	// A clock rollback or a future claim must not create a duplicate.
	due, err := EvaluateDailyReminderDue(time.Date(2026, 12, 8, 23, 0, 0, 0, time.UTC), "UTC", 0, "2026-12-09")
	if err != nil || due.Due {
		t.Fatalf("rollback due=%+v err=%v", due, err)
	}
}

func TestDailyReminderMinuteBoundaries(t *testing.T) {
	for _, minute := range []int{0, 1, 1439} {
		if err := ValidateDailyReminderMinute(minute); err != nil {
			t.Fatalf("minute %d should be valid: %v", minute, err)
		}
	}
	if DefaultDailyReminderMinuteOfDay != 1260 {
		t.Fatalf("default minute=%d", DefaultDailyReminderMinuteOfDay)
	}
}
