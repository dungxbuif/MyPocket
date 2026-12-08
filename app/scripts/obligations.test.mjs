import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused contract tests for the web obligations client
 * (app/src/services/obligations.ts) against the documented
 * /api/v1/obligations backend handler, with a stubbed transport.
 * Top-level setup stays live until every test has run.
 */

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;

let storedSession = { token: "owner-a-token", user: { id: "owner-a", name: "A", email: "a@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
globalThis.localStorage = {
  getItem: () => JSON.stringify(storedSession),
  setItem() {},
  removeItem() {},
};

const calls = [];
let responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });

globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  return responder();
};

test.after(() => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
});

const api = await server.ssrLoadModule("/src/services/obligations.ts");
const { ApiError } = await server.ssrLoadModule("/src/services/api.ts");

const emptyObligation = {
  id: "debt-1",
  owner_id: "owner-a",
  direction: "borrowed",
  principal_amount: 1000000,
  counterparty: "An",
  due_on: "2026-12-31",
  note: "",
  version: 3,
  repaid_amount: 200000,
  remaining_amount: 800000,
  repayment_transaction_ids: ["txn-linked"],
};

const baseTransaction = {
  id: "txn-1",
  owner_id: "owner-a",
  wallet_id: "cash",
  type: "expense",
  amount: 100000,
  occurred_at: "2026-12-01T10:00:00Z",
  included_in_reports: true,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
};

function resetCalls() {
  calls.length = 0;
}

test("list calls the owner-scoped obligations path and switches to archived on demand", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: [emptyObligation] }), { status: 200, headers: { "content-type": "application/json" } });
  const active = await api.fetchObligations();
  assert.equal(calls[0].url, "/api/v1/obligations");
  assert.equal(calls[0].options.method, undefined);
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(active[0].id, "debt-1");

  const archived = await api.fetchObligations(true);
  assert.equal(calls[1].url, "/api/v1/obligations?archived=true");
  assert.equal(archived.length, 1);
});

test("create posts the snake_case payload with the supplied Idempotency-Key", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: emptyObligation }), { status: 201, headers: { "content-type": "application/json" } });
  await api.createObligation({ direction: "borrowed", principal_amount: 500000, counterparty: "Bách", due_on: "2026-12-31", note: null }, "obligation-key-1");
  assert.equal(calls[0].url, "/api/v1/obligations");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), "obligation-key-1");
  assert.deepEqual(JSON.parse(calls[0].options.body), { direction: "borrowed", principal_amount: 500000, counterparty: "Bách", due_on: "2026-12-31", note: null });
});

test("update patches the encoded obligation id with expected_version", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: emptyObligation }), { status: 200, headers: { "content-type": "application/json" } });
  await api.updateObligation("debt extra", { direction: "lent", principal_amount: 1200, counterparty: "B", due_on: "2026-11-30", note: "n", expected_version: 3 });
  assert.equal(calls[0].url, "/api/v1/obligations/debt%20extra");
  assert.equal(calls[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[0].options.body), { direction: "lent", principal_amount: 1200, counterparty: "B", due_on: "2026-11-30", note: "n", expected_version: 3 });
});

test("archive posts expected_version to the archive route and treats 204 as success", async () => {
  resetCalls();
  responder = () => new Response(null, { status: 204 });
  await api.archiveObligation("debt-1", 3);
  assert.equal(calls[0].url, "/api/v1/obligations/debt-1/archive");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), { expected_version: 3 });
});

test("link and unlink use the repayment transaction subresource", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: emptyObligation }), { status: 200, headers: { "content-type": "application/json" } });
  const next = await api.linkObligationRepayment("debt-1", "txn 9");
  assert.equal(next.id, "debt-1");
  assert.equal(calls[0].url, "/api/v1/obligations/debt-1/repayments/txn%209");
  assert.equal(calls[0].options.method, "POST");

  await api.unlinkObligationRepayment("debt-1", "txn 9");
  assert.equal(calls[1].url, "/api/v1/obligations/debt-1/repayments/txn%209");
  assert.equal(calls[1].options.method, "DELETE");
});

test("HTTP 409 and version_conflict map to obligation conflicts; other failures do not", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ title: "Conflict", status: 409, detail: "stale", code: "version_conflict" }), { status: 409, headers: { "content-type": "application/problem+json" } });
  await assert.rejects(() => api.updateObligation("debt-1", { direction: "borrowed", principal_amount: 1, counterparty: "A", due_on: "2026-12-31", note: null, expected_version: 1 }), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.equal(api.isObligationConflictError(error), true);
    return true;
  });

  responder = () => new Response(JSON.stringify({ title: "Not Found", status: 404, detail: "gone", code: "obligation_not_found" }), { status: 404, headers: { "content-type": "application/problem+json" } });
  await assert.rejects(() => api.archiveObligation("debt-1", 1), error => {
    assert.equal(api.isObligationConflictError(error), false);
    return true;
  });

  responder = () => new Response(JSON.stringify({ title: "Bad Request", status: 400, detail: "shape", code: "version_conflict" }), { status: 400, headers: { "content-type": "application/problem+json" } });
  await assert.rejects(() => api.updateObligation("debt-1", { direction: "borrowed", principal_amount: 1, counterparty: "A", due_on: "2026-12-31", note: null, expected_version: 1 }), error => {
    assert.equal(api.isObligationConflictError(error), true, "problem code conflict is detected even without status 409");
    return true;
  });

  assert.equal(api.isObligationConflictError(new Error("Không phải lỗi API")), false);
  assert.equal(api.isObligationConflictError(new ApiError("NETWORK", 0, "offline", null)), false);
});

test("create retry identity is stable for the same payload and rotates when the draft changes", () => {
  const input = { direction: "borrowed", principal_amount: 500000, counterparty: "An", due_on: "2026-12-31", note: " đầu tư " };
  const first = api.nextObligationCreateIntent(null, input);
  assert.match(first.key, /^obligation-/);
  const retry = api.nextObligationCreateIntent(first, input);
  assert.equal(retry.key, first.key, "same payload reuses the idempotency key");
  const edited = api.nextObligationCreateIntent(first, { ...input, principal_amount: 600000 });
  assert.notEqual(edited.key, first.key, "changed payload mints a fresh key");
  const whitespace = api.nextObligationCreateIntent(edited, { ...edited.input, note: "đầu tư" });
  assert.equal(whitespace.key, edited.key, "only-trimmed differences keep the retry identity");
});

test("ambiguous create timeout keeps its key so close/reopen plus resubmit replays instead of duplicating", async () => {
  resetCalls();
  const committedKeys = new Map();
  let createAttempts = 0;
  responder = () => {
    const call = calls[calls.length - 1];
    if (call.url === "/api/v1/obligations" && call.options.method === "POST") {
      createAttempts += 1;
      const key = call.options.headers.get("Idempotency-Key");
      assert.ok(key, "every create carries an idempotency key");
      if (createAttempts === 1) {
        // Server committed, then the client timed out before the 201 arrived.
        committedKeys.set(key, "debt-1");
        throw new TypeError("network timeout after commit");
      }
      assert.ok(committedKeys.has(key), "a resubmitted create must reuse the retained key");
      return new Response(JSON.stringify({ data: { ...emptyObligation, id: committedKeys.get(key) } }), { status: 200, headers: { "content-type": "application/json", "X-Idempotent-Replay": "true" } });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const input = { direction: "borrowed", principal_amount: 700000, counterparty: "An", due_on: "2026-12-31", note: null };
  const firstIntent = api.nextObligationCreateIntent(null, input);
  await assert.rejects(
    () => api.createObligation(input, firstIntent.key),
    error => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "NETWORK");
      assert.equal(error.status, 0);
      return true;
    },
    "the timeout surfaces as a network failure, never a fake success",
  );

  // Panel behavior: close/reopen restores the pending key and frozen draft, so
  // resubmitting the unchanged payload reuses the identity.
  const reopenedIntent = api.nextObligationCreateIntent(firstIntent, input);
  assert.equal(reopenedIntent.key, firstIntent.key, "reopen does not mint a fresh create identity");
  const replayed = await api.createObligation(input, reopenedIntent.key);
  assert.equal(replayed.id, "debt-1", "the committed row replays through the retained key");
  assert.equal(createAttempts, 2, "exactly one resubmission");
  assert.equal(calls.filter(call => call.url === "/api/v1/obligations" && call.options.method === "POST").length, 2, "no extra create exists in this window");

  // Editing the draft on reopen rotates to a fresh key instead of replaying a changed payload.
  const editedIntent = api.nextObligationCreateIntent(reopenedIntent, { ...input, principal_amount: 800000 });
  assert.notEqual(editedIntent.key, firstIntent.key, "explicit edit mints a new identity");
});

test("candidate filter keeps direction-matching ordinary rows within the remaining principal", () => {
  const rows = [
    { ...baseTransaction, id: "txn-old", occurred_at: "2026-11-20T10:00:00Z" },
    { ...baseTransaction, id: "txn-new", amount: 500000, occurred_at: "2026-12-05T10:00:00Z" },
    { ...baseTransaction, id: "txn-income", type: "income", occurred_at: "2026-12-02T10:00:00Z" },
    { ...baseTransaction, id: "txn-over", amount: 900000, occurred_at: "2026-12-03T10:00:00Z" },
    { ...baseTransaction, id: "txn-zero", amount: 0 },
    { ...baseTransaction, id: "txn-transfer", transfer_id: "tr-1" },
    { ...baseTransaction, id: "txn-credit", credit_kind: "purchase" },
    { ...baseTransaction, id: "txn-adjustment", type: "adjustment", adjustment_direction: "increase" },
    { ...baseTransaction, id: "txn-linked" },
    { ...baseTransaction, id: "txn-dup", amount: 500000, occurred_at: "2026-12-04T10:00:00Z" },
    { ...baseTransaction, id: "txn-dup-again", amount: 500000, occurred_at: "2026-12-06T10:00:00Z" },
    { ...baseTransaction, id: "txn-dup-again", amount: 500000, occurred_at: "2026-12-06T10:00:00Z" },
  ];
  const obligation = { id: "debt-1", direction: "borrowed", remaining_amount: 800000, repayment_transaction_ids: [] };
  const candidates = api.repaymentCandidates(obligation, rows);
  assert.deepEqual(candidates.map(row => row.id), ["txn-dup-again", "txn-new", "txn-dup", "txn-linked", "txn-old"], "newest first, duplicate ledger rows suppressed");

  const obligationWithOwnLink = { ...obligation, repayment_transaction_ids: ["txn-linked"] };
  assert.ok(!api.repaymentCandidates(obligationWithOwnLink, rows).some(row => row.id === "txn-linked"), "an already-linked transaction is never proposed again");

  const linkedElsewhere = api.repaymentCandidates(obligation, rows, ["txn-1", "txn-dup"]);
  assert.ok(!linkedElsewhere.some(row => row.id === "txn-1" || row.id === "txn-dup"), "cross-obligation duplicate ids are suppressed");
  assert.deepEqual(api.repaymentCandidates({ ...obligation, remaining_amount: 0 }, rows), []);
  assert.deepEqual(api.repaymentCandidates({ ...obligation, direction: "lent" }, rows).map(row => row.id), ["txn-income"], "lent direction expects income rows only");
});

test("linked history rows resolve in projection order", () => {
  const obligation = { ...emptyObligation, repayment_transaction_ids: ["txn-linked", "txn-missing"] };
  const rows = [{ ...baseTransaction, id: "txn-linked" }];
  const history = api.linkedRepaymentTransactions(obligation, rows);
  assert.equal(history.length, 1);
  assert.equal(history[0].id, "txn-linked");
});

test("pay flow records one transaction then links; a failed link never creates a second transaction", async () => {
  resetCalls();
  let linkAttempts = 0;
  responder = () => {
    const call = calls[calls.length - 1];
    if (call.url === "/api/v1/transactions" && call.options.method === "POST") {
      return new Response(JSON.stringify({ data: { ...baseTransaction, id: "txn-created" } }), { status: 201, headers: { "content-type": "application/json" } });
    }
    linkAttempts += 1;
    if (linkAttempts === 1) {
      return new Response(JSON.stringify({ title: "Server Error", status: 500, detail: "link down", code: "obligation_failed" }), { status: 500, headers: { "content-type": "application/problem+json" } });
    }
    return new Response(JSON.stringify({ data: emptyObligation }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const outcome = await api.recordObligationRepayment({ id: "debt-1", direction: "borrowed" }, {
    wallet_id: "cash", category_id: "cat-1", amount: 200000, occurred_at: "2026-12-08T09:00:00Z", note: "  trả Bank  ",
  }, "obligation-payment-key-1");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), "obligation-payment-key-1", "payment create carries the retained key against double-commit");
  assert.equal(outcome.status, "transaction_created");
  assert.equal(outcome.transaction.id, "txn-created");
  const createdPayload = JSON.parse(calls[0].options.body);
  assert.deepEqual(
    { type: createdPayload.type, amount: createdPayload.amount, wallet_id: createdPayload.wallet_id, category_id: createdPayload.category_id, jar_id: createdPayload.jar_id, note: createdPayload.note, included_in_reports: createdPayload.included_in_reports, travel_event_id: createdPayload.travel_event_id },
    { type: "expense", amount: 200000, wallet_id: "cash", category_id: "cat-1", jar_id: null, note: "trả Bank", included_in_reports: true, travel_event_id: null },
  );
  assert.equal(calls[1].url, "/api/v1/obligations/debt-1/repayments/txn-created", "the failed link already used the created transaction id");

  // The retry path after a preserved transaction must only re-link.
  const linked = await api.linkObligationRepayment("debt-1", outcome.transaction.id);
  assert.equal(linked.id, "debt-1");
  assert.equal(calls.filter(call => call.url === "/api/v1/transactions" && call.options.method === "POST").length, 1, "retry never posts a second wallet transaction");
  assert.equal(linkAttempts, 2);
});

test("ambiguous pay timeout reuses the retained key so a retry replays instead of duplicating", async () => {
  resetCalls();
  const committedKeys = new Map();
  let createAttempts = 0;
  responder = () => {
    const call = calls[calls.length - 1];
    if (call.url === "/api/v1/transactions" && call.options.method === "POST") {
      createAttempts += 1;
      const key = call.options.headers.get("Idempotency-Key");
      assert.ok(key, "every payment create carries an idempotency key");
      if (createAttempts === 1) {
        // Server committed, then the client timed out before the 201 arrived.
        committedKeys.set(key, "txn-server-1");
        throw new TypeError("network timeout after commit");
      }
      if (committedKeys.has(key)) {
        const replayed = committedKeys.get(key);
        return new Response(JSON.stringify({ data: { ...baseTransaction, id: replayed } }), { status: 200, headers: { "content-type": "application/json", "X-Idempotent-Replay": "true" } });
      }
      committedKeys.set(key, `txn-server-${createAttempts}`);
      return new Response(JSON.stringify({ data: { ...baseTransaction, id: committedKeys.get(key) } }), { status: 201, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ data: emptyObligation }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const input = { wallet_id: "cash", category_id: "cat-1", amount: 300000, occurred_at: "2026-12-08T09:00:00Z", note: "trả góp" };
  const firstIntent = api.nextObligationPayIntent(null, "debt-1", input);
  assert.match(firstIntent.key, /^obligation-payment-/, "payment keys use their own stable prefix");

  await assert.rejects(
    () => api.recordObligationRepayment({ id: "debt-1", direction: "borrowed" }, input, firstIntent.key),
    error => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "NETWORK");
      assert.equal(error.status, 0);
      return true;
    },
    "a timeout before the response surfaces as a network failure, never a fake success",
  );

  // The panel keeps this intent across sheet close/reopen and resubmits the same draft.
  const reopened = api.nextObligationPayIntent(firstIntent, "debt-1", input);
  assert.equal(reopened.key, firstIntent.key, "unchanged draft after reopen reuses the retained key");

  const outcome = await api.recordObligationRepayment({ id: "debt-1", direction: "borrowed" }, input, reopened.key);
  assert.equal(outcome.status, "linked");
  assert.equal(outcome.obligation.id, "debt-1");
  assert.equal(createAttempts, 2, "exactly one retry after the timeout");
  assert.equal(calls[1].options.headers.get("Idempotency-Key"), firstIntent.key, "the retried create replays with the same key");
  assert.equal(calls.filter(call => call.url === "/api/v1/transactions" && call.options.method === "POST").length, 2, "no third wallet write");
  const linkCall = calls.find(call => call.url === "/api/v1/obligations/debt-1/repayments/txn-server-1");
  assert.ok(linkCall, "the replayed transaction id is the one that gets linked");
});

test("owner switch mid-payment keeps A's captured token for the link and never sends B's Bearer", async () => {
  resetCalls();
  const ownerA = storedSession;
  let releaseCreate;
  const createGate = new Promise(resolve => { releaseCreate = resolve; });
  responder = async () => {
    const call = calls[calls.length - 1];
    if (call.url === "/api/v1/transactions" && call.options.method === "POST") {
      // Hold the 201 while the owner switches, then answer as if A's row committed.
      await createGate;
      return new Response(JSON.stringify({ data: { ...baseTransaction, id: "txn-held" } }), { status: 201, headers: { "content-type": "application/json" } });
    }
    // The switch revoked A's old token: the link must fail, never retrying under B.
    if (call.options.headers.get("Authorization") === "Bearer owner-a-token") {
      return new Response(JSON.stringify({ title: "Unauthorized", status: 401, detail: "session revoked" }), { status: 401, headers: { "content-type": "application/problem+json" } });
    }
    return new Response(JSON.stringify({ data: emptyObligation }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const pending = api.recordObligationRepayment({ id: "debt-1", direction: "borrowed" }, {
      wallet_id: "cash", category_id: "cat-1", amount: 200000, occurred_at: "2026-12-08T09:00:00Z", note: "trả A",
    }, "obligation-payment-key-switch");

    // The create is in flight under A; wait for it to hit the wire.
    while (calls.length === 0) await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls[0].url, "/api/v1/transactions");
    assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token", "the create starts on A's session");
    assert.equal(calls[0].options.headers.get("Idempotency-Key"), "obligation-payment-key-switch", "the create keeps the retained key");

    // Owner switch while the create response is held.
    storedSession = { token: "owner-b-token", user: { id: "owner-b", name: "B", email: "b@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
    releaseCreate();

    const outcome = await pending;
    const linkCall = calls.find(call => call.url === "/api/v1/obligations/debt-1/repayments/txn-held");
    assert.ok(linkCall, "the created transaction is linked on A's obligation");
    assert.equal(linkCall.options.headers.get("Authorization"), "Bearer owner-a-token", "the link stays on A's captured token");
    assert.ok(!calls.some(call => call.options.headers.get("Authorization") === "Bearer owner-b-token"), "B's Bearer is never sent for A's obligation or transaction");
    assert.equal(outcome.status, "transaction_created", "a revoked old token surfaces the partial outcome, never a B-token link");
    assert.equal(outcome.transaction.id, "txn-held");
    assert.equal(calls.filter(call => call.url === "/api/v1/transactions" && call.options.method === "POST").length, 1, "no second create under either session");
  } finally {
    storedSession = ownerA;
    releaseCreate();
  }
});

test("pay retry identity rotates only on obligation or draft change", () => {
  const draft = { wallet_id: "cash", category_id: "cat-1", amount: 200000, occurred_at: "2026-12-08T09:00:00Z", note: "  trả nợ  " };
  const first = api.nextObligationPayIntent(null, "debt-1", draft);
  assert.equal(api.nextObligationPayIntent(first, "debt-1", { ...draft }).key, first.key, "resubmitting the exact same draft keeps the identity");
  assert.equal(api.nextObligationPayIntent(first, "debt-1", { ...draft, note: "trả nợ" }).key, first.key, "whitespace-only note differences keep the identity");
  assert.notEqual(api.nextObligationPayIntent(first, "debt-1", { ...draft, amount: 250000 }).key, first.key, "a changed amount mints a fresh key");
  assert.notEqual(api.nextObligationPayIntent(first, "debt-1", { ...draft, wallet_id: "bank" }).key, first.key, "a changed wallet mints a fresh key");
  assert.notEqual(api.nextObligationPayIntent(first, "debt-2", draft).key, first.key, "another obligation never reuses the key");
});

test("per-obligation pending intents keep A frozen across an A→B→A ambiguity", () => {
  const draftA = { wallet_id: "cash", category_id: "cat-1", amount: 200000, occurred_at: "2026-12-08T09:00:00Z", note: "trả A" };
  const draftB = { wallet_id: "bank", category_id: "cat-2", amount: 100000, occurred_at: "2026-12-08T10:00:00Z", note: "thu B" };
  let slots = {};
  const intentA1 = api.upsertObligationPayIntent(slots, "debt-A", draftA);
  slots = { ...slots, "debt-A": intentA1 };
  // Ambiguous payment on A happened server-side; meanwhile the user pays B.
  const intentB = api.upsertObligationPayIntent(slots, "debt-B", draftB);
  assert.notEqual(intentB.key, intentA1.key, "another obligation gets its own identity");
  slots = { ...slots, "debt-B": intentB };
  // Reopening A and resubmitting its unchanged frozen payload must reuse A's key.
  const intentA2 = api.upsertObligationPayIntent(slots, "debt-A", draftA);
  assert.equal(intentA2.key, intentA1.key, "B's payment never overwrote A's retained key");
  assert.deepEqual(intentA2.draft, intentA1.draft, "A's payload stays frozen");
  // Confirmed A success clears only A's slot.
  slots = api.clearObligationPayIntentSlot(slots, "debt-A");
  assert.equal(slots["debt-A"], undefined, "A's slot is gone after confirmed success");
  assert.equal(slots["debt-B"].key, intentB.key, "B's pending identity survives A's success");
  const intentB2 = api.upsertObligationPayIntent(slots, "debt-B", draftB);
  assert.equal(intentB2.key, intentB.key, "retrying B after A completed still reuses B's key");
  // A cleared slot means the next attempt on that obligation is a genuinely new one.
  const intentA3 = api.upsertObligationPayIntent(api.clearObligationPayIntentSlot(slots, "debt-B"), "debt-A", draftA);
  assert.notEqual(intentA3.key, intentA1.key, "a cleared slot mints a fresh identity for a new attempt");
});

test("pay flow surfaces create failures instead of pretending the write happened", async () => {
  resetCalls();
  responder = () => {
    const call = calls[calls.length - 1];
    if (call.url === "/api/v1/transactions" && call.options.method === "POST") {
      return new Response(JSON.stringify({ title: "Bad Request", status: 400, detail: "invalid wallet", code: "TRANSACTION_INVALID" }), { status: 400, headers: { "content-type": "application/problem+json" } });
    }
    throw new Error("link must not be called when the transaction create failed");
  };
  await assert.rejects(
    () => api.recordObligationRepayment({ id: "debt-1", direction: "lent" }, { wallet_id: "cash", category_id: "cat-1", amount: 100, occurred_at: "2026-12-08T09:00:00Z" }),
    /invalid wallet/,
  );
  assert.equal(calls.length, 1, "no link attempt follows a failed create");
});

test("owner switch: every call reads the currently stored session token", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  await api.fetchObligations();
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  storedSession = { token: "owner-b-token", user: { id: "owner-b", name: "B", email: "b@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
  await api.fetchObligations(true);
  assert.equal(calls[1].options.headers.get("Authorization"), "Bearer owner-b-token", "the next owner's request can never reuse the previous token");
});

test("draft parsing mirrors the backend validation before any write", () => {
  const valid = api.parseObligationDraft(" borrowed ", "500.000", "  An ", " 2026-12-31 ", "  ghi chú  ");
  assert.deepEqual(valid, { direction: "borrowed", principal_amount: 500000, counterparty: "An", due_on: "2026-12-31", note: "ghi chú" });
  const emptyNote = api.parseObligationDraft("borrowed", "500000", "An", "2026-12-31", "");
  assert.equal(emptyNote?.note, null, "empty note collapses to a null field");
  const withNote = api.parseObligationDraft("lent", "500000", "An", "2026-12-31", "  tra lai  ");
  assert.deepEqual(withNote, { direction: "lent", principal_amount: 500000, counterparty: "An", due_on: "2026-12-31", note: "tra lai" });
  for (const draft of [
    ["other", "500000", "An", "2026-12-31", ""],
    ["borrowed", "0", "An", "2026-12-31", ""],
    ["borrowed", "-5", "An", "2026-12-31", ""],
    ["borrowed", "abc", "An", "2026-12-31", ""],
    ["borrowed", "500000", "  ", "2026-12-31", ""],
    ["borrowed", "500000", "An", "31-12-2026", ""],
    ["borrowed", "500000", "An", "2026-02-30", ""],
    ["borrowed", "9007199254740992", "An", "2026-12-31", ""],
  ]) {
    assert.equal(api.parseObligationDraft(...draft), null);
  }
});

test("expected repayment direction follows the obligation", () => {
  assert.equal(api.expectedRepaymentType({ direction: "borrowed" }), "expense");
  assert.equal(api.expectedRepaymentType({ direction: "lent" }), "income");
});

await server.close();
