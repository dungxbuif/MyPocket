# Portfolio page contract

## Web owner isolation — 2026-12-08

The `/account/portfolio` panel is keyed by authenticated owner. A prop-only
owner change also clears old summary and form drafts, starts a new load, and
ignores late responses or write callbacks from the previous owner. A failed
load clears the old summary before showing its error. Run
`npm run test:portfolio-owner-switch` in `app/` for disposable Chromium
A/B, logout, 401 and empty-state coverage. Per-asset trade history now loads
from the owner-scoped `/trades` endpoint and renders chronological buy/sell,
quantity, unit price, fee and account-timezone date. Creating a trade refreshes
the summary and history. `npm run test:portfolio-trade-history` checks readback,
duplicate submit blocking, old-owner response isolation and history 401 in
Chromium. Trade correction and deployed-host acceptance remain open.
The web service adapter types the immutable correction preview/commit pair and
forwards the caller's stable `Idempotency-Key` on commit only. History rows now
open replace or void editors. A reviewed preview displays before/after
position, affected trade IDs and asset version; confirmation freezes the exact
body/key, keeps them for ambiguous retry, and reloads history after success.
The editor keeps its draft on 409 and clears it on owner switch. Chromium
`npm run test:portfolio-correction-ui` covers those states, including changed
dates in the account timezone. A disposable real API acceptance and deployed
host UAT remain open.

## Web asset metadata parity — 2026-12-08

The web panel now matches the native `Sửa tên và mã` overflow action and the
unused-asset delete contract in `SecondaryFeatureViews.swift`:

- `app/src/services/portfolio.ts` types and sends the owner-authenticated
  `PATCH /api/v1/portfolio/assets/{id}` metadata body (`symbol`, `name`) and the
  bodyless `DELETE /api/v1/portfolio/assets/{id}` call described by
  `portfolio_handler.go`. Both read `getStoredToken()` at call time; PATCH
  returns the updated asset and DELETE accepts the empty 204 response.
- Each asset card exposes `Sửa tên và mã`, which opens the shared
  `BaseBottomSheet` form with the current symbol/name prefilled. Empty values
  and values over the server's 32/160 character limits are rejected before any
  request; the draft stays editable and the editor shows the validation or a
  409 duplicate-symbol message. Only a server-confirmed PATCH closes the editor
  and reloads the owner-scoped summary plus trade history; there is no
  optimistic rename.
- `Xóa tài sản` is rendered only after that asset's owner-scoped `/trades` read
  succeeded with zero rows, so traded assets (and assets whose history failed
  or is still loading) never show a destructive action. Confirmation is an
  explicit shared `BaseModal`; the card stays painted while DELETE is pending
  and is removed only by the reloaded summary after a 204. A 409 keeps the card
  and history, shows the trade-history refusal, and reloads so the delete action
  reconciles away instead of hiding history.
- A prop-only or keyed owner switch, logout or panel unmount clears the rename
  draft, delete confirmation and their errors, invalidates pending PATCH/DELETE
  callbacks, and prevents a late response from painting or reloading for the
  previous owner. Busy state blocks repeat submission and dismissal while a
  metadata write is in flight.
- Focused proofs: `npm run test:portfolio-asset-metadata-service` covers the
  typed PATCH/DELETE contract, token rotation, id encoding, 204 and 409
  propagation; `npm run test:portfolio-asset-metadata-ui` drives the real panel
  in disposable Chromium at 375px through delete success, rename success,
  duplicate 409, delete 409 and pending-edit/pending-delete owner switches.
  Deployed-host UAT remains open.

## Web unit and price source — 2026-12-08

The web panel now exposes the native `Đơn vị và nguồn giá` editor per asset:

- `app/src/services/portfolio.ts` types the owner-authenticated
  `GET /api/v1/portfolio/catalog-config`, `PATCH .../assets/{id}/unit`
  (`expected_version`, `unit_label`) and `PATCH .../assets/{id}/price-source`
  (`expected_version`, `price_mode`, optional `product_id`) contracts. Every
  call reads `getStoredToken()` at call time. Asset DTOs now carry
  `unit_label`, `unit_confirmed`, `price_mode`, `market_product_id` and
  `latest_price_source` from `portfolio.go`/`asset_market.go`.
- Each asset card opens the shared `BaseBottomSheet` form with the current unit,
  mode and exact product prefilled. The unit choices come only from
  `asset_types[].units`; automatic mode offers only enabled catalog products
  whose `kind`, `unit`, `currency` and `valuation_side` match the selected
  confirmed unit (`gold`/`chỉ|lượng|phân`/`VND`/`buyback`). Display names are
  never treated as identity, and an incompatible product is cleared when the
  unit changes.
- Saving issues the unit PATCH first. The price-source PATCH then uses the
  version **returned by the unit response**, never the version painted on the
  stale card. A manual source sends no product identity. The editor closes and
  the owner-scoped summary/history reload only after both writes succeed.
- A rejected first write sends no source write. If the second write fails or
  returns 409, the editor stays open and states that the unit write MAY have
  succeeded, that the two writes are not atomic, and that the state may have
  changed; it reloads the real server state, refills the draft from it and
  allows retry with the current version. It never claims the old data was kept.
- Manual price edit remains reachable only when `price_mode === "manual"`.
  Automatic cards explain that the source owns the price and expose no manual
  price input or update action.
- Owner switches, logout and unmount clear the catalog, draft and errors,
  invalidate in-flight unit/source callbacks so the second step is never sent
  for a previous owner, and release the shared write lock. Busy state blocks
  repeat save and dismissal.
- Focused proofs: `npm run test:portfolio-unit-source-service` covers the typed
  catalog, exact request bodies, token rotation, encoded IDs and 409
  propagation; `npm run test:portfolio-unit-source-ui` drives the real panel in
  disposable Chromium at 375px through catalog/prefill, product filtering,
  manual-mode gating, returned-version chaining, second-write 409 with truthful
  reload/retry, first-write 409, pending owner switch and manual price update.
  Disposable real API acceptance and deployed-host UAT remain open.

## Web catalog-first asset creation — 2026-12-08

The web create form now matches the native `Thêm tài sản` catalog contract in
`SecondaryFeatureViews.swift`:

- `app/src/services/portfolio.ts` types `PortfolioAssetCreateInput`
  (`symbol`, `name`, `unit_label`) and sends exactly that body to the
  owner-authenticated `POST /api/v1/portfolio/assets`, attaching the caller's
  stable `Idempotency-Key` when supplied. Manual pricing is the default, so the
  create request sends no product identity. Every call reads
  `getStoredToken()` at call time.
- The create section loads the existing owner-authenticated
  `GET /api/v1/portfolio/catalog-config` on mount. The `Đơn vị` picker offers
  only `asset_types[].units`; create stays disabled until a valid catalog unit
  is selected. Loading, catalog error and empty-catalog states are shown inside
  the section with a `Tải lại danh mục` retry action, and the section never
  invents a free-text unit.
- Symbol/name keep the same trimmed Go UTF-8 byte limits as the edit surface
  (32/160 bytes), so a Vietnamese name that passes JavaScript length can no
  longer reach the API only to be rejected server-side.
- Creating freezes the canonical trimmed body with one `Idempotency-Key` per
  body fingerprint. Three synchronous clicks send one POST. An ambiguous
  network/5xx response keeps the draft and replays the exact same body/key on
  retry; any edit or owner switch invalidates the frozen identity first. A
  definitive 409 shows the duplicate-symbol refusal and keeps the draft without
  claiming success. Only a server-confirmed create clears the draft/key and
  reloads the owner-scoped summary; late responses from a previous owner cannot
  paint or reload for the new owner.
- The existing per-asset unit/source editor, metadata editor, delete gate and
  trade correction flow are unchanged.
- Focused proofs: `npm run test:portfolio-asset-create-service` covers the exact
  body/key contract, token rotation and 409/5xx propagation;
  `npm run test:portfolio-asset-create-ui` drives the real panel in disposable
  Chromium at 375px through catalog gating, trimmed body, rapid-click blocking,
  exact-body/key retry, edit/owner invalidation, in-flight owner isolation, 409,
  UTF-8 limits and failing/empty/recovered catalog states.
  `npm run test:portfolio-asset-create-real-api` passes 1/1 on disposable Go
  API, PostgreSQL, Redis and Chromium for real catalog selection, exact-key
  receipt replay, one owner asset and duplicate 409 draft retention.
  Deployed-host UAT remains open.

## Web trade create with optional wallet settlement — 2026-12-08

The web `Ghi giao dịch` form now matches the native trade/settlement contract in
`SecondaryFeatureViews.swift`:

- `app/src/services/portfolio.ts` types `PortfolioTradeInput` and
  `PortfolioTradeSettlementInput` (`wallet_id`, `principal_category_id`,
  `principal_included_in_reports`, optional `fee_category_id`,
  `fee_included_in_reports`). `createPortfolioTrade` forwards the caller's exact
  body and stable `Idempotency-Key` to the owner-authenticated
  `POST /api/v1/portfolio/assets/{id}/trades` and never generates or retries a
  key itself. Omitting `settlement` keeps the trade portfolio-only.
- Settlement stays off by default. Turning it on lazily loads the existing
  owner-scoped `GET /api/v1/wallets` and `GET /api/v1/categories`. Only
  non-credit VND wallets are offered. Principal categories are active expense
  categories for a buy and active income categories for a sell, filtered with
  the same `categoryAppliesToTransaction` policy as the transaction editor
  (wallet restriction or unrestricted). The fee, only when `fee > 0`, uses an
  active expense category for the same wallet; at zero fee the fee category is
  omitted from the payload. Principal and fee each expose their
  `included_in_reports` switch.
- A confirmed trade clears its draft/key, resets the opt-in editor and reloads
  the owner-scoped summary plus every trade history. The occurred instant is
  account-local noon via `instantFromLocalDateTime`, not browser-local noon;
  quantity must be positive with at most 8 decimals and VND price/fee must be
  non-negative safe integers, rejected before any write.
- While a trade POST is pending, the trade and settlement controls are disabled
  and the handlers reject same-tick edits. This keeps the visible draft and
  frozen body/key stable until the response is resolved.
- The canonical body (including settlement) is frozen with one
  `Idempotency-Key`. Three synchronous clicks send one POST. An ambiguous
  network/5xx/unreadable response keeps the draft and replays the exact same
  body/key; any edit or owner switch invalidates the frozen identity. A
  definitive 409 never claims success, keeps the draft and starts a new retry
  identity. Late option or write callbacks from a previous owner cannot paint
  or reload for the new owner.
- Option loading, empty eligible-wallet and no-applicable-category states are
  truthful, keep create disabled and offer a `Tải lại ví và danh mục` retry.
  Asset creation, metadata/delete, unit/source and correction flows are
  unchanged.
- Focused proofs: `npm run test:portfolio-trade-settlement-service` covers the
  exact settlement body, zero-fee omission, caller-owned key and 409/5xx
  propagation; `npm run test:portfolio-trade-settlement-ui` drives the real
  panel in disposable Chromium at 375px through portfolio-only create,
  account-local noon, lazy owner-scoped options, buy/sell/wallet filtering,
  both report toggles, zero fee, exact-body/key retry, edit/owner invalidation,
  409, option error/empty states, late-callback isolation, held-POST form lock
  and 375px layout. `npm run test:portfolio-trade-settlement-real-api` proves
  buy/sell settlement, lost-response UI retry, exact-key receipt replay and
  portfolio-only wallet isolation against disposable Go API/PostgreSQL/Redis.
  Deployed-host UAT remains open.

## Native list/detail redesign — 2026-11-26

Supersedes the card layout described below where they differ.

- List: `MPHeroValueCard` (today's value, gain/loss with percent) and one
  `MPHoldingRow` per asset. Totals compare only priced holdings; unpriced ones
  are counted in a footnote. Add asset is the header `+`.
- Detail: hero, `Mua thêm` / `Bán`, manual price action, position rows and
  compact history. Rename, unit/price source and delete live in the header
  overflow; trade correction lives in each history row overflow.
- Creating an asset opens its detail page. Pull to refresh replaces `Làm mới`.
- Loads paint the device copy first; trade histories load concurrently.
- Portfolio UI tests still describe the previous layout.

## Native editor workflow — 2026-10-14

List owns summary and flat asset sections only. Add/trade actions open
`mpFullScreenCover` + `MPEditorScaffold`; per-asset trade uses the same editor.
Manual price uses short `mpFormBottomSheet`. No creation fields permanently
above the list. Cancel retains local draft with no API write; errors keep editor
open. Busy state prevents editing, repeated submit and dismissal; success closes
then refreshes. Assets use flat `MPMetric` and history rows inside one surface.
Quantity uses `MPNumberField(.decimal)` with locale normalization and unchanged
positive/eight-decimal financial contract. [Guide](../../../guides/portfolio-ios.md).
Native portfolio VND unit-price, fee, correction and manual-price fields opt into
`MPAmountField(groupsDigits: true)`: canonical integer drafts show Vietnamese dot
grouping while bound values remain ungrouped ASCII digits. Invalid pasted money
strings remain visible for validation; quantity does not use money grouping.
Summary and asset position values use existing compact MPMetric consistently,
through `MPMetricGrid` with shared section/grid rhythm. No metric is hidden;
unknown value still reads
Chưa có giá. Actual SE UI reproduced hero/compact mismatch then verified matching
line heights;191/191 unit/API UI gate passes. Render still has Feedback overlap
on asset identity; floating-content design remains blocked and whole-screen UAT
is not accepted. See completion ticket/validation for exact evidence.
SE API editor error/cancel/create/trade/price proofs pass with server readback;
retry and keyboard/footer screenshots inspected. Final accessibility/device
acceptance and asset-list density sweep remain open. Earlier inline-form proofs
alone do not establish this editor workflow's acceptance.

The portfolio page is an account-scoped ledger for assets that are not
wallet transactions. It uses the same mobile shell, `SurfaceCard`, `Text`,
`BaseButton`, and form atoms as the rest of the web app.

## Native accumulated-assets implementation candidate — 2026-11-01

The native label is `Tài sản tích lũy`. Asset identity, unit confirmation and
price-source metadata are additive optional fields. Cards show quantity ×
unit-price semantics, unknown/stale source labels and masked values. History
headlines use the quantity × unit-price total while the subtitle keeps the
per-unit price and fee. `Sửa giao dịch` is visible and reuses the immutable
correction preview/commit flow. Custom/system unit selection is explicit; the
native client does not claim live market quotes when those APIs are absent.

Tests and builds were intentionally not run for this implementation pass.

## Required states

- Empty state explains that adding a buy creates the first position.
- Each asset shows symbol, name, quantity, cost basis, weighted average cost,
  and realised P/L. A latest manual price shows market value and unrealised
  P/L; without a price the value is labelled “Chưa có giá”, never zero.
- The trade history is chronological and labels buy/sell, quantity, unit
  price, fee, and occurred time. History is append-only; the native correction
  editor previews then commits an immutable replace/void revision after the
  user confirms it. The original row remains in audit history.
- Sell validation remains visible before submit and the API rejects an
  over-position sale.

## API boundary

The page consumes `/api/v1/portfolio/*` only. Portfolio data never changes
wallet balances, transaction reports, budgets, or jars. Quantity is a decimal
string and the backend stores eight fixed-point decimal places. The API is
owner-authenticated, so every web service call reads the current stored session
token with `getStoredToken()` at call time and sends it as the Bearer token.

Native position/valuation data comes from `/portfolio/summary`; immutable
history loads from `/portfolio/assets/{id}/trades` because the summary
repository currently does not populate its optional `trades` field. A
successful buy/sell reloads both sources before the page presents refreshed
position and history.

Asset cards expose a prefilled `Sửa tài sản` editor using the existing
owner-scoped metadata PATCH. The editor changes symbol/name only, keeps the
same asset ID and trade history, retains the draft after an API error, and
reloads summary/history after success. It reuses `mpFullScreenCover`,
`MPEditorScaffold`, `MPTextField`, `MPStatusMessage` and `MPButton`.

Unused-asset deletion uses the existing owner-scoped
`DELETE /portfolio/assets/{id}` contract. The native card shows the shared
destructive action and confirmation only when that asset has no trade history;
success reloads the summary and history. Assets with any buy/sell remain
append-only and do not show a delete action. Historic trade replace/void uses
the preview/commit correction routes, which require a matching server rollout;
there is no direct trade-row PATCH or DELETE.

`Giá đơn vị` is an integer VND price per unit. A buy of quantity `1.5` at
unit price `100000` contributes `150000` VND before fee to cost basis. The
client sends quantity and unit price as separate fields; it never divides an
entered total by quantity.

Task 6 remains presentation-only: summary values are mapped into
`PortfolioReferencePresentation.summaryItems` and rendered by `MPMetricGrid`;
privacy mode marks each populated financial metric as masked at the shared
metric boundary. The screen renders mask glyphs while VoiceOver announces
`Đã ẩn số tiền`; unknown values continue to read `Chưa có giá`.
Asset/trade/price/correction editors continue to use the existing shared editor,
field and confirmation bases and retain their owner/version checks.

## Simulator/API verification contract

The native gate must exercise the real owner-scoped API, not only render the
route: create a disposable unused asset, load it in the native portfolio, set a
manual price, reload the summary and assert the refreshed value card. The
fixture is deleted through the owner-scoped asset delete route after the test.
Trade execution is separately verified through an API-backed native UI buy
that asserts the refreshed position, visible history and persisted trade
fields. Because trade-bearing assets are intentionally immutable and cannot be
deleted through the public cleanup route, remove only that synthetic asset and
trade by exact owner + asset ID from the disposable stage database after the
test. No portfolio fixture may remain in the local database. Append-only trade
math and sell-over-position rules are covered by backend entity tests. The
unused-asset delete UI case is covered by
`testAPIBackedPortfolioUnusedAssetCanBeDeletedWithConfirmation`; its first
rerun is pending because the disposable local PostgreSQL fixture was
unavailable, not because of a product assertion. The trade-flow regression also
asserts that a traded asset has no destructive delete control.
