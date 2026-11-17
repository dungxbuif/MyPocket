---
artifact_type: test_verification
id: INTEGRATION-VERIFICATION-20261117
status: verified_local_uat_skipped
owner: shared
updated: 2026-11-17
---

# Finance completion integration verification

This note records the code-and-integration gate requested for the Finance
Assistant and the related Vay/Nợ, Travel, portfolio-wallet and Shortcuts
slices. Physical-device UAT, provider-quality checks and production release
are intentionally not claimed here.

## Evidence

| Surface | Command | Result |
| --- | --- | --- |
| Python Finance Assistant unit/API suite | `PYTHONPATH=src .venv/bin/python -m pytest -q` | 87 passed, 2 skipped |
| Python PostgreSQL integration | `TEST_FINANCE_ASSISTANT_DATABASE_URL=... .venv/bin/python -m pytest -q tests/test_postgres_integration.py tests/test_persistence_connection.py` | 3 passed against disposable PostgreSQL 17 |
| Go backend | `go test ./...` | 946 passed in 20 packages |
| Native obligation/travel/portfolio/Shortcut seams | `xcodebuild ... -only-testing:MyPocketIOSTests/FinanceModelTests -only-testing:MyPocketIOSTests/APIClientTests test` | 168 passed, 0 failures |

The PostgreSQL run used a disposable `postgres:17` container and removed it
after the test. No production database, Telegram credential or provider key
was used. The native run is simulator/integration evidence only; it does not
prove Shortcuts gallery exposure, locked-device execution or owner UAT.

## Verified code boundaries

- App and Telegram sessions remain separate while owner memory is shared.
- PostgreSQL rows remain authoritative for queues, memories, pairings and
  receipts; Markdown is an atomic projection.
- LISTEN/NOTIFY wakes the worker, with a recovery scan for missed events.
- Context compaction preserves a bounded recent tail and a persisted summary.
- Telegram adapter credentials are encrypted, adapter-scoped and owner-bound;
  multiple adapters for one owner retain distinct channel scopes.
- Bank notification imports remain review-first and retry-safe; Apple Pay is
  out of scope.
- Vay/Nợ creation remains independent of wallet transactions and uses durable
  idempotent replay protection.

## Explicitly not claimed

- Physical iPhone notification payload, locked-screen Shortcut execution or
  clean-install/account-switch UAT.
- Live Telegram/provider quality, production migration, backup/restore drill
  against production, or a `prod-<semver>` release.
