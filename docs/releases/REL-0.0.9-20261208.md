---
artifact_type: release_note
version: 0.0.9
date: 2026-12-08
status: blocked
source_tag: prod-0.0.9
---

# MyPocket 0.0.9 — web navigation and reminder backend

## Scope

The root web shell follows the native navigation: Tổng quan, Giao dịch,
Ngân sách and Tài khoản, with the centered Add action. Assistant opens from
Account in an immersive screen with a Back action. The web reminder backend
adds owner preferences, browser subscription APIs and a durable delivery
queue through migrations 000062 and 000063. `WEB_PUSH_ENABLED=false` keeps
delivery disabled until its client and production configuration are reviewed.
The browser reminder client in Draft MR !17 is excluded.

See the [changelog](CHANGELOG.md),
[release design](../work/tickets/WEB-DAILY-REMINDER-MIGRATION63-RELEASE-DETAIL_DESIGN.md),
[daily reminder design](../work/tickets/WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md),
[validation matrix](../work/VALIDATION_MATRIX.md) and
[ADR-032](../decisions/ADR-032-web-push-daily-reminder.md).

## Verification before tagging

- Full backend `go test ./... -count=1 -p 1` passed on an isolated migrated
  PostgreSQL fixture. The stale HTTP fixture for sender availability was
  corrected without changing product behavior.
- Web `npm run check:design`, `npm run test:design`, `npm run typecheck`,
  `npm run test:release-gate` and `npm run build` passed.
- `sh scripts/mypocket-promotion-contract.test.sh` passed.
- Linux/amd64 API and web images built from main, then
  `sh scripts/mypocket-smoke-images.sh mypocket-preflight/api mypocket-preflight/web 63`
  passed: clean PostgreSQL schema 63, API, OpenAPI, worker, web and nginx API
  proxy.

## Production acceptance

Source commit `810ec0383f72e9c98e667db224af02fa61ef474d` passed protected
app pipeline [#169](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/169).
The browser job passed on one retry after a transient Chrome profile cleanup
`ENOTEMPTY`. Ops pipeline
[#170](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/170)
failed twice at the worker runtime-spec comparison. The first attempt verified
a pre-migration backup and isolated restore, then upgraded production from
clean schema 61 to 63. Both attempts restored the previous API and worker
service specs and reported them healthy/running; the web service was not
updated. The second attempt found schema 63 already current. This tag was
**not deployed**. See the [ops diagnostic](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/merge_requests/13).

## Known issues

- Daily reminder browser client and real-device delivery UAT remain open.
- Full native-to-web action parity, offline financial parity and authenticated
  deployed-host UAT remain open in the web parity matrix.
