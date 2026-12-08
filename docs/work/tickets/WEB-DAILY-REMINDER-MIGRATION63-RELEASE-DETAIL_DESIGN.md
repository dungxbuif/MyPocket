---
artifact_type: detail_design
id: WEB-DAILY-REMINDER-MIGRATION63-RELEASE
status: verified
owner: shared
updated: 2026-12-08
---

# Align the protected release schema with main

The owner-approved [web parity plan](WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md)
includes protected tag promotion. Main now contains migrations 000062/000063
for the disabled-by-default Web Push backend, while `.gitlab-ci.yml` still
promotes schema version 61. A new tag from main would publish a stale ops
schema contract. The client Draft MR remains outside main.

Change only `MYPOCKET_MIGRATION_VERSION` in `.gitlab-ci.yml` from 61 to 63 and
the example smoke version in `docs/operations/LOCAL_RELEASE_GATE.md` and
`docs/operations/DEPLOYMENT.md` from 61 to 63. Do not change the generic
promotion fixture tests that intentionally use version 58. The new migrations
were tested up/down on disposable PostgreSQL in [validation](../VALIDATION_MATRIX.md).

Alternatives: leave the stale value and rely on ops to infer migration files
(breaks the explicit protected receipt contract), or skip the tag (leaves the
already-merged navigation change undeployed). The chosen change has no
database mutation until a protected release runs. The release risk is the
000062/000063 production schema upgrade; preflight needs image smoke at 63,
backup and protected app/ops pipeline evidence. `WEB_PUSH_ENABLED` stays false
and no client toggle is merged.

Verification: `sh scripts/mypocket-promotion-contract.test.sh`, web/backend
tests and the disposable image smoke with schema 63, then inspect protected
app/ops pipeline and public route/health after tag. Reconcile changelog,
validation matrix, context/backlog and a versioned release note after rollout.
Approval: covered by the owner's existing full web-port and go-live delegation;
the new tag must still pass the documented release gates.

Preflight found one stale HTTP test fixture: it configured a sender but no
worker heartbeat source, then expected the missing-subscription error. The
production service correctly failed closed with `DAILY_REMINDER_DELIVERY_UNAVAILABLE`.
The fixture now supplies an active heartbeat, preserving the intended
missing-subscription assertion. Focused and full backend tests pass; the
product behavior was not changed by this correction.

Protected `prod-0.0.11` completed the schema-63 release after 0.0.9 and
0.0.10 service rollbacks. App pipeline #173, ops pipeline #174, the verified
receipt and independent public/VM100 checks pass. Ops MR !14 corrected an
invalid inherited production setting (`WEB_PUSH_ENABLED=true` without VAPID
fields) during rollout; API/worker now have the flag false. Authenticated
deployed-host UAT remains open. See the
[release note](../../releases/REL-0.0.11-20261208.md).
