// Browser offline-runtime slice: owner-bound foreground drain sender.
//
// The sender composes the durable outbox, the strict capability gate and the
// pure receipt validator. These tests inject an in-memory outbox with the real
// lease CAS shape, a scripted capability client, a mutable session and a fake
// server. No real network, IndexedDB or UI is involved; the real store's lease
// arbitration is covered separately by offline-outbox-browser.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });

test.after(async () => {
  await server.close();
});

const { createOfflineSender, OFFLINE_SENDER_MAX_RETRY_MS } = await server.ssrLoadModule(
  "/src/services/offlineSender.ts",
);

const OWNER_A = "owner-a";
const OWNER_B = "owner-b";
const SESSION_A = { ownerId: OWNER_A, token: "token-a" };
const SESSION_B = { ownerId: OWNER_B, token: "token-b" };

const TX_BODY = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  travel_event_id: null,
  type: "expense",
  amount: 22500,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Cà phê",
  included_in_reports: true,
  // The real store forces this false when freezing the row.
  auto_link_travel: true,
};

const TRANSFER_BODY = {
  source_wallet_id: "wallet-1",
  destination_wallet_id: "wallet-2",
  amount: 50000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Nạp ví",
};

const UPDATE_BODY = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 26000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "Đã sửa",
  included_in_reports: true,
  expected_version: 3,
};

const DELETE_BODY = { expected_version: 3 };
const TARGET_ID = "tx-target-1";

const WAITING = new Set(["pending", "sending", "retryWait", "blockedAuth"]);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${label}`);
}

function header(record, name) {
  return record.headers.get(name);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Minimal durable-store shape with the same lease/CAS rules as offlineOutbox. */
function createFakeOutbox(ownerId = OWNER_A) {
  const rows = [];
  const calls = { claim: 0, settle: 0, block: 0 };
  let sequence = 0;
  let leaseSequence = 0;

  const bySequence = (left, right) => left.sequence - right.sequence;

  function enqueue(intent, now = 0) {
    sequence += 1;
    const body = { ...intent.body };
    if (intent.operation === "transaction.create") body.auto_link_travel = false;
    Object.freeze(body);
    const row = {
      schemaVersion: 1,
      rowId: `row-${sequence}`,
      ownerId,
      origin: "https://api.test",
      operation: intent.operation,
      idempotencyKey: intent.idempotencyKey.toLowerCase(),
      targetId: intent.targetId ?? null,
      body,
      createdAt: now,
      sequence,
      state: "pending",
      attemptCount: 0,
      nextAttemptAt: null,
      leaseId: null,
      leaseExpiresAt: null,
      lastErrorCode: null,
      updatedAt: now,
    };
    rows.push(row);
    return row;
  }

  async function claimNext(now = 0) {
    calls.claim += 1;
    const head = rows.filter((row) => WAITING.has(row.state)).sort(bySequence)[0];
    if (!head || head.state === "blockedAuth") return null;
    if (head.state === "sending" && head.leaseExpiresAt !== null && head.leaseExpiresAt > now) return null;
    if (head.state === "retryWait" && head.nextAttemptAt !== null && head.nextAttemptAt > now) return null;
    leaseSequence += 1;
    head.state = "sending";
    head.attemptCount += 1;
    head.nextAttemptAt = null;
    head.leaseId = `lease-${leaseSequence}`;
    head.leaseExpiresAt = now + 60_000;
    head.updatedAt = now;
    return { row: head, leaseId: head.leaseId, leaseExpiresAt: head.leaseExpiresAt };
  }

  async function settle(input) {
    calls.settle += 1;
    const row = rows.find((candidate) => candidate.rowId === input.rowId);
    if (!row || row.state !== "sending" || row.leaseId !== input.leaseId) {
      const error = new Error("lease is no longer current");
      error.code = "lease_lost";
      throw error;
    }
    row.leaseId = null;
    row.leaseExpiresAt = null;
    if (input.outcome.type === "applied") {
      calls.lastAppliedOutcome = input.outcome;
      row.state = "applied";
      row.nextAttemptAt = null;
      row.lastErrorCode = null;
    } else if (input.outcome.type === "retry") {
      row.state = "retryWait";
      row.nextAttemptAt = input.outcome.at;
      row.lastErrorCode = input.outcome.errorCode;
    } else {
      row.state = input.outcome.type;
      row.nextAttemptAt = null;
      row.lastErrorCode = input.outcome.errorCode;
    }
    return row;
  }

  async function blockForAuth(now = 0) {
    calls.block += 1;
    for (const row of rows) {
      if (row.state !== "pending" && row.state !== "sending" && row.state !== "retryWait") continue;
      row.state = "blockedAuth";
      row.leaseId = null;
      row.leaseExpiresAt = null;
      row.nextAttemptAt = null;
      row.updatedAt = now;
    }
  }

  return {
    calls,
    rows,
    enqueue,
    claimNext,
    settle,
    blockForAuth,
    async resumeAuth() {},
    async list() { return [...rows].sort(bySequence); },
    async close() {},
  };
}

function createCapabilities(handler) {
  const calls = [];
  async function check(operation) {
    calls.push(operation);
    return handler(operation, calls.length);
  }
  return { calls, check };
}

function allowDecision(operation) {
  return {
    allowed: true,
    operation,
    ownerId: OWNER_A,
    capabilities: {
      contractVersion: 1,
      enabled: true,
      operations: ["transaction.create", "transfer.create", "transaction.update", "transaction.delete"],
      receiptMetadata: "/meta/mutation",
      idempotencyKeyRequiredForOffline: true,
      transactionCreateContext: "explicit_travel_v1",
      clientIds: true,
      versionedWrites: true,
    },
  };
}

function createFetch(handler) {
  const calls = [];
  async function fetchImpl(url, options = {}) {
    const record = {
      url: String(url),
      method: options.method,
      body: options.body,
      headers: new Headers(options.headers ?? {}),
      credentials: options.credentials,
    };
    calls.push(record);
    return handler(record, calls.length);
  }
  return { calls, fetchImpl };
}

function transactionReceipt(body, key, replayed = false, overrides = {}) {
  return {
    data: {
      id: "tx-1",
      owner_id: OWNER_A,
      wallet_id: body.wallet_id,
      category_id: body.category_id ?? null,
      jar_id: body.jar_id ?? null,
      travel_event_id: body.travel_event_id ?? null,
      type: body.type,
      amount: body.amount,
      occurred_at: body.occurred_at,
      note: body.note,
      included_in_reports: body.included_in_reports,
      transfer_id: null,
      ...overrides,
    },
    meta: {
      mutation: {
        operation: "transaction.create",
        idempotency_key: key,
        status: "applied",
        replayed,
      },
    },
  };
}

function transferReceipt(body, key, replayed = false) {
  const base = {
    owner_id: OWNER_A,
    amount: body.amount,
    occurred_at: body.occurred_at,
    note: body.note,
    included_in_reports: false,
    transfer_id: "transfer-1",
    category_id: null,
    jar_id: null,
    travel_event_id: null,
  };
  return {
    data: [
      { ...base, id: "tx-out", wallet_id: body.source_wallet_id, type: "expense" },
      { ...base, id: "tx-in", wallet_id: body.destination_wallet_id, type: "income" },
    ],
    meta: {
      mutation: {
        operation: "transfer.create",
        idempotency_key: key,
        status: "applied",
        replayed,
      },
    },
  };
}

function receiptFor(record, replayed = false) {
  if (record.method === "PATCH" || record.method === "DELETE") return mutationReceipt(record, replayed);
  const body = JSON.parse(record.body);
  const key = header(record, "Idempotency-Key");
  if (record.url.endsWith("/transactions/transfer")) return transferReceipt(body, key, replayed);
  return transactionReceipt(body, key, replayed);
}

function mutationReceipt(record, replayed = false) {
  const body = JSON.parse(record.body);
  const key = header(record, "Idempotency-Key");
  const id = decodeURIComponent(new URL(record.url).pathname.split("/").pop());
  if (record.method === "PATCH") {
    return {
      data: {
        id,
        owner_id: OWNER_A,
        wallet_id: body.wallet_id,
        category_id: body.category_id ?? null,
        jar_id: body.jar_id ?? null,
        travel_event_id: null,
        type: body.type,
        amount: body.amount,
        occurred_at: body.occurred_at,
        note: body.note ?? null,
        included_in_reports: body.included_in_reports,
        transfer_id: null,
        version: body.expected_version + 1,
      },
      meta: {
        mutation: {
          operation: "transaction.update",
          idempotency_key: key,
          status: "applied",
          replayed,
          resources: [{ type: "transaction", id, version: body.expected_version + 1 }],
        },
      },
    };
  }
  return {
    data: [{ id }],
    meta: {
      mutation: {
        operation: "transaction.delete",
        idempotency_key: key,
        status: "applied",
        replayed,
        resources: [{ type: "transaction", id, version: body.expected_version }],
      },
    },
  };
}

function setup(options = {}) {
  const store = options.store ?? createFakeOutbox();
  let clock = options.clock ?? 1_000_000;
  let session = options.session ?? SESSION_A;
  const capabilities = options.capabilities ?? createCapabilities(allowDecision);
  const fetcher = options.fetch ?? createFetch(async (record) => json(receiptFor(record)));
  const sender = createOfflineSender({
    ownerId: options.ownerId ?? OWNER_A,
    outbox: store,
    capabilities,
    getSession: () => session,
    fetchImpl: fetcher.fetchImpl,
    now: () => clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });
  return {
    store,
    capabilities,
    fetch: fetcher,
    sender,
    get clock() { return clock; },
    set clock(value) { clock = value; },
    get session() { return session; },
    set session(value) { session = value; },
  };
}

// ---------------------------------------------------------------------------
// Commit then lost response: one ledger write, same key/body on retry
// ---------------------------------------------------------------------------

test("a committed response lost on the wire retries once with the same key and does not duplicate the write", async () => {
  const testbed = setup({ clock: 2_000_000 });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });
  const ledger = new Map();

  const fetcher = createFetch(async (record, attempt) => {
    const key = header(record, "Idempotency-Key");
    const replayed = ledger.has(key);
    ledger.set(key, (ledger.get(key) ?? 0) + 1);
    if (attempt === 1) throw new Error("connection reset after commit");
    return json(receiptFor(record, replayed), replayed ? 200 : 201);
  });
  testbed.sender = createOfflineSender({
    ownerId: OWNER_A,
    outbox: testbed.store,
    capabilities: testbed.capabilities,
    getSession: () => testbed.session,
    fetchImpl: fetcher.fetchImpl,
    now: () => testbed.clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });

  const first = await testbed.sender.drain();
  assert.equal(first.status, "waiting");
  assert.equal(first.sent, 1);
  assert.equal(ledger.size, 1);
  assert.equal(row.state, "retryWait");
  assert.ok(row.nextAttemptAt > testbed.clock, "retry is scheduled in the future");
  assert.ok(row.nextAttemptAt - testbed.clock <= OFFLINE_SENDER_MAX_RETRY_MS, "backoff is bounded");
  assert.equal(testbed.capabilities.calls.length, 1);

  testbed.clock = row.nextAttemptAt;
  const second = await testbed.sender.drain();
  assert.equal(second.status, "drained");
  assert.equal(second.sent, 1);
  assert.equal(second.applied, 1);
  assert.equal(ledger.size, 1, "the server ledger has exactly one mutation");
  assert.equal(ledger.get(row.idempotencyKey), 2, "the same key was replayed");
  assert.equal(row.state, "applied");
  assert.equal(testbed.capabilities.calls.length, 2, "capability is checked fresh before every send");
  assert.equal(fetcher.calls.length, 2);
  assert.equal(fetcher.calls[0].body, fetcher.calls[1].body, "the exact frozen body is replayed");
  assert.equal(fetcher.calls[0].body, JSON.stringify(row.body));
  for (const call of fetcher.calls) {
    assert.equal(header(call, "Idempotency-Key"), row.idempotencyKey);
    assert.equal(header(call, "Authorization"), "Bearer token-a");
  }
  assert.equal(JSON.parse(fetcher.calls[0].body).auto_link_travel, false);
});

// ---------------------------------------------------------------------------
// Capability gate failures: zero POST and a cooldown retry
// ---------------------------------------------------------------------------

test("missing or disabled capability sends nothing and settles a cooldown retry", async () => {
  for (const [label, reason] of [["404", "not_supported"], ["disabled", "disabled"]]) {
    const testbed = setup({ clock: 3_000_000 });
    const caps = createCapabilities((operation) => ({
      allowed: false,
      operation,
      reason,
      status: reason === "not_supported" ? 404 : 200,
      retryAfterMs: 30_000,
    }));
    testbed.sender = createOfflineSender({
      ownerId: OWNER_A,
      outbox: testbed.store,
      capabilities: caps,
      getSession: () => testbed.session,
      fetchImpl: testbed.fetch.fetchImpl,
      now: () => testbed.clock,
      jitter: () => 0,
      apiBaseUrl: "https://api.test",
    });
    const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

    const result = await testbed.sender.drain();
    assert.equal(result.status, "unsupported", label);
    assert.equal(result.capabilityReason, reason, label);
    assert.equal(testbed.fetch.calls.length, 0, `${label}: no POST is attempted`);
    assert.equal(row.state, "retryWait", label);
    assert.ok(row.nextAttemptAt - testbed.clock >= 30_000, `${label}: cooldown at least 30s`);
    assert.equal(row.idempotencyKey.length > 0, true);
  }
});

test("a client-ID create never sends when fresh capabilities omit client_ids", async () => {
  const caps = createCapabilities((operation) => ({
    ...allowDecision(operation),
    capabilities: { ...allowDecision(operation).capabilities, clientIds: false },
  }));
  const testbed = setup({ capabilities: caps, clock: 3_000_000 });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: { ...TX_BODY, id: "11111111-1111-4111-8111-111111111111" } });
  const result = await testbed.sender.drain();
  assert.equal(result.status, "unsupported");
  assert.equal(result.capabilityReason, "client_ids_unsupported");
  assert.equal(testbed.fetch.calls.length, 0);
  assert.equal(row.state, "retryWait");
  assert.equal(row.body.id, "11111111-1111-4111-8111-111111111111");
});

test("a verified client-ID create passes its server version to durable settlement", async () => {
  const clientId = "11111111-1111-4111-8111-111111111111";
  const fetcher = createFetch(async (record) => {
    const body = JSON.parse(record.body);
    return json(transactionReceipt(body, header(record, "Idempotency-Key"), false, { id: clientId, version: 3 }));
  });
  const testbed = setup({ fetch: fetcher });
  testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: { ...TX_BODY, id: clientId } });
  const result = await testbed.sender.drain();
  assert.equal(result.applied, 1);
  assert.equal(testbed.store.calls.lastAppliedOutcome?.resourceVersion, 3);
});

test("a capability failure does not poison the next fresh check and keeps the same key", async () => {
  let allowed = false;
  const caps = createCapabilities((operation) => (allowed ? allowDecision(operation) : {
    allowed: false,
    operation,
    reason: "not_supported",
    retryAfterMs: 30_000,
  }));
  const testbed = setup({ clock: 4_000_000, capabilities: caps });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

  await testbed.sender.drain();
  assert.equal(testbed.fetch.calls.length, 0);
  allowed = true;
  testbed.clock = row.nextAttemptAt;
  const result = await testbed.sender.drain();
  assert.equal(result.applied, 1);
  assert.equal(row.state, "applied");
  assert.equal(testbed.capabilities.calls.length, 2);
  assert.equal(header(testbed.fetch.calls[0], "Idempotency-Key"), row.idempotencyKey);
});

// ---------------------------------------------------------------------------
// Owner switching during an await
// ---------------------------------------------------------------------------

test("an owner switch while the POST is in flight blocks auth instead of applying", async () => {
  const testbed = setup({ clock: 5_000_000 });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });
  const gate = deferred();
  const fetcher = createFetch(() => gate.promise);
  testbed.sender = createOfflineSender({
    ownerId: OWNER_A,
    outbox: testbed.store,
    capabilities: testbed.capabilities,
    getSession: () => testbed.session,
    fetchImpl: fetcher.fetchImpl,
    now: () => testbed.clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });

  const drain = testbed.sender.drain();
  await waitFor(() => fetcher.calls.length === 1, "POST start");
  testbed.session = SESSION_B;
  gate.resolve(json(transactionReceipt(row.body, row.idempotencyKey)));

  const result = await drain;
  assert.equal(result.status, "blockedAuth");
  assert.equal(row.state, "blockedAuth");
  assert.equal(testbed.store.calls.block, 1);
  assert.equal(testbed.store.calls.settle, 0, "no receipt may be applied after the owner changed");
  assert.equal(testbed.capabilities.calls.length, 1);
});

test("an owner switch while the receipt body is still reading blocks auth", async () => {
  const testbed = setup({ clock: 6_000_000 });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });
  const bodyGate = deferred();
  let textStarted = false;
  const fetcher = createFetch(() => ({
    status: 200,
    ok: true,
    async text() {
      textStarted = true;
      return bodyGate.promise;
    },
  }));
  testbed.sender = createOfflineSender({
    ownerId: OWNER_A,
    outbox: testbed.store,
    capabilities: testbed.capabilities,
    getSession: () => testbed.session,
    fetchImpl: fetcher.fetchImpl,
    now: () => testbed.clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });

  const drain = testbed.sender.drain();
  await waitFor(() => textStarted, "body read start");
  testbed.session = SESSION_B;
  bodyGate.resolve(JSON.stringify(transactionReceipt(row.body, row.idempotencyKey)));

  const result = await drain;
  assert.equal(result.status, "blockedAuth");
  assert.equal(row.state, "blockedAuth");
  assert.equal(testbed.store.calls.settle, 0);
  assert.equal(testbed.store.calls.block, 1);
});

test("an owner switch while a 409 problem body is reading holds the row", async () => {
  const testbed = setup({ clock: 6_500_000 });
  const row = testbed.store.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: TARGET_ID, body: UPDATE_BODY });
  const bodyGate = deferred();
  let textStarted = false;
  const fetcher = createFetch(() => ({
    status: 409,
    ok: false,
    async text() {
      textStarted = true;
      return bodyGate.promise;
    },
  }));
  testbed.sender = createOfflineSender({
    ownerId: OWNER_A,
    outbox: testbed.store,
    capabilities: testbed.capabilities,
    getSession: () => testbed.session,
    fetchImpl: fetcher.fetchImpl,
    now: () => testbed.clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });

  const drain = testbed.sender.drain();
  await waitFor(() => textStarted, "409 body read start");
  testbed.session = SESSION_B;
  bodyGate.resolve(JSON.stringify({ code: "VERSION_CONFLICT" }));
  const result = await drain;
  assert.equal(result.status, "blockedAuth");
  assert.equal(row.state, "blockedAuth");
  assert.equal(testbed.store.calls.settle, 0);
});

// ---------------------------------------------------------------------------
// HTTP outcome classification
// ---------------------------------------------------------------------------

test("401 blocks the owner's queue and leaves the key/body for same-owner recovery", async () => {
  const fetcher = createFetch(async () => json({ error: "unauthorized" }, 401));
  const testbed = setup({ clock: 7_000_000, fetch: fetcher });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "blockedAuth");
  assert.equal(row.state, "blockedAuth");
  assert.equal(testbed.store.calls.block, 1);
  assert.equal(testbed.store.calls.settle, 0);
  assert.equal(fetcher.calls.length, 1);
});

test("409 is a terminal conflict and never auto-retries", async () => {
  const fetcher = createFetch(async () => json({ error: "idempotency_key_reused" }, 409));
  const testbed = setup({ clock: 8_000_000, fetch: fetcher });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "drained");
  assert.equal(row.state, "conflict");
  assert.equal(row.lastErrorCode, "HTTP_409");
  assert.equal(fetcher.calls.length, 1);

  testbed.clock += 60 * 60_000;
  const again = await testbed.sender.drain();
  assert.equal(again.sent, 0);
  assert.equal(fetcher.calls.length, 1, "conflict is not resent");
});

test("400, 403, 404 and 422 are terminal rejected outcomes with no auto-retry", async () => {
  for (const status of [400, 403, 404, 422]) {
    const fetcher = createFetch(async () => json({ error: "rejected" }, status));
    const testbed = setup({ clock: 8_500_000, fetch: fetcher });
    const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

    const result = await testbed.sender.drain();
    assert.equal(result.status, "drained", String(status));
    assert.equal(row.state, "rejected", String(status));
    assert.equal(row.lastErrorCode, `HTTP_${status}`, String(status));
    assert.equal(fetcher.calls.length, 1, String(status));

    testbed.clock += 24 * 60 * 60_000;
    const again = await testbed.sender.drain();
    assert.equal(again.sent, 0, `${status}: rejected rows never auto-retry`);
    assert.equal(fetcher.calls.length, 1, String(status));
  }
});

test("503 retries the same key with bounded backoff and no keyless fallback", async () => {
  let fail = true;
  const fetcher = createFetch(async (record) => {
    if (fail) return json({ error: "mutation_unavailable" }, 503);
    return json(receiptFor(record, true));
  });
  const testbed = setup({ clock: 9_000_000, fetch: fetcher });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

  const first = await testbed.sender.drain();
  assert.equal(first.status, "waiting");
  assert.equal(row.state, "retryWait");
  assert.equal(row.lastErrorCode, "HTTP_503");
  assert.ok(row.nextAttemptAt - testbed.clock > 0);
  assert.ok(row.nextAttemptAt - testbed.clock <= OFFLINE_SENDER_MAX_RETRY_MS);

  fail = false;
  testbed.clock = row.nextAttemptAt;
  const second = await testbed.sender.drain();
  assert.equal(second.applied, 1);
  assert.equal(row.state, "applied");
  assert.equal(fetcher.calls.length, 2);
  assert.equal(header(fetcher.calls[1], "Idempotency-Key"), row.idempotencyKey);
  assert.equal(header(fetcher.calls[1], "Idempotency-Key").length > 0, true);
});

test("an invalid receipt is retried with the same key and never marked applied", async () => {
  let valid = false;
  const fetcher = createFetch(async (record) => {
    const receipt = receiptFor(record);
    if (!valid) receipt.meta.mutation.idempotency_key = "wrong-key";
    return json(receipt);
  });
  const testbed = setup({ clock: 10_000_000, fetch: fetcher });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });

  const first = await testbed.sender.drain();
  assert.equal(first.status, "waiting");
  assert.equal(row.state, "retryWait");
  assert.equal(row.lastErrorCode, "ACK_UNVERIFIED");
  assert.notEqual(row.state, "applied");

  valid = true;
  testbed.clock = row.nextAttemptAt;
  const second = await testbed.sender.drain();
  assert.equal(second.applied, 1);
  assert.equal(row.state, "applied");
  assert.equal(fetcher.calls.length, 2);
  assert.equal(header(fetcher.calls[1], "Idempotency-Key"), header(fetcher.calls[0], "Idempotency-Key"));
});

// ---------------------------------------------------------------------------
// Concurrency and per-operation capability freshness
// ---------------------------------------------------------------------------

test("concurrent drains coalesce and a second sender cannot steal the leased row", async () => {
  const testbed = setup({ clock: 11_000_000 });
  const row = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });
  const gate = deferred();
  const fetcher = createFetch(() => gate.promise);
  const makeSender = () => createOfflineSender({
    ownerId: OWNER_A,
    outbox: testbed.store,
    capabilities: testbed.capabilities,
    getSession: () => testbed.session,
    fetchImpl: fetcher.fetchImpl,
    now: () => testbed.clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });
  const firstSender = makeSender();
  const secondSender = makeSender();

  const first = firstSender.drain();
  await waitFor(() => fetcher.calls.length === 1, "first POST");
  const duplicate = firstSender.drain();
  assert.equal(duplicate, first, "the same instance coalesces concurrent drains");
  const otherTab = await secondSender.drain();
  assert.equal(otherTab.status, "waiting", "another sender sees the live lease");
  assert.equal(otherTab.sent, 0);
  assert.equal(fetcher.calls.length, 1);

  gate.resolve(json(transactionReceipt(row.body, row.idempotencyKey)));
  const result = await first;
  assert.equal(result.applied, 1);
  assert.equal(row.state, "applied");
  assert.equal(fetcher.calls.length, 1);
});

test("each claimed operation gets a fresh capability check and its own create route", async () => {
  const testbed = setup({ clock: 12_000_000 });
  const tx = testbed.store.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: TX_BODY });
  const transfer = testbed.store.enqueue({ operation: "transfer.create", idempotencyKey: crypto.randomUUID(), body: TRANSFER_BODY });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "drained");
  assert.equal(result.applied, 2);
  assert.equal(tx.state, "applied");
  assert.equal(transfer.state, "applied");
  assert.deepEqual(testbed.capabilities.calls, ["transaction.create", "transfer.create"]);
  assert.equal(testbed.fetch.calls.length, 2);
  assert.ok(testbed.fetch.calls[0].url.endsWith("/api/v1/transactions"));
  assert.ok(testbed.fetch.calls[1].url.endsWith("/api/v1/transactions/transfer"));
  assert.equal(header(testbed.fetch.calls[0], "Idempotency-Key"), tx.idempotencyKey);
  assert.equal(header(testbed.fetch.calls[1], "Idempotency-Key"), transfer.idempotencyKey);
});

test("storage read failure never reports a drained queue", async () => {
  const store = createFakeOutbox();
  store.list = async () => { throw new Error("IndexedDB unavailable"); };
  const testbed = setup({ store });
  await assert.rejects(testbed.sender.drain(), /IndexedDB unavailable/);
  assert.equal(testbed.fetch.calls.length, 0);
});

test("failed auth hold never reports a persisted blocked state", async () => {
  const store = createFakeOutbox();
  store.blockForAuth = async () => { throw new Error("IndexedDB unavailable"); };
  const testbed = setup({ store });
  testbed.session = null;
  await assert.rejects(testbed.sender.drain(), /IndexedDB unavailable/);
  assert.equal(testbed.fetch.calls.length, 0);
});

// ---------------------------------------------------------------------------
// Mutation-Contract 2: keyed PATCH / DELETE
// ---------------------------------------------------------------------------

test("a versioned update sends one keyed PATCH with Mutation-Contract 2 and the exact frozen body", async () => {
  const testbed = setup({ clock: 13_000_000 });
  const row = testbed.store.enqueue({
    operation: "transaction.update",
    idempotencyKey: crypto.randomUUID(),
    targetId: TARGET_ID,
    body: UPDATE_BODY,
  });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "drained");
  assert.equal(result.applied, 1);
  assert.equal(row.state, "applied");
  assert.deepEqual(testbed.capabilities.calls, ["transaction.update"]);
  assert.equal(testbed.fetch.calls.length, 1);
  const call = testbed.fetch.calls[0];
  assert.equal(call.method, "PATCH");
  assert.ok(call.url.endsWith(`/api/v1/transactions/${TARGET_ID}`));
  assert.equal(header(call, "Mutation-Contract"), "2");
  assert.equal(header(call, "Idempotency-Key"), row.idempotencyKey);
  assert.equal(call.body, JSON.stringify(row.body));
  assert.equal(JSON.parse(call.body).expected_version, 3);
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(call.body), "travel_event_id"), false);
});

test("a versioned delete sends the target id in the path and only expected_version in the body", async () => {
  const testbed = setup({ clock: 14_000_000 });
  const row = testbed.store.enqueue({
    operation: "transaction.delete",
    idempotencyKey: crypto.randomUUID(),
    targetId: TARGET_ID,
    body: DELETE_BODY,
  });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "drained");
  assert.equal(result.applied, 1);
  assert.equal(row.state, "applied");
  const call = testbed.fetch.calls[0];
  assert.equal(call.method, "DELETE");
  assert.ok(call.url.endsWith(`/api/v1/transactions/${TARGET_ID}`));
  assert.equal(header(call, "Mutation-Contract"), "2");
  assert.equal(call.body, JSON.stringify({ expected_version: 3 }));
});

test("a committed PATCH lost on the wire replays the same key, target and body", async () => {
  const testbed = setup({ clock: 15_000_000 });
  const row = testbed.store.enqueue({
    operation: "transaction.update",
    idempotencyKey: crypto.randomUUID(),
    targetId: TARGET_ID,
    body: UPDATE_BODY,
  });
  let first = true;
  const fetcher = createFetch(async (record) => {
    if (first) {
      first = false;
      throw new Error("connection reset after commit");
    }
    return json(mutationReceipt(record, true));
  });
  testbed.sender = createOfflineSender({
    ownerId: OWNER_A,
    outbox: testbed.store,
    capabilities: testbed.capabilities,
    getSession: () => testbed.session,
    fetchImpl: fetcher.fetchImpl,
    now: () => testbed.clock,
    jitter: () => 0,
    apiBaseUrl: "https://api.test",
  });

  const wait = await testbed.sender.drain();
  assert.equal(wait.status, "waiting");
  assert.equal(row.state, "retryWait");
  assert.equal(row.lastErrorCode, "NETWORK_UNAVAILABLE");

  testbed.clock = row.nextAttemptAt;
  const second = await testbed.sender.drain();
  assert.equal(second.applied, 1);
  assert.equal(row.state, "applied");
  assert.equal(fetcher.calls.length, 2);
  assert.equal(fetcher.calls[0].method, "PATCH");
  assert.equal(fetcher.calls[1].method, "PATCH");
  assert.equal(fetcher.calls[0].url, fetcher.calls[1].url);
  assert.equal(fetcher.calls[0].body, fetcher.calls[1].body);
  assert.equal(header(fetcher.calls[0], "Idempotency-Key"), header(fetcher.calls[1], "Idempotency-Key"));
});

test("VERSION_CONFLICT is a terminal conflict that keeps its code and stops auto-send", async () => {
  const fetcher = createFetch(async () => json({ code: "VERSION_CONFLICT", detail: "stale" }, 409));
  const testbed = setup({ clock: 16_000_000, fetch: fetcher });
  const row = testbed.store.enqueue({
    operation: "transaction.update",
    idempotencyKey: crypto.randomUUID(),
    targetId: TARGET_ID,
    body: UPDATE_BODY,
  });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "drained");
  assert.equal(row.state, "conflict");
  assert.equal(row.lastErrorCode, "VERSION_CONFLICT");
  assert.equal(fetcher.calls.length, 1);

  testbed.clock += 60 * 60_000;
  const again = await testbed.sender.drain();
  assert.equal(again.sent, 0);
  assert.equal(fetcher.calls.length, 1, "a conflict is never silently overwritten");
});

test("an update receipt naming the wrong next version is retried, never applied", async () => {
  let valid = false;
  const fetcher = createFetch(async (record) => {
    const receipt = mutationReceipt(record);
    if (!valid) {
      receipt.data.version = 99;
      receipt.meta.mutation.resources[0].version = 99;
    }
    return json(receipt);
  });
  const testbed = setup({ clock: 17_000_000, fetch: fetcher });
  const row = testbed.store.enqueue({
    operation: "transaction.update",
    idempotencyKey: crypto.randomUUID(),
    targetId: TARGET_ID,
    body: UPDATE_BODY,
  });

  const first = await testbed.sender.drain();
  assert.equal(first.status, "waiting");
  assert.equal(row.state, "retryWait");
  assert.equal(row.lastErrorCode, "ACK_UNVERIFIED");

  valid = true;
  testbed.clock = row.nextAttemptAt;
  const second = await testbed.sender.drain();
  assert.equal(second.applied, 1);
  assert.equal(row.state, "applied");
  assert.equal(fetcher.calls.length, 2);
});

test("a missing target id is rejected without an HTTP write", async () => {
  const testbed = setup({ clock: 18_000_000 });
  const row = testbed.store.enqueue({
    operation: "transaction.delete",
    idempotencyKey: crypto.randomUUID(),
    body: DELETE_BODY,
  });

  const result = await testbed.sender.drain();
  assert.equal(result.status, "drained");
  assert.equal(result.sent, 0);
  assert.equal(result.applied, 0);
  assert.equal(row.state, "rejected");
  assert.equal(row.lastErrorCode, "INVALID_TARGET");
  assert.equal(testbed.fetch.calls.length, 0);
});
