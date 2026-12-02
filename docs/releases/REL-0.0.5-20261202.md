---
artifact_type: release_note
version: 0.0.5
date: 2026-12-02
status: tagged
source_tag: prod-0.0.5
---

# MyPocket 0.0.5 — wallet delete guard, trips, audit fixes

## Scope

See the `prod-0.0.5` entries in [CHANGELOG](CHANGELOG.md). Two additive migrations
(000060, 000061). Migration 000060 changes a foreign key: a wallet that still has
transactions can no longer be deleted (409 `WALLET_NOT_EMPTY`); before it, deleting
a wallet silently erased its transactions.

## Verification before tagging

- `go vet ./...` clean; full backend suite on a disposable migrated PostgreSQL and
  Redis, no failures.
- Linux/amd64 API image built from the merged tree; local smoke reached clean schema
  61, then API health, OpenAPI and one worker pass succeeded. The web image and its
  nginx proxy smoke were not run (the web service is dormant).
- 561 native unit tests pass on the iPhone 16 simulator.
- Rollout preflight and promotion contract scripts pass with schema 61.
- Not verified: migration against production-sized data, the amd64 CI build, any
  screen on a simulator or a physical device, offline trips in airplane mode.

## Production acceptance

Filled in after the pipeline: see the next commit.
