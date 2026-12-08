---
artifact_type: release_note
version: 0.0.10
date: 2026-12-08
status: blocked
source_tag: prod-0.0.10
---

# MyPocket 0.0.10 — protected rollout retry

## Scope

The application code is unchanged from [0.0.9](REL-0.0.9-20261208.md):
native-aligned root web navigation and the disabled-by-default daily reminder
backend. The first 0.0.9 ops deployment upgraded production to clean schema 63
but rolled API/worker back to 0.0.8 and left web unchanged. The 0.0.10 tag
creates a new immutable receipt after
[ops MR !13](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/merge_requests/13)
added sanitized spec-drift diagnostics and a pre-update drift guard. The
browser reminder client in Draft MR !17 remains excluded.

## Verification before tagging

- The [0.0.9 preflight](REL-0.0.9-20261208.md) passed full backend, web,
  promotion contract, Linux/amd64 image builds and disposable schema-63
  API/worker/web/proxy smoke. App pipeline #169 passed all gates after one
  browser-job retry.
- Ops `python3 -m unittest automation.tests.test_mypocket_release` passed
  20/20 on the diagnostic change. The disposable 0- and 1-replica VM100
  worker-spec probes updated to the promoted digest without unexpected spec
  differences and were removed.

## Production acceptance

Source commit `e9c5e50b42573ef20ba655261e0e1ccc52a3cbcb` passed protected
app pipeline [#171](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/171).
Ops pipeline
[#172](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/172)
failed at the worker update and restored the previous API and worker specs.
Schema 63 was already current and web was not updated. The diagnostic receipt
showed only the image field differed. VM100 task history and the failed
worker's log revealed the cause: the live API and worker both had
`WEB_PUSH_ENABLED=true` with no VAPID fields, so the new worker exited 1 and
Swarm rolled its image back. This tag was **not deployed**.

## Known issues

- [Ops MR !14](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/merge_requests/14)
  corrects the unconfigured runtime flag during the next protected rollout.
- Daily reminder browser client, full native-to-web and offline parity, and
  authenticated deployed-host UAT remain open in the
  [validation matrix](../work/VALIDATION_MATRIX.md).
