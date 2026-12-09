---
artifact_type: detail_design
id: WEB-ADVISOR-SSE-REFRESH-20261209
status: in_review
owner: shared
updated: 2026-12-09
---

# Keep web Advisor runs alive through access-token refresh

## Intent and current failure

The approved [web/mobile parity plan](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)
requires a usable multi-turn Assistant. The web events GET currently uses raw
`fetch`, so a 401 ends an already accepted async run without trying the normal
session refresh. Separately, `FinanceAssistantPanel` compares the exact access
and refresh tokens after each request; a successful same-session rotation then
silently discards its own response. A subsequent poll also reads the latest
stored token, which could borrow a new login for the old run.

## Decision and affected flow

- Add a raw-response authenticated request helper beside `apiRequest` in
  `app/src/services/api.ts`. It shares the existing bound-refresh-token and
  one-retry machinery but leaves the SSE response body untouched. Retry only a
  pre-body 401; never retry a partially consumed stream.
- Assign a random, client-only `sessionInstanceID` when `writeSession` accepts a
  login. `readSession` upgrades an existing stored session that lacks the ID;
  refresh preserves it because the API client copies the stored session. The
  ID is an owner/session fence, not a server credential or an API parameter.
  A new login, including the same owner, receives a new ID. Logout removes it.
- Capture this ID with the owner when submitting an Advisor run. Same-session
  token rotation may continue; owner switch, logout, or another login must stop
  the old run before events are delivered or displayed. Each SSE poll checks
  the captured ID and uses only its current token. Keep the existing bounded
  `after_seq` replay and final persisted-message readback.
- Preserve the stronger jar-handoff rule: context is sent only for the same
  login instance, but access-token refresh alone must not invalidate it.

No backend route, database schema, public API, server configuration or release
contract changes. Internal auth storage gains an optional field and the web
guide will describe automatic continuation and the limits of an interrupted
run. The old storage key and token fields stay compatible.

## Verification

Create a deterministic SSE service test that first fails on the current code:
401 → one refresh → one retry with the rotated Bearer → ordered events; 401 after
refresh; owner switch before 401; switch during refresh; same-owner re-login;
logout; and a second poll after rotation using the same session instance. A
browser test must prove final history paints once after SSE refresh and old
content never paints after a replacement login. Re-run auth-refresh, jar
handoff, jar assignment, design/typecheck/build and `git diff --check`.
Production live-provider and deployed-host UAT remain separate gates.

## Implemented local result — 2026-12-09

The raw-response refresh helper, login-instance migration, fenced SSE polling,
panel continuation and Hũ handoff binding are implemented in the local parity
branch. The initial SSE service suite failed all 7 cases before the change;
it now passes 7/7. Chromium passes 2/2 SSE child cases and 13/13 Hũ handoff
cases, including token rotation across reload. Auth refresh passes 6/6;
jar-assignment passes 9/9. Typecheck, design checks and build pass. The new
service/Chromium checks are listed in the app-specific protected CI jobs; no
protected pipeline or deployed-host acceptance has run for this branch.
