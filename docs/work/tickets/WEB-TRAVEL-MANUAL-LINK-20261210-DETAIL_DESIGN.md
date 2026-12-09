---
artifact_type: detail_design
id: WEB-TRAVEL-MANUAL-LINK-20261210
status: locally_implemented
owner: shared
updated: 2026-12-10
source: WEB-MOBILE-PARITY-20261208
---

# Link an existing transaction to a trip on web

## Source and decision

Native transaction detail lets an owner link or unlink an existing ordinary
income/expense to a wallet-applicable trip, including ended or completed trips.
The Go backend already supports this operation. The web editor only selects a
trip for a new transaction. This is the next slice of the owner's continuing
mobile parity request; no extra approval is needed. Use an online-only web
action with Mutation-Contract 2, so the write has a version check and durable
idempotency key. Offline Travel writes remain a separate outbox slice.

## Intended behavior and contract

- In the existing transaction edit sheet, show a separate **Chuyến đi** section
  only for a fresh server-backed ordinary income/expense row with a positive
  version and current owner. A provisional queued create, projected create,
  pending edit/delete, cached snapshot, credit wallet, transfer or adjustment
  cannot perform this action. The parent list, not the sheet, decides this
  eligibility. The existing ordinary save body must not acquire
  `travel_event_id`.
- Offer **Không gắn chuyến** plus owner-bound trips whose wallet scope is null
  or matches the row wallet. Ended and completed trips stay selectable, as on
  native and in the backend. Show the current link and permit explicit unlink.
  Trip list read and action completion are fenced by owner/session.
- The Travel action is independent of ordinary Save. If ordinary fields are
  dirty, block Travel apply with a clear instruction to save/reopen first;
  after Travel success, refresh the transaction ledger and close/reopen the
  editor so its `expected_version` cannot be stale. Do not optimistically
  claim success. A network failure retains the frozen request key/body for
  retry; changed choice requires resolving the prior attempt first.
- Send `PATCH /api/v1/transactions/{id}/travel` with headers
  `Mutation-Contract: 2`, one ASCII `Idempotency-Key`, and body
  `{event_id: string|null, expected_version: positive integer}`. The same
  attempt reuses exact key/body. Validate `data.travel_event_id`, owner/id,
  `meta.mutation.operation/status/key/resources` and incremented version;
  then reload ledger. `409 VERSION_CONFLICT` requires reload; do not retry with
  a new key silently. Link/unlink changes only association/version, never
  amount, balance, reports, category, note or jar.
- Trip deletion bumps linked row versions. Existing queued transaction edits
  can conflict; warn if a trip with linked rows is deleted while a dependent
  edit exists. This slice does not add a new outbox operation.

## Files, UI and proof

Reuse the current `QuickAddSheet`/`TransactionsPanel` bases and the native
Travel screen contract. Likely files: `app/src/services/travel.ts` or a focused
transaction travel service, `app/src/atomic/organisms/QuickAddSheet.tsx`,
`TransactionsPanel.tsx`, and focused real Chromium + request/receipt tests.
Update `docs/design/pages/travel/README.md` and the Transactions screen spec
before product code. No schema, migration or backend change is planned.

RED first on absent existing-row Travel control. GREEN must prove link/unlink,
wallet filtering, completed-trip choice, exact contract-2 request, receipt
validation/replay, no eligible action for provisional/stale/ineligible rows,
owner switch and lost-response retry. Run focused Go contract, TypeScript,
`check:design`, `test:design`, build and diff check. A disposable real
Go/PostgreSQL/Chromium acceptance and authenticated deployed-host UAT are
separate gates. Stop under `AGENTS.md` Rule 10 if the verification loop limit
is reached.

After implementation reconcile this ticket, the Travel and Transactions
screen specs, parity matrix, context, backlog, validation matrix, changelog
and the human/AI-readable web guide. The existing route is documented by the
API; public API reference needs an update only if the wire contract changes.

## Local implementation and remaining proof

The real root-page Chromium suite went RED on the missing control and now
passes 11/11 at 375 px. The pure service test proves eligibility, frozen body
and receipt checks. TypeScript, design checks and build pass. An independent
review changed the session fence to accept a legitimate access-token refresh
within the same `sessionInstanceID`; focused Chromium was rerun green. The
fixture proves a post-commit lost response and keyed replay, but a disposable
real Go/PostgreSQL/Chromium run and authenticated deployed-host UAT remain open.
Offline Travel linking is still not implemented.
The focused existing Go handler/versioned Travel suite passes locally:
`go test ./internal/controller/http -run
'TestContractTravelLinkBumpsTheVersionAndReplays|TestTravel' -count=1`.
