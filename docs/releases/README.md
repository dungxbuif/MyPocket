# Changelogs

This folder stores the active release baseline and future release notes. The current
repository snapshot is release `1.1.0` dated 2026-10-15; `1.0.0` remains the
previous baseline dated 2026-09-24. Earlier development history remains available
in Git commits and is not duplicated in the active changelog.

## Files

- `CHANGELOG.md`: version-level changes.
- `RELEASE_NOTES_TEMPLATE.md`: template for phase, epic, or release notes.

## Release documentation cadence

- Every externally visible fix or feature gets a `CHANGELOG.md` entry before it
  is deployed.
- Every production release gets a versioned release note in this folder. The note
  records the shipped commit/image digest, verification evidence, known issues,
  and links back to the changelog and work artifacts.
- Release notes move from `draft` to `verified` only after tests and deployment
  checks have fresh evidence. `done` remains a human release-approval state.
- Planned work, experiments, and unverified local behavior stay in plans or
  tickets; they must not be presented as shipped release changes.
- AI-agent-readable surfaces are kept stable: Markdown front matter, the
  versioned changelog, and explicit verification/deployment sections.

## MyPocket production delivery

Create one protected source tag `prod-<semver>` on the current
`homelab/mypocket/main` tip after [local preflight](../operations/LOCAL_RELEASE_GATE.md).
The Mac `ci-build` runner builds and publishes one `linux/amd64` Go image
at `$LAB_REGISTRY_HOST/$CI_PROJECT_PATH` for the API, worker and migrator.
App CI checks the exact source revision, builds and pushes the image, and
promotes its immutable digest. Run general tests, the web build and the
disposable PostgreSQL, Redis and proxy smoke locally before tagging.

The promoter atomically writes `environments/prod/mypocket.json` on
`homelab-ops/main` and creates its internal `mypocket-prod-<semver>` receipt.
On VM100 the protected `cd-production` runner validates the receipt and
image labels. An explicitly declared schema upgrade runs after a verified
pre-migration backup. Ops deploys the API and worker and checks the public
API, OpenAPI, running digests and PostgreSQL. Service rollback restores the
previous effective Swarm spec. Database restore is a separate recovery
decision.

Before tagging, confirm protected runner and tag assignments, the shared
registry credentials, the protected and masked app promotion credentials
`HOMELAB_OPS_PUSH_USER` and `HOMELAB_OPS_PUSH_TOKEN`, and the ops-only
`MYPOCKET_DATABASE_URL`. Keep canonical credentials in the `Homelab Secret`
vault. The public API stays at `https://money.dungxbuif.com/api/v1/`.
Finance Assistant is deprecated and outside current CI/CD scope. The root web
service has its own protected image and route checks in the current pipeline.
