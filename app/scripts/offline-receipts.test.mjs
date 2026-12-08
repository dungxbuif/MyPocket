// Browser offline-runtime slice: pure receipt validation for keyed
// transaction.create / transfer.create responses. This file sends no HTTP and
// touches no storage: it proves only that a raw {data, meta} body can verify a
// frozen intent (owner, operation, key, body) and that every malformed or
// mismatched response fails closed.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });

test.after(async () => {
  await server.close();
});

const { validateCreateReceipt } = await server.ssrLoadModule("/src/services/offlineReceipts.ts");

const OWNER = "owner-a";
const KEY = "2b8c6c98-0000-4000-8000-000000000001";

const TX_BODY = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: "jar-1",
  travel_event_id: "trip-1",
  type: "expense",
  amount: 22500,
  occurred_at: "2026-12-08T10:00:00+07:00",
  note: "Cà phê",
  included_in_reports: true,
  auto_link_travel: false,
};

const TRANSFER_BODY = {
  source_wallet_id: "wallet-1",
  destination_wallet_id: "wallet-2",
  amount: 50000,
  occurred_at: "2026-12-08T10:00:00+07:00",
  note: "Nạp ví",
};

const txIntent = (body = TX_BODY) => ({
  ownerId: OWNER,
  operation: "transaction.create",
  idempotencyKey: KEY,
  body,
});

const transferIntent = (body = TRANSFER_BODY) => ({
  ownerId: OWNER,
  operation: "transfer.create",
  idempotencyKey: KEY,
  body,
});

const txRow = (overrides = {}) => ({
  id: "tx-1",
  owner_id: OWNER,
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: "jar-1",
  travel_event_id: "trip-1",
  type: "expense",
  amount: 22500,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Cà phê",
  included_in_reports: true,
  transfer_id: null,
  version: 1,
  ...overrides,
});

const sourceRow = (overrides = {}) => ({
  id: "tx-out",
  owner_id: OWNER,
  wallet_id: "wallet-1",
  type: "expense",
  amount: 50000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Nạp ví",
  included_in_reports: false,
  transfer_id: "transfer-1",
  category_id: null,
  jar_id: null,
  travel_event_id: null,
  ...overrides,
});

const destinationRow = (overrides = {}) => ({
  ...sourceRow(),
  id: "tx-in",
  wallet_id: "wallet-2",
  type: "income",
  ...overrides,
});

function receipt(overrides = {}) {
  const mutation = {
    operation: "transaction.create",
    idempotency_key: KEY,
    status: "applied",
    replayed: false,
  };
  for (const [field, value] of Object.entries(overrides)) {
    if (value === undefined) delete mutation[field];
    else mutation[field] = value;
  }
  return { mutation };
}

const txResponse = (row = txRow(), mutation = {}) => ({ data: row, meta: receipt(mutation) });

const transferResponse = (rows = [sourceRow(), destinationRow()], mutation = {}) => ({
  data: rows,
  meta: receipt({ operation: "transfer.create", ...mutation }),
});

function assertRejected(result, reason, label) {
  assert.equal(result.ok, false, `${label}: expected a rejection`);
  assert.equal(result.reason, reason, `${label}: unexpected reason`);
}

function without(object, field) {
  const copy = { ...object };
  delete copy[field];
  return copy;
}

// ---------------------------------------------------------------------------
// Accepted receipts
// ---------------------------------------------------------------------------

test("accepts an applied transaction receipt and returns the verified id", () => {
  assert.deepEqual(validateCreateReceipt(txIntent(), txResponse()), { ok: true, resourceIds: ["tx-1"] });
});

test("accepts a replayed transaction with the original id", () => {
  assert.deepEqual(
    validateCreateReceipt(txIntent(), txResponse(txRow(), { replayed: true })),
    { ok: true, resourceIds: ["tx-1"] },
  );
});

test("treats offset and fractional-second spellings of the same instant as equal", () => {
  const body = { ...TX_BODY, occurred_at: "2026-12-08T03:00:00.250Z" };
  const row = txRow({ occurred_at: "2026-12-08T10:00:00.250+07:00" });
  assert.deepEqual(validateCreateReceipt(txIntent(body), txResponse(row)), { ok: true, resourceIds: ["tx-1"] });
});

test("accepts absent and null category, jar and travel identifiers as the same absence", () => {
  const body = { ...TX_BODY, category_id: null, jar_id: null, travel_event_id: null };
  const row = txRow({ category_id: null, jar_id: null, travel_event_id: null });
  assert.deepEqual(validateCreateReceipt(txIntent(body), txResponse(row)), { ok: true, resourceIds: ["tx-1"] });

  const omitted = { ...TX_BODY };
  delete omitted.category_id;
  delete omitted.jar_id;
  delete omitted.travel_event_id;
  const omittedRow = txRow();
  delete omittedRow.category_id;
  delete omittedRow.jar_id;
  delete omittedRow.travel_event_id;
  assert.deepEqual(validateCreateReceipt(txIntent(omitted), txResponse(omittedRow)), {
    ok: true,
    resourceIds: ["tx-1"],
  });
});

test("accepts a transfer pair in either order and returns source then destination", () => {
  assert.deepEqual(validateCreateReceipt(transferIntent(), transferResponse()), {
    ok: true,
    resourceIds: ["tx-out", "tx-in"],
  });
  assert.deepEqual(
    validateCreateReceipt(transferIntent(), transferResponse([destinationRow(), sourceRow()])),
    { ok: true, resourceIds: ["tx-out", "tx-in"] },
  );
  assert.deepEqual(
    validateCreateReceipt(transferIntent(), transferResponse([sourceRow(), destinationRow()], { replayed: true })),
    { ok: true, resourceIds: ["tx-out", "tx-in"] },
  );
});

test("ignores extra unknown fields in the response, receipt and row", () => {
  const response = {
    data: txRow({ future_field: "ignored" }),
    meta: receipt({ future_field: 1 }),
    extra: true,
  };
  assert.deepEqual(validateCreateReceipt(txIntent(), response), { ok: true, resourceIds: ["tx-1"] });
});

// ---------------------------------------------------------------------------
// Receipt metadata
// ---------------------------------------------------------------------------

test("rejects every malformed or mismatched receipt", () => {
  const cases = [
    ["response is not an object", null],
    ["response is an array", []],
    ["missing meta", { data: txRow() }],
    ["null meta", { data: txRow(), meta: null }],
    ["meta is not an object", { data: txRow(), meta: "applied" }],
    ["missing mutation", { data: txRow(), meta: {} }],
    ["mutation is not an object", { data: txRow(), meta: { mutation: "applied" } }],
    ["missing data", { meta: receipt() }],
    ["data is an array for a transaction", { data: [txRow()], meta: receipt() }],
    ["data is a string for a transaction", { data: "tx-1", meta: receipt() }],
    ["missing data for a transfer", { meta: receipt({ operation: "transfer.create" }) }],
    ["data is an object for a transfer", { data: sourceRow(), meta: receipt({ operation: "transfer.create" }) }],
    ["operation mismatch", txResponse(txRow(), { operation: "transfer.create" })],
    ["unknown operation", txResponse(txRow(), { operation: "transaction.update" })],
    ["operation missing", txResponse(txRow(), { operation: undefined })],
    ["key mismatch", txResponse(txRow(), { idempotency_key: "another-key" })],
    ["key missing", txResponse(txRow(), { idempotency_key: undefined })],
    ["key is not a string", txResponse(txRow(), { idempotency_key: 42 })],
    ["status rejected", txResponse(txRow(), { status: "rejected" })],
    ["status pending", txResponse(txRow(), { status: "pending" })],
    ["status missing", txResponse(txRow(), { status: undefined })],
    ["replayed missing", txResponse(txRow(), { replayed: undefined })],
    ["replayed string", txResponse(txRow(), { replayed: "false" })],
    ["replayed number", txResponse(txRow(), { replayed: 0 })],
    ["replayed null", txResponse(txRow(), { replayed: null })],
  ];
  for (const [label, response] of cases) {
    assertRejected(validateCreateReceipt(txIntent(), response), "invalid_receipt", label);
  }
});

// ---------------------------------------------------------------------------
// Frozen intent
// ---------------------------------------------------------------------------

test("rejects malformed or unsafe transaction intents before reading rows", () => {
  const cases = [
    ["empty owner", { ...txIntent(), ownerId: "" }],
    ["whitespace owner", { ...txIntent(), ownerId: "   " }],
    ["missing owner", { ...txIntent(), ownerId: undefined }],
    ["empty key", { ...txIntent(), idempotencyKey: "" }],
    ["whitespace key", { ...txIntent(), idempotencyKey: " \t " }],
    ["unknown operation", { ...txIntent(), operation: "transaction.update" }],
    ["body not an object", { ...txIntent(), body: "not-an-object" }],
    ["auto_link_travel missing", txIntent(without(TX_BODY, "auto_link_travel"))],
    ["auto_link_travel true", txIntent({ ...TX_BODY, auto_link_travel: true })],
    ["auto_link_travel null", txIntent({ ...TX_BODY, auto_link_travel: null })],
    ["wallet missing", txIntent(without(TX_BODY, "wallet_id"))],
    ["wallet empty", txIntent({ ...TX_BODY, wallet_id: "" })],
    ["type adjustment", txIntent({ ...TX_BODY, type: "adjustment" })],
    ["type unknown", txIntent({ ...TX_BODY, type: "transfer" })],
    ["amount zero", txIntent({ ...TX_BODY, amount: 0 })],
    ["amount negative", txIntent({ ...TX_BODY, amount: -1 })],
    ["amount fractional", txIntent({ ...TX_BODY, amount: 10.5 })],
    ["amount string", txIntent({ ...TX_BODY, amount: "22500" })],
    ["amount beyond safe integer", txIntent({ ...TX_BODY, amount: 9007199254740993 })],
    ["occurred_at invalid", txIntent({ ...TX_BODY, occurred_at: "2026-12-08" })],
    ["occurred_at rolled date", txIntent({ ...TX_BODY, occurred_at: "2026-02-31T10:00:00Z" })],
    ["included_in_reports missing", txIntent(without(TX_BODY, "included_in_reports"))],
    ["included_in_reports string", txIntent({ ...TX_BODY, included_in_reports: "true" })],
    ["category malformed", txIntent({ ...TX_BODY, category_id: 7 })],
    ["jar empty string", txIntent({ ...TX_BODY, jar_id: " " })],
    ["travel malformed", txIntent({ ...TX_BODY, travel_event_id: {} })],
  ];
  for (const [label, intent] of cases) {
    assertRejected(validateCreateReceipt(intent, txResponse()), "invalid_intent", label);
  }
});

test("rejects malformed transfer intents", () => {
  const cases = [
    ["same wallet", transferIntent({ ...TRANSFER_BODY, destination_wallet_id: "wallet-1" })],
    ["missing source", transferIntent(without(TRANSFER_BODY, "source_wallet_id"))],
    ["empty destination", transferIntent({ ...TRANSFER_BODY, destination_wallet_id: "" })],
    ["amount zero", transferIntent({ ...TRANSFER_BODY, amount: 0 })],
    ["amount string", transferIntent({ ...TRANSFER_BODY, amount: "50000" })],
    ["occurred_at missing", transferIntent(without(TRANSFER_BODY, "occurred_at"))],
    ["occurred_at non-string", transferIntent({ ...TRANSFER_BODY, occurred_at: 1796698800000 })],
  ];
  for (const [label, intent] of cases) {
    assertRejected(validateCreateReceipt(intent, transferResponse()), "invalid_intent", label);
  }
});

// ---------------------------------------------------------------------------
// Transaction rows
// ---------------------------------------------------------------------------

test("rejects every transaction row that does not match the frozen intent", () => {
  const cases = [
    ["missing id", without(txRow(), "id")],
    ["blank id", txRow({ id: "   " })],
    ["non-string id", txRow({ id: 1 })],
    ["wrong owner", txRow({ owner_id: "owner-b" })],
    ["missing owner", without(txRow(), "owner_id")],
    ["wrong wallet", txRow({ wallet_id: "wallet-2" })],
    ["wrong type", txRow({ type: "income" })],
    ["wrong amount", txRow({ amount: 22501 })],
    ["amount as string", txRow({ amount: "22500" })],
    ["amount fractional", txRow({ amount: 22500.5 })],
    ["wrong date", txRow({ occurred_at: "2026-12-08T03:00:01Z" })],
    ["date-only row", txRow({ occurred_at: "2026-12-08" })],
    ["wrong category", txRow({ category_id: "category-2" })],
    ["wrong jar", txRow({ jar_id: "jar-2" })],
    ["wrong travel", txRow({ travel_event_id: "trip-2" })],
    ["reporting excluded", txRow({ included_in_reports: false })],
    ["reporting non-boolean", txRow({ included_in_reports: 1 })],
    ["row carries transfer_id", txRow({ transfer_id: "transfer-1" })],
    ["row transfer_id empty", txRow({ transfer_id: "" })],
  ];
  for (const [label, data] of cases) {
    assertRejected(validateCreateReceipt(txIntent(), { data, meta: receipt() }), "invalid_resource", label);
  }
});

test("a nullable receipt field must match the frozen body, not merely be present", () => {
  const body = { ...TX_BODY, category_id: "category-1", jar_id: null, travel_event_id: null };
  const row = txRow({ category_id: null, jar_id: "jar-1", travel_event_id: null });
  assertRejected(validateCreateReceipt(txIntent(body), txResponse(row)), "invalid_resource", "swapped nullable fields");
});

// ---------------------------------------------------------------------------
// Transfer rows
// ---------------------------------------------------------------------------

test("rejects every transfer pair that does not match the frozen intent", () => {
  const cases = [
    ["no rows", []],
    ["one row", [sourceRow()]],
    ["three rows", [sourceRow(), destinationRow(), sourceRow({ id: "tx-extra", wallet_id: "wallet-3" })]],
    ["duplicate ids", [sourceRow(), destinationRow({ id: "tx-out" })]],
    ["row not an object", [sourceRow(), "tx-in"]],
    ["wrong owner on source", [sourceRow({ owner_id: "owner-b" }), destinationRow()]],
    ["wrong owner on destination", [sourceRow(), destinationRow({ owner_id: "owner-b" })]],
    ["both rows at the source wallet", [sourceRow(), sourceRow({ id: "tx-in" })]],
    ["unexpected destination wallet", [sourceRow(), destinationRow({ wallet_id: "wallet-3" })]],
    ["swapped types", [sourceRow({ type: "income" }), destinationRow({ type: "expense" })]],
    ["source is income", [sourceRow({ type: "income" }), destinationRow()]],
    ["destination is expense", [sourceRow(), destinationRow({ type: "expense" })]],
    ["missing transfer_id on source", [without(sourceRow(), "transfer_id"), destinationRow()]],
    ["empty transfer_id", [sourceRow({ transfer_id: "  " }), destinationRow({ transfer_id: "  " })]],
    ["different transfer ids", [sourceRow({ transfer_id: "transfer-1" }), destinationRow({ transfer_id: "transfer-2" })]],
    ["missing transfer_id on destination", [sourceRow(), without(destinationRow(), "transfer_id")]],
    ["source amount mismatch", [sourceRow({ amount: 40000 }), destinationRow()]],
    ["destination amount mismatch", [sourceRow(), destinationRow({ amount: 40000 })]],
    ["source date mismatch", [sourceRow({ occurred_at: "2026-12-08T03:00:01Z" }), destinationRow()]],
    ["destination date mismatch", [sourceRow(), destinationRow({ occurred_at: "2026-12-08T03:00:01Z" })]],
    ["source included in reports", [sourceRow({ included_in_reports: true }), destinationRow()]],
    ["destination included in reports", [sourceRow(), destinationRow({ included_in_reports: true })]],
  ];
  for (const [label, rows] of cases) {
    assertRejected(validateCreateReceipt(transferIntent(), transferResponse(rows)), "invalid_resource", label);
  }
});
