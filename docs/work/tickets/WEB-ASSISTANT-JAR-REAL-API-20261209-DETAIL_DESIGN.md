---
artifact_type: detail_design
id: WEB-ASSISTANT-JAR-REAL-API-20261209
status: verified
owner: shared
updated: 2026-12-09
---

# Real API acceptance for web Assistant jar assignment

## Intent and decision

Continue the owner-approved [web parity plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) and [jar card implementation](WEB-ASSISTANT-JAR-ASSIGNMENT-20261209-DETAIL_DESIGN.md). The existing 9/9 Chromium checks stub HTTP. This slice must prove that the rendered card works with the actual Go API, persisted advisor messages, PostgreSQL jar assignment and action receipt. It is a test and documentation change; any product defect found requires a focused RED case and a separate root-cause fix. No production financial data or credentials are used.

## Setup and contract

- Start a uniquely named disposable PostgreSQL database and loopback Redis, apply the current migrations, build/run the real Go API and serve the real root React router in Chromium. Create two synthetic owners via the existing development-only auth flow.
- Create owner A's wallet, active December jars and unassigned expense transactions through supported HTTP APIs. Use note hashtags matching a jar name. Create the advisor card through a synchronous authenticated `POST /api/v1/ai/advisor/messages` carrying `jar_context`. The API requires a configured provider to pass its availability gate, so point it at a loopback stub that returns 503; the real server's deterministic fallback then persists `jar_assignment_confirmation`. No fixture insert is needed.
- At 375 px, open `/assistant`, verify the persisted proposal, change a jar selection or remove one row, then click Apply. Assert one real `PATCH /actions/{id}/replace` followed by one real `POST /actions/{returned_id}/confirm`, both under owner A's Bearer. Read back the transaction `jar_id`/version and persisted action states/receipt via read-only SQL. Replay confirm and prove no second financial write.
- Open a fresh owner-B document and prove no A card, no A financial data, a real owner-scoped 404 for A's action, and no A row mutation. Check 1440 px layout, deep-link reload, horizontal overflow, fatal console errors and cleanup.

## Gates and reconciliation

Run the focused real-API browser test and surrounding advisor/design/build gates. Record exact commands/results in this ticket, the parity matrix, validation matrix, context, backlog and changelog if behavior changes. Public web guide and AI-readable reference need no change for a test-only slice because the documented user flow/API surface stays the same; revisit them if the test exposes a product change.

## Execution evidence

Focused acceptance added as `app/scripts/assistant-jar-real-api.test.mjs` and
`npm run test:assistant-jar-real-api`. It builds the real Go migration/API
binaries against a unique disposable PostgreSQL database, an isolated loopback
Redis, the real Vite root router and headless Chromium. Owner A is seeded
through supported APIs (wallet, categories, two active December jars, two
unassigned December expenses whose notes carry `#coffee-<suffix>`), then the
synchronous advisor message with `jar_context.month=2026-12` makes the real
server fallback persist the two-row card.

- `cd app && npm run test:assistant-jar-real-api` — PASS 1/1 twice (about
  4.5 s each). At 375 px the persisted card paints both notes/amounts/evidence,
  row 1 changes to jar 2, row 2 is removed, and Apply sends exactly one
  `PATCH /api/v1/ai/advisor/actions/<original>/replace` then one
  `POST /api/v1/ai/advisor/actions/<returned>/confirm` under owner A's Bearer.
  API and read-only SQL confirm row 1 moved to jar 2 at version 2, row 2 stayed
  unassigned at version 1, the original card is `superseded` and the replacement
  is `applied` with its per-row receipt. A confirm replay returns the stored
  receipt and changes no row/version/action state. Deep-link reloads at 375 px
  and 1440 px paint the applied card with the superseded original inert, no
  horizontal overflow and no fatal console/uncaught exception. A fresh
  owner-B document paints no A card/note/jar/amount/action/conversation value,
  reads A's conversation with a real owner-scoped 404, confirms A's action with
  a real 404, and SQL keeps every owner-A row and action state unchanged.
- `cd app && npm run test:ai-advisor-jar-assignment` — PASS 9/9 at 375 px and
  1440 px, confirming the stubbed contract remains green.
- `cd app && npm run check:design` — PASS (theme/base guardrail and 333 valid
  spec links).
- `cd app && npm run test:design` — PASS (7 UI contract tests plus all shared
  source contracts).
- `cd app && npm run build` — PASS (`check:design`, `tsc --noEmit`, Vite build).

No product source changed: this slice is a test, npm script and documentation
change only.

## Factual limitation

`AdvisorService.Submit` gates the whole run on `Enabled()`, which requires a
syntactically configured provider (`AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`).
With no provider configuration at all the route fails closed with 503 before
`answerWithJarFallback` can run, so that route cannot create a card from a
totally unconfigured process. The acceptance therefore points `AI_BASE_URL` at
a loopback HTTP stub that always answers 503. That is not an external AI
provider or credential: it only lets the availability gate pass so the REAL
deterministic fallback path (the same path used when a configured provider call
fails) persists the card. No fixture row is inserted into the disposable
database.

## Trace

[Backlog](../BACKLOG.md) · [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) · [validation matrix](../VALIDATION_MATRIX.md) · [Assistant page spec](../../design/pages/finance-assistant/README.md) · [implementation design](WEB-ASSISTANT-JAR-ASSIGNMENT-20261209-DETAIL_DESIGN.md)
