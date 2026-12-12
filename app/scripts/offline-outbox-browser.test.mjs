// Real Chromium E2E for the durable offline outbox.
//
// No fake IndexedDB: a disposable headless Chrome profile is the only storage.
// The page is served by the project's own Vite dev server so the TypeScript
// service is imported exactly as the app imports it. CDP wiring follows
// app/scripts/transfer-browser.test.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const DB_NAME = "mypocket.offline.outbox";

// The harness route is registered before Vite's own middleware, so the test
// page never boots the application shell or touches the network.
const harness = {
  name: "offline-outbox-harness",
  configureServer(server) {
    server.middlewares.use("/__offline_outbox_harness", (_request, response) => {
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><html><head><meta charset='utf-8'><title>outbox</title></head><body></body></html>");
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
  const dropDatabase = () => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("mypocket.offline.outbox");
    request.onsuccess = () => resolve(true);
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve("blocked");
  });

  let mod;
  try { mod = await import("/src/services/offlineOutbox.ts"); }
  catch (error) { return { fatal: "import failed: " + String(error && error.stack || error) }; }
  check("service exposes openOfflineOutbox", typeof mod.openOfflineOutbox === "function");
  if (typeof mod.openOfflineOutbox !== "function") return { fatal: "missing export", results };

  try { await dropDatabase(); } catch (error) { return { fatal: "cleanup failed: " + String(error) }; }

  const txBody = {
    wallet_id: "wallet-a",
    type: "expense",
    amount: 12000,
    occurred_at: "2026-12-08T03:00:00Z",
    category_id: "category-a",
    jar_id: null,
    travel_event_id: null,
    included_in_reports: true,
    auto_link_travel: true,
    note: "outbox e2e",
  };
  const keyA = crypto.randomUUID();
  let a;
  try {
    a = await mod.openOfflineOutbox({ ownerId: "owner-a", origin: "https://API.example.com/v1", leaseDurationMs: 60000 });
  } catch (error) {
    return { fatal: "open failed: " + String(error && error.code) + " " + String(error && error.message) };
  }

  // Enqueue freezes the body and the UUID key.
  const rowA = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyA, body: txBody });
  check("enqueue starts pending", rowA.state === "pending", rowA.state);
  check("auto_link_travel frozen false", rowA.body.auto_link_travel === false, rowA.body.auto_link_travel);
  check("explicit travel_event_id kept", Object.prototype.hasOwnProperty.call(rowA.body, "travel_event_id") && rowA.body.travel_event_id === null);
  check("body is frozen", Object.isFrozen(rowA.body));
  check("row frozen", Object.isFrozen(rowA));
  const mutated = Reflect.set(rowA.body, "amount", 1);
  check("frozen body rejects mutation", mutated === false && rowA.body.amount === 12000, rowA.body.amount);
  check("idempotency key is a UUID", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rowA.idempotencyKey), rowA.idempotencyKey);

  // Same identity + same body returns the existing row; changed body fails.
  const duplicate = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyA, body: txBody });
  check("identical insert returns existing row", duplicate.rowId === rowA.rowId, duplicate.rowId);
  check("identical insert does not duplicate", (await a.list()).length === 1, (await a.list()).length);
  const changedBody = Object.assign({}, txBody, { amount: 13000 });
  check("changed body rejected", (await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: keyA, body: changedBody }))) === "intent_conflict");

  // Unsafe or incomplete drafts never enter the store.
  const missingTravel = Object.assign({}, txBody);
  delete missingTravel.travel_event_id;
  check("missing explicit travel_event_id rejected", (await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: missingTravel }))) === "invalid_payload");
  check("zero amount rejected", (await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { amount: 0 }) }))) === "invalid_payload");
  const missingCategory = Object.assign({}, txBody);
  delete missingCategory.category_id;
  check("missing category rejected", (await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: missingCategory }))) === "invalid_payload");
  check("invalid instant rejected", (await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { occurred_at: "2026-02-31T03:00:00Z" }) }))) === "invalid_payload");
  check("non-UUID key rejected", (await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: "not-a-uuid", body: txBody }))) === "invalid_payload");
  const identifiedBox = await mod.openOfflineOutbox({ ownerId: "owner-client-id", origin: "https://api.example.com/client-id" });
  const clientID = "11111111-1111-4111-8111-111111111111";
  const identified = await identifiedBox.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: { ...txBody, id: clientID, amount: 12001 } });
  check("client ID is frozen into a new ordinary create", identified.body.id === clientID, identified.body.id);
  check("malformed client ID is refused before storage", (await codes(() => identifiedBox.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: { ...txBody, id: "not-a-uuid" } }))) === "invalid_payload");
  check("uppercase client ID is refused before storage", (await codes(() => identifiedBox.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: { ...txBody, id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" } }))) === "invalid_payload");
  await identifiedBox.close();
  check("unknown operation rejected", (await codes(() => a.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), body: txBody }))) === "invalid_payload");
  check("same-wallet transfer rejected", (await codes(() => a.enqueue({ operation: "transfer.create", idempotencyKey: crypto.randomUUID(), body: { source_wallet_id: "w", destination_wallet_id: "w", amount: 100, occurred_at: "2026-12-08T03:00:00Z" } }))) === "invalid_payload");

  // Versioned update/delete intents: exact target + expected_version, kept in a
  // separate owner scope so the FIFO checks below stay deterministic.
  const m = await mod.openOfflineOutbox({ ownerId: "owner-mut", origin: "https://api.example.com/mut" });
  const updateBody = {
    wallet_id: "wallet-a",
    category_id: "category-a",
    jar_id: null,
    type: "expense",
    amount: 5500,
    occurred_at: "2026-12-08T03:00:00Z",
    included_in_reports: true,
    note: "edit",
    expected_version: 3,
  };
  const targetId = "tx-target-1";
  const updateRow = await m.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId, body: updateBody });
  check("update enqueue keeps the exact target", updateRow.targetId === targetId && updateRow.operation === "transaction.update", updateRow.targetId);
  check("update enqueue freezes expected_version", updateRow.body.expected_version === 3 && Object.isFrozen(updateRow.body));
  check("update without target rejected", (await codes(() => m.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), body: updateBody }))) === "invalid_payload");
  check("update without expected_version rejected", (await codes(() => m.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "tx-x", body: Object.assign({}, updateBody, { expected_version: 0 }) }))) === "invalid_payload");
  const travelUpdate = Object.assign({}, updateBody, { travel_event_id: "trip-1" });
  check("update cannot smuggle a travel change", (await codes(() => m.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "tx-x", body: travelUpdate }))) === "invalid_payload");
  check("a second mutation of the same target is blocked", (await codes(() => m.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId, body: { expected_version: 3 } }))) === "target_busy");
  const deleteRow = await m.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: "tx-target-2", body: { expected_version: 1 } });
  check("delete keeps the target outside the wire body", deleteRow.targetId === "tx-target-2" && JSON.stringify(deleteRow.body) === '{"expected_version":1}', JSON.stringify(deleteRow.body));
  check("delete body with extra fields rejected", (await codes(() => m.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: "tx-x", body: { expected_version: 1, auto_link_travel: false } }))) === "invalid_payload");
  check("terminal mutation discard API exists", typeof m.cancelTerminal === "function");
  if (typeof m.cancelTerminal === "function") {
    check("waiting mutation cannot be discarded", (await codes(() => m.cancelTerminal(updateRow.rowId))) === "invalid_state");
    check("another owner cannot discard the mutation", (await codes(() => a.cancelTerminal(updateRow.rowId))) === "invalid_state");
    const updateClaim = await m.claimNext();
    await m.settle({ rowId: updateRow.rowId, leaseId: updateClaim.leaseId, outcome: { type: "conflict", errorCode: "VERSION_CONFLICT" } });
    const cancelledUpdate = await m.cancelTerminal(updateRow.rowId);
    check("conflicted update becomes cancelled without losing its frozen identity", cancelledUpdate.state === "cancelled" && cancelledUpdate.idempotencyKey === updateRow.idempotencyKey && cancelledUpdate.body.expected_version === 3);
    check("cancelled update keeps its diagnostic code", cancelledUpdate.lastErrorCode === "VERSION_CONFLICT");
    check("cancelled mutation cannot be discarded twice", (await codes(() => m.cancelTerminal(updateRow.rowId))) === "invalid_state");
    const deleteClaim = await m.claimNext();
    await m.settle({ rowId: deleteRow.rowId, leaseId: deleteClaim.leaseId, outcome: { type: "rejected", errorCode: "VALIDATION_ERROR" } });
    const cancelledDelete = await m.cancelTerminal(deleteRow.rowId);
    check("rejected delete becomes cancelled", cancelledDelete.state === "cancelled" && cancelledDelete.lastErrorCode === "VALIDATION_ERROR");
    check("discard never removes the audit rows", (await m.list()).length === 2);
  }
  await m.close();
  check("create intents keep a null target", rowA.targetId === null, rowA.targetId);

  // A legacy create row written before targetId existed must still load and
  // keep its identity instead of being dropped or rewritten.
  const stripTargetId = (rowId) => new Promise((resolve, reject) => {
    const open = indexedDB.open("mypocket.offline.outbox");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const write = db.transaction("intents", "readwrite");
      const store = write.objectStore("intents");
      const get = store.get(rowId);
      get.onerror = () => reject(get.error);
      get.onsuccess = () => {
        const row = get.result;
        if (!row) { resolve("missing"); return; }
        delete row.targetId;
        store.put(row);
      };
      write.oncomplete = () => { db.close(); resolve("stripped"); };
      write.onerror = () => reject(write.error);
    };
  });
  check("legacy row can be stripped", (await stripTargetId(rowA.rowId)) === "stripped");
  const legacyRows = await a.list();
  check("legacy create row normalizes to null target", legacyRows.find((row) => row.rowId === rowA.rowId).targetId === null);
  const legacyReplay = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyA, body: txBody });
  check("legacy create row still dedupes by identity", legacyReplay.rowId === rowA.rowId);

  // Durability across closing and reopening the adapter.
  await a.close();
  a = await mod.openOfflineOutbox({ ownerId: "owner-a", origin: "https://api.example.com/other", leaseDurationMs: 60000 });
  const reopened = await a.list();
  check("row survives reopen", reopened.length === 1 && reopened[0].rowId === rowA.rowId, reopened.length);
  check("frozen body survives reopen", reopened[0].body.amount === 12000 && reopened[0].body.auto_link_travel === false);
  check("reopened body is frozen", Object.isFrozen(reopened[0].body));

  const keyB = crypto.randomUUID();
  const keyC = crypto.randomUUID();
  const rowB = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyB, body: Object.assign({}, txBody, { amount: 20000 }) });
  const rowC = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyC, body: Object.assign({}, txBody, { amount: 30000 }) });
  const base = Date.now();

  // Atomic FIFO claim and bounded lease.
  const claimA = await a.claimNext(base);
  check("fifo claims the oldest pending row", !!claimA && claimA.row.rowId === rowA.rowId, claimA && claimA.row.rowId);
  check("lease is bounded to the configured duration", !!claimA && claimA.leaseExpiresAt - base === 60000, claimA && claimA.leaseExpiresAt - base);
  check("claim state is sending", !!claimA && claimA.row.state === "sending");
  check("second claim waits on the leased head", (await a.claimNext(base + 1000)) === null);
  check("wrong lease cannot settle", (await codes(() => a.settle({ rowId: rowA.rowId, leaseId: crypto.randomUUID(), outcome: { type: "applied", resourceIds: ["tx-a"] } }))) === "lease_lost");
  const settledA = await a.settle({ rowId: rowA.rowId, leaseId: claimA.leaseId, outcome: { type: "applied", resourceIds: ["tx-a"] } });
  check("applied clears the lease", settledA.state === "applied" && settledA.leaseId === null, settledA.state);

  // Conflict does not retry and does not block later rows.
  const claimB = await a.claimNext();
  check("fifo advances to the second row", !!claimB && claimB.row.rowId === rowB.rowId);
  const settledB = await a.settle({ rowId: rowB.rowId, leaseId: claimB.leaseId, outcome: { type: "conflict", errorCode: "conflict_409" } });
  check("conflict is terminal for auto-send", settledB.state === "conflict" && settledB.lastErrorCode === "conflict_409");

  // Retry wait, then the same key/body is claimed again.
  const claimC = await a.claimNext(base);
  check("fifo skips the terminal conflict", !!claimC && claimC.row.rowId === rowC.rowId);
  const retryWait = await a.settle({ rowId: rowC.rowId, leaseId: claimC.leaseId, outcome: { type: "retry", at: base + 5000, errorCode: "timeout" } });
  check("retry stores the next attempt time", retryWait.state === "retryWait" && retryWait.nextAttemptAt === base + 5000, retryWait.state);
  check("retry is held before it is due", (await a.claimNext(base + 1000)) === null);
  const claimC2 = await a.claimNext(base + 6000);
  check("due retry is claimed again", !!claimC2 && claimC2.row.rowId === rowC.rowId, claimC2 && claimC2.row.rowId);
  check("retry replays the same key", !!claimC2 && claimC2.row.idempotencyKey === rowC.idempotencyKey);
  check("retry replays the same body", !!claimC2 && JSON.stringify(claimC2.row.body) === JSON.stringify(rowC.body));
  check("retry increments attempts", !!claimC2 && claimC2.row.attemptCount === 2, claimC2 && claimC2.row.attemptCount);
  check("stale retry lease cannot settle", (await codes(() => a.settle({ rowId: rowC.rowId, leaseId: claimC.leaseId, outcome: { type: "applied", resourceIds: ["tx-c"] } }))) === "lease_lost");
  await a.settle({ rowId: rowC.rowId, leaseId: claimC2.leaseId, outcome: { type: "applied", resourceIds: ["tx-c"] } });

  // Expired sending lease becomes eligible again with the same key/body.
  const keyD = crypto.randomUUID();
  const rowD = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyD, body: Object.assign({}, txBody, { amount: 40000 }) });
  const claimD = await a.claimNext(base + 10000);
  check("expired lease row is sending", !!claimD && claimD.row.rowId === rowD.rowId && claimD.row.attemptCount === 1);
  check("unexpired lease is not stolen", (await a.claimNext(base + 10000 + 59999)) === null);
  const claimD2 = await a.claimNext(base + 10000 + 60001);
  check("expired lease is replayed", !!claimD2 && claimD2.row.rowId === rowD.rowId && claimD2.row.attemptCount === 2, claimD2 && claimD2.row.attemptCount);
  check("expired replay keeps the same key", !!claimD2 && claimD2.row.idempotencyKey === keyD);
  check("expired replay keeps the same body", !!claimD2 && JSON.stringify(claimD2.row.body) === JSON.stringify(rowD.body));
  check("expired lease cannot settle", (await codes(() => a.settle({ rowId: rowD.rowId, leaseId: claimD.leaseId, outcome: { type: "applied", resourceIds: ["tx-d"] } }))) === "lease_lost");
  await a.settle({ rowId: rowD.rowId, leaseId: claimD2.leaseId, outcome: { type: "applied", resourceIds: ["tx-d"] } });

  // Owner and origin isolation.
  const b = await mod.openOfflineOutbox({ ownerId: "owner-b", origin: "https://api.example.com/other" });
  check("another owner starts empty", (await b.list()).length === 0);
  const bRow = await b.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { wallet_id: "wallet-b", amount: 5000 }) });
  const aRows = await a.list();
  check("another owner's row is invisible", aRows.every((row) => row.rowId !== bRow.rowId));
  const otherOrigin = await mod.openOfflineOutbox({ ownerId: "owner-a", origin: "https://other.example.com" });
  check("same owner on another origin is invisible", (await otherOrigin.list()).length === 0);
  await otherOrigin.close();
  const normalizedB = await mod.openOfflineOutbox({ ownerId: "owner-b", origin: "https://API.EXAMPLE.COM/v9" });
  check("origin normalization shares the scope", (await normalizedB.list()).length === 1);
  const transfer = await normalizedB.enqueue({ operation: "transfer.create", idempotencyKey: crypto.randomUUID(), body: { source_wallet_id: "w1", destination_wallet_id: "w2", amount: 700, occurred_at: "2026-12-08T03:00:00Z", note: "transfer" } });
  check("transfer.create is supported", transfer.operation === "transfer.create" && transfer.state === "pending");
  await normalizedB.close();

  // Two adapters on the same scope race for one row: exactly one lease wins.
  const c1 = await mod.openOfflineOutbox({ ownerId: "owner-c", origin: "https://api.example.com/v1" });
  const c2 = await mod.openOfflineOutbox({ ownerId: "owner-c", origin: "https://API.EXAMPLE.COM/v2" });
  await c1.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { amount: 9000 }) });
  const race = await Promise.all([c1.claimNext(), c2.claimNext()]);
  const winner = race[0] || race[1];
  check("concurrent claim leases exactly once", (!!race[0]) !== (!!race[1]), [!!race[0], !!race[1]]);
  check("concurrent claim counts one attempt", !!winner && winner.row.attemptCount === 1, winner && winner.row.attemptCount);
  check("losing adapter sees the active lease", (await c2.claimNext()) === null);
  await c1.close();
  await c2.close();

  // Logout blocks owner-a work; a same-owner resume unlocks it.
  const keyE = crypto.randomUUID();
  const keyF = crypto.randomUUID();
  const rowE = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyE, body: Object.assign({}, txBody, { amount: 50000 }) });
  const rowF = await a.enqueue({ operation: "transaction.create", idempotencyKey: keyF, body: Object.assign({}, txBody, { amount: 60000 }) });
  await a.blockForAuth();
  const blocked = await a.list();
  check("logout blocks pending rows", blocked.find((row) => row.rowId === rowE.rowId).state === "blockedAuth" && blocked.find((row) => row.rowId === rowF.rowId).state === "blockedAuth");
  check("logout leaves applied rows alone", blocked.find((row) => row.rowId === rowA.rowId).state === "applied");
  check("blocked rows are not claimed", (await a.claimNext()) === null);
  await a.close();
  a = await mod.openOfflineOutbox({ ownerId: "owner-a", origin: "https://api.example.com/v1", leaseDurationMs: 60000 });
  check("block survives reopen", (await a.list()).filter((row) => row.state === "blockedAuth").length === 2);
  await a.resumeAuth();
  const claimE = await a.claimNext();
  check("same-owner resume claims the oldest blocked row", !!claimE && claimE.row.rowId === rowE.rowId, claimE && claimE.row.rowId);
  await a.settle({ rowId: rowE.rowId, leaseId: claimE.leaseId, outcome: { type: "applied", resourceIds: ["tx-e"] } });

  // Unsent create cancellation: one owner-scoped atomic transition to
  // cancelled. The audit row keeps the frozen body/key, the sender can never
  // claim it, and anything sent, attempted, applied or terminal refuses with
  // no write.
  const u = await mod.openOfflineOutbox({ ownerId: "owner-ucel", origin: "https://api.example.com/ucel", leaseDurationMs: 60000 });
  check("cancelUnsentCreate API exists", typeof u.cancelUnsentCreate === "function");
  if (typeof u.cancelUnsentCreate === "function") {
    const uKey = crypto.randomUUID();
    const uBody = Object.assign({}, txBody, { amount: 4242 });
    const uRow = await u.enqueue({ operation: "transaction.create", idempotencyKey: uKey, body: uBody });
    const uCancelled = await u.cancelUnsentCreate(uRow.rowId);
    check("unsent create becomes cancelled", uCancelled.state === "cancelled", uCancelled.state);
    check("cancelled audit row keeps rowId/key/attempt identity", uCancelled.rowId === uRow.rowId && uCancelled.idempotencyKey === uKey && uCancelled.attemptCount === 0);
    check("cancelled audit row keeps the frozen body", JSON.stringify(uCancelled.body) === JSON.stringify(uRow.body) && Object.isFrozen(uCancelled.body));
    check("cancelled audit row clears scheduling fields", uCancelled.leaseId === null && uCancelled.leaseExpiresAt === null && uCancelled.nextAttemptAt === null);
    const uAfterCancel = await u.list();
    check("cancelled audit row is retained in the queue", uAfterCancel.length === 1 && uAfterCancel[0].state === "cancelled" && uAfterCancel[0].rowId === uRow.rowId);
    check("cancelled create is never claimed", (await u.claimNext()) === null);
    check("cancelled create cannot be cancelled twice", (await codes(() => u.cancelUnsentCreate(uRow.rowId))) === "invalid_state");

    const uRowB = await u.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, uBody, { amount: 1111 }) });
    const uStranger = await mod.openOfflineOutbox({ ownerId: "owner-stranger", origin: "https://api.example.com/ucel" });
    check("another owner cannot cancel an unsent create", (await codes(() => uStranger.cancelUnsentCreate(uRowB.rowId))) === "invalid_state");
    await uStranger.close();
    const uOtherOrigin = await mod.openOfflineOutbox({ ownerId: "owner-ucel", origin: "https://other.example.com" });
    check("another origin cannot cancel an unsent create", (await codes(() => uOtherOrigin.cancelUnsentCreate(uRowB.rowId))) === "invalid_state");
    await uOtherOrigin.close();
    check("unknown row cannot be cancelled", (await codes(() => u.cancelUnsentCreate("no-such-row"))) === "invalid_state");
    const uRefusedRow = (await u.list()).find((row) => row.rowId === uRowB.rowId);
    check("refused cancel leaves the row untouched", uRefusedRow.state === "pending" && uRefusedRow.attemptCount === 0 && uRefusedRow.updatedAt === uRowB.updatedAt && JSON.stringify(uRefusedRow.body) === JSON.stringify(uRowB.body));

    await u.blockForAuth();
    const uBlockedCancel = await u.cancelUnsentCreate(uRowB.rowId);
    check("blocked unsent create is cancellable", uBlockedCancel.state === "cancelled" && uBlockedCancel.idempotencyKey === uRowB.idempotencyKey);

    await u.resumeAuth();
    const uRowC = await u.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, uBody, { amount: 5252 }) });
    const uClaim = await u.claimNext();
    check("sending create cannot be cancelled as unsent", !!uClaim && uClaim.row.rowId === uRowC.rowId && (await codes(() => u.cancelUnsentCreate(uRowC.rowId))) === "invalid_state");
    const uSending = (await u.list()).find((row) => row.rowId === uRowC.rowId);
    check("refused sending cancel left the lease untouched", uSending.state === "sending" && uSending.leaseId === uClaim.leaseId && uSending.attemptCount === 1);

    await u.settle({ rowId: uRowC.rowId, leaseId: uClaim.leaseId, outcome: { type: "retry", at: base + 90000, errorCode: "timeout" } });
    check("retried create cannot be cancelled as unsent", (await codes(() => u.cancelUnsentCreate(uRowC.rowId))) === "invalid_state");
    await u.blockForAuth();
    check("attempted blocked create cannot be cancelled", (await codes(() => u.cancelUnsentCreate(uRowC.rowId))) === "invalid_state");
    await u.resumeAuth();
    const uPendingAttempted = (await u.list()).find((row) => row.rowId === uRowC.rowId);
    check("resumed attempted create is pending again", uPendingAttempted.state === "pending" && uPendingAttempted.attemptCount === 1);
    check("attempted pending create cannot be cancelled as unsent", (await codes(() => u.cancelUnsentCreate(uRowC.rowId))) === "invalid_state");
    const uClaim2 = await u.claimNext();
    check("resumed attempted create is claimable again", !!uClaim2 && uClaim2.row.rowId === uRowC.rowId && uClaim2.row.attemptCount === 2);
    await u.settle({ rowId: uRowC.rowId, leaseId: uClaim2.leaseId, outcome: { type: "applied", resourceIds: ["tx-ucel"] } });
    check("applied create cannot be cancelled as unsent", (await codes(() => u.cancelUnsentCreate(uRowC.rowId))) === "invalid_state");

    const uRowD = await u.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, uBody, { amount: 6363 }) });
    const uClaimD = await u.claimNext();
    await u.settle({ rowId: uRowD.rowId, leaseId: uClaimD.leaseId, outcome: { type: "rejected", errorCode: "VALIDATION_ERROR" } });
    check("rejected create cannot be cancelled as unsent", (await codes(() => u.cancelUnsentCreate(uRowD.rowId))) === "invalid_state");

    const uTransfer = await u.enqueue({ operation: "transfer.create", idempotencyKey: crypto.randomUUID(), body: { source_wallet_id: "w1", destination_wallet_id: "w2", amount: 700, occurred_at: "2026-12-08T03:00:00Z" } });
    check("transfer.create cannot be cancelled through this API", (await codes(() => u.cancelUnsentCreate(uTransfer.rowId))) === "invalid_state");
    const uUpdate = await u.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "tx-ucel-target", body: updateBody });
    check("unsent mutation cannot be cancelled through this API", (await codes(() => u.cancelUnsentCreate(uUpdate.rowId))) === "invalid_state");
    check("kept every owner-ucel audit row", (await u.list()).length === 6);
  }
  await u.close();

  // Dependent delete safety layer: an attempted ordinary client-ID create
  // followed by a transaction.delete of the derived row id. The child may be
  // queued, but it is claimable only after the parent create is applied; a
  // waiting or terminal/cancelled parent holds or blocks it, a held child
  // never starves later unrelated rows, and abandoning a parent cancels its
  // waiting child in the same IndexedDB transaction. Gates are computed from
  // owner-scoped rows only and survive an adapter reopen. The outbox never
  // invents or rewrites the child's expected_version.
  const depOrigin = "https://api.example.com/dep";
  const settleCode = (box, claim, outcome) => codes(() => box.settle({ rowId: claim.row.rowId, leaseId: claim.leaseId, outcome }));

  // Waiting parent: the child may be stored even before its parent, but the
  // dependency is resolved by identity, never by FIFO luck.
  const dw = await mod.openOfflineOutbox({ ownerId: "owner-dep-wait", origin: depOrigin, leaseDurationMs: 60000 });
  const dwID = "22222222-2222-4222-8222-222222222222";
  const dwChild = await dw.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dwID, body: { expected_version: 1 } });
  const dwParent = await dw.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: dwID, amount: 21000 }) });
  check("dependent delete can be enqueued behind a matching client-ID create", dwChild.state === "pending" && dwChild.targetId === dwID && dwParent.state === "pending");
  const dwCourt = await dw.claimNext(base);
  check("child behind a waiting client-ID create is never claimed first", !!dwCourt && dwCourt.row.rowId === dwParent.rowId, dwCourt && dwCourt.row.rowId);
  check("waiting parent still holds the child while it retries", (await settleCode(dw, dwCourt, { type: "retry", at: base + 45000, errorCode: "timeout" })) === "none" && (await dw.claimNext(base + 1000)) === null);
  const dwRetryClaim = await dw.claimNext(base + 50000);
  check("due retry parent is claimed, never the held child", !!dwRetryClaim && dwRetryClaim.row.rowId === dwParent.rowId, dwRetryClaim && dwRetryClaim.row && dwRetryClaim.row.rowId);
  check("due retry parent settles", (await settleCode(dw, dwRetryClaim, { type: "applied", resourceIds: [dwID], resourceVersion: 1 })) === "none");
  const dwChildClaim = await dw.claimNext(base + 60000);
  check("child is claimable only after the parent is applied", !!dwChildClaim && dwChildClaim.row.rowId === dwChild.rowId, dwChildClaim && dwChildClaim.row.rowId);
  check("released child keeps the frozen target, body and caller version", !!dwChildClaim && dwChildClaim.row.targetId === dwID && JSON.stringify(dwChildClaim.row.body) === '{"expected_version":1}');
  check("duplicate dependent delete while the child waits is refused", (await codes(() => dw.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dwID, body: { expected_version: 1 } }))) === "target_busy");
  check("released child settles without version invention", (await settleCode(dw, dwChildClaim, { type: "applied", resourceIds: [dwID] })) === "none");
  check("drained dependency scope claims nothing else", (await dw.claimNext(base + 70000)) === null);
  check("dependency scope retains both audit rows", (await dw.list()).length === 2);
  await dw.close();

  // Terminal parent: the child is blocked, later unrelated rows are not
  // starved, and abandoning the parent cancels the child atomically.
  const dt = await mod.openOfflineOutbox({ ownerId: "owner-dep-term", origin: depOrigin, leaseDurationMs: 60000 });
  const dtID = "33333333-3333-4333-8333-333333333333";
  const dtParent = await dt.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: dtID, amount: 22000 }) });
  const dtCourt = await dt.claimNext(base);
  check("terminal-case parent is attempted before the child is queued", !!dtCourt && dtCourt.row.rowId === dtParent.rowId && dtCourt.row.attemptCount === 1);
  const dtChild = await dt.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dtID, body: { expected_version: 1 } });
  check("dependent delete can be queued behind an attempted create", dtChild.state === "pending");
  const dtUnrelated = await dt.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { amount: 22100 }) });
  check("terminal parent settles", (await settleCode(dt, dtCourt, { type: "conflict", errorCode: "VERSION_CONFLICT" })) === "none");
  const dtAfterTerminal = await dt.claimNext(base + 1000);
  check("child behind a terminal parent is never claimed", !!dtAfterTerminal && dtAfterTerminal.row.rowId === dtUnrelated.rowId, dtAfterTerminal && dtAfterTerminal.row.rowId);
  check("blocked child does not starve later unrelated rows", !!dtAfterTerminal && dtAfterTerminal.row.operation === "transaction.create");
  const dtHeldChild = (await dt.list()).find((row) => row.rowId === dtChild.rowId);
  check("child behind a terminal parent stays pending and untouched", dtHeldChild.state === "pending" && dtHeldChild.attemptCount === 0 && JSON.stringify(dtHeldChild.body) === '{"expected_version":1}');
  check("duplicate child behind a terminal parent is still refused", (await codes(() => dt.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dtID, body: { expected_version: 2 } }))) === "target_busy");
  let dtDiscarded = null;
  const dtDiscardCode = await codes(async () => { dtDiscarded = await dt.cancelTerminal(dtParent.rowId); });
  check("a terminal create can be abandoned for recovery", dtDiscardCode === "none" && !!dtDiscarded && dtDiscarded.state === "cancelled", dtDiscardCode);
  const dtAfterDiscard = await dt.list();
  const dtCascadedChild = dtAfterDiscard.find((row) => row.rowId === dtChild.rowId);
  check("abandoning the terminal parent cancels its waiting child atomically", dtCascadedChild.state === "cancelled" && dtCascadedChild.attemptCount === 0 && dtCascadedChild.idempotencyKey === dtChild.idempotencyKey);
  check("a fresh delete for the abandoned target is refused", (await codes(() => dt.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dtID, body: { expected_version: 1 } }))) === "invalid_state");
  check("post-terminal claim settles", (await settleCode(dt, dtAfterTerminal, { type: "applied", resourceIds: ["tx-dep-unrelated"] })) === "none");
  const dtPlain = await dt.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: "tx-plain-server-row", body: { expected_version: 2 } });
  const dtPlainClaim = await dt.claimNext(base + 2000);
  check("ordinary server-row delete is never held by dependency rows", !!dtPlainClaim && dtPlainClaim.row.rowId === dtPlain.rowId, dtPlainClaim && dtPlainClaim.row.rowId);
  check("ordinary delete settles normally", (await settleCode(dt, dtPlainClaim, { type: "applied", resourceIds: ["tx-plain-server-row"] })) === "none");
  check("terminal scope claims nothing once drained", (await dt.claimNext(base + 3000)) === null);
  check("terminal scope retains all four audit rows", (await dt.list()).length === 4);
  await dt.close();

  // Cancelled unsent parent: its waiting child is cancelled with it and the
  // cancelled client ID never accepts a new dependent delete.
  const du = await mod.openOfflineOutbox({ ownerId: "owner-dep-unsent", origin: depOrigin, leaseDurationMs: 60000 });
  const duID = "44444444-4444-4444-8444-444444444444";
  const duParent = await du.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: duID, amount: 24000 }) });
  const duChild = await du.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: duID, body: { expected_version: 1 } });
  check("dependent delete can be queued even before the first send attempt", duParent.state === "pending" && duChild.state === "pending");
  check("duplicate child against the unsent parent is refused", (await codes(() => du.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: duID, body: { expected_version: 3 } }))) === "target_busy");
  const duCancelled = await du.cancelUnsentCreate(duParent.rowId);
  check("unsent parent cancellation still succeeds", duCancelled.state === "cancelled" && duCancelled.attemptCount === 0);
  const duAfter = await du.list();
  const duCascadedChild = duAfter.find((row) => row.rowId === duChild.rowId);
  check("unsent parent cancellation cascades to its waiting child atomically", duCascadedChild.state === "cancelled" && duCascadedChild.idempotencyKey === duChild.idempotencyKey && JSON.stringify(duCascadedChild.body) === '{"expected_version":1}');
  check("cascaded scope claims nothing", (await du.claimNext()) === null);
  check("a new delete for the cancelled client ID is refused", (await codes(() => du.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: duID, body: { expected_version: 1 } }))) === "invalid_state");
  const duPlain = await du.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: "tx-server-row-plain", body: { expected_version: 5 } });
  const duPlainClaim = await du.claimNext(base);
  check("ordinary server-row delete keeps flowing after the cascade", !!duPlainClaim && duPlainClaim.row.rowId === duPlain.rowId, duPlainClaim && duPlainClaim.row.rowId);
  check("ordinary delete settles after the cascade", (await settleCode(du, duPlainClaim, { type: "applied", resourceIds: ["tx-server-row-plain"] })) === "none");
  check("unsent scope retains all audit rows", (await du.list()).length === 3);
  await du.close();

  // Owner isolation: the gate reads only this owner/origin scope, so another
  // owner's mutation for the same UUID target is never held or released by
  // this owner's create.
  const di = await mod.openOfflineOutbox({ ownerId: "owner-dep-iso", origin: depOrigin, leaseDurationMs: 60000 });
  const dib = await mod.openOfflineOutbox({ ownerId: "owner-dep-iso2", origin: depOrigin, leaseDurationMs: 60000 });
  const diID = "55555555-5555-4555-8555-555555555555";
  const diChild = await di.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: diID, body: { expected_version: 1 } });
  const diParent = await di.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: diID, amount: 25000 }) });
  const diForeign = await dib.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: diID, body: { expected_version: 1 } });
  check("another owner's delete for the same UUID target is not gated", diForeign.state === "pending");
  const diForeignClaim = await dib.claimNext(base);
  check("another owner claims its own mutation while the foreign create waits", !!diForeignClaim && diForeignClaim.row.rowId === diForeign.rowId, diForeignClaim && diForeignClaim.row.rowId);
  check("this owner cannot settle the foreign claim", (await codes(() => di.settle({ rowId: diForeignClaim.row.rowId, leaseId: diForeignClaim.leaseId, outcome: { type: "applied", resourceIds: [diID] } }))) === "invalid_state");
  check("foreign owner can settle its own claim", (await settleCode(dib, diForeignClaim, { type: "applied", resourceIds: [diID], resourceVersion: 1 })) === "none");
  const diCourt = await di.claimNext(base);
  check("this owner's child stays held behind its own waiting parent", !!diCourt && diCourt.row.rowId === diParent.rowId, diCourt && diCourt.row.rowId);
  check("the owner's gated claim settles with the parent receipt", (await settleCode(di, diCourt, { type: "applied", resourceIds: [diID], resourceVersion: 1 })) === "none");
  const diChildClaim = await di.claimNext(base + 1000);
  check("owning adapter then claims its now-released child", !!diChildClaim && diChildClaim.row.rowId === diChild.rowId, diChildClaim && diChildClaim.row.rowId);
  check("owner scope drains after both settle", (await settleCode(di, diChildClaim, { type: "applied", resourceIds: [diID] })) === "none" && (await di.claimNext(base + 2000)) === null);
  check("isolation keeps both scopes separate", (await di.list()).length === 2 && (await dib.list()).length === 1);
  await di.close();
  await dib.close();

  // Restart: the gate is recomputed from durable rows after a reopen.
  const dr = await mod.openOfflineOutbox({ ownerId: "owner-dep-restart", origin: depOrigin, leaseDurationMs: 60000 });
  const drID = "66666666-6666-4666-8666-666666666666";
  const drChild = await dr.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: drID, body: { expected_version: 1 } });
  const drParent = await dr.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: drID, amount: 26000 }) });
  await dr.close();
  const dr2 = await mod.openOfflineOutbox({ ownerId: "owner-dep-restart", origin: depOrigin, leaseDurationMs: 60000 });
  const drCourt = await dr2.claimNext(base);
  check("waiting-parent gate survives an adapter reopen", !!drCourt && drCourt.row.rowId === drParent.rowId, drCourt && drCourt.row.rowId);
  check("duplicate child is still refused after a restart", (await codes(() => dr2.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: drID, body: { expected_version: 1 } }))) === "target_busy");
  check("applied parent settles for the restarted adapter", (await settleCode(dr2, drCourt, { type: "applied", resourceIds: [drID], resourceVersion: 1 })) === "none");
  await dr2.close();
  const dr3 = await mod.openOfflineOutbox({ ownerId: "owner-dep-restart", origin: depOrigin, leaseDurationMs: 60000 });
  const drChildClaim = await dr3.claimNext(base + 1000);
  check("applied-parent release survives an adapter reopen", !!drChildClaim && drChildClaim.row.rowId === drChild.rowId, drChildClaim && drChildClaim.row.rowId);
  check("restarted child replays the frozen target and body", !!drChildClaim && drChildClaim.row.targetId === drID && JSON.stringify(drChildClaim.row.body) === '{"expected_version":1}');
  check("restarted child settles without version invention", (await settleCode(dr3, drChildClaim, { type: "applied", resourceIds: [drID] })) === "none");
  check("restarted scope retains both rows", (await dr3.list()).length === 2);
  check("restarted scope drains to nothing", (await dr3.claimNext(base + 2000)) === null);
  await dr3.close();

  // A logout-held parent must keep holding its child; release still needs the
  // applied receipt after a resume.
  const da = await mod.openOfflineOutbox({ ownerId: "owner-dep-auth", origin: depOrigin, leaseDurationMs: 60000 });
  const daID = "77777777-7777-4777-8777-777777777777";
  const daChild = await da.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: daID, body: { expected_version: 1 } });
  const daParent = await da.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: daID, amount: 27000 }) });
  await da.blockForAuth();
  check("logout holds the dependency parent", (await da.list()).every((row) => row.state === "blockedAuth"));
  check("logout-held parent still gates its child", (await da.claimNext(base)) === null);
  await da.resumeAuth();
  const daCourt = await da.claimNext(base);
  check("resumed parent keeps holding the child until applied", !!daCourt && daCourt.row.rowId === daParent.rowId, daCourt && daCourt.row.rowId);
  check("resumed parent settles", (await settleCode(da, daCourt, { type: "applied", resourceIds: [daID], resourceVersion: 1 })) === "none");
  const daChildClaim = await da.claimNext(base + 1000);
  check("resumed-and-applied parent releases the child", !!daChildClaim && daChildClaim.row.rowId === daChild.rowId, daChildClaim && daChildClaim.row.rowId);
  check("released auth-held child settles", (await settleCode(da, daChildClaim, { type: "applied", resourceIds: [daID] })) === "none");
  await da.close();

  const dx = await mod.openOfflineOutbox({ ownerId: "owner-dep-attempted-child", origin: depOrigin });
  const dxID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const dxChild = await dx.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dxID, body: { expected_version: 1 } });
  const dxChildClaim = await dx.claimNext(base);
  await dx.settle({ rowId: dxChild.rowId, leaseId: dxChildClaim.leaseId, outcome: { type: "retry", at: base + 60000, errorCode: "timeout" } });
  const dxParent = await dx.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: dxID, amount: 27500 }) });
  const dxParentClaim = await dx.claimNext(base + 1000);
  await dx.settle({ rowId: dxParent.rowId, leaseId: dxParentClaim.leaseId, outcome: { type: "rejected", errorCode: "VALIDATION_ERROR" } });
  check("terminal parent discard cannot cancel a child already attempted", (await codes(() => dx.cancelTerminal(dxParent.rowId))) === "invalid_state");
  check("refused cascade preserves the terminal parent and attempted child", (await dx.list()).some((row) => row.rowId === dxParent.rowId && row.state === "rejected") && (await dx.list()).some((row) => row.rowId === dxChild.rowId && row.state === "retryWait"));
  await dx.close();

  // A verified create version must survive IndexedDB settlement and reopen.
  const dvID = "88888888-8888-4888-8888-888888888888";
  const dv = await mod.openOfflineOutbox({ ownerId: "owner-dep-version", origin: depOrigin });
  const dvParent = await dv.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: dvID, amount: 28000 }) });
  const dvClaim = await dv.claimNext(base);
  const malformedVersionCode = await codes(() => dv.settle({ rowId: dvParent.rowId, leaseId: dvClaim.leaseId, outcome: { type: "applied", resourceIds: [dvID], resourceVersion: 0 } }));
  check("malformed receipt version cannot settle applied create", malformedVersionCode === "invalid_payload");
  if (malformedVersionCode === "invalid_payload") {
    await dv.settle({ rowId: dvParent.rowId, leaseId: dvClaim.leaseId, outcome: { type: "applied", resourceIds: [dvID], resourceVersion: 3 } });
  }
  check("applied create stores the verified receipt version", (await dv.list())[0].serverVersion === 3);
  await dv.close();
  const dvReopened = await mod.openOfflineOutbox({ ownerId: "owner-dep-version", origin: depOrigin });
  check("verified create version survives IndexedDB reopen", (await dvReopened.list())[0].serverVersion === 3);
  const dvChild = await dvReopened.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dvID, body: { expected_version: 1 } });
  const dvChildClaim = await dvReopened.claimNext(base + 1000);
  check("first child claim freezes the verified parent version", !!dvChildClaim && dvChildClaim.row.rowId === dvChild.rowId && dvChildClaim.row.body.expected_version === 3);
  check("the resolved child body is durable before HTTP", (await dvReopened.list()).find((row) => row.rowId === dvChild.rowId)?.body.expected_version === 3);
  if (dvChildClaim) {
    await dvReopened.settle({ rowId: dvChild.rowId, leaseId: dvChildClaim.leaseId, outcome: { type: "retry", at: base + 2000, errorCode: "timeout" } });
    const dvReplay = await dvReopened.claimNext(base + 2000);
    check("attempted child replays the same frozen receipt version", !!dvReplay && dvReplay.row.body.expected_version === 3 && dvReplay.row.attemptCount === 2);
    if (dvReplay) {
      await dvReopened.settle({ rowId: dvChild.rowId, leaseId: dvReplay.leaseId, outcome: { type: "applied", resourceIds: [dvID] } });
    }
  }
  await dvReopened.close();

  // Subsequent mutations after a client-ID create's first edit carry a higher
  // expected_version than the applied create's initial serverVersion; claimNext
  // must preserve that newer version on first claim and on retry instead of
  // downgrading it back to the create's initial version.
  const dreID = "77777777-7777-4777-8777-777777777777";
  const dre = await mod.openOfflineOutbox({ ownerId: "owner-dep-repeat-version", origin: depOrigin });
  const dreCreate = await dre.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: dreID, amount: 28500 }) });
  const dreCreateClaim = await dre.claimNext(base);
  await dre.settle({ rowId: dreCreate.rowId, leaseId: dreCreateClaim.leaseId, outcome: { type: "applied", resourceIds: [dreID], resourceVersion: 1 } });
  const dreFirstEdit = await dre.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: dreID, body: Object.assign({}, updateBody, { expected_version: 1 }) });
  const dreFirstClaim = await dre.claimNext(base + 1000);
  check("first edit after client-ID create keeps version 1", !!dreFirstClaim && dreFirstClaim.row.body.expected_version === 1);
  await dre.settle({ rowId: dreFirstEdit.rowId, leaseId: dreFirstClaim.leaseId, outcome: { type: "applied", resourceIds: [dreID], resourceVersion: 2 } });
  const dreSecondEdit = await dre.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: dreID, body: Object.assign({}, updateBody, { expected_version: 2, amount: 52000 }) });
  const dreSecondClaim = await dre.claimNext(base + 2000);
  check("second edit after client-ID create preserves expected_version 2", !!dreSecondClaim && dreSecondClaim.row.rowId === dreSecondEdit.rowId && dreSecondClaim.row.body.expected_version === 2);
  if (dreSecondClaim) {
    await dre.settle({ rowId: dreSecondEdit.rowId, leaseId: dreSecondClaim.leaseId, outcome: { type: "retry", at: base + 3000, errorCode: "timeout" } });
    const dreSecondReplay = await dre.claimNext(base + 3000);
    check("retried second edit keeps expected_version 2 instead of starving", !!dreSecondReplay && dreSecondReplay.row.body.expected_version === 2 && dreSecondReplay.row.attemptCount === 2);
    if (dreSecondReplay) {
      await dre.settle({ rowId: dreSecondEdit.rowId, leaseId: dreSecondReplay.leaseId, outcome: { type: "applied", resourceIds: [dreID], resourceVersion: 3 } });
    }
  }
  const dreDelete = await dre.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dreID, body: { expected_version: 3 } });
  const dreDeleteClaim = await dre.claimNext(base + 4000);
  check("delete after repeat edits preserves expected_version 3", !!dreDeleteClaim && dreDeleteClaim.row.rowId === dreDelete.rowId && dreDeleteClaim.row.body.expected_version === 3);
  await dre.close();

  const dm = await mod.openOfflineOutbox({ ownerId: "owner-dep-missing-version", origin: depOrigin });
  const dmID = "99999999-9999-4999-8999-999999999999";
  const dmParent = await dm.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: dmID, amount: 29000 }) });
  const dmClaim = await dm.claimNext(base);
  await dm.settle({ rowId: dmParent.rowId, leaseId: dmClaim.leaseId, outcome: { type: "applied", resourceIds: [dmID] } });
  await dm.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: dmID, body: { expected_version: 1 } });
  check("legacy applied parent without receipt version cannot release child by guess", (await dm.claimNext(base + 1000)) === null);
  await dm.close();

  // Unsent create rewrite: atomically rewrite only this owner's provably
  // unsent ordinary client-ID create in one IndexedDB transaction. The
  // idempotency key, row id, client row id, owner, origin, frozen travel
  // decision and auto_link_travel:false survive; every ordinary create
  // field is revalidated; anything sent, attempted, terminal, cancelled,
  // foreign or legacy-no-ID refuses with no write; a sender claim that
  // leased the row first makes the rewrite fail closed with its lease and
  // frozen body untouched.
  const rwOrigin = "https://api.example.com/rewrite";
  const rwEdited = {
    wallet_id: "wallet-r2",
    type: "income",
    amount: 32000,
    occurred_at: "2026-12-09T04:00:00Z",
    category_id: "category-r2",
    jar_id: "jar-r2",
    included_in_reports: false,
    note: "rewritten",
  };
  const rw = await mod.openOfflineOutbox({ ownerId: "owner-rw", origin: rwOrigin, leaseDurationMs: 60000 });
  check("rewriteUnsentCreate API exists", typeof rw.rewriteUnsentCreate === "function");
  if (typeof rw.rewriteUnsentCreate === "function") {
    const rwID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const rwKey = crypto.randomUUID();
    const rwRow = await rw.enqueue({ operation: "transaction.create", idempotencyKey: rwKey, body: Object.assign({}, txBody, { id: rwID, amount: 31000, travel_event_id: "trip-rw" }) });
    let rwDone = null;
    const rwCode = await codes(async () => { rwDone = await rw.rewriteUnsentCreate(rwRow.rowId, rwEdited); });
    check("unsent create rewrite succeeds", rwCode === "none" && !!rwDone && rwDone.rowId === rwRow.rowId, rwCode);
    check("rewrite keeps the same key and row identity", !!rwDone && rwDone.idempotencyKey === rwKey && rwDone.rowId === rwRow.rowId && rwDone.operation === "transaction.create" && rwDone.targetId === null);
    check("rewrite preserves the frozen client row id", !!rwDone && rwDone.body.id === rwID);
    check("rewrite applies the edited ordinary fields", !!rwDone && rwDone.body.amount === 32000 && rwDone.body.wallet_id === "wallet-r2" && rwDone.body.type === "income" && rwDone.body.category_id === "category-r2" && rwDone.body.jar_id === "jar-r2" && rwDone.body.included_in_reports === false && rwDone.body.note === "rewritten" && rwDone.body.occurred_at === "2026-12-09T04:00:00Z");
    check("rewrite preserves the frozen travel decision", !!rwDone && rwDone.body.travel_event_id === "trip-rw" && rwDone.body.auto_link_travel === false);
    check("rewritten row stays unsent and lease-free", !!rwDone && rwDone.state === "pending" && rwDone.attemptCount === 0 && rwDone.leaseId === null && rwDone.leaseExpiresAt === null && rwDone.nextAttemptAt === null);
    check("rewritten row is frozen", !!rwDone && Object.isFrozen(rwDone) && Object.isFrozen(rwDone.body));
    const rwRowsAfter = await rw.list();
    check("rewrite is durable with exactly one audit row", rwRowsAfter.length === 1 && rwRowsAfter[0].rowId === rwRow.rowId && JSON.stringify(rwRowsAfter[0].body) === JSON.stringify(rwDone.body));
    check("re-enqueueing the edited body dedupes to the rewritten row", (await rw.enqueue({ operation: "transaction.create", idempotencyKey: rwKey, body: Object.assign({}, rwEdited, { id: rwID, travel_event_id: "trip-rw", auto_link_travel: true }) })).rowId === rwRow.rowId);
    check("re-enqueueing the superseded body conflicts", (await codes(() => rw.enqueue({ operation: "transaction.create", idempotencyKey: rwKey, body: Object.assign({}, txBody, { id: rwID, amount: 31000, travel_event_id: "trip-rw" }) }))) === "intent_conflict");
    const rwClaim = await rw.claimNext(base);
    check("the rewritten create is claimed with the edited body", !!rwClaim && rwClaim.row.rowId === rwRow.rowId && rwClaim.row.body.amount === 32000 && rwClaim.row.idempotencyKey === rwKey && rwClaim.row.attemptCount === 1);
    await rw.settle({ rowId: rwRow.rowId, leaseId: rwClaim.leaseId, outcome: { type: "applied", resourceIds: [rwID], resourceVersion: 1 } });
    check("the applied rewritten create can no longer be rewritten", (await codes(() => rw.rewriteUnsentCreate(rwRow.rowId, rwEdited))) === "invalid_state");

    // A sender claim leases the row first: the racing rewrite fails closed.
    const rwRowB = await rw.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", amount: 1234 }) });
    const rwSendingClaim = await rw.claimNext(base + 1000);
    check("a sending create refuses the rewrite", !!rwSendingClaim && rwSendingClaim.row.rowId === rwRowB.rowId && (await codes(() => rw.rewriteUnsentCreate(rwRowB.rowId, Object.assign({}, rwEdited, { amount: 4444 })))) === "invalid_state");
    const rwSendingRow = (await rw.list()).find((row) => row.rowId === rwRowB.rowId);
    check("the refused rewrite leaves the lease and frozen body untouched", rwSendingRow.state === "sending" && rwSendingRow.leaseId === rwSendingClaim.leaseId && rwSendingRow.body.amount === 1234);
    await rw.settle({ rowId: rwRowB.rowId, leaseId: rwSendingClaim.leaseId, outcome: { type: "retry", at: base + 200000, errorCode: "timeout" } });
    check("an attempted create refuses the rewrite", (await codes(() => rw.rewriteUnsentCreate(rwRowB.rowId, Object.assign({}, rwEdited, { amount: 5555 })))) === "invalid_state" && (await rw.list()).find((row) => row.rowId === rwRowB.rowId).body.amount === 1234);

    // A never-sent cancellation, a legacy no-ID create and foreign scopes all
    // refuse with no write.
    const rwRowC = await rw.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", amount: 2222 }) });
    await rw.cancelUnsentCreate(rwRowC.rowId);
    check("a cancelled create refuses the rewrite", (await codes(() => rw.rewriteUnsentCreate(rwRowC.rowId, Object.assign({}, rwEdited, { amount: 3333 })))) === "invalid_state" && (await rw.list()).find((row) => row.rowId === rwRowC.rowId).body.amount === 2222);
    const rwLegacyKey = crypto.randomUUID();
    const rwLegacy = await rw.enqueue({ operation: "transaction.create", idempotencyKey: rwLegacyKey, body: Object.assign({}, txBody, { amount: 2100 }) });
    check("a legacy no-ID create is ineligible for the rewrite", (await codes(() => rw.rewriteUnsentCreate(rwLegacy.rowId, rwEdited))) === "invalid_state" && (await rw.list()).find((row) => row.rowId === rwLegacy.rowId).body.amount === 2100);
    const rwRowD = await rw.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", amount: 2400 }) });
    const rwForeign = await mod.openOfflineOutbox({ ownerId: "owner-rw-foreign", origin: rwOrigin });
    check("another owner cannot rewrite an unsent create", (await codes(() => rwForeign.rewriteUnsentCreate(rwRowD.rowId, rwEdited))) === "invalid_state");
    await rwForeign.close();
    const rwOtherOrigin = await mod.openOfflineOutbox({ ownerId: "owner-rw", origin: "https://other.example.com" });
    check("another origin cannot rewrite an unsent create", (await codes(() => rwOtherOrigin.rewriteUnsentCreate(rwRowD.rowId, rwEdited))) === "invalid_state");
    await rwOtherOrigin.close();
    check("unknown row cannot be rewritten", (await codes(() => rw.rewriteUnsentCreate("no-such-row", rwEdited))) === "invalid_state");
    check("the refused rewrites left the row untouched", (await rw.list()).find((row) => row.rowId === rwRowD.rowId).body.amount === 2400 && (await rw.list()).find((row) => row.rowId === rwRowD.rowId).state === "pending");
    const rwTransfer = await rw.enqueue({ operation: "transfer.create", idempotencyKey: crypto.randomUUID(), body: { source_wallet_id: "w1", destination_wallet_id: "w2", amount: 700, occurred_at: "2026-12-08T03:00:00Z" } });
    check("transfer.create cannot be rewritten through this API", (await codes(() => rw.rewriteUnsentCreate(rwTransfer.rowId, rwEdited))) === "invalid_state");
    const rwUpdate = await rw.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "tx-rw-server", body: updateBody });
    check("an update cannot be rewritten through this API", (await codes(() => rw.rewriteUnsentCreate(rwUpdate.rowId, rwEdited))) === "invalid_state");
    const rwDelete = await rw.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: "tx-rw-server-2", body: { expected_version: 2 } });
    check("a delete cannot be rewritten through this API", (await codes(() => rw.rewriteUnsentCreate(rwDelete.rowId, rwEdited))) === "invalid_state");

    // The edited body is validated with the full ordinary-create contract and
    // the frozen identity/travel fields cannot be smuggled around.
    check("rewrite with a zero amount is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, Object.assign({}, rwEdited, { amount: 0 })))) === "invalid_payload");
    check("rewrite with a rolled-over instant is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, Object.assign({}, rwEdited, { occurred_at: "2026-02-31T03:00:00Z" })))) === "invalid_payload");
    const rwNoCategory = Object.assign({}, rwEdited);
    delete rwNoCategory.category_id;
    check("rewrite with a missing category is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, rwNoCategory))) === "invalid_payload");
    check("rewrite with a wrong type is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, Object.assign({}, rwEdited, { type: "transfer" })))) === "invalid_payload");
    const rwNonObject = "not-an-object";
    check("rewrite with a non-object body is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, rwNonObject))) === "invalid_payload");
    check("rewrite with a changed client row id is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, Object.assign({}, rwEdited, { id: "ffffffff-ffff-4fff-8fff-ffffffffffff" })))) === "invalid_payload");
    check("rewrite with a changed travel decision is rejected", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, Object.assign({}, rwEdited, { travel_event_id: "trip-other" })))) === "invalid_payload");
    check("every rejected rewrite left the frozen body untouched", (await rw.list()).find((row) => row.rowId === rwRowD.rowId).body.amount === 2400 && (await rw.list()).find((row) => row.rowId === rwRowD.rowId).body.id === "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    check("rewrite forces auto_link_travel false even when re-enabled", (await codes(() => rw.rewriteUnsentCreate(rwRowD.rowId, Object.assign({}, rwEdited, { auto_link_travel: true })))) === "none" && (await rw.list()).find((row) => row.rowId === rwRowD.rowId).body.auto_link_travel === false);
    await rw.close();

    // A logout-held unsent create may still be rewritten in place; the edited
    // body survives an adapter reopen and is sent after resume.
    const rb = await mod.openOfflineOutbox({ ownerId: "owner-rw-auth", origin: rwOrigin, leaseDurationMs: 60000 });
    const rbID = "12121212-1212-4121-8121-121212121212";
    const rbKey = crypto.randomUUID();
    const rbRow = await rb.enqueue({ operation: "transaction.create", idempotencyKey: rbKey, body: Object.assign({}, txBody, { id: rbID, amount: 7100 }) });
    await rb.blockForAuth();
    const rbRewritten = await rb.rewriteUnsentCreate(rbRow.rowId, Object.assign({}, rwEdited, { amount: 7200 }));
    check("a blocked unsent create can be rewritten in place", rbRewritten.state === "blockedAuth" && rbRewritten.body.amount === 7200 && rbRewritten.attemptCount === 0 && rbRewritten.idempotencyKey === rbKey);
    await rb.close();
    const rb2 = await mod.openOfflineOutbox({ ownerId: "owner-rw-auth", origin: rwOrigin, leaseDurationMs: 60000 });
    const rbReopened = (await rb2.list()).find((row) => row.rowId === rbRow.rowId);
    check("the rewritten blocked body survives an adapter reopen", rbReopened.body.amount === 7200 && rbReopened.body.id === rbID && rbReopened.state === "blockedAuth" && rbReopened.body.auto_link_travel === false);
    await rb2.resumeAuth();
    const rbClaim = await rb2.claimNext(base + 3000);
    check("the resumed rewritten create sends the edited body", !!rbClaim && rbClaim.row.rowId === rbRow.rowId && rbClaim.row.body.amount === 7200 && rbClaim.row.idempotencyKey === rbKey);
    await rb2.settle({ rowId: rbRow.rowId, leaseId: rbClaim.leaseId, outcome: { type: "applied", resourceIds: [rbID], resourceVersion: 1 } });
    check("a rewritten create settles exactly once per claim", (await rb2.claimNext(base + 4000)) === null);
    await rb2.close();
  } else {
    await rw.close();
  }

  // Storage failures fail closed: no in-memory or keyless fallback.
  const realOpen = indexedDB.open;
  indexedDB.open = function () { throw new DOMException("denied", "SecurityError"); };
  const openCode = await codes(() => mod.openOfflineOutbox({ ownerId: "owner-a", origin: "https://api.example.com/v1" }));
  indexedDB.open = realOpen;
  check("storage open failure fails closed", openCode === "storage_unavailable", openCode);

  const realAdd = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function () { throw new DOMException("full", "QuotaExceededError"); };
  const writeCode = await codes(() => a.enqueue({ operation: "transaction.create", idempotencyKey: crypto.randomUUID(), body: Object.assign({}, txBody, { amount: 7777 }) }));
  IDBObjectStore.prototype.add = realAdd;
  check("storage write failure fails closed", writeCode === "storage_unavailable", writeCode);
  check("failed save is not queued", (await a.list()).every((row) => row.body.amount !== 7777));
  check("queue still works after the failed save", (await a.list()).some((row) => row.rowId === rowF.rowId));

  await a.close();
  await b.close();
  await dropDatabase();
  return { results };
}`;

const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-outbox-browser-"));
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

  await call("Page.navigate", { url: `http://127.0.0.1:${port}/__offline_outbox_harness` });
  await evaluate("document.readyState === 'complete' || document.readyState === 'interactive'");
  const report = await evaluate(`(${suite})()`);
  assert.ok(report && !report.fatal, report && report.fatal);
  const failed = report.results.filter(result => !result.pass);
  assert.deepEqual(failed, [], `failed outbox checks: ${JSON.stringify(failed, null, 2)}`);
  console.log(`PASS: real Chromium IndexedDB outbox — ${report.results.length}/${report.results.length} checks on ${DB_NAME}.`);
} finally {
  socket?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise(resolve => chrome.once("exit", resolve));
  }
  await server.close();
  await rm(chromeProfile, { recursive: true, force: true });
}
