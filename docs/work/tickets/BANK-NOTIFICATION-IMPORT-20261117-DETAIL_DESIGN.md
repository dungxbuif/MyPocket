---
artifact_type: detail_design
id: BANK-NOTIFICATION-IMPORT-20261117
status: implemented_local_device_authority_uat_open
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
- A signed-in session owner may issue a separately revocable, ingestion-only
  `mpa_` authority through `POST /api/v1/notification-imports/device-authority`.
  Its only
  allowed operation is `POST /api/v1/notification-imports`; the secret is
  returned once, stored in the device Keychain, and can be revoked through
  `DELETE /api/v1/notification-imports/device-authority/{id}`. The authority
  expires after the configured bounded TTL (default 30 days, maximum 90 days).

## Security and retention

Every query and foreign key is owner-scoped. The source body is capped at 4096
characters and expires after 30 days; the worker clears the raw body while
retaining a minimal audit row and source hash for duplicate detection. The
Shortcut never contains a JWT, API key, or bot secret. When the owner has
enabled background ingestion, the App Intent uses the separately scoped
authority from the device Keychain; otherwise it falls back to the signed-in
app session for foreground/review-first use. User API keys and MCP cannot issue
or revoke this authority. The account identifier is treated as masked metadata,
not as an authentication factor. Logout clears the local authority and
best-effort revokes it server-side before another account can use the device.
Delayed issue responses are discarded after an account switch, including the
case where a background authority started while no session was present and a
new session appears before the response returns. Stale failures can clear only
the matching authority ID.

## Verification and remaining gate

Parser unit tests, backend route/OpenAPI/MCP parity, migration checks, device
authority issue/revoke tests, backend full suite, and the full iOS
`MyPocketIOSTests` target pass locally.
The native owner-bound storage/transport tests cover owner filtering, lifecycle
guards and session-owner assertions; a real device still
must verify notification payload delivery, locked-device execution, minimum OS
behavior, clean-install sign-in, and revocation/account-switch isolation
before enabling automatic mode in production.

The code-only integration evidence is recorded in
[`INTEGRATION-VERIFICATION-20261117.md`](../INTEGRATION-VERIFICATION-20261117.md).
