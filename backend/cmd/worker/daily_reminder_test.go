package main

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/infrastructure/push"
	"github.com/mypocket/backend/internal/repository"
)

type dailyReminderRepoFake struct {
	schedules     []repository.DailyReminderSchedule
	preferences   map[string]*entity.DailyReminderPreference
	jobs          []repository.DailyReminderDeliveryJob
	targets       map[string][]entity.DailyReminderDeliveryTarget
	subscriptions map[string]entity.WebPushSubscription
	enqueued      []dailyReminderEnqueue
	expired       []string
	finished      []dailyReminderFinish
	cancelled     []dailyReminderCancel
	heartbeats    int
	active        bool
}

type dailyReminderEnqueue struct {
	OwnerID   string
	LocalDate string
	Timezone  string
}

type dailyReminderFinish struct {
	Job      repository.DailyReminderDeliveryJob
	Outcomes []repository.DailyReminderTargetOutcome
}

type dailyReminderCancel struct {
	Job    repository.DailyReminderDeliveryJob
	State  string
	Reason string
}

func dailyReminderTargetKey(ownerID string, localDate time.Time) string {
	return ownerID + "|" + localDate.Format("2006-01-02")
}

func (f *dailyReminderRepoFake) ListEnabledDailyReminderSchedules(context.Context) ([]repository.DailyReminderSchedule, error) {
	return f.schedules, nil
}

func (f *dailyReminderRepoFake) GetPreference(_ context.Context, ownerID string) (*entity.DailyReminderPreference, error) {
	preference := f.preferences[ownerID]
	if preference == nil {
		return nil, repository.ErrNotFound
	}
	copy := *preference
	return &copy, nil
}

func (f *dailyReminderRepoFake) EnqueueDailyReminder(_ context.Context, ownerID string, localDate time.Time, timezone string, _ time.Time) (bool, error) {
	for _, item := range f.enqueued {
		if item.OwnerID == ownerID && item.LocalDate == localDate.Format("2006-01-02") {
			return false, nil
		}
	}
	f.enqueued = append(f.enqueued, dailyReminderEnqueue{OwnerID: ownerID, LocalDate: localDate.Format("2006-01-02"), Timezone: timezone})
	return true, nil
}

func (f *dailyReminderRepoFake) ExpireStaleDailyReminderDeliveries(_ context.Context, ownerID string, localDate time.Time, _ time.Time) (int, error) {
	f.expired = append(f.expired, ownerID+"|"+localDate.Format("2006-01-02"))
	return 0, nil
}

func (f *dailyReminderRepoFake) ClaimDailyReminderDeliveries(context.Context, time.Time, int, time.Duration) ([]repository.DailyReminderDeliveryJob, error) {
	jobs := f.jobs
	f.jobs = nil
	return jobs, nil
}

func (f *dailyReminderRepoFake) ListDailyReminderTargets(_ context.Context, ownerID string, localDate time.Time) ([]entity.DailyReminderDeliveryTarget, error) {
	return f.targets[dailyReminderTargetKey(ownerID, localDate)], nil
}

func (f *dailyReminderRepoFake) LoadDailyReminderSubscription(_ context.Context, ownerID, subscriptionID string) (*entity.WebPushSubscription, error) {
	subscription, ok := f.subscriptions[ownerID+"|"+subscriptionID]
	if !ok || subscription.RevokedAt != nil {
		return nil, repository.ErrNotFound
	}
	copy := subscription
	return &copy, nil
}

func (f *dailyReminderRepoFake) FinishDailyReminderDelivery(_ context.Context, job repository.DailyReminderDeliveryJob, outcomes []repository.DailyReminderTargetOutcome, _ time.Time) error {
	f.finished = append(f.finished, dailyReminderFinish{Job: job, Outcomes: outcomes})
	return nil
}

func (f *dailyReminderRepoFake) CancelDailyReminderDelivery(_ context.Context, job repository.DailyReminderDeliveryJob, state, reason string, _ time.Time) error {
	f.cancelled = append(f.cancelled, dailyReminderCancel{Job: job, State: state, Reason: reason})
	return nil
}

func (f *dailyReminderRepoFake) RecordDailyReminderWorkerHeartbeat(context.Context, time.Time) error {
	f.heartbeats++
	return nil
}

func (f *dailyReminderRepoFake) DailyReminderWorkerActive(context.Context, time.Time, time.Duration) (bool, error) {
	return f.active, nil
}

type dailyReminderTransportFake struct {
	calls    int
	response push.WebPushResponse
	err      error
	last     push.WebPushSubscription
	lastBody []byte
}

func (f *dailyReminderTransportFake) Send(_ context.Context, subscription push.WebPushSubscription, payload []byte) (push.WebPushResponse, error) {
	f.calls++
	f.last = subscription
	f.lastBody = append([]byte(nil), payload...)
	return f.response, f.err
}

type dailyReminderEndpointsFake struct{ err error }

func (f dailyReminderEndpointsFake) Validate(_ context.Context, raw string) (string, string, error) {
	if f.err != nil {
		return "", "", f.err
	}
	return raw, "fcm.googleapis.com", nil
}

func dailyReminderTestJob(ownerID string, localDate time.Time) repository.DailyReminderDeliveryJob {
	return repository.DailyReminderDeliveryJob{
		OwnerID:    ownerID,
		LocalDate:  localDate,
		Timezone:   "Asia/Ho_Chi_Minh",
		Attempts:   1,
		LeaseUntil: time.Date(2026, 12, 8, 14, 5, 0, 0, time.UTC),
	}
}

func dailyReminderTestTarget(ownerID string, localDate time.Time, subscriptionID string) entity.DailyReminderDeliveryTarget {
	return entity.DailyReminderDeliveryTarget{
		OwnerID:        ownerID,
		LocalDate:      localDate,
		SubscriptionID: subscriptionID,
		State:          entity.DailyReminderTargetPending,
		AvailableAt:    time.Date(2026, 12, 8, 13, 0, 0, 0, time.UTC),
	}
}

func TestDailyReminderPassBoundsTargetsWithinLease(t *testing.T) {
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	date := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	owner := "owner-many"
	targets := make([]entity.DailyReminderDeliveryTarget, dailyReminderTargetsPerLease+2)
	subscriptions := make(map[string]entity.WebPushSubscription)
	for i := range targets {
		id := "sub-" + strconv.Itoa(i)
		targets[i] = dailyReminderTestTarget(owner, date, id)
		subscriptions[owner+"|"+id] = entity.WebPushSubscription{ID: id, OwnerID: owner, Endpoint: "https://fcm.googleapis.com/fcm/send/" + id}
	}
	repo := &dailyReminderRepoFake{
		preferences:   map[string]*entity.DailyReminderPreference{owner: {OwnerID: owner, Enabled: true, MinuteOfDay: 21 * 60}},
		jobs:          []repository.DailyReminderDeliveryJob{dailyReminderTestJob(owner, date)},
		targets:       map[string][]entity.DailyReminderDeliveryTarget{dailyReminderTargetKey(owner, date): targets},
		subscriptions: subscriptions,
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	result, err := runDailyReminderPass(context.Background(), repo, transport, dailyReminderEndpointsFake{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if result.Sent != dailyReminderTargetsPerLease || transport.calls != dailyReminderTargetsPerLease || len(repo.finished) != 1 || len(repo.finished[0].Outcomes) != dailyReminderTargetsPerLease {
		t.Fatalf("lease target cap not enforced: result=%+v calls=%d finishes=%+v", result, transport.calls, repo.finished)
	}
}

func TestRunDailyReminderPassEnqueuesOnlyDueOwnersAndSendsOnce(t *testing.T) {
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC) // 21:00 Asia/Ho_Chi_Minh
	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	ownerID, subscriptionID := "owner-1", "sub-1"
	repo := &dailyReminderRepoFake{
		schedules: []repository.DailyReminderSchedule{
			{OwnerID: ownerID, MinuteOfDay: 21 * 60, Timezone: "Asia/Ho_Chi_Minh"},
			{OwnerID: "owner-2", MinuteOfDay: 22 * 60, Timezone: "Asia/Ho_Chi_Minh"},
		},
		preferences: map[string]*entity.DailyReminderPreference{
			ownerID: {OwnerID: ownerID, Enabled: true, MinuteOfDay: 21 * 60},
		},
		jobs: []repository.DailyReminderDeliveryJob{dailyReminderTestJob(ownerID, localDate)},
		targets: map[string][]entity.DailyReminderDeliveryTarget{
			dailyReminderTargetKey(ownerID, localDate): {dailyReminderTestTarget(ownerID, localDate, subscriptionID)},
		},
		subscriptions: map[string]entity.WebPushSubscription{
			ownerID + "|" + subscriptionID: {ID: subscriptionID, OwnerID: ownerID, Endpoint: "https://fcm.googleapis.com/fcm/send/sub-1", P256DHKey: "p256dh", AuthKey: "auth"},
		},
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	result, err := runDailyReminderPass(context.Background(), repo, transport, dailyReminderEndpointsFake{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if result.Enqueued != 1 || result.Sent != 1 || len(repo.enqueued) != 1 || repo.enqueued[0].OwnerID != ownerID || repo.enqueued[0].LocalDate != "2026-12-08" {
		t.Fatalf("result=%+v enqueued=%+v", result, repo.enqueued)
	}
	if repo.heartbeats != 0 {
		t.Fatalf("worker pass must not record a duplicate heartbeat: %d", repo.heartbeats)
	}
	if transport.calls != 1 || len(repo.finished) != 1 || len(repo.finished[0].Outcomes) != 1 || repo.finished[0].Outcomes[0].State != entity.DailyReminderTargetSent {
		t.Fatalf("calls=%d finished=%+v", transport.calls, repo.finished)
	}
	if string(transport.lastBody) != string(dailyReminderPayload) {
		t.Fatalf("payload=%s", transport.lastBody)
	}
	if transport.last.Endpoint == "" || transport.last.P256DHKey == "" {
		t.Fatalf("sender received no server-side destination: %+v", transport.last)
	}
	// A second overlapping pass finds no unclaimed lease and cannot send again.
	result, err = runDailyReminderPass(context.Background(), repo, transport, dailyReminderEndpointsFake{}, now)
	if err != nil || result.Sent != 0 || transport.calls != 1 {
		t.Fatalf("second pass result=%+v calls=%d err=%v", result, transport.calls, err)
	}
}

func TestRunDailyReminderPassDoesNotBackfillPreviousLocalDate(t *testing.T) {
	now := time.Date(2026, 12, 9, 3, 0, 0, 0, time.UTC) // 10:00 Asia/Ho_Chi_Minh
	yesterday := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	ownerID, subscriptionID := "owner-1", "sub-1"
	repo := &dailyReminderRepoFake{
		preferences: map[string]*entity.DailyReminderPreference{ownerID: {OwnerID: ownerID, Enabled: true, MinuteOfDay: 21 * 60}},
		jobs:        []repository.DailyReminderDeliveryJob{dailyReminderTestJob(ownerID, yesterday)},
		targets: map[string][]entity.DailyReminderDeliveryTarget{
			dailyReminderTargetKey(ownerID, yesterday): {dailyReminderTestTarget(ownerID, yesterday, subscriptionID)},
		},
		subscriptions: map[string]entity.WebPushSubscription{
			ownerID + "|" + subscriptionID: {ID: subscriptionID, OwnerID: ownerID, Endpoint: "https://fcm.googleapis.com/fcm/send/sub-1"},
		},
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	if _, err := runDailyReminderPass(context.Background(), repo, transport, dailyReminderEndpointsFake{}, now); err != nil {
		t.Fatal(err)
	}
	if transport.calls != 0 {
		t.Fatalf("backfilled previous day with %d send(s)", transport.calls)
	}
	if len(repo.cancelled) != 1 || repo.cancelled[0].Reason != "stale_local_date" || repo.cancelled[0].State != entity.DailyReminderDeliveryExpired {
		t.Fatalf("cancelled=%+v", repo.cancelled)
	}
}

func TestRunDailyReminderPassHonorsPreferenceEditBeforeSend(t *testing.T) {
	now := time.Date(2026, 12, 8, 14, 5, 0, 0, time.UTC) // 21:05 Asia/Ho_Chi_Minh
	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	ownerID, subscriptionID := "owner-1", "sub-1"
	repo := &dailyReminderRepoFake{
		preferences: map[string]*entity.DailyReminderPreference{
			// The owner moved the reminder later after the delivery was queued.
			ownerID: {OwnerID: ownerID, Enabled: true, MinuteOfDay: 22 * 60},
		},
		jobs: []repository.DailyReminderDeliveryJob{dailyReminderTestJob(ownerID, localDate)},
		targets: map[string][]entity.DailyReminderDeliveryTarget{
			dailyReminderTargetKey(ownerID, localDate): {dailyReminderTestTarget(ownerID, localDate, subscriptionID)},
		},
		subscriptions: map[string]entity.WebPushSubscription{
			ownerID + "|" + subscriptionID: {ID: subscriptionID, OwnerID: ownerID, Endpoint: "https://fcm.googleapis.com/fcm/send/sub-1"},
		},
	}
	transport := &dailyReminderTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	if _, err := runDailyReminderPass(context.Background(), repo, transport, dailyReminderEndpointsFake{}, now); err != nil {
		t.Fatal(err)
	}
	if transport.calls != 0 {
		t.Fatalf("sent after a later same-day preference edit: %d", transport.calls)
	}
	if len(repo.cancelled) != 1 || repo.cancelled[0].Reason != "preference_not_due" {
		t.Fatalf("cancelled=%+v", repo.cancelled)
	}
}

func TestProcessDailyReminderDeliveryClassifiesProviderAndOwnershipOutcomes(t *testing.T) {
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	localDate := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name          string
		response      push.WebPushResponse
		sendErr       error
		endpointErr   error
		subscription  bool
		wantState     string
		wantReason    string
		wantSendCalls int
	}{
		{"sent", push.WebPushResponse{StatusCode: 201}, nil, nil, true, entity.DailyReminderTargetSent, "", 1},
		{"gone revokes", push.WebPushResponse{StatusCode: 410}, nil, nil, true, entity.DailyReminderTargetRevoked, "subscription_gone", 1},
		{"transient retries", push.WebPushResponse{StatusCode: 503}, nil, nil, true, entity.DailyReminderTargetRetry, "provider_transient", 1},
		{"rejected", push.WebPushResponse{StatusCode: 401}, nil, nil, true, entity.DailyReminderTargetFailed, "provider_rejected", 1},
		{"redirect refused", push.WebPushResponse{StatusCode: 307}, nil, nil, true, entity.DailyReminderTargetFailed, "redirect_rejected", 1},
		{"transport retries", push.WebPushResponse{}, errors.New("network down"), nil, true, entity.DailyReminderTargetRetry, "transport_error", 1},
		{"unsafe destination", push.WebPushResponse{}, push.ErrWebPushUnsafeDestination, nil, true, entity.DailyReminderTargetFailed, "unsafe_destination", 1},
		{"endpoint validation retries", push.WebPushResponse{}, nil, errors.New("private DNS"), true, entity.DailyReminderTargetRetry, "endpoint_validation_error", 0},
		{"revoked subscription", push.WebPushResponse{}, nil, nil, false, entity.DailyReminderTargetRevoked, "subscription_unavailable", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ownerID, subscriptionID := "owner-1", "sub-1"
			repo := &dailyReminderRepoFake{
				preferences: map[string]*entity.DailyReminderPreference{ownerID: {OwnerID: ownerID, Enabled: true, MinuteOfDay: 21 * 60}},
				targets: map[string][]entity.DailyReminderDeliveryTarget{
					dailyReminderTargetKey(ownerID, localDate): {dailyReminderTestTarget(ownerID, localDate, subscriptionID)},
				},
				subscriptions: map[string]entity.WebPushSubscription{},
			}
			if tc.subscription {
				repo.subscriptions[ownerID+"|"+subscriptionID] = entity.WebPushSubscription{
					ID: subscriptionID, OwnerID: ownerID,
					Endpoint: "https://fcm.googleapis.com/fcm/send/sub-1", P256DHKey: "p256dh", AuthKey: "auth",
				}
			}
			transport := &dailyReminderTransportFake{response: tc.response, err: tc.sendErr}
			job := dailyReminderTestJob(ownerID, localDate)
			result, err := processDailyReminderDeliveryResult(context.Background(), repo, transport, dailyReminderEndpointsFake{err: tc.endpointErr}, job, now)
			if err != nil {
				t.Fatal(err)
			}
			if transport.calls != tc.wantSendCalls {
				t.Fatalf("send calls=%d want=%d result=%+v", transport.calls, tc.wantSendCalls, result)
			}
			if len(repo.finished) != 1 || len(repo.finished[0].Outcomes) != 1 {
				t.Fatalf("finished=%+v", repo.finished)
			}
			outcome := repo.finished[0].Outcomes[0]
			if outcome.State != tc.wantState || outcome.Reason != tc.wantReason {
				t.Fatalf("outcome=%+v want state=%s reason=%s", outcome, tc.wantState, tc.wantReason)
			}
			if outcome.State == entity.DailyReminderTargetRetry && !outcome.AvailableAt.Equal(now.Add(dailyReminderRetryBase)) {
				t.Fatalf("retry available=%s want=%s", outcome.AvailableAt, now.Add(dailyReminderRetryBase))
			}
		})
	}
}

func TestDailyReminderRetryIsBoundedAndNeverCrossesLocalDate(t *testing.T) {
	now := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)
	job := dailyReminderTestJob("owner-1", time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC))
	for attempt := 1; attempt < entity.DailyReminderMaxTargetAttempts; attempt++ {
		outcome := dailyReminderRetryOutcome(job, "sub-1", attempt, "provider_transient", now)
		if outcome.State != entity.DailyReminderTargetRetry || outcome.AvailableAt.IsZero() {
			t.Fatalf("attempt %d outcome=%+v", attempt, outcome)
		}
	}
	outcome := dailyReminderRetryOutcome(job, "sub-1", entity.DailyReminderMaxTargetAttempts, "provider_transient", now)
	if outcome.State != entity.DailyReminderTargetFailed || outcome.Reason != "retry_exhausted" {
		t.Fatalf("exhausted outcome=%+v", outcome)
	}
	// 23:59:50 local with the one-minute base backoff would cross midnight.
	late := time.Date(2026, 12, 8, 16, 59, 50, 0, time.UTC)
	outcome = dailyReminderRetryOutcome(job, "sub-1", 1, "provider_transient", late)
	if outcome.State != entity.DailyReminderTargetFailed || outcome.Reason != "retry_window_closed" {
		t.Fatalf("midnight outcome=%+v", outcome)
	}
}

func TestEnqueueDueDailyRemindersDeduplicatesSameLocalDateAcrossDST(t *testing.T) {
	repo := &dailyReminderRepoFake{schedules: []repository.DailyReminderSchedule{
		{OwnerID: "berlin", MinuteOfDay: 2*60 + 30, Timezone: "Europe/Berlin"},
	}}
	// Both instants are the repeated local 02:30 on the autumn fallback day.
	for _, now := range []time.Time{
		time.Date(2026, 10, 25, 0, 30, 0, 0, time.UTC),
		time.Date(2026, 10, 25, 1, 30, 0, 0, time.UTC),
	} {
		if _, err := runDailyReminderPass(context.Background(), repo, &dailyReminderTransportFake{}, dailyReminderEndpointsFake{}, now); err != nil {
			t.Fatal(err)
		}
	}
	if len(repo.enqueued) != 1 || repo.enqueued[0].LocalDate != "2026-10-25" {
		t.Fatalf("enqueued=%+v", repo.enqueued)
	}
}
