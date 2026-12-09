---
artifact_type: detail_design
id: WEB-PWA-FULL-OFFLINE-BOOTSTRAP-20261210
status: blocked
owner: shared
updated: 2026-12-10
source: WEB-MOBILE-PARITY-20261208
---

# Full-network PWA bootstrap for MyPocket web

## Problem and authority

The native app can reopen its owner-scoped last-known ledger without a network.
The web has an IndexedDB financial read cache and a service worker, but the
worker's install caches only `/`, the manifest and icon. The production HTML
loads hashed `/assets/*.js` and `/assets/*.css`; those files are fetched before
the first page is controlled by the newly registered worker. An online first
visit followed by a full-network-offline document reload can therefore receive
the cached HTML but fail to run the app bundle. API-offline browser tests do not
prove this case. The authority is the current `app/dist/index.html`,
`app/public/sw.js`, the owner-scoped read cache, and the [native/web offline
audit](WEB-OFFLINE-PARITY-20261208-AUDIT.md).

## Intended behavior and decision

On install, the worker caches the generic root document, manifest and icon,
extracts same-origin `/assets/` script/style/module-preload URLs from that
document, and fetches those versioned assets before activation. A later online
navigation may return its network response promptly, but updates the cached
root document only after all assets referenced by that response are cached.
If asset warming fails, the previous coherent root/asset set remains usable.
An offline navigation to `/` or a deep link falls back to the cached root SPA
document. Static `/assets/` requests use their cached exact URL if network
fails. `/api/` and other owner-specific or unrecognized URLs are never cached
by this worker. Financial snapshots remain in owner/origin-scoped IndexedDB;
the foreground page alone owns outbox draining and receipt validation.

The worker may cache additional hashed assets over time rather than deleting
an asset still used by an open older document. A future release can garbage
collect them with a version-aware strategy. Dev-server source modules are not
treated as production assets; this gate targets the built artifact. A browser
that blocks service workers or evicts CacheStorage remains an explicit offline
limit, and no server API/schema/config contract changes.

Rejected: relying on a second online reload to populate static assets; caching
all same-origin GETs, which could retain owner data outside `/api/`; a bundled
financial outbox inside the service worker; and blindly serving `/` HTML for a
missing JavaScript/CSS request.

## Files, reuse and verification

- Product: `app/public/sw.js` only unless a RED browser result proves another
  boundary is required. The UI continues to use existing `MobileAppShell`,
  `TransactionsPanel`, `StatusMessage` and `QuickAddReadCache`; no new base or
  visual token is planned.
- Test: a new real-Chromium production-build test serves `app/dist`, visits the
  app online, waits for worker activation and static precache, disables the
  entire network with CDP, then reloads `/transactions` as a full document.
  It must observe JavaScript/CSS loading from CacheStorage and a rendered app,
  not just cached HTML. A second check seeds an authenticated owner ledger
  online, then proves a last-known transaction view under full network loss
  without any API response supplied by the worker. Inspect CacheStorage to
  exclude `/api/` and owner data, and verify deep-link fallback and a foreign
  owner not seeing the cached ledger. The browser test is RED on the current
  worker before implementation.
- Gates: `npm run test:pwa-offline-bootstrap`, `npm run test:release-gate`,
  daily-reminder service-worker tests, `check:design`, `test:design`, build and
  `git diff --check`. The production build is the artifact under test.
- Docs: update the human [web guide](../../guides/web.md), agent-readable
  [offline sync guide](../../guides/offline-sync-api.md), Transactions screen
  spec, [validation matrix](../VALIDATION_MATRIX.md), backlog, context and
  changelog. No API/OpenAPI or migration doc changes because HTTP payloads and
  schema stay the same. Deployment/UAT on the protected host remains separate.

## Known unknowns

- Verify how the built HTML marks CSS and module preload URLs before choosing
  the exact parser; do not cache arbitrary link targets.
- Verify whether Chromium's full offline CDP mode allows service worker cache
  fallback on reload, and capture the network/source evidence rather than
  inferring offline support from `navigator.onLine` alone.
- Inspect the page's authenticated cache-seed path so a synthetic owner test
  exercises the real cache read, not a forged DOM row.

## RED evidence before the worker change

The production-build Chromium gate found that the existing worker held the
root document but not all hashed JS/CSS URLs after the first online visit.
With the whole CDP network offline, a deep-link document reload received HTML
under service-worker control yet could leave `#root` empty. The acceptance
assertion for a coherent root and its assets fails on the unchanged worker.
Browser HTTP caching can sometimes mask the missing service-worker assets, so
the gate checks CacheStorage contents explicitly as well as rendering and
zero server contact. This is local test evidence, not deployed-host UAT.

## Loop-guard checkpoint — 2026-12-10

Stopped before a product change under `AGENTS.md` Rule 10. OpenCode GLM-5.3
created the production-build Chromium gate but needed five fix/test cycles to
stabilize its document-navigation assertions. The current test still fails,
most recently timing out while waiting for service-worker control on the first
online visit. Earlier attempts failed the coherent CacheStorage assertion and
captured a controlled offline HTML document with an empty React root. No change
to `app/public/sw.js` was made; `app/scripts/pwa-offline-bootstrap.test.mjs` and
its package script are an uncommitted WIP test. Attempt log:
`/tmp/mypocket-glm-pwa-bootstrap.log`.

Best current hypothesis: the production worker genuinely lacks install-time
hashed asset precache, while the CDP test also has timing variability around
first navigation, worker control and browser HTTP cache. The next design review
should choose a deterministic navigation/worker-control probe (or an isolated
CacheStorage-first worker test) before another fix/test cycle. Keep the full
network-offline browser acceptance as the final gate. This local PWA slice is
blocked; the overall mobile parity goal is still open.

An unreviewed `app/public/sw.js` diff subsequently appeared in the shared
worktree. It is separate from this checkpoint and has no passing offline gate
evidence here; do not treat its presence as completed PWA bootstrap.

Trace: [backlog](../BACKLOG.md), [mobile parity design](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md), [offline audit](WEB-OFFLINE-PARITY-20261208-AUDIT.md), [web guide](../../guides/web.md), [validation](../VALIDATION_MATRIX.md).
