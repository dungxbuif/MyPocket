---
artifact_type: release_note
version: 0.0.3
date: 2026-11-27
status: in_review
source_tag: prod-0.0.3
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

Open until the protected `prod-0.0.3` app pipeline, generated
`mypocket-prod-0.0.3` ops receipt, VM100 deploy/health gates, and authenticated
read-only gold-correction readback complete. No second source or delivery tag
is permitted.

## Rollback

Use the `homelab-ops` rollback policy and previous immutable production spec.
Do not deploy with SSH/Portainer and do not create a manual receipt tag.

## Trace

- [Bug and verification](../work/bugs/PORTFOLIO-CORRECTION-READ-MODEL-20261127.md)
- [Validation matrix](../work/VALIDATION_MATRIX.md)
- [Changelog](CHANGELOG.md)
