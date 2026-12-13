---
artifact_type: ticket
id: OPENCODE-MYPOCKET-API-SKILL-20261213
status: in_review
owner: ai
updated: 2026-12-13
---

# OpenCode MyPocket API skill refresh

The repository has an older `disappointed_app/skills/mypocket-api` reference, but no skill in OpenCode's project discovery path. It points to the obsolete `/agent/intakes` API and `/api/v1/openapi.json`. The active Go API instead serves `/api/v1/docs/doc.json` and current `/ai/entry`, `/ai/advisor`, report, Travel, jar, portfolio and transaction routes.

## Intended behavior and decision

Add a project-local `.opencode/skills/mypocket-api/SKILL.md` with short discovery instructions and a task-oriented reference to the current REST contract. Keep live Swagger and MCP `tools/list` as the route/schema authorities, and require a fresh owner API key, version checks, idempotent retries and explicit review before financial proposals. Do not copy the archived API skill into the active path. No API, configuration, database or runtime behavior changes.

## Verification and documentation

Compare every named route against `backend/docs/swagger.json` and its auth/contract explanation in `docs/architecture/API.md`; check OpenCode's skill discovery from this project. Run focused current parity checks, and compare production release receipts and remaining UAT gaps. Reconcile the public AI-readable web entry (`app/public/llms.txt`) if stale. Record result in `docs/work/VALIDATION_MATRIX.md` and context. Public human web guide changes only where its navigation/behavior claims are stale. No ADR is needed for this documentation-only skill packaging.

Trace: [backlog](../BACKLOG.md), [web parity matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md), [API master](../../architecture/API.md), [validation](../VALIDATION_MATRIX.md).

## Result

The project skill and reference are in `.opencode/skills/mypocket-api/`. Public human guidance (`docs/guides/web.md`) and AI-readable entry (`app/public/llms.txt`) now reflect current navigation, conditional reminder editing and offline transaction queue behavior. Twelve selected local Swagger routes and seven selected production Swagger routes match the skill; production health and Swagger return HTTP 200. `sh scripts/test-local.sh` passed, including 225/225 Chromium browser cases. Model-level OpenCode invocations with FPT GLM-5.3 and DeepSeek-V4.1-Flash both failed at provider access (`Access denied`) before skill loading; re-run when access is restored. Authenticated deployed-host UAT, configured provider generation and device Push delivery are separate open parity gates; no new API/schema/configuration or ADR was needed.
