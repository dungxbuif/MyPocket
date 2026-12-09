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
