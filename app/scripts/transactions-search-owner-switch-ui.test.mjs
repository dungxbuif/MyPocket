// Transaction search owner-handoff acceptance on the REAL root page + router
// (disposable headless Chromium). Only window.fetch is stubbed, per Bearer
// owner, before the router boots. The page is mounted from the real
// /transactions?search=1 deep link, then the real password form performs an
// A -> logout -> B handoff while owner A's transaction GET is still held.
//
// Proven on the actual root surface:
//   1. The deep link opens search mode; keyword (accent-blind), type, category
//      and wallet scope all filter the already loaded owner-A rows at 375 px.
//   2. The first B frame after login is the loading/search frame: it contains
//      no owner-A row, note, wallet, category, amount, result count or query,
//      and every filter is empty even though the URL keeps `search=1`.
//   3. A late owner-A transaction response cannot repaint B or revive A's
//      criteria; every post-switch browser request uses B's Bearer.
//   4. B's own search works, both in-place and after a full deep-link reload.
//   5. Logout clears the session/results, and returning to the search deep link
//      while logged out shows only the auth gate, never prior-owner data.
//   6. Every phase fits 375 px without horizontal overflow.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const waitFor = async (probe, label, timeout = 20_000) => {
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>transactions search owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:transactions-search-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "transactions-search-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:transactions-search-owner-switch") return "\0virtual:transactions-search-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:transactions-search-owner-switch") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
      const isDocument = pathname === "/" || pathname === "/transactions" || pathname === "/account";
      if (!isDocument) return next();
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(HARNESS_HTML);
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";
const now = new Date().toISOString();
const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

const profileFor = (id) => ({
  id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const OWNERS = {
  "owner-a": {
    email: "owner-a@example.test",
    wallets: [
      { id: "wallet-a", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 125000, is_in_total: true, description: null },
      { id: "wallet-a2", name: "Ngân hàng A", type: "basic", currency: "VND", opening_balance: 50000, current_balance: 3050000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "cat-a-coffee", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê A", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
      { id: "cat-a-salary", owner_id: null, parent_id: null, kind: "income", name: "Lương A", icon_key: "cash", is_system: false, is_active: true, wallet_ids: [] },
    ],
    ledger: [
      { id: "txn-a-morning", owner_id: "owner-a", wallet_id: "wallet-a", category_id: "cat-a-coffee", type: "expense", amount: 25000, occurred_at: now, note: "Cà phê sáng A", included_in_reports: true, transfer_id: null, created_at: now, updated_at: now },
      { id: "txn-a-afternoon", owner_id: "owner-a", wallet_id: "wallet-a", category_id: "cat-a-coffee", type: "expense", amount: 45000, occurred_at: now, note: "Cà phê chiều A", included_in_reports: true, transfer_id: null, created_at: now, updated_at: now },
      { id: "txn-a-salary", owner_id: "owner-a", wallet_id: "wallet-a2", category_id: "cat-a-salary", type: "income", amount: 3000000, occurred_at: now, note: "Lương tháng A", included_in_reports: true, transfer_id: null, created_at: now, updated_at: now },
    ],
  },
  "owner-b": {
    email: "owner-b@example.test",
    wallets: [
      { id: "wallet-b", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "cat-b-drink", owner_id: null, parent_id: null, kind: "expense", name: "Trà B", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
    ],
    ledger: [
      { id: "txn-b-tea", owner_id: "owner-b", wallet_id: "wallet-b", category_id: "cat-b-drink", type: "expense", amount: 35000, occurred_at: now, note: "Trà sữa B", included_in_reports: true, transfer_id: null, created_at: now, updated_at: now },
      { id: "txn-b-coffee", owner_id: "owner-b", wallet_id: "wallet-b", category_id: "cat-b-drink", type: "expense", amount: 30000, occurred_at: now, note: "Cà phê B", included_in_reports: true, transfer_id: null, created_at: now, updated_at: now },
    ],
  },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const state = { requests: [], pending: [], gates: {}, console: [], frames: [], recording: false, mark: 0 };

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

function maybeDefer(owner, kind, makeResponse) {
  if (!state.gates[owner + ":" + kind]) return makeResponse();
  return new Promise((resolve) => state.pending.push({ owner, kind, makeResponse, resolve, resolved: false }));
}

function snapshot() {
  return {
    text: document.body.innerText,
    inputs: Array.from(document.querySelectorAll("input")).map((input) => ({ label: input.getAttribute("aria-label") || "", value: input.value })),
    selects: Array.from(document.querySelectorAll("select")).map((select) => ({
      label: select.getAttribute("aria-label") || "",
      value: select.value,
      options: Array.from(select.options).map((option) => option.textContent || ""),
    })),
  };
}

function frame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(snapshot()))));
}

window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method, auth });

  if (pathName === "/api/v1/login" && method === "POST") {
    const body = init.body ? JSON.parse(init.body) : {};
    const id = body.email === OWNERS["owner-a"].email ? "owner-a" : body.email === OWNERS["owner-b"].email ? "owner-b" : "";
    if (!id) return json({ error: "email hoặc mật khẩu không đúng" }, 401);
    return json({ token: "token-" + id, expires_at: expiresAt, refresh_token: "refresh-" + id, refresh_expires_at: expiresAt, user: profileFor(id) });
  }
  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture session revoked" }, 401);
  if (!owner || !OWNERS[owner]) return json({ error: "unauthorized" }, 401);
  const account = OWNERS[owner];

  if (pathName === "/api/v1/auth/profile") return json({ data: profileFor(owner) });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Chào", stats: { wallet_count: account.wallets.length, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/sync/capabilities") return json({ data: { contract_version: 1, enabled: false, operations: [], receipt_metadata: "/meta/mutation", idempotency_key_required_for_offline: true, transaction_create_context: "explicit_travel_v1" } });
  if (method === "GET" && pathName === "/api/v1/wallets") return json({ data: account.wallets });
  if (method === "GET" && pathName === "/api/v1/categories") return json({ data: account.categories });
  if (method === "GET" && pathName === "/api/v1/transactions") {
    return maybeDefer(owner, "transactions", () => json({ data: account.ledger }));
  }
  if (method === "GET" && pathName === "/api/v1/travel/events") return json({ data: [] });
  if (method === "GET" && pathName.startsWith("/api/v1/jars")) return json({ data: { month: "2026-12", timezone: "Asia/Ho_Chi_Minh", actual_income: 0, total_spent: 0, unassigned_spent: 0, total_allocated: 0, total_allocation_percent: 0, over_income: false, over_one_hundred_percent: false, jars: [], items: [] } });
  if (method === "GET") return json({ data: [] });
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

function writeStoredSession(owner) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    token: "token-" + owner,
    user: profileFor(owner),
    expiresAt,
    refreshToken: "refresh-" + owner,
    refreshExpiresAt: expiresAt,
  }));
}

window.__h = {
  text: () => document.body.innerText,
  path: () => location.pathname + location.search,
  sessionOwner: () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } },
  requests: () => state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth),
  markRequests: () => { state.mark = state.requests.length; return state.mark; },
  requestsSince: () => state.requests.slice(state.mark).map((entry) => entry.method + " " + entry.path + " " + entry.auth),
  consoleEntries: () => state.console.slice(),
  overflow: () => ({ scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, innerWidth: window.innerWidth }),
  gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; },
  pendingKeys: () => state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind),
  resolveKind(owner, kind) {
    const entries = state.pending.filter((entry) => !entry.resolved && entry.owner === owner && entry.kind === kind);
    for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
    return entries.length;
  },
  startFrames() { state.frames = []; state.recording = true; const loop = () => { if (!state.recording) return; state.frames.push(snapshot()); requestAnimationFrame(loop); }; requestAnimationFrame(loop); return true; },
  stopFrames() { state.recording = false; return state.frames.slice(); },
  frames: () => state.frames.slice(),
  nextFrame: () => frame(),
  snapshot: () => snapshot(),
  clickAria(label) {
    const control = Array.from(document.querySelectorAll("button, [role=button], a")).find((item) => item.getAttribute("aria-label") === label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  clickText(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickButtonContaining(label, scope) {
    const host = scope ? document.querySelector(scope) : document;
    if (!host) throw new Error("scope not found: " + scope);
    const button = Array.from(host.querySelectorAll("button")).find((item) => (item.textContent || "").includes(label));
    if (!button) throw new Error("button containing not found: " + label);
    button.click();
    return true;
  },
  setInput(label, value) {
    const input = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    if (!input) throw new Error("input not found: " + label);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  setSelect(label, value) {
    const select = document.querySelector("select[aria-label=" + JSON.stringify(label) + "]");
    if (!select) throw new Error("select not found: " + label);
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(select, String(value));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select.value;
  },
  searchValues() {
    return {
      inputs: Array.from(document.querySelectorAll("input")).map((input) => ({ label: input.getAttribute("aria-label") || "", value: input.value })),
      selects: Array.from(document.querySelectorAll("select")).map((select) => ({ label: select.getAttribute("aria-label") || "", value: select.value })),
    };
  },
};

if (!localStorage.getItem(SESSION_KEY)) writeStoredSession("owner-a");
await import("/src/styles.css");
const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const currentPath = () => evaluate("window.__h.path()");
const requests = () => evaluate("window.__h.requests()");
const requestsSince = () => evaluate("window.__h.requestsSince()");
const pendingKeys = () => evaluate("window.__h.pendingKeys()");
const sessionOwner = () => evaluate("window.__h.sessionOwner()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPath = (expected, label) => waitFor(async () => (await currentPath()) === expected, label);
const waitForPending = (owner, kind) => waitFor(async () => (await pendingKeys()).includes(owner + "/" + kind), "pending " + kind + " for " + owner);
const gate = (owner, kind) => evaluate("window.__h.gate(" + JSON.stringify(owner) + ", " + JSON.stringify(kind) + ")");
const resolveKind = (owner, kind) => evaluate("window.__h.resolveKind(" + JSON.stringify(owner) + ", " + JSON.stringify(kind) + ")");
const setInput = (label, value) => evaluate("window.__h.setInput(" + JSON.stringify(label) + ", " + JSON.stringify(value) + ")");
const setSelect = (label, value) => evaluate("window.__h.setSelect(" + JSON.stringify(label) + ", " + JSON.stringify(value) + ")");
const clickAria = (label) => evaluate("window.__h.clickAria(" + JSON.stringify(label) + ")");
const clickText = (label) => evaluate("window.__h.clickText(" + JSON.stringify(label) + ")");
const clickButtonContaining = (label, scope = "") => evaluate("window.__h.clickButtonContaining(" + JSON.stringify(label) + ", " + JSON.stringify(scope) + ")");

const assertNoOverflow = async (label, width) => {
  const metrics = await evaluate("window.__h.overflow()");
  assert.ok(metrics.scrollWidth <= width + 1, label + ": document scrollWidth " + metrics.scrollWidth + " must fit " + width + "px");
  assert.ok(metrics.bodyScrollWidth <= width + 1, label + ": body scrollWidth " + metrics.bodyScrollWidth + " must fit " + width + "px");
};

const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], label + " must not raise browser errors or console errors");
};

const frameLeaks = (entry) => {
  const values = entry.inputs.map((item) => item.value).concat(entry.selects.flatMap((item) => [item.value].concat(item.options)));
  const haystack = [entry.text].concat(values).join("\n");
  return A_LEAKS.filter((leak) => haystack.includes(leak));
};

const assertNoLeaks = (haystack, label) => {
  for (const leak of A_LEAKS) assert.ok(!haystack.includes(leak), label + ": must not show owner-A token " + JSON.stringify(leak));
};

const A_LEAKS = ["Cà phê sáng A", "Cà phê chiều A", "Lương tháng A", "Cà phê A", "Lương A", "Tiền mặt A", "Ngân hàng A", "125.000", "3.050.000", "45.000", "2 kết quả"];

test("transaction search owner handoff on the real root page: deep link, filters, held A GET, B first frame, late A, logout, 375px", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-transactions-search-owner-switch-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    server = await createServer({ root: appRoot, configFile: path.join(appRoot, "vite.config.ts"), plugins: [harnessPlugin], server: { host: "127.0.0.1", port: 0, hmr: false } });
    await server.listen();
    const port = server.httpServer.address().port;

    const chromeArgs = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
    chromeArgs.push("--remote-debugging-port=0", "--user-data-dir=" + chromeProfile, "about:blank");
    chrome = spawn(chromePath, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] });
    const endpoint = await new Promise((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000);
      chrome.once("error", reject);
      chrome.stderr.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let nextID = 0;
    const outstanding = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!outstanding.has(message.id)) return;
      const item = outstanding.get(message.id);
      outstanding.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      outstanding.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const go = async (url, label) => {
      await call("Page.navigate", { url: "http://127.0.0.1:" + port + url });
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", label + ": harness boot");
    };

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await go("/transactions?search=1", "initial deep link");

    await t.test("375px: the deep link opens search and A keyword/type/category/wallet filters work", async () => {
      await waitForText("Nhập từ khóa hoặc chọn loại/danh mục", "the open-search prompt");
      assert.equal(await sessionOwner(), "owner-a", "the stored owner A session boots the real page");
      assert.equal(await currentPath(), "/transactions?search=1", "the search deep link is owned by the typed route");
      let body = await text();
      assert.ok(body.includes("Tiền vào") && body.includes("3.000.000"), "A's loaded income summary paints behind the open search");
      assert.ok(body.includes("Tiền ra") && body.includes("70.000"), "A's loaded expense summary paints behind the open search");

      await setInput("Từ khóa tìm kiếm", "ca phe");
      await waitForText("2 kết quả", "the accent-blind keyword hit count");
      body = await text();
      assert.ok(body.includes("Cà phê sáng A") && body.includes("Cà phê chiều A"), "the keyword hit keeps both A coffee rows");
      assert.ok(!body.includes("Lương tháng A"), "the keyword hit excludes A's income row");
      assert.ok(!body.includes("Cà phê B"), "owner A's browser never shows owner B's row");

      await setSelect("Loại", "income");
      await waitForText("Không có kết quả", "the type filter miss");
      await setSelect("Loại", "expense");
      await waitForText("2 kết quả", "the expense type filter hit");

      await clickText("Xóa tìm kiếm");
      await waitForText("Nhập từ khóa hoặc chọn loại/danh mục", "the cleared prompt");
      await setSelect("Danh mục", "cat-a-salary");
      await waitForText("1 kết quả", "the category filter hit count");
      body = await text();
      assert.ok(body.includes("Lương tháng A"), "the category filter lists only the salary row");
      assert.ok(!body.includes("Cà phê sáng A"), "the salary category excludes the coffee rows");

      await setSelect("Danh mục", "cat-a-coffee");
      await waitForText("2 kết quả", "the coffee category filter hit count");
      await clickText("Xóa tìm kiếm");
      await waitForText("Nhập từ khóa hoặc chọn loại/danh mục", "the second cleared prompt");
      await setInput("Từ khóa tìm kiếm", "ca phe");
      await waitForText("2 kết quả", "the keyword hit before wallet scoping");

      await clickAria("Chọn ví giao dịch");
      await waitForText("Chọn Ví", "the wallet selector sheet");
      await clickButtonContaining("Ngân hàng A", '[role="dialog"]');
      await waitForPath("/transactions?wallet_id=wallet-a2&search=1", "the bank wallet URL keeps search=1");
      await waitForText("Không có kết quả", "the wallet-scoped miss");
      body = await text();
      assert.ok(!body.includes("Cà phê sáng A") && !body.includes("Cà phê chiều A"), "the bank wallet excludes the cash-only coffee rows");

      await clickAria("Chọn ví giao dịch");
      await waitForText("Chọn Ví", "the wallet selector sheet for the cash wallet");
      await clickButtonContaining("Tiền mặt A", '[role="dialog"]');
      await waitForPath("/transactions?wallet_id=wallet-a&search=1", "the cash wallet URL keeps search=1");
      await waitForText("2 kết quả", "the cash wallet keyword hits");

      await clickAria("Chọn ví giao dịch");
      await waitForText("Chọn Ví", "the wallet selector sheet for the total scope");
      await clickButtonContaining("Tổng cộng", '[role="dialog"]');
      await waitForPath("/transactions?search=1", "the total scope keeps the search deep link");
      await waitForText("2 kết quả", "the total-scope keyword hits");
      await assertNoOverflow("A search 375px", 375);
      await assertCleanConsole("A search filters");
    });

    await t.test("375px: first B frame hides held owner-A data/criteria, late A is discarded, B search is usable", async () => {
      await waitForText("2 kết quả", "A search results before the handoff");

      await gate("owner-a", "transactions");
      await clickAria("Tùy chọn giao dịch");
      await waitForText("Tải lại giao dịch", "the transactions options menu");
      await clickText("Tải lại giao dịch");
      await waitForPending("owner-a", "transactions");
      let search = await evaluate("window.__h.searchValues()");
      assert.equal(search.inputs.find((item) => item.label === "Từ khóa tìm kiếm").value, "ca phe", "A's query is still in the held read's open search");

      await clickText("Tài khoản");
      await waitForText("Đăng xuất", "the account panel");
      await clickText("Đăng xuất");
      await waitForText("Đăng nhập bằng email và mật khẩu", "the auth gate after logout");
      assert.equal(await sessionOwner(), null, "logout clears the stored session");
      assertNoLeaks(await text(), "the gate after logout");

      await evaluate("history.back()");
      await waitForPath("/transactions?search=1", "the search deep link after logout");
      assert.ok((await pendingKeys()).includes("owner-a/transactions"), "the held owner-A read survives the client-side login handoff");
      assert.ok((await text()).includes("Đăng nhập bằng email và mật khẩu"), "the login gate still paints at the deep link");

      await setInput("Email", "owner-b@example.test");
      await setInput("Mật khẩu", "khong-phai-mat-khau-that");
      await gate("owner-b", "transactions");
      const mark = await evaluate("window.__h.markRequests()");
      assert.equal(typeof mark, "number", "the request mark records the switch boundary");
      await evaluate("window.__h.startFrames()");
      await clickText("Đăng nhập");
      await waitFor(async () => (await sessionOwner()) === "owner-b", "owner B's stored session");
      await waitForPending("owner-b", "transactions");
      await evaluate("window.__h.nextFrame()");
      await evaluate("window.__h.nextFrame()");
      const frames = await evaluate("window.__h.stopFrames()");
      assert.ok(frames.length > 0, "the handoff rendered real transition frames");
      const first = frames.find((entry) => entry.inputs.some((item) => item.label === "Từ khóa tìm kiếm"));
      assert.ok(first, "a B search frame was captured");
      assert.ok(first.text.includes("Đang tải giao dịch"), "the first B search frame is the honest loading frame");
      assert.deepEqual(frameLeaks(first), [], "the first B search frame cannot show A data or criteria");
      assert.equal(first.inputs.find((item) => item.label === "Từ khóa tìm kiếm").value, "", "the first B frame has an empty keyword");
      assert.equal(first.selects.find((item) => item.label === "Loại").value, "", "the first B frame has no owner-A type filter");
      assert.equal(first.selects.find((item) => item.label === "Danh mục").value, "", "the first B frame has no owner-A category filter");
      assert.ok(!first.text.includes("2 kết quả"), "the first B frame cannot show owner-A's result count");
      assert.equal(await currentPath(), "/transactions?search=1", "the login handoff keeps the search deep link without A's criteria");

      await resolveKind("owner-b", "transactions");
      await waitForText("Nhập từ khóa hoặc chọn loại/danh mục", "B's open-search prompt with B data");
      let body = await text();
      assert.ok(body.includes("Tiền ra"), "B's own ledger summary paints after the switch");
      assertNoLeaks(body, "B after its transaction read");

      await setInput("Từ khóa tìm kiếm", "ca phe b");
      await waitForText("1 kết quả", "B's own keyword hit");
      body = await text();
      assert.ok(body.includes("Cà phê B"), "B's own row is searchable");
      assert.ok(!body.includes("Trà sữa B"), "B's keyword hit excludes its other row");
      assertNoLeaks(body, "B search hit");

      await setSelect("Loại", "income");
      await waitForText("Không có kết quả", "B's type filter miss");
      await setSelect("Loại", "expense");
      await waitForText("1 kết quả", "B's type filter hit");

      const earlyRequests = await requestsSince();
      assert.ok(!earlyRequests.some((line) => line.includes("Bearer token-owner-a")), "no post-switch request reuses A's Bearer");
      assert.ok(earlyRequests.some((line) => line.startsWith("GET /api/v1/transactions") && line.endsWith("Bearer token-owner-b")), "B's transaction read used B's Bearer");
      assert.ok(earlyRequests.some((line) => line.startsWith("GET /api/v1/wallets") && line.endsWith("Bearer token-owner-b")), "B's wallet read used B's Bearer");
      assert.ok(earlyRequests.some((line) => line.startsWith("GET /api/v1/categories") && line.endsWith("Bearer token-owner-b")), "B's category read used B's Bearer");
      for (const line of earlyRequests) {
        if (line.startsWith("POST /api/v1/login")) continue;
        assert.ok(line.endsWith("Bearer token-owner-b"), "post-switch request must use B's Bearer: " + line);
      }

      const resolvedA = await resolveKind("owner-a", "transactions");
      assert.ok(resolvedA > 0, "the held owner-A transaction response is still resolvable");
      await new Promise((resolve) => setTimeout(resolve, 500));
      body = await text();
      assert.ok(body.includes("Cà phê B"), "B's result survives the late owner-A read");
      assert.ok(body.includes("1 kết quả"), "B's own result count survives the late owner-A read");
      assert.ok(!body.includes("2 kết quả"), "the late owner-A response cannot restore A's count");
      assertNoLeaks(body, "late owner-A response");
      search = await evaluate("window.__h.searchValues()");
      assert.equal(search.inputs.find((item) => item.label === "Từ khóa tìm kiếm").value, "ca phe b", "the late owner-A response cannot replace B's query");
      assert.equal(search.selects.find((item) => item.label === "Loại").value, "expense", "the late owner-A response cannot replace B's type filter");
      assert.equal(search.selects.find((item) => item.label === "Danh mục").value, "", "the late owner-A response cannot replace B's empty category filter");
      const lateRequests = await requestsSince();
      assert.ok(!lateRequests.some((line) => line.includes("Bearer token-owner-a")), "the late owner-A completion makes no A-token request");
      await assertNoOverflow("B search 375px", 375);
      await assertCleanConsole("owner handoff");
    });

    await t.test("375px: B deep-link reload reopens search without A criteria, and logout clears search/results", async () => {
      await go("/transactions?search=1", "B deep-link reload");
      await waitForText("Nhập từ khóa hoặc chọn loại/danh mục", "B's reloaded open-search prompt");
      assert.equal(await sessionOwner(), "owner-b", "the full reload keeps the B session");
      assert.equal(await currentPath(), "/transactions?search=1", "the reload keeps the search deep link");
      let body = await text();
      assertNoLeaks(body, "B deep-link reload");
      assert.ok(!body.includes("Cà phê B") && !body.includes("1 kết quả"), "a reload drops B's prior local query/results");
      assert.ok(body.includes("Tiền ra"), "B's own ledger data reloads");
      let search = await evaluate("window.__h.searchValues()");
      assert.equal(search.inputs.find((item) => item.label === "Từ khóa tìm kiếm").value, "", "the reload starts with an empty query");
      assert.equal(search.selects.find((item) => item.label === "Loại").value, "", "the reload starts with no type filter");
      assert.equal(search.selects.find((item) => item.label === "Danh mục").value, "", "the reload starts with no category filter");

      await setInput("Từ khóa tìm kiếm", "ca phe b");
      await waitForText("1 kết quả", "B's post-reload keyword hit");
      body = await text();
      assert.ok(body.includes("Cà phê B"), "B search still works after the deep-link reload");
      assertNoLeaks(body, "B post-reload search");
      await assertNoOverflow("B deep-link reload 375px", 375);
      await assertCleanConsole("B deep-link reload");

      await clickText("Tài khoản");
      await waitForText("Đăng xuất", "B's account panel");
      await clickText("Đăng xuất");
      await waitForText("Đăng nhập bằng email và mật khẩu", "the auth gate after B logout");
      assert.equal(await sessionOwner(), null, "B logout clears the stored session");
      body = await text();
      assert.ok(!body.includes("Cà phê B") && !body.includes("1 kết quả"), "logout clears B's query results");
      assertNoLeaks(body, "B logout");

      await evaluate("history.back()");
      await waitForPath("/transactions?search=1", "the logged-out search deep link");
      body = await text();
      assert.ok(body.includes("Đăng nhập bằng email và mật khẩu"), "the logged-out deep link stays at the auth gate");
      assert.ok(!body.includes("Cà phê B") && !body.includes("1 kết quả"), "the logged-out deep link never revives B results");
      assertNoLeaks(body, "logged-out deep link");
      search = await evaluate("window.__h.searchValues()");
      assert.ok(!search.inputs.some((item) => item.label === "Từ khóa tìm kiếm"), "the logged-out deep link renders no search controls");
      await assertNoOverflow("logged-out deep link 375px", 375);
      await assertCleanConsole("B reload and logout");
    });
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise((resolve) => chrome.once("exit", resolve));
    }
    await server?.close();
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
});
