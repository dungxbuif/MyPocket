---
artifact_type: architecture_decision
id: ADR-033
status: proposed
owner: shared
updated: 2026-12-10
---

# ADR-033 — Per-transaction Web Push reminder boundary

## Context

iOS schedules a generic local notification for a future `remind_at` stored on
an ordinary transaction. Web can read the field but cannot deliver an alert
while the tab is closed. The existing daily Web Push queue identifies one
owner/local date and cannot represent individual transaction reschedules or
cancellation. See the [detail design](../work/tickets/WEB-TRANSACTION-REMINDER-20261210-DETAIL_DESIGN.md),
[ADR-032](ADR-032-web-push-daily-reminder.md),
[API](../architecture/API.md) and [worker](../architecture/WORKER.md).

## Decision

Introduce a separate owner-bound transaction/revision due queue with one
durable target per active browser subscription. Financial write and reminder
job update are atomic. The worker uses the existing VAPID sender and endpoint
security controls, checks current owner/instant/subscription before each send,
and fences state changes by revision and lease. A bounded retry may run only
within 15 minutes of the stored absolute instant. No historical reminder
backfill occurs on rollout.

The send interval is half-open: `[remind_at, remind_at + 15 minutes)`.
Three total provider attempts per browser target are allowed, including the
first send. A lease that reached its expiry cannot authorize a new send even
before another worker reclaims it; inactive browser targets are retired so
they cannot keep a job retrying without an eligible destination.

Web reminder editing requires a fresh capability and an operational browser
destination. Native local alerts remain native-only; no per-transaction APNs
send is added. The push payload contains only a versioned kind and opaque
dedupe tag. The service worker constructs fixed Vietnamese copy and a fixed
`/transactions` destination. Delivery is at least once, and an already
accepted provider push cannot be retracted.

## Alternatives rejected

- Reuse daily owner/date claims: a transaction needs revision identity and
  cancellation.
- Browser timers or inbox-only rows: cannot guarantee an alert with the tab
  closed.
- Ungated editing: would save a browser reminder with no delivery path.
- APNs plus native local notifications: could alert an iOS owner twice.
- Backfill old future values: could unexpectedly notify an already registered
  browser for a native-only reminder.

## Consequences

A new migration, repository/worker path, capability API, client control and
service-worker payload parser are required. The existing daily queue and
preference remain independent. Owner transfer/revocation, stale leases,
reschedule, delete and provider-accepted cancellation race need explicit
tests. Production parity remains unproven until a supported browser receives
an OS notification with the tab closed. This ADR is proposed; acceptance
follows implementation and verification of its boundary.

The local persistence slice requires migration `000064` before its backend
image. A missing queue table fails a financial write rather than storing a
reminder that cannot be queued. The protected app/ops release pipeline must
apply the declared migration before deploying the new API digest.
