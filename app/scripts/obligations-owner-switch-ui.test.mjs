// ObligationsPanel owner-switch acceptance (real Chromium).
//
// Vite serves the production ObligationsPanel inside a disposable headless
// Chromium profile; only window.fetch is mocked at the browser boundary. The
// localStorage switch uses the production writeSession helper, exactly like a
// real account switch. Proven at 375 px:
//   1. Prop-only owner switch (same React instance): the first transition frame
//      must not repaint owner-A rows while B's reads are deferred.
//   2. A direct owner-A repayment create is held. After switching to B, the
//      create may complete under A's captured token but no A partial-link
//      banner, retry action, error, loading state or onChanged callback may
//      reach B, and A's completion must not reload B.
//   3. A held owner-A archive must behave the same way after the switch.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>obligations owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:obligations-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "obligations-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:obligations-owner-switch") return "\0virtual:obligations-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:obligations-owner-switch") return HARNESS_SOURCE;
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
import { ObligationsPanel } from "/src/atomic/organisms/ObligationsPanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";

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

const OBLIGATIONS = {
  "owner-a": [{ id: "debt-a", owner_id: "owner-a", direction: "borrowed", principal_amount: 1000000, counterparty: "Chủ nợ A", due_on: "2026-12-31", note: "Khoản của A", version: 1, repaid_amount: 0, remaining_amount: 1000000, repayment_transaction_ids: [] }],
  "owner-b": [{ id: "debt-b", owner_id: "owner-b", direction: "lent", principal_amount: 2000000, counterparty: "Người vay B", due_on: "2027-01-31", note: "Khoản của B", version: 2, repaid_amount: 0, remaining_amount: 2000000, repayment_transaction_ids: [] }],
};
const WALLETS = {
  "owner-a": [{ id: "wallet-a", name: "Ví A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }],
  "owner-b": [{ id: "wallet-b", name: "Ví B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }],
};
const CATEGORIES = {
  "owner-a": [{ id: "cat-a", kind: "expense", name: "Trả nợ A", icon_key: "expense_debt", is_system: true, wallet_ids: [] }],
  "owner-b": [{ id: "cat-b", kind: "income", name: "Thu nợ B", icon_key: "income_debt", is_system: true, wallet_ids: [] }],
};
const TRANSACTIONS = {
  "owner-a": [{ id: "txn-a-ledger", owner_id: "owner-a", wallet_id: "wallet-a", type: "expense", amount: 100000, occurred_at: "2026-12-01T10:00:00Z", included_in_reports: true, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", note: "Giao dịch A" }],
  "owner-b": [{ id: "txn-b-ledger", owner_id: "owner-b", wallet_id: "wallet-b", type: "income", amount: 200000, occurred_at: "2026-12-02T10:00:00Z", included_in_reports: true, created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", note: "Giao dịch B" }],
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const state = { requests: [], pending: [], gates: {}, console: [], changed: 0, recording: false, frames: [] };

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
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method, auth });

  if (pathName === "/api/v1/auth/refresh" && method === "POST") {
    return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  }
  if (!OBLIGATIONS[owner]) return json({ error: "unauthorized" }, 401);
  if (method === "GET" && pathName === "/api/v1/obligations") {
    const archived = url.searchParams.get("archived") === "true";
    return maybeDefer(owner, archived ? "obligations-archived" : "obligations-active", () => json({ data: archived ? [] : OBLIGATIONS[owner] }));
  }
  if (method === "GET" && pathName === "/api/v1/transactions") {
    return maybeDefer(owner, "transactions", () => json({ data: TRANSACTIONS[owner] }));
  }
  if (method === "GET" && pathName === "/api/v1/wallets") {
    return maybeDefer(owner, "wallets", () => json({ data: WALLETS[owner] }));
  }
  if (method === "GET" && pathName === "/api/v1/categories") {
    return maybeDefer(owner, "categories", () => json({ data: CATEGORIES[owner] }));
  }
  if (method === "POST" && pathName === "/api/v1/transactions") {
    return maybeDefer(owner, "create", () => json({ data: { id: "txn-created-" + owner, owner_id: owner, wallet_id: "wallet-" + owner.slice(-1), type: "expense", amount: 1000000, occurred_at: "2026-12-08T02:00:00Z", included_in_reports: true, created_at: "2026-12-08T02:00:00Z", updated_at: "2026-12-08T02:00:00Z", note: "Trả gốc" } }, 201));
  }
  const link = pathName.match(/^\/api\/v1\/obligations\/([^/]+)\/repayments\/([^/]+)$/);
  if (method === "POST" && link) {
    if (owner === "owner-b") return json({ error: "owner B must never link A's repayment" }, 500);
    return json({ error: "A's session was revoked after the switch (fixture)" }, 401);
  }
  const archive = pathName.match(/^\/api\/v1\/obligations\/([^/]+)\/archive$/);
  if (method === "POST" && archive) {
    return maybeDefer(owner, "archive", () => new Response(null, { status: 204 }));
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

let root = null;
let current = { ownerID: "", refreshKey: 0 };

function Probe(props) {
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push({ text: document.body.innerText });
  });
  return React.createElement(ObligationsPanel, props);
}

function renderCurrent() {
  const element = React.createElement(Probe, {
    ownerID: current.ownerID,
    refreshKey: current.refreshKey,
    onChanged: function () { state.changed += 1; current.refreshKey += 1; renderCurrent(); },
  });
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(element);
}

function unmount() {
  if (root) { root.unmount(); root = null; }
}

function sessionFor(ownerID) {
  return { token: "token-" + ownerID, user: profile(ownerID), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-" + ownerID, refreshExpiresAt: "2027-06-01T00:00:00Z" };
}

function resolveAllPending() {
  for (const entry of state.pending) {
    if (!entry.resolved) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  }
}

async function reset() {
  unmount();
  resolveAllPending();
  clearSession();
  state.gates = {};
  state.requests = [];
  state.pending = [];
  state.console.length = 0;
  state.changed = 0;
  state.recording = false;
  state.frames = [];
  current = { ownerID: "", refreshKey: 0 };
  document.getElementById("root").innerHTML = "";
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}

function mount(ownerID) {
  unmount();
  current = { ownerID, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return true;
}

function switchOwner(ownerID) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  renderCurrent();
  return true;
}

async function switchOwnerFrames(ownerID) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    current.ownerID = ownerID;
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

function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }

function pendingKeys() {
  return state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind);
}

function resolveKind(kind, owner) {
  const entries = state.pending.filter((entry) => !entry.resolved && entry.kind === kind && entry.owner === owner);
  if (!entries.length) throw new Error("no pending " + kind + " for " + owner);
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  return entries.length;
}

function buttonByText(label, scope) {
  const host = scope ? document.querySelector(scope) : document;
  const buttons = Array.prototype.slice.call(host.querySelectorAll("button"));
  return buttons.find((item) => (item.textContent || "").trim() === label) || null;
}

function clickText(label, scope) {
  const button = buttonByText(label, scope);
  if (!button) throw new Error("button not found: " + label);
  button.click();
  return true;
}

function selectValue(label, value) {
  const element = document.querySelector('select[aria-label="' + label + '"]');
  if (!element) throw new Error("select not found: " + label);
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(element, value);
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return element.value;
}

function requestLines() { return state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth); }
function consoleEntries() { return state.console.slice(); }
function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

window.__h = {
  reset, mount, switchOwner, switchOwnerFrames, gate, resolveKind, pendingKeys,
  clickText, selectValue, requestLines, consoleEntries, sessionOwner,
  text: () => document.body.innerText,
  changed: () => state.changed,
};
`;

// ---------------------------------------------------------------------------
// Disposable harness: Vite + headless Chromium over CDP.
// ---------------------------------------------------------------------------

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requestLines()");
const pendingKeys = () => evaluate("window.__h.pendingKeys()");
const changed = () => evaluate("window.__h.changed()");
const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await pendingKeys()).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);
const waitForLinkRequest = (transactionID) => waitFor(async () => (await requests()).some((line) => line.startsWith(`POST /api/v1/obligations/debt-a/repayments/${transactionID} `)), `the owner-A repayment link for ${transactionID}`);
const gate = (owner, kind) => evaluate(`window.__h.gate(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const resolveKind = (owner, kind) => evaluate(`window.__h.resolveKind(${JSON.stringify(kind)}, ${JSON.stringify(owner)})`);
const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};

const assertNoOwnerAContent = async (label) => {
  const body = await text();
  for (const leaked of ["Chủ nợ A", "Khoản của A", "Ví A", "Trả nợ A", "Giao dịch A"]) {
    assert.ok(!body.includes(leaked), `${label}: owner-A content "${leaked}" must be absent`);
  }
  assert.ok(!body.includes("Đã ghi giao dịch nhưng chưa gắn được vào khoản này."), `${label}: no A partial-link banner`);
  assert.ok(!body.includes("Gắn lại"), `${label}: no A retry action`);
  assert.ok(!body.includes("Không ghi được giao dịch"), `${label}: no A payment error`);
  assert.ok(!body.includes("Không thể lưu trữ khoản vay/nợ"), `${label}: no A archive error`);
  assert.ok(!body.includes("Đang tải sổ nợ…"), `${label}: no stale loading state`);
};

async function mountOwnerA() {
  await evaluate("window.__h.reset()");
  await evaluate("window.__h.mount('owner-a')");
  await waitForText("Chủ nợ A", "owner A's obligation row");
  assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a", "the stored session is A");
}

async function switchToOwnerBAndPaint() {
  for (const kind of ["obligations-active", "obligations-archived", "transactions"]) await gate("owner-b", kind);
  await evaluate("window.__h.switchOwner('owner-b')");
  await waitForPending("owner-b", "obligations-active");
  await waitForPending("owner-b", "obligations-archived");
  await waitForPending("owner-b", "transactions");
  await resolveKind("owner-b", "obligations-active");
  await resolveKind("owner-b", "obligations-archived");
  await resolveKind("owner-b", "transactions");
  await waitForText("Người vay B", "owner B's obligation row");
}

test("ObligationsPanel owner isolation: real Chromium", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-obligations-owner-switch-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    server = await createServer({
      root: appRoot,
      configFile: path.join(appRoot, "vite.config.ts"),
      plugins: [harnessPlugin],
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await server.listen();
    const port = server.httpServer.address().port;

    const chromeArgs = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) {
      chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
    }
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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the obligations harness to load");
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });

    await t.test("375px: first transition frame hides owner A while B is deferred", async () => {
      await mountOwnerA();
      for (const kind of ["obligations-active", "obligations-archived", "transactions"]) await gate("owner-b", kind);
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b')");
      assert.ok(frames.length > 0, "the owner switch really rendered a transition frame");
      const first = frames[0].text;
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is B for the transition");
      for (const leaked of ["Chủ nợ A", "Khoản của A", "Ghi trả nợ", "Gắn trả gốc", "Lưu trữ"]) {
        assert.ok(!first.includes(leaked), `first transition frame must hide owner-A "${leaked}"`);
      }
      assert.ok(first.includes("Đang tải sổ nợ…"), "first transition frame shows B's loading state instead");
      await assertCleanConsole("first transition frame");
    });

    await t.test("375px: pending owner-A repayment create cannot paint or reload B", async () => {
      await mountOwnerA();
      await gate("owner-a", "wallets");
      await gate("owner-a", "categories");
      await evaluate("window.__h.clickText('Ghi trả nợ')");
      await waitForPending("owner-a", "wallets");
      await waitForPending("owner-a", "categories");
      await resolveKind("owner-a", "wallets");
      await resolveKind("owner-a", "categories");
      await waitForText("Ví A", "A's pay sheet wallet option");
      await evaluate("window.__h.selectValue('Chọn ví trả gốc', 'wallet-a')");
      await evaluate("window.__h.selectValue('Chọn danh mục trả gốc', 'cat-a')");
      await gate("owner-a", "create");
      await evaluate("window.__h.clickText('Ghi và gắn')");
      await waitForPending("owner-a", "create");
      const createLine = (await requests()).find((line) => line.startsWith("POST /api/v1/transactions "));
      assert.ok(createLine?.endsWith("Bearer token-owner-a"), "the held create really started on A's token");

      await switchToOwnerBAndPaint();
      const settledRequests = (await requests()).length;
      const settledChanged = await changed();
      await resolveKind("owner-a", "create");
      await waitForLinkRequest("txn-created-owner-a");
      await sleep(400);

      const after = (await requests()).slice(settledRequests);
      assert.ok(after.some((line) => line === "POST /api/v1/obligations/debt-a/repayments/txn-created-owner-a Bearer token-owner-a"), "A's link stays on its captured A token");
      assert.deepEqual(after.filter((line) => line.includes("Bearer token-owner-b")), [], "A's completion must not issue a B-token request");
      assert.deepEqual(after.filter((line) => line.startsWith("GET ")), [], "A's completion must not reload B");
      assert.equal(await changed(), settledChanged, "A's completion must not advance B's onChanged callback");
      await assertNoOwnerAContent("late A repayment completion");
      const body = await text();
      assert.ok(body.includes("Người vay B") && body.includes("Khoản của B"), "B's own row remains painted");
      await assertCleanConsole("pending A repayment");
    });

    await t.test("375px: pending owner-A archive cannot paint or reload B", async () => {
      await mountOwnerA();
      await evaluate("window.__h.clickText('Lưu trữ')");
      await waitFor(async () => (await evaluate("!!document.querySelector('[role=\"dialog\"]')")), "the archive confirmation");
      await gate("owner-a", "archive");
      await evaluate("window.__h.clickText('Lưu trữ', '[role=\"dialog\"]')");
      await waitForPending("owner-a", "archive");

      await switchToOwnerBAndPaint();
      const settledRequests = (await requests()).length;
      const settledChanged = await changed();
      await resolveKind("owner-a", "archive");
      await sleep(400);

      const after = (await requests()).slice(settledRequests);
      assert.deepEqual(after, [], "A's archive completion must not issue any B request or reload");
      assert.equal(await changed(), settledChanged, "A's archive completion must not advance B's onChanged callback");
      await assertNoOwnerAContent("late A archive completion");
      const body = await text();
      assert.ok(body.includes("Người vay B") && body.includes("Khoản của B"), "B's own row remains painted after A's archive");
      await assertCleanConsole("pending A archive");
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
