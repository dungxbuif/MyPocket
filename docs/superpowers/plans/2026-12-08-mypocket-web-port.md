# MyPocket Web Restoration and Mobile Parity Implementation Plan

> **For agentic workers:** Implement one task at a time in the isolated MyPocket worktree. The coordinator owns review, verification, release and feedback; OpenCode Qwen4, DeepSeek V4.1 Flash or GLM 5.3 owns assigned implementation. Use checkboxes for evidence.

**Goal:** Make the root MyPocket web app cover the mobile app's user workflows and restore it at `https://money.dungxbuif.com/` without interrupting the API.

**Architecture:** Extend the existing React/Vite root `app/` with its atomic design system and current Go REST API. Release web as a second immutable image from the same protected app source tag and promote both digests through `homelab-ops/main`; the ops pipeline deploys the web and routes browser paths to it while retaining `/api/v1/*` on the API service.

**Tech Stack:** React 19, TypeScript, Vite 7, TanStack Router, Go REST API, GitLab CI, Docker Swarm, Traefik.

**Spec:** [detail design](../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)

## Global constraints

- Do not change production financial data for UI verification. Use disposable seeded accounts for write E2E.
- Keep current native/API business rules, owner isolation, optimistic versions and idempotency.
- Every screen uses `app/src/atomic` bases and a matching `docs/design/pages/<page>/README.md`; run `npm run check:design`, `npm run test:design`, `npm run build`.
- Preserve the one-tag GitLab/ops release contract; never use a second manual tag, Portainer or app-side SSH deployment.
- Keep all secrets out of browser bundles, Git and review logs.
- A task passes only after an OpenCode implementation, coordinator diff review, focused test, web design/build gates, browser E2E and docs reconciliation. Return precise failures to the same implementer. Stop at the repository's three-repeat/five-cycle loop guard.

## Review focus

1. A user switching account must never see cached data from the previous owner; test owner change and logout in each cached flow.
2. A timeout or replay of a financial write must not create a second transaction; test retry and conflict states.
3. Browser refresh and deep link must retain the intended route and session without exposing private data before auth resolves; test both.
4. Narrow mobile viewport and keyboard must keep primary actions reachable; test rendered 375 px and desktop widths.
5. API failure/empty data must show useful states without silently pretending a write succeeded; test each new screen.

---

### Task 1: Native-to-web acceptance matrix and baseline

**Files:** Update `docs/work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md`; create `docs/work/tickets/WEB-MOBILE-PARITY-20261208-MATRIX.md`.

- [x] Compare each `MoreDestination` and native shell action with root web route, API service and page spec; record present, partial, absent or platform-specific and exact acceptance steps. Evidence: `WEB-MOBILE-PARITY-20261208-MATRIX.md` maps all 18 enum cases plus shell actions.
- [x] Run baseline `npm run test:design` and `npm run build` in `app/`; record output. Browser scripts that require a live local API are recorded as not run in the matrix; the fixture release gate passed in coordinator baseline.
- [x] Coordinator reviews the matrix against native source and current web routes. The 18 native enum cases match the 18 matrix rows. `present` means code/contract evidence only; every row still needs browser acceptance before full parity.

### Task 2: Sổ nợ / obligations web flow

**Files:** Create `app/src/services/obligations.ts`, `app/src/atomic/organisms/ObligationsPanel.tsx`, focused tests, `docs/design/pages/obligations/README.md`; modify `app/src/router.tsx`, `app/src/atomic/pages/FinancePrototypePage.tsx`, `app/src/atomic/organisms/AccountPanel.tsx`.

- [ ] Define typed client calls from current `/api/v1/obligations` contract and native `ObligationsView`; write failing service tests for list/create/update/archive/link/unlink and conflict handling.
- [ ] Implement only the calls and mapping needed by the panel; run focused tests to green.
- [ ] Add `/account/obligations` route and account navigation; compose shared base controls for active/archived list, create/edit, repayment candidate/link/unlink and confirmation states. Do not create a wallet transaction during linking.
- [ ] Match the native direct repayment action: create the ordinary wallet transaction with a stable idempotency key, then link its ID to the obligation. If linking fails, retain that transaction ID and retry only the link; never create another wallet transaction on retry.
- [ ] Add UI tests for empty/error, version conflict, duplicate candidate suppression and owner change; run focused tests and all web design/build gates.
- [ ] Run fixture browser E2E including refresh/deep-link and narrow viewport. Coordinator checks the diff against native behavior and rejects visual-only coverage.

### Task 3: Credit statement, entry and payment parity

**Files:** Modify `app/src/services/credit.ts`, `app/src/atomic/organisms/CreditWalletPanel.tsx`, wallet/account routing, focused tests and `docs/design/pages/credit/README.md`.

- [ ] Compare native credit actions and current web embedded panel, then add the missing account destination and flows against existing `/api/v1/credit/*` routes.
- [ ] Match native credit entry deletion and payment-toggle behavior. Add stable `Idempotency-Key` values for credit entry/payment retries; the current web client omits them. Prove replay and conflict behavior in focused tests.
- [ ] Test statement/entry/payment success, server validation, empty/error, retry and owner switch. Run focused tests, web design/build gates and browser E2E.
- [ ] Coordinator verifies no credit action is routed through ordinary transaction mutation.

### Task 4: Notifications and bank import management

**Files:** Create/update web API services and panels for notifications and notification imports; modify route/shell/account entries; add page specs and focused tests.

- [ ] Implement notification list/mark-read and overview bell navigation against the existing owner API.
- [ ] Implement bank import review, mapping, approve/reject and manual-entry management where current API supports them. Keep device-authority creation out of ordinary browser flow until security review.
- [ ] Test malformed payloads, duplicate import, owner isolation, retry and failure states; run design/build/browser gates. Record iOS Shortcuts capture as platform-specific and keep it out of false web parity claims.

### Task 5: Account and security lifecycle

**Files:** Extend `app/src/atomic/organisms/AccountPanel.tsx`, add account API service/tests and `docs/design/pages/account-settings/README.md` updates.

- [ ] Implement current server-backed profile, timezone, session and API-key create/list/revoke/copy-once flows using shared bases.
- [ ] Prove keys never persist in browser storage or logs and are hidden after navigation; test revocation and cross-owner requests.
- [ ] Design any browser biometric/passkey equivalent separately with explicit backend security contract before implementation. Run web design/build/browser gates.

### Task 6: Existing-flow and offline parity audit

**Files:** Touched root web services, panels and page specs determined by Task 1; `app/src` tests and browser E2E.

- [ ] For every Task 1 `partial` row, compare native action/state and current API; repair one bounded workflow at a time using the same failing-test → implementation → review → browser loop.
- [ ] Audit PWA cache, owner-scoped storage, durable outbox and conflict recovery against native. Implement safe browser equivalents for missing flows with replay receipts and version checks; do not claim platform parity from service-worker installation alone.
- [ ] Verify complete action/state matrix with fixture E2E and responsive/accessibility inspection. Record remaining platform-specific equivalents explicitly.

### Task 7: Protected web release path

**Files:** App `.gitlab-ci.yml`, promotion script and release docs; ops `environments/prod/mypocket.json`, `.gitlab-ci.yml`, Swarm release script, route catalog/generated config and operations docs.

- [x] Extend app validation/build to test and publish the root `app/Dockerfile` image by immutable digest on the same `prod-<semver>` source tag; inspect runner assignment, protected source tag and masked/protected promotion token first.
- [x] Promote API/worker and web digests atomically to ops `main`; create only the matching internal `mypocket-prod-<semver>` receipt. Update ops validation and app-specific CI rules without bare shared `CI_COMMIT_TAG` rules.
- [x] Ops validates digest labels, migration declaration and web asset/health smoke, and deploys web alongside API/worker with exact-spec rollback. Publish the route catalog change through the separate guarded infrastructure route procedure only after the web service is healthy; preserve the previous route file for rollback.
- [x] Run local CI-contract tests and disposable image/browser smoke before tagging. Coordinator verifies all protected runners/secrets/tags and exact current `main` commit; owner-created source tag is the single release trigger.

Evidence: protected source `prod-0.0.8` passed app pipeline #167, promoted
immutable API/worker and web digests through ops pipeline #168 and receipt
`mypocket-prod-0.0.8`. Web/API/worker reached 1/1 on VM100. The Pi5 route
playbook published `money` and `money-web` after health checks and saved the
previous edge file. Public root, deep links, assets, API health and OpenAPI
returned 200. See the release receipt at
`homelab-ops/docs/deployments/2026-12-08-mypocket-web-golive.md` and the
[validation matrix](../../work/VALIDATION_MATRIX.md).

### Task 8: Production and documentation acceptance

Public shell and route checks passed under `prod-0.0.8`; unauthenticated login
rendering passed at 375 px and 1440 px. Authenticated safe reads and per-row
deployed-host UAT remain open. Test/docs-only parity MRs after the release do
not change the deployed product image.

- [ ] Verify public and internal `money.dungxbuif.com/` and deep links return web HTML/assets; `/api/v1/health` and OpenAPI still return 200; verify login plus safe authenticated reads. Confirm Swarm image digests, health, protected pipeline receipts and rollback readiness.
- [ ] Run mobile/desktop browser UAT across every Task 1 matrix row and record actual evidence or open gates. Do not call the goal complete while any whole-app parity row remains unverified.
- [ ] Reconcile `docs/CONTEXT.md`, backlog, validation matrix, relevant requirement/architecture/API docs, page specs, `docs/releases/CHANGELOG.md`, operations and Homelab runtime docs. Update human web help and an AI-readable Markdown/OpenAPI reference as needed.
