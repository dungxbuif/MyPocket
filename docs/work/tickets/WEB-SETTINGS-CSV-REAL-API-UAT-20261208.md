---
artifact_type: ticket
id: WEB-SETTINGS-CSV-REAL-API-UAT-20261208
status: in_review
owner: shared
updated: 2026-12-08
---

# Settings CSV real API acceptance

## Context and approval

The owner approved the full root-web native parity plan in this session. This is a focused verification slice of [that plan](../../superpowers/plans/2026-12-08-mypocket-web-port.md), [matrix row 18](WEB-MOBILE-PARITY-20261208-MATRIX.md), and the [Settings screen contract](../../design/pages/account-settings/README.md). Hydration read `docs/CONTEXT.md`, `docs/work/BACKLOG.md`, standards README/QUALITY_BAR/VALIDATION, design gateway and base contracts. The existing fixture test proves formatting and mocked owner cancellation; it does not prove a large ledger downloaded through the real API and browser.

## Design

Build a disposable real Go API, PostgreSQL, Redis and Chromium acceptance for `/account/settings` using two synthetic owners. Seed more than 100 owner-A transactions through supported API operations; use no production data. Drive the actual route and download, checking the UTF-8 BOM, exact eight-column header, row count and descending order, escaped special notes, account-timezone date and fresh owner-scoped requests. Exercise repeated export, deep-link refresh, 375 px and 1440 px overflow, and owner switch while A's export is in flight: no A file or A status may appear under B. Ensure browser storage and test logs never contain CSV contents or credentials. Use deterministic cleanup of disposable database, Redis, Vite, Chromium and temporary download directory.

Touch only a new `app/scripts/settings-export-real-api.test.mjs`, package script and relevant Settings spec, matrix, validation, context and backlog documents. Reuse `ScreenHeader`, `SurfaceCard`, `Text`, `StatusMessage`, `BaseButton` as already composed by `SettingsPanel`; no new UI base or behavior is planned. No API, schema, auth, deployment, or product-data mutation beyond disposable test setup. If a genuine failure appears, diagnose before changing product code and update this design.

Rejected alternative: another mocked fetch test cannot establish Go handler, Bearer token, browser download, or owner handoff behavior. A live production-account test is deferred until a safe UAT account is available.

## Acceptance and reconciliation

- Run `npm run test:settings-export-real-api` from `app/` and record exact result. Run fixture Settings test, `check:design`, `test:design`, typecheck and build if code changes require them.
- Record failures honestly and stop after the repository's loop guard. Reconcile the Settings spec's stale route-status text and matrix row 18 with observed evidence only.
- Update context, backlog, validation matrix, and this ticket with commands, outcome and remaining deployed-host/reminder gaps. No ADR is expected because no durable contract changes.

Known unknowns: whether native-equivalent large ledger can be seeded efficiently via the supported API, and whether Chromium's download interception needs an additional CDP hook. These are test-harness concerns; they do not authorize weakening acceptance.

## Evidence

- Added `app/scripts/settings-export-real-api.test.mjs` and the
  `test:settings-export-real-api` script. The test creates a uniquely named
  disposable PostgreSQL database plus an ephemeral Redis, builds and runs the
  real Go `cmd/migrate` and `cmd/api`, and uses two synthetic owners: B through
  the development seed and email/password login, A through the
  `OAUTH_FIXTURE_MODE` callback. It fails with a precise `BLOCKED:` message
  instead of skipping when local prerequisites are missing.
- Owner A's 122 transactions were created only through the supported
  `POST /api/v1/transactions` API, including comma, double-quote, embedded
  newline and formula-like notes, one row with S1 `with`/`location_label`, and
  two rows straddling the `Asia/Ho_Chi_Minh` midnight boundary. Owner B got its
  own small two-row ledger.
- `cd app && npm run test:settings-export-real-api` → 1/1 PASS (~5–8 s) twice.
  The real `/account/settings` route in headless Chromium downloaded the file
  through CDP with the UTF-8 BOM, exact
  `Ngày,Loại,Ví,Danh mục,Số tiền,Ghi chú,Với,Địa điểm` header, one header plus
  122 parsed records (a newline note does not split the count), descending
  `occurred_at` order, account-timezone dates at 2026-11-30/2026-12-01 from
  16:59Z/17:00Z, quoted comma and location cells, doubled-quote escaping, an
  embedded newline, apostrophe-defused formulas, resolved wallet/category
  names, and the real `Với`/`Địa điểm` values.
- Each of two export clicks issued exactly one fresh
  `GET /api/v1/transactions`, `/wallets` and `/categories` under the stored
  owner Bearer (no cross-click cache). A deep-link refresh stayed on the route
  without reviving a prior status; 375 px and 1440 px layouts showed no
  horizontal overflow.
- The in-flight case held A's `GET /api/v1/transactions` at the CDP Request
  stage, then switched the stored session and the mounted panel owner to B.
  A's export aborted with no download and no A status under B; B then exported
  its own 2 rows under B's Bearer, and the file contained none of A's notes,
  wallets, categories or amounts.
- Browser storage, console output and request URLs contained no CSV header,
  note, access token or synthetic password. Cleanup removed Chromium, its
  profile, the download directory, Vite, API, Redis, the build directory and
  the disposable database even on failure.
- `cd app && npm run test:settings-export` → 17/17 PASS;
  `npm run check:design`, `npm run test:design`, `npm run typecheck` and
  `npm run build` passed. `git diff --check` passed.
- Remaining limit: authenticated deployed-host UAT with a safe real account
  and the separate web reminder contract are still open. No product code
  changed.
