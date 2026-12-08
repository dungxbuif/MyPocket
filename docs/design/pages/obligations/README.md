# Sổ nợ (obligations) page contract

Web port of the native `ObligationsView`
([source](../../../../mobile-ios/MyPocketIOS/Features/Secondary/SecondaryFeatureViews.swift))
against the existing owner-scoped
[obligation handler](../../../../backend/internal/controller/http/obligation_handler.go).
Slice source: [WEB-MOBILE-PARITY Task 2](../../../superpowers/plans/2026-12-08-mypocket-web-port.md) ·
[detail design](../../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md) ·
[design gateway](../../README.md) · [base contracts](../../system/BASE_COMPONENTS.md).

## Route and composition

- Route: `/account/obligations`, opened from the account menu row `Sổ nợ`
  (`HandCoins`). Refresh and deep link resolve to the account tab with this
  panel mounted; no private data renders before auth resolves because the page
  gates on the auth phase.
- Files: `app/src/router.tsx` owns the route;
  `app/src/atomic/organisms/ObligationsPanel.tsx`
  ([implementation](../../../../app/src/atomic/organisms/ObligationsPanel.tsx)) owns
  fetching, state and composition; `app/src/services/obligations.ts`
  ([client](../../../../app/src/services/obligations.ts)) owns the typed API calls.
- Bases: `ScreenHeader`, `SegmentedControl` (active/archived), `SurfaceCard`,
  `Text`, `Divider`, `StatusMessage`, `BaseButton`, `BaseBottomSheet`
  (create/edit, link, pay), `BaseModal` (archive/unlink confirmation),
  `AmountField`, `DateField`, `FormField` + `BaseSelect`/`BaseTextInput`/`BaseTextArea`.
- The shell keeps the shared `AppHeader`; no local colors, radii or raw
  controls. `className` is layout-only.

## States

- Loading: `Đang tải sổ nợ…` while the first load has no rows yet.
- Empty active: `Chưa có khoản vay/nợ` — `Thêm khoản vay/nợ để bắt đầu theo dõi.`.
- Empty archived: `Chưa có khoản đã lưu trữ` — history copy.
- Error: `Không tải được sổ nợ.` with `Thử lại`; a failed reload keeps the
  previously loaded rows visible with a danger message above the list (no
  silent success claim).
- Rows: counterparty (`emphasis`), `Tôi vay` / `Tôi cho vay`, remaining amount,
  `Đã trả X / Y`, `Hạn <due_on>`, optional note (2 lines), repayment history
  rows `dd/mm/yyyy · amount` with `Gỡ` per linked transaction in the active
  view only; archived rows keep read-only history.
- Active-row actions: `Ghi trả nợ` (borrowed) or `Ghi khoản được trả` (lent and
  remaining > 0), `Gắn trả gốc`, `Sửa`, `Lưu trữ`.

## Event → effect

| Event | Effect |
| --- | --- |
| Mount, `ownerID` or `refreshKey` change | Reload obligations + transactions under a generation counter; responses from an older generation never paint, so switching account can never show the previous owner's rows. All rows, archived rows, dialogs and draft state reset. |
| Toggle `Đang theo dõi` / `Đã lưu trữ` | Archived view fetches `GET /api/v1/obligations?archived=true`; active view fetches the default list. |
| `Thêm` | Opens the create sheet with a fresh draft, or — when a previous create attempt has no confirmed outcome — restores its pending key and frozen draft. Submit validates first, then `POST /api/v1/obligations` with trimmed snake_case payload and the retained `Idempotency-Key`. A network failure keeps the pending key + draft across close/reopen so a retry replays server-side instead of duplicating; the key clears on confirmed success or owner switch and rotates when the resubmitted payload changes. An edit-mode save never clears a pending create intent. |
| Create save | `POST /api/v1/obligations` with trimmed snake_case payload and the intent's `Idempotency-Key`. Success closes the sheet and reloads. Failure keeps the draft and shows the message. A changed draft mints a new key, so a network retry of the same payload replays server-side instead of duplicating. |
| `Sửa` save | `PATCH /api/v1/obligations/{id}` with `expected_version`. HTTP 409 shows `Khoản vay đã được thay đổi ở nơi khác. Hãy tải lại phiên bản mới trước khi sửa tiếp.`, disables save and offers `Hủy và tải lại`. Other errors keep the editable draft. |
| `Lưu trữ` | Confirmation (`Lưu trữ khoản vay?` — `Lịch sử trả gốc được giữ lại. Khoản này sẽ không còn xuất hiện trong danh sách đang theo dõi.`), then `POST /api/v1/obligations/{id}/archive` with `expected_version`; failure restores the row and shows the conflict/load message. |
| `Gắn trả gốc` | Sheet lists candidate transactions only (see candidate filter); `POST /api/v1/obligations/{id}/repayments/{transaction_id}`; failure keeps the sheet open with `Không thể gắn giao dịch trả gốc. Hãy kiểm tra chiều giao dịch và số còn lại.` Linking never creates a wallet transaction. |
| `Ghi trả nợ` / `Ghi khoản được trả` | Sheet with amount (default = remaining), ví, danh mục, ngày, ghi chú. Submit validates first, then records exactly one ordinary transaction (`type` fixed by direction: expense for borrowed, income for lent; `included_in_reports` true, no jar, no travel link) with a retained `Idempotency-Key`. Pending intents are kept per obligation: an ambiguous payment on obligation A cannot be overwritten by paying obligation B, and reopening A restores its key and exact frozen draft. The identity is reused on retry and rotates only when that obligation's submit draft changes or success is confirmed. If the link fails after the transaction was created, the sheet closes, the list reloads and a pending message shows `Đã ghi giao dịch nhưng chưa gắn được vào khoản này.` with a `Gắn lại` action that retries only the link with the known transaction id and can never create a second transaction. |
| `Gỡ` (linked repayment) | Confirmation (`Gỡ liên kết trả gốc?` — `Giao dịch vẫn nằm trong sổ; chỉ số tiền còn nợ của khoản này tăng lại.`), then `DELETE /api/v1/obligations/{id}/repayments/{transaction_id}`; failure shows `Không thể gỡ liên kết. Cần kết nối mạng.` |

## Validation

- Direction: `borrowed` hoặc `lent` (shared segmented control).
- `Tiền gốc`: positive integer VND, `1..9007199254740991`, client-checked
  before any call.
- `Đối tác`: non-empty after trim; `Ngày đến hạn`: real `YYYY-MM-DD`.
- Pay amount: positive integer, `≤ remaining` (`Nhập số tiền lớn hơn 0 và không
  vượt quá số còn lại.`), checked client-side so an overpayment never performs
  the wallet write.
- Candidate filter (`repaymentCandidates`): ordinary transactions only —
  direction-matching type, `amount > 0`, `amount ≤ remaining`, no
  `transfer_id`, no `credit_kind`, no adjustment; already-linked transactions
  (the obligation's own `repayment_transaction_ids`, plus every repayment id
  loaded across the visible obligations) are suppressed as duplicates, then
  sorted newest first. The server stays authoritative for direction, duplicate
  links and overpayment.
- Empty candidates show `Chưa có giao dịch phù hợp. Tạo giao dịch thu/chi trước rồi quay lại gắn trả gốc.`

## Quyền thao tác và API boundary

- Independent calls read the current owner-scoped JWT at request start. The
  two-step direct repayment captures one token before creating the transaction
  and reuses it to link the resulting row; an account switch cannot send B's
  Bearer against A's obligation. If A's token is revoked before the link, the
  transaction remains created but unlinked. Return as A and link that existing
  transaction; do not create a second wallet row. The panel resets state and
  drops old mutation callbacks on `ownerID` change.
- Consumes only: `GET|POST /api/v1/obligations`,
  `PATCH /api/v1/obligations/{id}`, `POST /api/v1/obligations/{id}/archive`,
  `POST|DELETE /api/v1/obligations/{id}/repayments/{transaction_id}`,
  `GET|POST /api/v1/transactions` (read candidates, one create in the pay
  flow), `GET /api/v1/wallets`, `GET /api/v1/categories`. The pay flow's create
  reuses the shared ordinary transaction contract unchanged.
- No obligation CRUD writes a wallet transaction except the explicit paid
  flow, and linking existing candidates never writes one.

## Copy

Vietnamese, mirroring the native screen: `Sổ nợ`, `Theo dõi khoản tôi vay và
tôi cho vay. Gắn giao dịch trả gốc để cập nhật số còn lại.`, `Tôi vay`, `Tôi
cho vay`, `Tiền gốc`, `Đối tác`, `Ngày đến hạn`, `Ghi chú`, `Lưu`, `Hủy và tải
lại`, `Đang theo dõi`, `Đã lưu trữ`, `Ghi và gắn`, `Gắn trả gốc`, `Gắn giao
dịch`, `Gắn lại`, `Ghi trả nợ`, `Ghi khoản được trả`, `Sửa`, `Lưu trữ`, `Gỡ`.

## Proof

- `node --test app/scripts/obligations.test.mjs` — API paths, payloads and
  methods, archived query, `Idempotency-Key` replay identity for create
  (including the reopen-after-timeout counterexample) and payment, per-obligation
  pending-intent slots (A→B→A keeps A's key and frozen payload), 409 conflict
  mapping, candidate filter (direction, remaining, transfers/credit/adjustment
  exclusion, duplicate suppression), pay flow duplicate-write protection
  including a timeout after the server committed (retry reuses the same key
  and replays, never duplicates), link retry never creating a second
  transaction, and owner token switch.
- `node --test app/scripts/obligations-ui.test.mjs` — rendered empty/error
  states, active/archived rows and action visibility, conflict editor (save
  disabled, reload action), pay sheet titles, candidate sheet suppression, and
  route/navigation ownership contracts.
- `npm run test:obligations-owner-switch` — Chromium 4/4 at 375 px on macOS
  and root Linux: first transition render hides A, then late A repayment and
  archive completions cannot paint A, reload B or fire B's change callback.
  The service test holds A's transaction response across a switch to B and
  proves its link uses only A's captured Bearer.
- `npm run test:obligations-failure-real-api` — disposable real
  Go API/PostgreSQL/Redis/Chromium acceptance (1/1) for the two remaining
  failure modes. Server-side rejection: while the real pay sheet holds a
  validated draft, a concurrent supported repayment reduces the remaining
  principal; submit commits the wallet transaction (HTTP 201) but the server
  rejects the link with a real HTTP 400, the UI keeps the committed
  transaction id, and after the competing link is removed `Gắn lại` links the
  same row once with no second wallet transaction. Lost-response create: the
  real UI POST commits HTTP 201 plus one receipt, CDP drops only the browser
  response at the Response stage, the unchanged draft retries with the exact
  same `Idempotency-Key` and request bytes, receives the real replay receipt,
  leaves one ledger row and links the committed transaction once. Owner B
  cannot read A's obligations/ledger or link A's transaction.
- `npm run check:design`, `npm run test:design`, `npm run build` in `app/`.

## Known gaps và quyết định ghi nhận

- Web adds a first-class `Thêm khoản vay/nợ` create editor; native creates
  debts through the transaction `Vay/nợ` entry. Same API contract, platform
  difference in entry point.
- Interest split for repayments remains an open domain rule (unchanged from
  native).
- `AccountMenuRow` now includes `/account/obligations` in its typed route
  union, so the account menu is a fully typed shared-base link.
- `npm run test:obligations-real-api` passes 1/1 with a disposable real Go
  API/PostgreSQL/Redis/Chromium stack at 375 px. It drives the root route
  through create/edit, a real optimistic-version 409 with retained draft,
  direct repayment, unlink/relink of one wallet transaction, and archive plus
  deep-link refresh. API and read-only SQL confirm the transaction/link counts.
  A CDP-injected client-side link network failure after transaction creation
  proves `Gắn lại` links the same transaction ID without another wallet write.
  A companion `npm run test:obligations-failure-real-api` passes 1/1 for a real
  server-side HTTP 400 link rejection after the wallet commit (concurrent
  repayment consumed the remaining principal) and for a committed HTTP 201
  wallet create whose browser response is dropped and retried with the exact
  same key/body. Both tests are local release evidence requiring PostgreSQL,
  Redis, Go and Chrome; neither is a protected CI job.
- Deployed-host mobile/desktop UAT remains open.
- Docs review 2026-12-08: this slice added a disposable acceptance test and
  package script only; requirement, API, data model, architecture and product
  behavior are unchanged, so no ADR is needed. The behavior spec above already
  matches the implemented panel. `docs/CONTEXT.md`, backlog, parity matrix,
  validation matrix and changelog record the new evidence; deployed-host UAT
  remains the only open acceptance gate.
