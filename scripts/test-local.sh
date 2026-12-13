#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

echo "==> Running backend tests"
(cd "$repo_root/backend" && CGO_ENABLED=0 go test ./... -count=1)

echo "==> Running promotion contract tests"
sh "$repo_root/scripts/mypocket-promotion-contract.test.sh"

echo "==> Running web audit, design, unit tests and build"
(
  cd "$repo_root/app"
  npm audit --audit-level=high
  npm run check:design
  npm run test:design
  node --test scripts/pwa-release-gate.test.mjs scripts/report-eligibility.test.mjs
  node scripts/ai-entry.test.mjs
  node scripts/travel-contract.test.mjs
  node scripts/travel-manual-link-service.test.mjs
  node --test --test-concurrency=1 scripts/ci-chrome-placement.test.mjs \
    scripts/obligations.test.mjs scripts/obligations-ui.test.mjs \
    scripts/credit-ledger.test.mjs scripts/credit-shell-refresh.test.mjs \
    scripts/notifications.test.mjs \
    scripts/bank-notification-imports.test.mjs \
    scripts/bank-imports-api-keys-navigation.test.mjs \
    scripts/api-keys.test.mjs scripts/settings-export.test.mjs \
    scripts/daily-reminder.test.mjs \
    scripts/daily-reminder-service-worker.test.mjs \
    scripts/account-timezone-auth.test.mjs \
    scripts/auth-refresh.test.mjs \
    scripts/ai-advisor-sse-refresh.test.mjs \
    scripts/transaction-search.test.mjs \
    scripts/transactions-search-navigation.test.mjs \
    scripts/quick-add-idempotency.test.mjs \
    scripts/sync-capabilities.test.mjs \
    scripts/offline-receipts.test.mjs \
    scripts/offline-sender.test.mjs \
    scripts/client-transaction-id.test.mjs \
    scripts/transaction-ledger-projection.test.mjs \
    scripts/quick-add-queue-status.test.mjs \
    scripts/transaction-details.test.mjs \
    scripts/owner-scope-storage.test.mjs \
    scripts/insider-auth.test.mjs scripts/portfolio-auth.test.mjs \
    scripts/portfolio-correction-service.test.mjs \
    scripts/portfolio-asset-metadata-service.test.mjs \
    scripts/portfolio-unit-source-service.test.mjs \
    scripts/portfolio-asset-create-service.test.mjs \
    scripts/portfolio-trade-settlement-service.test.mjs \
    scripts/account-credit-notifications-navigation.test.mjs \
    scripts/account-budgets-navigation.test.mjs \
    scripts/native-shell-navigation.test.mjs \
    scripts/settings-months-navigation.test.mjs \
    scripts/wallet-detail-navigation.test.mjs
  npm run build
)

echo "==> Running web browser tests"
(
  cd "$repo_root/app"
  node scripts/ai-entry-browser.test.mjs
  node --test --test-concurrency=1 \
    scripts/portfolio-owner-switch.test.mjs \
    scripts/portfolio-trade-history.test.mjs \
    scripts/portfolio-correction-ui.test.mjs \
    scripts/portfolio-asset-metadata-ui.test.mjs \
    scripts/portfolio-unit-source-ui.test.mjs \
    scripts/portfolio-asset-create-ui.test.mjs \
    scripts/portfolio-trade-settlement-ui.test.mjs \
    scripts/recurring-owner-switch.test.mjs \
    scripts/recurring-draft-parity.test.mjs \
    scripts/months-owner-switch-ui.test.mjs \
    scripts/reports-owner-switch-ui.test.mjs \
    scripts/credit-owner-switch-ui.test.mjs \
    scripts/obligations-owner-switch-ui.test.mjs \
    scripts/bank-imports-owner-switch-ui.test.mjs \
    scripts/notifications-owner-switch-ui.test.mjs \
    scripts/wallet-detail-owner-switch-ui.test.mjs \
    scripts/wallet-detail-route-ui.test.mjs \
    scripts/transactions-search-owner-switch-ui.test.mjs \
    scripts/wallet-management-owner-switch-ui.test.mjs \
    scripts/native-shell-navigation-ui.test.mjs \
    scripts/daily-reminder-ui.test.mjs \
    scripts/ai-advisor-sse-refresh-ui.test.mjs \
    scripts/ai-advisor-jar-assignment-ui.test.mjs \
    scripts/ai-advisor-budget-confirmation-ui.test.mjs \
    scripts/ai-advisor-generic-confirmation-ui.test.mjs \
    scripts/jar-assistant-handoff-ui.test.mjs \
    scripts/transaction-details-ui.test.mjs \
    scripts/travel-visible-parity-ui.test.mjs \
    scripts/travel-manual-link-ui.test.mjs \
    scripts/pwa-offline-bootstrap.test.mjs
)

echo "All local MyPocket release checks passed."
