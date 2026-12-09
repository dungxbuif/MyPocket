---
artifact_type: ticket
id: WEB-OFFLINE-PARITY-20261208-AUDIT
status: in_review
owner: ai
updated: 2026-12-09
source: WEB-MOBILE-PARITY-20261208
plan: docs/superpowers/plans/2026-12-08-mypocket-web-port.md (Task 6)
read_only_audit: true
trace:
  upstream_tickets: [WEB-MOBILE-PARITY-20261208, WEB-MOBILE-PARITY-20261208-MATRIX]
  detail_design: WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md
  native_designs: [LOCAL-FIRST-20261103, LOCAL-FIRST-WRITES-20261127]
  server_contract: docs/guides/offline-sync-api.md
  validation_matrix: docs/work/VALIDATION_MATRIX.md
  backlog: docs/work/BACKLOG.md
---

# Offline parity audit — native iOS vs root web app (Task 6)

Read-only audit requested by Task 6 of the [web port plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md): compare PWA cache, owner-scoped storage, durable financial write outbox, retry receipts, conflict recovery, account switch/logout, offline session detection, service worker and attachment handling against the native offline stack. **This audit creates no code changes.** Status verdicts are evidence-based; nothing here is claimed as parity unless present in code.

Proof statuses: `absent` = no web implementation found; `partial` = some related surface exists but does not satisfy the native behavior; `present` = equivalent behavior exists with evidence. Native-only items are marked `platform-specific` with the required browser-safe stance.

## Baseline evidence (2026-12-08, local worktree, uncommitted agent state)

| Area | Evidence | Finding |
| --- | --- | --- |
| Service worker | `app/public/sw.js` (23 lines) | Network-first, GET-only, same-origin, **skips every `/api/` path**; caches app shell + assets; fallback `caches.match(request)` then `"/"`. No outbox, replay, receipt or queue logic. |
| SW registration / gate | `app/src/main.tsx:8-9`; `app/scripts/pwa-release-gate.test.mjs` | SW registered fire-and-forget; release gate checks manifest/shell text only — installation ≠ offline capability. |
| Read cache | grep `app/src` for IndexedDB/CacheStorage/`caches.` | **No financial read cache.** Only SW asset cache; no owner/server scoping, no encryption-at-rest. |
| Storage scope | `app/src/config/app.ts:18-20` (`mypocket.auth.session.v1`); `app/src/services/auth.ts:39-66`; grep `localStorage/sessionStorage` | Single unscoped session key in `localStorage`; PWA dismiss flag in `sessionStorage`; AI conversation id in `localStorage`. No owner namespacing anywhere. |
| Write outbox | grep `app/src` for outbox/retry queue | **Absent.** All services call `apiRequest` directly; failures surface as `ApiError("NETWORK")` with no persistence. |
| Write safety headers | `app/src/services/transactions.ts`, `obligations.ts`, `credit.ts`; grep `Mutation-Contract` | `Idempotency-Key` supported on create transaction (optional param, QuickAddSheet does not pass one), obligations create/link, credit entry/payment; `expected_version` only on obligations update/archive. `Mutation-Contract: 2` header **never sent** by web. No `meta.mutation` receipt parsing anywhere. |
| Capabilities | grep `app/src` for `sync/capabilities` | **Absent** (only AI/assistant capability routes are called). Web never checks `GET /api/v1/sync/capabilities`. |
| Offline session/drain triggers | grep `navigator.onLine/online/visibilitychange` in `app/src` | **Absent** (one unrelated `visibilitychange` in `ApiKeysPanel`). No drain trigger, no online/offline banner. |
| Account switch/logout | `app/src/services/auth.ts:64-66` (`clearSession`); settingsExport/notifications/obligations generation guards | Logout clears session; panels guard stale loads. Nothing locks, holds or blocks queued writes — moot today because no queue exists. |
| Attachments | `app/src/services/ai.ts` (FormData multipart entry, attachment download URL), `feedback.ts` (FormData) | Uploads are in-flight only; no offline queue for attachments. |

## Native authority summary (what web must respect, not copy)

- **Encrypted owner-scoped outbox** (`OutboxStore.swift`, `OutboxModels.swift`, `OutboxDatabase.swift`): per-server-URL-hash + accountID namespaces, AES-GCM sealed payloads (Keychain-held keys), canonical-payload dedup on `Idempotency-Key`, coalescing only while unsent, lease-based single sender with expiry resume, retry backoff via `nextAttemptAt`.
- **States**: `pending, sending, applied, retryWait, conflict, rejected, blockedAuth, cancelled`. Conflict/rejected **hold later intents on the same rows**; `serverVersions` from receipts are the version source for later edits ("never send an older version than the receipt").
- **Sync engine** (`SyncEngine.swift`): capability-gated drain, triggers `foreground/network/manualRetry/sameOwnerLogin`, `SyncDrainResult` `drained/waiting/unsupported/blockedAuth/stopped`, `blockedAuth` has no auto-wake.
- **Read cache** (`MPReadThroughCache.swift`, `FinancialSnapshotCache.swift`): encrypted, owner+server-scoped GET responses with a path allowlist; screens paint from cache first, refresh patches on change.
- **Server contract** (`docs/guides/offline-sync-api.md`): `GET /api/v1/sync/capabilities` must be fetched owner-authenticated **before each drain, fail-closed** (404/disabled/unknown blocks sends); `Idempotency-Key` is 1–128 ASCII bytes, stable per intent, UUID for offline clients; `meta.mutation` receipts `{operation, idempotency_key, status, replayed, resources:[{type,id,version}]}` must be validated (owner + fields match) before marking applied; `Mutation-Contract: 2` makes PATCH/DELETE/transfer/adjustment replay-safe with `expected_version` and client UUID ids (`ID_CONFLICT`); credit entries/payments accept `Idempotency-Key` without the contract header; **the legacy no-key path is unprotected and must not be used for offline retry**; error taxonomy 400 `INVALID_IDEMPOTENCY_KEY`, 409 `IDEMPOTENCY_KEY_REUSED`/`VERSION_CONFLICT`, 503 `mutation_in_progress`/`mutation_unavailable` (never fall back to keyless writes on 503).
- **Mutation contract 2 and credit replay are implemented in backend code but marked "not released"** — web slices must re-verify deployed service version before enabling any replay path (see release gates).

## Native → web gap matrix

| # | Capability | Native behavior (source) | Web state | Status | Required safe browser equivalent |
| --- | --- | --- | --- | --- | --- |
| 1 | App-shell offline boot | App binary + local data always available | `sw.js` caches `/`, manifest, icon; network-first with `"/"` fallback | partial | Keep SW shell cache; add versioned cache invalidation and an explicit "offline shell only" state. Never present cached data as fresh. |
| 2 | Financial read cache | Encrypted owner+server-scoped GET cache with path allowlist; paint-first (`MPReadThroughCache.swift`, `FinancialSnapshotCache.swift`) | None; every screen awaits network | absent | Owner-scoped IndexedDB read-through cache for allowlisted GETs (home/transactions/list routes), scoped by owner id + API base URL; encryption optional but data must be namespaced and purged on logout. No financial data in SW Cache API (shared, unscoped). |
| 3 | Owner-scoped storage | All stores keyed by server hash + accountID; sign-out/switch never exposes another owner's rows | Single `mypocket.auth.session.v1` localStorage key; assistant conversation id unscoped | absent | Namespace every new store with owner id (and server origin); migrate/auth-gate existing keys; purge or re-key on owner switch/logout. |
| 4 | Durable financial write outbox | Encrypted SQLite outbox: enqueue at save time, survive app kill/restart, dedup by key, coalesce while unsent, leases | Absent; writes are fire-and-forget fetches; `NETWORK` error = data lost | absent | IndexedDB outbox with the same state machine (`pending/sending/applied/retryWait/conflict/rejected/blockedAuth/cancelled`), one stable `Idempotency-Key` per intent (UUID), canonical payload for dedup, single-sender guard (page lock/lease), backoff `nextAttemptAt`. Start with transaction create/transfer only where server replay exists. |
| 5 | Retry receipts | `meta.mutation` validated (owner + fields) before applied; replay answers before row lookup; 503 keeps key, never keyless fallback | No receipt parsing; no replay handling | absent | Parse `meta.mutation` on every keyed write; only mark applied when operation/key match and resources validate; on 503/ambiguous keep the queued intent and key; treat `mutation_in_progress` as retry-later. |
| 6 | Version checks / conflict recovery | `serverVersions` receipts feed `expected_version` on later edits; `Mutation-Contract: 2` + `expected_version` for PATCH/DELETE/transfer/adjustment; 409 `VERSION_CONFLICT`/`IDEMPOTENCY_KEY_REUSED` hold later intents on same rows; replacement uses a new key | `expected_version` exists only for obligations; transactions PATCH/DELETE/transfer/adjustment send no version, no contract header, no conflict hold | absent | Wire `Mutation-Contract: 2` + `expected_version` into transaction edit/delete/transfer/adjustment services; on 409/422 hold dependent queued intents, surface server message, restore draft (native rule 4); record receipt versions for subsequent edits. |
| 7 | Idempotency key coverage | Every queued intent has a stable key; QuickAddSheet-equivalent flows mint UUID keys | Optional key param exists on create endpoints but callers mostly omit it (QuickAddSheet passes none); update/delete/transfer/adjustment/credit-delete have no key support | partial | Mint and persist `crypto.randomUUID()` keys per intent at draft time (not per submit); pass through all create endpoints; add key + contract-2 support to mutation endpoints. |
| 8 | Capability gating | `GET /api/v1/sync/capabilities` fetched owner-authenticated before each drain; fail-closed on 404/disabled/unknown; `client_ids`/`versioned_writes`/operation names advertised | Not called at all | absent | Add capability check to the drain loop; block queue sends when capability is absent/disabled (fail-closed), with ≥30s cooldown per native scheduler rule; do not send offline writes when capability is unknown. |
| 9 | Drain triggers / offline session | Triggers: foreground, network restore, manual retry, same-owner login; `blockedAuth` no auto-wake; NWPathMonitor reachability | No online/offline detection, no drain scheduler, no sync status UI | absent | Browser equivalents: `navigator.onLine` + `online`/`offline` events, `visibilitychange` foreground trigger, drain on same-owner login, manual "retry now" affordance; no background job (browsers do not guarantee it — state this in UI). |
| 10 | Account switch / logout isolation | `blockedAuth` state holds items; resumeAuth on same-owner login; logout blocks auth; per-owner namespaces | `clearSession()` clears token only; no queue hold (none exists); no cross-owner data purge | absent | On logout/owner switch: mark queued items `blockedAuth` (never auto-send), clear/purge owner-namespaced caches, block drains until a matching-owner login; prove no cross-owner replay via API key/session (server already binds authenticated owner). |
| 11 | Attachments offline | Native queues transactions with attachments? (outbox payloads are transaction/transfer/change/travel only; attachment upload is a separate online path) | AI entry uploads FormData in-flight; feedback screenshot in-flight; no queue | absent/partial | Smallest safe scope: keep attachments online-only with explicit failure messaging; do not block text-only queued writes on attachment availability. Revisit only with a dedicated design. |
| 12 | Key management at rest | AES-GCM keys in Keychain, device-only, never synced | No at-rest encryption available for web stores; localStorage/IndexedDB are plaintext | platform-specific (partial equivalent) | Browser-safe equivalent: no key material in storage; rely on TLS + owner-scoped purge; document that plaintext-at-rest is weaker than native and never store tokens/keys beyond the existing session; consider `navigator.storage.persist()` to reduce eviction loss. Do not claim Keychain parity. |

## iOS-only behaviors with no browser equivalent (must stay explicitly non-parity)

| Native capability | Source | Web stance |
| --- | --- | --- |
| Keychain-encrypted keys, device-only, no iCloud sync | `OutboxKeyProvider.swift` | No equivalent; plaintext browser stores are weaker. Never claim encrypted-at-rest parity. |
| NWPathMonitor reachability scheduling | `FinancialMutationQueue.swift:346` | `navigator.onLine`/`online` event is advisory only (can lie); drain must still validate via capability + request outcome. |
| Background/foreground lifecycle drain + background task budget | `SyncEngine.swift` triggers | Browsers offer no guaranteed background financial-write job; drain runs only while the page is open/visible. UI must say so. |
| Daily local notification reminders | iOS local notifications | Out of scope (Task 1 row 18 already records this); a web reminder needs a separate server/Web Push design. |
| iOS Shortcut capture / device authority | `APPLE-SHORTCUTS-AI-ENTRY-20261117` | Platform-specific; no web entry point; keep out of parity claims (Task 1 rows 16/12). |
| App-kill persistence guarantee | Encrypted SQLite survives restart | IndexedDB survives browser restart but can be evicted under storage pressure; call `navigator.storage.persist()` and treat eviction as a known risk, not a solved gate. |

## Smallest safe implementation slices (ordered)

Each slice is independently shippable, does not change server contracts, and follows failing-test → implementation → review → browser loop (plan Task 6). None may be marked parity until its named browser acceptance passes.

1. **Slice A — owner-scoped storage foundation.** New storage helper namespaceing keys by owner id + API base URL; migrate/gate `mypocket.auth.session.v1` and assistant conversation key; purge on logout/owner switch. *Tests:* `app/scripts/owner-scope-storage.test.mjs` (namespace isolation, purge on switch, corrupt-value fallback). *Risk:* low; touches auth read/write paths only.
2. **Slice B — idempotency keys on existing create paths.** QuickAddSheet/panels mint UUID keys at draft creation and pass them to create transaction/transfer/credit/obligation services; keys survive retry of the same draft only (no queue yet). *Tests:* extend `transfer-browser.test.mjs`/credit tests for key stability and replay receipt (`meta.mutation.replayed`) handling; assert the same key+body is reused on ambiguous-timeout retry. *Risk:* medium — must not change canonical body; requires deployed service with replay support (release gate below).
3. **Slice C — capabilities + drain skeleton.** `sync/capabilities` client, fail-closed gating, `online`/`visibilitychange`/manual-retry triggers, sync status indicator (pending/sent/failed counts). No durable queue yet — in-memory retry of the current user-initiated action only. *Tests:* `app/scripts/sync-capabilities.test.mjs` (fail-closed on 404/disabled, cooldown), trigger matrix test. *Risk:* low.
4. **Slice D — durable outbox (transactions create + transfer first).** IndexedDB store mirroring native states/leases/coalescing rules, single-sender guard, backoff, receipt validation, `blockedAuth` on logout. *Tests:* state-machine unit tests mirroring `OutboxModels` cases (dedup, coalesce-while-unsent, lease expiry, conflict hold), browser E2E offline→online drain against the loopback fixture API. *Risk:* high — largest slice; must not send when capability unknown; requires Slice B receipts first.
5. **Slice E — Mutation Contract 2 for edits/deletes/transfer/adjustment.** `expected_version` + contract header + client UUID ids; 409 hold-and-restore-draft UI; receipt versions feed later edits. *Tests:* conflict/replay E2E (409 `VERSION_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, `ID_CONFLICT`, 503 keep-key). *Risk:* high; depends on backend release (gate below).
6. **Slice F — owner-scoped read-through cache.** IndexedDB cache for allowlisted GETs, paint-then-patch, purge on logout; optional `navigator.storage.persist()`. *Tests:* cache isolation per owner, stale-while-revalidate correctness, eviction-tolerant fallback to network. *Risk:* medium; keep allowlist small (home, transaction lists) to bound complexity.
7. **Slice G — offline attachment stance + UI honesty.** Explicit "online-only" states for AI-entry uploads and feedback screenshots; offline banner; document non-parity items. *Tests:* contract tests for presence of honest messaging; no functional claim.

## Release gates (must pass before any offline claim)

### Implementation checkpoint (2026-12-08)

Slice A owner-scoped assistant pointer and the **online-only** portion of Slice B
for ordinary transaction/transfer create are implemented in the isolated web
worktree. The open form keeps a stable UUID key and body across an unchanged
retry, and warns when a network error leaves the first write uncertain. Focused
tests cover fake-server commit-then-lost-response replay for both create kinds;
disposable Chromium showed an offline warning followed by one successful
transaction on online retry. At that checkpoint this did not add a persistent outbox, receipt
validation, capability check, account-switch proof or offline financial parity.
The baseline tables above remain the historical read-only findings.

Slice C foundation now adds `syncCapabilities.ts`: fresh owner-authenticated
capability checks, operation/travel-contract gating, a failed-check cooldown,
and owner-bound online/foreground/manual/login wake triggers. The focused
contract suite covers request, response-body and session-change races. It now
feeds the sender, while browser and production release gates remain open.
A separate pure validator now checks keyed create receipts and returned ledger
rows against a frozen intent. The sender uses it, while receipt proof remains
open at browser E2E and production level.
The owner/origin-scoped IndexedDB store now passes a disposable real-Chrome
storage test (60 checks) for durable rows, leases and auth holds. The sender
uses it, but no browser form or lifecycle action enqueues or drains it yet.
The foreground sender now composes capability, store and receipt validation in
local tests. It is not invoked from a form or lifecycle trigger; the browser
offline→online and owner-isolation release gates remain open.

### Versioned edit/delete checkpoint (2026-12-09)

Row 6 (version checks/conflict recovery) is now partially present for the
ordinary transaction flow. The Quick Add editor freezes `transaction.version`
and queues `transaction.update`/`transaction.delete` through the same owner-bound
outbox, requiring the advertised operation plus `client_ids` and
`versioned_writes` before a keyed `PATCH`/`DELETE` with `Mutation-Contract: 2`.
Receipts are validated per operation (update row fields at
`expected_version + 1`; delete id at the pre-delete version); `VERSION_CONFLICT`
is a visible terminal conflict with no auto-retry; a second waiting mutation of
the same target is refused; a queued edit keeps its frozen UUID/body across
close/reopen. Evidence: receipts 18/18, sender 21/21, capabilities 24/24, outbox
Chromium 72/72, runtime Chromium 72/72, form Chromium (verified edit/delete,
missing-version fail-closed, offline edit reopen/reuse, `target_busy`, conflict),
plus `check:design`, `test:design` and `build`.

Still open for row 6 and its release gates: server-copy/new-intent conflict
recovery with a new key, page-level mutation rows after the sheet closes,
offline opening from a cached ledger snapshot, deleting offline-created rows,
travel changes through the ordinary PATCH, and disposable real-API/PostgreSQL
edit+delete readback. Transfers, adjustments, credit and dependent travel
mutations remain separate slices. See
[WEB-OFFLINE-TRANSACTION-EDIT-DELETE-20261209](WEB-OFFLINE-TRANSACTION-EDIT-DELETE-20261209-DETAIL_DESIGN.md).

1. **Backend release verification.** The audit baseline recorded `Mutation-Contract: 2`, keyed creates and credit replay as implemented but not yet released. Before deploying Slice B/D/E web behavior, verify the production API release actually supports the keyed create/transfer and receipt contracts used by the matching app source tag. The local code and disposable fixture alone do not prove the currently deployed API contract; keep the web labeled online-only until the deployment and capability gates pass.
2. **Capability fail-closed proof.** Browser E2E: with capabilities 404/disabled, queued writes never send; with capabilities enabled, drain sends exactly once per intent (replay returns original rows, `replayed:true`).
3. **Owner isolation proof.** Two-owner sequence (owner A queues offline → logout → owner B login → back to A): no A rows visible/sent under B, A items `blockedAuth` until A re-authenticates; server-side cross-owner receipt reads stay 404/403 (native proof analog).
4. **Receipt validation proof.** Ambiguous-timeout retry replays and marks applied only after `meta.mutation` owner/key/resource validation; 503 keeps the key and never falls back to a keyless write.
5. **Conflict proof.** Offline edit of a row changed server-side yields 409 `VERSION_CONFLICT`, holds dependent intents, restores the draft; replacement uses a new key (native rule).
6. **Eviction/kill proof.** Browser restart mid-queue keeps intents (persisted storage); manual eviction scenario is documented as a known risk, not passed silently.
7. **No-parity labeling.** Until 1–6 pass, UI and docs must not claim offline financial parity; `pwa-release-gate.test.mjs` remains a shell/installation gate only.

## Risks and open questions

- **Plaintext-at-rest** (Slice D/F): IndexedDB/localStorage cannot match Keychain; financial intent payloads sit unencrypted on disk. Mitigation: purge-on-logout, short retention, owner scoping, explicit doc statement. Owner decision needed on acceptable risk.
- **Browser eviction** of persisted storage can drop unsent intents; native SQLite does not have this failure mode. Persist request mitigates but does not eliminate.
- **`navigator.onLine` is unreliable**; capability check + request outcome remain the source of truth (native analog: reachability is advisory only).
- **No background drain** on web: a closed tab cannot send. This is a product-parity difference that must be stated in UI, not engineered around.
- **QuickAddSheet currently passes no idempotency key** even for online creates — Slice B fixes this, but any interim ambiguous-timeout duplicate remains possible until it lands.
- **Attachment offline queueing** is deliberately out of scope; native outbox payloads also exclude attachments, so this is not a regression, just a boundary to document.
- **Working tree state:** this audit ran against an uncommitted tree with other agents' in-flight parity work (Tasks 2–5). Re-verify file/line citations before implementing slices; service files may shift.

## Trace

- Plan: [Task 6](../../superpowers/plans/2026-12-08-mypocket-web-port.md) — audit scope and "do not claim parity from service-worker installation alone".
- Upstream matrix: [WEB-MOBILE-PARITY-20261208-MATRIX](WEB-MOBILE-PARITY-20261208-MATRIX.md) (partial rows 9/11/15/16/18 and platform-specific rows feed slices B/E/G).
- Detail design: [WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md).
- Native designs: [LOCAL-FIRST-20261103](LOCAL-FIRST-20261103-DETAIL_DESIGN.md), [LOCAL-FIRST-WRITES-20261127](LOCAL-FIRST-WRITES-20261127-DETAIL_DESIGN.md).
- Server contract: [docs/guides/offline-sync-api.md](../../guides/offline-sync-api.md).
- Native sources cited: `mobile-ios/MyPocketIOS/Core/Offline/{OutboxStore,OutboxModels,OutboxDatabase,OutboxKeyProvider,SyncEngine,MPReadThroughCache,FinancialSnapshotCache,FinancialMutationQueue}.swift`.
- Web sources cited: `app/public/sw.js`, `app/src/main.tsx`, `app/src/config/app.ts`, `app/src/services/{api,auth,transactions,credit,obligations,ai}.ts`, `app/src/atomic/organisms/QuickAddSheet.tsx`, `app/scripts/pwa-release-gate.test.mjs`.
- Reconciliation: no behavior changed; `docs/CONTEXT.md`, backlog and validation matrix intentionally untouched by this read-only audit. Slices A–G become backlog/ticket items when the owner approves the plan.
