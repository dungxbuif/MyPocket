---
artifact_type: detail_design
id: WEB-REPORTS-ECHARTS-UI-20261213-DETAIL_DESIGN
status: verified
owner: shared
updated: 2026-12-13
---

# Web Reports & Overview Interactive Charts Redesign (Apache ECharts + NumberFlow + Motion)

## 1. Context & Problem

The existing web chart primitives in `app/src/atomic/molecules/BaseCharts.tsx` (42 lines) rely on static CSS bars, single-segment `conic-gradient` circles, and a minimal `100x40` `<svg polyline>` without axes, tooltips, legends, granularity switches, category breakdowns, heatmaps, gauges, or transaction drill-down. Meanwhile, the Go backend already exposes rich, deterministic, owner-scoped read models:

- `GET /api/v1/reports/monthly?month=YYYY-MM&wallet_id=...&granularity=day|week`
- `GET /api/v1/reports/monthly/transactions?snapshot_id=...&target_id=...`
- `GET /api/v1/reports/insider?month=YYYY-MM&wallet_id=...`
- `GET /api/v1/reports/savings?month=YYYY-MM&wallet_id=...`
- `GET /api/v1/reports/savings/transactions?month=YYYY-MM&wallet_id=...&section=goals|surplus`

The user approved upgrading the visualization and micro-interaction stack to **Apache ECharts** (`echarts/core` tree-shaken + lazy loaded), **`@number-flow/react`**, and **`motion`** across both `/reports` (including Savings tab & transaction drill-down) and `/` (Overview report & Money Insider cards).

## 2. Dependency & Security Boundaries

- **`echarts` (Apache-2.0):** Imported exclusively through a dedicated tree-shaken module `app/src/services/echartsClient.ts` using `echarts/core` + `CanvasRenderer` + only needed charts (`BarChart`, `LineChart`, `PieChart`, `TreemapChart`, `HeatmapChart`, `GaugeChart`) and components (`GridComponent`, `TooltipComponent`, `LegendComponent`, `VisualMapComponent`, `CalendarComponent`, `DataZoomComponent`). Loaded via dynamic `import()` inside `EChartsSurface` so initial login/shell JS remains lean and `sw.js` (`mypocket-web-v2`) automatically precaches the split chunk.
- **`@number-flow/react` (MIT):** Wrapped in `app/src/atomic/atoms/AnimatedAmount.tsx` for smooth numeric transitions; masked state (`masked=true`) renders plain `"••••••"` with zero unmasked numeric flash.
- **`motion` (MIT):** Wrapped in `app/src/atomic/atoms/MotionSection.tsx` using `motion/react` with `<MotionConfig reducedMotion="user">`.
- **Audit gate:** `npm audit --audit-level=high` must remain clean (0 high/critical vulnerabilities).

## 3. Design-System & Test-Contract Invariants

1. **Zero literal colors outside `app/src/ui/theme.css`:** Add semantic `--color-chart-1` .. `--color-chart-8`, `--color-chart-grid`, and `--color-chart-tooltip` tokens to `theme.css`. Resolve computed values at runtime inside `EChartsSurface` (`getComputedStyle`). `npm run check:design` must stay 100% clean.
2. **All native controls & visual styles stay in atoms/molecules:** `ReportsPanel` and `OverviewPanel` compose only shared atoms/molecules (`SurfaceCard`, `SectionTitle`, `SegmentedControl`, `BaseButton`, `BaseBottomSheet`, `BaseCharts`, `AnimatedAmount`, `MotionSection`).
3. **Owner & session isolation preserved:**
   - Default `/reports` tab (`Thu chi`) continues fetching only `monthly`, `insider`, and `wallets` on initial load with exact `owner/month/wallet` snapshot gating.
   - Switching to `Tiết kiệm & Mục tiêu` fetches `GET /api/v1/reports/savings` under the same `owner/month/wallet` generation guard; stale responses are discarded.
   - Switching granularity (`day` / `week`) re-fetches `GET /api/v1/reports/monthly?granularity=...` under the same generation guard.
   - Drilling down into a category or savings section opens `BaseBottomSheet` and fetches bounded pages on demand only; owner switches close and clear the drill-down sheet immediately.
4. **Backward compatibility with existing automated gates:**
   - `BaseBarChart` preserves `role="img"` and `aria-label="${label}: ${values.join(', ')}"`.
   - `BaseTrendChart` preserves empty state (`Xu hướng chi tiêu` / `Chưa có giao dịch được tính vào xu hướng.`), `role="img"`, `aria-label="Xu hướng thu chi"`, and visually hidden accessible `<svg className="sr-only">` polylines matching the plotted daily series so both `reports-trend-design.test.mjs` and `reports-real-api.test.mjs` remain valid.
   - `BaseDonutChart` preserves the `var(--color-line)` SSR fallback when `shares` is empty (`base-contract.test.mjs`).
   - Masked mode (`masked=true`) masks every chart tooltip, axis label, center readout, KPI figure, and drill-down amount.

## 4. Visualization Suite

| Component | Chart Modes | Data Source | Interactive Features |
|---|---|---|---|
| `BaseBarChart` | Comparison Bar + optional Cashflow Waterfall | `report.totals` / `weekTotals` | Gradient rounded bars, VND tooltip, mask-aware |
| `BaseTrendChart` | Area (gradient) · Grouped Bar + Net · Cumulative · Calendar Heatmap | `report.series` (`day` / `week`) | Crosshair tooltip, mobile zoom/pan, mode switcher |
| `BaseCategoryBreakdownChart` | Donut (Ring) · Treemap · Share Bars | `report.categories` (`share_bps`) | Click slice/tile/row → real transaction drill-down |
| `BaseCashflowWaterfallChart` | Cashflow Waterfall (Thu → Top Chi → Ròng) | `report.totals` + `report.categories` | Visualizes how income flows into top categories & net |
| `BaseRatioGaugeChart` | Semi-circle Gauge (`Chi/Thu %` or `Tỷ lệ tiết kiệm %`) | `insider.spending_income_ratio_bps` / `savings.surplus.savings_rate_bps` | Semantic emerald/amber/crimson zones |
| `BaseDonutChart` | Interactive Ring Donut | `insider.expense_change_bps` / multi-share | Animated ring + center label + tooltip |

## 5. Verification Plan

- `cd app && npm audit --audit-level=high`
- `cd app && npm run check:design && npm run test:design && npm run typecheck && npm run build`
- `cd app && npm run test:reports-owner-switch` (15/15)
- `cd app && npm run test:reports-real-api` (1/1)
- `cd app && npm run test:overview-shortcuts` (3/3)
- `cd app && npm run test:pwa-offline-bootstrap` (1/1 — verifies lazy ECharts chunk is precached coherently!)
- `cd app && npm run test:release-gate`
- New focused tests verifying ECharts/NumberFlow/Savings/drill-down contracts + live interactive browser UAT with visual screenshot inspection at 375×812 and 1440×900 against a disposable local Go + PostgreSQL + Redis stack.
