---
artifact_type: detail_design
id: WEB-MOBILE-PARITY-20261208
status: in_progress
owner: shared
updated: 2026-12-08
---

# Restore MyPocket web with native feature parity

## Delivery status — 2026-12-08

The initial production-state inventory below is the pre-release baseline.
Protected `prod-0.0.8` subsequently passed app pipeline #167 and ops pipeline
#168. Web/API/worker are 1/1 on VM100; the Pi5 edge serves the web root and
deep links while `/api/v1/health` remains 200. Authenticated deployed-host UAT
and whole-app parity rows remain open in the
[matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md). The release receipt is
`homelab-ops/docs/deployments/2026-12-08-mypocket-web-golive.md`.

## Owner intent and authority

The owner asked on 2026-12-08 to port the whole MyPocket mobile app to web, restore the web service and expose it. The owner delegated implementation to OpenCode using local Qwen4 or FPT DeepSeek V4.1 Flash / GLM 5.3, with this Codex task coordinating the plan and quality loop. This document records the implementation decision before code changes. The existing `money.dungxbuif.com` host is the target because it already serves the production API and historically served the web app. Do not change production financial data to test UI parity.

## Current state and boundaries

- Native authority: `mobile-ios/MyPocketIOS/Features/` and [iOS screen registry](../../design/platforms/ios-screen-registry.md). Web target: root `app/` React/Vite/PWA and its [base contracts](../../design/README.md). `disappointed_app/frontend/` is a separate tree and is not the release target.
- Production `GET https://money.dungxbuif.com/` returns 404 while `/api/v1/health` returns 200. Source `app/` builds locally. The existing `mypocket-web` Swarm service is 0/0, and the current app/ops tag pipeline builds and deploys only the Go API/worker digest. The route points at the API.
- Keep Go API/worker, PostgreSQL and ledger ownership unchanged unless a specific parity gap proves a missing server contract. Keep the protected one-tag release contract: one owner `prod-<semver>` tag from current app `main`; app CI builds/tests/pushes immutable digests, commits them directly to `homelab-ops/main` and creates only the internal receipt; the protected ops pipeline validates, migrates, deploys, health-checks and rolls back.
- Existing unrelated drafts and dirty worktrees must be preserved. Implementation starts in an isolated MyPocket worktree. Production credentials stay in existing secret stores and protected CI variables; no key enters client JavaScript or Git.

## Parity inventory from source, not yet UAT

| Native destination or behavior | Current root web evidence | Required work |
|---|---|---|
| Auth, shell, overview, transactions, wallet CRUD, budgets, categories, jars, months, recurring, travel, portfolio, reports, assistant, AI entry, feedback | Existing route/panel in `app/src/router.tsx` and `FinancePrototypePage.tsx`; baseline build passes | Verify each behavior against native and current API with fixture E2E; repair contract or visual drift found. A route alone is not parity proof. |

The native `MonthsView` is a month selector over one summary, not a months list. The web `MonthDetailPanel` already has the same selector and note actions on `/months/$month`. Add a discoverable account destination that opens the current month using the account timezone, then verify selector, note dirty-state, deep-link refresh, and responsive behavior. There is no server months-list endpoint, so do not invent a list API or panel.

Native Settings has a local iOS daily reminder and a CSV export of all owner transactions. Implement a browser CSV export from the existing owner-scoped transactions, wallets, categories and profile endpoints, with a UTF-8 BOM, escaped CSV cells, account-timezone date rendering, explicit privacy copy and no persisted CSV payload. Test empty/error/large and owner-switch paths. Daily reminder depends on iOS local notification scheduling and has no server contract; record this platform limit in the web settings UI and spec, then design a separate reliable browser/server equivalent before claiming full parity.

Mount the route-ready `SettingsPanel` at typed `/account/settings` under the authenticated account shell, keyed by owner ID; add a discoverable account row. Add the `Tháng` account row using `accountMonthKey(new Date(), accountTimezone)` to navigate to `/months/$month`. Verify both destinations after refresh and on 375 px/desktop viewports. Settings export must remain accessible without creating or storing an API key.

Fixture browser UAT found AccountPanel's timezone PATCH omits the Bearer token: selecting UTC and saving returns `thiếu Authorization`. The account settings action must use the active session token for this authenticated profile mutation, then update the page account/timezone context. Add a focused regression test and repeat the browser save/reload check.

The native overview search icon opens Transactions search. Web `AppHeader` currently renders an inert search icon, and `TransactionsPanel` has no free-text search. Wire the header action to `/transactions` with search open, then filter the already loaded owner-scoped transaction list by keyword, type and category, following native `TransactionsViewModel.search` semantics. Preserve wallet/period filters, clear search state on logout or owner switch, and show a useful empty-result state. Do not invent a server search endpoint. Add focused tests and fixture browser checks for keyword hit/miss, deep-link behavior, mobile reachability and stale-owner data.

Browser UAT of the first search wiring exposed a URL serialization mismatch: `?search=1` was dropped by router validation, while in-app navigation produced `?search=%221%22`; the panel read the raw query as `"1"` and did not open search. Normalize validated route search and read the typed router value (or accept both encodings) so both direct `?search=1` and header navigation open the same filter UI after refresh. This browser check is a release gate.
| Sổ nợ / obligations | Native `MoreDestination.obligations`; no web route/panel | Add list, create, edit, archive and principal repayment link with current owner-scoped API, conflict/version handling and native-equivalent states. |
| Sổ tín dụng | Native `MoreDestination.credit`; web has `CreditWalletPanel` but no dedicated route | Verify statement, entry and payment coverage; add missing flows and account destination. |
| Notifications | Native overview bell and `MoreDestination.notifications`; no web route | Add list/mark-read and opening navigation from overview/account. |
| Bank notification import | Native `MoreDestination.bankImports`, including iOS Shortcuts bridge; no web route | Port review, mapping, retry and manual import management. Document the OS notification capture bridge as platform-specific; browser equivalent needs separate API/permission design if demanded. |
| Account settings, API keys and session/security controls | Native account/settings routes; web account panel has timezone and logout only | Add supported account and owner API-key lifecycle. Browser biometric/WebAuthn equivalence requires a reviewed backend/security design; do not imitate Face ID with a weak client-only gate. |
| Native local-first queue and offline recovery | Native encrypted snapshots/outbox and conflict recovery; root web has PWA shell but parity unproven | Audit existing web storage and implement owner-scoped pending/retry/edit/discard and stale read behavior where missing, without duplicate financial writes. |

## Approach

Extend the root web app using its atoms/molecules/organisms, API services and page Markdown specs. Add routes and menu entries per destination; reuse native domain behavior and Go API contracts, but adapt layout and input mechanics to responsive browser/PWA. Keep server authoritative for financial effects and optimistic versions. Do not ship a visual-only page that masks a missing workflow. A separate release slice adds the web image to the same source-tag promotion and ops receipt, then routes `/api/*` directly to the Go API and web paths to `mypocket-web` through Traefik. This avoids requiring the web container to proxy API calls and preserves the existing public API contract.

For the pending account destinations, register `/account/credit`, `/account/notifications`, `/account/bank-imports` and `/account/api-keys` in the typed router and mount the route-ready panels under the authenticated account shell with an owner-ID key. Add corresponding account rows; the Overview bell opens `/account/notifications`. Keep the existing `/transactions?wallet_id=...` credit entry point as an additional path. Browser deep links must render the same panel after refresh and must not show a previous owner's cached rows during auth transitions. Route integration follows panel-level tests to avoid concurrent edits to `router.tsx`, `FinancePrototypePage.tsx` and `AccountPanel.tsx`.

Browser fixture UAT found that deleting a credit entry updates the credit statement immediately but leaves the shell total stale until reload. Every create/payment/delete credit mutation must signal the parent refresh counter so the shell total and any dependent overview data update in the same turn. Verify deletion and reload show the same total.

Rejected: deploying the dormant web image as full parity (missing destinations and unknown drift); routing all traffic through web Nginx (unnecessary API dependency); copying the separate `disappointed_app` frontend wholesale (different tree and contracts); manually scaling Swarm or pushing a web image outside the protected release flow.

## Delivery slices and quality loop

1. Build a checkable native→web action/state matrix, mark existing evidence and missing contracts, then tackle missing owner-visible destinations in bounded slices. For each slice the coordinating agent assigns one OpenCode model, verifies the diff against the design, runs focused tests plus `npm run check:design`, `npm run test:design` and `npm run build`, then runs browser E2E for real user actions. Failed checks return to the implementer with the exact failing behavior and stop at the repository loop guard.
2. Validate auth, owner isolation, negative states and financial idempotency for each mutating flow. UAT uses seeded disposable accounts; production checks are read-only until an approved release.
3. Add a web image and digest to the app pipeline and ops manifest with source/receipt tag protection, validate runner/secrets/rules, deploy and health-check web through ops only. Preserve previous API/worker image and route for rollback. Verify public and LAN root/deep links, static assets, `/api/v1/health`, OpenAPI, login and one safe authenticated read, plus responsive browser screenshots.
4. Reconcile page specs, requirements, architecture/API if changed, operations, validation matrix, context, backlog and changelog. Public user setup/help and an AI-readable Markdown/OpenAPI surface must describe the restored web flows.

## Acceptance and open decisions

- All native destinations above have a web route and tested equivalent user workflow, or a clearly recorded platform-only exception with an approved equivalent. Existing route presence is insufficient.
- No cross-owner data, browser-bundled secret, duplicate ledger write or unsafe offline replay. Each write has failure/retry/conflict proof.
- The same immutable release receipt identifies the API/worker and web digests; ops alone deploys and rolls back. `money.dungxbuif.com/` and deep links serve web, while `/api/v1/*` retains behavior. Health, UAT and rollback evidence are recorded.
- Known unknown: native iOS Face ID and Shortcuts capture cannot be copied literally to web. The initial web port will expose existing server-backed account and bank-import management, while a stronger browser equivalent is designed separately rather than silently claimed complete.

## Trace and affected docs

Backlog: [queue](../BACKLOG.md). Plan: [implementation plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md). Validation: [matrix](../VALIDATION_MATRIX.md). Source design: [web base system](../../design/README.md), [native registry](../../design/platforms/ios-screen-registry.md). Runtime: [deployment guide](../../operations/DEPLOYMENT.md), [release guide](../../releases/README.md). Homelab: `workspace/vaults/homelab/docs/STACK.md`, `workspace/vaults/homelab/docs/VM100.md`, `homelab-ops/environments/prod/mypocket.json` and route catalog. Public docs remain to be reconciled after implementation; no public contract change is being asserted now.
