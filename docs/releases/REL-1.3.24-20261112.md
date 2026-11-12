---
artifact_type: release_note
version: 1.3.24
date: 2026-11-12
status: verified
source_tag: prod-1.3.24
source_commit: 0a670004b1ee7685a0ecec142f904a25c1448dee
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

## Verification

- Local clean PostgreSQL migration reached version 55 with `dirty=false`; the
  complete Go suite, `go vet`, rollout preflight, and promotion contract passed.
- App pipeline `#920` passed both release test jobs, built immutable multi-arch
  API and assistant images, and promoted the generated receipt.
- Receipt `mypocket-prod-1.3.24` points to ops commit `f9952274` and source
  commit `0a670004`; the manifest requires migration version 55.
- Homelab-ops pipeline `#922` passed validation, protected VM100 backup,
  migration/deploy, and production verification jobs.
- Production health returned HTTP 200 with `{"data":{"status":"ok"},"meta":null}`;
  the OpenAPI page returned HTTP 200.

## Rollback

Use the homelab-ops rollback policy and the previous immutable
`prod-1.3.23` receipt. Do not deploy manually or create a second delivery tag.
