---
artifact_type: release_note
version: 0.0.15
date: 2026-12-13
status: released
source_tag: prod-0.0.15
promotion_tag: mypocket-prod-0.0.15
supersedes: prod-0.0.14
---

# MyPocket 0.0.15 — Jars primary tab, report eligibility fix, Portfolio modals & VND formatting, PWA PNG icons

## Scope

1. **Bottom navigation Jars tab (`/jars`) & Jar panel polish:**
   - Replaced the `Ngân sách` bottom-navigation slot with **Hũ** (`/jars`), keeping `Ngân sách` accessible under `Tài khoản -> Ngân sách` (`/account/budgets`).
   - Updated `JarManagementPanel` to use the primary-tab `ScreenHeader` (`Hũ chi tiêu` + `Thêm hũ`), show per-jar remaining/over-budget delta (`Còn / Vượt`), and use Base `AmountField` with VND thousand separators for fixed jar allocations.
2. **Client-side report eligibility exclusion (Feedback `db045c41`):**
   - Added `isReportableTransaction()` in `app/src/services/transactionLogic.ts` excluding `included_in_reports === false`, `transfer_id`, and `credit_payment_id` from all client-side period/group/sparkline totals across `TransactionsPanel`, `SavingsWalletPanel`, `OverviewPanel`, `weekReport`, and `reportTrend`.
   - Labeled transfer and excluded rows clearly (`Chuyển ví` / `Không tính báo cáo`) and added unit coverage in `app/scripts/report-eligibility.test.mjs`.
3. **Portfolio View-first layout + Base `AmountField` VND formatting + gold buyback guard (Feedback `fbef1a63`, `6db3574c`):**
   - Split `PortfolioPanel` so `Thêm tài sản` and `Ghi giao dịch` open inside `BaseBottomSheet` modals (including quick `+ Giao dịch` per asset card).
   - Displayed formatted `Giá hiện tại (mua vào)` on every `AssetCard` and switched manual price, trade unit price, and fee inputs to Base `AmountField` with lossless VND thousand-separator formatting.
   - Hardened BTMC gold price parser (`backend/internal/infrastructure/marketdata/gold_source_a.go`) with a `buy <= sell` guard and unit test `TestGoldSourceARejectsInvertedBuySellColumns`.
4. **PWA PNG icon set (`180x180`, `192x192`, `512x512`):**
   - Generated `apple-touch-icon.png`, `pwa-icon-192.png`, and `pwa-icon-512.png` from `pwa-icon.svg` and wired them into `index.html`, `manifest.webmanifest`, `sw.js` precache/shell lists, and `pwa-release-gate.test.mjs`.

See [REL-0.0.14-20261213.md](REL-0.0.14-20261213.md) and [CHANGELOG.md](CHANGELOG.md).

## Verification before tagging

- `sh scripts/test-local.sh` — **100% PASS** (`0` failures):
  - Backend Go (`CGO_ENABLED=0 go test ./... -count=1`): PASS (17/17 packages, including `internal/infrastructure/marketdata`).
  - Promotion contract (`scripts/mypocket-promotion-contract.test.sh`): PASS.
  - Web `npm audit --audit-level=high`, `npm run check:design`, `npm run test:design`, unit tests (including `pwa-release-gate.test.mjs` and `report-eligibility.test.mjs`), `npm run build`: PASS.
  - Full headless Chromium browser test suite (31 harnesses, `--test-concurrency=1`): **225/225 PASS**.

## Production acceptance

- **App pipeline (`homelab/mypocket` #186):** PASSED (`release:main` #639, `build:web:image` #641, `build:image` #643 retry after transient registry push timeout on #640, `promote:homelab-ops` #642 all green for `prod-0.0.15` @ `c0d0fc77`).
- **Ops deployment pipeline (`homelab/homelab-ops` #187):** PASSED (`validate:mypocket-release` #644, `deploy:mypocket` #645, `verify:mypocket-production` #646 all green for `mypocket-prod-0.0.15` @ `510da070`).
- **Live read-only verification on `https://money.dungxbuif.com`:**
  - `GET /api/v1/health` -> HTTP 200 (`{"data":{"status":"ok"},"meta":null}`).
  - `GET /`, `/jars`, `/transactions`, `/reports`, `/account/portfolio` -> HTTP 200 (`851` bytes, referencing `/assets/index-2RUPXQP-.js` and `/apple-touch-icon.png`).
  - `GET /assets/index-2RUPXQP-.js` (`1177162` bytes) and `/assets/index-CXtIrwHj.css` (`40214` bytes) -> HTTP 200.
  - `GET /manifest.webmanifest` -> HTTP 200 (`737` bytes, PNG `192x192` + `512x512` + SVG).
  - `GET /sw.js` -> HTTP 200 (`9650` bytes).
  - `GET /apple-touch-icon.png` (`image/png`, `4083` bytes), `/pwa-icon-192.png` (`image/png`, `4429` bytes), `/pwa-icon-512.png` (`image/png`, `12715` bytes) -> HTTP 200.
