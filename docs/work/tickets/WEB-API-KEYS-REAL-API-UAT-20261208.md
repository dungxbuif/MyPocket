---
artifact_type: ticket
id: WEB-API-KEYS-REAL-API-UAT-20261208
status: in_review
owner: shared
updated: 2026-12-08
---

# API-key lifecycle against the real disposable API

## Authority

The owner's whole-app web parity request, [web parity detail design](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md), [matrix row 13](WEB-MOBILE-PARITY-20261208-MATRIX.md), [API-key screen contract](../../design/pages/account-settings/README.md), [requirements](../../requirements/SPEC.md), and [execution plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) authorize this acceptance slice. The fixture contract test in `app/scripts/api-keys.test.mjs` does not prove a real create, one-time secret, revoke, expiry or owner isolation through the Go API.

## Acceptance and implementation

Add one bounded, reproducible test in `app/scripts/api-keys-real-api.test.mjs`, using an isolated disposable PostgreSQL database, Redis, Go API and headless Chromium with two synthetic owners. It must never touch production data or print a secret, token or password. Reuse the setup approach of `notifications-real-api.test.mjs`; do not change backend product behavior.

- Through the actual web panel at `/account/api-keys`, owner A creates a key. Assert exactly one POST, a masked one-time secret absent from the DOM until reveal, then exact reveal/copy behavior without logging the secret. Reload/leave must erase the secret. A metadata GET must not return it.
- Confirm persisted owner A metadata in SQL and API; owner B must not see or revoke A's key. Owner A's explicit revoke succeeds, removes the visible row, and the real key no longer authenticates. The key must not remain in browser storage. If expiry is not available in the UI, exercise backend expiry with a disposable API-created expiring key and check the web label/authorization boundary without claiming UI creation.
- Exercise ambiguous committed-create response loss only if it can be controlled without weakening the real-API proof: the UI must not retry automatically or claim a secret, and must explain revoke/recreate. Otherwise record that case as separate open proof.
- Assert root deep link after refresh, 375 px and desktop no horizontal overflow, current-owner Bearer on browser requests, and no owner A data on B handoff.

Do not broaden this slice into WebAuthn/Face ID or browser clipboard expiry. Use existing bases; no new UI is planned. New test script plus package command, relevant screen/matrix/validation/context/backlog/changelog updates are the owned files. An implementation change discovered by RED must be reported and designed before editing security behavior.

## Verification and boundaries

Run the new test, existing `npm run test:api-keys`, `npm run check:design`, `npm run test:design`, `npm run build`, and `git diff --check`. Record exact results and remaining gaps. A fixture or source assertion cannot substitute for the real API/SQL proof. Public authenticated-host UAT remains open until a dedicated account is available. No API/schema/auth/runtime change or ADR is expected; review those master docs for drift.

## Result

Implemented `app/scripts/api-keys-real-api.test.mjs` plus the `test:api-keys`
and `test:api-keys-real-api` package commands. No backend, API, schema, auth or
runtime behavior changed.

| Gate | Exact command | Result |
| --- | --- | --- |
| New real-API acceptance | `cd app && npm run test:api-keys-real-api` | PASS 1/1 (9.3 s): real Go API/PostgreSQL/Redis/headless Chromium |
| Contract test (`scripts/api-keys.test.mjs`) | `cd app && npm run test:api-keys` | PASS 18/18 |
| Design guardrail | `cd app && npm run check:design` | PASS (theme wired, no literal colors, 332 valid local links) |
| Design suite | `cd app && npm run test:design` | PASS (check-design 7/7 plus base/wallet/report/assistant/badge contracts) |
| Build | `cd app && npm run build` | PASS (check:design + `tsc --noEmit` + `vite build`, 1824 modules, chunk-size warning only) |
| Whitespace | `git diff --check` | PASS |

The real-API run proves: one UI create POST, masked one-time secret absent from
the DOM until explicit reveal, exact reveal/copy, a page-computed SHA-256 equal
to SQL `secret_hash`, metadata GET/API responses without a secret, leave/return
erasure, explicit revoke persisting `revoked_at` with a real 401, an
API-created expiring key's account-timezone label and a backdated 401,
owner-B no-read/no-revoke with Bearer isolation, deep-link refresh, 375 px and
1440 px no horizontal overflow, no secret/password in browser storage, and a
committed create whose browser response was dropped at the CDP Response stage
(no retry, no secret claim, revoke/recreate guidance, SQL-confirmed active row).

Boundaries kept: no UI expiry creation is claimed (expiry is exercised through
a disposable API-created key); browser clipboard retention cannot be made
local-only; deployed-host authenticated UAT remains open.
