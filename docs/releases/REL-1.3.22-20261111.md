---
artifact_type: release_note
version: 1.3.22
date: 2026-11-11
status: pending_pipeline
source_tag: prod-1.3.22
---

# MyPocket 1.3.22 — event-driven Finance Assistant runtime

## Scope

This release makes the external Finance Assistant responsive under the durable
PostgreSQL queue and safer for longer conversations.

- App and Telegram jobs wake the worker with transactional PostgreSQL
  `LISTEN/NOTIFY`; a recovery scan handles reconnects and expired leases.
- LangGraph preserves the native tool-call/result envelope and suppresses
  repeated read calls in one turn.
- Older context is summarized under a configurable budget while the complete
  transcript and owner memory remain separate.
- Telegram shows a best-effort typing action while a turn is running.

## Verification

- Local Finance Assistant suite: 65 passed.
- Compile and diff checks: passed.
- PostgreSQL integration: runs in the GitLab service container as a release
  gate; local host execution was skipped because the disposable PostgreSQL
  container was not published to the host.
- Production deployment and health/E2E are recorded by the matching
  homelab-ops receipt pipeline.

## Rollback

Use the homelab-ops rollback policy to restore the previous immutable digest
(`prod-1.3.21` receipt). Do not deploy an image manually.
