---
artifact_type: bug
id: WEB-PORTFOLIO-AUTH-20261208
status: in_review
owner: ai
updated: 2026-12-08
---

# Portfolio web requests omit Bearer

## Reproduction and root cause

After signing into the disposable API fixture, `/account/portfolio` displays
“thiếu Authorization”. Both GETs for `/api/v1/portfolio/summary` return 401.
Every call in `app/src/services/portfolio.ts` uses `apiRequest` without its
third `token` argument. `apiRequest` adds Authorization only when a token is
supplied. Other working authenticated services pass `getStoredToken()`; the
Portfolio API is owner-authenticated. This is a web client omission, reproduced
with an active logged-in fixture session.

## Intended behavior and affected API

Pass the current session token for summary, assets, trades, create asset,
update price and create trade. Keep endpoint, method, payload, response and
server authorization rules unchanged. A rotated token must be read per call;
the existing API refresh path handles expiry.

## Verification

Add a focused test that captures Authorization for all six service calls with
an initial and rotated token. Run typecheck/build and browser-test Portfolio
list, create and edit against the disposable fixture. Avoid production writes.

## Result

All six Portfolio service calls now pass the current `getStoredToken()` value
to `apiRequest`; methods and payloads are unchanged. The focused test passed
all six initial and rotated Bearer cases. Typecheck/build passed. Browser
fixture list/create and price update succeeded; the 123,000 VND price remained
after reload. Trade create/history and deployed-host acceptance remain open.
