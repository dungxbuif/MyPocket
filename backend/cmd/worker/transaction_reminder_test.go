package main

// Sender and transport slice (ADR-033): the worker-facing transaction
// reminder pass must expire late rows first, claim exactly one job at a time
// immediately before processing it, re-read the clock at every recheck and
// send, deliver only the fixed versioned payload with an opaque SHA-256
// derived Topic/tag, bound the per-send TTL by the remaining reminder
// window, classify provider outcomes and fence every state change with the
// claimed lease. No financial, owner or endpoint content may reach the
// payload, Topic or any recorded reason. These tests use fakes only; the
// disposable PostgreSQL end-to-end proof lives in
// transaction_reminder_integration_test.go.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/infrastructure/push"
	"github.com/mypocket/backend/internal/repository"
)

var (
	trtNow      = time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	trtLeaseEnd = trtNow.Add(transactionReminderLease)
)

// trtTag mirrors the worker's derivation independently: a SHA-256 digest of
// the random job ID, reduced to an opaque 32-character URL-safe string.
func trtTag(jobID string) string {
	sum := sha256.Sum256([]byte(jobID))
	return hex.EncodeToString(sum[:16])
}

func trtJob(id string, remindAt time.Time) repository.TransactionReminderDeliveryJob {
	return repository.TransactionReminderDeliveryJob{
		ID: id, OwnerID: "owner-tr", TransactionID: "tx-" + id,
		ReminderRevision: 2, RemindAt: remindAt, Attempts: 1, LeaseUntil: trtLeaseEnd,
	}
}

func trtTarget(jobID, subscriptionID string, attempts int) entity.TransactionReminderTarget {
	return entity.TransactionReminderTarget{
		JobID:          jobID,
		SubscriptionID: subscriptionID,
		State:          entity.TransactionReminderTargetPending,
		Attempts:       attempts,
		AvailableAt:    trtNow.Add(-time.Minute),
		CreatedAt:      trtNow.Add(-2 * time.Minute),
		UpdatedAt:      trtNow.Add(-2 * time.Minute),
	}
}

// newTransactionReminderClock returns a clock reading the given instants in
// order; the last instant repeats for further reads.
func newTransactionReminderClock(times ...time.Time) func() time.Time {
	index := 0
	return func() time.Time {
		at := times[len(times)-1]
		if index < len(times) {
			at = times[index]
		}
		index++
		return at
	}
}

type trtExpireCall struct {
	Now      time.Time
	Lateness time.Duration
	Limit    int
}

type trtClaimCall struct {
	Now      time.Time
	Lateness time.Duration
	Limit    int
	Lease    time.Duration
}

type trtFinishRecord struct {
	Job      repository.TransactionReminderDeliveryJob
	Outcomes []repository.TransactionReminderTargetOutcome
	Now      time.Time
}

type trtCancelRecord struct {
	Job    repository.TransactionReminderDeliveryJob
	Reason string
	Now    time.Time
}

type trtQueueFake struct {
	expireCalls      []trtExpireCall
	claimCalls       []trtClaimCall
	jobs             []repository.TransactionReminderDeliveryJob
	recheckTimes     []time.Time
	recheckQ         map[string][]repository.TransactionReminderRecheck
	recheckErr       error
	materialed       []repository.TransactionReminderDeliveryJob
	materialErrs     map[string]error
	targets          map[string][]entity.TransactionReminderTarget
	subscriptions    map[string]entity.WebPushSubscription
	subscriptionErrs map[string]error
	finishes         []trtFinishRecord
	cancels          []trtCancelRecord
	finishErr        error
	cancelErr        error
}

func (f *trtQueueFake) ExpireLateTransactionReminders(_ context.Context, now time.Time, lateness time.Duration, limit int) (int, error) {
	f.expireCalls = append(f.expireCalls, trtExpireCall{Now: now, Lateness: lateness, Limit: limit})
	return 1, nil
}

func (f *trtQueueFake) ClaimDueTransactionReminders(_ context.Context, now time.Time, lateness time.Duration, limit int, lease time.Duration) ([]repository.TransactionReminderDeliveryJob, error) {
	f.claimCalls = append(f.claimCalls, trtClaimCall{Now: now, Lateness: lateness, Limit: limit, Lease: lease})
	if len(f.jobs) == 0 {
		return nil, nil
	}
	job := f.jobs[0]
	f.jobs = f.jobs[1:]
	return []repository.TransactionReminderDeliveryJob{job}, nil
}

func (f *trtQueueFake) MaterializeTransactionReminderTargets(_ context.Context, job repository.TransactionReminderDeliveryJob, now time.Time) ([]entity.TransactionReminderTarget, error) {
	f.materialed = append(f.materialed, job)
	if err, ok := f.materialErrs[job.ID]; ok {
		return nil, err
	}
	targets := append([]entity.TransactionReminderTarget(nil), f.targets[job.ID]...)
	return targets, nil
}

func (f *trtQueueFake) RecheckTransactionReminder(_ context.Context, job repository.TransactionReminderDeliveryJob, now time.Time) (repository.TransactionReminderRecheck, error) {
	f.recheckTimes = append(f.recheckTimes, now)
	if job.ID == "recheck-error" {
		return repository.TransactionReminderRecheck{}, f.recheckErr
	}
	if overrides := f.recheckQ[job.ID]; len(overrides) > 0 {
		f.recheckQ[job.ID] = overrides[1:]
		return overrides[0], nil
	}
	// The default mirrors the repository's window rules against the fresh
	// clock, so a stale pass-start timestamp cannot authorize a send here.
	switch {
	case now.Before(job.RemindAt):
		return repository.TransactionReminderRecheck{Sendable: false, Reason: "not_due"}, nil
	case now.After(job.RemindAt.Add(repository.TransactionReminderDeliveryLateness)):
		return repository.TransactionReminderRecheck{Sendable: false, Reason: "late"}, nil
	}
	return repository.TransactionReminderRecheck{Sendable: true}, nil
}

func (f *trtQueueFake) LoadTransactionReminderSubscription(_ context.Context, ownerID, subscriptionID string) (*entity.WebPushSubscription, error) {
	if err, ok := f.subscriptionErrs[ownerID+"|"+subscriptionID]; ok {
		return nil, err
	}
	subscription, ok := f.subscriptions[ownerID+"|"+subscriptionID]
	if !ok || subscription.RevokedAt != nil {
		return nil, repository.ErrNotFound
	}
	copy := subscription
	return &copy, nil
}

func (f *trtQueueFake) FinishTransactionReminderDelivery(_ context.Context, job repository.TransactionReminderDeliveryJob, outcomes []repository.TransactionReminderTargetOutcome, now time.Time) error {
	f.finishes = append(f.finishes, trtFinishRecord{Job: job, Outcomes: outcomes, Now: now})
	return f.finishErr
}

func (f *trtQueueFake) CancelTransactionReminderDelivery(_ context.Context, job repository.TransactionReminderDeliveryJob, reason string, now time.Time) error {
	f.cancels = append(f.cancels, trtCancelRecord{Job: job, Reason: reason, Now: now})
	return f.cancelErr
}

type trtTransportFake struct {
	calls    int
	response push.WebPushResponse
	err      error
	last     push.WebPushSubscription
	lastBody []byte
	lastOpts push.WebPushSendOptions
	subs     []push.WebPushSubscription
}

func (f *trtTransportFake) SendWithOptions(_ context.Context, subscription push.WebPushSubscription, payload []byte, options push.WebPushSendOptions) (push.WebPushResponse, error) {
	f.calls++
	f.subs = append(f.subs, subscription)
	f.last = subscription
	f.lastBody = append(f.lastBody, payload...)
	f.lastOpts = options
	return f.response, f.err
}

type trtEndpointsFake struct{ err error }

func (f trtEndpointsFake) Validate(_ context.Context, raw string) (string, string, error) {
	if f.err != nil {
		return "", "", f.err
	}
	return raw, "fcm.googleapis.com", nil
}

func trtPassableQueue(jobs ...repository.TransactionReminderDeliveryJob) *trtQueueFake {
	queue := &trtQueueFake{
		jobs:             jobs,
		targets:          map[string][]entity.TransactionReminderTarget{},
		subscriptions:    map[string]entity.WebPushSubscription{},
		subscriptionErrs: map[string]error{},
	}
	for _, job := range jobs {
		queue.targets[job.ID] = []entity.TransactionReminderTarget{trtTarget(job.ID, "sub-1", 0)}
		queue.subscriptions[job.OwnerID+"|sub-1"] = entity.WebPushSubscription{
			ID: "sub-1", OwnerID: job.OwnerID,
			Endpoint: "https://fcm.googleapis.com/fcm/send/sub-1", P256DHKey: "p256dh", AuthKey: "auth",
		}
	}
	return queue
}

func TestTransactionReminderPassExpiresLateThenClaimsOneJobAtATime(t *testing.T) {
	jobs := make([]repository.TransactionReminderDeliveryJob, 6)
	for i := range jobs {
		jobs[i] = trtJob("job-"+strconv.Itoa(i), trtNow.Add(-3*time.Minute))
	}
	queue := trtPassableQueue(jobs...)
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	clock := newTransactionReminderClock(trtNow)
	result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, clock)
	if err != nil {
		t.Fatal(err)
	}
	if len(queue.expireCalls) != 1 {
		t.Fatalf("expire calls=%+v", queue.expireCalls)
	}
	if got := queue.expireCalls[0]; !got.Now.Equal(trtNow) ||
		got.Lateness != repository.TransactionReminderDeliveryLateness ||
		got.Limit != repository.TransactionReminderClaimLimit {
		t.Fatalf("expire call=%+v", got)
	}
	if result.Expired != 1 || result.Claimed != 4 || result.Sent != 4 {
		t.Fatalf("result=%+v", result)
	}
	if len(queue.claimCalls) != transactionReminderJobsPerPass {
		t.Fatalf("claim calls=%d want=%d", len(queue.claimCalls), transactionReminderJobsPerPass)
	}
	for _, call := range queue.claimCalls {
		if call.Limit != 1 || call.Lease != transactionReminderLease {
			t.Fatalf("claim must lease one job at a time: %+v", call)
		}
		if !call.Now.Equal(trtNow) {
			t.Fatalf("claim must read a fresh clock: %+v", call)
		}
	}
	if len(queue.jobs) != 2 {
		t.Fatalf("pass must stop after %d jobs/pass, %d left unclaimed", transactionReminderJobsPerPass, len(queue.jobs))
	}
}

func TestTransactionReminderPassSendsVersionedPayloadOpaqueTopicWindowTTL(t *testing.T) {
	job := trtJob("job-1", trtNow.Add(-3*time.Minute)) // window ends 10:12
	queue := trtPassableQueue(job)
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	// Fresh clock at every step: pre-check reads 10:01, post-DNS recheck & send
	// read 10:02 (not pass start), classify & finish read 10:02.
	clock := newTransactionReminderClock(
		trtNow,                    // expire
		trtNow,                    // claim
		trtNow,                    // materialize
		trtNow.Add(time.Minute),   // pre-validation target check & recheck
		trtNow.Add(2*time.Minute), // post-validation recheck & TTL/send
		trtNow.Add(2*time.Minute), // classify outcome
		trtNow.Add(2*time.Minute), // finish
	)
	result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, clock)
	if err != nil {
		t.Fatal(err)
	}
	if result.Sent != 1 || transport.calls != 1 {
		t.Fatalf("result=%+v calls=%d", result, transport.calls)
	}
	tag := trtTag(job.ID)
	if want := `{"version":1,"kind":"transaction_reminder","tag":"` + tag + `"}`; string(transport.lastBody) != want {
		t.Fatalf("payload=%s want=%s", transport.lastBody, want)
	}
	if transport.lastOpts.Topic != tag {
		t.Fatalf("topic=%s want=%s", transport.lastOpts.Topic, tag)
	}
	// Window end 10:12 minus the fresh 10:02 send clock is 600 seconds.
	if transport.lastOpts.TTL != 600 {
		t.Fatalf("ttl=%d want=600", transport.lastOpts.TTL)
	}
	if transport.last.Endpoint != "https://fcm.googleapis.com/fcm/send/sub-1" ||
		transport.last.P256DHKey != "p256dh" || transport.last.AuthKey != "auth" {
		t.Fatalf("destination not loaded server-side: %+v", transport.last)
	}
	if len(queue.recheckTimes) != 2 || !queue.recheckTimes[0].Equal(trtNow.Add(time.Minute)) || !queue.recheckTimes[1].Equal(trtNow.Add(2*time.Minute)) {
		t.Fatalf("recheck clock=%v", queue.recheckTimes)
	}
	if len(queue.finishes) != 1 {
		t.Fatalf("finishes=%+v cancels=%+v", queue.finishes, queue.cancels)
	}
	finish := queue.finishes[0]
	if finish.Job.ID != job.ID || !finish.Job.LeaseUntil.Equal(trtLeaseEnd) {
		t.Fatalf("finish is not lease-fenced to the claimed job: %+v", finish.Job)
	}
	if !finish.Now.Equal(trtNow.Add(2 * time.Minute)) {
		t.Fatalf("finish clock=%v", finish.Now)
	}
	if len(finish.Outcomes) != 1 || finish.Outcomes[0].State != entity.TransactionReminderTargetSent {
		t.Fatalf("outcomes=%+v", finish.Outcomes)
	}
	for _, leaked := range []string{job.ID, job.TransactionID, job.OwnerID, "1000", "expense", "đ"} {
		if strings.Contains(string(transport.lastBody), leaked) || strings.Contains(transport.lastOpts.Topic, leaked) {
			t.Fatalf("payload or topic leaked %q: body=%s topic=%s", leaked, transport.lastBody, transport.lastOpts.Topic)
		}
	}
}

func TestTransactionReminderPassBoundsTTLByRemainingWindow(t *testing.T) {
	for _, tc := range []struct {
		name     string
		remindAt time.Time
		wantTTL  int
	}{
		{"due now keeps the full window as the max TTL", trtNow, 900},
		{"last second inside the window clamps to the minimum TTL", trtNow.Add(-(14*time.Minute + 59*time.Second)), 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			queue := trtPassableQueue(trtJob("job-ttl", tc.remindAt))
			transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
			if _, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow)); err != nil {
				t.Fatal(err)
			}
			if transport.lastOpts.TTL != tc.wantTTL {
				t.Fatalf("ttl=%d want=%d", transport.lastOpts.TTL, tc.wantTTL)
			}
		})
	}
}

func TestTransactionReminderPassRecheckCancelsClaimedJobWithoutSend(t *testing.T) {
	for _, reason := range []string{
		"transaction_missing", "owner_changed", "reminder_cleared",
		"reminder_rescheduled", "late",
	} {
		job := trtJob("job-"+reason, trtNow.Add(-time.Minute))
		queue := trtPassableQueue(job)
		queue.recheckQ = map[string][]repository.TransactionReminderRecheck{
			job.ID: {{Sendable: false, Reason: reason}},
		}
		transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
		result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow))
		if err != nil {
			t.Fatal(err)
		}
		if transport.calls != 0 || result.Sent != 0 {
			t.Fatalf("%s: sends=%d result=%+v", reason, transport.calls, result)
		}
		if len(queue.cancels) != 1 || queue.cancels[0].Reason != reason {
			t.Fatalf("%s: cancels=%+v", reason, queue.cancels)
		}
		if !queue.cancels[0].Job.LeaseUntil.Equal(trtLeaseEnd) {
			t.Fatalf("%s: cancel not lease-fenced: %+v", reason, queue.cancels[0].Job)
		}
		if len(queue.finishes) != 0 {
			t.Fatalf("%s: cancelled job must not also be finished: %+v", reason, queue.finishes)
		}
	}
}

func TestTransactionReminderPassStopsSendingAfterLateRecheck(t *testing.T) {
	job := trtJob("job-late", trtNow.Add(-2*time.Minute)) // window ends 10:13
	queue := trtPassableQueue(job)
	queue.targets[job.ID] = []entity.TransactionReminderTarget{
		trtTarget(job.ID, "sub-1", 0), trtTarget(job.ID, "sub-2", 0),
	}
	queue.subscriptions[job.OwnerID+"|sub-2"] = entity.WebPushSubscription{
		ID: "sub-2", OwnerID: job.OwnerID, Endpoint: "https://fcm.googleapis.com/fcm/send/sub-2",
	}
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	// The second target's fresh recheck lands past the window end.
	clock := newTransactionReminderClock(
		trtNow, // expire
		trtNow, // claim
		trtNow, // materialize
		trtNow, // first target pre-check
		trtNow, // first target post-DNS recheck & send
		trtNow, // first target outcome classify
		job.RemindAt.Add(repository.TransactionReminderDeliveryLateness+time.Second), // second target pre-check: late
	)
	result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, clock)
	if err != nil {
		t.Fatal(err)
	}
	if transport.calls != 1 || result.Cancelled != 1 {
		t.Fatalf("late recheck must stop further sends and cancel: calls=%d result=%+v", transport.calls, result)
	}
	if len(queue.cancels) != 1 || queue.cancels[0].Reason != "late" {
		t.Fatalf("cancels=%+v", queue.cancels)
	}
	if len(queue.finishes) != 0 {
		t.Fatalf("late-cancelled job must not also be finished: %+v", queue.finishes)
	}
}

func TestTransactionReminderPassBoundsTargetsPerJob(t *testing.T) {
	job := trtJob("job-many", trtNow.Add(-time.Minute))
	queue := trtPassableQueue(job)
	targets := make([]entity.TransactionReminderTarget, 0)
	for i := 0; i < 6; i++ {
		id := "sub-" + strconv.Itoa(i)
		targets = append(targets, trtTarget(job.ID, id, 0))
		queue.subscriptions[job.OwnerID+"|"+id] = entity.WebPushSubscription{
			ID: id, OwnerID: job.OwnerID, Endpoint: "https://fcm.googleapis.com/fcm/send/" + id,
		}
	}
	queue.targets[job.ID] = targets
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow))
	if err != nil {
		t.Fatal(err)
	}
	if transport.calls != transactionReminderTargetsPerJob || result.Sent != transactionReminderTargetsPerJob {
		t.Fatalf("target cap not enforced: calls=%d result=%+v", transport.calls, result)
	}
	if len(queue.finishes) != 1 || len(queue.finishes[0].Outcomes) != transactionReminderTargetsPerJob {
		t.Fatalf("finishes=%+v", queue.finishes)
	}
}

func TestTransactionReminderPassClassifiesProviderAndSendFailures(t *testing.T) {
	for _, tc := range []struct {
		name        string
		response    push.WebPushResponse
		sendErr     error
		wantState   string
		wantReason  string
		wantRetryIn time.Duration
	}{
		{"created", push.WebPushResponse{StatusCode: 201}, nil, entity.TransactionReminderTargetSent, "", 0},
		{"accepted", push.WebPushResponse{StatusCode: 202}, nil, entity.TransactionReminderTargetSent, "", 0},
		{"gone revokes", push.WebPushResponse{StatusCode: 410}, nil, entity.TransactionReminderTargetRevoked, "subscription_gone", 0},
		{"missing revokes", push.WebPushResponse{StatusCode: 404}, nil, entity.TransactionReminderTargetRevoked, "subscription_gone", 0},
		{"redirect refused", push.WebPushResponse{StatusCode: 307}, nil, entity.TransactionReminderTargetFailed, "redirect_rejected", 0},
		{"unauthorized permanent", push.WebPushResponse{StatusCode: 401}, nil, entity.TransactionReminderTargetFailed, "provider_rejected", 0},
		{"bad request permanent", push.WebPushResponse{StatusCode: 400}, nil, entity.TransactionReminderTargetFailed, "provider_rejected", 0},
		{"timeout retries", push.WebPushResponse{StatusCode: 408}, nil, entity.TransactionReminderTargetRetry, "provider_transient", transactionReminderRetryBase},
		{"too early retries", push.WebPushResponse{StatusCode: 425}, nil, entity.TransactionReminderTargetRetry, "provider_transient", transactionReminderRetryBase},
		{"rate limited retries", push.WebPushResponse{StatusCode: 429}, nil, entity.TransactionReminderTargetRetry, "provider_transient", transactionReminderRetryBase},
		{"server error retries", push.WebPushResponse{StatusCode: 503}, nil, entity.TransactionReminderTargetRetry, "provider_transient", transactionReminderRetryBase},
		{"transport retries", push.WebPushResponse{}, errors.New("network down"), entity.TransactionReminderTargetRetry, "transport_error", transactionReminderRetryBase},
		{"unsafe destination permanent", push.WebPushResponse{}, push.ErrWebPushUnsafeDestination, entity.TransactionReminderTargetFailed, "unsafe_destination", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			queue := trtPassableQueue(trtJob("job-"+tc.name, trtNow.Add(-time.Minute)))
			transport := &trtTransportFake{response: tc.response, err: tc.sendErr}
			if _, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow)); err != nil {
				t.Fatal(err)
			}
			if transport.calls != 1 {
				t.Fatalf("send calls=%d", transport.calls)
			}
			if len(queue.finishes) != 1 || len(queue.finishes[0].Outcomes) != 1 {
				t.Fatalf("finishes=%+v", queue.finishes)
			}
			outcome := queue.finishes[0].Outcomes[0]
			if outcome.State != tc.wantState || outcome.Reason != tc.wantReason {
				t.Fatalf("outcome=%+v want state=%s reason=%s", outcome, tc.wantState, tc.wantReason)
			}
			if tc.wantRetryIn > 0 && !outcome.AvailableAt.Equal(trtNow.Add(tc.wantRetryIn)) {
				t.Fatalf("retry available=%s want=%s", outcome.AvailableAt, trtNow.Add(tc.wantRetryIn))
			}
		})
	}
}

func TestTransactionReminderPassSkipsUnsendableTargets(t *testing.T) {
	for _, tc := range []struct {
		name       string
		setup      func(*trtQueueFake)
		endpoints  trtEndpointsFake
		wantState  string
		wantReason string
	}{
		{
			name:       "subscription gone",
			setup:      func(f *trtQueueFake) { delete(f.subscriptions, "owner-tr|sub-1") },
			wantState:  entity.TransactionReminderTargetRevoked,
			wantReason: "subscription_unavailable",
		},
		{
			name: "subscription lookup error",
			setup: func(f *trtQueueFake) {
				f.subscriptionErrs["owner-tr|sub-1"] = errors.New("db down")
			},
			wantState:  entity.TransactionReminderTargetRetry,
			wantReason: "subscription_error",
		},
		{
			name:       "endpoint validation error",
			setup:      func(f *trtQueueFake) {},
			endpoints:  trtEndpointsFake{err: errors.New("private DNS")},
			wantState:  entity.TransactionReminderTargetRetry,
			wantReason: "endpoint_validation_error",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			queue := trtPassableQueue(trtJob("job-"+tc.name, trtNow.Add(-time.Minute)))
			tc.setup(queue)
			transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
			if _, err := runTransactionReminderPass(context.Background(), queue, transport, tc.endpoints, newTransactionReminderClock(trtNow)); err != nil {
				t.Fatal(err)
			}
			if transport.calls != 0 {
				t.Fatalf("%s must not deliver: calls=%d", tc.name, transport.calls)
			}
			if len(queue.finishes) != 1 || len(queue.finishes[0].Outcomes) != 1 {
				t.Fatalf("%s finishes=%+v", tc.name, queue.finishes)
			}
			outcome := queue.finishes[0].Outcomes[0]
			if outcome.State != tc.wantState || outcome.Reason != tc.wantReason {
				t.Fatalf("%s outcome=%+v want state=%s reason=%s", tc.name, outcome, tc.wantState, tc.wantReason)
			}
		})
	}
}

func TestTransactionReminderPassFailsTargetWhenAttemptsExhausted(t *testing.T) {
	job := trtJob("job-exhausted", trtNow.Add(-time.Minute))
	queue := trtPassableQueue(job)
	queue.targets[job.ID] = []entity.TransactionReminderTarget{
		trtTarget(job.ID, "sub-1", repository.TransactionReminderTargetMaxAttempts),
	}
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	if _, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow)); err != nil {
		t.Fatal(err)
	}
	if transport.calls != 0 {
		t.Fatalf("exhausted target must not be sent again: calls=%d", transport.calls)
	}
	if len(queue.finishes) != 1 || len(queue.finishes[0].Outcomes) != 1 {
		t.Fatalf("finishes=%+v", queue.finishes)
	}
	outcome := queue.finishes[0].Outcomes[0]
	if outcome.State != entity.TransactionReminderTargetFailed || outcome.Reason != "retry_exhausted" {
		t.Fatalf("outcome=%+v", outcome)
	}
}

func TestTransactionReminderPassReportsStaleLeaseFences(t *testing.T) {
	job := trtJob("job-stale", trtNow.Add(-time.Minute))

	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	queue := trtPassableQueue(job)
	queue.finishErr = repository.ErrTransactionReminderLeaseLost
	if res, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow)); !errors.Is(err, repository.ErrTransactionReminderLeaseLost) {
		t.Fatalf("stale finish must surface the lease error: err=%v", err)
	} else if res.Sent != 0 || res.Retried != 0 || res.Revoked != 0 || res.Failed != 0 {
		t.Fatalf("failed fenced finish must not report durable target outcomes: result=%+v", res)
	}
	if transport.calls != 1 {
		t.Fatalf("a provider-accepted push before the stale finish is not retracted: calls=%d", transport.calls)
	}

	queue = trtPassableQueue(trtJob(job.ID, trtNow.Add(-time.Minute)))
	queue.recheckQ = map[string][]repository.TransactionReminderRecheck{
		job.ID: {{Sendable: false, Reason: "transaction_missing"}},
	}
	queue.cancelErr = repository.ErrTransactionReminderLeaseLost
	transport = &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	if _, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow)); !errors.Is(err, repository.ErrTransactionReminderLeaseLost) {
		t.Fatalf("stale cancel must surface the lease error: err=%v", err)
	}
	if transport.calls != 0 {
		t.Fatalf("stale-cancelled job must not send: calls=%d", transport.calls)
	}
}

func TestTransactionReminderPassToleratesNilDependencies(t *testing.T) {
	if result, err := runTransactionReminderPass(context.Background(), nil, nil, nil, newTransactionReminderClock(trtNow)); err != nil || result.Claimed != 0 {
		t.Fatalf("nil queue: result=%+v err=%v", result, err)
	}
	queue := trtPassableQueue(trtJob("job-nil", trtNow.Add(-time.Minute)))
	if result, err := runTransactionReminderPass(context.Background(), queue, nil, trtEndpointsFake{}, newTransactionReminderClock(trtNow)); err != nil || result.Sent != 0 {
		t.Fatalf("nil sender: result=%+v err=%v", result, err)
	}
}

type trtEndpointsFunc func(context.Context, string) (string, string, error)

func (f trtEndpointsFunc) Validate(ctx context.Context, raw string) (string, string, error) {
	return f(ctx, raw)
}

func TestTransactionReminderPassSkipsFutureAvailableAtTargets(t *testing.T) {
	job := trtJob("job-future-target", trtNow.Add(-2*time.Minute))
	queue := trtPassableQueue(job)
	futureTarget := trtTarget(job.ID, "sub-future", 1)
	futureTarget.State = entity.TransactionReminderTargetRetry
	futureTarget.AvailableAt = trtNow.Add(30 * time.Second)
	readyTarget := trtTarget(job.ID, "sub-1", 0)
	queue.targets[job.ID] = []entity.TransactionReminderTarget{futureTarget, readyTarget}
	queue.subscriptions[job.OwnerID+"|sub-future"] = entity.WebPushSubscription{
		ID: "sub-future", OwnerID: job.OwnerID,
		Endpoint: "https://fcm.googleapis.com/fcm/send/sub-future", P256DHKey: "p256dh", AuthKey: "auth",
	}
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
	result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow))
	if err != nil {
		t.Fatal(err)
	}
	if transport.calls != 1 || result.Sent != 1 {
		t.Fatalf("future target must not be sent early: calls=%d result=%+v", transport.calls, result)
	}
	if transport.last.Endpoint != "https://fcm.googleapis.com/fcm/send/sub-1" {
		t.Fatalf("sent wrong target: %+v", transport.last)
	}
	if len(queue.finishes) != 1 || len(queue.finishes[0].Outcomes) != 1 || queue.finishes[0].Outcomes[0].SubscriptionID != "sub-1" {
		t.Fatalf("future target must not receive a synthetic finish outcome: %+v", queue.finishes)
	}
}

func TestTransactionReminderPassRechecksAfterEndpointValidationBeforeSend(t *testing.T) {
	for _, tc := range []struct {
		name       string
		reason     string
		wantCancel bool
	}{
		{"rescheduled during DNS cancels without send", "reminder_rescheduled", true},
		{"lease lost during DNS aborts without send or cancel", "lease_lost", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			job := trtJob("job-dns-race", trtNow.Add(-2*time.Minute))
			queue := trtPassableQueue(job)
			validated := false
			queue.recheckQ = map[string][]repository.TransactionReminderRecheck{
				job.ID: {
					{Sendable: true},
				},
			}
			endpoints := trtEndpointsFunc(func(_ context.Context, raw string) (string, string, error) {
				validated = true
				// Simulate a reschedule or lease loss that happened while DNS
				// validation was in flight.
				queue.recheckQ[job.ID] = []repository.TransactionReminderRecheck{{Sendable: false, Reason: tc.reason}}
				return raw, "fcm.googleapis.com", nil
			})
			transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 201}}
			result, err := runTransactionReminderPass(context.Background(), queue, transport, endpoints, newTransactionReminderClock(trtNow))
			if err != nil {
				t.Fatal(err)
			}
			if !validated {
				t.Fatal("expected endpoint validation to run")
			}
			if transport.calls != 0 || result.Sent != 0 {
				t.Fatalf("must not send after post-DNS recheck failed: calls=%d result=%+v", transport.calls, result)
			}
			if tc.wantCancel && (len(queue.cancels) != 1 || queue.cancels[0].Reason != tc.reason || result.Cancelled != 1) {
				t.Fatalf("expected cancel(%s): cancels=%+v result=%+v", tc.reason, queue.cancels, result)
			}
			if !tc.wantCancel && len(queue.cancels) != 0 {
				t.Fatalf("lease_lost must not cancel: cancels=%+v", queue.cancels)
			}
		})
	}
}

func TestTransactionReminderPassStopsRetryingAtOrBeyondWindowEnd(t *testing.T) {
	// RemindAt = 09:46:00, windowEnd = 10:01:00 (half-open [09:46, 10:01)).
	// At now = 10:00:00, next retry is 10:01:00 == windowEnd -> terminal failed.
	job := trtJob("job-window-retry", trtNow.Add(-14*time.Minute))
	queue := trtPassableQueue(job)
	transport := &trtTransportFake{response: push.WebPushResponse{StatusCode: 503}}
	result, err := runTransactionReminderPass(context.Background(), queue, transport, trtEndpointsFake{}, newTransactionReminderClock(trtNow))
	if err != nil {
		t.Fatal(err)
	}
	if result.Retried != 0 || result.Failed != 1 {
		t.Fatalf("retry landing on closed window end must be terminal failed: result=%+v", result)
	}
	if len(queue.finishes) != 1 || len(queue.finishes[0].Outcomes) != 1 {
		t.Fatalf("finishes=%+v", queue.finishes)
	}
	outcome := queue.finishes[0].Outcomes[0]
	if outcome.State != entity.TransactionReminderTargetFailed || outcome.Reason != "window_expired" || !outcome.AvailableAt.IsZero() {
		t.Fatalf("unexpected boundary retry outcome: %+v", outcome)
	}
}
