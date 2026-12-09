// Pure service contract proof for WEB-TRAVEL-MANUAL-LINK-20261210.
//
// Loads the production services through Vite SSR and pins the pure halves of
// the manual existing-row Travel link: wallet-applicable trip filtering
// (including ended/completed trips), the parent-side eligibility rule, the
// exact frozen Mutation-Contract 2 PATCH body, the server receipt validator,
// and the guarantee that the ordinary update body never acquires
// travel_event_id.
import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
});
try {
  const travel = await server.ssrLoadModule("/src/services/travel.ts");
  const transactions = await server.ssrLoadModule("/src/services/transactions.ts");

  const trip = (overrides) => ({
    id: "trip-x",
    owner_id: "owner-a",
    name: "Chuyến X",
    wallet_id: null,
    active: true,
    completed_at: null,
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
    ...overrides,
  });

  const txn = (overrides) => ({
    id: "txn-1",
    owner_id: "owner-a",
    wallet_id: "wallet-a",
    category_id: "cat-a",
    jar_id: null,
    type: "expense",
    amount: 25000,
    occurred_at: "2026-12-10T03:30:00Z",
    note: null,
    included_in_reports: true,
    transfer_id: null,
    credit_kind: null,
    travel_event_id: null,
    created_at: "2026-12-10T03:30:00Z",
    updated_at: "2026-12-10T03:30:00Z",
    version: 3,
    ...overrides,
  });

  // ---------------------------------------------------------------------
  // Wallet-applicable trips for an existing row: null or matching scope,
  // regardless of active/completed state, like the native detail selector.
  // ---------------------------------------------------------------------
  {
    const events = [
      trip({ id: "trip-all", wallet_id: null, active: true, completed_at: null }),
      trip({ id: "trip-matched", wallet_id: "wallet-a", active: true, completed_at: null }),
      trip({ id: "trip-ended", wallet_id: null, active: false, completed_at: null }),
      trip({ id: "trip-completed", wallet_id: "wallet-a", active: false, completed_at: "2026-11-25T00:00:00Z" }),
      trip({ id: "trip-other-wallet", wallet_id: "wallet-b", active: true, completed_at: null }),
    ];
    const applicable = travel.walletApplicableTravelEvents(events, "wallet-a");
    assert.deepEqual(applicable.map((event) => event.id), ["trip-all", "trip-matched", "trip-ended", "trip-completed"], "an existing row offers all-wallet and matching-scope trips, including ended and completed ones");
    // an undefined scope behaves like all wallets
    const legacy = travel.walletApplicableTravelEvents([trip({ id: "trip-legacy", wallet_id: undefined })], "wallet-a");
    assert.deepEqual(legacy.map((event) => event.id), ["trip-legacy"], "an undefined wallet scope behaves like all wallets");
  }

  // ---------------------------------------------------------------------
  // Eligibility: only a fresh server-backed ordinary income/expense row of
  // the current owner with a positive version may perform the link action.
  // ---------------------------------------------------------------------
  {
    const pendingIDs = new Set(["txn-pending"]);
    const provisionalCreateIDs = new Set(["txn-projected"]);
    const base = {
      ownerID: "owner-a",
      fromLiveLedger: true,
      pendingIDs,
      provisionalCreateIDs,
      provisionalCreate: false,
    };
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn() }), true, "a fresh ordinary expense row is eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ type: "income" }) }), true, "a fresh ordinary income row is eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn(), fromLiveLedger: false }), false, "a cached snapshot row is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn(), provisionalCreate: true }), false, "a provisional queued create is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ id: "txn-projected" }) }), false, "a projected client-ID create is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ id: "txn-pending" }) }), false, "a row with a waiting edit/delete is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ id: "txn-pending" }), pendingIDs: new Set() }), true, "the same row is eligible again once nothing is pending");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ owner_id: "owner-b" }) }), false, "a foreign-owner row is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ version: 0 }) }), false, "a zero version is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ version: 1.5 }) }), false, "a non-integer version is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ transfer_id: "transfer-1" }) }), false, "a transfer row is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ credit_kind: "purchase" }) }), false, "a credit row is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn({ type: "adjustment" }) }), false, "an adjustment row is never eligible");
    assert.equal(travel.canLinkExistingTransactionTravel({ ...base, transaction: txn(), ownerID: "" }), false, "no session owner means no eligible action");
  }

  // ---------------------------------------------------------------------
  // The frozen Mutation-Contract 2 PATCH body: exact key order and bytes so
  // an ambiguous retry can replay byte-identical requests.
  // ---------------------------------------------------------------------
  {
    const intent = travel.buildTransactionTravelLinkIntent({
      transactionID: "txn-1",
      eventID: "trip-1",
      expectedVersion: 3,
      idempotencyKey: "key-1",
    });
    assert.equal(intent.transactionID, "txn-1");
    assert.equal(intent.eventID, "trip-1");
    assert.equal(intent.expectedVersion, 3);
    assert.equal(intent.idempotencyKey, "key-1");
    assert.equal(intent.body, '{"event_id":"trip-1","expected_version":3}', "the link body is exactly event_id then expected_version");
    const unlink = travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: null, expectedVersion: 4, idempotencyKey: "key-2" });
    assert.equal(unlink.body, '{"event_id":null,"expected_version":4}', "an unlink sends an explicit null event_id");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "trip-1", expectedVersion: 0, idempotencyKey: "k" }), "a non-positive version fails closed");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "trip-1", expectedVersion: 3.5, idempotencyKey: "k" }), "a non-integer version fails closed");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "", expectedVersion: 3, idempotencyKey: "k" }), "an empty event id fails closed");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "  ", expectedVersion: 3, idempotencyKey: "k" }), "a whitespace event id fails closed");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "trip-1", expectedVersion: 3, idempotencyKey: "" }), "an empty idempotency key fails closed");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "trip-1", expectedVersion: 3, idempotencyKey: "khóa-không-ascii" }), "a non-ASCII idempotency key fails closed");
    assert.throws(() => travel.buildTransactionTravelLinkIntent({ transactionID: "txn-1", eventID: "trip-1", expectedVersion: 3, idempotencyKey: "x".repeat(129) }), "an idempotency key over 128 bytes fails closed");
  }

  // ---------------------------------------------------------------------
  // Receipt validation: operation/status/key/resources, owner/id, the data
  // row's travel_event_id, and the exactly incremented version.
  // ---------------------------------------------------------------------
  const receiptFor = (overrides) => ({
    data: txn({ travel_event_id: "trip-1", version: 4 }),
    meta: {
      mutation: {
        operation: "transaction.travel",
        idempotency_key: "key-1",
        status: "applied",
        replayed: false,
        resources: [{ type: "transaction", id: "txn-1", version: 4 }],
        ...overrides?.mutation,
      },
    },
    ...overrides?.root,
  });

  {
    const expect = { ownerID: "owner-a", transactionID: "txn-1", eventID: "trip-1", expectedVersion: 3, idempotencyKey: "key-1" };
    const ok = travel.validateTransactionTravelLinkReceipt(receiptFor(), expect);
    assert.equal(ok.ok, true, "a valid first-apply receipt is accepted");
    assert.equal(ok.ok && ok.replayed, false, "the first application is not a replay");
    assert.equal(ok.ok && ok.nextVersion, 4, "the receipt reports the incremented next version");

    const replay = travel.validateTransactionTravelLinkReceipt(receiptFor({ mutation: { replayed: true } }), expect);
    assert.equal(replay.ok, true, "a replay with the same frozen numbers is accepted");
    assert.equal(replay.ok && replay.replayed, true, "the replay flag survives validation");

    const wrongKey = travel.validateTransactionTravelLinkReceipt(receiptFor({ mutation: { idempotency_key: "other-key" } }), expect);
    assert.equal(wrongKey.ok, false, "a receipt under another idempotency key is rejected");

    const wrongOperation = travel.validateTransactionTravelLinkReceipt(receiptFor({ mutation: { operation: "transaction.update" } }), expect);
    assert.equal(wrongOperation.ok, false, "a receipt for another operation is rejected");

    const wrongStatus = travel.validateTransactionTravelLinkReceipt(receiptFor({ mutation: { status: "pending" } }), expect);
    assert.equal(wrongStatus.ok, false, "a non-applied status is rejected");

    const missingReplayed = travel.validateTransactionTravelLinkReceipt({ data: receiptFor().data, meta: { mutation: { operation: "transaction.travel", idempotency_key: "key-1", status: "applied", resources: [{ type: "transaction", id: "txn-1", version: 4 }] } } }, expect);
    assert.equal(missingReplayed.ok, false, "a receipt without the replayed boolean is rejected");

    const wrongOwner = travel.validateTransactionTravelLinkReceipt(receiptFor({ root: { data: txn({ travel_event_id: "trip-1", version: 4, owner_id: "owner-b" }) } }), expect);
    assert.equal(wrongOwner.ok, false, "a receipt for another owner's row is rejected");

    const wrongRow = travel.validateTransactionTravelLinkReceipt(receiptFor({ root: { data: txn({ id: "txn-2", travel_event_id: "trip-1", version: 4 }) } }), expect);
    assert.equal(wrongRow.ok, false, "a receipt for another transaction is rejected");

    const wrongLink = travel.validateTransactionTravelLinkReceipt(receiptFor({ root: { data: txn({ travel_event_id: "trip-2", version: 4 }) } }), expect);
    assert.equal(wrongLink.ok, false, "a receipt whose data row did not adopt the requested link is rejected");

    const wrongVersion = travel.validateTransactionTravelLinkReceipt(receiptFor({ root: { data: txn({ travel_event_id: "trip-1", version: 5 }) } }), expect);
    assert.equal(wrongVersion.ok, false, "a receipt whose data version is not expected+1 is rejected");

    const wrongResourceVersion = travel.validateTransactionTravelLinkReceipt(receiptFor({ mutation: { resources: [{ type: "transaction", id: "txn-1", version: 5 }] } }), expect);
    assert.equal(wrongResourceVersion.ok, false, "a receipt whose resource version disagrees is rejected");

    const emptyResources = travel.validateTransactionTravelLinkReceipt(receiptFor({ mutation: { resources: [] } }), expect);
    assert.equal(emptyResources.ok, false, "a receipt without the touched resource is rejected");

    assert.equal(travel.validateTransactionTravelLinkReceipt(null, expect).ok, false, "a null receipt is rejected");
    assert.equal(travel.validateTransactionTravelLinkReceipt({}, expect).ok, false, "an empty receipt is rejected");
    assert.equal(travel.validateTransactionTravelLinkReceipt("no-json", expect).ok, false, "a non-object receipt is rejected");
  }

  // ---------------------------------------------------------------------
  // The ordinary update body still has no travel field: the Travel action is
  // a separate write and the ordinary Save must never claim a link change.
  // ---------------------------------------------------------------------
  {
    const input = {
      wallet_id: "wallet-a",
      category_id: "cat-a",
      jar_id: null,
      type: "expense",
      amount: 30000,
      occurred_at: "2026-12-10T03:30:00Z",
      note: "Ghi chú",
      included_in_reports: true,
      travel_event_id: "trip-1",
    };
    const body = transactions.buildQuickAddTransactionUpdateBody(input, 3);
    assert.equal("travel_event_id" in body, false, "the ordinary update body never carries travel_event_id");
    assert.equal("auto_link_travel" in body, false, "the ordinary update body never carries auto_link_travel");
    assert.equal(body.expected_version, 3, "the ordinary update body keeps its expected version");
  }

  console.log("travel-manual-link pure service contract: pass (all assertions green)");
} finally {
  await server.close();
}
