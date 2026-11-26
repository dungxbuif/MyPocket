---
artifact_type: release_note
version: 0.0.3
date: 2026-11-27
status: verified
source_tag: prod-0.0.3
source_commit: 0d1af5de7e8a64fde401aaab2317a1b4f5cbcc7e
---

# MyPocket 0.0.3 — portfolio correction read model

## Scope

This release makes committed immutable portfolio trade replacements and voids
effective in trade history, portfolio summaries, and future inventory checks.
It fixes the existing five-chi gold correction without another financial write,
database migration, or public API change.

Revision replay is owner-scoped and validated independently per asset before
effective rows are returned to deterministic chronology. Source trades and
revision audit rows remain immutable.

## Verification before tagging

- PostgreSQL RED/GREEN covers replacement, void, future sell validation, and
  two individually valid large assets that must not overflow as one position.
- Focused repository race tests pass against disposable migration-58
  PostgreSQL; full normal and race suites pass with 946 tests in 20 packages;
  `go vet ./...` reports no issues.
- Local production preflight built fresh Linux/amd64 API and web images, reached
  clean schema 58, and passed API, OpenAPI, worker, web, nginx-proxy smoke plus
  the atomic/idempotent promotion contract fixture.
- Independent review found the cross-asset validation defect; the regression
  reproduced it before the per-asset projection fix and passes afterwards.
- GitLab release prerequisites were inspected on 2026-11-27: online
  `homelab-ci-build` (`ci-build`) and `homelab-cd-production`
  (`cd-production`) runners; protected/masked app promotion credentials;
  protected `prod-*` and ops `*-prod-*` tag patterns; tag-only app rules; and
  the cleared `alpine/git` promotion entrypoint.

## Production acceptance

- Protected app [pipeline #147](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/147)
  passed for source tag `prod-0.0.3`. Its first build attempt, job `#467`, hit
  a transient Docker DNS timeout while resolving `storage.googleapis.com`; the
  same pipeline/job was retried as `#469` and passed without creating another
  tag.
- Promotion wrote ops commit
  `404076009146d0a36e90f39e421cb36e1045543a` and receipt tag
  `mypocket-prod-0.0.3`. Protected ops [pipeline #148](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/148)
  passed deploy job `#471` and independent verification job `#472` on the
  `homelab-cd-production` runner.
- VM100 runs API and worker from
  `registry-gitlab.dungxbuif.com/homelab/mypocket@sha256:d70dd99e0cc5e61fc750e3d282d258e4b3a08b646cf06919a3ae5e4f9f978b07`.
  The release contract verified Linux/amd64 OCI identity, clean schema 58,
  database data, exact Swarm specs, one healthy/running replica per service,
  public health and OpenAPI; a fresh public health request also returned
  `{"data":{"status":"ok"},"meta":null}`.
- Authenticated read-only MCP readback returned asset `NHANTRON-BTMC` at
  version 2, effective trade `f6be0cc2-70c1-424c-9d63-2ebabe029f9e` with
  quantity 5, unit price 17,110,000 VND and fee 0, and summary quantity 5 with
  cost basis 85,550,000 VND. No production mutation was called.

No second source or delivery tag was created.

## Rollback

Use the `homelab-ops` rollback policy and previous immutable production spec.
Do not deploy with SSH/Portainer and do not create a manual receipt tag.

## Trace

- [Bug and verification](../work/bugs/PORTFOLIO-CORRECTION-READ-MODEL-20261127.md)
- [Validation matrix](../work/VALIDATION_MATRIX.md)
- [Changelog](CHANGELOG.md)
