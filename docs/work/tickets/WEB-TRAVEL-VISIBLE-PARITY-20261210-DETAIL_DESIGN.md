---
artifact_type: detail_design
id: WEB-TRAVEL-VISIBLE-PARITY-20261210
status: locally_implemented
owner: shared
updated: 2026-12-10
source: WEB-MOBILE-PARITY-20261208
---

# Travel Mode web parity: scoped trips and trip ledger

## Problem and authority

The current native Travel screen lets an owner scope a trip to one wallet or
all wallets, choose an icon, keep several trips active, see active/ended/
completed groups and trip totals, open the trip's transaction ledger, then
complete and reopen a trip. The web `/account/travel` panel is a flat CRUD
list: its editor omits `wallet_id` and `icon_key`, it cannot show completion or
the ledger, and it is not keyed or fenced by owner. It also sends `null` when
clearing context/dates on PATCH even though the server treats null/omission as
“preserve”; an apparent successful clear restores the old value on reload.
Native authority: `SecondaryFeatureViews.swift` Travel section and
`FinanceModels.swift` Travel policy. Server authority:
`backend/internal/controller/http/travel_handler.go`,
`backend/internal/repository/travel.go` and travel HTTP tests. The
[source audit](WEB-MOBILE-PARITY-20261208-MATRIX.md) marks Travel partial.

This work item is authorized by the owner's continuing request to match the
latest mobile UI/functions. The native screen spec remains the styling
authority; the web route is being made current for functional parity.

## Intended end state and this implementation

The end state includes owner-safe scoped trips, lifecycle and ledger, manual
link/unlink of existing ordinary transactions, and offline Travel writes with
capability-gated replay. This implementation closes the first coherent Travel
screen flow: create/edit with wallet scope and icon, active/ended/completed
groups with totals, trip detail ledger, complete/reopen and owner isolation.
Manual transaction link is now implemented locally under
[its own design](WEB-TRAVEL-MANUAL-LINK-20261210-DETAIL_DESIGN.md). The offline
Travel outbox remains follow-up work; the page must not claim offline parity.

- `wallet_id:null` means all wallets. The editor lists only the current owner's
  wallets and sends explicit null when changing a scoped trip to all wallets.
  PATCH omits `wallet_id` when unchanged. `icon_key` uses the eight current
  native choices; unknown stored keys render the default icon without rewriting
  them until the owner edits.
- On PATCH, omit unchanged context/dates, send `""` to clear them, and send
  text/`YYYY-MM-DD` when changed. Create can send empty optional values as
  null. A draft remains visible on error; save disables a second click.
- Multiple active trips are truthful: the status says how many are active and
  auto-link is possible only when exactly one active, not-completed trip
  applies to the new transaction's wallet. Completion deactivates; reopening
  clears completion but stays inactive until explicitly activated. Historical
  links, ledger totals, wallet balance and report inclusion do not change.
- `GET /api/v1/travel/events/{id}/transactions` returns the server's event,
  income/expense totals and linked rows. The detail view shows account-local
  day groups, privacy-masked amounts, empty/error/loading states and
  complete/reopen. It uses server totals, not a client sum as authority.
- The panel takes `ownerID`, is keyed by owner from the root page, and fences
  list/wallet/ledger/mutation completions against owner switch and same-owner
  session replacement. A late A completion cannot issue a B-token read for an
  A trip or paint A data under B. API rows with a foreign `owner_id` fail
  closed. No token/owner data enters URL or service-worker CacheStorage.
- The web does not enqueue Travel mutations yet. A network failure leaves the
  draft/action recoverable with a truthful online requirement; it never says
  “chờ đồng bộ.” A create draft freezes a client UUID `id` across an ambiguous
  retry, using the existing server replay-by-ID contract, so a retry cannot
  silently create a second trip. No API/schema/migration/deployment change.

After any ambiguous create failure, the UUID remains frozen even if the draft
is edited. A changed replay may return 409 if the original body was committed;
the user can reload the list to inspect that trip. Minting a new UUID at this
point could silently duplicate it.

## UI map and reuse

| Native region/action/state | Web base or composition | Behavior |
| --- | --- | --- |
| Header and mode summary | `SurfaceCard`, `Text`, `StatusMessage`, `BaseButton` | multiple active count and honest online state |
| Three grouped trip lists | `SurfaceCard`, `Heading`, `BaseButton`, `StatusBadge`, `IconBadge`, `Divider` | each trip opens detail, edit/delete/toggle are separate buttons |
| Trip editor | `BaseBottomSheet`, `FormField`, `BaseTextInput`, `BaseSelect`, `BaseButton`, `StatusMessage` | name, context, icon, wallet scope, optional dates; validation and retained draft |
| Detail ledger | `PageBackHeader` or `BaseButton`, `SurfaceCard`, `Text`, `StatusMessage`, `TransactionItem` where applicable | totals, grouped read-only rows, complete/reopen, loading/empty/error |

No screen-local color, shape or control primitive is needed. Source screen
contract: `docs/design/pages/travel/README.md`. The web implementation can
choose layout-only class names; existing atoms own visual tokens.

## Files and verification

- Product: `app/src/services/travel.ts`,
  `app/src/atomic/organisms/TravelModePanel.tsx`, and the Travel composition in
  `app/src/atomic/pages/FinancePrototypePage.tsx`. Prefer extracting pure
  update-body/grouping helpers into the service or a focused helper rather than
  growing one untestable JSX line. No changes to Quick Add/offline sender in
  this phase.
- RED: a focused real-Chromium test on the real route with owner A/B fixture
  must fail on missing wallet scope, groups, trip ledger and complete/reopen.
  It must exercise clearing context/date via exact PATCH body and readback,
  multiple active events, completion→reopen (still inactive), masked totals,
  foreign owner and late-response isolation. A separate pure contract test
  should prove explicit-null wallet and empty-string clear payloads.
- GREEN: focused tests, adjacent Travel/transaction contracts, `npm run
  check:design`, `npm run test:design`, `npm run build`, `git diff --check`.
  Disposable real API/SQL and deployed-host UAT are separate acceptance gates;
  do not infer them from fixture HTTP. Stop under AGENTS.md Rule 10 on three
  failed fixes or five fix/test cycles.

The existing backend contract baseline passes locally:
`cd backend && go test ./internal/controller/http -run 'TestTravel' -count=1`
(2026-12-10, PASS). This is a handler test, not proof of the new web flow.

Local implementation proof (2026-12-10): real Chromium Travel suite 7/7 at
375 px, pure travel wire contract PASS, TypeScript, design checks and production
build PASS. The fixture exercises a pre-delivery network cut and edited retry
with the same ID; it does not simulate a real committed response loss. The
owner/session read fence and ledger owner check were added during independent
review. Real API UI and deployed-host UAT remain open.

## Disposable real-API browser acceptance plan — 2026-12-10

Use a unique PostgreSQL database, loopback Redis, real Go migrations/API,
Vite's root router and Chromium, following the existing disposable
`jars-real-api.test.mjs` harness. Do not stub browser HTTP or insert seed rows
through SQL. Create owner A/B using the development auth fixture, and seed
wallet/category/ordinary transaction data through supported APIs. Read-only
SQL may verify the final rows and cleanup must drop only the disposable DB.

At `/account/travel`, use the actual editor and actions to create a scoped
trip with an icon, edit its context and dates, clear them by sending `""`,
change wallet scope to all with explicit `wallet_id:null`, and read back each
field after reload. Assert one browser write per action and the real Go status.
Open its detail and compare server totals/linked ledger with API and read-only
SQL. Complete and reopen from the UI: completion deactivates, reopening leaves
the trip inactive and retains linked transactions/totals. Check active,
ended and completed grouping, 375/1440 px layout and no fatal console error.
A fresh owner-B document must paint no A data; B's real cross-owner event,
ledger and mutation calls return 404 and do not alter A's rows. Keep the
existing fixture 7/7 and design/build gates green. The real-browser run is a
local acceptance, not a deployed-host UAT or offline Travel proof.

Do not copy the fixture's `context:null` clear behavior: Go PATCH preserves
null/omitted context and dates and clears them only with `""`; wallet scope
uses explicit null to clear. A create's stable client UUID can replay only
with the same body; a changed body under that UUID returns 409. Manual link,
offline queue and a live deployed-host owner journey remain separate gates.

## Risks, alternatives and reconciliation

Rejected: using the current flat list as a “detail” substitute, assuming
`null` clears PATCH fields, and exposing a manual link control without the
native ordinary-row eligibility and versioned mutation contract. The latter
belongs to the next slice. A late owner-A response or B-token read is a privacy
risk; the test must cover that boundary. Deleting a trip can bump linked
transaction versions, so existing queued transaction edits need an explicit
policy before offline/manual link work.

After implementation reconcile the Travel screen spec, matrix row 8,
validation matrix, context, backlog, changelog, human web guide and Markdown
agent reference. API/OpenAPI, schema, ADR and ops docs need no change if this
phase only uses existing routes and bases. State local versus deployed proof
separately.
