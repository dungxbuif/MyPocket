---
artifact_type: bug
id: WEB-INSIDER-AUTH-20261208
status: in_review
owner: ai
updated: 2026-12-08
---

# Web insider report returns 401

## Reproduction and root cause

On the disposable loopback API fixture, sign in and open `/`. The overview
issues two `GET /api/v1/reports/insider?month=2026-12` requests that return 401;
the insider card is therefore absent. `app/src/services/insider.ts` calls
`apiRequest` without its third `token` argument. `apiRequest` adds the Bearer
header only when that argument is supplied. The adjacent working monthly
report client passes `getStoredToken()` to the same helper. The endpoint is
owner-authenticated. This is a web-client authorization omission, not a fixture
configuration problem.

## Intended behavior and affected flow

Use the active stored session token for insider report requests in both
Overview and Reports. Keep the same endpoint, filters and response shape; do
not relax server authentication. Token refresh should continue through the
existing `apiRequest` path. No API/schema change is needed.

## Verification

Add a focused service contract that captures the request's Authorization
header with a fixture token and after token rotation. Run typecheck/build and
repeat authenticated Overview and Reports browser checks against the disposable
API fixture. Confirm the 401 disappears and report data renders. No production
financial data writes.

## Result

`insider.ts` now passes `getStoredToken()` to `apiRequest`. The focused test
passed both the active-token request and a 401 refresh/retry with the rotated
Bearer. Typecheck/build passed. Browser fixture Overview and Reports both
rendered Money Insider with the 50,000 VND synthetic expense; the new console
log contained no 401. Deployed-host acceptance remains open.
