---
artifact_type: ticket_detail_design
id: WEB-JARS-CUMULATIVE-REAL-API-20261208
status: ready
owner: shared
updated: 2026-12-08
approval: owner-approved web parity implementation plan
---

# Jars cumulative history through the real API

## Authority and gap

The root web [Jars page contract](../../design/pages/jars/README.md) exposes a `Cộng dồn` section with an owner jar selector and per-month history, but the existing [real-API Jars acceptance](WEB-JARS-REAL-API-20261208-DETAIL_DESIGN.md) proves only monthly create/edit/copy plus a cross-owner cumulative 404. The [web parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) leaves cumulative-history UI unverified. This slice is authorized by the owner-approved [web port plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) and follows the [backlog](../BACKLOG.md).

## Approach and acceptance

Extend `app/scripts/jars-real-api.test.mjs` within its unique disposable PostgreSQL/Redis/Go API/Vite/Chromium fixture. After the already-proven December fixed configuration and January copied/edited percent configuration, create synthetic owner-A wallet, income and expense categories and three transactions through supported APIs: a 30,000 VND December expense linked to the stable jar, a 200,000 VND January income that drives the 25% allocation, and a 50,000 VND January expense linked to that jar. Do not write production data or stub HTTP. Use account-local dates and SQL read-only assertions to establish the two month facts.

Reload `/jars?month=2027-01` and operate the real `Chọn hũ xem cộng dồn` control. Prove the browser requests `GET /api/v1/jars/{stable-id}/report?to=2027-01` with A's Bearer, paints the API's 80,000 VND cumulative spend, 200,000 VND cumulative allocation (December 150,000 fixed; January 25% of 200,000 income), the December/January spent breakdown and the no-carryover copy. Compare API response to read-only SQL ledger/configuration. Switch to December through the existing month selector and prove the cumulative to-month becomes December without January amounts; reload both month links and confirm stable identity. At 375/1440 px, no overflow or fatal browser error. Existing B fresh-document isolation and real cumulative 404 must remain intact, with no A values painted under B.

Use existing `PageBackHeader`, `BaseSelect`, `SurfaceCard`, `Text`, `Progress`, `StatusMessage` and `BaseButton`; the task is test-only unless a real product defect is reproduced. Alternative source-only or mock test is rejected because it cannot prove server-derived history or owner scope. Risks: percent allocation uses actual monthly income, historical amount may be confused with a carryover balance, and API-seeded writes could accidentally precede the existing monthly assertions. Place seeds after those assertions and keep exact write counts for jar mutations. Respect Rule 10: stop after three same-path failures or five total fix/test cycles, record attempt log, and leave a Draft MR for review.

## Verification and reconciliation

Run `npm run test:jars-real-api`, `npm run test:transaction-jars`, `npm run check:design`, `npm run test:design`, `npm run build`, and `git diff --check`. Record results in this ticket and `docs/work/VALIDATION_MATRIX.md`; update Jars page proof, parity row, `docs/CONTEXT.md` and `docs/work/BACKLOG.md`. Review requirements, architecture, API, ERD and ADR for drift; test-only work requires none. Local acceptance does not replace same-instance owner handoff (Draft MR !31) or authenticated deployed-host UAT.
