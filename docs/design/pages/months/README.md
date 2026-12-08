# Tháng — root web route

Route `/months/{YYYY-MM}`. The route is composed by `FinancePrototypePage` and
renders `MonthDetailPanel`. The month report/note contract is shared with the
[month-detail page contract](../month-detail/README.md); this page records the
root-web owner-isolation behavior for the same screen.

## Composition

| Region | Base | Behavior |
| --- | --- | --- |
| Header and month picker | `PageBackHeader`, `FormField`, `BaseSelect`, `Text` | Shows the validated account-local `YYYY-MM` and adjacent month options. A dirty note requires confirmation before navigation. |
| Summary, category and jar context | `SurfaceCard`, `Text`, `Progress`, `StatusMessage`, `BaseButton` | Renders only the selected owner's server-provided month summary. Empty and error states never expose a previous owner's data. |
| User note | `SurfaceCard`, `FormField`, `BaseTextArea`, `BaseButton`, `StatusMessage` | Save/discard/delete are explicitly scoped to the selected owner and month. The draft is cleared when the owner changes. |

Only existing bases are used. The screen does not add local cards, controls or
palette overrides.

## Owner binding

- `MonthDetailPanel` requires `ownerID`; the page passes
  `key={auth.user?.id ?? ""}` and `ownerID={auth.user?.id ?? ""}`, so an auth
  boundary remounts the panel for the new owner.
- The panel also guards prop-only owner switches on the same mounted instance:
  the current `(ownerID, month)` scope is captured synchronously in a ref and
  every load/save/delete completion checks it before painting.
- Rendered summary, note, errors and actions are gated by the scope that
  produced them. The first frame after changing owner or month shows loading
  rather than any previous-scope content, before the clearing effect runs.
- When `ownerID` changes, the previous summary, note draft, note/save errors and
  pending save state are cleared immediately. A late owner-A load, save readback
  or delete readback cannot paint into owner B.
- A successful write only reads the month back while the stored session still
  belongs to the owner and month that started the write. The readback therefore
  cannot use the next owner's token.
- A synchronous submit lock prevents duplicate save/delete requests before the
  React loading state renders. Owner/month changes invalidate the lock so a late
  completion cannot release the next scope's lock.

## Events and effects

| Event | Effect |
| --- | --- |
| Open a month | GET `/api/v1/months/{YYYY-MM}` with the current stored session token. |
| Owner switch | Clear the previous owner's summary/draft immediately, invalidate its callbacks, and GET the same month for the new owner. |
| Select another month | If the note draft is dirty, ask for confirmation; on confirm navigate to the new month and GET it. |
| Save note | PUT `/api/v1/months/{YYYY-MM}/note`; on success and while the owner/month scope is current, refresh the summary and clear dirty state. |
| Clear saved note | Confirm, DELETE the note, then refresh only while the owner/month scope is current. |
| Ledger refresh | `refreshKey` reloads server totals without changing owner binding. |
| API error | Drop the previous scope's summary/draft and report the error without showing crossed-owner data. |

## States, validation, and source of truth

- Loading, error and empty states never masquerade as a real month.
- `is_complete` is informational; completed months remain editable.
- The selected month must be a valid `YYYY-MM`.
- Note identity is `(owner, YYYY-MM)`; changing owner or month never carries a
  draft across the boundary.
- Note length is capped at 5000 characters; whitespace-only content is deleted
  rather than stored as a blank note.

## Copy and proof

Use `Tổng kết tháng`, `Đang tải tổng kết...`, `Ghi chú của tôi`, `Lưu ghi chú`,
`Bỏ thay đổi`, and `Xóa ghi chú`. Apply the shared VND formatter.

Focused owner-isolation proof:

```sh
cd app
npm run test:months-owner-switch
```

The disposable Chromium test mounts the real panel through a real TanStack
memory router with an owner-scoped fetch fixture. It covers a prop-only owner
switch on the same month with a deferred owner-A read, pending owner-A save and
delete completions after switching to B, B draft isolation, dirty-note month
confirmation, first transition-frame snapshots, and a 375px no-horizontal-overflow check. It also asserts the page
invocation passes both `ownerID` and a per-owner `key`.

Real-stack proof:

```sh
cd app
npm run test:months-real-api
```

The disposable Go API/PostgreSQL/Redis/Vite/Chromium test seeds owner A through
supported APIs, proves API-derived December income/expense/net/count, category
and jar context, the inclusive `01/12/2026 – 31/12/2026` account-timezone range,
note PUT/DELETE with API/read-only-SQL/reload readback, dirty month-change
cancel/confirm, January's separate summary, owner-B fresh-document empty/zero
isolation with Bearer separation, and 375 px/1440 px layout. It needs local
services and is a local gate, not a protected CI job.

Supporting checks:

```sh
cd app
npm run test:calendar
node scripts/settings-months-navigation.test.mjs
npm run check:design
npm run test:design
npm run build
```

Known gaps: authenticated deployed-host UAT for the web month screen remains
pending. This contract covers owner isolation, the note/month interactions and
the local real-stack acceptance above; it does not add web AI monthly narrative,
travel context, or freeze/close behavior.
