// Browser offline-runtime slice: strict owner-bound capability gate + wake
// skeleton. This file deliberately contains no queue or financial write:
// the gate only decides whether a caller may attempt an operation, and the
// wake controller only calls the injected drain callback.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
const previousFetch = globalThis.fetch;

test.after(async () => {
  globalThis.fetch = previousFetch;
  await server.close();
});

const {
  MIN_CAPABILITY_COOLDOWN_MS,
  createSyncCapabilitiesClient,
  createSyncWakeController,
  evaluateSyncCapabilityOperation,
  parseSyncCapabilities,
} = await server.ssrLoadModule("/src/services/syncCapabilities.ts");

const SESSION_A = { ownerId: "owner-a", token: "token-a" };
const SESSION_B = { ownerId: "owner-b", token: "token-b" };

const capabilitiesBody = (overrides = {}) => ({
  data: {
    contract_version: 1,
    enabled: true,
    operations: ["transaction.create", "transfer.create"],
    receipt_metadata: "/meta/mutation",
    idempotency_key_required_for_offline: true,
    legacy_unkeyed_online: true,
    transaction_create_context: "explicit_travel_v1",
    client_ids: true,
    versioned_writes: true,
    features: [],
    ...overrides,
  },
  meta: null,
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function installFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options, calls.length);
  };
  return { calls, fetchImpl };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function header(options, name) {
  const headers = options.headers;
  if (headers instanceof Headers) return headers.get(name);
  return headers?.[name] ?? null;
}

// ---------------------------------------------------------------------------
// Strict parser
// ---------------------------------------------------------------------------

test("strict parser accepts only the exact v1 enabled contract shape", () => {
  const parsed = parseSyncCapabilities(capabilitiesBody());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.capabilities.contractVersion, 1);
  assert.deepEqual(parsed.capabilities.operations, ["transaction.create", "transfer.create"]);
});

test("strict parser rejects missing wrapper, wrong types and missing fields", () => {
  const malformed = [
    undefined,
    null,
    "not-json-object",
    capabilitiesBody().data,
    { data: null, meta: null },
    capabilitiesBody({ enabled: "true" }),
    capabilitiesBody({ contract_version: "1" }),
    capabilitiesBody({ operations: "transaction.create" }),
    capabilitiesBody({ operations: ["transaction.create", 1] }),
    capabilitiesBody({ receipt_metadata: 1 }),
    capabilitiesBody({ idempotency_key_required_for_offline: "true" }),
    capabilitiesBody({ transaction_create_context: 1 }),
  ];
  for (const body of malformed) {
    const parsed = parseSyncCapabilities(body);
    assert.equal(parsed.ok, false, `expected malformed for ${JSON.stringify(body)}`);
    assert.equal(parsed.reason, "malformed");
  }
});

test("strict parser distinguishes disabled, unknown version and unsupported contract", () => {
  assert.equal(parseSyncCapabilities(capabilitiesBody({ enabled: false })).reason, "disabled");
  assert.equal(parseSyncCapabilities(capabilitiesBody({ contract_version: 2 })).reason, "unsupported_version");
  assert.equal(parseSyncCapabilities(capabilitiesBody({ contract_version: 0 })).reason, "unsupported_version");
  assert.equal(parseSyncCapabilities(capabilitiesBody({ receipt_metadata: "/meta/other" })).reason, "unsupported_contract");
  assert.equal(
    parseSyncCapabilities(capabilitiesBody({ idempotency_key_required_for_offline: false })).reason,
    "unsupported_contract",
  );
});

// ---------------------------------------------------------------------------
// Operation rules: transaction needs explicit travel context; transfer is
// independent and must not infer authority from the transaction field.
// ---------------------------------------------------------------------------

test("transaction.create additionally requires explicit_travel_v1", () => {
  const parsed = parseSyncCapabilities(capabilitiesBody());
  assert.equal(parsed.ok, true);
  assert.deepEqual(evaluateSyncCapabilityOperation(parsed.capabilities, "transaction.create"), { allowed: true });

  const missing = parseSyncCapabilities(capabilitiesBody({ transaction_create_context: undefined }));
  assert.equal(missing.ok, true);
  assert.deepEqual(evaluateSyncCapabilityOperation(missing.capabilities, "transaction.create"), {
    allowed: false,
    reason: "transaction_context_unsupported",
  });

  const legacy = parseSyncCapabilities(capabilitiesBody({ transaction_create_context: "auto_travel_v0" }));
  assert.deepEqual(evaluateSyncCapabilityOperation(legacy.capabilities, "transaction.create"), {
    allowed: false,
    reason: "transaction_context_unsupported",
  });
});

test("transfer.create stays independent of the transaction travel context", () => {
  const parsed = parseSyncCapabilities(capabilitiesBody({ transaction_create_context: undefined }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(evaluateSyncCapabilityOperation(parsed.capabilities, "transfer.create"), { allowed: true });
});

test("unknown or unadvertised operations fail closed", () => {
  const parsed = parseSyncCapabilities(capabilitiesBody({ operations: ["transfer.create"] }));
  assert.deepEqual(evaluateSyncCapabilityOperation(parsed.capabilities, "transaction.create"), {
    allowed: false,
    reason: "operation_not_advertised",
  });
  assert.deepEqual(evaluateSyncCapabilityOperation(parsed.capabilities, "adjustment.create"), {
    allowed: false,
    reason: "operation_not_advertised",
  });
});

test("versioned mutations need the advertised operation, client_ids and versioned_writes", () => {
  const operations = ["transaction.create", "transfer.create", "transaction.update", "transaction.delete"];
  const parsed = parseSyncCapabilities(capabilitiesBody({ operations }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.capabilities.clientIds, true);
  assert.equal(parsed.capabilities.versionedWrites, true);
  assert.deepEqual(evaluateSyncCapabilityOperation(parsed.capabilities, "transaction.update"), { allowed: true });
  assert.deepEqual(evaluateSyncCapabilityOperation(parsed.capabilities, "transaction.delete"), { allowed: true });

  const unadvertised = parseSyncCapabilities(capabilitiesBody({ operations: ["transaction.create"] }));
  assert.deepEqual(evaluateSyncCapabilityOperation(unadvertised.capabilities, "transaction.update"), {
    allowed: false,
    reason: "operation_not_advertised",
  });

  const unsupported = [
    capabilitiesBody({ operations, client_ids: false }),
    capabilitiesBody({ operations, versioned_writes: false }),
    capabilitiesBody({ operations, client_ids: undefined }),
    capabilitiesBody({ operations, versioned_writes: undefined }),
  ];
  for (const body of unsupported) {
    const result = parseSyncCapabilities(body);
    assert.equal(result.ok, true);
    assert.deepEqual(evaluateSyncCapabilityOperation(result.capabilities, "transaction.delete"), {
      allowed: false,
      reason: "versioned_writes_unsupported",
    });
  }
});

test("a retyped versioned-write flag is malformed, not silently supported", () => {
  assert.equal(parseSyncCapabilities(capabilitiesBody({ client_ids: "true" })).reason, "malformed");
  assert.equal(parseSyncCapabilities(capabilitiesBody({ versioned_writes: 1 })).reason, "malformed");
});

// ---------------------------------------------------------------------------
// Client request contract: current Bearer, no-store fetch, fresh call per check
// ---------------------------------------------------------------------------

test("client sends the current owner Bearer with a no-store request", async () => {
  const { calls, fetchImpl } = installFetch(() => json(capabilitiesBody()));
  const client = createSyncCapabilitiesClient({
    getSession: () => SESSION_A,
    fetchImpl,
  });

  const decision = await client.check("transaction.create");

  assert.equal(decision.allowed, true);
  assert.equal(decision.ownerId, SESSION_A.ownerId);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/sync/capabilities");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(header(calls[0].options, "Authorization"), "Bearer token-a");
  assert.equal(header(calls[0].options, "Cache-Control"), "no-store");
});

test("every check fetches again; a previous enabled answer never authorizes a later drain", async () => {
  let response = capabilitiesBody();
  const { calls, fetchImpl } = installFetch(() => json(response));
  const client = createSyncCapabilitiesClient({ getSession: () => SESSION_A, fetchImpl });

  assert.equal((await client.check("transaction.create")).allowed, true);
  response = capabilitiesBody({ enabled: false });
  const disabled = await client.check("transaction.create");

  assert.equal(disabled.allowed, false);
  assert.equal(disabled.reason, "disabled");
  assert.equal(calls.length, 2, "the second drain must perform a fresh check");

  const suppressed = await client.check("transaction.create");
  assert.equal(suppressed.allowed, false);
  assert.equal(suppressed.reason, "cooldown");
  assert.equal(calls.length, 2, "a disabled answer also enters the failed-check cooldown");
});

test("404, HTTP error, network error and malformed JSON all fail closed", async () => {
  const cases = [
    ["404", () => new Response("not found", { status: 404 }), "not_supported"],
    ["500", () => json({ error: "boom" }, 500), "http_error"],
    ["network", () => { throw new TypeError("offline"); }, "network_error"],
    ["bad-json", () => new Response("{", { status: 200, headers: { "content-type": "application/json" } }), "malformed"],
  ];
  for (const [label, handler, expected] of cases) {
    const { fetchImpl } = installFetch(handler);
    const client = createSyncCapabilitiesClient({ getSession: () => SESSION_A, fetchImpl });
    const decision = await client.check("transaction.create");
    assert.equal(decision.allowed, false, label);
    assert.equal(decision.reason, expected, label);
    assert.equal(decision.retryAfterMs, MIN_CAPABILITY_COOLDOWN_MS, label);
  }
});

test("transfer and transaction checks are independent for advertised operations", async () => {
  const { calls, fetchImpl } = installFetch(() => json(capabilitiesBody({ transaction_create_context: undefined })));
  const client = createSyncCapabilitiesClient({ getSession: () => SESSION_A, fetchImpl });

  const transaction = await client.check("transaction.create");
  assert.equal(transaction.allowed, false);
  assert.equal(transaction.reason, "transaction_context_unsupported");

  const transfer = await client.check("transfer.create");
  assert.equal(transfer.allowed, true);
  assert.equal(calls.length, 2, "transaction-specific failure must not suppress the independent transfer check");
});

// ---------------------------------------------------------------------------
// Cooldown: suppress repeated failed checks for at least 30s, never authorize
// ---------------------------------------------------------------------------

test("failed checks cool down for at least 30 seconds without granting permission", async () => {
  let now = 1_000_000;
  let response = () => new Response("not found", { status: 404 });
  const { calls, fetchImpl } = installFetch(() => response());
  const client = createSyncCapabilitiesClient({
    getSession: () => SESSION_A,
    fetchImpl,
    now: () => now,
  });

  const first = await client.check("transaction.create");
  assert.equal(first.allowed, false);
  assert.equal(first.reason, "not_supported");
  assert.equal(first.retryAfterMs, MIN_CAPABILITY_COOLDOWN_MS);

  const immediate = await client.check("transaction.create");
  assert.equal(immediate.allowed, false);
  assert.equal(immediate.reason, "cooldown");
  assert.equal(immediate.retryAfterMs, MIN_CAPABILITY_COOLDOWN_MS);
  assert.equal(calls.length, 1, "cooldown must not hit the endpoint");

  now += MIN_CAPABILITY_COOLDOWN_MS - 1;
  const justBefore = await client.check("transaction.create");
  assert.equal(justBefore.reason, "cooldown");
  assert.equal(calls.length, 1);

  now += 1;
  response = () => json(capabilitiesBody());
  const after = await client.check("transaction.create");
  assert.equal(after.allowed, true);
  assert.equal(calls.length, 2, "the check resumes once the cooldown expires");

  const nextDrain = await client.check("transaction.create");
  assert.equal(nextDrain.allowed, true);
  assert.equal(calls.length, 3, "a successful check is not cached for a later drain");
});

test("cooldown is scoped to the owner and operation", async () => {
  let session = SESSION_A;
  let now = 0;
  let responder = () => new Response("not found", { status: 404 });
  const { calls, fetchImpl } = installFetch(() => responder());
  const client = createSyncCapabilitiesClient({ getSession: () => session, fetchImpl, now: () => now });

  const transaction = await client.check("transaction.create");
  assert.equal(transaction.reason, "not_supported");

  responder = () => json(capabilitiesBody());
  const transfer = await client.check("transfer.create");
  assert.equal(transfer.allowed, true);
  assert.equal(calls.length, 2, "another operation has its own cooldown key");

  session = SESSION_B;
  responder = () => new Response("not found", { status: 404 });
  const otherOwner = await client.check("transaction.create");
  assert.equal(otherOwner.allowed, false);
  assert.equal(otherOwner.reason, "not_supported");
  assert.equal(calls.length, 3, "another owner must not inherit the cooldown");
});

// ---------------------------------------------------------------------------
// Owner binding / auth changes
// ---------------------------------------------------------------------------

test("owner switch while the capability request is in flight fails closed", async () => {
  let session = SESSION_A;
  const pending = deferred();
  const { calls, fetchImpl } = installFetch(() => pending.promise);
  const client = createSyncCapabilitiesClient({ getSession: () => session, fetchImpl });

  const check = client.check("transaction.create");
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(header(calls[0].options, "Authorization"), "Bearer token-a");

  session = SESSION_B;
  pending.resolve(json(capabilitiesBody()));
  const decision = await check;

  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, "session_changed");
});

test("owner switch while the capability response body is in flight fails closed", async () => {
  let session = SESSION_A;
  const pendingBody = deferred();
  const { fetchImpl } = installFetch(() => ({
    ok: true,
    status: 200,
    text: () => pendingBody.promise,
  }));
  const client = createSyncCapabilitiesClient({ getSession: () => session, fetchImpl });

  const check = client.check("transaction.create");
  await flush();
  session = SESSION_B;
  pendingBody.resolve(JSON.stringify(capabilitiesBody()));

  const decision = await check;
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, "session_changed");
});

test("token rotation for the same owner also fails closed instead of using a stale answer", async () => {
  let session = SESSION_A;
  const pending = deferred();
  let firstRequest = true;
  const { calls, fetchImpl } = installFetch(() => {
    if (firstRequest) {
      firstRequest = false;
      return pending.promise;
    }
    return json(capabilitiesBody());
  });
  const client = createSyncCapabilitiesClient({ getSession: () => session, fetchImpl });

  const check = client.check("transfer.create");
  await flush();
  session = { ownerId: SESSION_A.ownerId, token: "token-a-rotated" };
  pending.resolve(json(capabilitiesBody()));

  const decision = await check;
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, "session_changed");

  const suppressed = await client.check("transfer.create");
  assert.equal(suppressed.reason, "cooldown");
  assert.equal(calls.length, 1, "the stale in-flight answer must not be retried");

  client.reset();
  const fresh = await client.check("transfer.create");
  assert.equal(fresh.allowed, true);
  assert.equal(header(calls[1].options, "Authorization"), "Bearer token-a-rotated");
});

test("missing auth fails closed without fetching", async () => {
  const { calls, fetchImpl } = installFetch(() => json(capabilitiesBody()));
  const client = createSyncCapabilitiesClient({ getSession: () => null, fetchImpl });

  const decision = await client.check("transaction.create");
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, "auth_unavailable");
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Wake controller skeleton
// ---------------------------------------------------------------------------

function fakeEventSource(extra = {}) {
  const listeners = new Map();
  return {
    ...extra,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type, event = {}) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function installWakeFixture(initialSession = SESSION_A) {
  const session = { current: initialSession };
  const windowSource = fakeEventSource();
  const documentSource = fakeEventSource({ visibilityState: "visible", hidden: false });
  const drains = [];
  const controller = createSyncWakeController({
    ownerId: SESSION_A.ownerId,
    getSession: () => session.current,
    drain: () => { drains.push("drain"); },
    window: windowSource,
    document: documentSource,
  });
  return { session, windowSource, documentSource, drains, controller };
}

test("wake controller starts online and visible visibilitychange triggers", () => {
  const { windowSource, documentSource, drains, controller } = installWakeFixture();
  controller.start();

  windowSource.dispatch("online");
  assert.equal(drains.length, 1);

  documentSource.visibilityState = "hidden";
  documentSource.hidden = true;
  documentSource.dispatch("visibilitychange");
  assert.equal(drains.length, 1, "hidden visibility must not wake a drain");

  documentSource.visibilityState = "visible";
  documentSource.hidden = false;
  documentSource.dispatch("visibilitychange");
  assert.equal(drains.length, 2);
});

test("manual retry wakes even while the page is hidden", () => {
  const { documentSource, drains, controller } = installWakeFixture();
  controller.start();
  documentSource.visibilityState = "hidden";
  documentSource.hidden = true;

  controller.retryNow();
  assert.equal(drains.length, 1);
});

test("same-owner login triggers; another owner stops and removes listeners", () => {
  const { windowSource, documentSource, drains, controller } = installWakeFixture();
  controller.start();
  assert.equal(windowSource.count("online"), 1);
  assert.equal(documentSource.count("visibilitychange"), 1);

  controller.handleLogin(SESSION_A.ownerId);
  assert.equal(drains.length, 1);

  controller.handleLogin(SESSION_B.ownerId);
  assert.equal(drains.length, 1, "another owner must not wake this owner's drain");
  assert.equal(windowSource.count("online"), 0, "owner switch removes listeners");
  assert.equal(documentSource.count("visibilitychange"), 0);

  windowSource.dispatch("online");
  assert.equal(drains.length, 1);
});

test("an owner switch discovered by a trigger stops the controller", () => {
  const { session, windowSource, drains, controller } = installWakeFixture();
  controller.start();

  session.current = SESSION_B;
  windowSource.dispatch("online");
  assert.equal(drains.length, 0);
  assert.equal(windowSource.count("online"), 0);

  controller.retryNow();
  assert.equal(drains.length, 0);
});

test("logout discovered by a trigger stops the controller", () => {
  const { session, windowSource, drains, controller } = installWakeFixture();
  controller.start();
  session.current = null;

  windowSource.dispatch("online");
  assert.equal(drains.length, 0);
  assert.equal(windowSource.count("online"), 0);
});

test("stop is idempotent and removes every trigger", () => {
  const { windowSource, documentSource, drains, controller } = installWakeFixture();
  controller.start();
  controller.stop();
  controller.stop();

  windowSource.dispatch("online");
  documentSource.dispatch("visibilitychange");
  controller.retryNow();
  controller.handleLogin(SESSION_A.ownerId);

  assert.equal(drains.length, 0);
  assert.equal(windowSource.count("online"), 0);
  assert.equal(documentSource.count("visibilitychange"), 0);
});
