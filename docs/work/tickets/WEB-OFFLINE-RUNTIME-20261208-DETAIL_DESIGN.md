---
artifact_type: detail_design
id: WEB-OFFLINE-RUNTIME-20261208
status: in_progress
owner: shared
updated: 2026-12-09
source: WEB-MOBILE-PARITY-20261208
---

# Browser financial offline runtime

## Intent and decision

The owner's active goal is to port the whole MyPocket mobile app to the root
web app. This includes the native local-first financial workflows unless the
owner later narrows the scope. The current PWA caches only the shell; an offline
Save still fails and loses the draft when the sheet closes. Implement the
browser equivalent in ordered, verifiable slices. The user already authorized
the port and model implementation; this design records the decision before
changing the runtime.

Use the existing Go `GET /api/v1/sync/capabilities` and keyed mutation receipt
contract. No new server endpoint or schema is proposed. Browser persistence is
owner + API-origin scoped IndexedDB, never CacheStorage. The browser lacks iOS
Keychain and guaranteed background execution; those differences must remain
visible in help and acceptance criteria. Financial writes run only in a visible
page and only after a fresh owner-authenticated capability check for each drain.

## End-state flow and boundaries

1. On an ordinary transaction or transfer Save, freeze the validated payload,
   owner ID, API origin, operation and UUID key before sending. Preserve the
   intent across tab restart. Queue only client-supported operations; send only
   operations advertised by a fresh server check. Unknown capability means
   hold the intent, never a keyless fallback.
2. A single sender per owner/origin takes a lease, fetches capabilities with
   `Cache-Control: no-store` behavior before every drain, sends the exact stored
   body and key, validates `meta.mutation` and owner/resource fields, then marks
   applied. Ambiguous timeout/408/429/5xx retains the key with bounded backoff;
   409 conflicts and rejected writes hold dependent intents and expose recovery.
3. On logout/account switch, stop the drain and block old-owner intents. A
   matching-owner login can explicitly resume them; another owner sees no old
   data and cannot send those intents. Network/foreground/manual triggers only
   wake the visible page. Read-through caches must be separately allowlisted,
   owner-scoped and purged/locked at account boundaries.
4. Retain native distinctions: attachment upload, local daily reminders and
   iOS Shortcut/device authority are platform-specific; do not label them as
   browser parity. IndexedDB eviction remains a documented limitation.

## Current slice: capability gate and wake skeleton

Create a typed `app/src/services/syncCapabilities.ts` that fetches the endpoint
with the current owner's Bearer and a no-store request. It must accept only
`enabled === true`, `contract_version === 1`, `receipt_metadata ===
"/meta/mutation"`, `idempotency_key_required_for_offline === true`, and the
exact advertised operation. `transaction.create` additionally requires
`transaction_create_context === "explicit_travel_v1"`; transfer does not.
404, malformed body, disabled, unknown version, auth change and network error
all fail closed. A rejected/failed check may suppress repeated attempts for at
least 30 seconds but never authorizes a send from cached success. Build a small
owner-bound wake controller for `online`, visible `visibilitychange`, manual
retry and same-owner login that calls an injected drain callback; it must not
attempt a write itself. No UI indicator or offline-write claim in this slice:
status values will be wired to the durable outbox when it exists.

Tests: `app/scripts/sync-capabilities.test.mjs` proves the strict parser,
fresh-call/no-store behavior, 404/disabled/malformed/unknown failures,
transaction travel context, cooldown and wake trigger/owner switch matrix.
Run that RED then GREEN, existing auth-refresh and 20-file web focused suite,
`npm run check:design`, `npm run test:design`, `npm run build`, and
`git diff --check`. Coordinator reviews the diff, then updates validation,
context, backlog and changelog. A browser E2E becomes meaningful once this
gate is connected to the durable outbox; until then it is a service contract,
not a user-facing capability.

### Slice checkpoint

DeepSeek implemented the two new files; coordinator review added a RED/GREEN
regression for account switching while the capability body is still reading,
then guarded the second async boundary. The service contract has 22 passing
tests and is included in `test:web` (155/155 focused tests). `check:design`,
`test:design`, `test:release-gate` and `build` pass after the post-body guard.
No outbox wiring, browser offline E2E, commit or release
is part of this checkpoint.

## Alternatives and risk

Rejected: treating PWA installation or `navigator.onLine` as permission to
send; reusing a previous enabled response after server rollback; probing a
write when the capability endpoint fails; putting financial payloads in the
shared service-worker cache. The native encrypted SQLite/Keychain guarantee
cannot be copied directly to a browser. The durable storage design must keep
that limitation explicit and avoid promising background delivery.

Trace: [web parity plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md),
[offline audit](WEB-OFFLINE-PARITY-20261208-AUDIT.md),
[server contract](../../guides/offline-sync-api.md),
[validation](../VALIDATION_MATRIX.md), [backlog](../BACKLOG.md).

## Next slice: durable storage primitives before UI wiring

Add an IndexedDB adapter and pure state transitions for only
`transaction.create` and `transfer.create`. A row stores schema version,
owner ID, normalized API origin, operation, UUID idempotency key, frozen JSON
body, creation time, state, attempt count, next attempt time, lease token and
expiry, and last error. Freeze `auto_link_travel:false` and the explicit
`travel_event_id` for an ordinary transaction; reject unsafe/invalid input.
The unique intent identity is `(origin, owner, operation, key)`; inserting the
same identity with a different body must fail. A repeated identical insert
returns the existing row. Never copy another owner's row into the active
owner's list. A browser storage error must block the save rather than silently
switch to an in-memory or keyless POST.

The adapter atomically claims the oldest eligible row, advances it to
`sending` with a bounded lease, and uses compare-and-swap on the lease token
for every outcome. A lease expiry makes an uncertain send eligible for replay
with the same key/body. Logout marks pending/retry rows `blockedAuth` for that
owner; a matching-owner login may resume. `applied`, `cancelled`, `conflict`
and `rejected` do not auto-retry. Persisted rows remain encrypted only by the
browser/OS profile, unlike native Keychain-backed storage; the eventual UI
must disclose this and offer explicit cleanup. No service-worker drain.

Contract tests must prove durability across reopening the adapter, duplicate
identity/body conflict, FIFO claim, lease recovery, compare-and-swap, owner
isolation, and blocked-auth resumption. This storage slice does not invoke HTTP
or expose offline Save; the following coordinator integration must connect
capability check, keyed sender, receipt validation and UI together before any
offline write claim.

## Isolated receipt-validation slice

Before the storage adapter is integrated, implement a pure validator for the
keyed create responses. It accepts the persisted intent's owner, operation,
key and frozen body plus the raw `{data,meta}` response. It returns verified
resource IDs only when `meta.mutation` matches operation/key, status is
`applied`, replayed is a boolean, resource IDs are nonempty/unique, and every
returned ledger row belongs to the intent owner and matches the frozen
wallet/type/amount/date/category/jar/travel/reporting fields. A transfer must
have exactly two opposite rows at the expected wallets, same transfer ID,
amount/date, and both excluded from reports. Missing/malformed metadata or
rows must fail closed. This pure slice never sends or persists a write.

The first IndexedDB attempt by two delegated model sessions produced
incompatible test/service APIs in the shared worktree; coordinator removed only
those untracked files after RED showed 20 failing cases and a pending test.
Reattempt the storage slice with a single implementer and an explicit browser
IndexedDB test harness after receipt validation passes. No offline UI/release
claim follows from either foundational slice.

Receipt checkpoint: DeepSeek's pure validator and tests pass (12/12); the
coordinator reviewed it against the Go response and native acknowledgement,
added the test to `test:web`, and re-ran 167/167 focused web tests plus the
design, release-gate and build commands. Storage and sender integration remain
open. The failed storage attempt was removed and is absent from the build.

Storage checkpoint: one DeepSeek session wrote the replacement adapter and a
real-Chrome IndexedDB test. Coordinator review required `category_id` for new
ordinary transactions and made canonicalization safe for special JSON keys.
The local browser run passes 60/60 checks and the build passes. The test is a
Mac/Chrome command (`npm run test:offline-outbox`), not part of Alpine
`test:web` CI. There is still no network sender, form wiring or offline claim.

## Next slice: owner-bound drain sender

Compose the existing store, capability client and pure receipt validator in a
typed sender service. Only a foreground caller invokes it; it never schedules
background work. One drain at a time per service instance, with IndexedDB lease
arbitrating other tabs. Claim the FIFO head, fetch a **fresh** capability for
its operation before every network send, then send the exact persisted JSON
body and UUID `Idempotency-Key` to the create route. Re-check owner and token
after each asynchronous boundary and before applying a receipt. A stale
session, 401 or logout blocks the owner's queue and leaves the key/body for
same-owner recovery. A missing/disabled capability must not send and should
settle to retry after at least its cooldown. A valid receipt alone may mark
applied. Missing/mismatched receipt, network error, 408/429/5xx keep the same
key with bounded backoff. 409 is conflict, 400/403/404/422 is rejected. A
server 503 never triggers a keyless fallback. If a lease expires while a
response is in flight, a stale sender's settle must fail CAS and leave the
newer's state intact.

Tests should use injected fetch/session/capability/store and a fake server that
commits then drops its first response, proving one ledger mutation after retry.
They must also cover capability 404/disabled (zero POST), owner switch during
fetch/body, 401 hold, 409 conflict, 503 retry, invalid receipt and two concurrent
drain calls. This is still a service slice; the browser form and status UI need
separate end-to-end proof before announcing offline Save.

Sender checkpoint: DeepSeek implemented the service and 12 tests; coordinator
review added two RED/GREEN storage-failure cases and removed false success
fallbacks. The focused suite passes 14/14. The service is not yet wired to a
form or account lifecycle. Next proof must run a real browser offline→online
flow against a disposable API with owner switching and receipt readback.
The coordinator included the sender suite in `test:web` and re-ran the full
focused list (181/181), design gates, PWA/AI release gate and production build.
The browser outbox storage test remains a separate Mac/Chrome command.

## Next slice: Quick Add read snapshot and form integration

The editor needs wallet and category choices before an offline create can be
queued. Persist only successful authenticated snapshots for the current owner
and normalized API origin in IndexedDB. Validate the owner/origin and required
row fields on read; missing or corrupt snapshots fail closed. A cached wallet
balance is never presented as current. On a connected open, paint a prior
snapshot promptly and refresh from the server; on an offline open, identify
the snapshot as saved data and allow only the two keyed create operations.
Edits, deletion, jar configuration changes and AI uploads remain online.

For an ordinary create, include an explicit `travel_event_id` (possibly null)
and `auto_link_travel:false` in the frozen body *before* the first POST. The
owner-scoped Travel snapshot selects the sole active applicable trip when
available; otherwise the editor must make the no-trip choice visible. A
later trip must never change an intent already queued. The same UUID/body
survive uncertain responses and tab restarts. Sender capability checks and
receipt validation remain mandatory before settling applied. The account
lifecycle stops the previous owner's wake listener and holds pending rows on
logout; only the same owner's login may resume them. Expose queued/conflict/
rejected status and a manual retry without claiming a queued item was saved.

Proof requires disposable Chromium offline → online, a simulated commit with
lost response, exact one-ledger-write readback, account switch isolation and
browser restart. Keep public offline copy unchanged until this proof passes.

Read-cache checkpoint: DeepSeek implemented an isolated IndexedDB adapter and
real-Chromium harness. Coordinator review fixed numeric credit wallet fields
and added the Travel wallet/completion fields to the browser API type. The
cache test passes 74/74 checks. It is not connected to Quick Add yet, so it
does not establish offline Save or a public release.

Coordinator checkpoint: DeepSeek added `quickAddOfflineRuntime.ts` to bind the
outbox, fresh capability gate and receipt-validating sender to one owner and
origin. Its disposable Chromium test passes 53/53 checks, including an
ambiguous committed write with one ledger mutation after replay, a mid-POST
owner switch, logout hold/recovery and storage failures. The runtime has no
form or account lifecycle wiring. No queued intent is presented as saved.

Form checkpoint: DeepSeek wired Quick Add to the cache and runtime, with
explicit Travel selection and queued/verified copy. Coordinator review found
a close/reopen duplicate risk; the runtime now reuses the UUID for an exact
nonterminal owner-bound intent. A real Chromium form test covers offline cache
paint, commit-then-lost-response replay, reopen, owner switch and transfer.
Coordinator also blocks an ordinary offline create if the Travel snapshot is
missing and handles secure-random failure without an unhandled rejection.
Page wake/logout lifecycle, persistent queue recovery UI and deployed-host
proof remain release gates.

## Next slice: account-bound foreground wake and queue recovery

The root page binds one runtime to the authenticated owner. On mount and a
same-owner login, resume held intents; on `online`, visible foreground and a
manual button, attempt a drain and refresh ledger data only after verified
receipts. Show waiting/conflict/rejected counts without exposing a frozen body
to another account. Schedule the next foreground retry for the persisted
`nextAttemptAt` while the page is visible; remove listeners/timers on owner
switch, logout or unmount. Logout and account switch hold the old owner's
outbox and purge its read snapshot. A missing network during bootstrap may
paint the stored unexpired owner profile for local cache access, but an HTTP
auth rejection must clear the session. Browser tests must cover restart,
two-owner isolation, logout hold, online wake and manual retry.

Lifecycle checkpoint: DeepSeek implemented owner-bound foreground wake and a
persistent queue-status card. A disposable Chromium/IndexedDB test covers
restart, same-owner resume, owner isolation, logout hold, online wake and
hidden-page suppression (19 browser checks); a service test covers retry
timing and verified-only refresh. Coordinator review connected the open form
to the status card immediately after enqueue and on final state change, and
holds the old queue on bootstrap auth failure. The production build, design
checks and focused browser tests pass. Root-page UAT and disposable deployed
API receipt readback remain release gates; public offline copy stays unchanged.

Root-page checkpoint: GLM-5.3 added a disposable Chromium test that mounts the
real router and page with synthetic owner A/B sessions and a local fetch stub.
It proves the open-sheet queue card, real 30-second retry, one keyed commit,
verified ledger refresh, logout hold/cache purge, different-owner isolation,
same-owner resume and cold offline restart. Coordinator review added an
unreadable-IndexedDB state instead of a silent empty card, and corrected the
restart assertion to require both the card title and pending count. Local
root-page browser proof is complete for this slice; deployed API readback,
transfer/conflict/rejected UI and broader mobile parity remain open.

Real API checkpoint: DeepSeek added a disposable end-to-end test using a fresh
local PostgreSQL database, isolated Redis, the real Go migration/API, the real
Vite proxy and Chromium IndexedDB. An offline create stays queued with zero
ledger rows and unchanged balance. After a fresh no-store capability check,
the queued UUID/body yields one applied receipt and one ledger row; replaying
the same key returns the original row without a second balance change. The
database and child processes are removed in `finally`. This is local real-API
proof, not public-host acceptance. Transfer-pair lifecycle and broader parity
remain open.

Versioned edit/delete checkpoint: the durable runtime now carries
`transaction.update` and `transaction.delete` rows with a frozen target and
`expected_version` through the real Quick Add editor. Capability gating requires
the advertised operation plus `client_ids` and `versioned_writes`; the sender
emits `PATCH`/`DELETE /api/v1/transactions/{id}` with `Mutation-Contract: 2` and
the exact frozen body; update/delete receipts are validated against the target,
frozen fields and next/pre-delete version. `VERSION_CONFLICT` is terminal and
visible, and a second waiting mutation of the same target is blocked, while a queued
edit keeps its UUID/body across close/reopen. Focused suites pass: receipts
18/18, sender 21/21, capabilities 24/24, outbox Chromium 72/72, runtime Chromium
72/72, form Chromium including verified edit/delete, offline edit reopen/reuse,
`target_busy` and conflict. Gaps: no page-level mutation rows after the sheet
closes, no server-copy/new-intent conflict recovery, no offline open from a
cached ledger snapshot, and no disposable real-API edit/delete readback. See
[the slice design](WEB-OFFLINE-TRANSACTION-EDIT-DELETE-20261209-DETAIL_DESIGN.md).
