---
artifact_type: detail_design
id: WEB-NATIVE-SHELL-NAV-20261208
status: in_review
owner: shared
updated: 2026-12-08
approval: owner-approved full web native-parity plan
---

# Restore native shell navigation on the root web

## Authority and problem

The owner's [web parity plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md) asks for action-level native parity. Current native `MainTabView.swift` declares the four tabs `overview`, `transactions`, `budgets`, `account`, with a central Add control, and `MoreView.swift` exposes Assistant in the account menu as a full-screen experience. Current web `BottomNavigation` instead uses Assistant as the fourth destination and leaves Budgets behind `/account/budgets`. The [matrix](WEB-MOBILE-PARITY-20261208-MATRIX.md) records this drift. The older assistant/budgets page prose says the opposite about native; the current native source takes precedence. The owner has approved the overall parity work; this design makes the navigation slice concrete.

Hydration read `docs/CONTEXT.md`, backlog, standards README/QUALITY_BAR/VALIDATION, design gateway/system/tokens/base contracts, native shell/More source, web `BottomNavigation`, `MobileAppShell`, `AccountPanel`, `AccountMenuRow`, `FinancePrototypePage`, `FinanceAssistantPanel`, router and the existing navigation test. UX guidance confirms predictable Back, keyboard reachability, ≤5 bottom-nav slots and no obscured content. Reused bases: `BaseNavigationItem`, `BaseFab`, `AccountMenuRow`, `BaseButton`, `ScreenHeader`, `Text`, `SurfaceCard`; no new visual primitive.

## Implementation

1. Keep the four-item nav and center Add layout. Replace the Assistant item with Budgets, retaining `/budgets` as the typed primary route. Add a discoverable `Trợ lý tài chính` account row to `/assistant`; keep existing `/account/budgets` compatibility route.
2. Make `/assistant` an immersive route: hide shell header, bottom navigation, Feedback bubble and install prompt while it is active; retain the assistant content and its owner scoping. Add a visible, keyboard-operable Back action using the shared button/header base. Back goes to Account, including after a direct `/assistant` deep link; browser Back may still return to prior history. The route and conversation persistence stay unchanged.
3. Update existing navigation tests and add a browser check at 375 px and desktop for nav labels/order, Add action reachability, Account→Assistant→Back, deep-link refresh, hidden shell controls on Assistant, and absence of horizontal overflow. Preserve focus rings and 44px targets. No new API/schema/security/runtime dependency.

Rejected alternative: leaving the Assistant tab keeps the proven native shell mismatch. Removing Assistant without a reachable Account row would strand a feature. Changing the typed `/assistant` route would break existing deep links.

## Risks, proof, reconciliation

The route transition can accidentally leave shell controls in the accessibility tree or remove the Add action from other tabs. Check actual DOM visibility and interaction, not only source text. The assistant loading/error states also need a Back action. Verify focused tests, `npm run check:design`, `npm run test:design`, typecheck/build, Chromium at 375/1440 px, and `git diff --check`. Stop at the repo loop guard. Reconcile assistant/budgets page specs, matrix shell rows, validation, context, backlog and changelog; no ADR is expected because this implements the existing native authority rather than adding a durable architectural decision. Deployed-host authenticated UAT remains open until a safe account is available.

## Execution evidence — 2026-12-08

Changed web files: `BottomNavigation.tsx` (Assistant → Budgets/PieChart, four
destinations plus Add), `AccountPanel.tsx` and `AccountMenuRow.tsx`
(`Trợ lý tài chính` typed `/assistant` row), `MobileAppShell.tsx` (new
`immersive` prop hides header, nav, Feedback bubble and install prompt and
drops bottom padding), and `FinancePrototypePage.tsx` (immersion for the
assistant tab plus shared `PageBackHeader` to `/account`).

RED first: `scripts/native-shell-navigation.test.mjs` failed on the then-current
Assistant tab, missing Account row and missing immersion; Chromium
`scripts/native-shell-navigation-ui.test.mjs` failed before the shell changes.
GREEN after implementation:

- `node --test --test-concurrency=1 scripts/native-shell-navigation-ui.test.mjs`
  → 3/3 at 375 px and 1440 px: nav labels/order, Add reachability, Account →
  Assistant → Back, hidden header/nav/Feedback/install prompt, direct deep-link
  and reload while the advisor read is gated, real advisor 500 error, 44px
  focusable Back link to `/account`, and no horizontal overflow.
- `node --test scripts/native-shell-navigation.test.mjs` → 3/3 source/SSR
  contract; `scripts/account-budgets-navigation.test.mjs` updated to the new
  native placement; `scripts/ci-chrome-placement.test.mjs` → 1/1.
- `npm run check:design` → passed (332 valid spec links); `npm run test:design`
  → all contracts passed; `npm run build` (check:design + typecheck + Vite) →
  passed; `git diff --check` → clean.
- CI wiring: the source contract joined Alpine `test:web`; the Chromium test
  joined `test:web:browser`.

Reconciled `finance-assistant` and `budgets` page specs, parity-matrix rows 2,
17, 59 and 64 plus the gap summary, `VALIDATION_MATRIX`, `CONTEXT`, `BACKLOG`
and the changelog. No API/schema/security/runtime dependency or ADR was added.
Deployed-host authenticated UAT and the remaining budget multi-turn assistant
checks on the deployed host are still open; this ticket stays `in_review`.

## Docs review (2026-12-08)

- Code changed but docs unchanged: no — the assistant and budgets page specs,
  parity matrix, validation matrix, context, backlog and changelog were updated.
- User-facing behavior changed: yes — native shell parity is recorded in the
  assistant/budgets specs and parity-matrix rows; no `docs/requirements/` edit
  is needed because the owner approved the native authority.
- API/contract changed: no — typed routes, service calls and payloads are
  unchanged; the design evidence records no new API dependency.
- Data model changed: no.
- Architecture/runtime changed: no — only conditional shell rendering and a
  shared Back header; no deployment or dependency change.
- Changed user-facing screen: yes — `docs/design/pages/finance-assistant/README.md`
  and `docs/design/pages/budgets/README.md` reconciled; the account row reuses
  `AccountMenuRow` and `PageBackHeader`.
- Coordinator review kept the Quick Add queue card outside immersive Assistant
  and changed its conversation heading to `h2`, leaving the shared Back header
  as the single `h1`. The Chromium suite was red on two `h1` elements, then
  passed 3/3 after the correction at 375 px and 1440 px.
- Durable decision changed: no — this implements the existing native authority;
  no ADR is required.
- `docs/CONTEXT.md` updated: yes.
- Trace links updated: yes — ticket ↔ matrix ↔ validation ↔ changelog; the
  detail design is this artifact. Result: pass for local scope; deployed-host
  authenticated UAT remains open.
