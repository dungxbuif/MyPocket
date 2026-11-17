---
artifact_type: detail_design
id: TICKET-06-04-NATIVE-MAINTENANCE-20261117
status: implemented_local_in_review
owner: shared
updated: 2026-11-17
trace:
  backend_ticket: TICKET-06-04
  prior_native_ticket: TICKET-06-04-NATIVE-UI-20261117
---

# Native Sổ nợ — sửa và lưu trữ

## Scope

Extend the existing native `Sổ nợ` screen with the two server-backed
maintenance actions already present in the obligation API: edit the debt
fields with optimistic concurrency and archive an obligation without deleting
repayment history. Interest remains a separate domain decision; this slice
does not invent an interest transaction or alter report inclusion.

## Contract

- `PATCH /api/v1/obligations/{id}` sends the existing fields plus
  `expected_version` and returns the refreshed aggregate.
- `POST /api/v1/obligations/{id}/archive` sends `expected_version` and returns
  no content.
- A stale version or server validation error leaves the editor/list visible;
  the client reloads after a successful mutation.
- Owner scope and repayment invariants remain server-authoritative.

## Native states

- List state shows the existing active rows, with `Sửa` and `Lưu trữ` actions;
  archive always goes through the shared confirmation dialog.
- Edit state uses the shared `MPEditorScaffold`, `MPOptionSelector`, amount,
  text and `MPDateField` bases. A failed save keeps the draft open. Correctable
  validation/transport errors remain editable; a 409 version conflict disables
  `Lưu` and exposes a cancel-and-reload action so the stale version cannot be
  retried accidentally.
- Successful mutations close/reload the list; failed list refreshes remain
  visible through the shared status message when rows are already present.

## Verification seams

1. Model seam: update and archive payloads encode the backend snake_case keys.
2. UI policy seam: edit preserves the current direction/amount/counterparty/
   due-date validation; archive requires explicit confirmation.
3. Native compile/test seam: focused model tests and the full `MyPocketIOSTests`
   target pass.

## Explicit non-goals

- No interest split, automatic repayment creation, or report-category changes.
- No production migration or release claim; this is a client-only slice over
  already deployed API routes.

## Local implementation evidence — 2026-11-17

The native `Sổ nợ` list exposes edit and archive actions, preserves the draft
on failed saves, and handles stale-version conflicts without retrying the
stale payload. Backend obligation routes and repayment invariants are covered
by owner-scoped API/MCP tests. The signed iPhone 16 simulator run passed
491/491 native tests on 2026-11-17; an unsigned run is invalid for these
Keychain-backed tests because it yields `errSecMissingEntitlement` (`-34018`).
Physical-device UAT and production rollout remain separate gates.
