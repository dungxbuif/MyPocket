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
`homelab/mypocket` `main` tip after release readiness is verified. The
`ci-build` jobs compile, typecheck, build, and smoke both images as
`linux/amd64`. Promotion sends their immutable digests to
`homelab/homelab-ops` and creates the internal `mypocket-prod-<semver>`
receipt. The protected `cd-production` runner handles production migration,
Swarm rollout, verification, and rollback from the ops project.

| Image repository | Runtime |
| --- | --- |
| `$LAB_REGISTRY_HOST/$CI_PROJECT_PATH` | API, `/app/worker`, and `/app/migrate` |
| `$LAB_REGISTRY_HOST/$CI_PROJECT_PATH/web` | Web static assets and nginx API proxy |

Before the first release, confirm project runner assignment and protected
`prod-*` and ops `*-prod-*` tag rules. Verify registry write access via
`LAB_REGISTRY_PUSH_USER` and `LAB_REGISTRY_PUSH_PASSWORD`, registry pull
access for ops, and the app-specific, protected `HOMELAB_OPS_PUSH_USER` and
protected/masked `HOMELAB_OPS_PUSH_TOKEN`. Ops needs an enrolled
`environments/prod/mypocket.json` and matching receipt jobs for both images.
The candidate requires a clean migration version 58. The ops rollout owns
pre-migration backup and rollback based on prior image digests. Database
recovery is a separate restore decision.

Finance Assistant releases use `homelab/finance-assistant`. Use the project
validation commands for general tests and design scans. The web Dockerfile
enforces TypeScript checking and Vite compilation.
