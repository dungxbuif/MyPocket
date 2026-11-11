# Assistant Runtime Reliability Implementation Plan

> Execute in this worktree using regression-first changes and the existing release contract.

**Goal:** Prompt Telegram/app dispatch, correct tool continuation and durable context compaction.
**Architecture:** Transactional PostgreSQL wake-ups plus recovery scan; paired LangChain tool messages; LangGraph summary state.
**Spec:** [approved scope and detail design](../../work/tickets/FINANCE-ASSISTANT-RUNTIME-20261111-DETAIL_DESIGN.md).

## Tasks

- [x] Reproduce lost tool-call ID and missing worker event dispatch with failing tests.
- [x] Add transactional notifications to Telegram and app enqueue; listener reconnect and backlog drain loop.
- [x] Reproduce tool-loop exhaustion and loss of older context across runtime restart.
- [x] Preserve tool-call envelope and persist rolling summary in scoped checkpoint.
- [x] Add token-budget admission, summary failure/isolation cases and repeated-tool protection.
- [ ] Separate background dreaming, avoid pre-leasing serial batches and verify session ordering.
- [x] Add best-effort Telegram typing with deterministic cancellation tests.
- [ ] Run full Python and PostgreSQL integration suite, review changed contracts and reconcile public/internal docs.
- [ ] Verify protected release configuration, release via source tag, observe app and ops receipt pipelines, check live latency and memory.

## Review focus

Lost notification/reconnect; enqueue rollback; competing sessions/leases; malformed or failed summary; tool-result pairing and repeated calls. Keep secrets and financial content out of telemetry.
