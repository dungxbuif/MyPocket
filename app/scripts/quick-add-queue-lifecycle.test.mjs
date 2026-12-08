// Quick Add queue lifecycle: service contract + real Chromium recovery proof.
//
// Part 1 drives the lifecycle with injected runtime/clock/event/scheduler seams
// to prove wake, visibility, bounded retry, owner switch, logout hold and the
// "refresh only after a verified receipt" rule.
// Part 2 uses a disposable headless Chrome profile with the real IndexedDB
// outbox/read cache and the real runtime, proving restart recovery, logout hold
// plus cache purge, same-owner resume and two-owner isolation.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const waitFor = async (predicate, label, attempts = 400) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await predicate()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${label}`);
};

// ---------------------------------------------------------------------------
// Part 1: service contract (Vite SSR, no browser)
// ---------------------------------------------------------------------------
test("queue lifecycle wakes only a visible owner, schedules bounded retries and holds on logout", async () => {
  const ssr = await createServer({ root: appRoot, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const mod = await ssr.ssrLoadModule("/src/services/quickAddQueueLifecycle.ts");
    assert.equal(typeof mod.openQuickAddQueueLifecycle, "function");
    assert.equal(typeof mod.holdQuickAddOwnerAtAuthBoundary, "function");

    const events = () => {
      const listeners = new Map();
      return {
        visibilityState: "visible",
        listeners,
        addEventListener(type, listener) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(listener);
        },
        removeEventListener(type, listener) {
          listeners.get(type)?.delete(listener);
        },
        dispatch(type) {
          for (const listener of [...(listeners.get(type) ?? [])]) listener(new Event(type));
        },
        count(type) {
          return listeners.get(type)?.size ?? 0;
        },
      };
    };

    const windowSource = events();
    const documentSource = events();
    documentSource.visibilityState = "visible";
    let nextTimer = 1;
    const timers = new Map();
    const scheduler = {
      setTimeout(callback, delayMs) {
        const id = nextTimer++;
        timers.set(id, { callback, delayMs });
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    };
    const runTimer = async () => {
      const entry = [...timers.entries()][0];
      assert.ok(entry, "a retry timer should be scheduled");
      timers.delete(entry[0]);
      entry[1].callback();
      await flush();
    };

    let session = { ownerId: "owner-a", token: "token-a" };
    let clock = 1_000_000;
    const calls = { resume: 0, block: 0, drain: 0, close: 0 };
    let rows = [];
    let drainReports = [];
    const row = (state, nextAttemptAt = null) => ({
      rowId: `row-${state}-${Math.random()}`,
      operation: "transaction.create",
      idempotencyKey: crypto.randomUUID(),
      state,
      attemptCount: 1,
      nextAttemptAt,
      lastErrorCode: null,
      createdAt: clock,
      updatedAt: clock,
    });
    const runtime = {
      ownerId: "owner-a",
      async resumeAuth() { calls.resume += 1; },
      async blockAuth() { calls.block += 1; },
      async drain() {
        calls.drain += 1;
        return drainReports.shift() ?? { status: "drained", sent: 0, applied: 0 };
      },
      async listStatuses() { return rows; },
      async close() { calls.close += 1; },
    };

    const verified = [];
    const purged = [];
    const snapshots = [];
    const lifecycle = await mod.openQuickAddQueueLifecycle({
      ownerId: "owner-a",
      getSession: () => session,
      openRuntime: async () => runtime,
      purgeReadCache: async (ownerId) => { purged.push(ownerId); return 1; },
      window: windowSource,
      document: documentSource,
      scheduler,
      now: () => clock,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onVerified: (applied) => verified.push(applied),
    });

    rows = [
      row("pending"),
      row("retryWait", clock + 10_000),
      row("conflict"),
      row("rejected"),
      row("applied"),
    ];
    drainReports = [{ status: "waiting", sent: 0, applied: 0 }];
    await lifecycle.start();

    assert.equal(calls.resume, 1, "mount resumes a same-owner held queue");
    assert.equal(calls.drain, 1, "a visible mount performs an initial foreground drain");
    assert.equal(lifecycle.isListening(), true, "the online and visibility listeners are attached");
    assert.equal(windowSource.count("online"), 1);
    assert.equal(documentSource.count("visibilitychange"), 1);
    assert.equal(verified.length, 0, "a zero-applied drain never refreshes ledger data");
    const initial = lifecycle.getSnapshot();
    assert.equal(initial.pending, 2, "pending/retry rows are waiting, never saved");
    assert.equal(initial.conflict, 1);
    assert.equal(initial.rejected, 1);
    assert.equal(initial.blockedAuth, 0);
    assert.equal(initial.draining, false);
    assert.equal(timers.size, 1, "the earliest nextAttemptAt schedules one foreground retry");
    assert.equal([...timers.values()][0].delayMs, 10_000);

    drainReports = [{ status: "drained", sent: 1, applied: 2 }];
    windowSource.dispatch("online");
    await waitFor(() => calls.drain === 2, "the online wake to drain");
    assert.deepEqual(verified, [2], "only a verified receipt count triggers the ledger refresh");

    drainReports = [{ status: "waiting", sent: 0, applied: 0 }];
    documentSource.visibilityState = "hidden";
    documentSource.dispatch("visibilitychange");
    assert.equal(timers.size, 0, "a hidden page clears the retry timer");
    windowSource.dispatch("online");
    await flush();
    assert.equal(calls.drain, 2, "a hidden page never starts a write drain");

    rows = [row("retryWait", clock + 60 * 60_000)];
    documentSource.visibilityState = "visible";
    documentSource.dispatch("visibilitychange");
    await waitFor(() => calls.drain === 3, "the visible wake to drain");
    await flush();
    await flush();
    assert.equal(timers.size, 1, "a visible page schedules the persisted retry");
    assert.equal([...timers.values()][0].delayMs, 15 * 60_000, "the retry is bounded to 15 minutes");

    await runTimer();
    await waitFor(() => calls.drain === 4, "the scheduled retry to drain");
    await flush();
    await flush();
    await lifecycle.retryNow();
    assert.equal(calls.drain, 5, "manual retry drains the visible page");

    session = { ownerId: "owner-b", token: "token-b" };
    windowSource.dispatch("online");
    await flush();
    assert.equal(calls.drain, 5, "an owner switch never drains the old owner's queue");
    assert.equal(lifecycle.isListening(), false, "an owner switch removes every listener");
    assert.equal(timers.size, 0, "an owner switch clears the retry timer");

    session = { ownerId: "owner-a", token: "token-a" };
    const authCalls = { resume: 0, block: 0, drain: 0, close: 0 };
    const authRuntime = {
      ownerId: "owner-a",
      async resumeAuth() { authCalls.resume += 1; },
      async blockAuth() { authCalls.block += 1; },
      async drain() { authCalls.drain += 1; return { status: "drained", sent: 0, applied: 0 }; },
      async listStatuses() { return []; },
      async close() { authCalls.close += 1; },
    };
    const held = await mod.openQuickAddQueueLifecycle({
      ownerId: "owner-a",
      getSession: () => session,
      openRuntime: async () => authRuntime,
      purgeReadCache: async (ownerId) => { purged.push(ownerId); return 1; },
      window: windowSource,
      document: documentSource,
      scheduler,
      now: () => clock,
    });
    await held.start();
    await held.holdForAuthBoundary();
    assert.equal(authCalls.block, 1, "logout holds the owner's durable queue");
    assert.equal(authCalls.close, 1, "logout closes the owner's runtime");
    assert.deepEqual(purged, ["owner-a"], "logout purges only the old owner's read cache");
    assert.equal(held.isListening(), false, "logout removes every listener");
    assert.equal(timers.size, 0, "logout clears the retry timer");

    await lifecycle.close();
    assert.equal(calls.close, 1, "unmount closes the runtime");

    const pageSource = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
    assert.match(pageSource, /openQuickAddQueueLifecycle\(/, "the root page binds the owner lifecycle");
    assert.match(pageSource, /<QuickAddQueueStatus/, "the root page renders persistent queue status");
    assert.match(pageSource, /applied > 0 && !cancelled && readSession\(\)\?\.user\.id === ownerID/, "only verified receipts refresh the ledger");
    assert.match(pageSource, /holdQuickAddOwnerAtAuthBoundary\(previousOwnerID\)/, "an owner switch holds the old queue");
    assert.match(pageSource, /holdQuickAddOwnerAtAuthBoundary\(ownerID\)/, "logout holds the old queue");
    assert.match(pageSource, /error instanceof ApiError && error\.code === "NETWORK" && error\.status === 0/, "offline bootstrap accepts transport failure only");
    assert.match(pageSource, /storedSessionIsUnexpired\(storedSession\)/, "offline bootstrap requires an unexpired stored profile");
  } finally {
    await ssr.close();
  }
});

test("queue lifecycle reports unreadable storage instead of hiding the queue", async () => {
  const ssr = await createServer({ root: appRoot, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const { openQuickAddQueueLifecycle } = await ssr.ssrLoadModule("/src/services/quickAddQueueLifecycle.ts");
    const lifecycle = await openQuickAddQueueLifecycle({
      ownerId: "owner-a",
      getSession: () => ({ ownerId: "owner-a", token: "token-a" }),
      openRuntime: async () => ({
        ownerId: "owner-a",
        resumeAuth: async () => { throw new Error("IndexedDB unavailable"); },
        close: async () => undefined,
      }),
      window: null,
      document: null,
    });
    await lifecycle.start();
    assert.equal(lifecycle.getSnapshot().storageFailed, true);
    assert.equal(lifecycle.isListening(), false);
    await lifecycle.close();
  } finally {
    await ssr.close();
  }
});

// ---------------------------------------------------------------------------
// Part 2: disposable Chromium + real IndexedDB
// ---------------------------------------------------------------------------
const HARNESS_SOURCE = String.raw`
window.__h = {};
`;

const harnessPlugin = {
  name: "quick-add-queue-lifecycle-harness",
  resolveId(id) {
    if (id === "virtual:quick-add-queue-lifecycle") return "\0virtual:quick-add-queue-lifecycle";
    return null;
  },
  load(id) {
    if (id === "\0virtual:quick-add-queue-lifecycle") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use("/__quick_add_queue_lifecycle", (_request, response) => {
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><html><head><meta charset='utf-8'><title>queue lifecycle</title></head><body></body></html>");
    });
  },
};

test("real Chromium IndexedDB recovers after restart, holds on logout and isolates owners", { timeout: 180_000 }, async () => {
  const server = await createServer({
    root: appRoot,
    configFile: path.join(appRoot, "vite.config.ts"),
    plugins: [harnessPlugin],
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-queue-lifecycle-"));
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

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/__quick_add_queue_lifecycle` });
    await waitFor(async () => (await evaluate("document.readyState")) !== "loading", "the harness page");

    const report = await evaluate(`(async () => {
      const results = [];
      const check = (name, pass, detail) => results.push({ name, pass: pass === true, detail: detail === undefined ? null : detail });
      const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
      const waitFor = async (predicate, label) => {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          if (await predicate()) return;
          await tick(0);
        }
        throw new Error("timed out waiting for " + label);
      };
      const dropDb = (name) => new Promise((resolve) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve(true);
        request.onerror = () => resolve(false);
        request.onblocked = () => resolve("blocked");
      });
      const openDb = (name) => new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const requestValue = (request) => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const rowsFor = async () => {
        const db = await openDb("mypocket.offline.outbox");
        try {
          const tx = db.transaction("intents", "readonly");
          return await requestValue(tx.objectStore("intents").getAll());
        } finally { db.close(); }
      };
      const eventSource = (visible) => {
        const listeners = new Map();
        return {
          visibilityState: visible ? "visible" : "hidden",
          addEventListener(type, listener) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(listener);
          },
          removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
          dispatch(type) { for (const listener of [...(listeners.get(type) || [])]) listener(new Event(type)); },
          count(type) { return (listeners.get(type) || new Set()).size; },
        };
      };
      const scheduler = () => {
        let id = 0;
        const timers = new Map();
        return {
          timers,
          setTimeout(callback, delayMs) { id += 1; timers.set(id, { callback, delayMs }); return id; },
          clearTimeout(handle) { timers.delete(handle); },
        };
      };

      const runtimeMod = await import("/src/services/quickAddOfflineRuntime.ts");
      const lifecycleMod = await import("/src/services/quickAddQueueLifecycle.ts");
      const cacheMod = await import("/src/services/quickAddReadCache.ts");
      check("lifecycle exports its opener", typeof lifecycleMod.openQuickAddQueueLifecycle === "function");
      check("lifecycle exports the account-boundary hold", typeof lifecycleMod.holdQuickAddOwnerAtAuthBoundary === "function");

      try { await dropDb("mypocket.offline.outbox"); await dropDb("mypocket.quickadd.readcache"); }
      catch (error) { return { fatal: "cleanup failed: " + String(error) }; }

      const OWNER_A = "owner-a";
      const OWNER_B = "owner-b";
      const SESSION_A = { ownerId: OWNER_A, token: "token-a" };
      const SESSION_B = { ownerId: OWNER_B, token: "token-b" };
      let session = SESSION_A;
      let clock = 2_000_000;
      const creates = [];
      const mutations = new Map();
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      const fetchImpl = async (url, init = {}) => {
        const target = String(url);
        const headers = new Headers(init.headers || {});
        if (target.endsWith("/api/v1/sync/capabilities")) {
          return json({ data: {
            contract_version: 1,
            enabled: true,
            operations: ["transaction.create", "transfer.create"],
            receipt_metadata: "/meta/mutation",
            idempotency_key_required_for_offline: true,
            transaction_create_context: "explicit_travel_v1",
          } });
        }
        const body = JSON.parse(init.body);
        const key = headers.get("Idempotency-Key");
        creates.push({ target, key, auth: headers.get("Authorization"), body: init.body });
        const replayed = (mutations.get(key) || 0) > 0;
        if (!replayed) mutations.set(key, 1);
        return json({
          data: {
            id: "tx-" + key,
            owner_id: session ? session.ownerId : OWNER_A,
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
          },
          meta: { mutation: { operation: "transaction.create", idempotency_key: key, status: "applied", replayed } },
        }, replayed ? 200 : 201);
      };
      const body = { wallet_id: "wallet-a", category_id: "category-a", jar_id: null, travel_event_id: null, type: "expense", amount: 12000, occurred_at: "2026-12-08T03:00:00Z", note: "queue lifecycle", included_in_reports: true, auto_link_travel: false };
      const openRuntime = (ownerId) => runtimeMod.openQuickAddOfflineRuntime({
        ownerId,
        origin: "https://api.example.com",
        apiBaseUrl: "https://api.example.com",
        getSession: () => session,
        fetchImpl,
        now: () => clock,
        jitter: () => 0,
        leaseDurationMs: 60000,
      });

      // 1. Restart recovery: a row enqueued by a closed runtime is sent by a
      // freshly opened lifecycle, and only that verified receipt refreshes.
      const enqueueRuntime = await openRuntime(OWNER_A);
      const keyA = crypto.randomUUID();
      const first = await enqueueRuntime.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyA, body });
      await enqueueRuntime.close();
      check("the intent is durable before the restart", (await rowsFor()).length === 1);

      const windowA = eventSource(true);
      const documentA = eventSource(true);
      const schedulerA = scheduler();
      let verifiedA = 0;
      const lifecycleA = await lifecycleMod.openQuickAddQueueLifecycle({
        ownerId: OWNER_A,
        getSession: () => session,
        openRuntime,
        window: windowA,
        document: documentA,
        scheduler: schedulerA,
        now: () => clock,
        onVerified: (applied) => { verifiedA += applied; },
      });
      await lifecycleA.start();
      await waitFor(async () => creates.length === 1, "the restarted lifecycle to drain the durable row");
      const recoveredRows = await rowsFor();
      check("restart recovery sends the keyed POST", creates[0].key === keyA && creates[0].auth === "Bearer token-a");
      check("restart recovery settles applied only after the receipt", recoveredRows[0].state === "applied", recoveredRows[0].state);
      check("a verified receipt refreshes ledger data exactly once", verifiedA === 1, verifiedA);
      check("the mounted lifecycle listens for a visible online wake", windowA.count("online") === 1 && documentA.count("visibilitychange") === 1);
      await lifecycleA.close();
      check("closing the lifecycle removes its listeners", windowA.count("online") === 0 && documentA.count("visibilitychange") === 0);

      // 2. Online wake while visible drains; hidden does not.
      const runtimeWake = await openRuntime(OWNER_A);
      const keyWake = crypto.randomUUID();
      await runtimeWake.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyWake, body: { ...body, amount: 13000 } });
      await runtimeWake.close();
      const windowWake = eventSource(true);
      const documentWake = eventSource(true);
      const schedulerWake = scheduler();
      let verifiedWake = 0;
      const wakeLifecycle = await lifecycleMod.openQuickAddQueueLifecycle({
        ownerId: OWNER_A,
        getSession: () => session,
        openRuntime,
        window: windowWake,
        document: documentWake,
        scheduler: schedulerWake,
        now: () => clock,
        onVerified: (applied) => { verifiedWake += applied; },
      });
      await wakeLifecycle.start();
      await waitFor(async () => creates.length === 2, "the initial visible drain");
      const keyOnline = crypto.randomUUID();
      const runtimeOnline = await openRuntime(OWNER_A);
      await runtimeOnline.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyOnline, body: { ...body, amount: 14000 } });
      await runtimeOnline.close();
      windowWake.dispatch("online");
      await waitFor(async () => creates.length === 3, "the online wake to drain");
      check("online wake sends the new keyed intent", creates[2].key === keyOnline);
      check("online wake verifies one receipt", verifiedWake === 2, verifiedWake);

      const keyHidden = crypto.randomUUID();
      const runtimeHidden = await openRuntime(OWNER_A);
      await runtimeHidden.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyHidden, body: { ...body, amount: 15000 } });
      await runtimeHidden.close();
      documentWake.visibilityState = "hidden";
      documentWake.dispatch("visibilitychange");
      windowWake.dispatch("online");
      await tick(50);
      check("a hidden page never wakes a write", creates.length === 3, creates.length);
      documentWake.visibilityState = "visible";
      documentWake.dispatch("visibilitychange");
      await waitFor(async () => creates.length === 4, "the visible wake to drain");
      check("a visible foreground wake drains the held intent", creates[3].key === keyHidden);
      await wakeLifecycle.close();

      // 3. Logout holds the old owner's queue and purges only its read cache.
      const cacheA = await cacheMod.openQuickAddReadCache({ ownerId: OWNER_A, origin: "https://api.example.com" });
      await cacheA.save("wallets", [{ id: "wallet-a", name: "Tiền mặt", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }], clock);
      await cacheA.close();
      const cacheB = await cacheMod.openQuickAddReadCache({ ownerId: OWNER_B, origin: "https://api.example.com" });
      await cacheB.save("wallets", [{ id: "wallet-b", name: "Ví B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }], clock);
      await cacheB.close();

      const runtimeHold = await openRuntime(OWNER_A);
      const keyHold = crypto.randomUUID();
      await runtimeHold.enqueueCreate({ operation: "transaction.create", idempotencyKey: keyHold, body: { ...body, amount: 16000 } });
      await runtimeHold.close();
      session = null;
      await lifecycleMod.holdQuickAddOwnerAtAuthBoundary(OWNER_A, { origin: "https://api.example.com", now: () => clock });
      check("logout holds the old owner's pending row", (await rowsFor()).find((row) => row.idempotencyKey === keyHold).state === "blockedAuth");
      const cacheAfterHold = await cacheMod.openQuickAddReadCache({ ownerId: OWNER_A, origin: "https://api.example.com" });
      check("logout purges the old owner's read snapshot", (await cacheAfterHold.load("wallets")) === null);
      await cacheAfterHold.close();
      const cacheBAfter = await cacheMod.openQuickAddReadCache({ ownerId: OWNER_B, origin: "https://api.example.com" });
      check("logout leaves another owner's cache intact", (await cacheBAfter.load("wallets"))?.data?.[0]?.id === "wallet-b");
      await cacheBAfter.close();

      // 4. A same-owner restart resumes the held row; a different owner sees nothing.
      session = SESSION_B;
      const createsBeforeB = creates.length;
      const lifecycleB = await lifecycleMod.openQuickAddQueueLifecycle({
        ownerId: OWNER_B,
        getSession: () => session,
        openRuntime,
        window: eventSource(true),
        document: eventSource(true),
        scheduler: scheduler(),
        now: () => clock,
      });
      await lifecycleB.start();
      check("another owner starts with an empty queue", lifecycleB.getSnapshot().pending === 0 && lifecycleB.getSnapshot().blockedAuth === 0);
      check("another owner cannot send the old owner's row", creates.length === createsBeforeB);
      await lifecycleB.close();

      session = SESSION_A;
      const lifecycleResume = await lifecycleMod.openQuickAddQueueLifecycle({
        ownerId: OWNER_A,
        getSession: () => session,
        openRuntime,
        window: eventSource(true),
        document: eventSource(true),
        scheduler: scheduler(),
        now: () => clock,
      });
      await lifecycleResume.start();
      await waitFor(async () => creates.length === createsBeforeB + 1, "the same-owner resume to drain");
      const heldRow = (await rowsFor()).find((row) => row.idempotencyKey === keyHold);
      check("the same owner resumes and verifies the held row", heldRow.state === "applied", heldRow.state);
      check("the resumed POST keeps the frozen key", creates[creates.length - 1].key === keyHold);
      await lifecycleResume.close();

      try { await dropDb("mypocket.offline.outbox"); await dropDb("mypocket.quickadd.readcache"); }
      catch (error) { check("database cleanup", false, String(error)); }
      return { results };
    })()`);

    assert.ok(report && !report.fatal, report && report.fatal);
    const failed = report.results.filter(result => !result.pass);
    assert.deepEqual(failed, [], `failed queue lifecycle checks: ${JSON.stringify(failed, null, 2)}`);
    console.log(`PASS: real Chromium Quick Add queue lifecycle — ${report.results.length}/${report.results.length} checks.`);
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise(resolve => chrome.once("exit", resolve));
    }
    await server.close();
    await rm(chromeProfile, { recursive: true, force: true });
  }
});
