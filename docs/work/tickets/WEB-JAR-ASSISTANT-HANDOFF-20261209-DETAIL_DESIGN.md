---
artifact_type: detail_design
id: WEB-JAR-ASSISTANT-HANDOFF-20261209
status: verified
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
- Assistant presents a visible, dismissible context indicator and the native
  prefilled editable prompt, `Gợi ý hũ cho các khoản chi chưa phân bổ trong tháng này.`
  It does not auto-send. After the owner-scoped jar read validates the selected
  jar, the indicator shows its server-returned name and month, matching native.
  While privacy masking is on, it uses generic copy; no jar name, amount or
  note appears in that state. Hidden `jar_context` message parts never render as raw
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

## Implementation and evidence — 2026-12-09

Implemented and independently reviewed on the local web branch:

- `JarManagementPanel` adds the secondary **Phân loại bằng Trợ lý** action to
  each active month jar card. It stores an owner/session binding in
  `sessionStorage` (`assistantHandoff.ts`) and navigates to exactly
  `/assistant?month=<account-local month>&jar_id=<jar id>`; no jar name,
  amount or note enters the URL.
- `FinanceAssistantPanel` reads only a bound, well-formed handoff, paints a
  visible dismissible **Ngữ cảnh Hũ** indicator, prefills the native editable
  composer prompt and never auto-sends. It re-checks the month's jars before enabling the
  handoff; an inactive/unknown/foreign jar or a changed session clears the
  handoff with a recoverable message. A successful read supplies the jar name
  and month for the unmasked label. A failed jar read also clears the context
  before another question can be sent. The masked indicator uses generic copy.
- `submitAdvisorMessageAsync` accepts an optional
  `jar_context: {month, jar_id?}` and an explicit captured token. The handoff
  sends that context exactly once under the captured owner/token lineage; normal
  messages omit it. After success the handoff search params are replaced with
  `/assistant`, so reload never resends. Hidden `jar_context` / `report_context`
  parts are filtered before rendering.
- `FinancePrototypePage` parses the handoff only on the `assistant` tab;
  `router.tsx` validates the `month`/`jar_id` search values. No backend API,
  schema or release flow changed; the server still validates month, active jar
  and owner.

Verification: `cd app && npm run test:jar-assistant-handoff` (12/12) is a
real-root Chromium acceptance that first went RED on the missing jar action. It
covers 375 px and 1440 px visible action → exact route → editable prompt +
indicator → exactly one async POST carrying `jar_context`; hidden parts are not
painted; success clears the params and reload does not resend; a normal message
omits `jar_context`; privacy masking shows generic copy; malformed/unbound
direct URLs are ignored; inactive jars and failed validation reads clear with
a recoverable message and no stale `jar_context`; a
pre-submit reload restores the bound handoff without sending; an owner switch or
same-owner re-login before submit sends nothing under the new token; and an
owner switch during a held submit paints no late owner-A message. The downstream
real-API path still passes: `npm run test:assistant-jar-real-api` (1/1, real
`jar_context` fallback card) and `npm run test:jars-real-api` (1/1). Also passed:
`test:ai-advisor-jar-assignment` (9/9), `test:ai-advisor`, `check:design`,
`test:design`, `typecheck`, `build` and `git diff --check`.

Open: authenticated deployed-host UAT. A pre-submit reload is proven to restore a valid handoff
without sending; it is not a cross-tab claim.
