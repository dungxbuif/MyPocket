---
artifact_type: operational_runbook
id: FINANCE-ASSISTANT-SERVICE
status: active
owner: shared
---

# Finance Assistant service operations

> Finance Assistant is deprecated and outside current homelab CI/CD scope.
> The remainder of this runbook describes the legacy runtime for recovery
> and historical reference.


## Release authority

Production follows the frozen homelab contract. After reviewed changes are on
MyPocket `main`, the owner creates exactly one `prod-<semver>` source tag. The
app pipeline on the Mac runner tests/builds/pushes immutable API and assistant
digests, writes them to `homelab-ops/main`, and creates the internal
`mypocket-prod-<semver>` receipt tag. Only the homelab-ops pipeline on the
protected `homelab-vm100-deploy` runner migrates, deploys, checks health and
rolls back. Do not deploy through Portainer, SSH, an app job or a second tag.

Before tagging verify the Mac app runner assignment, protected source tag rule,
masked/protected `HOMELAB_OPS_PUSH_TOKEN`, protected ops receipt tags and the
app-specific CI rules. Shared ops jobs must not select every app tag.

## Required production secrets

- `finance_assistant_database_url`
- `finance_assistant_assertion_secret` (same value configured for MyPocket)
- `finance_assistant_credential_key` (Fernet key)
- `finance_assistant_model_api_key`

Never place values in Git, logs, Markdown, the iOS app or Telegram messages.
Revoke any Telegram token exposed outside the one-time adapter form before use.

## Deploy and health

The ops receipt deploy first validates both immutable digests and required
networks/secrets. It runs MyPocket migration `000054` from the API digest and
the assistant schema migration from the assistant digest, updates API/worker,
then deploys stack `mypocket-assistant`. Readiness requires the public MyPocket
health endpoint and private assistant `/healthz`. Failure uses Swarm rollback
policy and returns the existing API/worker to their prior specs.

The public route is limited to
`/v1/channels/telegram/{adapter_id}/webhook` on the money host. All other
assistant endpoints stay on private Swarm networks.

Telegram adapter creation is compensating across the Bot API and PostgreSQL:
the service registers the webhook only after validating the token, and if the
durable adapter insert fails it best-effort calls `deleteWebhook` before
re-raising the storage error. A failed create therefore cannot leave a bot
delivering to an untracked owner endpoint. The original storage error remains
the caller-visible failure; a cleanup failure is logged without credentials.

The worker owns both durable app runs and Telegram intake. An app submit is
healthy only when it returns `202 queued`, the run advances through
`running` to a terminal state, and completed history contains the same rich
parts. Queue depth, attempts, expired leases and terminal failures must be
inspected in PostgreSQL; never log decrypted delegations or bot tokens.

The advertised 240-second run timeout covers the complete LangGraph turn,
including all model and finance-tool rounds, and remains below the five-minute
queue lease. A deadline returns a safe completed message instead of allowing a
second worker to reclaim still-running work.

Interactive dispatch uses PostgreSQL `NOTIFY` after a durable app or Telegram
job insert. The worker listens on `finance_assistant_jobs`, drains ready jobs,
and performs a five-second recovery scan for reconnects, expired leases and
notifications missed while disconnected. PostgreSQL rows remain authoritative;
the notification contains no owner, credential or financial data. The worker
does not use a fixed 30-second sleep.

The external service's compatibility route
`GET /api/v1/ai/advisor/runs/{id}/events` matches the backend replay contract:
it is authenticated, owner-scoped, emits `text/event-stream` records with
`id`, `event` and `data` fields for terminal runs, and accepts either
`after_seq` or `Last-Event-ID`. A cursor at or after the emitted sequence
returns an empty replay. It never invokes the model or fabricates token
streaming. The compatibility facade derives the terminal envelope from the
owner-scoped durable run snapshot; queued/running runs remain observable
through the durable run route until the terminal snapshot is available.

`FINANCE_ASSISTANT_CONTEXT_BUDGET_TOKENS` (default `16000`) controls the
conservative UTF-8 budget for the active LangGraph context. When pressure is
reached, older completed turns are summarized into checkpoint state and recent
turns are retained. PostgreSQL conversation history remains complete and is
the audit source. The summary is historical reference data; it cannot replace
fresh MyPocket ledger reads or trusted owner memory. `MAX_CONTEXT_MESSAGES`
remains a secondary retained-tail bound.

The model tool loop preserves native tool-call/result pairing, suppresses an
identical read request within a turn, bounds read results and asks for a final
answer from already fetched data when the execution budget is exhausted.
Telegram sends best-effort `typing` actions during model execution; action
failure never retries or changes the durable business job.

The service emits redacted structured timing events for `queue`, `turn`,
`model`, `tool`, `compaction` and `delivery`. Each event contains only the
bounded stage, elapsed milliseconds and `ok`/`error`/`timeout`/`cancelled`
status; owner IDs, prompts, credentials and ledger values are never logged.
Use these events to distinguish queue delay from provider/tool latency without
turning application logs into a financial-data store.

Memory corrections use an owner-scoped PostgreSQL advisory lock and a
process-local owner lock. The new memory is inserted and only the matching
active topic memory is superseded in the same transaction. If a
worker is restarted during Markdown projection, regenerate the projection
from PostgreSQL active rows; the database is the source of truth. Cross-process
publication ordering is guarded by the database-backed owner projection
revision. The shared-volume writer serializes publication with an inter-process
lock and skips a stale revision; if the manifest is missing or the volume is
restored behind PostgreSQL, run the reconciliation command to rebuild it.

Dream jobs carry a monotonic generation that increments when scheduled or
leased. Completion and retry compare that generation before deleting or
rescheduling, so work scheduled while a worker was running is released back
to the queue instead of being lost or delayed by an older retry.

Telegram media behavior: photo and image-document updates are recognized after
pairing and receive an explicit unsupported-media response. They must not be
classified as an unpaired chat merely because Telegram omits `message.text`.
Image understanding remains an application capability to add separately; the
native MyPocket assistant is the current path for image analysis.

## Backup and restore

Back up the assistant PostgreSQL database with the normal database class and
export external volume `mypocket-finance-assistant-data` as a mode-0600 tar in
the configs class. The export helper mounts the volume read-only with networking
disabled. The classes are not an atomic snapshot: record both timestamps and
treat PostgreSQL as authoritative if they differ.

Restore PostgreSQL first, restore the workspace archive to the named volume,
then run migrations/checkpointer setup with the release digest. Reconcile or
regenerate Markdown projections from PostgreSQL when archive timestamps differ.
Use the release image with `python -m finance_assistant.reconcile_workspaces`
after setting the same `FINANCE_ASSISTANT_DATABASE_URL` (or secret file),
`FINANCE_ASSISTANT_DATABASE_SCHEMA` and `FINANCE_ASSISTANT_DATA_ROOT` used by
the service. The command enumerates owners from PostgreSQL, rewrites only their
opaque `USER.md`/`MEMORY.md`/`DREAMS.md` projections and their
`PROJECTION.json` revision manifests atomically, and reports the owner count;
it never imports Markdown content into the database.
Verify owner A
cannot read owner B, one explicit memory survives, app/Telegram histories remain
separate and a revoked adapter cannot process a webhook. Markdown-only restore
is unsupported because projections are not authoritative.

## Current gate

Release `prod-1.3.21` is deployed through app pipeline `#888` and ops receipt
pipeline `#890`; deploy and production verification jobs passed with backup and
release receipts. Production Telegram E2E selected the `jars` read path,
recalled an explicit response-style memory on the next turn and acknowledged a
new explicit remember request without denying durable memory. The disclosed
test bot token remains an
open owner action: revoke it in BotFather and replace the adapter credential
before treating the bot as long-lived.

An isolated PostgreSQL 17 backup/restore drill passed on 2026-11-11. It restored
one trusted memory, separate app and Telegram histories, owner isolation and the
workspace archive; checksum validation passed, snapshot directory mode was
0700 and restored Markdown files retained mode 0600. This proves the scripts
and data contract on disposable data, not a production disaster-recovery drill.

The same drill was rerun locally on 2026-11-17 against a fresh PostgreSQL 17
container with the current scripts; checksum, owner isolation, separate channel
history and 0700/0600 permission checks passed again. No production database or
credential was used.

## Live Telegram enrollment verification — 2026-11-11

The first production adapter will be enrolled for the established primary
owner through the same `ChannelAdapterService`, encrypted credential vault and
Telegram `setWebhook` path used by the authenticated native facade. No token,
webhook secret, owner identifier, pairing code or financial payload may enter
the work note or operator logs. The temporary bot credential supplied for this
check must be revoked after verification because it was previously disclosed.

Verification is boundary-based: confirm adapter and delegated credential rows,
the exact public webhook URL reported by Telegram, one private-chat update in
the durable inbound queue, single-use pairing, worker completion, a Telegram
reply and an owner-scoped finance read. Record only counts, states and redacted
timestamps. A healthy service or successful webhook registration alone is not
an end-to-end pass.

The live check exposed two PostgreSQL type/boundary regressions before any
financial response was returned. Psycopg yields the adapter UUID as a UUID
object even though `ChannelAdapter.id` is a string contract, so a successfully
redeemed pairing was persisted and then incorrectly rejected by the worker's
adapter comparison. The subsequent channel scope used
`telegram-<adapter UUID>`, which is 45 characters and therefore fails the
`TurnRequest.channel_id` maximum of 40 before model execution.

The corrective release must normalize repository adapter IDs to strings and
derive a deterministic, adapter-specific Telegram channel ID that satisfies the
existing validation limit. Regression tests must prove pairing succeeds with a
UUID-backed repository row, two adapters retain distinct channel scopes, and a
real UUID scope validates. Production E2E is complete only after a fresh
single-use pairing returns the success message and a read-only wallet question
returns through Telegram. Existing MyPocket health and all unrelated services
must remain healthy through the normal immutable `prod-<semver>` release path.

## Production E2E record — 2026-11-11

- App pipeline `#877` passed both test jobs, immutable build and ops promotion
  for `prod-1.3.19`; ops pipeline `#879` passed validation, protected VM100
  deployment and production verification.
- The focused Pi5 enrollment added only `finance-assistant-telegram`. The live
  dummy webhook returns `401`, existing MyPocket health remains `200`, and the
  dynamic file retained inode `2475801`; Traefik was not restarted.
- Telegram reports the exact registered webhook with zero pending updates. Its
  retained last-error metadata refers to the pre-route `404`; subsequent durable
  jobs and replies prove successful delivery after enrollment.
- A fresh single-use pairing returned `Đã kết nối Telegram với MyPocket.` A new
  read-only wallet question completed in one worker attempt and received a
  finance-backed Telegram answer. One earlier job remains failed after ten
  pre-release attempts as historical evidence of the rejected 45-character
  channel scope; it is not pending.
- MyPocket API/worker and Finance Assistant API/worker all remained `1/1`.
  Final database evidence is one active binding and the expected user/assistant
  message pair; no token, owner ID, pairing code or financial payload is stored
  in this record.
