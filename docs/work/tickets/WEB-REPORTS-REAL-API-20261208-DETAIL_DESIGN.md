---
artifact_type: ticket_detail_design
id: WEB-REPORTS-REAL-API-20261208
status: ready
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
