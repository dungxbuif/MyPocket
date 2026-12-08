---
artifact_type: release_note
version: 0.0.11
date: 2026-12-08
status: verified
source_tag: prod-0.0.11
---

# MyPocket 0.0.11 — Web Push activation correction

## Scope

The application behavior remains the same as
[0.0.9](REL-0.0.9-20261208.md): native-aligned web navigation and a
disabled-by-default daily reminder backend. The 0.0.9 and 0.0.10 app
pipelines passed, but ops rolled the services back. The new worker correctly
refuses `WEB_PUSH_ENABLED=true` without VAPID configuration; that invalid flag
was present in both live API and worker service specs. Production schema is
already clean at 63.

[Ops MR !14](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/merge_requests/14)
updates only that invalid legacy state to `WEB_PUSH_ENABLED=false` as the API
and worker images roll out, verifies the exact resulting spec and retains the
previous-spec rollback. A configured VAPID sender is left intact. The browser
reminder client in Draft MR !17 remains excluded.

## Verification before tagging

- Full backend, web, release-gate, Linux/amd64 image and disposable schema-63
  smoke evidence is in [0.0.9](REL-0.0.9-20261208.md); protected app pipelines
  #169 and #171 passed all gates, with one transient browser cleanup retry in
  #169.
- Ops regression was red before the fix and the helper suite passed 22/22
  after it. A disposable VM100 service accepted the exact combined image and
  flag update; its spec matched exactly after accounting for Docker's Env
  ordering, and the service was removed.

## Production acceptance

Source commit `3dd020109c8d63b775894d34290a2671a3bb727c` passed protected
app pipeline [#173](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/173).
Ops pipeline
[#174](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/174)
validated, deployed and verified the receipt. PostgreSQL was already clean at
schema 63. API and worker run digest
`sha256:206f78d6c1e09958482c2d2fa0198000b1191337b8532550d65c35a8a3af99c4`;
web runs
`sha256:b9df3e114669499418e02e18db0f2b9144c319b9ca3f3f6f4ea110f223557f33`.
All three VM100 services are 1/1 and the verified receipt reports healthy API
and web, running worker, and exact service-spec hashes. Independent VM100
readback matched those digests and showed `WEB_PUSH_ENABLED=false` on API and
worker.

Independent public checks returned 200 for `/`, `/transactions`, `/account`,
`/assistant`, both referenced assets, `/api/v1/health` with `status=ok`, the
Swagger UI and its live `doc.json`, which includes the daily reminder route.
The manifest and service worker returned 200; real Chromium at 375 px retained
the login shell after an offline reload with an active service-worker
controller, no horizontal overflow and no console errors. This is app-shell
proof only; authenticated offline financial behavior remains unverified.
The declared `money-web` router serves the canonical
`money.dungxbuif.com` host; `money-web.dungxbuif.com` is not a declared host.
Authenticated deployed-host UAT is still pending. Human release approval is
not recorded; status is `verified`, not `done`.

## Known issues

- Daily reminder browser client and real-device delivery UAT remain open.
- Full native-to-web action parity, offline financial parity and authenticated
  deployed-host UAT remain open in the
  [validation matrix](../work/VALIDATION_MATRIX.md).
