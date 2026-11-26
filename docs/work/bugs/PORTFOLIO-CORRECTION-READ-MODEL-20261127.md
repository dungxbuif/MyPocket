---
artifact_type: bug
id: PORTFOLIO-CORRECTION-READ-MODEL-20261127
status: verified
owner: shared
created: 2026-11-27
updated: 2026-11-27
severity: high
priority: owner-immediate
approval: owner-approved-2026-11-27
trace:
  backlog: ../BACKLOG.md
  design: ../../superpowers/specs/2026-11-27-portfolio-correction-read-model-design.md
  plan: ../../superpowers/plans/2026-11-27-portfolio-correction-read-model.md
  validation: ../VALIDATION_MATRIX.md
  api: ../../architecture/API.md
  database: ../../architecture/DATABASE.md
  release_notes: ../../releases/CHANGELOG.md
---

# Portfolio correction read model ignores committed revisions

## Problem and reproduction

Production accepted an owner-confirmed `portfolio.trade.correct` replacement
for asset `NHANTRON-BTMC`, returned revision
`bc8f727a-4c91-4581-94e5-1aae418e784c`, receipt
`55244eea-d279-4565-b970-79abd9d72949`, and advanced the asset version from 1
to 2. The receipt's effective result is quantity 5, unit price 17,110,000 VND,
fee 0 and cost basis 85,550,000 VND.

Fresh `portfolio.asset.list`, `portfolio.trade.list`, and `portfolio.summary`
reads return HTTP/business 200, but history and summary still expose the source
trade at unit price 0, fee 17,110,000 VND and cost basis 17,110,000 VND.

Expected: every owner-facing portfolio read projects the latest immutable
revision before returning history or computing positions. Actual: reads use
only `portfolio_trades`; only correction preview replays
`portfolio_trade_revisions`.

## Root cause and hypothesis

`CorrectTrade` correctly inserts `PortfolioTradeRevision` and increments the
asset version. `ListTrades` and `Summary` query source trades but never query or
apply revisions. Therefore the write model is correct while both read paths
are deterministically stale. The defect is not client cache or eventual
consistency.

## Scope and impact

- Affects every replace/void correction in trade history and portfolio summary.
- Does not lose source trades or committed revisions.
- Does not require a migration, direct data rewrite, new correction, or API
  contract change.
- Wallet settlement correction remains separately handled atomically by the
  existing commit path.

## Fix and regression proof

Load owner/asset-scoped revisions and call `ApplyPortfolioTradeRevisions`
before hydrating settlements in `ListTrades` and before grouping trades in
`Summary`. Project each asset independently because the domain projector also
validates one asset position; validating all owner trades as one position can
overflow even when every asset is valid. Add PostgreSQL repository regressions
proving a replacement changes both history and cost basis, a void removes the
trade from both projections, and two individually valid large positions remain
independent.

Verification: focused RED/GREEN repository tests, full backend `go test ./...`,
race suite, `go vet`, production pipeline health check, and authenticated
read-only production readback of the existing correction. No mutation is
permitted during acceptance.

## Documentation review

`docs/architecture/API.md`, `docs/architecture/DATABASE.md`,
`docs/guides/portfolio-ios.md`, and the native portfolio page already specify
revision replay, so their stable contract does not change. Record the defect,
proof and release in this bug, validation matrix, context, backlog and
changelog. No ADR is needed because module ownership and data model are
unchanged.

## Verification status

- RED: `TestPortfolioCorrectionProjectsIntoTradeHistoryAndSummary` returned the
  immutable source row (`unit_price=0`, `fee=17110000`) and later accepted a
  sell after an effective void.
- GREEN: the same PostgreSQL test now projects replacement/void in history,
  summary and future inventory validation.
- REVIEW RED: `TestPortfolioSummaryProjectsRevisionsPerAsset` returned
  `portfolio calculation overflow` when two valid 50-billion-unit assets were
  projected together.
- REVIEW GREEN: revisions are partitioned and validated per asset, then the
  effective rows are restored to deterministic global chronology; the focused
  PostgreSQL race test passes.
- `TEST_DATABASE_URL=<disposable migration-58 database> go test -race
  ./internal/infrastructure/repository -run 'TestPortfolio' -count=1`: PASS.
- `go test ./... -count=1`: PASS, 946 tests across 20 packages.
- `go test -race ./... -count=1`: PASS, 946 tests across 20 packages.
- `go vet ./...`: PASS.
- Linux/amd64 API/web image build, migration-58 runtime smoke and local
  promotion contract: PASS.
- Source commit `0d1af5de7e8a64fde401aaab2317a1b4f5cbcc7e` was released once as
  `prod-0.0.3`; app pipeline `#147` and ops pipeline `#148` passed. VM100 API
  and worker use digest
  `sha256:d70dd99e0cc5e61fc750e3d282d258e4b3a08b646cf06919a3ae5e4f9f978b07`
  at 1/1 with clean schema 58 and healthy public API/OpenAPI.
- Authenticated read-only production readback returned asset version 2, trade
  `f6be0cc2-70c1-424c-9d63-2ebabe029f9e`, quantity 5, unit price 17,110,000
  VND, fee 0 and summary cost basis 85,550,000 VND. No financial mutation was
  issued during acceptance.

