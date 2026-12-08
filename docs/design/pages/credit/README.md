# Native credit statement

## Task 4 ownership boundary

The credit statement implementation remains in
`Features/Secondary/SecondaryFeatureViews.swift`. This organization slice owns
that composition, its focused tests, and this contract. Wallet routing may
continue to open `CreditView`, but its summary, rows, forms, colors, or spacing
must not be duplicated in `WalletsView.swift`; paired payment accounting and
report exclusion remain unchanged.

Entry: credit wallet scope/detail or More → Sổ tín dụng. Existing wallet selector
is owner-scoped; selected wallet determines statement. Add entry/payment opens
MPFormBottomSheet; category uses shared tree. Payment selects eligible source
wallet; save/reload uses existing Go accounting, not UI-computed balance writes.

Bases: shared credit summary, MPOptionSelector, MPAmountField, MPTextField,
MPDateField, MPCategoryTree, MPTransactionRow and status/error states. Debt is
shown as positive owed amount, payment/refund uses correct semantic direction;
mask privacy applies to all finance displays. Cancel/dismiss must preserve or
discard draft according to shared editor contract, not save implicitly.
List/empty/pending/error, due-date and statement labels are native contracts.
Shared row labels prioritize explicit `credit_kind=payment` over a generic
incoming-transfer label, while keeping neutral transfer amount/icon semantics.
Purchases use category/note/amount like all transaction lists, not a competing
screen-specific row. Unit RED showed Nhận chuyển ví instead of Thanh toán; local
API UI readback now verifies purchase12000, payment7500, linked pair ID and
`included_in_reports=false`. Screenshot inspected; current final189/189 gate
passes185 units and4 selected UI, including this credit entry/payment flow.
[Wallet behavior](../wallets/README.md), [registry](../../platforms/ios-screen-registry.md).

## Planning reference composition — 2026-10-26

Statement totals use `MPFinanceSummaryCard`, action controls remain outside the
summary, and transactions render in one grouped surface using `MPGroupedRow`
and `MPInsetDivider`. `CreditReferencePresentation` supplies section spacing
and accessibility keys consumed by the rendered summary/list; transaction anatomy remains
`MPTransactionRow`.

Statement loading, debt arithmetic, entry/refund/fee/interest creation, paired
payment creation, report exclusion, wallet/category eligibility, and privacy
masking are unchanged. Focused unit tests cover the four-metric masked statement
contract and the exact category/source-wallet selections that enable the
rendered save action. They do not exercise API persistence, paired-payment
creation, or SwiftUI hierarchy. Integrated visual/device acceptance remains a
later redesign gate.

Review remediation evidence (2026-10-27): the four owned reference test classes
passed 24/24 and the normally signed `MyPocketIOSTests` target passed 422/422 on
the iPhone 16 iOS 18.5 simulator. The Release warnings-as-errors build,
base-component guard, and project verification also passed.

## Web account destination — Task 3 slice (2026-12-08)

Slice: [WEB-MOBILE-PARITY Task 3](../../../superpowers/plans/2026-12-08-mypocket-web-port.md) ·
[matrix row 11](../../../work/tickets/WEB-MOBILE-PARITY-20261208-MATRIX.md) ·
[detail design](../../../work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md) ·
[design gateway](../../README.md) · [base contracts](../../system/BASE_COMPONENTS.md).

### Route and composition

- Target route: `/account/credit`, opened from the account menu row
  `Sổ tín dụng`, mirroring native `MoreDestination.credit`. Route registration,
  account-menu row and `FinancePrototypePage` switch are coordinator-owned and
  are **not** part of this slice; the organism is route-ready.
- Files: `app/src/atomic/organisms/CreditLedgerPanel.tsx`
  ([implementation](../../../../app/src/atomic/organisms/CreditLedgerPanel.tsx)) owns
  wallet/category loading, credit-wallet selection and owner-switch state.
  `app/src/atomic/organisms/CreditWalletPanel.tsx`
  ([statement panel](../../../../app/src/atomic/organisms/CreditWalletPanel.tsx)) owns
  statement rendering, entry/payment drafts, idempotent submission and entry
  deletion. `app/src/services/credit.ts`
  ([client](../../../../app/src/services/credit.ts)) owns the owner-scoped
  statement/entry/payment/delete calls and retry-key generation.
- Bases: `ScreenHeader`, `SurfaceCard`, `Text`, `StatusMessage`, `BaseButton`,
  `BaseModal`, `FormField` + `BaseSelect`, and `CreditWalletPanel`
  (`BaseBottomSheet`, `AmountField`, `BaseSelect`, `BaseTextInput`, `Divider`
  internally).
  `className` is layout-only; no local colors, radii, raw controls or
  `SurfaceCard` overrides.

### Props and owner isolation

- `ownerID?: string` — authenticated owner key. `refreshKey?: number` — parent
  refresh token. `preferredWalletID?: string` — optional deep-link target kept
  only when it resolves to an owned credit wallet. `onChanged?: () => void`
  forwards a successful credit mutation to the parent.
- Changing `ownerID` immediately clears wallets, categories, selected wallet
  and errors before the next request, and a monotonically increasing request
  generation discards any response started under the previous owner. A slow
  response from owner A can never repaint the screen after owner B signs in.
- The panel loads owner-scoped `GET /api/v1/wallets` and
  `GET /api/v1/categories`; the stored JWT is read per request by the existing
  services. Only `wallet.type === "credit"` wallets appear in the selector.
  The full owner wallet list is still passed to `CreditWalletPanel` so card
  payments can select a non-credit source wallet.

### States

- Loading (first load, no wallets yet): `Đang tải sổ tín dụng...`.
- No credit wallets: `Chưa có ví tín dụng. Tạo ví loại tín dụng trong mục Ví.`
  with no statement or action controls.
- Wallet load error: `Không thể tải ví tín dụng.` with `Thử lại`.
  A failed category load keeps the selected statement readable and shows
  `Không thể tải nhóm giao dịch. Chưa thể thêm bút toán tín dụng.` so entry
  stays disabled instead of failing silently.
- Statement loading, statement error, empty statement and mutation errors stay
  inside `CreditWalletPanel`; the panel is never reimplemented here. A failed
  entry/payment keeps the sheet and draft so the same intent can be retried.
- A network/ambiguous submission error shows
  `Chưa nhận được phản hồi nên chưa biết đã ghi hay chưa. Hãy thử lại; hệ thống sẽ không ghi trùng.`
  Closing and reopening the same action restores the pending draft and keeps
  the frozen key/payload, so retrying still replays rather than duplicating.
  Only confirmed success or an owner/wallet change clears that pending intent.
- Delete opens an explicit confirmation
  (`Xóa bút toán tín dụng?` / `Dư nợ thẻ thay đổi ngay. Khoản thanh toán thẻ sẽ bị xóa cùng cả khoản trừ ở ví nguồn. Để sửa, hãy xóa rồi ghi lại.`)
  with `Hủy` / `Xóa`; success shows `Đã xóa bút toán.`
- A failed reload after data already rendered keeps the current statement
  visible and shows the error above it; no success is implied.

### Event → effect

| Event | Effect |
| --- | --- |
| Mount, `ownerID`, `refreshKey` or retry change | Increments the request generation, loads wallets + categories, keeps the current credit wallet when it still exists, otherwise the preferred/first owned credit wallet. `ownerID` change clears prior state first. |
| Select a credit wallet | Local selection only; `CreditWalletPanel` loads that wallet's `GET /api/v1/credit/wallets/{id}/statement`. No mutation and no ordinary transaction list is substituted. |
| `Thêm giao dịch` / `Thanh toán thẻ` | Handled by `CreditWalletPanel`: `POST .../entries` or `POST .../payments` with a stable `Idempotency-Key`. A card payment is a credit payment pair (source-wallet debit + credit adjustment), never an ordinary transaction mutation. |
| Save, then timeout/ambiguous response | The intent key and `occurred_at` stay frozen; retrying the unchanged draft sends the same key and exact payload, so the server replays instead of writing again. Closing and reopening the same action restores that pending draft and key. Editing any draft field mints a new key on the next save; only confirmed success or an owner/wallet change clears the pending intent. |
| Delete row (`Xóa`) | Confirmation first, then `DELETE /api/v1/credit/wallets/{walletID}/entries/{transactionID}`. The server deletes both legs of a payment; the client never deletes a source-wallet leg separately. |
| Successful entry/payment/delete | `CreditWalletPanel` reloads its statement and calls `onChanged`; this panel reloads wallets in the background and forwards the event to the route owner. |
| `Thử lại` | Re-runs the wallet/category load under a new generation. |

### Validation and API boundary

- Wallet list: only owned credit wallets are selectable; `preferredWalletID`
  is ignored when it is not a currently owned credit wallet.
- Statement totals and due-date labels remain `CreditWalletPanel`/server
  contracts (`credit_limit`, `balance`, `available_credit`, `amount_due`,
  `payment_status`, `items`).
- Entry validation (kind, category applicable to the credit wallet, positive
  integer amount) and payment validation (eligible non-credit source wallet,
  positive integer amount) stay in `CreditWalletPanel`; this panel does not
  compute balances.
- Idempotency contract: `createCreditEntry`/`createCreditPayment` accept an
  optional key and send it as `Idempotency-Key`. `nextCreditCreateIntent`
  reuses `{key, occurred_at}` only while the entry/payment draft is unchanged,
  including trimmed-note equality; a changed draft or a new action gets a fresh
  key. Pending intents are kept per action, so closing/reopening a sheet or
  opening the other action never discards a retry identity. Only confirmed
  success clears that action; owner/wallet change clears all pending intents,
  so a later identical entry is a new intent, not a replay.
- Delete contract: `deleteCreditEntry(walletID, transactionID)` calls the
  encoded `/entries/{transactionID}` subresource with `DELETE` and expects
  `204`. It is used for purchases/refunds/fees/interest and for a payment
  transaction after confirmation; paired payment deletion is server-owned.
- API dependency only: `/api/v1/wallets`, `/api/v1/categories` and
  `/api/v1/credit/wallets/{walletID}/{statement,entries,payments}` plus
  `/entries/{transactionID}` delete.

### Proof and known gaps

- Focused `app/scripts/credit-ledger.test.mjs` covers wallet filtering,
  preferred-wallet resolution, owner-scoped credit routes (including payment
  posting to `/payments`, not `/transactions`), exact delete endpoint,
  idempotency-key reuse after an ambiguous timeout with no second write,
  ambiguous timeout → close → reopen → retry with the same key and
  `occurred_at`, key rotation on draft change, initial loading markup and the
  source contract for owner reset, retry, category failure, delete
  confirmation and reuse of `CreditWalletPanel` without duplicated mutation
  logic.
- Web gates: `npm run check:design`, `npm run test:design`, `npm run build`.
- `npm run test:credit-owner-switch` passes 5/5 in Chromium at 375 px and
  desktop. The first owner transition hides the old statement and actions;
  late old-owner reads and a B 401 cannot reveal A. A red test caught a late
  A delete issuing an A wallet read under B's token; save/delete callbacks now
  stop after the wallet panel unmounts. This fixture test uses an owner-scoped
  HTTP boundary.
- `npm run test:credit-real-api` passes 1/1 against disposable PostgreSQL,
  Redis, real Go API and Chromium at 375 px. It drives the root `/account/credit`
  route through entry/refund/payment/delete, verifies statement and wallet
  balances plus the paired payment legs in read-only SQL, replays exact
  key/body for entry and payment with no duplicate rows, checks a real 409
  retains the entry draft, and confirms Credit UI issues no ordinary
  transaction write. This local test needs PostgreSQL, Redis, Go and Chrome;
  it is a manual release check, outside the protected browser CI job.
- `npm run test:credit-lost-response-real-api` passes 1/1 against the same
  disposable stack. For a purchase and for a paired card payment, CDP drops
  only the browser response after the Go API has committed a real HTTP 201.
  The UI shows the ambiguous retry notice with the draft intact, then the
  unchanged draft is retried through the real sheet with the identical frozen
  `Idempotency-Key` and payload bytes and a replay receipt
  (`meta.mutation.replayed=true`). Read-only SQL confirms one entry receipt and
  row, one payment receipt and exactly two legs sharing one transfer id, report
  exclusion, and true statement/API/SQL balances. The Credit UI still uses no
  ordinary transaction write. Owner B receives a 404 statement, an empty ledger
  and no SQL rows, and a browser handoff to B paints no owner-A value. This is
  a manual release check outside the protected browser CI job. The strict gate
  passed against the existing panel, so no app logic changed.
- Open gaps: deployed-host mobile/desktop UAT and account-switch acceptance on
  the deployed host. Browser lost-response retry is now proven locally for both
  entry and paired payment.
