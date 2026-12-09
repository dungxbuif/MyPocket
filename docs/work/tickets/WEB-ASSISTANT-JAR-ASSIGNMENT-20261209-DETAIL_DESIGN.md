---
artifact_type: detail_design
id: WEB-ASSISTANT-JAR-ASSIGNMENT-20261209
status: in_review
owner: shared
updated: 2026-12-09
---

# Web Assistant jar assignment parity

## Intent and authority

Continue the approved [web parity plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md), Task 6. The [jar-assignment design](JARS-AS-WALLET-CARDS-20261103-DETAIL_DESIGN.md) and native `AssistantJarAssignmentCard.swift` define the behavior; the existing backend advisor action endpoints own the financial mutation. This web slice adds the missing `jar_assignment_confirmation` card to the root React app. It changes no API, schema, authentication rule, or deployment configuration.

## Observed gap and hypothesis

At source commit `9e8a7400`, `FinanceAssistantPart.tsx` falls through to the unsupported-card message for `jar_assignment_confirmation`, and `services/aiAdvisor.ts` has no confirm/replace action client. The iOS card renders proposed rows, permits removing/changing a proposed jar, and requires explicit apply. The hypothesis is that adding the same typed action flow and card composition will close this browser behavior gap without a server change. Verify against persisted advisor messages and the backend's action response shapes before coding.

## Behavior and boundaries

- Render proposed expense rows with note, amount, date/category, suggested jar and evidence/reason using shared design bases. Mask amounts when privacy mode is active; keep keyboard/touch controls reachable at 375 px and desktop.
- A card is inert until the owner explicitly applies it. If the owner edits jar choices or removes rows, call the existing replace endpoint with the original conversation, generation and revision, then confirm only the returned action ID. Never perform a direct transaction mutation in the browser.
- Keep a stable in-flight state and prevent duplicate clicks. After success or reload, show server-persisted per-row results and disable further edits. On validation/version/owner errors, show the error while retaining the editable proposal; never claim success on a failed action.
- Bind action calls and late responses to the current owner/session/conversation. An owner switch must not expose the previous owner's proposal or send an action with the new owner's credential against the old action ID.

## Verification

1. RED browser/contract case: persisted `jar_assignment_confirmation` currently renders the unsupported fallback. Then prove real card display, masking, edit/replace/confirm ordering, duplicate-click guard, success/results, failure and owner handoff.
2. Run focused advisor tests, `npm run check:design`, `npm run test:design`, `npm run build`, and a rendered browser check at 375 px and 1440 px using disposable seeded data. Compare against native card regions/actions and reconcile this ticket, Assistant page spec, parity matrix, validation matrix, context, backlog and changelog as applicable.

## Implemented behavior

`FinanceAssistantPart` now routes `jar_assignment_confirmation` to a typed card
instead of the unsupported fallback. The card reuses `SurfaceCard`, `Heading`,
`Text`, `StatusBadge`, `StatusMessage`, `FormField`/`BaseSelect` and
`BaseButton`; it renders proposed and rejected rows, masks amounts, loads the
proposal month's jars, supports per-row jar choice or removal, and requires an
explicit Apply. Edits call
`PATCH /api/v1/ai/advisor/actions/{id}/replace`, then confirm only the returned
action id through `POST /api/v1/ai/advisor/actions/{id}/confirm`; no transaction
mutation exists in the browser. Confirm/replay results accept both direct
`results` and stored `receipt.assignment_results`, and the card renders the
native per-row copy (Đã gán / Không đổi / Xung đột – đã đổi ở nơi khác / Bỏ
qua) with the `Đã gán X/Y khoản` summary. An in-flight ref blocks duplicate
clicks, failures retain the editable proposal, and `StatusMessage` gained the
shared `success` tone used by the result summary; every other visual still
comes from an existing base. A confirm 200 is only treated as success when its
`status` is `applied`; the backend's 200 `status:"rejected"` response is
terminal, shows rejection/reload guidance and never paints the applied summary.

The apply flow is bound to one captured session snapshot (owner id plus access
and refresh token lineage), not just the owner id. Both request tokens are
passed explicitly from that snapshot, and the guard runs before replace, after
the replace await and before confirm, and after the confirm await. A cross-owner
handoff therefore cannot pair the old action id with the new owner's token, and
a same-owner re-login/token rotation starts a new lineage that cannot finish the
old in-flight action. The capture also means an automatic token refresh during
the action stops the flow rather than continuing under a rotated session.

## Ambiguity and remaining limitation

Replace is not idempotent: it creates a new action id and revision and
supersedes the old card. If the replace request succeeds but its response is
lost, retrying the same replace with the original revision is not a safe
recovery, so that failure copy points the owner at reloading conversation
history instead of implying a blind retry. Confirm is replayable only when the
server already persisted `applied`: a retry then returns the stored receipt. A
confirm 200 with `status:"rejected"` is terminal, not success: the card shows
rejection/reload guidance, hides Apply and sends no further request. If
the server is interrupted while the proposal is `applying`, confirm returns a
conflict until that state resolves, and the card cannot recover the new action
id on its own. The card never auto-retries and never claims success after a
failed or ambiguous response; the owner must reload history to reconcile. These
limitations are backend/API properties and were not changed in this slice.

## Evidence

`cd app && npm run test:ai-advisor-jar-assignment` passes 9/9 on the real root
router with only `window.fetch` stubbed. RED first: the persisted card timed out
because the unsupported fallback rendered. GREEN now proves at 375 px/1440 px
that the pending card is inert, displays note/amount/date/category/reason and
the rejected row, masks amounts when the shared privacy control is active,
sends exactly one replace with `{conversation_id, generation, revision,
patch.assignments}` followed by one confirm of the returned action id, blocks
duplicate clicks, shows per-row results from a replayed receipt, keeps the
editable proposal after a confirm failure, and discards a late response after an
owner switch with no new-owner action request. Additional regressions hold the
replace response, switch to owner B, release it, and assert zero confirm
requests plus no owner-A card/amount painted; hold replace across a same-owner
re-login and assert the old action cannot continue; fail replace to assert the
copy routes to history reload rather than a blind retry; and make the first
confirm fail then return a 200 `status:"rejected"` retry, asserting no
`Đã gán 0/0 khoản`/success, terminal rejection guidance, and only the original
and retry POSTs. Removing the post-replace/pre-confirm guards and reading the
token dynamically turns the two owner-boundary tests RED (`['PATCH','POST']`),
and accepting every 200 as success turns the rejected-retry test RED; so neither
regression is vacuous. `npm run test:ai-advisor`, `npm run check:design`,
`npm run test:design`, `npm run typecheck` and `npm run build` pass.
Authenticated deployed-host UAT remains open.

## Trace

[Backlog](../BACKLOG.md) · [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) · [Assistant page spec](../../design/pages/finance-assistant/README.md) · [validation matrix](../VALIDATION_MATRIX.md) · [context](../../CONTEXT.md) · [changelog](../../releases/CHANGELOG.md) · [real-API acceptance](WEB-ASSISTANT-JAR-REAL-API-20261209-DETAIL_DESIGN.md)
