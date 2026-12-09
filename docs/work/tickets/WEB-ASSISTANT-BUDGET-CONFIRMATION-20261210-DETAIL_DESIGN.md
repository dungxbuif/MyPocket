---
artifact_type: detail_design
id: WEB-ASSISTANT-BUDGET-CONFIRMATION-20261210
status: in_review
owner: shared
updated: 2026-12-10
source: WEB-MOBILE-PARITY-20261208
---

# Confirm budget proposals in the web Assistant

## Problem and current evidence

Native Assistant normalizes `budget_creation_proposal` and
`budget_update_proposal` to `budget_confirmation` and shows a review card with
name, limit, dates, optional wallet/category scope and a separate create/update
confirmation. The Go backend already persists and confirms these actions.
`FinanceAssistantPart` on web has no budget confirmation branch, so the same
part falls through to “Dữ liệu ... chưa hỗ trợ hiển thị.” This is a functional
gap in the current source, even though the 2026-12-08 parity matrix marks the
Assistant route present. Native authority:
`mobile-ios/MyPocketIOS/Features/Assistant/AssistantViews.swift`; backend part
mapping: `backend/internal/usecase/ai_advisor_parts.go` and its budget test.

## Intended behavior and decision

Render only a well-formed server budget proposal envelope. Show name, amount
(respecting the shell's privacy mask), date range and whether a wallet/category
is scoped. Distinguish create and update labels. Keep the card inert until the
owner presses its confirmation button. Use the existing
`POST /api/v1/ai/advisor/actions/{id}/confirm` with the persisted
`conversation_id` and `generation`. Capture the exact owner/access/refresh token
lineage at click time as the jar-assignment card does; block a second click and
ignore a response after owner switch or same-owner re-login. A first successful
backend dispatch returns the saved budget resource (201 create or 200 update),
while a repeat confirm returns `status:applied` with the stored receipt. Thus
success requires either a budget resource that matches the proposed
name/limit/date/scope (and owner) or explicit `status:applied`; HTTP 200 alone
is not proof, and `status:rejected` can never paint success. A rejected or
unavailable persisted card is read-only. On ambiguous network error, keep the
proposal visible with guidance to reload history before trying again.

The browser does not construct a budget write or call the budget CRUD service
from this card. The backend owns authorization, validation and idempotency of
the persisted proposal. No API/schema/config/deployment contract changes.
This slice does not claim the sibling jar, transaction, transfer or category
confirmation cards; those remain separately tracked. It does not change
Assistant generation or model prompts.

## UI mapping and code ownership

| Region/action/state | Existing web base | Native analogue |
| --- | --- | --- |
| Proposal container and title | `SurfaceCard`, `Heading`, `Text` | `MPAssistantProposalHeader` inside native assistant card |
| Limit, dates and scope | `Text` with semantic size/tone, `money()` privacy formatter | `MPAssistantDetailRow` |
| Pending confirm | `BaseButton` loading/disabled | native `MPButton` confirmation |
| Applied, rejected, unavailable, error | `StatusMessage` | `MPStatusMessage` |

`FinanceAssistantPart.tsx` owns part normalization, presentation and action
state; `FinanceAssistantPanel.tsx` already passes owner and mask context. No new
base, token, visual-reference bundle or styling override is needed. Reuse
`captureSessionIdentity`, `sessionIdentityCurrent`, `jarActionID`,
`jarActionContext`, `confirmAdvisorAction` and the existing card conventions.
The screen spec is `docs/design/pages/finance-assistant/README.md`.

## Verification and risks

- A focused real Chromium test must go RED on the unsupported card, then prove
  create and update copies, masked amount, no request before click, one exact
  confirm request for repeated clicks, success for a matching saved budget or
  `status:applied` replay, HTTP 200 rejected shown as rejection, malformed/missing binding disabled,
  persisted applied/rejected states, and owner-switch plus same-owner re-login
  fencing. Use a synthetic owner-scoped HTTP fixture; do not claim deployed UAT.
- Run `npm run check:design`, `npm run test:design`, `npm run build`, the focused
  browser gate and `git diff --check`; run adjacent jar-card test if this shared
  molecule changes its helpers. Stop under AGENTS.md Rule 10 if the same gate
  fails after three fixes or five cycles.
- Risk: accidentally treating a 200 rejected response as applied or sending
  under a newer login. Keep all request and post-await state bound to the
  captured session lineage. Unknown status is read-only/recovery, never success.

## Reconciliation

Update this design, Finance Assistant screen spec, parity matrix row 17,
validation matrix, backlog, context, changelog, human web guide and its
Markdown AI-readable contract. No backend API/OpenAPI, database, migration,
ops or ADR update is needed because this composes an existing endpoint and
existing base components. Deployed-host authenticated UAT remains open.

## Local implementation and evidence

`FinanceAssistantPart` now normalizes create/update budget proposal types and
renders a review card through the named bases above. It validates the proposal
shape, binds the confirm to the exact owner/session, accepts a field-matched
saved budget resource on the first backend dispatch or an `applied` replay, and
keeps `rejected`/unknown states from painting success. A browser fixture first
went RED 10/10 on the unsupported-card fallback. A follow-up RED showed the
first-dispatch resource was wrongly rejected by a status-only implementation;
that contract mismatch is now covered explicitly.

`cd app && npm run test:ai-advisor-budget-confirmation` passes 12/12 in real
Chromium with synthetic HTTP, including a foreign-owner resource negative.
`npm run test:ai-advisor-jar-assignment` passes 9/9; `npm run check:design`,
`npm run test:design` (7/7), `npm run build` and `git diff --check` pass. This
does not prove provider-backed generation or authenticated deployed-host UAT.
