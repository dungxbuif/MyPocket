# Reports and Money Insider page contract

## Web month navigation — 2026-12-08

The web Reports page now matches the native `MPReportPeriodPicker` period
control. `ReportPeriodPicker` (a molecule reusing `BaseButton`, `Text` and the
shared month helpers) renders `Kỳ báo cáo` / `Tháng MM/YYYY`, with accessible
`Tháng trước` and `Tháng sau` buttons. It sits above the wallet selector and
report body and stays visible during loading, error and empty states. `Tháng sau`
is disabled at the account-local current month.

`FinancePrototypePage` owns `/reports?month=YYYY-MM`: it reads the search param
through `reportMonthFromSearch` and passes `requestedMonth` + `onMonthChange`
into `ReportsPanel`. The panel owns resolution and fetching. An absent,
malformed, or future month resolves to the account-local current month without
requesting the invalid period; the future limit also holds if the account
timezone changes. Reload, a deep link and browser Back all restore the URL
month. Direct mounts without `onMonthChange` (the owner-switch harness) remain
uncontrolled with an internal fallback month.

Month navigation reuses the existing exact `owner/month/wallet` snapshot gate:
a new month paints its own loading state immediately, late report/Insider
responses from the abandoned month cannot repaint the selected month, and the
error/retry state preserves the selected month. Wallet selection and owner
switches keep their existing reset and privacy behavior. No endpoint, schema,
report arithmetic, cache or persistence changed.

Proof: `npm run test:reports-owner-switch` adds Chromium cases and passes 15/15
on macOS. Before implementation the new cases failed, first at `Reports must
render previous and next month controls`. They prove distinct monthly
report/Insider totals, exact request month and owner/wallet scope, URL +
reload + deep link + Back, malformed/future resolution, abandoned-month
suppression, owner isolation on a URL month, and 375 px/1440 px layout. The
existing owner-isolation assertions are unchanged. `npm run check:design`,
`npm run test:design` and `npm run build` pass. Deployed-host authenticated UAT
remains open.

## Web real-API browser acceptance — 2026-12-08

`npm run test:reports-real-api` builds a disposable PostgreSQL/Redis/Go
stack, serves the real root app through Vite and drives `/reports` in headless
Chromium at 375 px and 1440 px. It uses owner-authenticated APIs for all
fixtures and read-only SQL for ledger readback; no HTTP is stubbed.

At 375 px, with the browser clock frozen at `2026-11-30T17:30:00Z` and the
browser timezone set to UTC while the account timezone is
`Asia/Ho_Chi_Minh`, the page requested the account-local `2026-12` monthly
report and Insider (not UTC `2026-11`) with no wallet filter. Rendered income,
expense, net, both category groups, the activity count, Insider average/days,
the comparison bar aria-label and both daily trend polylines matched the real
API response; read-only SQL matched the API totals and category facts. The
pre-boundary expense and the `included_in_reports=false` expense were excluded.

The visible shared `Chọn ví giao dịch` picker listed both owner-A wallets.
Selecting the primary wallet issued real `wallet_id`-scoped report/Insider
requests and repainted only that wallet's totals, one category group and its
Insider rows, with API/SQL agreement. A full deep-link reload restored the
authenticated aggregate report with no stale wallet filter. At 1440 px the
report remained reachable without horizontal overflow and the selector opened
and closed its sheet.

A fresh owner-B browser document painted only B's real API values and labels,
never A's money, category/wallet names or IDs. B's monthly report with A's
wallet returned a real 404, B's Insider with A's wallet returned no A rows, and
every request carried the active owner's Bearer. The whole run recorded no
fatal console error, uncaught exception or token/password in URLs, console or
captured API output. Same-instance first-frame ownership remains covered by
`npm run test:reports-owner-switch`; authenticated deployed-host `/reports` UAT
remains open.

## Web owner isolation — 2026-12-08

`ReportsPanel` is bound to the authenticated owner as well as the account month
and optional wallet scope. `FinancePrototypePage` keys the panel by
`auth.user.id` and passes `ownerID`; the panel also treats a prop-only owner
change as a new scope, so the first transition render is its own loading state,
never the previous owner's report, Money Insider rows, wallet name or selected
wallet.

Only a snapshot tagged with the exact owner/month/wallet key may render. A
response from an abandoned owner, month or wallet is discarded by effect
cancellation plus a generation guard, so deferred A report/Insider/wallet
responses cannot repaint B and a late A wallet list cannot refill B's picker. A
failed report load renders the shared error/retry state without exposing
another scope's totals. An owner switch resets the wallet filter: B's first
monthly and Insider requests carry B's Bearer token and no `wallet_id`.

Proof: `npm run test:reports-owner-switch` mounts the real panel in Vite and
headless Chromium, switches the production stored session and asserts the
first transition frame, B's request headers/scope, late A responses, B's error
state and 375px/desktop overflow. Before implementation the same test failed:
`FinancePrototypePage` had no keyed `ownerID`, the panel never reloaded on a
prop-only owner switch (no B requests), and the source binding assertions
failed. `npm run check:design`, `npm run test:design` and `npm run build` pass.
No API, schema or report arithmetic changed. Known gap: the proof measures
layout overflow but does not screenshot-compare the panel against a visual
reference.

## Evidence-backed findings — local in_review, 2026-11-02

The [approved design](../../../work/tickets/REPORTS-AI-USEFULNESS-20261102-DETAIL_DESIGN.md)
extends the November 1 candidate below. Backend-owned budget periods/carryover
and matched comparison intervals supply typed findings. The provider selects
eligible IDs/actions; the server renders names, amounts and claims. Findings are
distinct, capped at three, and do not infer purchase causes from category totals.
Non-comparable periods show “Chưa đủ dữ liệu tương ứng để so sánh”.

`MPReportInsightCard` renders title, supplied metrics, period, explanation and
actions; compact Insider omits the duplicated full explanation.
`MPReportAnalysisArticle` reuses these cards and keeps one saved-state indicator.
“Xem giao dịch” uses the saved snapshot and exact target, including cross-month
budget periods and matched-day category intervals. Expired/revision-stale targets
show update guidance; they never silently substitute a live-month query.

Opening/restoring reads saved analysis without generation. Same-day day/week
changes reuse unchanged evidence fingerprints; persisted evidence endpoints stay
exact. Historical payloads remain readable with explicit stale/unknown provenance
where applicable. “Hỏi tiếp” preserves the draft and carries analysis/snapshot/
finding IDs as hidden context; its neutral visible prompt contains no amounts or
raw IDs. The shared fullscreen Assistant hides navigation and Feedback. Budget
cards consume server-filtered items and disclose any remaining relevant count.

Targeted native/backend checks and three source reviews pass. Live November and
October provider results, day/week reuse, the exact 1,850,000 VND vacuum drilldown,
and two legible saved November findings were observed. Report Feedback remains a
floating overlay with no reserved container. Follow-up returned correct overrun
prose and one relevant budget card, but its optional transaction card included
18 broadly searched rows, including transfers. This remains an acceptance gap;
not all Assistant UX is accepted. Owner acceptance stays open. Full evidence and
non-green backend/web gates: [validation](../../../work/VALIDATION_MATRIX.md).

## New native local candidate — 2026-11-01

The owner requests a visual redesign and saved AI analysis restoration.
[Requirements and technical design](../../../work/tickets/REPORTS-INSIDER-VISUAL-20261101-DETAIL_DESIGN.md)
and [execution plan](../../../superpowers/plans/2026-11-01-reports-insider-visual-and-saved-analysis.md)
define cumulative/weekly trends, category allocation, comparable-period drivers,
shared Insider facts and resumable saved analysis. The local iOS/backend candidate
now implements this contract; production rollout and the provider-backed analysis
UAT gate remain open.
For that candidate, the new design supersedes the older native web-parity,
top-transaction-list and comparison-donut layout directions below. Historical
verification statements below describe their original changes only.

## Existing behavior and historical implementation notes

Reports render facts from the owner-scoped ledger. Money Insider is a
deterministic report card, not a model-generated financial conclusion.

The page uses the shared `SurfaceCard`, `SectionTitle`, `Text`, chart and
status atoms. It shows current month totals, top three expense categories,
top five expense rows, average daily spend, previous-period change and the
spending/income ratio. A missing or zero income baseline renders “Chưa có thu
nhập để tính tỷ lệ”; it must never render Infinity or a fabricated percentage.

The API accepts an account-local `YYYY-MM` month and optional owner wallet or
category filters. Only `included_in_reports` income/expense rows count;
transfers, adjustments and credit-payment system rows are excluded. The
`estimated` flag is explicit and is false for the current ledger-backed
slice. Budget references and projections remain separate, labeled contracts.

The mounted trend surface uses `BaseTrendChart` on web and `MPTrendChart` on
native. Both group the existing owner-scoped transaction response by
account-local day, render income and expense separately, and show a plain empty
state when the selected month has no eligible rows. This adds no endpoint or
schema; the chart is a presentation of the same ledger contract.

## Native/web layout parity — 2026-10-13

The current web Reports panel is the layout source of truth: summary with an
income/expense comparison chart and three metrics; a separate, always-visible
monthly trend card; category totals; monthly activity; and Money Insider. The
Money Insider card includes a comparison donut when a previous-period
percentage exists. Native previously placed a category chart inside the
summary, hid the trend behind a `Chi tiết / Xu hướng` segment, and omitted the
comparison donut from its Reports-only Money Insider card (the donut existed
only on Overview).

Native now uses a shared DesignSystem income/expense comparison chart, renders
the trend as its own always-mounted card without a mode toggle, and reuses
`MPDonutChart` in the Reports Money Insider card. Comparison-bar heights are
normalized against the greatest positive total; zero and negative values render
as zero-height bars. Category totals use the month summary response and are
rendered as rows rather than a duplicate chart. The trend retains account-local
day grouping, report-inclusion filtering and amount masking; its VoiceOver value
exposes the same plotted values. No endpoint, schema, or unfiltered-ledger
calculation was added.

Verification: native unit/contract tests pass 147/147; focused API-backed
Reports UI tests pass 1/1 for Money Insider/comparison/trend hierarchy and 1/1
for persisted income/expense values with the excluded row omitted. Screenshots
are recorded in `/tmp/mypocket-reports-ui-verified-attachments/`. Release
simulator and generic iOS-device builds pass; project/base-component guards
and `git diff --check` pass. Tests used a disposable local API/DB and Redis
database only. No public API or AI-agent reference changes are required.

Native `MPTrendChart` exposes one VoiceOver value in chronological order with
the daily income and expense totals from those same plotted points. When account
amount masking is enabled, every exposed amount uses the shared masked value;
the accessibility summary does not recalculate or broaden report scope.

## Native insider implementation candidate — 2026-11-01

`MonthlyReportsView` owns the additive aggregate-first path: exact-scope
in-memory caching, weekly/category bars, selection drilldown, masking and
on-demand `ReportAnalysisView`. It does not request `/transactions` while
loading a report. When `/reports/monthly` is not deployed, the view falls back
only to the existing owner/month aggregate endpoints and labels that state.
The report analysis handoff pre-fills Assistant without sending a message.

Automated tests were intentionally skipped for this owner-requested implementation
pass. Backend and simulator builds pass; manual rich-data UAT confirms summary,
30-day comparison, cumulative trend, category allocation, contributors, Insider
and snapshot-bound category drill-down. AI provider creation/reopen and physical
device acceptance remain open.

## Native savings-report hierarchy — Task 5 reference redesign

The savings report composes shared finance bases only. `MPFinanceSummaryCard`
owns the title/context, primary outcome, chart slot, supporting metrics and
footer/action order. `MPFinanceComparisonChart` owns normalized comparison-bar
geometry, semantic financial tones and masking-aware VoiceOver values. The
screen supplies existing API values and actions; it does not supply colors,
radii, spacing or chart geometry.

| Region | Shared base | Existing values |
| --- | --- | --- |
| Report filter | `MPFinanceCard`, `MPTextField`, `MPOptionSelector`, `MPButton` | Month and optional goal-wallet scope |
| Goal overview | `MPFinanceSummaryCard`, `MPFinanceComparisonChart`, `MPMetricGrid` | Closing balance as the primary outcome; opening/closing balance comparison; existing deposit, withdrawal, adjustment, transfer and net-change totals |
| Goal detail | `MPFinanceCard`, `MPMetricGrid`, `MPProgressBar`, `MPStatusBadge` | Existing per-wallet balance, target, progress and transaction count |
| Account surplus | `MPFinanceSummaryCard`, `MPFinanceComparisonChart`, `MPMetricGrid` | Net surplus as the primary outcome; existing income/expense comparison, rate and transaction count |
| Drilldown | `ReportTransactionsView`, `MPTransactionRow` | Existing report transaction endpoint and paging |

The two concepts remain separate: goal-wallet balance movement is not account
income/expense surplus. Internal goal-wallet transfers keep their current
netting behavior. The wallet filter still applies only to the goal section.
Masking covers every primary and supporting amount, including chart VoiceOver;
empty and nil-rate states keep their existing copy. No API, payload, schema or
report arithmetic changes are part of this migration.

Verification plan: focused native tests cover zero/negative comparison values
and masking; the report/model tests keep the existing
goal-versus-surplus decoding assertions; the focused iOS test target, base
component guard and warnings-as-errors build must pass. Small-phone, landscape,
Dynamic Type and dark-mode visual acceptance remain part of integrated Task 7/8
UAT when no dedicated Task 5 screenshot harness is available.

Implementation evidence (2026-10-26): the isolated
`JarsMonthsReferenceTests` run passed 7/7 and the complete
`MyPocketIOSTests` target passed 408/408 on the iPhone 16 iOS 18.5 simulator.
The Release simulator build passed with `SWIFT_TREAT_WARNINGS_AS_ERRORS=YES`;
`mobile-ios/scripts/check-base-components.sh`,
`mobile-ios/scripts/verify-project.sh` and `git diff --check` also passed.
No dedicated savings-report screenshot fixture exists in this task scope, so
small-phone/landscape/Dynamic Type/dark-mode visual acceptance remains an
explicit integrated UAT item rather than an inferred pass.

## Native report hierarchy — organization/planning continuation

The main native report route uses `MPFinanceCard` for filter, trend, breakdown,
and activity sections, and `MPFinanceSummaryCard` for the month
income/expense/net outcome. `ReportsReferencePresentation` supplies section
spacing and the summary accessibility key consumed by the rendered shared card.
Category values use `MPMetricRow`; charts keep
their existing report-filtered inputs and masking behavior.

Month validation, three-read completeness, exact-month offline fallback,
snapshot persistence, report inclusion rules, timezone grouping, savings-route
navigation, and all API payloads remain unchanged. Focused tests cover the
exact-month persisted-cache eligibility policy and exercise report reducers
with an ordinary expense plus both legs of a paired transfer; only the ordinary expense
contributes to trend and weekly totals. This is reducer-level acceptance of the
decoded `includedInReports` contract, not an end-to-end API persistence claim
or rendered-hierarchy test. Integrated visual/device acceptance remains a later
redesign gate.

Review remediation evidence (2026-10-27): the four owned reference test classes
passed 24/24 and the normally signed `MyPocketIOSTests` target passed 422/422 on
the iPhone 16 iOS 18.5 simulator. The Release warnings-as-errors build,
base-component guard, and project verification also passed.

## Hũ trong Báo cáo — not applicable on iOS 2026-11-03 (the iOS Reports screen has no jar section; plan wording lives in the Jars, Month and jar detail screens)

"Hũ cộng dồn" giữ dữ liệu; nhãn "Chênh lệch" → "Kế hoạch còn lại"; thêm dòng "Chưa phân bổ" để tổng theo hũ khớp tổng chi tháng. Không thêm biểu đồ. Xem [JARS-AS-WALLET-CARDS](../../../work/tickets/JARS-AS-WALLET-CARDS-20261103-DETAIL_DESIGN.md).
