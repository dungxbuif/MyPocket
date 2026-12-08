# In-app notification inbox page contract

Web port of the native `NotificationsView`
([source](../../../../mobile-ios/MyPocketIOS/Features/Secondary/SecondaryFeatureViews.swift))
against the existing owner-scoped
[notification handler](../../../../backend/internal/controller/http/notification_handler.go)
and [Notification entity](../../../../backend/internal/entity/notification.go).
Slice source: [WEB-MOBILE-PARITY Task 4](../../../superpowers/plans/2026-12-08-mypocket-web-port.md) ·
[parity matrix row 15](../../../work/tickets/WEB-MOBILE-PARITY-20261208-MATRIX.md) ·
[design gateway](../../README.md) · [base contracts](../../system/BASE_COMPONENTS.md).

This slice owns the in-app inbox only. It does not claim APNs delivery and does
not register or revoke device tokens; the native inbox and remote push are
different features.

## Route and composition

- Route: `/account/notifications`, opened from the account/overview bell. Route
  wiring, account-menu row and back affordance are coordinator-owned integration
  work; the panel does not edit the router or shell files.
- Files: `app/src/atomic/organisms/NotificationsPanel.tsx`
  ([implementation](../../../../app/src/atomic/organisms/NotificationsPanel.tsx)) owns
  loading, sections, optimistic mark-read and composition;
  `app/src/services/notifications.ts`
  ([client](../../../../app/src/services/notifications.ts)) owns the typed API
  calls, the account-timezone date and the pure inbox helpers.
- Bases: `ScreenHeader`, `SurfaceCard` (one card per non-empty read state),
  `SectionTitle` (section heading), `IconBadge` (`bell.badge`/`bell` glyph),
  `StatusBadge` (`Mới`), `IconButton` (mark read), `Divider` (between rows),
  `Text`, `BaseButton` (`Thử lại`, `Làm mới`), `StatusMessage` (loading,
  error). The shell keeps the shared `AppHeader`;
  no local colors, radii, glyphs, spacing constants or raw controls.
  `className` is layout-only.

## Preserved native copy

- Title `Thông báo`; loading `Đang tải thông báo...`.
- Empty `Chưa có thông báo` — `Thông báo trong ứng dụng sẽ xuất hiện tại đây.`.
- Load error `Không tải được thông báo` — `Không thể tải thông báo.` with `Thử lại`.
- Mark-read error `Không thể cập nhật thông báo.`.
- Section titles `Chưa đọc · N` and `Đã đọc · N`; unread badge `Mới`; mark-read
  action label `Đánh dấu đã đọc`.
- Row order is the server order (`created_at DESC, id DESC`). Title, body and
  the account-timezone `dd/MM/yyyy` date keep one shared row alignment.

## States

- Loading: `Đang tải thông báo...` only while the first load has no rows.
- Empty: `Chưa có thông báo` copy when the owner has no items.
- Error with no rows: error card with `Thử lại`; retry re-runs the owner-scoped
  load.
- Error with rows: the previously loaded rows stay visible with a danger
  message above the list; no silent success claim.
- Sections: unread then read; a non-empty section is one `SurfaceCard` with
  `Divider` between rows. Empty sections are omitted. Unread meaning is carried
  by the section title, `Mới` badge and mark-read action, not color alone.

## Event → effect

| Event | Effect |
| --- | --- |
| Mount, `ownerID` or `refreshKey` change | Start a new load under the owner generation gate. A response is applied only when its owner and generation still match, so switching account can never paint the previous owner's rows. An owner change clears items, error and loading state before the new read resolves. |
| Initial load | `GET /api/v1/notifications` with the stored session bearer; response is the owner-scoped `Notification[]`. |
| `Làm mới` / retry | Re-runs the same load; the generation gate ignores any slower earlier response, including an earlier request for the same owner. |
| `Đánh dấu đã đọc` | Optimistically stamps `read_at` locally and moves the row into the read section, then `POST /api/v1/notifications/{id}/read`. Success keeps the new state; any failure restores that one row to unread and shows `Không thể cập nhật thông báo.`. The server treats an already-read row as success, so a retry is safe. |
| Owner switch during mark-read | The failure rollback is suppressed when the request owner no longer matches, so a previous owner's row never repaints. |

## API boundary

- `GET /api/v1/notifications` — owner from the JWT, owner-scoped list.
- `POST /api/v1/notifications/{id}/read` — owner-scoped mark-read; id is
  URI-encoded. 404 means the owner does not own that id.
- Every call reads the stored session token per request. No push-token,
  device-authority or APNs endpoints are called from this slice.

## Tests

`app/scripts/notifications-owner-switch-ui.test.mjs` drives the real panel in
Chromium at 375 px. It verifies the first account-switch frame hides the old
owner, B 401 cannot restore A data, late A list/mark-read success/failure
cannot mutate B, and same-owner optimistic rollback still works. The browser
uses an owner-scoped fetch fixture; real API and deployed-host checks remain.

`app/scripts/notifications.test.mjs` covers the service paths and bearer token,
account-timezone date, unread/read split and section copy, the stale-response
owner gate, optimistic mark-read/rollback reducer, and static rendering of the
unread/read sections plus loading/empty/error states.

`npm run test:notifications-real-api` builds a disposable Go API and migration
against a unique local PostgreSQL database and isolated Redis, then drives the
real `/account/notifications` route in Chromium at 375 px. It passes for two
synthetic owners, real list/read and owner-scoped 404 responses, server order,
account-timezone midnight dates, optimistic transition, persisted reload,
real 404 rollback, and no device-token calls. It seeds controlled inbox rows
directly only in the disposable database because the API has no arbitrary
notification producer. It inspects the goal-wallet preference without claiming
notification delivery. Deployed-host UAT remains open.
