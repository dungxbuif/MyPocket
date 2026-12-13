// CreditLedgerPanel owner-switch acceptance (real Chromium).
//
// Vite serves the production CreditLedgerPanel + CreditWalletPanel; only
// window.fetch is mocked at the browser boundary. Proven:
//  1. A is painted (wallet, statement amount, action labels), then A's
//     wallet/category/statement refresh is deferred. Switching the stored
//     session + ownerID to B must hide all A affordances in the first frame.
//  2. B's deferred data paints; A's late responses can never repaint B.
//  3. Every credit request after the switch carries B's Bearer.
//  4. B's 401 (real refresh lineage fails) never leaves A's data on screen.
//  5. A pending A mutation resolving after the switch must not trigger a B
//     reload or issue a statement read for A's wallet under B's token.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (probe, label, timeout = 15_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(80);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>credit owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:credit-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "credit-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:credit-owner-switch") return "\0virtual:credit-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:credit-owner-switch") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url === "/" || request.url.startsWith("/?")) {
        response.statusCode = 200;
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(HARNESS_HTML);
        return;
      }
      next();
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { CreditLedgerPanel } from "/src/atomic/organisms/CreditLedgerPanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";

const profile = (id) => ({
  id, name: id === "owner-a" ? "Chủ A" : "Chủ B", email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z",
});
const ownerLabel = (id) => (id === "owner-a" ? "chủ A" : "chủ B");

const WALLETS = {
  "owner-a": [{ id: "card-a", name: "Thẻ A", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }],
  "owner-b": [{ id: "card-b", name: "Thẻ B", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }],
};
const CATEGORIES = {
  "owner-a": [{ id: "cat-a", owner_id: "owner-a", kind: "expense", name: "Nhóm A", icon_key: "cart", is_system: false, wallet_ids: [] }],
  "owner-b": [{ id: "cat-b", owner_id: "owner-b", kind: "expense", name: "Nhóm B", icon_key: "cart", is_system: false, wallet_ids: [] }],
};
const item = (id, walletID, note) => ({
  id, owner_id: id === "txn-a" ? "owner-a" : "owner-b", wallet_id: walletID,
  type: "expense", amount: 12000, credit_kind: "purchase",
  occurred_at: "2026-12-01T10:00:00Z", included_in_reports: false,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", note,
});
const STATEMENTS = {
  "card-a": { wallet_id: "card-a", credit_limit: 50000000, balance: 11111, available_credit: 49988889, amount_due: 7500, payment_status: "due", items: [item("txn-a", "card-a", "Mua hàng của chủ A")] },
  "card-b": { wallet_id: "card-b", credit_limit: 90000000, balance: 22222, available_credit: 89977778, amount_due: 8500, payment_status: "partial", items: [item("txn-b", "card-b", "Mua hàng của chủ B")] },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = { requests: [], pending: [], gates: {}, unauthorized: [], console: [], onChangedCalls: 0 };

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

function maybeDefer(owner, kind, makeResponse) {
  if (state.gates[owner + ":" + kind]) {
    return new Promise((resolve) => state.pending.push({ owner, kind, makeResponse, resolve, resolved: false }));
  }
  return makeResponse();
}

window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method, auth });

  if (pathName === "/api/v1/auth/refresh" && method === "POST") {
    return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  }
  if (method === "GET" && pathName === "/api/v1/wallets") {
    if (state.unauthorized.includes(owner)) return json({ error: "Phiên đăng nhập của " + ownerLabel(owner) + " đã hết hạn (fixture)" }, 401);
    return maybeDefer(owner, "wallets", () => json({ data: WALLETS[owner] ?? [] }));
  }
  if (method === "GET" && pathName === "/api/v1/categories") {
    if (state.unauthorized.includes(owner)) return json({ error: "Phiên đăng nhập của " + ownerLabel(owner) + " đã hết hạn (fixture)" }, 401);
    return maybeDefer(owner, "categories", () => json({ data: CATEGORIES[owner] ?? [] }));
  }
  const statement = pathName.match(/^\/api\/v1\/credit\/wallets\/([^/]+)\/statement$/);
  if (method === "GET" && statement) {
    const walletID = decodeURIComponent(statement[1]);
    return maybeDefer(owner, "statement:" + walletID, () => json({ data: STATEMENTS[walletID] }));
  }
  const removal = pathName.match(/^\/api\/v1\/credit\/wallets\/([^/]+)\/entries\/[^/]+$/);
  if (method === "DELETE" && removal) {
    return maybeDefer(owner, "delete", () => new Response(null, { status: 204 }));
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

let root = null;
let current = { ownerID: "", refreshKey: 0 };

function renderCurrent() {
  const element = React.createElement(CreditLedgerPanel, {
    ownerID: current.ownerID,
    refreshKey: current.refreshKey,
    onChanged: function () { state.onChangedCalls += 1; current.refreshKey += 1; renderCurrent(); },
  });
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(element);
}
function unmount() { if (root) { root.unmount(); root = null; } }
function sessionFor(ownerID) {
  return { token: "token-" + ownerID, user: profile(ownerID), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-" + ownerID, refreshExpiresAt: "2027-06-01T00:00:00Z" };
}
function resolveAllPending() {
  for (const entry of state.pending) if (!entry.resolved) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
}
async function reset() {
  unmount();
  resolveAllPending();
  clearSession();
  state.gates = {};
  state.unauthorized = [];
  state.requests = [];
  state.pending = [];
  state.console.length = 0;
  state.onChangedCalls = 0;
  current = { ownerID: "", refreshKey: 0 };
  document.getElementById("root").innerHTML = "";
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}
function mount(ownerID) { unmount(); current = { ownerID, refreshKey: 0 }; writeSession(sessionFor(ownerID)); renderCurrent(); return true; }
function switchOwner(ownerID) { writeSession(sessionFor(ownerID)); current.ownerID = ownerID; renderCurrent(); return true; }
function refresh() { current.refreshKey += 1; renderCurrent(); return current.refreshKey; }
function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }
function setUnauthorized(owner) { state.unauthorized.push(owner); return true; }
function pendingKeys() { return state.pending.filter((e) => !e.resolved).map((e) => e.owner + "/" + e.kind); }
function resolveKind(kind, owner) {
  const entries = state.pending.filter((e) => !e.resolved && e.kind === kind && e.owner === owner);
  if (!entries.length) throw new Error("no pending " + kind + " for " + owner);
  for (const e of entries) { e.resolved = true; e.resolve(e.makeResponse()); }
  return entries.length;
}
function click(selector) {
  const el = document.querySelector(selector);
  if (!el) throw new Error("missing " + selector);
  el.click();
  return true;
}
function clickButtonText(label, scope) {
  const host = scope ? document.querySelector(scope) : document;
  const button = host && Array.from(host.querySelectorAll("button")).find((b) => b.textContent.trim() === label);
  if (!button) throw new Error("missing button " + label);
  button.click();
  return true;
}
function nextFrame() { return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))); }
function sessionOwner() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } }
function requestLines() { return state.requests.map((e) => e.method + " " + e.path + " " + e.auth); }
function consoleEntries() { return state.console.slice(); }

window.__h = {
  reset, mount, switchOwner, refresh, gate, setUnauthorized, resolveKind, click, clickButtonText,
  nextFrame, pendingKeys, text: () => document.body.innerText, sessionOwner,
  requests: requestLines, consoleEntries, onChangedCalls: () => state.onChangedCalls,
};
`;

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requests()");
const pendingKeys = () => evaluate("window.__h.pendingKeys()");
const onChangedCalls = () => evaluate("window.__h.onChangedCalls()");
const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await pendingKeys()).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);
const waitForSelector = (selector, label) => waitFor(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), label);
const gate = (owner, kind) => evaluate(`window.__h.gate(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const resolveKind = (owner, kind) => evaluate(`window.__h.resolveKind(${JSON.stringify(kind)}, ${JSON.stringify(owner)})`);
const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};

async function assertOwnerSwitchViewport(label) {
  await evaluate("window.__h.reset()");
  await evaluate("window.__h.mount('owner-a')");
  await waitForText("Mua hàng của chủ A", `${label}: owner A statement`);
  let body = await text();
  assert.ok(body.includes("Thẻ A"), `${label}: A wallet painted`);
  assert.ok(body.includes("11.111 đ"), `${label}: A statement amount painted`);
  assert.ok(body.includes("Ví tín dụng"), `${label}: A wallet selector painted`);
  assert.ok(body.includes("Thêm giao dịch") && body.includes("Thanh toán thẻ"), `${label}: A action labels painted`);

  // Defer an A refresh so wallet/category/statement reads are in flight.
  for (const kind of ["wallets", "categories", "statement:card-a"]) await gate("owner-a", kind);
  await evaluate("window.__h.refresh()");
  await waitForPending("owner-a", "wallets");
  await waitForPending("owner-a", "categories");
  await waitForPending("owner-a", "statement:card-a");
  assert.ok((await text()).includes("Thẻ A"), `${label}: A keeps its painted card while the refresh is deferred`);

  // Defer B as well so the transition frame is observable.
  for (const kind of ["wallets", "categories", "statement:card-b"]) await gate("owner-b", kind);
  const beforeSwitch = (await requests()).length;
  await evaluate("window.__h.switchOwner('owner-b')");
  await evaluate("window.__h.nextFrame()");
  const transition = await text();
  assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", `${label}: stored session is B`);
  assert.ok(transition.includes("Đang tải sổ tín dụng"), `${label}: transition shows ledger loading`);
  for (const hidden of ["Thẻ A", "Mua hàng của chủ A", "11.111 đ", "Ví tín dụng", "Thêm giao dịch", "Thanh toán thẻ", "Dư nợ hiện tại"]) {
    assert.ok(!transition.includes(hidden), `${label}: first transition frame must hide "${hidden}"`);
  }

  await resolveKind("owner-b", "wallets");
  await resolveKind("owner-b", "categories");
  await waitForPending("owner-b", "statement:card-b");
  await resolveKind("owner-b", "statement:card-b");
  await waitForText("Mua hàng của chủ B", `${label}: owner B statement`);
  body = await text();
  assert.ok(body.includes("Thẻ B") && body.includes("22.222 đ"), `${label}: B data painted`);
  assert.ok(body.includes("Thêm giao dịch") && body.includes("Thanh toán thẻ"), `${label}: B action labels painted`);
  assert.ok(!body.includes("Thẻ A") && !body.includes("Mua hàng của chủ A"), `${label}: A data absent after B paints`);

  // Late A responses must be discarded.
  await resolveKind("owner-a", "wallets");
  await resolveKind("owner-a", "categories");
  await resolveKind("owner-a", "statement:card-a");
  await sleep(300);
  body = await text();
  assert.ok(body.includes("Thẻ B") && body.includes("Mua hàng của chủ B"), `${label}: B survives late A responses`);
  for (const leaked of ["Thẻ A", "Mua hàng của chủ A", "11.111 đ"]) {
    assert.ok(!body.includes(leaked), `${label}: late A response must not repaint "${leaked}"`);
  }

  const post = (await requests()).slice(beforeSwitch);
  assert.ok(post.some((line) => line === "GET /api/v1/credit/wallets/card-b/statement Bearer token-owner-b"), `${label}: B statement read with B Bearer`);
  for (const line of post) assert.ok(!line.includes("Bearer token-owner-a"), `${label}: no post-switch request reuses A's Bearer: ${line}`);
  const creditPost = post.filter((line) => line.includes("/api/v1/credit/"));
  assert.ok(creditPost.length >= 1, `${label}: post-switch credit reads exist`);
  for (const line of creditPost) assert.ok(line.endsWith("Bearer token-owner-b"), `${label}: every post-switch credit request has B Bearer: ${line}`);
  await assertCleanConsole(`${label}: owner switch`);
}

test("CreditLedgerPanel owner isolation: real Chromium", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-credit-owner-switch-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    server = await createServer({ root: appRoot, configFile: path.join(appRoot, "vite.config.ts"), plugins: [harnessPlugin], server: { host: "127.0.0.1", port: 0, hmr: false } });
    await server.listen();
    const port = server.httpServer.address().port;

    const chromeArgs = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
    chromeArgs.push("--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, "about:blank");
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

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the credit harness to load");

    const viewports = [
      { label: "375px", width: 375, height: 812, mobile: true },
      { label: "desktop", width: 1280, height: 900, mobile: false },
    ];
    for (const viewport of viewports) {
      await t.test(`${viewport.label}: first frame hides A, late A cannot repaint B, B Bearer only`, async () => {
        await call("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.mobile });
        await assertOwnerSwitchViewport(viewport.label);
      });
    }

    await t.test("375px: B 401 must not leave A's data on screen", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Mua hàng của chủ A", "A painted before B 401");
      const beforeSwitch = (await requests()).length;

      await evaluate("window.__h.setUnauthorized('owner-b')");
      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForText("Không thể tải ví tín dụng.", "the real wallet-load error banner");

      const body = await text();
      for (const leaked of ["Thẻ A", "Mua hàng của chủ A", "11.111 đ", "Ví tín dụng", "Thêm giao dịch", "Thanh toán thẻ"]) {
        assert.ok(!body.includes(leaked), `B's 401 must not show "${leaked}"`);
      }
      const post = (await requests()).slice(beforeSwitch);
      assert.ok(post.some((line) => line.startsWith("POST /api/v1/auth/refresh")), "B's 401 really exercised the refresh lineage");
      for (const line of post) assert.ok(!line.includes("Bearer token-owner-a"), `B's 401 must not use A's Bearer: ${line}`);
      await assertCleanConsole("B 401");
    });

    await t.test("375px: pending A mutation must not reload B or read A's wallet under B's token", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Mua hàng của chủ A", "A painted before the pending mutation");

      await evaluate("window.__h.click('[aria-label=\"Xóa bút toán Mua hàng\"]')");
      await waitForSelector('[role="dialog"]', "the delete confirmation");
      await gate("owner-a", "delete");
      await evaluate("window.__h.clickButtonText('Xóa', '[role=\"dialog\"]')");
      await waitForPending("owner-a", "delete");
      assert.equal((await text()).includes("Xóa bút toán tín dụng?"), true, "the real delete confirmation is open");

      const beforeSwitch = (await requests()).length;
      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForText("Mua hàng của chủ B", "owner B painted before the late A mutation resolves");
      await sleep(200);
      const settledRequests = (await requests()).length;
      const settledOnChanged = await onChangedCalls();

      await resolveKind("owner-a", "delete");
      await sleep(500);
      const after = (await requests()).slice(settledRequests);
      assert.deepEqual(after, [], "A's late mutation completion must not trigger any B request/reload");
      assert.equal(await onChangedCalls(), settledOnChanged, "A's late mutation must not advance B's refresh callback");
      const lateStatement = after.filter((line) => line.includes("/api/v1/credit/wallets/card-a/statement"));
      assert.deepEqual(lateStatement, [], "A's late mutation must not read A's wallet under B's session");
      const body = await text();
      assert.ok(body.includes("Thẻ B") && body.includes("Mua hàng của chủ B"), "B's view is intact");
      assert.ok(!body.includes("Mua hàng của chủ A"), "A's entry does not reappear");
      assert.ok((await requests()).length > beforeSwitch, "the switch itself really issued B reads");
      await assertCleanConsole("pending A mutation");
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
