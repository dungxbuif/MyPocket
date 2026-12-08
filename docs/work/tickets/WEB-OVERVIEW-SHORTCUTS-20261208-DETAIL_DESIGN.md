---
artifact_type: detail_design
id: WEB-OVERVIEW-SHORTCUTS-20261208
status: in_review
owner: ai
updated: 2026-12-08
---

# Root web Overview shortcuts: browser acceptance

## Authority and gap

The owner-approved [web parity design](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)
and [Task 6 plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md)
require action-by-action browser proof. The [shell matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md)
still lacks acceptance for Overview **Quản lý** → wallets, **Xem chi tiết** →
current account month, and **Hũ tháng** → jars for the same month. The
[Overview page contract](../../design/pages/overview/README.md) and current
`OverviewPanel.tsx` define those actions; route presence alone is weak proof.

## Test approach

Extend the existing real-root Vite/Chromium fixture pattern used by
`app/scripts/native-shell-navigation-ui.test.mjs`. Keep the actual
`FinancePrototypePage`, `OverviewPanel`, TanStack router, shared bases and
destination panels. Stub only `window.fetch` for a synthetic owner, with a
successful month summary and empty owner-scoped wallets/jars/transactions. Use
a fixed instant close to a UTC/account-timezone month boundary, with the account
timezone `Asia/Ho_Chi_Minh`, to make the expected month key deterministic.
At 375 px and 1440 px, click each visible shortcut and assert the exact route
and `month` search value; reload each destination and assert it remains on the
same route with authenticated content rather than the login gate. Check no
horizontal overflow or fatal console error. If **Hũ tháng** requires the month
summary to finish loading, wait for the real rendered button rather than
calling navigation directly. A failing action should produce a targeted red
assertion before any product fix.

No product code change is planned. If source behavior differs, stop to inspect
whether the fixture or product violates the approved contract; touch only the
relevant Overview/route code after a trustworthy red browser result. Reuse
`SurfaceCard`, `SectionTitle`, `BaseButton`, `StatusMessage` and the existing
destination bases; no new component or styling is needed. No production data
or credentials are used.

## Alternatives, risk and proof

A source-only assertion would repeat the existing route inspection without
proving clicks, month scoping or reload. Production navigation UAT still needs
safe account credentials and remains a separate gate. The main test risk is a
fixture that makes the destination appear to work without rendering its panel;
assert destination-specific content and document reload, not just pathname.

Run the focused Chromium test, `npm run check:design`, `npm run test:design`,
`npm run typecheck`, `npm run build` and `git diff --check`. Reconcile the shell
row in the [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md),
[validation matrix](../VALIDATION_MATRIX.md), Overview spec,
[context](../../CONTEXT.md), [backlog](../BACKLOG.md) and
[changelog](../../releases/CHANGELOG.md). Requirements, architecture, API and
ERD stay unchanged; no ADR is required. Authenticated deployed-host UAT remains
open. Stop after the repository Rule 10 failure/cycle limit.

Approval: this is a test-only acceptance slice under the owner's approved web
parity design and plan, with no new product contract.

## Implementation checkpoint — 2026-12-08

`app/scripts/overview-shortcuts-ui.test.mjs` (`npm run test:overview-shortcuts`)
is the focused acceptance. It mounts the real root `FinancePrototypePage`,
`OverviewPanel`, TanStack router, shared bases and destination panels with only
`window.fetch` stubbed for synthetic owner A. The wall clock is pinned to
`2026-11-30T17:30:00Z` and the browser timezone to UTC while the authenticated
profile keeps `Asia/Ho_Chi_Minh`, so the asserted account-local month
(`2026-12`) cannot be satisfied by a UTC/browser month (`2026-11`). At 375 px
and 1440 px it clicks `Quản lý`, `Xem chi tiết` and `Hũ tháng` and asserts the
exact `/account/wallets`, `/months/2026-12` and `/jars?month=2026-12`
route/search, destination-specific panel content, the owner Bearer on each
read, a full document reload that keeps route and content, no login gate, no
horizontal overflow and no fatal/unexpected console error.

Evidence: `npm run test:overview-shortcuts` PASS 3/3; a temporary negative copy
with account timezone `UTC` failed red at the fixed month boundary, so the
account-local assertion is not vacuous; `npm run check:design`,
`npm run test:design`, `npm run typecheck`, `npm run build` and
`git diff --check` PASS. No product code changed.

Trace: [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md),
[validation matrix](../VALIDATION_MATRIX.md),
[Overview spec](../../design/pages/overview/README.md),
[changelog](../../releases/CHANGELOG.md), [backlog](../BACKLOG.md),
[context](../../CONTEXT.md). Authenticated deployed-host shortcut UAT remains
open; no ADR is required because no public contract, API, schema, security or
runtime behavior changed.
