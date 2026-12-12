---
artifact_type: detail_design
id: WEB-TRANSACTION-DETAILS-20261210
status: in_review
owner: shared
updated: 2026-12-12
source: WEB-MOBILE-PARITY-20261208
---

# Web ordinary transaction detail fields

## Problem and authority

The native ordinary editor and detail show **Với**, **Địa điểm** and a
per-transaction **Nhắc nhở**. The Go API already stores `with` as a list,
`location_label` as text and `remind_at` as an instant under capability
`transaction_details_v1` (migration 000059). Web search/CSV can read the first
two fields but the web `Transaction` type, Quick Add/editor, frozen outbox body,
receipt validator and pending projection omit them. A web edit must not erase
the existing server detail values. Source authority: native
`TransactionDetailsDraft` and `TransactionsView`, Go
`transaction_details.go`/HTTP tests and the transactions screen spec. The
owner's continuing parity request authorizes this work.

This implementation closes the **Với** and **Địa điểm** data and editor flow.
The full parity goal still includes per-transaction notification delivery.
`remind_at` storage alone is not a reminder: native schedules an iOS local
notification, while web's existing Web Push queue sends one daily reminder.
The web must preserve existing `remind_at` by omission and may show it as a
read-only fact, but must not offer an editable reminder control or claim a
browser notification until a separate per-transaction sender is implemented
and verified. This is a temporary gap, not an alternate final product.

## Intended behavior and technical decision

- Add optional `with` and `location_label` to the web transaction model.
  Normalize the human **Với** input like native: split comma/newline, collapse
  whitespace, discard blanks, case-insensitive dedupe, max 10 names and 80
  Unicode scalars per name. Location trims and allows at most 200 Unicode
  scalars. On create, absent/blank values store empty list/null. On edit,
  omitted fields preserve old values, changed fields send list/text and a
  clear sends explicit empty list/null. Do not change `remind_at` on web edits.
- Extend the existing `TransactionFields` **Thêm chi tiết** section using
  `SurfaceCard`, `FormField`, `BaseTextInput`, `BaseButton` and `StatusMessage`.
  Open it on edit when details exist. Duplicate copies people/location but not
  reminder. Show owner-bound confirmed values in a read-only detail surface
  where available; privacy behavior must avoid cross-owner paint.
- Gate the new writable fields on `/api/v1/sync/capabilities.features`
  containing `transaction_details_v1`; missing/retyped feature fails closed.
  A current authenticated capability read is authority. If offline and the
  capability cannot be proved for the current owner, keep the existing values
  read-only and omit their write keys. Capability cache is a separate decision
  if offline editing these fields is needed. Ordinary create/edit still works
  through the existing offline outbox for other fields.
- Extend frozen create/update body builders, outbox validation and receipt
  matching so detail writes cannot be accepted if the server drops them.
  Pending projections must retain the new values. Do not add the fields to
  transfer, credit, adjustment, AI tool outputs, logs or analytics. Names and
  locations are private. The server API/schema itself is unchanged.
- Add `remind_at` to the read model only to preserve/display a native-created
  reminder. Clearing or rescheduling it requires native until the browser
  delivery design is complete. Existing daily Web Push settings do not imply
  per-transaction delivery.

## Approach and risks

Chosen: extend the existing ordinary editor and outbox end to end, with a
capability gate and explicit receipt proof. Rejected: a UI-only form (would
lose fields on queued writes), an ungated form (older servers can drop values),
and an editable `remind_at` field without delivery (misleading). A future
per-transaction Web Push sender needs a new due-claim identity, cancellation
and retry semantics; it is not covered by the daily owner/date queue.

Touched areas: `app/src/services/transactions.ts`, `syncCapabilities.ts`,
`offlineOutbox.ts`, `offlineReceipts.ts`,
`transactionLedgerProjection.ts`, `QuickAddSheet.tsx`,
`TransactionFields.tsx`, focused tests and the transactions screen spec.
Inspect direct dependencies before editing. No new public endpoint, schema,
migration or deployment behavior is planned. The human web guide and its
agent-readable Markdown reference must describe the fields and limits.

## Verification and reconciliation

RED a real Chromium route test for create/edit/clear/duplicate and owner/capability
boundaries, plus pure normalization/outbox/receipt/projection tests. GREEN must
prove payload omission/null semantics, 10/80/200 limits, a rejected receipt
when the server fails to echo fields, and offline pending values without owner
leakage. Run existing `test:transactions`, `test:transaction-search`,
`test:sync-capabilities`, `test:offline-outbox`, `test:offline-receipts`,
`test:transaction-ledger-projection`, focused Quick Add/real API suites,
`check:design`, `test:design`, `build` and diff check as relevant. A disposable
Go/PostgreSQL/Chromium readback and authenticated host UAT remain separate
acceptance gates. Stop under `AGENTS.md` Rule 10 on its fix-loop limit.

After implementation update this ticket, transactions spec, parity matrix,
context, backlog, validation matrix, changelog, human/agent web guide and
`docs/architecture/API.md` if its release status is stale. Requirements/ADR
need no change for an existing server contract. The reminder delivery design
requires its own ADR and ops/public docs if pursued.

## Local implementation and proof

The web `Transaction` model now reads all three S1 fields; only `with` and
`location_label` can be edited after a fresh owner/session-bound capability
read. The editor normalizes names and validates 10/80/200 limits, opens the
details section for existing values, copies people/place on duplicate and
keeps `remind_at` read-only. Create/update bodies write only intended detail
keys. Outbox validation, receipt echo checks and pending projection now carry
the fields end to end. A same-owner re-login invalidates a late capability
read even if its access token string is reused. There is no API/schema change.

RED: pure contracts lacked detail helpers; Chromium lacked the input. GREEN:
`cd app && npm run test:transaction-details` 11/11 (10 pure and one real
Chromium suite). `cd backend && go test ./internal/controller/http -run
'TestTransactionDetails|TestSyncCapabilities' -count=1` PASS for the existing
server contract. TypeScript, design and build gates pass locally. The browser
suite uses fixture HTTP and real IndexedDB, not a live Go/PostgreSQL server.
Disposable real API UI, authenticated deployed-host UAT and actual browser
per-transaction reminder delivery remain open. The existing native reminder is
preserved on web edit by omitting `remind_at`.

Adjacent legacy test review: `node --test
scripts/quick-add-idempotency.test.mjs` first returned 7/8 because its
source-only final assertion expected direct online edit/delete calls removed
by the earlier offline outbox implementation. That source guard now checks
only the create intent it owns; dedicated offline mutation suites cover the
current edit/delete behavior. It passes 8/8.
`npm run test:settings-export` is 16/17 on its storage-write assertion and is
recorded separately for root-cause work; this detail-field slice does not
change the export path.

## Disposable real API UI acceptance — next gate

Use a standalone test that starts a uniquely named PostgreSQL database,
ephemeral Redis, Go migration/API, Vite proxy and disposable Chromium profile.
Drive the real `/transactions` router and `QuickAddSheet` with two synthetic
owners. Create a transaction with people/place, edit one detail while
preserving the other by omission, clear both, and duplicate a row with detail
values. Confirm each queued mutation becomes `applied` and read the stored
values back through the real API. A separate native-like seeded row proves a
`remind_at` survives an ordinary web edit while the editor exposes no reminder
write. Owner B must not see or mutate owner A's row. Assert a fresh authenticated
capability read before writes, and verify the database, processes, profile and
temporary files are cleaned up even on failure. Do not print credentials or
private transaction fields in test output. The existing fixture Chromium suite
continues to own absent-capability and held-response owner-switch cases,
because the current server always advertises `transaction_details_v1`.

This adds test code and a package test command only; no product API, schema,
runtime, or user-facing behavior changes. Reuse existing `SurfaceCard`,
`FormField`, `BaseTextInput`, `BaseButton` and `StatusMessage` through the real
editor. After proof, reconcile this ticket, validation matrix, context and
backlog. The human/agent web guide and API/architecture docs remain accurate
unless the test reveals a product defect.

## Repeat-edit 409 root cause, fix and real-API acceptance — 2026-12-12

Direct inspection of the real-API repeat-edit conflict uncovered two linked
defects affecting every repeat edit/delete of a web client-ID transaction:

1. **Outbox version clamp (`app/src/services/offlineOutbox.ts`):** When a
   client-ID `transaction.create` settled as `applied` with `serverVersion: 1`,
   its audit row remained in IndexedDB. On any subsequent mutation against that
   transaction ID (`expected_version >= 2`), `claimNext` entered the
   `gate === "released"` branch and unconditionally overwrote
   `expected_version` back to `parentVersion` (`1`), causing HTTP 409
   `VERSION_CONFLICT` on every second edit or delete — and on retries skipped
   any attempted mutation whose `expected_version !== parentVersion`.
   **Fix:** Only upgrade `expected_version` when `frozenExpected < parentVersion`
   (placeholder resolution before first HTTP attempt); never downgrade a later
   mutation whose frozen `expected_version >= parentVersion`, and preserve
   retries whenever `frozenExpected >= parentVersion`.
2. **Applied-update projection version (`app/src/services/offlineReceipts.ts`,
   `app/src/services/transactionLedgerProjection.ts`):** `validateUpdateData`
   did not return `resourceVersion: nextVersion`, and `projectTransactionLedger`
   froze `version: row.version` even when overlaying an `applied` update onto a
   stale cached base row. **Fix:** Persist `resourceVersion: nextVersion` on
   validated update receipts and advance projected `version` to `serverVersion`
   when overlaying an `applied` update onto an older base.

In the test harness (`app/scripts/transaction-details-real-api.test.mjs`),
failure diagnostics were redacted so synthetic transaction text is not logged,
`window.__h.rows()` now sorts IndexedDB outbox records by `sequence` instead of
random UUID key order, and Owner B waits for `Thêm chi tiết` to leave its
initial loading disabled state before clicking.

Verification (2026-12-12, local disposable PostgreSQL 16 + ephemeral Redis +
Go API + Vite + headless Chromium):
- `cd app && npm run test:offline-outbox` — PASS 217/217 (including repeat edit
  `v1 -> v2 -> retry -> v3` and delete `v3` after client-ID create).
- `cd app && npm run test:offline-receipts` — PASS 24/24.
- `cd app && node --test scripts/offline-sender.test.mjs` — PASS 23/23.
- `cd app && npm run test:transaction-ledger-projection` — PASS 21/21.
- `cd app && npm run test:transaction-details` — PASS 11/11.
- `cd app && npm run test:quick-add-offline-runtime` — PASS 94/94;
  `npm run test:quick-add-offline-form` — PASS 1/1;
  `node --test scripts/quick-add-idempotency.test.mjs` — PASS 8/8.
- `cd app && npm run test:transaction-details-real-api` — PASS 1/1 twice
  (5.8s / 5.6s): create with people/place, edit preserving omitted place,
  repeat-edit clear of both fields, read-only native reminder preservation,
  duplicate copying people/place without reminder, fresh authenticated no-store
  capability reads before every keyed write, `applied` receipts, real API
  readback and two-owner isolation with real 404 cross-owner PATCH.
- `cd app && npm run typecheck` — PASS.

Authenticated deployed-host UAT and actual browser per-transaction reminder
delivery (`WEB-TRANSACTION-REMINDER-20261210`) remain separate open work.
