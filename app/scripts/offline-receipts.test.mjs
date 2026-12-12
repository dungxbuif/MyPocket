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

const { validateCreateReceipt, validateMutationReceipt } = await server.ssrLoadModule("/src/services/offlineReceipts.ts");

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

// ---------------------------------------------------------------------------
// Mutation-Contract 2: versioned edit/delete receipts
// ---------------------------------------------------------------------------

const UPDATE_BODY = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 19000,
  occurred_at: "2026-12-08T10:00:00+07:00",
  note: "Đã sửa",
  included_in_reports: true,
  expected_version: 4,
};

const DELETE_BODY = { expected_version: 4 };

const updateIntent = (body = UPDATE_BODY) => ({
  ownerId: OWNER,
  operation: "transaction.update",
  idempotencyKey: KEY,
  targetId: "tx-1",
  body,
});

const deleteIntent = (body = DELETE_BODY) => ({
  ownerId: OWNER,
  operation: "transaction.delete",
  idempotencyKey: KEY,
  targetId: "tx-1",
  body,
});

const updatedRow = (overrides = {}) => ({
  ...txRow({
    category_id: "category-1",
    jar_id: null,
    amount: 19000,
    note: "Đã sửa",
    version: 5,
  }),
  ...overrides,
});

function mutationMeta(operation, overrides = {}) {
  const defaults = {
    operation,
    idempotency_key: KEY,
    status: "applied",
    replayed: false,
    resources: [{ type: "transaction", id: "tx-1", version: operation === "transaction.update" ? 5 : 4 }],
  };
  const mutation = { ...defaults, ...overrides };
  return { mutation };
}

const updateResponse = (data = updatedRow(), meta = mutationMeta("transaction.update")) => ({ data, meta });
const deleteResponse = (data = [{ id: "tx-1" }], meta = mutationMeta("transaction.delete")) => ({ data, meta });

function assertMutationRejected(result, reason, label) {
  assert.equal(result.ok, false, `${label}: expected a rejection`);
  assert.equal(result.reason, reason, `${label}: unexpected reason`);
}

test("accepts a matching update receipt at expected_version + 1", () => {
  assert.deepEqual(validateMutationReceipt(updateIntent(), updateResponse()), { ok: true, resourceIds: ["tx-1"], resourceVersion: 5 });
  assert.deepEqual(
    validateMutationReceipt(updateIntent(), updateResponse(updatedRow(), mutationMeta("transaction.update", { replayed: true }))),
    { ok: true, resourceIds: ["tx-1"], resourceVersion: 5 },
  );
});

test("accepts a matching delete receipt naming the deleted row", () => {
  assert.deepEqual(validateMutationReceipt(deleteIntent(), deleteResponse()), { ok: true, resourceIds: ["tx-1"] });
});

test("an update receipt must match the frozen edit fields, target and next version", () => {
  const cases = [
    ["wrong row id", updateResponse(updatedRow({ id: "tx-2" }))],
    ["wrong owner", updateResponse(updatedRow({ owner_id: "owner-b" }))],
    ["stale version", updateResponse(updatedRow({ version: 4 }))],
    ["skipped version", updateResponse(updatedRow({ version: 6 }))],
    ["wrong wallet", updateResponse(updatedRow({ wallet_id: "wallet-2" }))],
    ["wrong type", updateResponse(updatedRow({ type: "income" }))],
    ["wrong amount", updateResponse(updatedRow({ amount: 19001 }))],
    ["wrong category", updateResponse(updatedRow({ category_id: "category-2" }))],
    ["wrong jar", updateResponse(updatedRow({ jar_id: "jar-1" }))],
    ["wrong note", updateResponse(updatedRow({ note: "other" }))],
    ["reporting mismatch", updateResponse(updatedRow({ included_in_reports: false }))],
    ["row became a transfer", updateResponse(updatedRow({ transfer_id: "transfer-1" }))],
    ["wrong instant", updateResponse(updatedRow({ occurred_at: "2026-12-08T03:00:01Z" }))],
    ["resource version is old", updateResponse(updatedRow(), mutationMeta("transaction.update", { resources: [{ type: "transaction", id: "tx-1", version: 4 }] }))],
    ["resource names another row", updateResponse(updatedRow(), mutationMeta("transaction.update", { resources: [{ type: "transaction", id: "tx-2", version: 5 }] }))],
    ["extra resource", updateResponse(updatedRow(), mutationMeta("transaction.update", { resources: [{ type: "transaction", id: "tx-1", version: 5 }, { type: "transaction", id: "tx-2", version: 1 }] }))],
  ];
  for (const [label, response] of cases) {
    assertMutationRejected(validateMutationReceipt(updateIntent(), response), "invalid_resource", label);
  }
  const malformed = [
    ["resource type is not transaction", updateResponse(updatedRow(), mutationMeta("transaction.update", { resources: [{ type: "transfer", id: "tx-1", version: 5 }] }))],
    ["resources missing", updateResponse(updatedRow(), mutationMeta("transaction.update", { resources: undefined }))],
    ["data is an array", updateResponse([updatedRow()])],
  ];
  for (const [label, response] of malformed) {
    assertMutationRejected(validateMutationReceipt(updateIntent(), response), "invalid_receipt", label);
  }
});

test("a delete receipt must name the deleted row and its pre-delete version", () => {
  const cases = [
    ["wrong deleted id", deleteResponse([{ id: "tx-2" }])],
    ["resource version is post-delete", deleteResponse([{ id: "tx-1" }], mutationMeta("transaction.delete", { resources: [{ type: "transaction", id: "tx-1", version: 5 }] }))],
    ["resource names another row", deleteResponse([{ id: "tx-1" }], mutationMeta("transaction.delete", { resources: [{ type: "transaction", id: "tx-2", version: 4 }] }))],
    ["extra resource", deleteResponse([{ id: "tx-1" }], mutationMeta("transaction.delete", { resources: [{ type: "transaction", id: "tx-1", version: 4 }, { type: "transaction", id: "tx-2", version: 1 }] }))],
  ];
  for (const [label, response] of cases) {
    assertMutationRejected(validateMutationReceipt(deleteIntent(), response), "invalid_resource", label);
  }
  const malformed = [
    ["two deleted rows", deleteResponse([{ id: "tx-1" }, { id: "tx-2" }])],
    ["missing data", deleteResponse(null)],
    ["data is an object", deleteResponse({ id: "tx-1" })],
  ];
  for (const [label, response] of malformed) {
    assertMutationRejected(validateMutationReceipt(deleteIntent(), response), "invalid_receipt", label);
  }
});

test("mutation receipts reject mismatched operation, key, status and replay flags", () => {
  const cases = [
    ["operation mismatch", updateResponse(updatedRow(), mutationMeta("transaction.delete"))],
    ["key mismatch", updateResponse(updatedRow(), mutationMeta("transaction.update", { idempotency_key: "another" }))],
    ["status rejected", updateResponse(updatedRow(), mutationMeta("transaction.update", { status: "rejected" }))],
    ["status missing", updateResponse(updatedRow(), mutationMeta("transaction.update", { status: undefined }))],
    ["replayed missing", updateResponse(updatedRow(), mutationMeta("transaction.update", { replayed: undefined }))],
    ["missing meta", { data: updatedRow() }],
    ["mutation is not an object", { data: updatedRow(), meta: { mutation: "applied" } }],
  ];
  for (const [label, response] of cases) {
    assertMutationRejected(validateMutationReceipt(updateIntent(), response), "invalid_receipt", label);
  }
});

test("mutation intents fail closed without a target, version or safe body", () => {
  const update = updateIntent();
  const cases = [
    ["missing target", { ...update, targetId: "" }],
    ["missing expected_version", updateIntent(without(UPDATE_BODY, "expected_version"))],
    ["zero expected_version", updateIntent({ ...UPDATE_BODY, expected_version: 0 })],
    ["fractional expected_version", updateIntent({ ...UPDATE_BODY, expected_version: 1.5 })],
    ["travel change smuggled in", updateIntent({ ...UPDATE_BODY, travel_event_id: "trip-1" })],
    ["delete carries extra fields", deleteIntent({ expected_version: 4, note: "x" })],
    ["delete missing version", deleteIntent({})],
    ["wrong operation", { ...update, operation: "transaction.create" }],
  ];
  for (const [label, intent] of cases) {
    assertMutationRejected(validateMutationReceipt(intent, updateResponse()), "invalid_intent", label);
  }
});

// ---------------------------------------------------------------------------
// Client-ID transaction.create receipts
// ---------------------------------------------------------------------------

// Row id produced by the native derivation (FinancialMutationQueue.derivedID)
// from the idempotency key above, verified against Apple Swift.
const CLIENT_ID = "08948610-b531-4607-8616-45dbd78f629a";
const CLIENT_BODY = { ...TX_BODY, id: CLIENT_ID };

test("accepts a create receipt whose returned transaction id equals the frozen client id", () => {
  const row = txRow({ id: CLIENT_ID });
  assert.deepEqual(validateCreateReceipt(txIntent(CLIENT_BODY), txResponse(row)), { ok: true, resourceIds: [CLIENT_ID], resourceVersion: 1 });
  assert.deepEqual(
    validateCreateReceipt(txIntent(CLIENT_BODY), txResponse(row, { replayed: true })),
    { ok: true, resourceIds: [CLIENT_ID], resourceVersion: 1 },
  );
});

test("client-ID create receipt exposes only a verified positive server version for dependent writes", () => {
  const row = txRow({ id: CLIENT_ID, version: 3 });
  assert.deepEqual(validateCreateReceipt(txIntent(CLIENT_BODY), txResponse(row)),
    { ok: true, resourceIds: [CLIENT_ID], resourceVersion: 3 });
  for (const version of [undefined, null, 0, -1, 1.5, "3"]) {
    assertRejected(validateCreateReceipt(txIntent(CLIENT_BODY), txResponse(txRow({ id: CLIENT_ID, version }))), "invalid_resource", String(version));
  }
});

test("a frozen client id that does not match the returned transaction id is never verified", () => {
  const cases = [
    ["server-generated id", txRow({ id: "server-row-1" })],
    ["another client id", txRow({ id: "6755e9cb-3166-471e-9d14-0612f4e98a88" })],
    ["blank id", txRow({ id: " " })],
  ];
  for (const [label, dataRow] of cases) {
    assertRejected(validateCreateReceipt(txIntent(CLIENT_BODY), { data: dataRow, meta: receipt() }), "invalid_resource", label);
  }
});

test("an advertised client id must be a canonical lowercase UUID or the intent fails closed", () => {
  const cases = [
    ["uppercase uuid", { ...TX_BODY, id: CLIENT_ID.toUpperCase() }],
    ["braces", { ...TX_BODY, id: `{${CLIENT_ID}}` }],
    ["urn form", { ...TX_BODY, id: `urn:uuid:${CLIENT_ID}` }],
    ["short text", { ...TX_BODY, id: "tx-1" }],
    ["empty string", { ...TX_BODY, id: "" }],
    ["numeric id", { ...TX_BODY, id: 42 }],
    ["id object", { ...TX_BODY, id: {} }],
    ["string with pipe", { ...TX_BODY, id: `${CLIENT_ID}|row` }],
  ];
  for (const [label, body] of cases) {
    assertRejected(validateCreateReceipt(txIntent(body), txResponse(txRow({ id: CLIENT_ID }))), "invalid_intent", label);
  }
});

test("an explicit null id preserves the historical no-id create contract", () => {
  assert.deepEqual(validateCreateReceipt(txIntent({ ...TX_BODY, id: null }), txResponse()), { ok: true, resourceIds: ["tx-1"] });
});

test("transfer create bodies remain outside this client-id slice and are not newly rejected", () => {
  const body = { ...TRANSFER_BODY };
  assert.deepEqual(validateCreateReceipt(transferIntent(body), transferResponse()), { ok: true, resourceIds: ["tx-out", "tx-in"] });
});
