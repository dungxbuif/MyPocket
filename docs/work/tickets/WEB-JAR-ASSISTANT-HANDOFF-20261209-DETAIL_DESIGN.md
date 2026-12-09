---
artifact_type: detail_design
id: WEB-JAR-ASSISTANT-HANDOFF-20261209
status: in_progress
owner: shared
updated: 2026-12-09
---

# Web Hũ → Trợ lý handoff

## Intent and source

Continue the approved web/mobile parity plan. Native `JarDetailView` offers
**Phân loại bằng Trợ lý**. It opens Assistant with a prefilled prompt and hidden
`jar_context: {month, jar_id?}`; the backend reloads facts by owner and month.
Web `/jars` has no such action and `submitAdvisorMessageAsync` sends only text.
This slice adds the missing handoff. The existing Assistant jar card and its
real-API acceptance remain the downstream confirmation path.

## User and technical contract

- Each active month jar card shows **Phân loại bằng Trợ lý** as a secondary
  action. Clicking opens `/assistant` with only the selected `month` and
  `jar_id` in search parameters. The month is the displayed account-local
  month. A direct Assistant visit has no handoff.
- Assistant presents a visible, dismissible context indicator and prefilled
  editable prompt. It does not auto-send. The indicator uses generic copy
  while privacy masking is on; no jar name, amount or note appears because of
  the handoff. Hidden `jar_context` message parts are never rendered as raw
  cards. The composer remains disabled when capabilities say AI is unavailable.
- Sending carries `jar_context: {month, jar_id}` exactly once in the async
  advisor JSON request; normal messages omit it. The server remains the source
  of truth and validates month, active jar and owner. After a successful
  submission, remove handoff search parameters without resending on reload.
- A handoff must be bound to the current owner/session. An account switch or
  same-owner re-login before or during submit must not send the old context
  with a new token or paint old-owner data. Unknown/inactive/foreign jar IDs
  should be rejected or cleared with a recoverable message; no repeated
  submission of stale context. A direct URL with malformed month or jar is
  ignored. A pre-submit reload may restore a valid handoff but never sends it.
- Use design-system atoms and the existing immersive Assistant shell. Do not
  change backend API, schema or release/deployment flow.

## Verification

First write a failing real-root browser check for visible jar action → exact
route → editable prompt and indicator → one async POST with `jar_context`, then
success/history and reload with no duplicate POST. Add owner-switch,
same-owner session change, inactive/foreign/malformed jar, 375/1440 px layout,
privacy mask and hidden-part assertions. Prefer extending the disposable
real-API harness for at least one actual backend round trip; keep tests
deterministic and owner-scoped. Run focused advisor/jar suites, design checks,
typecheck/build and `git diff --check` sequentially.

## Documentation

Affected internal docs: this detail design, jars and finance-assistant page
specs, parity and validation matrices, backlog/context and changelog. Affected
public docs: `docs/guides/web.md` (human task steps and stable AI-readable
Markdown surface). Reconcile each against what actually ships; do not state
production availability until the protected release completes.
