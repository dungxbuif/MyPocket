---
artifact_type: detail_design
id: WEB-DAILY-REMINDER-20261208
status: in_review
owner: shared
updated: 2026-12-08
---

# Daily spending reminder on root web

## Authority and problem

The owner authorized the complete native-to-web parity plan in
[WEB-MOBILE-PARITY-20261208](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md).
Native `DailyReminder` in `mobile-ios/MyPocketIOS/Features/Secondary/SecondaryFeatureViews.swift`
schedules one repeating, generic local notification at a selected hour/minute
and cancels it when disabled. Before this slice the root web Settings card said
the feature was unavailable and exposed no toggle; the client now only exposes
one when an enabled reminder can actually arrive through the gated Web Push
backend.

Read: [context](../../CONTEXT.md), [backlog](../BACKLOG.md),
[validation policy](../../standards/VALIDATION.md),
[account Settings spec](../../design/pages/account-settings/README.md),
`backend/cmd/worker/main.go`, `backend/cmd/worker/notifications.go`,
`backend/migrations/000029_notifications.up.sql`, `app/public/sw.js`, and
`app/src/atomic/organisms/SettingsPanel.tsx`.

## Browser capability and product contract

Web Push uses a service worker, a subscription and a server sender. On iOS and
iPadOS, WebKit supports permission requests for Home Screen web apps, initiated
by a user action; an ordinary browser tab cannot promise this behavior.
Sources: [WebKit Web Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/),
[W3C Push API](https://www.w3.org/TR/push-api/). Push delivery depends on
network, browser and OS permission, and push service state. The UI must
describe the selected time as the sending time, never an exact arrival SLA.

When supported and permitted, Settings offers one enabled switch and an
hour/minute input, defaulting to 21:00 in the account's IANA timezone. Enabling
requires an active Web Push subscription saved successfully on the server;
permission denial, unsupported Push API, missing iOS Home Screen installation,
or failed subscription leaves the switch off and explains the next step.
Disabling revokes this browser subscription and the owner reminder preference.
The generic notification title/body match native: `MyPocket` / `Đến giờ ghi
lại chi tiêu hôm nay.`; no amount, account data, or owner identifier appears
on the lock screen. A tap opens the authenticated web app; a signed-out user
sees the sign-in flow.

The setting is owner-scoped, while subscriptions are device/browser-scoped.
Signing out deletes the current browser's subscription from the server before
clearing auth when online; the worker never sends to an owner other than the
subscription owner. If deletion cannot be confirmed, the browser unsubscribes
locally and the server treats failed/expired subscriptions as revocable; a
remote sign-out cannot retract a previously registered push subscription.
The product UI must state this limitation and offer a revoke-all control or
equivalent account-level disabling. An owner switch cannot show the previous
owner's preference, subscription status or error.

## Delivery architecture

1. Add a migration for owner reminder preference (`enabled`, minutes since
   midnight 0..1439, account timezone sourced from current user profile) and
   owner-scoped web push subscriptions (opaque id, endpoint, P-256 DH and auth
   keys, timestamps). Store endpoint/key material only server-side, never in
   logs or notification payloads. Enforce at most one active owner per
   endpoint globally with a partial unique index; a new owner registering an
   endpoint that is still active for another owner transfers the row and
   disables the previous owner when it was that owner's last destination.
   Keep exact owner authorization on every read/write/revoke. Serialize owner
   preference enable/disable, registration/transfer and revoke with a shared
   PostgreSQL transaction advisory lock; a transfer locks both owners in sorted
   order so two requests cannot commit an enabled preference with zero active
   subscriptions. Treat endpoint as an untrusted server-side outbound URL:
   allow HTTPS only and restrict destinations to documented push-service hosts
   with DNS/IP safety; reject loopback/private/link-local destinations and
   redirects.
2. Add authenticated API: read preference/capability, upsert preference with
   validated minutes, register/update current subscription, revoke one/all
   subscriptions. Define stable errors for unsupported/invalid input, and
   ensure owner A cannot read or revoke owner B. Include the contract in
   OpenAPI and `docs/architecture/API.md`.
3. Worker pass calculates due local date/minute from each owner's current IANA
   timezone. A durable due claim keyed by owner+local date prevents duplicate
   sends across overlapping workers/retries. Run interval is 60 seconds by
   default; a late worker can send late, and a missed day must not be blasted
   next day. Preference edits and timezone edits have explicit same-day
   semantics. Persist per-subscription delivery state and bounded retry, and
   retire 404/410 subscriptions. An inbox row may accompany a send for an
   in-app fallback, deduped by owner+local date. Do not label inbox-only as a
   background reminder.
4. Add Web Push sender with VAPID keys in server/worker secret configuration.
   Public VAPID key may be returned to the browser; private key stays in the
   existing secret store and protected release path. The service worker
   handles `push` via `showNotification` and `notificationclick` to open/focus
   the app. Do not cache notification payloads or API responses.
5. Settings uses existing `SurfaceCard`, `Text`, `StatusMessage`, `BaseButton`,
   `BaseSwitch`/time input bases (extend a shared base first if missing). No
   page-local control styling. It detects capability and registration state,
   asks permission only from the user click, persists only after successful
   subscribe, and shows enabled/disabled/pending/error states. Update
   [account Settings spec](../../design/pages/account-settings/README.md).

## Rejected options

- `setInterval`, local storage or service-worker timers: they stop when the
  tab/worker is closed, so a toggle would promise an undelivered reminder.
- Periodic Background Sync: browser-controlled intervals are not an exact
  daily alarm and support varies.
- Inbox row alone: useful fallback but does not alert a user away from the app.
- Native APNs token registration: web subscriptions use the standards-based
  Push API endpoint and cryptographic keys, not the native device token API.

## Risks and verification

Security risks: outbound endpoint SSRF, stale subscription after logout,
cross-owner delivery, leaked financial data in a lock-screen payload, VAPID
secret exposure and duplicate sends. Runtime risks: permission changes,
subscription rotation, transient push failures, timezone/DST transitions,
worker overlap and missing secret configuration. The feature must remain
disabled if production VAPID sender configuration is absent.

Proof before parity claim:

- Migration up/down and constraints; authenticated API owner isolation and
  invalid minute/endpoint/key cases.
- Pure due-time tests across UTC, Asia/Ho_Chi_Minh, a DST zone, clock drift,
  preference/timezone edits and overlapping claims; worker integration with
  a fake Push service proving one send per local day and bounded retry.
- Browser E2E at 375 px and desktop: enable, deny, unsupported, save-time,
  disable, logout, A→B owner switch, deep-link refresh and no overflow; verify
  actual service-worker push display/click with a local fake push service.
- `npm run check:design`, `npm run test:design`, `npm run build` in `app/`,
  targeted Go tests, `git diff --check`, protected tag CI and deployed-host
  PWA test on a real supported device. Browser simulation alone cannot prove
  OS push delivery.

## Delivery slices and reconciliation

The first implementation slice defined persistence, API and due-time tests.
The second adds the backend sender and worker; a third client slice must add
the service worker and Settings UI. Do not release an enabled toggle or claim
parity before a real push send and supported-device acceptance. Each slice gets
its own test evidence and loop guard. Update the parity matrix, validation matrix, API and data architecture,
Settings spec, `docs/CONTEXT.md`, backlog and changelog as behavior lands.
Record a durable ADR for the web-push delivery/permission boundary. This
detail design is approved by the owner's existing full-parity delegation;
production secret provisioning and real-device UAT remain explicit release
gates.

## Slice 1 implementation status — 2026-12-08

Implemented: migration `000062_web_daily_reminder` (owner preference,
owner-scoped Web Push subscriptions, owner+local-date claims), entity and
repository persistence, pure due/claim semantics, SSRF/key validation,
authenticated preference and subscription routes, MCP descriptors and OpenAPI.
Enabling is refused unless both VAPID keys are configured, delivery is
available and an active subscription exists; this slice always reports delivery
unavailable, so no enabled toggle can be exposed yet. Endpoint and key material
never leave the server. A follow-up review fix made Push endpoint ownership
globally exclusive while active: another owner registering the same browser
endpoint transfers the single row and disables the previous owner when it was
their last destination. Preference enable/disable, registration/transfer and
revocation now take a shared PostgreSQL owner advisory lock (both owners in
sorted order for a transfer), preventing an enable from committing after a
concurrent last revoke. Evidence is recorded in
[VALIDATION_MATRIX](../VALIDATION_MATRIX.md) and the boundary is
[ADR-032](../../decisions/ADR-032-web-push-daily-reminder.md).

## Slice 2 backend implementation status — 2026-12-08

Implemented: migration `000063_web_daily_reminder_delivery` turns the claim row
into a durable queue (state, attempts, availability, lease, sent/error) and adds
per-browser delivery targets plus a sender-worker heartbeat; pre-existing
claims are marked `expired`. The worker enqueues due owners after the selected
minute, claims with `FOR UPDATE SKIP LOCKED`, re-checks the current preference
and local date, sends through `webpush-go` v1.4.0 with VAPID, retries transient
failures with a bounded attempt count inside the account-local day, revokes
404/410 targets and settles the delivery state under a lease fence. A prior
local day is never backfilled, and a retry skips a browser that already
accepted the reminder. Each two-minute lease sends at most four targets so
the bounded provider requests finish before another worker can reclaim it;
additional targets remain queued. The sender re-validates the endpoint at send time and
connects only to a verified public address with redirects and proxy use
disabled; VAPID private material is never logged or returned. `WEB_PUSH_ENABLED`
defaults to false. The API advertises `delivery_available` only when the VAPID
configuration validates and the worker heartbeat is fresh, and enabling also
requires an active subscription. A missing heartbeat source fails closed.
Evidence is recorded in
[VALIDATION_MATRIX](../VALIDATION_MATRIX.md).

Web Push has no remote idempotency receipt. If a provider accepts a message and
the worker crashes before persisting the success, a later lease may send that
browser a second generic reminder. The durable queue prevents duplicate sends
from ordinary overlapping workers and retries after a recorded success; this
crash window remains a known delivery limitation and needs device UAT.

## Slice 3 browser client implementation status — 2026-12-08

Implemented and in review: [SettingsPanel](../../../app/src/atomic/organisms/SettingsPanel.tsx)
renders a `BaseSwitch` only when the browser is supported and the status payload
reports `sender_configured`, `delivery_available` and a VAPID public key.
Permission is requested directly from the click; this browser subscribes with
the returned key, registers the subscription, and only then enables the
owner preference with the account-local minute. Disable writes the preference
off first, then revokes the remembered subscription and always unsubscribes
locally; revoke-all is behind a `BaseModal` confirmation. `auth.ts` emits a
session-boundary event before logout/owner switch so this browser unsubscribes
and revokes with the departing token. Explicit logout hides the old page
immediately and waits at most three seconds for DELETE; owner switch revocation
is best-effort. [sw.js](../../../app/public/sw.js)
shows only generic copy and ignores `event.data`. Denied, unsupported, insecure
and iOS-Safari-tab states show actionable copy and never promise exact arrival.
Evidence: [client ticket](WEB-DAILY-REMINDER-CLIENT-20261208.md),
[VALIDATION_MATRIX](../VALIDATION_MATRIX.md),
[account Settings spec](../../design/pages/account-settings/README.md).
Helper 6/6, service-worker 5/5 and real Chromium 10/10 (375/1440 px, including the
CDP Push case) pass, plus `check:design`, `test:design`, `typecheck` and `build`.

Deferred and still open: production VAPID secret provisioning, real
Push-service/browser/device UAT, deployed-host authenticated UAT and any in-app
inbox fallback. The backend sender stays disabled by default; no parity claim
extends to real device delivery.
