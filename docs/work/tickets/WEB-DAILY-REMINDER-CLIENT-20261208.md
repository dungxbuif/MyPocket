---
artifact_type: ticket
id: WEB-DAILY-REMINDER-CLIENT-20261208
status: in_review
owner: shared
updated: 2026-12-09
---

# Web daily reminder client and service worker

## Intent and trace

The owner-authorized [web parity plan](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)
requires an actual web reminder, as designed in
[the reminder detail design](WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md).
Backend persistence/API and sender/worker are on main through MRs !15/!16.
This ticket covers the browser client, service worker and Settings wiring.

## Implemented work and proof

- [reminder service](../../../app/src/services/dailyReminder.ts) — capability
  detection, VAPID decoding, status/preference/subscription API calls,
  subscribe/serialize/revoke/local-unsubscribe, in-memory
  `{ownerID, subscriptionID}`, and the session-boundary installer.
- [auth boundary](../../../app/src/services/auth.ts) — `onSessionBoundary`
  emitted before logout and owner switch, carrying the departing owner and token;
  explicit logout waits at most three seconds for revocation, preserves a
  replacement login, and clears a refreshed token in the departing lineage.
- [page logout](../../../app/src/atomic/pages/FinancePrototypePage.tsx) — hides
  the departing page and closes transient sheets as soon as logout starts.
- [Settings panel](../../../app/src/atomic/organisms/SettingsPanel.tsx) —
  capability-gated `BaseSwitch`, `BaseTextInput type="time"` save, permission on
  click, register-before-enable ordering, disable/revoke-all, generation/owner
  fencing, iOS/denied/unsupported copy.
- [service worker](../../../app/public/sw.js) — generic `push` copy from
  constants only (no `event.data`), focus/open-root click handler.
- [boot wiring](../../../app/src/main.tsx) — install the session boundary on
  page load.

Checks that pass:

- `cd app && node --test scripts/daily-reminder-service-worker.test.mjs`: 5/5;
  generic copy, absent payload, focus/open, no payload read/cache/log.
- `cd app && node --test scripts/daily-reminder.test.mjs`: 6/6; minute parsing,
  browser capability, VAPID decoding, subscription serialization, copy and
  shared-base source guard.
- `cd app && node --test --test-concurrency=1 scripts/daily-reminder-ui.test.mjs`:
  10/10 real headless Chromium cases — enable/register-before-enable/save/disable/
  revoke-all at 375/1440 px; denied and unsupported/iOS tab; registration
  failure; held-DELETE logout, offline timeout, replacement session (including
  same-owner another-tab login), token refresh; A→B handoff; real `/sw.js`
  `deliverPushMessage` generic copy.
- `cd app && npm run check:design`, `npm run test:design`, `npm run typecheck`
  and `npm run build` pass; `node --test scripts/settings-export.test.mjs`
  passes 17/17 after its reminder assertion was updated.

The earlier CDP instability was harness target/permission sequencing, not the
worker: enable the `ServiceWorker` domain, grant notifications on both sessions,
wait for `Notification.permission === "granted"`, then deliver on the page
session. A bounded same-tag redelivery absorbs the remaining
delivery/registration race (the tag replaces, so it cannot duplicate). The gate
was kept and is green across repeated runs.

## Remaining release gates (not client code)

- Production `WEB_PUSH_ENABLED` plus VAPID secret provisioning and a fresh
  worker heartbeat.
- Real Push-service delivery to at least one supported device/browser; browser
  simulation cannot prove OS delivery or exact arrival.
- Deployed-host authenticated UAT and human review of this draft MR.

## Logout review result and limit

The explicit logout hides the departing owner's page immediately, waits at most
three seconds for server DELETE with that owner's token, and starts local
unsubscribe before waiting. Browser cases prove held DELETE, offline timeout,
replacement session and access-token refresh at the service boundary. The
page-level loading gate is typechecked/built but does not yet have a dedicated
full-page browser assertion. A page close or fast owner switch may interrupt
remote DELETE; the server retires an orphaned row after a failed send.
