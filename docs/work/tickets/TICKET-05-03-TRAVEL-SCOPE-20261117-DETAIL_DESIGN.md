---
artifact_type: detail_design
id: TICKET-05-03-TRAVEL-SCOPE-20261117
status: implemented_local_in_review
owner: shared
updated: 2026-11-17
trace:
  ticket: TICKET-05-03-su-kien-travel-mode.md
  business_rules: ../../requirements/BUSINESS_RULES.md
  validation_matrix: ../VALIDATION_MATRIX.md
---

# Travel mode — multi-event and wallet scope

## Scope

Match the supplied travel screens: travel mode is represented by active event
selections, multiple events may be active, and each event applies either to all
wallets or one selected owner wallet. Event rows are grouped by active/ended
state; creating/editing an event keeps the wallet scope visible.

## Auto-link contract

- A new ordinary transaction with no explicit travel event auto-links only when
  exactly one active event applies to its wallet. Zero or multiple eligible
  events leave the transaction unlinked so the owner can choose explicitly.
- An explicit event must belong to the owner and apply to the transaction wallet;
  foreign or mismatched events are rejected before ledger write.
- Recurring, transfer, adjustment and credit flows remain excluded.
- Deactivating/changing an event never rewrites existing transaction links.

## Data/API changes

- Add nullable `wallet_id` to `travel_events` with a wallet FK/index; repository
  writes validate that the selected wallet belongs to the same owner.
- Replace the one-active partial unique index with normal active rows; preserve
  existing data as all-wallet events (`wallet_id = NULL`).
- Extend REST create/update payloads with optional `wallet_id` and expose the
  field in native models. Activate/deactivate remains an idempotent state flip.
- Add a repository query for all eligible active events and use it in create
  validation/auto-linking.
- Explicit null clears an event wallet scope; an omitted PATCH field preserves
  the current scope. Wallet deletion sets the event back to all-wallet so
  historical transaction links remain intact.

## Verification

1. Migration contract test checks the additive column/index, all-wallet null
   default semantics, `SET NULL` wallet deletion and guarded rollback.
2. Repository/controller tests cover multiple active events, wallet matching,
   explicit mismatch rejection, the transaction-level wallet-scope guard and
   exactly-one auto-link behavior.
3. Native model/policy tests cover active/ended grouping and wallet options.
4. Run backend targeted/full tests and native `MyPocketIOSTests`.

Implementation evidence: native transaction drafts remain local-first and do
not issue a blocking Travel lookup before enqueueing. They use the last
persisted owner-scoped cache fetched with `expectedOwnerID` when available and freeze the exactly-one/no-trip result
with `auto_link_travel=false`; outbox replay preserves that choice. The
repository serializes Travel mutations and auto-link resolution on the owner
row, then locks the selected travel event while creating/linking a transaction
so eligibility cannot change mid-write. Backend full suite
(`go test ./... -count=1`, all packages green; 920 package tests in the
current source tree) and native `MyPocketIOSTests` (485 tests) are green.
The disposable PostgreSQL verification also ran the full backend suite with
`TEST_DATABASE_URL`; migration `version: 56 dirty: false` was confirmed after
the run. Production release and physical-device UAT remain pending; this
local implementation status makes no production capability claim.

The native editor keeps its draft open on a failed save and clears the form
only after a successful response. Travel snapshot updates merge inside the
encrypted cache actor so a travel refresh cannot overwrite newer ledger data.

## Release contract reconciliation — 2026-11-17

The additive `000056_travel_wallet_scope` migration is now the current schema
boundary. The app CI promotion manifest, read-only rollout preflight, and their
contract tests must all require version `56`; historical `1.3.24` evidence
remains correctly pinned to obligations migration `000055`.
