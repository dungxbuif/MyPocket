// Web offline transaction edit/delete slice: pure owner-scoped ledger
// projection. This file sends no HTTP and touches no storage: it proves only
// that the last server ledger rows plus durable outbox update/delete intents
// project into rows, wallet balance deltas and pending/deleted id sets exactly
// as the cold-ledger design specifies (fails closed on foreign owners, stale
// versions, terminal intents and non-ordinary rows). Pure and idempotent, like
// the native LedgerProjection.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true }, appType: "custom" });

test.after(async () => {
  await server.close();
});

const { projectTransactionLedger } = await server.ssrLoadModule("/src/services/transactionLedgerProjection.ts");

const OWNER = "owner-a";
const KEY = "2b8c6c98-0000-4000-8000-000000000001";
const ORIGIN = "https://api.test";

/** Deep-freeze helper so the projection can never rely on mutable inputs. */
function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function snapshot(value) {
  return structuredClone(JSON.parse(JSON.stringify(value)));
}

function baseRow(overrides = {}) {
  return {
    id: "tx-1",
    owner_id: OWNER,
    wallet_id: "wallet-1",
    category_id: "category-1",
    jar_id: null,
    type: "expense",
    amount: 50000,
    adjustment_direction: null,
    credit_kind: null,
    credit_payment_id: null,
    travel_event_id: null,
    occurred_at: "2026-12-09T10:00:00+07:00",
    note: "Cà phê",
    included_in_reports: true,
    transfer_id: null,
    created_at: "2026-12-09T10:00:00+07:00",
    updated_at: "2026-12-09T10:00:00+07:00",
    version: 1,
    ...overrides,
  };
}

function intent(overrides = {}) {
  return {
    schemaVersion: 1,
    rowId: "row-1",
    ownerId: OWNER,
    origin: ORIGIN,
    idempotencyKey: KEY,
    targetId: "tx-1",
    body: {},
    createdAt: 1,
    sequence: 1,
    state: "pending",
    attemptCount: 0,
    nextAttemptAt: null,
    leaseId: null,
    leaseExpiresAt: null,
    lastErrorCode: null,
    updatedAt: 1,
    operation: "transaction.delete",
    ...overrides,
  };
}

function updateIntent(overrides = {}) {
  return intent({
    operation: "transaction.update",
    body: {
      wallet_id: "wallet-2",
      category_id: "category-2",
      jar_id: "jar-9",
      type: "income",
      amount: 70000,
      occurred_at: "2026-12-09T20:00:00+07:00",
      included_in_reports: false,
      expected_version: 1,
    },
    ...overrides,
  });
}

function deleteIntent(overrides = {}) {
  return intent({
    operation: "transaction.delete",
    body: { expected_version: 1 },
    ...overrides,
  });
}

const CLIENT_ID = "b3dc2733-72cb-43d5-82f7-f1b7d01b3261";
function createIntent(overrides = {}) {
  return intent({
    operation: "transaction.create", targetId: null,
    body: { id: CLIENT_ID, wallet_id: "wallet-1", category_id: "category-1",
      jar_id: null, type: "expense", amount: 23000,
      occurred_at: "2026-12-09T10:00:00+07:00", note: "Tạo ngoại tuyến",
      included_in_reports: true, travel_event_id: null, auto_link_travel: false },
    ...overrides,
  });
}

test("applied client-ID create followed by waiting delete disappears without a duplicate row", () => {
  const parent = createIntent({ state: "applied" });
  const child = deleteIntent({ rowId: "row-delete", sequence: 2, targetId: CLIENT_ID });
  const cold = projectTransactionLedger([], [parent, child], OWNER);
  assert.deepEqual(cold.rows, []);
  assert.equal(cold.pendingDeleteIds.has(CLIENT_ID), true);
  assert.equal(cold.hasPending, true);
  assert.equal(cold.balanceDeltas.size, 0, "create and delete cancel in a cold ledger");

  const refreshed = projectTransactionLedger([baseRow({ id: CLIENT_ID, amount: 23000 })], [parent, child], OWNER);
  assert.deepEqual(refreshed.rows, []);
  assert.equal(refreshed.pendingDeleteIds.has(CLIENT_ID), true);
  assert.equal(refreshed.balanceDeltas.get("wallet-1"), 23000, "delete reverses the server row once");
});

test("applied create projection carries the verified receipt version into a dependent delete", () => {
  const parent = createIntent({ state: "applied", serverVersion: 3 });
  const child = deleteIntent({ rowId: "row-delete-v3", sequence: 2, targetId: CLIENT_ID, body: { expected_version: 3 } });
  const result = projectTransactionLedger([], [parent, child], OWNER);
  assert.deepEqual(result.rows, []);
  assert.equal(result.pendingDeleteIds.has(CLIENT_ID), true);
});

test("waiting client-ID create paints a provisional owner row and total", () => {
  const result = projectTransactionLedger([], [createIntent()], OWNER);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].id, CLIENT_ID);
  assert.equal(result.rows[0].owner_id, OWNER);
  assert.equal(result.rows[0].version, 1);
  assert.equal(result.rows[0].note, "Tạo ngoại tuyến");
  assert.equal(result.pendingIds.has(CLIENT_ID), true);
  assert.equal(result.hasPending, true);
  assert.equal(result.balanceDeltas.get("wallet-1"), -23000);
});

test("newer server copy, foreign owner, terminal or legacy create cannot make a duplicate", () => {
  const base = [baseRow({ id: CLIENT_ID, amount: 23000 })];
  assert.equal(projectTransactionLedger(base, [createIntent()], OWNER).rows.length, 1);
  assert.equal(projectTransactionLedger([], [createIntent({ ownerId: "owner-b" })], OWNER).rows.length, 0);
  for (const state of ["conflict", "rejected", "cancelled"]) {
    assert.equal(projectTransactionLedger([], [createIntent({ state })], OWNER).rows.length, 0, state);
  }
  assert.equal(projectTransactionLedger([], [createIntent({ body: { ...createIntent().body, id: undefined } })], OWNER).rows.length, 0);
});

test("verified create paints only until the server ledger catches up", () => {
  const result = projectTransactionLedger([], [createIntent({ state: "applied" })], OWNER);
  assert.equal(result.rows.length, 1);
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.hasPending, false);
  assert.equal(result.balanceDeltas.get("wallet-1"), -23000);
});

test("waiting update overlays frozen ordinary fields, keeps server version and marks pending", () => {
  const base = [baseRow()];
  const update = updateIntent({ body: { ...updateIntent().body, note: "Đã sửa" } });
  const result = projectTransactionLedger(base, [update], OWNER);

  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.id, "tx-1");
  assert.equal(row.wallet_id, "wallet-2");
  assert.equal(row.category_id, "category-2");
  assert.equal(row.jar_id, "jar-9");
  assert.equal(row.type, "income");
  assert.equal(row.amount, 70000);
  assert.equal(row.occurred_at, "2026-12-09T20:00:00+07:00");
  assert.equal(row.note, "Đã sửa");
  assert.equal(row.included_in_reports, false);
  // A waiting edit is never a newer server version.
  assert.equal(row.version, 1);

  assert.equal(result.pendingIds.has("tx-1"), true);
  assert.equal(result.pendingDeleteIds.size, 0);
  assert.equal(result.hasPending, true);
  // Old wallet loses the expense, new wallet gains the income effect.
  assert.equal(result.balanceDeltas.get("wallet-1"), 50000);
  assert.equal(result.balanceDeltas.get("wallet-2"), 70000);
});

test("waiting update without a note key clears the projected note", () => {
  const result = projectTransactionLedger([baseRow()], [updateIntent()], OWNER);
  assert.equal(result.rows[0].note, null);
});

test("waiting update in any non-terminal waiting state marks pending", () => {
  for (const state of ["pending", "sending", "retryWait", "blockedAuth"]) {
    const result = projectTransactionLedger([baseRow()], [updateIntent({ state })], OWNER);
    assert.equal(result.pendingIds.has("tx-1"), true, state);
    assert.equal(result.hasPending, true, state);
  }
});

test("waiting delete removes the row, names pendingDeleteIds and reverses the balance effect", () => {
  const base = [baseRow(), baseRow({ id: "tx-2", amount: 1000, version: 2 })];
  const result = projectTransactionLedger(base, [deleteIntent({ body: { expected_version: 1 } })], OWNER);

  assert.deepEqual(result.rows.map(row => row.id), ["tx-2"]);
  assert.equal(result.pendingDeleteIds.has("tx-1"), true);
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.hasPending, true);
  assert.equal(result.balanceDeltas.get("wallet-1"), 50000);
});

test("foreign-owner update and delete intents are skipped entirely", () => {
  const base = [baseRow()];
  const foreign = [
    updateIntent({ ownerId: "owner-b" }),
    deleteIntent({ ownerId: "owner-b" }),
  ];
  const result = projectTransactionLedger(base, foreign, OWNER);
  assert.deepEqual(snapshot(result.rows), snapshot(base));
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.pendingDeleteIds.size, 0);
  assert.equal(result.hasPending, false);
  assert.equal(result.balanceDeltas.size, 0);
});

test("a known-owner intent with no operation effect on this ledger is skipped", () => {
  const result = projectTransactionLedger([baseRow()], [intent({ operation: "transaction.create", targetId: null, body: {} })], OWNER);
  assert.equal(result.rows.length, 1);
  assert.equal(result.hasPending, false);
});

test("a newer server base skips the stale intent without any overlay", () => {
  const base = [baseRow({ version: 3, amount: 90000 })];
  const stale = [
    updateIntent({ body: { ...updateIntent().body, expected_version: 2 } }),
    deleteIntent({ body: { expected_version: 2 } }),
  ];
  const result = projectTransactionLedger(base, stale, OWNER);
  assert.deepEqual(snapshot(result.rows), snapshot(base));
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.pendingDeleteIds.size, 0);
  assert.equal(result.hasPending, false);
  assert.equal(result.balanceDeltas.size, 0);
});

test("conflict, rejected and cancelled intents are skipped", () => {
  const base = [baseRow()];
  const terminal = ["conflict", "rejected", "cancelled"].flatMap(state => [
    updateIntent({ state, rowId: `row-${state}-u` }),
    deleteIntent({ state, rowId: `row-${state}-d` }),
  ]);
  const result = projectTransactionLedger(base, terminal, OWNER);
  assert.deepEqual(snapshot(result.rows), snapshot(base));
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.pendingDeleteIds.size, 0);
  assert.equal(result.hasPending, false);
  assert.equal(result.balanceDeltas.size, 0);
});

test("an applied update overlays only the old base and is not pending", () => {
  const old = [baseRow()];
  const applied = updateIntent({ state: "applied" });
  const before = projectTransactionLedger(old, [applied], OWNER);
  assert.equal(before.rows[0].wallet_id, "wallet-2");
  assert.equal(before.rows[0].version, 1);
  assert.equal(before.pendingIds.size, 0);
  assert.equal(before.hasPending, false);
  assert.equal(before.balanceDeltas.get("wallet-1"), 50000);
  assert.equal(before.balanceDeltas.get("wallet-2"), 70000);

  // After the server read lands, the same applied intent changes nothing.
  const refreshed = [baseRow({ wallet_id: "wallet-2", type: "income", amount: 70000, version: 2 })];
  const after = projectTransactionLedger(refreshed, [applied], OWNER);
  assert.deepEqual(snapshot(after.rows), snapshot(refreshed));
  assert.equal(after.hasPending, false);
  assert.equal(after.balanceDeltas.size, 0);
});

test("an applied update with verified serverVersion advances projected version for immediate repeat edits", () => {
  const old = [baseRow({ version: 1, with: ["An"], location_label: "Quận 1" })];
  const firstApplied = updateIntent({
    state: "applied",
    serverVersion: 2,
    rowId: "row-u1",
    body: { ...updateIntent().body, expected_version: 1, with: ["An", "Bình"] },
  });
  const afterFirst = projectTransactionLedger(old, [firstApplied], OWNER);
  assert.equal(afterFirst.rows[0].version, 2);
  assert.deepEqual(afterFirst.rows[0].with, ["An", "Bình"]);
  assert.equal(afterFirst.rows[0].location_label, "Quận 1");
  assert.equal(afterFirst.hasPending, false);

  const secondWaiting = updateIntent({
    state: "pending",
    rowId: "row-u2",
    sequence: 2,
    body: { ...updateIntent().body, expected_version: 2, with: [], location_label: "" },
  });
  const chained = projectTransactionLedger(old, [firstApplied, secondWaiting], OWNER);
  assert.equal(chained.rows[0].version, 2, "waiting second edit keeps verified version 2 until applied");
  assert.deepEqual(chained.rows[0].with, []);
  assert.equal(chained.rows[0].location_label, null);
  assert.equal(chained.pendingIds.has("tx-1"), true);

  // Once the server base catches up to version 2, firstApplied is skipped and only secondWaiting overlays.
  const baseV2 = [baseRow({ version: 2, wallet_id: "wallet-2", category_id: "category-2", jar_id: "jar-9", type: "income", amount: 70000, occurred_at: "2026-12-09T20:00:00+07:00", included_in_reports: false, note: null, with: ["An", "Bình"], location_label: "Quận 1" })];
  const caughtUp = projectTransactionLedger(baseV2, [firstApplied, secondWaiting], OWNER);
  assert.equal(caughtUp.rows[0].version, 2);
  assert.deepEqual(caughtUp.rows[0].with, []);
  assert.equal(caughtUp.rows[0].location_label, null);
  assert.equal(caughtUp.pendingIds.has("tx-1"), true);
});

test("an applied delete removes only the pre-write base row", () => {
  const old = projectTransactionLedger([baseRow()], [deleteIntent({ state: "applied" })], OWNER);
  assert.equal(old.rows.length, 0);
  assert.equal(old.pendingDeleteIds.size, 0);
  assert.equal(old.balanceDeltas.get("wallet-1"), 50000);
  assert.equal(old.hasPending, false);

  // The row came back on the server: the base is newer than the delete.
  const newer = [baseRow({ version: 2 })];
  const skipped = projectTransactionLedger(newer, [deleteIntent({ state: "applied", body: { expected_version: 1 } })], OWNER);
  assert.deepEqual(snapshot(skipped.rows), snapshot(newer));
  assert.equal(skipped.balanceDeltas.size, 0);
});

test("apply order is sequential: an applied update then waiting delete remove the row for the queue card", () => {
  const base = [baseRow()];
  const intents = [
    updateIntent({ state: "applied", rowId: "row-u" }),
    deleteIntent({ rowId: "row-d" }),
  ];
  const result = projectTransactionLedger(base, intents, OWNER);
  assert.equal(result.rows.length, 0);
  assert.equal(result.pendingDeleteIds.has("tx-1"), true);
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.hasPending, true);
  // Update effects and then removal net to only undoing the original expense.
  assert.deepEqual(Object.fromEntries(result.balanceDeltas), { "wallet-1": 50000 });
});

test("a target missing from the base changes nothing", () => {
  const result = projectTransactionLedger([baseRow({ id: "tx-9" })], [updateIntent(), deleteIntent({ rowId: "row-d" })], OWNER);
  assert.deepEqual(snapshot(result.rows), snapshot([baseRow({ id: "tx-9" })]));
  assert.equal(result.hasPending, false);
  assert.equal(result.balanceDeltas.size, 0);
});

test("transfer, adjustment and credit rows pass through unchanged and cannot be projected as edited", () => {
  const transferOut = baseRow({ id: "tx-t1", transfer_id: "tr-1", amount: 20000 });
  const transferIn = baseRow({ id: "tx-t2", transfer_id: "tr-1", type: "income", wallet_id: "wallet-2", amount: 20000 });
  const adjustment = baseRow({ id: "tx-a1", type: "adjustment", adjustment_direction: "increase", category_id: null, amount: 30000 });
  const credit = baseRow({ id: "tx-c1", credit_kind: "purchase", credit_payment_id: "pay-1" });
  const ordinary = baseRow({ id: "tx-o1", version: 4 });
  const base = [transferOut, transferIn, adjustment, credit, ordinary];

  const intents = [
    updateIntent({ targetId: "tx-t1", body: { ...updateIntent().body, expected_version: 1 } }),
    deleteIntent({ targetId: "tx-a1", body: { expected_version: 1 } }),
    deleteIntent({ targetId: "tx-c1", body: { expected_version: 1 } }),
    updateIntent({ targetId: "tx-o1", body: { ...updateIntent().body, expected_version: 4 } }),
  ];
  const result = projectTransactionLedger(base, intents, OWNER);

  // Specialized rows keep identity, order and every field.
  assert.deepEqual(snapshot(result.rows.slice(0, 4)), snapshot([transferOut, transferIn, adjustment, credit]));
  assert.equal(result.rows.length, 5);
  assert.equal(result.rows[4].id, "tx-o1");
  assert.equal(result.rows[4].wallet_id, "wallet-2");
  assert.equal(result.rows[4].version, 4);
  assert.equal(result.pendingIds.has("tx-o1"), true);
  // Only the ordinary row contributes balance deltas.
  assert.equal(result.balanceDeltas.get("wallet-1"), 50000);
  assert.equal(result.balanceDeltas.get("wallet-2"), 70000);
});

test("no intents leaves the base rows and empty sets untouched", () => {
  const base = [baseRow(), baseRow({ id: "tx-2" })];
  const result = projectTransactionLedger(base, [], OWNER);
  assert.deepEqual(snapshot(result.rows), snapshot(base));
  assert.equal(result.pendingIds.size, 0);
  assert.equal(result.pendingDeleteIds.size, 0);
  assert.equal(result.balanceDeltas.size, 0);
  assert.equal(result.hasPending, false);
});

test("repeated calls are idempotent and inputs are frozen and unchanged", () => {
  const base = [baseRow(), baseRow({ id: "tx-2", version: 2, wallet_id: "wallet-3", type: "income", amount: 120000 })];
  const intents = [updateIntent(), deleteIntent({ targetId: "tx-2", body: { expected_version: 2 }, rowId: "row-2" })];

  deepFreeze(base);
  deepFreeze(intents);

  const first = projectTransactionLedger(base, intents, OWNER);
  const second = projectTransactionLedger(base, intents, OWNER);
  assert.deepEqual(
    { rows: snapshot(first.rows), pending: [...first.pendingIds], deletions: [...first.pendingDeleteIds], deltas: Object.fromEntries(first.balanceDeltas), hasPending: first.hasPending },
    { rows: snapshot(second.rows), pending: [...second.pendingIds], deletions: [...second.pendingDeleteIds], deltas: Object.fromEntries(second.balanceDeltas), hasPending: second.hasPending },
  );
  // Frozen inputs also did not change. tx-2 is deleted, tx-1 overlaid.
  assert.deepEqual(result_deltas(first), { "wallet-1": 50000, "wallet-2": 70000, "wallet-3": -120000 });

  const again = projectTransactionLedger(first.rows, intents, OWNER);
  assert.deepEqual(snapshot(again.rows), snapshot(first.rows));

  function result_deltas(value) {
    return Object.fromEntries(value.balanceDeltas);
  }
});
