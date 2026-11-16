---
artifact_type: detail_design
id: PORTFOLIO-WALLET-SETTLEMENT-20261117
status: approved_for_local_implementation
owner: shared
trace:
  source_spec: ../../../Documents/ChatGPT/Homelab/docs/superpowers/plans/2026-11-16-mypocket-completion-spec.md
  api: ../../architecture/API.md
  database: ../../architecture/DATABASE.md
  validation: ../VALIDATION_MATRIX.md
---

# Portfolio trade settlement into a wallet

## Scope

Only a newly-created portfolio trade may opt into wallet settlement. Existing
trades remain portfolio-only and are never backfilled. A buy creates an
expense principal row; a sell creates an income principal row. A non-zero fee
creates a separate expense row. The three writes (trade, principal row and
fee row) are atomic and replayable with the existing idempotency key.

## Decisions

- The caller selects one owner-owned non-credit wallet. Both rows use the
  trade `occurred_at` timestamp and the selected wallet.
- Principal and fee each carry an independent category and
  `included_in_reports` flag. The principal category must match the trade
  direction; the fee category must be an expense category. A fee category is
  required only when `fee > 0`.
- Settlement is opt-in (`settlement` omitted means the current portfolio-only
  behavior). The API never invents a wallet or silently changes old trades.
- A link table records the generated transaction IDs. Ordinary transaction
  update/delete/bulk-delete paths reject linked rows except for harmless note,
  report-inclusion and category edits that preserve the link invariant.
- Portfolio correction preview computes the replacement cash rows and commit
  updates or removes the linked rows in the same database transaction. A
  correction cannot partially update the portfolio and wallet ledger.

## Contract

`POST /api/v1/portfolio/assets/{id}/trades` accepts an optional `settlement`:

```json
{
  "wallet_id": "...",
  "principal_category_id": "...",
  "principal_included_in_reports": false,
  "fee_category_id": "...",
  "fee_included_in_reports": false
}
```

The response keeps the existing trade envelope and adds a nullable
`settlement` view with generated transaction IDs. The operation is covered by
the same `Idempotency-Key` receipt as the trade.

## Verification

- Entity tests cover buy/sell signs, zero-fee omission, category direction,
  credit-wallet rejection and overflow/invalid amounts.
- PostgreSQL tests cover atomic rollback, owner isolation, replay after a lost
  response, two equal-value trades, and correction preview/commit.
- Native tests cover the opt-in editor state and request encoding; no legacy
  trade is changed.
- Reconcile API/OpenAPI/MCP docs, migration notes, backlog and validation
  matrix after the local gates pass. Production release remains separate.
