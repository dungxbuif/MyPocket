---
artifact_type: ticket_detail_design
id: WEB-REPORTS-MONTH-PICKER-20261208
status: ready
owner: shared
updated: 2026-12-08
approval: owner-approved web parity implementation plan
---

# Reports month navigation on the root web

## Authority and current behavior

The [web parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) records Reports month change as missing. `ReportsPanel` currently derives `accountMonthKey(new Date(), timezone)` on every render and offers no month control, while native `MPReportPeriodPicker` in `mobile-ios/MyPocketIOS/DesignSystem/MPReportCharts.swift` exposes previous/next buttons, a centered `Kỳ báo cáo` month label, and disables the future button at the account's current month. The existing web panel already gates report snapshots by owner/month/wallet, so the new control must preserve that privacy property. This work follows the owner-approved [web port plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md), [Reports page contract](../../design/pages/reports/README.md), [backlog](../BACKLOG.md), and [validation matrix](../VALIDATION_MATRIX.md).

## Design and scope

- Add an accessible Reports period picker using shared `BaseButton` (named `Tháng trước`/`Tháng sau`), `Text` and existing month helpers (`accountMonthKey`, `shiftMonthKey`, `monthLabel`). Place it above the report body and keep it visible during loading, empty and error states. Disable next at the account-local current month. The page should present `Kỳ báo cáo` and `Tháng MM/YYYY` like native.
- Store the selected month in `/reports?month=YYYY-MM` so a reload, deep link and browser Back retain the intended period. An absent, malformed or future query resolves to the account-local current month without requesting the invalid period. `FinancePrototypePage` owns route search and navigation; `ReportsPanel` owns report fetching, owner/wallet/month snapshot gating and the month-control composition. Keep the panel mount compatible with the existing direct owner-switch browser harness (optional controlled month props or an equivalent explicit seam).
- On month change, send the exact month with the current owner/wallet scope to monthly report and Insider. Immediately paint loading for the new scope; late responses for the abandoned month cannot repaint it. Error shows retry while preserving the selected month. Changing owner resets wallet selection and must not show the former owner's selected month data. Do not cache or persist financial data beyond the existing model.
- TDD: add a browser regression that first fails because the control is absent; prove month navigation, account-timezone boundary, URL reload/Back, two distinct monthly report/Insider totals, late old-month response suppression, no future request, 375/1440 px layout and owner isolation. Prefer extending the existing `reports-owner-switch-ui.test.mjs` browser harness; a disposable real-API run is useful if it can be bounded to this slice. Do not weaken existing assertions. Follow Rule 10.

Reuse `BaseButton`, `Text`, `StatusMessage`, `WalletScopeSelector`, `SurfaceCard`, charts and `SectionTitle`; new presentation composition can be a molecule if needed. No custom button, literal color, API/schema/runtime/auth change, or architecture boundary change. Desktop still uses the established centered web shell. AI report analysis, offline cache behavior and deployed-host authenticated UAT remain separate.

## Alternatives, risks, verification and reconciliation

Keeping the current month label as a static `SectionTitle` action is rejected because it cannot change periods. A screen-local raw button is rejected by the base contract. Using only component state is rejected because reload/deep link would forget the chosen month. The main risk is stale financial data during the month or owner transition; the existing exact-scope snapshot gate is retained and extended to the selected URL month.

Run focused red/green browser tests, the existing Reports owner-switch test, `npm run check:design`, `npm run test:design`, and `npm run build` in `app/`. Record exact commands/results and responsive browser evidence in this ticket and the validation matrix. Update the Reports page spec and parity row, `docs/CONTEXT.md`, `docs/work/BACKLOG.md` and release changelog. Review requirements, architecture, API, ERD and ADR: no durable contract changes expected beyond this web interaction; record any divergence. Local browser acceptance does not replace authenticated deployed-host UAT.
