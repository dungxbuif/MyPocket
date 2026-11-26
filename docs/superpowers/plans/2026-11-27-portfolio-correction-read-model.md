# Portfolio Correction Read Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replay immutable portfolio trade revisions in every owner-facing read path and release the correction safely to production.

**Architecture:** Keep source trades immutable and reuse the existing domain revision projector at the PostgreSQL repository read boundary. Both history and summary consume the same effective trade list before formatting or position calculation.

**Tech Stack:** Go, GORM, PostgreSQL, GitLab CI/CD, VM100 Swarm.

**Spec:** `docs/superpowers/specs/2026-11-27-portfolio-correction-read-model-design.md`

## Global Constraints

- No migration, direct database edit, API change, or additional correction.
- Preserve owner/asset scoping, ordering, settlement hydration and immutable audit rows.
- Release only through one protected `prod-<semver>` source tag and `homelab-ops` promotion/deploy.

## Review Focus

- Replacement must change both returned history and summary cost basis.
- Void must remove the effective trade from history and summary.
- Revisions from another owner or asset must never leak into a projection.
- Corrupt/conflicting revision history must fail closed, not return stale rows.
- Unrevised histories and settlement metadata must remain unchanged.

### Task 1: Regression and repository projection

**Files:**
- Modify: `backend/internal/infrastructure/repository/portfolio_postgres.go`
- Modify: `backend/internal/infrastructure/repository/portfolio_postgres_test.go`

**Interfaces:**
- Consumes: `entity.ApplyPortfolioTradeRevisions([]PortfolioTrade, []PortfolioTradeRevision)`.
- Produces: effective trades from `ListTrades` and `Summary`.

- [x] Add PostgreSQL repository tests for committed replace and void readback.
- [x] Run focused tests and record RED against stale source rows.
- [x] Add the smallest owner/asset-scoped revision projection helper and wire both read paths.
- [x] Address review finding by projecting each asset independently and add a multi-asset overflow regression.
- [x] Run focused tests, full backend tests, race tests and `go vet`.

### Task 2: Reconciliation and production release

**Files:**
- Modify: `docs/work/bugs/PORTFOLIO-CORRECTION-READ-MODEL-20261127.md`
- Modify: `docs/work/VALIDATION_MATRIX.md`
- Modify: `docs/work/BACKLOG.md`
- Modify: `docs/CONTEXT.md`
- Modify: `docs/releases/CHANGELOG.md`

- [x] Record RED/GREEN commands and docs-review outcome; add release version after deployment.
- [ ] Review the branch, commit, integrate into current `main`, and push.
- [ ] Verify protected runner/token/tag prerequisites and create one next `prod-<semver>` tag.
- [ ] Follow app and ops pipelines through deploy/health/rollback gates.
- [ ] Perform authenticated read-only production readback of the existing gold correction.

