// MonthDetailPanel owner-isolation acceptance proof.
//
// Real browser test: Vite serves the production `MonthDetailPanel` React
// component (effects included) inside a disposable headless Chromium profile.
// The only seam is `window.fetch`, mocked at the browser boundary. The panel is
// mounted through a real TanStack memory router so the production `useNavigate`
// month switch path runs exactly as it does in the app.
//
// Proven scenarios:
//   1. Prop-only owner switch on the same month (same React instance): an
//      owner-A summary read is deferred, the owner prop switches to B, and the
//      late A summary/note must never paint under B.
//   2. A pending owner-A note save has its write resolve after the switch to B;
//      the late completion must not issue a readback under B or overwrite B's
//      dirty draft.
//   3. A pending owner-A note delete has its delete resolve after the switch to
//      B; the late completion must not issue a readback under B or overwrite
//      B's dirty draft.
//   4. Dirty-note month switching asks for confirmation; cancelling keeps the
//      draft and the current route, confirming loads the next month.
//   5. At a 375px viewport the rendered month detail has no horizontal overflow.
//
// The localStorage owner/token switch uses the production `writeSession` /
// `clearSession` helpers, exactly like a real account switch. Requests are
// asserted against the Authorization header actually sent.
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

test("FinancePrototypePage binds MonthDetailPanel to ownerID and keys it per owner", async () => {
  const source = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  const start = source.indexOf("<MonthDetailPanel");
  assert.ok(start !== -1, "FinancePrototypePage must still render MonthDetailPanel");
  const end = source.indexOf("/>", start);
  assert.ok(end !== -1, "MonthDetailPanel invocation must be self-closing JSX");
  const invocation = source.slice(start, end);
  assert.match(invocation, /key=\{auth\.user\?\.id \?\? ""\}/, "MonthDetailPanel must remount per owner");
  assert.match(invocation, /ownerID=\{auth\.user\?\.id \?\? ""\}/, "MonthDetailPanel must receive the current ownerID");
});

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>months owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:months-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "months-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:months-owner-switch") return "\0virtual:months-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:months-owner-switch") return HARNESS_SOURCE;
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
import { Outlet, RouterProvider, createRootRoute, createRoute, createRouter, useParams } from "@tanstack/react-router";
import { createMemoryHistory } from "@tanstack/react-router";
import { MonthDetailPanel } from "/src/atomic/organisms/MonthDetailPanel.tsx";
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

function nextMonth(month) {
  const parts = month.split("-").map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1], 1));
  return date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0");
}

function summaryFor(owner, month, note) {
  const label = owner === "owner-a" ? "A" : "B";
  const amount = owner === "owner-a" ? 2500000 : 750000;
  return {
    month: month,
    timezone: "Asia/Ho_Chi_Minh",
    start_at: month + "-01T00:00:00+07:00",
    next_start_at: nextMonth(month) + "-01T00:00:00+07:00",
    is_current: true,
    is_complete: false,
    income: owner === "owner-a" ? 9000000 : 3000000,
    expense: amount,
    net: owner === "owner-a" ? 6500000 : 2250000,
    transaction_count: owner === "owner-a" ? 4 : 2,
    categories: [
      { category_id: "cat-" + label, name: "Nhóm " + label + " " + month, type: "expense", amount: amount, count: owner === "owner-a" ? 4 : 2 },
    ],
    note: note === undefined ? "Ghi chú " + label + " " + month : note,
    calculated_at: month + "-10T00:00:00Z",
    jar_summary: {
      month: month,
      timezone: "Asia/Ho_Chi_Minh",
      actual_income: 0,
      total_spent: 100000,
      unassigned_spent: 0,
      total_allocated: 1000000,
      total_allocation_percent: 10,
      over_income: false,
      over_one_hundred_percent: false,
      jars: [{ jar_id: "jar-" + label, name: "Hũ " + label + " " + month }],
      items: [
        { jar_id: "jar-" + label, name: "Hũ " + label + " " + month, allocation_mode: "fixed", allocation_amount: 1000000, calculated_allocation: 1000000, spent: 100000, active: true },
      ],
    },
  };
}

const json = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  reads: [],
  writes: [],
  confirms: [],
  confirmValue: true,
  console: [],
  mounts: 0,
  recording: false,
  frames: [],
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

window.fetch = async function (input, init) {
  init = init || {};
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method: method, auth: auth });
  const parts = pathName.split("/").filter(Boolean);
  const month = parts[2] === "months" && parts[3] ? decodeURIComponent(parts[3]) : "";
  const notePath = parts[4] === "note";
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (parts[0] === "api" && parts[1] === "v1" && month) {
    if (method === "GET" && !notePath) {
      return new Promise((resolve) => state.reads.push({ owner: owner, month: month, resolved: false, resolve: resolve }));
    }
    if (notePath && (method === "PUT" || method === "DELETE")) {
      return new Promise((resolve) => state.writes.push({ owner: owner, month: month, method: method, resolved: false, resolve: resolve }));
    }
  }
  return json({ error: "unsupported" }, 404);
};

const listeners = new Set();
let snapshot = { ownerID: "", keyed: false, refreshKey: 0 };
function subscribe(listener) {
  listeners.add(listener);
  return function () { listeners.delete(listener); };
}
function getSnapshot() { return snapshot; }
function commit(next) {
  snapshot = Object.assign({}, snapshot, next);
  listeners.forEach(function (listener) { listener(); });
}

function Probe(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  // Layout effects run after this commit's DOM mutations but before the
  // panel's passive clearing effect. Recording here captures exactly what the
  // transition render (prop-only owner/month change) would paint.
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push(frameSnapshot());
  });
  return React.createElement(MonthDetailPanel, props);
}

function MonthHost() {
  const ownerState = React.useSyncExternalStore(subscribe, getSnapshot);
  const params = useParams({ strict: false });
  if (!ownerState.ownerID) return null;
  return React.createElement(Probe, {
    key: ownerState.keyed ? ownerState.ownerID : undefined,
    ownerID: ownerState.ownerID,
    month: String(params.month || "2026-10"),
    masked: false,
    refreshKey: ownerState.refreshKey,
  });
}

function Root() { return React.createElement(Outlet); }
function JarsRoute() { return React.createElement("div", null, "Jars route"); }

const rootRoute = createRootRoute({ component: Root });
const monthRoute = createRoute({ getParentRoute: () => rootRoute, path: "months/$month", component: MonthHost });
const jarsRoute = createRoute({ getParentRoute: () => rootRoute, path: "jars", component: JarsRoute });
const routeTree = rootRoute.addChildren([monthRoute, jarsRoute]);
const router = createRouter({
  routeTree,
  history: createMemoryHistory({ initialEntries: ["/months/2026-10"] }),
});

let root = null;

function renderCurrent() {
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(React.createElement(RouterProvider, { router: router }));
}

function unmount() {
  if (root) {
    root.unmount();
    root = null;
  }
}

function sessionFor(ownerID) {
  return {
    token: "token-" + ownerID,
    user: profile(ownerID),
    expiresAt: "2027-06-01T00:00:00Z",
    refreshToken: "refresh-" + ownerID,
    refreshExpiresAt: "2027-06-01T00:00:00Z",
  };
}

async function reset() {
  commit({ ownerID: "", keyed: false, refreshKey: 0 });
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  for (const item of state.reads.splice(0)) {
    if (!item.resolved) { item.resolved = true; item.resolve(json({ error: "reset" }, 500)); }
  }
  for (const item of state.writes.splice(0)) {
    if (!item.resolved) { item.resolved = true; item.resolve(new Response(null, { status: 204 })); }
  }
  clearSession();
  state.requests = [];
  state.confirms = [];
  state.confirmValue = true;
  state.mounts = 0;
  state.console.length = 0;
  if (!root) document.getElementById("root").innerHTML = "";
  await router.navigate({ to: "/months/2026-10", replace: true });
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
  commit({ ownerID: ownerID, keyed: !!keyed });
  return state.mounts;
}

async function switchOwnerFrames(ownerID, keyed) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    commit({ ownerID: ownerID, keyed: !!keyed });
    return await settleFrames();
  } finally {
    state.recording = false;
  }
}

async function changeMonthFrames(next) {
  state.frames = [];
  state.recording = true;
  try {
    changeMonth(next);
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

function logout() {
  clearSession();
  unmount();
  return document.body.innerText;
}

function resolveRead(ownerID, month, options) {
  options = options || {};
  const item = state.reads.find(function (entry) { return !entry.resolved && entry.owner === ownerID && entry.month === month; });
  if (!item) throw new Error("no pending month GET for " + ownerID + " " + month);
  item.resolved = true;
  item.resolve(json({ data: summaryFor(ownerID, month, options.note) }));
  return true;
}

function resolveWrite(ownerID, month, method) {
  const item = state.writes.find(function (entry) { return !entry.resolved && entry.owner === ownerID && entry.month === month && entry.method === method; });
  if (!item) throw new Error("no pending month " + method + " for " + ownerID + " " + month);
  item.resolved = true;
  item.resolve(new Response(null, { status: 204 }));
  return true;
}

function failRead(ownerID, month) {
  const item = state.reads.find(function (entry) { return !entry.resolved && entry.owner === ownerID && entry.month === month; });
  if (!item) throw new Error("no pending month GET for " + ownerID + " " + month);
  item.resolved = true;
  item.resolve(json({ error: "boom" }, 500));
  return true;
}

function pendingReads() {
  return state.reads.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner + ":" + entry.month; });
}

function pendingWrites() {
  return state.writes.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner + ":" + entry.month + ":" + entry.method; });
}

function button(label) {
  const matches = Array.prototype.slice.call(document.querySelectorAll("button"));
  return matches.find(function (item) { return (item.textContent || "").trim() === label; }) || null;
}

function buttonState(label) {
  const match = button(label);
  if (!match) return null;
  return { text: (match.textContent || "").trim(), disabled: match.disabled === true, busy: match.getAttribute("aria-busy") };
}

function clickText(label) {
  const match = button(label);
  if (!match) throw new Error("button not found: " + label);
  match.click();
  return true;
}

function doubleClickText(label) {
  const match = button(label);
  if (!match) throw new Error("button not found: " + label);
  match.click();
  match.click();
  return true;
}

function noteValue() {
  const element = document.querySelector('textarea[aria-label="Ghi chú tháng"]');
  return element ? element.value : null;
}

function frameSnapshot() {
  const buttons = Array.prototype.slice.call(document.querySelectorAll("button")).map(function (item) {
    return { label: (item.textContent || "").trim(), disabled: item.disabled === true };
  });
  return { text: document.body.innerText, note: noteValue(), buttons: buttons };
}

function setNote(value) {
  const element = document.querySelector('textarea[aria-label="Ghi chú tháng"]');
  if (!element) throw new Error("month note textarea not found");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  return element.value;
}

function changeMonth(next) {
  const element = document.querySelector('select[aria-label="Chọn tháng tổng kết"]');
  if (!element) throw new Error("month selector not found");
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(element, next);
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return element.value;
}

function setConfirm(value) {
  state.confirmValue = !!value;
  window.confirm = function (message) {
    state.confirms.push(String(message));
    return state.confirmValue;
  };
  return state.confirmValue;
}

function consoleEntries() { return state.console.slice(); }
function requestSummary() { return state.requests.map(function (entry) { return entry.method + " " + entry.path + " " + entry.auth; }); }
function currentPath() { return router.state.location.pathname; }
function text() { return document.body.innerText; }
function metrics() {
  return {
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    noteRight: (function () {
      const element = document.querySelector('textarea[aria-label="Ghi chú tháng"]');
      return element ? Math.ceil(element.getBoundingClientRect().right) : null;
    })(),
  };
}

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  switchOwnerFrames: switchOwnerFrames,
  changeMonthFrames: changeMonthFrames,
  refresh: refresh,
  logout: logout,
  unmount: unmount,
  resolveRead: resolveRead,
  failRead: failRead,
  resolveWrite: resolveWrite,
  pendingReads: pendingReads,
  pendingWrites: pendingWrites,
  buttonState: buttonState,
  clickText: clickText,
  doubleClickText: doubleClickText,
  noteValue: noteValue,
  setNote: setNote,
  changeMonth: changeMonth,
  setConfirm: setConfirm,
  text: text,
  path: currentPath,
  metrics: metrics,
  sessionOwner: function () {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  consoleEntries: consoleEntries,
  requestSummary: requestSummary,
  confirms: function () { return state.confirms.slice(); },
  mounts: function () { return state.mounts; },
};
`;

// ---------------------------------------------------------------------------
// Disposable harness: Vite + headless Chromium over CDP.
// ---------------------------------------------------------------------------

let server;
let chrome;
let socket;
let evaluate;
let call;

const text = () => evaluate("window.__h.text()");
const noteValue = () => evaluate("window.__h.noteValue()");
const pathName = () => evaluate("window.__h.path()");
const pendingReads = () => evaluate("window.__h.pendingReads()");
const pendingWrites = () => evaluate("window.__h.pendingWrites()");
const requestSummary = () => evaluate("window.__h.requestSummary()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForPendingRead = (ownerID, month) => waitFor(async () => (await pendingReads()).includes(`${ownerID}:${month}`), `${ownerID} ${month} GET`);
const waitForPendingWrite = (ownerID, month, method) => waitFor(async () => (await pendingWrites()).includes(`${ownerID}:${month}:${method}`), `${ownerID} ${month} ${method}`);
const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForNoText = (needle, label, timeout = 15_000) => waitFor(async () => !(await text()).includes(needle), label, timeout);
const waitForNote = (needle, label, timeout = 15_000) => waitFor(async () => (await noteValue()) === needle, label, timeout);
const waitForPath = (needle, label) => waitFor(async () => (await pathName()) === needle, label);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

const STALE_ACTION_LABELS = ["Lưu ghi chú", "Bỏ thay đổi", "Xóa ghi chú", "Hũ tháng", "Quản lý hũ"];

const assertTransitionFramesClean = (frames, staleTexts, label) => {
  assert.ok(frames.length > 0, `${label}: the switch must commit at least one render frame to inspect`);
  for (const [index, frame] of frames.entries()) {
    for (const stale of staleTexts) {
      assert.ok(!frame.text.includes(stale), `${label}: commit frame ${index} must not paint stale "${stale}": ${JSON.stringify(frame)}`);
    }
    for (const action of STALE_ACTION_LABELS) {
      const clickable = frame.buttons.filter((item) => item.label === action && !item.disabled);
      assert.deepEqual(clickable, [], `${label}: commit frame ${index} must not expose a clickable stale "${action}" action: ${JSON.stringify(frame)}`);
    }
  }
  assert.ok(frames.some((frame) => frame.text.includes("Đang tải tổng kết...")), `${label}: the transition render must show the panel's own loading state, not stale data`);
};

test("MonthDetailPanel owner isolation: real Chromium against the real panel", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-months-owner-switch-"));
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
      chrome.stderr.on("data", chunk => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
    let nextID = 0;
    const outstanding = new Map();
    socket.addEventListener("message", event => {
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
    evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the months harness to load");

    await t.test("prop-only owner switch: a deferred owner-A read never paints under B", async () => {
      await evaluate("window.__h.reset()");
      assert.equal(await evaluate("window.__h.sessionOwner()"), null, "reset clears the stored session");

      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPendingRead("owner-a", "2026-10");
      assert.equal(await evaluate("window.__h.mounts()"), 1);
      assert.ok((await text()).includes("Đang tải tổng kết..."), "the panel shows its real loading state while A is in flight");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPendingRead("owner-b", "2026-10");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "without a key the same panel instance receives the new ownerID");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is now owner B");
      assert.ok(!(await text()).includes("Nhóm A 2026-10"), "owner switch clears A's painted summary immediately");
      assert.ok(!(await text()).includes("Hũ A 2026-10"), "owner switch clears A's painted jar rows immediately");
      assert.notEqual(await noteValue(), "Ghi chú A 2026-10", "owner switch clears A's note draft immediately");

      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForText("Nhóm B 2026-10", "owner B's category row");
      await waitForNote("Ghi chú B 2026-10", "owner B's note");
      assert.ok((await text()).includes("Hũ B 2026-10"), "B's own jar row is rendered");

      const beforeLateA = await requestSummary();
      await evaluate("window.__h.resolveRead('owner-a', '2026-10')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("Nhóm B 2026-10"), "B's summary survives the late A response");
      assert.ok(!body.includes("Nhóm A 2026-10"), "the late owner-A summary must never paint under B");
      assert.ok(!body.includes("Hũ A 2026-10"), "the late owner-A jar row must never paint under B");
      assert.equal(await noteValue(), "Ghi chú B 2026-10", "the late owner-A note must never replace B's draft");

      const indexA = beforeLateA.indexOf("GET /api/v1/months/2026-10 Bearer token-owner-a");
      const indexB = beforeLateA.indexOf("GET /api/v1/months/2026-10 Bearer token-owner-b");
      assert.ok(indexA !== -1, "owner A's month GET was really issued with A's Bearer token");
      assert.ok(indexB !== -1, "owner B's month GET was really issued with B's Bearer token");
      assert.ok(indexA < indexB, "B's load starts after A's in-flight load");
      await assertCleanConsole("prop-only owner switch");
    });
    await t.test("owner-switch transition render: no owner-A summary, note or action before the clearing effect", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPendingRead("owner-a", "2026-10");
      await evaluate("window.__h.resolveRead('owner-a', '2026-10')");
      await waitForNote("Ghi chú A 2026-10", "owner A's note before the transition switch");
      await evaluate("window.__h.setNote('A nháp chưa lưu')");

      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', false)");
      assertTransitionFramesClean(frames, ["Nhóm A 2026-10", "Hũ A 2026-10", "Ghi chú A 2026-10"], "owner transition");
      assert.ok(frames.every((frame) => frame.note !== "A nháp chưa lưu"), `owner transition must not paint owner A's dirty draft: ${JSON.stringify(frames)}`);

      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForNote("Ghi chú B 2026-10", "owner B's note after the transition switch");
      await assertCleanConsole("owner transition render");
    });
    await t.test("owner-switch transition render: an owner-A load error cannot paint under B", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPendingRead("owner-a", "2026-10");
      await evaluate("window.__h.failRead('owner-a', '2026-10')");
      await waitForText("Không thể tải tổng kết tháng này.", "owner A's error banner");

      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', false)");
      assertTransitionFramesClean(frames, ["Không thể tải tổng kết tháng này."], "owner error transition");

      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForText("Nhóm B 2026-10", "owner B's summary after the error transition");
      await assertCleanConsole("owner error transition render");
    });
    await t.test("month-switch transition render: no previous-month summary or dirty draft before the load effect", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForNote("Ghi chú B 2026-10", "owner B's note before the month transition");
      await evaluate("window.__h.setNote('B nháp chưa lưu')");
      await evaluate("window.__h.setConfirm(true)");

      const frames = await evaluate("window.__h.changeMonthFrames('2026-11')");
      assertTransitionFramesClean(frames, ["Nhóm B 2026-10", "Hũ B 2026-10", "Ghi chú B 2026-10"], "month transition");
      assert.ok(frames.every((frame) => frame.note !== "B nháp chưa lưu"), `month transition must not paint the previous month's dirty draft: ${JSON.stringify(frames)}`);

      await waitForPath("/months/2026-11", "the month route");
      await waitForPendingRead("owner-b", "2026-11");
      await evaluate("window.__h.resolveRead('owner-b', '2026-11')");
      await waitForText("Nhóm B 2026-11", "owner B's next-month summary after the transition");
      await waitForNote("Ghi chú B 2026-11", "owner B's next-month note");
      await assertCleanConsole("month transition render");
    });
    await t.test("pending owner-A save completion cannot read back under B or clobber B's draft", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPendingRead("owner-a", "2026-10");
      await evaluate("window.__h.resolveRead('owner-a', '2026-10')");
      await waitForNote("Ghi chú A 2026-10", "owner A's initial note");

      await evaluate("window.__h.setNote('A nháp mới')");
      await evaluate("window.__h.doubleClickText('Lưu ghi chú')");
      await waitForPendingWrite("owner-a", "2026-10", "PUT");
      assert.deepEqual(await pendingWrites(), ["owner-a:2026-10:PUT"], "duplicate submit protection sends one owner-A save only");
      const saving = await evaluate("window.__h.buttonState('Đang xử lý...')");
      assert.ok(saving, "the save button exposes its real loading state while the write is pending");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForNote("Ghi chú B 2026-10", "owner B's note after the switch");

      await evaluate("window.__h.setNote('B nháp riêng')");
      const beforeLateWrite = await requestSummary();
      await evaluate("window.__h.resolveWrite('owner-a', '2026-10', 'PUT')");
      await sleep(300);
      const afterLateWrite = await requestSummary();

      assert.deepEqual(afterLateWrite, beforeLateWrite, "a late owner-A save must not issue a readback request under B");
      assert.equal(await noteValue(), "B nháp riêng", "the late owner-A save completion must not overwrite B's dirty draft");
      const body = await text();
      assert.ok(body.includes("Nhóm B 2026-10"), "B's summary remains visible after A's late save");
      assert.ok(!body.includes("Nhóm A 2026-10"), "A's summary cannot repaint after a late save completion");
      assert.ok(!body.includes("Hũ A 2026-10"), "A's jar row cannot repaint after a late save completion");
      await assertCleanConsole("pending owner-A save after switch");
    });

    await t.test("pending owner-A delete completion cannot read back under B or clobber B's draft", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPendingRead("owner-a", "2026-10");
      await evaluate("window.__h.resolveRead('owner-a', '2026-10')");
      await waitForNote("Ghi chú A 2026-10", "owner A's saved note before delete");

      await evaluate("window.__h.setConfirm(true)");
      await evaluate("window.__h.clickText('Xóa ghi chú')");
      await waitForPendingWrite("owner-a", "2026-10", "DELETE");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForNote("Ghi chú B 2026-10", "owner B's note after the switch");

      await evaluate("window.__h.setNote('B nháp sau xóa')");
      const beforeLateDelete = await requestSummary();
      await evaluate("window.__h.resolveWrite('owner-a', '2026-10', 'DELETE')");
      await sleep(300);
      const afterLateDelete = await requestSummary();

      assert.deepEqual(afterLateDelete, beforeLateDelete, "a late owner-A delete must not issue a readback request under B");
      assert.equal(await noteValue(), "B nháp sau xóa", "the late owner-A delete completion must not overwrite B's dirty draft");
      const body = await text();
      assert.ok(body.includes("Nhóm B 2026-10"), "B's summary remains visible after A's late delete");
      assert.ok(!body.includes("Nhóm A 2026-10"), "A's summary cannot repaint after a late delete completion");
      await assertCleanConsole("pending owner-A delete after switch");
    });

    await t.test("dirty note month switch asks for confirmation and preserves the draft on cancel", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForNote("Ghi chú B 2026-10", "owner B's note before month switch");

      await evaluate("window.__h.setNote('B nháp giữ lại')");
      await evaluate("window.__h.setConfirm(false)");
      await evaluate("window.__h.changeMonth('2026-11')");
      await sleep(100);

      assert.equal(await pathName(), "/months/2026-10", "cancelling the dirty-note confirmation keeps the current month route");
      assert.equal(await noteValue(), "B nháp giữ lại", "cancelling keeps the unsaved draft");
      assert.ok((await text()).includes("Nhóm B 2026-10"), "cancelling keeps the current month summary");
      const confirms = await evaluate("window.__h.confirms()");
      assert.ok(confirms.some((message) => message.includes("Ghi chú đang sửa chưa được lưu")), "the dirty-note confirmation is shown");

      await evaluate("window.__h.setConfirm(true)");
      await evaluate("window.__h.changeMonth('2026-11')");
      await waitForPath("/months/2026-11", "the confirmed month route");
      await waitForPendingRead("owner-b", "2026-11");
      await evaluate("window.__h.resolveRead('owner-b', '2026-11')");
      await waitForText("Nhóm B 2026-11", "owner B's next-month summary");
      await waitForNote("Ghi chú B 2026-11", "owner B's next-month note");
      await assertCleanConsole("dirty month switch");
    });

    await t.test("375px viewport: the rendered month detail does not overflow horizontally", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 800, deviceScaleFactor: 1, mobile: true });
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPendingRead("owner-b", "2026-10");
      await evaluate("window.__h.resolveRead('owner-b', '2026-10')");
      await waitForText("Nhóm B 2026-10", "the 375px summary");

      const measured = await evaluate("window.__h.metrics()");
      assert.equal(measured.innerWidth, 375, "the viewport really is 375px wide");
      assert.ok(measured.documentScrollWidth <= measured.innerWidth, `document must not overflow at 375px: ${JSON.stringify(measured)}`);
      assert.ok(measured.bodyScrollWidth <= measured.innerWidth, `body must not overflow at 375px: ${JSON.stringify(measured)}`);
      assert.ok(measured.noteRight !== null && measured.noteRight <= measured.innerWidth, `note editor must stay inside 375px: ${JSON.stringify(measured)}`);
      await assertCleanConsole("375px viewport");
    });
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise(resolve => chrome.once("exit", resolve));
    }
    await server?.close();
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
});
