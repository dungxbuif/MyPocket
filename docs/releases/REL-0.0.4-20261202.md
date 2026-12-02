---
artifact_type: release_note
version: 0.0.4
date: 2026-12-02
status: draft
source_tag: prod-0.0.4
source_commit: pending
---

# MyPocket 0.0.4 — parity server work and MCP agent contract

## Scope

See the `prod-0.0.4` entry in [CHANGELOG](CHANGELOG.md). One additive migration
(000059). MCP clients that call balance adjustment, edit or delete must send an
`idempotency_key` and `expected_version`.

## Verification before tagging

- `go vet ./...` clean; full backend suite on a disposable migrated PostgreSQL
  and Redis: 1187 passed, 0 failed, 17 skipped (they need a live provider,
  an external service or private data).
- Linux/amd64 API image built from the merged tree; local smoke reached clean
  schema 59, then API health, OpenAPI and one worker pass succeeded. The web
  image and its nginx proxy smoke were not run (the web service is dormant and
  not part of this release).
- Promotion contract fixture and rollout preflight scripts pass with schema 59.
- Not verified locally: migration against production-sized data, the amd64 CI
  build, a physical device.

## Production acceptance

Pending. Filled in after the protected app and ops pipelines finish.

## Rollback

Use the `homelab-ops` rollback policy and the previous immutable production
spec. Do not deploy with SSH/Portainer and do not create a manual receipt tag.
Migration 000059 is additive; restoring the schema is a separate recovery
decision.
