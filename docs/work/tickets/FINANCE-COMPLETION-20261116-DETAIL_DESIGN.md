---
artifact_type: detail_design
id: FINANCE-COMPLETION-20261116
status: approved
owner: shared
links:
  spec: /Users/dungxbuif/Documents/ChatGPT/Homelab/docs/superpowers/plans/2026-11-16-mypocket-completion-spec.md
  context: ../../CONTEXT.md
  backlog: ../BACKLOG.md
  validation: ../VALIDATION_MATRIX.md
---

# Finance completion — first implementation slice

## Scope

Restore the former Vay/Nợ entry in the native transaction card. The card keeps
the existing two ordinary transaction choices and adds a third `Vay/Nợ`
choice. Vay/Nợ creates an owner-scoped obligation through the existing API and
does not select a wallet or create a wallet transaction. The form collects
direction (`Tôi vay` / `Tôi cho vay`), principal amount, counterparty, due date,
and note.

This slice deliberately does not reinterpret old trades, add Apple Pay, or
change the existing ordinary expense/income write path.

## Existing contracts

- `POST /api/v1/obligations` accepts `direction`, `principal_amount`,
  `counterparty`, `due_on` (`YYYY-MM-DD`), and optional `note`.
- Existing transaction card uses the shared segmented control and ordinary
  wallet/category validation.
- Existing obligation backend already enforces owner isolation and validates
  repayment invariants.

## Design

`TransactionEditorView` owns a `mode` (`expense`, `income`, `debt`). Ordinary
modes render the current wallet/category/jar fields unchanged. `debt` renders
the obligation fields and calls `FinanceAPI.createObligation`. The save button
and draft-dismiss behavior remain shared. A debt save calls `onSaved` only
after the obligation request succeeds, so no false success is shown.

## Verification seams

1. Model seam: decode an obligation response and encode the request keys.
2. Policy seam: debt mode requires direction, positive amount, counterparty and
   a valid calendar date; ordinary modes retain their current requirements.
3. API seam: `FinanceAPI.createObligation` uses the authenticated obligation
   endpoint and the backend's snake_case request contract. The current backend
   does not support an idempotency key for this mutation, so the native client
   does not claim retry safety.
4. UI compile seam: the native test target builds with the third segmented
   choice and debt-only fields; the choice is available only for a new entry,
   never while editing a transaction or rejected outbox draft.

The obligation endpoint is not idempotency-key aware in the current backend,
so the native debt form does not advertise safe automatic retry. Bank
Shortcuts/App Intent work remains a separate feasibility ticket and is not
part of this implementation slice.

## Documentation reconciliation

After implementation update `docs/CONTEXT.md`, `docs/work/BACKLOG.md`,
`docs/work/VALIDATION_MATRIX.md`, and the public API/MCP reference only if the
shipped contract changes. Travel scope, investment-wallet settlement, and
Shortcuts remain follow-up slices until their platform/API seams are verified.
