---
artifact_type: detail_design
status: in_progress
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
failed during backend image compilation. The Alpine package index
available to the build did not provide `tzdata`. The Go toolchain ships
the necessary IANA timezone archive. Copy that archive into the image and
verify both Linux builds and the disposable runtime smoke.

Use the existing [release guide](../../releases/README.md),
[backlog](../BACKLOG.md), [validation matrix](../VALIDATION_MATRIX.md),
and [migration ADR](../../decisions/ADR-001-versioned-database-migrations.md).
The ops enrollment note owns VM100 and backup details. Product API,
user-facing setup, and OpenAPI generation are outside this delivery
change. Verify the existing public OpenAPI route after deployment.
