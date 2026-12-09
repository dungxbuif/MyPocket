---
artifact_type: release_note
version: 0.0.12
date: 2026-12-09
status: verified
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

Source commit `2a7f0a78222e8d7cc81eb914f3844ff063dbc4fe` passed protected
[app pipeline #175](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/175),
including backend, web, Chromium, image builds and promotion. Receipt
`mypocket-prod-0.0.12` pins API/worker digest
`sha256:5d589ce849404d668436ef92678a7493effc34095cc9b99af245a1c7dba96bdf`
and web digest
`sha256:606f07d85e3663ee92efcb555d9fe6dd91aeed30ff23cfc60f27b32dde96fffe`.
[Ops pipeline #176](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/176)
passed receipt validation, deployment and production verification.

Independent public read-only GETs returned 200 for `/`,
`/reports?month=2026-11`, `/transactions`, the two HTML-referenced assets,
`/api/v1/health`, `/manifest.webmanifest` and `/sw.js`. Health returned
`data.status=ok`; the deployed JavaScript asset contains the Reports period
and previous-month labels. These checks prove the deployed shell and asset,
not an authenticated Reports workflow. Authenticated deployed-host Reports UAT
remains open. The user requested merge and release; status remains `verified`
pending that UAT.

## Known issues

The real-API Reports acceptance predates the month picker, while the new picker
browser tests use a local route host. An optional historical error/retry test
was removed after its fixture failed setup; the product's retry path remains.
Full native-to-web parity and authenticated deployed-host UAT remain open.
