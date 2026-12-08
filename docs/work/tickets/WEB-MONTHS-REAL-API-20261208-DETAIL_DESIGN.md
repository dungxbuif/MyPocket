---
artifact_type: detail_design
id: WEB-MONTHS-REAL-API-20261208
status: in_progress
owner: ai
updated: 2026-12-08
---

# Months real-API acceptance and local period disclosure

## Intent and authority

The approved [root-web parity plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) requires real browser verification of each native workflow before parity is claimed. The [matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) marks Months partial: fixture note/save and owner-switch Chromium pass, but real Go API/PostgreSQL browser acceptance and authenticated deployed-host UAT are missing. The native `MonthsView` is a selector over one monthly summary, not a list. This slice implements no list endpoint or invented workflow.

Hydration read [context](../../CONTEXT.md), [backlog](../BACKLOG.md), [standards](../../standards/README.md), [parity design](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md), [root Months contract](../../design/pages/months/README.md), [shared month-detail contract](../../design/pages/month-detail/README.md), `MonthDetailPanel.tsx`, `services/months.ts`, the Go month handler/repository, and the existing disposable real-API harness pattern. No active phase is declared in context.

## Current gap and bounded outcome

The root `/months/$month` route and note actions exist. Current fixture/browser tests prove owner and dirty-draft behavior but do not prove API-derived totals, local time boundaries, category/jar context, note persistence or deletion through the real stack. The shared month-detail contract requires an inclusive local date range with a short account-timezone disclosure; the current panel prints times and the IANA timezone identifier and uses the API's exclusive next-start as its visible end. This mismatch must be demonstrated red before any product edit.

Deliver a real-root Chromium acceptance on disposable Go API, PostgreSQL and Redis with two synthetic owners. Owner A's supported-API seeded wallet/categories/transactions straddle the `Asia/Ho_Chi_Minh` December boundary: an instant before `2026-11-30T17:00:00Z` is November, at/after it is December, and the exclusive January boundary is excluded. Assert API-derived December income, expense, net, transaction count, category totals and local date range; the visible range must be `01/12/2026 – 31/12/2026` (Vietnamese formatting as actually rendered) with the account-timezone disclosure, without time-of-day or the raw IANA ID. A fixed jar seeded via the supported jar API can prove the month page's jar context and `Quản lý hũ` destination only if it can be done without distracting from this slice; do not fake jar data.

Through the real panel, save a nonempty Vietnamese note with exactly one PUT for `2026-12`; verify its API response and read-only SQL `month_notes` row, full reload and unchanged totals. Edit the draft, cancel the real dirty-note month-change confirmation and prove route/month/note stay; then confirm and prove January's separate real summary and empty note. Return to December, discard a dirty change, delete the saved note through real confirmation with exactly one DELETE, and verify API/SQL plus reload. Owner B starts with no transactions/note, sees only zero/empty December state in a fresh document, and cannot read A's note or totals; each browser request must use the current owner's Bearer. Do not describe this as a same-instance first-frame handoff; the existing `test:months-owner-switch` covers that separately. Check 375 px and 1440 px, no horizontal overflow or fatal console errors, exact deep-link reloads and no token/password in URLs or logs.

## Approach and alternatives

Add a focused `app/scripts/months-real-api.test.mjs` plus `test:months-real-api` package entry. Reuse the established disposable pattern: unique database, loopback Redis, Go migration/API binaries, real Vite root app and Chromium; all setup writes use supported authenticated APIs, SQL is read-only for assertions, and cleanup only targets owned resources. The test may reuse code from an existing harness but must avoid HTTP stubs and must not write production data. Use a fixed month and actual account timezone, not the machine's current month. Start with the date-range assertion against the unmodified component and record its red result. If the real API/browser test finds a product discrepancy, read `docs/standards/DEBUGGING.md`, diagnose, then make the smallest change in `MonthDetailPanel.tsx` or a pure formatting helper. Do not modify Go API/schema for a presentation mismatch.

The expected product adjustment is to format `start_at` and the last local date before `next_start_at` as dates, with `theo múi giờ tài khoản` copy; remove the raw IANA identifier from the visible heading. Keep API boundaries and `is_complete` behavior untouched. Reuse `PageBackHeader`, `FormField`, `BaseSelect`, `SurfaceCard`, `Text`, `Progress`, `StatusMessage`, `BaseButton` and `BaseTextArea`; no new base or palette overrides. Alternative rejected: a mocked month JSON browser test; it cannot prove real timezone bucketing, persistence or owner-specific aggregates. Alternative rejected: treating `next_start_at` as an inclusive visible date; that would show `01/01/2027` as part of December.

## Implementation and verification steps

1. Write the focused test with a disposable fixture and explicit API/SQL readbacks. Run the date-range subcase red on the current component; distinguish a trustworthy product failure from harness/environment failures.
2. Apply the minimal presentation fix only after red evidence. Run `npm run test:months-real-api` green, then `npm run test:months-owner-switch`, `npm run test:calendar`, `npm run check:design`, `npm run test:design`, `npm run typecheck`, `npm run build`, and `git diff --check`.
3. Review test honesty, source diff and browser evidence. Reconcile the [Months page](../../design/pages/months/README.md), [month-detail page](../../design/pages/month-detail/README.md), [matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md), [validation matrix](../VALIDATION_MATRIX.md), [backlog](../BACKLOG.md), [context](../../CONTEXT.md), and [changelog](../../releases/CHANGELOG.md). No API, database, auth, architecture, runtime, dependency or standards change is expected; no ADR is planned. If one becomes necessary, stop for review.
4. Respect Rule 10: after three failures on the same path or five total fix/test cycles, mark this artifact blocked, record attempts and root-cause hypothesis, leave a Draft MR, and request human/design review. Never weaken the date boundary, persistence, owner isolation or request-count assertions to achieve green.

## Acceptance boundary

This local slice passes only with a real browser/user flow against the disposable Go API, persistent API/SQL readback, a red-to-green date disclosure assertion, owner B isolation, responsive checks, passing regression/design/build gates and accurate docs. Authenticated deployed-host Months UAT remains open and requires a safe account; no production financial write is authorized by this design.
