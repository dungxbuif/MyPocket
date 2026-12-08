# Bank notification imports page contract

Web management surface for the native `BankNotificationImportsView`
([source](../../../../mobile-ios/MyPocketIOS/Features/More/MoreView.swift)) against
the existing owner-scoped
[bank notification handler](../../../../backend/internal/controller/http/bank_notification_handler.go)
and [import/mapping entities](../../../../backend/internal/entity/bank_notification.go).
Slice source: [WEB-MOBILE-PARITY Task 4](../../../superpowers/plans/2026-12-08-mypocket-web-port.md) ·
[parity matrix row 16](../../../work/tickets/WEB-MOBILE-PARITY-20261208-MATRIX.md) ·
[detail design](../../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md) ·
[bank import design](../../../work/tickets/BANK-NOTIFICATION-IMPORT-20261117-DETAIL_DESIGN.md) ·
[design gateway](../../README.md) · [base contracts](../../system/BASE_COMPONENTS.md).

This slice owns review of already-received imports and owner mapping management.
It does **not** claim iOS Shortcut capture, background notification delivery,
device-authority issuance/revocation or raw notification submission in the
browser. Those stay platform-specific; see [iOS-only limits](#ios-only-limits).

## Route and composition

- Target route: `/account/bank-imports`, opened from the account menu row
  `Thông báo ngân hàng`, mirroring native `MoreDestination.bankImports`.
  Route registration, the account-menu row, overview/shell navigation and the
  `FinancePrototypePage` switch are coordinator-owned integration work and are
  **not** part of this slice. The organism is route-ready.
- Files: `app/src/atomic/organisms/BankNotificationImportsPanel.tsx`
  ([implementation](../../../../app/src/atomic/organisms/BankNotificationImportsPanel.tsx))
  owns fetching, owner/stale guards, approval/rejection state, mapping
  create/delete state and composition.
  `app/src/services/bankNotificationImports.ts`
  ([client](../../../../app/src/services/bankNotificationImports.ts)) owns the
  typed API calls, retry identity, owner generation gate and pure helpers.
- Bases: `ScreenHeader`, `SurfaceCard`, `SectionTitle`, `Text`, `Divider`,
  `StatusBadge`, `IconBadge`, `IconButton`, `StatusMessage`, `BaseButton`,
  `BaseModal` (mapping delete confirmation), `BaseBottomSheet` (mapping create),
  `FormField` + `BaseTextInput`/`BaseSelect`. The shell keeps the shared
  `AppHeader`; no local colors, radii, spacing constants, raw controls or
  `SurfaceCard` overrides. `className` is layout-only.

## States

- Loading (first load, no import rows): `Đang tải thông báo ngân hàng...`.
- Empty imports: `Chưa có thông báo ngân hàng` —
  `Chạy phím tắt Apple để gửi thông báo vào MyPocket.`
- Error with no rows: `Không tải được thông báo ngân hàng` with `Thử lại`;
  retry re-runs the owner-scoped read.
- Error with rows: previously loaded rows stay visible with a danger message
  above the list; the screen never pretends a failed approval succeeded.
- Pending row: source application, status `Chờ duyệt`, amount/direction (or
  `Chưa đọc được số tiền`), masked account identifier and account-timezone
  date; wallet and category selects; `Duyệt` / `Bỏ qua`.
- Committed row: status `Đã ghi` and no approve/reject controls.
  `Trùng` and `Đã bỏ qua` are also read-only states.
- Mapping list: empty `Chưa có mapping nhập tự động.`; each row shows the
  **masked** account identifier returned by the API, source application,
  wallet/category names and mode (`Duyệt trước` / `Tự động`), with a delete
  action only. There is deliberately no edit action.
- Mapping create form: explicit empty fields; the full account identifier is
  typed by the owner. It is never prefilled from a masked API response.
- Mapping delete: confirmation `Xóa mapping?` explains that only future
  automatic import matching is affected and the ledger is unchanged.

## Event → effect

| Event | Effect |
| --- | --- |
| Mount, `ownerID` or `refreshKey` change | Under one generation gate, load imports, wallets, categories and mappings. A response paints only when its owner and generation still match, so switching account can never show the previous owner's rows or mappings. An owner change clears rows, reference data, selections, approval intents, mapping drafts and dialogs before the new read resolves. |
| `Làm mới` / retry | Re-runs the same owner-scoped read; a slower earlier response is discarded by the generation gate. |
| Wallet/category override | Updates only that import's local draft. No request is sent until `Duyệt`. |
| `Duyệt` | Validates a non-empty wallet and category, then `POST /api/v1/notification-imports/{id}/approve` with the retained `Idempotency-Key` and override body. Success clears that import's pending key, replaces the row with the server response and reloads the list. A network timeout keeps the key and exact draft so retry replays the server's committed approval instead of creating a second ledger row. Editing the wallet or category mints a new key before the next send. A `409` reloads the list because the import may already be committed or no longer pending. |
| `Bỏ qua` | `POST /api/v1/notification-imports/{id}/reject`; success updates the row and reloads. Reject only changes inbox state. A `409` means the row is no longer pending, so the list is reloaded rather than retried blindly. |
| `Thêm mapping` | Opens an empty create sheet. Submit validates the source application, full account identifier, wallet, category and mode, then `POST /api/v1/notification-imports/mappings`. Success closes the sheet, clears the typed identifier and reloads mappings. Failure keeps the sheet open with the message; no masked value is ever inserted into the form. |
| `Xóa mapping` | Confirmation first, then `DELETE /api/v1/notification-imports/mappings/{id}`. `404` is treated as already deleted and the list is reloaded. |

## Approval retry identity (no duplicate ledger write)

- Pending approval intents are held per import id in a panel-owned slot map, so
  approving import A and then import B can never overwrite A's key.
- The intent stores `{ key, importID, draft }` where `draft` is the exact
  trimmed wallet/category override pair sent to the server.
- Same import + unchanged draft: reuse the same `Idempotency-Key` indefinitely,
  including after an ambiguous timeout, sheet/route refresh or a later retry.
- Different import or edited wallet/category: mint a new key before the next
  send. After confirmed success the slot is cleared, so a later action cannot
  reuse a consumed key against the committed import.
- On reload, intents whose import is no longer `pending_review` are pruned.
- The server is authoritative: it also keys the transaction writer by
  `bank-import:<request_id>` and rejects a committed import presented with a
  different approval key. The browser never sends the raw notification text or
  a caller-supplied source hash, so it cannot overwrite the canonical hash.

## Mapping and masked identifier policy

The mapping list response masks `account_identifier` in both
`entity.BankNotificationMapping.MarshalJSON` and the import entity. The browser:

- displays only the masked value returned by the API;
- never turns that masked value into an edit/create input;
- offers explicit `Thêm mapping` with an empty full-identifier field and
  `Xóa` with confirmation;
- rejects a pasted value containing mask glyphs (`*`, `•`) with
  `Không dùng giá trị đã che làm số tài khoản. Nhập số đầy đủ.`;
- does not persist the typed identifier in browser storage or logs.

There is no mapping update-by-id endpoint. Creating the same owner + source
application + full account identifier upserts server-side; because the full
identifier cannot be reconstructed from the response, the UI does not pretend
to edit an existing masked mapping.

## Validation

- Approval: wallet and category are required and must resolve to an owner
  non-credit wallet and an active category of the import direction (`expense`
  when the type is unknown), matching the native selector rules.
- Mapping: source application non-empty after trim; full account identifier
  non-empty and free of mask glyphs; wallet and category non-empty; mode is
  `review` or `automatic`. `included_in_reports` defaults to `true`.
- The client never sends `notification_text`, `source_text`, a shortcut secret,
  a device token or a device authority secret.

## Browser acceptance

`cd app && npm run test:bank-imports-owner-switch` drives the actual panel in
Chromium at 375 px. The owner-A approval is held after POST, then the stored
session and owner prop switch to B. The first transition frame hides A's row
and draft; a late success or 409 cannot trigger a B reload, notice or parent
callback. An ambiguous lost response replays the same key/body and records one
commit in the owner-scoped browser fixture.

`cd app && npm run test:bank-imports-real-api` separately drives this route at
375 px against a disposable real Go API, PostgreSQL and Redis. Pending imports
are seeded through the supported shortcut/device-authority API. Chromium proves
approval after a committed response is lost, identical-key/body retry with one
SQL ledger row, reject with no row, mapping create/mask/delete, deep-link reload
and two-owner isolation. A 1440 px desktop pass confirms both terminal rows,
read-only actions, mapping access and no horizontal overflow. The real backend returns 200 with the original receipt
for a committed approval's same key even if a later override body differs; a
different approval key returns 409. The web rotates the key when its draft
changes. Deployed-host acceptance remains open.

## iOS-only limits

- Notification capture and background execution belong to the iOS App
  Intent/Shortcut bridge, not this browser page.
- `POST /api/v1/notification-imports` (raw notification submission) is not
  called from the web slice, so raw notification text never enters browser
  state, DOM, storage or network payloads here.
- `POST|DELETE /api/v1/notification-imports/device-authority` and any stored
  `mpa_` device secret stay iOS-only. This page does not issue, reveal, store or
  revoke background-import authority.
- Push/device-token registration is a separate native delivery feature and is
  not exposed here.
- A browser equivalent for automatic capture would need a separate security
  and permission design; it is not claimed.

## API boundary

Consumes only the owner-scoped session JWT from the stored session, read per
request:

- `GET /api/v1/notification-imports?limit=50`
- `POST /api/v1/notification-imports/{id}/approve` (`Idempotency-Key`)
- `POST /api/v1/notification-imports/{id}/reject`
- `GET|POST /api/v1/notification-imports/mappings`
- `DELETE /api/v1/notification-imports/mappings/{id}`
- read-only `GET /api/v1/wallets` and `GET /api/v1/categories` for selectors.

## Copy

Vietnamese, mirroring the native screen where it exists: `Thông báo ngân hàng`,
`Chưa có thông báo ngân hàng`, `Chạy phím tắt Apple để gửi thông báo vào
MyPocket.`, `Chờ duyệt`, `Đã ghi`, `Trùng`, `Đã bỏ qua`, `Ví`, `Danh mục`,
`Duyệt`, `Bỏ qua`, `Làm mới`, `Thử lại`, `Chưa đọc được số tiền`, `Thu`, `Chi`.
Web-only mapping copy is explicit about masking and automatic-mode server gating.

## Proof

- `node --test app/scripts/bank-notification-imports.test.mjs` — API paths,
  methods and bearer, approval override body and `Idempotency-Key` reuse across
  an ambiguous timeout, rotation on edit/success, per-import slot isolation,
  conflict mapping, mapping create/delete paths, masked-identifier rejection,
  owner/stale generation gate, status/amount/date helpers, rendered pending and
  read-only rows, loading/empty/error/retry, mapping list/create/delete
  confirmation, and absence of device-authority/submit/raw-text surface.
- `npm run check:design`, `npm run test:design`, `npm run build` in `app/`
  (run when the shared worktree is green; other agents' in-flight edits can
  otherwise fail unrelated gates).

### Verification run — 2026-12-08 (local worktree)

| Gate | Result |
| --- | --- |
| `node --test scripts/bank-notification-imports.test.mjs` | PASS 15/15 |
| `node scripts/check-design.mjs` | PASS |
| `npm run typecheck` | PASS |
| `npx vite build` | PASS (1799 modules; chunk-size warning only) |
| `npm run test:design` | PASS (all shared design contracts) |
| `npm run check:design` / `npm run build` | BLOCKED on an unrelated concurrent edit: `docs/design/pages/account-settings/README.md` links `app/src/atomic/organisms/ApiKeysPanel.tsx`, which did not exist in the worktree at gate time. This slice does not own or modify that file. Earlier runs of both gates passed before that concurrent change. |

## Known gaps

- Route, account-menu row and shell/overview bell navigation are coordinator
  integration work; this panel is route-ready but not mounted by this slice.
- Automatic import mode remains server feature-gated; the page can manage a
  mapping in `automatic` mode but does not claim automatic import is enabled.
- Fixture browser E2E (refresh/deep link, 375 px viewport, real login) and the
  coordinator diff review against native behavior are the remaining acceptance
  gates.
- iOS Shortcut capture, physical-device authority revoke/account-switch UAT and
  production migration/UAT remain platform/release gates, not web parity.
