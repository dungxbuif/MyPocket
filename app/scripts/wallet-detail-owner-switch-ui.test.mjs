// WalletDetailRoutePanel owner-switch + route-state acceptance (real Chromium).
//
// Vite serves the production WalletDetailRoutePanel. Only window.fetch is mocked
// at the browser boundary, and every response is chosen from the Bearer owner.
// Proven on the real component:
//   1. basic, goal and credit targets render through the reused panels.
//   2. a missing or foreign wallet id shows an unavailable state with a back
//      action, not another owner's wallet.
//   3. an owner switch shows a loading/empty first frame; a held owner-A read
//      can never repaint owner B, and every post-switch request uses B's Bearer.
//   4. a B 401 paints the session-expired unavailable state and never reuses A.
//   5. an owner-A credit write completing after the switch cannot refresh B,
//      issue a B request, or read A's wallet with B's token.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>wallet detail owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:wallet-detail-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "wallet-detail-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:wallet-detail-owner-switch") return "\0virtual:wallet-detail-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:wallet-detail-owner-switch") return HARNESS_SOURCE;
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
import { WalletDetailRoutePanel } from "/src/atomic/organisms/WalletDetailRoutePanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";

const profile = (id) => ({
  id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const WALLETS = {
  "owner-a": [
    { id: "wallet-a", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 125000, is_in_total: true, description: null },
    { id: "goal-a", name: "Sổ tiết kiệm A", type: "goal", currency: "VND", opening_balance: 1000000, current_balance: 4000000, is_in_total: true, target_amount: 10000000, target_date: "2027-06-30", description: null },
    { id: "card-a", name: "Thẻ A", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true, credit_limit: 50000000, available_credit: 49988889, description: null },
  ],
  "owner-b": [
    { id: "wallet-b", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null },
    { id: "card-b", name: "Thẻ B", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true, credit_limit: 90000000, available_credit: 89977778, description: null },
  ],
};

const CATEGORIES = {
  "owner-a": [
    { id: "cat-a", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê A", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
    { id: "cat-a2", owner_id: null, parent_id: null, kind: "income", name: "Thu A", icon_key: "cash", is_system: false, is_active: true, wallet_ids: [] },
  ],
  "owner-b": [
    { id: "cat-b", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê B", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
    { id: "cat-b2", owner_id: null, parent_id: null, kind: "income", name: "Thu B", icon_key: "cash", is_system: false, is_active: true, wallet_ids: [] },
  ],
};

const row = (id, owner, walletID, note, amount) => ({
  id, owner_id: owner, wallet_id: walletID, category_id: "cat-" + (owner === "owner-a" ? "a" : "b"),
  type: "expense", amount, occurred_at: "2026-12-01T10:00:00Z", note,
  included_in_reports: false, transfer_id: null,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
});

const TRANSACTIONS = {
  "owner-a": [row("txn-a", "owner-a", "wallet-a", "Cà phê A", 25000), row("txn-goal-a", "owner-a", "goal-a", "Nạp tiết kiệm A", 3000000)],
  "owner-b": [row("txn-b", "owner-b", "wallet-b", "Cà phê B", 35000)],
};

const creditItem = (id, owner, walletID, note) => ({
  id, owner_id: owner, wallet_id: walletID, type: "expense", amount: 12000, credit_kind: "purchase",
  occurred_at: "2026-12-01T10:00:00Z", included_in_reports: false, note,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
});

const STATEMENTS = {
  "card-a": { wallet_id: "card-a", credit_limit: 50000000, balance: 11111, available_credit: 49988889, amount_due: 7500, payment_status: "due", items: [creditItem("txn-ca", "owner-a", "card-a", "Mua hàng của chủ A")] },
  "card-b": { wallet_id: "card-b", credit_limit: 90000000, balance: 22222, available_credit: 89977778, amount_due: 8500, payment_status: "partial", items: [creditItem("txn-cb", "owner-b", "card-b", "Mua hàng của chủ B")] },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });

const state = { requests: [], pending: [], gates: {}, unauthorized: [], console: [], recording: false, frames: [], onChangedCalls: 0, backCalls: 0 };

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

  if (pathName === "/api/v1/auth/refresh" && method === "POST") return json({ error: "fixture session revoked" }, 401);
  if (method === "GET" && pathName === "/api/v1/wallets") {
    if (state.unauthorized.includes(owner)) return json({ error: "Phiên đăng nhập của " + owner + " đã hết hạn (fixture)" }, 401);
    return maybeDefer(owner, "wallets", () => json({ data: WALLETS[owner] ?? [] }));
  }
  if (method === "GET" && pathName === "/api/v1/transactions") {
    if (state.unauthorized.includes(owner)) return json({ error: "unauthorized fixture" }, 401);
    return maybeDefer(owner, "transactions", () => json({ data: TRANSACTIONS[owner] ?? [] }));
  }
  if (method === "GET" && pathName === "/api/v1/categories") {
    if (state.unauthorized.includes(owner)) return json({ error: "unauthorized fixture" }, 401);
    return maybeDefer(owner, "categories", () => json({ data: CATEGORIES[owner] ?? [] }));
  }
  const statement = pathName.match(/^\/api\/v1\/credit\/wallets\/([^/]+)\/statement$/);
  if (method === "GET" && statement) {
    const walletID = decodeURIComponent(statement[1]);
    return maybeDefer(owner, "statement:" + walletID, () => json({ data: STATEMENTS[walletID] }));
  }
  const removal = pathName.match(/^\/api\/v1\/credit\/wallets\/([^/]+)\/entries\/[^/]+$/);
  if (method === "DELETE" && removal) {
    return maybeDefer(owner, "delete", () => noContent());
  }
  const travel = pathName === "/api/v1/travel/events";
  if (method === "GET" && travel) return json({ data: [] });
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

let root = null;
let current = { ownerID: "", walletId: "", refreshKey: 0 };

function frameSnapshot() {
  return {
    text: document.body.innerText,
    buttons: Array.from(document.querySelectorAll("button")).map((button) => ({
      label: button.getAttribute("aria-label") || "",
      text: (button.textContent || "").trim(),
      disabled: button.disabled === true,
    })),
  };
}

function Probe(props) {
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push(frameSnapshot());
  });
  return React.createElement(WalletDetailRoutePanel, props);
}

function renderCurrent() {
  const element = React.createElement(Probe, {
    ownerID: current.ownerID,
    walletId: current.walletId,
    refreshKey: current.refreshKey,
    onBack: function () { state.backCalls += 1; },
    onChanged: function () { state.onChangedCalls += 1; current.refreshKey += 1; },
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
  state.recording = false;
  state.frames = [];
  state.onChangedCalls = 0;
  state.backCalls = 0;
  current = { ownerID: "", walletId: "", refreshKey: 0 };
  document.getElementById("root").innerHTML = "";
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}
function mount(ownerID, walletId) {
  unmount();
  current = { ownerID, walletId, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return true;
}
function switchOwner(ownerID, walletId) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  current.walletId = walletId;
  current.refreshKey = 0;
  renderCurrent();
  return true;
}
async function switchOwnerFrames(ownerID, walletId) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    current.ownerID = ownerID;
    current.walletId = walletId;
    current.refreshKey = 0;
    renderCurrent();
    for (let attempt = 0; attempt < 200 && state.frames.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    return state.frames.slice();
  } finally {
    state.recording = false;
  }
}
function refresh() { current.refreshKey += 1; renderCurrent(); return current.refreshKey; }
function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }
function setUnauthorized(owner) { state.unauthorized.push(owner); return true; }
function pendingKeys() { return state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind); }
function resolveKind(owner, kind) {
  const entries = state.pending.filter((entry) => !entry.resolved && entry.owner === owner && entry.kind === kind);
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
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
  const button = host && Array.from(host.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
  if (!button) throw new Error("missing button " + label);
  button.click();
  return true;
}
function nextFrame() { return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))); }
function requestLines() { return state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth); }
function consoleEntries() { return state.console.slice(); }
function overflow() { const doc = document.documentElement; return { scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth, bodyScrollWidth: document.body.scrollWidth }; }

window.__h = {
  reset, mount, switchOwner, switchOwnerFrames, refresh, gate, setUnauthorized, resolveKind,
  click, clickButtonText, nextFrame, pendingKeys, text: () => document.body.innerText, snapshot: frameSnapshot,
  requests: requestLines, consoleEntries, overflow,
  onChangedCalls: () => state.onChangedCalls, backCalls: () => state.backCalls,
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
const resolveKind = (owner, kind) => evaluate(`window.__h.resolveKind(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const progressLabels = () => evaluate("Array.from(document.querySelectorAll('[role=\"progressbar\"]')).map((el) => el.getAttribute('aria-label'))");
const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};
const assertNoOverflow = async (label, width) => {
  const metrics = await evaluate("window.__h.overflow()");
  assert.ok(metrics.scrollWidth <= width + 1, `${label}: document scrollWidth ${metrics.scrollWidth} must fit ${width}px`);
  assert.ok(metrics.bodyScrollWidth <= width + 1, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit ${width}px`);
};

async function mountA(walletID) {
  await evaluate("window.__h.reset()");
  await evaluate(`window.__h.mount("owner-a", ${JSON.stringify(walletID)})`);
  return true;
}

test("WalletDetailRoutePanel route states and owner isolation: real Chromium", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-wallet-detail-owner-switch-"));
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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the wallet detail harness to load");

    await t.test("375px: basic, goal and credit wallets reuse the existing detail panels without overflow", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await mountA("wallet-a");
      await waitForText("Số dư hiện tại", "owner A basic detail");
      let body = await text();
      assert.ok(body.includes("Tiền mặt A"), "the basic wallet name paints in the detail header");
      assert.ok(body.includes("Cà phê A"), "the basic detail shows its owner-scoped history");
      assert.ok(body.includes("Chọn ví"), "the detail route offers the back action");
      assert.ok(body.includes("Thêm giao dịch"), "the reused detail panel keeps its write entry point");
      await assertNoOverflow("basic 375px", 375);

      await evaluate("window.__h.mount('owner-a', 'goal-a')");
      await waitForText("CẦN THÊM", "owner A goal detail");
      body = await text();
      assert.ok(body.includes("Sổ tiết kiệm A"), "the goal wallet name paints");
      assert.ok(body.includes("Mục tiêu"), "the goal summary paints its target");
      assert.ok((await progressLabels()).includes("Tiến độ tiết kiệm"), "the goal summary paints its progress");
      await assertNoOverflow("goal 375px", 375);

      await evaluate("window.__h.mount('owner-a', 'card-a')");
      await waitForText("Mua hàng của chủ A", "owner A credit statement");
      body = await text();
      assert.ok(body.includes("Thẻ A") && body.includes("Dư nợ hiện tại"), "the credit detail paints the reused credit panel");
      assert.ok(body.includes("Thêm giao dịch") && body.includes("Thanh toán thẻ"), "the credit actions stay available");
      await assertNoOverflow("credit 375px", 375);
      await assertCleanConsole("375px detail panels");
    });

    await t.test("desktop: the same detail panels do not overflow", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await evaluate("window.__h.mount('owner-a', 'wallet-a')");
      await waitForText("Cà phê A", "desktop basic detail");
      await assertNoOverflow("basic desktop", 1280);
      await evaluate("window.__h.mount('owner-a', 'goal-a')");
      await waitForText("CẦN THÊM", "desktop goal detail");
      await assertNoOverflow("goal desktop", 1280);
      await evaluate("window.__h.mount('owner-a', 'card-a')");
      await waitForText("Mua hàng của chủ A", "desktop credit detail");
      await assertNoOverflow("credit desktop", 1280);
      await assertCleanConsole("desktop detail panels");
    });

    await t.test("375px: missing and foreign wallet ids show a useful unavailable state", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await mountA("wallet-missing");
      await waitForText("Ví này không khả dụng cho tài khoản hiện tại.", "the missing-wallet unavailable state");
      let body = await text();
      assert.ok(body.includes("Chọn ví"), "the unavailable state still offers back");
      assert.ok(!body.includes("Tiền mặt A"), "a missing id never falls back to another wallet");

      await evaluate("window.__h.mount('owner-b', 'wallet-a')");
      await waitForText("Ví này không khả dụng cho tài khoản hiện tại.", "the foreign-wallet unavailable state");
      body = await text();
      assert.ok(!body.includes("Tiền mặt A") && !body.includes("Cà phê A"), "owner B cannot see owner A's wallet through a deep link");
      assert.ok(body.includes("Chọn ví"), "the foreign-wallet state offers back");
      const foreignReads = (await requests()).filter((line) => line.startsWith("GET /api/v1/wallets "));
      assert.ok(foreignReads.some((line) => line.endsWith("Bearer token-owner-b")), "the foreign check used B's own wallet list");
      await assertCleanConsole("missing/foreign wallet");
    });

    await t.test("375px: first owner-switch frame hides A and late A reads cannot repaint B", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await mountA("wallet-a");
      await waitForText("Cà phê A", "owner A painted before the switch");

      for (const kind of ["wallets", "transactions", "categories"]) await gate("owner-a", kind);
      await evaluate("window.__h.refresh()");
      await waitForPending("owner-a", "wallets");
      await waitForPending("owner-a", "transactions");
      await waitForPending("owner-a", "categories");
      assert.ok((await text()).includes("Cà phê A"), "A keeps its painted detail while the refresh is deferred");

      for (const kind of ["wallets", "transactions", "categories"]) await gate("owner-b", kind);
      const beforeSwitch = (await requests()).length;
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', 'wallet-b')");
      assert.ok(frames.length > 0, "the owner switch really rendered a transition frame");
      const transition = frames[0];
      assert.ok(transition.text.includes("Đang tải ví..."), "the transition frame shows a load state");
      for (const leaked of ["Tiền mặt A", "Cà phê A", "Số dư hiện tại", "Thêm giao dịch"]) {
        assert.ok(!transition.text.includes(leaked), `the first transition frame must hide "${leaked}"`);
        assert.ok(!transition.buttons.some((button) => button.text === leaked || button.label === leaked), `the first transition frame must not expose "${leaked}" as an action`);
      }

      await resolveKind("owner-b", "wallets");
      await resolveKind("owner-b", "transactions");
      await resolveKind("owner-b", "categories");
      await waitForText("Cà phê B", "owner B detail");
      let body = await text();
      assert.ok(body.includes("Ví của Chủ B"), "B's wallet name paints");
      assert.ok(!body.includes("Tiền mặt A") && !body.includes("Cà phê A"), "A's content is gone once B paints");

      await resolveKind("owner-a", "wallets");
      await resolveKind("owner-a", "transactions");
      await resolveKind("owner-a", "categories");
      await sleep(300);
      body = await text();
      assert.ok(body.includes("Cà phê B") && body.includes("Ví của Chủ B"), "B survives the late A reads");
      for (const leaked of ["Tiền mặt A", "Cà phê A", "125.000 đ"]) {
        assert.ok(!body.includes(leaked), `a late A read must not repaint "${leaked}"`);
      }
      const post = (await requests()).slice(beforeSwitch);
      assert.ok(post.some((line) => line.endsWith("Bearer token-owner-b")), "post-switch reads use B's Bearer");
      for (const line of post) assert.ok(!line.includes("Bearer token-owner-a"), `no post-switch request reuses A's Bearer: ${line}`);
      await assertCleanConsole("owner switch");
    });

    await t.test("375px: B 401 shows the session-expired unavailable state and never falls back to A", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await mountA("wallet-a");
      await waitForText("Cà phê A", "A painted before B 401");
      await evaluate("window.__h.setUnauthorized('owner-b')");
      const beforeSwitch = (await requests()).length;
      await evaluate("window.__h.switchOwner('owner-b', 'wallet-b')");
      await waitForText("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.", "B's session-expired state");

      const body = await text();
      for (const leaked of ["Tiền mặt A", "Cà phê A", "Số dư hiện tại", "Thêm giao dịch"]) {
        assert.ok(!body.includes(leaked), `B's 401 must not show "${leaked}"`);
      }
      assert.ok(body.includes("Chọn ví"), "the 401 state offers back");
      const post = (await requests()).slice(beforeSwitch);
      assert.ok(post.some((line) => line.startsWith("POST /api/v1/auth/refresh")), "B's 401 really exercised the refresh lineage");
      for (const line of post) assert.ok(!line.includes("Bearer token-owner-a"), `B's 401 must not use A's Bearer: ${line}`);
      await assertCleanConsole("B 401");
    });

    await t.test("375px: a late A credit write cannot refresh B, leak A, or read A under B's token", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await mountA("card-a");
      await waitForText("Mua hàng của chủ A", "A credit statement before the pending write");

      await evaluate("window.__h.click('[aria-label=\"Xóa bút toán Mua hàng\"]')");
      await waitForSelector('[role="dialog"]', "the credit delete confirmation");
      await gate("owner-a", "delete");
      await evaluate("window.__h.clickButtonText('Xóa', '[role=\"dialog\"]')");
      await waitForPending("owner-a", "delete");
      assert.ok((await text()).includes("Xóa bút toán tín dụng?"), "the real delete confirmation is open");

      for (const kind of ["wallets", "transactions", "categories", "statement:card-b"]) await gate("owner-b", kind);
      const beforeSwitch = (await requests()).length;
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', 'card-b')");
      assert.ok(frames[0].text.includes("Đang tải ví..."), "the credit owner switch also starts empty");
      assert.ok(!frames[0].text.includes("Mua hàng của chủ A"), "the credit transition frame hides A's statement");

      await resolveKind("owner-b", "wallets");
      await resolveKind("owner-b", "transactions");
      await resolveKind("owner-b", "categories");
      await waitForPending("owner-b", "statement:card-b");
      await resolveKind("owner-b", "statement:card-b");
      await waitForText("Mua hàng của chủ B", "B credit statement");

      const settledRequests = (await requests()).length;
      const settledOnChanged = await onChangedCalls();
      await resolveKind("owner-a", "delete");
      await sleep(500);
      const after = (await requests()).slice(settledRequests);
      assert.deepEqual(after, [], "A's late mutation completion must not trigger any B request or reload");
      assert.equal(await onChangedCalls(), settledOnChanged, "A's late mutation must not advance B's refresh callback");
      for (const line of (await requests()).slice(beforeSwitch)) {
        assert.ok(!line.includes("Bearer token-owner-a"), `post-switch request must not use A's Bearer: ${line}`);
      }
      const body = await text();
      assert.ok(body.includes("Thẻ B") && body.includes("Mua hàng của chủ B"), "B's credit detail is intact");
      assert.ok(!body.includes("Mua hàng của chủ A"), "A's statement never reappears");
      await assertCleanConsole("late A credit write");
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
