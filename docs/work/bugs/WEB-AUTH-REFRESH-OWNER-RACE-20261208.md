---
artifact_type: bug
id: WEB-AUTH-REFRESH-OWNER-RACE-20261208
status: in_review
owner: ai
updated: 2026-12-08
source: WEB-MOBILE-PARITY-20261208
---

# Web refresh must not cross account boundaries

## Symptom and scope

Qwen4 read-only owner-switch audit found a race in `app/src/services/api.ts`.
An owner A request that receives 401 can refresh whichever session is in the
global browser store at that later instant. If owner B has logged in, the old
request may retry with B's access token. Conversely, A's refresh response can
overwrite B's new session if the switch happens while refresh is in flight.
The risk applies to all authenticated web API calls through `apiRequest`;
panel-level stale-response guards alone do not prevent a wrong-token retry.

Expected: a request started under A may refresh and retry only while A's same
session is current. If logout or owner switch occurs, it must stop without
reading, writing or retrying under the new session. Same-owner concurrent 401s
must still share one refresh and use the rotated token.

## Root-cause hypothesis and reproduction

`apiRequest` captures the request's Bearer token but `refreshAccessToken()`
does not receive that identity. `performRefreshAccessToken()` reads
`STORAGE_KEYS.AUTH_SESSION` after the failed request, and unconditionally
writes the refresh result back after the network response. Its module-global
`refreshPromise` is not scoped to a session.

Create a controlled fetch in `app/scripts/auth-refresh.test.mjs`: start A's
protected request, switch localStorage to B before returning A's 401, then
observe that the old code uses B's refresh token and retries with B's Bearer.
In a second case, start A's refresh, switch to B before its response resolves,
then observe the old code replacing B's stored session. These are deterministic
client reproductions; no production account or financial write is needed.

Hypothesis: binding refresh and retry to the original stored session identity,
and comparing again before persistence and retry, prevents both races while
preserving same-owner deduplication.

The audit also flagged cookie authentication as a conditional risk. Current
`backend/internal/controller/http/middleware.go` `RequireAuth` reads the
`Authorization` header and rejects its absence; it does not authenticate a
cookie. That conditional finding is not a present cross-owner bug. Advisor SSE
token expiry is a separate availability issue, not part of this race fix.

## Change and verification plan

- GLM owns `app/src/services/api.ts` and `app/scripts/auth-refresh.test.mjs`.
  Add RED tests for both cross-owner races and a same-owner concurrent refresh.
  Use the smallest session-bound refresh implementation; keep public API shape,
  login flow and server contract unchanged.
- Coordinator reviews the diff, runs focused auth tests, 19-suite web parity
  contracts, design/build gates and a horizontal search for other raw refresh
  writers. The existing disposable browser login flow is a surrounding smoke.
- Update this bug, `docs/work/VALIDATION_MATRIX.md`, `docs/CONTEXT.md`, backlog,
  changelog and the web auth design notes. No API/schema/migration/public help
  change is expected because this only corrects client session isolation.

Trace: [web parity design](../tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md),
[implementation plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md),
[validation matrix](../VALIDATION_MATRIX.md), [backlog](../BACKLOG.md).

## Implementation and proof

GLM added deterministic deferred-fetch cases to
`app/scripts/auth-refresh.test.mjs`. Before the fix, 4 of 6 cases failed:
switch before 401, switch during refresh, logout during refresh, and a stale
request after token rotation. The old one-shot refresh and same-owner
concurrent refresh cases passed. This reproduced the root cause without a
production account or financial write.

`apiRequest` now binds a request to the stored refresh-token lineage only if
its access token matched the stored session at request start. Refresh promises
are deduplicated by that lineage. The client checks that lineage before
refresh, before writing a rotated session, and before retrying the request.
Logout, owner switch and completed token rotation stop stale requests with
`UNAUTHORIZED`; two simultaneous 401s from the same session still share one
refresh and retry with the rotated token.

Coordinator reran `node scripts/auth-refresh.test.mjs` (6/6 PASS) and
`node scripts/auth.test.mjs` (PASS). GLM ran `npm run build` successfully:
design guardrails, 331 page links, TypeScript and Vite passed; the existing
large-chunk warning remains. Full focused CI list and browser acceptance are
tracked in the validation matrix. Horizontal search found no second refresh
writer; the raw advisor SSE fetch has no refresh or session write. The current
Go auth middleware requires a Bearer header, so the audit's conditional cookie
finding does not reproduce against the present server.

Docs review: this corrects web client session isolation with no REST API,
schema, migration, runtime configuration or public help change. Internal auth
design, bug, validation, context, backlog and changelog are reconciled.
