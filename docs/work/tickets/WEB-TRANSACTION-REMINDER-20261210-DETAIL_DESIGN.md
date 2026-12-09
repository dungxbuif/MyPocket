---
artifact_type: detail_design
id: WEB-TRANSACTION-REMINDER-20261210
status: in_progress
owner: shared
updated: 2026-12-10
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
