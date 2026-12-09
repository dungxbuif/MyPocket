---
artifact_type: detail_design
id: WEB-OFFLINE-CREATED-ROW-DEPENDENCIES-20261210
status: in_progress
owner: ai
updated: 2026-12-10
source: WEB-MOBILE-PARITY-20261208-MATRIX
---

# Web offline-created transaction dependencies — detail design

## Problem and authority

The web durable outbox can create an ordinary transaction offline, but that
create has no stable client row ID in its frozen body. The transaction ledger
does not project it, and a user cannot safely edit or delete it until a server
GET returns the row. Native iOS derives a stable row ID from the intent key,
shows the local row, coalesces an edit/delete into a create only while it is
provably unsent, and queues a versioned dependent change after any attempt.
See [offline parity audit](WEB-OFFLINE-PARITY-20261208-AUDIT.md),
[prior edit/delete design](WEB-OFFLINE-TRANSACTION-EDIT-DELETE-20261209-DETAIL_DESIGN.md),
`mobile-ios/MyPocketIOS/Core/Offline/{FinancialMutationQueue,OutboxStore,OutboxModels,SyncEngine}.swift`,
and [transactions screen contract](../../design/pages/transactions/README.md).

## Decision

For a newly queued ordinary `transaction.create`, derive one RFC 4122 UUID
row ID from the frozen UUID idempotency key and the native `row` role. Persist
it as `body.id` before the first enqueue. An existing durable create without
`body.id` retains its historical frozen payload and must never acquire a new
ID under the same key after an attempt. Its row remains visible in the queue
but dependent edit/delete must wait for a verified server row. The server
supports keyed client IDs; `client_ids` remains a mandatory capability gate.

Project an owner-bound waiting create as a clearly provisional row in the
transaction list, with its client ID and a pending marker. Apply server rows
and queued intents by identity and exact version; a server row with that ID
replaces the provisional create after a valid receipt/read. Until dependent
edit/delete is implemented, a pending create row remains read-only in the
ledger and its never-sent cancellation stays in the queue card. After that
flow is proven, only a new client-ID create may open the ordinary editor.
Transfer, adjustment, credit, travel and special rows retain their existing
editing policies.

For a delete on a queued client-ID create:

1. In one IndexedDB readwrite transaction, if the create is still `pending` or
   `blockedAuth`, `attemptCount === 0`, and has no active lease, mark it
   `cancelled`. No DELETE and no create POST follows. The cancelled row remains
   as an audit record. A subsequent sender claim cannot pick it up.
2. If the create is `sending`, `retryWait`, `applied`, or has ever been
   attempted, never cancel it as if unsent. Persist a new dependent
   `transaction.delete` with a fresh UUID key and the same client target ID.
   The head create must obtain a verified applied receipt first. Then the
   delete uses the receipt/server version (initially 1), with
   `Mutation-Contract: 2` and a fresh authenticated capability check. A failed
   parent holds the child; a logout holds both for the same owner. The sender
   never drops an ambiguous create in order to make the delete look complete.
3. A second dependent mutation for the target is refused until the first
   resolves. Terminal parent conflict/rejection exposes a joined recovery
   action; discarding that parent also cancels the dependent child in the same
   owner-bound transaction. No silent rebase or key reuse for a replacement.

For an update before first send, native rewrites an unsent create in place. The
web must support that atomically or explicitly keep the provisional row
read-only; it must not enqueue a PATCH before the parent exists on the server.
After first attempt, an update follows the same verified-parent dependency and
receipt-version rule as delete. This design prefers the native coalescing path
once a keyed-create body rewrite and UI draft are tested together.

## Touched contracts and implementation order

The first independently verifiable slice is **unsent create cancellation from
the durable queue card**. It needs only an owner-scoped atomic outbox transition
and an explicit confirmed control, and is safe for historical creates without
client IDs. It does not claim that the create appeared in the ledger or that a
sent create was deleted. Client IDs, projection and sent-parent dependencies
follow with their own real-API proof.

The next stage gives new ordinary creates a deterministic client ID before
enqueue. The browser uses Web Crypto SHA-256 over the uppercase UUID key text
plus `|row`, then applies native version/variant bits to the first 16 bytes;
the result is lowercase UUID text. This runs after the form chooses or reuses
the durable key. `findReusableIntent` compares a create's draft fields while
ignoring only the stored `id`, and returns the exact frozen body for enqueue,
so a retry after closing the sheet cannot change the receipt hash. New creates
freeze `body.id`; historical rows lacking it remain unchanged. The receipt
validator checks that an advertised client ID equals the returned transaction
`data.id` (create receipts do not carry a `resources` array). A mismatched ID
is retryable `ACK_UNVERIFIED`, never applied.
The outbox accepts only a canonical lowercase UUID if an ID is present, but
continues to accept historical create bodies without one.

- `app/src/services/clientTransactionId.ts`, `QuickAddSheet`: deterministic
  client ID derivation and create-body field; no new endpoint or backend schema.
- `app/src/services/offlineOutbox.ts`: preserve old rows, add atomic unsent
  cancellation and dependent enqueue/claim gates; retain owner/origin scope,
  stable keys and CAS lease semantics.
- `app/src/services/offlineReceipts.ts`, `offlineSender.ts`: verify the returned
  client ID and version, persist/resolve receipt version for the child, and
  hold a child while its parent lacks a verified receipt. No keyless fallback.
- `app/src/services/transactionLedgerProjection.ts`: paint provisional create,
  then its dependent update/delete without double counting a matching server
  row. It cannot turn a terminal failure into a confirmed ledger change.
- `QuickAddSheet`, `TransactionsPanel`, `QuickAddQueueStatus` and root page:
  expose pending create and delete, distinguish “never sent” cancellation from
  “sent, delete queued,” and keep owner/session-instance fencing. Compose with
  `ScreenHeader`, `TransactionItem`, `StatusMessage`, `SurfaceCard`, `Text` and
  `BaseButton`; no new control styling or clickable wrappers.

## Risks, alternatives and verification

Reject deleting a create from the IndexedDB row unconditionally: the server
may have committed an attempted POST whose response was lost. Reject a new
server-generated ID per retry: a later DELETE could target the wrong row and
duplicate the original write. Reject speculative `expected_version=1` sent
before the create receipt: a failed or changed create must hold its child.

RED before implementation: real Chromium/IndexedDB cases for unsent create
cancel (zero writes), sending/retry create followed by delete (one POST then
one keyed DELETE with version 1), lost create response replay, terminal parent
hold/discard cascade, cross-owner isolation, restart and duplicate child guard.
Add a root UI case that queues a create, closes the sheet, sees its provisional
row, deletes it, and verifies the queue/ledger state after full document
reload. A disposable Go/PostgreSQL/Redis/Chromium case must read back one
created-then-deleted row and no live balance effect after an ambiguous first
POST response. Run focused tests, `check:design`, `test:design`, `typecheck`,
`build`, and `git diff --check`. Keep deployed-host UAT separate.

Internal reconciliation: this ticket, offline runtime design, transaction
screen contract, parity matrix, backlog, context, validation matrix and
changelog. Public reconciliation: human transaction guide and stable Markdown
offline API reference; update both when the browser flow exists. No release
tag, migration, or production deployment is part of this work item.

## Known unknowns before implementation

- Confirm the web's create receipt validator currently proves `body.id` when
  present and how its type encodes resource versions; strengthen if missing.
- Confirm native UUID derivation bytes and case conversion with a golden
  vector, rather than relying on a matching-looking UUID.
- Confirm whether the current sender's FIFO claim already stops at a terminal
  parent or advances to later independent rows; dependent holds must not block
  unrelated owner writes.

## First slice implementation and proof — 2026-12-10

`offlineOutbox.cancelUnsentCreate` now performs the atomic owner/origin/state/
attempt/lease check and leaves a cancelled audit row. The root queue card
lists eligible creates and calls this method only after explicit confirmation.
It refreshes the owner queue after a success or a claim race. Real Chromium
IndexedDB outbox passes 105/105, queue card passes 6/6, and the root-page
offline lifecycle passes 1/1 including zero POST from the cancelled create,
logout purge and owner B isolation. TypeScript passes. The subsequent client
ID and ledger projection slice is described below; sent-parent dependencies
remain open.

## Stable ID and provisional create slice — 2026-12-10

The browser now derives native-compatible client row IDs with Web Crypto after
choosing the durable key and freezes them in new `transaction.create` bodies.
An exact reusable body is retained, including legacy no-ID rows. Outbox shape
validation rejects malformed IDs. The sender holds keyed-ID creates unless
fresh capabilities advertise `client_ids:true`; the create receipt requires
the returned `data.id` to match. The owner-bound ledger projects waiting and
applied creates missing from a stale server base, then yields to the matching
server row. Waiting rows and totals are marked provisional and the row remains
read-only until the dependency stage is implemented.

RED/GREEN proof: native golden vectors 8/8, receipts 23/23, sender 22/22,
IndexedDB outbox 108/108, runtime 87/87, projection 18/18, root and form
Chromium 1/1 each. Disposable real API/PostgreSQL/Redis/Chromium passed 1/1:
the queued ID matched the keyed POST body, create receipt and one persisted
ledger row; replay under the same key produced no duplicate. One prior
Overview-bootstrap timeout did not reproduce on a solo rerun, so its cause
is undetermined. The remaining work is sent-parent dependent delete/edit,
terminal-parent handling, full-network-offline document load and deployed-host
UAT.

## Dependent delete implementation note — 2026-12-10

The next change must link a delete to the same owner/origin create whose
frozen `body.id` equals the delete target. `claimNext` currently skips terminal
rows, so FIFO order alone is insufficient: after a create conflict/rejection
it could otherwise claim the child DELETE. Resolve the parent in the same
IndexedDB transaction that claims the child. Only parent `applied` authorizes
the child; that state is written only after a create receipt passed validation.
Pending/sending/retry/auth-held parent holds the child. Terminal/cancelled
parent blocks the child and exposes recovery; abandoning the parent must
cancel its child atomically. Persist the positive `data.version` from the
verified create receipt with the applied outbox row; the dependent body must
freeze that version when it becomes sendable. Backend creation currently
initializes version 1, but the client must use the receipt rather than guessing
it. Existing server rows retain their current versioned
mutation flow. Add RED browser/IndexedDB cases for terminal-parent skip,
applied-parent release, owner isolation, duplicate child and restart before
the outbox change; then prove real API create → versioned delete and balance.
For a child queued while its parent may still be in flight, its placeholder
version is local only. `claimNext` must replace that version from the parent's
persisted verified `serverVersion` in the same transaction that takes the
child's first lease, before any HTTP request. Once `attemptCount > 0`, the
child body is immutable for idempotent replay; a missing or mismatched parent
version holds it without a network write. Historical applied parents lacking
a persisted version cannot release a dependent child by inference.
Bulk delete must also exclude any projected pending create row from selection
and recheck selected IDs at submit, because that legacy endpoint does not use
the dependent outbox and cannot delete a row that has not reached the server.

During the root browser gate, the fixture capability payload lacked
`client_ids:true`. The new sender correctly held the create with
`CAPABILITY_CLIENT_IDS_UNSUPPORTED` (three attempts, zero POST), so the old
test timed out waiting for queue disappearance. The fixture now advertises
`client_ids` and the versioned delete operation; this is a test-contract fix,
not a production bypass. The queued row/error code and zero POST were captured
before changing the fixture.

The first dependent real-API browser run reached the new control, but the
separate “text exists” and “click exact button” CDP commands straddled a queue
snapshot refresh. `FinancePrototypePage` briefly clears `queueRows` before
its scoped IndexedDB read completes, so the button disappeared between those
commands. The acceptance probe now retries the exact button click as one
operation. This changes the harness timing, not the product's financial state.

The next run clicked the control but persisted no child. Inspection found a
handwritten UUID regex in the root callback with only four UUID segments;
every valid client ID failed that guard and the callback returned early. The
queue component had the same duplicated-regex risk. Both now call the tested
`isCanonicalLowercaseUuid` helper used by the ID service. This is the root
cause of the missing dependent row, independent of server behavior.

The corrected disposable real-API run passed 1/1: a second ordinary create
was queued while offline, its attempted row exposed the confirmed delete
control, and the browser persisted a dependent child. On reconnect, the real
Go API received one keyed create POST before one keyed `Mutation-Contract: 2`
DELETE with the verified version. The parent outbox row retained version 1;
readback showed only the earlier independent transaction and its balance,
with no remaining row or balance effect from the create→delete pair. Root
browser lifecycle and form acceptance pass 1/1 each. Remaining work includes
the dependent edit path, full-network PWA bootstrap, deployed-host UAT, and
broader native UI/function parity.

## Dependent edit design continuation — 2026-12-10

The Transactions list may open the ordinary editor for an owner-bound
provisional create only when its client ID matches one active durable create
in the current origin. The editor receives that row identity explicitly;
an unrelated server row or historical no-ID create keeps its existing path.
The form loads the same owner-scoped wallet/category snapshots and preserves
the create's fixed travel decision. A save uses the edited ordinary fields.

For a create that is still `pending` or `blockedAuth`, has zero attempts and
no lease, rewrite the frozen create body atomically in IndexedDB while keeping
the same key, row ID, client ID, owner, origin and fixed travel decision. This
is safe because no POST has started. If a sender claim races the rewrite, the
rewrite must fail closed; the editor can then queue a dependent update using a
fresh key against the parent ID. A historical id-less create is ineligible.

For a create with any send attempt, persist a new `transaction.update` child
with a fresh key and a local version placeholder. The existing parent gate
holds it until the create receipt is verified; first claim replaces the
placeholder with the persisted server version before HTTP. Once the child has
been attempted, its body and key remain immutable. The projection overlays a
waiting child only after the parent row is represented at the matching
version, shows pending content/totals, and yields to a newer server row.
Only one active child per target is allowed; terminal parent discard
cascades to an unattempted child. No travel, transfer, credit or adjustment
editor behavior changes. Verification: RED IndexedDB rewrite/claim race and
owner isolation, root Chromium editor flows, real API create→update receipt
and version/balance readback, then design/typecheck/build/diff gates.

### Local implementation reconciliation

The sender claims before its fresh capability check. A first claim ending in
`CAPABILITY_*` proves zero HTTP POSTs despite `attemptCount=1`; the outbox now
allows rewrite/cancellation for that exact state with no lease. Any later
claim or ambiguous network failure remains frozen. Rewrite turns `retryWait`
back into `pending`, clears its capability error, and retains key, client ID,
row ID, FIFO position and travel choice. The Transactions list opens only a
waiting owner-bound client-ID create. An applied projected create without a
fresh server ledger copy is locked from edit and bulk delete. The editor
queues dependent PATCH after attempted create and a local, provably unsent
create is rewritten in place; delete cancels the same safe draft. Chromium
outbox 213/213, owner-bound runtime 94/94, and form 1/1 pass, including a
capability-blocked provisional edit with zero POST/PATCH. Root page activation
and disposable real API create→update remain the next acceptance gates.

The subsequent disposable Go/PostgreSQL/Redis/Vite/Chromium run passed 1/1.
It warms the Transactions cache while online, edits an owner-bound provisional
row while offline, and confirms the same client ID, idempotency key and travel
choice with no child PATCH. Reconnect sends exactly one POST containing the
edited amount and note; real API readback and wallet balance agree. The earlier
create→dependent-delete chain now drops a committed POST response at Chromium's
response stage, so its "attempted" state represents a real ambiguous write
instead of a capability failure before HTTP. The test intermittently saw an
initial `/categories` 500 while later direct reads returned 200; its bootstrap
retries the page at most twice. The cause of that transient 500 is not yet
established. Attempted create→dependent PATCH real-API proof remains open.

### Attempted create→update real-API acceptance design

Use the same disposable API/browser fixture and response-stage Chrome Fetch
interception as the create→delete proof. Let a new keyed create POST commit on
Go, fail only its browser response, then take the browser offline before a
retry. After the queued sheet closes, open its provisional row from the cached
Transactions ledger and change amount and note. The original create body and
key must remain byte-for-byte frozen; exactly one child `transaction.update`
must be durable for the same client ID with a separate key and local version
placeholder. There must be no PATCH before the parent receipt. Restore the
network and observe a keyed create replay and then one keyed
`Mutation-Contract: 2` PATCH. The parent must persist a positive receipt
version and the child must send that version as `expected_version` on first
claim. Final real API ledger/version and wallet balance must reflect exactly
one create plus one update, with the explicit travel choice unchanged. Reuse
the existing `TransactionItem`, `BaseBottomSheet`, `TransactionFields`,
`QuickAddQueueStatus` and owner-scoped read cache; no product base or endpoint
change is planned. Test failure should be diagnosed at the earliest contract
boundary before changing implementation. Docs to reconcile: this ticket,
Transactions screen spec, validation matrix, context/backlog, changelog and
the human/agent-readable offline sync guide.

The first full disposable browser/API run passed 1/1 in approximately 70 s.
The response-stage interceptor dropped only the browser's answer after Go
committed a new keyed create. The offline editor preserved the parent body/key
and queued one held update with a separate key; no PATCH reached the network
before parent receipt verification. Reconnect replayed the same create key
before one versioned PATCH. Readback showed exactly one final row at version 2
with edited amount/note, unchanged travel and the corresponding wallet balance.
GLM 5.3 ran the full test twice consecutively (1/1 each, about 70 s and 68 s).
DeepSeek reviewed the test and identified assertions that were weaker than the
intended proof. The tightened test now captures the pre-chain ledger/balance,
takes Chromium offline immediately after the dropped response, waits for sheet
idle before close, checks the pending edited row in Transactions, scopes
network counts to this chain and proves the replay response precedes PATCH.
The first tightened run failed only because its new overlay assertion required
the row button to remain enabled; the product intentionally disables a second
edit while the child is waiting. Removing that incorrect enabled condition
made the next full run pass 1/1 in about 70 s. `npm run build`,
`npm run test:design` and `git diff --check` pass. The real API's initial
create version is 1, so the E2E establishes receipt agreement and HTTP order;
the separate IndexedDB browser test proves the first-claim rewrite for a
non-1 verified parent version (3). This distinction remains explicit.
