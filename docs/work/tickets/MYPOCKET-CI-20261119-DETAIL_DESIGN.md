---
artifact_type: detail_design
status: done
---

# MyPocket tag-only production delivery

The release request approves delivery of MyPocket API and worker. The
existing public `money.dungxbuif.com` router targets the API. The legacy
web service has zero replicas. Finance Assistant is closed and outside
current CI/CD scope. Both legacy runtimes retain their existing state.

The protected `prod-<semver>` source tag must match the current
`homelab/mypocket/main` tip. The inherited Mac `ci-build` runner compiles
and pushes the shared Linux amd64 API/worker/migrator image. It labels the
image with the source SHA. The ops-promotion bot atomically writes the
source tag, source SHA, exact digest and schema declaration to
`environments/prod/mypocket.json` on `homelab-ops/main` and creates the
matching internal `mypocket-prod-<semver>` receipt. The production CI jobs
are source guard, build/push and promotion. Local preflight includes the
general Go suite and isolated PostgreSQL, Redis, worker and web proxy smoke.

The protected VM100 ops runner validates the receipt and OCI source label.
For this release the manifest explicitly declares PostgreSQL target 58.
If production is older, ops first backs up the public schema and verifies
the dump can be read in isolation, then runs the promoted migrator. A
clean database already at target skips the migration. Ops updates the two
existing Swarm services and checks task state, public health, OpenAPI and
database access. Rollback uses Swarm's previous spec and compares the
complete effective spec by hash, including environment, secrets, mounts,
networks and replicas. Database restore requires a separate recovery
decision.

[App pipeline 39](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/39)
failed during backend image compilation. DNS resolution failed when the nested builder fetched the Alpine package
indexes, so `apk` could not resolve `tzdata`. The Go toolchain ships
the necessary IANA timezone archive. Copy that archive into the image and
verify both Linux builds and the disposable runtime smoke.

Use the existing [release guide](../../releases/README.md),
[backlog](../BACKLOG.md), [validation matrix](../VALIDATION_MATRIX.md),
and [migration ADR](../../decisions/ADR-001-versioned-database-migrations.md).
The ops enrollment note owns VM100 and backup details. Product API,
user-facing setup, and OpenAPI generation are outside this delivery
change. Verify the existing public OpenAPI route after deployment.

## Verification and reconciliation

The first release attempt failed in ops before deployment because Python
`Path.open` lacked the `opener` keyword. A filesystem regression test proved
the error and verified the supported built-in `open` fix on Python 3.12 Alpine.
`prod-0.0.2` then passed every source and ops job. VM100 runs the exact promoted
digest for API and worker at 1/1. Public API and OpenAPI work, direct
PostgreSQL verified clean version 58 and existing data, and an isolated full
restore validated the pre-migration archive.

The release guide, deployment runbook, preflight, validation matrix,
backlog, changelog and legacy Finance Assistant runbook reflect the rollout.
Product-facing documentation and OpenAPI generation required no release
workflow edits. Public OpenAPI was verified on the deployed image.
[App pipeline](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/103), [ops pipeline](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/104).
