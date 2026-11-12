# Obligations API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port owner-scoped borrowing/lending obligations into the current backend, REST/OpenAPI and MCP surfaces.

**Architecture:** Add an additive PostgreSQL model and focused repository contract, then expose it through the existing authenticated application router. Reuse current owner extraction, Problem Details, route parity and MCP dispatch instead of importing the legacy router.

**Tech Stack:** Go, Gin, GORM, PostgreSQL migrations, swag/OpenAPI, MCP Go SDK.

**Spec:** `docs/work/tickets/TICKET-06-04-DETAIL_DESIGN.md`

## Global Constraints

- Every obligation and repayment operation is owner-scoped.
- Update/archive require a positive `expected_version` and fail closed on stale versions.
- A transaction can repay at most one obligation and must match the obligation direction.
- Linking never changes the transaction's amount, category, jar, wallet or report inclusion.
- Existing user changes in `mobile-ios/MyPocketIOS.xcodeproj/project.pbxproj` and `docs/work/tickets/FINANCE-ASSISTANT-SERVICE-20261110-DETAIL_DESIGN.md` are untouched.

## Review Focus

- Foreign-owner IDs return not-found behavior without revealing existence.
- Duplicate repayment link is idempotent but reuse for another obligation is rejected.
- Concurrent link/update cannot produce remaining principal below zero.
- Transfer, credit and adjustment rows cannot be repayment links.
- Archived obligations cannot be updated or receive repayments.

---

### Task 1: Domain and persistence contract

**Files:**
- Create: `backend/internal/entity/obligation.go`
- Create: `backend/internal/repository/obligation.go`
- Create: `backend/migrations/000051_obligations.up.sql`
- Create: `backend/migrations/000051_obligations.down.sql`
- Test: `backend/internal/entity/obligation_test.go`

**Interfaces:**
- Produces: `entity.Obligation`, `entity.ObligationDirection`, `repository.ObligationRepository` and typed update input/errors.

- [ ] Write failing domain tests for valid directions, positive safe money, required counterparty/date and remaining-total derivation.
- [ ] Run `go test ./internal/entity -run Obligation -count=1` and confirm RED.
- [ ] Implement the minimal entity validation/read model and repository interface.
- [ ] Add additive owner-scoped migration with uniqueness and foreign-key constraints.
- [ ] Run the focused entity tests and confirm GREEN.

### Task 2: PostgreSQL behavior

**Files:**
- Create: `backend/internal/infrastructure/repository/obligation_postgres.go`
- Create: `backend/internal/infrastructure/repository/obligation_postgres_test.go`

**Interfaces:**
- Consumes: Task 1 repository contract.
- Produces: `NewObligationPostgresRepository(*gorm.DB) repository.ObligationRepository`.

- [ ] Write failing migrated-PostgreSQL tests for create/list totals, owner isolation, stale update/archive, idempotent link, direction mismatch, special-row rejection, repayment reuse and overpayment.
- [ ] Run focused tests with `TEST_DATABASE_URL` and confirm RED for missing repository.
- [ ] Implement list/create/update/archive/link with transactions and row locks.
- [ ] Run focused tests and confirm GREEN.

### Task 3: Authenticated REST and application wiring

**Files:**
- Create: `backend/internal/controller/http/obligation_handler.go`
- Create: `backend/internal/controller/http/obligation_handler_test.go`
- Modify: `backend/internal/controller/http/application_router.go`
- Modify: `backend/cmd/api/main.go`
- Modify: `backend/internal/controller/http/route_contract_parity_test.go`

**Interfaces:**
- Consumes: Task 2 constructor and Task 1 contract.
- Produces: five authenticated routes in the design REST table.

- [ ] Write failing HTTP tests for auth, validation, success envelopes, not-found and version conflict.
- [ ] Extend the route contract test first and observe missing routes.
- [ ] Implement handler and wire repository into the sole application router.
- [ ] Run controller tests and confirm GREEN.

### Task 4: OpenAPI and MCP parity

**Files:**
- Modify: `backend/internal/controller/http/mcp_operation_catalog.go`
- Modify: `backend/internal/controller/http/mcp_operation_catalog_test.go`
- Modify: `backend/internal/controller/http/mcp_docs_contract_test.go`
- Modify: `docs/ai/mcp-api-parity.md`
- Regenerate: `backend/docs/docs.go`
- Regenerate: `backend/docs/swagger.json`
- Regenerate: `backend/docs/swagger.yaml`

**Interfaces:**
- Consumes: Task 3 REST routes.
- Produces: five discoverable and dispatchable owner MCP tools plus authenticated OpenAPI operations.

- [ ] Write failing catalog/dispatch tests for the five tools and reject owner-injection fields.
- [ ] Add MCP schemas/operations and update exact inventory count.
- [ ] Regenerate OpenAPI using the pinned `go generate ./cmd/api` contract.
- [ ] Run MCP, route and OpenAPI tests and confirm GREEN.

### Task 5: Reconciliation and full verification

**Files:**
- Modify: `docs/architecture/API.md`
- Modify: `docs/architecture/DATABASE.md`
- Modify: `docs/requirements/BUSINESS_RULES.md`
- Modify: `docs/work/tickets/TICKET-06-04-vay-cho-vay.md`
- Modify: `docs/work/VALIDATION_MATRIX.md`
- Modify: `docs/work/BACKLOG.md`
- Modify: `docs/releases/CHANGELOG.md`
- Modify: `docs/CONTEXT.md`

**Interfaces:**
- Consumes: verified implementation evidence.
- Produces: reconciled human and AI-readable contracts with explicit UI/reporting limits.

- [ ] Run focused tests, then `go test ./... -count=1` and `go vet ./...`.
- [ ] Run `git diff --check` and inspect that unrelated user changes remain intact.
- [ ] Record exact pass/fail/skip evidence and limits in validation/ticket/context/backlog/changelog.
- [ ] Set ticket status only as far as verification and UAT evidence allow.
