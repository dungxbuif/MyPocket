# Portfolio Correction Read Model Design

## Intent

Make committed immutable portfolio corrections visible in trade history and
all derived positions so the existing owner-confirmed gold correction appears
without another write.

## Goals and non-goals

- Project the latest replace/void revision in `ListTrades` and `Summary`.
- Preserve owner scoping, deterministic ordering, settlement hydration and
  weighted-average validation.
- Add real PostgreSQL regression proof and release through the frozen homelab
  pipeline.
- Do not rewrite source trades, add a migration, change the public API, alter
  correction/idempotency semantics, or issue another financial mutation.

## Approaches

1. **Selected: replay revisions at repository read boundaries.** Reuses the
   existing domain projector and matches correction preview semantics with the
   smallest blast radius.
2. Materialize corrected trades during commit. Rejected because it breaks the
   immutable audit model and creates dual truth.
3. Patch the iOS/client display. Rejected because MCP and every other consumer
   would remain wrong.

## Technical decision

Add one repository helper that accepts owner ID plus source trades, fetches
only revisions for those trade asset IDs, and returns
`entity.ApplyPortfolioTradeRevisions(trades, revisions)`. `ListTrades` calls it
before formatting quantity and loading settlements. `Summary` calls it before
grouping by asset and computing positions. Empty histories avoid an unnecessary
revision query. Domain validation errors propagate rather than silently falling
back to stale source rows.

## Verification and release

Repository integration tests create source trades and committed replace/void
revisions through `CorrectTrade`, then assert `ListTrades` and `Summary` expose
the effective ledger. Run focused, full, race and vet gates. Merge the reviewed
fix into current `main`, create exactly one owner source tag using the next
`prod-<semver>`, and let the app pipeline promote the immutable digest to
`homelab-ops/main`; only the ops pipeline deploys VM100. Verify health and
read-only MyPocket production values after rollout.

Approved by the owner's 2026-11-27 instruction “sửa luôn”.

