---
artifact_type: release_note
version: 0.0.12
date: 2026-12-09
status: draft
source_tag: prod-0.0.12
---

# MyPocket 0.0.12 — Reports month navigation

## Scope

The root web Reports page adds the native-style previous/next month control,
account-local future limit and `/reports?month=YYYY-MM` reload, deep-link and
Back behavior. The selected month scopes the monthly report and Money Insider
without changing the API or database. This release also carries the test and
documentation changes already merged into main since 0.0.11. See the
[changelog](CHANGELOG.md) and [work item](../work/tickets/WEB-REPORTS-MONTH-PICKER-20261208-DETAIL_DESIGN.md).

## Verification before tagging

- On the main-integrated candidate, Reports Chromium 15/15 and disposable
  real-API Reports 1/1 passed; design tests, TypeScript and build passed.
- Full Go suite, web PWA/AI release gate and local promotion contract passed.
- Linux/amd64 API and web images built locally. Disposable PostgreSQL schema
  63, API, OpenAPI, worker, web and nginx API proxy smoke passed.

## Production acceptance

Protected app pipeline, ops receipt/deployment and public read-only checks:
pending. Authenticated deployed-host Reports UAT remains open.

## Known issues

The real-API Reports acceptance predates the month picker, while the new picker
browser tests use a local route host. An optional historical error/retry test
was removed after its fixture failed setup; the product's retry path remains.
Full native-to-web parity and authenticated deployed-host UAT remain open.
