// BankNotificationImportsPanel owner-switch acceptance (real Chromium + Vite/CDP).
//
// Vite serves the production panel; only window.fetch is mocked at the browser
// boundary. An owner-scoped fixture answers every bank-import read by the Bearer
// token in the request. Proven at 375 px:
//   1. A has a pending review row with an explicitly selected wallet/category.
//   2. A's approval POST is held after it is sent. The stored session and the
//      owner prop then switch to B. The first transition commit frame (captured
//      in a layout effect, before the panel's clearing effects) hides A's import,
//      draft, mapping and notices and shows the panel loading state.
//   3. A's held response is released immediately after the switch commit. It
//      must not trigger onChanged, a B reload, or any A notice/error, and every
//      post-switch bank-import read must carry B's Bearer.
//   4. The same held-A-response proof is repeated with a 409 so the conflict
//      notice/reload path cannot paint under B.
//   5. An ambiguous approval failure (lost response after a server commit) can
//      be retried with the unchanged draft: identical Idempotency-Key and body,
//      and exactly one server-side ledger commit.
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

const waitFor = async (probe, label, timeout = 20_000) => {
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>bank imports owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:bank-imports-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "bank-imports-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:bank-imports-owner-switch") return "\0virtual:bank-imports-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:bank-imports-owner-switch") return HARNESS_SOURCE;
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
import { BankNotificationImportsPanel } from "/src/atomic/organisms/BankNotificationImportsPanel.tsx";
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

const INITIAL_IMPORTS = {
  "owner-a": [{
    id: "import-a-1",
    request_id: "request-a-1",
    source_application: "Techcombank A",
    account_identifier: "11****AA",
    mode: "review",
    status: "pending_review",
    type: "expense",
    amount: 125000,
    occurred_at: "2026-12-05T18:30:00Z",
    wallet_id: "wallet-a-1",
    category_id: "cat-a-1",
    included_in_reports: true,
  }],
  "owner-b": [{
    id: "import-b-1",
    request_id: "request-b-1",
    source_application: "Techcombank B",
    account_identifier: "22****BB",
    mode: "review",
    status: "pending_review",
    type: "expense",
    amount: 999000,
    occurred_at: "2026-12-06T09:00:00Z",
    wallet_id: "wallet-b-1",
    category_id: "cat-b-1",
    included_in_reports: true,
  }],
};
const WALLETS = {
  "owner-a": [
    { id: "wallet-a-1", name: "Ví A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
    { id: "wallet-a-2", name: "Ví phụ A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
    { id: "wallet-credit-a", name: "Thẻ A", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
  ],
  "owner-b": [
    { id: "wallet-b-1", name: "Ví B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
  ],
};
const CATEGORIES = {
  "owner-a": [
    { id: "cat-a-1", kind: "expense", name: "Ăn uống A", icon_key: "food", is_system: false, wallet_ids: [], is_active: true },
    { id: "cat-a-2", kind: "expense", name: "Đi lại A", icon_key: "cart", is_system: false, wallet_ids: [], is_active: true },
    { id: "cat-income-a", kind: "income", name: "Lương A", icon_key: "salary", is_system: false, wallet_ids: [], is_active: true },
  ],
  "owner-b": [
    { id: "cat-b-1", kind: "expense", name: "Ăn uống B", icon_key: "food", is_system: false, wallet_ids: [], is_active: true },
  ],
};
const MAPPINGS = {
  "owner-a": [{ id: "mapping-a-1", source_application: "MB A", account_identifier: "33****AA", wallet_id: "wallet-a-1", category_id: "cat-a-1", mode: "automatic", included_in_reports: true }],
  "owner-b": [{ id: "mapping-b-1", source_application: "MB B", account_identifier: "44****BB", wallet_id: "wallet-b-1", category_id: "cat-b-1", mode: "review", included_in_reports: true }],
};

const json = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  pending: [],
  gates: {},
  console: [],
  onChangedCalls: 0,
  recording: false,
  frames: [],
  imports: {},
  wallets: WALLETS,
  categories: CATEGORIES,
  mappings: MAPPINGS,
  commits: {},
  rows: {},
  ambiguousNext: false,
  holdApprovalStatus: 0,
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

function resetFixture() {
  state.imports = JSON.parse(JSON.stringify(INITIAL_IMPORTS));
  state.commits = {};
  state.rows = {};
  state.ambiguousNext = false;
  state.holdApprovalStatus = 0;
}

function ownerOf(headers) {
  const auth = headers.get("Authorization") || "";
  return auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
}

function maybeDefer(owner, kind, makeResponse) {
  if (state.gates[owner + ":" + kind]) {
    return new Promise((resolve) => state.pending.push({ owner, kind, makeResponse, resolve, resolved: false }));
  }
  return makeResponse();
}

function committedRow(owner, id) {
  if (!state.rows[id]) {
    const list = state.imports[owner] || [];
    const found = list.find((item) => item.id === id) || {};
    state.rows[id] = Object.assign({}, found, { status: "committed", transaction_id: "txn-" + id });
  }
  const list = state.imports[owner] || [];
  const index = list.findIndex((item) => item.id === id);
  if (index !== -1) list[index] = state.rows[id];
  return state.rows[id];
}

window.fetch = async function (input, init) {
  init = init || {};
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const owner = ownerOf(headers);
  const entry = {
    path: pathName,
    method,
    auth: headers.get("Authorization") || "",
    key: headers.get("Idempotency-Key") || "",
    body: typeof init.body === "string" ? init.body : "",
  };
  state.requests.push(entry);
  if (!owner) return json({ error: "unauthorized" }, 401);

  if (method === "GET" && pathName === "/api/v1/notification-imports") {
    return maybeDefer(owner, "imports", () => json({ data: state.imports[owner] || [] }));
  }
  if (method === "GET" && pathName === "/api/v1/notification-imports/mappings") {
    return maybeDefer(owner, "mappings", () => json({ data: state.mappings[owner] || [] }));
  }
  if (method === "GET" && pathName === "/api/v1/wallets") {
    return maybeDefer(owner, "wallets", () => json({ data: state.wallets[owner] || [] }));
  }
  if (method === "GET" && pathName === "/api/v1/categories") {
    return maybeDefer(owner, "categories", () => json({ data: state.categories[owner] || [] }));
  }
  const approval = pathName.match(/^\/api\/v1\/notification-imports\/([^/]+)\/approve$/);
  if (method === "POST" && approval) {
    const id = decodeURIComponent(approval[1]);
    if (!state.commits[entry.key]) {
      state.commits[entry.key] = { id, owner, body: entry.body, row: committedRow(owner, id) };
    }
    const commit = state.commits[entry.key];
    const makeResponse = () => {
      if (state.holdApprovalStatus) return json({ error: "fixture conflict" }, state.holdApprovalStatus);
      return json({ data: commit.row });
    };
    if (state.ambiguousNext) {
      state.ambiguousNext = false;
      throw new TypeError("fixture lost response after a server commit");
    }
    return maybeDefer(owner, "approve", makeResponse);
  }
  if (method === "POST" && pathName.endsWith("/reject")) {
    return json({ error: "unsupported reject in fixture" }, 404);
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};


const listeners = new Set();
let snapshot = { ownerID: "", refreshKey: 0 };
function subscribe(listener) { listeners.add(listener); return function () { listeners.delete(listener); }; }
function getSnapshot() { return snapshot; }
function commit(next) {
  snapshot = Object.assign({}, snapshot, next);
  listeners.forEach(function (listener) { listener(); });
}

function frameSnapshot() {
  const selects = Array.from(document.querySelectorAll("select")).map((element) => ({
    label: element.getAttribute("aria-label") || "",
    value: element.value,
    options: Array.from(element.options).map((option) => option.textContent || ""),
  }));
  const buttons = Array.from(document.querySelectorAll("button")).map((button) => ({
    label: (button.textContent || "").trim(),
    disabled: button.disabled === true,
  }));
  return { text: document.body.innerText, selects, buttons };
}

function Probe(props) {
  // Layout effects run after this commit's DOM mutations but before the panel's
  // passive owner-clearing effect. Recording here captures exactly what the
  // prop-only owner transition render paints.
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push(frameSnapshot());
  });
  return React.createElement(BankNotificationImportsPanel, props);
}

function handleChanged() {
  state.onChangedCalls += 1;
  commit({ refreshKey: snapshot.refreshKey + 1 });
}

function Host() {
  const ownerState = React.useSyncExternalStore(subscribe, getSnapshot);
  if (!ownerState.ownerID) return null;
  return React.createElement(Probe, {
    ownerID: ownerState.ownerID,
    refreshKey: ownerState.refreshKey,
    onChanged: handleChanged,
  });
}

let root = null;
function renderCurrent() {
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(React.createElement(Host, null));
}
function unmount() { if (root) { root.unmount(); root = null; } }
function sessionFor(ownerID) {
  return {
    token: "token-" + ownerID,
    user: profile(ownerID),
    expiresAt: "2027-06-01T00:00:00Z",
    refreshToken: "refresh-" + ownerID,
    refreshExpiresAt: "2027-06-01T00:00:00Z",
  };
}

function resolveAllPending() {
  for (const entry of state.pending) {
    if (!entry.resolved) { entry.resolved = true; entry.resolve(json({ error: "reset" }, 500)); }
  }
}

async function reset() {
  unmount();
  commit({ ownerID: "", refreshKey: 0 });
  resolveAllPending();
  clearSession();
  resetFixture();
  state.gates = {};
  state.requests = [];
  state.pending = [];
  state.console.length = 0;
  state.onChangedCalls = 0;
  state.frames = [];
  state.recording = false;
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

function mount(ownerID) {
  unmount();
  writeSession(sessionFor(ownerID));
  commit({ ownerID: ownerID, refreshKey: 0 });
  renderCurrent();
  return true;
}

function settleFrames() {
  return new Promise(function (resolvePromise, rejectPromise) {
    const started = Date.now();
    (function poll() {
      if (state.frames.length > 0) { setTimeout(function () { resolvePromise(state.frames.slice()); }, 20); return; }
      if (Date.now() - started > 5000) { rejectPromise(new Error("no transition frame committed")); return; }
      setTimeout(poll, 5);
    })();
  });
}

async function switchAndReleaseFrames(ownerID, releaseApproval) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    const held = releaseApproval
      ? state.pending.find(function (entry) { return !entry.resolved && entry.owner === "owner-a" && entry.kind === "approve"; })
      : null;
    commit({ ownerID: ownerID });
    if (held) { held.resolved = true; held.resolve(held.makeResponse()); }
    await Promise.resolve();
    return await settleFrames();
  } finally {
    state.recording = false;
  }
}

function switchOwner(ownerID) {
  writeSession(sessionFor(ownerID));
  commit({ ownerID: ownerID });
  return true;
}

function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }
function pendingKeys() { return state.pending.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner + "/" + entry.kind; }); }
function resolveKind(owner, kind) {
  const entries = state.pending.filter(function (entry) { return !entry.resolved && entry.owner === owner && entry.kind === kind; });
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  return entries.length;
}
function releaseApproval() {
  return resolveKind("owner-a", "approve");
}
function setSelect(label, value) {
  const element = Array.from(document.querySelectorAll("select")).find(function (item) { return item.getAttribute("aria-label") === label; });
  if (!element) throw new Error("missing select " + label);
  element.value = value;
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return element.value;
}
function selectValue(label) {
  const element = Array.from(document.querySelectorAll("select")).find(function (item) { return item.getAttribute("aria-label") === label; });
  return element ? element.value : null;
}
function clickButton(label, scopeLabel) {
  const host = scopeLabel ? document.querySelector('[aria-label="' + scopeLabel + '"]') : document;
  const button = host && Array.from(host.querySelectorAll("button")).find(function (item) { return (item.textContent || "").trim() === label; });
  if (!button) throw new Error("missing button " + label);
  button.click();
  return true;
}
function nextFrame() { return new Promise(function (resolvePromise) { requestAnimationFrame(function () { requestAnimationFrame(function () { resolvePromise(true); }); }); }); }
function text() { return document.body.innerText; }
function sessionOwner() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } }
function requests() { return state.requests.slice(); }
function consoleEntries() { return state.console.slice(); }
function commitCount() { return Object.keys(state.commits).length; }
function armAmbiguous() { state.ambiguousNext = true; return true; }
function setHoldStatus(status) { state.holdApprovalStatus = status; return true; }

window.__h = {
  reset, mount, switchOwner, switchAndReleaseFrames, gate, resolveKind, releaseApproval,
  setSelect, selectValue, clickButton, nextFrame, pendingKeys, text, sessionOwner,
  requests, consoleEntries, onChangedCalls: function () { return state.onChangedCalls; },
  commitCount, armAmbiguous, setHoldStatus, snapshot: frameSnapshot,
};

`;


let server;
let chrome;
let socket;
let evaluate;
let call;

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requests()");
const pendingKeys = () => evaluate("window.__h.pendingKeys()");
const onChangedCalls = () => evaluate("window.__h.onChangedCalls()");
const commitCount = () => evaluate("window.__h.commitCount()");
const sessionOwner = () => evaluate("window.__h.sessionOwner()");
const selectValue = (label) => evaluate(`window.__h.selectValue(${JSON.stringify(label)})`);
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await pendingKeys()).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);
const waitForSelect = (label, value, scope) => waitFor(async () => (await selectValue(label)) === value, `${scope} select ${label} = ${value}`);

const A_LEAKS = [
  "Techcombank A",
  "11****AA",
  "Ví A",
  "Ví phụ A",
  "Thẻ A",
  "Ăn uống A",
  "Đi lại A",
  "Lương A",
  "MB A",
  "33****AA",
  "125.000",
  "125,000",
  "Không duyệt được giao dịch này.",
  "Thông báo này đã được xử lý hoặc không còn chờ duyệt. Đã tải lại danh sách.",
];

const assertNoALeak = (label, bodyText, selects) => {
  for (const leaked of A_LEAKS) {
    assert.ok(!bodyText.includes(leaked), `${label}: must not paint A value "${leaked}"`);
  }
  const options = (selects || []).flatMap((select) => select.options);
  for (const leaked of ["Ví A", "Ví phụ A", "Thẻ A", "Ăn uống A", "Đi lại A", "Lương A"]) {
    assert.ok(!options.includes(leaked), `${label}: select options must not offer A value "${leaked}"`);
  }
};

const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};

async function assertHeldOwnerSwitch(label, mode) {
  await evaluate("window.__h.reset()");
  await evaluate("window.__h.mount('owner-a')");
  await waitForText("Techcombank A", `${label}: owner A pending import`);
  assert.equal(await selectValue("Ví cho thông báo từ Techcombank A"), "wallet-a-1", `${label}: A default wallet`);
  assert.equal(await selectValue("Danh mục cho thông báo từ Techcombank A"), "cat-a-1", `${label}: A default category`);

  // Explicit draft proof: the approval must send A's chosen wallet/category.
  await evaluate(`window.__h.setSelect(${JSON.stringify("Ví cho thông báo từ Techcombank A")}, "wallet-a-2")`);
  await evaluate(`window.__h.setSelect(${JSON.stringify("Danh mục cho thông báo từ Techcombank A")}, "cat-a-2")`);
  await waitForSelect("Ví cho thông báo từ Techcombank A", "wallet-a-2", `${label}: A draft`);
  await waitForSelect("Danh mục cho thông báo từ Techcombank A", "cat-a-2", `${label}: A draft`);

  await evaluate("window.__h.gate('owner-a', 'approve')");
  await evaluate(`window.__h.clickButton("Duyệt", "Thông báo từ Techcombank A")`);
  await waitForPending("owner-a", "approve");
  const heldRequest = (await requests()).filter((request) => request.method === "POST" && request.path.endsWith("/approve")).at(-1);
  assert.equal(heldRequest.auth, "Bearer token-owner-a", `${label}: A approval really used A's Bearer`);
  assert.match(heldRequest.key, /^bank-import-approval-/, `${label}: A approval carries an idempotency key`);
  assert.deepEqual(JSON.parse(heldRequest.body), { wallet_id: "wallet-a-2", category_id: "cat-a-2" }, `${label}: A approval sends the selected draft`);

  if (mode === "conflict") await evaluate("window.__h.setHoldStatus(409)");
  for (const kind of ["imports", "wallets", "categories", "mappings"]) await evaluate(`window.__h.gate('owner-b', ${JSON.stringify(kind)})`);

  const beforeSwitch = (await requests()).length;
  const frames = await evaluate("window.__h.switchAndReleaseFrames('owner-b', true)");
  assert.equal(await sessionOwner(), "owner-b", `${label}: stored session switched to B`);

  // First transition commit frame, captured before the panel's passive effects.
  assert.ok(frames.length > 0, `${label}: the switch committed a frame to inspect`);
  const transition = frames[0];
  assert.ok(transition.text.includes("Đang tải thông báo ngân hàng..."), `${label}: transition render shows the panel loading state: ${JSON.stringify(transition.text)}`);
  assert.equal(transition.selects.length, 0, `${label}: transition render exposes no A import draft controls`);
  assert.ok(!transition.buttons.some((button) => button.label === "Duyệt" && !button.disabled), `${label}: transition render exposes no clickable A approve action`);
  assertNoALeak(`${label} transition`, transition.text, transition.selects);

  // A's held response was released right after the switch commit. The fixture
  // really received the POST and committed once; returning that response to the
  // panel must not reach B as a reload or a parent refresh callback.
  assert.equal(await commitCount(), 1, `${label}: the held A approval really reached the fixture and committed once`);
  assert.equal(await onChangedCalls(), 0, `${label}: late A completion must not call onChanged`);
  const post = (await requests()).slice(beforeSwitch);
  assert.ok(post.length > 0, `${label}: the switch really issued B reads`);
  for (const request of post) {
    assert.equal(request.auth, "Bearer token-owner-b", `${label}: every post-switch request uses B's Bearer: ${request.method} ${request.path}`);
  }
  const bankReads = post.filter((request) => request.method === "GET" && request.path === "/api/v1/notification-imports");
  assert.equal(bankReads.length, 1, `${label}: late A completion must not trigger a second B bank-import load: ${JSON.stringify(bankReads)}`);

  for (const kind of ["imports", "wallets", "categories", "mappings"]) await evaluate(`window.__h.resolveKind('owner-b', ${JSON.stringify(kind)})`);
  await waitForText("Techcombank B", `${label}: owner B import`);
  assert.equal(await selectValue("Ví cho thông báo từ Techcombank B"), "wallet-b-1", `${label}: B own wallet draft`);
  assert.equal(await selectValue("Danh mục cho thông báo từ Techcombank B"), "cat-b-1", `${label}: B own category draft`);
  const body = await text();
  assertNoALeak(`${label} after B paints`, body, (await evaluate("window.__h.snapshot()")).selects);
  assert.ok(body.includes("MB B"), `${label}: B mapping painted`);

  const settledRequests = (await requests()).length;
  await sleep(300);
  assert.equal((await requests()).length, settledRequests, `${label}: no late A completion request after B settled`);
  assert.equal(await onChangedCalls(), 0, `${label}: no late A onChanged after B settled`);
  assertNoALeak(`${label} settled`, await text(), []);
  await assertCleanConsole(`${label}: held owner switch`);
}

test("BankNotificationImportsPanel owner switch + approval retry: real Chromium", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-bank-owner-switch-"));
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
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the bank-imports harness to load");

    await t.test("375px: held owner-A approval success cannot reach B as a reload, notice or callback", async () => {
      await assertHeldOwnerSwitch("success", "success");
    });

    await t.test("375px: held owner-A approval 409 cannot paint an A notice/error or reload B", async () => {
      await assertHeldOwnerSwitch("conflict", "conflict");
    });

    await t.test("375px: ambiguous approval failure retries the unchanged draft with one ledger commit", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Techcombank A", "owner A pending import before the ambiguous retry");
      assert.equal(await selectValue("Ví cho thông báo từ Techcombank A"), "wallet-a-1", "unchanged draft keeps A's default wallet");
      assert.equal(await selectValue("Danh mục cho thông báo từ Techcombank A"), "cat-a-1", "unchanged draft keeps A's default category");

      await evaluate("window.__h.armAmbiguous()");
      await evaluate(`window.__h.clickButton("Duyệt", "Thông báo từ Techcombank A")`);
      await waitForText("Không duyệt được giao dịch này.", "the ambiguous approval error");

      const approvals = () => requests().then((lines) => lines.filter((line) => line.method === "POST" && line.path.endsWith("/approve")));
      const first = await approvals();
      assert.equal(first.length, 1, "exactly one approval POST was attempted before the retry");

      await evaluate(`window.__h.clickButton("Duyệt", "Thông báo từ Techcombank A")`);
      await waitForText("Đã ghi", "the committed row after the keyed replay");
      const both = await approvals();
      assert.equal(both.length, 2, "the unchanged draft was retried once");
      assert.equal(both[1].key, both[0].key, "the retry reuses the identical Idempotency-Key");
      assert.equal(both[1].body, both[0].body, "the retry sends the identical approval body");
      assert.deepEqual(JSON.parse(both[1].body), { wallet_id: "wallet-a-1", category_id: "cat-a-1" }, "the retry never invents an override");
      assert.equal(await commitCount(), 1, "the server ledger saw exactly one commit for the keyed retry");
      assert.ok(!(await evaluate("window.__h.snapshot()")).buttons.some((button) => button.label === "Duyệt"), "the committed row no longer offers a second approval");
      await assertCleanConsole("ambiguous approval retry");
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
