---
artifact_type: operational_contract
id: WORKER-RECURRING
status: implemented
---

# Recurring worker

`backend/cmd/worker` is a separate process sharing the API's PostgreSQL repositories
and account-timezone logic. Each pass handles seven independent operations:

1. Materialize due recurring transactions for owners with active schedules.
2. Ensure current periods for active recurring budget series, using the existing
   revision, overlap and idempotency rules (requires migration `000035`).
3. Expire idle advisor conversations in batches of at most 100, using the
   server-authoritative 30-minute idle boundary (migrations `000033`/`000034`).
4. Materialize owner-scoped in-app budget notifications at 80% and 100% of the
   effective limit. The unique owner/dedupe key makes retries safe.
5. When APNs is explicitly enabled and configured, hand off inbox notifications
   to `push_deliveries`, lease bounded batches, call Apple's token-authenticated
   transport, and fence sent/retry/revoked/failed updates by lease.
6. Poll enabled market products once per provider and ten-minute UTC slot. The
   BTMC and BTMH adapters follow the official-source contracts used by the n8n
   Hanoi gold workflow, store only validated buyback quotes in VND per chỉ, and
   fence overlapping worker instances with `market_poll_claims`.
7. When Web Push is explicitly enabled and configured, enqueue one durable
   owner/local-date daily reminder after the selected minute, claim due rows
   with `FOR UPDATE SKIP LOCKED` and a lease, and send a generic VAPID Web Push
   to each active browser target. The worker re-validates the endpoint and pins
   a public destination at send time, refuses redirects, retries transient
   failures within the account-local day, and revokes 404/410 destinations.
   It never backfills a prior local day and writes a heartbeat used by the API
   capability gate.

An error in one operation is logged and does not skip the other operations.
The worker does not duplicate schedule calculations or write month-report snapshots.
Budget notifications use each account's timezone and exclude transfers,
excluded transactions, future/ended budgets, and zero-limit budgets.

## Run modes

```sh
# long-running process (default: one pass every 60 seconds)
cd backend
go run ./cmd/worker

# one pass for a container job or external cron, from backend/
WORKER_ONCE=true go run ./cmd/worker
```

`WORKER_INTERVAL_SECONDS` changes the loop interval. Each pass discovers owners
with active schedules and calls the bounded, idempotent `RunDue` operation. The
database unique `(schedule_id, due_at)` occurrence marker prevents duplicate
rows after retries or overlapping worker instances. `DATABASE_URL` and the
usual local environment are loaded through the shared backend config.

The worker emits operational errors, not financial content or prompts. The
budget-series worker is present in the local candidate; the production rollout
record must confirm migration `000035` before claiming that operation is active
there. Market polling requires migrations `000044`, `000045`, and `000049`; the
catalog migration enables four stable BTMC/BTMH products. Source endpoint
overrides are `GOLD_BTMC_ENDPOINT` and `GOLD_BTMH_ENDPOINT`; they are deployment
configuration, not user input. The advisor idle worker is recorded as deployed on 2026-10-16 in
[deployment](../operations/DEPLOYMENT.md). Budget inbox rows require migration
`000029`; APNs device registration is available through the authenticated
notification-device routes after migration `000036`. When APNs is enabled, the
worker hands off inbox notifications to `push_deliveries`, leases bounded
batches, uses ES256 JWT against the configured sandbox/production endpoint, and
fences sent/retry/revoked/failed updates by lease. APNs is disabled by default;
valid `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_TOPIC`, `APNS_PRIVATE_KEY` and
environment are required, and invalid enabled configuration fails worker
startup. Apple entitlements and signed-device acceptance remain external gates.

Web Push daily reminders use the same worker loop. `WEB_PUSH_ENABLED=false` by
default; when true, valid `WEB_PUSH_VAPID_PUBLIC_KEY`,
`WEB_PUSH_VAPID_PRIVATE_KEY` (or `_FILE`) and `WEB_PUSH_VAPID_SUBJECT` are
required, and invalid enabled configuration fails worker startup. The worker
uses migrations `000062`/`000063`, records
`daily_reminder_worker_heartbeats` on every pass, and the API advertises
`delivery_available` only while that heartbeat is fresh. The browser service
worker and Settings UI remain a separate slice. Each two-minute delivery lease
processes at most four browser targets, keeping the bounded 20-second provider
requests within the lease; remaining targets are picked up by a later pass.

## Per-transaction reminder queue repository (implemented, not yet wired)

The worker-facing repository surface for per-transaction browser reminders
([ADR-033](../decisions/ADR-033-transaction-reminder-web-push.md), migration
`000064`) is implemented as `TransactionReminderDeliveryRepository` over
`transaction_reminder_jobs`/`transaction_reminder_targets`: due claims use
`FOR UPDATE SKIP LOCKED` on a bounded batch inside the fixed 15-minute
lateness window, expired processing leases are reclaimable after a crash, a
late-job expiry pass retires past-window rows without ever sending, targets
are materialized per currently active owner subscription with dedupe and
sent suppression, the current transaction owner and stored instant are
rechecked before any send, and finish/cancel are fenced by the exact job ID
and lease, with owner, transaction, revision and instant bound to the claimed
job. Target retries are bounded to three attempts and the half-open window end.
An expired lease cannot authorize a send before reclaim, and inactive
transferred/revoked targets are retired at finish rather than keeping the job
in a retry loop. 404/410 revocation is owner-scoped so a transferred browser is never
revoked by the previous owner; revoking the owner's last browser also disables
the shared daily-reminder preference. The worker loop, VAPID transport wiring, the
capability API and the service-worker payload parser come in separate
slices: this repository sends nothing by itself.
