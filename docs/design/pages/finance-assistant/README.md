---
artifact_type: screen_spec
id: FINANCE_ASSISTANT_SCREEN
status: implemented_local
updated: 2026-12-10
---

# Finance Assistant `/assistant`

## Web transaction, transfer and category confirmation — local 2026-12-10

The web transcript maps seven persisted proposal aliases to the native
transaction, transfer and category confirmation cards. Each card uses
`SurfaceCard`, `Heading`, `Text`, `BaseButton` and `StatusMessage`: action-specific
copy, proposed fields, a masked amount, generic wallet/category references,
and a danger warning for delete. A valid owner-bound proposal waits for an
explicit click, then calls only the persisted advisor confirm endpoint. The
first dispatch must return a matching resource or transfer pair; delete needs
the observed HTTP 204. An applied replay may show success, while rejected,
unknown, malformed and unbound proposals do not. In-flight confirmation is
fenced to the exact login instance. Chromium 17/17 at compact and desktop
widths, adjacent Jar 9/9 and Budget 12/12, design and build pass locally.
Disposable real-API/browser checks pass for all seven actions with a scripted
provider. Configured-provider and deployed-host acceptance are still open.
[Decision and cases](../../../work/tickets/WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210-DETAIL_DESIGN.md).

Canonical category correction: transaction create/update proposals require a
category because the Go transaction handler cannot apply them without one.
An older persisted card missing that field shows a read-only explanation and
asks for a new proposal. The `occurred_at` field remains optional; an omitted
instant is supplied by the server at confirmation. The provider tool schema,
web card and Chromium fixture were reconciled together.

Real-API acceptance exposed an unresolved review failure for two update
cards. An `update_transaction` proposal that omits date/note still resets the
date to now and clears the note on confirm, although neither change appears
on the card. An `update_category` proposal that omits wallet scope, parent or
icon clears/resets those fields without displaying them. These flows are not
parity-accepted. See the [bug and decision](../../../work/bugs/WEB-ASSISTANT-OMITTED-FIELDS-20261210.md).

## External runtime and channel adapters — candidate 2026-11-10

The native page keeps its current chat shell and rich-part renderer. The header
overflow adds **Kết nối Telegram**, opening an owner-scoped list where the user
can add a bot token once, request a pairing deep link, open Telegram, or revoke
an adapter. Multiple adapters are allowed when labels are distinct. Bot tokens
are write-only secrets and never appear in list rows or errors.

The app channel renders `metric_group`, `wallet_balances` and
`transaction_list`; Telegram receives a safe text projection. Channel history
is not merged. Trusted memory may cross channels. Empty reset clears the app
channel while an explicit conversation ID clears only that conversation.

This candidate's capability response disables direct writes and proposal
actions. Existing ledger-side confirmation cards remain owned by the Go backend
and must not be reimplemented as model-side tool calls.

## Approved native reference correction — 2026-11-01

This section supersedes the historical pinned-overview, continuous-panel,
multi-row composer and visible Feedback descriptions below. Owner explicitly
approved matching the supplied ZIP layout while preserving shared native colors,
font sizes and medium prose weight. Scope: native UI, focused native tests and
this spec only; integration documentation belongs to the coordinator.
Reference inspected: `/tmp/mypocket-assistant-reference.YDtl3S/screen.png`,
`code.html`, `DESIGN.md`. The screenshot is visual input, not financial data.

| Reference region/action/state | Native base mapping and behavior |
| --- | --- |
| Slim back/avatar/title/menu/profile header | `MPChatHeader`, `MPChatAvatar`, `MPIconButton`, `MPOverflowMenu`; title has a single-line normal-size layout, accessible sizes get a separate title row. Reload, overview, keyboard dismissal and confirmed new chat remain in the menu. Profile glyph is decorative identity, not an invented destination. |
| Greeting and financial overview | `MPChatGreeting`, `MPChatOverview`; inline in the scrolling transcript, real income/expense and existing source/details sheet. Missing values remain unavailable; privacy masking applies. No invented name, score, rank or savings claim. |
| Suggested questions | Horizontal `MPButton` row, fills and focuses draft without submitting; hidden when a nonempty draft would be overwritten. |
| Left assistant / right user prose | `MPChatMessage`, `MPChatTextBubble`, `MPChatAvatar`, `MPMarkdown`; separate semantic surfaces and opposite alignment. Shared colors and `MPFont` roles, no export CSS/font sizes. |
| Budget/action cards and financial breakdowns | Existing `AssistantStructuredCard`, `MPAssistantCard`, `MPMetric`, `MPProgressBar`, `MPTransactionRow`; cards remain transcript siblings of prose, without a second prose bubble. Existing typed validators, source/privacy rendering and explicit confirmation remain authoritative. |
| Smart recommendations and offers | Render only server-supplied supported cards; no static subscription/cashback offers, fabricated charts or inferred financial health. |
| Attachments and compact bottom input | `MPChatComposer` with inline `MPDocumentPicker` icon-only variant; one line initially, grows to four (three at accessibility sizes), selected files above only when present. Existing photo/file sheet, bounds, remove, send/stop and uncertain-request locking remain. No unsupported microphone action. |
| Full-screen route | Canvas transcript, pinned composer, existing shell hides both bottom navigation and Feedback; back remains origin-aware. |
| History/loading/errors/retry | Existing paged history and scroll-anchor policy, `MPLoadingView`, `MPStatusMessage`, `MPButton`; no persistence or request lifecycle change. |

Root cause: each independent header action consumed title width; composer base
reserved multiple lines plus a separate action row; `MPChatSurface` forced the
whole transcript into one white panel. Fix the shared anatomy instead of reducing
font size or clipping content. Shared base extension contract: header takes status,
back and menu actions; greeting takes formatted real totals and details callback;
text bubble takes prose/role/privacy; composer accepts an optional attachment
control. All interactive targets remain at least 44pt. Dynamic Type grows content;
focus/dismiss and draft ownership remain unchanged. No API/data/security/runtime
changes or new dependencies.

Verification pending: coordinator will run the combined native build/tests and
compare the rendered screen with the reference at compact phone widths, large
text, light/dark, keyboard and populated history states. This worker must not run
`xcodebuild`, tests, or touch the simulator. Focused regression coverage will check
header/composer measured geometry and existing lifecycle tests remain applicable.
Visual fidelity, provider-backed cards and physical-device acceptance are **not
verified** by this implementation. Links: [native phase](../../../work/phases/PHASE-002-native-ios-swiftui.md),
[base contract](../../system/BASE_COMPONENTS.md),
[validation](../../../work/VALIDATION_MATRIX.md).

Local handoff evidence: `rtk git diff --check` passed. The read-only
`rtk proxy bash mobile-ios/scripts/check-base-components.sh` failed on the
pre-existing `MainTabView.swift:235` raw `.fullScreenCover`; that file was not
changed in this slice. No build, XCTest or simulator command was run. Added
hosted geometry checks for 320/375/430pt headers, accessibility title expansion,
and compact attachment/input growth in `DesignSystemTests`; updated focused
`LaunchTests` for inline overview and menu-based keyboard dismissal. These are
authored checks, not passing runtime evidence. Existing shell policy already
hides navigation and Feedback for Assistant and was left intact. No unsupported
health score, promotional offer, microphone or fabricated timestamp was added.

## Native iOS conversation — 2026-10-14

2026-10-15 persisted history local E2E: backend latest50 + exclusive older cursor,
native chronological rows, Tải tin cũ at top, old page remains visible instead of
scrolling to latest, explicit scroll back and restart preserve saved messages.
Final274/274PASS0skip (273unit+1real DB/API/UI); synthetic fixture cleaned0/0/0.
[Proof](../../../work/tickets/NATIVE-ADVISOR-HISTORY-E2E-20261015.md). Does not
close live cancellation/send races, numeric/privacy or full owner/device UAT.

2026-10-15 approved local correction: exact finance-safe money, unavailable invalid
values, exact count/JSON formatting, masked unknown/malformed fallback. Native
progress-boundary/goal-percent/privacy sensitivity RED→GREEN; final287/287PASS
(279unit+8chatUI, numeric/count/JSON+hosted card checks).
Existing MPMetric/MPText/MPProgressBar/MPAssistantCard/MPWalletRow/MPTransactionRow
reused; no palette/font/shape/base or API change. Physical updated install and
whole-app privacy/visual acceptance remain pending; do not claim those from units.
[Work/review](../../../work/tickets/NATIVE-AI-CARD-NUMERIC-SAFETY-20261015.md).

Historical adaptive gate RED: actual local API overview + landscape keyboard leaves0pt
conversation (fake-session variant7pt); compositor overlaps navigation. Largest
Dynamic Type focused-control tests pass but rendered tab labels/glyphs overflow.
Neither landscape nor full a11y is accepted. One-line input cap did not help and
was reverted. [Evidence/design review](../../../work/tickets/NATIVE-CHAT-ADAPTIVE-20261014.md).
Keyboard chrome/tab accessibility changes are owner-approved and locally tested:
hide tabs while typing, move overview into header, explicit keyboard
dismissal restores tabs, full-label menu at accessibility text sizes. Preserve
draft/source/privacy/base tokens. First approved gate:274/274PASS0skip,268unit+
6UI. Actual landscape focused conversation63pt instead of0/7pt. Owner/device
acceptance and broader accessibility remain outstanding; see work ticket.

Native composition: `MPScreenHeader` → pinned `MPChatOverview` → remaining-height
conversation ScrollView → `MPChatComposer`. Overview uses only exact backend
income/expense values; absent/non-integer data shows unavailable, never invented
zeros. Tap it for the structured data/source card in a shared form sheet.
History scrolling does not move the overview. While keyboard is visible, the
pinned summary is hidden; header chart action opens the same details sheet.
Header keyboard-dismiss action requests focus removal through MPChatComposer,
without clearing draft. Shell removes both tabs and their64pt reservation while
typing, restoring them after keyboard dismissal. Reload remains available after
dismissal. At accessibility text sizes MPBottomNavigation uses MPMenuSelector
with complete destination labels; normal-size tab layout is unchanged.

Composer grows one to four lines then scrolls internally; send/stop targets44pt.
Provider unavailable: allow local drafting, disable submission. Pending work
disables editing; accepted submission clears draft, rejected submission retains
it. Feedback floats above measured composer height without a reserved lane.
Raised Add is hidden on Assistant; Overview/Transactions retain it.

The Assistant tab is the primary entry; More no longer duplicates it. Unsent
input is held only in the authenticated shell's memory and survives tab switches.
Lock/logout removes that shell, and an owner change clears the text. No draft is
written to UserDefaults, sent automatically, or promised after restart. Standalone
programmatic advisor routes keep their own local input. Accepted submission still
clears input through the same binding; rejection retains it. Current navigation
regression196/196 passes locally (188unit+8UI); retained-draft render inspected.
This is not a live-provider, physical-device or release acceptance claim.

Suggestions belong to empty conversation, not another card/duplicate empty state.

Wallet action-card validation reuses the existing shared danger status when the
proposal violates its typed contract; no confirmation button for malformed data.
Never coerce unsupported wallet type to basic or fractional balance to0. Existing
MPAssistantCard/MPText/MPButton geometry/colors and confirmation lifecycle remain.
Local decoder/render fix is complemented by the persisted proposal `action_id`
boundary, but does not provide the full server prepared-action dispatcher or
live provider replay contract.
[Evidence](../../../work/tickets/NATIVE-AI-WALLET-PROPOSAL-VALIDATION-20261014.md).
User prose uses trailing `MPChatMessage`; assistant Markdown/structured cards are
flat. Latest-message identity changes scroll down; prepended history does not.
Existing cancel/history/privacy/API/read-only behavior remains; no streaming.

Proof: SE UI3/3 compact/keyboard/multiline/bubble/prefill; API pinned overview
and details1/1; native units171/171. [Validation](../../../work/VALIDATION_MATRIX.md).
Live provider chat, accessibility/landscape and device acceptance remain gates.
Historical web contract below is archived, not native authority.

The first implementation is a read-only conversation tab. It keeps the conversation in PostgreSQL and stores the conversation ID in the browser only as a pointer for history reload; ledger data remains the backend source of truth. Since the offline-parity Slice A storage foundation, that pointer is namespaced by server origin + owner (`mypocket.owner.v1.<origin-hash>.<owner-id>.advisor.conversation`), the panel is remounted on owner change, and logout/account switch purges it. The legacy unscoped `mypocket.advisor.conversation:<ownerID>` key is migrated only for its own owner and deleted on logout. See the [account settings storage contract](../account-settings/README.md#web-port-contract--owner-scoped-storage-foundation-slice-a).

Native run recovery is GET-only: `AdvisorRunObserver` follows a queued or
running `run_id` until a terminal server status, with 1/2/3-second foreground
polling and 3/5/10-second network backoff. It never resubmits the user message.
Run responses may include additive `server_time`, `deadline_at` and
`retry_after_ms`; history `meta` may include `active_run`. Legacy envelopes
remain valid. Capabilities advertise `run_timeout_seconds` and
`grounding_version` when present.

## Native full-screen implementation candidate — 2026-11-01

The native Assistant route is a single full-screen transcript and composer.
The shell feedback bubble is hidden only while this route is visible; Reports,
Overview and other surfaces retain it. The shared composer owns welcome versus
conversation density, Dynamic Type line ranges, 44pt send/stop controls and
focus requests. Typed entry batches are read-only until explicit per-row or
valid-batch decisions, and ordinary proposal editing reuses the shared
transaction fields and jar policy.

Local acceptance coverage now includes run-observer lifecycle/relaunch recovery,
chat submit/cancel state policy, unknown-part read-only behavior, typed entry
batch preview/action state, and canonical transaction-row parity. The focused
native XCTest run passed on the iPhone 16 Simulator; provider, physical-device,
and production evidence remain intentionally unclaimed.

## Contract

- The composer uses `AssistantComposer mode="advisor"`, hides receipt uploads and keeps the shared `BaseTextArea`/`BaseButton` controls.
- User messages are submitted to `POST /api/v1/ai/advisor/messages` with a client request ID; the backend persists a run and assistant message before returning.
- Async submissions use `POST /api/v1/ai/advisor/messages/async`; the native client observes the returned run with `GET /api/v1/ai/advisor/runs/{id}` and can resume an `active_run` discovered from history after foreground/relaunch.
- History loads from `GET /api/v1/ai/advisor/conversation/messages?conversation_id=...`.
- Finance tools in V1 are read-only. A structured wallet-creation proposal is a separate, explicitly user-confirmed UI action through the existing wallet API; its confirmation is disabled while saving and disappears after success, while errors remain retryable. No transaction mutation, bank connection, payment, or arbitrary model URL is exposed.
- When the AI provider is missing, the screen shows a configuration state instead of fake finance numbers.
- Assistant text is rendered through the shared `FinanceAssistantMarkdown` molecule: headings, emphasis, lists, inline code and pipe tables become semantic UI; raw Markdown delimiters are not shown as plain text. The renderer accepts text only and never injects model HTML.
- Structured list cards stay compact like web: transaction results show at most five rows; wallet, goal, budget and jar lists show at most eight. The full server-side total remains visible where supplied; these presentation caps do not paginate or discard backend data. Transaction result/preview rows use the same native reference/grouped card language as `Thêm giao dịch` (shared category glyph footprint, money/date/note hierarchy and action treatment); Assistant conversation chrome must not invent a second transaction-card variant.

## Navigation

Native authority (updated 2026-12-08): the main shell has the four destinations
overview, transactions, budgets and account, with the Add FAB occupying the
centered fifth grid slot (`MainTabView.swift`). Budgets is a primary bottom-nav
tab; Assistant is not. Assistant opens from the account menu row **Trợ lý tài
chính** as a full-screen experience (`MoreView.swift`). Web parity now matches
this: `BottomNavigation` renders Tổng quan, Giao dịch, Ngân sách, Tài khoản plus
the shared `BaseFab` Add, and `AccountPanel` exposes `/assistant`. The `/budgets`
typed route is the primary budget destination; `/account/budgets` remains a
compatibility route.

The `/assistant` route is immersive: it hides the shell header, bottom
navigation, Feedback bubble and install prompt while active, and renders the
shared `PageBackHeader` with `backTo="/account"`. Back therefore returns to
Account on every state, including a loading/error state or a direct deep link;
browser Back may still follow prior history. The shell's Quick Add queue status
is also kept outside the Assistant view. The back header owns the single
page-level heading; the conversation heading is a subordinate section heading.
The route and conversation
persistence are unchanged. This section supersedes the earlier “Assistant tab /
four shell items” prose above and in the 2026-10-14/2026-11-01 history.

The Add FAB remains owned by `BaseFab`; the destination items are normal
`BaseNavigationItem`s. Native mirrors the four destinations through
`MPBottomNavigation`, and the centered Add still owns the native Add action.

The markdown contract is covered by `node scripts/ai-advisor-markdown.test.mjs`.

## Phân loại hũ từ ghi chú — implemented (iOS) 2026-11-03

iOS: thẻ `jar_assignment_confirmation` (`AssistantJarAssignmentCard.swift`) dùng MPAssistantCard, MPOptionSelector (đổi hũ theo từng dòng, hũ của tháng đề xuất), MPStatusBadge theo dòng, MPButton "Áp dụng"/"Bỏ qua"; chỉnh sửa gửi qua `PATCH /ai/advisor/actions/{id}/replace` rồi xác nhận action mới; kết quả từng dòng (Đã gán / Không đổi / Xung đột – đã đổi ở nơi khác / Bỏ qua) và tóm tắt "Đã gán X/Y khoản". Nút "Phân loại bằng Trợ lý" ở chi tiết hũ gửi `jar_context`. Chưa chạy trên thiết bị với mô hình thật.

Người dùng hỏi "Gợi ý hũ cho các khoản chi chưa phân bổ tháng này" (hoặc bấm "Phân loại bằng Trợ lý" từ chi tiết hũ, gửi `jar_context` theo ID). Trợ lý đọc ghi chú, danh mục và các giao dịch tương tự đã gắn hũ (qua `search_transactions` với `note_contains`), rồi trả thẻ `jar_assignment_confirmation`:

| Vùng | Base | Contract |
| --- | --- | --- |
| Thẻ | `MPAssistantCard` | Tiêu đề "Đề xuất gán hũ · N khoản"; trạng thái `MPStatusBadge` |
| Từng dòng | `MPTransactionRow` + `MPOptionSelector` (đổi hũ) + `MPText(.secondary)` lý do | Lý do trích ghi chú hoặc "3 khoản tương tự đã gắn hũ X"; bỏ từng dòng |
| Hành động | `MPButton` "Áp dụng" / "Bỏ qua" | Áp dụng qua `POST /ai/advisor/actions/{id}/confirm`; server `PATCH /transactions/{id}` với `expected_version`; dòng xung đột được báo riêng |

Giới hạn: tối đa 50 dòng; chỉ chi thường; không đổi mức hũ; không tạo hũ (dùng `propose_create_jar` nếu thiếu). Ghi chú có `#ten-hu` khớp tên hũ (bỏ dấu, chữ thường) được ưu tiên. Xem [JARS-AS-WALLET-CARDS](../../../work/tickets/JARS-AS-WALLET-CARDS-20261103-DETAIL_DESIGN.md).

## Web budget proposal confirmation — implemented locally 2026-12-10

Native `budget_confirmation` from both create/update proposal kinds is a
reviewable, inert card until explicit confirmation. Web composition uses
`SurfaceCard`, `Heading`, `Text`, `BaseButton` and `StatusMessage`; it shows
the name, masked limit, start/end dates and optional wallet/category scope.
Create and update use distinct labels. Unknown or incomplete action binding
shows an explanation without a live confirmation control. A persisted applied,
rejected or unavailable action is read-only. On click, the card captures the
exact owner/access/refresh token lineage and sends one persisted action
confirmation with `conversation_id` and `generation`; success requires the
matching saved budget resource on first dispatch or an `applied` status on
replay. An HTTP 200 `rejected` status is never success. Loading blocks repeats,
and a changed session cannot finish
the previous action or repaint a new owner's transcript. An ambiguous error
keeps the proposal visible and asks for history reload before retry. The
browser never writes a budget directly from the card. This contract is
implemented in `FinanceAssistantPart` and tracked in
[the design](../../../work/tickets/WEB-ASSISTANT-BUDGET-CONFIRMATION-20261210-DETAIL_DESIGN.md).
The real-root Chromium fixture passes 12/12, including first-dispatch saved
resource create/update, applied replay, rejected/unknown response, owner switch,
same-owner re-login, masking and 375/1440 px layout. The adjacent jar card
passes 9/9; `check:design`, `test:design`, `build` pass. The fixture uses
synthetic owners and stubbed HTTP, so deployed-host authenticated UAT remains
open.

## Web parity — `jar_assignment_confirmation` (2026-12-09)

The browser Assistant now renders the same card in
`FinanceAssistantPart`/`FinanceAssistantPanel` using `SurfaceCard`, `Heading`,
`Text`, `StatusBadge`, `StatusMessage`, `FormField`/`BaseSelect` and
`BaseButton`. Persisted rows show note, amount, date/category, suggested jar,
reason and the rejected-row copy; amounts respect the shared privacy mask.
Jars load from `GET /api/v1/jars?month=<proposal month>` and each proposed row
can change jar (`Bỏ gán hũ` is the empty selection) or be removed.

The card sends nothing until the owner taps **Áp dụng**. A changed/removed set
first calls `PATCH /api/v1/ai/advisor/actions/{id}/replace` with the original
`conversation_id`, `generation`, `revision` and surviving
`patch.assignments`, then confirms only the returned action id through
`POST /api/v1/ai/advisor/actions/{id}/confirm`. The browser never writes a
transaction directly. A synchronous in-flight guard blocks duplicate clicks,
errors retain the editable proposal, and success/reload shows the native
per-row results (Đã gán / Không đổi / Xung đột – đã đổi ở nơi khác / Bỏ qua) and
`Đã gán X/Y khoản`. The apply flow captures one session snapshot (owner plus
access/refresh token lineage), sends both requests with that captured token, and
guards before replace, after replace, before confirm and after confirm. A
cross-owner handoff cannot confirm the old action with the new token, and a
same-owner re-login cannot finish the previous session's action. Because replace
is not idempotent, a lost replace response is not retried blindly: the card asks
the owner to reload history to reconcile. A confirm 200 is only success when its
`status` is `applied`; a 200 `status:"rejected"` is terminal, shows
rejection/reload guidance and never paints the applied summary. Confirm retries
are only safe once the server persisted `applied` (then it replays the receipt);
an interrupted `applying` action returns a conflict that history reload must
resolve.

Proof: `cd app && npm run test:ai-advisor-jar-assignment` (9/9 at 375 px and
1440 px, real root router with only `window.fetch` stubbed). RED first rendered
the unsupported fallback; removing the post-replace/pre-confirm guards turns the
owner-switch and same-owner re-login regressions RED, and accepting every 200 as
success turns the rejected-retry regression RED. `npm run test:ai-advisor`,
`check:design`, `test:design`, `typecheck` and `build` pass. Authenticated
deployed-host UAT remains open.

A disposable real-API acceptance now covers the same card without stubbing:
`cd app && npm run test:assistant-jar-real-api` (1/1 twice) starts a unique
PostgreSQL database, isolated loopback Redis, the real Go API and the real root
router in Chromium. The synchronous advisor message with `jar_context` makes
the server's deterministic fallback persist a two-row card; at 375 px the
browser changes row 1 to jar 2, removes row 2 and sends exactly one replace then
one confirm under owner A's Bearer. API and read-only SQL confirm row 1 moved to
jar 2 at version 2, row 2 stayed unassigned, the original card is superseded and
the replacement applied with its receipt; a confirm replay adds no second write.
Deep-link reloads at 375 px and 1440 px show the applied card and superseded
original as inert, and a fresh owner-B document paints no A data, receives real
404s for A's conversation/action and mutates nothing. A local loopback stub that
always answers 503 lets the availability gate pass; it is not an external AI
provider. The process fails closed with 503 when no provider is configured at
all, so the card is always created by the real fallback path, never a fixture
insert.

## Web Hũ → Trợ lý handoff — 2026-12-09

The web `/jars` action **Phân loại bằng Trợ lý** opens `/assistant` with only
`month` and `jar_id` in search. `services/assistantHandoff.ts` keeps an
owner/session binding in `sessionStorage` (owner plus client-only login
instance ID, stable through token refresh); `router.tsx` validates the search shape and a direct Assistant visit or
forged URL without that binding has no handoff.

When bound, the panel paints a dismissible **Ngữ cảnh Hũ** status card using
`SurfaceCard`, `Text`, `BaseButton`, `StatusMessage` and the existing
`AssistantComposer`. The composer is prefilled with the native editable
`Gợi ý hũ cho các khoản chi chưa phân bổ trong tháng này.` prompt and nothing is
auto-sent. The panel re-checks the month's active jars through
`GET /api/v1/jars?month=`; after validation the indicator shows the
server-returned jar name and month. An inactive/unknown/foreign jar, changed
session or failed validation read clears the handoff with a recoverable message.
With privacy masking on, the indicator uses generic copy (`Nội dung chi tiết
được ẩn.`) and never reveals a jar name, amount or note.

On send, `submitAdvisorMessageAsync` carries `jar_context: {month, jar_id}`
exactly once under the captured owner/login instance; a normal message omits it.
After success the panel replaces the URL with `/assistant` so reload does not
resend, and hidden `jar_context` / `report_context` message parts are filtered
before rendering. A pre-submit reload restores the bound handoff (indicator +
prompt) but never sends. The existing real-API sync `jar_context` fallback path
remains the server-side confirmation.

Proof: `cd app && npm run test:jar-assistant-handoff` (13/13, real root router,
only `window.fetch` stubbed) first went RED on the missing jar action. It covers
375 px and 1440 px, one async POST with the exact context, hidden-part
exclusion, success/reload with no duplicate POST, normal-message omission,
privacy copy, malformed/unbound direct URLs, inactive-jar clearing, pre-submit
reload restore, same-login token rotation across reload, and owner-switch/same-owner re-login fences before and during
submit. `npm run test:assistant-jar-real-api` (1/1, real `jar_context` fallback
card) and `npm run test:jars-real-api` (1/1) still pass, along with
`test:ai-advisor-jar-assignment` (9/9), `test:ai-advisor`, `check:design`,
`test:design`, `typecheck`, `build` and `git diff --check`. Authenticated
deployed-host UAT remains open.

## Web Advisor SSE after access-token expiry — 2026-12-09

An accepted async run uses replay-only `GET /runs/{id}/events?after_seq=N`.
When an expired token returns 401 before the SSE body is read, the web client
refreshes the bound session once, retries that cursor, and continues with the
same client-only login instance. The panel then reads persisted final messages.
Logout, owner switch and same-owner re-login stop the old run before delivering
events; an ordinary token rotation does not clear the run or Hũ context.
The error state remains truthful if refresh or the network fails, and the user
can reload persisted history before submitting again. The backend and public
SSE envelope do not change.

Local proof: `node scripts/ai-advisor-sse-refresh.test.mjs` passes 7/7 after a
7/7 RED baseline; Chromium
`node --test --test-concurrency=1 scripts/ai-advisor-sse-refresh-ui.test.mjs`
passes 2/2 child cases at 375 px. Auth refresh 6/6, Hũ handoff 13/13,
jar assignment 9/9, design/typecheck/build pass. Configured-provider and
deployed-host UAT remain open. [Detail design](../../../work/tickets/WEB-ADVISOR-SSE-REFRESH-20261209-DETAIL_DESIGN.md).
