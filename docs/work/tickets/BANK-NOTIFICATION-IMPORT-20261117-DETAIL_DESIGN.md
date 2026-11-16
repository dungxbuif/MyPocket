---
artifact_type: detail_design
id: BANK-NOTIFICATION-IMPORT-20261117
status: implemented_local_device_gate_open
owner: shared
updated: 2026-11-17
---

# Bank notification import

## Goal

Allow an Apple Shortcut/App Intent to forward a bank notification into
MyPocket. The app is review-first: a notification never becomes a ledger row
unless the parser is unambiguous and an owner-approved wallet/category mapping
is available.

Apple Pay is explicitly out of scope. The Shortcut carries notification text,
bank application name, and an optional account identifier; it carries no owner
credential.

## Contract

- `POST /api/v1/notification-imports` requires `Idempotency-Key` and a stable
  `request_id`. The server stores a bounded source hash and hides raw text from
  JSON responses.
- The server derives the source hash from normalized source application,
  account identifier, and notification text; a caller-supplied hash is only a
  consistency assertion and cannot override the canonical value.
- Default `mode=review` creates `pending_review`.
- `mode=automatic` commits only when signed amount/direction, owner wallet,
  active matching category, VND non-credit wallet, and an automatic mapping are
  all present. A matching committed source hash becomes `duplicate`.
- The HTTP API keeps automatic mode disabled by default; enable it only after
  physical-device UAT with `BANK_NOTIFICATION_AUTOMATIC_ENABLED=true`.
- `POST /{id}/approve` creates the ordinary transaction through the existing
  idempotent transaction writer. Reject only changes the inbox state.
- Mapping rows are unique per owner + source application + account identifier.
- The native App Intent derives `request_id` and `Idempotency-Key` from the
  normalized source application, account identifier and notification text, so
  retrying after a lost response reuses the original import identity.

## Security and retention

Every query and foreign key is owner-scoped. The source body is capped at 4096
characters and expires after 30 days; the worker clears the raw body while
retaining a minimal audit row and source hash for duplicate detection. The
Shortcut must rely on the signed-in app session; no JWT, API key, or bot secret
is exported to Shortcuts. The account identifier is treated as masked metadata,
not as an authentication factor.

## Verification and remaining gate

Parser unit tests, backend route/OpenAPI/MCP parity, migration checks, backend
full suite (929 tests), and the full iOS `MyPocketIOSTests` target pass locally.
The native owner-bound request/session tests also prove that an in-flight
request cannot be accepted after an account switch, and logout clears the
persisted session before a new account can use the Shortcut. A real device still
must verify notification payload delivery, locked-device execution, minimum OS
behavior, clean-install sign-in, and revocation/account-switch isolation
before enabling automatic mode in production.
