package main

import (
	"context"
	"errors"
	"time"

	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/infrastructure/push"
	repository "github.com/mypocket/backend/internal/repository"
)

const (
	// dailyReminderWebPushTTL keeps an undelivered reminder available at the
	// push service for one hour; the worker still bounds retries within the
	// owner's local day.
	dailyReminderWebPushTTL = 3600
	// dailyReminderDeliveryLease covers one batch of provider sends. A crashed
	// worker's owner/local-date row becomes claimable again after this lease.
	dailyReminderDeliveryLease = 2 * time.Minute
	dailyReminderBatchSize     = 4
	// dailyReminderRetryBase is the first transient retry delay. Target rows
	// carry their own next availability, so a retry never re-sends a browser
	// that already accepted the reminder.
	dailyReminderRetryBase = time.Minute
	// A provider request is bounded by the sender's 20 second timeout. Four
	// targets fit within the two minute lease even with validation and DB work.
	dailyReminderTargetsPerLease = 4
)

// The lock-screen payload is deliberately generic: title and body match the
// native reminder and contain no amount, wallet, category, owner or endpoint.
var dailyReminderPayload = []byte(`{"title":"MyPocket","body":"Đến giờ ghi lại chi tiêu hôm nay.","url":"/"}`)

type dailyReminderPassResult struct {
	Enqueued int
	Sent     int
	Retried  int
	Revoked  int
	Failed   int
}

type webPushEndpointValidator interface {
	Validate(context.Context, string) (string, string, error)
}

// runDailyReminderPass enqueues due owner/local-date reminders, leases durable
// work and drains one batch. Overlapping workers cannot send the same row twice
// because the repository claim is SKIP LOCKED and polled by owner/local date.
func runDailyReminderPass(ctx context.Context, queue repository.DailyReminderDeliveryRepository, sender push.WebPushTransport, validator webPushEndpointValidator, now time.Time) (dailyReminderPassResult, error) {
	result := dailyReminderPassResult{}
	if queue == nil || sender == nil || validator == nil {
		return result, nil
	}
	now = now.UTC()

	enqueued, err := enqueueDueDailyReminders(ctx, queue, now)
	result.Enqueued = enqueued
	if err != nil && enqueued == 0 {
		return result, err
	}

	jobs, claimErr := queue.ClaimDailyReminderDeliveries(ctx, now, dailyReminderBatchSize, dailyReminderDeliveryLease)
	if claimErr != nil {
		return result, firstDailyReminderError(err, claimErr)
	}
	firstErr := err
	for _, job := range jobs {
		jobResult, jobErr := processDailyReminderDeliveryResult(ctx, queue, sender, validator, job, now)
		result.Sent += jobResult.Sent
		result.Retried += jobResult.Retried
		result.Revoked += jobResult.Revoked
		result.Failed += jobResult.Failed
		firstErr = firstDailyReminderError(firstErr, jobErr)
	}
	return result, firstErr
}

// enqueueDueDailyReminders expires prior local-day rows and creates today's
// owner+date delivery only after the selected minute. A missed day is never
// enqueued on a later day, and a duplicate enqueue is harmless.
func enqueueDueDailyReminders(ctx context.Context, queue repository.DailyReminderDeliveryRepository, now time.Time) (int, error) {
	schedules, err := queue.ListEnabledDailyReminderSchedules(ctx)
	if err != nil {
		return 0, err
	}
	now = now.UTC()
	enqueued := 0
	var firstErr error
	for _, schedule := range schedules {
		due, dueErr := entity.EvaluateDailyReminderDue(now, schedule.Timezone, schedule.MinuteOfDay, "")
		if dueErr != nil {
			firstErr = firstDailyReminderError(firstErr, dueErr)
			continue
		}
		localDate, dateErr := time.Parse("2006-01-02", due.LocalDate)
		if dateErr != nil {
			firstErr = firstDailyReminderError(firstErr, dateErr)
			continue
		}
		if _, expireErr := queue.ExpireStaleDailyReminderDeliveries(ctx, schedule.OwnerID, localDate, now); expireErr != nil {
			firstErr = firstDailyReminderError(firstErr, expireErr)
		}
		if !due.Due {
			continue
		}
		created, enqueueErr := queue.EnqueueDailyReminder(ctx, schedule.OwnerID, localDate, schedule.Timezone, now)
		if enqueueErr != nil {
			firstErr = firstDailyReminderError(firstErr, enqueueErr)
			continue
		}
		if created {
			enqueued++
		}
	}
	return enqueued, firstErr
}

func processDailyReminderDelivery(ctx context.Context, queue repository.DailyReminderDeliveryRepository, sender push.WebPushTransport, validator webPushEndpointValidator, job repository.DailyReminderDeliveryJob, now time.Time) error {
	_, err := processDailyReminderDeliveryResult(ctx, queue, sender, validator, job, now)
	return err
}

func processDailyReminderDeliveryResult(ctx context.Context, queue repository.DailyReminderDeliveryRepository, sender push.WebPushTransport, validator webPushEndpointValidator, job repository.DailyReminderDeliveryJob, now time.Time) (dailyReminderPassResult, error) {
	result := dailyReminderPassResult{}
	now = now.UTC()

	preference, err := queue.GetPreference(ctx, job.OwnerID)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return result, queue.CancelDailyReminderDelivery(ctx, job, entity.DailyReminderDeliveryCancelled, "preference_missing", now)
		}
		// A transient read is left to the lease; no send happens now.
		return result, err
	}
	if preference == nil || !preference.Enabled {
		return result, queue.CancelDailyReminderDelivery(ctx, job, entity.DailyReminderDeliveryCancelled, "preference_disabled", now)
	}
	if job.StoredTimezone != "" && job.StoredTimezone != job.Timezone {
		return result, queue.CancelDailyReminderDelivery(ctx, job, entity.DailyReminderDeliveryCancelled, "timezone_changed", now)
	}
	location, err := time.LoadLocation(job.Timezone)
	if err != nil || location == nil {
		return result, queue.CancelDailyReminderDelivery(ctx, job, entity.DailyReminderDeliveryCancelled, "timezone_invalid", now)
	}
	local := now.In(location)
	if local.Format("2006-01-02") != job.LocalDate.Format("2006-01-02") {
		return result, queue.CancelDailyReminderDelivery(ctx, job, entity.DailyReminderDeliveryExpired, "stale_local_date", now)
	}
	if local.Hour()*60+local.Minute() < preference.MinuteOfDay {
		return result, queue.CancelDailyReminderDelivery(ctx, job, entity.DailyReminderDeliveryCancelled, "preference_not_due", now)
	}

	targets, err := queue.ListDailyReminderTargets(ctx, job.OwnerID, job.LocalDate)
	if err != nil {
		return result, err
	}
	outcomes := make([]repository.DailyReminderTargetOutcome, 0, len(targets))
	for _, target := range targets {
		if len(outcomes) >= dailyReminderTargetsPerLease {
			break
		}
		if target.State != entity.DailyReminderTargetPending && target.State != entity.DailyReminderTargetRetry {
			continue
		}
		if target.AvailableAt.After(now) {
			continue
		}
		outcome := sendDailyReminderTarget(ctx, queue, sender, validator, job, target, now)
		outcomes = append(outcomes, outcome)
		switch outcome.State {
		case entity.DailyReminderTargetSent:
			result.Sent++
		case entity.DailyReminderTargetRetry:
			result.Retried++
		case entity.DailyReminderTargetRevoked:
			result.Revoked++
		default:
			result.Failed++
		}
	}
	if err := queue.FinishDailyReminderDelivery(ctx, job, outcomes, now); err != nil {
		return dailyReminderPassResult{}, err
	}
	return result, nil
}

func sendDailyReminderTarget(ctx context.Context, queue repository.DailyReminderDeliveryRepository, sender push.WebPushTransport, validator webPushEndpointValidator, job repository.DailyReminderDeliveryJob, target entity.DailyReminderDeliveryTarget, now time.Time) repository.DailyReminderTargetOutcome {
	attempt := target.Attempts + 1
	if attempt > entity.DailyReminderMaxTargetAttempts {
		return dailyReminderTargetOutcome(target.SubscriptionID, entity.DailyReminderTargetFailed, "retry_exhausted")
	}
	subscription, err := queue.LoadDailyReminderSubscription(ctx, job.OwnerID, target.SubscriptionID)
	if errors.Is(err, repository.ErrNotFound) {
		return dailyReminderTargetOutcome(target.SubscriptionID, entity.DailyReminderTargetRevoked, "subscription_unavailable")
	}
	if err != nil {
		return dailyReminderRetryOutcome(job, target.SubscriptionID, attempt, "subscription_error", now)
	}
	endpoint, _, err := validator.Validate(ctx, subscription.Endpoint)
	if err != nil {
		// The endpoint allowlist and public DNS check are re-run at send time.
		// A transient DNS failure is retried; the transport independently
		// refuses a private destination before opening a connection.
		return dailyReminderRetryOutcome(job, target.SubscriptionID, attempt, "endpoint_validation_error", now)
	}
	response, sendErr := sender.Send(ctx, push.WebPushSubscription{
		Endpoint:  endpoint,
		P256DHKey: subscription.P256DHKey,
		AuthKey:   subscription.AuthKey,
	}, append([]byte(nil), dailyReminderPayload...))
	state, reason, availableAt := classifyDailyReminderSend(job, attempt, response, sendErr, now)
	return repository.DailyReminderTargetOutcome{
		SubscriptionID: target.SubscriptionID,
		State:          state,
		Reason:         reason,
		AvailableAt:    availableAt,
	}
}

// classifyDailyReminderSend maps one provider result to a durable target state.
// Transient failures retry with the same row and bounded attempt count; a
// redirect, authorization rejection or missing endpoint is terminal.
func classifyDailyReminderSend(job repository.DailyReminderDeliveryJob, attempt int, response push.WebPushResponse, sendErr error, now time.Time) (state, reason string, availableAt time.Time) {
	if sendErr != nil {
		if errors.Is(sendErr, push.ErrWebPushUnsafeDestination) {
			return entity.DailyReminderTargetFailed, "unsafe_destination", time.Time{}
		}
		return dailyReminderRetryResult(job, attempt, "transport_error", now)
	}
	switch {
	case response.StatusCode >= 200 && response.StatusCode <= 299:
		return entity.DailyReminderTargetSent, "", time.Time{}
	case response.StatusCode == 404 || response.StatusCode == 410:
		return entity.DailyReminderTargetRevoked, "subscription_gone", time.Time{}
	case response.StatusCode >= 300 && response.StatusCode <= 399:
		return entity.DailyReminderTargetFailed, "redirect_rejected", time.Time{}
	case response.StatusCode == 408 || response.StatusCode == 425 || response.StatusCode == 429 || response.StatusCode >= 500:
		return dailyReminderRetryResult(job, attempt, "provider_transient", now)
	default:
		return entity.DailyReminderTargetFailed, "provider_rejected", time.Time{}
	}
}

// dailyReminderRetryResult bounds a transient retry by both the per-target
// attempt count and the owner's local day. A retry that would land after
// midnight is terminal, so a missed day is never blasted the next day.
func dailyReminderRetryResult(job repository.DailyReminderDeliveryJob, attempt int, reason string, now time.Time) (state, reasonOut string, availableAt time.Time) {
	if attempt >= entity.DailyReminderMaxTargetAttempts {
		return entity.DailyReminderTargetFailed, "retry_exhausted", time.Time{}
	}
	retryAt := now.Add(dailyReminderRetryBase)
	if !sameDailyReminderLocalDate(job, retryAt) {
		return entity.DailyReminderTargetFailed, "retry_window_closed", time.Time{}
	}
	return entity.DailyReminderTargetRetry, reason, retryAt
}

func sameDailyReminderLocalDate(job repository.DailyReminderDeliveryJob, at time.Time) bool {
	location, err := time.LoadLocation(job.Timezone)
	if err != nil || location == nil {
		return false
	}
	return at.In(location).Format("2006-01-02") == job.LocalDate.Format("2006-01-02")
}

func dailyReminderRetryOutcome(job repository.DailyReminderDeliveryJob, subscriptionID string, attempt int, reason string, now time.Time) repository.DailyReminderTargetOutcome {
	state, reasonOut, availableAt := dailyReminderRetryResult(job, attempt, reason, now)
	return repository.DailyReminderTargetOutcome{
		SubscriptionID: subscriptionID,
		State:          state,
		Reason:         reasonOut,
		AvailableAt:    availableAt,
	}
}

func dailyReminderTargetOutcome(subscriptionID, state, reason string) repository.DailyReminderTargetOutcome {
	return repository.DailyReminderTargetOutcome{SubscriptionID: subscriptionID, State: state, Reason: reason}
}

func firstDailyReminderError(first, next error) error {
	if first != nil || next == nil {
		return first
	}
	return next
}
