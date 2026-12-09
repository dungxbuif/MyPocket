# Transactions — list and basic income/expense editor

## Web detail fields — implemented locally 2026-12-10

The [web detail design](../../../work/tickets/WEB-TRANSACTION-DETAILS-20261210-DETAIL_DESIGN.md)
maps native **Với** and **Địa điểm** to the existing `TransactionFields`
**Thêm chi tiết** section: `SurfaceCard`, `FormField`, `BaseTextInput`,
`BaseButton` and `StatusMessage`. The form opens this section for existing
rows with values, uses the server `transaction_details_v1` capability,
preserves fields by omission on untouched edit, and clears with `[]`/`null`.
Create, duplicate, frozen outbox body, receipt and pending projection now
agree in the local implementation. `remind_at` is shown as a read-only
account-local fact until per-transaction browser delivery exists; editing
ordinary fields preserves it by omission. Missing/invalid capability keeps
people/place read-only and retains their stored values. Local Chromium and
pure contracts pass 11/11; live API UI and host UAT remain open.

## Existing-row Travel link parity — implemented locally 2026-12-10

The web transaction editor selects a trip for a new ordinary transaction. The
[manual link design](../../../work/tickets/WEB-TRAVEL-MANUAL-LINK-20261210-DETAIL_DESIGN.md)
also adds a separate **Chuyến đi** action for fresh, server-backed income/expense
rows only. It offers no trip and wallet-applicable owner trips, including
ended/completed ones. Provisional queued rows, pending edits/deletes, cached
snapshots, transfer/adjustment/credit rows cannot write a Travel link. This
action uses versioned `transaction.travel` with a frozen key/body, checks the
receipt and refreshes the ledger; it is separate from ordinary Save and
online-only. The ordinary update body still omits `travel_event_id`. Local
root-page Chromium 11/11 and pure service contract pass; real API and host UAT
remain open.

## Ordinary native draft safety — in review, 2026-11-02

`TransactionEditorView` snapshots type, amount text, note, wallet, category, jar,
report inclusion and date after initial wallet/category normalization and before
asynchronous jar loading. Cancel and the available AI-entry action close directly
when unchanged; a changed draft opens shared `mpConfirmDialog` with
“Bỏ thay đổi chưa lưu?”, “Bỏ thay đổi” and “Tiếp tục nhập”. Staying preserves the
fields; confirming invokes the selected Cancel or AI destination. Swipe dismissal
is disabled while dirty or saving; exit handlers also refuse exits during saving.

The shared `MPEditorScaffold` disables header, fields and footer actions while
busy. Validation/save errors use `MPStatusMessage` above the pinned Save action
(`transaction-save-error`); entered data stays intact. Save shows “Đang lưu…”
while pending, clears the previous error when a valid submission starts and keeps
the existing success callback. No autosave or durable draft storage is added.
Transfer, credit and other specialized editors are outside this dirty-draft slice.

[Design](../../../work/tickets/TRANSACTION-DRAFT-SAFETY-20261102-DETAIL_DESIGN.md)
and [validation](../../../work/VALIDATION_MATRIX.md#ordinary-transaction-draft-safety--2026-11-02):
build-for-testing passes, two focused UI scenarios are compiled but NOT EXECUTED
by owner preference, and runtime/device UAT is OPEN. The MainTabView base-guard
failure recorded at that checkpoint was subsequently resolved by the report
integration's shared fullscreen wrapper. Broader transaction acceptance remains open.

## Native daily-money loop integration — 2026-10-26

Task 3 composes the completed ordinary-ledger search and all high-frequency
transaction surfaces from the shared reference foundation. The feature owns
filter/search/editor/detail state and finance actions; the design system owns
canvas, grouped surfaces, row insets, inset separators, headers, scroll regions
and pinned footer geometry.

| Surface | Shared composition | Behavior kept unchanged |
| --- | --- | --- |
| Aggregate/basic ledger | `MPScreenHeader`, `MPWalletScopeSelector`, `MPSegmentedControl`, `MPWeekNavigator`, `MPSurfaceCard(.grouped)`, `MPGroupedRow`, `MPInsetDivider`, `MPMetricRow`, `MPTransactionRow` | Wallet/period filtering, group mode, signed group totals, privacy, row detail, bulk eligibility and report action. |
| Basic search | Existing search slice through `MPTextField`, `MPIconButton`, `MPEmptyView` and the same grouped ledger rows | Category/note matching remains local to confirmed wallet+period rows; period summary stays unfiltered; pending rows remain separate. |
| Create/edit | `MPEditorScaffold`, `MPReferenceScreenHeader`, `MPSurfaceCard(.grouped)`, `MPGroupedRow`, `MPInsetDivider`, existing field bases | Required wallet/category, integer VND, date, note draft, jar eligibility, report inclusion, queue replacement and explicit Save/Cancel. |
| Detail | `MPEditorScaffold`, grouped amount/metadata rows and pinned role-appropriate actions | Category, wallet, note, account-local date and report status are read-only presentation; ordinary edit/delete, paired-transfer actions, credit/adjustment restrictions and Travel link behavior are unchanged. |

No feature-local palette, radius, spacing or alternate editor shell is added.
Goal and credit ledgers retain their specialized surfaces. API/schema,
accounting, transfer pairing, report inclusion and offline queue semantics are
outside this visual migration and remain unchanged.

Implementation checkpoint: aggregate/basic balance, cashflow and transaction
groups now use `MPSurfaceCard(.grouped)`, `MPGroupedRow` and shared dividers;
the completed basic-search slice renders the same grouped result anatomy.
`TransactionEditorView` now uses `MPEditorScaffold` for its keyboard-safe single
scroll region and pinned footer. Ledger detail supplies category/wallet context
when available and projects read-only note/date/report rows through one tested
presentation helper; legacy wallet-detail callers omit unavailable context
rather than falsely claiming a deleted wallet. Ordinary, transfer, adjustment,
credit, Travel and offline-queue actions retain their existing policies.

TDD proof captured missing Overview/detail/group-total presentation APIs before
implementation, then a review regression captured the missing legacy-context
switch before its fix. The focused daily-money unit slice passed 10/10; the
post-review complete signed `MyPocketIOSTests` target passed 409/409 with no
failures, skips or runtime warnings. Four focused UI tests passed for the shared
editor scaffold, Overview privacy accessibility, note draft/cancel and create
form controls. Release simulator compilation passed with
`SWIFT_TREAT_WARNINGS_AS_ERRORS=YES`; native base/project guards and
`git diff --check` pass. Populated small-phone, large-text, dark-mode and owner
physical-device comparison remain explicit UAT gates.

## Native physical-reference composition — 2026-10-16

[Approved wave design](../../../work/tickets/NATIVE-REFERENCE-WAVE1-20261016-DETAIL_DESIGN.md)
maps the actually observed ledger, category-group and overflow captures to these
existing native bases before implementation:

| Reference region | Native composition | Preserved behavior |
| --- | --- | --- |
| Wallet identity and balance | `MPWalletScopeSelector`, `MPText` | Centered owner-wallet scope; balance is the selected wallet's API balance, or the existing `is_in_total` aggregate policy. Money respects privacy masking. |
| Period strip | `MPSegmentedControl`, `MPWeekNavigator`, `MPDateRangePicker` | Existing Monday–Sunday week/custom range and future-week guard; no sample-account day-5 rule. |
| Cashflow and report action | Flat `MPMetricRow` label/value rows, `MPDivider`, `MPTextLinkButton` | Real filtered income, expense and net; existing Reports callback only when supplied. The action says “Xem báo cáo” because the existing route does not accept a week/custom period. No pending-outbox amounts. |
| Day/category group | One `MPSurfaceCard(.reference)` per group, existing `MPText` day heading | Account-local day number, today/weekday and month/year, signed group total; category grouping retains title and row count. |
| Transaction row | Existing `MPTransactionRow` inside `MPButton(.plain)` | Date grouping keeps category/note/amount semantics; category grouping shows account-local date and note below its category/count header. Existing amount/glyph mapping, detail route and bulk-selection eligibility remain shared. |
| Secondary actions | Existing `MPOverflowMenu`, add/search `MPIconButton` | Group/range/reload/bulk/transfer/adjustment stay available. Search opens a local category/note field only for the ordinary aggregate/basic ledger. |

This slice changes layout only. Goal and credit retain their specialized ledger
surfaces; offline recovery, owner guards, editor/detail/transfer actions and
account timezone remain authoritative. The bulk-selection panel must coexist
with the grouped rows so selection is reachable. Screen modifiers are layout
only; all typography, color, shapes and control hit targets remain base-owned.

Verification planned: focused balance/day-presentation unit tests, native
base/project guards, signed simulator unit target and Release compile, followed
by populated normal/large-text simulator screenshots compared with the actual
reference. Physical-device acceptance remains a separate gate. API/schema and
public setup/reference docs need no update because their contracts are unchanged;
this Markdown screen contract is the agent-readable implementation surface.

Local implementation checkpoint: `bash mobile-ios/scripts/check-base-components.test.sh`
and `git diff --check` pass. New `TransactionsReferenceTests` cover selected vs
included aggregate balance, local today/weekday, and category-row local date.
Test-first compilation captured missing presentation helpers; concurrent base
tests were also intentionally red while their shared implementations were being
added. The parent integration run owns signed unit/build results and populated
normal/large-text screenshots; visual completion is not claimed here.

## Native ordinary-ledger basic search — 2026-10-26

The ordinary aggregate/basic ledger exposes a search action through the shared
header. Search mode composes `MPTextField`, `MPIconButton`, `MPText`,
`MPEmptyView` and the existing grouped `MPTransactionRow` presentation. The
scope line names the selected wallet and week/custom period. Blank query shows
an entry prompt; Clear keeps search open and returns to that prompt; Close
clears the query and restores the ordinary unfiltered list.

A nonblank query trims surrounding whitespace and performs case-insensitive
substring matching against category display name or optional note. It searches
only already-loaded confirmed rows after the current wallet and period filters.
Pending queue rows remain separate and never enter results. Changing wallet,
period, custom dates or week offset recomputes matches locally without a fetch.

The existing income/expense/net summary always describes the complete selected
wallet+period and respects privacy masking. Search result count, day/category
groups and group totals describe only matched rows. Row activation, bulk-delete
eligibility, stale-cache status/reload and grouping mode retain their existing
contracts. Goal and credit ledgers do not expose this basic search. No API,
schema, pagination or advanced-filter contract is introduced.

State mapping and verification live in the
[bounded detail design](../../../work/tickets/NATIVE-TRANSACTION-BASIC-SEARCH-20261026-DETAIL_DESIGN.md).
Focused search contracts pass 6/6 and the complete signed native unit target
passes 392/392; Release warnings-as-errors build and native guards pass.
Populated small-phone/large-text interaction and owner physical-device
acceptance remain explicit UAT gates.

## Web transaction search — 2026-12-08

Bounded pure-search contract for [WEB-MOBILE-PARITY-20261208](../../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md).
Implementation lives in `app/src/services/transactionSearch.ts` with deterministic
tests in `app/scripts/transaction-search.test.mjs`. It filters rows the screen has
already loaded; it never calls the server, paginates or persists a query.

- Input is the already loaded owner-scoped confirmed rows for the current
  wallet/period scope, plus the category and wallet catalogs. Search runs after
  those wallet/period filters and returns rows in the caller's existing
  newest-first order. The period summary stays unfiltered; pending/outbox rows
  are not part of the input.
- Keyword is trimmed; blank query with no type/category filter returns no rows,
  matching native `TransactionsViewModel.search`. A type or category filter
  alone lists the matching rows.
- Matching is case-insensitive and accent-blind like native: Unicode diacritics
  are stripped and Vietnamese `đ`/`Đ` fold to `d`. Substring matches cover
  category name, note, “Với” people, location, wallet name, jar name and amount.
- Amount matches only a numeric query whose non-separator characters are all
  digits (spaces, `.` and `,` are ignored): the digit string must appear in
  `String(amount)`.
- `type` (`income`/`expense`/`adjustment`) and `categoryID` are exact filters
  combined with the keyword as AND.
- When an owner id is supplied, rows with a different owner id, or with no
  owner id, are excluded. Logout/owner switch clears search state and query.
- The query is treated strictly as text — no regex, HTML or SQL interpretation.
- States: blank filters show the entry prompt; no match shows the empty-result
  state. Closing search clears query, type and category. Copy is Vietnamese.
- The header search button opens `/transactions?search=1`. Direct links and
  refresh keep that URL and reopen the fields; closing search removes only the
  `search` flag and preserves `wallet_id`. Legacy `?search=%221%22` links also
  open search. The router serializes string query values plainly so new links
  use one readable form. `app/scripts/transactions-search-navigation.test.mjs`
  exercises the real router serialization and normalization.
- Fixture browser acceptance on 2026-12-08 covered direct link, header click,
  reload, wallet selection plus reload, accent-blind keyword hit, no-result
  state and a 375 px viewport.
  The confirmed period cashflow remained unchanged by a search miss.
- Owner-handoff Chromium acceptance on 2026-12-08 mounts the real root page at
  `/transactions?search=1` at 375 px. It proves keyword/type/category/wallet
  filtering for owner A, then logs out and signs in owner B through the real
  password form while A's transaction GET is held. The first B search frame is
  the loading frame with empty criteria and no A row/note/wallet/category/
  amount/count/query; releasing A's late response cannot repaint B or restore
  A's criteria. Every post-switch request carries only B's Bearer. A full
  reload keeps `search=1` with empty criteria, B search stays usable, and logout
  clears the session, query and results so the logged-out deep link shows only
  the auth gate. `app/scripts/transactions-search-owner-switch-ui.test.mjs`
  passes 4/4 twice; deployed-host UAT remains open.

## Web versioned edit/delete offline — 2026-12-09

The ordinary Quick Add edit and delete now go through the same owner-bound
durable runtime as creates, not the legacy unkeyed `PATCH`/`DELETE`.

- Opening an existing ordinary row shows the editor. Save freezes
  `expected_version = transaction.version` and a delete freezes
  `{ expected_version }`; a row without a positive version fails closed with
  actionable copy and sends nothing.
- The queued row stores the operation, `targetId`, UUID key and exact frozen
  body. A second edit/delete of the same target while one is waiting is refused
  (`target_busy`) instead of stacking version chains.
- Before every send the capability check must advertise `transaction.update` /
  `transaction.delete` plus `client_ids` and `versioned_writes`. The sender uses
  `PATCH`/`DELETE /api/v1/transactions/{id}` with `Mutation-Contract: 2`,
  `Idempotency-Key` and exactly the frozen body.
- A 200 is success only after the receipt validates: for an update the returned
  row must match the frozen edit fields at `expected_version + 1` and the
  receipt resource must name the target at that version; for a delete the
  response must name the deleted id and the resource the pre-delete version.
  `VERSION_CONFLICT` is a visible terminal conflict and is never auto-retried.
- The ordinary PATCH slice deliberately excludes travel. The edit form does not
  expose travel for an existing row, so no travel change is silently dropped or
  claimed.
- A queued edit survives closing the sheet: reopening with the same content
  reuses the frozen UUID/body (after the retry window) and verifies one PATCH.
  A verified receipt alone calls `onSaved` and closes the sheet.
- After a successful authenticated ledger read, the web stores the full
  owner-and-origin-scoped ledger, wallets and categories in IndexedDB. On API
  failure after a document reload, `TransactionsPanel` paints the last-known
  snapshot with its timestamp. Ordinary rows with a valid server version can
  open `QuickAddSheet`; transfer, adjustment and credit rows stay visible but
  read-only from the stale snapshot. Bulk delete is disabled until a fresh GET.
  Logout removes the snapshot; another owner cannot see it. Composition reuses
  `ScreenHeader`, `WalletScopeSelector`, `LedgerPeriodSelector`,
  `TransactionItem`, `StatusMessage`, `SurfaceCard`, `Text` and `BaseButton`.
- The root now reads owner-bound outbox rows after each queue snapshot update.
  Waiting ordinary edit/delete intents project over a cached or fresh ledger
  only at the exact expected base version. Pending edits show their frozen
  fields and a waiting label; pending deletes leave the list but remain named
  in the queue card. Affected list totals are explicitly provisional.
  Conflict, rejected and cancelled intents never project. A newer server row
  always wins over a stale intent.
- The queue card lists each waiting or terminal ordinary mutation after the
  sheet closes. A conflict/rejection offers a server ledger reload or an
  explicitly confirmed discard. Discard marks only that terminal owner-bound
  intent `cancelled` and retains its audit row. It sends no HTTP request and
  never rebases automatically; a later edit uses the fresh row/version and a
  new key.
- The queue card also lists an ordinary create while waiting to send. If its
  durable row has never been attempted or leased, it offers **Bỏ giao dịch
  chưa gửi** with confirmation. The owner-bound IndexedDB transition retains
  a cancelled audit row and prevents any later POST. An attempted create has
  no cancel control; its server outcome must be resolved before deleting it.
- Known gaps: deleting offline-created rows, dependent intent chains, and
  proof that the PWA document itself loads with the entire network disabled.
- Proof: `offline-receipts` 18/18, `offline-sender` 21/21, `sync-capabilities`
  24/24, real-Chromium outbox 72/72, runtime 72/72, and
  `scripts/quick-add-offline-form.test.mjs` (verified edit/delete, missing
  version, offline edit reopen/reuse, target-busy, conflict). Disposable
  `test:offline-transaction-mutation-real-api` passes 1/1 with real
  Go/PostgreSQL/Redis/Chromium: one versioned PATCH, one DELETE, balance and
  version readback, safe replay, 409 conflict, and owner B isolation. Real
  Chromium read cache passes 121/121; root-page acceptance 1/1 proves an
  authenticated cache seed, API-offline document reload, cached row editor,
  timestamp, bulk-delete guard, logout purge and owner B isolation. The
  continuation root acceptance 1/1 additionally proves pending update paint,
  terminal status after editor close and confirmed discard. Pure projection
  15/15, queue UI 5/5 and real IndexedDB outbox 80/80 also pass.

### New ordinary creates with stable client IDs — local, 2026-12-10

Quick Add derives `body.id` from the durable idempotency UUID using the native
SHA-256 `UPPERCASE_KEY|row` rule before enqueue. Reopening an existing intent
reuses its exact frozen body; historical creates without `id` keep that body.
The outbox accepts only canonical lowercase UUIDs when `id` is present. The
sender requires advertised `client_ids:true` before POST and the receipt must
return that exact ID. A mismatched receipt is held for retry under the same
key. No API endpoint, database schema or migration changed.

The owner-bound ledger projects a waiting create absent from the server list as
a provisional row with **Đang chờ đồng bộ**, including it in provisional list
totals. An applied create may bridge a stale GET until the server row appears;
the matching server ID wins without duplication. A waiting client-ID create
opens the ordinary editor through the existing `TransactionItem` row base,
`BaseBottomSheet`, and `TransactionFields`. Save rewrites a provably unsent
create in place or queues one dependent PATCH after a possible HTTP send. The
editor keeps the create's explicit travel decision. A first capability failure
before HTTP still permits rewrite or cancellation even though it took a lease;
an ambiguous POST does not. An applied projected row stays locked until a
fresh server ledger read supplies its version. Projected creates cannot enter
bulk delete. Never-sent cancel remains in the queue card; attempted creates
remain there until verified.

Local proof: client-ID golden vectors 8/8, receipts 23/23, sender 22/22,
IndexedDB outbox 108/108, runtime 87/87, ledger projection 18/18, Chromium
root/form 1/1 each and disposable Go/PostgreSQL/Redis/Chromium create/replay
1/1. An earlier Overview bootstrap failure did not reproduce when the real
API test ran alone; no root cause was established. Deployed-host UAT and
sent-parent dependent mutations remain open.

Local continuation proof: IndexedDB Chromium 213/213, owner-bound runtime
94/94, form Chromium 1/1, and disposable real-API browser 1/1 for an unsent
rewrite from Transactions followed by one edited create POST and correct
readback/balance. A second real-API browser chain passes 1/1 for an attempted
create with lost response, one held dependent PATCH, ordered replay, verified
version and final ledger/balance. Deployed-host UAT remains open. No new base,
visual token, API endpoint, schema, or deployment was added.

### Attempted create dependent delete — local, 2026-12-10

An attempted ordinary client-ID create offers **Yêu cầu xóa sau đồng bộ** in
the queue card. The owner confirms before enqueueing a dependent delete. Its
target is the frozen client ID; the child cannot be claimed until its parent
has a verified applied receipt and a positive persisted server version. Its
first IndexedDB claim replaces the local version placeholder with that
verified version before HTTP, then retains the exact body/key for retry.
Terminal create failures remain visible with a joined discard action, while
attempted children cannot be abandoned as if unsent. Pending provisional
rows are excluded from bulk delete. Outbox 175/175, receipt 24/24, sender
23/23, projection 20/20, queue render 8/8, root/form Chromium 1/1 each and
disposable real-API dependent chain 1/1 pass locally. No deployment.

## Web create idempotency — 2026-12-08

Slice B of the [offline parity audit](../../../work/tickets/WEB-OFFLINE-PARITY-20261208-AUDIT.md)
adds a retry identity to the existing online create paths only. It is not an
offline outbox and does not claim offline parity.

- A valid ordinary create draft mints one RFC 4122 v4 UUID
  `Idempotency-Key` and sends it on `POST /api/v1/transactions`. A valid
  transfer draft does the same on `POST /api/v1/transactions/transfer`. The
  key is held in the open sheet, not per request.
- If the same draft is submitted again after an ambiguous transport failure
  (`NETWORK` / status `0`), the request reuses the identical key and the exact
  same serialized body. The server can then replay the original write instead
  of creating a second transaction or transfer pair.
- On that ambiguous failure the sheet keeps the draft, fields and key and shows
  mode-specific Vietnamese copy: ordinary create says the transaction may
  already have been saved, while transfer says the transfer may already have
  been saved. Both ask the user to retry with unchanged content so a
  commit-then-lost-response cannot create a duplicate.
- Key generation requires `crypto.randomUUID()` or secure
  `crypto.getRandomValues()`. If neither exists the create fails closed with no
  request and no retry identity; it never falls back to `Math.random` for a
  financial write.
- Changing any form field changes the serialized body and rotates the key, so
  a deliberate edit cannot replay the previous intent. Switching between
  transaction and transfer modes also uses a separate intent.
- A successful create calls `onSaved()` and closes the sheet. A failed create
  keeps the sheet, fields and draft identity in place for retry.
- At that slice (2026-12-08), edit and delete remained online-only and unkeyed;
  no `Mutation-Contract: 2` header, durable queue, capability gate, receipt
  parsing or background drain was added by it. This is superseded for ordinary
  edit/delete by the versioned edit/delete section (2026-12-09).
- Focused proof: `node --test scripts/quick-add-idempotency.test.mjs` asserts
  method, path, `Idempotency-Key`, JSON body, UUID format, key reuse/rotation,
  fail-closed key generation, and the ambiguous copy contract. Both the
  ordinary and transfer ambiguity tests commit the first write before the fake
  transport failure, then retry the identical key/body: the ordinary case ends
  with one transaction and the transfer case ends with exactly one paired
  transfer, never a second write.

## Native queued creates — 2026-10-14

DefaultAuth/root injects FinancialMutationQueue into shared ordinary/transfer
create forms. State UUID per editor, encryptedenqueue before HTTP, no online
fallback after persistedintent. Existing edit/delete/credit/adjustment online.
MPFinancialQueueStatus composes existing card/text/badge/button/overflow menu above ledger,
never merges pending amounts into confirmed cashflow. Receipt+CAS revision reloads
ledger/overview. Peritemrecovery, pendingUI/a11y and full E2E open;
matchingbackend rollout required before installation.
[Work](../../../work/tickets/OFFLINE-RUNTIME-QUEUE-20261014.md).

Foreground lifecycle is now locally wired through AppRoot scene+owner and SDK
reachability: one FIFO retry/lease wake, no writes while inactive; pause differs
from auth-block. Actual Home/server-recovery/foreground auto-resume plus restart/
manual retry and commit/drop replay pass3/3. Existing confirmed totals remain
separate from pending rows. Full recovery/a11y/device UAT remains open.
[Lifecycle](../../../work/tickets/OFFLINE-FOREGROUND-LIFECYCLE-20261014.md).

Ordinary queued creates and changed replacements require a nonempty trimmed
category identifier before any insert/cancel; existing encrypted records remain
readable, not rewritten. Existing frozen replay preserves prior transport/key/body
semantics so server receipt/rejection remains recoverable. Transfer does not use ordinary category input. Backend
still validates actual category visibility/kind/wallet eligibility. See
[validation fix](../../../work/tickets/OFFLINE-CATEGORY-VALIDATION-20261014.md).

Owner-approved compact queue: each row keeps type, amount, wrapped note and status.
Its 44pt MPOverflowMenu (`Thao tác bản nháp`) exposes eligible recovery actions,
disabled while sync/action is active; sending rows have no menu. No per-item
full-width action buttons, no new palette/font/shape. Global Sync remains visible.
Feedback overlay placement is separately blocked, not solved by this adjustment.

Edit eligibility is evaluated per queued item: a goal-wallet transfer draft may
open the existing transfer editor with wallet data alone, while a transaction
draft waits for categories. `MPFinancialQueueStatus` owns this predicate so the
shared menu stays consistent across aggregate, basic and savings ledgers.

Recovery code checkpoint: MPFinancialQueueStatus uses peritem RetryNow, Edit for
conflict/rejected, and shared MPConfirmDialog for local-only discard with uncertain
server-result warning. Edit reuses ordinary/transfer editors, prefills frozen
intent and confirms changed draft with newkey/atomic replacement; original date
preserved when control unchanged. New real API UI proof covers ordinary422/409
unchanged-refusal/amount replacement/previous-day preservation; discard warning
cancel+confirm and restart retain committed server rows or leave rejected writes
absent. Transfer503/commitdrop restart/retry produces one pair, correct balances
and unchanged monthly report aggregates. No silent conflict overwrite. See
[recovery E2E](../../../work/tickets/OFFLINE-RECOVERY-E2E-20261014.md).
Goal-scoped queue entry, rejected transfer editor UI, broader auth/cache/device/
a11y acceptance remain separate gates; this is not full recovery UAT.

Native transaction detail groups its screen with `.accessibilityElement(children:
.contain)`: one `transaction-detail-overlay` identity contains the header,
metrics, note and individual action controls. Do not propagate that screen ID
onto sibling cards/buttons or combine/hide the controls. Confirmed-row recovery
tests open by server row ID and query the note within this named detail group.
This is accessibility structure, not a new style/base family.

## Native cached read — 2026-10-14

Default native Auth composition injects an encrypted owner/server-specific
FinancialSnapshotCache into this ledger. Successful complete references save
confirmed rows/wallets/categories/timezone; transient failures may restore them.
MPStatusMessage displays fetchedAt and explicitly stale status above cashflow,
MPButton offers reload; no new card/color/font. Auth/ownership/malformed errors
never fall back. Pending outbox rows are not mixed into cashflow. Valid saved
session required; credit/goal subroutes, overview/report cache and offline writes
remain separate work. Local unit/model and normalledgerAPIUI proof recorded in
[cache work](../../../work/tickets/OFFLINE-FINANCIAL-CACHE-20261014.md); actualstale
banner/accessibility/landscape UAT not yet accepted.

## Native note editor — 2026-10-14

`transaction-note-row` opens `mpFormBottomSheet` + shared `MPTextEditor` with a
separate note draft. **Lưu ghi chú** copies that draft to the transaction form
only; it does not call the API. Closing/swiping the note sheet discards those
note-only edits. Reopening starts from the current transaction draft. Outer
transaction cancel discards all form changes. **Thêm chi tiết** contains only
the report-inclusion checkbox, not a duplicate note field. API payload remains
the existing optional `note`; multi-line content is preserved and trimmed at save.
The shared `MPCheckboxRow` starts selected for a new ordinary transaction,
restores a saved/draft choice when editing, and sends `included_in_reports=false`
when unchecked. The ledger and wallet balance still retain that expense or
income; report aggregates exclude it. Signed disposable API UI proof reads back
the excluded row and a zero monthly expense total after saving through the
native control.
SE UI2/2 covers save/cancel and existing editor controls; API persistence proof
is recorded separately in [validation](../../../work/VALIDATION_MATRIX.md).
Global raised Add is hidden on Assistant/Account to avoid obscuring input/menu;
it remains on Overview/Transactions. Historical web layout below is archived.

The transaction options menu also exposes explicit balance adjustments. A user records a positive amount as either `Tăng số dư` or `Giảm số dư`; the row remains visible in the ledger and changes the wallet balance, but never changes income/expense report totals. Adjustment rows are immutable so a correction is made by recording the opposite adjustment.

Status: implementation contract for [TICKET-02-01](../../../work/tickets/TICKET-02-01-ghi-thu-chi.md) and its [detail design](../../../work/tickets/TICKET-02-01-DETAIL_DESIGN.md). Route: `/transactions`; the global add action opens the same editor from every primary tab.

## Composition

The page header uses the shared `ScreenHeader` molecule so title/action spacing matches Budgets and Account screens; the options action remains a `BaseButton` chip.

2026-09-24 owner correction: the supplied savings screenshot's “TẤT CẢ CÁC GIAO DỊCH” is a goal-history heading, not a shared All-time tab. Keep one wallet selector at the top. `Tổng cộng` and selected basic wallets use account-local Monday–Sunday Week/Custom controls, period cashflow and date-grouped rows. Credit wallets use a dedicated debt statement with current debt, available limit, credit rows, and actions for purchase/refund/fee/interest or payment from another non-credit wallet; ordinary period, bulk-delete and transfer/adjustment controls are hidden. Goal alone shows distinct balance/remaining/progress and complete history. [Correction design](../../../work/tickets/UI-LEDGER-WEEK-DETAIL_DESIGN.md#owner-correction--wallet-specific-ledger-2026-09-24).

2026-09-20: editor uses grouped SurfaceCards for wallet/large amount/category/note and date, retaining the shared inputs and form-sheet shell. Goal category selection is restricted to real savings catalog keys and backend enforces the same rule; ordinary income/expense and credit entries require a category, with the first applicable group prefilled when needed. Unsupported old goal categories remain visible in history but must be cleared/reselected before editing. Report flag for external entries defaults true. This is not the paired-wallet transfer flow.

| Region | Base implementation | Contract |
| --- | --- | --- |
| Wallet scope filter | Web: `WalletScopeSelector` + `WalletSelectionList` + `BaseBottomSheet`; iOS: `MPWalletScopeSelector` + `MPMenuSelector` + `MPWalletScopeGlyph` | Always visible below the header as a compact, centered wallet capsule. Web opens the shared `Chọn Ví` sheet with `Tổng cộng`, included/excluded wallet groups, real balances, add-wallet and disabled-link states. iOS keeps the same compact capsule anatomy and native menu selection. `Tổng cộng` is the aggregate wallet scope, not an All-time period. The selector uses the wallet icon and semantic type tone; basic is neutral slate, goal is success, credit is teal. Switching a goal wallet selects its specialized ledger body; other scopes use the same selector. The account wallet-management list uses the same base list, and selecting a wallet routes to `/transactions?wallet_id=<id>` rather than opening a separate wallet-detail screen. |
| Period and week navigation | `SegmentedControl`, `BaseButton`, `Text` | Aggregate/basic: open to the current account-local week when it contains rows, otherwise the newest past week with rows in the selected scope; if no rows exist, remain on the current week. Previous/next week and custom range are available; no All-time tab. Goal and credit: hide ordinary period control. |
| Date group | `SurfaceCard`, `Text` | Groups real API rows by the user's local calendar date and displays the signed group total. The header uses a large day number plus localized weekday and month/year metadata; category grouping keeps its category label/count variant. |
| Transaction row | `TransactionItem` / native `MPTransactionGlyph` + `MPTransactionRow` | Category icon/title, optional note (or short date when the note is empty), signed VND amount; do not repeat the wallet name when the active wallet scope already identifies it. Activation opens edit mode. Income uses the action tone, expenses use danger, and transfer/adjustment rows use neutral tone; adjustment rows cannot be edited or deleted through the ordinary editor. |
| Editor shell | `BaseBottomSheet` | Modal focus trap, Escape/backdrop cancel, and return focus follow the shared sheet contract. |
| Type, amount and metadata | `AmountField`, `DateField`, `FormSelectorRow`, `CategoryTreeSelector` → `BaseCategoryTree` selection mode, `FormField`/`BaseSelect` for optional jar, `BaseTextInput`, `BaseSwitch` | The transaction-specific amount base places a VND chip before a large unboxed value and applies `vi-VN` thousands grouping to display only; bound/API values remain integer digits. Other amount consumers retain the standard bordered-field presentation. The global add sheet offers ordinary `expense`/`income` plus the restored `debt` mode for a new entry; debt uses the obligation form and is wallet-neutral. Transfer uses a separate transfer-only sheet opened from the transactions screen's three-dot options menu; it uses the standard shared amount/date/note bases plus two wallet selects and never shows category, jar, or report controls. |
| Feedback/actions | `StatusMessage`, `BaseButton` | Save has loading/disabled behavior; delete exists only in edit mode and requires confirmation. |

No screen-local color, shape, input, button or card styling is allowed. Receipt/OCR and advanced filter controls stay out of this screen until their own approved slices exist. The Account `Sổ nợ` destination lists active obligations, links an existing matching ordinary transaction as principal repayment, edits fields with optimistic concurrency using the shared date base, and archives with confirmation while retaining repayment history. Correctable save errors keep the editor editable; a stale-version conflict requires cancel-and-reload before another save. Interest split and repayment creation remain separate work.

Native transaction rows use `MPTransactionRow` with 44pt minimum content plus
6pt top/bottom padding. This spacing is shared with Overview, wallet/credit
history and Assistant results; Dynamic Type can expand without a fixed cap.
Account root global Add opens the same transaction editor and restores Account
after save/cancel. Secondary Account destinations keep their own create actions.

The native transaction editor exposes report inclusion as the shared
checkbox-row base. It is selected by default for a new entry and editing uses
the transaction's persisted report-inclusion value.

## Events and effects

| Event | State/effect |
| --- | --- |
| Enter `/transactions` | Load transactions, wallets and visible groups from their authenticated APIs. Never replace an error with mock rows. |
| Select wallet scope | Recompute the real ledger view locally without another API call; `Tổng cộng` clears the wallet predicate and removes `wallet_id` from the URL. iOS remembers the selected wallet locally per authenticated owner and clears a stale selection if that wallet is no longer available. Selecting a wallet from the account wallet-management screen navigates to `/transactions?wallet_id=<id>`; the transactions screen parses that optional query and selects the current account-local week when it has rows, otherwise the newest past week containing rows for that wallet. |
| Select a goal wallet | Show real savings summary/progress and monthly history; do not show ordinary weekly cashflow cards or an All-time period control. |
| Select a basic wallet | Keep the aggregate layout, including Week/Custom control and cashflow card; filter both totals and day rows to the selected wallet and current period. |
| Select an aggregate/basic scope or step week | Scope changes select the current account-local Monday–Sunday week if it has rows, otherwise the newest past week with rows in that scope; an empty ledger remains on the current week. Step through prior weeks and never navigate into a future week. A timezone change recalculates the week from the account-local current date. Credit uses its statement instead. |
| Select `Tùy chọn` | Open the existing date-range dialog. A valid range filters both summary and rows; cancel keeps the previous period choice and dates. |
| Return from custom range to week | Show the current account-local week. There is no All-time period tab for ordinary scopes. |
| Open an expense editor | Load jar choices for the transaction's account-local month; show only active monthly configurations, plus the existing historical assignment when editing. |
| Activate global add | Open a clean ordinary editor with `expense`, current local date/time, report inclusion enabled, and the first available wallet. It does not offer transfer mode. |
| Choose `Vay/nợ` from a new-entry card | Replace wallet/category fields with direction, principal, counterparty, due date and note; submit `POST /api/v1/obligations` without creating a wallet transaction. The debt choice is hidden while editing an existing transaction or rejected draft. |
| Choose “Chuyển tiền đến ví khác” from the three-dot options menu | Open a transfer-only sheet with source/destination wallet selects; submit calls the atomic transfer endpoint and refreshes both wallet balances and the ledger. |
| Choose “Điều chỉnh số dư” from the three-dot options menu | Open the shared form sheet, choose an eligible wallet and increase/decrease direction, then call the adjustment endpoint; refresh balances and ledger without changing report totals. |
| Choose “Xóa nhiều giao dịch” from the three-dot options menu | Enter selection mode for the current ledger scope. The UI excludes transfer/adjustment rows, requires confirmation, sends at most 100 unique IDs, and keeps selection/error state when the atomic request fails. Native iOS must expose the same behavior through `MPButton`/icon bases and `POST /api/v1/transactions/bulk-delete`. |
| Hold global add for 500ms | The shared native/web add base opens [AI entry chat](../assistant/README.md) with persistent prefilled review proposals. Release does not also open the manual editor; manual create offers keyboard-accessible “Nhập bằng AI”. |
| Change wallet | Keep the selected group only if it applies to the new wallet; otherwise clear the group. |
| Change type | Keep the selected group only if its kind matches; otherwise clear the group. |
| Change transaction month | Reload that month's jar configurations; keep historical assignment visible for review, but clear or choose an active jar before moving a linked transaction to a different instant/month. |
| Change type to income / select transfer-out category | Clear and hide optional jar selection; backend remains the final eligibility guard. |
| Submit valid editor | Convert local datetime to RFC3339 UTC, include optional `jar_id`, call create/update, close on success, then refresh transactions and wallets. |
| Submit invalid editor | Keep entered data and show field/form feedback; do not call the API. |
| Activate a transaction | Open the editor populated from that API row. |
| Open the group selector | Search the category tree, choose an applicable root/child group, or clear the selection; the picker composes the same `BaseCategoryTree` selection mode used by group management. Non-applicable parents may remain visible only as hierarchy context. Native iOS uses the `MPCategoryPicker` sheet and retains the same required-category and wallet/type eligibility rules. |
| Delete in edit mode | Show destructive confirmation, delete through API, close, then refresh transactions and wallets. |
| Cancel/Escape/backdrop | No autosave. Ordinary native Cancel confirms discarding a changed draft; unchanged drafts close directly. Native swipe dismissal is blocked while dirty or saving. Other surfaces retain their existing dismissal behavior. |
| API failure | Keep current data, show retryable error, and leave the editor open when a save/delete failed. |

## States

- Initial/loading: neutral status; list actions that require loaded data are unavailable.
- Ready: real API rows grouped newest first.
- Empty: explain that no transactions exist and direct the user to the global add action. Use `StatusMessage variant="plain"` without a card border, background or shadow; Overview uses the same variant for its empty transaction message (owner request 2026-09-20).
- Error: danger status with an explicit retry action; stale successful data may remain visible but mock data must not appear.
- Saving/deleting: submit controls disabled/loading; one request per activation.
- No wallets: editor explains that a wallet must be created first and cannot submit.
- No matching groups: the form blocks saving and explains that an applicable group is required. Adjustment rows are created only through the dedicated adjustment flow and may remain uncategorized.

## Validation and source of truth

- Backend owns authorization and final validation. Client validation is recovery guidance, not a security boundary.
- `wallet_id` must belong to the authenticated owner. Basic income/expense accepts `basic` and `goal`; credit entries use the separate debt/payment ledger and dedicated credit endpoints.
- `type` is `income` or `expense`; `amount` is an integer greater than zero.
- Transfer mode requires two different non-credit owner wallets and a positive integer amount; the API creates the paired rows and sets report inclusion false.
- Editing a transfer updates amount, date and note on both linked rows. Source and destination wallets are fixed by the current update API; show them as read-only values, not editable selects. Moving a transfer between wallets is not supported by this contract.
- Category is required for ordinary income/expense and credit entries. It must be visible, match the transaction type, and either have no wallet restriction or include the selected wallet ID. Only adjustment rows may omit it.
- `occurred_at` is sent as an RFC3339 timestamp. Note is trimmed and omitted when empty.
- `included_in_reports` defaults to true.
- `jar_id` is optional and may reference one active owner/month configuration only for ordinary expenses; income and transfer-out rows cannot be assigned. Clearing the selection sends null.
- New native ordinary entries remain local-first: the editor does not perform a
  blocking Travel Mode request before enqueueing. Online creates omit the
  policy flag and the backend atomically links exactly one applicable active
  event; zero or multiple matches remain unlinked. Queued creates remain
  local-first: the editor uses the persisted owner-scoped Travel snapshot
  fetched with `expectedOwnerID` when available, freezes the selected/no-trip result with `auto_link_travel=false`,
  and never re-evaluates a later active event during replay.
- The web Quick Add offline slice uses the same explicit Travel decision before
  enqueueing a keyed ordinary create. A saved wallet/category/Travel snapshot
  must be labeled as last-known data; a queued row must be labeled as waiting
  for sync, never as a server-saved transaction. An account switch invalidates
  the editor's owner-bound cache and pending callbacks. The browser form may
  offer offline create only after a real IndexedDB snapshot is readable. Edits
  and deletes now use the same durable queue with a frozen server version (see
  the versioned edit/delete section below). Public offline copy waits for a
  disposable-browser offline-to-online proof with one ledger write.
  The authenticated page displays pending, auth-held, conflict and rejected
  counts outside the editor, even after the sheet closes. Enqueue and final
  state changes refresh that card immediately. Retry runs only in the visible
  foreground; ledger data refreshes only after a verified applied receipt.
- Wallet current balance is derived from ledger rows: opening balance plus income minus expense, with adjustments adding or subtracting by direction. Credit balance follows the same signed ledger, while available credit is `credit_limit + current_balance`; credit rows are mutated only through the dedicated credit API. Editing/deleting an ordinary row changes the derived balance; an adjustment is immutable and must be compensated by an opposite adjustment.

APIs: `GET/POST /api/v1/transactions`, `POST /api/v1/transactions/transfer`, `PATCH/DELETE /api/v1/transactions/transfer/{transfer_id}`, `POST /api/v1/transactions/adjustment`, `POST /api/v1/transactions/bulk-delete`, `PATCH/DELETE /api/v1/transactions/{id}`, `GET /api/v1/wallets`, `GET /api/v1/categories`, and `GET /api/v1/jars?month=YYYY-MM` for active jar options. Credit uses `POST /api/v1/credit/wallets/{id}/entries`, `POST /api/v1/credit/wallets/{id}/payments`, and `GET /api/v1/credit/wallets/{id}/statement`. Recurring schedules are managed separately from this editor at `/account/recurring`.

The native recurring editor also uses `MPCategoryPicker` for category choice;
it preserves the existing selected category ID and transaction-type/wallet
eligibility policy when the schedule is created or edited.

## Copy and formatting

Use Vietnamese product copy. Money uses signed integer VND via the shared formatter. Transaction title prefers category name and falls back to `Khoản thu`/`Khoản chi`; the ledger subtitle shows the optional note, or the local short date when there is no note. Do not repeat the wallet name inside the ledger row because the active scope already identifies it. The account timezone is the source of truth.

Persisted transaction sign resolution has one native source in
`MPTransactionPresentation`: income is positive, ordinary expense is negative,
and adjustment direction selects positive/negative. Aggregate ledger and wallet
detail delegate to that policy so their totals cannot drift independently.

Native regression for feedback `8eeb848f`: an API-backed row with a saved note
must expose that note and signed amount in the ledger accessibility label, but
not the fixture wallet name. The focused row-presentation UI test and subtitle
unit test are recorded in the [validation matrix](../../../work/VALIDATION_MATRIX.md).

## Proof and residual gaps

Automated proof covers backend owner scope, positive amount/type validation, wallet ownership, category kind and wallet applicability, report flag, optional jar-link validation, and frontend design/build guardrails. `npm run test:transaction-jars` renders the real form and verifies jar selection for ordinary expenses while hiding it for income/transfer-out. Manual UAT still needs to cover create/edit/delete and refreshed wallet totals.

## Web manual transaction–jar real API — 2026-12-08

[WEB-TRANSACTION-JAR-REAL-API-20261208](../../../work/tickets/WEB-TRANSACTION-JAR-REAL-API-20261208-DETAIL_DESIGN.md)
adds `app/scripts/transaction-jar-real-api.test.mjs` /
`npm run test:transaction-jar-real-api`, a disposable real
Go API/PostgreSQL/Redis/Vite/Chromium acceptance for the existing Quick Add
expense editor. It seeds two synthetic owners, a wallet, expense/income
categories and a fixed December jar only through supported auth/API, then acts
only through the real UI to create and edit the expense.

- At 375 px, with the clock pinned to an account-local December instant and the
  browser on the account timezone, the editor lists the December jar by name
  and saves exactly one keyed `POST /api/v1/transactions` carrying the selected
  `jar_id`, wallet, category, amount, note, `included_in_reports=true` and
  `auto_link_travel=false`. API and read-only SQL confirm one stored linked row
  and the jar monthly `spent` rising by the amount with `unassigned_spent` 0.
- A full document reload of `/transactions?wallet_id=...` selects the persisted
  jar again. At 1440 px the reloaded edit sheet keeps the selected option
  reachable with no horizontal overflow.
- Clearing the jar in the real 375 px edit sheet sends exactly one
  `PATCH /api/v1/transactions/{id}` with `jar_id:null`, no second create and no
  DELETE. API/SQL confirm the same single row is unlinked, jar `spent` returns
  to 0 and `unassigned_spent` equals the amount.
- Switching the draft to income or to the system `expense_transfer_out`
  category hides and clears the jar. An invalid amount keeps the note/draft
  recoverable, keeps Save disabled and issues no write; correcting it makes the
  same draft saveable and cancelling still writes nothing. Direct API creates
  with a jar on income, on transfer-out or with an unknown jar return real HTTP
  400s with the expected detail and persist nothing.
- Owner B is a fresh browser document: B's scoped ledger is empty with none of
  A's note/jar/category, B's API ledger and December jar list are empty, B's
  cross-owner PATCH is a real 404, and every switch request uses only B's
  Bearer. The whole run has no fatal browser error, JavaScript dialog or
  token/password in URLs.

The run passed 1/1; `npm run test:transaction-jars`, `npm run check:design`,
`npm run test:design` and `npm run build` also pass. Pre-green corrections were
harness-only (wait for the reloaded month configuration instead of its
intentional "đã gỡ khỏi tháng" loading fallback, tolerate the desktop scrollbar
content box, exclude the unrelated auth-profile PATCH); no product source
changed. The test needs local services and is a local gate. Authenticated
deployed-host transaction UAT and refreshed wallet-total UAT remain open.

2026-09-24 weekly-ledger proof: `test:calendar` covers Monday–Sunday and year boundaries in account-local time; `test:transactions` covers wallet + week predicate at UTC boundary; the SSR period-selector fixture covers tab labels/range/future-week disable. Chrome on the local preview showed All → 21–27/9 → 14–20/9 with cashflow/list updates, empty state, next-week disable, and custom-dialog cancel preserving week. Build/design checks pass. Owner mobile visual acceptance remains open. [User guide](../../../guides/transactions.md).

Transfer proof now includes `npm run test:transfer:e2e` (real Chromium UI/state) and `npm run test:transfer:integrated` (Vite proxy/API/PostgreSQL state). Residual gaps remain separate tickets: attachments/OCR, advanced search/filter/pagination, and owner UAT sign-off.

## Hũ trong sổ giao dịch — implemented 2026-11-03

Theo [JARS-AS-WALLET-CARDS](../../../work/tickets/JARS-AS-WALLET-CARDS-20261103-DETAIL_DESIGN.md):

| Thay đổi | Base | Contract |
| --- | --- | --- |
| Bộ lọc hũ | capsule thứ hai kiểu `MPWalletScopeSelector` hoặc `MPOptionSelector` | Tất cả · từng hũ của tháng · Chưa gắn hũ; kết hợp với bộ lọc ví và kỳ; API `jar_id=<id>` / `jar_id=unassigned` |
| Chip hũ | `MPStatusBadge(.muted)` trong `MPTransactionRow` | Chỉ khoản chi có hũ |
| Gợi ý trong editor | `MPText(.secondary)` dưới `MPOptionSelector` hũ | "Hũ X còn có thể chi N đ" hoặc "sẽ vượt mức tháng N đ" (danger); chỉ thông tin, không chặn lưu |

Mở từ thẻ "Chưa phân bổ" hoặc "Xem tất cả" của chi tiết hũ: sổ mở sẵn với bộ lọc tương ứng và tháng đó.
