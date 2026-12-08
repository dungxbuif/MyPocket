---
artifact_type: detail_design
id: WEB-JARS-REAL-API-20261208
status: verified
owner: ai
updated: 2026-12-08
---

# Jar monthly configuration: real API browser acceptance

## Authority and gap

The owner-approved [web parity design](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)
and [Task 6 plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md)
require real action/state proof for the [Jars row](WEB-MOBILE-PARITY-20261208-MATRIX.md).
The current fixture UAT only created one jar with 100,000 VND allocation and
reloaded it. It did not prove editing a month's allocation, isolating another
month, or a second owner's view. The [Jars page contract](../../design/pages/jars/README.md)
and `JarManagementPanel` specify `POST /jars`,
`PUT /jars/{id}/months/{YYYY-MM}` and owner-scoped monthly reads.

## Approach

Use the existing unique disposable PostgreSQL/Redis/Go API/Vite/Chromium
acceptance pattern. No HTTP stubs or production financial data. At 375 px,
owner A opens `/jars?month=2026-12`, creates a fixed-allocation jar through the
real sheet, and proves one POST plus API/read-only SQL persistence. Edit the
same jar through **Sửa tháng này** to 150,000 VND, prove exactly one PUT for
`2026-12`, reload and verify the summary and row. Change to `2027-01` using the
real month selector; verify the server initializes January from December's
150,000 VND configuration, then edit only January to 25% allocation and prove December's
snapshot still has 150,000 VND. Reload both deep links and read back the two
month configurations through the API and SQL. At 1440 px, check the two month
views and action reachability without horizontal overflow.

Use a second synthetic owner on the same disposable API/database. Prove B sees
no A jar in browser or owner API reads, and B's attempt to edit A's stable jar
ID is rejected by the server without changing A's rows. Every browser API read
must use the active synthetic owner's Bearer; no token in URL/logs. A separate
first-frame account-switch test remains required if this harness only starts B
in a fresh browser document; do not relabel fresh-session isolation as a
same-instance handoff proof.

The test may touch `app/scripts/`, `app/package.json` and evidence docs only.
If a product defect is reproduced, stop to diagnose it against the page/API
contract before changing `JarManagementPanel` or its route composition. Reuse
the current `PageBackHeader`, `BaseSelect`, `SurfaceCard`, `BaseButton`,
`BaseBottomSheet`, `FormField`, `BaseTextInput`, `Progress` and `StatusMessage`
bases; no new primitive or visual override is needed.

## Alternatives and risks

A source-only check or mocked UI test cannot prove the monthly snapshot or
owner boundary. A production write would violate the plan's protected-data
constraint. The main risks are treating a local draft as server-saved, editing
the stable jar identity rather than just the selected month, an accidental
January edit to December, a cross-owner read/write, and a width assertion
weakened to hide overflow. SQL is read-only and confined to the unique test DB.

## Proof, reconciliation and limit

Run the focused real-API browser test, `npm run check:design`,
`npm run test:design`, `npm run typecheck`, `npm run build`, and
`git diff --check`. Keep exact command/result evidence in the
[validation matrix](../VALIDATION_MATRIX.md), [parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md),
Jars page contract, [context](../../CONTEXT.md), [backlog](../BACKLOG.md) and
[changelog](../../releases/CHANGELOG.md). Requirements, architecture, API and
ERD remain unchanged unless a defect forces a separate contract review; no
ADR is planned. Authenticated deployed-host UAT and same-instance owner
handoff remain open. Follow repository Rule 10: stop after three repeats on a
path or five total fix/test cycles and leave a Draft MR for review.

Approval: this is a verification slice under the owner's approved web parity
design and plan; it introduces no new user-facing or server contract.

## Evidence (2026-12-08)

`app/scripts/jars-real-api.test.mjs` and `app/package.json`
`test:jars-real-api` are implemented. The test builds and runs a unique
disposable PostgreSQL database, isolated loopback Redis, the real Go
migration/API binaries, the real Vite root app and headless Chromium at 375 px
and 1440 px. It does not stub HTTP and uses read-only SQL only.

Owner A opens `/jars?month=2026-12` at 375 px and starts with the real empty
month state. A fixed-allocation jar is created through the real month sheet:
the test asserts exactly one `POST /api/v1/jars`, the sent body, the API
response and the SQL configuration row. "Sửa tháng này" then edits that same
jar to 150,000 VND with exactly one `PUT /api/v1/jars/{id}/months/2026-12`, and
the reloaded summary/row plus API and SQL readback show the edit. Changing to
`2027-01` through the real `Chọn tháng cho hũ` selector issues a real January
GET; the test asserts the server-initialized January configuration keeps the
same stable jar ID and copies December's 150,000 VND fixed allocation. Editing
only January to a 25% allocation issues exactly one
`PUT /api/v1/jars/{id}/months/2027-01`; the test then proves through the API,
read-only SQL and a reopened sheet that January is percent 25 (2500 basis
points) while December still holds its fixed 150,000 VND snapshot. Both deep
links are reloaded and read back, and the whole run contains exactly one jar
POST and exactly two monthly PUTs with no jar DELETE.

At 1440 px both month views lay out without horizontal overflow and the
"Sửa tháng này" action is enabled, horizontally reachable and opens/closes the
sheet without issuing a write. Owner B is then loaded as a FRESH browser
document (the owner-A boot script is removed and only B's stored session is
present), not as a same-instance handoff. B's browser and owner API see no A
jar or stable ID, B's cumulative read and cross-owner December/January PUTs
return real 404s, and API plus SQL confirm A's two month rows are unchanged and
B has no jar rows. Every browser API request carries the active owner's Bearer;
tokens/passwords never appear in URLs, browser console output or the captured
API process output. Cleanup drops only its own database, Redis, Vite/API/Chrome
processes, Chrome profile and build directory.

Commands and results:

- `cd app && npm run test:jars-real-api` — PASS 1/1 (9.1 s; 1 test, 0 fail).
- `cd app && npm run check:design` — PASS (332 valid local doc links).
- `cd app && npm run test:design` — PASS 7/7 plus the base contracts.
- `cd app && npm run typecheck` — PASS.
- `cd app && npm run build` — PASS (Vite chunk-size warning only).
- `git diff --check` — PASS.

No product code changed; no trustworthy product defect was reproduced. The
real-API test needs local PostgreSQL/Redis/Go/Chrome, so it is recorded as a
local acceptance gate rather than added to the protected Alpine
`test:web`/`test:web:browser` jobs. No public API, schema, migration,
authentication/authorization, runtime or design-contract change was made, so no
ADR is required. Authenticated deployed-host `/jars` UAT and a same-instance
first-frame owner-handoff proof remain open outside this slice.
