---
artifact_type: ticket
id: OPENCLAW-MYPOCKET-FINANCE-SKILL-20261213
status: verified
owner: ai
updated: 2026-12-13
---

# Refresh the active OpenClaw MyPocket finance skill

The owner corrected the target: remove the OpenCode skill added in `e9557d2d` and update the installed OpenClaw skill at `~/.openclaw/workspace/skills/mypocket-finance/SKILL.md`. That skill already uses the credential-safe `mypocket-mcp` helper. Its current instructions do not name the newer MCP tool families for savings/monthly reports, jars, Travel, portfolio, AI entry/Assistant, or transaction reminders, so the agent can miss available operations.

## Intended behavior and decision

Revert the prior OpenCode-only commit, preserving earlier owner changes. Extend the existing OpenClaw skill with a concise, on-demand MCP tool map and recovery rules derived from `backend/internal/controller/http/mcp_operation_catalog.go` and the deployed `tools/list` catalog. Preserve the helper-only credential boundary and review-before-write policy. No API, configuration, schema or application behavior changes.

## Verification and docs

Verify every new tool name against the active operation catalog and, where possible, the deployed MCP catalog through the helper without printing credentials or finance data. Check OpenClaw skill frontmatter/discovery and diff. Reconcile project context, backlog, validation and changelog after implementation. Human-facing finance app behavior does not change; no public web guide or OpenAPI update is required. No ADR is needed for an agent instruction update.

Trace: [backlog](../BACKLOG.md), [API master](../../architecture/API.md), [MCP contract](../../ai/mcp-api-parity.md), [validation](../VALIDATION_MATRIX.md).

## Result and review

- Reverted the mistaken OpenCode skill commit with `be10d96a`; `.opencode/skills/mypocket-api` is absent. The revert also removed that commit's public-guide edits as requested.
- Updated the installed OpenClaw `mypocket-finance` skill and added `references/current-mcp-tools.md`. Existing helper-only credential handling, owner review, version and idempotency rules remain in place. The new map covers ledger, budget/jars, monthly/savings reports, Travel, portfolio, notifications/reminders, AI entry and Assistant.
- All 86 named tools in the new reference match `backend/internal/controller/http/mcp_operation_catalog.go`. `openclaw skills info mypocket-finance --json` reports source `openclaw-workspace`, `eligible:true`, `modelVisible:true`, and the intended skill path. No finance write or credential read was performed.
- No public MyPocket UI/API behavior changed, so the public web guide, OpenAPI and design page specs do not require edits. The OpenClaw skill/reference are the AI-agent-readable surface. No migration, config change, deployment or ADR is needed. Owner chat UAT is not required for this instruction-only correction; the installed-skill discovery check is the acceptance gate.

## 2026-12-14 jar allocation follow-up

The owner asked whether OpenClaw can find the jar allocation API after the
production release. Its installed skill names `jars.month.update`, but does
not spell out the arguments, so add the exact owner workflow to the skill and
reference: read `jars.list` for the stable jar ID and current name, then use
`jars.month.update` with `jar_id`, `month` (`YYYY-MM`), `name`,
`allocation_mode` (`none`, `fixed`, or `percent`) and the matching allocation
amount or percentage. Obtain owner confirmation before writing and read back
the updated month. Verify skill discovery and reference against the Go catalog;
do not use financial writes or expose credentials as a test. This changes only
OpenClaw instructions, not the MyPocket API or public UI.

The installed `SKILL.md` and `references/current-mcp-tools.md` now name the
exact jar update tool and its flat argument fields, preserve the current jar
name unless the owner requests a rename, and require confirmation plus a read
back. `openclaw skills info mypocket-finance --json` reports `eligible:true`
and `modelVisible:true`. The released Go catalog includes
`jars.month.update` at `PUT /api/v1/jars/{jar_id}/months/{month}`. The helper
does not expose a read-only `tools/list` command, so live MCP declaration
discovery was not claimed; no financial record or credential was accessed.

## 2026-12-14 direct-tool alias correction

The Gateway log proves the deployed MCP name `jars.month.update` is registered
to OpenClaw's provider-safe direct-tool alias `mypocket__jars-month-update`.
The previous skill named only the raw MCP/helper spelling. OpenClaw attempted
raw names as direct tools and reported `unknown tool`. Clarify in the installed
skill and agent reference that direct agent tool calls use the alias while
`mypocket-mcp call` uses the raw name. The deployed catalog and helper remain
unchanged. Verify the alias in Gateway logs and skill discovery; do not issue
a write to test name resolution. This is an instruction correction, with no
MyPocket API, security, or public user documentation change.

### Result

The installed `SKILL.md` and `references/current-mcp-tools.md` now distinguish
the direct OpenClaw aliases from raw names used by `mypocket-mcp call`. Gateway
registration logs show `jars.month.update` mapped to
`mypocket__jars-month-update`, with corresponding list/report aliases. Skill
discovery still reports `eligible:true` and `modelVisible:true`. A read-only
agent test could not verify a direct call: the primary `omlx/Qwen4` request
timed out and the FPT DeepSeek fallback returned HTTP 401 before any MyPocket
tool call. These model failures must not be reported as a missing MCP API.

No jar allocation was changed during this diagnostic. The owner has supplied
six fixed VND amounts but has not yet identified the target month, and the web
session remained on its login check. Public MyPocket documentation is unchanged
because the deployed API and user-facing behavior did not change. The installed
skill/reference are the updated agent-readable guidance; no migration or
deployment is involved.
