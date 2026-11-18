---
artifact_type: detail_design
status: in_review
---

# MyPocket GitLab CI/CD preparation

The 2026-11-19 clean GitLab project `homelab/mypocket` has no refs. Prepare a
reviewable local commit at the current MyPocket `main` tip for the initial
push. [Backlog](../BACKLOG.md) · [Validation matrix](../VALIDATION_MATRIX.md) ·
[Release documentation](../../releases/README.md) ·
[Migration ADR](../../decisions/ADR-001-versioned-database-migrations.md)

The owner creates `prod-<semver>` at the current `main` tip. Protected release
jobs on `ci-build` verify that tip, compile the Go API/worker/migration binaries
inside one image, and typecheck and build the web image. The image paths are
`$LAB_REGISTRY_HOST/$CI_PROJECT_PATH` and
`$LAB_REGISTRY_HOST/$CI_PROJECT_PATH/web`. General tests and scans are outside
the release path. Finance Assistant has its own GitLab project and release.

A fixture network with real disposable PostgreSQL and Redis checks migration
from an empty database through version 58, direct API health and OpenAPI, a
worker pass, and nginx serving and proxying the MyPocket app. No production
credentials or network are required. Promotion records both immutable digests
in `environments/prod/mypocket.json` and atomically pushes the commit to
`homelab-ops/main` and the internal `mypocket-prod-<semver>` receipt tag.
`homelab-ops` owns migration, external health, Swarm deployment, backup, and
rollback on `cd-production`. The app manifests keep historical top-level
`image`, add `web_image`, and set the nested `migration.image` and
`migration.expected_version`. Ops owns `services.api`, `services.worker`,
`services.web`, network and deployment policy.

Verification covers YAML and shell syntax, a local git promotion fixture, both
`linux/amd64` image builds, and the isolated runtime smoke. Existing public UI
and API behavior stay in scope for smoke only because this is release
infrastructure work. User-facing product UAT is not required for this change.
Production rollout evidence requires the ops jobs, protected release settings,
and a release initiated by the owner.
