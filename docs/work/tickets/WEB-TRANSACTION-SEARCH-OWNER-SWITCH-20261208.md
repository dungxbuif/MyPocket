---
artifact_type: ticket
id: WEB-TRANSACTION-SEARCH-OWNER-SWITCH-20261208
status: in_review
owner: shared
updated: 2026-12-08
---

# Transaction search owner handoff acceptance

## Context and approval

The owner approved the full root-web parity plan. This slice closes the explicit owner-switch browser-proof gap in the [shell matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md), under the [full parity design](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md) and [Transactions spec](../../design/pages/transactions/README.md). Hydration read context, backlog, standards, design gateway and existing search/navigation test. Pure search and URL navigation are already tested; a real mounted panel across owner handoff is not.

## Design

Add a focused Chromium test of the actual authenticated root `/transactions?search=1` surface at 375 px. Use distinct synthetic A/B sessions and owner-scoped fixture responses. Prove A keyword hit, type/category filtering and wallet scope, then switch to B while A's transaction read is held and verify the first B frame and late A response cannot show A's row, note, wallet, category, count, or search query. B's own search remains usable; logout clears results. A deep-link refresh retains the open search mode without retaining prior-owner criteria. Assert browser requests use the intended owner token and no horizontal overflow. Keep fixtures isolated, do not write production data.

Prefer a browser test that exercises the real shell owner key. If the test reveals a product bug, diagnose it and update this design before a minimal fix; do not weaken the assertion to a source regex. Reuse existing `ScreenHeader`, `BaseTextInput`, `BaseSelect`, `StatusMessage` and `TransactionItem` compositions; no UI base change planned. Touch a new test script, package test entry, and relevant Transactions spec/matrix/validation/context/backlog/changelog docs; product code only on a demonstrated failure. API/schema/security/runtime contracts are unchanged. The alternative of extending pure helper tests is rejected because they cannot prove mounted first-frame privacy.

## Acceptance

- Run the focused Chromium test, current transaction-search/navigation tests, `check:design`, `test:design`, typecheck and build for any product change; record commands and results.
- Reconcile matrix and docs only to the level proven. Deployed-host UAT remains separate. Respect the repo's 3-same-failure/5-total-cycle stop rule.

## Evidence

- Added `app/scripts/transactions-search-owner-switch-ui.test.mjs` and the
  `test:transactions-search-owner-switch` package entry, and listed the suite
  in the protected `test:web:browser` Chrome job. The test mounts the real
  root router/`FinancePrototypePage` at 375 px and stubs only `window.fetch`;
  no product code changed.
- Owner A boots from a synthetic stored session and the `/transactions?search=1`
  deep link. The suite proves an accent-blind keyword hit (`ca phe` finds both
  Vietnamese `Cà phê` rows), type filtering, category filtering, the shared
  wallet-scope sheet, URL serialization (`wallet_id` plus `search=1`), and the
  unfiltered period cashflow. All phases fit 375 px with no horizontal
  overflow or browser errors.
- With A's `GET /api/v1/transactions` held, the real account panel logs out and
  the browser returns to `/transactions?search=1` while logged out. The real
  email/password form then signs in owner B. The first captured B search frame
  is the honest loading frame: it contains no owner-A row, note, wallet,
  category, amount, result count or query, and keyword/type/category controls
  are empty even though `search=1` stays in the URL.
- B's own held read is released to prove its ledger and search work. A's late
  transaction response is then released; B's row, query, filters and result
  count survive, and no owner-A value or filter returns. Every request after
  the switch boundary uses `Bearer token-owner-b`; no A token is reused.
- A full page reload at `/transactions?search=1` keeps B and reopens search
  with empty criteria, B search remains usable, and B logout removes the
  session, query and results. Returning to the logged-out deep link shows only
  the auth gate with no search controls or prior-owner data.
- `cd app && npm run test:transactions-search-owner-switch` → parent 1/1 with
  three subtests, 4/4 tests PASS twice in a row.
  `node --test scripts/transaction-search.test.mjs
  scripts/transactions-search-navigation.test.mjs` → 10/10 PASS.
  `npm run check:design` and `npm run test:design` PASS. No product change was
  needed, so no typecheck/build was required by this slice.
- Remaining limit: authenticated deployed-host UAT is still open. The focused
  suite uses isolated synthetic fixtures and never writes production data.
