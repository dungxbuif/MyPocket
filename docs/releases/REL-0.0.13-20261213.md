---
artifact_type: release_note
version: 0.0.13
date: 2026-12-13
status: failed
source_tag: prod-0.0.13
superseded_by: prod-0.0.14
---

# MyPocket 0.0.13 — Web parity continuation, schema 64 reminders, ECharts Reports & mobile layout parity

## Scope

This release advances MyPocket from `prod-0.0.12` (schema 63) to `prod-0.0.13`
(schema 64), delivering:

1. **Offline & Web Transaction Parity:** Client-generated row IDs, dependent
   edit/delete behind attempted creates, repeat-edit 409 root-cause fix
   (`offlineOutbox.ts` version clamping + applied update `serverVersion`
   projection), ordinary transaction detail fields (`Với`, `Địa điểm`,
   read-only native `remind_at`), Travel Mode lifecycle + ledger + manual
   existing-transaction link, Assistant budget/generic confirmation cards with
   omitted-field preservation and explicit clear display, and coherent
   `mypocket-web-v2` full-offline PWA shell precaching.
2. **Per-Transaction Reminders (Schema 64):** Migration
   `000064_transaction_reminders` (`transaction_reminder_jobs`,
   `transaction_reminder_targets`), atomic repository queue sync, leased
   delivery repository, additive Web Push options transport and worker sender
   with all five send-gates wired behind `WEB_PUSH_ENABLED`, versioned
   service-worker parser, `transaction_reminders_v1` capability gate, and
   QuickAdd reminder control. Production remains safe with
   `WEB_PUSH_ENABLED=false` until VAPID secrets are provisioned.
3. **Reports & Overview Interactive Visualization Upgrade:** Tree-shaken,
   lazy-loaded Apache ECharts (`echarts/core`), `@number-flow/react`, and
   `motion` across `/reports` and `/` (`Thu/Chi` bar, `Dòng tiền` Waterfall,
   `Vùng / Cột / Tích lũy / Lịch nhiệt` Calendar Heatmap with `day`/`week`
   granularity, `Vòng tròn` Donut & `Bản đồ khối` Treemap with real
   `/api/v1/reports/monthly/transactions` drill-down, Money Insider `Chi/Thu`
   gauge, Overview sparkline & gauge, and the `Tiết kiệm & Mục tiêu` tab backed
   by `/api/v1/reports/savings` + `/api/v1/reports/savings/transactions`).
4. **iOS Simulator Visual & Layout Alignment:** Full-width `WalletScopeSelector`
   anchored at the top of `/reports`, `/transactions`, and `/account/groups`;
   full-width `ReportPeriodPicker` card; `AppHeader` scoped to `/` and
   `/account` with unified `PageBackHeader` on `/reports` and `/account/*`;
   iOS-ordered Overview cards, Transactions top toolbar + `Số dư` + summary
   card, Budgets rounded cards, and native-grouped Account sections.
5. **CI & Release Readiness:** `.gitlab-ci.yml` bumped to
   `MYPOCKET_MIGRATION_VERSION: "64"`, `sessionInstanceID` fixture updates in
   `settings-export.test.mjs` and `api-keys.test.mjs`, and 12 new Alpine and
   Chromium parity suites wired into `test:web` and `test:web:browser`.

See [CHANGELOG.md](CHANGELOG.md) and [VALIDATION_MATRIX.md](../work/VALIDATION_MATRIX.md).

## Verification before tagging

- `sh scripts/mypocket-promotion-contract.test.sh` — PASS.
- `cd backend && go vet ./... && CGO_ENABLED=0 go test -p 1 ./... -count=1` — PASS (17/17 packages), plus `go test -race` on push/worker/repository reminder suites against disposable PostgreSQL 16 schema 64.
- `cd app && npm audit --audit-level=high` — PASS (0 vulnerabilities).
- Full CI `test:web` suite (`check:design`, `test:design`, `ci-chrome-placement` 5/5, 306/306 unit tests, `build`) — PASS.
- Newly wired Chromium suites (`ai-advisor-budget-confirmation-ui`, `ai-advisor-generic-confirmation-ui`, `transaction-details-ui`, `travel-visible-parity-ui`, `travel-manual-link-ui`, `pwa-offline-bootstrap`) — PASS 50/50.
- Disposable real-API gates (`travel-real-api`, `transaction-details-real-api`, `assistant-generic-real-api`, `assistant-generic-siblings-real-api`, `reports-real-api`, `budgets-real-api`) — PASS.
- Live interactive local full-stack UAT + read-only SQL verification + side-by-side iOS Simulator (`MyPocket-iPhone-16`, iOS 18.5) visual comparison — PASS.

## Production acceptance

Not promoted or deployed. Protected GitLab Pipeline `#178` passed `release:main`,
`test:backend`, `test:promotion`, and `test:web`, then failed in
`test:web:browser` (Job `#609`, 217/225):

1. `app/scripts/wallet-detail-route-ui.test.mjs` timed out waiting for the
   refreshed detail history because its fixture row lacked `version: 1` and its
   mock `/api/v1/sync/capabilities` and `PATCH /api/v1/transactions/:id`
   predated versioned `QuickAddSheet` mutation receipts.
2. Six passing Chromium suites (`ai-advisor-budget-confirmation-ui`,
   `ai-advisor-generic-confirmation-ui`, `ai-advisor-jar-assignment-ui`,
   `daily-reminder-ui`, `pwa-offline-bootstrap`) threw `ENOTEMPTY` on
   `rmdir .../Default` during temporary profile teardown under Linux ARM64
   Docker.

Superseded by `prod-0.0.14` ([REL-0.0.14-20261213.md](REL-0.0.14-20261213.md)).

## Known issues

- Real-device OS Web Push delivery remains pending production VAPID secret
  provisioning and `WEB_PUSH_ENABLED=true` enablement (`ADR-033` stays
  `proposed` until verified on a real device).
- Configured live FPT AI provider check and authenticated deployed-host UAT
  remain open after deployment.
