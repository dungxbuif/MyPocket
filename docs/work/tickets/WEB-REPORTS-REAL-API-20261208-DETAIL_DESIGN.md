---
artifact_type: ticket_detail_design
id: WEB-REPORTS-REAL-API-20261208
status: verified
owner: shared
updated: 2026-12-08
approval: owner-approved web parity implementation plan
---

# Reports current-month acceptance against the real API

## Problem and authority

The [web parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) has only fixture browser proof for `/reports`; monthly totals, category groups, trend and Money Insider have not been accepted through the mounted root page against the real Go API. The owner-approved [web port plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) requires action-by-action browser acceptance and owner isolation. This task tests the existing current-month Reports implementation on `main`. The month-navigation candidate is isolated in Draft MR !34 and excluded from this task.

## Approach and acceptance

- Add one disposable PostgreSQL/Redis/Go API/Vite/Chromium browser acceptance, adapting the established `months-real-api.test.mjs` and `jars-real-api.test.mjs` harness patterns without mock HTTP or production data. Create two synthetic owners, two owner-A wallets, income/expense categories, and included/excluded transactions using supported APIs. Pin browser time and account timezone at a month boundary so the selected Reports month is account-local rather than UTC-local.
- At 375 px, enter `/reports` through the real root app. Assert monthly report/Insider requests carry A's Bearer and exact account-local month, no stale or wrong wallet filter. Compare rendered income, expense, net, category and daily trend to the real API response and read-only SQL ledger facts. Select one wallet through the visible shared picker and prove the report and Insider scope and painted values change; reload the deep link and verify the authenticated report. At 1440 px, confirm content/action reachability and no horizontal overflow or fatal console error.
- Switch to a fresh B browser document with only B's session. Prove no A money/category/wallet label paints, B's authenticated API values are separate, and A's cross-owner reads do not leak. Do not write through the Reports UI or touch shared financial data.
- If the test exposes an actual product defect, preserve the failing proof, read `docs/standards/DEBUGGING.md`, and make only a bounded in-scope fix with regression evidence. The test-only path is preferred if the product already behaves correctly. Respect `AGENTS.md` Rule 10; stop at three repeated failures or five total fix/test cycles and leave a Draft MR for human/design review.

The web screen reuses `WalletScopeSelector`, `SurfaceCard`, `SectionTitle`, `Text`, `BaseBarChart`, `BaseTrendChart`, `BaseDonutChart`, `StatusMessage` and `BaseButton`; no new base is planned. A real API browser test is chosen over another fixture-only test because the latter cannot prove backend filtering, timezone, derived totals or owner authorization. The risk is accidentally asserting fixture display values instead of API/SQL facts; compare response bodies and persistence directly. No API/schema/runtime/auth change is planned.

## Verification and reconciliation

Run `npm run test:reports-real-api`, `npm run test:reports-owner-switch`, `npm run check:design`, `npm run test:design`, `npm run build` from `app/`, plus `git diff --check`. Record exact outcomes in this ticket and `docs/work/VALIDATION_MATRIX.md`; update the Reports page proof, parity row, `docs/CONTEXT.md` and `docs/work/BACKLOG.md`. Review requirements, architecture, API, ERD and ADR for contract drift; no change is expected for test-only work. Release notes need no new user-facing entry unless product behavior changes. Local E2E is not authenticated deployed-host UAT.

## Evidence (2026-12-08)

`app/scripts/reports-real-api.test.mjs` and the `app/package.json`
`test:reports-real-api` script are implemented. The test builds and runs a
unique disposable PostgreSQL database, isolated loopback Redis, the real Go
migration/API binaries, the real Vite root app and headless Chromium at 375 px
and 1440 px. It does not stub HTTP and uses read-only SQL only.

Two synthetic owners are seeded only through supported development auth and
owner APIs: owner A by the development seed plus password login, owner B by the
fixture OAuth callback. Both accounts pin `Asia/Ho_Chi_Minh`. Owner A has two
basic wallets, one income category, two expense categories and five
transactions: an included income, an included primary-wallet food expense, an
included secondary-wallet transport expense, a `2026-11-30T23:30+07:00`
pre-boundary expense that belongs to November, and an explicit
`included_in_reports=false` December expense. Owner B has its own wallet,
income/expense categories and two included transactions.

The browser wall clock is frozen at `2026-11-30T17:30:00Z` and the browser
timezone is UTC while the authenticated account timezone is
`Asia/Ho_Chi_Minh`. That instant is already `2026-12-01 00:30` locally but still
November in UTC, so the Reports month can only be `2026-12` if it comes from the
account timezone. At 375 px the real `/reports` route requested
`/api/v1/reports/monthly?month=2026-12&granularity=day` and
`/api/v1/reports/insider?month=2026-12` with owner A's Bearer and no
`wallet_id`. It painted the API aggregate income 5,000,000 đ, expense 500,000 đ
and net 4,500,000 đ, both API-ordered expense category groups with their
counts, the API activity count, the API average daily spend/days and the
Insider wallet labels. The bar chart aria-label and both trend polylines were
recomputed from the real API totals/series and matched exactly. The
pre-boundary 9,999,999 đ and report-excluded 888,888 đ rows were absent from
the API, rendered totals and series.

Read-only SQL over the disposable database matched the aggregate API facts
(income 5,000,000; expense 500,000; 3 eligible rows; food 300,000 ×1 and
transport 200,000 ×1) and the primary-wallet facts (income 5,000,000; expense
300,000; 2 rows; food 300,000 ×1). The real shared `Chọn ví giao dịch` picker
listed both owner-A wallets and the aggregate. Selecting the primary wallet
issued real wallet-scoped monthly/Insider requests with
`wallet_id=<primary>`, repainted income 5,000,000 đ / expense 300,000 đ / net
4,700,000 đ, dropped the secondary category, left exactly one category group
and painted only the primary-wallet Insider rows; the wallet report/Insider API
and SQL readback stayed equal. A full `/reports` deep-link reload restored the
authenticated aggregate report with `Tổng cộng` and no stale `wallet_id`. At
1440 px all sections and both category groups remained painted, there was no
horizontal overflow, and the shared selector was enabled, horizontally
reachable and opened/closed its sheet.

Owner B then ran in a FRESH browser document (owner A's boot script removed,
only B's stored session present), not a same-instance handoff. B painted its own
real API income 1,000,000 đ, expense 100,000 đ and net 900,000 đ plus B's
category and wallet name, with none of A's money, category names, wallet names
or IDs. B's report requests used only B's Bearer, the account-local month and no
A wallet filter. A read-only API check showed B's monthly report with A's wallet
is a real 404; B's Insider with A's wallet returned zero expense and no
categories/expenses; SQL kept A at five rows and B at two. No token or password
appeared in browser URLs, console output or captured API output; no fatal
console error, uncaught exception or unexpected JavaScript dialog was recorded.

Commands and results:

- `cd app && npm run test:reports-real-api` — PASS 1/1 (one test, 0 fail).
- `cd app && npm run test:reports-owner-switch` — PASS 7/7.
- `cd app && npm run check:design` — PASS (333 valid local doc links).
- `cd app && npm run test:design` — PASS 7/7 plus all base contracts.
- `cd app && npm run build` — PASS (typecheck and Vite build; chunk-size warning only).
- `git diff --check` — PASS.

The pre-green correction was harness-only: the transaction API requires a
category, so the fixture now creates and assigns real income categories. No
product defect was reproduced. No product source changed, so requirements,
architecture, API, ERD and ADR contracts are unchanged and no changelog entry
is needed. The test needs local PostgreSQL/Redis/Go/Chrome and remains a local
acceptance gate rather than a protected Alpine CI job. Authenticated
deployed-host `/reports` UAT remains open; same-instance first-frame owner
handoff is already covered by `test:reports-owner-switch`.
