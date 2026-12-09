// Real Chromium E2E for the owner-bound Quick Add offline coordinator.
//
// A disposable headless Chrome profile is the only storage: the runtime opens
// the real IndexedDB outbox, the real strict capability client and the real
// keyed sender. Only `fetch` and the session are injected, so the HTTP contract
// is scripted while buffering, durability, leases and receipts stay real.
// CDP wiring follows app/scripts/offline-outbox-browser.test.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const DB_NAME = "mypocket.offline.outbox";

const harness = {
  name: "quick-add-offline-runtime-harness",
  configureServer(server) {
    server.middlewares.use("/__quick_add_offline_runtime_harness", (_request, response) => {
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><html><head><meta charset='utf-8'><title>quick add offline</title></head><body></body></html>");
    });
  },
};

const server = await createServer({
  root: appRoot,
  configFile: path.join(appRoot, "vite.config.ts"),
  plugins: [harness],
  server: { host: "127.0.0.1", port: 0 },
});

const suite = String.raw`async () => {
  const results = [];
  const check = (name, pass, detail) => results.push({ name, pass: pass === true, detail: detail === undefined ? null : detail });
  const codes = async (fn) => {
    try { await fn(); return "none"; }
    catch (error) { return error && error.code ? error.code : "uncoded:" + String(error && error.message || error); }
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if (predicate()) return;
      await flush();
    }
    throw new Error("timed out waiting for " + label);
  };
  const dropDatabase = () => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("mypocket.offline.outbox");
    request.onsuccess = () => resolve(true);
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve("blocked");
  });

  let mod;
  let outboxMod;
  try {
    mod = await import("/src/services/quickAddOfflineRuntime.ts");
    outboxMod = await import("/src/services/offlineOutbox.ts");
  } catch (error) {
    return { fatal: "import failed: " + String(error && error.stack || error) };
  }
  check("exposes openQuickAddOfflineRuntime", typeof mod.openQuickAddOfflineRuntime === "function");
  if (typeof mod.openQuickAddOfflineRuntime !== "function") return { fatal: "missing export", results };

  try { await dropDatabase(); } catch (error) { return { fatal: "cleanup failed: " + String(error) }; }

  const OWNER_A = "owner-a";
  const OWNER_B = "owner-b";
  const OWNER_C = "owner-c";
  const SESSION_A = { ownerId: OWNER_A, token: "token-a" };
  const SESSION_B = { ownerId: OWNER_B, token: "token-b" };
  const SESSION_C = { ownerId: OWNER_C, token: "token-c" };

  const makeTx = (overrides) => Object.assign({
    wallet_id: "wallet-a",
    category_id: "category-a",
    jar_id: null,
    travel_event_id: null,
    type: "expense",
    amount: 12000,
    occurred_at: "2026-12-08T03:00:00Z",
    note: "Quick Add offline",
    included_in_reports: true,
    auto_link_travel: true,
  }, overrides || {});
  const makeTransfer = (overrides) => Object.assign({
    source_wallet_id: "wallet-a",
    destination_wallet_id: "wallet-b",
    amount: 50000,
    occurred_at: "2026-12-08T03:05:00Z",
    note: "Top up",
  }, overrides || {});

  const json = (body, status) => new Response(JSON.stringify(body), {
    status: status === undefined ? 200 : status,
    headers: { "content-type": "application/json" },
  });

  const capabilityCalls = [];
  const creates = [];
  const mutations = new Map();
  const posts = new Map();
  let capabilityMode = "allow";
  let loseKey = null;
  let hold = null;

  const transactionReceipt = (ownerId, body, key, replayed) => ({
    data: {
      // Stage 2 clients advertise the row ID they froze; the server echoes it.
      // Historical no-id creates keep the server-generated row shape.
      id: typeof body.id === "string" ? body.id : "tx-" + key,
      owner_id: ownerId,
      wallet_id: body.wallet_id,
      category_id: body.category_id === undefined ? null : body.category_id,
      jar_id: body.jar_id === undefined ? null : body.jar_id,
      travel_event_id: body.travel_event_id === undefined ? null : body.travel_event_id,
      type: body.type,
      amount: body.amount,
      occurred_at: body.occurred_at,
      note: body.note === undefined ? null : body.note,
      included_in_reports: body.included_in_reports,
      transfer_id: null,
      version: 1,
    },
    meta: { mutation: { operation: "transaction.create", idempotency_key: key, status: "applied", replayed: replayed, resources: [{ type: "transaction", id: typeof body.id === "string" ? body.id : "tx-" + key, version: 1 }] } },
  });

  const transferReceipt = (ownerId, body, key, replayed) => {
    const base = {
      owner_id: ownerId,
      amount: body.amount,
      occurred_at: body.occurred_at,
      note: body.note === undefined ? null : body.note,
      included_in_reports: false,
      transfer_id: "transfer-" + key,
      category_id: null,
      jar_id: null,
      travel_event_id: null,
    };
    return {
      data: [
        Object.assign({}, base, { id: "tx-out-" + key, wallet_id: body.source_wallet_id, type: "expense" }),
        Object.assign({}, base, { id: "tx-in-" + key, wallet_id: body.destination_wallet_id, type: "income" }),
      ],
      meta: { mutation: { operation: "transfer.create", idempotency_key: key, status: "applied", replayed: replayed } },
    };
  };

  const fetchImpl = async (url, init) => {
    const options = init || {};
    const target = String(url);
    const headers = new Headers(options.headers || {});
    if (target.endsWith("/api/v1/sync/capabilities")) {
      capabilityCalls.push({ target: target, cache: headers.get("Cache-Control"), auth: headers.get("Authorization") });
      if (capabilityMode === "not_supported") return json({ error: "not_found" }, 404);
      return json({ data: {
        contract_version: 1,
        enabled: true,
        operations: ["transaction.create", "transfer.create", "transaction.update", "transaction.delete"],
        receipt_metadata: "/meta/mutation",
        idempotency_key_required_for_offline: true,
        transaction_create_context: "explicit_travel_v1",
        client_ids: true,
        versioned_writes: true,
      } });
    }
    const record = { target: target, method: options.method, body: options.body, key: headers.get("Idempotency-Key"), auth: headers.get("Authorization") };
    creates.push(record);
    const body = JSON.parse(options.body);
    const key = record.key;
    if (record.method === "PATCH" || record.method === "DELETE") {
      const targetId = decodeURIComponent(new URL(target).pathname.split("/").pop());
      const replayedMutation = (mutations.get(key) || 0) > 0;
      if (!replayedMutation) mutations.set(key, 1);
      if (hold && hold.key === key) {
        hold.started = true;
        await hold.gate;
      }
      if (loseKey === key) {
        loseKey = null;
        throw new Error("connection reset after commit");
      }
      const receipt = record.method === "PATCH"
        ? {
            data: {
              id: targetId, owner_id: OWNER_A, wallet_id: body.wallet_id,
              category_id: body.category_id === undefined ? null : body.category_id,
              jar_id: body.jar_id === undefined ? null : body.jar_id,
              travel_event_id: null, type: body.type, amount: body.amount,
              occurred_at: body.occurred_at, note: body.note === undefined ? null : body.note,
              included_in_reports: body.included_in_reports, transfer_id: null,
              version: body.expected_version + 1,
            },
            meta: { mutation: { operation: "transaction.update", idempotency_key: key, status: "applied", replayed: replayedMutation, resources: [{ type: "transaction", id: targetId, version: body.expected_version + 1 }] } },
          }
        : {
            data: [{ id: targetId }],
            meta: { mutation: { operation: "transaction.delete", idempotency_key: key, status: "applied", replayed: replayedMutation, resources: [{ type: "transaction", id: targetId, version: body.expected_version }] } },
          };
      return json(receipt, 200);
    }
    posts.set(key, (posts.get(key) || 0) + 1);
    const replayed = (mutations.get(key) || 0) > 0;
    if (!replayed) mutations.set(key, 1);
    const receipt = target.endsWith("/transactions/transfer")
      ? transferReceipt(OWNER_A, body, key, replayed)
      : transactionReceipt(OWNER_A, body, key, replayed);
    if (hold && hold.key === key) {
      hold.started = true;
      await hold.gate;
    }
    if (loseKey === key) {
      loseKey = null;
      throw new Error("connection reset after commit");
    }
    return json(receipt, replayed ? 200 : 201);
  };

  const holdNext = (key) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    hold = { key: key, started: false, gate: gate, release: release };
    return hold;
  };
  const releaseHold = (entry) => {
    entry.release();
    if (hold === entry) hold = null;
  };

  let session = SESSION_A;
  let clock = 2_000_000;
  const runtimeOptions = (overrides) => Object.assign({
    ownerId: OWNER_A,
    origin: "https://API.example.com/v1",
    apiBaseUrl: "https://api.example.com",
    getSession: () => session,
    fetchImpl: fetchImpl,
    now: () => clock,
    jitter: () => 0,
    leaseDurationMs: 60000,
  }, overrides || {});

  const runtimeA = await mod.openQuickAddOfflineRuntime(runtimeOptions());
  check("binds owner and normalized origin", runtimeA.ownerId === OWNER_A && runtimeA.origin === "https://api.example.com", [runtimeA.ownerId, runtimeA.origin]);

  // The caller-supplied body is snapshotted before the storage await.
  const keyA = crypto.randomUUID();
  const mutableBody = makeTx({ amount: 12000 });
  const enqueueA = runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyA, body: mutableBody });
  mutableBody.amount = 999999;
  mutableBody.wallet_id = "wallet-mutated";
  const receiptA = await enqueueA;
  check("a new intent is queued, not saved", receiptA.queued === true && receiptA.serverApplied === false && receiptA.state === "pending", receiptA);
  check("the queued key is the provided UUID", receiptA.idempotencyKey === keyA.toLowerCase(), receiptA.idempotencyKey);

  const keyB = crypto.randomUUID();
  const receiptB = await runtimeA.enqueueCreate({ operation: "transfer.create", idempotencyKey: keyB, body: makeTransfer() });
  const before = await runtimeA.listStatuses();
  check("status lists both waiting intents", before.length === 2 && before.every((row) => row.state === "pending"), before);
  check("status never exposes the frozen body", before.every((row) => !Object.prototype.hasOwnProperty.call(row, "body")));

  const reusableTx = await runtimeA.findReusableIntent({ operation: "transaction.create", body: makeTx({ amount: 12000 }) });
  check("a pending intent is reusable by operation and body", reusableTx !== null && reusableTx.rowId === receiptA.rowId && reusableTx.idempotencyKey === keyA.toLowerCase() && reusableTx.state === "pending", reusableTx);
  const reusableTransfer = await runtimeA.findReusableIntent({ operation: "transfer.create", body: makeTransfer() });
  check("a pending transfer is reusable by its own operation", reusableTransfer !== null && reusableTransfer.rowId === receiptB.rowId && reusableTransfer.idempotencyKey === keyB.toLowerCase(), reusableTransfer);
  const reorderedBody = {
    auto_link_travel: false,
    included_in_reports: true,
    note: "Quick Add offline",
    occurred_at: "2026-12-08T10:00:00+07:00",
    amount: 12000,
    type: "expense",
    travel_event_id: null,
    jar_id: null,
    category_id: "category-a",
    wallet_id: "wallet-a",
  };
  const canonicalMatch = await runtimeA.findReusableIntent({ operation: "transaction.create", body: reorderedBody });
  check("canonical key order and equivalent instant still match", canonicalMatch !== null && canonicalMatch.rowId === receiptA.rowId, canonicalMatch);
  check("a different operation does not match", (await runtimeA.findReusableIntent({ operation: "transfer.create", body: makeTx({ amount: 12000 }) })) === null);
  check("a different body does not match", (await runtimeA.findReusableIntent({ operation: "transaction.create", body: makeTx({ amount: 12001 }) })) === null);

  const drained = await runtimeA.drain();
  check("drain reports verified applications", drained.status === "drained" && drained.sent === 2 && drained.applied === 2, drained);
  check("each send got a fresh capability check", capabilityCalls.length === 2, capabilityCalls.length);
  check("capability checks are no-store bearer requests", capabilityCalls.every((call) => call.cache === "no-store" && call.auth === "Bearer token-a"), capabilityCalls);
  check("every create POST is keyed and authenticated", creates.length === 2 && creates.every((call) => call.key && call.key.length === 36 && call.auth === "Bearer token-a"), creates.map((call) => [call.key, call.auth]));
  check("the pre-await body snapshot was frozen", JSON.parse(creates[0].body).amount === 12000 && JSON.parse(creates[0].body).wallet_id === "wallet-a", JSON.parse(creates[0].body));
  check("the transaction route is used", creates[0].target.endsWith("/api/v1/transactions"), creates[0].target);
  check("the transfer route is used", creates[1].target.endsWith("/api/v1/transactions/transfer"), creates[1].target);
  const after = await runtimeA.listStatuses();
  check("only verified receipts settle applied", after.length === 2 && after.every((row) => row.state === "applied" && row.lastErrorCode === null), after);
  check("a verified identical body is never reusable", (await runtimeA.findReusableIntent({ operation: "transaction.create", body: makeTx({ amount: 12000 }) })) === null);

  const duplicate = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyA, body: makeTx({ amount: 12000 }) });
  check("an identical insert returns the existing row", duplicate.rowId === receiptA.rowId && duplicate.queued === false && duplicate.serverApplied === true, duplicate);
  const conflictBody = await codes(() => runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyA, body: makeTx({ amount: 13000 }) }));
  check("the same key with another body is refused", conflictBody === "intent_conflict", conflictBody);
  check("a non-UUID key is refused before storage", (await codes(() => runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: "not-a-uuid", body: makeTx() }))) === "invalid_request");
  check("an unknown operation is refused", (await codes(() => runtimeA.enqueueCreate({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), body: makeTx() }))) === "invalid_request");

  // Owner isolation: another owner can never read or block this owner's rows.
  session = SESSION_B;
  check("status refuses another active owner", (await codes(() => runtimeA.listStatuses())) === "session_changed");
  check("matching refuses another active owner", (await codes(() => runtimeA.findReusableIntent({ operation: "transaction.create", body: makeTx({ amount: 12000 }) }))) === "session_changed");
  check("enqueue refuses another active owner", (await codes(() => runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: makeTx() }))) === "session_changed");
  check("drain refuses another active owner", (await codes(() => runtimeA.drain())) === "session_changed");
  const runtimeB = await mod.openQuickAddOfflineRuntime(runtimeOptions({ ownerId: OWNER_B }));
  check("another owner starts empty", (await runtimeB.listStatuses()).length === 0);
  const keyB2 = crypto.randomUUID();
  await runtimeB.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyB2, body: makeTx({ wallet_id: "wallet-b", amount: 7000 }) });
  await runtimeB.blockAuth();
  session = SESSION_A;
  const stillApplied = await runtimeA.listStatuses();
  check("another owner's logout hold does not touch this queue", stillApplied.length === 2 && stillApplied.every((row) => row.state === "applied"), stillApplied);

  const otherOrigin = await mod.openQuickAddOfflineRuntime(runtimeOptions({ origin: "https://other.example.com" }));
  check("the same owner on another origin is isolated", (await otherOrigin.listStatuses()).length === 0);
  await otherOrigin.close();

  // Stage 2 reusable-create identity: the frozen client row ID is not a draft
  // field, so the same draft still matches and the exact frozen body (with that
  // ID) comes back for a same-key re-enqueue after the sheet closed. Historical
  // id-less rows keep matching and must never gain an ID.
  const clientRowID = "11111111-2222-4333-8444-555555555555";
  const keyR = crypto.randomUUID();
  const identityDraft = makeTx({ amount: 15000, note: "Reusable identity" });
  const identityDraftSnapshot = JSON.stringify(identityDraft);
  const identityReceipt = await runtimeA.enqueueCreate({
    operation: "transaction.create",
    idempotencyKey: keyR,
    body: Object.assign({}, identityDraft, { id: clientRowID }),
  });
  check("a client-ID create is queued", identityReceipt.queued === true && identityReceipt.state === "pending", identityReceipt);
  const reusableID = await runtimeA.findReusableIntent({ operation: "transaction.create", body: identityDraft });
  check(
    "the same draft matches a stored client-ID create",
    reusableID !== null && reusableID.rowId === identityReceipt.rowId && reusableID.idempotencyKey === keyR.toLowerCase(),
    reusableID,
  );
  check(
    "a reusable create returns its exact frozen body",
    reusableID !== null && reusableID.body !== undefined && reusableID.body.id === clientRowID
      && reusableID.body.amount === 15000 && reusableID.body.note === "Reusable identity"
      && reusableID.body.auto_link_travel === false,
    reusableID && reusableID.body,
  );
  check(
    "the returned create body is frozen",
    reusableID !== null && reusableID.body !== undefined && Object.isFrozen(reusableID.body),
    reusableID && reusableID.body,
  );
  let tamperedID = null;
  if (reusableID !== null && reusableID.body !== undefined) {
    try { reusableID.body.id = "tampered"; } catch (error) { /* strict mode also refuses */ }
    tamperedID = reusableID.body.id;
  }
  check("the returned create body refuses mutation", tamperedID === clientRowID, tamperedID);
  check(
    "matching never mutates the caller draft",
    JSON.stringify(identityDraft) === identityDraftSnapshot
      && !Object.prototype.hasOwnProperty.call(identityDraft, "id")
      && identityDraft.auto_link_travel === true,
    identityDraft,
  );
  const sameIdentity = reusableID !== null && reusableID.body !== undefined
    ? await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyR, body: reusableID.body })
    : null;
  check(
    "the exact returned body re-enqueues the same row",
    sameIdentity !== null && sameIdentity.rowId === identityReceipt.rowId && sameIdentity.state === "pending",
    sameIdentity,
  );
  const reorderedIdentity = {
    auto_link_travel: true,
    included_in_reports: true,
    note: "Reusable identity",
    occurred_at: "2026-12-08T10:00:00+07:00",
    amount: 15000,
    type: "expense",
    travel_event_id: null,
    jar_id: null,
    category_id: "category-a",
    wallet_id: "wallet-a",
  };
  const reorderedID = await runtimeA.findReusableIntent({ operation: "transaction.create", body: reorderedIdentity });
  check("canonical order and instant still match a client-ID create", reorderedID !== null && reorderedID.rowId === identityReceipt.rowId, reorderedID);
  check(
    "a changed draft never matches a client-ID create",
    (await runtimeA.findReusableIntent({ operation: "transaction.create", body: makeTx({ amount: 15000, note: "Reusable identity changed" }) })) === null,
  );

  const keyL = crypto.randomUUID();
  const legacyDraft = makeTx({ amount: 16000, note: "Legacy no id" });
  const legacyReceipt = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyL, body: legacyDraft });
  const reusableLegacy = await runtimeA.findReusableIntent({ operation: "transaction.create", body: legacyDraft });
  check("an id-less legacy row still matches its draft", reusableLegacy !== null && reusableLegacy.rowId === legacyReceipt.rowId, reusableLegacy);
  check(
    "a legacy match returns its unchanged id-less body",
    reusableLegacy !== null && reusableLegacy.body !== undefined
      && !Object.prototype.hasOwnProperty.call(reusableLegacy.body, "id")
      && reusableLegacy.body.amount === 16000,
    reusableLegacy && reusableLegacy.body,
  );
  const sameLegacy = reusableLegacy !== null && reusableLegacy.body !== undefined
    ? await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyL, body: reusableLegacy.body })
    : null;
  check("a legacy row re-enqueues without gaining an id", sameLegacy !== null && sameLegacy.rowId === legacyReceipt.rowId, sameLegacy);

  const identityDrain = await runtimeA.drain();
  check("the reuse identity creates verify", identityDrain.applied === 2, identityDrain);
  check("a terminal client-ID create is never reusable", (await runtimeA.findReusableIntent({ operation: "transaction.create", body: identityDraft })) === null);
  check("a terminal legacy create is never reusable", (await runtimeA.findReusableIntent({ operation: "transaction.create", body: legacyDraft })) === null);

  session = SESSION_B;
  check("open fails closed when another owner is already active", (await codes(() => mod.openQuickAddOfflineRuntime(runtimeOptions()))) === "session_changed");
  session = SESSION_A;

  const flipOpen = async (openOptions) => {
    const opened = await outboxMod.openOfflineOutbox(openOptions);
    session = SESSION_B;
    return opened;
  };
  const flipped = await codes(() => mod.openQuickAddOfflineRuntime(runtimeOptions({ openOutbox: flipOpen })));
  check("an owner switch during storage open fails closed", flipped === "session_changed", flipped);
  session = SESSION_A;

  // Logout holds the queue; only the same owner may resume it.
  const keyC = crypto.randomUUID();
  const receiptC = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyC, body: makeTx({ amount: 21000 }) });
  session = null;
  await runtimeA.blockAuth();
  session = SESSION_A;
  const held = await runtimeA.listStatuses();
  check("logout holds the waiting intent", held.find((row) => row.rowId === receiptC.rowId).state === "blockedAuth", held);
  const heldDrain = await runtimeA.drain();
  check("a held intent is never sent while blocked", heldDrain.status === "blockedAuth" && heldDrain.sent === 0 && heldDrain.applied === 0, heldDrain);
  session = SESSION_B;
  check("resume refuses another owner", (await codes(() => runtimeA.resumeAuth())) === "session_changed");
  session = SESSION_A;
  await runtimeA.resumeAuth();
  const resumed = await runtimeA.listStatuses();
  check("same-owner resume returns the intent to pending", resumed.find((row) => row.rowId === receiptC.rowId).state === "pending");
  const resumedDrain = await runtimeA.drain();
  check("the resumed intent is then verified and applied", resumedDrain.applied === 1, resumedDrain);

  // Ambiguous write: the server commits, the response is lost, one mutation.
  const keyD = crypto.randomUUID();
  const receiptD = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyD, body: makeTx({ amount: 44000 }) });
  loseKey = keyD;
  const lost = await runtimeA.drain();
  check("a lost response is waiting, not applied", lost.status === "waiting" && lost.sent === 1 && lost.applied === 0, lost);
  const waitingD = (await runtimeA.listStatuses()).find((row) => row.rowId === receiptD.rowId);
  check("the ambiguous intent keeps its key in retryWait", waitingD.state === "retryWait" && waitingD.lastErrorCode === "NETWORK_UNAVAILABLE", waitingD);
  check("the retry is scheduled in the future", waitingD.nextAttemptAt > clock, [waitingD.nextAttemptAt, clock]);
  check("the lost response still committed exactly once", (mutations.get(keyD) || 0) === 1 && (posts.get(keyD) || 0) === 1, [mutations.get(keyD), posts.get(keyD)]);
  clock = waitingD.nextAttemptAt;
  const capabilitiesBeforeReplay = capabilityCalls.length;
  const retried = await runtimeA.drain();
  check("the retry replays the same key", (posts.get(keyD) || 0) === 2 && creates.filter((call) => call.key === keyD).length === 2);
  check("the retry verifies and applies", retried.applied === 1, retried);
  check("the ambiguous write has exactly one ledger mutation", (mutations.get(keyD) || 0) === 1, mutations.get(keyD));
  const replayBodies = creates.filter((call) => call.key === keyD).map((call) => call.body);
  check("the exact same frozen body is replayed", replayBodies[0] === replayBodies[1], replayBodies);
  check("a fresh capability check precedes the replay", capabilityCalls.length === capabilitiesBeforeReplay + 1, capabilityCalls.length);

  // Owner switch while a committed POST response is still in flight.
  const keyE = crypto.randomUUID();
  const receiptE = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyE, body: makeTx({ amount: 33000 }) });
  const gate = holdNext(keyE);
  const inFlight = runtimeA.drain();
  await waitFor(() => gate.started === true, "the create POST to start");
  session = SESSION_B;
  releaseHold(gate);
  const switched = await inFlight;
  check("an owner switch during the POST blocks auth", switched.status === "blockedAuth" && switched.sent === 1 && switched.applied === 0, switched);
  check("the server had committed the in-flight write", (mutations.get(keyE) || 0) === 1);
  session = SESSION_A;
  const heldE = (await runtimeA.listStatuses()).find((row) => row.rowId === receiptE.rowId);
  check("the switched write is held, never reported applied", heldE.state === "blockedAuth", heldE);
  await runtimeA.resumeAuth();
  const recovered = await runtimeA.drain();
  check("same-owner recovery replays and verifies", recovered.applied === 1 && (mutations.get(keyE) || 0) === 1, recovered);
  check("recovery reuses the same key", creates.filter((call) => call.key === keyE).length === 2);

  // Versioned edit/delete through the same durable runtime.
  const editTarget = "tx-edit-1";
  const editBody = {
    wallet_id: "wallet-a",
    category_id: "category-a",
    jar_id: null,
    type: "expense",
    amount: 31000,
    occurred_at: "2026-12-08T03:00:00Z",
    note: "Đã sửa",
    included_in_reports: true,
    expected_version: 2,
  };
  const editKey = crypto.randomUUID();
  const editReceipt = await runtimeA.enqueueMutation({ operation: "transaction.update", idempotencyKey: editKey, targetId: editTarget, body: editBody });
  check("a mutation receipt carries the exact target", editReceipt.targetId === editTarget && editReceipt.operation === "transaction.update" && editReceipt.queued === true, editReceipt);
  const reusableEdit = await runtimeA.findReusableIntent({ operation: "transaction.update", body: editBody, targetId: editTarget });
  check("a pending mutation is reusable by target and body", reusableEdit !== null && reusableEdit.rowId === editReceipt.rowId && reusableEdit.idempotencyKey === editKey.toLowerCase(), reusableEdit);
  check("a mutation match requires the same target", (await runtimeA.findReusableIntent({ operation: "transaction.update", body: editBody, targetId: "other-row" })) === null);
  const busy = await codes(() => runtimeA.enqueueMutation({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: editTarget, body: { expected_version: 2 } }));
  check("a second mutation of the same pending target is blocked", busy === "target_busy", busy);
  const editDrain = await runtimeA.drain();
  check("the edit drain verifies one receipt", editDrain.applied === 1, editDrain);
  const editCalls = creates.filter((call) => call.key === editKey);
  check("the edit is a single keyed PATCH", editCalls.length === 1 && editCalls[0].method === "PATCH", editCalls.map((call) => call.method));
  check("the edit targets the server row id", editCalls[0].target.endsWith("/api/v1/transactions/" + editTarget), editCalls[0].target);
  check("the edit body keeps the exact expected_version", JSON.parse(editCalls[0].body).expected_version === 2);

  const deleteTarget = "tx-delete-1";
  const deleteKey = crypto.randomUUID();
  await runtimeA.enqueueMutation({ operation: "transaction.delete", idempotencyKey: deleteKey, targetId: deleteTarget, body: { expected_version: 5 } });
  const deleteDrain = await runtimeA.drain();
  check("the delete drain verifies one receipt", deleteDrain.applied === 1, deleteDrain);
  const deleteCalls = creates.filter((call) => call.key === deleteKey);
  check("the delete is a single keyed DELETE", deleteCalls.length === 1 && deleteCalls[0].method === "DELETE", deleteCalls.map((call) => call.method));
  check("the delete body only carries expected_version", JSON.stringify(JSON.parse(deleteCalls[0].body)) === JSON.stringify({ expected_version: 5 }));
  check("a mutation without a target is refused before storage", (await codes(() => runtimeA.enqueueMutation({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "", body: editBody }))) === "invalid_request");

  // A missing/disabled capability never falls back to a keyless send.
  const blockedCreates = [];
  const blockedFetch = async (url, init) => {
    const target = String(url);
    const headers = new Headers((init || {}).headers || {});
    if (target.endsWith("/api/v1/sync/capabilities")) return json({ error: "not_found" }, 404);
    blockedCreates.push({ target: target, key: headers.get("Idempotency-Key") });
    return json({ error: "unexpected" }, 500);
  };
  const runtimeC = await mod.openQuickAddOfflineRuntime({
    ownerId: OWNER_C,
    origin: "https://api.example.com",
    getSession: () => SESSION_C,
    fetchImpl: blockedFetch,
    now: () => clock,
    jitter: () => 0,
    leaseDurationMs: 60000,
  });
  const keyF = crypto.randomUUID();
  const receiptF = await runtimeC.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyF, body: makeTx({ wallet_id: "wallet-c" }) });
  const unsupported = await runtimeC.drain();
  check("a missing capability is unsupported, not an error", unsupported.status === "unsupported" && unsupported.sent === 0 && unsupported.applied === 0 && unsupported.capabilityReason === "not_supported", unsupported);
  const waitingF = (await runtimeC.listStatuses()).find((row) => row.rowId === receiptF.rowId);
  check("the unsupported intent waits at least the cooldown", waitingF.state === "retryWait" && waitingF.lastErrorCode === "CAPABILITY_NOT_SUPPORTED" && waitingF.nextAttemptAt - clock >= 30000, waitingF);
  check("a capability failure performs zero create POSTs", blockedCreates.length === 0, blockedCreates);
  await runtimeC.close();

  // Storage failures fail closed: no in-memory queue, no keyless fallback.
  const statusCountBefore = (await runtimeA.listStatuses()).length;
  const createCountBefore = creates.length;
  const realOpen = indexedDB.open;
  indexedDB.open = function () { throw new DOMException("denied", "SecurityError"); };
  const openFailure = await codes(() => mod.openQuickAddOfflineRuntime(runtimeOptions({ ownerId: "owner-z", getSession: () => ({ ownerId: "owner-z", token: "token-z" }) })));
  indexedDB.open = realOpen;
  check("an IndexedDB open failure fails closed", openFailure === "storage_unavailable", openFailure);

  const realAdd = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function () { throw new DOMException("full", "QuotaExceededError"); };
  const keyG = crypto.randomUUID();
  const writeFailure = await codes(() => runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyG, body: makeTx({ amount: 7777 }) }));
  IDBObjectStore.prototype.add = realAdd;
  check("an IndexedDB write failure fails closed", writeFailure === "storage_unavailable", writeFailure);
  const statusesAfterFailure = await runtimeA.listStatuses();
  check("a failed save is not queued", statusesAfterFailure.length === statusCountBefore && statusesAfterFailure.every((row) => row.idempotencyKey !== keyG), statusesAfterFailure.length);
  check("a failed save sends nothing", creates.length === createCountBefore);

  const editClientID = crypto.randomUUID();
  const editCreate = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: makeTx({ id: editClientID, amount: 19000, auto_link_travel: false }) });
  check("runtime exposes the exact queued create", (await runtimeA.getCreateRow(editCreate.rowId))?.body.id === editClientID);
  const rewritten = await runtimeA.rewriteUnsentCreate(editCreate.rowId, makeTx({ id: editClientID, amount: 21000, auto_link_travel: false }));
  check("runtime rewrite preserves the receipt and edits the body", rewritten.rowId === editCreate.rowId && (await runtimeA.getCreateRow(editCreate.rowId))?.body.amount === 21000);
  session = SESSION_B;
  check("another owner cannot read queued create", (await codes(() => runtimeA.getCreateRow(editCreate.rowId))) === "session_changed");
  session = SESSION_A;
  await runtimeA.cancelUnsentCreate(editCreate.rowId);
  check("runtime cancel removes the provisional create", (await runtimeA.getCreateRow(editCreate.rowId)) === null);
  const offlineClientID = crypto.randomUUID();
  const offlineCreate = await runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: makeTx({ id: offlineClientID, amount: 23000, auto_link_travel: false }) });
  capabilityMode = "not_supported";
  await runtimeA.drain();
  const offlineBefore = await runtimeA.getCreateRow(offlineCreate.rowId);
  check("capability failure leaves a never-sent create editable", offlineBefore?.state === "retryWait" && offlineBefore.attemptCount === 1 && offlineBefore.lastErrorCode === "CAPABILITY_NOT_SUPPORTED");
  await runtimeA.rewriteUnsentCreate(offlineCreate.rowId, makeTx({ id: offlineClientID, amount: 24000, auto_link_travel: false }));
  check("offline retry draft keeps its identity and edited amount", (await runtimeA.getCreateRow(offlineCreate.rowId))?.body.amount === 24000);
  await runtimeA.cancelUnsentCreate(offlineCreate.rowId);
  check("offline retry draft can be cancelled without a DELETE", (await runtimeA.getCreateRow(offlineCreate.rowId)) === null);

  await runtimeA.close();
  check("a closed runtime refuses new saves", (await codes(() => runtimeA.enqueueCreate({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: makeTx() }))) === "closed");
  await runtimeA.close();
  await runtimeB.close();
  try { await dropDatabase(); } catch (error) { check("database cleanup", false, String(error)); }

  return { results };
}`;

const runtimeSource = await readFile(new URL("../src/services/quickAddOfflineRuntime.ts", import.meta.url), "utf8");
assert.ok(
  !/\b(addEventListener|setInterval|setTimeout|serviceWorker)\b/.test(runtimeSource),
  "the runtime must not install background listeners, timers or a service-worker drain",
);

const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-quick-add-offline-"));
const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let chrome;
let socket;
try {
  await server.listen();
  const port = server.httpServer.address().port;

  chrome = spawn(chromePath, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const endpoint = await new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error("Chrome startup timeout")), 15000);
    chrome.once("error", reject);
    chrome.stderr.on("data", chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  socket = new WebSocket(endpoint);
  await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
  let nextID = 0;
  const pending = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (!pending.has(message.id)) return;
    const item = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextID;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const call = (method, params = {}) => send(method, params, sessionId);
  const evaluate = async expression => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };

  await call("Page.navigate", { url: `http://127.0.0.1:${port}/__quick_add_offline_runtime_harness` });
  await evaluate("document.readyState === 'complete' || document.readyState === 'interactive'");
  const report = await evaluate(`(${suite})()`);
  assert.ok(report && !report.fatal, report && report.fatal);
  const failed = report.results.filter(result => !result.pass);
  assert.deepEqual(failed, [], `failed Quick Add offline checks: ${JSON.stringify(failed, null, 2)}`);
  console.log(`PASS: real Chromium Quick Add offline runtime — ${report.results.length}/${report.results.length} checks on ${DB_NAME}.`);
} finally {
  socket?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise(resolve => chrome.once("exit", resolve));
  }
  await server.close();
  await rm(chromeProfile, { recursive: true, force: true });
}
