---
artifact_type: architecture_decision
id: ADR-032
status: accepted
owner: shared
updated: 2026-12-08
---

# ADR-032 — Web Push daily reminder boundary

## Context

The root web app must not show an enabled daily reminder until a reminder can
actually arrive with the tab closed. Web Push couples browser permission, a
service worker, an owner-scoped subscription and a server-side VAPID sender.
Subscriptions are device/browser-scoped even though the reminder time is
owner-scoped, and push endpoints are untrusted outbound URLs that create SSRF
and data-leak risk. The approved detail design
[WEB-DAILY-REMINDER-20261208](../work/tickets/WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md)
defines two slices: persistence/API/due claims first, then the backend sender
and worker. The browser service worker and Settings UI remain a later client
slice.

## Decision

Accept the following boundary for the backend persistence/API/delivery slices:

- Store one owner preference (`enabled`, `minute_of_day` 0..1439) and
  owner-scoped standards-based Push subscriptions. The minute is interpreted in
  the current `user.timezone` at send time; no timezone is copied into the
  preference.
- Store endpoint and key material server-side only. API responses expose only
  opaque IDs, endpoint host and device metadata; no endpoint, P-256 DH or auth
  key is returned or logged.
- Accept only HTTPS endpoints on documented push-service hosts
  (`fcm.googleapis.com`, `updates.push.services.mozilla.com`,
  `web.push.apple.com`, `*.notify.windows.com`) whose resolved addresses are
  public and non-link-local. Redirects are not part of the delivery contract.
- Keep at most one active owner per browser endpoint globally, enforced by a
  partial unique index over active rows. Re-subscription by the same owner
  refreshes that row; registering an endpoint that is still active for another
  owner transfers the row to the new owner and disables the previous owner's
  preference when it was that owner's last destination. Revoking one or all
  subscriptions is owner-scoped and disables the preference once no active
  subscription remains.
- Serialize preference enable/disable, registration/transfer and revocation
  for an owner with a shared PostgreSQL transaction advisory lock. A transfer
  takes both owners' locks in sorted order. This prevents an enable from
  committing after a concurrent last revoke and leaves no enabled preference
  without an active destination.
- Report a reminder as operational only when `WEB_PUSH_ENABLED=true`, the VAPID
  key pair and subject validate, a sender-capable worker heartbeat is fresh,
  and an active subscription exists. `delivery_available` is fail-closed on any
  of those conditions, so a configured secret alone cannot promise delivery.
- Use one durable owner/local-date queue row with explicit `state`, `attempts`,
  `available_at` and a worker lease. Claim due rows with `FOR UPDATE SKIP
  LOCKED`; an expired lease is reclaimable after a crash and every terminal or
  retry update is fenced by the lease. A late worker may send later the same
  local day; a missed prior day is expired and never backfilled, and rows
  created before the queue migration are marked `expired`.
- Add one target row per active browser so a retry skips a destination that
  already accepted the reminder. A 404/410 response revokes that subscription;
  transient transport or provider failures retry within a bounded attempt count
  and the owner's current local day. The payload is generic and contains no
  amount, account, wallet, owner, endpoint or key material.
- Re-validate the stored endpoint at send time and connect only to a verified
  public address with redirects disabled and no proxy environment. VAPID
  secrets stay server-side and are never logged or returned to a browser.

## Alternatives rejected

- Local timers or storage: stop when the tab closes and cannot deliver.
- Inbox-only rows: useful fallback but do not alert away from the app.
- Native APNs tokens: web uses Push API endpoints and encryption keys.
- Arbitrary endpoint URLs or an open redirect: SSRF and data-exfiltration
  surface, so the provider allowlist and DNS/IP checks are mandatory.
- Enabling before a sender exists: violates the product promise and makes the
  persisted preference misleading.

## Consequences

The backend now proves persistence, owner isolation, validation, fail-closed
capability gating, durable queue/lease semantics, retry/revoke classification,
SSRF rejection and a real VAPID sender behind `WEB_PUSH_ENABLED` and a fresh
worker heartbeat. The browser service worker, Settings UI, production VAPID
secret provisioning and real-device UAT remain explicit release gates.
Failed/expired subscriptions must be revocable, and remote sign-out cannot
retract a previously registered subscription; the product offers account-level
revoke-all for that case.

## Links

[Detail design](../work/tickets/WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md) ·
[API](../architecture/API.md) · [ERD](../architecture/ERD.md) ·
[ADR-024 APNs token lifecycle](ADR-024-APNS-TOKEN-LIFECYCLE.md).
