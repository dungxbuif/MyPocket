---
artifact_type: ticket_detail_design
id: WEB-OVERVIEW-WALLET-LEDGER-UAT-20261208
status: verified
owner: shared
updated: 2026-12-08
approval: owner-approved web restoration and mobile parity plan
---

# Overview → wallet → scoped ledger, one real-API browser journey

## Gap and authority

The [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) still asks for browser proof of the `/transactions?wallet_id=` scope and navigation from Overview. The existing [Overview shortcut test](WEB-OVERVIEW-SHORTCUTS-20261208-DETAIL_DESIGN.md) proves `/` → `/account/wallets` with an empty HTTP fixture; `app/scripts/wallet-detail-real-api.test.mjs` proves the real wallet-list row → scoped ledger with a real Go API/PostgreSQL/Redis stack. They do not yet prove the entire path in one authenticated session. The [web restoration plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) requires action-level browser acceptance and owner-scoped reads.

## Bounded proof

Small task exemption: yes. Reason: strengthen one existing disposable browser acceptance without changing product behavior. Impact checked: API=no, DB=no, Security=no, Runtime=no, Standards=no. No production data or credentials.

In `app/scripts/wallet-detail-real-api.test.mjs`, start the existing Phase 1 owner-A list journey at `/`, click the actual Overview **Quản lý** action, assert `/account/wallets` and that owner-A wallet names load, then click the existing basic-wallet main row and preserve its `/transactions?wallet_id=<id>` and included/excluded ledger assertions. Keep the distinct **Chi tiết** action, reloads, owner B and 401 acceptance intact. Do not seed through SQL; existing supported APIs are the fixture. If the Overview action is missing or fails, record a targeted RED and inspect the root cause before any product edit. No new visual control or layout is proposed; existing `SectionTitle`, `WalletCard`, `WalletManagementPanel`, `TransactionsPanel` and shared bases are reused.

Run `npm run test:wallet-detail-real-api`, `npm run check:design`, `npm run test:design`, `npm run build`, `git diff --check`. Stop after the Rule 10 guard. Reconcile [validation](../VALIDATION_MATRIX.md), [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md), [Overview spec](../../design/pages/overview/README.md), [context](../../CONTEXT.md), [backlog](../BACKLOG.md) and [changelog](../../releases/CHANGELOG.md); no changelog entry is needed for a test-only change. Review requirements/architecture/API/ERD/decisions for drift; none is expected. Authenticated deployed-host UAT remains separate.

## Verification — 2026-12-08

Status `verified` for this local test-only slice after coordinator diff review and
independent rerun. Only the existing real-API
journey changed; no product code, fixture setup, SQL write, API/DB/runtime
contract, new harness or changelog entry.

- `app/scripts/wallet-detail-real-api.test.mjs` Phase 1 now starts owner A at
  `/`, waits for the real `Ví của tôi` section and visible `Quản lý` action,
  clicks that button, asserts the exact `/account/wallets` route and the
  basic/goal/credit owner wallet names, then continues the existing basic
  main-row `/transactions?wallet_id=<basic id>` scoped-ledger assertions.
  The distinct `Chi tiết`, reload, owner B/401, read-only SQL and
  375 px/desktop assertions are unchanged.
- `rtk npm run test:wallet-detail-real-api` (run in `app/`) — PASS 1/1 in 7.5 s
  (`7517.67 ms`), including the unchanged `Chi tiết`, reload, owner B/401,
  SQL and responsive checks.
- Coordinator reran the same command after reviewing the diff: PASS 1/1
  (`7169.33 ms`); the full journey started at `/` and no existing assertion
  was removed.
- `rtk npm run check:design` — PASS: design guardrail and 333 valid spec links.
- `rtk npm run test:design` — PASS: 7/7 design tests plus all shared
  base/contract checks.
- `rtk npm run build` — PASS: design guardrail, `tsc --noEmit` and Vite build.
- `rtk git diff --check` — PASS (no output).

Coordinator also reran `check:design`, `test:design` (7/7 plus contracts),
`build` (including typecheck) and `git diff --check`: all PASS. Local acceptance
for this test-only slice is complete; deployed-host authenticated UAT belongs
to the parent parity plan and remains open.

Residual gap: authenticated deployed-host wallet/transaction navigation UAT
remains open. Requirements, architecture, API, ERD and ADRs show no drift.
