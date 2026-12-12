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
endpoint. Before the local implementation, web `FinanceAssistantPart` fell
through to unsupported copy for all seven aliases. This was a user-visible function gap in [parity row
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
shapes missing from the fixture: the proposal tool schema currently treats
`category_id` as optional for transaction create/update; `occurred_at` is optional for transaction create/update and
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

## Canonical transaction category correction — 2026-12-10

Real-handler inspection before the disposable acceptance found a cross-layer
contract defect: `validateTransactionInput` returns HTTP 400 when
`category_id` is absent, while `propose_create_transaction` and
`propose_update_transaction` advertise and accept its absence. The web card
therefore offers confirmation for a proposal that the canonical handler cannot
execute. Correct the tool definitions and validators to require a real
category UUID for both actions; keep `occurred_at` optional. Make the web card
read-only if that required category is absent and update its fixture. The
public guide must describe category as required. Existing persisted malformed
proposals may remain visible with an explanation, but must not promise a
working confirmation. Run Go tool tests and web focused/adjacent/design/build
gates after this change. This supersedes the earlier claim that an absent
category is a confirmable transaction proposal.

The replacement path calls `validateAdvisorActionPatch` for both
model-produced `revise_pending_proposal` and HTTP action replacement. Its
generic null allowance can remove the newly required transaction category.
Reject null, empty and non-UUID `category_id` patches for transaction
create/update/recategorize in that shared validator, while retaining valid category
changes. Verify the validator directly and preserve nullable categories for
other actions such as budgets.

Local correction evidence: Go tool schema and validator tests went RED for
missing `category_id`, then the full usecase package, vet, Go build and web
17/17 passed after the fix. The web missing-category card was independently
RED before its guard and GREEN after; adjacent Jar 9/9 and Budget 12/12,
TypeScript, design and build passed. The shared action-patch validator also
went RED on null/empty/non-UUID category patches for transaction
create/update/recategorize and GREEN after the targeted guard; repository
package tests passed. Budget's nullable category patch remained valid.
The whole-backend gate then exposed a stale quality-evaluation fixture that
called the create tool without a category; update it to read a category
snapshot and propose the required UUID, preserving its no-write assertion.

## Disposable real-API acceptance plan — 2026-12-10

The next gate will start a uniquely named PostgreSQL database, loopback Redis,
the real Go migration/API binaries, Vite with the root router, and headless
Chromium, following `app/scripts/assistant-jar-real-api.test.mjs`. It will
create owner A/B through development auth and create financial seed data only
through supported HTTP APIs. A loopback OpenAI-compatible provider fixture
will return deterministic tool calls through the real advisor message API;
there will be no direct SQL insertion of a proposal or browser HTTP stub.
The first checkpoint is a persisted `transaction_confirmation` part whose
view action is `create_transaction`, with the required category and no
instant; the same harness should
expand to the six sibling actions after its provider protocol is proven.

The provider fixture uses four sequential OpenAI-compatible responses:
`get_wallet_balances` and `get_category` to establish in-run snapshots,
`propose_create_transaction` using the newly created wallet/category UUIDs, then
non-empty final text. Each response has exactly one `choices` entry and
JSON-string `function.arguments`. Set `AI_BASE_URL` to loopback `/v1` with
grounding disabled. The browser checks the canonical persisted part type,
not the provider tool's internal view kind.

The browser must load the owner-bound persisted card from history, show its
proposed fields at 375 px without auto-write, send exactly one persisted
action confirm under owner A's Bearer, and paint success only after the real
first-dispatch resource. API and read-only SQL must agree on one ledger row,
its amount/owner, applied action and replay without a second write. A reload
must show the applied card at 375 and 1440 px. A fresh owner-B document must
not paint A's card or confirm A's action. Capture no credential in test output
or URLs; always clean up the disposable database and processes.

### First real-API checkpoint — passed locally, 2026-12-10

`cd app && node --test scripts/assistant-generic-real-api.test.mjs` passed
1/1 using a unique disposable PostgreSQL database, loopback Redis and model
fixture, real Go migrations/API, Vite root router and Chromium. The real
advisor loop read the new wallet and category, persisted a pending
`transaction_confirmation` with a required category and omitted instant,
and performed no financial write before the browser click. One click sent one
bound confirm; the first dispatch returned HTTP 201 and API/read-only SQL
agreed on exactly one owner-A expense row whose instant was defaulted by the
server. Confirm replay wrote no second row. Reloads at 375 and 1440 px showed
the applied read-only card without horizontal overflow. A fresh owner-B
document showed no A data, and cross-owner history/confirm requests returned
404. The test checked browser URLs, console, API logs and provider traffic for
synthetic credentials. Only `create_transaction` has this real-API/browser
checkpoint; the six sibling actions, configured FPT provider and authenticated
deployed-host UAT remain open.

### Six-action real-API continuation — design before implementation, 2026-12-10

Extend the disposable acceptance to the remaining persisted actions without
inserting proposals in SQL or stubbing browser HTTP. Each scenario must seed
owner data through the supported API, have the loopback provider call the
required read tool for a fresh snapshot, then call its `propose_*` tool and
return final text. Inspect the persisted pending part and verify one browser
confirm with the original action binding/Bearer. Assert both the observed
first response and API/read-only SQL state, replay with no second write,
applied reload, and owner-B 404/isolation. Keep the existing create proof
green. A shared harness may be extracted if that reduces duplication without
changing the router or product behavior.

| Action | Required read before proposal | First response | Persisted effect to prove |
| --- | --- | --- | --- |
| `update_transaction` | `get_transaction`, plus referenced wallet/category as needed | 200 transaction | Same row at version +1, proposed fields, no extra row |
| `delete_transaction` | `get_transaction` | 204 empty | Only selected ordinary row removed; replay remains applied |
| `recategorize_transaction` | `get_transaction`, `get_category` | 200 transaction | Same row at version +1, only category changed |
| `transfer_wallet` | `get_wallet_balances` for both wallets | 201 pair | Two opposite rows with one transfer ID, equal amount, excluded from reports |
| `create_category` | No read when no references are proposed | 201 category | One owner category at version 1; no financial row |
| `update_category` | `get_category`; referenced wallets if used | 200 category | Same category at version +1, exact intended scope/parent/icon |

DeepSeek's read-only cross-layer review found two possible destructive
omission contracts before this acceptance: `update_transaction` with omitted
`occurred_at`/`note` appears to set time to now and clear note, while its card
does not show those changes; `update_category` with omitted `wallet_ids`,
`parent_id` or `icon_key` appears to clear links/parent and reset icon. The
next tests must reproduce the actual effects before a product fix. Their
resolution is an API/proposal semantics decision and cannot be inferred from a
passing fixture. Propose-time validation of ordinary row kind, transfer
receipt shape and transient-confirm failure behavior are separate review
findings; do not claim them resolved by the happy-path acceptance.

### Six-action checkpoint and exposed bug — 2026-12-10

`cd app && node --test scripts/assistant-generic-siblings-real-api.test.mjs`
passed 1/1 after five test/fix cycles, all in the test harness. The provider
fixture made 20 sequential turns, including a same-run wallet and category
read required by `update_transaction`'s reference snapshots. The six
persisted cards each received one browser confirm: update 200, delete 204,
recategorize 200, transfer 201, category create 201, category update 200.
API/read-only SQL proved effects and no replay duplicates; 375/1440 px
reloads and fresh owner-B 404/isolation passed. The loopback provider is
scripted, so configured FPT provider and deployed-host UAT remain open.

The same run **reproduced** unreviewed changes on update proposals:
`update_transaction` moved an omitted instant to now and cleared an omitted
note; `update_category` cleared omitted wallet links/parent and reset its
icon. Details and resolution are tracked in
[WEB-ASSISTANT-OMITTED-FIELDS-20261210](../bugs/WEB-ASSISTANT-OMITTED-FIELDS-20261210.md).

### Omitted-field preservation fix and re-verification — 2026-12-12

Implemented the approved omitted-field contract across `propose_update_transaction`,
`propose_update_category`, `ConfirmAction`, `CategoryPostgresRepository.FindPersonal`,
and `FinanceAssistantPart.tsx`: omitted optional fields preserve current DB values,
while explicit clears (`note: ""`, `parent_id: ""`, `wallet_ids: []`) are persisted,
rendered on the review card before confirm, and verified on first dispatch while
keeping `expected_version` CAS protection intact.
- `cd backend && go test ./internal/usecase/... ./internal/controller/http/... -count=1`: PASS.
- `cd app && node --test scripts/ai-advisor-generic-confirmation-ui.test.mjs`: PASS 18/18.
- `cd app && node --test scripts/assistant-generic-siblings-real-api.test.mjs`: PASS 1/1 (SQL + API verify preserved `occurred_at`/`note` and `parent_id`/`wallet_ids`/`icon_key`).
- `cd app && node --test scripts/assistant-generic-real-api.test.mjs`: PASS 1/1.
Configured FPT provider and deployed-host UAT remain open.
