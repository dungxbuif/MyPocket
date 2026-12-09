---
artifact_type: api_reference
id: FINANCE-ASSISTANT-API
status: active
owner: shared
---

# Finance Assistant API and channel contract

This is the stable human- and agent-readable reference for the external
Finance Assistant. Deployment evidence and remaining credential-rotation gates
are recorded in the operations runbook.

## Native facade

All native routes use the existing MyPocket bearer/session authentication and
base path `/api/v1/ai/advisor`. Gin derives the owner; clients must not send an
owner ID.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/capabilities` | Read-only capability and parts-version discovery |
| `GET` | `/conversation/messages?conversation_id=…` | App-channel history with typed parts |
| `POST` | `/conversation/reset` | Reset one app conversation, or the app channel when no ID is supplied |
| `POST` | `/messages` | Compatibility submit |
| `POST` | `/messages/async` | Persist a durable run and return `queued` before model work |
| `GET` | `/runs/by-request/{client_request_id}` | Recover an existing owner-scoped run after a timed-out/retried submit |
| `GET` | `/runs/{id}` | Owner-scoped durable run state |
| `GET` | `/runs/{id}/events?after_seq=…` | Owner-scoped replay-only SSE; accepts `Last-Event-ID`, terminal event only, not token streaming |
| `POST` | `/runs/{id}/cancel` | Cancel queued work or cooperatively interrupt a running provider request |
| `GET` | `/channels` | List the owner's channel adapters |
| `POST` | `/channels/telegram` | Validate and store one Telegram bot token under a distinct label |
| `POST` | `/channels/{adapter_id}/pairings` | Issue an adapter-scoped, single-use ten-minute pairing code |
| `DELETE` | `/channels/{adapter_id}` | Remove webhook, bindings and adapter access |

Successful channel responses are wrapped by Gin as `{ "data": ... }` for the
native decoder. The Python service itself returns raw channel resources.

The events route returns `text/event-stream` frames (`id`, `event`, `data`).
The Python compatibility facade emits sequence `1` for a terminal run and
returns an empty replay when `after_seq >= 1` (or `Last-Event-ID` is at least
`1`). A nonblank `after_seq` query value takes precedence over the header; a
blank query value falls back to `Last-Event-ID`. The versioned `data` envelope contains `v`, `run_id`, `seq`, `type` and a
bounded terminal payload; the payload shape is service-local and is not a
claim of token streaming or byte-for-byte parity with the legacy Go event
payload. Invalid, negative, non-decimal or out-of-range signed-64-bit cursors
return `400`; owner mismatches remain `404`.

## Telegram webhook

`POST /v1/channels/telegram/{adapter_id}/webhook` is the only public service
route. Traefik publishes exactly that prefix on the money host. Telegram must
send `X-Telegram-Bot-Api-Secret-Token`; the adapter ID alone grants no access.
Duplicate update/message IDs are idempotent. A valid webhook returns `202`.
The response means the update is durably queued, not that model processing or
Telegram delivery has completed. The worker leases queued rows and retries a
failed delivery up to ten attempts before marking it failed for operations.

Before running a Telegram turn, the worker resolves the paired owner and loads
that owner's encrypted `mpa_` delegated credential from the service vault. The
credential is passed only to the in-process MyPocket tool adapter; it is never
sent to Telegram or exposed to the model. If the credential is missing or
revoked, the adapter replies with a reconnect message and does not invoke the
agent, avoiding a misleading response with empty finance context.

## Private service authentication

All non-webhook service routes require a short-lived MyPocket assertion with
issuer `mypocket`, audience `finance-assistant`, owner subject and an allow-list
containing `assistant:chat` and/or `assistant:channels`. `X-Owner-ID` is rejected.
Finance reads additionally use an owner-bound `mpa_` delegated credential with
exact allowed operations. The service never stores an owner `mpk_` key.

## Response parts

The current `parts_version` is `1`. Supported rich types are text,
`metric_group`, `wallet_balances` and `transaction_list`. Unknown parts must be
ignored or rendered as safe text. Capability flags are `write=false`,
`direct_writes=false`, `proposal_actions=false` and
`confirmation_required=true`.

`tools` advertises exactly five model-selectable read operations: `home`,
`wallets`, `transactions`, `budgets` and `jars`. A turn may execute at most
three tool rounds, five unique calls per round and eight calls total. Aggregate
model-visible ledger context is capped at 40,000 characters and stored rich
parts at 100,000 serialized bytes. The model supplies only the operation and
bounded public arguments; the service injects owner identity and the `mpa_`
delegation. An unknown or write-like operation is rejected before an HTTP
request. Transport and malformed-response failures become credential-free
`unavailable` context. No advertised tool can create, update or delete
financial data.

The service's own OpenAPI document is available on its private network at
`/openapi.json`; it is not an alternative public authentication surface.

## Runtime behavior

The in-development web Advisor reads bounded, persisted run events from
`GET /api/v1/ai/advisor/runs/{id}/events?after_seq=N`. A pre-body 401 may
refresh the bound owner session once and retry the same replay cursor. The
browser keeps the SSE body untouched until authentication succeeds and never
retries a partially read stream. Each poll checks the client-only login
instance; logout, owner switch or same-owner re-login stops the old run before
events are delivered. Final messages are fetched from persisted history.
This browser behavior is not in production web 0.0.12 yet; see
[web detail design](../work/tickets/WEB-ADVISOR-SSE-REFRESH-20261209-DETAIL_DESIGN.md).

The webhook response only acknowledges durable enqueue. A PostgreSQL
`NOTIFY` on `finance_assistant_jobs` wakes the worker immediately; a five-second
reconciliation scan recovers missed notifications and expired leases. The
conversation transcript remains complete in PostgreSQL. LangGraph compacts old
turns into checkpoint summary state when the configured context budget is near
capacity and retains a recent tail. Summaries are reference data and never
replace fresh ledger reads or trusted memory.

Tool continuation uses native call/result pairs and suppresses identical
read-only calls within one turn. Telegram sends best-effort `typing` actions
while a turn is running. These progress actions are not durable business
events and do not alter retry or idempotency behavior.

## Memory correction concurrency

Explicit owner corrections are written as one PostgreSQL transaction. The
transaction takes an owner-scoped advisory lock, inserts the replacement,
selects owner-local active topic candidates with `FOR UPDATE`, and supersedes
only the best overlapping memory before the workspace is projected. The
service also serializes corrections per owner within a worker process. This
keeps a matching correction and its supersession atomic and owner-scoped;
live multi-connection PostgreSQL overlap remains a release validation gate.
PostgreSQL rows remain authoritative; a crashed or manually repaired
projection is recoverable by re-running it from active rows. A monotonic
owner-scoped projection revision and an inter-process workspace lock prevent an
older API/worker snapshot from overwriting a newer projection manifest.
