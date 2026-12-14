---
artifact_type: changelog
id: CHANGELOG
status: active
owner: shared
human_fields: [release_approval]
ai_fields: [change_entries, linked_releases]
shared_fields: [status]
---

# Changelog

## Security: public Swagger closure — 2026-12-14

- Closed public MyPocket Swagger UI and JSON routes at the Pi5 edge. The Go
  application route removal is prepared for the next protected release;
  generated OpenAPI remains in source for contract verification.
- `prod-0.0.16` built and promoted but was rolled back by the old Swagger 200
  release check. Ops now requires Swagger 404; `prod-0.0.17` is the corrected
  release.
- `prod-0.0.17` passed the protected application and ops pipelines and is
  deployed on VM100. Public health is 200 and Swagger routes are 404.

## Agent skill documentation — 2026-12-13

- Corrected the target from OpenCode to the installed OpenClaw `mypocket-finance` skill, added a current MCP tool map, and reverted the mistaken OpenCode-only commit. MyPocket application and API behavior are unchanged.

## Unreleased: Web Reports ECharts redesign & Mobile Layout Parity — 2026-12-13

- **Reports & Overview Interactive Charts (`WEB-REPORTS-ECHARTS-UI-20261213`):**
  Upgraded `BaseCharts.tsx`, `ReportsPanel.tsx`, `OverviewReferenceCards.tsx`, and
  `OverviewPanel.tsx` with tree-shaken lazy-loaded Apache ECharts (`echarts/core`),
  `@number-flow/react` animated VND metrics, and `motion` (`motion/react`)
  transitions: `Thu / Chi` gradient bar chart, `Dòng tiền` Waterfall, `Vùng / Cột
  / Tích lũy / Lịch nhiệt` Calendar Heatmap + `Theo ngày / Theo tuần` granularity,
  `Vòng tròn` Donut & `Bản đồ khối` Treemap with real
  `/api/v1/reports/monthly/transactions` drill-down, Money Insider `Chi/Thu`
  gauge, Overview sparkline & gauge, and the `Tiết kiệm & Mục tiêu` tab backed by
  `/api/v1/reports/savings` + `/api/v1/reports/savings/transactions`.
- **Mobile Layout Alignment:** Anchored `WalletScopeSelector` consistently at the
  top below the screen header on `/reports` and `/account/groups`, scoped
  `AppHeader` (`Tổng số dư`) to `/` and `/account`, added unified `PageBackHeader`
  across `/reports` and `/account/*` sub-routes, and grouped `AccountPanel` into
  native mobile sections matching `MoreView.swift`.
- **CI & Release Readiness:** Updated `.gitlab-ci.yml`
  `MYPOCKET_MIGRATION_VERSION` to `"64"`, fixed `sessionInstanceID` storage
  fixture assertions in `settings-export.test.mjs` and `api-keys.test.mjs`, and
  wired all 12 new Alpine/Chromium parity suites into `test:web` and
  `test:web:browser` (with root-Linux Chromium guards).

## Unreleased: Web parity continuation (Travel real-API, repeat-edit 409 fix, Assistant omitted-fields, Reminder worker sender, PWA offline bootstrap) — 2026-12-12

- **Offline repeat-edit version fix (`WEB-TRANSACTION-DETAILS-20261210`):**
  Fixed `offlineOutbox.ts` `claimNext` clamping subsequent mutations
  (`expected_version >= 2`) on web client-ID transactions back down to the
  applied create's initial `parentVersion`, and persisted/projected
  `serverVersion` on validated update receipts. Disposable real-API browser
  acceptance (`npm run test:transaction-details-real-api`) now passes 1/1 twice
  alongside `test:offline-outbox` (217/217), `test:offline-receipts` (24/24),
  `test:transaction-ledger-projection` (21/21) and `test:transaction-details`
  (11/11).
- **Assistant update omitted-fields preservation (`WEB-ASSISTANT-OMITTED-FIELDS-20261210`):**
  Omitted optional fields on `propose_update_transaction` (`occurred_at`,
  `note`, `included_in_reports`) and `propose_update_category` (`parent_id`,
  `wallet_ids`, `icon_key`) now preserve existing DB values on confirmation,
  while explicit clears (`note: ""`, `parent_id: ""`, `wallet_ids: []`) are
  rendered clearly on the review card before confirm and keep `expected_version`
  CAS protection. Verified with Go RED→GREEN tests, Chromium 18/18, and
  real-API siblings acceptance 1/1.
- **Per-transaction reminder end-to-end local stack (`WEB-TRANSACTION-REMINDER-20261210`):**
  Completed additive `WebPushOptionsTransport.SendWithOptions`, worker sender
  with all five review send-gates (`658087b1`), versioned SW push parser
  (`version: 1`, `kind: "transaction_reminder"`, fixed native copy, `/transactions`
  click route), `transaction_reminders_v1` capability + `no-store` push status,
  capability-gated QuickAdd reminder control (default 7 days at 08:00, explicit
  clear `""`, omitted on duplicate, click-only browser registration), and
  `cmd/worker/main.go` activation behind `WEB_PUSH_ENABLED` (`181267c6`).
- **Live interactive local full-stack UAT (2026-12-12):**
  Verified real login, Overview, Transactions repeat-edit clear (zero 409, v3 in
  SQL), native reminder preservation, Travel Mode lifecycle, Assistant
  omitted-field preservation & explicit-clear confirmation cards (SQL verified),
  all secondary routes, and 375 px / 1440 px desktop layouts with zero errors.
- **PWA full-offline bootstrap (`WEB-PWA-FULL-OFFLINE-BOOTSTRAP-20261210`):**
  Upgraded `app/public/sw.js` (`mypocket-web-v2`) to precache `/` + manifest +
  icon + all referenced `/assets/*` bundles coherently without caching `/api/`
  or owner data. Production-build full-CDP-offline `/transactions` reload gate
  (`npm run test:pwa-offline-bootstrap`) passes 1/1 twice.
- **Travel real-API acceptance (`WEB-TRAVEL-VISIBLE-PARITY-20261210`):**
  Verified and committed `npm run test:travel-real-api` (1/1 PASS).
- **Release gate fixture sync:** Updated `app/tests/ai-entry.tsx` fixture
  capabilities (`client_ids: true`, `versioned_writes: true`) and `ownerID`
  prop so `npm run test:release-gate` passes alongside `check:design`,
  `test:design`, `typecheck`, `build` and `go vet ./...`.

## Unreleased: Assistant transaction, transfer and category confirmations — 2026-12-10

- The web Assistant now shows and confirms seven persisted proposal kinds for
  transaction create/update/delete/recategorize, wallet transfer and category
  create/update. The owner reviews the proposed fields before an explicit
  confirmation; deletion has a destructive warning and amounts respect privacy
  mode.
- Local Chromium 17/17, adjacent Jar 9/9 and Budget 12/12, TypeScript, design
  and build pass. This is not yet released; real-API, provider-backed and
  authenticated host acceptance remain open.
- Follow-up contract correction: transaction create/update proposals now
  require a category UUID, matching the canonical transaction handler. Older
  proposals missing a category display an explanation and cannot be confirmed;
  an omitted time remains valid and defaults on the server. Go tool and web
  Chromium regressions passed locally. Proposal revisions cannot erase a
  required transaction category; Budget's nullable category is unaffected.

## Unreleased: transaction reminder repository send-gate correction — 2026-12-10

- An expired lease can no longer authorize a pre-send recheck, and the
  15-minute delivery window closes exactly at its end. A retry capped at that
  instant cannot be claimed or sent.
- Pending targets whose browser subscription was revoked or transferred are
  retired during the lease-fenced finish. They no longer keep an invisible
  job in a hot retry loop. PostgreSQL RED/GREEN regression tests cover both
  defects. The transaction sender is still unwired; no notification behavior
  or public API changed in this correction.

## Unreleased: per-transaction reminder worker repository — 2026-12-10

- New `TransactionReminderDeliveryRepository`
  (`backend/internal/repository/transaction_reminder.go`) with its PostgreSQL
  implementation leases due reminder jobs with `FOR UPDATE SKIP LOCKED` on
  a bounded batch inside the fixed 15-minute lateness window, reclaims
  expired processing leases after a crash, and expires past-window rows
  without ever sending, so no old reminder is backfilled. Migration `000064`
  must already be applied.
- Targets are materialized per currently active subscription of the job
  owner with dedupe and sent suppression: a browser that accepted the push
  is never re-alerted, and transferred or revoked subscriptions are never
  loaded for the old owner. 404/410 revocation is owner-scoped, so a browser
  that moved to another owner keeps working there.
- Every finish, cancel and target update is fenced by the exact job ID and
  lease from the claim, with a distinct lease-lost error; the current
  transaction owner and stored instant are rechecked before any send, and
  unrelated edits that bump the transaction version never block delivery.
  Target retries are bounded to three attempts and the window end, and
  stored reasons are bounded machine codes only.
- Repository/SQL only: the worker loop, VAPID transport, capability API,
  web UI and service worker are unchanged and nothing sends yet. Focused
  real-PostgreSQL RED→GREEN tests (10/10 after two review cases), the combined reminder suites
  (18/18), a `-race` concurrent-claim run and the full backend suite pass
  on a disposable fixture; this is not a production release. See
  [ADR-033](../decisions/ADR-033-transaction-reminder-web-push.md).

## Unreleased: per-transaction reminder queue persistence — 2026-12-10

- Migration `000064_transaction_reminders` adds the durable per-transaction
  Web Push reminder queue: `transaction_reminder_jobs` holds at most one
  open job per ordinary transaction (owner/transaction-scope, reminder
  revision, absolute instant, lease/attempt/state columns) and
  `transaction_reminder_targets` holds one row per job and active browser
  subscription. The queue stores no note, category, wallet or other display
  content. Existing `remind_at` values are not backfilled, so no
  native-only reminder reaches a browser without a new write.
- The Go transaction repository now synchronizes the job inside the same
  database transaction as create and versioned update: a future instant
  schedules exactly one job, an edit omitting `remind_at` preserves the
  current job, a replayed mutative receipt never reaches the writer, a
  reschedule/clear/past instant cancels the active job and its retryable
  targets, and deleting the transaction removes its jobs with it. Migration
  `000064` must precede this backend; a missing queue table fails the write.
- Focused RED→GREEN PostgreSQL migration/repository tests, including a
  missing-queue fail-closed regression, and the full backend suite pass on a
  disposable fixture; no worker
  delivery, capability API, web UI or service-worker change is included.
  This is not a production release. See
  [ADR-033](../decisions/ADR-033-transaction-reminder-web-push.md).

## Unreleased: ordinary transaction people and place on web — 2026-12-10

- The web ordinary transaction form now lets the owner enter **Với** and
  **Địa điểm** when the server advertises `transaction_details_v1`. Create,
  edit, clear and duplicate carry these fields through the offline queue; a
  receipt must echo the written values before the app marks a write applied.
  Without a current capability proof, stored values remain read-only and are
  preserved when other fields are saved. A native-created reminder time is
  visible but cannot be set or delivered by web yet.
- Local Chromium/pure contracts 11/11 and Go detail/capability contract pass;
  TypeScript, design and build gates pass. Real API and authenticated host UAT
  remain open. This is not a production release.

## Unreleased: link an existing transaction to Travel — 2026-12-10

- Fresh, server-confirmed ordinary income/expense rows now have a separate
  **Chuyến đi** action in the web editor. It can link or unlink an applicable
  trip, including ended/completed trips. The action uses a versioned keyed
  request; an uncertain result retries the exact request, and success reloads
  the ledger before another edit. Pending, provisional and cached rows cannot
  use it. Travel writes still need a network connection.
- Local root-page Chromium 11/11, pure service, TypeScript, design and build
  gates pass. Real API and authenticated deployed-host UAT remain open; this
  is not a production release.

## Unreleased: Travel Mode visible web parity — 2026-12-10

- The web Travel screen now groups active, ended and completed trips, edits
  wallet scope and icon, opens a server-backed trip ledger, masks amounts and
  completes/reopens a trip. Clearing context/dates uses the server's PATCH
  contract. A create retry keeps its client UUID even after an edited draft;
  failures honestly require a network connection.
- Local Chromium 7/7, pure contract, Go Travel handler, TypeScript, design and
  build gates pass. Manual link, offline Travel writes, real API UI and
  authenticated deployed-host UAT remain open. This is not a release.

## Unreleased: confirm Assistant budget proposals on web — 2026-12-10

- The web Assistant now shows create/update budget proposals with name, masked
  limit, dates and optional scope. The owner must confirm explicitly; the
  browser uses the existing persisted action endpoint rather than writing a
  budget directly. A matching saved-budget response or applied replay shows
  success; rejected/unknown responses cannot. Session changes fence the action.
  Local Chromium 12/12, adjacent jar card 9/9 and design/build gates pass.
  Provider-backed and authenticated deployed-host UAT remain open; this is not
  a production release.

## Unreleased: edit an offline-created transaction — 2026-12-10

- A provisional ordinary transaction opens the editor. Before any HTTP send,
  saving changes the durable create in place with the same client ID, key and
  travel choice. After a send attempt, a dependent edit waits for the create's
  verified receipt version before its first PATCH. A capability rejection
  before HTTP still allows editing or cancellation. Applied projected rows
  wait for a fresh server read before editing. Local Chromium form, runtime
  and IndexedDB checks pass. A disposable real-API browser run confirms the
  unsent rewrite produces one edited POST and correct ledger/balance readback.
  A separate real-API browser chain confirms a committed create with lost
  response is replayed under its key before one dependent versioned PATCH;
  final ledger/version and balance agree. Deployed-host UAT remains open.

## Unreleased: stable IDs and provisional offline creates — 2026-12-10

- New web ordinary creates freeze a deterministic native-compatible client row
  ID before enqueue. The sender requires `client_ids:true` and validates the
  returned ID; retries reuse the exact body, and legacy no-ID rows stay intact.
- The Transactions list displays an owner-bound waiting create as provisional
  and shows provisional totals until the matching server row arrives. It stays
  read-only pending dependent edit/delete support. Local Chromium and
  disposable real-API create/replay proof passed; deployed-host UAT remains
  open. No schema, migration, deployment or release tag changed.

## Unreleased: queued delete after an attempted offline create — 2026-12-10

- The web queue can record a confirmed delete request for a client-ID create
  after its first send attempt. The child waits for the verified create receipt;
  its first claim freezes the persisted server version into the delete body.
  Terminal create failures remain visible for paired discard. Pending rows
  cannot enter bulk delete. Disposable real-API browser proof confirms ordered
  create→delete and unchanged final balance. This is local code; deployed-host
  UAT remains open.

## Unreleased: cancel a never-sent ordinary create — 2026-12-10

- A queued ordinary transaction create can be cancelled from the persistent
  queue card after confirmation only before its first send. The owner-scoped
  IndexedDB row becomes `cancelled` and keeps its audit key/body; no API write
  occurs. A create already attempted cannot use this action. Local Chromium
  outbox 105/105, queue component 6/6 and root lifecycle 1/1 pass. Stable
  client row IDs and dependent edits/deletes remain open; this is not a
  production release.

## Unreleased: web offline mutation ledger visibility — 2026-12-10

- The browser now shows individual pending and failed ordinary transaction
  edits/deletes after the editor closes. A version-matched pending edit appears
  in the last-known ledger with a waiting label; a pending delete disappears
  from that list but remains visible in the queue. The list totals are marked
  provisional. A stale or failed intent cannot overwrite a newer server row.
- A terminal conflict/rejection offers an explicit server reload and a
  confirmed discard, which retains a cancelled owner-bound audit record and
  sends no request. No backend API, schema, migration or deployment changed.
- Local verification: projection 15/15, queue card 5/5, real IndexedDB
  outbox 80/80, root Chromium 1/1, Quick Add form 1/1 and search owner switch
  4/4. Design gates, TypeScript and production build pass. This entry is not
  a production release.

## 0.0.12: Reports month navigation — 2026-12-09

- Added native-parity month navigation to web Reports. `ReportPeriodPicker`
  renders accessible `Tháng trước`/`Tháng sau` controls with `Kỳ báo cáo` and
  `Tháng MM/YYYY`, disables the future button at the account-local current
  month, and keeps the control visible while loading or showing an error.
  `/reports?month=YYYY-MM` now survives reload, deep link and browser Back;
  absent, malformed and future values resolve to the current month without
  requesting the invalid period. Month changes reuse the exact
  owner/month/wallet snapshot gate, so the new month paints loading immediately
  and late abandoned-month report/Insider responses cannot repaint it. The
  existing owner-switch test was extended without weakening its assertions:
  `npm run test:reports-owner-switch` went RED first at the absent month
  control and now passes 15/15 in real Chromium, including distinct monthly
  totals, exact scope requests, stale suppression, malformed/future resolution,
  owner isolation on a URL month and 375 px/1440 px layout.
  `npm run check:design`, `npm run test:design` and `npm run build` pass. No
  API, schema, authentication, runtime or dependency change; authenticated
  deployed-host Reports UAT remains open.

## Unreleased: root web restoration — 2026-12-08

- Web Quick Add now edits and deletes ordinary transactions through the same
  owner-scoped browser outbox as creates. An open edit freezes the server
  `version`; the durable row stores the target plus `expected_version`;
  capabilities must advertise `transaction.update`/`transaction.delete` with
  `client_ids` and `versioned_writes`; and the sender emits exactly one keyed
  `PATCH` or `DELETE /api/v1/transactions/{id}` with `Mutation-Contract: 2` and
  the frozen body. Update/delete receipts are validated against the target,
  frozen fields and the next/pre-delete version, so a 200 that does not match is
  retried rather than reported saved. `VERSION_CONFLICT` stays visible with no
  auto-retry, a second waiting change to the same row is refused, a queued edit
  keeps its UUID/body across close/reopen, and an ordinary PATCH never claims a
  travel change. Focused suites pass: receipts 18/18, sender 21/21, capabilities
  24/24, real-Chromium outbox 72/72, real-Chromium runtime 72/72, real-Chromium
  form (verified edit/delete, missing-version fail-closed, offline edit
  reopen/reuse, target-busy, conflict), plus `check:design`, `test:design`,
  `build` and `git diff --check`. Gaps: page-level mutation rows after the sheet
  closes and server-copy conflict recovery. The web Transactions screen now
  caches the full authenticated owner-bound ledger, shows a last-known time
  after an API-offline document reload and reopens ordinary rows for editing;
  stale bulk delete and special-row editing are disabled. Chromium read cache
  passes 121/121 and root-page acceptance 1/1, including logout purge and owner
  B isolation. A full-network-offline PWA reload is still unproven. Disposable
  real-API/PostgreSQL edit+delete readback passes 1/1:
  one keyed PATCH (v1→v2), one keyed DELETE, balance restoration, safe replay,
  stale 409 and owner B isolation. This is
  local and unreleased; deployed-host UAT remains open.
- Web Finance Assistant now refreshes an expired access token once before
  reading a run's SSE body, retries the same replay cursor and loads the final
  persisted history. A client-only login instance keeps refresh within one
  login and stops old run delivery on logout, owner switch or same-owner
  re-login. Hũ handoff also survives token rotation in the same login. Local
  service 7/7, Chromium SSE 2/2 and Hũ handoff 13/13 pass; protected CI,
  configured-provider and deployed-host acceptance remain open.
- Added the web Hũ → Trợ lý handoff. Each active month jar card now shows
  **Phân loại bằng Trợ lý**, which stores an owner/session binding and opens
  exactly `/assistant?month=YYYY-MM&jar_id=<stable id>` (no jar name, amount or
  note in the URL). Assistant paints a visible, dismissible **Ngữ cảnh Hũ**
  indicator and an editable prefilled prompt, never auto-sends, and sends
  `jar_context: {month, jar_id}` exactly once in the async advisor JSON request;
  normal messages omit it. After success the handoff search params are removed so
  reload does not resend. Hidden `jar_context`/`report_context` parts are filtered
  before rendering. Inactive/unknown/foreign jars clear with a recoverable
  message; malformed/unbound direct URLs are ignored; privacy masking uses
  generic copy; and an owner switch or same-owner re-login before or during
  submit cannot send or paint the old context under a new token. Added
  `npm run test:jar-assistant-handoff`, a real-root Chromium acceptance (12/12)
  that went RED first on the missing action and covers 375 px/1440 px, one-shot
  context send, reload/no-resend, hidden parts, masking and the session fences.
  The existing real-API `jar_context` fallback card and jars acceptances still
  pass. No API, schema, authentication, runtime or dependency change;
  authenticated deployed-host UAT remains open.

- Added the missing web Assistant `jar_assignment_confirmation` card. The real
  root `/assistant` now renders persisted jar proposals with note, masked
  amount, date/category, suggested jar, reason and rejected-row copy; loads the
  proposal month's jars; and lets the owner change or remove rows. Nothing is
  sent until explicit **Áp dụng**: edits go through one
  `PATCH /api/v1/ai/advisor/actions/{id}/replace` and then a
  `POST /api/v1/ai/advisor/actions/{returned_id}/confirm`, so the browser never
  mutates a transaction directly. Duplicate clicks are blocked, failures keep
  the editable proposal, success/reload shows the native per-row results
  (Đã gán / Không đổi / Xung đột – đã đổi ở nơi khác / Bỏ qua) and
  `Đã gán X/Y khoản`. The apply flow is bound to a captured session snapshot
  (owner plus access/refresh token lineage): both requests use that captured
  token and guards run before replace, after replace, before confirm and after
  confirm, so a cross-owner handoff cannot pair the old action with the new
  owner's token and a same-owner re-login cannot finish the previous session's
  action. A lost replace response is documented as requiring a history reload
  rather than a blind retry because replace is not idempotent; confirm retries
  only replay a receipt after the server persisted `applied`. A confirm HTTP 200
  is treated as success only when `status` is `applied`: a 200
  `status:"rejected"` is terminal, shows rejection/reload guidance and never
  paints the applied summary. Added
  `npm run test:ai-advisor-jar-assignment`, a real-root Chromium acceptance that
  went RED on the unsupported fallback and now passes 9/9 at 375 px and
  1440 px, including held-replace owner-switch, same-owner re-login and
  rejected-retry regressions. `npm run test:ai-advisor`, `check:design`, `test:design`,
  `typecheck` and `build` pass. No API, schema, authentication, runtime or
  dependency change; authenticated deployed-host jar-action UAT remains open.

- Added `app/scripts/assistant-jar-real-api.test.mjs` and
  `npm run test:assistant-jar-real-api`, a disposable
  Go API/PostgreSQL/Redis/Vite/Chromium acceptance for the existing Assistant
  jar-assignment card without stubbing HTTP. A synchronous authenticated
  `POST /api/v1/ai/advisor/messages` carrying `jar_context` makes the server's
  deterministic fallback persist the two-row card (a loopback stub that always
  answers 503 only lets the provider availability gate pass; it is not an
  external AI provider, and an entirely unconfigured process fails closed with
  503 before the fallback, so no fixture row is inserted). At 375 px the real
  root router paints the persisted proposal, changes row 1 to a second December
  jar, removes row 2 and sends exactly one real `PATCH .../replace` then one
  real `POST .../confirm` under owner A's Bearer. API and read-only SQL confirm
  row 1 moved to jar 2 at version 2, row 2 stayed unassigned at version 1, the
  original card is `superseded` and the replacement `applied` with its receipt;
  a confirm replay adds no second financial write. Deep-link reloads at 375 px
  and 1440 px paint the applied card and inert superseded original without
  overflow or fatal console error. A fresh owner-B document paints no A data,
  gets real 404s for A's conversation/action and mutates nothing. No product,
  API, schema, authentication, runtime or dependency change; authenticated
  deployed-host UAT remains open.

- Fixed the web `/months/{YYYY-MM}` report range to show the inclusive
  account-local calendar dates (`01/12/2026 – 31/12/2026`) with the short
  `theo múi giờ tài khoản` disclosure instead of a time-of-day, the raw IANA
  timezone identifier and the exclusive next-start date. Added
  `app/scripts/months-real-api.test.mjs` and
  `npm run test:months-real-api`, a disposable Go API/PostgreSQL/Redis/Vite/
  Chromium acceptance that went RED on the old date copy and then passed 1/1.
  It seeds owner A only through supported APIs so instants straddle the
  `Asia/Ho_Chi_Minh` December boundary, then proves API-derived income,
  expense, net, count, category and jar context; exactly one note PUT and one
  DELETE with API/read-only-SQL/reload readback; dirty month-change
  cancel/confirm into January's separate summary and empty note; 1440 px
  layout; and fresh-document owner-B zero/empty isolation with Bearer
  separation. No token/password appears in URLs, console or captured API
  output. No API, database, authentication, runtime or dependency change;
  authenticated deployed-host Months UAT remains open.

- Corrected the API reference for the live web-root/API split and added a
  Vietnamese [web guide](../guides/web.md) with navigation, honest offline
  status and a compact route/API table for AI agents. Documentation only; no
  application or deployment behavior changed.

- Added `app/scripts/overview-shortcuts-ui.test.mjs` and
  `npm run test:overview-shortcuts`, a real-root Vite/Chromium acceptance for
  the Overview shortcuts. It clicks the visible `Quản lý`, `Xem chi tiết` and
  `Hũ tháng` actions at 375 px and 1440 px and asserts the exact
  `/account/wallets`, `/months/2026-12` and `/jars?month=2026-12` route/search,
  destination-specific panel content under the authenticated Bearer, and a full
  document reload that keeps the route and content. A pinned instant at the
  UTC/account-timezone month boundary (`2026-11-30T17:30:00Z`, account timezone
  `Asia/Ho_Chi_Minh`) proves the account-local month, with a temporary UTC
  negative run failing red. No horizontal overflow or fatal console error at
  either width. Local gate PASS 3/3; test only, so no product, API, schema,
  runtime or design-contract behavior changed. Authenticated deployed-host
  shortcut UAT remains open.

- Added `app/scripts/jars-real-api.test.mjs` and `npm run test:jars-real-api`, a
  disposable Go API/PostgreSQL/Redis/Vite/Chromium acceptance for the existing
  Jars page. Owner A creates a fixed jar through the real month sheet (exactly
  one POST), edits December to 150,000 VND through "Sửa tháng này" (exactly one
  PUT for `2026-12`), reloads, then switches to `2027-01` through the real
  `Chọn tháng cho hũ` selector. The server copies December's 150,000 VND
  configuration into January under the same stable jar ID; editing only January
  to 25% (exactly one PUT for `2027-01`) is proven by API, read-only SQL and a
  reopened sheet to leave December's fixed 150,000 VND snapshot intact. Both
  deep links reload and read back; the run has exactly one jar POST, two
  monthly PUTs and no DELETE; both 1440 px month views and the enabled action
  are reachable without horizontal overflow. Owner B is a fresh browser
  document (not a same-instance handoff): B sees no A jar/stable ID and B's
  report plus cross-owner month PUTs return real 404s with A unchanged, with
  Bearer separation and no token/password in URLs, console or captured API
  output. The same run then seeds a 30,000 VND December linked expense, a 200,000
  VND January income and a 50,000 VND January linked expense only through
  supported APIs; read-only SQL and the real `Chọn hũ xem cộng dồn` report to
  `2027-01` agree on 80,000 VND cumulative spend, 200,000 VND allocation
  (December fixed 150,000 + January 25% of 200,000) and the December/January
  breakdown, and switching to `2026-12` stops the card at 30,000 VND with no
  January amounts. Test only: no product, API, schema, runtime or
  design-contract behavior changed. Local gate PASS 1/1; remove-from-month,
  AI assignment, same-instance handoff and authenticated deployed-host
  `/jars` UAT remain open.

- Added `app/scripts/budgets-real-api.test.mjs` and
  `npm run test:budgets-real-api`, a disposable Go API/PostgreSQL/Redis/Vite/
  Chromium acceptance for the existing Budgets page. It proves form
  create/edit/reload on `/budgets` and `/account/budgets` with exact one-PATCH
  edits and API/read-only-SQL readback, real API-computed spent from a supported
  transaction, a second wallet-scoped create/edit/reload at 1440 px, owner-B
  empty-list and 404 cross-owner isolation with Bearer separation, and no
  horizontal overflow or fatal console error. Test only: no product, API,
  schema, runtime or design-contract behavior changed. Local gate PASS 1/1;
  authenticated deployed-host UAT remains open.

- Aligned the protected production promotion schema and local image smoke
  instructions to migration 63 after the Web Push backend migrations landed.
  The sender remains disabled by default and the browser client is not yet
  included in a release.

- Added the Web daily reminder browser client and service worker: Settings now
  shows a capability-gated switch only when the server advertises a configured
  sender, operational delivery and a VAPID public key; permission is requested
  from the click, the browser subscribes and registers its PushSubscription
  before the owner preference is enabled, and the account-local hour/minute is
  saved. Disable and revoke-all turn the preference off, revoke server rows and
  unsubscribe this browser; logout and owner switch fence the device so the
  previous owner cannot keep receiving. Explicit logout waits up to three
  seconds for server revocation while hiding the old page immediately. The service worker shows only the
  generic `MyPocket` / `Đến giờ ghi lại chi tiêu hôm nay.` notification and
  ignores push payload data. Denied/unsupported/iOS-tab states give actionable
  copy and never promise exact arrival. Helper 6/6, service-worker 5/5 and real
  Chromium 10/10 (375/1440 px, including the CDP Push case) pass; production VAPID
  provisioning and real-device OS delivery remain open.
- Added the Web daily reminder backend delivery slice: migration 000063 turns
  the owner+local-date claim into a durable queue with state, attempts,
  availability and a worker lease, adds per-browser delivery targets and a
  sender-worker heartbeat, and marks pre-existing claims `expired`. The worker
  enqueues due owners, claims with `FOR UPDATE SKIP LOCKED`, sends a generic
  payload through webpush-go/VAPID, retries transient failures within the
  account-local day, revokes 404/410 subscriptions and never backfills a prior
  day. The sender re-validates and pins the endpoint, refuses redirects and
  keeps VAPID secrets server-side. `WEB_PUSH_ENABLED` defaults to false;
  `delivery_available` requires valid VAPID configuration and a fresh worker
  heartbeat, and enabling also requires an active subscription. Migration and
  queue/lease/retry/revoke/no-backfill, worker, VAPID sender and SSRF tests
  pass against the isolated fixture; the browser client above is now added,
  while production secrets and real-device UAT remain open.
- Added the first Web daily reminder backend slice: migration 000062 with
  owner-scoped preference, standards-based Web Push subscriptions and
  owner+local-date due claims; authenticated read/update, register/refresh,
  revoke-one and revoke-all routes; capability-gated enabling; provider
  allowlist plus DNS/IP and key validation; and pure due/claim semantics. The
  later delivery slice supplies the sender and worker; this entry alone did not
  claim background delivery. OpenAPI, MCP descriptors, API/ERD docs and ADR-032
  are reconciled. Focused entity/usecase/http/migration tests and a disposable
  PostgreSQL repository test pass; the browser client above is now added,
  while production secrets and real-device UAT remain open.
- Hardened the Web daily reminder subscription boundary after review: a Push
  endpoint has at most one active owner globally (partial unique index), and a
  new owner registering an endpoint still active for another owner transfers
  the row and disables the previous owner when it was their last destination.
  Preference enable/disable, registration/transfer and revocation now share a
  PostgreSQL owner advisory transaction lock (both owners in sorted order for
  a transfer), so enabling cannot commit after a concurrent last revoke.
  Two-owner transfer and enable-vs-revoke concurrency tests pass in real
  PostgreSQL; no sender, UI or delivery behavior is claimed.

- Aligned the root web shell with the native navigation source: the bottom
  navigation is now Tổng quan, Giao dịch, Ngân sách, Tài khoản plus the centered
  Add, and Assistant moved to a `Trợ lý tài chính` Account row. `/assistant` is
  now immersive — it hides the shell header, bottom navigation, Feedback bubble
  and install prompt, and shows a shared Back header to `/account` in loading,
  error and direct-deep-link states. A real-root Chromium acceptance passes 3/3
  at 375 px and 1440 px with no horizontal overflow; focused source contracts
  pass 3/3 and `npm run check:design`, `npm run test:design` and `npm run build`
  pass. Deployed-host authenticated UAT remains open.
- Added a disposable real-API acceptance for the web `/account/settings` CSV
  export: owner A's 122 transactions are seeded only through the supported
  transaction API, and headless Chromium downloads the file through the real
  route at 375 px and 1440 px. It proves a UTF-8 BOM, the exact eight-column
  header, 122 parsed records in descending order, account-timezone boundary
  dates, comma/quote/newline/formula escaping, resolved wallet/category names
  and real S1 `Với`/`Địa điểm` values. Repeated exports re-fetch all three
  sources under the stored Bearer; a deep-link refresh and both widths pass;
  and an owner switch while A's ledger GET is held aborts A's export with no A
  file/status before B exports only its own rows. Storage, console and URLs
  stay free of CSV contents and credentials.
  `npm run test:settings-export-real-api` passes 1/1 twice; no product behavior
  changed. Authenticated deployed-host UAT and the web reminder contract remain
  open.
- Added real-root Chromium acceptance for transaction-search owner handoff at
  375 px. Owner A filters `/transactions?search=1` by keyword, type, category
  and wallet; with A's transaction GET held, real logout plus the B password
  login produces a loading first B search frame with empty criteria and no A
  row, note, wallet, category, amount, count or query. A's late response cannot
  repaint B, every post-switch request uses B's Bearer, B search and a full
  deep-link reload work, and logout clears results so the logged-out deep link
  shows only auth. `npm run test:transactions-search-owner-switch` passes 4/4
  twice; the suite is in the protected browser job and no product behavior
  changed. Deployed-host UAT remains open.
- Added a disposable real-API acceptance for the web `/account/api-keys` panel:
  owner A creates through the real editor (exactly one POST), the one-time
  secret stays masked and absent from the DOM until explicit reveal, copies
  exactly and matches a page-computed SHA-256 against SQL `secret_hash`, and
  metadata responses never return it. Leave/return erases the secret; explicit
  revoke persists `revoked_at`, removes the row and leaves the key at 401.
  A disposable API-created expiring key shows its account-timezone label and
  returns 401 after a disposable SQL backdate. Owner B cannot list or revoke
  A's key and browser traffic uses the current stored Bearer. A committed
  create whose browser response is dropped is not retried and never claims a
  secret. `npm run test:api-keys-real-api` passes 1/1; no product behavior
  changed. UI expiry creation is not claimed; deployed-host UAT remains open.
- Corrected protected CI after `prod-0.0.6` stopped before promotion: the AI
  browser check now runs in the Chromium job, while PWA and AI contracts stay
  in Node Alpine. Linux-root Chromium receives its required launch flags.
  Local Alpine web tests pass 219/219 and root Linux Chromium passes the AI
  browser flow plus 125/125 suites. The corrected protected `prod-0.0.8`
  release passed app pipeline #167 and ops pipeline #168; web/API/worker are
  1/1 and the public root/deep links return 200. Authenticated production UAT
  and whole-app parity remain open.
- Fenced the wallet list to the authenticated owner across first-frame
  transition, late reads and a late delete. A Chromium suite captured the
  prior leak and cross-owner refresh before the fix, then passed 9/9 at 375 px
  and desktop; the new suite is wired into the protected browser job.
- Added a separate `Chi tiết` action to each web wallet row and an
  owner-scoped `/account/wallets/$walletId` route for basic, goal and credit
  detail. The main row still opens the scoped ledger. Local browser checks pass
  13/13. Disposable real-API/Chromium acceptance passes 1/1 for API-created
  basic/goal/credit wallets, scoped ledger, a real transaction edit with SQL
  readback, deep links, two-owner and 401 isolation at 375 px and desktop.
  Deployed-host UAT remains open.
- Added a disposable real-API wallet lifecycle acceptance that starts from zero
  wallets and creates basic, goal and credit through the real wallet-management
  create sheet. It checks API/SQL metadata, blocks an invalid goal draft before
  any POST, includes a previously excluded goal in the aggregate with one
  PATCH, verifies a real 409 delete conflict keeps the non-empty wallet and its
  ledger row, and reloads list/detail/scoped-ledger routes with owner-B no-read
  isolation at 375 px and desktop (1/1 twice). Deployed-host UAT remains open.
- Added disposable real-API Chromium Notifications acceptance for inbox order,
  local-midnight dates, read-state persistence, real 404 rollback and two-owner
  isolation at 375 px (1/1). Controlled rows are seeded only in a disposable
  database; goal notification delivery and deployed-host UAT remain open.
- Added disposable real-API Chromium Bank Imports acceptance for shortcut-seeded
  pending rows, approve after a lost committed response with one keyed ledger
  row, reject without a ledger row, mapping mask/delete, owner isolation and
  deep-link refresh (1/1). The backend replays a committed approval with the
  same key even if a later override body differs; a different key returns 409.
  Desktop terminal rows and mapping access pass at 1440 px; deployed-host
  acceptance remains open.
- Added disposable real-API Chromium Sổ nợ acceptance for create/edit,
  optimistic-version 409, direct repayment, unlink/relink, client-side link
  failure recovery, archive and deep-link refresh, with SQL transaction/link
  readback (1/1). A companion acceptance now proves a real server-side HTTP 400
  link rejection after the wallet transaction commits: a concurrent repayment
  consumed the remaining principal, the UI keeps the committed transaction id,
  and `Gắn lại` links that same row once with no second wallet write. It also
  proves a committed HTTP 201 wallet create whose browser response is dropped at
  the CDP Response stage is retried with the identical `Idempotency-Key` and
  request bytes, receiving the real replay receipt with one ledger row, one
  mutation receipt and one obligation link; owner B cannot read or link owner
  A's data. Deployed-host UAT remains open.
- Added disposable real-API Chromium Credit acceptance for entry, refund,
  paired payment, exact-key receipt replay, real UI 409 and deletion with SQL
  balance/readback checks (1/1). A second companion acceptance now proves both
  an entry and a paired payment whose real HTTP 201 response is dropped after
  the Go API commits, retried through the real UI with the identical frozen
  key/body: one entry row, one receipt, one source leg plus one payment leg,
  true statement/wallet balances, zero ordinary transaction writes, and no
  owner-B reads or owner-A paint after a browser handoff. Deployed-host Credit
  UAT remains open.
- Hid prior-owner Notifications rows/actions in the first account-switch frame
  and fenced late list/mark-read completions. A 375 px Chromium suite passes
  5/5 after 4 cases failed against the previous panel. Real-API and
  deployed-host acceptance remain open. The protected browser matrix passes
  104/104 on root Linux with a passing app build.
- Added 375 px Chromium Bank Import checks for first-frame account isolation,
  late approval success/409 and unchanged-key retry after a fixture-side
  commit. The protected Chromium matrix passes 99/99 on root Linux;
  real-API and deployed-host acceptance remain open.
- Bound Sổ nợ's transaction-create and repayment-link requests to one owner
  token, and hid prior-owner rows in the first account-switch frame. Late A
  repayment/archive completions no longer reload B or paint A under B.
  Chromium owner-switch checks pass 4/4 on macOS and root Linux at 375 px;
  the protected browser matrix passes 95/95 and Linux build passes.
  Real-API and deployed-host acceptance remain open.
- Guarded Credit wallet save/delete completions after an owner switch. A
  Chromium regression test first reproduced a late owner-A delete fetching A's
  statement with B's token; it now passes 5/5 at mobile and desktop widths.
  The protected Chromium matrix passes 91/91 in root Linux. A stale
  trade-history test now expects account-local noon independently of the
  runner timezone. Deployed-host Credit UAT remains open.
- Bound Reports, Money Insider and wallet selection to the authenticated
  owner/month/wallet scope. The first switch frame hides prior-owner data;
  late responses cannot refill it. Chromium passes 7/7 on macOS and root
  Linux at mobile and desktop widths; deployed-host UAT remains open.
- Bound the Months summary and note editor to the authenticated owner and
  selected month. Late read/write callbacks cannot repaint the next owner,
  and the first transition frame hides the prior scope. Chromium passes 10/10
  on macOS and root Linux at 375 px; deployed-host UAT remains open.
- Added optional Portfolio trade settlement to an eligible VND wallet with
  direction-aware categories, fee and report options, and a stable retry key.
  Service contracts pass 7/7; Chromium UI passes 13/13 at 375 px on macOS and
  root Linux Docker, including a held-POST form lock. Disposable real API
  acceptance passes 1/1 for lost-response retry, receipt replay, buy/sell and
  portfolio-only ledger isolation. Deployed-host UAT remains open.
- Required a backend catalog unit when creating Portfolio assets and kept one
  stable idempotency key/body for ambiguous retries. Service contracts pass
  5/5 and Chromium UI passes 11/11 at 375 px on macOS and root Linux Docker.
  Disposable real API acceptance passes 1/1 for catalog-backed creation,
  exact-key receipt replay, one owner asset and 409 draft retention.
  Deployed-host acceptance remains open.
- Added Portfolio unit and price-source editing from the backend catalog. The
  version from the unit PATCH fences the source PATCH; a failed step reloads
  actual server state and reports possible partial success. Service contracts
  pass 7/7 and 375 px Chromium UI passes 6/6 on macOS and root Linux Docker.
  Real-API and deployed-host acceptance remain open.
- Added Portfolio asset rename and unused-asset delete with native-aligned
  validation, explicit delete confirmation, 409 recovery and owner isolation.
  Service contracts pass 6/6; browser checks pass 8/8 at 375 px on macOS and
  root Linux Docker. Real-API metadata and deployed-host UAT remain open.
- Added a protected-tag Chromium gate before web image build. The original
  four recurring and Portfolio owner/browser suites pass 23/23; correction and
  asset metadata pass 8/8 each; unit/source passes 6/6; catalog-first creation
  passes 11/11; trade settlement passes 13/13. All browser suites ran
  on macOS and root Linux Docker. The protected GitLab pipeline is still
  awaiting its first source tag.
- Added typed Portfolio trade-correction preview and commit calls, forwarding
  the caller's stable idempotency key. History rows now open replace/void
  editors with reviewed before/after state, frozen retry identity and owner
  isolation. Chromium acceptance passes 8/8 in macOS and root Linux Docker;
  disposable real API/PostgreSQL acceptance passes 1/1 for preview, replace,
  void, exact-key replay and zero wallet ledger side effects. Deployed-host
  acceptance remains open.
- Bound Portfolio loads, form state and write callbacks to the authenticated
  owner. A delayed old-owner response and a new-owner 401 cannot reveal the
  previous owner's assets; Chromium owner-switch acceptance passes 7/7. Added
  per-asset trade history with account-timezone dates and post-create readback;
  Chromium history acceptance passes 5/5.
- Matched the web recurring editor to native positive-integer input and
  same-item in-memory draft behavior. Owner switches, route leave and a
  successful save clear the relevant drafts; pending saves cannot submit twice.
  Local Chromium tests cover these states. Disposable real API and Chromium
  acceptance proves create, edit/pause/resume, exactly one due transaction and
  delete preserving that ledger row. Deployed-host acceptance remains open.
- Updated Vite, seroval and source-map-js to patched compatible versions and
  added a high-severity dependency audit to the protected web test job. A clean
  local install, audit, design tests and build pass. The web image serves root,
  deep links and assets on a disposable network; no production web rollout yet.
- Added web routes for obligations, credit ledger, notifications, bank import
  review, account API keys and Settings CSV export; restored account navigation
  to Months and added transaction search with shareable `?search=1` links.
- Fixed timezone update authorization and credit shell refresh after deletion.
  Fixed missing Bearer headers for Money Insider and all Portfolio requests.
  Assistant conversation pointers now use owner-and-server-scoped browser keys
  and are cleared on logout or account switch.
- Ordinary web transaction and transfer creates now reuse a stable request key
  when the same open form is retried after a network error. The form warns when
  the first write may have succeeded. Closing the form still loses this retry
  identity; durable offline writes remain open.
- Fixed a web refresh race where an old request could use or overwrite a newer
  account's session after an account switch or logout. Same-session concurrent
  requests still share one token refresh. This fix is unreleased.
- Added an unreleased, owner-bound sync capability client and browser wake
  controller as the first offline runtime foundation. They fail closed and do
  not yet send, queue or persist financial writes.
- Added an unreleased pure validator for keyed transaction and transfer create
  receipts. It verifies the owner, key, operation and returned ledger rows
  against the frozen request; no offline save path uses it yet.
- Added an unreleased browser IndexedDB outbox primitive for keyed ordinary
  and transfer creates, scoped by owner and API origin, with leases and auth
  holds. This storage slice is not connected to forms.
- Added an unreleased foreground sender that checks capabilities before a keyed
  POST and verifies the raw receipt before marking an outbox row applied. It
  has no form or lifecycle wiring yet.
- Prepared an immutable web image alongside API/worker in the one-tag GitLab
  promotion path and staged the ops route/deploy contract. No production web
  image or root route has been deployed yet.
- Checked focused tests, design/build gates and disposable browser flows.
  Financial offline writes, full mobile parity and deployed-host acceptance
  remain open; the PWA install gate alone does not imply offline financial use.

## App + Server: offline trips (parity S2) — 2026-12-02 (prod-0.0.5)

- Added (app): create, edit, delete, switch on/off and complete/reopen a trip with no connection. Each write is saved on the device in the encrypted outbox (new kinds `travel.create|update|delete|activate|deactivate|complete|reopen`) and sent in order when the network returns. The trip list, trip detail and the transaction form show the trip at once ("Chờ đồng bộ" badge); deleting a trip also unlinks its rows on screen. "+ Thêm sự kiện" in the transaction form works offline, and a queued transaction that uses a trip created offline is sent after that trip.
- Added (server): `POST /travel/events` accepts an optional `id` (UUID). Repeating the same create returns 200 with the stored trip (no second row); the same id with different fields, or an id owned by someone else, returns 409. `GET /sync/capabilities` lists the seven `travel.*` operations and the feature `travel_offline_v1`; the app queues trip writes only when it sees that feature, so older servers keep the online path.
- Changed (server): activating a completed trip now returns 409 `travel_event_completed` (was 400), so the app can tell it from a bad request.
- Conflicts: a trip deleted on another device turns a queued edit/switch into a conflict (code `TRAVEL_GONE`) with a plain message, and later writes to that trip wait; a delete of an already-deleted trip counts as done. A trip completed elsewhere turns a queued "bật" into a conflict (409) with a message to reopen it first. If a trip's create fails, queued transactions that use it wait instead of being sent to a missing trip; a failed trip edit does not hold them. Trip edits are last-writer-wins (trips have no row version).
- Checked: full backend suite on disposable PostgreSQL passes, including new tests for client ids (replay, 409, another owner, completed/reopen, delete twice) and the capability flag; 19 new native tests (projection, ordering/holds, sync order and conflicts, request shapes) pass. In the full native run 545 of 551 pass; the 6 failures are Keychain tests that fail with status -34018 because the run was unsigned (`CODE_SIGNING_ALLOWED=NO`), not caused by this change. Not checked: the screens on the simulator or a device in airplane mode; Swagger docs were not regenerated for the new `id` field.

## Server + App: audit fixes A08 (part), A11 (part), A12, A14 — 2026-12-02 (prod-0.0.5)

- Added (A12): ledger search matches category, note, "Với", place, wallet, jar and amount, ignores accents (including "đ"), and can be narrowed by type and category; a filter alone lists matching rows.
- Changed (A14): a balance adjustment can now be deleted (`DELETE /transactions/{id}`, also in the versioned/offline path and the detail screen); the balance returns to what it was because it is derived from the ledger. Editing stays refused. Adjustments still never count as report income or expense (canonical report rule), so there is no report switch. Bulk delete still skips adjustments.
- Added (A08, part): `DELETE /credit/wallets/{wallet_id}/entries/{transaction_id}` deletes a credit entry, or a card payment with both legs; MCP `credit.entry.delete` (135 tools). The credit book has "Xóa bút toán" (long-press, confirmed). Entries are not edited in place: delete and record again. Credit cards in recurring, bank import and transfers are not done.
- Added (A11, part): "Cài đặt" under Hỗ trợ with a daily spending reminder (local notification at a chosen time, generic text, cancelled at sign-out) and CSV export of the whole ledger (share sheet). Number/date format, week and month start, and PIN are not done.

## Server + App: audit fixes A04, A13, A15, A16, A17 — 2026-12-02 (prod-0.0.5)

- Added (A04, server): `GET /obligations?archived=true` lists archived debts with their repayment history; `DELETE /obligations/{id}/repayments/{transaction_id}` unlinks a repayment (the transaction stays in the ledger). MCP: `obligations.repayment.unlink`, `archived` on `obligations.list` (134 tools).
- Added (A04, app): "Ghi trả nợ"/"Ghi khoản được trả" records the money movement and links it in one step (two calls; if linking fails the message says the transaction exists and can be linked from "Gắn trả gốc"); repayment history on each debt with "Gỡ" (unlink, confirmed); "Xem khoản đã lưu trữ" shows archived debts and their history.
- Added (A13, part): long-press a ledger row, "Sao chép" opens a new transaction prefilled from it (dated now). Attachments on ledger rows are not done.
- Fixed (A15, part): a report analysis that failed or fell back to the built-in rules says why (no data, not enough evidence, AI service did not return a usable result). Tapping a push notification opens the notifications screen. Provider and worker outages are still not distinguished from other failures.
- Fixed (A16): "Xem báo cáo" from the ledger and from a wallet opens the report with that wallet (and the custom range's month).
- Fixed (A17, part): the asset detail shows how the price is obtained with a visible "Dùng giá tự động"/"Đổi nguồn giá" button, and the price status is in plain words. Non-gold assets remain manual (server limit); unit and source are still saved in two calls.

## App: audit fixes A02, A05, A06, A18 — 2026-12-02 (prod-0.0.5)

- Fixed (A02): assistant proposals to create, edit, delete or re-categorise a transaction, to transfer between wallets and to create or edit a category now show a confirmation card with the changes and a button; nothing is written before the owner presses it. Deleting is styled as destructive. Wallet and category names show as "đã chọn" because the proposal carries only ids.
- Fixed (A05): the savings report is reachable from the monthly report ("Báo cáo tiết kiệm").
- Fixed (A06): opening the app offline (or during a server outage) with an expired access token no longer signs the owner out; only a rejected refresh does.
- Fixed (A18): revoking an API key asks for confirmation first.
- Skipped on request: A07 (Google sign-in in the app).

## Server + App: wallet delete guard and trip detail — 2026-12-02 (prod-0.0.5)

- Fixed (data loss): deleting a wallet no longer erases its transactions. Migration 000060 changes the `transactions.wallet_id` foreign key to NO ACTION; `DELETE /wallets/{id}` returns 409 `WALLET_NOT_EMPTY` (with the count) while rows remain. The app shows that message and the confirm text says only empty wallets can be removed.
- Added (parity, travel): migration 000061 adds `travel_events.icon_key` and `completed_at`. `GET /travel/events` returns `spent_total` and `transaction_count`; new `GET /travel/events/{id}/transactions` (totals plus linked rows), `POST .../complete` and `.../reopen`. A completed trip is deactivated, cannot be activated and no longer auto-links new transactions. MCP catalog is 133 tools.
- Added (app): trip rows show spent total and count and open a trip detail with totals, day-grouped ledger, "Đánh dấu hoàn tất"/"Mở lại", edit and delete; completed trips have their own group. Older servers still work (new fields optional).
- Added: icon picker for trips (8 symbols, `icon_key`), `travel_event_id` filter on `GET /transactions` and `transactions.list`, completed trips hidden from the transaction form picker.
- Added: "+ Thêm sự kiện" in the transaction form trip picker (creates a trip and selects it; needs network); "Bật chế độ du lịch" switch on the travel screen: off deactivates every active trip, on activates the only open trip (asks to pick when there are several). The switch is client-side over the existing active flag; there is no server-side preference.
- Offline trip writes: see "Offline trips" below.
- Checked: full backend suite on disposable PostgreSQL and Redis passes; new PostgreSQL tests for the wallet guard and the trip ledger.

## App: "Với", place and reminder; release checks — 2026-12-02 (prod-0.0.4)

- Added (parity P06, part): under "Thêm chi tiết" the transaction form has "Với" (comma-separated names), "Địa điểm" (text) and "Nhắc nhở" (suggested 08:00 in seven days). The detail screen lists them. The rows appear only when the server advertises `transaction_details_v1`. Untouched values are not sent; cleared ones are sent as empty.
- Added: reminders are local notifications with generic text, rebuilt when the ledger tab loads and cancelled at sign-out. A reminder created on another device is scheduled only after this app loads the ledger. Delivery on a physical device was not checked.
- Server: an empty `remind_at` clears the reminder.
- Fixed: CI and rollout preflight still expected migration 58 after migration 000059 was added.
- Fixed: `GET /budgets` takes an injectable clock; the budget series test failed only because it used the real date. The advisor revocation test expected the run readback to expose `credential_kind`, which the API keeps private; revocation itself behaved correctly.
- Checked: full backend suite on disposable PostgreSQL and Redis, no failures (17 tests skipped that need a live provider, external service or private data); 529 native unit tests and the add-transaction form UI test; on the simulator, creating a transaction with names and a reminder, then removing the reminder, with the stored values read back. Place entry, offline save of details and other UI tests were not exercised.

## Finance Assistant: jar proposal without a month — 2026-12-02 (prod-0.0.4)

- Changed: "Tạo hũ … mỗi tháng" or any jar request without a month now prepares a confirmation card for the current account month instead of asking which month. The card shows the month; confirming still writes only that month, and later months start from it. Likely cause of feedback f6950738 (not confirmed on production).
- Added: `TestLiveAdvisorReliabilityMatrix`, a live run of the 31 synthetic reliability prompts; results in `evals/finance-assistant/README.md`. The jar case went from failing on all four tested models to passing twice on DeepSeek-V4.1-Flash; the 13 older live cases pass.
- Checked: usecase and HTTP tests (604) pass. Not checked: the app card on a device, production.

## Transaction details on the server (parity S1) — 2026-12-02 (prod-0.0.4)

- Added: migration `000059`; ordinary transactions accept `with` (up to 10 names), `location_label` (text, up to 200 characters, never coordinates) and `remind_at`. On edit an omitted field is kept and `null` clears it, so the installed app does not erase them. Transfers, adjustments and credit rows do not take them.
- Added: `GET /api/v1/sync/capabilities` lists `features: ["transaction_details_v1"]`.
- These fields are not sent to the AI assistant (its transaction view does not include them); MCP tools return them to the owner's agent.
- Checked: unit and PostgreSQL integration tests, migration down and repeated up on a disposable database, unchanged receipt hashes, `go vet ./...`, full backend tests (only the two known failing groups). Not done: app UI, local reminders, staging, production.

## Docs: server parity decisions settled — 2026-12-02 (no code change)

- Decisions D1–D9 of the server parity design were settled as recommended; ADR-031 (debt as ledger transaction) is accepted. Nothing is implemented.

## MCP M0: agent guidance and safe retries — 2026-12-02 (prod-0.0.4)

- Added: server instructions, four guide resources, a title, description, annotations and field descriptions on all 130 tools; server version `2.0.0`.
- Added: an `idempotency_key` tool argument; `_meta.idempotency_key` still works.
- Fixed: over MCP, a repeated balance adjustment, transaction edit, delete or travel link with one key is applied once. Before, the key was ignored. Retrying such a write through REST without `Mutation-Contract: 2` still applies it again.
- Added: `GET /api/v1/transactions` filtering and cursor paging (`from`, `to`, `wallet_id`, `category_id`, `type`, `limit`, `cursor`). Without them the response is unchanged.
- **Breaking for MCP clients only:** adjustment, versioned edit/delete and transfer edit/delete need a key; all but adjustment also need `expected_version`; edits must send every field they keep. These calls answer `200` with `meta.mutation`. `transactions.list` returns 100 rows by default.
- Checked: `go vet ./...`; full backend tests on a disposable PostgreSQL and Redis. Six results still fail, in two groups that also failed before this change: `TestBudgetSeriesRealHTTPJWTAPIKeyIsolationAndConcurrentList` and `TestMCPAuthAdvisorAsyncRevocationStopsProviderToolAndPersistence` (with four subtests). Not run: a real agent client, staging, production. Release depends on committing and releasing local-first phases 0–1 first.

## Docs: parity server and MCP design, MCP write hazards — 2026-12-02 (no code change)

- Added draft designs for the server and MCP parity work and proposed ADR-031; nothing is approved or implemented.
- The MCP agent guide now lists current write hazards (ignored idempotency keys on adjustment and ordinary update/delete, replace semantics of `transactions.update`) and the two missing required-key operations.

## Money Lover parity: ledger periods, overview, menus, wallet form — 2026-12-01 (prod-0.0.4)

- Changed (P13): the ledger opens on months with a scrolling period rail (previously weeks with "Theo tuần / Tùy chọn"). "Khoảng thời gian" offers day, week, month, quarter, year, all and custom. As before, the first load lands on the latest period that has rows. Month boundaries are calendar months; a custom month start day is not supported.
- Changed (P12): Tổng quan has a search button (opens ledger search), a "Chi tiêu nhiều nhất" card (week/month, top three categories; computed in the app from loaded transactions, excluding transfers, adjustments and rows excluded from reports), wallet action "Xem tất cả", and the order wallets, insider, report, top spending, recent, then MyPocket's month summary.
- Changed (P14): "Tải lại giao dịch" is now "Đồng bộ ví" (same reload action).
- Changed (P19): the Account menu follows the reference order without section titles; MyPocket-only features come after the shared ones. Labels such as "Danh mục" were not renamed.
- Changed (P16, partial): statement and payment day are picked from 1–31 instead of typed; "Không tính vào tổng" replaces the Có/Không selector. Members and archiving are not implemented.
- Checked: 522 native unit tests. On the simulator: overview order and search, the period sheet, month and quarter rails, the account menu, the add-wallet form. Not exercised: other period kinds, custom range, top spending with current data, credit day pickers. UI tests that tap "Theo tuần" or old menu positions were not updated or run.

## Money Lover parity: tabs, report flag, adjustment, transfer detail — 2026-12-01 (prod-0.0.4)

- Changed: the third tab is now Ngân sách (P01); the Account menu no longer lists budgets. Reports open over the current screen with a back button, from the ledger, the three report cards on Tổng quan (which previously opened the month screen) and the `reports` route.
- Changed (P07): the checkbox reads "Không tính vào báo cáo", off by default; stored data is unchanged.
- Changed (P08): balance adjustment is wallet plus one prefilled "Nhập số dư hiện tại của ví"; the recorded-balance row, the increase/decrease preview and the reason field were removed (adjustments are now saved without a note). The reference app's report-exclusion switch is not shown because the server always excludes adjustments.
- Added (P15): a transfer's detail shows its other leg when the ledger has it loaded.
- Checked: 519 native unit tests. On the simulator: the new tab, Reports opened from the monthly report card and closed, and the prefilled adjustment form (not saved). Not exercised: the report flag, the related-transfer section (fixture has one wallet), the other report entry points and routes. Most UI tests were not run; some still expect the old navigation.

## Calculator keypad is the amount keyboard (parity P02/P03) — 2026-12-01 (prod-0.0.4)

- Changed: every VND amount field now opens one shared calculator keypad in place of the system number pad (C, four operators, backspace, 000, a tall "Xong" key that becomes "=" while a calculation is pending). The expression shows in the field itself. A new transaction opens with the keypad up. The separate calculator sheet, its button (invisible, because the `calculator` icon name does not exist) and the "±" key are gone; the balance adjustment accepts a leading minus.
- Money safety: while a calculation is pending the field publishes no amount, so saving is refused. Leaving the field evaluates it; if it cannot be evaluated to a whole number (non-negative outside balance adjustment) nothing is published. Hardware keys extend a pending calculation instead of flattening it.
- Not matched yet: Money Lover's amount suggestion chips (their ranking rule is unknown). "," is present for layout only because VND amounts are whole numbers.
- Checked: 519 native unit tests and the UI test `testAddTransactionUsesStitchFormBaseControls` pass. On the local fixture, saving "5.000+2.000" while pending was refused; after "=", a 7.000 expense was saved. Other forms with amount fields and a physical device were not exercised.

## Balance adjustment accepts an overdrawn actual balance — 2026-12-01 (prod-0.0.4)

- Superseded the same day by the calculator keypad above: the "±" key described here no longer exists.

- Added: the adjustment amount keyboard has a "±" key; the minus shows on the amount itself, and the field starts negative when the recorded balance is negative. The field's calculator accepts a negative result. Other amount fields stay non-negative. A first version used a checkbox, which the owner rejected as odd UX; it was removed. No server change: the app still sends a positive difference and a direction.
- Checked: 516 native unit tests pass. On the local fixture, "±" then 250000 saved one 9.780.000 decrease (9.530.000 → −250.000); reopening showed the leading minus. The calculator path was covered by unit tests only: its button did not appear on the simulator. UI tests, wallet switching and the offline queue path were not exercised.

## Typing no longer loses characters; adjustment takes the real balance — 2026-12-01 (prod-0.0.4)

- Fixed: the large amount field dropped keys during fast typing (`123456789` was kept as `12345`). A late SwiftUI update rewrote the field to add separators while keys were in flight; grouping now happens while handling each key. Reproduced on the simulator with temporary logging; a unit test failed before the fix.
- Fixed: the note/reason sheet dropped characters (`kiem ke vi 0123456789` became `kiem ke vi 0`). Its draft now lives inside the sheet. The debt counterparty sheet uses the same component (changed after the last simulator pass; not exercised).
- Fixed: bottom sheets had edge-to-edge footer buttons and clipped input outlines.
- Changed: balance adjustment asks for the wallet's actual balance and records the difference; direction is no longer chosen by hand. One adjustment was saved on the local fixture: 9.530.000 → 9.000.000 with one 530.000 decrease.
- Limits: the difference is computed from the balance the app shows. If the server balance differs (another device, stale cache), the result will not equal the entered number; an atomic server-side target balance is not implemented. A negative actual balance could not be entered at this point (see the entry above). The same late-update pattern has not been audited in other sheets. Old app builds on devices still have the typing bugs. 513 native unit tests pass; UI tests were not run.

## Transfer and balance adjustment forms — 2026-12-01 (prod-0.0.4)

- Changed: both use the shared editor scaffold and grouped rows like adding a transaction, and open above the tab bar. Transaction note, transfer note and adjustment reason share one row component (`MPTextSheetRow`).
- Checked on the simulator: one transfer saved and produced its pair of ledger rows. Saving an adjustment, editing a transfer and the wallet-detail entry point were not exercised. UI tests that type into the old transfer fields were not updated or run.
- Open: text typed by the simulator tool lost trailing characters in the note and amount fields (`123456` showed `1.234`). Not yet known whether the tool or the app drops them.

## One entry to reports — 2026-12-01 (prod-0.0.4)

- Removed the "Báo cáo" row from the account menu; it opened the same screen as the report tab. "Xem báo cáo" on the ledger now switches to that tab. Six UI-test steps still look for the removed row and need updating.

## Wallet pickers — 2026-12-01 (prod-0.0.4)

- Changed: screens filter by wallet with one full-width control (`MPWalletScopeSelector`), and forms choose a wallet with one field (`MPWalletField`), outlined like neighbouring inputs. On the report tab the filter moved above the period card. Bank notification review no longer uses system pickers.

## BTMH gold buy price — 2026-12-01 (prod-0.0.4)

- Fixed: the BTMH 24K buy price came from the page's chart history instead of the listed price. The parser now reads only the visible buy column and refuses the poll if the table's header, unit, column order or price format changes.

## Debt entry tab and icons — 2026-12-01 (prod-0.0.4)

- Changed: the debt tab uses the same rows as the expense and income tabs; the due date is picked from a calendar instead of typed; its save button names the debt.
- Fixed: category icons were blank in shared form rows; in the account menu the month and bank-notification icons were tiny and the debt-book icon was missing.
- Native unit target: 510 tests pass. UI tests were not run; saving a debt from the new tab was not exercised end to end.

## Duplicate credit entries and card payments — 2026-11-27 (prod-0.0.4)

- Fixed: repeating a credit entry or card payment created a second ledger event. The server now commits a replay receipt with the write.
- Fixed: the app made a new key and timestamp on every press; it now keeps both until a definite answer (24 hours at most), across restarts, and says when the entry was already recorded.
- Both server and app must be updated for the app's retries to be protected.

## Offline edits and deletes, phases 0–1 — 2026-11-27 (prod-0.0.4)

- Server: `Mutation-Contract: 2` for replay-safe, version-checked transaction, transfer, travel-link and adjustment writes; client identifiers on keyed creates; travel changes now bump the transaction version.
- Native: those writes are queued durably when the server advertises support; screens show provisional balances; dependent changes wait behind a conflict; the owner can keep the server copy or apply theirs again. A reload requested during a running read is no longer dropped.
- Native: full-width Overview and Transactions headers.

## Native local-first and UI pass — 2026-11-26 (prod-0.0.4)

- Fixed the main-thread stall caused by re-filtering the ledger and creating a date formatter per row on every render.
- Screens paint the encrypted device copy before the server read; new transactions appear in the ledger while still queued; several deletes and toggles apply at once and roll back on failure. Offline durability is unchanged: only transaction and transfer creates use the outbox.
- Redesigned `Tài sản tích lũy`; added skeleton loading, press feedback, readable chart axes, a compact cashflow summary and sync status; removed the inactive Overview search button.

## Unreleased — GitLab CI/CD preparation, 2026-11-19

## prod-0.0.4 — Money Lover parity server work, MCP agent contract, safe retries, 2026-12-02

Everything below marked `(prod-0.0.4)` ships in this tag. Database: migration 000059 (additive columns on `transactions`; schema 58 → 59).

- **Server:** transactions store "Với", a place label and a reminder time (`transaction_details_v1`); `GET /transactions` gains filtering and paging; credit entry and payment writes replay safely; edits, deletes, transfers and balance adjustments honour `Mutation-Contract: 2` receipts.
- **MCP:** server version 2.0.0 with instructions, guide resources, documented tools and an `idempotency_key` argument. **Breaking for MCP clients only:** adjustment, versioned edit/delete and transfer edit/delete need a key and `expected_version`; they answer 200 with `meta.mutation`; `transactions.list` returns 100 rows by default.
- **Assistant:** a jar request without a month proposes the current account month.
- **Native app:** local-first writes, Money Lover parity screens and the new detail fields are in the iOS source; the App Store/device install is a separate step and not part of this tag.

## prod-0.0.3 — Portfolio correction read-model, 2026-11-27

- Apply immutable trade replace/void revisions before returning portfolio
  history or calculating summary positions.
- Validate future buy/sell inventory against the same effective revised
  history, preventing a sell after a void or quantity reduction.
- Preserve source audit rows, owner scope, public routes and migration 58; the
  existing correction becomes visible after deployment without another write.
- Released through protected source tag `prod-0.0.3`, app pipeline `#147`, and
  generated `mypocket-prod-0.0.3` ops pipeline `#148`. API and worker run the
  promoted immutable digest at 1/1; schema 58, public health and OpenAPI passed.
  Authenticated read-only production reads now return the corrected gold trade
  at 17,110,000 VND per chi, fee 0 and cost basis 85,550,000 VND.

## prod-0.0.2 — VM100 delivery, 2026-11-19

- Publish the shared MyPocket API and worker image from a protected source
  tag on the current `main` tip. The protected `homelab-ops` receipt
  validates, applies declared migration, deploys and verifies production.
- Package the IANA timezone archive bundled with Go. This removes the
  Alpine package-index dependency from the production build.
- Verified API and worker at one replica each, clean schema 58, and the
  existing public health and OpenAPI routes. [Ops receipt](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/104)

## Unreleased — Portfolio wallet settlement, 2026-11-17

- Add migration `000057_portfolio_trade_wallet_settlement` and generated
  OpenAPI schemas for optional `settlement` on new portfolio trades.
- Create principal and fee wallet rows atomically with an opt-in trade and
  expose the generated transaction link in portfolio responses.
- Guard ordinary edits/deletes of linked rows and keep portfolio replace/void
  corrections synchronized with the linked cash rows.
- Add native wallet/category selectors and independent report-inclusion toggles;
  historical trades remain portfolio-only.

## Unreleased — Travel event wallet scope, 2026-11-17

- Restore multiple active Travel Mode events with all-wallet or single-wallet
  scope, matching the supplied native screens.
- Add migration `000056_travel_wallet_scope` and expose optional `wallet_id` in
  REST/OpenAPI and native models.
- Auto-link ordinary transactions only when exactly one active event applies;
  reject explicit wallet mismatches and preserve existing links on toggles.
- Group native events into `ĐANG ÁP DỤNG` and `ĐÃ KẾT THÚC` sections with wallet
  scope selection.
- Release preflight and the protected promotion manifest now target migration
  `000056`; the historical `1.3.24` obligations release remains pinned to
  `000055`.

## Unreleased — Native debt card, 2026-11-16

- Restore the legacy three-way transaction card with a wallet-neutral Vay/Nợ
  form for borrowed/lent principal, counterparty, due date and note.
- Add owner-scoped obligation API models and the native create client call.
- Add the review-first bank-notification App Intent with deterministic retry
  identity; Apple Pay ingestion remains out of scope and physical-device
  delivery/locked-device UAT remains a release gate.
- Add the Account `Sổ nợ` screen with active obligation readback and a guarded
  principal-repayment link picker for existing ordinary transactions.

## Unreleased — Event-driven assistant runtime, 2026-11-11

- Replace the assistant worker's fixed 30-second sleep with transactional
  PostgreSQL `LISTEN/NOTIFY` wake-up and a bounded recovery scan.
- Preserve native finance tool call/result pairing, suppress repeated reads in
  one turn and finalize from already fetched data when the call budget is hit.
- Add context-budget compaction with checkpoint summaries and a retained recent
  tail while keeping the complete PostgreSQL transcript and owner memory
  separate.
- Add best-effort Telegram typing heartbeat and explicit context/runtime config.

## Unreleased — External Finance Assistant and Telegram adapters, 2026-11-10

- Add a private Python/FastAPI service using LangGraph, LangMem and PostgreSQL
  for durable owner memory, channel-specific history, dreaming candidates and
  opaque per-owner Markdown workspaces.
- Keep the native `/api/v1/ai/advisor/*` facade. MyPocket verifies the owner,
  signs short-lived service assertions and issues revocable exact-operation
  delegated credentials; iOS never receives provider credentials.
- Add multiple Telegram adapters per owner with one-time bot-token entry,
  encrypted storage, Bot API validation, secret-token webhooks, expiring
  single-use pairing and adapter revocation.
- Add native adapter management and preserve rich `metric_group`,
  `wallet_balances` and `transaction_list` parts in app history. Telegram uses a
  text projection and does not share its transcript with the app.
- The new runtime is read-only for financial data. Existing Go-owned action
  confirmation remains unchanged; reserved `action_drafts` schema is not a
  shipped capability.
- Add durable app-run intake with encrypted per-run delegation, idempotent
  acknowledgement, worker leasing/retry, restart recovery and cooperative
  queued/running cancellation.
- Add a bounded model-selected read-tool loop for `home`, `wallets`,
  `transactions`, `budgets` and `jars`. Owner identity and delegation stay
  service-owned; unknown/write calls fail before HTTP and capability discovery
  remains explicitly read-only. Transport/JSON failures become safe unavailable
  context; per-round, per-turn, prompt, rich-part and whole-turn deadline bounds
  prevent a model batch from escaping the durable worker lease.
- Correct the provider prompt so an explicit remember request is acknowledged as
  durable service memory instead of falsely claiming memory is unavailable.
- Completion evidence: controller HTTP 316 tests, Python 53 tests without
  PostgreSQL and 54 with PostgreSQL 17, focused iPhone 16 model tests, native
  guards, plus a disposable checksum-verified database/workspace restore drill.
  `prod-1.3.21` pipelines `#888`/`#890`, deploy/production verification and
  production Telegram read-tool, memory-recall and truthful acknowledgement E2E
  passed. Owner bot-token rotation remains pending.

## Unreleased — Borrowing and lending obligations, 2026-11-10

- Extend native `Sổ nợ` with optimistic-concurrency edit and explicit archive
  actions over the existing obligation API. Archive retains repayment history;
  interest remains intentionally outside this release slice.

- Add an owner-scoped obligation ledger for borrowed/lent principal,
  counterparty, due date, notes, derived repaid/remaining amounts and
  optimistic version updates/archive.
- Link existing ordinary transactions as principal repayments without changing
  their amount, wallet, category, jar or report inclusion; reject wrong
  direction, special ledger rows, reuse and overpayment.
- Keep those invariants atomic after linking: transaction edits that would
  reverse repayment direction or overpay principal return a conflict, and debt
  direction cannot change while repayment links exist.
- Publish five authenticated REST/OpenAPI routes and five matching MCP tools;
  the owner catalog now contains 121 operations. Migration `000055` is additive.
- Native UI, Assistant proposal flow and interest/report classification remain
  open; the backend slice is included in the next production release candidate.

## Unreleased — MCP owner API parity, 2026-11-07

- Expose all 116 authenticated owner operations through MCP with the same owner
  authority as JWT and `mpk_` API-key REST calls.
- Add report snapshot queries, durable advisor entry/action contracts, portfolio
  catalog/unit/price-source operations, and the `transactions.list` `jar_id`
  filter to MCP discovery and dispatch.
- Keep only non-owner credential, public, service-token, and MCP transport routes
  outside the tool catalog. Production rollout and authenticated live probes are
  still separate gates.

## Unreleased — Jars as wallet-style plan cards and local-first native app, 2026-11-04

- Jars (Hũ) stay one optional dimension on an ordinary expense and are shown like wallet cards with a cumulative
  "Còn có thể chi" plan figure, an always-present "Chưa phân bổ" card, a reconciliation line against the wallets that count
  toward the total, and a jar detail screen. Monthly targets are kept; the figure is a plan, never labelled a balance
  ([ADR-029](../decisions/ADR-029-jar-cumulative-plan-presentation.md)). Transactions can be filtered by jar
  (`GET /transactions?jar_id=`); `GET /jars?month=` gains additive cumulative fields; `PUT /jars/{id}/months/{month}`
  now upserts for an owned jar.
- The Finance Assistant can propose jar assignments from notes, categories and similar past transactions through a
  confirmation card (`propose_assign_jar`); it never writes by itself. A deterministic suggester and a server-built
  fallback card cover provider failures, and leaked tool markup or JSON is removed from assistant text.
- Native app is local-first: kept-alive tabs, an encrypted read-through cache, an encrypted per-server outbox with
  optimistic updates and rollback, and a background-write banner, so tab switches show no blocking loader and saves close
  at once instead of waiting for the network.
- Fix: the hidden `jar_context` handoff part no longer renders as a raw `id/version/amount` card in the Assistant thread.
- Verification: backend `go test ./...` passes; native unit 478/478; simulator `LocalFirstRuntimeTests` 14/14.
  Not measured: a physical iPhone (owner declined an install) and the owner's real notes (synthetic benchmark only:
  32 notes, 0 wrong proposals). See the [validation matrix](../work/VALIDATION_MATRIX.md).

## Unreleased — Evidence-backed report findings, 2026-11-02

- Use canonical budget periods/carryover and exact evidence targets, including
  overlapping weekly budgets. Filter Assistant budget results before display.
- Replace generic saved prose with distinct typed findings, server-rendered
  claims, truthful provider/fallback provenance, exact transaction actions and
  scoped follow-up. Preserve historical payloads and saved-analysis reuse across
  day/week views without rewriting persisted evidence.
- Stop weekly series at the final partial-day endpoint. Return `[]` for empty
  successful Assistant message history to preserve native array decoding.
- Local [slice accepted by owner](../work/tickets/REPORTS-AI-USEFULNESS-20261102-DETAIL_DESIGN.md) (done).
  Native 123+5 and targeted backend checks pass; weekly and empty-history
  regressions pass. Three final source reviews and three weekly reviews pass.
  Live November/October findings, exact drilldown and fullscreen follow-up were
  observed. The optional follow-up transaction card remains overbroad, and full
  backend/web checks are not green; both are tracked as backlog follow-ups. No new
  migration, production deployment or merge. [Evidence and limits](../work/VALIDATION_MATRIX.md).

## Local development — Rich product fixtures, 2026-11-02

- Add a resumable, loopback-only seed script for January–November manual review:
  transactions, goals, jars, budgets, recurring, credit, travel and gold portfolios.
  Preserve existing data and reconcile portfolio funding through separate cashflows.
- Install the signed simulator candidate with local API and transaction draft
  protection. This is an owner review build, not a production release.

## Unreleased — Ordinary transaction draft safety, 2026-11-02

- Confirm discarding changed ordinary transaction drafts on Cancel or switching
  to AI; “Tiếp tục nhập” retains the draft. Prevent swipe dismissal while dirty
  or saving.
- Keep validation/save errors beside the pinned Save action and show “Đang lưu…”
  while saving. Disable shared editor footer actions while busy and support an
  optional confirmation cancel label without changing existing defaults.
- Local candidate [in review](../work/tickets/TRANSACTION-DRAFT-SAFETY-20261102-DETAIL_DESIGN.md):
  build-for-testing passes; two UI scenarios compile but were not executed.
  Runtime UAT remains open. The MainTabView base-guard failure recorded at that
  checkpoint was superseded by the report-findings shared-wrapper correction
  and passing native base guard; this does not close draft-safety runtime UAT.
  This entry is not a release or a claim of complete transaction/product acceptance.

## Unreleased — Reports/Insider visual reporting and saved analysis

- Replace the transaction-list-heavy report with shared native cumulative,
  category-distribution and contributor charts backed by server aggregates.
- Bind category, contributor and Insider evidence to opaque snapshot targets so
  drill-down uses the same scope and revision as the displayed report.
- Restore retained AI analysis by scope without calling the provider on screen
  open; separate active/completed states, fingerprint reuse, retention and cache
  expiry. This remains a local candidate; provider/device/production gates are open.

## Unreleased — Assistant correction

- Fix create/update Assistant confirmations failing when PostgreSQL receives
  proposal parts as a record instead of serialized JSONB.
- Preserve applied/rejected proposal state after chat reload so completed cards
  cannot be confirmed again.
- Present jar months and Assistant data-source labels in user-facing language;
  hide IANA timezone and internal source identifiers.

## 1.3.0 build 7 — 2026-11-01

- Add privacy-safe per-file AI attachment diagnostics to process/recovery
  responses and native AI Entry review, including mixed-success OCR states
  without exposing document contents or provider errors.
- Connect the worker to real APNs token-authenticated transport and the durable
  `push_deliveries` queue with ES256 signing, bounded Retry-After handling,
  lease fencing and stale-token revocation. APNs remains disabled by default;
  live Apple/device acceptance is not claimed.
- Ship the unified Assistant, compact shared native typography/density bases,
  reports/insider drilldown, accumulated-asset units and price-source UI, and
  the bundled Phosphor icon catalog fallback from the reviewed native candidate.
- Native metadata advances to build 7; production API/worker rollout and
  simulator plus paired iPhone installation/launch are recorded in the
  versioned release note.

[Release note](REL-1.3.0-20261101.md).

## 1.3.0 build 6 follow-up — 2026-10-29

- Move the native Feedback trigger into a transparent floating overlay so it no
  longer reserves a 60pt content lane or shortens route content.
- Keep the existing lower-trailing position, capture/feedback-sheet hiding, and
  keyboard visibility behavior; no API, schema, finance flow, or production
  feedback status changes.

[Release note](REL-1.3.0-20261029.md).

## 1.3.0 release candidate — 2026-10-27

- Add review-only XLSX financial ingestion with bounded passive OOXML parsing, stable source-row identity and deterministic ownership of date, amount, direction, currency and reference.
- Enrich structured rows in bounded 25-row model batches while rejecting missing, duplicate or foreign source IDs; identical source rows remain distinct.
- Reject mixed XLSX and OCR-backed files in one request, active workbook content, unsafe archives and ambiguous financial rows before provider work.
- Advertise XLSX through HTTP/MCP contracts and a separate `structured_files_configured` capability. The private configured-provider gate preserved 118/118 XLSX source rows and reduced the bounded three-source run from 110.97 s to about 60 s; production deployment remains open.
- Keep PDF/OCR extraction review-only. The strict private gate reproduced 33 proposals for 31 October rows and prompt tightening did not restore source/date parity, so exact financial import is supported only for structured XLSX in this candidate.
- Complete the native Money Lover/REA reference redesign across the shell, daily ledger, wallets, organization, planning/reports and MyPocket extensions using shared tokens and surfaces. Integrated signed units pass 422/422 and the Release warnings-as-errors build passes; physical owner UAT remains open.
- Harden one-time API-key display: ordinary iOS text selection is disabled, the explicit local-only clipboard expires after five minutes, and Home/background remasks the secret. The API-backed simulator regression covers reveal, copy, background, revoke and reopen.

[Release note](REL-1.3.0-20261027.md).

## October import and feedback candidate — unreleased (2026-10-26)

- Fixed five reviewed native behaviors: one-time API secrets remask when the app
  leaves foreground, goal-wallet selection changes detail reliably, pasted
  grouped VND values retain canonical drafts, portfolio privacy is announced
  correctly to VoiceOver, and transaction signs use one shared policy.
- Added bounded native basic search to the ordinary aggregate/basic transaction
  ledger. It matches already-loaded confirmed rows by category name or note;
  the wallet+period cashflow summary remains unfiltered, and no API, pending
  queue, production data or deployment behavior changed. Small-phone,
  large-text and physical-owner UAT remain release gates.
- Reconciled and imported 72 missing October Techcombank bank/card entries for
  the owner; created a separate long-term savings wallet with a non-reporting
  10,000,000 VND transfer. This is a production data operation, not an app
  release; ambiguous source rows remain held for owner review.
- Local AI-entry PDF candidate keeps unknown dates blank, prevents unverified
  foreign amounts from becoming VND, and preserves separate identical rows.
  No production model behavior changes until a controlled backend release.
- Local native candidate shows distinct AI review cards with visible dates and
  moves the Feedback trigger into a fixed dock so it does not cover review
  actions. Transaction-list wallet-label and duplicate-notification feedback
  received focused regressions; current source already matches those reports.
- Physical-device acceptance, production deployment, and owner feedback
  resolution remain open. [Evidence](../work/audits/FEEDBACK-UNRESOLVED-UAT-20261020.md).

## 1.2.1 — 2026-10-20

- Fix Advisor proposal/context/evidence/repair/reaper integration.
- Recover invalid search-range arguments within existing bounds.
- Keep migration 41 compatible with old API writers during rollout.
- Native build 1.2.1 (4) includes run observer; Swagger version corrected.
  [Release evidence](REL-1.2.1-20261020.md).
- Production API and worker deployed with migration 000041; financial checksums
  were unchanged and the API-only web topology was preserved.
- Signed iPhone build 1.2.1 (4) installed and launched. Full device UAT,
  Face ID, offline and Mobile MCP/WDA acceptance remain separate gates.

## Finance Assistant reliability — unreleased (2026-10-20)

- Review correction: enforce run-local proposal snapshots inside the actual
  orchestrator, load/revalidate continuation references, enforce context and
  transcript byte limits, pair repair tool results, retain terminal completion
  after the finance-tool budget and derive final labels/help from server data.
- Recheck renewed leases under the reaper lock. Reject duplicate evidence call
  identities instead of entering a collision loop. Dataset schema checks are
  explicitly separate from live-model quality acceptance.

- Add owner-scoped category catalog/version snapshots for advisor tools.
- Add migration 000041 runtime deadlines, lease fencing, independent reaping
  and atomic assistant completion with replay-safe receipts.
- Bound advisor context to visible UTF-8 text plus validated references, and add
  optional typed `finish_answer` evidence rendering so server-owned facts supply
  financial values.
- Add typed money/count/version facts for comparison, transaction, wallet,
  budget, goal, jar and search cards; invalid finals get one bounded repair and
  then a card-only fallback.
- Add native run observation metadata and reconnect polling without a fixed
  iteration cutoff.
- Feature flags `AI_ADVISOR_RUN_LEASES_ENABLED` and
  `AI_ADVISOR_GROUNDING_ENABLED` default to false. This local candidate is not
  silently enabled by this release; integrated/live/device limits remain
  documented in the release evidence.

## Planning documentation — 2026-10-20 (not a release)

- Add the [Finance Assistant reliability spec](../superpowers/specs/2026-10-20-advisor-reliability-design.md)
  and [seven-task implementation plan](../superpowers/plans/2026-10-20-advisor-reliability.md).
  The proposal covers resource versions, recoverable runs, atomic completion,
  native observation, bounded context and financial grounding. No product code,
  public runtime API, schema, model configuration or release artifact changes.

## 1.2.0 — 2026-10-20

- Harden Finance Assistant transaction updates so an omitted jar keeps its
  existing assignment; recategorization and update confirmations use the same
  owner-scoped dependency set and replay protections.
- Normalize and bound model usage metadata per provider call, preserving
  latency/token diagnostics without accepting arbitrary provider payloads.
- Prevent native Assistant and AI-entry races with stable request IDs,
  double-submit guards, stale-poll cancellation and per-proposal save locks.
- Add the official-SDK `/api/v1/mcp` integration surface with 101 authenticated
  same-owner operations and JWT/API-key authority parity.
- Publish the Finance Assistant quality fixtures, live-loop opt-in probes,
  native build handoff, API/MCP references and feedback traceability evidence.
- Reconcile the Account-root Add regression with the approved UI contract:
  Account root retains Add; child routes and Assistant hide it.
- Native release metadata is now `1.2.0 (3)`. This source release does not by
  itself claim production deployment, physical Face ID/APNs acceptance or
  owner resolution of production feedback.
- Production feedback audit: 11 historical unresolved reports are covered by
  deterministic local evidence, six still require real device/provider/data
  UAT, and portfolio correction remains a product/accounting contract gap.
  Two new reports remain open: automatic cleanup scheduling for transient
  AI-entry attachments and reuse of the canonical transaction card for each
  extracted proposal.

## MCP/API parity — 2026-10-20 (unreleased)

- Add `/api/v1/mcp` with the official Go SDK v1.8.0, stateless Streamable HTTP
  JSON responses and authenticated discovery of 101 named user-operation tools.
  JWT and API-key callers retain equal same-owner authority without scopes.
- Dispatch ordinary writes through canonical REST validation, receipts and CAS.
  Assistant prepared actions retain their existing explicit confirmation flow.
- Preserve async handles, finite advisor event replay, bounded AI-entry
  multipart uploads and ephemeral attachment resource links with REST fallback.
- Include optional PNG feedback screenshots (up to 1 MiB), successful screenshot
  resource links and durable category-create replay receipts. Preserve feedback
  domain events through bounded MCP audit queues; a stalled audit sink no longer
  holds MCP advisor/feedback responses. Direct REST audit behavior is preserved.
- Publish authenticated OpenAPI transport metadata and the
  [human/agent integration contract](../ai/mcp-api-parity.md), including the
  19 classified non-tool entries, errors, limits, credential lifecycle and
  audit privacy. [ADR-025](../decisions/ADR-025-mcp-api-parity.md).
- Local route, discovery and documentation contracts are checked separately
  from staging, production, provider and device acceptance. No rollout is
  performed by this change.

## AI Assistant knowledge/context — 2026-10-20 (unreleased)

- Expanded the source-controlled Finance Assistant handbook and product-help
  catalog to cover the maintained native navigation and supported proposal
  boundaries, including explicit unsupported feature boundaries.
- Added account-local “today” context with deterministic timezone tests. Missing
  or invalid account timezones fail closed instead of guessing relative dates.
- Preserved the 12-message visible-text limit and no-hidden-memory rule; no API,
  provider, database or vector/RAG infrastructure changed.
- Verification: `go test ./internal/usecase -run 'Advisor|AIEval' -count=1`.

## Native Release build — 2026-10-20

- Reconciled the populated API-backed native UI fixture: 5/5 simulator tests
  pass against disposable PostgreSQL/Redis data, including weekly ledger,
  report trend/insider cards, savings transfer-versus-surplus and
  overview→ledger→wallet transaction parity.
- Release configuration was built with the production API base URL, signed
  with the configured Apple Development profile, installed and launched on
  the paired iPhone 15 Plus. Physical touch, Face ID and manual visual UAT
  remain separate gates because the device was locked during automation.

## Backlog hardening build — 2026-10-20 (unreleased)

- Added native portfolio trade-correction review UI using shared overflow,
  editor, preview and confirmation components. Corrections remain immutable,
  require a reason, asset-version check and idempotency key.
- Hardened Finance Assistant provider failures to stable `503
  advisor_unavailable` responses without leaking upstream bodies, URLs,
  prompts or credentials.
- Published the capabilities contract explicitly: proposal actions are
  supported, direct writes remain disabled, and confirmation is required.
- Reconciled AI action/version-lock documentation and stale backlog entries.
- Verification: backend `go test ./...` pass, web build/typecheck/design
  checks pass, native `MyPocketIOSTests` 368/368 pass.
- Fresh Personal Team Release build installed and launched on the paired
  iPhone 15 Plus; screenshot evidence is recorded in the physical UAT log.

This is not an App Store/TestFlight release. APNs, live provider/storage UAT,
production migration readback and full physical touch/Face ID acceptance remain
open gates.

The production API candidate image is available in the registry as
`registry.dungxbuif.com/mypocket-api:release-20261020-4e44d364946a` with digest
`sha256:28e4d2450df20f205e38d82aa923fb6fa86df46dd25ff695a1f4579098983807`.
The image has not been attached to a production service yet.

## Optimistic locking for AI confirmations — 2026-10-20 (unreleased)

- Add persisted positive row versions for transactions and personal categories
  through migration `000040`.
- Require `expected_version` in AI transaction/category edit proposals and
  reject missing or stale confirmation snapshots with HTTP `409` before any
  financial write.
- Increment versions for ordinary edits, category archive/restore, category
  wallet replacement and paired transfer edits; keep owner scoping and legacy
  non-AI requests compatible.

## Portfolio correction safety — 2026-10-20 (unreleased)

- Reject portfolio trade-correction previews captured against a missing or stale
  asset version, so a read-only projection cannot be mistaken for a commit-ready
  result. The append-only revision/accounting contract is unchanged.

## 1.1.0 production API/UAT rollout — 2026-10-19

- Deployed API and worker image `release-20261019-uat` at digest
  `sha256:fcada5514b8adc7392e669cd9afc9d2947f5673e795dee61b2ecc6dfa0b6143f`.
- Follow-up image `release-20261019-uat2` at digest
  `sha256:17e3842326abb397d5184e6a5d407b51efb37ec05230171ab83128c7626cd6b7`
  includes provider/OCR diagnostic hardening; API and worker were updated and
  health, route parity and authenticated UAT regression were rerun.
- Applied migrations 035–037 after a validated production backup; schema is at
  version 37 with `dirty=false`. Existing financial data was preserved.
- Strict public route audit passed with 88 live paths matching the local
  OpenAPI contract. Production health and Swagger returned successfully.
- Created an isolated production UAT account and verified login, refresh,
  profile, wallets, categories, home, savings report, transaction creation and
  atomic wallet transfer. Credentials are not recorded in source control.
- Ran the authenticated GET-only UAT regression harness against the deployed
  API. All populated core read surfaces returned HTTP 200; no additional
  production mutation was attempted. The harness deliberately leaves
  provider-backed, APNs, Face ID, offline-network and human visual gates open.
- A Personal Team debug build (`MyPocket 1.1.0 (2)`) has been installed and
  launched on the paired iPhone from Xcode. This is not a signed distribution
  release: Associated Domains/APNs are not enabled for the Personal Team
  build, and this entry does not claim APNs delivery or full physical touch
  regression. Distribution signing remains a separate release gate.
- Harden provider/OCR diagnostics: malformed, incomplete or empty model
  responses now expose stable stage/code errors without leaking provider
  response bodies, URLs, source text or credentials.

## Feedback reliability — 2026-10-19 (unreleased)

- Enable Add Transaction from Account and return to the originating tab;
  restore secondary-screen edge Back without discarding editor changes. Share
  transaction-row spacing and safely restore gesture delegates across routes.
- Require explicit `latest_price` when updating portfolio prices: omitted input
  returns 400 without erasing the saved price, while explicit null still clears
  it. Serialize asset deletion with trade creation to protect committed trades.
- Preserve completed OCR evidence across later-image and rejected-model-response
  failures; do not mark unread attachment slots completed or fabricate drafts.
  Improve completed-poll error classification and partial-batch status.
- Add grounded jar guidance to assistant help and allow confirmation of older
  persisted action cards without enlarging model context or weakening owner,
  generation and replay checks.
- Add authenticated persisted advisor-event SSE replay with cursor and owner
  isolation; add portfolio asset metadata correction while keeping trade
  history append-only; add timezone-aware budget-threshold inbox production
  with PostgreSQL deduplication. Add owner-scoped iOS push-token
  registration/revocation metadata with same-owner device upsert, foreign-token
  conflict protection and token redaction. APNs credentials, entitlements,
  provider calls and delivery retries remain an external gate.
- Harden Redis access-audit delivery with a stable event fingerprint, atomic
  duplicate suppression for 24 hours, bounded 10,000-entry stream retention,
  and an explicit three-attempt client retry budget. Durable outbox delivery,
  alerting and recovery beyond that retry window remain release gates.
- Preserve owner/server-scoped native snapshots while switching tabs or
  refreshing; show inline progress when data exists and reserve full-screen
  loading for the first empty load. Add offline wallet deletion persistence and
  cache/auth isolation regressions. Reject provider tool calls with missing or
  duplicate IDs before any finance tool executes, and mark sync capabilities
  `no-store`.
- Lock the native iOS app to portrait orientation at the application target and
  add a UI regression guard for landscape rotation requests.
- Add a read-only Release artifact preflight that validates the resolved bundle
  identity/version, production HTTPS API URL, portrait-only orientation and
  absence of obvious secret-like files; it does not sign or install the app.
- Verification: backend race gate 499 passed test/subtest results on disposable
  PostgreSQL/Redis; iOS 361 unit + 6 selected UI tests; portrait-only Release simulator build,
  vet and base/project guards. Fourteen opt-in live probes were not run.
- Internal architecture, public Markdown guides/agent sections and generated
  OpenAPI updated. The API/worker production rollout is recorded in the dated
  1.1.0 entry above; physical iPhone installation and human acceptance remain
  external gates. [Remaining work](../work/tickets/FEEDBACK-20261019-REMAINING.md).

> Historical pre-rollout snapshot (superseded by the 2026-10-19 UAT2 entry
> above): production health remained 200 and
the API stayed at the previously deployed 78-path `1.1.0` contract. Migration
preflight, native project/base guards, diff check and a warnings-as-errors
Release simulator build passed. Physical installation is still not included:
Xcode has no signed-in account/profile for team `GYRA8D4M54` and
`com.mypocket.ios`; the connected device remains on `1.1.0 (2)`.

## Native parity checkpoint — 2026-10-16 (unreleased)

- Added shared native SF Pro typography/icon tokens, selected-tab surface pill,
  centered add geometry and stable feedback dock.
- Aligned Account/More with the observed reference anatomy using shared
  profile/card/menu bases, including a clearly disabled informational bank-link
  row; preserved all MyPocket routes and permissions.
- Added the dedicated 34pt Overview balance token and `MPFinanceCard` for
  budgets, savings and report surfaces; auth/Face ID/feedback continue to use
  shared reference cards and existing API contracts.
- Verification: full `MyPocketIOSTests` passes; Release Simulator and
  personal-team iPhone builds pass with warnings-as-errors; iPhone install
  succeeds. Physical launch remains pending device unlock.

## 1.1.0 patch — 2026-10-16

- Deploy API and worker image `release-20261016-7846945` (digest
  `sha256:71fdd4b4155972f3e6380ae02de846264e503347ab63b9693f65d2f0c713db43`).
- Expose the async Finance Assistant submit route so the first provider run
  can be cancelled immediately, while preserving the synchronous contract.
- Preserve multi-image upload order and delimit each OCR document before model
  extraction; no database migration or financial-data mutation was performed.
- Production smoke: health `200`, API/worker `1/1`, Swagger `78` paths.
- Known gates: authenticated provider/OCR UAT, native offline sender, and
  physical-device acceptance remain open.

## 1.1.0 — 2026-10-15

- Freeze the current native iOS and finance-platform snapshot as the first
  semantic minor release after the `1.0.0` baseline.
- Align iOS bundle metadata (`1.1.0`, build `2`), web package metadata, and
  the public OpenAPI document on the same release version.
- Include the production Finance Assistant jar-capability hardening, native
  base-component and offline-contract work, feedback/report/wallet/jar flows,
  and the verified local regression suites described in
  `REL-1.1.0-native-ios.md`.
- Production rollout is API/worker only; no migration or web redeploy is part
  of this native-focused release. The final image digest and device-signing
  result are recorded in the release note after verification.

## Unreleased — native Stitch parity continuation

- Continue the 2026-10-26 native Money Lover-reference redesign candidate
  across shell, daily money, wallets/organization, planning/reports and
  MyPocket-only extensions. Feature screens reuse shared grouped surfaces,
  rows, navigation, editor and metric bases; API, schema and accounting
  semantics are unchanged. The Task 4–5 reference suites prove presentation
  policies, report reducers, exact-month cached-report eligibility and mounted
  editor draft state; they do not by themselves prove API write/readback or the
  rendered SwiftUI hierarchy, which remain integration/UI acceptance gates.
  Review remediation passes 24/24 focused Task 4–5 tests and 422/422 native
  unit tests, plus base-component/project guards.
- Add shared `MPSensitiveValue` for masked one-time secrets with VoiceOver-safe
  reveal/hide and accessibility Dynamic Type layout. Keep the exact API-key
  value transient, local-only on copy and unavailable after leaving the route.
- Preserve `MPProfileCard` account context in both compact and badged layouts.
  The candidate passes 422 native unit tests, all backend Go tests, Release
  warnings-as-errors build and native base/project guards. Production feedback
  resolution and physical-device owner acceptance remain open.

- Compact Travel Mode and Portfolio populated states with shared reference
  surfaces, adaptive metric grids, stable accessibility IDs and overflow row
  actions; preserve all existing API, owner-scope, masking and mutation
  behavior. Recurring's intro surface now uses the shared reference radius.
- Add `BillsDebtTravelReferenceTests`; signed simulator focused tests pass
  3/3, the complete native unit target passes 340/340, and the Release
  simulator build passes with warnings treated as errors. No backend,
  database, production or physical-device state changed.
- Compact Jars and Months with grouped reference surfaces and the shared
  adaptive metric grid while retaining monthly allocation, cumulative reports,
  notes, timezone and owner-scoped behavior. `JarsMonthsReferenceTests` passes
  2/2, the native unit target passes 342/342, and the Release simulator build
  passes with warnings treated as errors; no backend, database or production
  state changed.
- Compact Account settings and Wallet Detail with shared reference surfaces
  and adaptive metric grids while preserving API-key, Face ID, timezone,
  logout, ledger, credit, queue, editor and masking behavior.
  `AccountWalletReferenceTests` passes 2/2 and the native unit target passes
  344/344; no backend or production state changed.
- Compact Reports, savings drilldown and Transaction Detail with grouped
  reference surfaces while preserving report scope, travel linkage, transfer
  actions, masking and mutation rules. Focused tests pass 3/3 and the native
  unit target passes 344/344; no backend or production state changed.
- Align biometric unlock and Feedback changelog with the grouped reference
  surface family without changing auth, Face ID or feedback behavior.
  Auth/feedback focused tests pass 9/9; no backend or production state changed.

- Continue native Money Lover reference parity with populated transaction
  ledger, savings report and budget report compositions. Shared reference
  surfaces now own compact metrics, adaptive daily rows, masking and Dynamic
  Type/accessibility reading order; no API or financial calculation changes.
- Extend the same shared composition to populated Overview and Wallets
  surfaces, including compact income/expense metrics and the selection versus
  management title contract.
- Compact populated Categories and Recurring screens into shared reference
  surfaces while retaining parent-child CRUD, recurrence editing and overflow
  actions.
- Align Credit and Notifications populated states with shared compact surfaces,
  including masked credit metrics, statement rows, unread/read grouping and
  mark-read actions.
- Group More navigation and Feedback items into shared reference surfaces;
  preserve route/auth/API behavior and the explicit feedback resolve/unresolve
  workflow.
- Stabilize JSON request bytes with sorted keys so identical budget-series
  retries remain idempotency-safe and reproducible. Focused native tests and
  Release simulator build pass; physical-device owner UAT remains pending.

- Add local Savings Report with separate goal-wallet activity and account-wide
  surplus, month/wallet filters and paged transaction drilldown. Initial wallet
  balances enter history at creation and are shown separately from ledger rows.
- Add weekly/monthly/quarterly/yearly budget series with versioned next-period
  edits, stop, safe replay and unique worker/API catch-up. Optional positive
  carryover resets on wallet/category changes; past edits recalculate totals.
- Add deterministic budget forecast, daily spend and identical transaction
  scope; native screens reuse shared bases and preserve existing API decoding.
- Add migration035 locally and generated OpenAPI. Production rollout and
  owner/device acceptance are pending; no release announcement is implied.

- Harden native Reports owner scoping and fail closed when the month summary
  cannot be loaded (`089fd656`); signed simulator tests pass 307/307.
- Add offline transfer receipt replay assertions and document the remaining
  credential-gated production UAT (`54087c8`).
- Add deterministic AI/OCR fixtures for duplicate rows, missing dates, wallet
  inference and no-auto-approval, and explicitly mark savings reports and
  budget recurrence/forecast as partial until their API contracts exist
  (`982f8c48`). No production deployment or schema migration was performed
  for these local hardening changes.

- Native Reports now scopes `monthSummary` and Money Insider reads to the
  current owner through the existing `expectedOwnerID` guard. A month-summary
  failure now fails closed for the whole report instead of rendering insider
  totals with an empty breakdown/activity; no backend or API schema change.

- Production Finance Assistant prompt now states explicitly that the model may
  prepare a `propose_create_jar` proposal and must show the confirmation card;
  the direct-write boundary remains unchanged. API image
  `ai-jar-capability-20261015-215712` is deployed to API and worker with no
  migration or web update. Owner UAT is still required before resolving the
  related feedback.

- Finance Assistant now supports a prepared `propose_update_budget` action.
  The persisted proposal is owner/generation-bound, native reuses the shared
  budget confirmation card with update copy, and confirmation delegates to the
  existing budget PATCH validator. No production, migration or device rollout
  was performed.

- Finance Assistant now supports a prepared `propose_create_budget` action.
  Native renders the budget proposal with explicit confirmation; backend
  reuses the owner-scoped budget validator and `budget.create` idempotency
  ledger. No production, migration or device rollout was performed.

- Finance Assistant now supports a prepared `propose_update_jar` action. The
  model returns a validated, UUID-bound monthly replacement proposal; native
  renders the same confirmation card vocabulary with update-specific copy, and
  confirmation delegates to the owner-scoped jar PUT route. No provider,
  migration, production or device rollout was performed.

- Finance Assistant handbook wording now matches the implemented jar proposal:
  requests can use `propose_create_jar` and receive an explicit confirmation
  card, while direct edits/deletes and unconfirmed writes remain unavailable.
  This is a local prompt/contract correction; no API, database or deployment
  change was made.

- The native Feedback bubble now uses a stable lower-left shell dock instead of
  jumping around reported controls. Footer clearance keeps it above the visible
  composer/navigation without reserving a scroll lane. Local DesignSystem
  tests/build/guards pass; device and production rollout are unchanged.

- Finance Assistant now supports a prepared `propose_create_jar` action. The
  model only validates and returns a server-bound jar proposal; native cards
  show month/name/allocation and require explicit confirmation. Confirmation
  is owner/generation scoped and reuses the durable `transaction_mutations`
  ledger under `jar.create`, so retries cannot create a duplicate jar. Backend
  tests/vet and the native simulator build pass locally; the fresh unit-test
  runner was blocked by CoreSimulator diagnostics. No production rollout or
  migration was performed.

- Google mobile login now distinguishes invalid OAuth data (`401
  GOOGLE_MOBILE_LOGIN_INVALID`) from a local user-store outage (`503
  GOOGLE_USER_STORE_UNAVAILABLE`). The latter keeps database diagnostics out of
  the response while making the recurring “Google login invalid” failure
  actionable in logs and test fixtures. Covered by use-case and HTTP
  regressions; rollout remains pending.

- Prepared wallet actions now have a server-bound confirmation contract. Native
  cards with persisted action context call the owner/generation-bound advisor
  dispatcher; the backend ignores client financial fields, rejects stale
  generations and reuses the durable wallet mutation ledger. Legacy cards keep
  their ordinary endpoint fallback. Local backend/native regression tests pass;
  production rollout and device UAT remain open.

- Feedback resolution now invalidates in-flight list snapshots when a checkbox
  update begins, so a late refresh cannot move a just-resolved item back into
  the unresolved tab. The native concurrency regression passes locally.

- Backend now exposes unauthenticated `/docs` and `/docs/` entry points that
  redirect to the versioned Swagger UI at `/api/v1/docs/index.html`, keeping
  public documentation links stable without exposing user data. Locally
  verified; production rollout remains separate.

- Native wallet proposals now persist a server-generated `action_id` in the
  assistant message. Reopening a proposal after an app restart reuses the same
  idempotency boundary, so confirmation retries cannot create a duplicate
  wallet; legacy cards retain a safe mounted-card fallback.

- Finance Assistant adds a bounded read-only `get_product_help` tool and a
  shared `product_help` card on native and web. Results come from versioned
  handbook sections with stable source IDs and bounded excerpts; no owner
  financial data or external retrieval is exposed. No-match queries fail closed
  with `not_found`. This is a local implementation slice, not a production
  rollout or general live RAG.

- Native wallet confirmation cards now reuse one idempotency key for retries
  while the card is mounted, reducing duplicate-create risk after a transport
  timeout without adding a new endpoint or permission. Durable replay across
  app restarts remains out of scope for this local change.

- Native wallet confirmation cards now show all goal/credit fields before the
  user confirms (target/date, credit limit, statement balance and due dates),
  together with total-inclusion and description when present. This is a
  presentation-only correction; no API or backend behavior changed.

- Confirmed wallet creates can now send an `Idempotency-Key` through the
  existing PostgreSQL mutation ledger. Same-owner/same-payload retries replay
  the original wallet instead of creating a duplicate; changed payloads fail
  with conflict. Keys are validated as one ASCII 1–128 byte header; duplicate
  or invalid keys return `400`, and keyed requests fail closed when a storage
  adapter cannot provide the mutation ledger. Legacy no-key web writes remain
  unchanged.

- Advisor history now has an additive lifecycle `meta` contract containing the
  server-authoritative conversation ID/generation, last user activity, expiry
  and server time. The message array remains backward-compatible and reads do
  not extend TTL. Backend/native contract tests and the simulator warnings-as-
  errors build pass locally; this is not a production rollout.

- Finance Assistant now has an explicit, idempotent **Chat mới** reset locally.
  The owner-scoped reset purges only advisor content, rotates the generation and
  cancels queued/running provider contexts in the current process; replaying the
  same idempotency key cannot cancel newer work. Financial data is untouched.
  Backend migration `000034` and the native reset contract are tested locally;
  production rollout remains separate.

- Native Overview/Reports now reuse the encrypted owner-scoped financial snapshot
  for transient offline reads. Server-returned month summary and insider data
  are cached without local recomputation; Reports requires an exact matching
  month and shows a cached timestamp. Added round-trip, merge, fallback and
  month-scope tests; no API/schema change.

- Finance Assistant product guidance now matches the native shell: `Trợ lý` is
  documented as the primary tab instead of a destination under `More`. Added a
  provider regression and bumped the embedded handbook to v1.1; no API/schema
  or provider behavior changed.

- Native Reports now validates the month scope locally (`YYYY-MM`, months
  `01`–`12`) before any request and clears the previous report when a scope or
  load fails, preventing stale totals/trends from appearing under an invalid
  month. Added unit and authenticated UI regressions; no API/schema change.

- Overview's weekly income/expense card now applies the same report rules on
  web and native: account-local Monday–Sunday range, included income/expense
  rows only, excluding transfers, adjustments and rows opted out of reports.
  Web boundary/filter tests and 148 native unit/contract tests pass; no
  API/schema change.

- Native Reports now follows the current web hierarchy: the summary uses a
  safe income/expense comparison chart and Chi tiêu/Thu nhập/Chênh lệch metrics,
  the account-local trend is always rendered in its own card, category totals
  no longer duplicate a chart, and Money Insider shows the prior-period donut
  when available. API-backed iPhone 16 UI fixtures verify the visible trend,
  exact persisted trend values, donut reachability above the persistent shell,
  and excluded-row handling; no API/schema change.

- Native feedback now uses a shared fixed-height dock lane below a clipped,
  bounded shell route viewport, so scrolling More/category content and pinned
  editor actions cannot sit beneath the global trigger. Trigger hiding during
  screenshot capture preserves layout geometry. Duplicate shell route insets
  were removed while independent editor/sheet insets remain. Simulator UI
  regressions cover scroll reachability, capture, tab hit-testing and form
  clearance; no API/backend/schema behavior changed.

- Native AI transaction entry now mirrors web idempotent recovery: ambiguous
  transport/server failures keep the original request ID and draft, disable
  resubmission, and require GET result recovery. A confirmed 404 allows an
  explicit retry without discarding the user's input. 146 native unit tests
  and an isolated iPhone 16 recovery UI test pass; no API/backend/schema change.
- The native iOS app now packages the same wallet mark as the web PWA as a
  1024px AppIcon asset; the release build embeds it in the compiled asset
  catalog. No runtime/API behavior changed.
- Native transfer edit now marks source and destination wallets read-only,
  matching the existing pair-update API contract; changing amount/date/note
  continues to update both rows atomically. An API-backed iPhone 16 regression
  verifies pair state and deletion; no backend/API/schema change.
- Fix transaction creation so an explicit `included_in_reports=false` choice is
  persisted instead of being replaced by PostgreSQL's `true` default. Native
  Reports trend VoiceOver now reads daily income/expense totals in order and
  respects amount masking. PostgreSQL and API-backed iPhone 16 regression pass;
  no API or schema change.
- Native transaction/budget category pickers now render one shared card per
  root category, matching the web selector while retaining ancestry during
  search. API-backed iPhone 16 budget, recurring and transaction flows verify
  selection and persisted category IDs; no backend/API/schema change was needed.
- Picker rows now expose web-matching system, personal and ineligible subtitles;
  selection eligibility is independent of hierarchy context. The budget-wide
  clear control uses the shared transparent, leading-aligned ghost button.
  iPhone 16 API-backed picker, recurring and transaction regressions pass; no
  backend/API/schema/migration change.
- Native goal-wallet detail now owns the Transactions viewport scroll instead
  of nesting inside the Transactions outer scroll. This keeps its fixed
  “Thêm giao dịch” action above the shell with populated ledgers; an API-backed
  iPhone 16 regression verifies a real transaction row can scroll fully above
  the action. No backend/API contract changed.
- Personal categories now have an owner-scoped, reversible archive/restore
  contract (`is_active` plus `PATCH /api/v1/categories/{id}/status`). Existing
  transactions, summaries, budgets and recurring schedules are preserved;
  new transaction, credit, budget, recurring and AI-entry assignments reject
  inactive groups. Swagger and the public API reference are updated. The
  additive local migration is `000030_category_active`; production was not
  migrated or deployed.
- Category management now follows the web/Stitch action order, opens the editor
  by tapping a full category row, keeps delete in the editor, and shows
  applicability text from the selected wallet scope. API-backed iPhone UI
  verifies scope copy and create/edit/delete; no backend/API/schema change was
  needed.
- Native category management now uses a dedicated create/edit destination and
  visible shared checkbox rows for applicable wallets. An API-backed iPhone 16
  flow verifies create, selected-wallet persistence, filters, rename and delete.
  It exposed Swift's synthesized `walletIDs` wire key as `wallet_i_ds` instead
  of the Go API's `wallet_ids`; the request model now pins the correct wire
  name. The Go repository also creates a category and its owner-validated wallet
  links atomically. Public route/schema are unchanged.
- Native category management now has expense/income/debt segments, wallet
  scope, accent-insensitive search and a shared root/child tree. The
  owner-scoped category API supplies `wallet_ids`; category archive state is
  now also consumed by the web and native selectors and management screens.
- Category archive/restore responses now include the complete category shape,
  including `wallet_ids: []` when there are no explicit wallet links. The iOS
  client requires that field to decode the status response; previously the
  database-backed status route returned `null`, so archive/restore appeared to
  fail after the state had already changed. A PostgreSQL HTTP contract and an
  API-backed iPhone 16 flow now cover both transitions. The selected UI test
  still reports the separately tracked global feedback-bubble overlap.
- Native transaction and budget category selectors now use the searchable
  shared hierarchy. Transaction selection preserves wallet/type eligibility;
  budget “Tất cả danh mục” still sends the existing nil category scope. API-backed
  iPhone flows verify persisted category IDs; no backend/schema change was
  needed.
- Native recurring schedules now use the same category picker; the schedule
  and the normal transaction generated by “Chạy các giao dịch đến hạn” retain
  the selected category. API-backed iPhone proof passes without changing the
  recurring API contract.
- Native credit entry now uses that searchable category tree inside its
  existing action sheet. The picker preserves the entry draft and limits
  purchase/fee/interest to applicable expense groups and refunds to applicable
  income groups; the API-backed iPhone test confirms the chosen category ID
  persists. Credit payment remains unchanged; no backend/API/schema update was
  needed.
- Native Finance Assistant result cards now use the same compact row caps as
  web (5 transactions; 8 wallets/goals/budgets/jars), while retaining server
  totals and the existing read-only/action-confirmation contract. Focused
  Simulator tests and Release warnings-as-errors build pass; no API/schema
  contract changed.
- The authenticated More-route UI test now captures all 15 destinations using
  the isolated local API in `LOCAL_API_UI` mode. The iPhone 16 sweep passes
  1/1 and avoids offline/error placeholders; this is empty-fixture route
  evidence, not populated-data or pixel-parity sign-off. Screenshot review
  found a feedback-bubble collision with Account explanatory text; a focused
  API-backed RED/GREEN test now verifies the text wraps clear of the bubble.
- Revalidated the receipt OCR path with a synthetic fixture: private S3 put and
  signed-readback/cleanup passed, OCR recognized 45,000 VND, and DeepSeek scored
  24/24 expected fields in five synthetic cases. No proposal or ledger data was
  written; iOS picker/approval/download and owner-device UAT remain open.
- Native wallet management now mirrors the web's included/excluded groups and
  included-only “Tổng cộng”, with Sửa/Xong mode, row-to-edit and confirmed API
  deletion,
  add/service actions and a preserved Chi tiết route. The API-backed iPhone 16
  flow verifies aggregate routing and the total. It also exposed and fixed a
  backend persistence bug that changed explicit `is_in_total=false` to true;
  defaults and public API/schema remain unchanged. Backend suite, native
  130/130, UI 1/1 and Release warnings-as-errors pass.
- Native wallet-selection rows now follow the Stitch/web hierarchy: wallet
  title above balance, shared leading alignment and a selected-scope check on
  the aggregate or chosen wallet. Goal progress, credit availability and edit
  remain intact; native-only Chi tiết stays available as a compact trailing
  action. API-backed iPhone 16
  regression passes; no API or persistence contract changed.
- The wallet aggregate now uses a distinct globe badge in the shared teal tone
  instead of reusing the orange basic-wallet icon, matching the approved web
  selector contract. API-backed simulator screenshot and semantic UI assertion
  pass; no wallet data or public contract changed.
- Ordinary transaction ledgers now use the compact centered wallet-scope
  capsule directly under the header on iOS, matching the web hierarchy while
  preserving existing wallet selection and ledger filtering. API-backed
  simulator route/order and screenshot proof pass 1/1; no API or data contract
  changed.
- Native transaction amount now matches Stitch/web anatomy through an
  `MPAmountField` presentation variant: VND chip on the leading side, large
  unboxed amount, and Vietnamese thousands grouping for display while bound
  values remain raw integer digits. The regression checks position, grouping
  and keypad flow; native contracts pass 127/127 and the Release warnings-as-
  errors build passes.
- Native Finance Assistant wallet-confirmation cards now block repeat
  submission while the owner-scoped create request is running, show completion
  after success, and permit retry after an error, matching the web card. This
  is presentation-state parity only; the native contract suite passes 128/128
  and Release warnings-as-errors passes. No API/schema or backend behavior
  changed.
- Added API-backed native month-summary verification: a disposable ledger
  expense changes the server month aggregate and the iOS report renders that
  updated value. The stage wallet/transaction fixtures were removed after the
  simulator run; no reporting API or business rule changed.
- Native credit-wallet add-entry and payment actions now present in the shared
  `MPFormBottomSheet` instead of expanding inline in the ledger. The form stays
  pinned above scrolling fields, cancel/dismiss does not write, and saving
  prevents accidental dismissal; existing credit APIs and transaction rules
  are unchanged. iPhone 16 API-backed UI verifies both sheets open and cancel.
- Fixed native shell navigation from Account/More: Overview, Transactions and
  Assistant remain tappable while More is open, while the center add affordance
  stays disabled and the selected Account tab retains its narrow hit blocker.
  The iPhone 16 simulator regression covers long-press to AI Entry, return,
  switch to Transactions, normal add, and all 15 More destinations (3/3).
- Native sign-in now follows the password-only migration decision. The Google
  button, native PKCE client, client/redirect build settings and callback URL
  scheme are removed; email/password, refresh and Face ID remain. The iPhone 16
  launch UI regression passes with Google controls absent; the current unit
  suite is 127/127 after deleting two obsolete Google-auth tests.
- Native/web base-component parity: budget summary gauges now use real
  spent/limit data on both surfaces, recurring/budget statuses use the named
  `StatusBadge`/`MPStatusBadge`, and the component inventory no longer labels
  mounted selectors/charts as partial. The final native gate for this slice is
  127/127 after removal of obsolete Google-auth tests.
- Native portfolio trade API contract is now regression-covered for owner path,
  snake_case payload and idempotency; the append-only product behavior is
  unchanged.
- Fixed native portfolio trade history refresh: after recording a buy/sell,
  the position and immutable history now reload from their owner-scoped API
  sources. The iPhone 16 stage UI test verifies a fractional buy, updated
  position and persisted price/fee; no API or schema contract changed.
- Revalidated the native recurring schedule flow end to end against the
  disposable API fixture: create, update, delete and run-due pass 1/1. The UI
  harness targets the shared `recurring-add` ID and asserts the current `Thêm`
  label, removing the stale `Thêm lịch` selector.
- Added a real native Reports “Xu hướng” surface: `MPTrendChart` aggregates
  owner-scoped income/expense transactions by account-local day, excludes
  non-report and transfer/adjustment rows, preserves an empty state, and is
  covered by the API-backed Reports smoke test. Native unit/contract coverage
  was 126/126 at that historical checkpoint; the current auth parity gate is
  127/127 after removal of obsolete Google-auth tests.
- Mounted the matching web `BaseTrendChart` in Reports. It reuses the same
  account-timezone aggregation contract and tokenized SVG base, with SSR design
  tests for boundary/filter/empty behavior; no backend contract changed.
- Added the Money Insider comparison ring from the Stitch reference on both
  web and native. It is driven only by the owner-scoped `expense_change_bps`
  response, keeps the real percentage label for values above 100%, clamps only
  the visual stroke, and omits the ring when comparison data is unavailable.
  Native owns this through the shared `MPDonutChart` base; web reuses
  `BaseDonutChart`.
- Added the shared native VND amount calculator/keypad: every `MPAmountField`
  can open the Stitch/web keypad, evaluate bounded integer-safe arithmetic and
  commit only non-negative integer results. The transaction-editor flow is
  covered by a 1/1 UI test; the gate at that slice was 124/124.
- Added the shared native calendar picker: `MPDateStepper` now opens a
  tokenized Stitch-style Monday-first date grid from the transaction editor,
  and all standalone `MPDateField` inputs reuse the same base. It includes
  adjacent-month cells, month navigation, explicit confirm/cancel behavior and
  no feature-local picker styling. The focused UI flow passes 1/1 and the full
  native unit gate at that slice was 124/124.
- Updated native Budgets period editing to use the same account-timezone
  date-only picker for start/end boundaries. API payloads remain `yyyy-MM-dd`
  and the disposable API-backed create/update/delete flow passes 1/1 at
  `/tmp/mypocket-budget-date-ui2.xcresult`; the gate at that slice was 124/124
  at `/tmp/mypocket-insider-donut-final.xcresult` (that historical gate was
  126/126; the current gate is 129/129).
- Removed the remaining feature-level compact date picker from recurring and
  AI transaction-entry forms. `MPDateTimeField` now opens the shared calendar
  base with account-timezone hour/minute selection and preserves the clock when
  changing days; focused design-system coverage passes 43/43.
- Fixed transaction custom-period date fields to pass the account timezone into
  the shared range picker, preventing date drift when the device timezone
  differs from the user's account timezone.
- Matched native Feedback/changelog content parity: submitted descriptions,
  full release descriptions, status labels and linked `Fixed in <version>`
  output now render through shared `MPFeedbackStatus`/presentation helpers.
- Matched native month-detail metadata parity: account timezone and full local
  report-boundary timestamps now render with the exclusive next-month marker.
  Native unit coverage is 119/119 and the Release warnings-as-errors build
  passes; provider, production and physical-device gates remain open.
- Matched native ordinary transaction day-group anatomy with web/Stitch: each
  date card now renders a large local day number, localized weekday,
  month/year and signed group total through the account timezone; category
  grouping remains unchanged. Focused formatter test passes; device pixel
  approval remains open.
- Matched native transaction rows to the web category presentation registry:
  shared glyph/tone bases now render canonical category icons, green income,
  danger expense and neutral transfer/adjustment amounts, while legacy
  overview/report call sites retain their compatibility initializer.
- Matched ended-budget inspection behavior: native cards now expose `Xem /
  Xóa`, open a read-only scope/value preview, and keep edit/save controls
  disabled while preserving the existing owner-scoped delete confirmation.
- Matched wallet-card metadata/tone behavior: shared wallet rows now show the
  API description with canonical type-label fallback and use the danger tone
  for negative balances, including Overview and wallet management callers.
  Native unit coverage is 119/119; Release warnings-as-errors passes.
- Matched segmented-control styling to Stitch/web: active options now use the
  shared white surface pill on the muted track with action-colored text rather
  than the solid primary CTA style. This applies consistently to transaction,
  report and detail switches.
- Matched transaction-editor category identity to the web presentation
  registry: selected categories now reuse canonical `systemKey`/`iconKey`
  glyphs instead of a generic tag, including user-created icon fallbacks.
  The API-backed editor screenshot was refreshed; provider-specific wallet
  logos remain intentionally out of scope until an asset contract exists.
- Added the missing native category icon picker: editable category forms now
  use the shared `MPCategoryIconSelector` base, expose the same ten web keys,
  and persist the selected `icon_key` through the existing API payload.
- Revalidated the configured OpenAI-compatible provider for the native port:
  `DeepSeek-V4-Flash` text extraction, one strict transaction tool-call probe,
  and five strict JSON Schema cases pass without ledger writes. OCR image UAT
  still requires the server-side OCR credential; no production data changed.
- Added inspected simulator evidence for the ordinary transaction ledger and
  corrected secondary-route shell anatomy: shared bottom inset coverage now
  includes Categories, Portfolio, Credit and Notifications, and duplicate
  native back buttons are hidden behind the custom Stitch header. No API,
  schema or production data changed; authenticated device/provider visual UAT
  remains open.
- Fixed native bulk-delete request ownership: one confirmation now produces one
  sorted, de-duplicated API request, with local rows removed only after the
  atomic operation succeeds.
- Added a dedicated Notifications shell/header smoke and screenshot evidence;
  seeded inbox content and mark-read owner UAT remain pending because the local
  fixture has no notification-create route.
- Fixed the same shell-clearance gap on the scrollable Finance Assistant, AI
  Entry, Feedback and Account routes by composing the shared
  `MPBottomNavigationInset`; focused red/green route evidence is recorded in
  the validation matrix.
- Fixed the Wallets list/editor shell clearance so the form save footer also
  composes `MPBottomNavigationInset`; wallet CRUD/API behavior is unchanged.
- Fixed shell clearance for the transaction overflow's transfer and balance
  adjustment forms with the same shared inset; transfer/adjustment API
  contracts are unchanged.
- Fixed the AI entry proposal editor overlay to reserve its own shared shell
  inset and keep `Lưu đề xuất` above the persistent navigation. Added a scoped
  red/green simulator contract and screenshot evidence; provider/OCR behavior
  and production data are unchanged.
- Fixed the wallet transaction-detail overlay to reserve its own shared shell
  inset. The API-backed wallet mutation flow now proves the detail action card
  remains above the persistent navigation; transaction API behavior is
  unchanged.

- Ported the embedded goal-wallet ledger toward the supplied Stitch savings
  reference. Goal scope now uses shared compact wallet/search/overflow header
  controls, centered balance/remaining target, deadline/progress/advice,
  owner-scoped month grouping, report-link and add-transaction actions;
  ordinary period controls are hidden for goals. API-backed simulator capture
  passes 1/1;
  authenticated device/provider visual UAT remains open.

- Captured authenticated native More/account and transaction-editor visual
  evidence against the supplied Stitch reference. Transaction editors now
  present as full-screen reference forms above shell navigation, use the shared
  Stitch close capsule, and expose the existing AI receipt-entry route through
  a shared footer action. Focused and disposable API-backed editor UI checks
  pass 1/1 each; production/provider visual gates remain open.

- Centered the native More title independently of its support pill through the
  shared `MPCenteredScreenHeader`; the existing profile route smoke remains
  green and accessibility IDs are unchanged.

- Aligned native wallet badges with the web wallet contract through shared
  `MPWalletGlyph`: 48pt circular geometry and basic/goal/credit warning,
  success and teal tones. Wallet APIs/data and accessibility remain unchanged;
  native coverage is now 110/110 with Release/base/web guards passing.

- Matched native AuthGate to the web/Stitch reference: shared circular
  `MPBrandMark`, direct canvas title/subtitle, flat shared fields, full-width
  email sign-in. This historical visual entry included Google sign-in; the
  password-only migration decision below supersedes that control and removes
  native PKCE configuration.

- Verified the native Account API-key editor against the disposable local API:
  create and revoke pass 1/1 on the iPhone 16 Simulator. Production
  credential UAT remains open; no production key was created or revoked.
- Verified the native Reports route against the disposable local API: the
  Money Insider summary/detail flow passes 1/1 on the iPhone 16 Simulator.
  Report APIs and owner scope are unchanged; authenticated visual UAT remains
  open.
- Verified the native Finance Assistant overview route against the disposable
  local API (1/1). Provider-backed send/history/action behavior remains a
  separate external UAT gate; no model/provider call was made by this proof.
- Verified the native floating feedback bubble and submit flow against the
  disposable local API (1/1) with screenshot storage unavailable. Production
  credential/storage UAT remains open.
- Verified the native AI-entry attachment UI accepts the configured 20-file
  fixture, renders removable thumbnails and re-enables the picker after a
  removal (1/1). Live OCR/provider decision UAT remains open.
- Verified native AI-entry proposal review requires an explicit income/expense
  type before save (1/1); no proposal is auto-approved.
- Re-verified notification persistence boundaries with the local stage database:
  owner-scoped list/read, idempotent mark-read retries and cross-owner rejection
  pass. No notification-create API or production mutation was added.
- Release-wide verification remains green: backend race suite, native 108/108
  unit/contract target, native Release warnings-as-errors build, web typecheck/
  build/design guards and project/base/diff guards all pass. External provider,
  OCR, production credential and authenticated visual gates remain open.
- Matched native Portfolio summary anatomy to the web: added the supporting
  subtitle and grouped headline cost/value/P&L metrics under the shared
  `Tổng danh mục` reference card. Portfolio APIs, trade/price validation,
  timezone and owner scope are unchanged. Native unit coverage is 108/108 and
  Release/base/web guards pass; prior portfolio mutation proof remains recorded
  and authenticated visual UAT is open.
- Matched native credit-ledger summary anatomy to the web panel: a shared
  reference card now presents current debt and available credit, then limit and
  payment status/due details. `Thêm giao dịch` and `Thanh toán thẻ` use stable
  shared action IDs; credit APIs, payloads, empty state and owner-scope behavior
  are unchanged. Native unit coverage is 108/108 and Release/base/web guards
  pass; the bounded authenticated credit API UI smoke passes 1/1. The follow-up
  places actions before the statement and renders the empty message as plain
  text outside the list card; authenticated visual UAT remains open.
- Matched native Portfolio action anatomy to the web panel: the header now
  keeps only shared `Làm mới`, while loaded summaries expose `Thêm tài sản`
  and `Ghi giao dịch` cards built from shared native bases. Per-asset
  `Giao dịch` selects the shared trade card; portfolio API, validation,
  timezone and owner-scope behavior are unchanged. Full native unit coverage
  is 107/107 and Release/base guards pass.
- Matched native Travel Mode action anatomy to the web summary card: the header
  is navigation-only and the shared primary button `Thêm` now sits beside
  `Travel Mode` with stable ID `travel-add`; event APIs/data behavior are
  unchanged. Full native unit coverage is 106/106 and Release/base guards pass.
- Matched native Recurring action anatomy to the web summary card: the header is
  navigation-only and the shared primary button `Thêm` now sits beside
  `Giao dịch định kỳ` with stable ID `recurring-add`; schedule/run-due APIs and
  data behavior are unchanged. Full native unit coverage is 105/105 and
  Release/base guards pass.
- Matched native Jars action anatomy to the web monthly section: the header is
  navigation-only and the shared compact button `Thêm hũ` now sits beside
  `Hũ tháng` with stable ID `jar-add-month`; jar APIs/data behavior are
  unchanged. Full native unit coverage is 104/104 and Release/base guards pass.
- Matched the native Budgets header action to the web panel: the shared compact
  button now reads `Thêm` with stable accessibility ID `budget-add`; budget
  CRUD/API behavior is unchanged. Full native unit coverage is 103/103 and the
  Release/base-component guards pass.
- Matched native Finance Assistant structured cards to the web vocabulary:
  legacy summary/comparison/search/budget/wallet aliases now normalize to the
  canonical renderer, and `transaction_detail` shows wallet/category, amount,
  report inclusion and transfer markers with safe fallbacks. The backend
  response and tool contract are unchanged; focused card tests pass 15/15.
- Matched the web provider-capability boundary in native Finance Assistant:
  composer input/send now remain disabled until the capability is enabled and
  no run is active; the send method enforces the same policy independently.
- Matched the web `goal_progress` card in native Assistant: goal wallets now
  show a clamped shared progress bar and percentage, while ordinary wallet
  balance cards retain their simpler row layout.
- Matched the web `jar_progress` data contract: native now reads
  `allocation_amount` before budget fallback keys, preserves an explicit zero
  allocation, and avoids inventing a denominator when a jar is unconfigured.
- Added the remaining non-mutating Finance Assistant card context from web:
  source provenance, transaction result counts, comparison guidance and
  budget/jar period totals now render through shared native text/progress bases.
- Matched Assistant privacy-mask behavior with the web shell: the persisted
  mask state now reaches native Overview and Finance Assistant, redacting card
  amounts/summary counts and free-form assistant prose without changing API payloads.
  The follow-up passes 91/91 native unit tests, focused/API Assistant UI
  smokes, Release warnings-as-errors and project/base guards.
- Extended the same privacy-mask state through native `SecondaryScreen` into
  budgets, reports, jars and month detail. Their monetary labels and progress
  accessibility values now use the shared masked formatter; unrelated routes
  retain the web shell's intentional prop boundary. Native unit coverage is
  92/92 with focused UI, Release and base-component guard evidence.
- Matched the web Reports Money Insider detail surface with the shared native
  `MPReportsInsiderCard`: period change, daily average, spending/income ratio,
  top categories and top expenses now render from the existing owner-scoped
  insider response with privacy masking. Native unit coverage is 93/93 and the
  API-backed Reports UI smoke passes 1/1.
- Matched the web Budgets detail behavior with a shared native summary card:
  overall progress, budget/spent/remaining metrics, active daily-spend
  guidance, ended/future timing and 75%/over-budget statuses now render from
  the existing owner-scoped response. Native coverage is 94/94, the
  API-backed CRUD/status UI smoke is 1/1, and the Release warnings-as-errors
  build plus base-component guards pass; no API or migration changed.
- Matched the web AI Entry review header with a shared native `Lưu tất cả`
  action. It approves only pending proposals sequentially through the existing
  versioned owner-scoped endpoint, preserves partial statuses and surfaces the
  first failure without auto-retry. Native coverage is 95/95 and the pending
  review UI smoke passes 1/1; no backend or schema changed.
- Matched Overview recent transaction titles to the web category-first rule:
  native now resolves `category.name` and falls back to `Khoản thu`/`Khoản chi`
  while keeping notes as metadata. Category loading is optional and cannot
  block the screen; native coverage is 96/96 with Release and base guards
  passing, and no backend/API or migration changed.
- Matched Overview wallet subtitles to the web wallet-card rule: saved wallet
  descriptions now win, with the semantic wallet-type label as fallback. The
  shared row keeps an optional override for other consumers; native coverage
  is 97/97 with Release/base guards passing and no backend/API or migration
  change.
- Matched the Overview `Ví của tôi` action label to the web: native now uses
  the shared `Quản lý` action while preserving the existing wallet-management
  route. Native coverage is 99/99 with Release/base guards passing; no
  backend/API or migration changed.
- Matched the web credit-ledger empty state: a credit wallet with no statement
  rows now shows `Chưa có giao dịch tín dụng.` inside the shared ledger card,
  while populated rows and entry/payment actions remain unchanged. The native
  copy contract and API-backed UI route pass; no backend/API or migration
  changed.
- Matched the web Reports summary-card trailing action: native now displays the
  selected month beside `Tổng quan báo cáo`, while `Xem báo cáo` remains the
  explicit reload action. Native coverage is 100/100 with Release and
  base-component guards passing; no backend/API or migration changed.
- Matched the web Budgets empty branch: when no budget items exist, native now
  hides the overall summary card and renders the shared `MPEmptyView` with
  `Chưa có ngân sách.`. Native unit coverage is 101/101 and Release/base
  guards pass; no backend/API or migration changed.
- Matched the web Groups action anatomy on native Categories: the header is now
  navigation-only and the shared outline `MPButton` below it exposes `Nhóm mới`
  with stable ID `category-add-group`. The new outline treatment is a reusable
  base style; category CRUD/tree/API behavior is unchanged. Native coverage is
  102/102 and the Release warnings-as-errors/base guards pass.
- Matched the Stitch transaction editor form anatomy with shared
  `MPFormRow`/`MPDateStepper` bases: wallet, category, note and account-local
  date navigation now use the same icon/value/chevron rows, while the existing
  category/jar rules, API payload and safe-area save footer remain unchanged.
  Native unit coverage is 84/84 and the focused editor UI proof is 1/1.
- Aligned the shared native page inset with the Stitch/web container token:
  `MPMetrics.pagePadding` is now 16pt instead of a screen-local 20pt drift.
  All affected screens continue to use the shared base token and the semantic
  token regression asserts the value.
- Aligned filled native action buttons with the web/Stitch `rounded-full`
  contract through a shared pill-radius token; row and icon button geometry is
  unchanged.
- Removed the convenience-button system-font override so labels inherit the
  shared `MPFont.label` Manrope role.
- Completed the native base typography audit: Markdown, forms, selectors,
  async states, rows and UIKit-backed fields now use `MPFont`/Manrope roles;
  the base-component guard rejects future system-font drift.
- Completed the follow-up selector/date-field sweep: wallet, option,
  multi-option and compact date controls (including menu rows) now inherit
  the shared `MPFont.body` role instead of platform defaults. The final
  simulator unit/UI/build gates are recorded in `docs/work/VALIDATION_MATRIX.md`.
- Matched the Stitch overview header grouping: the visibility control now sits
  beside the balance amount while search and notifications remain in the
  trailing action cluster; existing accessibility IDs and routing are intact.
- Rebuilt the native More/profile landing surface from shared bases: centered
  identity/avatar, account subtitle, dedicated account-management row and a
  Stitch-style support pill in the header. Existing navigation contracts are
  unchanged.
- Historical implementation, later superseded: added the native Google sign-in
  entry point using the existing PKCE client and
  `/auth/mobile/google/exchange`; it stores the same access/refresh session
  as email login and reports missing iOS client configuration without making a
  network call. The focused unit/launch smoke passes 2/2; real Google Cloud
  redirect registration remains a device-UAT gate.
- Re-ran the complete native unit/contract target after the auth and base
  component audit: 83/83 passed on the iPhone 16 Simulator, with a Release
  warnings-as-errors build at `/tmp/mypocket-final-release`.
- Added the Stitch/web profile-card `Quản lý tài khoản` action to native More,
  reusing the shared menu-row base and existing owner-scoped account route.

- Fixed compact iPhone hit-testing in wallet/account secondary screens: wallet
  detail keeps its add-transaction CTA above the persistent shell, while the
  account destination list owns its bottom rows and disables the shell layer
  there. A narrow transparent guard now covers only the selected account-tab
  footprint, preventing repeat-tab taps from activating a nearby More row while
  keeping centered rows such as Hũ chi tiêu tappable. Wallet editor/mutation,
  jar mutation and the 15-destination route sweep pass in isolated simulator
  runs.
- Fixed the shared native UIKit text-field bridge so email and other text
  inputs remain at the 48px base-control height instead of stretching to the
  available form height. This restores the Stitch/web login layout without
  changing input bindings, accessibility identifiers or API behavior.
- Aligned the native bottom-navigation base with the Stitch reference: an
  inset rounded surface with soft elevation and a centered raised add action.
  Primary navigation and the short/long add gesture contracts remain intact.
- Release simulator build with `SWIFT_TREAT_WARNINGS_AS_ERRORS=YES`, project
  guards and base-component tests remain green after the visual base changes.
- Reordered the native overview to match the supplied Stitch hierarchy:
  wallet summary, Money Insider, period report, month detail and recent
  activity. Added stable section identifiers for future authenticated visual
  comparison; all existing owner-scoped data and navigation callbacks remain
  unchanged.
- Native unit/contract coverage is now 76/76 after the overview section-order
  contract; the simulator Debug build and base-component guards remain green.
- Reworked native wallet detail composition around the Stitch ledger hierarchy:
  stable header/balance/summary/all-transactions regions, reference cards for
  goal/basic ledgers, and stable monthly ledger identifiers. Credit statement
  rendering and all wallet mutation contracts are unchanged.
- Native unit/contract coverage is now 77/77 after the wallet-ledger section
  contract; simulator build and base-component guards remain green.
- Reworked wallet create/edit around the Stitch form hierarchy: close/title
  header, grouped reference surface, shared conditional goal/credit fields and
  a persistent safe-area `Lưu` action. Existing validation and API payloads
  remain unchanged.
- Native unit/contract coverage is now 78/78 after the wallet-editor section
  contract.
- Reworked native Reports around the Stitch hierarchy: reference summary card,
  income/spending/net metrics, detail/trend segmentation, chart content and
  stable filter/summary/breakdown/activity identifiers. Existing month
  filtering, reload and owner-scoped report API behavior remain unchanged.
- Native unit/contract coverage is now 79/79 after the Reports section-order
  contract; the targeted Reports UI smoke passed 1/1 on the iPhone 16
  Simulator.
- Added owner-scoped account-action contract coverage for notification
  mark-read and API-key create/revoke. Tests assert the exact session header,
  snake_case create payload, idempotency key and 204 revoke handling without
  contacting a backend.
- Native unit/contract coverage is now 82/82 after the account-action
  contracts; Debug build and base-component guards remain green.
- Native category create/edit forms now render immediately below the screen
  header instead of after the full system category tree. The UI-test scroll
  helper now handles both directions and avoids relying on SwiftUI's transient
  `isHittable` value; category API payloads and owner scope are unchanged.
- The category tree is now flattened into stable depth-aware rows in a
  `LazyVStack`, reducing accessibility snapshot cost without changing tree
  order. Native unit/contract remains 82/82, and the real local API category
  create/update/delete UI flow passed 1/1 on the iPhone 16 Simulator.
- Revalidated the lazy category tree with an 82/82 native unit/contract run and
  a Release simulator build with `SWIFT_TREAT_WARNINGS_AS_ERRORS=YES`.
- Added a disposable local-API iPhone UI proof for Account API-key
  create/revoke; the flow uses a unique fixture name and teardown cleanup while
  preserving the existing session, idempotency and 204 contract tests.
- Verified the full native UI checkpoint on the iPhone 16 Simulator: 20/20
  owner-scoped API-backed cases plus 11/11 non-fixture smoke cases passed in
  bounded result bundles. The disposable database was migrated to version 29
  and teardown left no fixture wallets, transactions, budgets, categories,
  recurring schedules or travel events.
- Added the Stitch add-transaction form contract: centered close/title header,
  expense/income segmented control, wallet/category surface, VND amount
  context, optional detail section, account-local date and safe-area save bar.
- Reworked the native More/account screen into grouped Money Lover-style
  sections with a profile surface while retaining all 15 route IDs and
  owner-scoped navigation behavior.
- Added red-to-green UI coverage for the new form controls and made grouped
  More-route tests reveal scrollable entries before tapping them.
- Added deterministic iPhone UI coverage for Finance Assistant suggested
  questions, report month filtering/reload, and the account API-key editor.
- Added stable accessibility identifiers for report inputs, notification
  mark-read actions, and API-key create/revoke controls so later authenticated
  UAT can target the exact owner-scoped action.
- Native reports now show a shared overview card with income, spending, net and
  counted ledger activity, and Finance Assistant mirrors the web's first-use
  suggested prompts.

## Native Stitch account and transaction parity — 2026-10-07

- Introduced `MPReferenceScreenHeader` and extended `MPScreenHeader`/`MPSegmentedControl`
  with stable accessibility contracts so screens can adopt the Stitch hierarchy
  without changing existing route identifiers.
- Kept all transaction business rules intact: wallet/category applicability,
  active hũ validation, report inclusion, notes, edit/save errors and API
  payloads are unchanged; only the form composition and save placement moved.
- Reconciled iOS screen mapping and backlog docs with the actual
  `Features/Secondary/SecondaryFeatureViews.swift` layout and recorded the
  external physical-device/provider/pixel-signoff gates.

## Unified Money Lover visual port — 2026-10-07

- Ported the captured Money Lover hierarchy into the shared web and native
  renderers: large balance header, wallet icon rows, Money Insider insight,
  week/month report card, airy reference surfaces and persistent center add
  action.
- Kept MyPocket behavior/API as the source of truth. Existing transactions,
  wallets, jars, budgets, reports, AI entry, Finance Assistant, feedback and
  account routes remain mounted; the new cards only consume owner-scoped live
  data and link to existing routes.
- Added semantic reference-card tokens and native/web base components instead
  of screen-local styling. The attached Stitch archive is now recorded as the
  visual source contract in `docs/design/references/STITCH-MY-POCKET.md`; no
  source HTML or assets are copied into the runtime bundle.
- Hardened the shared native `MPTextField` with a UIKit-backed input bridge,
  stable accessibility identifiers and a deterministic clear action. This
  prevents SwiftUI focus updates from dropping characters or appending edits to
  stale text buffers in wallet, budget, category and recurring editors.
- Added explicit API-backed simulator coverage for recurring edit persistence:
  the test verifies the updated name through the local API before checking the
  rendered row, then runs the due schedule and removes its fixtures.
- Final simulator gate passed 102/102 tests with 0 failures and 0 skips on the
  iPhone 16 Simulator; Release static analysis, project guards and web
  design/type/build/auth checks are green. Production and physical-device
  gates remain intentionally separate.

## Production backend migration and rollout — 2026-10-06

- Created and validated a pre-migration PostgreSQL custom-format backup on
  `vm100-prod` before applying the forward migrations.
- Applied production migrations from version 27 through version 29 and
  verified the database is clean (`dirty=false`). No production data reset or
  destructive operation was used.
- Rolled `mypocket-api` to immutable release image `release-75f7f07` at digest
  `sha256:7718c93a141f91711f58b9dcb5f0b5d716eae738157de44daf23b4653f1abcdb`;
  the final API and worker deployment is `release-73c4c37` at digest
  `sha256:d1f3f3b1bba9648192feccb814bd0823b9bc7df2c80518bf29a89cf77df691c2`.
  The rollout completed with automatic rollback enabled and the public health
  and OpenAPI endpoints returned HTTP 200.
- Resolved the Redis network issue without restarting Redis: added the
  attachable overlay `mypocket-redis-net`, connected `redis-prod` with the
  stable `redis-mypocket` alias, verified `PONG` from `vm100-prod`, and
  switched the API service off the temporary container IP workaround.
- Source for the deployed image is commit `75f7f07` on
  `codex/native-ios-port`; this entry records the production rollout and its
  verification evidence.

## Recurring worker enablement — 2026-10-06

- Added `/app/worker` to the immutable API image and published
  `release-73c4c37` at digest
  `sha256:d1f3f3b1bba9648192feccb814bd0823b9bc7df2c80518bf29a89cf77df691c2`.
- Ran a one-shot production worker pass on `vm100-prod` with
  `WORKER_ONCE=true`; the active-schedule query completed without an error.
- Scaled `mypocket-worker` from `0/0` to `1/1`, using the stable Redis overlay
  and `/app/worker` entrypoint. The API stayed healthy throughout the update.
- Updated `mypocket-api` to the same `release-73c4c37` image so API and worker
  share one reproducible binary set.

## Native email login slice — 2026-10-06

- Native iOS now signs in through `POST /api/v1/login` using the account email
  as the username and a user-supplied password. Tokens continue to use the
  existing Keychain + rotating refresh-token contract; passwords are not stored.
- Removed the user-facing Google login control from the native screen. Google
  backend routes remain available during the migration window for browser
  compatibility and rollback; production Google shutdown is not claimed.
- Verified the password API contract and session persistence with targeted
  XCTest, the full 73-test native unit suite, base-component guards and the
  iPhone 16 Simulator UI target (6 passed, 20 intentional fixture skips). A
  synthetic invalid-credential probe confirmed production `/api/v1/login`
  returns `401 LOGIN_FAILED`; no production account was mutated.

## Simulator-first regression — 2026-10-06

- Full `LOCAL_API_UI` run passed 20/20 native UI cases on the booted iPhone 16
  Simulator, including feedback screenshot-storage fallback and owner-scoped
  mutation cleanup.
- Hardened the portfolio price-refresh UI test to wait for the refreshed
  formatted price instead of a pre-existing card title; the follow-up full run
  passed 20/20 with zero failures.
- Backend normal/race/vet checks, Release analysis, base-component guards and
  the web design/type/domain/build suites passed. Physical-device and
  production-provider gates remain separate.

## Field Ownership

- Human owns release approval.
- AI maintains change entries and links to release notes.

This file is the first-release baseline for the current MyPocket snapshot. Earlier
development notes remain available in Git history and are intentionally not presented
as active release entries here.

## [Unreleased] - 2026-10-13

### Changed

- Production now routes `money.dungxbuif.com` directly to the Go API and keeps
  the deployed web service scaled to zero. The iOS app's `/api/v1` base path,
  API health, and Swagger docs remain available.

### Verification

- Production API and worker are 1/1; web is 0/0. Public health and Swagger UI
  return HTTP 200; the origin root no longer serves the web bundle.
- No database, schema, migration, credential, or financial data operation was
  performed.

## [Unreleased] - 2026-10-07

### Fixed

- Native iOS design-system parity: primary CTAs use the Stitch `#4caf50`
  brand token, action/focus colors use `#006e1c`, and shared fields match the
  web/Stitch card, border, spacing and focus-ring treatment.
- Bundled the OFL-licensed Manrope variable font from the Google Fonts
  repository and switched `MPFont` to the registered font family, removing
  the previous system-face fallback from the native reference renderer.
- Centralized native typography in `MPFont` using the Stitch measured scale
  (32/20/17/15/13/14/12/24); the native app registers the bundled Manrope
  variable font through `UIAppFonts`.
- Ported the Stitch/Money Lover reference hierarchy into web/native overview
  surfaces, including the live Money Insider and week/month report cards.
- Verified the shared native add-action contract on the iPhone 16 Simulator:
  a short tap opens the manual editor and a 500ms hold opens AI entry without
  the follow-up tap action overwriting that route.
- Fixed native bottom navigation sizing so its safe-area surface and centered
  add-transaction action stay at the bottom of the viewport and never cover
  secondary menu rows; the complete More-route simulator sweep is green.
- Completed the native wallet-management handoff: the wallet list now has a
  shared back action when opened from More, and selecting a wallet routes to
  the account-scoped transaction ledger while the explicit “Chi tiết” action
  continues to open the specialized wallet detail surface.
- Added the credit-limit metric to both native credit entry points so the
  statement surface matches the web credit contract alongside debt, available
  credit, amount due and payment status.
- Ported the shared add-action long press: a 500ms hold opens AI transaction
  entry while a normal tap continues to open the manual transaction editor.
- Debug iOS builds explicitly enable SwiftUI Live Preview/hot reload settings;
  Release API configuration is unchanged.

- Fixed feedback submission when development runs without private S3 storage.
  The backend no longer panics on a typed-nil storage interface; it returns a
  controlled screenshot error, and both web and iOS preserve the feedback with
  a text-only fallback. Configured production storage still receives the
  captured PNG.

- Added real Chromium feedback E2E coverage through the Vite proxy, including
  capture, controlled storage failure, JSON fallback, persisted owner state and
  fixture cleanup.

- Replaced the disabled savings-wallet notification toggle with a persisted
  `goal_notifications_enabled` preference, owner-scoped `GET /notifications`
  inbox and idempotent mark-read route. Web and iOS use shared/base controls;
  notification timestamps use the authenticated account timezone; push/APNs
  and scheduled fan-out remain separate follow-up work.

- Native account timezone changes now update the persisted authenticated session
  context immediately, so notification and calendar surfaces use the new IANA
  timezone without requiring a logout or app restart.

- Native wallet management now matches the web wallet-scope contract: tapping
  a wallet row opens the transaction ledger with that wallet selected, while an
  explicit `Chi tiết` action remains available for balances, progress, credit
  statements and transaction editing. Clean iPhone 16 Simulator verification
  passed 69/69 native contracts and 19/19 API-backed UI tests with no leftover
  fixture wallets.

- Fixed native portfolio summary decoding for `asset_id`, `realized_pnl`,
  `unrealized_pnl` and total P/L fields. The API-backed iPhone 16 Simulator
  test now creates an owner-scoped asset, updates its manual price through the
  native UI, verifies the refreshed value and removes the unused fixture.

- Native Finance Assistant and AI-entry replies now use the shared
  `MPMarkdown` base renderer for headings, emphasis/code, lists, fenced code
  and pipe tables. Raw assistant Markdown is no longer shown as an unreadable
  delimiter string; native parser coverage is included in the 69/69 contract
  suite.

- Finance Assistant requests now prepend a bounded, versioned MyPocket product
  handbook. It grounds feature/navigation answers, routes financial claims to
  owner-scoped tools and allows only a validated wallet-creation proposal; the
  native/web confirmation cards call the existing wallet API explicitly, while
  category/budget/jar/transaction writes remain blocked. The orchestrator
  contract tests cover this system-context injection.

- Added `propose_create_wallet`, a strict no-write advisor tool that returns a
  confirmation card for basic, savings and credit wallets. Web and iOS use the
  existing owner-scoped wallet API only after an explicit confirmation.

- Wallet creation money fields now use the shared web `AmountField` base with
  formatted VND display and calculator input. Goal-wallet notification
  preferences are persisted and rendered through the shared/base controls;
  push/APNs delivery remains a documented follow-up.

- Fixed the native wallet-detail create/edit regression. The custom snake-case
  decoder now maps API `wallet_ids` to Swift `walletIDs`, category metadata no
  longer drops the detail screen into an error state, and the add action stays
  disabled until required metadata is ready. The iPhone 16 Simulator proof is
  green: 67/67 native contracts, 17/17 local API-backed UI tests and 0 failures
  in the default UI suite (11 intentional skips).

- Transaction category integrity is now enforced across the database, API and
  web/iOS editors. Ordinary income/expense, recurring and credit entries must
  use an applicable visible group; clients prefill the first valid group, while
  adjustment rows remain the explicit uncategorized exception. Migration
  `000028_transaction_category_required` backfills the canonical fallback
  groups before adding the database check.

- AI-entry live regression coverage now matches the approved review-first
  fallback: an unclear wallet is prefilled with the first supplied wallet and
  still carries a review question. DeepSeek-V4-Flash text, tool-call and
  strict-JSON-schema probes pass with synthetic data; no ledger writes occur.

- OCR/AI live pipeline verification now follows the production image contract:
  private S3 PUT/signed-readback, OCR `mode=wait` Base64 submission and
  DeepSeek-V4-Flash extraction pass 5/5 cases with 24/24 semantic fields
  (100.0%). Receipt images are classified as expenses unless the source
  explicitly describes income, refund or reimbursement received; no ledger
  writes occur in the probe.

- Tightened extraction classification for internal transfers: one explicitly
  stated transfer event keeps one draft and one amount; the live JSON Schema
  probe now passes the transfer-splitting regression as well as the other four
  synthetic cases.

- Native AI-entry attachment regression coverage now verifies twenty valid PNG
  thumbnails, the picker cap, close/remove behavior and picker re-enable on the
  iPhone 16 Simulator; the signed UI suite passes 17/17.

- Native base-component hardening moved remaining feature-level raw text/icon
  rendering into `MPText`/`MPIcon`; the guard now rejects raw `Text` and
  `Image` in feature code, and the full signed UI suite remains 17/17 after
  correcting decorative-icon accessibility labels.

- Native feedback capture now hides the floating feedback trigger for one
  rendered frame before taking the attached screenshot, preventing the
  feedback control from appearing in its own context. The signed simulator UI
  regression passes 16/16.

- Native feedback screenshots now use the backend's accepted bounded PNG
  contract; complex screen captures are downscaled to 1 MiB or less and sent
  as `screen.png`/`image/png` instead of rejected JPEG or oversized parts.

- Native recurring numeric drafts now validate thousands grouping strictly:
  valid values such as `5.000.000` remain supported, while mixed characters,
  whitespace inside a number and malformed separators are rejected instead of
  being silently stripped before a schedule write.

- Native iOS simulator stability: replaced the SwiftUI number-pad keyboard
  toolbar in the shared amount field with a UIKit input accessory. This keeps
  the `Xong` dismissal action and removes the invalid-frame runtime fault seen
  while scrolling mutation forms. The four affected API-backed UI tests pass
  4/4 on the iPhone 16 Simulator.

- Native wallet detail now preserves immutable ledger semantics: ordinary rows
  open the detail action flow for edit/delete, transfer rows use paired
  transfer actions, adjustment rows are read-only with direction-aware signed
  amounts, credit rows stay in the credit statement, and Travel Mode linking
  is limited to ordinary non-credit rows. The simulator contract suite is
  62/62 and the API-backed UI suite is 15/15.

- Native AI proposal editing now matches the ordinary transaction field
  contract: account-local date/time is preserved, stale existing hũ selections
  remain visible and require explicit resolution, and transfer-out categories
  cannot receive a hũ. Report inclusion remains editable and is sent in the
  proposal patch.

- Native ordinary transaction editing now matches the web form contract for
  account-local date/time, report inclusion and hũ assignment. Eligible basic
  and goal expense wallets show active account-month hũ choices; inactive
  existing assignments stay visible and are rejected explicitly until cleared
  or replaced. Type, wallet and category changes clear incompatible hũ values.
  Policy tests, the manual editor UI path and the complete signed iPhone 16
  `LOCAL_API_UI` suite pass (61/61 unit, 15/15 UI).

- The native local API UI harness no longer depends on Keychain entitlements
  when the simulator app is built unsigned. `-UITestAuthenticatedAPI` now uses
  a DEBUG-only in-memory session store, while normal and Release builds retain
  Keychain-backed sessions. This fixes the false login-gate failure after a
  successful disposable OAuth exchange (`errSecMissingEntitlement -34018`).
  The complete iPhone 16 `LOCAL_API_UI` suite passes 15/15.

- Native AI transaction-entry review now treats unknown/transfer model output
  as `Chưa xác định — chọn loại` until the user explicitly selects thu/chi.
  The editor exposes shared selectors for type, wallet, category and active
  month hũ, plus an explicit report-inclusion choice; invalid category/hũ
  combinations are cleared before the existing proposal PATCH/approval flow.
  The deterministic iPhone 16 review fixture and full signed `LOCAL_API_UI`
  suite pass (15/15); native XCTest is 59/59.

- Native Travel Mode now matches the web contract for active-event context,
  explicit date scope, safe delete confirmation, and the rule that only new
  ordinary income/expense transactions auto-link to the active trip.

- Native recurring schedules now show account-timezone next-run dates,
  localized type/frequency, wallet, note and active state; the screen explains
  ordinary-transaction semantics and confirms deletion without removing rows
  already created in the ledger.

- Native reports now include the month-summary category/type/count breakdown and
  the ledger activity explanation alongside Insider metrics, while keeping the
  Insider view usable when the optional month-summary request fails.

- Native credit statements now show positive current debt, localized payment
  status and credit-entry kinds, optional due-date context, and note-first row
  subtitles through shared base components.

- Native portfolio asset cards now show weighted average cost, realized and
  unrealized P/L, current value or explicit unknown pricing, plus account-timezone
  buy/sell history with quantity, price, fee and note context.

- Native user-facing labels now translate wallet, category, credit, feedback and
  Assistant status values through one shared vocabulary; API enum values remain
  unchanged on the wire.

- Native Tháng summary now decodes jar usage, uses bounded account-local month
  selection, shows period/status/category/jar details, protects dirty notes,
  and opens the selected month in Hũ chi tiêu.

- Native feedback submission now trims title/description and rejects
  unsupported feedback types before JSON or screenshot multipart requests.

- Native portfolio asset drafts now trim symbol/name values before submission,
  reject whitespace-only values, and expose a shared-header refresh action.

- Native goal-wallet detail now matches the savings summary contract: it shows
  reached/remaining amount, account-local target-day status, bounded progress,
  and the explicit target amount using shared base components.

- Native Hũ chi tiêu now uses a bounded account-local month selector and
  shared summary metrics for actual income, actual spending, allocated and
  unassigned spending. It warns (without blocking ledger writes) on
  over-allocation, keeps historical month configurations read-only, and adds a
  selected-jar cumulative report with stale-state clearing on month changes.

- Native category management now matches the backend/web scope contract:
  system categories cannot be deleted or have metadata rewritten, while
  applicable wallet IDs can be updated through the dedicated wallet-scope
  endpoint. Personal categories keep full editing controls.

- Native wallet editing now carries an explicit create/edit presentation payload,
  so an existing wallet reliably sends `PATCH /wallets/:id` instead of opening
  a create draft. The shared amount-field base adds a keyboard “Xong” action so
  credit notes remain reachable while the number pad is open.
- Added signed iPhone 16 simulator business-mutation coverage for wallet
  create/update, atomic transfer create/delete and credit entry/payment
  refresh. The complete `LOCAL_API_UI` suite passes 14/14 and leaves zero
  disposable wallets, transactions or feedback rows.
- Native transaction detail now selects Travel Mode events by stable ID rather
  than display name, and balance adjustments now preserve the account-local
  calendar day instead of the device timezone. Native XCTest is 48/48 and the
  signed simulator UI suite remains 14/14.
- Native Wallet Detail now has a signed simulator mutation smoke that creates a
  real expense through the API, verifies the persisted row, edits its note, and
  verifies the updated row. The complete API-backed iPhone 16 UI suite is now
  11/11; the disposable fixture wallet is removed in teardown.
- Native financial draft fields now reject malformed integer input instead of
  silently stripping non-digit characters. A shared strict parser covers
  transaction, transfer, adjustment, wallet, credit, jar, budget, assistant
  proposal and portfolio price/trade paths while preserving explicit recurring
  display normalization. The regression suite is now 47/47 unit tests and
  10/10 signed iPhone 16 API-backed UI tests.
- Re-ran the native iPhone 16 simulator regression after the goal target-date,
  recurring, jar-allocation and portfolio-trade validation fixes: 45/45 unit
  tests and 10/10 API-backed UI tests pass, with no
  disposable `Fixture*` wallets left behind. API-backed UI tests retain normal
  simulator ad-hoc signing so Keychain fixture sessions can be persisted;
  `CODE_SIGNING_ALLOWED=NO` remains for pure unit/build checks only.
- Native recurring editors now reject non-positive amount/interval values and
  unsupported type/frequency or reversed end-date drafts before sending an API
  request; the contract suite now passes 45/45 with the portfolio validator.
- Native jar allocation drafts now mirror the backend contract: fixed values
  stop at the JavaScript-safe integer ceiling and percentage values must be
  finite, positive, at most 100% and no more precise than two decimals.
- Native portfolio trade drafts now validate buy/sell, positive quantity
  precision and non-negative integer VND price/fee values locally, avoiding
  silent digit stripping before the API request.
- Native API requests now carry a UUID `X-Request-ID`; a JWT refresh retry
  keeps the same correlation ID so server errors can be traced end to end.
- Native transfer forms now exclude credit wallets and serialize the selected
  transfer day in the account timezone instead of the device timezone.
- Native wallet detail now refreshes the wallet summary after loading and keeps
  valid transaction rows visible when optional category metadata is unavailable.
- Native UI smoke tests now start from a deterministic unauthenticated state
  with the DEBUG-only `-UITestUnauthenticated` fixture, clearing only simulator
  Keychain/biometric state. The iPhone 16 suite passes 10 tests (5 passed, 5
  explicit API-fixture skips).
- Opt-in native API-backed UI tests now seed and tear down their own basic and
  credit wallet fixtures through the local API; the full `LOCAL_API_UI` suite
  passes 10/10 without relying on leftover simulator or database state.
- Native AI-entry attachment selection now stays disabled until private
  OCR/storage capability is configured; text-only input remains available.
- Native aggregate/basic ledgers now match the approved Week/Custom contract:
  Monday–Sunday account-local ranges, bounded previous/next week navigation,
  no all-time tab, and shared `Tiền vào`/`Tiền ra` cashflow summary.
- Native goal-wallet target dates now round-trip as account-local calendar dates,
  avoiding UTC/device timezone day shifts in the editor.
- Native session restore now refreshes an expired access token before enabling the
  Face ID lock gate. If the refresh token is expired or rejected, Keychain state
  and the biometric preference are cleared instead of opening an invalid session.
- Native category editing now preserves all applicable wallets. The shared
  multi-select base uses an empty `wallet_ids` selection for the documented
  all-wallet scope, so editing a multi-wallet category no longer silently keeps
  only the first wallet.
- Shared native buttons now apply a rectangular hit shape to their rendered
  control bounds, fixing compact “Thêm” rows that could appear visible but fail
  to open a destination in simulator/device UI automation.
- Native ledger period filters now exclude rows with malformed timestamps instead
  of accidentally including them, wallet detail no longer truncates the API's
  transaction history at 50 rows, and Finance Assistant keeps a still-running
  run cancellable when its local polling window expires.
- Debug simulator builds now expose `-UITestAuthenticatedAPI`, which exchanges
  the local fixture OAuth payload and persists a disposable session so an
  authenticated overview smoke uses the real URLSession/API path instead of a
  fake token.
- Native transactions now support the web parity bulk-delete flow with base
  selection controls, 100-row/immutable-row guards, atomic confirmation and a
  visible error that preserves the selection. Typed `204 No Content` responses
  are accepted for delete mutations instead of being decoded as JSON.
- Native Finance Assistant now restores one owner-keyed conversation, loads the
  latest 50 messages and read-only monthly overview on entry, pages older
  messages, and renders structured overview/source data without storing message
  text in UserDefaults. The API-backed simulator smoke covers the disabled
  capability response and the live overview contract.
- Native credit ledger entry/payment forms now match the web fields: entry kind,
  applicable category, payment source wallet, amount and optional note are all
  preserved in the credit API payload.
- Native basic/goal wallet detail now matches the web detail flow with
  account-timezone monthly groups, category/note labels, income/expense totals,
  and shared transaction add/edit actions.
- Native transaction ledger now uses the shared overflow menu for period,
  grouping, transfer, adjustment and bulk actions; rows show category/wallet
  context and signed amounts, while goal/credit scopes hide ordinary period
  controls.
- Selecting a credit wallet from the main native wallet list now opens the same
  credit statement, entry and payment actions as the dedicated credit route.
- Fixed native API query construction so credit statements, reports, jar views
  and Assistant history send query parameters as URL queries instead of
  accidentally escaping the delimiter into the path.
- Native transaction filtering now switches selected goal and credit wallets to
  their dedicated detail surfaces, so credit wallets no longer expose the
  ordinary transaction editor from the ledger tab.
- Native ledger loading now keeps valid rows visible when optional category or
  profile metadata fails; only the required transaction/wallet payload blocks
  the screen.
- Native portfolio now shows current/unrealized metrics, keeps price drafts
  independent per asset, allows clearing an unknown price, and preserves the
  selected trade date.
- Native recurring schedules now exclude credit wallets and filter categories
  by expense/income type, clearing stale category selections when the type
  changes.
- Native selectors now render localized semantic labels while preserving raw API
  enum values, and jar allocation mode changes clear stale drafts and reject
  zero-percent allocations to match the web validation contract.
- Native ordinary transaction and AI proposal editors now exclude credit
  wallets and clear incompatible categories on wallet/type changes; aggregate
  credit rows remain read-only and route mutations through the credit ledger.
- Native budget and balance-adjustment selectors now exclude credit wallets, and
  budgets only offer expense categories, matching the web scope rules.
- Native ended budgets are now view/delete-only; the editor no longer exposes a
  stale save path after the budget's end date.
- Native portfolio trade dates now use the account timezone and local-noon
  serialization, preventing device-timezone day shifts.
- Native wallet detail month headers now render real calendar labels, and Travel
  Mode rejects whitespace-only names, malformed dates and reversed date ranges
  before submission.

### Verification

- Native iOS simulator regression passed on iPhone 16: 45 unit/contract tests and
  5 standard authenticated UI smoke tests, with base-component and Xcode project
  guards. The Release simulator build also passed with warnings treated as
  errors, and the installed app launched successfully.
- An opt-in API-backed wallet-detail UI smoke passed with a seeded disposable
  wallet, opened the transaction editor fields, and deleted the fixture with a
  204 response afterward.
- The opt-in API-backed Assistant UI smoke passed on the same iPhone 16 using
  `SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG LOCAL_API_UI`, the disposable local
  API, and the `-UITestAuthenticatedAPI` fixture; no production credentials or
  data were used.
- The API-backed simulator fixture rendered the authenticated overview against
  local `:8080` with empty owner data; no production credentials or data were
  used.
- The authenticated UI sweep opened and returned from all 13 destinations in the
  “Thêm” menu; this caught and fixed the compact-row hit-target regression.
- The opt-in API-backed credit-wallet smoke passed on the iPhone 16 simulator,
  including the Giao dịch-tab and Ví-tab routes plus statement action buttons.
  Its disposable credit fixture was deleted with an HTTP 204 response after
  the run.
- Refresh rejection during an authenticated request now clears the native
  Keychain session and biometric preference through an auth invalidation hook;
  the regression suite covers the 401 → refresh 401 path.
- Backend race/integration verification passed against disposable PostgreSQL and
  Redis. Transfer browser/integration harnesses now cover linked update/delete
  semantics and idempotency-key cleanup.
- Feedback was verified through JWT, scoped user API key, service-token agent
  lifecycle and changelog publication; Redis feedback audit events were observed.
- AI-entry browser regression fixtures now generate ledger rows in the current
  account-local week, preventing calendar drift from hiding the expected grouped
  rows in future runs.
- Backend test fixtures were normalized with `gofmt`; `go vet ./...` and the
  warning-as-error Swift simulator build remain green.

### Release gates still open

- Provider-backed AI/OCR, real Google iOS OAuth credentials, authenticated
  staging/production smoke and physical-device validation remain required before
  a production release claim.

## [1.0.8] - 2026-10-01

### Fixed

- Finance Assistant now accepts a bounded batch of up to eight read-only tool
  calls from one model response. This prevents valid multi-query answers from
  failing when the provider returns five or more parallel finance lookups.

### Verification

- Added a regression test covering five tool calls in one provider response;
  backend tests and the frontend release gate remain required before rollout.

### Deployment

- API image `registry.dungxbuif.com/mypocket-api:release-46c48f91`
  (`sha256:2be9c9a189e7caee55f8b6fdd9e16a0a3dec1eaa4fff55f10501f65dcfded226`)
  is running in production; the service is 1/1 and `/api/v1/health` returns 200.

## [1.0.7] - 2026-10-01

### Added

- Travel Mode now has owner-scoped event CRUD, one active event per account,
  ordinary transaction auto-linking, and explicit transaction link/unlink.
  Deleting an event clears links without deleting ledger rows or changing
  report inclusion. Recurring, transfer, adjustment and AI approval paths do
  not auto-attach events.
- Credit entry categories now enforce applicable-wallet scope in both the
  handler and repository transaction.

### Verification

- `go test ./...`, `go generate ./cmd/api`, `npm run check:design`,
  `npm run typecheck`, `npm run test:design`, `npm run test:transactions`,
  `npm run test:calendar`, `npm run test:transaction-jars`, and `npm run build`
  pass locally. PostgreSQL integration tests remain environment-gated by
  `TEST_DATABASE_URL`.

### Deployment

- No production deployment is claimed by this local implementation commit.

## [1.0.6] - 2026-09-30

### Fixed

- Transaction ledger wallet scope now follows the supplied wallet-selector reference:
  the compact wallet capsule opens the shared `Chọn Ví` sheet with aggregate,
  included/excluded wallets, real balances, add-wallet and disabled-link states.
  Selecting a wallet keeps the existing account-local week/custom ledger behavior.

### Verification

- `npm run test:wallet-scope`, `npm run check:design`, `npm run typecheck`,
  `npm run test:design`, `npm run test:transactions`, `npm run test:calendar`,
  `npm run test:transaction-jars`, and `npm run build` pass locally.

### Deployment

- Production web service converged on
  `registry.dungxbuif.com/mypocket-web:feedback-ui-wallet-design-20260930-0700`
  (`sha256:933dd62630e3ee5ae7917c6ddaab36b3d858bc58f2fdb0abb87cc2dd5e36d80e`).
  Public HTML serves the new bundle and `/api/v1/health` returns 200.

## [1.0.4] - 2026-09-30

### Fixed

- AI transaction-entry proposals now normalize date-only model output (`dd/MM/yyyy`,
  `dd-MM-yyyy`, or `yyyy-MM-dd`) in the account timezone instead of silently replacing
  a recognized date with today; the missing-time assumption is shown for review.
- Exact duplicate proposals within one OCR/text submission are merged while preserving
  review questions from the duplicate rows.

### Deployment

- API image `registry.dungxbuif.com/mypocket-api:feedback-api-ai-date-20260930-0011`
  was rolled out to production and verified healthy.

## [1.0.5] - 2026-09-30

### Added

- Login and Google OAuth responses now include rotating refresh credentials;
  `POST /api/v1/auth/refresh` consumes a refresh token once and issues a new
  access/refresh pair.
- The web client retries one expired-session request through the refresh route
  and keeps API-key requests out of the refresh flow.

### Deployment

- API `feedback-api-refresh-20260930-0041` and web
  `feedback-ui-refresh-20260930-0032` were rolled out and their public health
  and invalid-refresh checks passed.

## [1.0.2] - 2026-09-30

### Fixed

- Increased the frontend API proxy read/send timeouts to 240 seconds so the
  bounded OCR/model processing window does not turn into an HTML 504 response.

## [1.0.3] - 2026-09-30

### Fixed

- Category search now promotes a parent group when the query matches a child
  category, so matching groups are visible at the top of the result.

## [1.0.1] - 2026-09-29

### Fixed

- Recent transactions on the overview now show the account-local date and time
  before wallet and note metadata.
- Feedback routes accept owner-scoped API keys with `feedback:read` and
  `feedback:write` scopes.

### Deployment

- Production API and web services were rolled out to the verified registry
  images after the backend and frontend checks passed.

## [1.0.0] - 2026-09-24

### Deployment note

- Homelab `money.dungxbuif.com` was redeployed on 2026-09-24 from the
  `feature/wallet-management` branch. Production PostgreSQL schema was reset
  and migrated to version 21; Redis DB 1 was flushed. A pre-reset PostgreSQL
  dump was kept on Pi5 under `/home/dungxbuif/backups/mypocket/`.
- Production now uses Docker images `homelab/mypocket-api:0ff84828-deploy-20260924015529`
  and `homelab/mypocket-web:0ff84828-deploy-20260924015529`. The old
  `mypocket-worker` Swarm service is scaled to zero because this code snapshot
  has no `cmd/worker` binary.
- Production AI entry, receipt OCR, and Finance Assistant are enabled through
  server-side environment variables. MyPocket reuses the shared homelab LLM and
  OCR credentials; no provider keys are exposed to the browser or committed docs.
- The production web proxy accepts the same 101 MiB AI-entry upload envelope as
  the backend so receipt images/PDFs are not rejected before OCR processing.
- The production client now normalizes account and AI-entry timezones before
  submission, falling back to `Asia/Ho_Chi_Minh` when a browser/webview reports
  an empty or non-IANA timezone such as `Local`.

### Added

- Authenticated wallet, category, transaction, budget, jar, account-timezone, feedback,
  and local Finance Assistant slices are present in the current Stage v1 codebase.
- AI transaction entry supports text and receipt review proposals with wallet/category
  suggestions, duplicate handling, explicit user review, and bulk save controls.
- Finance Assistant exposes owner-scoped read-only finance tools, conversation history,
  typed cards, local API-key scopes, and best-effort Redis access audit metadata.
- Transaction ledger supports aggregate/basic-wallet weekly and custom periods, savings
  wallet history, provisional credit history, wallet filtering, and internal transfer
  entry from the transaction options menu.
- Design documentation now follows `system / atoms / molecules / organisms / templates /
  pages / references`; owner PNG/HTML bundles are retained as non-runtime evidence.
- Native More profile help now opens the existing feedback/changelog surface;
  the visible help affordance no longer silently ignores taps.
- Wired the native overview header notification bell to the existing
  owner-scoped notifications screen; search remains presentation-only until a
  shared web/API contract is introduced.
- Added the shared native `MPBottomNavigationInset` base to Overview, More and
  secondary scroll screens so content reserves the persistent shell navigation
  area consistently on compact iPhones.
- Added a fixture-backed Overview reachability regression that scrolls to the
  final recent-transactions section and verifies it remains above the shell.
- Wired the native Google PKCE client into the shared auth screen; successful
  mobile exchange now uses the same persisted refresh-token session path as
  email/password login, while missing OAuth configuration fails clearly.
- Native unit/contract coverage is now 83/83 after the Google auth wiring.
- Removed the last screen-level native font override from the Overview metric;
  all native feature typography now resolves through `MPFont`.

### Changed

- The active release narrative is reset to `1.0.0`; old release prose is retained only
  in Git commits, not carried forward as a second active release history.
- Design contracts use page terminology for route-level specifications and a dedicated
  references tree for visual evidence.
- AI provider/model configuration remains environment-driven; credentials are not stored
  in documentation or source control.

### Fixed

- Corrected wallet-scoped weekly ledger filtering so totals and rows use the same
  account-local period predicate.
- Corrected AI-entry empty/503 failure paths for bounded model output and nullable usage
  initialization; incomplete proposals remain reviewable instead of being auto-saved.
- Corrected OCR attachment handling for validated image/PDF inputs and bounded wait/poll
  behavior without exposing provider secrets or financial payloads in logs.

### Documentation

- Added the approved release-baseline detail design and inventory.
- Reconciled design indexes, page contracts, system behavior links, work tickets, backlog,
  validation matrix, context, and agent-readable transaction guidance.

### Known release gates

- Production deployment and public release approval are not claimed by this entry.
- Finance Assistant SSE/reconnect, durable Redis audit delivery/alerting, configured-
  provider browser proof, and full owner UAT remain open where the validation matrix says
  pending or not run.
- Credit-card statement/payment accounting, recurring transactions, advanced reports,
  and Travel Mode runtime remain separate incomplete scopes.
- Frontend `npm run check:design`, lint, build, and tests must be rerun in an environment
  with Node installed; this cleanup environment reported `env: node: No such file or
  directory`.

### Native simulator deterministic-session regression — 2026-10-06

- Authenticated UI tests now use an in-memory session for both deterministic launch
  modes, preventing stale Keychain credentials from reaching real or fixture data.
- The More-route sweep reuses one authenticated process instead of terminating and
  relaunching between destinations, avoiding the Xcode 27 simulator runner kill
  while still exercising every destination and back action.
- Native contracts remain 65/65; all 9 API-backed flows pass as isolated local-
  fixture invocations.

Finance Assistant responses now render through a safe shared Markdown molecule:
headings, lists, inline emphasis/code and pipe tables are semantic UI instead of
raw model delimiters. Model HTML is never injected. The advisor history and
rendering contracts pass via `npm run test:ai-advisor`; design guard, typecheck
and production build remain green.

Wallet selection now has one ledger destination: choosing a wallet from account
management navigates to `/transactions?wallet_id=<id>` and applies the same
wallet-scoped weekly ledger used by the transaction selector. The old separate
wallet-detail route is no longer opened by that selection path. Coverage is in
`npm run test:wallet-scope`, with design, typecheck and build gates rerun.

Finance Assistant pending cards can now be revised through natural follow-up
messages without creating a second resource proposal. The previous card stays
in history as superseded, the replacement still requires explicit confirmation,
and proposal cards share a more compact reference-style layout with friendly
labels instead of internal identifiers.
## Unreleased

- Added owner-scoped bank notification import inbox and account mappings with
  review-first/automatic safety gates, idempotent ledger writes, REST/OpenAPI/
  MCP routes, an in-app review screen, and an iOS Apple Shortcut App Intent.
  Apple Pay remains out of scope; device notification/locked execution and
  production migration are still release gates. Automatic mode remains behind
  `BANK_NOTIFICATION_AUTOMATIC_ENABLED=false` by default.
