---
artifact_type: backlog
id: BACKLOG
status: active
owner: shared
human_fields:
  - priority_override
  - rank
  - blocker_decisions
ai_fields:
  - risk_flags
  - lane_recommendation
  - next_artifact
  - notes
shared_fields:
  - queue_items
  - status
updated: 2026-12-12
---

## Public Swagger closure — 2026-12-14

- **VERIFIED:** `PUBLIC-SWAGGER-EXPOSURE-20261214` — public edge routes and
  application handler are closed; production release and negative probes
  passed. `prod-0.0.16` rolled back due to a legacy docs health assertion;
  corrected ops gate and `prod-0.0.17` completed.
  [Incident](bugs/PUBLIC-SWAGGER-EXPOSURE-20261214.md).
- **VERIFIED:** `prod-0.0.17` app #190 and ops #191 passed; Swagger remains
  404 and health 200. [Release](../releases/REL-0.0.17-20261214.md).
- **VERIFIED:** OpenClaw skill now documents `jars.month.update` arguments and
  owner review; live `tools/list` discovery remains unverified because the
  installed helper offers no list operation.

## OpenClaw MyPocket skill correction — 2026-12-13

- **VERIFIED:** `OPENCLAW-MYPOCKET-FINANCE-SKILL-20261213` — mistaken OpenCode skill reverted; installed OpenClaw `mypocket-finance` skill updated for current MCP tool families. OpenClaw discovery passes and 86/86 referenced tool names match the backend catalog. No MyPocket runtime, API or UI change.

## Web Reports ECharts & Mobile Layout Parity — 2026-12-13

- **DONE (local, verified):** `WEB-REPORTS-ECHARTS-UI-20261213` — upgraded `/reports` and `/` (Overview) visualizations using tree-shaken lazy-loaded Apache ECharts (`echarts/core`), `@number-flow/react`, and `motion` (Bar, Cashflow Waterfall, Area/Bar/Cumulative/Calendar Heatmap, Donut/Treemap with real `/reports/monthly/transactions` drill-down, Money Insider Gauge, `Tiết kiệm & Mục tiêu` tab via `/reports/savings` + drill-down, Overview sparkline & gauge).
- **DONE (local, verified):** Mobile layout alignment — `WalletScopeSelector` anchored at top of `/reports` and `/account/groups`, `AppHeader` restricted to `/` and `/account`, unified `PageBackHeader` on `/reports` and `/account/*` sub-routes, and `AccountPanel` grouped into native mobile sections.
- **DONE (local, verified):** CI/release readiness — `.gitlab-ci.yml` `MYPOCKET_MIGRATION_VERSION` bumped to `"64"`, `settings-export.test.mjs` (17/17) & `api-keys.test.mjs` session fixtures fixed, and all 12 Alpine/Chromium parity suites wired and verified green (306/306 unit + 50/50 browser + 17/17 Go packages + promotion contract).

## Web parity continuation resolved items — 2026-12-12

- **DONE (local, verified):** `WEB-TRAVEL-VISIBLE-PARITY-20261210` real-API browser gate (`npm run test:travel-real-api` 1/1, `de148b7c`).
- **DONE (local, verified):** `WEB-TRANSACTION-DETAILS-20261210` repeat-edit 409 root cause fixed (`offlineOutbox.ts` version clamp + `offlineReceipts.ts`/`transactionLedgerProjection.ts` applied update `serverVersion`), `npm run test:transaction-details-real-api` PASS 1/1 twice (`30ed6755`).
- **RESOLVED (local, verified):** `WEB-ASSISTANT-OMITTED-FIELDS-20261210` — omitted optional fields on `propose_update_transaction` and `propose_update_category` now preserve existing DB values; explicit clears (`note: ""`, `parent_id: ""`, `wallet_ids: []`) render clearly before confirm (`18e6e84e`).
- **DONE (local, verified):** `WEB-TRANSACTION-REMINDER-20261210` complete local stack — backend persistence, worker repository, worker sender with all 5 review gates (`658087b1`), plus versioned SW push parser, `transaction_reminders_v1` capability gate, QuickAdd reminder control, and `cmd/worker/main.go` activation behind `WEB_PUSH_ENABLED` (`181267c6`).
- **DONE (local, verified):** `WEB-PWA-FULL-OFFLINE-BOOTSTRAP-20261210` coherent `mypocket-web-v2` hashed-asset precache + deterministic Chromium full-offline reload gate (`npm run test:pwa-offline-bootstrap` PASS 1/1 twice, `27aa0744`).
- **DONE (local, verified):** Full interactive local UAT across all 6 flows (375 px & 1440 px) against real production `app/dist` + Go API + PostgreSQL 16 schema 64 + Redis, independently verified via read-only SQL (2026-12-12).
- **Remaining open before release:** Real-device OS Web Push delivery test (requires prod/staging VAPID secrets), configured FPT provider test, and authenticated deployed-host UAT after merge/deploy.

## Offline transaction continuation — 2026-12-10

The [per-transaction browser reminder design](tickets/WEB-TRANSACTION-REMINDER-20261210-DETAIL_DESIGN.md)
and proposed [ADR-033](../decisions/ADR-033-transaction-reminder-web-push.md)
map the native local alert to a separate Web Push queue keyed by transaction
and revision. The **backend persistence slice** is implemented locally:
migration `000064` plus atomic transaction-repository job sync with
RED→GREEN and full backend suite proof on a disposable fixture
([validation matrix](VALIDATION_MATRIX.md)). The **worker repository slice**
is also implemented locally: `TransactionReminderDeliveryRepository` claims
due jobs with `FOR UPDATE SKIP LOCKED` inside the 15-minute lateness window,
reclaims expired leases, expires late rows without backfill, materializes
owner-active subscription targets with sent suppression, rechecks the
current transaction owner/instant before send and fences finish/cancel by
exact job ID and lease (real-PostgreSQL RED/GREEN in the matrix). The
worker sender transport wiring, capability/client slice,
service-worker payload and device acceptance remain implementation slices.
DeepSeek review led to a separate repository RED/GREEN correction for expired
leases, the half-open send window and inactive targets. The OpenCode GLM
sender/transport draft is unwired and uncommitted pending Rule 10 design
review after six fix/test cycles and three uncovered send gates; details and
the concrete review decision are in the [design record](tickets/WEB-TRANSACTION-REMINDER-20261210-DETAIL_DESIGN.md).
This work is
independent of the blocked real-API detail repeat-edit gate, except the final
browser editor acceptance must resolve that gate first.

The disposable real API UI gate for **Với**/**Địa điểm** is blocked under
`AGENTS.md` Rule 10 after five test/fix cycles. Create and one edit reached the
real Go/PostgreSQL server, but a second edit to clear details returned a
version conflict. The editor appears able to reopen an applied overlay on a
stale ledger base while retaining its old version. The
[detail design](tickets/WEB-TRANSACTION-DETAILS-20261210-DETAIL_DESIGN.md)
records the evidence and the projection/editor decision required. The test
and npm script are WIP, not an accepted release gate.

The [web transaction detail design](tickets/WEB-TRANSACTION-DETAILS-20261210-DETAIL_DESIGN.md)
now has a local **Với**/**Địa điểm** implementation through form, offline
outbox, receipt and pending ledger projection. Chromium/pure contracts pass
11/11. A native-set `remind_at` is read-only on web; a per-transaction browser
sender, real API UI and authenticated host UAT remain. The daily reminder
Web Push sender is a different one-per-owner/day workflow and cannot establish
this parity.

Current-source parity audit found three user-visible gaps beyond deployed UAT:
native transaction details (`Với`, `Địa điểm`, per-transaction reminder) are
absent from the web form/model; Travel web lacked wallet scope, complete/reopen,
trip ledger and manual link; Assistant web could not confirm persisted budget
proposals. The budget card is now implemented locally under
[its design](tickets/WEB-ASSISTANT-BUDGET-CONFIRMATION-20261210-DETAIL_DESIGN.md).
Chromium 12/12 proves create/update review, first saved-budget response,
applied replay, rejected result and owner/session fencing. Authenticated host
UAT and sibling Assistant proposal cards remain open. Transaction detail fields
and Travel offline support need their own implementation designs; a browser OS
reminder requires a separate delivery decision. The
2026-12-08 matrix's broad `present` labels are not sufficient proof for these
subflows.

The seven native transaction/transfer/category proposal aliases share one
confirmation card and now render review cards on web. The
[generic confirmation design](tickets/WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210-DETAIL_DESIGN.md)
records their canonical action endpoint, required first-dispatch resource
proof, delete 204 proof and owner/session fences. Local real-Chromium
coverage passes 17/17; adjacent Jar 9/9, Budget 12/12, TypeScript, design and
build gates pass. A disposable real-API/browser checkpoint now passes 1/1 for
`create_transaction`; configured FPT-provider generation and authenticated
deployed-host UAT remain open.
The six-sibling disposable test now also passes 1/1 for the current handler
responses, but it reproduced two unreviewed mutation defects in update cards.
Those actions are **not parity-accepted**: a missing date/note on transaction
update changes both values, and a missing scope/parent/icon on category update
changes all three. See [omitted-field bug](bugs/WEB-ASSISTANT-OMITTED-FIELDS-20261210.md)
for the design-review decision. Configured FPT generation and deployed-host
UAT are still open.

Canonical Assistant transaction category correction: the model tool schema,
tool validator, web card and action-replacement validator now require a
category UUID for transaction create/update, matching the transaction handler;
recategorize replacement cannot erase its category. Older malformed cards are
read-only with guidance. Go and Chromium regressions pass locally. The
first disposable real-API/browser acceptance passes for a category-bound
`create_transaction` card. Six sibling flows pass on a scripted provider, with
the update omission defects above still open.

The [Travel visible parity design](tickets/WEB-TRAVEL-VISIBLE-PARITY-20261210-DETAIL_DESIGN.md)
now has a local implementation: wallet/icon editor, three lifecycle groups,
trip ledger, masked totals and complete/reopen. Real Chromium 7/7, pure wire
contract, Go handler, TypeScript, design and build gates pass. Offline Travel writes, real API UI and
authenticated host UAT stay in the parity backlog.

The [manual Travel link design](tickets/WEB-TRAVEL-MANUAL-LINK-20261210-DETAIL_DESIGN.md)
now has a local web implementation: fresh ordinary transaction rows can link
or unlink through a separate versioned action. Chromium 11/11 and a pure
service contract pass with keyed replay and owner/queue gates. Real API UI,
authenticated host UAT and offline Travel writes remain open.

PWA full-network bootstrap is blocked under `AGENTS.md` Rule 10 after five
Chromium gate fix/test cycles. The committed worker caches the root without
all production hashed assets; a new acceptance test and design note are WIP.
An unreviewed `app/public/sw.js` change appeared in the shared worktree after
the checkpoint; it has not passed this gate or been accepted. Human/design
review must choose a
deterministic first-visit/worker-control test probe before resuming this slice.
See [PWA bootstrap design](tickets/WEB-PWA-FULL-OFFLINE-BOOTSTRAP-20261210-DETAIL_DESIGN.md).

Local dependent-edit continuation: a provisional client-ID create opens the
editor. A create whose key could not have reached HTTP rewrites its durable
body atomically; after a send claim, the edit is a waiting child PATCH and
uses the parent receipt version at first claim. The first failed capability
check counts as a lease but proves no POST, so the draft remains editable or
cancellable. Applied projected rows without a fresh server copy stay out of
single and bulk editing. Chromium outbox 213/213, runtime 94/94, and focused
form 1/1 and disposable real-API root/browser proof 1/1 pass for the unsent
rewrite, including one edited create POST and correct ledger/balance. Still
open: full-network bootstrap, deployed-host UAT, and broad native UI/function
parity. A disposable real-API browser acceptance now passes 1/1 for an actual
committed create whose browser response is dropped, followed by a held child
PATCH, ordered create replay, receipt version, and final ledger/balance readback.

The next local dependency slice now lets the owner cancel an ordinary create
from the queue only while it is provably never sent (atomic outbox guard,
confirmation, retained audit row). Real Chromium IndexedDB 105/105, queue UI
6/6 and root lifecycle 1/1 pass. Client-generated row IDs and provisional
read-only create rows now pass local browser and real-API proof. Still open:
dependent edits after an attempted create, full-network document load, deployed
host UAT and the remaining native parity work. See the
[dependency design](tickets/WEB-OFFLINE-CREATED-ROW-DEPENDENCIES-20261210-DETAIL_DESIGN.md).

Local web slice: owner-bound per-intent queue UI, exact-version pending
edit/delete projection over the cached ledger, and confirmed discard of only
terminal conflicts/rejections are implemented. Still open: dependent writes
against offline-created rows, broader native UI/function parity, full-network
PWA document load, and authenticated deployed-host/device UAT. Do not label
the broader mobile parity goal complete from this slice.

## Root web restoration — active, 2026-12-09

Protected `prod-0.0.12` passed app pipeline #175 and ops pipeline #176 on
main commit `2a7f0a78`; the receipt pins immutable API/worker/web digests and
ops passed deployment plus production verification. Public canonical root,
Reports deep link, assets and health returned 200. Reports month navigation is
shipped; see [release note](../releases/REL-0.0.12-20261209.md). Authenticated
deployed-host Reports UAT and remaining parity rows are next. Browser reminder
client Draft MR !17 remains outside main.

Web Quick Add edit/delete is implemented locally on the same durable owner-bound
outbox as creates. The editor freezes `transaction.version`; the queued row keeps
the target plus `expected_version`; capabilities must advertise
`transaction.update`/`transaction.delete` with `client_ids` and
`versioned_writes`; and the sender emits exactly one keyed `PATCH`/`DELETE` with
`Mutation-Contract: 2` and the frozen body. Receipts are validated against the
target, frozen fields and next/pre-delete version before any success is reported;
`VERSION_CONFLICT` stays visible with no auto-retry, a second waiting change to
the same row is refused. Transaction and wallet-detail editors refresh the root
queue counts on enqueue/settlement, and a queued edit keeps its UUID/body across close and
reopen. Local proof: receipts 18/18, sender 21/21, capabilities 24/24,
real-Chromium outbox 72/72, runtime 72/72 and form (verified edit/delete,
no-version fail-closed, offline edit reopen/reuse, target-busy, conflict);
`check:design`, `test:design`, `typecheck`, `build` and `git diff --check` pass.
The next local slice caches the full owner-bound ledger and opens ordinary rows
after an API-offline document reload; Chromium read-cache 121/121 and root-page
1/1 prove timestamp, editor, bulk-delete guard, logout purge and B isolation.
The subsequent local slice adds page-level mutation rows after the sheet
closes and explicit reload/discard recovery for terminal failures. Open:
deleting offline-created rows and a full-network-offline PWA reload.
Disposable real-API/PostgreSQL edit+delete readback passes 1/1 locally,
including version, balance, replay, conflict and owner isolation. The production slice is
committed locally as `1e3ed9d4`, and deployed-host UAT remains open. See
[edit/delete design](tickets/WEB-OFFLINE-TRANSACTION-EDIT-DELETE-20261209-DETAIL_DESIGN.md).

Web daily reminder client is implemented and in review: capability-gated
Settings switch, permission-on-click, register-before-enable, account-local
time save, disable/revoke-all with local unsubscribe, bounded explicit logout
revocation and owner-switch privacy fencing, and generic `/sw.js` push/click. The previously flaky
service-worker CDP Push case is stable; source/worker 11/11 and real Chromium
10/10 pass. Remaining gates are production Push/VAPID provisioning, real-device
OS delivery and deployed UAT, tracked in
[WEB-DAILY-REMINDER-CLIENT-20261208](tickets/WEB-DAILY-REMINDER-CLIENT-20261208.md).
Independent parity/UAT rows remain actionable.

Protected `prod-0.0.8` passed app pipeline #167 and ops pipeline #168. Web,
API and worker were 1/1 on VM100; the Pi5 edge route served the canonical
`money.dungxbuif.com` host with the promoted web (1/1). Root, deep links, assets, API health
and OpenAPI returned 200, and public
unauthenticated mobile/desktop rendering passed. The protected browser gate
passed 125/125 on retry after one Portfolio settlement flake. Authenticated
deployed-host UAT and incomplete parity-matrix rows remain open.

Native shell navigation now matches the native source: the web bottom nav is
overview/transactions/budgets/account plus the centered Add, and the Account
`Trợ lý tài chính` row opens an immersive `/assistant` with hidden shell header,
nav, Feedback bubble and install prompt plus a shared Back header to Account.
A real-root Chromium acceptance passes 3/3 at 375 px/1440 px (including direct
deep link refresh and advisor error), focused contracts pass 3/3, and both are
wired into the protected web CI jobs. Deployed-host UAT remains open.

The Assistant `jar_assignment_confirmation` card is now implemented on web with
real-root Chromium proof (`npm run test:ai-advisor-jar-assignment`, 9/9) at
375 px and 1440 px. A persisted proposal renders its rows/reasons/rejected copy,
loads the month's jars, masks amounts, stays inert until explicit Apply, sends
edits through one replace followed by a confirm of only the returned action id,
blocks duplicate clicks, keeps the proposal after failure, decodes persisted
per-row results from the receipt, and binds the whole flow to a captured
owner/token session so an owner switch or same-owner re-login mid-replace cannot
continue the old action. A lost replace response is not presented as safely
retryable; the card sends the owner to history reload. A confirm 200 is success
only when its status is `applied`; a 200 `rejected` is terminal and never paints
`Đã gán`. RED first rendered the unsupported fallback, and the session/rejected
regressions also turn RED without their guards. `test:ai-advisor`,
`check:design`, `test:design`, `typecheck` and `build` pass; authenticated
deployed-host UAT remains open. See
[WEB-ASSISTANT-JAR-ASSIGNMENT-20261209](tickets/WEB-ASSISTANT-JAR-ASSIGNMENT-20261209-DETAIL_DESIGN.md).

The same card now has a disposable real-API acceptance without stubbed HTTP:
`cd app && npm run test:assistant-jar-real-api` passes 1/1 twice (about 4.5 s
each) against a unique PostgreSQL database, isolated loopback Redis, the real
Go API and the real root router in Chromium. Owner A is seeded only through
supported APIs; the synchronous advisor message with `jar_context.month=2026-12`
makes the deterministic server fallback persist a two-row
`jar_assignment_confirmation`. At 375 px the browser changes row 1 to a second
December jar, removes row 2 and Apply sends exactly one real
`PATCH .../replace` then one real `POST .../confirm` under owner A's Bearer.
API and read-only SQL confirm row 1 moved to jar 2 at version 2, row 2 stayed
unassigned at version 1, the original card is `superseded` and the replacement
is `applied` with its per-row receipt; replaying confirm changes no
row/version/action state. Deep-link reloads at 375 px and 1440 px paint the
applied card with no overflow or fatal console error, and a fresh owner-B
document paints no A data, gets real 404s for A's conversation/action and
mutates nothing. A loopback stub that always answers 503 lets the provider
availability gate pass so the REAL fallback path runs; it is not an external AI
provider, and a completely unconfigured process fails closed with 503 before the
fallback. `test:ai-advisor-jar-assignment` (9/9), `check:design`, `test:design`
and `build` pass; no product source changed. See
[WEB-ASSISTANT-JAR-REAL-API-20261209](tickets/WEB-ASSISTANT-JAR-REAL-API-20261209-DETAIL_DESIGN.md).

The web Hũ → Trợ lý handoff is now implemented. Each active month jar card shows
**Phân loại bằng Trợ lý**, which opens exactly
`/assistant?month=YYYY-MM&jar_id=<stable id>` after storing an owner/session
binding. Assistant paints a dismissible **Ngữ cảnh Hũ** indicator and an editable
prefilled prompt, never auto-sends, and sends `jar_context: {month, jar_id}`
exactly once in the async request; normal messages omit it. Hidden
`jar_context`/`report_context` parts are never painted. Success clears the search
params so reload does not resend; a pre-submit reload restores the bound handoff
without sending. Inactive/unknown/foreign jars clear with a recoverable message;
malformed/unbound direct URLs are ignored; privacy masking uses generic copy. An
owner switch or same-owner re-login before or during submit cannot send or paint
the old context under the new token. `npm run test:jar-assistant-handoff` (13/13)
is the real-root Chromium proof, and the downstream `test:assistant-jar-real-api`
(1/1) and `test:jars-real-api` (1/1) still pass. No backend API/schema change;
the change is local and authenticated deployed-host UAT remains open. See
[WEB-JAR-ASSISTANT-HANDOFF-20261209](tickets/WEB-JAR-ASSISTANT-HANDOFF-20261209-DETAIL_DESIGN.md).

Overview shortcuts now have real-root Chromium proof
(`npm run test:overview-shortcuts`, 3/3) at 375 px and 1440 px: the visible
`Quản lý`, `Xem chi tiết` and `Hũ tháng` buttons click through to the exact
`/account/wallets`, `/months/2026-12` and `/jars?month=2026-12` route/search,
paint destination-specific panels, and survive a full document reload with
authenticated content. A pinned instant at the UTC/account-timezone month
boundary proves the account-local month; a UTC negative run failed red. No
product code changed; authenticated deployed-host shortcut UAT remains open.

Manual transaction–jar assignment now has a disposable real-API acceptance
(`npm run test:transaction-jar-real-api`, 1/1) at 375 px/1440 px. The real Quick
Add expense editor saves one keyed create with the December `jar_id` (API/SQL
confirm one linked row and jar monthly `spent` +45,000), reload/reopen keeps the
link, and clearing it sends exactly one `PATCH` with `jar_id:null` and no
second create while API/SQL confirm the link/spend are cleared. Income and the
system transfer-out category hide/clear the jar, an invalid draft stays
recoverable with no write, direct API ineligible-jar writes return real 400s
without persistence, and a fresh-document owner B sees none of A's values with
a real 404 cross-owner PATCH. `test:transaction-jars`, `check:design`,
`test:design` and `build` pass; no product source changed. Authenticated
deployed-host transaction UAT remains open.

[Plan](../superpowers/plans/2026-12-08-mypocket-web-port.md) ·
[Reports month ticket](tickets/WEB-REPORTS-MONTH-PICKER-20261208-DETAIL_DESIGN.md) ·
[mobile matrix](tickets/WEB-MOBILE-PARITY-20261208-MATRIX.md) ·
[offline audit](tickets/WEB-OFFLINE-PARITY-20261208-AUDIT.md).
Implemented locally: obligations, credit ledger, notifications, bank import
management, API-key lifecycle, Settings CSV, Months account entry, timezone
auth fix, owner-scoped assistant pointer, transaction search and the web image
promotion/ops route contracts. Open: full action-by-action fixture/deployed-host
UAT, public-host offline receipt readback and remaining parity gaps. The
protected release and public route cutover are complete.
Budgets now passes a disposable real-API/Vite/Chromium acceptance (1/1) at
375 px and 1440 px: form create/edit/reload on `/budgets` and
`/account/budgets`, exact one-PATCH edits with API/read-only-SQL readback, real
API-computed spent from a supported transaction, a second wallet-scoped budget
at 1440 px, owner-B empty-list/404 isolation with Bearer separation, and no
overflow or fatal console error. It is a local gate because it needs local
PostgreSQL/Redis/Go/Chrome; authenticated deployed-host UAT remains open.

Jars now passes a disposable real-API/Vite/Chromium acceptance
(`npm run test:jars-real-api`, 1/1) at 375 px and 1440 px: form create of a fixed
jar with exactly one POST, one monthly PUT edit to 150,000 VND for `2026-12`,
reload with API/SQL readback, then a real month-selector change to `2027-01`
where the server copies December's 150,000 VND configuration under the same
stable jar ID. Editing only January to 25% uses exactly one PUT for `2027-01`
and API/read-only-SQL/reopened-sheet proof leaves December's fixed 150,000 VND
snapshot intact. Both deep links reload; the run has one jar POST, two monthly
PUTs and no DELETE; both 1440 px month views and the enabled `Sửa tháng này`
action are reachable without horizontal overflow. Owner B is a fresh browser
document, not a same-instance handoff: B sees no A jar/stable ID and B's report
plus cross-owner month PUTs return real 404s without changing A. It is a local
gate because it needs local PostgreSQL/Redis/Go/Chrome. After the monthly
assertions the same run seeds a 30,000 VND December linked expense, a 200,000
VND January income and a 50,000 VND January linked expense only through
supported APIs; read-only SQL and the real `Chọn hũ xem cộng dồn` report to
`2027-01` agree on 80,000 VND cumulative spend, 200,000 VND allocation
(December fixed 150,000 + January 25% of 200,000) and the December/January
breakdown, and switching to `2026-12` stops the card at 30,000 VND with no
January amounts. Remove-from-month, AI assignment, same-instance handoff
and authenticated deployed-host `/jars` UAT remain open.

Notifications now passes disposable real-API/Chromium acceptance at 375 px:
two-owner list and mark-read isolation, persisted read state, account-timezone
dates and real 404 rollback. Goal preference delivery and deployed-host UAT
remain open.

Account API keys now pass a disposable real-API/Chromium
acceptance at 375 px/desktop: one create POST, a masked one-time secret absent
from the DOM until reveal, exact reveal/copy, SQL digest readback, secret-free
metadata, leave/return erasure, explicit revoke with persisted `revoked_at` and
real 401, API-created expiry label plus backdated 401, owner-B no-read/
no-revoke with Bearer isolation, deep-link refresh and no storage secret. A
committed create whose browser response was dropped is not retried. UI expiry
creation is not claimed; authenticated deployed-host UAT remains open.

Settings CSV export now passes a disposable real-API/Chromium acceptance (1/1,
twice) at 375 px/1440 px with two owners. Owner A's 122 supported-API rows
download through the real `/account/settings` route with a UTF-8 BOM, exact
eight-column header, descending order, account-timezone boundary dates,
comma/quote/newline/formula escaping, resolved names and S1 with/location
values. Two clicks re-fetch all sources under the stored Bearer; a deep-link
refresh and both widths pass without overflow; and an owner switch while A's
ledger GET is held aborts A's export with no A file/status before B exports its
own rows under B's Bearer. Storage, console and URLs stay free of CSV contents
and credentials. Deployed-host UAT and production Push/VAPID provisioning remain
open.

The Web daily reminder backend is implemented locally: migrations 000062 and
000063, owner preference, owner-scoped Push subscriptions, provider/DNS
validation, capability-gated enable, revoke semantics and pure due tests. The
durable owner/local-date delivery queue uses `FOR UPDATE SKIP LOCKED`, an
explicit lease, per-browser target rows, bounded same-local-day retries and
404/410 revocation; a prior day is expired, never backfilled. The official
webpush-go sender validates the VAPID pair, re-validates and pins a public
endpoint at send time, refuses redirects and never logs endpoint/key material.
`WEB_PUSH_ENABLED` defaults to false; `delivery_available` is fail-closed on
valid configuration plus a fresh sender-worker heartbeat, and enabling also
requires an active subscription. Owner preference enable/disable,
registration/transfer and revoke share a PostgreSQL owner advisory lock. The
browser client is now implemented and in review: capability-gated Settings
switch, permission-on-click, register-before-enable, account-local time save,
disable/revoke-all with local unsubscribe, logout/owner-switch fencing and a
generic `/sw.js` push/click handler. Production VAPID secrets, real
browser/device OS push delivery and deployed UAT remain open release gates, so
the backend sender stays disabled by default and the UI promises no exact
arrival.

Transaction search now passes real-root Chromium owner-handoff acceptance at
375 px (4/4 twice). Owner A filters by keyword/type/category/wallet on
`/transactions?search=1`; with A's transaction GET held, real logout plus B
password login shows a loading first B search frame with empty criteria and no
A row/note/wallet/category/amount/count/query. Late A cannot repaint B, every
post-switch request uses B's Bearer, B search and a full deep-link reload work,
and logout clears results so the logged-out deep link shows only auth. No
product code changed; deployed-host UAT remains open.

The web wallet detail action and `/account/wallets/$walletId`
route are now implemented locally with 13/13 fixture navigation/Chromium
checks for basic, goal and credit wallets, edit refresh, owner isolation, deep
link and responsive layout. Disposable real-API/Chromium acceptance now passes
1/1 for API-created basic/goal/credit wallets, distinct list actions,
transaction edit and SQL readback, deep links, owner isolation, real 401 and
375 px/desktop layout. A second disposable lifecycle acceptance passes 1/1
twice starting from zero wallets: all three types are created through the real
create sheet, an invalid goal draft cannot POST, a goal previously excluded
from the total is included with one PATCH, a real 409 delete conflict keeps
the non-empty wallet and ledger row, and list/detail/scoped-ledger reloads plus
owner-B no-read isolation pass at 375 px/desktop. Deployed-host UAT remains open.
The same wallet-detail real-API run now starts at `/`, clicks the visible
Overview `Quản lý`, asserts `/account/wallets` and the owner wallet list, then
continues the existing main-row `/transactions?wallet_id=<basic id>` scoped
ledger assertions; 1/1 in 7.5 s with design/build gates green and no product
code change. Authenticated deployed-host wallet/transaction navigation UAT
remains open.
Wallet-list owner handoff is now fenced: Chromium passed 9/9 for first-frame
privacy, late A reads/delete, B 401 and responsive layout after catching real
pre-fix failures. Deployed-host checks remain open.
Bank Imports now passes a disposable real-API/Chromium acceptance run at 375 px:
shortcut-seeded review, lost committed response and identical-key retry with
one SQL ledger row, reject with none, mapping mask/delete and two-owner scope.
Desktop route layout passes at 1440 px; deployed-host Bank Imports UAT remains open.
The local arm64 web image serves root, deep links and assets with a disposable
`mypocket-api` network alias. The three high dependency advisories were cleared
by a clean lockfile update; `test:web` now gates release on a clean high-severity
audit. A new `test:web:browser` job gates web image build on fifteen Chromium
suites (104/104 on root Linux); the original four passed 23/23 in root-Linux
Docker and macOS, Portfolio correction and metadata edit/delete passed 8/8 each,
and unit/source
passed 6/6 in each; catalog-first create passed 11/11. The protected GitLab
tag pipeline and production image smoke passed with `prod-0.0.8`.
Portfolio trade corrections pass 8/8 local Chromium UI checks and 1/1
disposable real Go API/PostgreSQL/Redis/Chromium acceptance for replace/void,
receipt replay and zero wallet ledger side effects. Remaining Portfolio work
includes real-API metadata and unit/source acceptance, plus
public-host UAT. Local settlement service/browser checks pass 7/7 and 13/13,
including optional wallet/categories, fee and report flags, frozen keyed retry,
held-POST form lock and owner isolation at 375 px on macOS and root Linux.
Disposable Go API/PostgreSQL/Redis/Chromium acceptance passes 1/1 for a settled
buy after a lost response, exact-key receipt replay, sell and portfolio-only
trade with no wallet ledger rows.
Months owner/month binding and first-frame privacy pass 10/10 Chromium
checks on macOS and root Linux at 375 px, including deferred reads and late
save/delete completions. Disposable real Go API/PostgreSQL/Redis/Vite/Chromium
acceptance passes 1/1 after a RED date-disclosure failure: API-derived
December totals/categories/jar, the inclusive `01/12/2026 – 31/12/2026`
account-timezone range, one note PUT/DELETE with API/SQL/reload readback,
dirty month-change cancel/confirm, fresh-document owner-B isolation and
375 px/1440 px layout. Authenticated deployed-host Months UAT remains open.
Reports owner/month/wallet isolation passes 15/15 Chromium checks on macOS,
including the first transition render, late A report/Insider/wallet responses,
B wallet scope and error state at 375 px, desktop and 1440 px widths. Month
navigation now matches native: accessible previous/next controls, account-local
future limit, `/reports?month=YYYY-MM` reload/deep link/Back, exact
month/owner/wallet requests, abandoned-month suppression and malformed/future
resolution. Deployed-host Reports UAT remains open.
Reports real-API acceptance now passes (`npm run test:reports-real-api`, 1/1)
against a disposable Go API/PostgreSQL/Redis/Vite/Chromium stack at 375 px and
1440 px. With the browser clock at the `Asia/Ho_Chi_Minh` month boundary and
UTC browser timezone, `/reports` requested account-local `2026-12` (not UTC
`2026-11`) with A's Bearer and no wallet filter. API-derived income/expense/net,
two category groups, Insider average/days, bar chart and both daily trend
polylines matched, with API/read-only-SQL agreement and the pre-boundary plus
`included_in_reports=false` rows excluded. The visible shared picker listed two
owner-A wallets; selecting the primary wallet scoped both APIs and repainted
only that wallet's totals/category/Insider rows. A deep-link reload restored
the aggregate with no stale filter; 1440 px passed without overflow. A fresh
owner-B document painted only B's real values, B's cross-owner monthly report
was a real 404, and B's A-wallet Insider returned no rows. Authenticated
deployed-host Reports UAT remains open.
Credit owner-switch Chromium checks pass 5/5 at 375 px and desktop. A late
owner-A delete previously reloaded A's statement with B's token; the wallet
panel now discards save/delete completions after unmount. Disposable real Go
API/PostgreSQL/Redis/Chromium acceptance passes 1/1 for entry/refund/payment
and delete, exact-key receipt replay, a real 409 draft, paired-leg SQL readback
and no ordinary transaction write. A companion disposable acceptance passes
1/1 for both an entry and a paired payment lost-response retry: each real HTTP
201 commits, CDP drops only the browser response, and the unchanged UI retries
with the identical frozen key/body and replay receipt, leaving one entry
row/receipt and one payment receipt with two legs, true API/SQL balances, no
ordinary transaction write, and no owner-B reads or owner-A paint after a
browser handoff. Deployed-host Credit UAT remains open.
Sổ nợ now binds the two-request direct repayment to one owner token and hides
A's data on the first B render. Chromium owner-switch checks pass 4/4 at 375 px
on macOS and root Linux, including late repayment/archive completion without
B reload. A transaction created before A's token is revoked can remain
unlinked; returning as A and linking that existing transaction is the recovery.
Disposable real Go API/PostgreSQL/Redis/Chromium Sổ nợ acceptance passes
1/1 for create/edit, real version 409, direct repayment, unlink/relink,
client-side link failure with link-only retry, archive and deep-link refresh.
A companion acceptance passes 1/1 for a real server-side HTTP 400 link
rejection after the wallet transaction commits (a concurrent repayment
consumed the remaining principal): the UI keeps the committed transaction id
and `Gắn lại` links the same row once with no second wallet write. It also
proves a committed HTTP 201 wallet create whose browser response is dropped
at the CDP Response stage is retried with the identical frozen key/body and
replay receipt, leaving one ledger row and one receipt, then links once.
Owner-B no-read and cross-owner link rejection are included. Deployed-host
UAT remains open.
Metadata
service/browser tests pass 6/6 and 8/8, including UTF-8 byte limits, 375 px
and root Linux Docker.
Unit/source service/browser tests pass 7/7 and 6/6 with version-chained writes,
partial-failure readback and owner isolation.
Catalog-first asset creation passes 5/5 service and 11/11 Chromium checks for
required unit, stable keyed retry, duplicate-click lock and owner isolation.
Disposable real Go API/PostgreSQL/Redis/Chromium creation acceptance passes
1/1 for catalog unit selection, exact-key receipt replay, one owner asset and
duplicate 409 preserving the draft; public-host UAT remains open.
Recurring owner isolation, native interval parsing, same-item draft retention
and run-due pending reset pass real Chromium tests. A disposable real API and
Chromium run proves edit/pause/resume/run-due exactly once and delete preserving
the generated ledger row. Deployed-host recurring UAT remains in the queue.
The web source was merged to `homelab/mypocket/main`. The ops manifest and
route/deploy contract are on `homelab-ops/main`; the web service is 1/1 and
the edge route is published.
Insider and Portfolio 401 defects found in fixture UAT are fixed locally.
Portfolio owner isolation now passes real Chromium A/B, logout, 401 and empty
state checks (7/7). Per-asset trade history and post-create readback now pass
real Chromium checks (5/5), including owner switch, timezone and write-lock
race. Trade correction and deployed-host checks remain open.
The web correction preview/commit adapter and reviewed replace/void editor are
implemented. Chromium correction acceptance passes 8/8; disposable real API
proof and deployed-host UAT remain open.
Offline runtime Slice C foundation is local: the strict capability gate and
owner-bound wake controller pass focused contract tests. A pure create receipt
validator passes its focused suite. The
owner/origin-scoped IndexedDB outbox primitive passes real-Chrome storage
checks. The foreground sender now composes the three primitives and passes
focused fake-server tests. Owner-scoped read cache and Quick Add offline
coordinator now feed the form; disposable Chromium verifies queued status,
lost-response replay, and same-intent UUID reuse after reopening. The
owner-bound foreground lifecycle, queue status card and two-owner restart
proof now pass locally. The real root page passes local Chromium UAT and a
disposable Go API/PostgreSQL readback proves one keyed ledger write. Ordinary
transaction edit/delete now rides the same outbox under Mutation-Contract 2 with
a frozen `expected_version`. Next: public-host API verification. The
[runtime design](tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md) records
the ordered implementation.
Online transaction/transfer create drafts now send stable idempotency keys and
retain them across same-form retries; the disposable browser proved an offline
error, in-form retry and one resulting transaction. Durable queue and receipt
primitives are local; form wiring and deployed cross-owner retry proof remain
open.
Qwen4 owner-switch audit found a shared API refresh-token race. GLM fixed it
locally with six deferred-response cases (switch/logout/token rotation and
same-owner concurrency); [bug proof](bugs/WEB-AUTH-REFRESH-OWNER-RACE-20261208.md).
Browser owner-switch acceptance and release remain open. Advisor SSE now has a
local same-login refresh/resume path with a 7/7 service test and 2/2 Chromium
cases; session ID migration and Hũ handoff refresh are covered locally. CI,
configured-provider and deployed-host acceptance remain open; see
[SSE detail design](tickets/WEB-ADVISOR-SSE-REFRESH-20261209-DETAIL_DESIGN.md).

## Money Lover parity: server design and MCP M0 — 2026-12-02

S1 server and app fields are implemented locally (`in_review`), not released. Release order: local-first phases 0–1, MCP M0, then S1 (migration 000059).

`PARITY-SERVER-20261202`: [server design](tickets/PARITY-SERVER-20261202-DETAIL_DESIGN.md),
[ADR-031 accepted](../decisions/ADR-031-debt-as-ledger-transaction.md). Decisions D1–D9 settled 2026-12-02 as recommended (owner delegated). S1 (transaction "Với", place label, reminder time) is implemented on the server, not released; app UI and local reminders open. S2–S6 not started.

[MCP design](tickets/PARITY-MCP-20261202-DETAIL_DESIGN.md): M0 approved and implemented in the working tree
(`in_review`), not committed or released. Open: release after local-first phases 0–1; agent evaluation with
synthetic data; MCP replay tests for travel link, budget series, portfolio correction, advisor reset and
notification import; remaining enums and required fields. Proposed server order: S1, S2, S4, S3, S5, S6.
Two backend tests fail with and without M0 (budget series list, advisor async revocation); not investigated.
[Backlog triage](audits/BACKLOG-TRIAGE-20261201.md) · [parity matrix](../design/reference-survey/2026-12-01-money-lover-parity-matrix.md).

## Duplicate credit writes — fixed locally, release open, 2026-11-27

Server and app replay protection implemented and tested. Production read-only
check on 2026-11-27 found no credit wallet or card rows. Open: release (server
first, then app).

## Local-first writes — phases 0–1 implemented locally, release open, 2026-11-27

`LOCAL-FIRST-WRITES-20261127`: durable offline create, edit and delete with
replay receipts and version checks. Phases 0–1 approved and implemented, not
committed or released; phases 2–4 are open. Separate live risk found while designing: credit entry and
payment routes accept no idempotency key.
[Detail design](tickets/LOCAL-FIRST-WRITES-20261127-DETAIL_DESIGN.md)

## GitLab CI/CD preparation — in review, 2026-11-19

## Portfolio correction read-model — done, 2026-11-27

Production committed an immutable trade replacement and advanced the asset
version, but `ListTrades` and `Summary` still read only source trade rows. The
owner requested an immediate fix and production release. No additional
financial mutation or migration is needed.
Local PostgreSQL RED/GREEN, focused race, full 946-test normal/race suites and
vet passed. Protected `prod-0.0.3` app pipeline `#147` promoted the immutable
digest and ops pipeline `#148` deployed and verified VM100. Authenticated
read-only production readback now returns quantity 5, unit price 17,110,000
VND, fee 0 and cost basis 85,550,000 VND; no further financial write occurred.
[Bug](bugs/PORTFOLIO-CORRECTION-READ-MODEL-20261127.md) ·
[Design](../superpowers/specs/2026-11-27-portfolio-correction-read-model-design.md) ·
[Plan](../superpowers/plans/2026-11-27-portfolio-correction-read-model.md)

## Tag-only GitLab delivery — done, 2026-11-19

`prod-0.0.2` deployed the MyPocket API and worker from one protected source
tag. Both services run the verified digest. PostgreSQL reached clean
schema 58, and public health and OpenAPI passed.
[Detail design](tickets/MYPOCKET-CI-20261119-DETAIL_DESIGN.md) ·
[Ops receipt](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/104)

## Bank notification import via Apple Shortcut — implemented locally, device gate open, 2026-11-17

Added owner-scoped notification inbox/mapping tables (`000058`), conservative
review/automatic state transitions, idempotent ledger creation, authenticated
REST/OpenAPI/MCP routes, and an iOS App Intent/Shortcut action with a
deterministic retry identity. A separately revocable ingestion-only device
authority is issued/revoked from the native bank-import screen and stored in
the device Keychain. Apple Pay is out of scope. Device notification
payload/locked execution, physical revoke/account-switch UAT, and production
migration/UAT remain open.

[Detail design](tickets/BANK-NOTIFICATION-IMPORT-20261117-DETAIL_DESIGN.md)

Finance Assistant follow-up delivered 2026-11-17: owner memory/dream writes now
advance a durable projection revision in PostgreSQL, and `PROJECTION.json` plus
an inter-process lock prevents a stale worker snapshot from overwriting newer
`USER.md`/`MEMORY.md`/`DREAMS.md`. This closes the cross-process publication
ordering gap; production release and restore proof remain separate gates.

Web Finance Assistant delivery follow-up 2026-11-17: the panel now queues
questions through the async Advisor route and consumes replay-only SSE events
until a terminal run event, then reloads persisted history. This removes the
synchronous provider wait from the browser; provider latency, reconnect and
production UAT remain open.

External Finance Assistant parity follow-up 2026-11-17: the Python compatibility
facade now emits the same authenticated replay-only SSE framing and cursor
contract as the Go advisor route for terminal async runs, including
`after_seq` and `Last-Event-ID`. Its bounded terminal payload is service-local.
The prior JSON response was silently ignored by the web SSE reader and could
leave a completed run looking active until the client timeout.

Advisor query follow-up 2026-11-17: `get_finance_summary` now carries a bounded
expense category breakdown and source-bound category facts, so questions about
where spending went no longer depend on an unfiltered transaction page.

## Transaction lookup/edit/delete/duplicate — implemented locally, in_review, 2026-11-17

The transaction ledger already had owner-scoped wallet/time/category filtering,
single-row edit/delete, and bounded bulk delete. This slice adds the missing
duplicate affordance as a draft-only transition: ordinary unlinked income or
expense rows open a new Quick Add form prefilled with their safe fields, with no
source ID or copied travel link; the user must explicitly save. Transfer pairs,
adjustments, and credit rows stay on their dedicated flows. Local typecheck,
design checks, transaction logic tests, and ledger UI contract tests pass.

[Detail design](tickets/TICKET-02-03-tra-cuu-sua-xoa.md)

## Portfolio trade ↔ wallet settlement — implemented locally, in_review, 2026-11-17

New portfolio trades can opt into an owner-selected non-credit VND wallet. Buy
principal is an expense, sell principal is income, and a non-zero fee is a
separate expense; categories and report inclusion are chosen independently.
Migration `000057` stores the durable link and idempotent atomic writes. Ordinary
transaction mutation/delete paths are guarded, and replace/void corrections
update or remove linked rows atomically. Existing trades are intentionally not
backfilled. Native editor controls and request encoding are covered locally;
production migration/UAT remain a release gate.

[Detail design](tickets/PORTFOLIO-WALLET-SETTLEMENT-20261117-DETAIL_DESIGN.md)

## Native debt card and Sổ nợ — implemented locally, in_review, 2026-11-17

Restored the legacy three-way transaction-card choice and wired debt mode to
the existing obligation API. Debt creation remains wallet-neutral. Focused
native model/policy tests pass on the iPhone 16 simulator. The native
obligation list, repayment linking, edit and archive flows are implemented
locally. Remaining work is interactive device UAT, the open interest/report
classification rule, and the separate bank-notification device gate.

Follow-up delivered 2026-11-16: Account now exposes a native `Sổ nợ` screen
that lists active obligations and links existing ordinary expense/income rows
as principal repayments with server-side direction/overpayment checks. It does
not create a wallet transaction as a side effect. On 2026-11-17 the screen also
supports editing the existing fields with `expected_version` and explicitly
archiving an obligation while retaining repayment history. Interest split and
repayment creation remain open domain/API work. Portfolio wallet settlement is
tracked separately below and is no longer part of this card's remaining work.

The 2026-11-17 reconciliation also projects linked repayment transaction IDs
from the obligation API; the native selector hides transactions already used by
another obligation instead of waiting for a server rejection.

[Maintenance detail design](tickets/TICKET-06-04-NATIVE-MAINTENANCE-20261117-DETAIL_DESIGN.md)

## Travel event wallet scope — implemented locally, in_review, 2026-11-17

Restored the supplied Travel Mode behavior: multiple active events, each scoped
to all wallets or one owner wallet; native active/ended grouping and wallet
scope selection; migration `000056_travel_wallet_scope`; exactly-one eligible
auto-linking for new ordinary transactions; explicit wallet mismatch rejection.
Existing links are preserved when events are toggled or edited. Factual travel
contexts now flow into month/report/Insider responses and bounded AI facts.
Remaining open work is physical UAT and production release verification.

## Local-first reads and writes — implemented, in_review, 2026-11-03

Phases 1–3 implemented and committed: kept-alive tabs with preload, outbox submit returning once durable,
optimistic edit/delete with `expected_version` and rollback, close-first background writes, encrypted
read-through cache. Evidence: native unit target, runtime UI tests (no blocking loader across 6 switches,
save closes independent of a 3 s write delay, durable outbox). Open: device (not simulator) timing, dark
mode and the wallet/budget/recurring/travel form audit, bulk delete and credit/portfolio writes stay
online-confirmed by decision. [Design](tickets/LOCAL-FIRST-20261103-DETAIL_DESIGN.md).

## Product-wide audit follow-ups — done, 2026-11-03

All five items closed: legacy credit rows now list in statements; the push-token 500 is logged;
`/home` returns real counts; amount (≤ 2^53−1) and date (≥ 2000, ≤ +1 year) limits are enforced;
`/budgets` totals are documented as active-period totals. Evidence in the [validation matrix](VALIDATION_MATRIX.md).

## Hũ hiển thị như ví + AI gán hũ từ ghi chú — implemented, in_review, 2026-11-03

All three phases are implemented and committed: cumulative plan API and wallet-style jar screens, ledger filter/chip/editor hint,
Overview/Month rows, Assistant `propose_assign_jar` with a deterministic suggester (hashtag and agreeing-history rules, server-built
fallback card, clear no-evidence reply) and the iOS `jar_assignment_confirmation` card. Evidence: backend 993+, native 475, runtime UI
tests with screenshots. [Design](tickets/JARS-AS-WALLET-CARDS-20261103-DETAIL_DESIGN.md), [ADR-029](../decisions/ADR-029-jar-cumulative-plan-presentation.md).

Evidence since: leave-one-out on 766 assigned fixture expenses → coverage 99%, high-confidence precision 752/752 (templated data, not
predictive of real ambiguous notes); live confirm on a UUID clone → 2 applied, 1 conflict, replay idempotent, only applied rows changed;
Overview jar rows, jar filter menu, jar detail Assistant button and transaction-detail jar row viewed in screenshots.

Open (needs real data or a device, cannot be closed from this environment):
- Suggestion quality: owner decided on 2026-11-04 that the check is done by us ("tự kiểm thử") instead of with real notes. Done on a labelled SYNTHETIC set (`ai_advisor_jar_eval_test.go`): 32 notes, 23 proposals, 0 wrong, 23/23 answerable covered, 9/9 no-evidence rows left to the user. Not measured: the live model's semantic guess for notes with no history (only the 3-row card check), and the owner's real notes. Re-open only if the owner wants a real-notes run.
- Real-device timing: owner declined installing a debug build on the physical iPhone on 2026-11-04 (a Personal Team and a paired iPhone were available). Closed as simulator-only: 6 tab switches without a blocking loader and a save that closes in about 1.9 s with a 3 s write delay. A real-device run stays unmeasured until the owner allows it.
- Assistant raw text bubble (`id/version/amount`): closed 2026-11-04. Cause found and reproduced on the simulator: the hidden `jar_context` part of the user message rendered as a card because the app filtered only `report_context`. Fixed with `AssistantCardType.isHiddenContextPart`; the server-side sanitiser stays as extra hardening.

## UX polish from the independent audit — mostly done, 2026-11-03

Done: FAB over delete, English strings, Overview wallet list affordance, duplicate title, category search copy.
Closed 2026-11-03 (viewed): bubble clearance via shell `contentMargins` (ledger scroll end), AccessibilityXL keeps `bottom-tab-<id>` (menu removed, bar capped at xxxLarge), wallet row money no longer wraps "đ", create-wallet form no longer shows "Xóa ví".
Closed 2026-11-04 (viewed): Months scroll end (earlier crash did not reproduce), AccessibilityXL tab labels and wallet rows, dark Ledger with jar chip. Open: dark mode for screens other than Overview/Ledger/editor/Hũ; wallet overlay/rejection banner (see above); recurring/travel editors captured but not viewed; real-device timing not measurable.

## Re-audit defects from committed report findings — fixed, 2026-11-03

All items recorded by the 2026-11-02/03 audits were fixed with regression tests (see the
validation matrix): carryover double count, all-wallet budget scope in wallet reports, name-only
budget search, legacy credit rows in statements, amount/date limits, `/home` counts, Assistant card
scope, Assistant in-flight banner, forward-compatible provenance, vacuous guard, and the four
pre-existing backend test failures. `/budgets` totals are documented as active-period totals.
Web design check/build and the full backend suite are green. Open: native UI tests and device timing.

## Follow-up: Assistant follow-up transaction card scope — done, 2026-11-03

Server now filters follow-up transaction cards to the finding's category/date/type scope and keeps the
most specific list; live runs show a single in-scope row. See validation matrix.

## Follow-up: full backend/web suite failures — done, 2026-11-03

Backend suite and web `check:design`/`test:design`/`build` are green (see validation matrix).

## Report/Assistant usefulness — done (owner accepted), 2026-11-02

Owner screenshot and live review establish low-value generic AI output plus
budget scope defects. [Audit](tickets/REPORTS-AI-USEFULNESS-20261102-AUDIT.md)
led to the implemented [detail design](tickets/REPORTS-AI-USEFULNESS-20261102-DETAIL_DESIGN.md):
canonical budget calculations, typed findings, exact evidence actions, scoped
follow-up and truthful saved provenance. Three final source reviews and three
weekly-boundary reviews PASS; native 123+5, targeted backend, weekly regression
(0.620 s) and empty-history HTTP regression (0.633 s) pass. Full backend/web
checks remain not green; see [validation](VALIDATION_MATRIX.md).

Live November/October provider results, same-analysis day/week reuse, saved
finding presentation and the single 1,850,000 VND vacuum drilldown are observed.
Fullscreen follow-up preserves the correct context and returns the 350,000 VND
overrun with one relevant budget card. Its optional transaction card is still
too broad: an additional `report_scope=all` search with empty `category_ids`
returned 18 rows including transfers. Track this as an open follow-up/acceptance
gap; prompt/tool-scope redesign is outside this slice. Owner accepted the saved
November findings on 2026-11-02; status `done`. Residual card scope and broader
validation failures moved to the follow-ups above. No full-app UAT, migration,
production change or merge is claimed.

## Rich local product data — in_review, 2026-11-02

[Fixture](tickets/LOCAL-RICH-DATA-20261102.md) prepared and read back across
January–November. Signed simulator app restored authenticated access with the
new data and draft-safety slice. Next: owner manual product review. Counts and
unseeded device-only/business limitations are explicit in the fixture record.

## Ordinary transaction draft safety — in_review, 2026-11-02

[Design](tickets/TRANSACTION-DRAFT-SAFETY-20261102-DETAIL_DESIGN.md) implements
dirty-draft Cancel/AI confirmation, dirty/busy swipe-dismiss prevention, pinned
save errors and pending copy through shared bases. Build-for-testing, project
verification and diff checks pass; the base guard fails on unchanged
`MainTabView.swift:235` (`fullScreenCover`). Two focused UI scenarios compile but
remain NOT EXECUTED by owner preference. Next: manual runtime/device UAT and
separate resolution of the existing base-guard finding; see
[validation](VALIDATION_MATRIX.md#ordinary-transaction-draft-safety--2026-11-02).
This bounded slice does not close wider transaction/product acceptance.
Rich-data seeding proceeds independently.

## Manual production migration pipeline — ready, 2026-11-01

The source now includes a separate protected manual `migrate:production` job
alongside Auto DevOps. It pulls an immutable image from
`registry.dungxbuif.com`, runs the image's migration command on the production
network, verifies the expected version, and serializes access to the production
database. Project variables are configured with the `production` environment
scope; secrets are protected and masked, while the expected migration version
is protected and visible because it is not a secret and GitLab masked variables
require a longer value.

Source contract checks are the only verification performed here. The manual
production job was not started, so no production schema mutation is claimed.

## Reports / Insider visual reporting and saved AI — local candidate, 2026-11-01

[Detail design](tickets/REPORTS-INSIDER-VISUAL-20261101-DETAIL_DESIGN.md) and
[implementation plan](../superpowers/plans/2026-11-01-reports-insider-visual-and-saved-analysis.md)
cover the owner's chart/readability and saved-analysis request. The local candidate
implements aggregate/comparison DTOs, stable report targets, a retained latest
analysis read, fingerprint reuse, worker lease renewal, protected native cache and
shared Swift Charts/Insider/article bases. Rich-data simulator UAT confirms the
October report and category drill-down; backend and simulator builds pass.
Open gates: provider-backed analysis creation/reopen, offline/retention expiry,
physical device and production rollout. Automated tests were skipped by explicit
owner direction, so this is not a release or full verification claim.

Web report source reconciliation delivered 2026-11-17: ReportsPanel now reads
the owner-scoped monthly report snapshot for totals, server-computed category
breakdown and day series, while Money Insider remains a separate deterministic
card. The old combination of advisor overview plus an unfiltered transaction
list is no longer the report source. Wallet selection is now available through
the shared scope selector; arbitrary periods, interactive drill-down and owner
visual UAT remain open.

## Assistant reference UI and action reliability — implemented locally, review gate open, 2026-11-01

The owner-approved [detail design](tickets/ASSISTANT-FIDELITY-AI-20261101-DETAIL_DESIGN.md)
is implemented locally. A real create-jar confirmation reproduced HTTP 500 /
PostgreSQL `42804`: GORM's single-column slice update bypassed the message
`serializer:json` contract. Both action revision and confirmation now use typed,
serializer-aware JSONB updates. Real PostgreSQL regressions pass 2/2 and a live
local provider conversation created the requested jar with HTTP 201. Native cards
now persist terminal action state across reload, hide implementation timezone and
source IDs, format jar month as `MM/YYYY`, and pass 116/116 DesignSystem tests.
Simulator installation and rendered applied-state proof pass; broader Assistant
and PDF/provider integration, owner visual/conversational acceptance and release
remain review gates and are not claimed released.

## Native navigation UX — draft plan, 2026-11-01

Owner correction: Assistant is separate and hides primary navigation and the
feedback bubble; the opposite audit finding is invalid. Preserve base styling.
[Design](tickets/NATIVE-NAVIGATION-UX-20261101-DETAIL_DESIGN.md) and
[plan](../superpowers/plans/2026-11-01-native-navigation-ux.md) cover per-tab stacks,
origin-aware return, contextual detail navigation and shared editors/pickers.
Tab reorganization is proposed, not yet approved/implemented. Next: review this
navigation proposal; independent backend/Assistant-contract audit findings remain.

## Native UI density/chat/icons — released 1.3.0 build 7, 2026-11-01

Owner-requested [design](tickets/NATIVE-CHAT-COMPOSER-20261031-DETAIL_DESIGN.md)
and [implementation plan](../superpowers/plans/2026-10-31-mypocket-ui-density-chat-icons.md):
retain cards/colors and feedback bubble; refine typography, adaptive chat layout,
reading position, first-class Hũ flows, and semantic icon family. Local
implementation is authorized, and the bounded candidate is released as
`1.3.0 (7)`. Production API/worker deployment evidence, simulator installation
and remaining owner/device/provider gates are tracked in the [release note](../releases/REL-1.3.0-20261101.md).
The native integrator has landed the shared typography/density bases, full-screen
Assistant route, additive typed-entry/report/asset contracts, report drilldown
and analysis states, accumulated-asset unit/source UI, and icon catalog fallback.
Fresh verification passes for the backend Go suite, signed native 442-test
unit target, Release artifact preflight, project/base/icon guards and
`git diff --check`. The aggregate UI scheme run was interrupted after a
simulator-runner stall and is not presented as a pass. Owner visual/device
review and provider freshness remain separate gates. The rollout used the
same schema-52 database and did not delete or mutate feedback rows.

## Production feedback refresh — 2026-11-01

Production feedback audit returned 55 records. After the owner's explicit test
request, all 55 are `resolved=true` with `resolved_at`; developer lifecycle
status remains `status=open`. Twenty-one map to existing local artifacts; four
newer rows were triaged separately. Live route parity is 96/96 and migration
state is 52/clean. The four new rows are
`3c84bb23` (needs a bounded wallet-linked behavior contract), `3bd966ea` and
`e74797d6` (wallet UI acceptance), and `f86570e5` (populated transaction-search
acceptance). See
[production feedback reconciliation](audits/PRODUCTION-FEEDBACK-PLAN-RECONCILIATION-20261101.md).

## Deterministic XLSX ingestion — local candidate, 2026-10-27

Tasks 1–3 and the private structured-field portion of Task 4 are implemented
locally: 118/118 supplied bank rows match canonical fingerprints; backend and
focused race suites pass. Remaining gates are live-provider semantic/latency
evaluation, final independent review, contract generation if required, and a
separately approved production rollout. Do not combine XLSX with image/PDF in
one request and do not approve benchmark proposals.

## Completed native UI behavior review — 2026-10-26

`NATIVE-UI-BEHAVIOR-REVIEW-20261026` is verified and done: foreground secret
masking, goal-wallet selection, grouped VND paste, portfolio accessibility
privacy, and shared transaction signs pass focused and full native gates. No
follow-up code item remains; optional physical app-switcher/VoiceOver acceptance
stays within broader native UAT. [Evidence](bugs/NATIVE-UI-BEHAVIOR-REVIEW-20261026.md).

## Deferred balance-based investment account — 2026-10-26

Feedback `fc8cae65` stays in backlog. The owner needs more time to decide the
aggregate-account boundary, overlap with itemized holdings, gold units, and
transfer/reporting semantics. Do not implement schema, API, UI, migration, or
production data changes until the owner explicitly reopens the design step.
Existing portfolio assets, trades, prices, and gold work remain unchanged.
[Draft design](tickets/FEEDBACK-fc8cae65-INVESTMENT-ACCOUNT-DETAIL_DESIGN.md).

## Native transaction basic search — local candidate, 2026-10-26

The approved bounded aggregate/basic-ledger search is implemented locally over
already-loaded confirmed wallet+period rows. Focused tests pass 6/6 and full
signed `MyPocketIOSTests` passes 392/392; Release build and guards pass. Keep
[the work item](tickets/NATIVE-TRANSACTION-BASIC-SEARCH-20261026-DETAIL_DESIGN.md)
`in_review` until populated small-phone/large-text search-state interaction and
owner physical-device acceptance. Do not treat this local candidate as a
deployment, feedback resolution or server-wide/advanced search contract.

## Feedback baca2415 — per-file diagnosis implemented; cleanup deployment gate open

The API now returns privacy-safe `attachment_diagnostics` for each accepted
file (position, basename, stage, status and allow-listed error code), and the
native AI-entry review shows the result beside the corresponding file while
retaining successful evidence. The contract omits OCR text, object keys,
provider URLs and raw upstream errors; it does not auto-retry. Deterministic
mixed-file and native legacy-decoding tests cover the path. The 24-hour
unlinked-object cleanup remains configuration-gated in the deployed worker and
still needs its S3 secret rollout/health probe. The owner's three-PDF benchmark
measured 106.326s model time and 3.691s serial OCR, plus unsafe proposal
candidates; quality/latency remains a separate design. [Work note](bugs/FEEDBACK-baca2415-ai-entry-attachments.md)
stays `in_review` for deployment/device acceptance.

The web batch-entry slice now consumes the same diagnostics and attachment IDs:
approved rows can request an authenticated JSON download URL and open each linked
private receipt, while failed OCR files remain identifiable without exposing OCR
text or storage keys. Local SSR/Chromium contracts pass; live S3/deployed browser
UAT remains the next acceptance gate.

## APNs transport — implementation complete; live device gate open

The backend now has a real ES256 token-authenticated APNs HTTP/2 transport,
sandbox/production endpoint selection, Retry-After parsing, bounded retry,
410 token revocation with rotation fencing, and a lease-fenced
`push_deliveries` worker queue. `APNS_ENABLED` remains false by default and
invalid enabled configuration fails worker startup. HTTP/provider and worker
tests are deterministic; Apple credentials, entitlements and a signed-device
delivery check remain external gates.

## Feedback 824dea29 Finance Assistant jar creation — UAT pending

Existing bounded proposal and owner confirmation pass focused and full backend
tests. The owner's read-only vm100 check reports production image
`release-1.2.1-837bd505`, whose source contains the jar tool; deployed
provider/card behavior has not been owner-verified. Keep this production
feedback unresolved; obtain an authenticated review-only proposal/card result
before acceptance. Unrestricted in-app Assistant API access requires a separate
security/product design decision. [Work note](bugs/FEEDBACK-824dea29-advisor-jar-create-20261026.md).

## October reconciliation and feedback follow-up — 2026-10-26

The initial 72 missing October bank/card transactions and separate 10,000,000
VND savings-wallet transfer are verified in production. The owner later
confirmed all seven `LocVang` rows as coffee: five missing rows totaling
155,000 VND were added with stable source keys, while two unique exact
date/amount `Cà phê` entries were retained without edits. Keep the other 24
bank source rows held outside the ledger. The October card file ends before the
Google One due date, so the app's scheduled occurrence is not proof of bank
settlement. [Ticket](tickets/TECHCOMBANK-OCTOBER-RECONCILIATION-20261026.md).

Owner review remains open: confirm 24 held bank rows before import/exclusion,
5 weak date/amount matches to older manual entries, 23 imported transaction
categories, and 9 app-only expenses. In particular decide whether the
6,917,499 VND card refund should offset the original purchase. Do not
auto-approve or backfill these rows from QR/reference codes alone.

AI PDF fail-closed normalization and native review/Feedback UI changes are
local candidates only. Review and release separately; retest the private PDF
in review-only mode after rollout and obtain physical-device UAT. Production
feedback remains 21 owner-unresolved. The changing-balance investment-account
idea is deferred by the owner. Keep `fc8cae65` in backlog with its
[detail design](tickets/FEEDBACK-fc8cae65-INVESTMENT-ACCOUNT-DETAIL_DESIGN.md);
no schema or UI change has shipped. [Audit](audits/FEEDBACK-UNRESOLVED-UAT-20261020.md).

## Native feedback 8eeb848f — local verification, 2026-10-26

The transaction ledger already omits redundant wallet names and shows a saved
note, or an account-local short date when absent. The focused unit test and
API-backed UI assertion pass. [Work note](bugs/FEEDBACK-8eeb848f-native-transaction-row.md)
remains `in_review` for owner acceptance on the affected physical build;
production feedback status and finances are unchanged.

## Native feedback 5ff74529 — local dock verification, 2026-10-26

The shell's dedicated Feedback dock resolves the reproduced AI review approval
overlap in focused iPhone 16/SE simulator checks. Account root Add, feedback
capture and secondary-route bounds also pass. The
[work note](bugs/FEEDBACK-5ff74529-native-feedback-position.md) remains
`in_review` for physical/deployed-build visual/touch and owner acceptance;
production feedback status is unchanged.

## Native feedback aa6ca3cf — local verification, 2026-10-26

The duplicate Account notification row is already absent in current native
source. The Overview bell still opens the inbox; focused simulator UI checks
pass after an app-launch-killed run was retried in isolation. The
[work note](bugs/FEEDBACK-aa6ca3cf-duplicate-notifications.md) remains
`in_review` for affected physical-build owner acceptance. Production feedback
status is unchanged; no delivery behavior was touched.

## Native feedback 1db32af3 — local verification, 2026-10-26

The current transaction Note tap and default-included checkbox pass focused
simulator UI checks. The signed disposable API UI regression now verifies that
the native checkbox's excluded value persists and survives a note edit.
[Work note](bugs/FEEDBACK-1db32af3-native-transaction-entry.md) remains
`in_review` for acceptance on the affected deployed/physical build; production
feedback status is unchanged. This is one bounded item, not all-feedback closure.

## Advisor review follow-up specification — 2026-10-20

Priority correction: [review integration fixes](tickets/AI-ADVISOR-REVIEW-FIX-20261020.md)
close missing snapshot wiring, continuation restoration, grounding/repair,
transcript bounds and reaper lease revalidation. The 31 prompt cases remain
a dataset until a real evaluation executes them; schema validation is not
release acceptance. Keep production rollout separate from this code fix.

Candidate verified: 753 normal/race events each, 6+3 live smoke cases, 380
native units and signed 1.2.1 (4) artifact. Owner authorized release; migration
41, API/worker rollout and iPhone install follow. Keep feature flags off.

`AI-ADVISOR-RELIABILITY-20261020`: high-risk, P1/P2, `in_progress`.
The owner approved the [spec](../superpowers/specs/2026-10-20-advisor-reliability-design.md)
and [7-task plan](../superpowers/plans/2026-10-20-advisor-reliability.md).
Local implementation now covers resource/version discovery, migration 000041
lease recovery and atomic completion, native run observation, compact context
and optional typed financial grounding. Flags remain off by default until
migration/provider gates pass. Remaining backlog is integrated synthetic
31-case coverage, disposable DB/race evidence, live provider quality and device
acceptance; no production rollout is claimed.

## MCP final review correction wave — 2026-10-20

[MCP-FINAL-REVIEW-20261020](bugs/MCP-FINAL-REVIEW-20261020.md) corrects the
four Important final-review findings: category-create receipt dependency,
canonical audit stalls, feedback PNG upload and screenshot redirect mapping.
Local regression and isolated candidate verification are tracked in that work
note and the validation matrix. Existing staging/client/provider/device gates
remain open; this wave does not deploy or alter production data.

## MCP/API parity — 2026-10-20

`MCP-API-PARITY-20261020` has local implementation and automated verification
through the official Go SDK. The 101 tools preserve canonical same-owner
JWT/API-key capability, direct writes, CAS/idempotency and existing Assistant
confirmation; 19 non-tool routes are explicitly classified. Route growth is
checked through the shared `NewApplicationRouter` production seam and runtime
SDK schemas. [Design](tickets/MCP-API-PARITY-20261020-DETAIL_DESIGN.md),
[contract](../ai/mcp-api-parity.md), [validation](VALIDATION_MATRIX.md).

Remaining release gate: owner-authenticated staging JWT/API-key MCP client
smoke, revoked-key denial, replay/CAS, multipart and async/cancel acceptance.
No production deployment, schema migration, provider or device acceptance is
claimed. Keep this release follow-up distinct from Mobile MCP/WDA automation.

## 2026-10-20 optimistic locking closure

Physical-device release recheck (2026-10-20): the Personal Team-signed
production-API artifact is installed on the paired iPhone 15 Plus as
`com.mypocket.ios` `1.1.0 (2)`. Signature and portrait-only artifact
preflight pass; Face ID interaction, physical offline interruption, APNs and
full touch acceptance remain explicit owner/device gates.

`AI-VERSION-LOCK-20261020` is in review. Migration `000040` and local CAS
enforcement cover transaction/category versions; AI proposal schemas now require
the captured version and stale confirmations fail with `409` before mutation.
Focused tests pass. Production rollout, migrated PostgreSQL evidence and
physical Mobile MCP/WDA touch acceptance remain separate gates.

Portfolio correction audit also guards the read-only preview with the asset
version CAS contract; missing/stale previews fail closed locally. Accounting
semantics and native/production acceptance remain decision and rollout gates.

# Backlog

## AI assistant reliability and knowledge — 2026-10-20

Active parallel lanes: native submit/history/cancel races; category-confirmation
durable replay; compact app knowledge and account-local date context.
The provider tool probe now fails on transport/envelope/schema errors
(`f22bff57`). A new real-orchestrator live evaluation passes three synthetic
navigation/jar/wallet cases with DeepSeek-V4.1-Flash; broader finance reasoning,
multi-turn, mutation replay and production/device acceptance remain open.
See [evaluation evidence](tickets/AI-ADVISOR-REAL-LOOP-EVAL-20261020.md)
and [revised plan](../superpowers/plans/2026-10-20-ai-assistant-rag-intelligence.md).

## Current execution — 2026-10-19

Continuation reconciliation (23:20 ICT): full backend race, provider/OCR
contracts, production read-only UAT and the physical Release install all pass.
The AI write-action audit confirms a bounded owner-scoped proposal surface:
wallet/jar/budget plus ordinary transaction, wallet-transfer and category
proposals. Transaction/category update/delete/recategorize proposals carry the
persisted `expected_version` CAS contract from migration `000040`; all writes
still require explicit review/confirmation. Payments, external-bank actions,
category automation rules and portfolio trade corrections remain separately
contracted or decision-required and are not silently enabled. Physical
offline/APNs/touch regression remain device gates, not unverified
implementation claims.

2026-10-20 native follow-up: feedback submission now invalidates any in-flight
list generation, preventing a stale refresh from erasing a newly submitted
feedback row. This is a local native race fix; API/schema/production feedback
state and release publication remain unchanged pending focused/full verification.

Owner requested all feedback/backlog fixes and parallel plan/tests before
parallel implementation, followed by one integrated verification pass. The
[active reconciliation design](tickets/FEEDBACK-20261019-DETAIL_DESIGN.md)
assigns all 48 production feedback records to native, finance, AI or integration
owners. Work proceeds on `codex/feedback-backlog-20261019`; production feedback
statuses remain unchanged. Historical rows below are source context, not proof
of missing implementation. Current savings/budget contracts and the recurring
worker already exist; inspect them before scheduling duplicate work.

The local repair batch and review follow-ups are verified: native Account
Add/back/spacing, portfolio price/deletion integrity, OCR recovery/help and
older AI-action confirmation. Follow-up lanes add replayable advisor SSE,
portfolio metadata correction and budget-threshold inbox production with
dedupe. Offline/loading follow-up preserves cached rows during refresh and
hydrates owner-scoped snapshots; AI tool-call IDs and sync capability caching
are guarded by regressions. Push-token registration/revocation and audit outbox
lease/retry are also covered locally. Final gates: backend race 499 passed test/subtest
results with disposable PostgreSQL/Redis, native 366 unit + 6 selected UI tests,
portrait-only Release simulator build, vet and base/project guards. Fourteen live
provider/storage probes are opt-in and were skipped in this gate. See [remaining deliverables](tickets/FEEDBACK-20261019-REMAINING.md)
for unfinished contracts and deployment/provider/device acceptance; do not
interpret this checkpoint as all 48 production feedback items resolved.

Release/device recheck (2026-10-19 23:09 +0700): production health remains
200 on the deployed 78-path image; local candidate route drift is documented.
Read-only rollout preflight, native project/base guards, diff check and the
warnings-as-errors Release simulator build pass. A Personal Team build was
subsequently installed and launched on the paired iPhone; the remaining
physical gates are owner-entered UAT account login, offline fault injection,
APNs delivery and full touch-by-touch sweep.

The current-source simulator artifact now has a separate read-only metadata
gate: `mobile-ios/scripts/release-artifact-preflight.test.sh` covers wrong
version/API/orientation cases, and the fresh Release `.app` passes the
preflight for bundle `com.mypocket.ios`, version `1.1.0`, build `2`, production
HTTPS API URL and portrait-only orientation. This does not close the physical
signing/install gate or imply a production rollout.

2026-10-13: Owner approved production API-only routing and stopping the web
service. [OPS-API-ONLY](tickets/OPS-API-ONLY-DETAIL_DESIGN.md) records the
runtime-only scope and rollback. Keep API/docs, worker, and persisted data
available; do not reset or migrate the database for this change.

The API-only production change is deployed and verified; [OPS-API-ONLY](tickets/OPS-API-ONLY-DETAIL_DESIGN.md) is complete. No web rebuild is required unless the owner later requests restoring the web client.
Security follow-up: rotate production credentials after an unfiltered runtime inspection emitted environment values into task output; no credentials were changed during the web shutdown.

## Current additions — 2026-10-16

Owner selected both goal-wallet activity and account-wide surplus and delegated
remaining budget recurrence/forecast decisions. [Design](../superpowers/specs/2026-10-16-savings-budget-design.md)
and [plan](../superpowers/plans/2026-10-16-savings-budget-implementation.md)
are implemented: additive migration035, versioned series, positive carryover,
deterministic forecast and matching transaction pages, native views. Real
PostgreSQL race suites pass; signed native unit and Release build pass. The
production rollout record (migrations035–037, matching API/worker image and
88/88 route parity) is in [ROLLOUT_READINESS](../operations/ROLLOUT_READINESS.md).
Physical populated-screen/device acceptance remains pending. See the
[2026-10-20 audit](tickets/SAVINGS-BUDGET-ROLLOUT-AUDIT-20261020.md); do not
schedule duplicate feature work from historical “partial” notes.

Owner also requested a physical Money Lover visual survey and subsequent native
UI reproduction, preserving MyPocket extensions. [Survey](../design/reference-survey/2026-10-16-money-lover-iphone.md)
tracks each visited subfunction and blocked branch. Automation helper is signed
and installed, UI reads verified. Survey completion is not visual parity proof;
UI implementation and per-screen comparison follow observed base mappings.

## Authoritative native queue — 2026-10-15

[Reconciliation matrix](tickets/NATIVE-RECONCILIATION-20261015.md) is the active
cross-ticket status index. Category280/280PASS and numeric/chat287/287PASS local;
broader12business gate live. Full Go race with realPG/Redis and vetPASS. Fresh
production48openfeedback; [newest six](tickets/NATIVE-FEEDBACK-NEW-20261015-DETAIL_DESIGN.md)
include fixed Feedback/Account Add/Back/spacing/portfolio/AI jar-tool requirements.
Priority: compatible scoped backend rollout before new native install; report/
cache and savings correctness; reviewed AI lifecycle/actions/help; full-screen/
feedback/owner UAT/release gates. No production financial or feedback mutation.
The jar create/update and budget create/update proposals are now reconciled in
the advisor handbook as explicit-confirmation capabilities; jar/budget delete,
other transaction writes and live-provider proof remain separate backlog work.
The shared Feedback dock now has a stable lower-right anchor and no obstacle
driven lane; full-screen/device overlap acceptance remains queued.
Assistant numeric/card safety is now locally verified by seven focused native
regressions (exact money/progress/count conversion, nontrapping fallback and
masking). Signed device/UAT and broader release acceptance remain open; this
does not change provider/API/database behavior.
Older checkpoint text and draft requirement rows below are historical/planning
state, not evidence that currently implemented native features are absent. The
advisor idle-retention foundation and explicit Chat mới reset are now local
code: migrations `000033`/`000034`, generation-safe access purge, bounded worker
pass, `410` mapping, an idempotent reset ledger, in-process cancellation of
purged provider runs and additive native/server expiry metadata; production
rollout remains open.

2026-10-15 verification: backend `go test ./...` and `go vet ./...`, native
history metadata tests, warnings-as-errors simulator build, base-component and
project guards, plus web production build/typecheck/design/unit suites pass
locally. Browser suites requiring a live Vite/fixture remain environment-gated;
no environment was started or changed. The bounded local `get_product_help`
retrieval and native/web `product_help` cards are also verified; durable action
replay, external-document RAG, and real-provider/device/production proof remain
open. The opt-in live provider/tool-result grounding probe now passes with
synthetic handbook data; it is not production RAG evidence.

2026-10-15 savings queue follow-up: the shared queue menu now evaluates edit
eligibility per item. Goal-wallet transfer drafts can open `Sửa bản nháp` with
wallet data alone; ordinary transaction drafts still wait for categories. Policy
unit proof: `/tmp/mypocket-goal-queue-policy-green-20261015.xcresult`. The
fault-injected savings 422 UI rerun is green against the disposable local
PostgreSQL/API/fault-proxy stack; evidence is
`/tmp/mypocket-offline-savings-20261015e/Logs/Test/Test-MyPocketIOS-2026.10.15_20-37-31-+0700.xcresult`.
No API, DB, environment, device or production state was changed.

2026-10-15 auth follow-up: Google mobile exchange now distinguishes invalid OAuth
profiles (`401 GOOGLE_MOBILE_LOGIN_INVALID`) from local owner persistence outages
(`503 GOOGLE_USER_STORE_UNAVAILABLE`). The earlier savings rerun was traced to
the disposable PostgreSQL dependency at `127.0.0.1:55434` not listening, not to
the fixture flag; the approved rerun later passed on a healthy local stack.
Use-case/HTTP/race tests and generated Swagger pass; the running API was not
restarted.

### Historical checkpoint log — not the active scheduler

20261015 owner-approved numeric/privacy correction locally verified287/287PASS
(279unit+8chatUI), in_review pending device/UAT. Release build awaiting Keychain,
iPhone unavailable. Category test3renewed attemptsRED, stop/review post-save lazy
row ordering; wallet/probe/transaction testsPASS.30minidleapproved, written
lifecycle design9ab9248d review pending; no deletion enabled. Fullscope retained.

20261015 resumed blocked audit: installed candidate remains available; no live
test/build/codesign/proxy, SSH identities0. Specific TTL/numeric/privacy/business
and previous architecture/placement decisions remain unanswered for3current turns.
Further product changes require input/access; fullgoal blocked, not complete.
Do not repeat existing verification or silently delete chat records to bypass
the pending lifecycle/idempotency design. Original backlog scope retained.

20261015 user requests idle chat deletion to avoid stale context. [Idle reset](tickets/NATIVE-ADVISOR-IDLE-RESET-20261015.md)
awaits interval; source audit requires preserving request replay and preventing
old-generation answers/actions after purge. No deletion implemented. Numeric
actual native RED1/1 confirms unsafe progress range acceptance; bounded fix review
still pending, installed iPhone candidate unchanged.

20261015 iPhone candidate installed and running PID22311 on owner iPhone15Plus;
verified production-API Release and corrected/verified code signature. Owner UAT
next. This satisfies requested immediate installation, not entire backlog or
production backend cancellation rollout. Preserve numeric/privacy and other gates.

20261015 priority override: owner asks quick iPhone candidate. Cancellation
bounded fix approved and locally green4/4 realDB plus full Go race suite; native
fresh273/273PASS. Production-connected Release signing/install in progress;
no backend deployment or full-backlog completion implied. Remaining numeric/
privacy, business/helper, Feedback/cache and initial Stop gates retained.

20261015 runtime goal blocked pending specific design replies/access, objective
unchanged. No live tests; SSH agent identities0. Pending numeric/privacy, cancel
transaction recheck, business pinned/AX refinement; Feedback/cache/goal422 and
initial Stop transport remain separate. Current verification is not full release
acceptance. Do not spend further turns repeating known checks or infer design
approval from automatic goal continuation. Resume on actual human/access change.

Priority cancellation correctness: [realDB race](tickets/NATIVE-ADVISOR-CANCEL-20261015.md)
was reproduced in 70798 (3PASS/1FAIL) and is now fixed locally by the approved
conversation→run lock/recheck; the green rerun is 4/4 in
`/tmp/mypocket-advisor-cancel-db-green-20261015.log`, with the full Go race suite
passing. This closes only the stale-status insert race. The initial iOS Stop
gap (synchronous POST does not return a run ID until the provider finishes),
deployment and broader completion/cancel atomicity remain separate gates. No
production change was made.

Persisted native history proof added:27531exit0 final274/274PASS0skip (273unit+
1actualDB/API/UI). Latest50→older1/nojump/scrollback/restart+APIunchanged verified;
synthetic51messages/26runs cleaned exactly, counts0/0/0. No product patch. Human/
agent guide+screen updated. Live cancellation/races and pending numeric/business/
Feedback/cache reviews still open; no release/prod/device delivery claim.

Native advisor adapter tests added under existing history/cancel verification
plan:2/2 focused PASS, final273/273unit PASS72133,0skip/no runtime warnings.
Actual FinanceAPI/client decoding/cursor/auth/cancelroute proven with transport
fixtures, not DB/provider/UI. Product unchanged; history scroll/merge/cancelrace
remain open. Numeric/business/Feedback/cache reviews still pending, no deploy.

Current-helper chat8/8PASS88653,0skip/no runtime warnings. Do not infer fullchat:
AXFeedback overlaps text, landscapecapture cropped, populatedhistory/cancel/live
provider still unproven. Source confirms50-message pagination bound alignment;
cancel/send task overlap remains source-only reproduction target. Numeric and
business bounded designs pending; no product/test implementation this pass.

Numeric followup now actual-source reproduced (Swift CLI): rawfallback1e100 and
countDouble(Int.max) SIGTRAP, valid controls12500/42PASS; progress bound admits
unrepresentable Int64. No native render/fix yet. Same fallback ignores masked
in source; public human/agent docs corrected. Existing bounded design review
pending; no product implementation or new auth/API permission change.

Historical next-slice note: [numeric safety](tickets/NATIVE-AI-CARD-NUMERIC-SAFETY-20261015.md)
is now locally verified by the focused native regression recorded above. The
source/Swift diagnostics below preserve the pre-fix provenance; they are not a
current pending implementation claim. Keep product/API/base unchanged pending
the separate signed-device/UAT gate; do not restart blocked business
or savings/Feedback placement tests without their separate review decisions.

Latest80693:273PASS/2FAIL0skip,271units+probe+walletCRUD PASS. Exact category name/
API scope now correct; UI assertion must inspect base accessibilityValue, filter
transition still unproven. New helper rejects pinned save outside shell but in
window; bounded pinned/AX refinement review pending, no more speculative patch.
Business ticket blocked for this review, fullgoal active. No prod/install/release.

2026-10-15 reveal helper design approved. RED54467 proves QuickType swipes mutate
the draft before focus/save; not evidence for disabling product autocorrection.
Test-only semantic ancestor/closed-failure correction implemented; full swipe
overshoot corrected by bounded drag. Probe34635PASS1/1; CRUD+unit80693 running.
Preserve all literal/data assertions and
old failures. Full business/goal422/whole-native acceptance remains open.

Latest diagnostic7487:272PASS/2FAIL0skip, correct-wallet transactionCRUD now PASS.
Typed names initially exact but later append prose in category/wallet CRUD.
No product fix yet; literal-name-only base contract awaiting owner decision.
Normal8081 launched25086, no faultproxy/tests active. Full business gate remains
RED; do not deploy from narrow chat/unit passes. Goal422 menu design/root review
blocked; goal503/credit scoped financial proofs passed, not fullvisual acceptance.

2026-10-15 current business sweep RED:280PASS/3FAIL0skip. Category/wallet exact
typed names changed before persistence; transaction test wrong first wallet.
Test scoping/root-type/early exact-input diagnostics7487 running, no product
keyboard fix yet. Validate owned malformed fixture IDs before cleanup; do not
purge by a broad prefix. [Work](tickets/NATIVE-CURRENT-BUSINESS-SWEEP-20261014.md).
Savings selector approved correction works; goal503+strong credit gate PASS,
goal422 opens wrong ordinary Add on menu tap and is blocked for review. No more
speculative hit-testing/Feedback changes; current full goal stays in_progress.

Savings helper review unblocked by explicit owner reply: test-only correction
implemented; await current business sweep before full503/422 goal verification.
Current sweep normal8081 runs12critical business/route tests+allunits; credit test
strengthened separately to choose its own source and verify pair/balances/report,
requires dedicated rerun (current binary predates test edit). No fullgoal claim.

AI audit current: focused advisor/proposal Go race tests pass in both packages.
Static handbook navigation is now reconciled to the primary Trợ lý tab with a
regression; bounded product-help retrieval and native/web cards are locally
verified, but not live RAG. Catalog8tool/6provider limits reconciled. Wallet
confirmation summary is now implemented locally; durable action replay and
full-goal matrix remain in_progress. No unapproved UI/action API implementation
was added.

AI wallet proposal validation local in_review: four malformed cards reproduced
rendering confirmations; strict decoder final279/279PASS0skip (271units+8chatUI),
no runtime warnings. [Work](tickets/NATIVE-AI-WALLET-PROPOSAL-VALIDATION-20261014.md).
Followup: other structured-card money/progress direct Int64 conversions remain
unsafe on malformed nonfinite/out-of-range provider data; reproduce independently.
The wallet proposal `action_id` now preserves history replay identity and the
confirmation summary includes goal/credit/total attributes; the full prepared
action dispatcher and live-provider proof remain open.

Aggregate/basic rejected transfer editor local in_review:269/269PASS0skip,
restart→unchanged refusal→22500/newkey→one pair, correct balances/unchanged report/
scoped detail. No product fix; savings helper gate remains blocked. AI catalog
source mismatch corrected; the general prepared-action dispatcher remains open.
Full goal remains active.

Adaptive chat approach approved; local in_review, final276/276PASS0skip
(268unit+8UI), normal/AX draft roundtrips and realAPI landscape63pt pass. Earlier
blocked-design entry below is historical. No other design gate is approved by
this reply; no release/install/production write performed.

2026-10-14 chatadaptive blocked designreview: final88928exit65,272PASS/2landscape
FAIL0skip (actualAPI0pt/fake7pt conversation). One-line cap ineffective/reverted.
[Work](tickets/NATIVE-CHAT-ADAPTIVE-20261014.md). Actual frames show fixedheader/
overview/composer/navigation exceed keyboard-reducedspace; largesttype tab visual
overflow remains despitefocusedcontrol pass. Keyboardchrome/AXnav approach sent
for approval, no unapproved UI change. Fullgoal, other review gates stayactive.

2026-10-15 fixed the reproduced Reports invalid-month stale-content bug: local
`ReportsMonthPolicy` rejects malformed/out-of-range `YYYY-MM` before network,
failed loads clear the prior summary/detail/trend, and unit plus authenticated UI
regressions pass (`/tmp/mypocket-report-month-unit-final-20261015.xcresult`,
`/tmp/mypocket-report-month-ui-final-20261015.xcresult`). The reviewed encrypted
Overview/Reports read snapshot is now implemented with exact-month, server-returned
report payloads and no local recomputation; the remaining gate is fixture/device
proof only. No production or DB change was made. [Bug](bugs/NATIVE-REPORT-INVALID-MONTH-20261015.md)
and [offline cache](bugs/NATIVE-OFFLINE-REPORT-CACHE-20261015.md).

2026-10-14 readcache audit drafted: [scope risks](tickets/OFFLINE-READ-SCOPE-AUDIT-20261014.md)
in Overview/Reports/Months and ownerbound aggregate getters; no runtime repro or
cache implementation claimed. Typed scoped snapshot approach awaiting owner
review→written spec/plan before implementation. Preserve full report correctness,
legacycache/data/basepalette; no smaller-cache completion claim. Fullgoal active.

2026-10-14 featureprivacy localin_review: shared class/status allowlist replaces
6reflectederrorprints and fixturedebuglabel. RED93397→66267exit0,272/272PASS0skip
(268unit+4chatUI),guards/project/diffpass. [Work](tickets/NATIVE-FEATURE-LOG-PRIVACY-20261014.md).
This supersedes previous reflected-error followup. Not all-screen injectedfault/
liveprovider/device proof. Goalqueue/Feedback review blocks unchanged; fullgoal
cache/auth/a11y/AIactions/help/APNs/prod/device gates remain.

2026-10-14 independent HTTPprivacy localin_review: DEBUG metadata-only, real
stdout RED→267/267PASS0skip (265unit+2APIUI), guards/project/diffpass.
[Work](tickets/NATIVE-HTTP-LOG-PRIVACY-20261014.md). Follow up reflected-error
logs in Assistant/Budgets/localfixture with actual flow repro; not wholeapp
privacy or fullgoal acceptance. Goalqueue/Feedback review blocks unchanged.

2026-10-14 goalqueue gate blocked Rule10 review:263unitsPASS/2UIFAIL at restart
selection (goal retained, test expects aggregate selector), not receipt evidence.
Review test-only helper correction before another cycle. [Work](tickets/OFFLINE-GOAL-QUEUE-20261014.md).
Savings refresh/rejected transfer UI/fullgoal remain open; no prod/device/release.

2026-10-14 latest recoveryE2E: ordinary422/409 changedonly/date, rejected/committed
discard, transfer503/drop onepair/balances/monthreportunchanged verified. Proxy5/5;
regression267/267; duplicate detailAXidentity RED→contain fix265/265; finalnormal
44956 265/265 (263unit+2APIUI),0skip. [Work](tickets/OFFLINE-RECOVERY-E2E-20261014.md).
Next rejectedtransfereditor/goalqueue/cache/report/auth/a11y/AIactions/help/APNs/
prod/device. CoveredledgerAX visibility and Feedbackdesign remain; no fullgoalclaim.

2026-10-14 latest lifecycle implementedlocal: foreground/SDKreachability/FIFO
timer + inactive suspension, notauthblock. Final263units +3fault/lifecycleUI0skip;
normalcreate/edit+transferAPIUI also pass. [Work](tickets/OFFLINE-FOREGROUND-LIFECYCLE-20261014.md).
Next rejectededit/discard/transferfault UI, goalqueue/cache/report/auth/a11y,
AIactions/help/APNs/prod/device gates. Radio-loss/deviceUAT and overlaydesign
remainopen; no fullTask5/6/7/goalcompletion or releasepublication.

2026-10-14 latest prerequisite: required ordinary category enforced at new
enqueue/replacement, not old immutable replay. RED67864/69099→final40360,
256/256PASS0skip,255units+native transferUI with actual wallet direction/balances/
reportflags/serverdelete. Guards/project/diffpass. [Work](tickets/OFFLINE-CATEGORY-VALIDATION-20261014.md).
Next foreground/reachability/timer/backgroundpause; then full fault/recovery/cache/
auth/a11y/AIactions/help/APNs/prod/device gates. No whole-goal completion.

2026-10-14 latest fault/compact gate: owner approved shared three-dot queue menu;
real503 + committed-lost-response restart/retry E2E2/2PASS0skip (73398), one key
and one server row each. Proxy3/3, guards/project/diffpass. Feedback still covers
content: test scrolls menu clear, not placement acceptance. See
[fault work](tickets/OFFLINE-FAULT-E2E-20261014.md). Fullrecovery/transfer/scheduler/
auth/background/a11y/prod/device and fullnative goal remainopen.

2026-10-14 recoverycode: RetryNow/localdiscard/atomicchangedreplacement/reused
editors local252unitPASS0skip. Pending/conflict/date/recoveryUI/a11y/networkrestart
E2E, goal-scopedqueuevisibility and scheduler/background/auth remainopen.
[Recoverywork](tickets/OFFLINE-QUEUE-RECOVERY-20261014.md), no prod/device/fullgoalclaim.

2026-10-14 newestqueue runtime: sharedcreateforms→durableownerqueue/receipt wired
local, separatependingbaseUI/refetch subscriptions. 243unitPASS0skip, actualcreate/
editUI1/1PASS0skip and encryptedSQLite1row. Peritemretry/discard/conflictedit,
pendingUI/networkE2E/scheduler/background/auth remain. No prod/device rollout.
[Runtimework](tickets/OFFLINE-RUNTIME-QUEUE-20261014.md), fullnativegoal open.

2026-10-14 newestcache gate: defaultAuth→ledger cachedread localimplemented,
239/239units+keyUI and ledgerAPIUI1/1PASS0skip. Encrypted owner/server snapshot,
stale+retrybase UI; status503{} classification fixed. Follow-up 2026-10-15 now
adds server-returned summary/insider fields and exact-month Overview/Reports
fallback (9/9 focused tests, Debug build/guards green). Stalebanner visual/
accessibility, fullruntimeoutbox/forms/queue/scheduler/auth/refetch remain.
[Work](tickets/OFFLINE-FINANCIAL-CACHE-20261014.md),
[report fallback](bugs/NATIVE-OFFLINE-REPORT-CACHE-20261015.md). Fullnativegoal open.

2026-10-14 newestTask5 checkpoint: SyncEngine actor/policy local232unitsPASS,
fullGoRacePASS, guards/project/diffPASS. Not composed into app; cache/refetch/UI/
foregroundscheduler and simultaneoustrigger/engine401integration proof remain.
[Work](tickets/OFFLINE-SYNC-ENGINE-20261014.md). No wholeoffline/goalcompletion.

2026-10-14 latest offline gate: receipt/resource HTTP adapter implemented locally,
223/223units pass0skip (`/tmp/mypocket-ack-http-final-20261014.xcresult`). This is
not full offline completion: sync actor, retry/cancellation/capability lifecycle,
cache/outbox UI/events, live E2E and deployment remain. See
[work ticket](tickets/OFFLINE-CLIENT-ACK-20261014.md). Full native all-gap goal open.

## Field Ownership

- Human owns priority overrides, rank changes, and blocker decisions.
- AI may recommend lane, risk flags, next artifact, and notes.
- Shared fields include queue rows and item status.

Use this file as the runtime work queue.

## Current Native iOS Work

Historical implementation checkpoints below. Use the authoritative matrix at the
top for current implementation/rollout/verification status; do not restart work
from superseded “not implemented yet” lines.

Actual API account key E2E complete local: fresh8081 API19887, create/copy/revoke/
leave/reopen. Fixed revoked row resurrection and lingering one-time secret via
transient keyID/filter, no API history deletion. Owner-bound HTTP preservesmeta;
refresh CAS prevents overwriting new login/logout across Keychain instances.
Final58452exit0,219/2190skip218unit+APIUI;guard/project/diffpass. [Next receipt
adapter](tickets/OFFLINE-CLIENT-ACK-20261014.md) remains in_progress, then sync/cache/
UI/allgap scope. No prod/install/release; bubble covers timezone in inspected
reopen render, protected-content design block unchanged.

Full-owner API keys local/in_review: common user auth, no scope gates/selector,
oldDBscope data preserved, fullaccess helper/selfkeylogout. FinalGoRace18813/vet0,
native212/2120skip97143. [Work](tickets/API-KEY-FULL-ACCESS-20261014.md). Production
policy unchanged until rollout; old keys gain fullrights then. Next updatedlocal
API/accountmutationUI proof, then sync/cache/UI and full goal. Feedback covers
helper in inspected SE render; protected-content review still open, no release.

FrozenTravel prerequisite locally verified211/211native0skip, fullGoRace51567/
vet0 + generatedSwagger. Optional create policy false, oldreceipt compatibility,
explicittrip/no-trip/fixeddate/foreigndeleted rejection and capgate; outbox freezes
context but no sync/UI connection. [Work](tickets/OFFLINE-FROZEN-TRAVEL-20261014.md).
Next full-owner API keys per fresh approval, then entire remaining goal.

Owner2026-10-14 decided API keys have full same-owner JWT-equivalent capabilities,
no scope system. [Implementation design](tickets/API-KEY-FULL-ACCESS-20261014.md)
ready; not implemented/deployed yet. Supersedes pending transactions:write choice
and old limited-key policy as target, not a claim that current middleware changed.
Preserve owner separation/revocation/expiry, no admin service-token privilege.

Latest native store gate:209/209unit0skip terminal88836,16SQLite/Keychain outbox
tests, persistence and leases RED→GREEN. Encrypted FIFO/exclusive sending/expired
recovery/stale-outcome/auth blocking implemented, not connected to UI/session/sync.
See [store work](tickets/OFFLINE-ENCRYPTED-STORE-20261014.md). Next delayed-Travel
contract/capability, sync actor/cache/UI; no prod/install/release. Keep full gap
scope, pending bubble design/write-key scope and provider/device/rollout gates.

Capability gate: `GET /sync/capabilities` is deployed in the current API image
under JWT/full-owner key; Swift known/version/key/meta predicate + authenticated
GET/old404 refusal, native 193/1930skip, Go race/vet pass. The native sync engine
still does not consume it and production `enabled:true` remains unproven without
an owner-authenticated probe.
Next encrypted owner-scoped cache/outbox/sync, retain server revalidation-before-
send/rollback safety and required-key rollout/write-scope decision/full-goal gates.

Actual JWT/session/PostgreSQL/Redis receipt integration verified (full Go race
48372/vet0); TTL/logout/owner checks before replay, fixtures cleaned. Financial
API keys still cannot write/replay; transactions:write decision requested, no
security expansion. Continue capability/encrypted native cache/outbox/sync and
all outstanding UI/AI/prod/device/review gates, not a goal completion.

Keyed HTTP create path verified local (4DB/HTTPcases, full Go race45501/vet0,
native189/189 compatibility units0skip). Keeps data shape, meta.mutation replay,
early receipt lookup/no resurrection, concurrent one-pair safety. No-header path
still legacy online-only, not final key-required rollout or offline availability.
Next: real auth/API-key E2E, server capability/activation gate and native encrypted
cache/outbox/sync. Docs/Swagger updated; no API restart/prod/device/release change.

Offline logging prerequisite locally verified: shared SQL boundary retains class/
rows/time/SQLSTATE without SQL text, bound values or driver-error echoes.4real DB
tests/full Go race6719/vet/diff pass; no prod activation or historic-log deletion.
HTTP key/metadata/hash integration then native encrypted cache/outbox/sync remain
next. UI/bubble/provider/device/full-goal scope unchanged, not completed.

Latest full-goal backend progress: offline create receipt capability + shared
replay lookup fix verified with real local PostgreSQL,5focusedcases, full Go/race/
vet pass. No new schema, handler wiring or production change; offline still not
available. [Work](tickets/OFFLINE-CREATE-RECEIPTS-20261014.md). Next HTTP metadata/
key/hash/privacy contract gate, then native encrypted cache/outbox/sync. Existing
UI/bubble/provider/device/rollout requirements stay open; not a smaller UI goal.

Portfolio secondary metrics now compact,8pt rhythm, verified191/191 (188unit+
3API UI), RED asset27.5pt vs summary20.5pt reproduced. Capture inspected; bubble
still covers asset identity. Keep full visual acceptance/blocked avoidance design
and broader goal open; no release/deploy/device install. No finance logic changed.

Latest independent Task6 slice: Advisor More duplicate removed, typed destination
retained. Unsent chat draft survives tab switches in volatile shell memory. Final
navigation gate41071 exit0,196/196 PASS0skip (188unit+8UI), retained draft render
inspected; fake-token auth error is expected fixture state, not prod failure.
Full Task6/goal not complete: bubble design review, density, provider/a11y/device
and broader offline/AI actions/RAG/APNs/rollout scope remain. No release/install.

Latest: pinning/avoidance selected gate196/196 PASS,0skip, but inspected proposal
capture exposes Feedback covering the description field. Block this slice for
design review (third product-fix pass), not the full goal. Header/Analyze/Save-all,
preview/remove/approval tests pass; not universal non-overlap or UI acceptance.
Continue independent Task3 evidence/all-screen/chat and non-UI work. No rollout,
device replacement or release. See completion ticket and validation for evidence.
Independent current-source management regression7/7 PASS0skip (55284 exit0):
budget/ended-budget/jar/recurring/travel CRUD/date/link-unlink. No Task3 completion
inferred; remaining failure/visual/accessibility coverage still required.

Task4 complete locally: final193/193 zero skip at
`/tmp/mypocket-task4-complete-20261014.xcresult`,187unit+6UI including real
selected-photo append, retained19 prior files,20 cap, source/system cancellation,
capability and uncertain recovery. Loader/mixed multipart boundary proofs pass;
no live OCR/cloud/provider acceptance claim. Unsigned Release compiles, not
installed. Task3 remaining create/error/capture, then full Task1/5/6 proof and
non-UI goal work continue. New Task6 AI-entry findings: scrolling header/Save-all
and bubble partly covering process CTA. No release/status acceptance or prod change.

Active next: Task6 AI entry header/Save-all/Analyze pinning validRED0/2, no new
scaffold implementation yet. Preserve shared title/onCancel API via typed-header
overload; protect both Analyze and last attachment X from Feedback without lane/
spacer. Added last-X assertion pending run; use shared avoidance if necessary.
Task3 remaining evidence and entire non-UI/full-device scope stay open.

Newest: Photos-first source/image-policy base added, source/system Photos+Files
cancel and20-cap/thumb proof pass; final189/189 (185unit+4UI,0skip) and inspected
renders. Blank sheet caused by unbounded absent footer; bounded in base. Task4
still open for actual selected-photo import/partial/mixed upload/device proof.
Credit payment row now retains its specific title with neutral transfer semantics;
actual API UI verifies12000 purchase/7500 payment/pair/report exclusion. Task3
remaining create/error/capture and full conformance scope is not waived. No release,
prod activation or device replacement. Full offline/AI actions/RAG/APNs goal active.

Current: retain canceled same-item drafts in four management editors; invalidate
jar draft on month change, refresh server eligibility metadata. ValidRED4/4 for
loss and focused Jar month RED observed; final gate20421 terminal188/188 PASS,
0 skips (180unit+8UI). Ended-budget preview rendered/inspected; final ledger
field-equality proof passes. Docs/registry reconciled; Task3 portfolio/credit
regression and remaining create/error/capture scope must not be skipped before
Photos and full all-screen/offline/AI/RAG/APNs/prod/device work.

Continuation checkpoint: four management editors implemented with common pinned
actions; optional Travel calendar and explicit-clear wire adapter implemented.
Keyboard hides Feedback without reserving space. Units180 passed in mixed runs;
recurring CRUD and chat/typing regressions recovered. Travel context UI test is
now passes1/1 with API context/date readback; final aggregate187/187 passes
(180 unit+7UI,0 skips), explicit Jar follow-up1/1 passes; later188/188 proves
canceled-edit retention/month isolation and ended-budget read-only. Full goal still includes
all UI tasks, offline, AI actions/RAG/APNs, production activation and device UAT.

Latest execution: Task2 typed fields/note complete locally (179 units; API
fractional trade, interval, report exclusion, note write/cancel proof). Task3
portfolio editor slice verified with actual API failure/cancel/save and screenshots.
Next implement common-editor flow for budgets, jars, recurring and travel, then
Photos-first attachments and full screen/accessibility/provider sweep. Asset-list
metrics still tall on SE despite flat cards; re-evaluate density/disclosure in
Task6 rather than claiming visual acceptance from passing actions alone.
Release compile passed unsigned; no new device install/release/prod change.

Authoritative execution update: owner approves all gaps; [full completion matrix](tickets/NATIVE-FULL-COMPLETION-20261014.md)
preserves offline/AI actions/RAG/APNs/rollout/device requirements. Chat Task5 core
implemented/verified on SE (UI3 + API overview1 + unit171). Task1 asymmetric
surface insets/flat metrics underway; remaining task evidence and full native
UAT are not complete. Do not repeat the historical awaiting-plan-review state.

Owner has approved common native guideline, explicitly keeping app colors.
Execution: [six-task execution plan](../superpowers/plans/2026-10-14-native-ui-system-consolidation.md)
is approved and underway across all registry screens. No new style selection
or alternate component hierarchy. Current feedback rollout awaits SSH/Keychain.

2026-10-14 latest priority: whole-native screen/base audit and8 new feedback.
[Registry](../design/platforms/ios-screen-registry.md) maps all named screens and
editor/presentation states; [guideline draft](../design/platforms/ios-base-guideline.md)
defines five approved common families. Duplicate account/inbox
menu entries fixed with UI proof. Photos-first, portfolio editor, chat layout,
money semantics and physical Face ID reproduction remain next.

[Owner resolution](tickets/FEEDBACK-OWNER-RESOLUTION.md) feature passes backend
race/native171/API UI1. Migration32 on prod clean and preserved data; image
activation awaits SSH/1Password approval; final codesign awaits Keychain.
Do not install new app against absent prod route or claim fully deployed.

Urgent owner follow-up 2026-10-14: installed card/items still too tall. Native
density bases revised to card padding8, control44, transaction/wallet row44
minimum without outer vertical padding, one profile row, section gaps8. Disabled
Account FAB hidden. Owner explicitly requests skipping tests and immediate
installation; previous test counts predate this density pass. Preserve release
acceptance gate; API/data unchanged. Build/sign/install evidence belongs in
VALIDATION_MATRIX before handing off the replacement device build.

Density replacement built/signed/installed successfully on owner's iPhone;
tests intentionally not executed. Pending owner visual acceptance, not released.

Authoritative checkpoint 2026-10-14: compact shared bases and overlay-to-navbar
layout are implemented and verified (169 unit + 4 compact UI; 8 API-backed UI).
The production queue was fetched successfully: 34 records classified in
[audit](tickets/NATIVE-FEEDBACK-PROD-AUDIT-20261014.md), not all fixed.
Auth-only backend was approved, backed up and deployed with migrations31 clean
and unchanged financial state; see [rollout](tickets/NATIVE-DEVICE-AUTH-ROLLOUT-20261014.md).

Next: owner device UAT. After Mac unlock, the same signing identity repaired a
stale interrupted-signing manifest; strict verification passed. Production-API
native app installed without uninstalling and launched on the paired iPhone.
Keep note-editor separation and disabled Account FAB visual gap open; older
offline/cache, AI V2 writes/RAG and APNs feature requests are not part of the
verified UI fixes. No release note or feedback status transition before owner
acceptance. Current Personal Team profile expires 2026-10-20; earlier missing/
expired certificate and Ad Hoc-only statements below are historical, superseded
by owner's later Personal Team choice.

### Historical checkpoint — 2026-10-13

Owner refinement 2026-10-13: reduced rounding is for buttons only. Shared
native button token is 8pt with unchanged 48pt height and 44pt hit targets;
unit verification passes 164/164. Keep the task in progress: replace the
reserved feedback lane with a bubble overlay so scroll reaches the navbar,
then review card/content density on actual native screens. Previous dock
approval is superseded by this latest owner direction; do not treat prior
dock collision tests as acceptance of the newly requested layout.

The 2026-10-13 feedback-dock implementation passes focused iPhone 16 and iPhone
SE collision/capture, scroll-boundary, shell-action, unit, Release, project and
base-component gates; authenticated owner visual UAT remains open. See
[validation](VALIDATION_MATRIX.md) and the
[collision bug](bugs/NATIVE-LIST-FEEDBACK-BUBBLE-COLLISION.md).

The owner requested that the remaining production feedback be fixed on the
native iOS app only. Intake is recorded in
[NATIVE-MOBILE-FEEDBACK-20261013](tickets/NATIVE-MOBILE-FEEDBACK-20261013.md).
Audit current code before treating a report as open; work through financial and
auth correctness, ledger workflows, shared-base visual polish, then screenshot
feedback. No web/backend/deployment changes; no release note until owner
approval. Production feedback route currently returned 404 on direct open, so
the live queue must be re-fetched before claiming all feedback is exhausted.

The current-source 148/148 unit suite and unsigned Release builds for Simulator
and device pass. Physical-device Ad Hoc installation is not yet available: the
paired iPhone 15 Plus is connected, but the local Apple Development certificate
expired on 2025-01-12 and no provisioning profile is installed. See the
[port audit](PORT-100-AUDIT.md) for the exact signing gate; do not substitute a
7-day Personal Team build for the owner's approved Ad Hoc distribution choice.

Historical checkpoint (2026-10-08, before the dock implementation): native
route verification was corrected and rerun. The earlier 15-route
capture used a synthetic in-memory session with no local API listener, so its
screenshots showed network errors and are not valid rendering evidence. A fresh
`LOCAL_API_UI` build then completed the same 15-route/title/back sweep against a
version-30 blank PostgreSQL database and dedicated loopback Redis container;
exported screenshots show valid empty states for the non-provider routes.
Finance Assistant/OCR provider behavior remains unverified because credentials
were intentionally disabled. Test DB/container were removed; stage, Redis DB 15,
8080 and production were untouched. At that checkpoint screenshots still
showed the feedback bubble overlapping long content; the approved dock
implementation above resolves that collision. See [validation](VALIDATION_MATRIX.md) and
[port audit](PORT-100-AUDIT.md).

2026-10-08 Reports audit fixed a financial correctness bug: `Create` previously
lost an explicit `included_in_reports=false` because of GORM/PostgreSQL default
handling. Repository readback and full backend suite now pass; API-backed iPhone
16 Reports E2E confirms excluded amounts stay out of totals and the trend chart
VoiceOver value exposes daily totals with masking. No public contract or schema
changed. The full port and owner/device acceptance remain open; see
[validation](VALIDATION_MATRIX.md) and [audit](PORT-100-AUDIT.md).

2026-10-08 Travel Mode E2E gap closed for manual transaction association:
native detail can attach and clear an ordinary transaction, and an API-backed
iPhone 16 test verifies `travel_event_id` persistence after both writes. Existing
backend auto-link/clear contract tests pass; no backend/API change. This does
not close remaining Travel Mode acceptance questions or the full port. See
[ticket](tickets/TICKET-05-03-su-kien-travel-mode.md),
[validation](VALIDATION_MATRIX.md) and [port audit](PORT-100-AUDIT.md).

2026-10-08 native category-picker root-card parity is implemented. iOS now
renders a separate shared surface per root, matching the web selector; pure
tests preserve root/child order and search ancestry, and API-backed budget CRUD
verifies category-ID persistence (1/1 on iPhone 16 Simulator). No backend/API
change; physical-device/owner visual acceptance and the independent feedback
bubble collision remain open. See the
[port audit](PORT-100-AUDIT.md) and [validation](VALIDATION_MATRIX.md).

2026-10-08 populated savings-ledger regression is fixed: goal detail is now
the root route in Transactions rather than a nested ScrollView. Local
API-backed iPhone 16 proof confirms the real row scrolls fully above its fixed
CTA (2 focused routes pass); the disposable wallet/transactions were cleaned
up. This is a UI composition issue, not a backend/API gap. The independent
feedback bubble collision is resolved with the approved shell dock; compact/full
verification and owner-authenticated visual acceptance remain separate gates.

2026-10-08 backend verification refresh: DB-backed tests initially exposed
that the local stage database was one additive migration behind source
(version 29 vs. required version 30). Applied existing migration `000030`
locally without reset/data loss; the stage DB now passes
`go test -race ./... -count=1` (265 tests, 16 packages). A fresh disposable DB
also passed and was removed. No production access or change occurred. Current
native unit/build evidence and the still-open feedback-bubble UI regression
are tracked in [validation](VALIDATION_MATRIX.md) and the [port audit](PORT-100-AUDIT.md).

2026-10-08 iOS release packaging now includes the 1024px AppIcon derived from
the PWA wallet mark. The project guard asserts the asset catalog wiring and
dimensions; a Release build and compiled `Assets.car` inspection verify the
icon is shipped. Feedback-dock collision, populated-state visual review and
device UAT remain open.

2026-10-08 native credit-entry category parity is implemented: the existing
credit action sheet switches in-place to the shared searchable hierarchy,
preserves its draft and returns on selection. The iPhone 16 API-backed flow
verified category-ID persistence and the existing entry/payment actions against
the isolated local stage API. Backend route, scope validation and payload are
already compatible; no backend or migration change is needed. See the
[wallet design](../design/pages/wallets/README.md),
[detail design](tickets/NATIVE-CATEGORY-PICKER-PARITY-DETAIL_DESIGN.md),
[validation](VALIDATION_MATRIX.md) and [port audit](PORT-100-AUDIT.md).

2026-10-08 notification mark-read UI proof is complete: the local-stage
authenticated simulator test loads one synthetic unread row, taps the native
read action and confirms persisted state through the owner-scoped API. The
fixture is deleted afterward; no public notification-create route or
production DB write was added. The temporary API is isolated on port 8081 and
Redis DB 15 because the existing port 8080 process uses the default local
`postgres` database. The configured DeepSeek text extraction and provider
tool-call wire probes pass with synthetic data; a Finance Assistant stage
send/history run also passes and persists usage metadata before full fixture
cleanup. The remaining audit gates are OCR/PDF proof (blocked because local
`OCR_API_KEY` and S3 credentials are missing) and authenticated pixel-level/
device UAT. All native API fixture helpers now default to the isolated stage
API (override via `MYPOCKET_TEST_API_BASE_URL`); a wallet create/edit UI test
passed against that API and left zero matching synthetic wallets after
teardown. The existing 8080 API was not modified.

2026-10-08 full-suite follow-up: after making the unread-notification fixture
repeatable, the complete sequential iPhone 16 unit + `LOCAL_API_UI` suite passes
51/51 with zero failures against the isolated stage API (1,730.041 seconds;
xcresult recorded in [validation](VALIDATION_MATRIX.md)). The exact synthetic
notification row was removed after the run and API 8081 stopped. This closes
the local automated-suite gate for this checkpoint, not authenticated device,
populated-data, production-provider or pixel-level owner acceptance.

2026-10-08 portfolio trade audit found native reading history from the
aggregate `summary.trades` field, which the backend does not populate. Native
now loads each asset's history through the existing owner-scoped trades route.
The simulator verified buy → updated position/history and fresh API state
(side, fractional quantity, unit price, fee) 1/1. The immutable synthetic
trade/asset was removed from the disposable stage database by exact owner and
asset ID; no API/schema change was made. See [validation](VALIDATION_MATRIX.md)
and [port audit](PORT-100-AUDIT.md).

2026-10-08 ordinary-ledger wallet scope now uses the web-matching centered
capsule directly under the header in native instead of the generic form
selector row below period controls. It is backed by DesignSystem selector/glyph
components and keeps wallet scope behavior intact. Native tests (129/129),
Release warnings-as-errors, API-backed simulator route/screenshot (1/1) and
base/project guards pass. Disposable stage fixtures were cleaned; API 8081 was
stopped and API 8080 left untouched. See [transaction screen](../design/pages/transactions/README.md),
[validation](VALIDATION_MATRIX.md), and [port audit](PORT-100-AUDIT.md).

2026-10-07 unified visual-port slice: owner requested the attached Stitch/Money
Lover-inspired UI to be ported to both native iOS and web, while preserving the
existing MyPocket API and all extended finance/AI/feedback features. The archive
is available at `/Users/dungxbuif/Downloads/stitch_my_pocket.zip` and its
`financial_clarity_system/DESIGN.md` tokens are now mirrored by both clients.
Shared reference cards/bases cover the balance, wallet, Money Insider, monthly
report and center-add hierarchy. The screen inventory and behavior mapping are
recorded in [STITCH-MY-POCKET](../design/references/STITCH-MY-POCKET.md).
Bounded native UI reruns and local API-backed sweeps now pass; remaining proof
is authenticated owner visual UAT plus live provider/device gates, not a
missing design input. The native login screen now follows the owner's later
password-only decision; its launch test proves the Google action/divider are
absent. The iPhone 15 Plus is visible to Xcode over the network, but device
install is waiting on an Apple Developer account in Xcode and an App Development
provisioning profile for `com.mypocket.ios`.

2026-10-08 core-flow checkpoint: native API-backed Simulator UI verifies
wallet create/update, wallet-detail transaction create/update, atomic transfer
create/delete, and report trend values from persisted eligible rows (4/4).
Evidence: [validation matrix](VALIDATION_MATRIX.md) and
[port audit](PORT-100-AUDIT.md). This does not close the full port goal or the
separate feedback-dock, visual owner-acceptance, and physical-device gates.

2026-10-05: owner approved a native SwiftUI port of the current frontend and
requested iOS Simulator-first validation. [NATIVE-IOS-01](../superpowers/specs/2026-10-05-native-ios-swiftui-design.md)
and its [implementation plan](../superpowers/plans/2026-10-05-native-ios-swiftui-port.md)
define the isolated `codex/native-ios-port` lane. Keep `app/` and the Expo
migration branch unchanged. No production deployment or production database
mutation is part of this phase. The first blocker to check is whether Xcode
has an installed iOS Simulator runtime.

2026-10-06 native parity audit fixed two presentation/input defects: wallet
detail month labels no longer expose interpolation source text, and Travel
Mode validates trimmed names plus optional calendar ranges before submission.
Both have regression tests and remain limited to the native client.

2026-10-06 native ledger audit: removed the incorrect all-time period from the
SwiftUI ledger, added account-local Monday–Sunday week navigation and matched
the web `Tiền vào`/`Tiền ra` cashflow card. Goal and credit specialized scopes
remain unchanged; owner visual UAT is still separate.

2026-10-06 native date audit: goal-wallet target dates now round-trip through
the account IANA timezone as calendar dates; simulator regression proof is
recorded in the validation matrix.

2026-10-06 native feedback audit: the floating feedback trigger is hidden for
one rendered frame before the automatic screenshot is captured, preventing
the control from appearing in its own attachment. [NATIVE-FEEDBACK-BUBBLE-REDACTION](bugs/NATIVE-FEEDBACK-BUBBLE-REDACTION.md)
is regression_verified; the dedicated UI test and full simulator gate pass.

2026-10-06 final simulator/provider pass: the booted iPhone 16 Simulator is
green at 65/65 native tests and 17/17 signed API-backed UI tests. Backend
race/vet is green. The configured DeepSeek-V4-Flash S3 → OCR Base64 → LLM
probe is green at 5/5 cases and 24/24 semantic fields; receipt images now
default to expense classification unless explicit income/refund evidence is
present. Physical device install/signing and authenticated staging/production
remain external gates. The native Google login path was subsequently removed
per the owner's migration decision; backend/web OAuth remains separate.

## Current Owner Direction

2026-09-24 wallet/ledger UI follow-up: savings detail has an existing goal/progress spec; Travel Mode is still an event-linkage draft and not a new wallet type. [UI-LEDGER-WEEK](tickets/UI-LEDGER-WEEK-DETAIL_DESIGN.md) is in_review after owner correction: basic uses the same Week/Custom summary/list UI as `Tổng cộng`, filtered by wallet; goal shows complete savings history, and provisional credit remains read-only. Basic selection and week navigation are implemented and verified on the local Chrome page; goal selection/mobile visual UAT remain open. The web credit statement/payment contract remains a separate product gap; the native port now has a tested credit route and must not be regressed. No deployment has been performed for this slice.

2026-09-23: owner requires AI entry to suggest reviewable drafts, auto-merge clear repeated screenshot rows and prefill inferred/default wallets rather than refusing the batch. [Review-first correction](bugs/AI-ENTRY-REVIEW-FIRST-DETAIL_DESIGN.md): in_review, regression_verified locally. Proposal count is no longer capped in parser/usecase/repository; only provider response/transport envelopes remain. Nine stored OCR attachments yield 30 drafts; held-out overlap/partial-row and 31-draft tests pass. Go tests/race/build pass and local API restarted. Next: owner upload/review UAT with a new request; do not claim all source rows reconciled or production deployed.
2026-09-23: diagnostics/usage follow-up adds privacy-safe AI stage logs, optional internal model-usage persistence (`AI_STORE_USAGE`, enabled by default), explicit `user_instruction` filtering guidance, and a user-isolation audit. Streaming is deliberately deferred until an async/polling contract is separately designed; current JSON extraction remains bounded at 180s model/210s overall.

2026-09-22 follow-up: detailed [technical instructions](../superpowers/plans/2026-09-22-finance-assistant-technical-guide.md) accompany the V1 plan. The local implementation now has query/history/tools/JWT/API-key JSON/overview/UI, persisted advisor-event replay over authenticated SSE and best-effort Redis audit proof; durable audit delivery and browser/provider gates remain open.

2026-09-22 latest turn: owner requested implementation of a separate comprehensive Finance Assistant tab. [AI-ADVISOR-01](tickets/AI-ADVISOR-01-DETAIL_DESIGN.md) separates current one-shot AI entry from persistent advisory chat, with a local V1 read-only slice and remaining release gates. Feedback → Fix → Changelog is locally wired; its browser/production proof remains separate. Public third-party advisor launch depends on Redis-audited provider/browser/deployment evidence; local user API-key authentication is now implemented, not Feedback's service token.

2026-09-21 latest UI follow-up: follow the Money Lover AI entry layout with shared composer/result bases while keeping explicit edit/remove/save-one/save-all behavior. Remove the old transaction group list and reuse BaseCategoryTree selection mode across transaction and budget group pickers. [UI-FORMS-03](tickets/UI-FORMS-03-DETAIL_DESIGN.md) is active; no automatic ledger writes are introduced by the visual reference.

Earlier 2026-09-22 AI follow-up: owner approved AWS SDK Go v2 for S3 presigning. [BUG-001](bugs/BUG-001-s3-presigned-get-signature.md) is verified: private S3 readback and live OCR pass. The initial JSON-object-mode evaluation scored 0/15; the later strict JSON Schema rerun and current status are recorded below and in validation.

2026-09-22 LLM follow-up: strict OpenAI-compatible JSON Schema output fixed the Qwen extraction evaluation (synthetic 5/5 cases, 24/24 fields); current backend sends optional wallet descriptions as bounded untrusted context. Keep AI-ENTRY-01 in review pending owner UAT. Owner also requested future provider/model selection with visible, sourced prices; [AI-ENTRY-03](tickets/AI-ENTRY-03-PROVIDER-SELECTION.md) and its draft design capture this for review only. No extra provider or billing integration is authorized.

2026-09-22 AI usage follow-up: owner clarified there is no user usage limit at this time. [AI-USAGE-01](tickets/AI-USAGE-01-DETAIL_DESIGN.md) records the decision; the current implementation should not enforce a per-user AI/OCR request cap. Future cost consent, pricing, and usage-budget choices stay in [AI-ENTRY-03](tickets/AI-ENTRY-03-PROVIDER-SELECTION.md).

2026-09-21 implementation follow-up: owner explicitly requested the hold-Add AI input/review-list slice. [AI-ENTRY-01](tickets/TICKET-09-01-ENTRY-DETAIL_DESIGN.md) records that approval and implementation. Real extraction fails strict output-schema validation; private attachment lifecycle was subsequently delivered under AI-ENTRY-02 and remains in browser UAT. Broader Q&A/paired transfer/hũ are not claimed delivered by this slice. This supersedes the earlier plan-only scheduling note below for entry review scope only.

2026-09-21: current task is assessment and planning for the two AI flows, requested for owner review. [DESIGN-09-AI](tickets/TICKET-09-DETAIL_DESIGN.md) is `in_review`; no implementation approval inferred. Proposed sequence: shared transfer/confirmation foundation → text input → OCR/multi-image reconciliation → read-only Q&A → pilot UAT. Jar APIs remain a linked independent slice. Small task exemption: yes for docs-only plan authoring. Reason: review artifact without runtime changes. Impact checked: API=no, DB=no, Security=no, Runtime=no, Standards=no.

2026-09-20 latest: owner approved savings continuation and requested no mock data in screens. [API-SCREENS-01](tickets/API-SCREENS-01-DETAIL_DESIGN.md) delivers budget explicit-date API/persistence/progress, mounted mock removal, savings catalog/history and error parsing; review pending. [Savings](tickets/TICKET-06-01-DETAIL_DESIGN.md) external-entry clarification resolved, no counterpart required. The shared managed-wallet transfer editor is now implemented in web and native; remaining work is owner visual/device UAT. Recurring budget roadmap remains partial. Historical pending-select and counterpart questions below no longer schedule work.

2026-09-22: continue approved [CORE-03](tickets/CORE-03-TIME-JARS-MONTH-DETAIL_DESIGN.md) timezone/jars/month screens through reconciliation and owner UAT. Implementation and automated checks are present; do not mark complete until migration/API/UI behavior is tested by the owner. Owner also requested a dedicated cron worker sharing backend code, with recurring transactions and month-end report/close as examples. [WORKER-01](tickets/WORKER-01-cron-service.md) is captured as high-risk draft; detail design is gated on report artifact semantics and recurring-job edge rules.

2026-10-08 wallet management parity: native now matches the web's included/excluded groups, included-only aggregate, Sửa/Xong mode, row-to-edit flow, confirmed API deletion, add/service actions, and preserves the native Chi tiết extension. API-backed simulator test exposed and fixed persistence of explicit `is_in_total=false`; schema/API contract is unchanged. `go test ./...`, 130 native unit tests, API UI 1/1 (including persisted deletion), Release warnings-as-errors and base/project guards pass. Owner visual/device acceptance remains pending.

Active: TICKET-06-01 in_progress, [design/proof](tickets/TICKET-06-01-DETAIL_DESIGN.md). Owner authorized savings UI implementation from five references. Goal create/date/details, common category picker and managed-wallet transfer editor are implemented; authenticated visual/device acceptance remains pending. UI-WALLET-02 selector layout, grouped management list and create BaseSelect are implemented; full acceptance pending.

Latest docs normalization: canonical wallet screen now defines list/create/edit, BaseSelect-only type choice during creation and per-type gaps. UI-WALLET-02 remains in_review for authenticated visual/browser UAT; implementation includes the existing-wallet selection and downstream scope/filter contract. Documentation changes do not authorize new API/schema scope.

Current priority: [UI-WALLET-02](tickets/UI-WALLET-02-DETAIL_DESIGN.md), `in_review`: complete authenticated owner visual/browser and physical-device acceptance for normalized Add Wallet and Wallet Selector references, grouped wallet management, base composition, Add Wallet form/type selection and existing-wallet scope/filter flow. Automated local-stage API-backed behavior passes; owner visual review remains pending. Existing-wallet selection/filter behavior is implemented, not a planned downstream slice.

Wallet UI follow-up: owner requests no note field in Add Wallet. Implemented in shared WalletEditorForm; in_review. Small task exemption: yes. Reason: owner-directed removal of optional create-form field. Impact checked: API=no, DB=no, Security=no, Runtime=no, Standards=no. Reuses FormField/BaseTextInput; existing edit data preserved. Proof: validation matrix; release: changelog; design: TICKET-01-02-DETAIL_DESIGN.md.

UI-EMPTY-01 follow-up includes wallet empty messages in Overview and wallet management; retains `in_review` pending visual acceptance.

2026-09-20: owner reports the bugs they tested are OK and asks to continue implementation. [UI-EMPTY-01](tickets/UI-EMPTY-01.md) is `in_review`: transaction empty messages now use a borderless shared base variant; automated design/build checks passed, owner visual review pending. This does not close unimplemented receipt/jar/transfer/credit scope. Next product slice: prepare transfer/adjustment detail design for review.

Latest request 2026-09-13: normalize design to Markdown contracts, add automated base-first checks and refactor the existing frontend. [UI-BASE-01](tickets/UI-BASE-01-DETAIL_DESIGN.md), from [FB-002](FEEDBACK_LOG.md), supersedes the earlier screen-removal proposal. Ledger remains the next product slice after this UI foundation work.

Naming đã chốt: bảng tài khoản là `user`. Khi triển khai migration, rename bảo toàn dữ liệu và đổi GORM mapping đồng bộ theo [ERD](../architecture/ERD.md); hiện chỉ cập nhật thiết kế.

Quản lý nhóm [TICKET-01-03](tickets/TICKET-01-03-tong-vi-danh-muc.md) đã hoàn tất: catalog system và nhóm cá nhân, cây cha–con, create/edit/delete cá nhân, và chọn ví áp dụng. Tiếp theo là giao diện ledger cơ bản; không đưa Reports/quick-add vào runtime trước khi có API.

Ưu tiên hiện tại: review [DESIGN-01-02](tickets/TICKET-01-02-DETAIL_DESIGN.md) cho quản lý ví trên branch `feature/wallet-management`. Đã chốt xoá thực và trùng tên; nghiên cứu Money Lover xác nhận adjustment tạo giao dịch mới. Bộ nhóm mặc định dùng lại catalog app cũ. Các quyết định này thay ghi chú chờ chọn hành vi xoá ở bản trước; chưa duyệt migration/implementation ví.

Review the complete contract and its [11 parent / 31 child BA tickets](tickets/README.md). The owner requested concise business-language tickets; all are `draft`, without an implementation phase or technical plan. The ticket list covers REQ-01 through REQ-18; common quality rules apply across the groups. Existing queue rows below remain historical context and do not override this review focus.

Documentation checks and remaining product proof are recorded in [VALIDATION_MATRIX.md](VALIDATION_MATRIX.md). Standards now live at the required `docs/standards/` location, with their existing content preserved.

## Current Business Ticket Queue

2026-11-10: [TICKET-06-04](tickets/TICKET-06-04-vay-cho-vay.md) đã port
obligation backend/API/MCP và đang `in_review`. Native UI, Assistant proposal,
phân tách lãi và quy tắc report/hũ vẫn xếp hàng; production migration/release
không thuộc thay đổi source này.

| Group | Review item | Status |
| --- | --- | --- |
| TICKET-01 | [Tài khoản, ví và danh mục](tickets/TICKET-01-tai-khoan-va-vi.md) | draft |
| TICKET-02 | [Giao dịch](tickets/TICKET-02-giao-dich.md) | draft |
| TICKET-03 | [Budget](tickets/TICKET-03-budget.md) | draft |
| TICKET-04 | [Hũ chi tiêu](tickets/TICKET-04-hu-chi-tieu.md) | draft |
| TICKET-05 | [Định kỳ và du lịch](tickets/TICKET-05-dinh-ky-du-lich.md) | in_review |
| TICKET-06 | [Tiết kiệm, tín dụng và nợ](tickets/TICKET-06-tiet-kiem-tin-dung-no.md) | in_review |
| TICKET-07 | [Báo cáo và tổng kết](tickets/TICKET-07-bao-cao-tong-ket.md) | draft |
| TICKET-08 | [Danh mục tài sản](tickets/TICKET-08-danh-muc-tai-san.md) | draft |
| TICKET-09 | [Trợ lý AI](tickets/TICKET-09-tro-ly-ai.md) | draft |
| TICKET-10 | [Kết nối công cụ](tickets/TICKET-10-ket-noi-cong-cu.md) | draft |
| TICKET-11 | [Sử dụng và dữ liệu](tickets/TICKET-11-su-dung-du-lieu.md) | draft |

Group numbering is for navigation, not an assigned implementation priority. Each parent links to its children and the relevant product requirements.

The backlog decides what should be worked on next. It does not replace tickets, bugs, requirements, phases, detail designs, or verification artifacts.

## Queue Rules

- Backlog order MAY change at runtime based on priority, severity, dependency, or new information.
- Bugs MAY preempt feature tickets when severity or user impact is higher.
- New requirements MAY enter the backlog before they become requirements docs, phases, or tickets.
- Maintenance and framework work MAY appear in the same queue as product work.
- The active queue focus MUST be reflected in `docs/CONTEXT.md`.
- Do not process all tickets before bugs by default; process the highest-priority queue item that is ready and appropriately scoped.

## Intake Rules

- Keep each item short and actionable.
- Link to source context, requirement, phase, ticket, bug, or decision when available.
- Classify each item by lane: `tiny`, `normal`, `high-risk`, or `blocked`.
- Promote non-tiny backlog items into a requirement slice, phase, ticket, or bug before execution.
- Do not execute directly from backlog unless the item is clearly tiny and records a small-task exemption.
- High-risk items require detail design approval before implementation.
- Blocked items must record the missing decision, dependency, or input.

## Lane Guide

| Lane | Use When | Required Next Artifact |
| --- | --- | --- |
| tiny | Low-risk docs/copy/naming/narrow edits with no contract or runtime impact | Backlog row may be enough with small-task exemption |
| normal | Bounded story-sized work, bug fix, or maintenance task | Ticket or bug |
| high-risk | Auth, authorization, data, security, public contract, external provider, migration, major dependency, or multi-domain impact | Ticket/bug plus detail design and approval |
| blocked | Work cannot proceed because input, decision, dependency, or environment is missing | Blocker note and owner |

## Risk Flags

Mark risk flags in the `Risk Flags` column when relevant:

- Auth
- Authorization
- Data model
- Migration/data loss
- Audit/security/privacy
- External system/provider
- Public contract/API
- Existing behavior
- Weak proof
- Multi-domain
- Deployment/runtime
- Standards change

## Items

| Rank | ID | Type | Lane | Title | Priority | Status | Links | Risk Flags | Next Artifact | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| active | FINANCE-ASSISTANT-SERVICE-20261110 | product/operations | high-risk | External memory-enabled Finance Assistant with multi-channel adapters | Owner approved/implement | release_blocked | [Detail design](tickets/FINANCE-ASSISTANT-SERVICE-20261110-DETAIL_DESIGN.md), [ADR](../decisions/ADR-030-external-finance-assistant.md), [API](../architecture/FINANCE_ASSISTANT_API.md), [Runbook](../operations/FINANCE_ASSISTANT_SERVICE.md), [Integration verification](INTEGRATION-VERIFICATION-20261117.md) | Auth, Authorization, Data model, External provider, Privacy, Deployment/runtime | Rotate exposed Telegram token; merge; verify protected release prerequisites; owner creates one `prod-<semver>` tag | Local implementation and code/integration verification complete: 87 Python tests plus 3 disposable PostgreSQL integration tests, Go/native regression and backup/restore drill; no production deployment, live provider/Telegram probe or UAT claim. |
| done | OPS-API-ONLY | operations | high-risk | Route production host to API and stop deployed web UI | Owner approved | done | [Design and rollout](tickets/OPS-API-ONLY-DETAIL_DESIGN.md), [Runbook](../operations/DEPLOYMENT.md) | Deployment/runtime, Existing behavior | None; restore web only on explicit owner request | API 1/1, worker 1/1, web 0/0; public health/docs 200; root no longer serves web UI. |
| active | AI-ADVISOR-01 | product | high-risk | Dedicated Finance Assistant: persistent chat, semantic tools and interactive cards | Owner Implement | implemented_local_in_review | [Design](tickets/AI-ADVISOR-01-DETAIL_DESIGN.md), [V1 plan](../superpowers/plans/2026-09-22-finance-assistant-v1.md), [Page](../design/pages/finance-assistant/README.md), [User keys](tickets/TICKET-10-01-quan-ly-api-key.md) | Authorization, Data model, Public contract/API, External system/provider, Multi-domain | Configured-provider browser proof, physical UAT and protected release | Advisor query/tools, typed proposals, async recovery, owner-scoped by-request lookup, replay-only SSE, cancellation/lease fencing, history reset/retention, audit outbox and fact-bundle transaction drilldown are implemented and regression-tested. Public release/provider/device gates remain open. |
| historical | UI-FORMS-03 | product | normal | Prior web form consolidation (not active native implementation authority) | Owner request | in_review | [Historical design](tickets/UI-FORMS-03-DETAIL_DESIGN.md), [Current native Assistant](../design/pages/assistant/README.md), [Native reconciliation](tickets/NATIVE-RECONCILIATION-20261015.md) | Existing behavior, Weak proof | Use current native plan/owner UAT | Retain old proof, but use the app's own native base guideline and current screen contracts; no archived web maintenance |
| active | AI-ENTRY-01 | product | high-risk | Hold Add → AI input → edit/approve/reject list | Owner request | in_review | [Design/proof](tickets/TICKET-09-01-ENTRY-DETAIL_DESIGN.md), [ADR-005](../decisions/ADR-005-ai-entry-review.md) | External system/provider, Authorization, Weak proof | Owner UAT with live app; expand evaluation beyond synthetic cases | Production path now uses strict JSON Schema; live synthetic benchmark 5/5, 24/24 fields. Human review of real proposals remains required; no auto-approval. |
| active | AI-ENTRY-02 | product | high-risk | One-shot AI batch, OCR-first PDF and private S3 transaction attachments | Owner request | in_progress | [Design](tickets/AI-ENTRY-02-BATCH-ATTACHMENTS-DETAIL_DESIGN.md), [Bug](bugs/BUG-001-s3-presigned-get-signature.md), [ADR-007](../decisions/ADR-007-aws-s3-presigning.md), [Stateless spec](../superpowers/specs/2026-09-21-stateless-ai-entry-design.md), [Plan](../superpowers/plans/2026-09-21-ai-batch-attachments.md) | External system/provider, Deployment/runtime, Weak proof | Finish browser attachment/download UAT | Live synthetic S3→OCR→LLM pipeline passes; browser download and owner attachment UAT remain. |
| active | CORE-03 | product | high-risk | Account timezone, Hũ, and automatic monthly overview/note | Owner-approved design | in_progress | [Design](tickets/CORE-03-TIME-JARS-MONTH-DETAIL_DESIGN.md), [Plan](../superpowers/plans/2026-09-22-timezone-jars-month.md), [Timezone](tickets/TICKET-01-01-thiet-lap-ca-nhan.md), [Jars](tickets/TICKET-04-hu-chi-tieu.md), [Month](tickets/TICKET-07-04-tong-ket-thang-ai.md), [ADR-008](../decisions/ADR-008-account-timezone-and-calendar-dates.md) | Data model, Migration/data loss, Public contract/API, Authorization, Multi-domain | Owner UAT: timezone edit, jar CRUD/assignment/history, month note and boundary behavior | Migrations 13–15, APIs/screens and automated checks are implemented; owner UAT and final docs review remain. |
| active | TICKET-02-02 | product | high-risk | Implement atomic internal transfer between wallets | Owner request | in_review | [Design](tickets/TICKET-02-02-TRANSFER-DETAIL_DESIGN.md), [Transaction page](../design/pages/transactions/README.md), [API reference](../architecture/API.md) | Data model, Public contract/API, Authorization, Existing behavior | Owner visual UAT | Migration 000016, endpoint, handler/PostgreSQL tests, integrated roundtrip, real Chromium Quick Add E2E, and API-backed native create/edit/delete pair proof pass. Current PATCH keeps source/destination fixed and updates both legs' amount/date/note; native edit selectors now communicate that constraint. Owner sign-off remains. |
| active | TICKET-02-03 | product | normal | Lookup, edit, delete, duplicate and bulk transaction operations | Owner request | implemented_local_in_review | [Ticket](tickets/TICKET-02-03-tra-cuu-sua-xoa.md), [Transaction page](../design/pages/transactions/README.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Weak proof | Owner visual/UAT; decide transfer-fee and linked-row correction semantics separately | Wallet/time/category lookup, ordinary edit/delete, safe duplicate draft and truthful all-or-nothing bulk result display are implemented locally. Transfer pairs, credit/adjustment rows and portfolio correction remain on dedicated contracts. |
| future | WORKER-01 | framework | high-risk | Dedicated cron worker sharing backend domain code | Owner request | draft | [Ticket](tickets/WORKER-01-cron-service.md), [Recurring](tickets/TICKET-05-02-giao-dich-den-ky.md), [Monthly](tickets/TICKET-07-04-tong-ket-thang-ai.md), [CORE-03](tickets/CORE-03-TIME-JARS-MONTH-DETAIL_DESIGN.md) | Data model, Multi-domain, Deployment/runtime, Weak proof | Decide live/rebuildable report vs persisted month-end artifact and recurring catch-up rules; then owner review detail design | Intake only; no scheduler, schema, dependency, or runtime changes approved. |
| future | AI-ENTRY-03 | design | high-risk | Select AI provider/model with transparent price and data sharing | Owner request (future) | draft | [Ticket](tickets/AI-ENTRY-03-PROVIDER-SELECTION.md), [Draft design](tickets/AI-ENTRY-03-PROVIDER-SELECTION-DETAIL_DESIGN.md), [AI-ENTRY-01](tickets/TICKET-09-01-ENTRY-DETAIL_DESIGN.md) | External system/provider, Privacy, Pricing, Public contract/API | Owner review of credential ownership, selection scope, providers and cost-consent policy | Design-only request; do not onboard providers, change credentials or incur new provider charges until separately approved. |
| review | DESIGN-09-AI | design | high-risk | Review feasibility and plan for two AI flows | Owner request | in_review | [Plan](tickets/TICKET-09-DETAIL_DESIGN.md), [AI tickets](tickets/TICKET-09-tro-ly-ai.md) | Data model, External system/provider, Authorization, Public contract/API | Owner design review | Plan only; T0–T7 and jar dependency are proposed, not executed |
| 0 | UI-BASE-01 | framework | high-risk | Normalize design specs, enforce base-first and refactor UI | High | done | [Design](tickets/UI-BASE-01-DETAIL_DESIGN.md), [Proof](tickets/UI-BASE-01-VERIFICATION.md), [ADR](../decisions/ADR-002-design-contract-enforcement.md) | Standards change, Existing behavior | Next UI slice follows base contract | Build, regression checks and shared browser acceptance passed; product contracts preserved |
| 1 | BL-001 | product | normal | Edit Financial Clarity design into implementation-ready source of truth | High | done | `design/system/DESIGN.md`, `design/INDEX.md` | Existing behavior | Docs review | Historical design consolidation retained as evidence. Current visual authority is the app's native base guideline/screen registry and owner-approved palette, not a third-party clone target. |
| 2 | BL-006 | maintenance | tiny | Align center create button within bottom navigation | Low | done | `app/src/atomic/organisms/BottomNavigation.tsx` | Existing behavior | Not required | Small task exemption: yes. Reason: one shared CSS positioning change; impact checked: API=no, DB=no, Security=no, Runtime=no, Standards=no. TypeScript and browser visual check passed. |
| 3 | BL-005 | product | high-risk | Implement wallet management | High | in_review | [Ticket](tickets/TICKET-01-02-quan-ly-vi.md), [Design](tickets/TICKET-01-02-DETAIL_DESIGN.md), [Proof](tickets/TICKET-01-02-VERIFICATION.md) | Data model, Migration/data loss, Public contract/API, Authorization | Human review or next credit/adjustment slice | Core CRUD, derived balances, delete impact and basic/goal/credit creation passed Go, PostgreSQL and Chrome UAT; statement and adjustment behavior remain separate. |
| 4 | BL-007 | product | high-risk | Implement basic income/expense ledger | High | in_review | [Ticket](tickets/TICKET-02-01-ghi-thu-chi.md), [Design](tickets/TICKET-02-01-DETAIL_DESIGN.md), [Proof](tickets/TICKET-02-01-VERIFICATION.md), [UI spec](../design/pages/transactions/README.md) | Public contract/API, Authorization, Multi-domain | Human review or receipt/jar follow-up | Real create/list/edit/delete UI and wallet/category rules are verified; receipts/OCR and jar assignment remain outside this slice. |
| done | BL-003 | integration | normal | Implement receipt OCR adapter | Medium | done | `docs/architecture/OCR_API.md`, `docs/architecture/INTEGRATIONS.md`, `tickets/AI-ENTRY-02-BATCH-ATTACHMENTS-DETAIL_DESIGN.md` | External system/provider, Public contract/API, Data model | Production/provider UAT remains a separate gate | Image Base64 and PDF private-presign adapters, wait-mode/queued fallback, owner-scoped persistence and review-first proposals are implemented and covered by Go tests; no client-side credential exposure. |
| done | BL-004 | framework | normal | Finalize first project-specific standards | Medium | done | `docs/standards/` | Standards change | Keep standards synchronized with future architecture changes | Human-maintained code, docs, testing, validation, workflow, debugging and quality-bar standards are present and enforced by repository guards. |
| done | NATIVE-FEEDBACK-BUBBLE-REDACTION | bug | tiny | Exclude the floating feedback trigger from captured feedback screenshots | High | done | [Bug](bugs/NATIVE-FEEDBACK-BUBBLE-REDACTION.md), [Phase](phases/PHASE-002-native-ios-swiftui.md), [Validation](VALIDATION_MATRIX.md), [Release](../releases/CHANGELOG.md) | Existing behavior, Weak proof | None; retain regression test | Simulator regression passes; no API or schema change. |
| done | NATIVE-FEEDBACK-BUBBLE-COLLISION | bug | normal | Prevent floating feedback button from covering Account content | High | done | [Port audit](PORT-100-AUDIT.md), [Validation](VALIDATION_MATRIX.md), [Visual capture plan](../superpowers/plans/2026-10-07-native-authenticated-visual-capture.md) | Existing behavior | None; retain focused regression | API-backed iPhone 16 test reproduced and then verified the fix; Account security explanation wraps before the bubble while global feedback remains available. |
| done | NATIVE-WALLET-ROW-PARITY | bug | normal | Match native wallet-selection rows to Stitch/web anatomy | High | done | [Port audit](PORT-100-AUDIT.md), [Wallet contract](../design/pages/wallets/README.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Weak proof | Continue to next pixel-parity gap | Shared row base stacks title and balance, marks selected scope, and keeps native Chi tiết compact on the same row; API-backed iPhone 16 regression passes. Goal/credit extra values remain intact. |
| done | NATIVE-WALLET-AGGREGATE-GLYPH | bug | tiny | Use the approved globe/teal glyph for wallet aggregate | High | done | [Port audit](PORT-100-AUDIT.md), [Wallet reference](../design/references/wallet-selector/README.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior | Continue to next pixel-parity gap | API-backed iPhone 16 regression distinguishes aggregate from an individual basic wallet; only presentation changed. |
| done | NATIVE-CATEGORY-EDITOR-PARITY | product | normal | Match native category create/edit route and applicable-wallet layout to web/Stitch | Owner request | done | [Audit](PORT-100-AUDIT.md), [Page spec](../design/pages/account-groups/README.md), [Ticket](tickets/TICKET-01-03-tong-vi-danh-muc.md), [Detail design](tickets/NATIVE-CATEGORY-EDITOR-ROUTE-DETAIL_DESIGN.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Shared component, Backend contract | Continue category list/filter audit; visual device sign-off remains part of overall port | Dedicated editor and visible shared checkbox rows are implemented. iPhone 16 API test covers create/scope/readback/filter/rename/delete. It caught and fixed `wallet_i_ds` vs `wallet_ids`; backend create now persists category and owner-validated wallet links atomically. No public API/schema/migration change. |
| done | NATIVE-LIST-FEEDBACK-BUBBLE-COLLISION | bug | normal | Keep the global feedback bubble from covering native list actions | PORT-100 screenshot audit | done | [Bug](bugs/NATIVE-LIST-FEEDBACK-BUBBLE-COLLISION.md), [Dock detail design](tickets/NATIVE-FEEDBACK-BUBBLE-DOCK-DETAIL_DESIGN.md), [Implementation plan](../superpowers/plans/2026-10-12-native-feedback-dock.md), [Port audit](PORT-100-AUDIT.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Weak proof, Shared component | Finish compact-device/full verification; keep authenticated owner visual acceptance in the broader port UAT | Fixed with shared 60pt shell dock and bounded/clipped route viewport. Focused default-device geometry/reachability and modal clearance pass; compact/full gates are recorded separately. No backend/API change. Overall native-port goal remains active. |
| done | NATIVE-FEEDBACK-RIGHT-DOCK | bug | tiny | Dock feedback bubble on the simulator's right edge without shifting content | Owner feedback | done | [Bug](bugs/NATIVE-FEEDBACK-RIGHT-DOCK-20261015.md), [Base components](../design/system/BASE_COMPONENTS.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Shared component, Weak proof | Physical-device visual acceptance remains part of the broader native port UAT | Shared layout now computes a stable trailing-edge overlay; focused geometry/UI tests pass and no API/schema/runtime change was made. |
| review | NATIVE-CATEGORY-TREE-PARITY | product | normal | Match category management and selection trees to Stitch/web | Owner request | in_review | [Audit](PORT-100-AUDIT.md), [Category page spec](../design/pages/account-groups/README.md), [Base tree spec](../design/molecules/category-tree/README.md), [Validation](VALIDATION_MATRIX.md), [Detail design](tickets/NATIVE-CATEGORY-TREE-PARITY-DETAIL_DESIGN.md), [Editor route design](tickets/NATIVE-CATEGORY-EDITOR-ROUTE-DETAIL_DESIGN.md), [Picker design](tickets/NATIVE-CATEGORY-PICKER-PARITY-DETAIL_DESIGN.md), [Archive spec](../superpowers/specs/2026-10-08-category-archive-design.md) | Existing behavior, Shared component, Weak proof, Public contract/API | Owner populated-data/device visual acceptance | Native management, transaction, budget, recurring and credit-entry selectors use shared hierarchy/search bases. Archive/restore and inactive assignment validation are implemented across backend/web/native; migration and HTTP→PostgreSQL tests verify rejected new assignments, preserved transaction/budget/recurring references, existing recurring execution, and restore. Picker labels/ghost action and persistence regressions pass; only owner visual/device UAT remains. |
| done | NATIVE-ASSISTANT-CARD-DENSITY | bug | tiny | Bound native assistant result-card rows to web limits | High | done | [Audit](PORT-100-AUDIT.md), [Page spec](../design/pages/finance-assistant/README.md), [Plan](../superpowers/plans/2026-10-07-native-assistant-card-parity.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Weak proof | Keep total metadata independent from visible prefix | Transactions show 5; wallet/goal/budget/jar show 8, matching web. No API/schema change. |
| in_review | NATIVE-API-KEY-COPY | bug | tiny | Add a safe, accessible copy action for the one-time API key secret | Owner feedback | in_review | [Ticket](tickets/TICKET-10-01-quan-ly-api-key.md), [Detail design](tickets/API-KEY-COPY-DETAIL_DESIGN.md), [Account spec](../design/pages/account-settings/README.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Weak proof | Owner review on iPhone; resolve Xcode signing account/profile before install | Shared MP bases reused; 150 unit tests and API-backed copy-confirmation UI test pass. No API/schema change. Release notes await owner approval. |
| in_progress | NATIVE-MOBILE-FEEDBACK-20261013 | integration | high-risk | Audit and fix remaining production feedback on iOS native only | Owner “fix hết feedback khác” | in_progress | [Ticket/design](tickets/NATIVE-MOBILE-FEEDBACK-20261013.md), [Validation](VALIDATION_MATRIX.md), [Port audit](PORT-100-AUDIT.md) | Existing behavior, Weak proof, Security/auth, Shared component | Fixed wallet-name repetition and propagated privacy masking; continue audit against each report; do not change logout/ledger semantics without evidence and regression tests | Native-only scope; latest authenticated production audit contains 48 open records, while owner/device UAT and release acceptance remain open. Release notes await owner approval. |
| done | NATIVE-AI-ENTRY-UNCERTAIN-RETRY | bug | normal | Recover ambiguous native AI-entry submissions without duplicate POSTs | PORT-100 API parity audit | done | [Bug/design](bugs/NATIVE-AI-ENTRY-UNCERTAIN-RETRY.md), [Assistant page](../design/pages/assistant/README.md), [API guidance](../architecture/API.md), [Validation](VALIDATION_MATRIX.md) | Existing behavior, Weak proof | Continue with the next unblocked port gap | iOS retains request ID and draft after uncertain transport/5xx outcomes, locks resubmission and uses GET recovery; GET 404 permits explicit retry. 146 unit + isolated recovery UI test, Release and base/project guards pass; no API/schema change. |
