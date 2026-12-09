# Web offline transaction edit/delete parity — detail design (2026-12-09)

## Decision and scope

The native app queues `transaction.update` and `transaction.delete` under
Mutation-Contract 2 when the server advertises them, client identifiers and
versioned writes. Before this slice, the web Quick Add editor called unkeyed
PATCH/DELETE and its durable outbox handled creates only. Extend the owner-and-API-
origin-scoped browser outbox through the real edit/delete form and recovery UI.
This is one vertical slice of the broader mobile parity goal; transfer, travel,
adjustment and dependent offline-created-row mutations require later slices.

## Intended behavior

- A server-backed ordinary row has a positive `version` in `GET /transactions`.
  Editing or deleting it queues a frozen intent with a UUID idempotency key,
  target ID and `expected_version`. The queued state is explicit; the form
  never reports a server save until it validates the applied receipt.
- The form can work from an owner-scoped cached ledger snapshot, with the age of
  that snapshot visible. An absent version, unsupported server capability,
  unavailable IndexedDB or unknown owner fails closed with an actionable error.
- Before every send, fetch capabilities for the current owner and require the
  advertised operation plus `client_ids` and `versioned_writes`. Send PATCH or
  DELETE with `Mutation-Contract: 2`, `Idempotency-Key`, and exactly the frozen
  body. A lost response replays the same key, target and body.
- Validate `meta.mutation` operation, key, applied status and resources against
  the target and version. For PATCH, also validate returned row fields against
  the frozen edit. For DELETE, validate the deleted ID and receipt resource.
  Unverified 200 is retryable, never success.
- `VERSION_CONFLICT` leaves the intent visible and never retries it. A later
  mutation may be queued only after the waiting intent is terminal; its own
  frozen `expected_version` still protects against overwriting a newer server
  row. Full server-copy/new-intent recovery remains an open follow-up. Other 409 and 4xx outcomes
  remain distinct. Account switch/logout holds rows and hides old owner data.
- A second edit/delete of the same target while an earlier mutation is pending
  must not race it. Initial slice blocks a second intent with a clear message;
  no speculative version chaining. Deleting an offline-created row is also
  deferred until client-ID dependency handling exists.

## Wire, schema and flow

- Backend routes already exist in `transaction_versioned.go` and shipped in
  `prod-0.0.4`: `PATCH /api/v1/transactions/{id}` with ordinary transaction
  fields and positive `expected_version`; `DELETE` on the same path with
  `{ "expected_version": n }`. Both require `Mutation-Contract: 2` and an
  `Idempotency-Key` to enter the receipt path. No backend schema change.
- Extend `Transaction` with `version`; extend the existing IndexedDB row with
  optional target ID or a new schema version while preserving create rows.
  Validate operation-specific bodies and identity before persistence. Keep
  target outside JSON body for the DELETE wire shape and idempotency identity.
- Extend capability parser, sender path/method/header selection and receipt
  validation. Bind editor submission and deletion to the owner-scoped runtime;
  the page queue card shows edit/delete states and manual retry/recovery.
- An edit's travel link must use the versioned travel route or be explicitly
  excluded from this PATCH slice; never claim a travel change committed when
  ordinary PATCH did not change it.

## Documentation and verification

- Internal: reconcile this design, offline runtime design, parity audit and
  changelog with actual code and test evidence. Public: update task-oriented
  offline guide and its stable Markdown API reference together only after the
  browser flow is proven. State local versus deployed behavior accurately.
- Tests: outbox migration and duplicate/target guards; capability gates;
  exact keyed PATCH/DELETE and receipt mismatch; lost response replay; 409
  conflict; owner switch; real form in Chromium; disposable real API/database
  offline-to-online edit and delete with balance and version readback. Run
  `check:design`, `test:design`, production build and `git diff --check`.

## Follow-up design: cold offline ledger and recovery

Status 2026-12-10: the exact-version projection, owner-bound queue rows and
terminal discard described below are implemented locally. Real Chromium root
acceptance passes 1/1; projection 15/15, queue card 5/5 and outbox 80/80 pass.
No deployment or broad mobile parity claim follows from this proof.

The next UI slice opens an ordinary transaction from the last authenticated
ledger after a full document reload without network. Add a `transactions`
resource to the existing owner-and-origin-scoped IndexedDB read cache; no DB
version bump is needed. Preserve the full server ledger, including adjustment,
transfer and credit rows, so the offline list does not omit legitimate activity;
only ordinary rows are eligible for the versioned Quick Add editor. Accept only
rows with a matching required `owner_id`, valid ledger fields and a positive
integer `version`. A corrupt or foreign
snapshot is removed and never shown. On successful authenticated reads, save the
server ledger and render it as current; if the read fails, load and label the
snapshot with its age. The editor keeps the frozen version from that snapshot.
Unknown owner, missing version or unavailable storage still fails closed.

The ledger must project same-owner waiting update/delete intents over its base
snapshot so a queued edit is recognizable after the sheet closes and a queued
delete does not masquerade as a live server row. Conflict and rejected intents
stay visible as individual queue items with the server error and a clear
reload/retry or discard action. A new edit is never silently rebased; the user
must fetch the latest server row and create a new intent with its version.
The pure projection reads the base server row and frozen outbox body in sequence.
It overlays an update/delete only when `base.version === expected_version`;
it skips a stale intent when the base is already newer, and skips conflict,
rejected and cancelled intents. A waiting update retains the server version and
is marked pending; a waiting delete is removed from the list but remains named
in the queue card. An applied intent may be overlaid only while the base still
has the pre-write version. No projected row is represented as server-confirmed.
The transaction list and totals label their provisional state when an overlay
affects them; reporting APIs and persisted server data are not changed.

The root owns one owner-bound read of durable outbox rows after each queue
snapshot update and passes those rows to the list and queue card. A session
instance check and component cleanup prevent a late read from painting another
owner's data. Each mutation queue row shows action, target summary and state.
Conflict/rejection offers **Tải sổ mới** to fetch a server copy, and **Bỏ yêu
cầu** after confirmation. The latter marks only a terminal conflict/rejection
as `cancelled` in the owner-bound outbox; it never removes a waiting or applied
financial write, never calls the API, and then refreshes queue counts. A new
intent is a separate explicit edit from the freshly loaded server row, with a
new UUID and current version. No automatic rebase or silent replay occurs.
Projection and queue controls reuse the existing transaction list, queue card,
shared buttons, typography and status bases from the Transactions screen spec.
No new public API, backend schema, or release configuration is required.

Screen composition for this follow-up: keep `ScreenHeader`,
`WalletScopeSelector`, `LedgerPeriodSelector`, `TransactionItem`,
`StatusMessage`, `SurfaceCard`, `Text` and `BaseButton` in
`app/src/atomic/organisms/TransactionsPanel.tsx`; do not create a local
control or override base appearance. Read-cache paint is labeled as last-known
with its `cachedAt` time, and neither loading nor a failed refresh clears a
usable owner-matched snapshot. An owner change clears painted rows, editor and
search/selection state before the new owner's data can appear. Successful
authenticated reads replace the snapshot and persist it only while that owner
still owns the session. Every queued mutation row must identify the target and
status after the sheet closes; conflicts require an explicit server refresh
before the user can create a new intent.
Bulk deletion is not an outbox operation and is disabled while the ledger is
last-known; it becomes available again after an authenticated refresh.

Verification: real Chromium cold reload while offline, owner switch, corrupt
version fail-closed, pending update/delete projection, conflict recovery and
outbox idempotency; disposable API/PostgreSQL edit/delete readback; then design
checks, build and docs reconciliation. The human offline guide and its stable
Markdown reference are updated only for browser behavior proved by those tests.

## Release boundary

This branch is not a production release. Before any release follow the frozen
Homelab one-tag runner/ops contract and verify protected runners, token, tags
and app-specific CI rules. Deployed-host readback remains a separate gate.

## Implementation status (2026-12-09, committed locally as `1e3ed9d4`)

Implemented as one vertical slice through the real form and the durable runtime:

- `offlineOutbox.ts` stores `transaction.update` / `transaction.delete` rows with
  an optional `targetId` (legacy create rows normalize to `null`; no schema bump),
  validates operation-specific bodies, blocks a second waiting intent on the same
  target with `target_busy`, and includes the target in content identity.
- `syncCapabilities.ts` parses `client_ids` and `versioned_writes` and gates both
  mutation operations with `versioned_writes_unsupported`; a retyped flag is
  malformed, not silently supported.
- `offlineSender.ts` routes an update to `PATCH /api/v1/transactions/{id}` and a
  delete to `DELETE` on the same path with `Mutation-Contract: 2`,
  `Idempotency-Key`, and exactly the frozen body. `VERSION_CONFLICT` /
  `IDEMPOTENCY_KEY_REUSED` become terminal `conflict`; an unverified 200 stays
  retryable with the same key.
- `offlineReceipts.ts` adds `validateMutationReceipt`. An update requires the
  returned row to match the frozen edit fields at `expected_version + 1` and the
  receipt resource to name the same target at that version. A delete requires
  `data:[{id}]` for the target and the receipt resource at the pre-delete version.
  A travel or auto-link key inside an ordinary PATCH intent fails closed.
- `quickAddOfflineRuntime.ts` adds `enqueueMutation`, target-aware
  `findReusableIntent`, and maps `target_busy` to an owner-visible error.
- `QuickAddSheet.tsx` sends edit and delete through the runtime, freezes
  `transaction.version`, disables delete retry (a retried delete has no row to
  read back), and re-reads the queued row's persisted state before a manual retry
  may report saved. An absent version fails closed with actionable copy.
- Transaction and wallet-detail editors notify the root queue lifecycle on
  enqueue and settlement, so its owner-scoped status counts refresh even when
  an edit starts outside the root Quick Add button.
- Create behavior, legacy rows and the existing online read cache are unchanged.

### Evidence (run locally on 2026-12-09)

- `cd app && npx tsc --noEmit` — pass.
- `node --test scripts/offline-receipts.test.mjs` — 18/18, including update/delete
  receipt mismatch, version/resource mismatch, malformed intents and travel smuggling.
- `node --test scripts/offline-sender.test.mjs` — 21/21, including exact keyed
  PATCH/DELETE, lost-response replay, `VERSION_CONFLICT` terminal with no
  auto-retry, an owner switch while reading a 409, invalid mutation receipt
  retry, and a missing target refused before any HTTP write.
- `node --test scripts/sync-capabilities.test.mjs` — 24/24, including new-operation
  advertisement plus `client_ids`/`versioned_writes` and malformed flag types.
- `node --test scripts/offline-outbox-browser.test.mjs` — real Chromium 72/72,
  including mutation rows, target guard and legacy-row normalization.
- `node scripts/quick-add-offline-runtime.test.mjs` — real Chromium 72/72,
  including mutation matching by target and `target_busy`.
- `node --test scripts/quick-add-offline-form.test.mjs` — real Chromium: verified
  edit PATCH with `expected_version` and no travel key, verified delete with only
  `expected_version`, missing-version fail-closed, offline edit durability plus
  reopen/reuse of the frozen intent, `target_busy`, and a visible
  `VERSION_CONFLICT`.
- `npm run check:design`, `npm run test:design`, `npm run build`,
  `git diff --check` — pass.
- `npm run test:transaction-jar-real-api` — 1/1: the real editor sent a keyed
  ordinary PATCH and PostgreSQL/API readback confirmed its `jar_id:null` change.
  This proves the online edit path, not an offline edit/delete lifecycle.
- `npm run test:offline-transaction-mutation-real-api` — 1/1 on disposable
  PostgreSQL/Redis/Go API/Vite/Chromium: real editor queues an update and a
  delete with zero offline writes, then sends exactly one keyed versioned PATCH
  and DELETE; API/SQL readback proves v1→v2 and balance restoration. Same-key
  replay has no second effect; stale version gives a real 409 and owner B's
  cross-owner writes return 404. This is local proof, not deployed-host UAT.
- `npm run test:quick-add-real-api` — 1/1 for the existing offline create path
  after extending its Overview wallet-paint wait to 60 seconds. Two earlier
  runs timed out at the 30-second wallet-paint step before opening the form;
  the diagnostic retry and the final run passed. No create-path regression was
  observed, though this bootstrap timing remains worth watching in CI.

### Cold ledger cache follow-up (2026-12-10, local)

- `quickAddReadCache.ts` stores the full authenticated transaction ledger in
  the existing owner-and-API-origin IndexedDB scope. Required owner, wallet,
  positive integer amount/version, report flag and RFC 3339 timestamp are
  checked; corrupt, foreign or credential-shaped rows fail closed. No database
  version or server schema changed.
- `TransactionsPanel.tsx` first paints an owner-matched last-known ledger,
  wallets and categories with a timestamp, then replaces them after a fresh
  authenticated GET. An API failure leaves the usable snapshot visible.
  Ordinary rows can open the editor; adjustment, transfer and credit rows stay
  visible but read-only on stale data. Bulk delete is unavailable until refresh.
  The session-instance fence and logout purge prevent cross-owner paint/cache.
- `test:quick-add-cache` passes 121/121 in Chromium. The root-page test passes
  1/1 after a RED assertion: authenticated cache seed, API-offline document
  reload, cached-row editor, stale timestamp, disabled bulk delete, logout purge
  and owner B isolation. This does not prove a full-network-offline PWA reload.

### Not implemented in this subset (explicit gaps)

- Page-level queue-card rows for edit/delete after the sheet closes: the existing
  owner queue card drains and reports counts, but `TransactionsPanel` still
  refreshes the ledger only on `onSaved`; only the sheet-internal queued status and
  manual retry are proven for mutations.
- Conflict recovery that creates a new intent from the server's current version:
  a conflict stays visible with reload-the-ledger guidance; there is no automatic
  re-base or "use server copy" action.
- A full-network-offline PWA reload is not yet proven. The browser test reloads
  the document with the API transport unavailable while the app shell remains
  reachable.
- Deleting an offline-created (client-ID dependency) row and any travel change
  through the ordinary PATCH remain out of scope; the form never exposes travel
  for an existing row, so no travel change is silently claimed.
- Deployed-host readback remains a separate release gate; the disposable local
  real-API acceptance above does not substitute for it.

## Trace

- Backlog: [BACKLOG](../BACKLOG.md)
- Runtime design: [WEB-OFFLINE-RUNTIME-20261208](WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md)
- Parity audit: [WEB-OFFLINE-PARITY-20261208](WEB-OFFLINE-PARITY-20261208-AUDIT.md)
- Proof: [VALIDATION_MATRIX](../VALIDATION_MATRIX.md) row "Web offline transaction edit/delete"
- Change log: [CHANGELOG](../../releases/CHANGELOG.md)
- Public guide: [docs/guides/offline-sync-api.md](../../guides/offline-sync-api.md)
- Context: [CONTEXT](../../CONTEXT.md)
- Server contract: [transaction_versioned.go](../../../backend/internal/controller/http/transaction_versioned.go)
