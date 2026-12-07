// Slice B focused contract for ordinary create and transfer create:
// one stable UUID Idempotency-Key per draft, identical body+key on an
// ambiguous NETWORK retry, and a new key when the form payload changes.
// No offline outbox or durable queue is introduced by this slice.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;

const storedSession = {
  token: "owner-a-token",
  user: { id: "owner-a", name: "A", email: "a@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" },
};
globalThis.localStorage = {
  getItem: () => JSON.stringify(storedSession),
  setItem() {},
  removeItem() {},
};

const calls = [];
let responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });

globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  return responder(url, options);
};

test.after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
});

const api = await server.ssrLoadModule("/src/services/transactions.ts");

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const resetCalls = () => { calls.length = 0; };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const transactionInput = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 45000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Cà phê",
  included_in_reports: true,
};

const transferInput = {
  source_wallet_id: "wallet-1",
  destination_wallet_id: "wallet-2",
  amount: 25000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Chuyển ví",
};

test("createTransaction sends one POST with the UUID key, JSON body and stored owner token", async () => {
  resetCalls();
  responder = () => json({ data: { id: "txn-1" } }, 201);
  const key = "2b8c6c98-0000-4000-8000-000000000001";

  await api.createTransaction(transactionInput, key);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/transactions");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(calls[0].options.headers.get("Content-Type"), "application/json");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), key);
  assert.deepEqual(JSON.parse(calls[0].options.body), transactionInput);
});

test("createTransfer sends one keyed POST to the transfer route with the unchanged body", async () => {
  resetCalls();
  responder = () => json({ data: [{ id: "txn-1" }, { id: "txn-2" }] }, 201);
  const key = "2b8c6c98-0000-4000-8000-000000000002";

  await api.createTransfer(transferInput, key);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/transactions/transfer");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), key);
  assert.deepEqual(JSON.parse(calls[0].options.body), transferInput);
});

test("edit and delete keep their existing unkeyed behaviour", async () => {
  resetCalls();
  responder = (_url, options) => options.method === "DELETE" ? new Response(null, { status: 204 }) : json({ data: { id: "txn-1" } });

  await api.updateTransaction("txn-1", transactionInput);
  await api.deleteTransaction("txn-1");

  assert.equal(calls[0].url, "/api/v1/transactions/txn-1");
  assert.equal(calls[0].options.method, "PATCH");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), null);
  assert.equal(calls[1].url, "/api/v1/transactions/txn-1");
  assert.equal(calls[1].options.method, "DELETE");
  assert.equal(calls[1].options.headers.get("Idempotency-Key"), null);
});

test("draft intent mints one UUID key and reuses it only while the body is identical", () => {
  const body = JSON.stringify(transactionInput);
  const first = api.nextTransactionCreateIntent(null, body);
  assert.match(first.key, UUID_PATTERN, "offline clients use a UUID key");
  assert.equal(first.body, body);

  const retry = api.nextTransactionCreateIntent(first, body);
  assert.equal(retry.key, first.key, "unchanged draft keeps the retry identity");

  const editedAmount = api.nextTransactionCreateIntent(retry, JSON.stringify({ ...transactionInput, amount: 46000 }));
  assert.notEqual(editedAmount.key, first.key, "changed amount rotates the key");

  const editedNote = api.nextTransactionCreateIntent(editedAmount, JSON.stringify({ ...transactionInput, amount: 46000, note: "Cà phê sữa" }));
  assert.notEqual(editedNote.key, editedAmount.key, "changed note rotates the key");

  const transferBody = JSON.stringify(transferInput);
  const transfer = api.nextTransactionCreateIntent(editedNote, transferBody);
  assert.notEqual(transfer.key, editedNote.key, "switching to transfer payload rotates the key");

  assert.notEqual(api.nextTransactionCreateIntent(null, body).key, first.key, "a new draft starts with a fresh key");
});

test("idempotency key generation fails closed when secure randomness is unavailable", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  assert.ok(descriptor, "test environment exposes global crypto");
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  try {
    assert.throws(
      () => api.nextTransactionCreateIntent(null, JSON.stringify(transactionInput)),
      /secure random/i,
      "a financial retry identity must never fall back to Math.random",
    );
  } finally {
    Object.defineProperty(globalThis, "crypto", descriptor);
  }
});

test("commit-then-lost-response transaction retry replays with the same key/body and no second write", async () => {
  resetCalls();
  const body = JSON.stringify(transactionInput);
  let intent = api.nextTransactionCreateIntent(null, body);
  const recorded = new Map();
  let writes = 0;
  let attempt = 0;

  responder = (_url, options) => {
    attempt += 1;
    const key = options.headers.get("Idempotency-Key");
    if (!recorded.has(key)) {
      // The server commits before the client loses the response.
      writes += 1;
      recorded.set(key, { id: "txn-1" });
      if (attempt === 1) throw new TypeError("socket hang up after commit");
    }
    return json({ data: recorded.get(key), meta: { mutation: { replayed: attempt > 1 } } });
  };

  await assert.rejects(() => api.createTransaction(JSON.parse(intent.body), intent.key), error => {
    assert.equal(api.isAmbiguousTransactionError(error), true);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.equal(writes, 1, "the first attempt reached the server and committed");

  // The UI keeps the same draft intent after the ambiguous failure.
  intent = api.nextTransactionCreateIntent(intent, body);
  const replayed = await api.createTransaction(JSON.parse(intent.body), intent.key);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, calls[1].url);
  assert.equal(calls[0].options.method, calls[1].options.method);
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), intent.key);
  assert.equal(calls[1].options.headers.get("Idempotency-Key"), intent.key);
  assert.equal(calls[0].options.body, calls[1].options.body, "retry sends the exact same body bytes");
  assert.equal(writes, 1, "the retry replays the committed write instead of creating a second transaction");
  assert.equal(recorded.size, 1);
  assert.equal(replayed.id, "txn-1");
});

test("commit-then-lost-response transfer retry replays exactly one pair with the same key/body", async () => {
  resetCalls();
  const body = JSON.stringify(transferInput);
  let intent = api.nextTransactionCreateIntent(null, body);
  const recorded = new Map();
  let writes = 0;
  let attempt = 0;

  responder = (_url, options) => {
    attempt += 1;
    const key = options.headers.get("Idempotency-Key");
    if (!recorded.has(key)) {
      // The server commits the paired transfer before the response is lost.
      writes += 1;
      recorded.set(key, [
        { id: "txn-out", transfer_id: "transfer-1", wallet_id: transferInput.source_wallet_id },
        { id: "txn-in", transfer_id: "transfer-1", wallet_id: transferInput.destination_wallet_id },
      ]);
      if (attempt === 1) throw new TypeError("socket hang up after commit");
    }
    return json({ data: recorded.get(key), meta: { mutation: { replayed: attempt > 1 } } });
  };

  await assert.rejects(() => api.createTransfer(JSON.parse(intent.body), intent.key), error => {
    assert.equal(api.isAmbiguousTransactionError(error), true);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.equal(writes, 1, "the first attempt committed the pair");

  intent = api.nextTransactionCreateIntent(intent, body);
  const replayed = await api.createTransfer(JSON.parse(intent.body), intent.key);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, calls[1].url);
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), intent.key);
  assert.equal(calls[1].options.headers.get("Idempotency-Key"), intent.key);
  assert.equal(calls[0].options.body, calls[1].options.body, "retry sends the exact same pair payload");
  assert.equal(writes, 1, "the retry never creates a second transfer pair");
  assert.equal(recorded.size, 1);
  assert.equal(replayed.length, 2);
  assert.equal(replayed[0].transfer_id, replayed[1].transfer_id, "exactly one paired transfer exists");
  assert.deepEqual(replayed.map(row => row.wallet_id), [transferInput.source_wallet_id, transferInput.destination_wallet_id]);
});

test("QuickAddSheet keeps one intent per create mode and closes only after success", async () => {
  const source = await readFile(new URL("../src/atomic/organisms/QuickAddSheet.tsx", import.meta.url), "utf8");

  assert.match(source, /nextTransactionCreateIntent\(transactionIntentRef\.current, body\)/);
  assert.match(source, /createTransaction\(input, transactionIntent\.key\)/);
  assert.match(source, /nextTransactionCreateIntent\(transferIntentRef\.current, body\)/);
  assert.match(source, /createTransfer\(input, transferIntent\.key\)/);

  // Success path is the only place that closes the sheet, after the await.
  const transactionCreateIndex = source.indexOf("await createTransaction(input, transactionIntent.key)");
  const transferCreateIndex = source.indexOf("await createTransfer(input, transferIntent.key)");
  assert.ok(transactionCreateIndex >= 0 && transferCreateIndex >= 0);
  assert.ok(source.indexOf("onSaved()", transactionCreateIndex) > transactionCreateIndex);
  assert.ok(source.indexOf("onClose()", transactionCreateIndex) > transactionCreateIndex);
  assert.ok(source.indexOf("onSaved()", transferCreateIndex) > transferCreateIndex);
  assert.ok(source.indexOf("onClose()", transferCreateIndex) > transferCreateIndex);

  // Edit/delete remain online-only and unkeyed.
  assert.match(source, /await updateTransaction\(transaction\.id, input\)/);
  assert.match(source, /await deleteTransaction\(transaction\.id\)/);
  assert.doesNotMatch(source, /updateTransaction\([^)]*Idempotency-Key/);

  // Ambiguous transport keeps the draft/key and explains that the write may
  // already have succeeded, with distinct ordinary and transfer copy.
  assert.match(source, /isAmbiguousTransactionError\(caught\) \? COPY\.ambiguousSave/);
  assert.match(source, /isAmbiguousTransactionError\(caught\) \? COPY\.ambiguousTransfer/);
  assert.match(source, /ambiguousSave: "Không rõ giao dịch đã được lưu hay chưa/);
  assert.match(source, /ambiguousTransfer: "Không rõ chuyển ví đã được lưu hay chưa/);
  assert.doesNotMatch(source, /IntentRef\.current = null/);
});
