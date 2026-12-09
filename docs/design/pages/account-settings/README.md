---
artifact_type: screen_design_contract
id: ACCOUNT-SETTINGS
status: implemented
owner: shared
---

# Account settings

Route: More → Tài khoản. This is an authenticated, owner-scoped settings
surface; API keys are managed with JWT/session or a full-owner API key. This
new auth policy is implemented locally, not yet activated in production.

## Composition and bases

- Fixed `MPScreenHeader` and scrollable account settings content.
- Profile/timezone, API-key, and security sections compose
  `MPSurfaceCard(style: .reference)` with `MPMetrics.sectionSpacing`.
- API-key creation/revocation uses the existing shared `MPButton` controls.
- The one-time secret is a flat subsection of the API-key surface, separated by
  `MPDivider`. `MPSensitiveValue` owns masking, VoiceOver-safe reveal/hide and
  Dynamic Type layout; the shared `MPButton` copy action and `MPStatusMessage`
  own the remaining interaction feedback. There is no nested card, local eye
  toggle or screen-local control/card styling.

## API key behavior

- All keys have full same-account read/write authority. No scope selector.
  Before creation show the shared-base warning that a key can read/change all
  account data; existing rows say "Toàn quyền tài khoản". Keep palette/base styles.
- Create sends name and optional expiry, no scopes; old scope metadata/input is
  ignored. Existing keys do not require regeneration. Expiry/revoke/owner checks
  still apply. [Public/agent guide](../../../guides/api-keys.md).

- `GET /api/v1/api-keys` lists only metadata; it never returns a prior secret.
- Create returns a secret once. Keep it masked in transient view state and show
  the warning that it is one-time only. Revealing changes presentation only and
  never persists the secret. The revealed value disables ordinary iOS text
  selection, keeping clipboard handling on the bounded copy action. When the
  scene becomes inactive or enters the background, reset reveal state; returning
  to the app keeps the same secret masked.
- Tapping “Sao chép API key” copies the exact currently visible secret to the
  system pasteboard. It is local-only and expires after five minutes; the app
  does not log or persist it. Announce “Đã sao chép API key.” to VoiceOver and
  show the same success status in the card.
- Leave/reload the route and the one-time secret is no longer available. A new
  key can be created; an existing key cannot be revealed again.
- Revoke remains an explicit destructive action and removes the key from the
  visible list after the API succeeds.
- Reopening filters revoked metadata out of the native active-key list; raw API
  history remains. Revoking the just-created key clears its transient secret/copy
  confirmation. Actual API UI verifies create/copy/revoke/leave/reopen against
  rebuilt local backend, separately from fake-session warning layout coverage.

## States and verification

The API-backed native UI regression reveals the one-time secret, confirms a
long press does not expose the ordinary iOS text-selection menu, sends the app
through Home/background, reactivates it and requires the same value to be
masked. This verifies the interaction on the signed iPhone 16 simulator; visual
inspection of a physical app-switcher snapshot remains an owner acceptance gate.

The copy control is present only while the one-time secret is in memory. The
copy action and confirmation reuse controls with accessible labels and at
least a 44pt touch target. Unit tests verify the exact clipboard payload and
empty-secret no-op; API-backed UI regression verifies that tapping the screen
action presents confirmation. The test runner does not read UIPasteboard across
the iOS process boundary. The shell now reserves a dedicated Feedback dock, but
physical-device layout and VoiceOver acceptance remain open. This remediation
does not change API, auth, persistence or server schema. See
[validation](../../../work/VALIDATION_MATRIX.md) and
[API-key ticket](../../../work/tickets/TICKET-10-01-quan-ly-api-key.md).

## Web port contract — API-key lifecycle (ApiKeysPanel)

Web port of the native API-key surface in `AccountView`
([source](../../../../mobile-ios/MyPocketIOS/Features/Assistant/AssistantViews.swift))
against the existing owner-scoped
[handler](../../../../backend/internal/controller/http/api_key_handler.go).
Slice source: [WEB-MOBILE-PARITY plan](../../../superpowers/plans/2026-12-08-mypocket-web-port.md) ·
[detail design](../../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md) ·
[design gateway](../../README.md) · [base contracts](../../system/BASE_COMPONENTS.md).

### Route and composition

- The panel is mounted at `/account/api-keys` under the authenticated account
  tab and linked from the account menu. Like
  [ObligationsPanel](../../../../app/src/atomic/organisms/ObligationsPanel.tsx)
  it takes `{ ownerID, refreshKey?, onChanged? }` and owns fetching, state and
  composition. The route mounts it with an owner key.
- Files: [panel](../../../../app/src/atomic/organisms/ApiKeysPanel.tsx) ·
  [client](../../../../app/src/services/apiKeys.ts).
- Bases: `ScreenHeader`, `SurfaceCard`, `Text`, `Divider`, `StatusMessage`,
  `BaseButton` (including `danger` for revoke), `FormField` +
  `BaseTextInput`, `BaseModal` (revoke confirmation). No local colors, radii
  or raw native controls; `className` is layout-only.

### States

- Loading: `Đang tải API key…` on first load with no rows.
- Empty: `Chưa có API key.`
- Error: `Không tải được danh sách API key.` with `Thử lại`; a failed reload
  keeps previously loaded rows with a danger message above the list.
- Every key row shows the name, `Toàn quyền tài khoản` and a `Thu hồi` danger
  button; an `expires_at` row additionally shows `Hết hạn dd/mm/yyyy` or
  `Đã hết hạn` (web addition; native has no expiry rows in practice).
- Full-access warning above the list, same copy as native: `API key có toàn
  quyền đọc và thay đổi dữ liệu tài khoản của bạn. Chỉ chia sẻ với dịch vụ bạn
  tin tưởng.`
- Create area (like the native inline editor): `Tên key` input with create and
  cancel actions.
- One-time secret block, only in component memory while a created key exists:
  `Secret chỉ hiển thị một lần`, masked placeholder, `Hiện API key` /
  `Ẩn API key` toggle, `Sao chép API key` and `Đã sao chép API key.` status.
- Ambiguous create notice (see below) renders while a create attempt has no
  confirmed outcome.

### Event → effect

| Event | Effect |
| --- | --- |
| Mount, `ownerID` or `refreshKey` change | `GET /api/v1/api-keys` under a generation counter; older-generation responses never paint. On `ownerID` change (including logout) every row, draft, dialog and the one-time secret reset; the secret is never written to storage so an owner switch cannot leak it. |
| `visibilitychange` to hidden | Re-masks the one-time secret (`revealed = false`); the masked placeholder replaces the secret in the DOM and the accessibility tree. The secret itself stays in transient state until a clear event (owner change, revoke of that key, unmount/navigation). |
| Create submit | Validates the trimmed name client-side, then `POST /api/v1/api-keys` with `{ name }` only. Success stores the returned secret in component state, masked by default, and reloads the list. HTTP failures (400/401/5xx) keep the draft and show the server message; the user may resubmit. |
| Ambiguous create (network timeout, no HTTP response) | The backend create is not idempotent, so the panel never retries and never claims the returned secret exists. It shows the notice below, reloads the list and lets the owner decide. |
| `Hiện API key` / `Ẩn API key` | Toggles presentation only; never persists or refetches the secret. |
| `Sao chép API key` | Copies the exact in-memory secret once via the async clipboard API; success shows `Đã sao chép API key.` No copy control exists without a secret. |
| `Thu hồi` | Explicit `BaseModal` confirmation `Thu hồi API key?` — `Ứng dụng đang dùng key này (ví dụ MCP) sẽ mất quyền truy cập ngay và không khôi phục được.` — then `DELETE /api/v1/api-keys/{id}`. Success removes the row and clears the transient secret if it belongs to that key; failure shows `Không thể thu hồi API key.` |
| Unmount / navigation | State (including the secret) is destroyed with the component; leaving the screen and returning never revives a secret. |

### Secret handling and validation

- The one-time secret, masked placeholder and reveal flag live only in
  component state. It is never written to `localStorage`,
  `sessionStorage`, cookies, URLs, `console` output or test output; the
  loading/generation gate also prevents a stale create response from another
  owner paint or secret.
- Masked rendering shows `••••••••••••`; while masked, the secret string is
  absent from the DOM and the accessibility tree. The revealed value uses
  `select-none` so ordinary browser selection stays bounded like native, and
  copy is the supported transfer path.
- Name validation mirrors the backend: trimmed, non-empty, at most 80 chars
  (`Nhập tên API key.` otherwise). `GET` metadata never contains a secret;
  rows with `revoked_at` are filtered out of the active list (raw API history
  stays).
- No automatic create retry exists at any layer: the create request carries no
  `Idempotency-Key` because the backend create has no such contract.

### Ambiguous create policy

When `POST /api/v1/api-keys` fails with a network error (no HTTP response),
the outcome is unknown. The panel: (1) does not retry, (2) does not pretend a
secret exists, (3) reloads the list, and (4) shows:
`Không nhận được phản hồi sau khi tạo API key. Không tự động thử lại vì server không hỗ trợ tạo key idempotent; thử lại có thể tạo thêm key mới. Kiểm tra danh sách bên dưới: nếu key vừa tạo xuất hiện mà bạn không giữ được secret, hãy thu hồi key đó rồi tạo key khác.`

### Copy

`API keys`, `Chưa có API key.`, `Toàn quyền tài khoản`, `Tạo API key`, `Tên key`,
`Tạo`, `Hủy`, `Thu hồi`, `Thu hồi API key?`, `Ứng dụng đang dùng key này (ví dụ
MCP) sẽ mất quyền truy cập ngay và không khôi phục được.`, `Không thể thu hồi
API key.`, `Secret chỉ hiển thị một lần`, `Hiện API key`, `Ẩn API key`, `Sao
chép API key`, `Đã sao chép API key.`, `Không sao chép được API key.`, `Không
tạo được API key.` — mirroring the native Vietnamese copy.

### API dependency

Owner-scoped JWT from the stored session read per request; only
`GET|POST /api/v1/api-keys` and `DELETE /api/v1/api-keys/{id}` are consumed,
unchanged from [handler](../../../../backend/internal/controller/http/api_key_handler.go).
Create sends `name` only; `expires_at` is not sent because the native
`AccountView` create flow does not expose expiry.

### Proof

- `node --test app/scripts/api-keys.test.mjs` — list/revoke path and payload
  contracts, active filtering, name validation, ambiguous-create detection and
  no-retry/no-secret-claim policy, no-storage/no-log guarantees for the
  secret, owner token switch, and rendered masked/revealed/copy/revoke
  confirmation states.
- `npm run test:api-keys-real-api` (`app/scripts/api-keys-real-api.test.mjs`)
  — disposable real Go API/PostgreSQL/Redis/headless Chromium at 375 px and
  desktop. Owner A creates through the real editor with exactly one POST, the
  masked one-time secret is absent from the DOM until explicit reveal, the
  revealed secret copies exactly and matches a page-computed SHA-256 against
  SQL `secret_hash`, the metadata GET never returns a secret, leave/return
  erases the secret block, explicit revoke persists `revoked_at` and leaves
  the key unauthorized (401), and a disposable API-created expiring key shows
  its account-timezone label and returns 401 after a disposable SQL backdate.
  Owner B cannot list or revoke A's key and every browser request carries the
  current stored Bearer. A committed create whose browser response is dropped
  at the CDP Response stage is not retried and never claims a secret. No
  expiry creation is claimed from the UI.
- `npm run check:design`, `npm run test:design`, `npm run build` and
  `git diff --check` in `app/` pass.

### Known gaps and platform limits (API-key slice)

- Face ID / remembered-device login, push-device authority, session/token
  management, and bank-import device tokens are platform-specific with no
  browser/server contract; they stay out of this slice and are not mimicked.
- Browser clipboard copy cannot be made local-only with a five-minute expiry
  like the iOS `UIPasteboard` `expirationDate`; the OS/browser may retain
  clipboard history. Copy remains explicit and one-shot at the UI level.
- Expiry input is omitted for native parity even though the backend accepts
  `expires_at`; existing expiring keys still display their expiry status.
- Route integration (`router.tsx`, account menu) is done; the disposable
  real-API Chromium acceptance above covers login/deep link, 375 px/desktop and
  owner switch. Deployed-host authenticated UAT remains open.

## Web port contract — Settings CSV export (SettingsPanel)

Web port of the native `SettingsView` and `TransactionCSV`
([native source](../../../../mobile-ios/MyPocketIOS/Features/Secondary/SecondaryFeatureViews.swift),
`SettingsView` at ~4294 and `TransactionCSV` at ~4237) against the existing
unpaginated owner ledger
([ListTransactions](../../../../backend/internal/controller/http/transaction_handler.go):
`GET /api/v1/transactions` without paging/filter parameters returns the whole
ledger). Slice source: [WEB-MOBILE-PARITY detail design](../../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)
(settings paragraph) · [design gateway](../../README.md) ·
[base contracts](../../system/BASE_COMPONENTS.md).

### Route and composition

- The panel is mounted at `/account/settings` under the authenticated account
  tab and linked from the account menu. It takes
  `{ ownerID: string; refreshKey?: number }`; the route keys it by owner.
- Files: [panel](../../../../app/src/atomic/organisms/SettingsPanel.tsx) ·
  [CSV service](../../../../app/src/services/settingsExport.ts) ·
  [reminder service](../../../../app/src/services/dailyReminder.ts) ·
  [service worker](../../../../app/public/sw.js).
- Bases: `ScreenHeader`, `SurfaceCard`, `Text`, `StatusMessage`, `BaseButton`,
  `FormField` + `BaseTextInput` (account-local time), `BaseSwitch` (reminder),
  `BaseModal` (revoke-all confirmation). No local colors, radii or raw native
  controls; `className` is layout-only. The reminder switch is real and only
  appears when the server capability and this browser both allow it.

### CSV contract (native parity)

- Columns exactly match native `TransactionCSV`:
  `Ngày, Loại, Ví, Danh mục, Số tiền, Ghi chú, Với, Địa điểm`; rows are a
  header line plus one line per transaction, joined with `\n` and a trailing
  `\n`.
- `Ngày` renders `occurred_at` in the account timezone as `YYYY-MM-DD`
  (`dateKeyAt`); the filename uses the same account timezone for its date
  segment: `mypocket-giao-dich-YYYY-MM-DD.csv` (native uses device-local
  `MPFormat.calendarDateString`; web has no device-local calendar and uses the
  account timezone from `AccountTimezoneContext`, the same source the native
  reads from the profile). An unparseable timestamp renders an empty date
  (native would print the current date; web refuses to fabricate a date in a
  financial export — documented deviation).
- `Loại` mirrors native kind labels: `Chuyển ví` when `transfer_id` is set;
  `Thu`/`Chi`; `adjustment` renders `Điều chỉnh tăng`/`Điều chỉnh giảm` by
  `adjustment_direction`; unknown types fall back to the raw type.
- `Ví`/`Danh mục` resolve `wallet_id`/`category_id` through fresh
  wallet/category name maps fetched per export; unknown ids render empty like
  native. `Số tiền` is the raw integer amount with no separators.
- `Với` joins `with` names with `"; "`; `Địa điểm` is `location_label`. Both
  are optional server fields (S1 schema) and render empty until present.
- Row order is `occurred_at` descending (native ordering); web breaks exact
  timestamp ties by `id` descending for determinism.
- Cell escaping matches native: a cell containing `,`, `"` or a line break is
  wrapped in double quotes with inner quotes doubled. Two deliberate web
  hardenings, documented deviations: (1) a lone `\r` also triggers quoting
  (native would emit a corrupt line); (2) free-text cells (wallet name,
  category name, note, with-names, location label) that begin with `=`, `+`,
  `-`, `@`, a tab or CR are prefixed with `'` so spreadsheet applications do
  not evaluate them as formulas (CSV injection). Date, kind and amount cells
  never start with those characters and are untouched.
- Encoding: the downloaded file is UTF-8 with a leading BOM (`\uFEFF`),
  matching `SettingsView.exportCSV`; MIME type `text/csv;charset=utf-8`.

### Data handling and owner isolation

- Export is on-demand: each click fetches `GET /api/v1/transactions`
  (unpaginated whole ledger), `GET /api/v1/wallets` and
  `GET /api/v1/categories` in parallel through the shared `apiRequest`
  transport with the current stored session token. Nothing is cached or
  memoized between clicks, so a previous owner's ledger can never be re-used.
- The CSV exists only in memory: it is never written to `localStorage`,
  `sessionStorage`, cookies, the URL, `console`, or any test output; no
  storage path exists in the service or panel.
- Owner change (account switch, logout) during an export: the panel aborts
  the in-flight request (`AbortController`), the service discards the
  response if the signal aborted after the network completed and never builds
  or downloads the CSV, the panel's generation/owner guard drops the stale
  result so it cannot paint, and transient status resets. Unmount aborts too.
- Download path: `Blob` → `URL.createObjectURL` → programmatic
  `<a download>` click → `URL.revokeObjectURL` immediately after the download
  starts (deferred one tick so the browser has dereferenced the blob). The
  object URL never lives in component state and is always revoked.

### States and event → effect

| State / event | Effect |
| --- | --- |
| Idle | `Xuất dữ liệu` card with the real-data warning and the `Tạo tệp CSV` button. |
| Exporting | Button shows `Đang xuất dữ liệu…` (`aria-busy`), is disabled; no spinner-only mystery state. |
| Success | `Đã tạo N dòng.` status message (native copy, N = ledger size). |
| Empty ledger | `Chưa có giao dịch để xuất.` and no file is created. Web deviation: native would create a header-only file; web refuses to hand the user an empty "real financial data" download. |
| Error (network/API failure) | `Không tạo được tệp CSV. Cần kết nối mạng.` (native copy) with a `Thử lại` ghost button that re-runs the same export path. |
| Owner switch / unmount | Abort + discard + revoke/reset as above; a previous owner's CSV can never download after the switch. |

### Daily spending reminder (Web Push)

Native `SettingsView` schedules an iOS local notification. The web equivalent is
the existing owner-scoped Web Push backend, consumed unchanged:
`GET|PUT /api/v1/notifications/daily-reminder` and
`POST|DELETE /api/v1/notifications/web-push-subscriptions[/{id}]`
([handler](../../../../backend/internal/controller/http/daily_reminder_handler.go) ·
[usecase](../../../../backend/internal/usecase/daily_reminder.go)).
Detail design and gates:
[WEB-DAILY-REMINDER detail design](../../../work/tickets/WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md).

- The card always shows the native heading `Nhắc ghi chi tiêu hằng ngày` and the
  privacy sentence `Thông báo chỉ nhắc, không chứa số liệu.` plus truthful
  timing copy (`Thông báo có thể đến trễ vài phút tùy mạng và thiết bị`); it never
  promises a specific arrival minute.
- The `BaseSwitch` is rendered only when **all** hold: the browser exposes
  Service Worker + Push API + Notification on a secure context and the status
  payload reports `capability.sender_configured`,
  `capability.delivery_available` and a non-empty `capability.vapid_public_key`.
  Until the status read resolves the card shows `Đang tải cài đặt nhắc…` and no
  switch, so the UI never implies a capability the server has not advertised.
- Enable is ordered: request `Notification.requestPermission()` directly inside
  the switch click (user gesture preserved) → if not `granted`, stop with
  `Trình duyệt đang chặn thông báo cho trang này…` → subscribe with the returned
  VAPID public key → `POST` the serialized `{endpoint, keys, device_label}` →
  only after that `PUT {enabled:true, minute_of_day}`. A failed registration
  leaves the switch off, sends no enable `PUT`, and locally unsubscribes the new
  orphan subscription.
- The time field uses `BaseTextInput type="time"`, one minute precision. `Lưu
  giờ` writes `minute_of_day` with the current `enabled` flag; the API stores it
  against the account timezone, which the label shows from `status.timezone`
  (falling back to `AccountTimezoneContext`). Invalid input shows
  `Chọn giờ hợp lệ (00:00–23:59).`
- Disable writes `PUT {enabled:false, ...}` first; only after it succeeds does the
  card `DELETE` the remembered subscription id and always `unsubscribe()` the
  browser locally. If the remote delete fails the preference is already off and
  the copy says the server retires the registration on a failed send. If the
  preference write fails the switch stays on and no local unsubscribe happens.
- `Thu hồi tất cả trình duyệt…` opens a `BaseModal` confirmation, then calls the
  collection `DELETE`, forgets the remembered id, unsubscribes locally and
  re-reads the status.
- Owner switch and logout are a privacy fence: `auth.ts` emits a session-boundary
  event before the old session is removed/replaced. An explicit logout purges
  owner-scoped state immediately, starts the browser unsubscribe at once, and
  waits at most three seconds (`SESSION_REVOCATION_TIMEOUT_MS`) for the server
  `DELETE` with the departing owner's captured token before removing the stored
  session; the page shows a logout loading state during the wait. An offline or
  slow server settles at the bound and still completes locally. A session
  written concurrently (owner switch or re-login) is never removed by the late
  logout, while an access-token refresh in the same lineage still completes it.
  Owner switches revoke fire-and-forget, and a logout event for an owner other
  than the remembered registration never unsubscribes that registration
  locally. Only the opaque `{ownerID, subscriptionID}` pair is remembered, in
  memory; endpoint and keys are never stored, logged, cached or placed in a
  notification payload.
- The card states that signing out on another device cannot retract this
  browser's registration and points at revoke-all for account-level removal.
- Denied permission, missing Push API/secure context and an iOS Safari tab (not
  installed to the Home Screen) show actionable, truthful copy; iOS explains
  Share → `Thêm vào Màn hình chính` and requests no permission from the tab.
- `/sw.js` handles `push` by showing only the generic `MyPocket` /
  `Đến giờ ghi lại chi tiêu hôm nay.` notification. It ignores `event.data`
  entirely, never reads the cache or network for it; clicking focuses an existing
  same-origin window or opens `/`.

### Copy

`Cài đặt`, `Nhắc ghi chi tiêu hằng ngày`, `Thông báo chỉ nhắc, không chứa số
liệu.`, `Thông báo có thể đến trễ vài phút tùy mạng và thiết bị…`, `Đang tải
cài đặt nhắc…`, `Bật nhắc ghi chi tiêu hằng ngày`, `Giờ gửi theo múi giờ tài
khoản`, `Lưu giờ`, `Đã lưu giờ nhắc.`, `Đang bật cho tài khoản này.`, `Đang
tắt.`, `Thu hồi tất cả trình duyệt…`, `Thu hồi tất cả đăng ký nhận nhắc?`,
`Đã thu hồi tất cả trình duyệt nhận nhắc và tắt nhắc cho tài khoản này.`,
`Đăng xuất ở thiết bị khác không thu hồi đăng ký nhận nhắc trên trình duyệt
này; dùng “Thu hồi tất cả trình duyệt” khi cần tắt nhắc trên mọi thiết bị.`,
`Xuất dữ liệu`, `Tạo tệp CSV gồm toàn bộ giao dịch để lưu hoặc mở bằng
bảng tính. Tệp chứa số liệu thật của bạn; hãy chỉ chia sẻ cho nơi tin cậy.`,
`Tạo tệp CSV`, `Đang xuất dữ liệu…`, `Đã tạo N dòng.`, `Chưa có giao dịch
để xuất.`, `Không tạo được tệp CSV. Cần kết nối mạng.`, `Thử lại` — mirroring
the native Vietnamese copy where it exists, plus the truthful reminder
permission/unsupported copy above.

### API dependency and permissions

- Authenticated owner only; reads require the stored JWT/session token
  re-read per request (API keys with full-owner authority also work through
  the unchanged backend policy). No new or changed server contract: the
  unpaginated `GET /api/v1/transactions`, `GET /api/v1/wallets` and
  `GET /api/v1/categories` handlers are consumed as-is; `signal` is the only
  transport addition (forwarded by the shared `apiRequest`).
- Timezone comes from `AccountTimezoneContext` (initialized from the profile),
  the web equivalent of the native `api.profile()` read.

### Proof

- `node --test app/scripts/settings-export.test.mjs` — CSV escaping
  (quote/newline) parity with the native `TransactionCSVTests` expectation,
  formula-injection defusing, kind labels, account-timezone dates and
  fallback, descending row order, UTF-8 BOM + filename, empty ledger (no
  download), API/network errors (no fake success, retry available), fresh
  uncached fetches, per-request owner token switch, abort + post-response
  discard with no download, and no-storage/no-log source guards plus
  blob-URL revoke.
- `npm run test:settings-export-real-api` in `app/` — disposable real Go
  API/PostgreSQL/Redis/Chromium acceptance (1/1, ~5–8 s) for two synthetic
  owners. Owner A's 122 transactions were seeded only through the supported
  `POST /api/v1/transactions` API. The real `/account/settings` route at 375 px
  and 1440 px downloaded a UTF-8-BOM file with the exact eight-column header,
  one header plus 122 records, descending `occurred_at` order, account-timezone
  dates including the 16:59Z/17:00Z `Asia/Ho_Chi_Minh` boundary, quoted comma
  notes, doubled-quote notes, an embedded-newline note, apostrophe-defused
  formulas, resolved wallet/category names and the real S1 `Với`/`Địa điểm`
  values. Two clicks each issued fresh `transactions`/`wallets`/`categories`
  reads under the stored Bearer. A deep-link refresh, both responsive widths
  and no horizontal overflow passed; browser storage, console and URLs held no
  CSV contents or credentials. With A's transactions response held at the CDP
  Request stage, switching the stored session and panel owner to B aborted A's
  export with no A file or A status, and B then downloaded only B's 2 rows
  under B's Bearer.
- `node --test app/scripts/daily-reminder.test.mjs
  app/scripts/daily-reminder-service-worker.test.mjs` — capability truth table
  (supported, denied, no Push API, insecure, iOS tab vs Home Screen), minute ↔
  `HH:mm` bounds, VAPID base64url decoding, subscription serialization (endpoint
  + keys only), stable server error → copy mapping, and source guards that the
  endpoint/keys are never stored or logged and the panel uses shared bases. The
  worker is executed in a `node:vm` fake ServiceWorkerGlobalScope: `push` shows
  only `MyPocket` / `Đến giờ ghi lại chi tiêu hôm nay.` for a malicious payload
  and touches neither cache nor network; `notificationclick` focuses a
  same-origin window or opens `/`.
- `npm run test:daily-reminder-ui` in `app/` — real headless Chromium at 375 px
  and 1440 px against the production panel. Proves permission is requested once
  from the switch click and registration `POST` precedes the enable `PUT`;
  minute 450 saves with `enabled:true`; revoke-all and disable issue the right
  `DELETE`s and unsubscribe locally; denied/unsupported/iOS-tab states expose no
  switch and show actionable copy; a failed registration keeps the switch off,
  sends no enable `PUT` and removes the orphan; an explicit logout holds the
  departing session while the server `DELETE` is in flight (owner-scoped data is
  already purged and the local unsubscribe already started), then clears the
  session on success or at the three-second bound when offline; a replacement
  session written mid-logout stays signed in, and a refreshed access token in
  the same lineage still completes it; owner switch revokes the remembered
  subscription with the departing token and does not paint A on the transition
  frame or after a late A read.
  The real `/sw.js`, delivered a malicious `deliverPushMessage` payload, shows
  only the generic copy.
- `node --test app/scripts/settings-export.test.mjs` (17/17) plus
  `npm run check:design`, `npm run test:design`, `npm run typecheck` and
  `npm run build` in `app/` all pass.

### Known gaps and platform limits (settings slice)

- Route integration, the account menu row, deep-link/refresh and responsive
  browser E2E are done and covered by the disposable real-API test above.
- `with`/`location_label` columns are emitted and now proven populated from
  the transaction list payload; empty values remain expected for rows without
  S1 data.
- The web daily-reminder client is implemented against the owner-scoped Web Push
  backend (above). What browser simulation cannot prove and remains open for
  release: real OS push delivery to a supported device (the backend must first
  have `WEB_PUSH_ENABLED` plus production VAPID secrets and a fresh worker
  heartbeat), and deployed-host authenticated UAT. The UI deliberately promises
  only "có thể đến trễ", never an exact arrival minute.
- Large-ledger behavior is bounded by the browser download path (122 rows
  proven); no streaming export contract exists yet (the native flow also
  builds the full CSV in memory). Authenticated deployed-host real-owner UAT
  remains open.

## Web port contract — owner-scoped storage foundation (Slice A)

Browser-safe equivalent of the native per-server-URL namespace + accountID
scoping (`OutboxStore`, `MPReadThroughCache`). Unlike native, the web origin is
encoded reversibly instead of hashed, which removes hash-collision risk between
origins. Slice source:
[offline parity audit](../../../work/tickets/WEB-OFFLINE-PARITY-20261208-AUDIT.md)
(Slice A) · [plan Task 6](../../../superpowers/plans/2026-12-08-mypocket-web-port.md).
This slice stores no financial rows and adds no queue/outbox.

### Files

- [helper](../../../../app/src/services/ownerScopedStorage.ts) — namespace,
  safe read/write/remove, legacy migration, purge.
- [auth](../../../../app/src/services/auth.ts) — session bootstrap, account
  switch and logout boundaries.
- [assistant panel](../../../../app/src/atomic/organisms/FinanceAssistantPanel.tsx)
  — the only consumer today (conversation pointer).
- [proof](../../../../app/scripts/owner-scope-storage.test.mjs).

### Namespace contract

- Scoped keys are
  `mypocket.owner.v1.<origin-segment>.<owner-id>.<kind>`. The origin segment is
  the normalized server origin (`VITE_API_BASE_URL` origin, or
  `location.origin` when the API base is relative/empty) passed through
  `encodeURIComponent`, with `.` escaped. This is a reversible, collision-free
  encoding: no hashing is involved, so distinct origins can never share a
  namespace, even if an origin is deliberately crafted to look like another
  host/path. The owner and kind segments use the same escaping, so separators
  cannot be forged.
- Raw path/case variants of the same origin normalize to one segment
  (`https://A.Example.test/v1` and `https://a.example.test/other` are the same
  namespace); scheme, host, subdomain and non-default port remain distinct.
- Kinds are lower-case dotted names; Slice A defines `advisor.conversation`
  only.
- `mypocket.auth.session.v1` stays a single unscoped key with its existing
  `{ token, user, expiresAt, refreshToken, refreshExpiresAt }` shape: it is the
  login bootstrap, so the owner id is only known after reading it. Token
  contents, refresh behavior and expiry semantics are unchanged.
- The session is never used to look up another owner's scoped key; scoped
  reads always require the caller to pass the owner id it is rendering.

### Event → effect

| Event | Effect |
| --- | --- |
| Same-owner login / token refresh | Scoped data is kept; the assistant conversation pointer survives reload and re-login. |
| Login as a different owner (no explicit logout) | The previous session's owner id is read first, then that owner's scoped keys and legacy pointer are purged before the new session is written. The new owner's own scoped data is untouched. |
| Login with no trustworthy previous session (first login, externally cleared session) | All scoped namespaces on this origin are purged before the session is written, so an orphaned pointer can never be attributed to the new owner. |
| Logout (`clearSession`) | Session key removed, then every scoped key and every legacy assistant pointer on this origin is removed. This purge is scoped to pointer data because Slice A stores no queue. A future durable outbox must define an explicit hold-on-logout policy (owner-bound, durable, replayable) and must **not** reuse this blanket purge. |
| Assistant owner change (`ownerID` prop) | The conversation component is remounted by `key={ownerID}`; prior messages, conversation id and in-flight run state cannot paint under the new owner. |
| Assistant first send | The returned `conversation_id` is written under the owner + origin namespace, replacing the old unscoped pointer. |

### Purge scope and future durable outbox

Logout, account switch, malformed-session recovery and fresh login currently
purge owner pointer data only. That is safe because Slice A persists nothing
that must survive a session. It is **not** a template for durable writes.

If a later slice adds an offline outbox, receipt journal or any queued
financial mutation, it needs its own explicit hold-on-logout policy: queued
items must be held for the same owner across a session boundary (or discarded
only with explicit owner consent), never deleted as a side effect of
`clearSession()`/`purgeAllOwnerScopes()`. Do not route durable queue keys
through `mypocket.owner.v1.` and rely on the blanket purge.

### Legacy migration

- Pre-Slice-A pointer keys were `mypocket.advisor.conversation:<ownerID>`. On
  first read for the **same** owner they are copied into the scoped namespace
  and deleted. A legacy key that belongs to another owner is never read,
  migrated or deleted by that call.
- Logout and fresh-login purges remove every
  `mypocket.advisor.conversation:*` key, so unvisited legacy pointers do not
  survive a logout.
- Only the assistant pointer is migrated. No other unscoped web key exists in
  this slice.
- The earlier draft of this slice used a 64-bit FNV-style origin hash. That
  format is retired; hashed keys are never read. They are unreachable under the
  new encoded namespace and are removed by the same logout/fresh-login purge,
  so an upgrade cannot leak an old hashed value into a new origin scope.

### Corrupt / malformed storage

- Invalid JSON in a scoped key is deleted for that owner only and the caller's
  fallback is returned; the reader never falls through to another key or
  another owner's value.
- A corrupt or shape-invalid session (`bad JSON`, missing token, missing
  `user.id`) is removed and **all** scoped namespaces are purged, because the
  previous owner is unknown. Re-login is required; choosing data loss over a
  possible cross-owner read is deliberate.
- Storage access errors (private mode, quota) are swallowed: reads return
  `null`/the fallback, writes report failure, and UI state continues in memory.
  Storage unavailable is not treated as authenticated data.

### Migration limits and non-parity

- Browser `localStorage` is plaintext; there is no Keychain/AES-GCM equivalent.
  Only a conversation pointer is stored here, never tokens/keys beyond the
  existing session and never ledger rows.
- Storage is per browser profile/device. The native cross-device story does not
  apply; nothing is synced.
- Changing `VITE_API_BASE_URL` changes the origin segment, so previously scoped
  data becomes orphaned under the old segment. It stays unreachable by the new
  scope and logout/fresh login clears it; there is no background re-keying
  migration.
- Opening the assistant for an owner is the only lazy legacy migration path;
  otherwise the pointer is discarded at logout.
- `api.ts` refresh rotation still writes the session key directly. It never
  changes owner, so it does not need the purge path, but any future code that
  writes a session must go through `writeSession` or it can bypass the
  owner-switch purge.
- Multi-tab note: the web app keeps one session per origin; a logout in one tab
  purges scoped data for all tabs on that origin (the shared session is gone
  too). There is no per-tab owner isolation.
- Boot-time profile fetch failure already calls `clearSession()`, so a
  transient authenticated-startup error now also clears scoped pointers and
  requires a fresh login. That matches the pre-existing token-loss behavior and
  never leaves data readable.

### Proof

- `node --test app/scripts/owner-scope-storage.test.mjs` — origin + owner key
  isolation, collision-free and reversible origin segments (distinct origins
  that share a host/path prefix stay distinct; raw path/case aliases collapse
  to one namespace), owner-only purge, purge-all scope limits, corrupt JSON
  fallback without cross-owner read, owner-bound legacy migration,
  account-switch purge, same-owner re-login preservation, logout purge,
  malformed-session purge, fresh-login orphan purge, origin normalization and a
  source guard that the assistant panel uses the helper instead of raw
  `localStorage`.
- `npm run typecheck`, `npm run check:design`, `npm run test:design` and
  `npm run build` in `app/`.
- Out of scope: outbox, receipts, capability gating, read cache (Slices B–F).
