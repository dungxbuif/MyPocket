---
artifact_type: detail_design
id: WEB-TRANSACTION-REMINDER-20261210
status: in_review
owner: shared
updated: 2026-12-12
source: WEB-MOBILE-PARITY-20261208
---

# Per-transaction browser reminder parity

## Problem and authority

The latest iOS ordinary transaction editor can set or clear `remind_at` and
delivers a local notification with fixed copy while the app is closed. Web
currently reads a native-set value but cannot edit it or deliver it. The Go
transaction API already stores the UTC instant (migration `000059`). The web's
daily reminder sender is keyed by owner and local date, so it cannot serve
individual transaction revisions. This design follows the continuing mobile
parity request, [detail-field design](WEB-TRANSACTION-DETAILS-20261210-DETAIL_DESIGN.md),
[parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md), and
[ADR-032](../../decisions/ADR-032-web-push-daily-reminder.md).

Native authority: `TransactionReminderScheduler` in
`mobile-ios/MyPocketIOS/App/MyPocketIOSApp.swift`, the reminder editor in
`TransactionsView.swift`, and `TransactionDetailsDraft` in `FinanceModels.swift`.
Native suggests seven days ahead at 08:00 in the account timezone, saves an
absolute instant, omits unchanged values, clears with `remind_at: ""`, does not
copy the reminder on duplicate, and schedules the earliest 60 future rows
visible to its reconciliation load. Its notification says **MyPocket** / **Bạn
có một nhắc nhở giao dịch.** without financial text. Native permission denial
can leave a saved reminder with no local alert; the web must explain delivery
availability before offering a writable control.

## Product and technical decision

- Reuse owner-scoped `web_push_subscriptions`, VAPID transport, endpoint
  allowlist, DNS pinning, revocation and owner-transfer protection. A registered
  browser may receive an owner's transaction reminder regardless of the daily
  preference. Never send to native APNs tokens; native local scheduling stays
  unchanged to avoid duplicate iOS alerts.
- Add a separate durable queue keyed by transaction ID plus reminder revision,
  with per-subscription target state. Creation, reschedule, clear and delete
  synchronize queue state in the same database transaction as the financial
  write. Ordinary edits that omit `remind_at` preserve the current job.
  A worker checks the current transaction owner and instant again before each
  send, and fences all state changes by revision and lease. Deleted or
  rescheduled work cannot be newly claimed. A provider-accepted push cannot be
  retracted; document that limit in the UI.
- A future instant is due at `remind_at`. A past instant is stored for native
  compatibility but not delivered. The worker may send up to 15 minutes late,
  retries transient failures at most three times inside that window, and never
  backfills older reminders. One target that accepted a push is not retried;
  delivery is at least once across a crash between provider acceptance and
  durable acknowledgement. A stable opaque Web Push Topic and notification
  tag reduce visible duplicates, without claiming exactly once.
- Deliver to every currently active browser subscription of the owner. A
  subscription transferred or revoked before send fails an owner/active check.
  Bound jobs and targets per worker pass and add an owner burst guard. The
  native 60-item device limit is not a server rejection: document the
  difference and revisit it if product requires a common cap.
- Only a fresh, owner/session-fenced `transaction_reminders_v1` capability,
  operational sender/worker status, supported browser Push API and registered
  subscription unlock web editing. Permission is requested from a click.
  Register the browser before saving a reminder; denial, offline state or
  failed registration leaves `remind_at` unwritten. Existing native values
  stay readable and are preserved by omission when editing other fields.
  Duplicate still omits the reminder. This delivery gate is deliberately
  stricter than native's permission-denied persistence.

## Contracts and affected modules

1. Migration `000064_transaction_reminders` adds owner-bound job and target
   tables, a unique active job per transaction, ready indexes, bounded state
   and attempt checks, and foreign keys to transactions and subscriptions.
   Old future `remind_at` rows are not backfilled automatically: sending a
   previously native-only reminder to an already registered browser would be
   a surprise. The migration has a paired down file. Update migration guards,
   [database](../../architecture/DATABASE.md) and [ERD](../../architecture/ERD.md).
2. The transaction repository synchronizes a job inside existing create,
   versioned update and delete transactions. Idempotent replay must not add a
   second job or reset a terminal delivery. Add a repository interface for
   claim, active-target materialization, owner/subscription revalidation,
   lease-fenced finish, cancellation and retry. Do not copy financial text into
   jobs or worker logs. Add worker wiring and the existing bounded VAPID
   transport. Extend transport options only as needed for per-reminder TTL and
   opaque Topic; preserve daily behavior. Update [worker](../../architecture/WORKER.md).
3. The API keeps transaction `remind_at` writes under `transaction_details_v1`.
   Add `transaction_reminders_v1` to sync features only when its backend path
   exists. Add an authenticated, `no-store` push capability read reporting
   sender configuration, worker heartbeat, public VAPID key, active browser
   count and whether registration/scheduling is possible. Never return push
   endpoint or encryption keys. Keep capability false if sender or heartbeat
   is missing. Update OpenAPI, MCP operation catalog if applicable,
   [API](../../architecture/API.md) and security/operations docs.
4. Web uses `QuickAddSheet`, `TransactionFields`, `SurfaceCard`, `FormField`,
   `BaseButton`, shared date/time input, and `StatusMessage`. The control
   defaults to account-local seven-day/08:00, serializes an absolute instant,
   clears with `""`, and omits unchanged values. Frozen outbox bodies, receipt
   checks and pending projection must carry explicit reminder writes without
   letting an old capability or owner session queue one. If capability cannot
   be proved offline, show the value read-only. Update the
   [Transactions screen spec](../../design/pages/transactions/README.md) and
   human/agent [web guide](../../guides/web.md).
5. The service worker currently ignores payload and always displays daily
   copy. After the separate blocked PWA bootstrap work is resolved, change it
   to parse only a versioned, allowlisted `kind` and opaque tag. Build title,
   body and destination locally: daily stays unchanged; transaction kind
   displays the fixed native copy and opens `/transactions`. Never render or
   navigate to a payload-supplied title, text or URL. No transaction ID, owner,
   amount, wallet, note, people or location enters the push payload. Update
   daily service-worker privacy tests and [ADR-033](../../decisions/ADR-033-transaction-reminder-web-push.md).

## Verification and delivery gates

Review correction before accepting persistence: a missing queue table must
fail the financial write and roll back. PostgreSQL aborts the open transaction
after a missing-relation error; swallowing the returned error cannot provide a
successful compatibility mode. The migration-before-app release contract
already requires schema `000064` before this code runs. Add a real PostgreSQL
regression that observes an error from queue synchronization under a search
path without the table, then remove the missing-table tolerance. This is a
backend rollout invariant; it does not change the public transaction API.

- RED/GREEN Go tests: migration up/down, write/job atomicity and replay, owner
  isolation, reschedule/clear/delete cancellation, prior instant, concurrent
  `SKIP LOCKED` claims, expired lease and stale finish, target revocation,
  retry window, provider 404/410, missed worker pass and crash replay.
- Fake Push transport proves fixed payload, opaque Topic, bounded TTL,
  revalidation before send, one accepted target per browser, and no daily
  regression. A disposable PostgreSQL/Go integration test proves persistence.
- Browser tests at 375 px and desktop prove permission-denied and unsupported
  states, registration before save, create/edit/clear/duplicate, owner switch,
  read-only native values and no financial push payload. A real service-worker
  push/click test proves fixed copy and route. Run `check:design`,
  `test:design`, `build`, focused Go suites and `git diff --check`.
- Disposable real API UI and supported-device OS delivery are separate gates;
  only the latter proves an alert arrives with the tab closed. Authenticated
  deployed-host UAT, VAPID provisioning and frozen protected-tag release
  checks remain required before claiming production parity.

## Alternatives, risks and reconciliation

Rejected: browser timers (cannot alert with tab closed), reusing daily
owner/date claims (wrong identity and cancellation), inbox-only alerts,
ungated reminder editing, and sending APNs plus native local alerts. Risks:
concurrent reschedule/send, a push accepted just before cancellation,
subscription transfer, SSRF, secret leakage, OS delay, duplicate delivery and
native/device timezone drift. The queue state and payload must contain no
financial display content. Any uncertain delivery status is shown as pending,
never as confirmed notification delivery.

Use this design as the execution artifact; [ADR-033](../../decisions/ADR-033-transaction-reminder-web-push.md)
records the durable boundary. Backend persistence/sender, capability/client,
and service-worker/device acceptance are separate implementation slices with
their own Rule 10 budgets. Reconcile requirements, architecture, operations,
OpenAPI, screen spec, public guide and agent-readable reference, parity matrix,
validation matrix, context, backlog and changelog as each slice lands. No
public documentation changes are needed for this design-only step.

## Slice record — backend persistence (local, 2026-12-10)

Backend persistence slice only. TDD against one disposable PostgreSQL 16
fixture (`postgres:16-alpine`, unique port, fresh schema migrated `000001..000064`):

- RED: `TEST_DATABASE_URL=... go test ./migrations -run 'TestMigrationHistory|TestTransactionReminder'`
  failed with `current release migration 000064 is missing` and missing-file
  errors; `... go test ./internal/infrastructure/repository -run 'TestTransactionReminder'`
  failed 7/7 (queue behavior absent; `relation "transaction_reminder_jobs" does not exist`).
- GREEN: `go run ./cmd/migrate up` reached `version: 64 dirty: false`; the two
  suites above PASS (migration history/content/up-down on real PostgreSQL,
  repository behavior 7/7). Review then added a missing-queue fail-closed
  regression. Its first future-instant version passed for the wrong reason
  (a second statement surfaced the aborted transaction); the clear path gave
  the expected RED because the helper swallowed the first missing-relation
  error. After removing that tolerance, the focused repository suite PASS
  8/8 and migration suite PASS.
- Adjacent: `TEST_DATABASE_URL=... go test -p 1 ./... -count=1` PASS all
  packages (exit 0) after the review correction; `go vet ./...` clean;
  `gofmt` applied to the touched files.
- Fix/test cycles used: 5 (the initial three involved two test-harness defects — an inverted
  expected-failure branch and GORM's sticky session error shadowing later
  statements — plus one fixture capacity raise `max_connections=600`; the
  final two established the missing-queue RED and verified the fail-closed
  correction). Stop further fixes to this slice under Rule 10; the worker is
  a separate implementation slice.
- Scope kept: migration `000064` up/down, entity/queue types, repository sync
  inside `Create`/`UpdateWithVersion`, FK-cascade delete cancellation, focused
  RED/GREEN tests, `migrations_test.go` guard updates and
  [DATABASE](../../architecture/DATABASE.md)/[ERD](../../architecture/ERD.md)/
  [migration README](../../../backend/migrations/README.md) reconciliation.
  Claim/target materialization for the worker (claim, revalidate, lease-fenced
  finish, retry/revocation) is untouched and stays in the worker slice; so are
  the capability API, web editor and service-worker parser.
- Rollout invariant: schema `000064` must precede this backend; a missing queue
  table fails the financial write instead of silently storing an undeliverable
  reminder. A provider-accepted push before cancellation cannot be retracted
  (ADR-033 limit, worker slice documents it).

## Worker repository slice — next implementation

Implement the durable worker-facing repository before calling any push
transport. A due claim uses `FOR UPDATE SKIP LOCKED` and a bounded batch,
claims `pending`/`retry` or an expired `processing` lease only inside the
15-minute reminder window, increments attempts and returns the exact lease.
Expire older jobs without sending. Materialize one target per currently active
owner subscription, then recheck transaction existence, owner and stored
instant plus subscription owner/active state before each send. Finished and
cancelled updates require the exact job ID and lease returned by claim;
stale finish returns a lease-lost error. Preserve terminal `sent` target state
across retries, bound target attempt count and availability, and make 404/410
revocation owner-scoped. A target for a transferred browser must never be
loaded for the old owner. Do not require the transaction's current `version`
to equal `reminder_revision`: unrelated edits can increment it while leaving
the reminder unchanged.

Review finding before accepting this slice: a transaction reminder's 404/410
outcome revokes the shared `web_push_subscriptions` row. It must therefore
preserve ADR-032's invariant that an enabled daily preference has an active
subscription. Reuse the daily repository's owner lock and last-subscription
disable logic in the same finish transaction; test that a transaction push
revoking the last browser also disables the daily preference. A new delivery
job must not create a second, weaker subscription lifecycle.

Second review boundary: every lease-fenced method must bind the claimed job
ID to its stored owner, transaction ID, revision and reminder instant. Checking
only ID plus lease would let a malformed internal job view materialize another
owner's browser target under a valid lease. Add a negative PostgreSQL test
with an owner field changed after claim; it must reject before inserting any
target. Recheck must validate the same stored job tuple, not join an arbitrary
transaction ID supplied by the caller.

RED/GREEN real PostgreSQL tests must prove concurrent claim, lease reclaim,
stale finish rejection, reminder reschedule/cancel after claim, target
deduplication, owner transfer/revocation, and no backfill after the lateness
window. This slice changes repository interfaces and SQL only; no worker
send, API capability, public docs or service-worker behavior. Follow its own
Rule 10 budget. Reconcile worker architecture, validation matrix, backlog,
context and changelog after implementation.

## Worker repository slice record — local, 2026-12-10

Implemented the durable worker-facing queue repository only; no push
transport, worker main wiring, capability API, web UI or service-worker
change is included. New files:
`backend/internal/repository/transaction_reminder.go` (the
`TransactionReminderDeliveryRepository` interface, `ErrTransactionReminderLeaseLost`,
and the fixed `TransactionReminderDeliveryLateness`=15m,
`TransactionReminderTargetMaxAttempts`=3 and `TransactionReminderClaimLimit`=100
constants) and
`backend/internal/infrastructure/repository/transaction_reminder_delivery_postgres.go`
(lease-fenced SQL) with focused tests in
`backend/internal/infrastructure/repository/transaction_reminder_delivery_postgres_test.go`.

- `ClaimDueTransactionReminders` uses `FOR UPDATE SKIP LOCKED` on a bounded
  batch: due `pending`/`retry` rows inside the window, or `processing` rows
  only after their lease expired (crash reclaim); attempts increment per
  lease and the exact lease value is returned for fencing.
- `ExpireLateTransactionReminders` retires past-window `pending`/`retry` rows
  and crashed `processing` rows whose lease lapsed, cancels their actionable
  targets and never expires a row under a live lease, so nothing is
  backfilled after the lateness window.
- `MaterializeTransactionReminderTargets` inserts one target per currently
  active subscription of the job owner (`ON CONFLICT` dedupe) and returns
  only actionable `pending`/`retry` targets: a browser that accepted the push
  is suppressed and transferred/revoked subscriptions disappear. Exact
  job ID+lease required.
- `RecheckTransactionReminder` validates the current transaction row
  (`transaction_missing`, `owner_changed`, `reminder_cleared`,
  `reminder_rescheduled`), the window (`not_due`, `late`) and the claimed
  lease (`lease_lost`), and deliberately does not compare the transaction
  `version` with `reminder_revision`.
- `FinishTransactionReminderDelivery`/`CancelTransactionReminderDelivery`
  require the exact job ID and lease (stale finish/cancel returns
  `ErrTransactionReminderLeaseLost`); retry outcomes are sanitized to
  bounded machine codes, capped at the window end and terminal after three
  target attempts; `revoked` outcomes retire the subscription row strictly
  under the job owner's scope, so a transferred browser is never revoked by
  the old owner and is never loaded for them.
- TDD on one disposable PostgreSQL 16 fixture (unique port 56410, fresh
  schema migrated `000001..000064`, `max_connections=600`):
  - RED: `TEST_DATABASE_URL=... go test ./internal/infrastructure/repository -run 'TestTransactionReminderDelivery' -count=1`
    first failed once on a test-harness defect (fixture missing its `t` field, build
    fail), then RED 8/8 against the empty repository stub (claim returned no jobs, no
    lease fencing).
  - GREEN: the same command PASSes 10/10 after two review-driven RED/GREEN cases;
    `... -run 'TestTransactionReminder' -count=1 -v` PASSes 10/10 delivery
    plus the 8 pre-existing persistence tests.
  - Adjacent: `TEST_DATABASE_URL=... go test -p 1 ./... -count=1` PASS
    all 17 backend packages (exit 0); `go vet ./...` clean; `gofmt` applied to
    the three touched files; the focused reminder suite also PASSes under
    `-race` (concurrent claim test); `git diff --check` clean.
- Fix/test cycles used: 5 (one test-harness defect, the initial implementation,
  and three review-driven RED/GREEN fixes: last-subscription daily-preference
  disable, full claimed-job tuple fencing for materialization/recheck, and
  the same full-tuple fence for cancellation). No production or deployment claim.
- Scope kept: repository interfaces, SQL and tests only. Worker sender
  transport wiring, VAPID Topic/TTL transport options, the capability API,
  the web editor and the service-worker parser remain separate slices; a
  provider-accepted push before cancellation still cannot be retracted
  (ADR-033 limit documented there).

## Sender and transport slice — implementation plan

The queue repository now exists, but `cmd/worker/main.go` must not activate
transaction sends while `app/public/sw.js` still interprets every push as the
daily reminder. The sender and Web Push option path can be implemented and
tested independently; activation waits for the versioned service-worker parser
and capability gate. Otherwise a native-set transaction reminder could produce
the wrong daily notification on an already registered browser.

Implement `runTransactionReminderPass` in `backend/cmd/worker/transaction_reminder.go`
against `TransactionReminderDeliveryRepository`, a clock and a transport that
supports per-send TTL/Topic. Expire late rows first. Claim one job immediately
before processing it, up to four jobs per pass, rather than leasing a batch
before sequential provider calls. Each job processes at most four targets under
the two-minute lease and 20-second request timeout. Read the clock at each
recheck and send; a fixed pass-start timestamp must not authorize a send after
the 15-minute window. Recheck the current transaction before each target,
then load its active owner-scoped subscription and validate the endpoint before
the transport call. A missing/changed transaction cancels the claimed job;
transient database or endpoint failures do not send. Persist provider outcomes
with the lease fence. A provider acceptance before a concurrent edit cannot be
retracted; the final pre-send recheck limits this race.

Extend the concrete VAPID transport with a per-send options method while
keeping the existing `Send` method and daily behavior unchanged. Require a
1..900 second TTL for transaction sends, bounded by the remaining reminder
window, and a Web Push Topic made from a SHA-256 digest of the random job ID
(URL-safe, at most 32 characters). The versioned payload carries only
`kind=transaction_reminder` and the same opaque digest as `tag`; the service
worker will supply fixed copy and `/transactions`. No transaction ID, owner,
financial content, endpoint or push key enters Topic, payload or logs. A
provider 2xx marks the target sent; 404/410 revokes it; 3xx and permanent 4xx
fail; 408/425/429/5xx and transport failures retry at most three times within
the window. Reuse the daily endpoint allowlist and pinned public-address
transport. Test all of these with a fake queue/transport, then a disposable
PostgreSQL worker integration. `main.go` runtime activation and public docs
remain for the service-worker/capability slice.

DeepSeek read-only review found two repository boundaries for a follow-up
regression before runtime activation. `RecheckTransactionReminder` currently
compares the lease value but not whether the lease has expired; a worker must
not begin a provider send after expiry even if no other worker has reclaimed
it. It also returns pending/retry targets only while their subscription is
currently active, but `FinishTransactionReminderDelivery` counts inactive
targets as remaining; transferred/revoked subscriptions can keep a job in a
hot retry loop. Add a new focused defect regression for both boundaries and
repair the repository if they reproduce. Treat the delivery interval as
half-open, `[remind_at, remind_at+15m)`, so a boundary claim cannot send with
zero TTL. Target `available_at` must be checked by the sender; repository
materialization alone does not filter it. The existing constant means three
total provider attempts per target, including the first send.

The repository regressions reproduced on a disposable PostgreSQL 16 fixture
at schema 64: a recheck at the exact lease expiry returned `Sendable=true`,
and a transferred subscription left a target invisible to materialization yet
kept its job in `retry` after an empty finish. Root cause: recheck matched
lease equality without checking the current time; finish counted all pending
targets even when they no longer had an active subscription for the job owner.
The existing retry-budget test also assumed an inclusive window end. The
repair makes claim/expiry/recheck use the half-open 15-minute window, rejects
an expired lease before send, and retires inactive pending/retry targets during
the lease-fenced finish. The retry-budget test now exercises three attempts
inside the window; a separate test proves a retry capped at the window end
cannot be claimed. Focused repository tests pass after these changes. This is
a separate regression correction to the completed repository slice, prompted
by sender integration review; worker runtime remains unwired.

Independent sender review gate: the initial worker draft must carry an explicit
payload version, skip targets whose `available_at` is in the future, and
recheck the transaction/lease after endpoint validation immediately before
the provider call. A DNS lookup can consume time or race a reschedule after
the earlier recheck; TTL alone only closes the time window, not the owner or
revision race. Add RED tests for these exact cases before accepting the
sender. The worker should also stop retrying once the next retry is at or
beyond the window end, and should avoid reporting a send as durable when the
lease-fenced finish fails.

### Sender/transport review resolution and verification — 2026-12-12

Approved design review decision applied to the additive Web Push options
transport (`backend/internal/infrastructure/push/webpush.go`) and unwired worker
sender (`backend/cmd/worker/transaction_reminder.go`). All five independent
review findings were proven RED first in `backend/cmd/worker/transaction_reminder_test.go`,
then fixed and verified GREEN:

1. **Explicit payload version:** Payload is now `{"version":1,"kind":"transaction_reminder","tag":"<32-hex-sha256>"}` with zero transaction/owner/financial/endpoint data.
2. **Future `available_at` guard:** Targets with `target.AvailableAt.After(now)` are skipped without sending early or writing synthetic outcomes.
3. **Post-endpoint-validation final recheck:** `RecheckTransactionReminder` runs immediately after `validator.Validate` and immediately before `SendWithOptions`, catching any reschedule, clear, late window, or lease loss occurring during DNS validation without issuing a push.
4. **Half-open window retry bound `[remind_at, remind_at+15m)`:** Transient retries whose next `available_at` (`now + 1m`) is at or beyond `windowEnd` settle immediately as terminal `failed` (`window_expired`).
5. **Lease-fenced durable counters:** `processTransactionReminderJob` tallies `Sent`/`Retried`/`Revoked`/`Failed` only after `FinishTransactionReminderDelivery` succeeds (`nil`), and `Cancelled` only after `CancelTransactionReminderDelivery` succeeds (`nil`).

`cmd/worker/main.go` deliberately remains **unwired** until the versioned
service-worker payload parser, capability gate, and web editor control slice
lands.

Verification (2026-12-12, disposable PostgreSQL 16 migrated to schema 64):
- RED → GREEN: 5/5 review regression tests failed before fix, then passed.
- `cd backend && go test -race ./internal/infrastructure/push/... ./cmd/worker/... -count=1` — PASS (including 15/15 `TestTransactionReminder*` unit + PostgreSQL integration tests).
- `cd backend && TEST_DATABASE_URL=<disposable schema 64> go test -race ./internal/infrastructure/repository -run '^TestTransactionReminder' -count=1` — PASS.
- `cd backend && go vet ./...` and `gofmt` — PASS.

### Client, SW parser, capability gate and worker wiring — 2026-12-12

Completed the remaining local reminder delivery slice (`181267c6`):
- **Service Worker (`app/public/sw.js`):** Parses only versioned allowlisted
  `{ version: 1, kind: "transaction_reminder", tag }` with opaque tag
  validation; renders fixed native copy (`MyPocket` / `Bạn có một nhắc nhở giao dịch.`)
  and opens allowlisted `/transactions` on click. Unknown versions, absent or
  malicious payloads fail closed to the generic daily reminder; zero cache,
  network or logging in push handlers (`daily-reminder-service-worker.test.mjs`
  PASS 7/7).
- **Capability & Worker Activation (`backend/internal/controller/http/sync_capabilities.go`,
  `daily_reminder_handler.go`, `backend/cmd/worker/main.go`):** Advertises
  `transaction_reminders_v1` alongside `transaction_details_v1`, sets
  `Cache-Control: no-store` on `/api/v1/notifications/daily-reminder`, and
  activates `runTransactionReminderPass` inside `cmd/worker/main.go` only when
  `WEB_PUSH_ENABLED=true` and VAPID configuration validates.
- **Web Editor & Outbox/Receipts/Projection (`QuickAddSheet.tsx`,
  `TransactionFields.tsx`, `transactions.ts`, `offlineOutbox.ts`,
  `offlineReceipts.ts`, `transactionLedgerProjection.ts`):** Unlocks editable
  `Nhắc nhở giao dịch` (default 7 days at 08:00 account timezone, explicit clear
  `remind_at: ""`, omitted on duplicate) only when fresh
  `transaction_reminders_v1` + operational server push + supported browser Push
  API + registered subscription are all proved; otherwise offers click-only
  browser registration when operational or preserves read-only `Nhắc nhở:` by
  omission.
- **Gates:** `test:transaction-details` 11/11, `test:transaction-details-real-api`
  1/1, `daily-reminder-service-worker.test.mjs` 7/7, `test:pwa-offline-bootstrap`
  1/1, `check:design`, `test:design`, `typecheck`, `build`, `go test ./cmd/worker/... ./internal/controller/http/...`
  all PASS. Real-device OS push delivery (with VAPID secrets configured) and
  deployed-host UAT remain separate release gates.
