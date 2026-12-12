// Web ordinary transaction detail fields (Với / Địa điểm / read-only remind_at),
// WEB-TRANSACTION-DETAILS-20261210. Part 1: pure contracts with no HTTP and no
// storage — normalization limits, diff-based create/edit/clear/duplicate wire
// bodies, frozen outbox validation, receipt echo matching, capability feature
// gating and pending ledger projection of the new fields.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });

test.after(async () => {
  await server.close();
});

const transactions = await server.ssrLoadModule("/src/services/transactions.ts");
const outbox = await server.ssrLoadModule("/src/services/offlineOutbox.ts");
const receipts = await server.ssrLoadModule("/src/services/offlineReceipts.ts");
const projection = await server.ssrLoadModule("/src/services/transactionLedgerProjection.ts");
const capabilities = await server.ssrLoadModule("/src/services/syncCapabilities.ts");

const OWNER = "owner-a";
const OTHER = "owner-b";
const KEY = "2b8c6c98-0000-4000-8000-0000000000d1";

const baseInput = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 45000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Cà phê",
  included_in_reports: true,
  travel_event_id: null,
};

const createIntentBody = (body) => ({
  ...baseInput,
  auto_link_travel: false,
  id: "3f0a6f4c-1a2b-4c3d-9e8f-0123456789ab",
  ...body,
});

const createResponse = (row) => ({
  data: {
    id: "3f0a6f4c-1a2b-4c3d-9e8f-0123456789ab",
    owner_id: OWNER,
    wallet_id: "wallet-1",
    category_id: "category-1",
    jar_id: null,
    travel_event_id: null,
    type: "expense",
    amount: 45000,
    occurred_at: "2026-12-08T03:00:00Z",
    note: "Cà phê",
    included_in_reports: true,
    transfer_id: null,
    version: 1,
    ...row,
  },
  meta: { mutation: { operation: "transaction.create", idempotency_key: KEY, status: "applied", replayed: false } },
});

const updateIntentBody = (body) => ({
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 45000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Cà phê",
  included_in_reports: true,
  expected_version: 4,
  ...body,
});

const updateResponse = (row) => ({
  data: {
    id: "tx-edit-1",
    owner_id: OWNER,
    wallet_id: "wallet-1",
    category_id: "category-1",
    jar_id: null,
    type: "expense",
    amount: 45000,
    occurred_at: "2026-12-08T03:00:00Z",
    note: "Cà phê",
    included_in_reports: true,
    transfer_id: null,
    version: 5,
    ...row,
  },
  meta: {
    mutation: {
      operation: "transaction.update",
      idempotency_key: KEY,
      status: "applied",
      replayed: false,
      resources: [{ type: "transaction", id: "tx-edit-1", version: 5 }],
    },
  },
});

const outboxRow = (overrides = {}) => ({
  state: "pending",
  ownerId: OWNER,
  ...overrides,
});

test("people normalization mirrors native: separators, collapsed whitespace, case-insensitive dedupe", () => {
  assert.deepEqual(transactions.normalizeTransactionPeople(" An ,bình, an,, Lê   Nam "), ["An", "bình", "Lê Nam"]);
  assert.deepEqual(transactions.normalizeTransactionPeople("An\nBình\r\nan, an"), ["An", "Bình"], "case-fold duplicates drop across separators");
  assert.deepEqual(transactions.normalizeTransactionPeople("  An\tNguyễn  , AN nguyễn "), ["An Nguyễn"]);
  assert.deepEqual(transactions.normalizeTransactionPeople("   "), []);
  assert.deepEqual(transactions.normalizeTransactionPeople(""), []);
});

test("detail validation enforces the server 10/80/200 limits with product copy", () => {
  assert.equal(transactions.transactionDetailsValidation(Array.from({ length: 10 }, (_, index) => `Tên ${index}`), "Chợ"), null);
  assert.equal(
    transactions.transactionDetailsValidation(Array.from({ length: 11 }, (_, index) => `Tên ${index}`), "Chợ"),
    "Mục Với tối đa 10 người.",
  );
  assert.equal(transactions.transactionDetailsValidation(["ệ".repeat(80)], "Chợ"), null);
  assert.equal(
    transactions.transactionDetailsValidation(["ệ".repeat(81)], "Chợ"),
    "Mỗi tên tối đa 80 ký tự.",
  );
  assert.equal(transactions.transactionDetailsValidation(["An"], "ạ".repeat(200)), null);
  assert.equal(
    transactions.transactionDetailsValidation(["An"], "ạ".repeat(201)),
    "Địa điểm tối đa 200 ký tự.",
  );
  assert.equal(transactions.transactionDetailsValidation([], "   "), null);
});

test("detail writes only differ from the original; create sends just the nonblank values", () => {
  const editRow = { with: ["An"], location_label: "Chợ Bến Thành" };
  const original = transactions.transactionDetailsDraftFromTransaction(editRow);
  assert.deepEqual(original, { people: "An", location: "Chợ Bến Thành" });
  assert.deepEqual(transactions.transactionDetailsDraftFromTransaction(undefined), { people: "", location: "" });

  // Create: absent/blank values never carry write keys.
  assert.equal(transactions.buildTransactionDetailWrites({ people: "", location: "  " }, null, true), undefined);
  assert.deepEqual(
    transactions.buildTransactionDetailWrites({ people: "An, an, Bình", location: " Chợ " }, null, true),
    { with: ["An", "Bình"], location_label: "Chợ" },
  );

  // Edit: untouched values are preserved by omission.
  assert.equal(transactions.buildTransactionDetailWrites({ people: "An", location: "Chợ Bến Thành" }, original, true), undefined);

  // Edit: changed fields send exactly the new normalized values.
  assert.deepEqual(
    transactions.buildTransactionDetailWrites({ people: "An, Bình", location: "Chợ Bến Thành" }, original, true),
    { with: ["An", "Bình"] },
  );
  assert.deepEqual(
    transactions.buildTransactionDetailWrites({ people: "An", location: "Quán cà phê" }, original, true),
    { location_label: "Quán cà phê" },
  );

  // Clear sends an explicit empty list / empty text, exactly like native.
  assert.deepEqual(
    transactions.buildTransactionDetailWrites({ people: "", location: "" }, original, true),
    { with: [], location_label: "" },
  );

  // A missing capability proof keeps every existing value untouched.
  assert.equal(
    transactions.buildTransactionDetailWrites({ people: "An, Bình", location: "Quán" }, original, false),
    undefined,
  );
});

test("frozen create/update bodies carry detail keys only as explicit writes, never remind_at", () => {
  const createBody = transactions.buildQuickAddTransactionBody(
    { ...baseInput, with: ["An", "Bình"], location_label: "Chợ Bến Thành" },
    null,
  );
  assert.deepEqual(createBody.with, ["An", "Bình"]);
  assert.equal(createBody.location_label, "Chợ Bến Thành");
  assert.equal("remind_at" in createBody, false, "a web create never schedules a reminder");
  const blankCreate = transactions.buildQuickAddTransactionBody({ ...baseInput, with: [], location_label: "" }, null);
  assert.equal("with" in blankCreate, false, "a blank create omits the people key entirely");
  assert.equal("location_label" in blankCreate, false, "a blank create omits the location key entirely");

  const untouchedUpdate = transactions.buildQuickAddTransactionUpdateBody({ ...baseInput }, 4);
  assert.equal("with" in untouchedUpdate, false, "an omitted key preserves the stored people");
  assert.equal("location_label" in untouchedUpdate, false, "an omitted key preserves the stored location");
  assert.equal("remind_at" in untouchedUpdate, false, "a web edit never touches the reminder");

  const clearedUpdate = transactions.buildQuickAddTransactionUpdateBody(
    { ...baseInput },
    4,
    { with: [], location_label: "" },
  );
  assert.deepEqual(clearedUpdate.with, [], "a cleared people list is an explicit empty array");
  assert.equal(clearedUpdate.location_label, "", "a cleared location is explicit empty text");
  assert.equal("remind_at" in clearedUpdate, false);

  const changedUpdate = transactions.buildQuickAddTransactionUpdateBody(
    { ...baseInput },
    4,
    { with: ["Bình"], location_label: "Quán" },
  );
  assert.deepEqual(changedUpdate.with, ["Bình"]);
  assert.equal(changedUpdate.location_label, "Quán");
});

test("the outbox accepts only frozen strengthened-detail bodies and never remind_at", () => {
  const validate = outbox.validateFrozenTransactionDetailBody;
  const valid = { with: ["An", "Lê Nam"], location_label: "Chợ Bến Thành" };
  validate({ ...valid });
  validate({ with: [], location_label: "" });
  validate({});
  validate({ with: ["An"] });
  validate({ location_label: "ạ".repeat(200) });

  const rejects = (body, label) => {
    let code = "none";
    try {
      validate(body);
    } catch (error) {
      code = error instanceof outbox.OfflineOutboxError ? error.code : "wrong:" + String(error);
    }
    assert.equal(code, "invalid_payload", label);
  };
  rejects({ with: [" An"] }, "a person name must already be normalized");
  rejects({ with: ["An  Nguyễn"] }, "inner whitespace must already be collapsed");
  rejects({ with: ["An", "an"] }, "frozen names must be case-insensitively deduplicated");
  rejects({ with: ["An", ""] }, "a person name must be nonempty");
  rejects({ with: Array.from({ length: 11 }, (_, index) => `Tên ${index}`) }, "ten people is the maximum");
  rejects({ with: ["ệ".repeat(81)] }, "eighty runes per name is the maximum");
  rejects({ with: "An" }, "with must be an array");
  rejects({ with: [42] }, "with entries must be strings");
  rejects({ location_label: " Chợ" }, "a frozen location must be trimmed");
  rejects({ location_label: "Chợ " }, "a frozen location must be trimmed at both ends");
  rejects({ location_label: "ạ".repeat(201) }, "two hundred location runes is the maximum");
  rejects({ location_label: 12 }, "location must be a string");
  validate({ remind_at: "2026-12-09T01:00:00Z" });
  validate({ remind_at: "" });
  rejects({ remind_at: null }, "null remind_at is rejected (clear uses empty string)");
  rejects({ remind_at: "2026-12-09" }, "date-only remind_at is rejected");
});

test("a create receipt must echo the frozen details and never invent a reminder", () => {
  const intent = {
    ownerId: OWNER,
    operation: "transaction.create",
    idempotencyKey: KEY,
    body: createIntentBody({ with: ["An", "Bình"], location_label: "Chợ Bến Thành" }),
  };
  assert.ok(receipts.validateCreateReceipt(intent, createResponse({ with: ["An", "Bình"], location_label: "Chợ Bến Thành" })).ok);

  // The server dropped both fields: the write is not accepted.
  assert.equal(receipts.validateCreateReceipt(intent, createResponse({})).reason, "invalid_resource");
  assert.equal(receipts.validateCreateReceipt(intent, createResponse({ with: ["An"], location_label: "Chợ Bến Thành" })).reason, "invalid_resource");
  assert.equal(receipts.validateCreateReceipt(intent, createResponse({ with: ["An", "Bình"] })).reason, "invalid_resource");
  assert.equal(
    receipts.validateCreateReceipt(intent, createResponse({ with: ["An", "Bình"], location_label: "Chợ Khác" })).reason,
    "invalid_resource",
  );

  // A create without details accepts the server's empty defaults but can never
  // become a row carrying a reminder it never asked for.
  const blank = { ...intent, body: createIntentBody({}) };
  assert.ok(receipts.validateCreateReceipt(blank, createResponse({})).ok);
  assert.equal(receipts.validateCreateReceipt(blank, createResponse({ remind_at: "2026-12-09T01:00:00Z" })).reason, "invalid_resource");

  // A create carrying a valid RFC 3339 remind_at must echo that instant; null or malformed fails the intent.
  assert.ok(
    receipts.validateCreateReceipt(
      { ...blank, body: createIntentBody({ remind_at: "2026-12-09T01:00:00Z" }) },
      createResponse({ remind_at: "2026-12-09T01:00:00Z" }),
    ).ok,
  );
  assert.equal(
    receipts.validateCreateReceipt(
      { ...blank, body: createIntentBody({ remind_at: "2026-12-09T01:00:00Z" }) },
      createResponse({}),
    ).reason,
    "invalid_resource",
  );
  assert.equal(
    receipts.validateCreateReceipt({ ...blank, body: createIntentBody({ remind_at: null }) }, createResponse({})).reason,
    "invalid_intent",
  );
});

test("an update receipt constrains only the detail keys the frozen body wrote", () => {
  const wrote = {
    ownerId: OWNER,
    operation: "transaction.update",
    idempotencyKey: KEY,
    targetId: "tx-edit-1",
    body: updateIntentBody({ with: ["An", "Bình"], location_label: "Quán cà phê" }),
  };
  const echoed = updateResponse({ with: ["An", "Bình"], location_label: "Quán cà phê" });
  assert.ok(receipts.validateMutationReceipt(wrote, echoed).ok);

  // A dropped or altered echo keeps the write unverified and retryable.
  assert.equal(receipts.validateMutationReceipt(wrote, updateResponse({ with: ["An"], location_label: "Quán cà phê" })).reason, "invalid_resource");
  assert.equal(receipts.validateMutationReceipt(wrote, updateResponse({ with: ["An", "Bình"] })).reason, "invalid_resource");
  assert.equal(
    receipts.validateMutationReceipt(wrote, updateResponse({ with: ["An", "Bình"], location_label: "Quán khác" })).reason,
    "invalid_resource",
  );

  // Omitted keys preserve the server state: the preserved values are not part
  // of this intent and may echo any current server value, including a reminder.
  const preserved = { ...wrote, body: updateIntentBody({}) };
  assert.ok(
    receipts.validateMutationReceipt(preserved, updateResponse({ with: ["An"], location_label: "Chợ", remind_at: "2026-12-09T01:00:00Z" })).ok,
  );

  // Clearing sends an empty list / empty text; the server echoes absence.
  const cleared = { ...wrote, body: updateIntentBody({ with: [], location_label: "" }) };
  assert.ok(receipts.validateMutationReceipt(cleared, updateResponse({ with: [], location_label: null })).ok);
  assert.equal(receipts.validateMutationReceipt(cleared, updateResponse({ with: ["An"] })).reason, "invalid_resource");

  // Explicit remind_at set/clear must be echoed accurately; null or malformed fails the intent.
  assert.ok(
    receipts.validateMutationReceipt(
      { ...wrote, body: updateIntentBody({ remind_at: "2026-12-09T01:00:00Z" }) },
      updateResponse({ remind_at: "2026-12-09T01:00:00Z" }),
    ).ok,
  );
  assert.equal(
    receipts.validateMutationReceipt(
      { ...wrote, body: updateIntentBody({ remind_at: "2026-12-09T01:00:00Z" }) },
      echoed,
    ).reason,
    "invalid_resource",
  );
  assert.ok(
    receipts.validateMutationReceipt(
      { ...wrote, body: updateIntentBody({ remind_at: "" }) },
      updateResponse({ remind_at: null }),
    ).ok,
  );
  assert.equal(
    receipts.validateMutationReceipt(
      { ...wrote, body: updateIntentBody({ remind_at: "" }) },
      updateResponse({ remind_at: "2026-12-09T01:00:00Z" }),
    ).reason,
    "invalid_resource",
  );
  assert.equal(
    receipts.validateMutationReceipt({ ...wrote, body: updateIntentBody({ remind_at: null }) }, echoed).reason,
    "invalid_intent",
  );
});

test("pending ledger projections retain detail values without owner leakage", () => {
  const baseRows = [
    {
      id: "tx-base",
      owner_id: OWNER,
      wallet_id: "wallet-1",
      category_id: "category-1",
      jar_id: null,
      type: "expense",
      amount: 30000,
      occurred_at: "2026-12-08T03:00:00Z",
      note: null,
      included_in_reports: true,
      travel_event_id: null,
      transfer_id: null,
      created_at: "2026-12-08T03:00:00Z",
      updated_at: "2026-12-08T03:00:00Z",
      version: 4,
      with: ["An"],
      location_label: "Chợ",
      remind_at: "2026-12-09T01:00:00Z",
    },
  ];

  // A waiting create carries its own detail values as a provisional row.
  const created = projection.projectTransactionLedger([], [
    outboxRow({
      operation: "transaction.create",
      idempotencyKey: KEY,
      targetId: null,
      body: createIntentBody({ with: ["Bình"], location_label: "Quán" }),
      createdAt: 1_760_000_000_000,
    }),
  ], OWNER);
  assert.equal(created.rows.length, 1);
  assert.deepEqual(created.rows[0].with, ["Bình"]);
  assert.equal(created.rows[0].location_label, "Quán");
  assert.equal(created.rows[0].remind_at, undefined, "a web offline create never invents a reminder");
  assert.ok(created.pendingIds.has("3f0a6f4c-1a2b-4c3d-9e8f-0123456789ab"));

  // A waiting update overlays only the detail keys it froze.
  const updatedAway = projection.projectTransactionLedger(baseRows, [
    outboxRow({
      operation: "transaction.update",
      idempotencyKey: KEY,
      targetId: "tx-base",
      body: updateIntentBody({ with: ["Cúc", "Tí"], location_label: "Sân bay" }),
    }),
  ], OWNER);
  assert.deepEqual(updatedAway.rows[0].with, ["Cúc", "Tí"]);
  assert.equal(updatedAway.rows[0].location_label, "Sân bay");
  assert.equal(updatedAway.rows[0].remind_at, "2026-12-09T01:00:00Z", "an ordinary edit projection preserves the existing reminder");
  assert.ok(updatedAway.pendingIds.has("tx-base"));

  // A waiting update without detail keys preserves the base values.
  const preserved = projection.projectTransactionLedger(baseRows, [
    outboxRow({
      operation: "transaction.update",
      idempotencyKey: KEY,
      targetId: "tx-base",
      body: updateIntentBody({}),
    }),
  ], OWNER);
  assert.deepEqual(preserved.rows[0].with, ["An"]);
  assert.equal(preserved.rows[0].location_label, "Chợ");
  assert.equal(preserved.rows[0].remind_at, "2026-12-09T01:00:00Z");

  // A waiting update that clears the fields projects the cleared values.
  const cleared = projection.projectTransactionLedger(baseRows, [
    outboxRow({
      operation: "transaction.update",
      idempotencyKey: KEY,
      targetId: "tx-base",
      body: updateIntentBody({ with: [], location_label: "" }),
    }),
  ], OWNER);
  assert.deepEqual(cleared.rows[0].with, []);
  assert.equal(cleared.rows[0].location_label, null);

  // Malformed detail shapes never partially overlay; foreign-owner intents leak nothing.
  const foreign = projection.projectTransactionLedger(baseRows, [
    outboxRow({
      ownerId: OTHER,
      operation: "transaction.update",
      idempotencyKey: KEY,
      targetId: "tx-base",
      body: updateIntentBody({ with: ["Người khác"], location_label: "Nơi khác" }),
    }),
  ], OWNER);
  assert.deepEqual(foreign.rows[0].with, ["An"]);
  assert.equal(foreign.rows[0].location_label, "Chợ");
  const malformed = projection.projectTransactionLedger(baseRows, [
    outboxRow({
      operation: "transaction.update",
      idempotencyKey: KEY,
      targetId: "tx-base",
      body: updateIntentBody({ with: [42], location_label: "Nơi khác" }),
    }),
  ], OWNER);
  assert.deepEqual(malformed.rows[0].with, ["An"]);
  assert.equal(malformed.rows[0].location_label, "Chợ");
});

test("the capability payload parses features strictly and the detail gate fails closed", () => {
  const basePayload = {
    contract_version: 1,
    enabled: true,
    operations: ["transaction.create"],
    receipt_metadata: "/meta/mutation",
    idempotency_key_required_for_offline: true,
    client_ids: true,
    versioned_writes: true,
  };

  const withFeature = capabilities.parseSyncCapabilities({ data: { ...basePayload, features: ["transaction_details_v1"] } });
  assert.equal(withFeature.ok, true);
  assert.equal(capabilities.transactionDetailsAdvertised(withFeature.capabilities.features), true);

  const withoutFeature = capabilities.parseSyncCapabilities({ data: { ...basePayload } });
  assert.equal(withoutFeature.ok, true, "an older server without features is not malformed");
  assert.deepEqual(withoutFeature.capabilities.features, []);
  assert.equal(capabilities.transactionDetailsAdvertised(withoutFeature.capabilities.features), false);

  const retyped = capabilities.parseSyncCapabilities({ data: { ...basePayload, features: "transaction_details_v1" } });
  assert.equal(retyped.ok, false);
  assert.equal(retyped.reason, "malformed", "a retyped feature list is malformed");
  const retypedItem = capabilities.parseSyncCapabilities({ data: { ...basePayload, features: ["transaction_details_v1", 7] } });
  assert.equal(retypedItem.reason, "malformed", "a non-string feature entry is malformed");
});

test("a fresh authenticated read is the only way to prove the detail feature for an owner", async () => {
  const SESSION_A = { ownerId: "owner-a", token: "token-a" };
  const SESSION_B = { ownerId: "owner-b", token: "token-b" };
  const payload = (features) => ({ data: {
    contract_version: 1,
    enabled: true,
    operations: ["transaction.create", "transaction.update"],
    receipt_metadata: "/meta/mutation",
    idempotency_key_required_for_offline: true,
    transaction_create_context: "explicit_travel_v1",
    client_ids: true,
    versioned_writes: true,
    ...(features === undefined ? {} : { features }),
  } });
  const respond = (status, body) => (_url, _init) => new Response(JSON.stringify(body), { status });

  const session = () => session.current;
  session.current = SESSION_A;

  const allowed = await capabilities.readTransactionDetailsCapability({
    getSession: session,
    fetchImpl: respond(200, payload(["transaction_details_v1"])),
  });
  assert.deepEqual(allowed, { allowed: true, ownerId: "owner-a" });

  assert.equal(
    (await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: respond(200, payload([])) })).reason,
    "transaction_details_unsupported",
    "a feature list without the details feature fails closed",
  );
  assert.equal(
    (await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: respond(200, payload(undefined)) })).reason,
    "transaction_details_unsupported",
    "an absent feature list fails closed, not open",
  );
  assert.equal(
    (await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: respond(200, payload("transaction_details_v1")) })).reason,
    "malformed",
  );
  assert.equal(
    (await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: respond(404, { error: "not_found" }) })).reason,
    "not_supported",
  );
  assert.equal(
    (await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: async () => { throw new TypeError("offline"); } })).reason,
    "network_error",
    "an offline probe cannot prove the feature",
  );
  assert.equal(
    (await capabilities.readTransactionDetailsCapability({ getSession: () => null, fetchImpl: respond(200, payload(["transaction_details_v1"])) })).reason,
    "auth_unavailable",
  );

  // A switch during the response body read fences the late answer to zero.
  const delayed = async (_url, _init) => {
    session.current = SESSION_B;
    return new Response(JSON.stringify(payload(["transaction_details_v1"])), { status: 200 });
  };
  assert.equal((await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: delayed })).reason, "session_changed");

  // A same-owner re-login can reuse an access token; its client session
  // instance still changes and must invalidate the old capability answer.
  session.current = { ownerId: "owner-a", token: "token-a", sessionInstanceID: "login-1" };
  const replacedLogin = async () => {
    session.current = { ownerId: "owner-a", token: "token-a", sessionInstanceID: "login-2" };
    return new Response(JSON.stringify(payload(["transaction_details_v1"])), { status: 200 });
  };
  assert.equal((await capabilities.readTransactionDetailsCapability({ getSession: session, fetchImpl: replacedLogin })).reason, "session_changed");
});

console.log("PASS: transaction detail pure contracts (normalization, bodies, outbox, receipts, projection, capability gate).");
