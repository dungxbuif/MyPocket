---
artifact_type: release_note
version: 1.3.24
date: 2026-11-12
status: release_candidate
source_tag: prod-1.3.24
---

# MyPocket 1.3.24 — borrowing and lending obligations API

## Scope

This release adds the owner-scoped backend contract for borrowed and lent
principal, counterparties, due dates, optimistic updates, archive, and links
from ordinary transactions to principal repayments. REST/OpenAPI and MCP expose
the same five operations. Repayment totals are derived and transaction edits
cannot reverse direction or overpay an obligation after linking.

Migration `000055` is additive. Native UI, Assistant proposal flow, interest,
and report classification remain outside this backend slice.

## Verification plan

- Apply migrations from an empty PostgreSQL database and require version 55
  with `dirty=false`.
- Run the complete Go suite, `go vet`, migration preflight, and promotion
  contract tests.
- Let the protected app pipeline build immutable API/assistant digests and
  promote only the generated `mypocket-prod-1.3.24` receipt.
- Require the protected ops pipeline to create a readable backup, migrate,
  deploy, verify both services, and probe health/OpenAPI.

## Rollback

Use the homelab-ops rollback policy and the previous immutable
`prod-1.3.23` receipt. Do not deploy manually or create a second delivery tag.
