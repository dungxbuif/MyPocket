---
artifact_type: release_note
version: 0.0.14
date: 2026-12-13
status: in_progress
source_tag: prod-0.0.14
supersedes: prod-0.0.13
---

# MyPocket 0.0.14 — Fix `test:web:browser` CI teardown & wallet-detail versioned mutation mock

## Scope

This release supersedes `prod-0.0.13` (which never promoted after failing in
`test:web:browser` Job `#609` on Pipeline `#178`) and carries the full
`prod-0.0.12` -> `prod-0.0.13` feature set (schema 64 per-transaction reminders,
offline & web parity, ECharts Reports & Overview upgrade, iOS Simulator visual
alignment) plus two targeted `test:web:browser` CI fixes:

1. **Versioned mutation mock alignment (`app/scripts/wallet-detail-route-ui.test.mjs`):**
   Added `version: 1` to ledger fixture rows, enabled `transaction.update` /
   `versioned_writes: true` in the `/api/v1/sync/capabilities` fixture, and
   returned the version-incremented `meta.mutation` receipt from the `PATCH`
   fixture so `QuickAddSheet` detail-edit saves complete cleanly.
2. **Chromium profile teardown hardening (29 browser test harnesses):**
   Upgraded disposable `chromeProfile` cleanup across all `test:web:browser`
   harnesses to `rm(..., { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined)` so Linux Docker zygote/renderer
   shutdown races on `Default/` never fail passing tests with `ENOTEMPTY`.

See [REL-0.0.13-20261213.md](REL-0.0.13-20261213.md), [CHANGELOG.md](CHANGELOG.md),
and [VALIDATION_MATRIX.md](../work/VALIDATION_MATRIX.md).

## Verification before tagging

- `cd app && node --test scripts/ci-chrome-placement.test.mjs` — PASS (5/5).
- `cd app && node scripts/ai-entry-browser.test.mjs` — PASS.
- Full `.gitlab-ci.yml` `test:web:browser` suite (30 test files, `--test-concurrency=1`) — PASS (**225/225**, 0 failed).
- `cd app && node --test scripts/wallet-detail-route-ui.test.mjs` — PASS (5/5, 2 consecutive runs).
- Backend (`test:backend`), promotion contract (`test:promotion`), and web unit/build (`test:web`) are unchanged from `9be113a0f` (all passed in Pipeline `#178`).

## Production acceptance

Pending protected GitLab app pipeline for `prod-0.0.14`, ops deployment
pipeline, schema 64 migration verification, and public read-only smoke checks on
`https://money.dungxbuif.com`.
