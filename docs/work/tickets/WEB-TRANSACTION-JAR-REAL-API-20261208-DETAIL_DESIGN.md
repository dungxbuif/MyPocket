---
artifact_type: ticket_detail_design
id: WEB-TRANSACTION-JAR-REAL-API-20261208
status: done
owner: shared
updated: 2026-12-08
approval: parent implementation plan approved by owner
---

# Manual transaction–jar real API acceptance

## Problem and authority

The web expense editor exposes an optional jar selector and the backend validates `jar_id`, but the existing `test:transaction-jars` only renders markup. The Jars parity row still lists manual assignment and removal as unproven. This slice closes that evidence gap under the owner-approved [web port plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md), [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md), [backlog](../BACKLOG.md), and [transaction screen contract](../../design/pages/transactions/README.md). The parent plan authorizes execution; this design adds the bounded proof contract.

## Scope and approach

- Add a disposable Go API/PostgreSQL/Redis/Vite/Chromium browser acceptance for the existing Quick Add expense path. Use the supported auth and API to create two synthetic owners, wallet, expense category and an active December jar. Use only the UI to create the linked expense, edit it to remove the jar, and check saved transaction/jar results through API and read-only SQL. The test must assert exact single writes and no duplicate ledger row.
- Check the selected owner/month jar option at 375 px and 1440 px, real document reload, owner B isolation and no fatal browser error or horizontal overflow. Verify the UI hides/clears jar selection for income and transfer-out where reachable; keep backend as final eligibility guard.
- Reuse the disposable harness patterns in `app/scripts/jars-real-api.test.mjs` and `quick-add-real-api.test.mjs`; do not add mock HTTP, shared credentials or production writes. If an existing behavior fails, reproduce red, read `docs/standards/DEBUGGING.md`, and make only the smallest in-scope form fix with a regression assertion. Respect Rule 10.
- Existing bases: `BaseBottomSheet` for editor, `AmountField`, `DateField`, `CategoryTreeSelector`, `FormField`/`BaseSelect` for jar, `BaseButton` for save, `StatusMessage` for feedback. Screen-specific classes remain layout-only. No new base is planned.

## Acceptance and risk

The browser must prove the real create payload carries the selected `jar_id`, the returned and stored expense has that ID, the jar monthly spent rises by the expense amount, and editing to `jar_id:null` clears the stored link and monthly spent without a second create. Owner B cannot read A's jar/transaction. Failed validation must leave the draft recoverable and must not POST. Use account-local December dates so timezone cannot silently assign a different month. The primary risk is asynchronous jar options appearing for the wrong selected month; prove the actual visible choice and persisted month before deciding on a code fix.

The alternative of extending only the SSR form test is rejected because it cannot prove an authenticated browser save or derived monthly spending. A direct API-only test is rejected because it bypasses the user action. AI assignment, offline queued assignment, same-instance Jars owner handoff, and deployed-host UAT are separate work.

## Verification and reconciliation

Run the focused real-API browser test, `npm run test:transaction-jars`, `npm run check:design`, `npm run test:design`, and `npm run build` from `app/`. Record exact outcomes in this ticket and `docs/work/VALIDATION_MATRIX.md`; update the parity row and transaction page proof text. Update `docs/CONTEXT.md`, `docs/work/BACKLOG.md`, and release notes for any changed user behavior. Review requirements/architecture/API/ERD/ADRs: no changes expected for test-only proof; if a product fix changes their contract, reconcile it before merge. Browser UAT is local; authenticated deployed-host UAT remains open.

## Execution evidence — 2026-12-08

- Added `app/scripts/transaction-jar-real-api.test.mjs` and
  `npm run test:transaction-jar-real-api`. It starts a unique disposable
  PostgreSQL database, isolated loopback Redis, real Go migration/API binaries,
  the real Vite root app and headless Chromium. Two synthetic owners,
  the wallet, the expense/income categories and the December jar are created
  only through supported development auth/API; the browser creates and edits
  the linked expense.
- `cd app && npm run test:transaction-jar-real-api` → **PASS 1/1** (~6.2 s).
  At 375 px with the clock pinned to an account-local December instant
  (`2026-12-08T03:00:00Z`, browser timezone `Asia/Ho_Chi_Minh`), the real Quick
  Add sheet lists the December jar by name, selects it, and issues exactly one
  keyed `POST /api/v1/transactions` with `jar_id`, the synthetic wallet,
  category, amount, note, `included_in_reports=true` and
  `auto_link_travel=false`. API and read-only SQL confirm one row carries that
  jar id; `GET /api/v1/jars?month=2026-12` and SQL confirm the jar monthly
  `spent` rose by 45,000 and `unassigned_spent` stayed 0.
- A full document reload of `/transactions?wallet_id=...` reopens the persisted
  jar link in the real edit sheet; at 1440 px the same reloaded sheet exposes
  the selected option, is horizontally reachable and has no overflow.
- Clearing the jar in the real 375 px edit sheet sends exactly one
  `PATCH /api/v1/transactions/{id}` with `jar_id:null` and no second POST.
  API/SQL confirm the same single row is now unlinked, jar `spent` is 0 and
  `unassigned_spent` equals the amount.
- The real editor hides and clears the jar when switching to income and when
  selecting the system `expense_transfer_out` category. An invalid amount keeps
  the draft/note recoverable, keeps Save disabled and issues no write; the same
  draft becomes saveable after correction and is then cancelled without a
  write. Direct API create attempts (income, transfer-out, unknown jar) are all
  real HTTP 400s with the expected Vietnamese detail, and no row/spend is
  persisted.
- Owner B is a fresh browser document (A's boot script removed, only B's
  stored session): the scoped ledger paints the empty state with none of A's
  note, jar or category; B's API ledger and December jar list are empty; B's
  cross-owner PATCH is a real 404; every switch request uses B's Bearer and no
  token/password appears in URLs. The whole flow has exactly one browser
  transaction POST, one removal PATCH, no transaction DELETE, no fatal browser
  error, no JavaScript dialog and no horizontal overflow.
- Correction runs before green covered only harness timing/measurement: waiting
  for the reloaded sheet's real December config instead of the intentional
  "đã gỡ khỏi tháng" loading fallback label, using the viewport/content box for
  the 1440 px scrollbar, and excluding the unrelated auth-profile PATCH from
  the transaction-write audit. No product defect was reproduced and no
  production source changed.
- `cd app && npm run test:transaction-jars` → PASS (existing SSR markup proof
  unchanged). `npm run check:design` and `npm run test:design` → PASS
  (all design guards, 7/7 check-design tests and all base contracts).
  `npm run build` → PASS (`tsc --noEmit` plus Vite production build).
- Residual limits: the test needs local PostgreSQL/Redis/Go/Chromium and is a
  local gate, not a protected CI job. Authenticated deployed-host UAT of the
  web editor remains open. No API, schema, accounting, deployment or ADR
  contract changed; no release note is required for unchanged user behavior.
