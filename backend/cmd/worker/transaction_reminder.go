package main

// Per-transaction browser reminder sender slice (ADR-033). This pass is
// deliberately NOT wired into cmd/worker/main.go: app/public/sw.js still
// treats every push as the daily reminder, so activating transaction sends
// waits for the versioned service-worker parser and capability gate. The
// pass itself is complete and tested against the durable
// TransactionReminderDeliveryRepository and a transport that supports the
// narrow per-send TTL/Topic extension. No transaction ID, owner, endpoint
// or financial content ever reaches the payload, Topic, reasons or logs.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"math"
	"time"

	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/infrastructure/push"
	"github.com/mypocket/backend/internal/repository"
)

const (
	// transactionReminderPayloadVersion is the explicit schema version carried
	// in every per-transaction Web Push payload so the service worker parser
	// can fail closed on unknown versions.
	transactionReminderPayloadVersion = "1"
	// transactionReminderLease covers one job's bounded provider sends. A
	// crashed worker's job becomes reclaimable after this lease.
	transactionReminderLease = 2 * time.Minute
	// transactionReminderJobsPerPass bounds one worker pass. Each job is
	// claimed immediately before processing rather than pre-leased in a
	// batch, so no job sits leased but unprocessed behind provider calls.
	transactionReminderJobsPerPass = 4
	// transactionReminderTargetsPerJob bounds the provider calls one lease
	// may make: 4 × 20s request timeout stays inside the two-minute lease.
	transactionReminderTargetsPerJob = 4
	// transactionReminderRetryBase is the transient retry delay; the
	// repository caps availability at the reminder window end.
	transactionReminderRetryBase = time.Minute
)

// transactionReminderSender is the transport the pass requires: the narrow
// per-send options extension of the daily Web Push transport. The daily
// reminder keeps using Send and is unaffected.
type transactionReminderSender interface {
	SendWithOptions(context.Context, push.WebPushSubscription, []byte, push.WebPushSendOptions) (push.WebPushResponse, error)
}

// transactionReminderClock reads the current instant. The pass never reuses
// a fixed pass-start timestamp: expiry, each claim, each recheck, each send
// and every fenced finish read the clock again, so a job cannot be sent
// after the 15-minute lateness window closed.
type transactionReminderClock func() time.Time

type transactionReminderPassResult struct {
	Expired   int
	Claimed   int
	Sent      int
	Retried   int
	Revoked   int
	Failed    int
	Cancelled int
}

// runTransactionReminderPass expires late rows first, then claims one due
// job at a time — immediately before processing it — up to
// transactionReminderJobsPerPass jobs per pass. All queue mutations are
// fenced by the exact lease returned from the claim (ADR-033).
func runTransactionReminderPass(ctx context.Context, queue repository.TransactionReminderDeliveryRepository, sender transactionReminderSender, validator webPushEndpointValidator, clock transactionReminderClock) (transactionReminderPassResult, error) {
	result := transactionReminderPassResult{}
	if queue == nil || sender == nil || validator == nil || clock == nil {
		return result, nil
	}
	now := clock().UTC()
	expired, err := queue.ExpireLateTransactionReminders(ctx, now, repository.TransactionReminderDeliveryLateness, repository.TransactionReminderClaimLimit)
	result.Expired = expired
	if err != nil {
		// Without the expiry pass an old reminder could be backfilled,
		// so no claiming happens after an expiry failure.
		return result, err
	}
	var firstErr error
	for claimed := 0; claimed < transactionReminderJobsPerPass; claimed++ {
		now = clock().UTC()
		jobs, claimErr := queue.ClaimDueTransactionReminders(ctx, now, repository.TransactionReminderDeliveryLateness, 1, transactionReminderLease)
		if claimErr != nil {
			return result, firstTransactionReminderError(firstErr, claimErr)
		}
		if len(jobs) == 0 {
			break
		}
		result.Claimed++
		jobResult, jobErr := processTransactionReminderJob(ctx, queue, sender, validator, jobs[0], clock)
		result.Sent += jobResult.Sent
		result.Retried += jobResult.Retried
		result.Revoked += jobResult.Revoked
		result.Failed += jobResult.Failed
		result.Cancelled += jobResult.Cancelled
		firstErr = firstTransactionReminderError(firstErr, jobErr)
	}
	return result, firstErr
}

// processTransactionReminderJob materializes the owner's currently active
// browser targets under the claimed lease and sends to at most
// transactionReminderTargetsPerJob of them. Targets whose available_at is in
// the future are skipped without sending early. Each target is rechecked both
// before subscription/DNS work and immediately before SendWithOptions so a
// reschedule or lease expiry during endpoint validation never triggers a push.
// Result counters are tallied only after the lease-fenced finish or cancel
// succeeds.
func processTransactionReminderJob(ctx context.Context, queue repository.TransactionReminderDeliveryRepository, sender transactionReminderSender, validator webPushEndpointValidator, job repository.TransactionReminderDeliveryJob, clock transactionReminderClock) (transactionReminderPassResult, error) {
	result := transactionReminderPassResult{}
	targets, err := queue.MaterializeTransactionReminderTargets(ctx, job, clock().UTC())
	if err != nil {
		return result, err
	}
	windowEnd := job.RemindAt.UTC().Add(repository.TransactionReminderDeliveryLateness)
	outcomes := make([]repository.TransactionReminderTargetOutcome, 0, len(targets))
	cancelReason := ""
	leaseAborted := false
	for _, target := range targets {
		if len(outcomes) >= transactionReminderTargetsPerJob {
			break
		}
		if target.State != entity.TransactionReminderTargetPending && target.State != entity.TransactionReminderTargetRetry {
			continue
		}
		targetNow := clock().UTC()
		if !target.AvailableAt.IsZero() && target.AvailableAt.After(targetNow) {
			continue
		}
		recheck, recheckErr := queue.RecheckTransactionReminder(ctx, job, targetNow)
		if recheckErr != nil {
			return transactionReminderPassResult{}, recheckErr
		}
		if !recheck.Sendable {
			if isTransactionReminderCancelReason(recheck.Reason) {
				cancelReason = recheck.Reason
			} else {
				leaseAborted = true
			}
			break
		}
		outcome, postCancelReason, postAborted, postErr := sendTransactionReminderTarget(ctx, queue, sender, validator, job, target, windowEnd, clock)
		if postErr != nil {
			return transactionReminderPassResult{}, postErr
		}
		if postCancelReason != "" {
			cancelReason = postCancelReason
			break
		}
		if postAborted {
			leaseAborted = true
			break
		}
		outcomes = append(outcomes, outcome)
	}
	if cancelReason != "" {
		if cancelErr := queue.CancelTransactionReminderDelivery(ctx, job, cancelReason, clock().UTC()); cancelErr != nil {
			return transactionReminderPassResult{}, cancelErr
		}
		result.Cancelled = 1
		return result, nil
	}
	if leaseAborted && len(outcomes) == 0 {
		return transactionReminderPassResult{}, nil
	}
	if err := queue.FinishTransactionReminderDelivery(ctx, job, outcomes, clock().UTC()); err != nil {
		return transactionReminderPassResult{}, err
	}
	for _, outcome := range outcomes {
		switch outcome.State {
		case entity.TransactionReminderTargetSent:
			result.Sent++
		case entity.TransactionReminderTargetRetry:
			result.Retried++
		case entity.TransactionReminderTargetRevoked:
			result.Revoked++
		case entity.TransactionReminderTargetFailed:
			result.Failed++
		}
	}
	return result, nil
}

func isTransactionReminderCancelReason(reason string) bool {
	switch reason {
	case "transaction_missing", "owner_changed", "reminder_cleared", "reminder_rescheduled", "late":
		return true
	default:
		return false
	}
}

// sendTransactionReminderTarget loads the active owner-scoped subscription,
// re-validates the endpoint against the daily allowlist, runs a final
// transaction/lease recheck immediately before SendWithOptions, and sends the
// fixed versioned payload with the opaque per-job Topic and a TTL bounded by
// the remaining reminder window.
func sendTransactionReminderTarget(ctx context.Context, queue repository.TransactionReminderDeliveryRepository, sender transactionReminderSender, validator webPushEndpointValidator, job repository.TransactionReminderDeliveryJob, target entity.TransactionReminderTarget, windowEnd time.Time, clock transactionReminderClock) (repository.TransactionReminderTargetOutcome, string, bool, error) {
	attempt := target.Attempts + 1
	if attempt > repository.TransactionReminderTargetMaxAttempts {
		return transactionReminderOutcome(target.SubscriptionID, entity.TransactionReminderTargetFailed, "retry_exhausted", time.Time{}), "", false, nil
	}
	subscription, err := queue.LoadTransactionReminderSubscription(ctx, job.OwnerID, target.SubscriptionID)
	if errors.Is(err, repository.ErrNotFound) {
		return transactionReminderOutcome(target.SubscriptionID, entity.TransactionReminderTargetRevoked, "subscription_unavailable", time.Time{}), "", false, nil
	}
	if err != nil {
		return transactionReminderRetryOutcome(target.SubscriptionID, attempt, "subscription_error", clock().UTC(), windowEnd), "", false, nil
	}
	endpoint, _, err := validator.Validate(ctx, subscription.Endpoint)
	if err != nil {
		// The allowlist and public DNS check are re-run at send time; a
		// transient failure never sends. The transport independently
		// refuses a private destination before connecting.
		return transactionReminderRetryOutcome(target.SubscriptionID, attempt, "endpoint_validation_error", clock().UTC(), windowEnd), "", false, nil
	}
	// Final transaction/lease recheck after endpoint validation (DNS lookup
	// can consume time or race a reschedule/clear/lease expiry).
	sendNow := clock().UTC()
	recheck, recheckErr := queue.RecheckTransactionReminder(ctx, job, sendNow)
	if recheckErr != nil {
		return repository.TransactionReminderTargetOutcome{}, "", false, recheckErr
	}
	if !recheck.Sendable {
		if isTransactionReminderCancelReason(recheck.Reason) {
			return repository.TransactionReminderTargetOutcome{}, recheck.Reason, false, nil
		}
		return repository.TransactionReminderTargetOutcome{}, "", true, nil
	}
	ttl, ok := transactionReminderTTL(job, sendNow)
	if !ok {
		// The half-open window closed before send: cancel without pushing.
		return repository.TransactionReminderTargetOutcome{}, "late", false, nil
	}
	tag := transactionReminderTag(job.ID)
	response, sendErr := sender.SendWithOptions(ctx, push.WebPushSubscription{
		Endpoint:  endpoint,
		P256DHKey: subscription.P256DHKey,
		AuthKey:   subscription.AuthKey,
	}, transactionReminderPayload(tag), push.WebPushSendOptions{TTL: ttl, Topic: tag})
	return classifyTransactionReminderSend(target.SubscriptionID, attempt, response, sendErr, clock().UTC(), windowEnd), "", false, nil
}

// classifyTransactionReminderSend maps one provider result to a durable
// target outcome: 2xx is sent, 404/410 revokes the subscription, redirects
// and permanent 4xx fail, and 408/425/429/5xx plus transport failures retry
// at most repository.TransactionReminderTargetMaxAttempts times strictly
// inside the half-open reminder window [remind_at, remind_at+15m).
func classifyTransactionReminderSend(subscriptionID string, attempt int, response push.WebPushResponse, sendErr error, now, windowEnd time.Time) repository.TransactionReminderTargetOutcome {
	if sendErr != nil {
		if errors.Is(sendErr, push.ErrWebPushUnsafeDestination) {
			return transactionReminderOutcome(subscriptionID, entity.TransactionReminderTargetFailed, "unsafe_destination", time.Time{})
		}
		return transactionReminderRetryOutcome(subscriptionID, attempt, "transport_error", now, windowEnd)
	}
	switch {
	case response.StatusCode >= 200 && response.StatusCode <= 299:
		return transactionReminderOutcome(subscriptionID, entity.TransactionReminderTargetSent, "", time.Time{})
	case response.StatusCode == 404 || response.StatusCode == 410:
		return transactionReminderOutcome(subscriptionID, entity.TransactionReminderTargetRevoked, "subscription_gone", time.Time{})
	case response.StatusCode >= 300 && response.StatusCode <= 399:
		return transactionReminderOutcome(subscriptionID, entity.TransactionReminderTargetFailed, "redirect_rejected", time.Time{})
	case response.StatusCode == 408 || response.StatusCode == 425 || response.StatusCode == 429 || response.StatusCode >= 500:
		return transactionReminderRetryOutcome(subscriptionID, attempt, "provider_transient", now, windowEnd)
	default:
		return transactionReminderOutcome(subscriptionID, entity.TransactionReminderTargetFailed, "provider_rejected", time.Time{})
	}
}

// transactionReminderRetryResult bounds a transient retry by the per-target
// attempt budget; transactionReminderRetryOutcome additionally stops retrying
// once the next attempt would land at or beyond the half-open window end.
func transactionReminderRetryResult(attempt int, reason string) (string, string) {
	if attempt >= repository.TransactionReminderTargetMaxAttempts {
		return entity.TransactionReminderTargetFailed, "retry_exhausted"
	}
	return entity.TransactionReminderTargetRetry, reason
}

// transactionReminderTTL bounds the per-send TTL by the remaining reminder
// window, clamped to the 1..900 second transport contract. It reports false
// once the window has closed, when no send may happen.
func transactionReminderTTL(job repository.TransactionReminderDeliveryJob, now time.Time) (int, bool) {
	remaining := job.RemindAt.UTC().Add(repository.TransactionReminderDeliveryLateness).Sub(now)
	if remaining <= 0 {
		return 0, false
	}
	ttl := int(math.Ceil(remaining.Seconds()))
	if ttl < push.WebPushSendMinTTL {
		ttl = push.WebPushSendMinTTL
	}
	if ttl > push.WebPushSendMaxTTL {
		ttl = push.WebPushSendMaxTTL
	}
	return ttl, true
}

// transactionReminderTag derives the opaque Web Push Topic and payload tag
// from the random job ID: a SHA-256 digest reduced to 32 hex characters. It
// is stable across retries of the same job, collapses duplicate visible
// notifications, and cannot reveal the transaction, owner or any financial
// content.
func transactionReminderTag(jobID string) string {
	sum := sha256.Sum256([]byte(jobID))
	return hex.EncodeToString(sum[:16])
}

// transactionReminderPayload is the fixed versioned payload. The explicit
// version and allowlisted kind tell the future service worker to display the
// fixed native copy and open /transactions; the tag only coalesces duplicates.
// Nothing else — no transaction ID, owner, amount, note, endpoint or push
// key — ever enters it.
func transactionReminderPayload(tag string) []byte {
	return []byte(`{"version":` + transactionReminderPayloadVersion + `,"kind":"transaction_reminder","tag":"` + tag + `"}`)
}

func transactionReminderOutcome(subscriptionID, state, reason string, availableAt time.Time) repository.TransactionReminderTargetOutcome {
	return repository.TransactionReminderTargetOutcome{
		SubscriptionID: subscriptionID,
		State:          state,
		Reason:         reason,
		AvailableAt:    availableAt,
	}
}

func transactionReminderRetryOutcome(subscriptionID string, attempt int, reason string, now, windowEnd time.Time) repository.TransactionReminderTargetOutcome {
	state, stateReason := transactionReminderRetryResult(attempt, reason)
	if state != entity.TransactionReminderTargetRetry {
		return transactionReminderOutcome(subscriptionID, state, stateReason, time.Time{})
	}
	retryAt := now.Add(transactionReminderRetryBase)
	if !retryAt.Before(windowEnd) {
		return transactionReminderOutcome(subscriptionID, entity.TransactionReminderTargetFailed, "window_expired", time.Time{})
	}
	return transactionReminderOutcome(subscriptionID, state, stateReason, retryAt)
}

func firstTransactionReminderError(first, next error) error {
	if first != nil || next == nil {
		return first
	}
	return next
}
