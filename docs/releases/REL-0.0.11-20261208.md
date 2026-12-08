---
artifact_type: release_note
version: 0.0.11
date: 2026-12-08
status: draft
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

Pending protected app and ops receipts, immutable digests, schema readback,
public route checks and authenticated deployed-host UAT. Release approval
remains with the human owner.

## Known issues

- Daily reminder browser client and real-device delivery UAT remain open.
- Full native-to-web action parity, offline financial parity and authenticated
  deployed-host UAT remain open in the
  [validation matrix](../work/VALIDATION_MATRIX.md).
