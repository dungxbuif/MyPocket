---
artifact_type: ticket_detail_design
id: WEB-TRANSACTION-JAR-REAL-API-20261208
status: ready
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
