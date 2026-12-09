---
artifact_type: detail_design
id: WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210
status: implemented_local
owner: shared
updated: 2026-12-10
source: WEB-MOBILE-PARITY-20261208
---

# Confirm transaction, transfer and category proposals on web

## Problem and authority

Native `AssistantCardType` maps seven persisted proposal aliases to three
confirmation cards: transaction create/update/delete/recategorize, wallet
transfer, and category create/update. `AssistantActionProposal` shows the exact
proposed fields and asks for an explicit confirm through the existing action
endpoint. Web `FinanceAssistantPart` currently falls through to unsupported
copy for all seven aliases. This is a user-visible function gap in [parity row
17](WEB-MOBILE-PARITY-20261208-MATRIX.md), independent of the blocked
transaction-reminder sender. Native source:
`mobile-ios/MyPocketIOS/Features/Assistant/AssistantViews.swift` at
`AssistantCardType` and `AssistantActionProposal`; server source:
`backend/internal/controller/http/ai_advisor_handler.go:ConfirmAction`.
The existing [budget confirmation design](WEB-ASSISTANT-BUDGET-CONFIRMATION-20261210-DETAIL_DESIGN.md)
and [Assistant screen spec](../../design/pages/finance-assistant/README.md)
provide the web pattern.

## Intended behavior and technical decision

Normalize all seven aliases to their native confirmation kind. Render only a
well-formed persisted proposal with an allowlisted action and required fields.
Show action-specific title, subtitle and confirm copy, amount with the shared
privacy mask, relevant date/name/type, generic wallet/category references and
the destructive warning for delete. No write occurs before the owner clicks.
Use the persisted `action_id`, `conversation_id` and `generation` with the
existing `POST /api/v1/ai/advisor/actions/{id}/confirm`; never construct a
direct transaction/transfer/category write in the browser. Capture the exact
owner/access/refresh-token lineage at click, block repeat clicks and ignore
late results from another owner or same-owner re-login. A persisted applied,
rejected, unavailable or applying card is read-only.

The first server dispatch returns the canonical handler result, not an action
status. Confirm success only with action-specific evidence: a transaction
resource matching the proposed ID/fields for create/update/recategorize;
two transfer rows with the same transfer ID, source/destination wallets and
amount; or a category resource matching ID/name/kind for create/update.
Delete returns HTTP 204 with an empty body, so its client adapter must preserve
the actual status rather than treating any empty 2xx body as proof. A repeat
confirmation returns `status=applied` with a persisted receipt. A `rejected` or
unknown status is never success. Network ambiguity keeps the card visible and
directs the user to reload history; it does not issue a second kind of write.
The server already validates owner, resource snapshots, expected version and
idempotency, so no backend API/schema/config/migration change is planned.

## UI mapping and modules

| Native region/action/state | Existing web base | Implementation owner |
| --- | --- | --- |
| Proposal card, action title and subtitle | `SurfaceCard`, `Heading`, `Text` | `FinanceAssistantPart.tsx` |
| Proposed fields, masked amount | `Text`, existing `money()` | `FinanceAssistantPart.tsx` |
| Delete warning | `StatusMessage` danger | `FinanceAssistantPart.tsx` |
| Confirm, pending, applied/rejected/unavailable/error | `BaseButton`, `StatusMessage` | `FinanceAssistantPart.tsx` |

No new base or style token is needed. Screen `className` stays layout-only.
`FinanceAssistantPanel` already passes owner and mask. The service adapter in
`app/src/services/aiAdvisor.ts` may add a response variant that exposes the
HTTP status for delete while preserving bound auth refresh. Reuse
`jarActionID`, `jarActionContext`, `jarActionState`, `captureSessionIdentity`
and `sessionIdentityCurrent` where possible. Avoid altering the accepted jar
and budget card semantics.

## Verification and reconciliation

Write a real Chromium fixture that first goes RED on unsupported cards, then
proves all seven aliases, no auto-write, exact confirm body/Bearer, first
resource vs replay receipt, delete 204 status, rejected/unknown response,
missing binding read-only, privacy mask, double-click, owner switch and
same-owner re-login at 375 and 1440 px. Keep the focused suite below the Rule
10 five-cycle budget. Run adjacent budget and jar card suites, TypeScript,
`npm run check:design`, `npm run test:design`, `npm run build` and
`git diff --check`. A disposable real Go API/browser flow is a later
acceptance gate; configured-provider generation and deployed-host UAT remain
open. Reconcile this design, screen spec, parity matrix, validation matrix,
backlog, context, changelog and the human web guide (Markdown is also the
agent-readable surface). API/OpenAPI, ERD and ADR need no change because the
browser composes an existing persisted action endpoint and shared bases.

## Local implementation evidence — 2026-12-10

`FinanceAssistantPart` normalizes all seven aliases and renders the shared
review card. `confirmAdvisorActionObserved` retains the observed HTTP status
for delete while keeping the existing bound-session request path. The card
checks action-specific first-dispatch resources, applied replay, and session
lineage before painting success. Malformed or unbound proposals are read-only.
The new real-Chromium fixture went RED on all 13 cases before implementation,
then passed 17/17 at 375 and 1440 px after three focused fix/test cycles (the
second corrected test-harness errors; the third closed the independent review). Adjacent jar 9/9 and budget 12/12,
TypeScript, design checks and build passed. This is local fixture evidence;
configured-provider generation, disposable real-API acceptance and
authenticated deployed-host UAT remain open.

## Independent contract review correction — 2026-12-10

DeepSeek read-only review against the Go tool schemas found valid proposal
shapes missing from the fixture: `category_id` is optional for transaction
create/update; `occurred_at` is optional for transaction create/update and
transfer. The canonical handler defaults an omitted instant to
now. Category `kind=debt` is supported. The web card must leave these proposals
actionable, omit absent date rows, and skip date matching when no instant was
proposed. First-dispatch category proof must require owner evidence. Fixture
coverage should include minimal tool-valid proposals, debt categories, direct
write interception, realistic mutation metadata, and long unbroken text at
375 px. These corrections are implemented and RED/GREEN verified in cycle 3:
the minimal create, omitted-date update/transfer, debt category and 375 px
long-text cases fail before the fix and pass after it. The final 17/17 suite
also checks all seven aliases' confirm body/Bearer, no direct financial write,
owner proof, and failed dispatch followed by terminal rejected replay. This is
still synthetic HTTP evidence, with the acceptance limits above.
