---
artifact_type: integration_contract
id: MCP-API-PARITY
status: active
owner: shared
updated: 2026-12-02
---

# Connect a personal agent through MCP

The local candidate exposes `/api/v1/mcp` using the official Go SDK
`github.com/modelcontextprotocol/go-sdk/mcp` v1.8.0. A validated owner JWT and an
`mpk_` API key have the same user authority through REST and MCP. There are no
MCP scopes, read-only keys, or extra MCP confirmation steps. Input schemas are
stricter than REST for a few writes (see versioned writes below); authority is the
same. Give a key only to
an integration you trust to change your account, create/revoke keys and log out.
This document describes checked-in code; deployment and owner-authenticated
staging/provider/device acceptance remain separate gates.

## Connection and discovery

Configure a Streamable HTTP client with your server origin plus `/api/v1/mcp`
and the header `Authorization: Bearer <JWT-or-mpk-secret>`. Never place a secret
in the URL. Use the SDK's negotiation/initialize flow, then `tools/list` and
`tools/call`. The SDK owns JSON-RPC framing and protocol negotiation.

The adapter uses `Stateless: true` and `JSONResponse: true`. POST handles the
protocol; GET and DELETE are mounted behind authentication for SDK transport
semantics and normally return `405 Allow: POST`, not a live event stream or a
persistent server session. Clients can disable standalone SSE. Calls need
`Content-Type: application/json` and an Accept header supporting both
`application/json` and `text/event-stream`; let the client SDK set negotiated
protocol headers. An Origin header must exactly match a configured allowed
origin; non-browser clients without Origin are accepted.

The machine-readable catalog is the authenticated `tools/list` result, not a
second static list of schemas in Swagger. Each entry publishes its stable
domain-qualified `name`, a `title`, an English description (purpose, retry rule,
destructive warning, and a last line `REST: METHOD /path`), annotations,
`_meta` keys `mypocket/route` and `mypocket/replay`, and an `inputSchema` with a
closed object (`additionalProperties: false`) whose fields are described. Path
parameters are required fields; handler business validation still applies.
Descriptions, enums and annotations are guidance for agents and hosts. The
adapter does not enforce enums or formats, and annotations never authorize.

The server also publishes `instructions` at initialize and four static
resources, `mypocket://guide/{overview,money-and-time,writes,errors}`. They hold
no owner data and need the same authentication as tools. There are no prompts.
The server implementation version is `2.0.0`.
The current tested inventory is 130 named tools covering every authenticated
owner operation, with 21 excluded credential-establishment, public, or
security-sensitive operations. Device notification authority issuance and
revocation are deliberately excluded because an agent must never mint or
revoke a device credential. No owner business route is excluded merely because
a client is an agent. New owner routes must update the service-token, MCP
transport method/path entries, and catalog; route parity tests fail on
unclassified growth.

This JSON locator is consumed by the documentation contract tests. Exclusions
are route classifications, not permission scopes:

```json
{
  "endpoint": "/api/v1/mcp",
  "transport": "streamable_http_stateless_json",
  "authentication": "Authorization: Bearer <JWT-or-mpk-secret>",
  "authority": "same_owner_user_operations_no_scopes",
  "catalog_method": "tools/list",
  "schema_field": "inputSchema",
  "tool_count": 135,
  "excluded_operations": [
    "POST /api/v1/login",
    "POST /api/v1/auth/refresh",
    "POST /api/v1/auth/device-login",
    "GET /api/v1/auth/google",
    "GET /api/v1/auth/google/callback",
    "POST /api/v1/auth/mobile/google/exchange",
    "GET /api/v1/health",
    "GET /api/v1/changelog",
    "GET /api/v1/changelog/{id}",
    "GET /api/v1/agent/feedback",
    "GET /api/v1/agent/feedback/{id}/screenshot",
    "PATCH /api/v1/internal/feedback/{id}/status",
    "POST /api/v1/internal/changelog",
    "GET /api/v1/mcp",
    "POST /api/v1/mcp",
    "DELETE /api/v1/mcp",
    "GET /api/v1/docs/{any}",
    "GET /docs",
    "GET /docs/",
    "POST /api/v1/notification-imports/device-authority",
    "DELETE /api/v1/notification-imports/device-authority/{id}"
  ]
}
```

Login/refresh/device-login/Google exchange establish credentials outside MCP.
Notification device-authority issuance and revocation are also outside MCP so
an agent cannot mint or revoke a background-ingestion credential.
The `/agent/*` and `/internal/*` feedback routes require their dedicated service
token and are never granted by user credentials. Health, changelog and docs are
public surfaces; the MCP endpoint itself never becomes a recursive tool.

## Calls, owner binding and writes

JWT/session REST, full-owner `mpk_` REST, and MCP expose the same owner
operations. MCP preserves request fields and query filters: `transactions.list`
accepts `jar_id` (a jar UUID or `unassigned`), and
`reports.monthly.transactions` accepts `snapshot_id` and `target_id` together
for exact report-evidence drill-down, as well as the canonical month, wallet,
category, kind, limit and offset filters.

Monthly reports and analysis use `reports.monthly`,
`reports.monthly.transactions`, and `reports.analysis.{create,latest,get,cancel}`.
`reports.analysis.create` takes `snapshot_id` and a stable `client_request_id`;
read its accepted ID with `reports.analysis.get` rather than resubmitting after
uncertain acceptance. Monthly/report and Insider responses may include factual
`travel_contexts`; these are server-derived linked-event aggregates and are not
AI-authored claims. Portfolio discovery and edits use `portfolio.catalog`,
`portfolio.catalog_config`, `portfolio.asset.update_unit`, and
`portfolio.asset.update_price_source`, preserving canonical `expected_version`.

Named descriptors encode JSON, query, path or multipart fields and dispatch
in-process through the canonical Gin router. The original bearer is validated
again on the inner REST request. Owner identity comes from the validated JWT
session or persisted key row; nested or top-level `owner_id`/`user_id` selectors
(including spelling variants) are rejected. Clients cannot choose a method,
host or arbitrary path; there is no `call_rest` tool.

Ordinary tools such as `wallets.create`, `transactions.create`,
`transactions.transfer.create` and `budgets.create` write directly under the
ordinary endpoint contract. The Finance Assistant's `propose_*` model registry
is a different interface: `advisor.messages`/`advisor.messages_async` produce
persisted proposals, and `advisor.action.confirm` receives only the server action
ID plus conversation ID and generation. It resolves the server-owned payload;
a client cannot replace it. AI-entry edit/review/approve/reject contracts are
also preserved. Device enrollment still requires the account password.

Example MCP request after negotiation (all credentials and IDs are placeholders):

```http
POST /api/v1/mcp
Authorization: Bearer <JWT-or-mpk-secret>
Content-Type: application/json
Accept: application/json, text/event-stream

{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"wallets.create","arguments":{"name":"Example wallet","type":"basic","opening_balance":0,"idempotency_key":"example-wallet-create-1"}}}
```

### Idempotency keys

A tool that supports a key declares an `idempotency_key` argument (1–128
printable ASCII characters). The adapter moves it to the `Idempotency-Key`
header, so it is never part of the REST body or the stored request hash. The
older form, `params._meta.idempotency_key`, still works; if both are present and
differ, the call is rejected. A tool without key support rejects the argument. No
other application metadata is accepted, and SDK protocol metadata remains
SDK-owned. The adapter never generates keys, coalesces requests or retries
writes.

| Policy | Tools |
| --- | --- |
| Required, with `expected_version` | `transactions.update`, `transactions.delete`, `transactions.travel.update`, `transactions.transfer.update`, `transactions.transfer.delete` |
| Required | `transactions.adjustment`, `budget_series.create`/`update`/`stop`, `portfolio.trade.correct`, `advisor.reset`, `notification_import.submit`/`approve` |
| Optional; without it a repeat writes again | `wallets`, `categories`, `budgets`, `jars`, `transactions`, `transactions.transfer`, `obligations` `.create`; `credit.entry.create`, `credit.payment.create`, `portfolio.asset.create`, `portfolio.trade.create` |
| Recovered by the caller's request identifier | `ai_entry.process`, `advisor.messages`, `advisor.messages_async`, `advisor.entry.create`, `reports.analysis.create` |
| None | every other write; its description says `NOT replay-safe` |

Domain validation remains the REST handler's responsibility. See
[offline receipts](../guides/offline-sync-api.md).

### Versioned writes

For the five versioned tools and `transactions.adjustment` the adapter sends
`Mutation-Contract: 2`. A success returns `200` with `meta.mutation`; a replay
with the same key and arguments also returns `200`, with
`meta.mutation.replayed: true`. The same key with different arguments returns
`409`. The receipt belongs to the contract: **retrying such a write through REST
without the `Mutation-Contract: 2` header does not find it and applies the change
again.**

`transactions.update` replaces the row, so its schema requires `wallet_id`,
`category_id`, `type`, `amount`, `occurred_at`, `note`, `jar_id` and
`expected_version`; `note` and `jar_id` accept `null` to clear. Transfer updates
require `amount`, `occurred_at`, `note` and `expected_version` (the higher of the
two legs' versions). REST clients keep their previous, looser contract.

A stale `expected_version` returns `409` without a write. Do not invent a
version after a conflict: fetch current state and prepare a new change. Transfer
pairs remain atomic and portfolio corrections retain their append-only revision
contract.

### Transaction details

`transactions.create` and `transactions.update` accept `with`, `location_label`
and `remind_at`. They are optional even in the replacing update: omit them to
keep the stored values, send `null` to clear. They are the owner's private data.

### Listing transactions

`transactions.list` accepts `jar_id`, `from` (inclusive) and `to` (exclusive,
both RFC3339), `wallet_id`, `category_id`, `type`, `limit` (1–500) and `cursor`.
Over MCP `limit` defaults to 100. Rows are newest first. When more rows exist the
body has `meta.next_cursor`; send it back with the same filters. A cursor used
with other filters returns `400`. The server still loads the owner's ledger and
filters it in memory: paging bounds the response, not the query.

Borrowing and lending use `obligations.list`, `obligations.create`,
`obligations.update`, `obligations.archive`, and
`obligations.repayment.link`. Updates and archive calls require the current
`expected_version`. Repayment linking accepts only an existing ordinary
owner-owned transaction with the direction required by the obligation and does
not rewrite its amount, category, jar, wallet, or report inclusion.

The native REST create route accepts an optional `Idempotency-Key`; MCP marks
`obligations.create` as optional-idempotent and forwards a caller-supplied
key without synthesizing one. Same-key retries replay the
original obligation; changed payloads return a conflict.

### Release state of these rules

Everything in this section is in the working tree and tested against a
disposable database; it is not committed or deployed.
`Mutation-Contract: 2` comes from the local-first phase 0–1 work, which is not
committed either. In the last commit, balance adjustment has no replay protection
even over REST, and MCP publishes no instructions, resources or paging.
Production was not probed. Until a release is verified, treat a connected server
as the old one: read the balance and ledger before repeating any adjustment,
edit or delete.

## Results, errors and limits

Successful and dispatched error results preserve the REST body:

```javascript
// result.structuredContent; also present as JSON in text content
{status: 200, body: {data: []}, content_type: "application/json", request_id: "<request-id>"}
// result._meta repeats status, content_type and request_id
```

`isError` is true for failed operations. Inspect structured `status` and
`body.code`, not only the outer HTTP status of the MCP envelope. A canonical
Problem retains `status`, `code`, `detail` and `request_id`; successful JSON
numbers are preserved without float conversion. Invalid bearer credentials
fail outer HTTP authentication with `401` before protocol handling. Unknown
tools and protocol errors are SDK errors. Dispatched owner/not-found stays
`404`, validation `400`, stale CAS/idempotency `409`, and provider/runtime
failure retains its canonical status (commonly `503`).

| Adapter condition | Structured status / code |
| --- | --- |
| Invalid adapter arguments | `400 MCP_INVALID_ARGUMENTS` |
| Output exceeds bound | `502 MCP_RESPONSE_TOO_LARGE` |
| Invalid attachment redirect | `502 MCP_ATTACHMENT_UNAVAILABLE` |
| Invalid/oversized event replay | `502 MCP_INVALID_EVENT_REPLAY` |
| Operation deadline | `504 MCP_DEADLINE_EXCEEDED` |
| Caller cancellation, if a result can still be delivered | `408 MCP_REQUEST_CANCELLED` |

Default bounds are 140 MiB outer request bytes (base64 overhead included),
8 MiB canonical response bytes and two minutes per tool operation. Options can
set tighter/different bounds. Oversized outer bodies return HTTP `413`;
disallowed Origin returns HTTP `403`. Inner route limits remain authoritative.
The output cap rejects the result without returning a partial financial body.
Synchronous dispatch follows the caller's cancellation context, including older
negotiated SDK protocols. A timeout can leave acceptance uncertain: consult the
canonical receipt/recovery route before considering another write. Transport
bounds are not per-owner AI quotas and do not expand authorization.

## AI entry, async work and attachments

Durable Assistant intake is also available as `advisor.entry.create`,
`advisor.entry.get`, `advisor.entry.cancel`, and `advisor.entry.decide`.
Create accepts `client_request_id`, optional `conversation_id` plus `generation`
(supply both or omit both), `text`, `timezone`, and the same ordered `files`
representation described below. MCP converts those fields to canonical
multipart form data. Recover the accepted task ID through `advisor.entry.get`.
Decisions carry the canonical task/batch/item identities, versions, decision,
and client request ID. `advisor.action.replace` preserves the conversation,
generation and revision binding and exposes the bounded union of editable patch
fields; the persisted action determines which fields are permitted. None of
these operations bypasses the canonical review or confirmation contract.

`ai_entry.process` accepts `request_id`, `text`, `timezone` and an ordered
`files` array. Each file has `filename`, `mime_type` and `base64` (standard
base64 bytes). The adapter converts it to the existing multipart endpoint.
Accepted detected MIME types are JPEG, PNG, PDF and XLSX. The declared type must match
the detected content. XLSX statements use the bounded structured parser and cannot be
mixed with OCR-backed PDF or image files in one request.
the bytes. Filenames are bounded and cannot contain path separators. Limits
are 20 files, 5 MiB decoded bytes per file and 101 MiB encoded multipart body;
the 140 MiB outer JSON limit also applies. No provider secret is sent to the
client. After ambiguous processing acceptance, retain the original request ID
and poll `ai_entry.request.get`; do not automatically resubmit or generate a
new request ID.

`feedback.create` keeps JSON text-only feedback and also accepts an optional
`screenshot: {filename, mime_type, base64}` object. All three screenshot fields
are required when supplied; `mime_type` must be `image/png` and match detected
bytes. The screenshot must be nonempty and at most 1 MiB decoded (exactly
1 MiB is accepted), the filename is 1–255 bytes without path separators, and
the entire canonical multipart body is at most 2 MiB. The adapter sends the
existing `type`, `title`, `description` and `screenshot` fields. Text validation,
private storage and authenticated owner binding remain canonical. REST OpenAPI
publishes both accepted content types and its `x-multipart-form` file variant;
MCP `tools/list` publishes the closed screenshot input schema.

Accepted asynchronous results can add `structuredContent.async`:

| Flow | Handle and next tools |
| --- | --- |
| `advisor.messages_async` | `kind: advisor_run`, opaque `id`, `status`, `conversation_id`, `poll_tool: advisor.run.get`, `events_tool: advisor.run.events`, `cancel_tool: advisor.run.cancel` |
| AI entry processing | `kind: ai_entry_request`, opaque `id`, `processing`, `poll_tool: ai_entry.request.get` |

`advisor.run.events` takes `id` and optional integer `after_seq`. It normalizes
finite persisted SSE replay into `{events, after_seq, replay_only: true}`, with
at most 100 strictly increasing sequenced events per response. Continue using
the returned cursor; an invalid or oversized page fails atomically. This is not
live model-token streaming. Cancelling/resetting runs and confirming actions
keep their owner/conversation/generation semantics; advisor credentials are
revalidated at provider/tool/persistence boundaries.

`transactions.attachment.download` performs the same transaction-owner and
approval-link checks as REST. Its successful canonical `302` becomes a non-error
MCP result with a resource link to the short-lived private URL (currently five
minutes). Signed redirect HTML is discarded. The body supplies
`rest_fallback: {method: "GET", path: "/api/v1/transactions/<id>/attachments/<attachment-id>/download"}`
so clients without resource-link support can use authenticated REST and renew
access. Do not persist or log the signed link; MCP does not proxy binary bytes.

`feedback.screenshot` applies the same success conversion after canonical
feedback-owner checks: `302` is a non-error ResourceLink, with
`rest_fallback: {method: "GET", path: "/api/v1/feedback/<id>/screenshot"}`.
Missing/foreign screenshots retain `404`. Only the ResourceLink carries the
signed URL; structured/text content never includes the redirect HTML or URL.

## Credential lifecycle and audit privacy

API keys are checked for digest, valid owner, expiry and revocation on every
request; a key-looking invalid bearer never falls back to JWT. JWTs retain
Redis session/family validation. Keys do not refresh into sessions. Through
`account.logout`, an API key revokes itself while JWT logout requires its
refresh token and revokes its session family. See [API keys](../guides/api-keys.md)
and [authentication](../architecture/AUTH_API.md).

With an audit sink configured, tool calls enqueue dedicated `mcp.<operation>`
events through a nonblocking best-effort queue (64 pending events and at most
one drain worker per handler). Full queues drop events; a stalled sink cannot
stall these audit deliveries' business results. In-process MCP advisor calls
still authenticate normally, but skip the duplicate synchronous REST access
audit because the outer queue records `mcp.advisor.*`. A private request context
marker controls this; headers or tool arguments cannot suppress REST auditing.
The application factory copies the feedback handler/service and uses a separate
64-event, one-worker queue for MCP `feedback.created` and
`feedback.owner_resolution` domain events. Both events and the outer `mcp.*`
event are preserved while capacity remains; full queues drop new events.
Direct REST advisor access and feedback domain auditing stay synchronous.
Queue acceptance is not durable persistence: durability
starts when the worker reaches the existing PostgreSQL audit outbox path.
Records use request ID, credential kind/ID, an allowlisted operation name, HTTP
status, allowed/denied reason, latency and bounded byte counts. Request bytes
count decoded argument JSON up to the outer request cap; response bytes count
captured canonical body bytes up to the response cap, including overflow.
Identifiers are copied and capped at 128 bytes. No caller context or payload is
retained in the queue. Unknown names become `mcp.unknown`. Records do
not contain arguments, response bodies, signed URLs, tokens, prompts, OCR,
base64, notes, balances or provider usage. Sink failure does not change the
business result. This is an audit metadata policy, not a promise that tool
results lack financial or one-time secret data requested by the owner.

Feedback domain events retain their existing redacted identifiers and
resolution reason; the metadata/byte-count policy above describes the dedicated
`mcp.*` operation events. No request context is retained by either queue.

## Maintainer verification

The production and test composition share `NewApplicationRouter`.
`mcp_operation_catalog_test.go` independently classifies authenticated and
excluded routes; `mcp_docs_contract_test.go` checks OpenAPI auth, this locator
and real SDK discovery. Generate Swagger from handler annotations:

```bash
cd backend
rtk go generate ./cmd/api
rtk go test ./internal/controller/http -run 'TestMCP.*Docs|TestMCPAuthenticatedRouteParity|TestMCPRouteExclusions|TestCandidateRouteContract' -count=1
```

Local tests do not establish production rollout. Before deployment, run
owner-authenticated JWT/key initialize/list/call probes, revoked-key and foreign
owner probes, write replay/CAS, multipart recovery, resource download and advisor
async/replay/cancel/confirmation checks against staging. Use synthetic data and
keep credentials outside recorded logs.

References: [API index](../architecture/API.md),
[Advisor registry](../architecture/AI_ADVISOR_TOOLS.md),
[ADR-025](../decisions/ADR-025-mcp-api-parity.md),
[approved design](../work/tickets/MCP-API-PARITY-20261020-DETAIL_DESIGN.md),
[implementation plan](../superpowers/plans/2026-10-20-mcp-api-parity.md),
[validation matrix](../work/VALIDATION_MATRIX.md),
[release notes](../releases/CHANGELOG.md).
