---
artifact_type: detail_design
id: TICKET-06-04-NATIVE-UI-20261117
status: approved
owner: shared
trace:
  backend_ticket: TICKET-06-04-vay-cho-vay.md
  backend_detail_design: TICKET-06-04-DETAIL_DESIGN.md
  screen_contract: ../../design/pages/transactions/README.md
  validation_matrix: ../VALIDATION_MATRIX.md
---

# Native Sổ nợ — list, repayment link, and maintenance

## Scope

Add an account destination named `Sổ nợ` that loads active owner-scoped
obligations and shows principal, repaid amount, remaining amount, counterparty,
direction and due date. The user can choose an existing ordinary transaction
with the matching direction and link it as a principal repayment.

## Invariants

- The native client never creates a wallet transaction as a side effect of
  linking; it only calls the existing repayment-link endpoint.
- Borrowed obligations accept expense transactions; lent obligations accept
  income transactions. Transfers, adjustments, credit rows and already-invalid
  candidates are not offered.
- Server validation remains authoritative for owner isolation, duplicate links,
  overpayment and stale obligation state. A failed link leaves the screen open
  and reloads no optimistic balance.
- The active list endpoint is the source of truth. Archive and edit are covered
  by the approved maintenance slice in
  `TICKET-06-04-NATIVE-MAINTENANCE-20261117-DETAIL_DESIGN.md`. Interest remains
  a separate domain decision and is not invented by the native client.

## Verification seams

1. Decode obligation list and encode the five obligation routes used by the
   native surface in `FinanceAPI` (list, create, update, archive, repayment
   link).
2. Verify candidate filtering for direction and ordinary transaction shape.
   The obligation response also carries `repayment_transaction_ids`; the
   native selector must hide transactions already linked to any obligation so
   a server-rejected candidate is never presented as available.
3. Run focused and full `MyPocketIOSTests`; add model/policy tests for candidate
   selection and repayment route construction.
4. Update the transaction/account screen contract, backlog, validation matrix
   and release notes after implementation.

## Duplicate-link projection reconciliation — 2026-11-17

The obligation response now exposes `repayment_transaction_ids` as a
read-only projection. Native `ObligationRepaymentPolicy` excludes those IDs
before building the selector, while the server remains authoritative for
owner isolation and races. Existing payloads without the optional field remain
decodable. PostgreSQL obligation lifecycle tests verify the projection after
linking; the signed native suite passes 491/491.
