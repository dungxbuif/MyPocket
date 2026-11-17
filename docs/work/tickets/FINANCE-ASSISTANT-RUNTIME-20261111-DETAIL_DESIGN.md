---
artifact_type: detail_design
status: verified_local_release_blocked
owner: shared
---

# Finance Assistant event dispatch and context reliability

Owner approved LISTEN/NOTIFY and context improvements on 2026-11-11, including
adapting relevant OpenClaw/GoClaw mechanisms. This records that instruction;
implementation details below are engineering choices, not additional owner decisions.

## Evidence and scope

The worker sleeps 30 seconds after processing app, Telegram and dreaming work.
The model sees only the latest 30 messages, with no persisted summary. The tool
loop discards assistant tool-call IDs and reinjects results into the system
prompt rather than matching ToolMessages. Identical calls are deduplicated only
within a round. The three-round error therefore reports a per-turn loop guard,
not a conversation quota. Exact production repeated-call traces remain unknown.

Scope: Python assistant queues, worker scheduling, Telegram progress, model
envelope, context state, config, tests and docs. Existing owner/channel scopes,
read-only tool authorization and financial confirmation boundaries remain.

## Design

1. PostgreSQL transactional NOTIFY wakes a dedicated LISTEN connection. Register
   before initial draining, reconnect with bounded backoff, and periodically
   reconcile due/expired jobs. Notification payloads contain no owner data.
   Durable rows, leases and idempotency remain authoritative.
2. Keep interactive dispatch responsive while background dreaming runs. Drain
   ready work before waiting; avoid acquiring batches whose leases expire while
   preceding model calls run. Preserve session serialization.
3. Preserve native assistant tool calls and pair each result with its tool_call_id.
   Deduplicate repeated read calls across the turn, retain bounded results, and
   request a final answer without tools when the execution budget is exhausted.
4. Store a rolling summary in owner/channel/session-scoped LangGraph checkpoint
   state. Summarize older history under a configured context budget and retain
   recent turns. Preserve full audit transcripts in PostgreSQL. Summary is
   historical, untrusted context, never current ledger truth or new authority.
   Failed summarization must retain source history and expose a bounded failure;
   do not silently discard facts. Keep memory/dreaming separate from compaction.
5. Telegram typing is best effort after binding validation, repeated during
   processing and cancelled on all exits. It must never retry the business turn.
6. Record redacted timings for queue/turn/model/tool/delivery and compaction.
   Each timing event is stage/status/duration only; it must not contain an
   owner, conversation, prompt, credential or ledger value.

## Alternatives and reference mechanisms

Short polling alone is simpler but does not satisfy the approved event mechanism.
Redis/RabbitMQ would add infrastructure without a present requirement.
Use PostgreSQL wake-ups with recovery scans. Adapt the OpenClaw persisted-summary
and retained-tail model, and GoClaw's explicit observe/tool-result loop; copying
whole TypeScript/Go runtimes would conflict with the approved Python service.

- https://docs.openclaw.ai/concepts/queue
- https://github.com/openclaw/openclaw/blob/main/docs/concepts/context.md
- https://github.com/nextlevelbuilder/goclaw-docs/blob/master/core-concepts/how-goclaw-works.md

## Verification and delivery

Regression tests first: transactional wake-up/rollback, reconnect and startup
backlog, paired tool results and repeated calls, tool-budget finalization,
summary persistence across turns/restarts, isolation and failure behavior,
typing cleanup. Run full Python suite and real PostgreSQL integration. Verify
Telegram greeting, finance reads, long-history recall and native response parts.
Release only through the protected source-tag/app/ops pipeline contract.

Reconcile operations runbook, architecture, public assistant guide and Markdown
AI reference, context, backlog, validation and changelog. Public API shapes need
no change; new runtime config/checkpoint state must be documented. Record actual
test and deployment results before marking verified.

Links: [previous audit](FINANCE-ASSISTANT-COMPLETION-AUDIT-20261111.md),
[backlog](../BACKLOG.md), [validation](../VALIDATION_MATRIX.md),
[operations](../../operations/FINANCE_ASSISTANT_SERVICE.md).

The code-only integration gate is recorded in
[`INTEGRATION-VERIFICATION-20261117.md`](../INTEGRATION-VERIFICATION-20261117.md);
device UAT and production release remain separate gates.
