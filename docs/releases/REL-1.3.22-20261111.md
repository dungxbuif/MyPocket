---
artifact_type: release_note
version: 1.3.22
date: 2026-11-11
status: verified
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
- App pipeline `#910`: test, image build, and homelab-ops promotion passed.
- Receipt: `mypocket-prod-1.3.22`.
- Homelab-ops pipeline `#912`: manifest validation, VM100 migration/deploy,
  service rollout, and production verification passed.
- Production health: `https://money.dungxbuif.com/api/v1/health` returned HTTP
  200 with `{"data":{"status":"ok"},"meta":null}` after rollout.

## Rollback

Use the homelab-ops rollback policy to restore the previous immutable digest
(`prod-1.3.21` receipt). Do not deploy an image manually.
