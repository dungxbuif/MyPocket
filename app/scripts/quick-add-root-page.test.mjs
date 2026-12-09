// Quick Add ROOT-PAGE offline lifecycle acceptance proof.
//
// Drives the real FinancePrototypePage through the real TanStack router at
// "/" in a disposable headless Chromium profile against real IndexedDB
// (outbox + read cache). The disposable "API" is a fetch stub installed before
// the page boots; it owns per-owner fixtures, a keyed commit ledger and
// capability/receipt shapes, so every claim below is behavioral: DOM text,
// network calls actually made, and durable row states — never source text.
//
// Gates proven on the actual root page:
// 1. Valid stored-auth bootstrap (online): the page authenticates from the
//    stored session and paints the owner's server data.
// 2. Offline queue: a Save that cannot reach the server stays queued while
//    the sheet remains OPEN, and the page-level persistent queue card appears.
// 3. Closing the sheet preserves the durable row and the queue card.
// 4. The page-owned foreground retry timer (real elapsed 30s backoff) drains:
//    fresh no-store capability check + keyed POST + verified receipt settle
//    `applied`, remove the card, and refresh the visible ledger.
// 5. Logout holds the old owner's queue (blockedAuth) and purges its Quick Add
//    read snapshot; the auth gate returns and the session is cleared.
// 6. Different-owner login (real password form -> /api/v1/login) sees an
//    empty queue, never sends the old owner's rows, and sees only its own
//    server data.
// 7. Same-owner login resume: the held intent recovers through the login
//    bootstrap and settles through a fresh keyed POST.
// 8. Full document RESTART (page reload) keeps the queued intent; the offline
//    bootstrap paints the stored unexpired profile and the queue card; an
//    `online` wake then settles the intent and refreshes the ledger.
//
// Simulate-time seam (disclosed): before the final online wake the persisted
// `nextAttemptAt` of the restart intent is expired via a direct IndexedDB
// write (same seam the form test uses), because the real backoff window was
// started in the previous document. Everything else — capability check,
// POST, receipt validation, card, ledger refresh, owner isolation, logout
// hold — runs through production code paths.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const waitFor = async (probe, label, timeout = 15_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

const waitForNot = async (probe, label, timeout = 15_000) =>
  waitFor(async () => !(await probe()), label, timeout);

// The harness page served at "/". The app itself renders into #root.
const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>quick add root page</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:quick-add-root-page'></script></body></html>`;

const harnessPlugin = {
  name: "quick-add-root-page-harness",
  resolveId(id) {
    if (id === "virtual:quick-add-root-page") return "\0virtual:quick-add-root-page";
    return null;
  },
  load(id) {
    if (id === "\0virtual:quick-add-root-page") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url === "/" || request.url.startsWith("/?") || request.url.startsWith("/transactions?")) {
        response.statusCode = 200;
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(HARNESS_HTML);
        return;
      }
      next();
    });
  },
};

// The browser-side harness: installs the disposable API and the stored
// session BEFORE the real router boots, then renders the real root page.
// Only synthetic fixture identities are used; no real credentials exist here.
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { openQuickAddReadCache } from "/src/services/quickAddReadCache.ts";
import { openOfflineOutbox } from "/src/services/offlineOutbox.ts";

const SESSION_KEY = "mypocket.auth.session.v1";
const OUTBOX_DB = "mypocket.offline.outbox";
const CACHE_DB = "mypocket.quickadd.readcache";
const TOKEN_PREFIX = "Bearer token-";

const params = new URLSearchParams(location.search);
const state = {
  mode: params.get("net") === "offline" ? "offline" : "online",
  creates: [],
  capabilities: [],
  ledgerGets: 0,
  logins: [],
  commits: {},
  profiles: [],
  console: [],
};

function profileFor(id) {
  return {
    id: id,
    name: id === "owner-a" ? "Chủ A" : "Chủ B",
    email: id + "@example.test",
    timezone: "Asia/Ho_Chi_Minh",
    timezone_confirmed: true,
    created_at: "2026-01-01T00:00:00Z",
  };
}

const OWNERS = {
  "owner-a": {
    email: "owner-a@example.test",
    wallets: [
      { id: "wallet-a", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 250000, is_in_total: true, description: null },
      { id: "wallet-a2", name: "Ngân hàng A", type: "basic", currency: "VND", opening_balance: 50000, current_balance: 80000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "category-a", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê", system_key: null, icon_key: "coffee", is_system: false, is_active: true, wallet_ids: ["wallet-a", "wallet-a2"] },
    ],
    travel: [
      { id: "trip-a", owner_id: "owner-a", name: "Đà Lạt", context: null, wallet_id: null, starts_on: null, ends_on: null, completed_at: null, active: true, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" },
    ],
    ledger: [],
  },
  "owner-b": {
    email: "owner-b@example.test",
    wallets: [
      { id: "wallet-b", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "category-b", owner_id: null, parent_id: null, kind: "expense", name: "Tiện ích B", system_key: null, icon_key: "tools", is_system: false, is_active: true, wallet_ids: ["wallet-b"] },
    ],
    travel: [],
    ledger: [],
  },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const openDb = (name) => new Promise((resolve, reject) => {
  const request = indexedDB.open(name);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("blocked opening " + name));
});
const requestValue = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const writeStoredSession = () => {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    token: "token-owner-a",
    user: profileFor("owner-a"),
    expiresAt: "2027-06-01T00:00:00Z",
    refreshToken: "refresh-owner-a",
    refreshExpiresAt: "2027-06-01T00:00:00Z",
  }));
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

// The disposable API. Same-origin relative requests, exactly like production.
window.fetch = async function (input, init = {}) {
  const target = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  if (state.mode === "offline") throw new TypeError("simulated offline transport");
  const auth = headers.get("Authorization");
  const owner = auth && auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : null;

  if (target === "/api/v1/login") {
    const body = init.body ? JSON.parse(init.body) : {};
    const id = body.email === OWNERS["owner-a"].email ? "owner-a" : body.email === OWNERS["owner-b"].email ? "owner-b" : "";
    if (!id) return json({ error: "email hoặc mật khẩu không đúng" }, 401);
    state.logins.push(id);
    return json({
      token: "token-" + id,
      expires_at: "2027-06-01T00:00:00Z",
      refresh_token: "refresh-" + id,
      refresh_expires_at: "2027-06-01T00:00:00Z",
      user: profileFor(id),
    });
  }
  if (!owner || !OWNERS[owner]) return json({ error: "unauthorized" }, 401);
  const account = OWNERS[owner];

  if (target === "/api/v1/auth/profile") { state.profiles.push(owner); return json({ data: profileFor(owner) }); }
  if (target === "/api/v1/home") return json({ data: { greeting: "Chào " + (owner === "owner-a" ? "Chủ A" : "Chủ B"), stats: { wallet_count: account.wallets.length, notes_count: 0 }, notice: "" } });
  if (target === "/api/v1/sync/capabilities") {
    state.capabilities.push({ cache: headers.get("Cache-Control"), auth });
    return json({ data: {
      contract_version: 1,
      enabled: true,
      operations: ["transaction.create", "transfer.create", "transaction.delete"],
      receipt_metadata: "/meta/mutation",
      idempotency_key_required_for_offline: true,
      transaction_create_context: "explicit_travel_v1",
      client_ids: true,
      versioned_writes: true,
    } });
  }
  if (method === "GET") {
    if (target === "/api/v1/wallets") return json({ data: account.wallets });
    if (target === "/api/v1/categories") return json({ data: account.categories });
    if (target === "/api/v1/travel/events") return json({ data: account.travel });
    if (target === "/api/v1/transactions") { state.ledgerGets += 1; return json({ data: account.ledger }); }
    if (target.startsWith("/api/v1/jars")) return json({ error: "not_found" }, 404);
    if (target === "/api/v1/reports/insider") return json({ error: "not_found" }, 404);
    if (target.startsWith("/api/v1/months/")) {
      const month = decodeURIComponent(target.slice("/api/v1/months/".length));
      return json({ data: { month, timezone: "Asia/Ho_Chi_Minh", start_at: "2026-12-01T00:00:00Z", next_start_at: "2027-01-01T00:00:00Z", is_current: false, is_complete: false, income: 0, expense: 0, net: 0, transaction_count: 0, categories: [], note: "", calculated_at: "2026-12-08T00:00:00Z" } });
    }
    return json({ data: [] });
  }
  if (target === "/api/v1/transactions") {
    const key = headers.get("Idempotency-Key");
    const body = JSON.parse(init.body);
    const idempotent = typeof key === "string" && key.length > 0;
    if (!idempotent) return json({ error: "missing idempotency key" }, 400);
    state.creates.push({ target, key, auth, body: init.body });
    state.commits[key] = (state.commits[key] || 0) + 1;
    const replayed = state.commits[key] > 1;
    const row = {
      id: body.id ?? "tx-" + key,
      owner_id: owner,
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
    };
    account.ledger.push(row);
    return json({ data: row, meta: { mutation: { operation: "transaction.create", idempotency_key: key, status: "applied", replayed } } }, replayed ? 200 : 201);
  }
  return json({ error: "unsupported" }, 404);
};

window.__h = {
  text() { return document.body.innerText; },
  config() {
    return {
      mode: state.mode,
      creates: state.creates,
      capabilities: state.capabilities,
      ledgerGets: state.ledgerGets,
      logins: state.logins,
      commits: state.commits,
      profiles: state.profiles,
      sessionOwner: window.__h.sessionOwner(),
      console: state.console,
    };
  },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  setMode(mode) { state.mode = mode; return state.mode; },
  wake() { window.dispatchEvent(new Event("online")); return true; },
  clickText(label) {
    const buttons = [...document.querySelectorAll("button")].filter((item) => (item.textContent || "").trim() === label);
    if (buttons.length === 0) throw new Error("button not found: " + label);
    buttons[0].click();
    return buttons.length;
  },
  clickContaining(text) {
    const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").includes(text));
    if (!button) throw new Error("button containing text not found: " + text);
    button.click();
    return true;
  },
  clickAria(label) {
    const matches = [...document.querySelectorAll("button, [role=button], a")].filter((item) => item.getAttribute("aria-label") === label);
    if (matches.length === 0) throw new Error("aria control not found: " + label);
    matches[0].click();
    return matches.length;
  },
  setInput(label, value) {
    const input = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    if (!input) throw new Error("input not found: " + label);
    const setter = Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  pickTravel(id) {
    const select = document.querySelector("select[aria-label=" + JSON.stringify("Chọn chuyến đi") + "]");
    if (!select) throw new Error("travel selector not found");
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(select, id);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select.value;
  },
  travelValue() {
    const select = document.querySelector("select[aria-label=" + JSON.stringify("Chọn chuyến đi") + "]");
    return select ? select.value : null;
  },
  async rows() {
    const db = await openDb(OUTBOX_DB);
    try {
      if (!db.objectStoreNames.contains("intents")) return [];
      return await requestValue(db.transaction("intents", "readonly").objectStore("intents").getAll());
    } finally { db.close(); }
  },
  async rowState(key) {
    const all = await window.__h.rows();
    return all.find((row) => row.idempotencyKey === key)?.state ?? null;
  },
  async cacheRecord(owner, resource) {
    const db = await openDb(CACHE_DB);
    try {
      return await requestValue(db.transaction("entries", "readonly").objectStore("entries").get(JSON.stringify([location.origin, owner, resource])));
    } finally { db.close(); }
  },
  async seedLedgerCache() {
    const cache = await openQuickAddReadCache({ ownerId: "owner-a" });
    try {
      await cache.save("transactions", [{
        id: "tx-cached-edit", owner_id: "owner-a", wallet_id: "wallet-a",
        category_id: "category-a", type: "expense", amount: 19000,
        occurred_at: new Date().toISOString(), note: "Sửa từ sổ lưu ngoại tuyến",
        included_in_reports: true, transfer_id: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        version: 4,
      }, {
        id: "tx-cached-conflict", owner_id: "owner-a", wallet_id: "wallet-a",
        category_id: "category-a", type: "expense", amount: 11000,
        occurred_at: new Date().toISOString(), note: "Bản server xung đột",
        included_in_reports: true, transfer_id: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        version: 4,
      }, {
        id: "tx-cached-pending", owner_id: "owner-a", wallet_id: "wallet-a",
        category_id: "category-a", type: "expense", amount: 12000,
        occurred_at: new Date().toISOString(), note: "Bản gốc chờ",
        included_in_reports: true, transfer_id: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        version: 4,
      }]);
    } finally { await cache.close(); }
    return true;
  },
  async seedQueueMutations() {
    const outbox = await openOfflineOutbox({ ownerId: "owner-a" });
    const body = (note, amount) => ({
      wallet_id: "wallet-a", category_id: "category-a", jar_id: null,
      type: "expense", amount, occurred_at: new Date().toISOString(),
      included_in_reports: true, note, expected_version: 4,
    });
    try {
      const conflict = await outbox.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "tx-cached-conflict", body: body("Sửa bị xung đột", 13000) });
      const claim = await outbox.claimNext();
      await outbox.settle({ rowId: conflict.rowId, leaseId: claim.leaseId, outcome: { type: "conflict", errorCode: "VERSION_CONFLICT" } });
      const pending = await outbox.enqueue({ operation: "transaction.update", idempotencyKey: crypto.randomUUID(), targetId: "tx-cached-pending", body: body("Sửa đang chờ", 29000) });
      return { conflict: conflict.idempotencyKey, pending: pending.idempotencyKey };
    } finally { await outbox.close(); }
  },
  async seedUnsentCreate() {
    const outbox = await openOfflineOutbox({ ownerId: "owner-a" });
    try {
      const row = await outbox.enqueue({
        operation: "transaction.create", idempotencyKey: crypto.randomUUID(),
        body: { wallet_id: "wallet-a", category_id: "category-a", jar_id: null,
          type: "expense", amount: 17000, occurred_at: new Date().toISOString(),
          included_in_reports: true, travel_event_id: null, note: "Tạo chưa gửi" },
      });
      return row.idempotencyKey;
    } finally { await outbox.close(); }
  },
  async makeRetryReady(key) {
    const db = await openDb(OUTBOX_DB);
    try {
      const tx = db.transaction("intents", "readwrite");
      const store = tx.objectStore("intents");
      const all = await requestValue(store.getAll());
      for (const row of all) {
        if (row.idempotencyKey !== key) continue;
        store.put({ ...row, state: "pending", nextAttemptAt: null, leaseId: null, leaseExpiresAt: null });
      }
      await new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); tx.onerror = () => reject(tx.error); });
      return true;
    } finally { db.close(); }
  },
};

// The stored session IS the production bootstrap input for this page.
writeStoredSession();
const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

test("root page quick add offline lifecycle: stored bootstrap, queue card, wake settle, logout hold, owner isolation, restart recovery", { timeout: 300_000 }, async () => {
  const server = await createServer({
    root: appRoot,
    configFile: path.join(appRoot, "vite.config.ts"),
    plugins: [harnessPlugin],
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-quick-add-root-page-"));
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
    const text = () => evaluate("window.__h.text()");
    const config = () => evaluate("window.__h.config()");
    const rows = () => evaluate("window.__h.rows()");

    // Document 1: boots online with a stored owner-a session.
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/?net=online` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the root harness to load");

    const QUEUE_TITLE = "Hàng đợi Quick Add";
    const PENDING_1 = "1 giao dịch đang chờ đồng bộ";
    const hasText = async (needle) => (await text()).includes(needle);

    // ------------------------------------------------------------------
    // Phase 1 — valid stored-auth bootstrap (document 1, online).
    // ------------------------------------------------------------------
    await waitFor(() => hasText("Tổng số dư"), "the authenticated shell");
    await waitFor(() => hasText("Tiền mặt A"), "the stored owner's server data");
    const bootText = await text();
    assert.ok(!bootText.includes("Đăng nhập bằng email"), "a stored session must skip the login gate");
    assert.ok(bootText.includes("Tiền mặt A"), "the stored owner's server data paints");
    assert.ok(!bootText.includes(QUEUE_TITLE), "no queue card on a clean bootstrap");
    const bootConfig = await config();
    assert.ok(bootConfig.profiles.some((owner) => owner === "owner-a"), "bootstrap used the stored Bearer");
    assert.equal(bootConfig.creates.length, 0, "bootstrap performs no financial write");

    // Seed owner-a's Quick Add read cache through a real online sheet open.
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => hasText("Chọn nhóm"), "the online sheet to paint");
    await waitFor(async () => {
      const cached = await evaluate("window.__h.cacheRecord('owner-a','wallets')");
      return !!cached && cached.data && cached.data.length === 2;
    }, "the successful GET snapshot to be saved");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-a", "the sole trip is visibly preselected");
    await evaluate("window.__h.clickText('Hủy')");
    await waitForNot(() => hasText("Chọn nhóm"), "the sheet to close");
    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(async () => (await evaluate("window.__h.cacheRecord('owner-a','transactions')"))?.data?.length === 0, "the authenticated empty ledger cache to be saved");
    await evaluate("window.__h.clickText('Tổng quan')");

    // ------------------------------------------------------------------
    // Phase 2 — offline queue: the sheet stays OPEN, the card appears and
    // the intent is durable with zero POSTs.
    // ------------------------------------------------------------------
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => hasText("dữ liệu lưu gần nhất"), "a cached offline paint");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-a");
    await evaluate("window.__h.setInput('Số tiền', '45000')");
    await evaluate("window.__h.setInput('Ghi chú', 'Phở bò')");
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(() => hasText("đang chờ đồng bộ"), "the queued status in the open sheet");
    assert.ok(await hasText(QUEUE_TITLE), "the page queue card is visible while the sheet is open");
    assert.ok(await hasText(PENDING_1), "the card reports one waiting intent");
    const queuedRows = await rows();
    assert.equal(queuedRows.length, 1, "the offline intent is durable in IndexedDB");
    const key1 = queuedRows[0].idempotencyKey;
    assert.match(key1, UUID_PATTERN, "the intent carries a UUID key");
    assert.match(queuedRows[0].body.id, UUID_PATTERN, "the ordinary create freezes a client row ID");
    assert.equal(queuedRows[0].state, "retryWait", "an unreachable server holds the row for retry");
    assert.equal(queuedRows[0].body.travel_event_id, "trip-a", "the trip choice is frozen");
    assert.equal(queuedRows[0].body.auto_link_travel, false, "replay never re-links travel");
    const offlineConfig = await config();
    assert.equal(offlineConfig.creates.length, 0, "the offline save never posts a keyless fallback");
    assert.ok((await text()).includes("chưa được máy chủ xác nhận"), "queued copy never claims saved");

    // ------------------------------------------------------------------
    // Phase 3 — closing the sheet preserves the durable row and the card.
    // ------------------------------------------------------------------
    await evaluate("window.__h.clickText('Hủy')");
    await waitForNot(() => hasText("Chọn nhóm"), "the sheet to close after queueing");
    assert.ok(await hasText(QUEUE_TITLE), "the queue card survives the sheet close");
    assert.ok(await hasText(PENDING_1));
    assert.equal((await rows()).length, 1, "closing the sheet keeps the durable intent");
    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(() => hasText("Thay đổi giao dịch đang chờ đồng bộ"), "the provisional create in the cached ledger");
    assert.ok(await hasText("Phở bò"), "the provisional row keeps the queued note");
    assert.ok(await hasText("Tiền ra"), "the provisional row contributes to a labeled period total");
    await evaluate("window.__h.clickText('Tổng quan')");

    // ------------------------------------------------------------------
    // Phase 4 — the page-owned foreground retry timer (the REAL persisted
    // ~30s backoff elapses) drains: fresh no-store capability check, keyed
    // POST, verified receipt, card removal and a visible ledger refresh.
    // No manual wake or retry is used in this phase.
    // ------------------------------------------------------------------
    const preWakeConfig = await config();
    assert.equal(preWakeConfig.creates.length, 0, "nothing was sent while offline");
    await evaluate("window.__h.setMode('online')");
    try {
      await waitForNot(() => hasText(QUEUE_TITLE), "the scheduled retry timer to settle the queue", 60_000);
    } catch (error) {
      console.error("ROOT CREATE DEBUG", JSON.stringify({ rows: await rows(), config: await config(), body: (await text()).slice(0, 800) }));
      throw error;
    }
    const settled = await config();
    assert.equal(settled.creates.length, 1, "the retry sends exactly one POST");
    assert.equal(settled.creates[0].auth, "Bearer token-owner-a");
    assert.equal(settled.creates[0].key, key1, "the POST reuses the frozen UUID");
    const settledBody = JSON.parse(settled.creates[0].body);
    assert.equal(settledBody.amount, 45000);
    assert.equal(settledBody.wallet_id, "wallet-a");
    assert.equal(settledBody.category_id, "category-a");
    assert.equal(settledBody.note, "Phở bò");
    assert.equal(settledBody.travel_event_id, "trip-a");
    assert.equal(settledBody.auto_link_travel, false);
    assert.ok(settled.capabilities.some((entry) => entry.cache === "no-store" && entry.auth === "Bearer token-owner-a"),
      "a fresh no-store capability check precedes the send");
    const appliedRows = await rows();
    assert.equal(appliedRows.length, 1);
    assert.equal(appliedRows[0].state, "applied", "only a validated receipt settles applied");
    assert.equal(settled.commits[key1], 1, "one ledger mutation only");
    assert.ok(settled.ledgerGets >= preWakeConfig.ledgerGets + 1, "verified receipts refresh the ledger view");
    await waitFor(() => hasText("Phở bò"), "the refreshed overview shows the committed note");

    // ------------------------------------------------------------------
    // Phase 5 — a second offline queue, then logout holds it and purges the
    // old owner's read snapshot.
    // ------------------------------------------------------------------
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => hasText("dữ liệu lưu gần nhất"), "a cached paint for the second offline save");
    await evaluate("window.__h.setInput('Số tiền', '61000')");
    await evaluate("window.__h.setInput('Ghi chú', 'Trà tán')");
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(() => hasText("đang chờ đồng bộ"), "the second queued status");
    assert.ok(await hasText(QUEUE_TITLE) && await hasText(PENDING_1));
    const secondRows = await rows();
    assert.equal(secondRows.length, 2, "two durable intents");
    const key2 = secondRows.find((row) => row.body.note === "Trà tán").idempotencyKey;
    assert.notEqual(key2, key1);
    await evaluate("window.__h.clickText('Hủy')");
    await waitForNot(() => hasText("Chọn nhóm"), "the sheet to close before logout");
    await evaluate("window.__h.clickText('Tài khoản')");
    await waitFor(() => hasText("Đăng xuất"), "the account panel");
    await evaluate("window.__h.clickText('Đăng xuất')");
    await waitFor(() => hasText("Đăng nhập bằng email và mật khẩu"), "the auth gate after logout");
    assert.equal(await evaluate("window.__h.sessionOwner()"), null, "logout clears the session");
    const heldRows = await rows();
    assert.equal(heldRows.find((row) => row.idempotencyKey === key1).state, "applied", "the terminal row is untouched");
    assert.equal(heldRows.find((row) => row.idempotencyKey === key2).state, "blockedAuth", "logout holds the waiting row");
    assert.equal(await evaluate("window.__h.cacheRecord('owner-a','wallets')"), undefined, "logout purges the old owner's read snapshot");
    const loggedOutConfig = await config();
    assert.equal(loggedOutConfig.creates.length, 1, "logout never sends the held row");

    // ------------------------------------------------------------------
    // Phase 6 — a different owner logs in through the REAL password form.
    // It must see an empty queue, only its own server data, and must never
    // send or release the previous owner's rows.
    // ------------------------------------------------------------------
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.setInput('Email', 'owner-b@example.test')");
    await evaluate("window.__h.setInput('Mật khẩu', 'khong-phai-mat-khau-that')");
    await evaluate("window.__h.clickText('Đăng nhập')");
    await waitFor(async () => {
      const next = await text();
      return !next.includes("Đăng nhập bằng email") && next.includes("Tổng quan");
    }, "owner B's authenticated shell after the real login", 30_000);
    await evaluate("window.__h.clickText('Tổng quan')");
    await waitFor(() => hasText("Ví của Chủ B"), "owner B's own data to paint", 30_000);
    const ownerBText = await text();
    assert.ok(!ownerBText.includes("Tiền mặt A"), "owner B never sees owner A's wallets");
    assert.ok(!ownerBText.includes("Phở bò"), "owner B never sees owner A's committed transaction");
    assert.ok(!ownerBText.includes("Trà tán"), "owner A's held note stays invisible");
    assert.ok(!ownerBText.includes(QUEUE_TITLE), "owner B starts with an empty queue card");
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");
    const ownerBConfig = await config();
    assert.equal(ownerBConfig.logins[ownerBConfig.logins.length - 1], "owner-b", "the login posted to /api/v1/login");
    assert.equal(ownerBConfig.creates.length, 1, "owner B never posts owner A's held row");
    assert.ok(ownerBConfig.profiles.some((owner) => owner === "owner-b"), "B's bootstrap reads B's profile");
    const isolationRows = await rows();
    assert.equal(isolationRows.find((row) => row.idempotencyKey === key1).state, "applied");
    assert.equal(isolationRows.find((row) => row.idempotencyKey === key2).state, "blockedAuth",
      "the old owner's rows stay held under the new owner");
    // B logs out; its logout must hold only B's (empty) queue.
    await evaluate("window.__h.clickText('Tài khoản')");
    await waitFor(() => hasText("Đăng xuất"), "owner B's account panel");
    await evaluate("window.__h.clickText('Đăng xuất')");
    await waitFor(() => hasText("Đăng nhập bằng email và mật khẩu"), "the auth gate after B's logout");
    const afterBLogout = await rows();
    assert.equal(afterBLogout.find((row) => row.idempotencyKey === key2).state, "blockedAuth",
      "B's logout never releases or alters A's held intent");
    assert.equal((await config()).creates.length, 1);

    // ------------------------------------------------------------------
    // Phase 7 — the same owner logs back in: the held intent resumes with
    // its frozen UUID, settles through a fresh keyed POST, and the ledger
    // refresh shows it.
    // ------------------------------------------------------------------
    await evaluate("window.__h.setInput('Email', 'owner-a@example.test')");
    await evaluate("window.__h.setInput('Mật khẩu', 'khong-phai-mat-khau-that')");
    await evaluate("window.__h.clickText('Đăng nhập')");
    await waitFor(async () => (await rows()).find((row) => row.idempotencyKey === key2)?.state === "applied",
      "the same-owner login to resume and settle the held row", 30_000);
    const resumedConfig = await config();
    assert.equal(resumedConfig.creates.length, 2, "the resume sends exactly one more POST");
    assert.equal(resumedConfig.creates[1].key, key2, "the resumed POST reuses the frozen UUID");
    assert.equal(resumedConfig.creates[1].auth, "Bearer token-owner-a");
    assert.equal(JSON.parse(resumedConfig.creates[1].body).note, "Trà tán");
    assert.ok(resumedConfig.capabilities.some((entry) => entry.cache === "no-store" && entry.auth === "Bearer token-owner-a"),
      "the resume also performs a fresh capability check");
    assert.equal(resumedConfig.commits[key2], 1, "one ledger mutation for the resumed row");
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a");
    await evaluate("window.__h.clickText('Tổng quan')");
    await waitFor(() => hasText("Trà tán"), "the resumed transaction in A's refreshed ledger");
    assert.ok(!(await hasText(QUEUE_TITLE)), "the card is gone after the verified resume");

    // ------------------------------------------------------------------
    // Phase 8 — queue a third intent offline, then RESTART the document.
    // ------------------------------------------------------------------
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(async () => {
      const cached = await evaluate("window.__h.cacheRecord('owner-a','wallets')");
      return !!cached && cached.data && cached.data.length === 2;
    }, "owner A's cache to be reseeded through a real online sheet open");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-a");
    await evaluate("window.__h.clickText('Hủy')");
    await waitForNot(() => hasText("Chọn nhóm"), "the reseed sheet to close");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => hasText("dữ liệu lưu gần nhất"), "a cached paint for the restart intent");
    await evaluate("window.__h.setInput('Số tiền', '88000')");
    await evaluate("window.__h.setInput('Ghi chú', 'Khởi động')");
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(() => hasText("đang chờ đồng bộ"), "the restart intent to queue");
    const restartRows = await rows();
    assert.equal(restartRows.length, 3);
    const key3 = restartRows.find((row) => row.body.note === "Khởi động").idempotencyKey;
    assert.notEqual(key3, key1);
    assert.notEqual(key3, key2);
    assert.equal((await config()).creates.length, 2, "the restart intent was not sent");
    await evaluate("window.__h.clickText('Hủy')");
    await waitForNot(() => hasText("Chọn nhóm"), "the sheet to close before the restart");
    assert.ok(await hasText(QUEUE_TITLE) && await hasText(PENDING_1), "the restart intent's card before reload");
    const doc1Config = await config();
    assert.deepEqual(doc1Config.console.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error")),
      [], "no unhandled failures in document 1");

    // ------------------------------------------------------------------
    // Phase 9 — full document RESTART (real reload, offline bootstrap).
    // The stored unexpired session must paint the local profile and the
    // durable queued row must reappear as a waiting card without sending.
    // ------------------------------------------------------------------
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/?net=offline` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the restarted document");
    await waitFor(() => hasText("Tổng số dư"), "the offline stored-session bootstrap to paint");
    await waitFor(() => hasText("Không thể tải dữ liệu tổng quan."), "the offline overview error");
    const restartText = await text();
    assert.ok(!restartText.includes("Đăng nhập bằng email"), "the stored unexpired profile authenticates offline");
    assert.ok(restartText.includes("Không thể tải dữ liệu tổng quan."), "the offline overview fails honestly");
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a", "the session survives the restart");
    await waitFor(async () => (await hasText(QUEUE_TITLE)) && (await hasText(PENDING_1)), "the recovered queue card after restart");
    const reloadedRows = await rows();
    assert.equal(reloadedRows.length, 3, "all durable rows survive the restart");
    assert.equal(reloadedRows.find((row) => row.idempotencyKey === key1).state, "applied");
    assert.equal(reloadedRows.find((row) => row.idempotencyKey === key3).state, "retryWait",
      "the waiting intent is untouched across the restart");
    const restartConfig = await config();
    assert.equal(restartConfig.creates.length, 0, "the restarted document sends nothing on its own");

    // ------------------------------------------------------------------
    // Phase 10 — online wake settles the restarted intent. The retry
    // backoff window started in the previous document, so it is expired
    // via a direct IndexedDB write (the disclosed simulate-time seam; the
    // same seam the offline form test uses). Everything after that is real:
    // fresh capability check, keyed POST with the frozen UUID, receipt,
    // card removal and ledger refresh.
    // ------------------------------------------------------------------
    await evaluate(`window.__h.makeRetryReady(${JSON.stringify(key3)})`);
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.wake()");
    await waitForNot(() => hasText(QUEUE_TITLE), "the online wake to settle the restarted intent", 30_000);
    const finalConfig = await config();
    assert.equal(finalConfig.creates.length, 1, "the restarted document posts exactly one create");
    assert.equal(finalConfig.creates[0].key, key3, "the restart POST reuses the frozen UUID");
    assert.equal(finalConfig.creates[0].auth, "Bearer token-owner-a");
    assert.equal(JSON.parse(finalConfig.creates[0].body).note, "Khởi động");
    assert.ok(finalConfig.capabilities.some((entry) => entry.cache === "no-store" && entry.auth === "Bearer token-owner-a"),
      "the wake drain performs a fresh no-store capability check");
    assert.equal(finalConfig.commits[key3], 1, "one ledger mutation for the restarted intent");
    assert.ok(finalConfig.ledgerGets >= 1, "the verified receipt refreshed the ledger view");
    const finalRows = await rows();
    assert.equal(finalRows.find((row) => row.idempotencyKey === key3).state, "applied");
    await waitFor(() => hasText("Khởi động"), "the restarted note in the refreshed ledger");
    await waitFor(() => hasText("Tiền mặt A"), "online wallet paint returns after the wake");
    assert.deepEqual(finalConfig.console.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error")),
      [], "no unhandled failures in document 2");

    // A fresh document can open an owner-bound server row from the last
    // authenticated ledger snapshot when API transport is offline.
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/transactions?net=online` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the online transactions document");
    await waitFor(async () => (await evaluate("window.__h.cacheRecord('owner-a','transactions')"))?.data?.length === 0, "authenticated ledger GET to seed the transaction cache");
    await evaluate("window.__h.seedLedgerCache()");
    const seededMutations = await evaluate("window.__h.seedQueueMutations()");
    const unsentCreateKey = await evaluate("window.__h.seedUnsentCreate()");
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/transactions?net=offline` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the offline transactions document");
    await waitFor(() => hasText("Sửa từ sổ lưu ngoại tuyến"), "the cached transaction after offline document reload", 30_000);
    await waitFor(() => hasText("Sửa đang chờ"), "the pending update projected over the cached ledger", 30_000);
    assert.ok(!(await hasText("Bản gốc chờ")), "the old server row is not presented as the current pending draft");
    await waitFor(() => hasText("Bỏ yêu cầu"), "the terminal conflict action after the editor has closed", 30_000);
    assert.ok(await hasText("Tải sổ mới"), "the conflict offers an explicit server refresh");
    assert.ok(await hasText("dữ liệu lưu gần nhất"), "the ledger labels its cached snapshot as last-known");
    await evaluate("window.__h.clickAria('Tùy chọn giao dịch')");
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Xóa nhiều giao dịch')?.disabled`), true, "bulk delete stays unavailable for a last-known ledger");
    await evaluate("window.__h.clickText('Đóng')");
    await evaluate("window.__h.clickContaining('Sửa từ sổ lưu ngoại tuyến')");
    await waitFor(() => hasText("Sửa giao dịch"), "the cached row to open the real editor");
    await evaluate("window.__h.clickText('Hủy')");
    await evaluate("window.confirm = () => true");
    await evaluate("window.__h.clickText('Bỏ yêu cầu')");
    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(seededMutations.conflict)})`)) === "cancelled", "the conflicting mutation to be cancelled without an API write");
    await waitFor(async () => !(await hasText("Sửa bị xung đột")), "the discarded conflict to disappear from the active queue card");
    await waitFor(() => hasText("Tạo chưa gửi"), "the never-sent create in the owner queue");
    await evaluate("window.__h.clickText('Bỏ giao dịch chưa gửi')");
    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(unsentCreateKey)})`)) === "cancelled", "the never-sent create to cancel durably");
    await waitFor(async () => !(await hasText("Tạo chưa gửi")), "the cancelled create to leave the active queue");
    assert.equal((await config()).creates.length, 0, "cancelling the never-sent create makes no financial POST");
    await evaluate("window.__h.clickText('Tài khoản')");
    await waitFor(() => hasText("Đăng xuất"), "the account panel after cached-ledger use");
    await evaluate("window.__h.clickText('Đăng xuất')");
    await waitFor(() => hasText("Đăng nhập bằng email và mật khẩu"), "logout after cached-ledger use");
    await waitFor(async () => (await evaluate("window.__h.cacheRecord('owner-a','transactions')")) === undefined, "logout to remove the cached transaction ledger");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.setInput('Email', 'owner-b@example.test')");
    await evaluate("window.__h.setInput('Mật khẩu', 'khong-phai-mat-khau-that')");
    await evaluate("window.__h.clickText('Đăng nhập')");
    await waitFor(async () => (await evaluate("window.__h.sessionOwner()")) === "owner-b", "owner B to authenticate after the cached-ledger logout", 30_000);
    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(async () => (await evaluate("location.pathname")) === "/transactions", "owner B's transaction route");
    await waitFor(async () => (await evaluate("window.__h.cacheRecord('owner-b','transactions')"))?.data?.length === 0, "owner B's own empty ledger cache");
    assert.ok(!(await hasText("Sửa từ sổ lưu ngoại tuyến")), "owner B never paints owner A's cached transaction");

    console.log("PASS: real Chromium root-page Quick Add offline lifecycle acceptance.");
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
