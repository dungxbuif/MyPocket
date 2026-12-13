// WalletManagementPanel owner-switch acceptance (real Chromium).
//
// Vite serves the production `WalletManagementPanel` inside a real TanStack
// memory router (the panel calls `useNavigate`), and only `window.fetch` is
// mocked at the browser boundary. Every response is chosen from the Bearer
// owner that actually sent the request.
//
// Proven:
//  1. A keyed remount (the FinancePrototypePage wiring) paints a loading first
//     frame for B that hides A's wallet names, balances and detail actions.
//  2. A prop-only owner change on the same React instance is also fenced: the
//     first transition frame cannot paint A. A late A wallet/transaction/
//     category read can never repaint B.
//  3. After the switch, every request carries B's Bearer only.
//  4. B's 401 (the real refresh lineage fails) never leaves A's data on screen.
//  5. An owner-A wallet delete that resolves after switching to B must not
//     reload B, call B's refresh callback, or issue any request under B.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

test("FinancePrototypePage binds WalletManagementPanel to ownerID and keys it per owner", async () => {
  const source = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  const start = source.indexOf("<WalletManagementPanel");
  assert.ok(start !== -1, "FinancePrototypePage must still render WalletManagementPanel");
  const end = source.indexOf("/>", start);
  assert.ok(end !== -1, "WalletManagementPanel invocation must be self-closing JSX");
  const invocation = source.slice(start, end);
  assert.match(invocation, /key=\{auth\.user\?\.id \?\? ""\}/, "WalletManagementPanel must remount per owner");
  assert.match(invocation, /ownerID=\{auth\.user\?\.id \?\? ""\}/, "WalletManagementPanel must receive the current ownerID");
});

test("WalletManagementPanel only keeps the wallet CRUD write path", async () => {
  const source = await readFile(new URL("../src/atomic/organisms/WalletManagementPanel.tsx", import.meta.url), "utf8");
  for (const expected of ["createWallet", "updateWallet", "deleteWallet"]) {
    assert.ok(source.includes(expected), `wallet management must keep the existing ${expected} path`);
  }
  for (const forbidden of ["createTransaction", "updateTransaction", "deleteTransaction", "createTransfer"]) {
    assert.ok(!source.includes(forbidden), `wallet management must not add a second financial write path (${forbidden})`);
  }
});

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>wallet management owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:wallet-management-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "wallet-management-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:wallet-management-owner-switch") return "\0virtual:wallet-management-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:wallet-management-owner-switch") return HARNESS_SOURCE;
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
import { Outlet, RouterProvider, createRootRoute, createRoute, createRouter, createMemoryHistory } from "@tanstack/react-router";
import { WalletManagementPanel } from "/src/atomic/organisms/WalletManagementPanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";
import "/src/styles.css";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";

const profile = (id) => ({
  id: id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const WALLETS = {
  "owner-a": [
    { id: "wallet-a", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 125000, is_in_total: true, description: null },
    { id: "goal-a", name: "Sổ tiết kiệm A", type: "goal", currency: "VND", opening_balance: 1000000, current_balance: 4000000, is_in_total: false, target_amount: 10000000, target_date: "2027-06-30", description: null },
  ],
  "owner-b": [
    { id: "wallet-b", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null },
  ],
};

const row = (id, owner, walletID, note, amount) => ({
  id: id, owner_id: owner, wallet_id: walletID, category_id: "cat-" + (owner === "owner-a" ? "a" : "b"),
  type: "expense", amount: amount, occurred_at: "2026-12-01T10:00:00Z", note: note,
  included_in_reports: false, transfer_id: null,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
});

const TRANSACTIONS = {
  "owner-a": [row("txn-a", "owner-a", "wallet-a", "Cà phê A", 25000)],
  "owner-b": [],
};

const CATEGORIES = {
  "owner-a": [{ id: "cat-a", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê A", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] }],
  "owner-b": [{ id: "cat-b", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê B", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] }],
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });

const state = { requests: [], pending: [], gates: {}, unauthorized: [], console: [], recording: false, frames: [], onChangedCalls: 0, confirms: [], mounts: 0 };

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });
window.confirm = (message) => { state.confirms.push(String(message)); return true; };

function maybeDefer(owner, kind, makeResponse) {
  if (state.gates[owner + ":" + kind]) {
    return new Promise((resolve) => state.pending.push({ owner: owner, kind: kind, makeResponse: makeResponse, resolve: resolve, resolved: false }));
  }
  return makeResponse();
}

window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method: method, auth: auth });

  if (pathName === "/api/v1/auth/refresh" && method === "POST") return json({ error: "fixture session revoked" }, 401);
  if (method === "GET" && pathName === "/api/v1/wallets") {
    if (state.unauthorized.includes(owner)) return json({ error: "Phiên đăng nhập của " + owner + " đã hết hạn (fixture)" }, 401);
    return maybeDefer(owner, "wallets", () => json({ data: WALLETS[owner] || [] }));
  }
  if (method === "GET" && pathName === "/api/v1/transactions") {
    if (state.unauthorized.includes(owner)) return json({ error: "unauthorized fixture" }, 401);
    return maybeDefer(owner, "transactions", () => json({ data: TRANSACTIONS[owner] || [] }));
  }
  if (method === "GET" && pathName === "/api/v1/categories") {
    if (state.unauthorized.includes(owner)) return json({ error: "unauthorized fixture" }, 401);
    return maybeDefer(owner, "categories", () => json({ data: CATEGORIES[owner] || [] }));
  }
  const walletMatch = pathName.match(/^\/api\/v1\/wallets\/([^/]+)$/);
  if (walletMatch && (method === "PATCH" || method === "DELETE")) {
    const walletID = decodeURIComponent(walletMatch[1]);
    if (state.unauthorized.includes(owner)) return json({ error: "unauthorized fixture" }, 401);
    return maybeDefer(owner, method.toLowerCase() + ":" + walletID, () => method === "DELETE" ? noContent() : json({ data: { id: walletID, name: "updated", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true } }));
  }
  if (method === "POST" && pathName === "/api/v1/wallets") {
    return maybeDefer(owner, "create", () => json({ data: { id: "wallet-new-" + owner, name: "new", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true } }, 201));
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

const listeners = new Set();
let snapshot = { ownerID: "", keyed: false, refreshKey: 0 };
function subscribe(listener) { listeners.add(listener); return function () { listeners.delete(listener); }; }
function getSnapshot() { return snapshot; }
function commit(next) {
  snapshot = Object.assign({}, snapshot, next);
  listeners.forEach(function (listener) { listener(); });
}

function frameSnapshot() {
  return {
    text: document.body.innerText,
    buttons: Array.from(document.querySelectorAll("button")).map(function (button) {
      return {
        label: button.getAttribute("aria-label") || "",
        text: (button.textContent || "").trim(),
        disabled: button.disabled === true,
      };
    }),
  };
}

function Probe(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  // Layout effects run after this commit's DOM mutations but before the panel's
  // passive clearing effect, so this records exactly the transition frame.
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push(frameSnapshot());
  });
  return React.createElement(WalletManagementPanel, props);
}

function WalletHost() {
  const ownerState = React.useSyncExternalStore(subscribe, getSnapshot);
  if (!ownerState.ownerID) return null;
  return React.createElement(Probe, {
    key: ownerState.keyed ? ownerState.ownerID : undefined,
    ownerID: ownerState.ownerID,
    refreshKey: ownerState.refreshKey,
    onChanged: function () {
      state.onChangedCalls += 1;
      commit({ refreshKey: ownerState.refreshKey + 1 });
    },
  });
}

function Root() { return React.createElement(Outlet); }
function LedgerRoute() { return React.createElement("div", null, "Ledger route"); }
function WalletDetailRoute() { return React.createElement("div", null, "Wallet detail route"); }

const rootRoute = createRootRoute({ component: Root });
const listRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/wallets", component: WalletHost });
const detailRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/wallets/$walletId", component: WalletDetailRoute });
const ledgerRoute = createRoute({ getParentRoute: () => rootRoute, path: "transactions", component: LedgerRoute });
const routeTree = rootRoute.addChildren([listRoute, detailRoute, ledgerRoute]);
const router = createRouter({ routeTree: routeTree, history: createMemoryHistory({ initialEntries: ["/account/wallets"] }) });

let root = null;

function renderCurrent() {
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(React.createElement(RouterProvider, { router: router }));
}

function unmount() {
  if (root) { root.unmount(); root = null; }
}

function sessionFor(ownerID) {
  return { token: "token-" + ownerID, user: profile(ownerID), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-" + ownerID, refreshExpiresAt: "2027-06-01T00:00:00Z" };
}

function resolveAllPending() {
  for (const entry of state.pending) if (!entry.resolved) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
}

async function reset() {
  commit({ ownerID: "", keyed: false, refreshKey: 0 });
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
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
  state.confirms = [];
  state.mounts = 0;
  if (!root) document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

function mount(ownerID, keyed) {
  writeSession(sessionFor(ownerID));
  commit({ ownerID: ownerID, keyed: !!keyed, refreshKey: 0 });
  if (!root) renderCurrent();
  return state.mounts;
}

function switchOwner(ownerID, keyed) {
  writeSession(sessionFor(ownerID));
  commit({ ownerID: ownerID, keyed: !!keyed, refreshKey: 0 });
  return state.mounts;
}

async function switchOwnerFrames(ownerID, keyed) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    commit({ ownerID: ownerID, keyed: !!keyed, refreshKey: 0 });
    return await settleFrames();
  } finally {
    state.recording = false;
  }
}

async function settleFrames() {
  for (let attempt = 0; attempt < 200 && state.frames.length === 0; attempt += 1) {
    await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 5); });
  }
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 20); });
  return state.frames.slice();
}

function refresh() {
  commit({ refreshKey: snapshot.refreshKey + 1 });
  return snapshot.refreshKey;
}

function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }
function setUnauthorized(owner) { state.unauthorized.push(owner); return true; }
function pendingKeys() { return state.pending.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner + "/" + entry.kind; }); }
function resolveKind(owner, kind) {
  const entries = state.pending.filter(function (entry) { return !entry.resolved && entry.owner === owner && entry.kind === kind; });
  if (!entries.length) throw new Error("no pending " + kind + " for " + owner);
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  return entries.length;
}

function button(label) {
  return Array.from(document.querySelectorAll("button")).find(function (item) { return (item.textContent || "").trim() === label; }) || null;
}
function clickButtonText(label) {
  const match = button(label);
  if (!match) throw new Error("missing button " + label);
  match.click();
  return true;
}
function clickButtonContaining(text) {
  const match = Array.from(document.querySelectorAll("button")).find(function (item) { return (item.textContent || "").includes(text); });
  if (!match) throw new Error("missing button containing " + text);
  match.click();
  return true;
}
function nextFrame() { return new Promise(function (resolve) { requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(true); }); }); }); }
function sessionOwner() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } }
function requestLines() { return state.requests.map(function (entry) { return entry.method + " " + entry.path + " " + entry.auth; }); }
function consoleEntries() { return state.console.slice(); }
function overflow() { const doc = document.documentElement; return { scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth, bodyScrollWidth: document.body.scrollWidth }; }

window.__h = {
  reset: reset, mount: mount, switchOwner: switchOwner, switchOwnerFrames: switchOwnerFrames, refresh: refresh,
  gate: gate, setUnauthorized: setUnauthorized, resolveKind: resolveKind, clickButtonText: clickButtonText,
  clickButtonContaining: clickButtonContaining, nextFrame: nextFrame, pendingKeys: pendingKeys,
  text: function () { return document.body.innerText; }, requests: requestLines, consoleEntries: consoleEntries,
  sessionOwner: sessionOwner, overflow: overflow, onChangedCalls: function () { return state.onChangedCalls; },
  confirms: function () { return state.confirms.slice(); }, mounts: function () { return state.mounts; },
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
const mounts = () => evaluate("window.__h.mounts()");
const confirms = () => evaluate("window.__h.confirms()");
const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await pendingKeys()).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);
const waitForSelector = (selector, label) => waitFor(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), label);
const gate = (owner, kind) => evaluate(`window.__h.gate(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const resolveKind = (owner, kind) => evaluate(`window.__h.resolveKind(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};
const assertNoOverflow = async (label, width) => {
  const metrics = await evaluate("window.__h.overflow()");
  assert.ok(metrics.scrollWidth <= width + 1, `${label}: document scrollWidth ${metrics.scrollWidth} must fit ${width}px`);
  assert.ok(metrics.bodyScrollWidth <= width + 1, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit ${width}px`);
};

const A_TEXT = ["Tiền mặt A", "125.000 đ", "Sổ tiết kiệm A", "4.000.000 đ"];
const B_TEXT = ["Ví của Chủ B", "70.000 đ"];
const A_DETAIL_LABEL = "Chi tiết Tiền mặt A";
const B_DETAIL_LABEL = "Chi tiết Ví của Chủ B";

const hasSelector = (selector) => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
const buttonSelector = (label) => `[aria-label="${label}"]`;

async function assertTransitionFrame(frame, label) {
  assert.ok(frame, `${label}: the owner switch must render a transition frame`);
  assert.ok(frame.text.includes("Đang tải ví..."), `${label}: the first transition frame shows the wallet loading state`);
  for (const leaked of A_TEXT) {
    assert.ok(!frame.text.includes(leaked), `${label}: the first transition frame must hide "${leaked}"`);
  }
  for (const leaked of [A_DETAIL_LABEL, "Tiền mặt A", "Sổ tiết kiệm A"]) {
    assert.ok(!frame.buttons.some((item) => item.text.includes(leaked) || item.label.includes(leaked)), `${label}: the first transition frame must not expose "${leaked}" as an action`);
  }
  assert.ok(!frame.buttons.some((item) => item.text === "Xóa ví"), `${label}: the first transition frame must not expose A's delete action`);
}

async function deferOwnerReads(owner, kinds) {
  for (const kind of kinds) await gate(owner, kind);
}

async function paintedOwnerA(label, keyed = true) {
  await evaluate("window.__h.reset()");
  await evaluate(`window.__h.mount('owner-a', ${keyed ? "true" : "false"})`);
  await waitForText("Tiền mặt A", `${label}: owner A wallet list`);
  const body = await text();
  assert.ok(body.includes("125.000 đ"), `${label}: A's wallet balance paints`);
  assert.ok(body.includes("Sổ tiết kiệm A"), `${label}: A's second wallet paints`);
  assert.ok(await hasSelector(buttonSelector(A_DETAIL_LABEL)), `${label}: A's detail action paints`);
}

async function assertOwnerB(label, beforeSwitch) {
  await waitForText("Ví của Chủ B", `${label}: owner B wallet list`);
  const body = await text();
  for (const marker of B_TEXT) assert.ok(body.includes(marker), `${label}: B paints "${marker}"`);
  for (const leaked of A_TEXT) assert.ok(!body.includes(leaked), `${label}: A must not stay visible ("${leaked}")`);
  assert.ok(await hasSelector(buttonSelector(B_DETAIL_LABEL)), `${label}: B's detail action paints`);
  assert.ok(!(await hasSelector(buttonSelector(A_DETAIL_LABEL))), `${label}: A's detail action is gone`);

  const post = (await requests()).slice(beforeSwitch);
  assert.ok(post.some((line) => line.endsWith("Bearer token-owner-b")), `${label}: post-switch reads use B's Bearer`);
  for (const line of post) assert.ok(!line.includes("Bearer token-owner-a"), `${label}: no post-switch request may reuse A's Bearer: ${line}`);
  const postWrites = post.filter((line) => line.startsWith("POST ") || line.startsWith("PATCH ") || line.startsWith("DELETE "));
  for (const line of postWrites) assert.ok(line.endsWith("Bearer token-owner-b"), `${label}: every post-switch write carries B's Bearer: ${line}`);
}

async function assertLateOwnerACannotRepaint(label) {
  await resolveKind("owner-a", "wallets");
  await resolveKind("owner-a", "transactions");
  await resolveKind("owner-a", "categories");
  await sleep(300);
  const body = await text();
  for (const marker of B_TEXT) assert.ok(body.includes(marker), `${label}: B survives the late A reads ("${marker}")`);
  for (const leaked of A_TEXT) assert.ok(!body.includes(leaked), `${label}: a late A read must not repaint "${leaked}"`);
  assert.ok(await hasSelector(buttonSelector(B_DETAIL_LABEL)), `${label}: B's detail action survives the late A reads`);
  assert.ok(!(await hasSelector(buttonSelector(A_DETAIL_LABEL))), `${label}: A's detail action does not reappear`);
}

test("WalletManagementPanel owner isolation: real Chromium", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-wallet-management-owner-switch-"));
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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the wallet management harness to load");

    await t.test("375px keyed: the page remount paints a loading first frame and B wins", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await paintedOwnerA("keyed 375px");

      await deferOwnerReads("owner-b", ["wallets", "transactions", "categories"]);
      const beforeSwitch = (await requests()).length;
      const mountsBefore = await mounts();
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', true)");
      await assertTransitionFrame(frames[0], "keyed 375px");
      assert.ok((await mounts()) > mountsBefore, "keyed 375px: the page wiring really remounts the panel for B");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "keyed 375px: the stored session is B");

      for (const kind of ["wallets", "transactions", "categories"]) await resolveKind("owner-b", kind);
      await assertOwnerB("keyed 375px", beforeSwitch);
      await assertNoOverflow("keyed 375px", 375);
      await assertCleanConsole("keyed owner switch");
    });

    await t.test("375px prop-only: the first transition frame cannot paint A without a remount key", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await paintedOwnerA("prop-only first frame", false);
      assert.ok((await text()).includes("125.000 đ"), "prop-only first frame: A is still painted right before the switch");

      await deferOwnerReads("owner-b", ["wallets", "transactions", "categories"]);
      const beforeSwitch = (await requests()).length;
      const mountsBefore = await mounts();
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', false)");
      await assertTransitionFrame(frames[0], "prop-only first frame");
      assert.equal(await mounts(), mountsBefore, "prop-only first frame: the same panel instance handled the owner change");

      for (const kind of ["wallets", "transactions", "categories"]) await resolveKind("owner-b", kind);
      await assertOwnerB("prop-only first frame", beforeSwitch);
      await assertCleanConsole("prop-only first frame");
    });

    await t.test("375px prop-only: late A reads cannot repaint B", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await paintedOwnerA("prop-only late reads", false);

      await deferOwnerReads("owner-a", ["wallets", "transactions", "categories"]);
      await evaluate("window.__h.refresh()");
      for (const kind of ["wallets", "transactions", "categories"]) await waitForPending("owner-a", kind);

      await deferOwnerReads("owner-b", ["wallets", "transactions", "categories"]);
      const beforeSwitch = (await requests()).length;
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', false)");
      await assertTransitionFrame(frames[0], "prop-only late reads");
      for (const kind of ["wallets", "transactions", "categories"]) await resolveKind("owner-b", kind);
      await assertOwnerB("prop-only late reads", beforeSwitch);
      await assertLateOwnerACannotRepaint("prop-only late reads");
      await assertCleanConsole("prop-only late reads");
    });

    await t.test("desktop keyed: the transition frame is fenced and the list does not overflow", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await paintedOwnerA("desktop");

      await deferOwnerReads("owner-b", ["wallets", "transactions", "categories"]);
      const beforeSwitch = (await requests()).length;
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', true)");
      await assertTransitionFrame(frames[0], "desktop");
      for (const kind of ["wallets", "transactions", "categories"]) await resolveKind("owner-b", kind);
      await assertOwnerB("desktop", beforeSwitch);
      await assertNoOverflow("desktop", 1280);
      await assertCleanConsole("desktop owner switch");
    });

    await t.test("375px: B 401 shows the load error and never leaves A's data on screen", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await paintedOwnerA("B 401");
      await evaluate("window.__h.setUnauthorized('owner-b')");
      const beforeSwitch = (await requests()).length;

      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', true)");
      await assertTransitionFrame(frames[0], "B 401");
      await waitForText("Không thể lưu thay đổi. Vui lòng thử lại.", "the wallet load error banner");

      const body = await text();
      for (const leaked of A_TEXT) assert.ok(!body.includes(leaked), `B's 401 must not show "${leaked}"`);
      const post = (await requests()).slice(beforeSwitch);
      assert.ok(post.some((line) => line.startsWith("POST /api/v1/auth/refresh")), "B's 401 really exercised the refresh lineage");
      for (const line of post) assert.ok(!line.includes("Bearer token-owner-a"), `B's 401 must not use A's Bearer: ${line}`);
      await assertCleanConsole("B 401");
    });

    await t.test("375px: a late A wallet delete cannot reload B or issue B traffic", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await paintedOwnerA("late A write");

      await evaluate("window.__h.clickButtonText('Sửa')");
      await waitForText("Xong", "the list edit mode");
      await evaluate("window.__h.clickButtonContaining('Tiền mặt A')");
      await waitForSelector('[role="dialog"]', "the wallet edit sheet");
      await waitForText("Sửa ví", "the wallet editor");
      assert.ok((await text()).includes("Xóa ví"), "the edit sheet exposes the existing delete action");

      await gate("owner-a", "delete:wallet-a");
      await evaluate("window.__h.clickButtonText('Xóa ví')");
      await waitForPending("owner-a", "delete:wallet-a");
      assert.equal((await confirms()).length, 1, "the real delete confirmation ran");
      assert.ok((await confirms())[0].includes("Xóa vĩnh viễn ví này?"), "the delete warning is the production copy");

      const beforeSwitch = (await requests()).length;
      await evaluate("window.__h.switchOwnerFrames('owner-b', true)");
      await waitForText("Ví của Chủ B", "owner B painted before the late A delete resolves");
      await sleep(200);
      const settledRequests = (await requests()).length;
      const settledOnChanged = await onChangedCalls();

      await resolveKind("owner-a", "delete:wallet-a");
      await sleep(500);
      const after = (await requests()).slice(settledRequests);
      assert.deepEqual(after, [], "A's late delete completion must not issue any B request/reload");
      assert.equal(await onChangedCalls(), settledOnChanged, "A's late delete must not advance B's refresh callback");

      const body = await text();
      assert.ok(body.includes("Ví của Chủ B"), "B's wallet list is intact");
      for (const leaked of A_TEXT) assert.ok(!body.includes(leaked), `A's data must not reappear after the late delete ("${leaked}")`);
      assert.ok(!(await hasSelector(buttonSelector(A_DETAIL_LABEL))), "A's detail action does not reappear after the late delete");
      for (const line of (await requests()).slice(beforeSwitch)) {
        assert.ok(!line.includes("Bearer token-owner-a"), `post-switch request must not use A's Bearer: ${line}`);
      }
      await assertCleanConsole("late A wallet delete");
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



