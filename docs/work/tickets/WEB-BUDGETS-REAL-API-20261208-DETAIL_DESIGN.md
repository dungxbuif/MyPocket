---
artifact_type: detail_design
id: WEB-BUDGETS-REAL-API-20261208
status: ready
owner: shared
updated: 2026-12-08
---

# Budgets web acceptance against a disposable real API

## Problem and scope

The [native-to-web parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md)
records a fixture budget create and 50% used display, but leaves edit,
reload, owner isolation and deployed-host acceptance open. The broader
[web-port plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md)
requires action-level proof, not route existence. This slice proves the
existing web `/budgets` and `/account/budgets` behavior against disposable
Go API/PostgreSQL/Redis. It does not use production credentials or claim
deployed-host UAT.

No product UI change is planned. Reuse the existing `BudgetsPanel` and its
`ScreenHeader`, `SurfaceCard`, `MetricBox`, `BudgetGauge`, `BaseButton`,
`BaseBottomSheet`, `BudgetEditorForm`, `AmountField`, `DateField` and
`CategoryTreeSelector` bases from the
[Budgets page contract](../../design/pages/budgets/README.md). If the test
finds a product defect, record a RED assertion and diagnosis before a
separate bounded fix; do not weaken the expected behavior.

## Acceptance and approach

Add one `app/scripts/budgets-real-api.test.mjs` and a package script following
the unique-database/local-Redis/real-Go-API/real-Vite/Chromium harness used by
`notifications-real-api.test.mjs` and `wallet-lifecycle-real-api.test.mjs`.
All mutations must use supported APIs or the actual web form; SQL is read-only
proof. Seed two synthetic owners through the existing development auth path.

At 375 px and 1440 px, drive the real root router and prove: owner A can
create a budget through the form, see the server-persisted row after a full
reload/deep link, edit its name/limit or period through the form with one
update, then reload and see the edited values. Where the current API computes
spent from a transaction, seed that transaction only through the transaction
API and assert the visible spent figure against the API response. Owner B must
not list or edit A's budget; browser requests after owner switch must use B's
Bearer. Check no horizontal overflow and no console errors. The test must
clean up only its own database/Redis/processes and must not log credentials.

If a browser control or product contract differs from this description,
inspect the native source, API and page spec, then record the exact mismatch
in the ticket and stop before changing product behavior. User-approved
web-port scope authorizes this test slice; API/schema/security/runtime changes
need their own design review.

## Verification and reconciliation

Run the focused real-API test, design check, design tests, typecheck and web
build. Add the test to a suitable protected web browser gate only if its
runtime is bounded and deterministic; otherwise record why it remains a local
acceptance gate. Update the parity matrix row 2, validation matrix, Budgets
page proof, changelog, context and backlog with actual results and remaining
deployed-host UAT. Docs review: no public API, schema, architecture or ADR
change is intended. Any discovered change needs a separate decision.
