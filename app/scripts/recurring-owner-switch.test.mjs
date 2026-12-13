// RecurringPanel owner-isolation acceptance proof.
//
// This is a REAL browser test: Vite serves the actual production
// `RecurringPanel` React component (effects included) inside a disposable
// headless Chromium profile, and the only seam is `window.fetch`, mocked at
// the browser boundary. Nothing here inspects source text or re-implements a
// generation counter; every assertion is about DOM state, the auth headers
// actually sent, and unhandled browser errors.
//
// Proven scenarios:
//   1. Keyed owner switch (A -> B): a deferred owner-A `GET /recurring` is in
//      flight; the panel remounts for B; B resolves first and paints; the late
//      A response never paints.
//   2. Prop-only owner switch (same React instance, no remount): same race,
//      proving the effect's generation/owner guard (not just the key) blocks
//      the stale paint.
//   3. Logout/unmount while an owner-A refresh is in flight, followed by an
//      owner-B mount: the late A response cannot paint into B's UI and raises
//      no unhandled error.
//   4. `Chạy đến hạn` pending state: after a successful run-due response and
//      the follow-up refresh, the button must return to its enabled label.
//      This scenario is expected to expose a production bug (see the
//      assertion message); the assertion is intentionally NOT weakened.
//
// The localStorage owner/token switch uses the production `writeSession` /
// `clearSession` helpers, exactly like a real account switch.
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

// The harness page served at "/". The real RecurringPanel renders into #root.
const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>recurring owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:recurring-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "recurring-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:recurring-owner-switch") return "\0virtual:recurring-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:recurring-owner-switch") return HARNESS_SOURCE;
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

// The browser-side harness: installs the disposable API and the stored
// session BEFORE importing the real panel, then renders it through React.
// Only synthetic fixture identities are used; no real credentials exist here.
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RecurringPanel } from "/src/atomic/organisms/RecurringPanel.tsx";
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

const FIXTURES = {
  "owner-a": {
    wallets: [
      { id: "wallet-a", name: "Ví A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 100000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "category-a", owner_id: null, parent_id: null, kind: "expense", name: "Nhóm A", system_key: null, icon_key: null, is_system: false, is_active: true, wallet_ids: ["wallet-a"] },
    ],
    rows: [
      { id: "sched-a1", owner_id: "owner-a", name: "Lịch A - Tiền nhà", wallet_id: "wallet-a", category_id: "category-a", type: "expense", amount: 5000000, note: null, frequency: "monthly", interval: 1, next_run_at: "2027-01-05T02:00:00Z", ends_at: null, active: true },
    ],
  },
  "owner-b": {
    wallets: [
      { id: "wallet-b", name: "Ví B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 250000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "category-b", owner_id: null, parent_id: null, kind: "expense", name: "Nhóm B", system_key: null, icon_key: null, is_system: false, is_active: true, wallet_ids: ["wallet-b"] },
    ],
    rows: [
      { id: "sched-b1", owner_id: "owner-b", name: "Lịch B - Internet", wallet_id: "wallet-b", category_id: "category-b", type: "expense", amount: 300000, note: null, frequency: "monthly", interval: 1, next_run_at: "2027-01-08T02:00:00Z", ends_at: null, active: true },
    ],
  },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  pending: [],
  pendingRunDue: [],
  console: [],
  changed: 0,
  mounts: 0,
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

// The disposable API. Only fetch is mocked, at the browser boundary.
window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method: method, auth: auth });
  if (pathName === "/api/v1/recurring" && method === "GET") {
    return new Promise((resolve) => state.pending.push({ owner: owner, resolve: resolve, resolved: false }));
  }
  if (pathName === "/api/v1/recurring/run-due" && method === "POST") {
    return new Promise((resolve) => state.pendingRunDue.push({ owner: owner, resolve: resolve, resolved: false }));
  }
  const fixture = FIXTURES[owner];
  if (!fixture) return json({ error: "unauthorized" }, 401);
  if (pathName === "/api/v1/wallets") return json({ data: fixture.wallets });
  if (pathName === "/api/v1/categories") return json({ data: fixture.categories });
  return json({ error: "unsupported" }, 404);
};
// Host keeps the real panel mounted; the mount counter lets the test prove a
// keyed switch remounts while a prop-only switch reuses the same instance.
function Host(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  return React.createElement(RecurringPanel, {
    ownerID: props.ownerID,
    refreshKey: props.refreshKey,
    onChanged: function () { state.changed += 1; },
  });
}

let root = null;
let current = { ownerID: "", keyed: false, refreshKey: 0 };

function renderCurrent() {
  const element = React.createElement(Host, {
    key: current.keyed ? current.ownerID : undefined,
    ownerID: current.ownerID,
    refreshKey: current.refreshKey,
  });
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(element);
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
  unmount();
  for (const item of state.pending.splice(0)) item.resolve(json({ data: [] }));
  for (const item of state.pendingRunDue.splice(0)) item.resolve(json({ data: { created: 0 } }));
  clearSession();
  state.requests = [];
  state.changed = 0;
  state.mounts = 0;
  state.console.length = 0;
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

// Switch the stored session exactly like a real login switch would.
function mount(ownerID, keyed) {
  unmount();
  current = { ownerID: ownerID, keyed: !!keyed, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return state.mounts;
}

function switchOwner(ownerID, keyed) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  current.keyed = !!keyed;
  renderCurrent();
  return state.mounts;
}

function refresh() {
  current.refreshKey += 1;
  renderCurrent();
  return current.refreshKey;
}

function logout() {
  clearSession();
  unmount();
  return document.body.innerText;
}

function resolveRecurring(ownerID) {
  const item = state.pending.find(function (entry) { return !entry.resolved && entry.owner === ownerID; });
  if (!item) throw new Error("no pending recurring GET for " + ownerID);
  item.resolved = true;
  item.resolve(json({ data: FIXTURES[ownerID].rows }));
  return true;
}

function resolveRunDue(ownerID, created) {
  const item = state.pendingRunDue.find(function (entry) { return !entry.resolved && entry.owner === ownerID; });
  if (!item) throw new Error("no pending run-due POST for " + ownerID);
  item.resolved = true;
  item.resolve(json({ data: { created: created } }));
  return true;
}

function pendingOwners(kind) {
  const list = kind === "runDue" ? state.pendingRunDue : state.pending;
  return list.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner; });
}

function buttonState(label) {
  const buttons = Array.prototype.slice.call(document.querySelectorAll("button"));
  const match = buttons.find(function (item) { return (item.textContent || "").trim() === label; });
  if (!match) return null;
  return {
    text: (match.textContent || "").trim(),
    disabled: match.disabled === true,
    busy: match.getAttribute("aria-busy"),
  };
}

function clickText(label) {
  const buttons = Array.prototype.slice.call(document.querySelectorAll("button"));
  const match = buttons.find(function (item) { return (item.textContent || "").trim() === label; });
  if (!match) throw new Error("button not found: " + label);
  match.click();
  return true;
}

function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

function consoleEntries() {
  return state.console.slice();
}

function requestSummary() {
  return state.requests.map(function (entry) { return entry.method + " " + entry.path + " " + entry.auth; });
}

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  refresh: refresh,
  logout: logout,
  unmount: unmount,
  resolveRecurring: resolveRecurring,
  resolveRunDue: resolveRunDue,
  pendingOwners: pendingOwners,
  buttonState: buttonState,
  clickText: clickText,
  text: function () { return document.body.innerText; },
  sessionOwner: sessionOwner,
  consoleEntries: consoleEntries,
  requestSummary: requestSummary,
  mounts: function () { return state.mounts; },
  changed: function () { return state.changed; },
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
const pendingOwners = (kind = "recurring") => evaluate(`window.__h.pendingOwners(${JSON.stringify(kind)})`);
const requestSummary = () => evaluate("window.__h.requestSummary()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForPending = (ownerID, kind = "recurring") =>
  waitFor(async () => (await pendingOwners(kind)).includes(ownerID), `${kind} request for ${ownerID}`);

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForNoText = (needle, label, timeout = 15_000) =>
  waitFor(async () => !(await text()).includes(needle), label, timeout);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

test("RecurringPanel owner isolation: real Chromium against the real component", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-recurring-owner-switch-"));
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

    // Root Linux containers (the Docker executor CI) run as uid 0, where
    // Chromium refuses to start without --no-sandbox, and the container's
    // small /dev/shm needs --disable-dev-shm-usage. Local macOS keeps the
    // standard launch arguments.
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
    const call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the recurring harness to load");

    await t.test("keyed owner switch: B resolves first, late A never paints", async () => {
      await evaluate("window.__h.reset()");
      assert.equal(await evaluate("window.__h.sessionOwner()"), null, "reset clears the stored session");

      // Owner A's authenticated load is deferred at the fetch boundary.
      await evaluate("window.__h.mount('owner-a', true)");
      await waitForPending("owner-a");
      assert.ok((await text()).includes("Đang tải lịch định kỳ..."), "the panel shows its real loading state while A is in flight");
      assert.equal(await evaluate("window.__h.mounts()"), 1);

      // Real account switch: stored token + owner change, keyed remount for B.
      await evaluate("window.__h.switchOwner('owner-b', true)");
      await waitForPending("owner-b");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is now owner B");
      assert.equal(await evaluate("window.__h.mounts()"), 2, "key={ownerID} remounts the panel for the new owner");

      // B finishes first and owns the visible UI.
      await evaluate("window.__h.resolveRecurring('owner-b')");
      await waitForText("Lịch B - Internet", "owner B's schedule row");
      let body = await text();
      assert.ok(body.includes("Ví B"), "B's own wallet name is rendered");
      assert.ok(!body.includes("Lịch A - Tiền nhà"), "A's row is absent before its stale response resolves");

      const summary = await requestSummary();
      const indexA = summary.indexOf("GET /api/v1/recurring Bearer token-owner-a");
      const indexB = summary.indexOf("GET /api/v1/recurring Bearer token-owner-b");
      assert.ok(indexA !== -1, "owner A's recurring GET was really issued with A's Bearer token");
      assert.ok(indexB !== -1, "owner B's recurring GET was really issued with B's Bearer token");
      assert.ok(indexA < indexB, "B's load starts after A's in-flight load");

      // The abandoned A response arrives last and must be discarded.
      await evaluate("window.__h.resolveRecurring('owner-a')");
      await sleep(300);
      body = await text();
      assert.ok(body.includes("Lịch B - Internet"), "B's row remains visible after the late A response");
      assert.ok(!body.includes("Lịch A - Tiền nhà"), "the late owner-A response must never paint into B's panel");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response cannot change the stored owner");
      await assertCleanConsole("keyed owner switch");
    });

    await t.test("prop-only owner switch: same instance, stale A response discarded", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a");
      assert.equal(await evaluate("window.__h.mounts()"), 1);

      // No React key: the SAME RecurringPanel instance sees a new ownerID prop.
      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "without a key the panel instance is reused (no remount)");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");
      assert.ok(!(await text()).includes("Lịch A - Tiền nhà"), "owner change resets A's rows before B resolves");

      await evaluate("window.__h.resolveRecurring('owner-b')");
      await waitForText("Lịch B - Internet", "owner B's row in the reused instance");
      assert.ok((await text()).includes("Ví B"), "B's wallet data belongs to the reused instance");

      await evaluate("window.__h.resolveRecurring('owner-a')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("Lịch B - Internet"), "B's row survives the late A response");
      assert.ok(!body.includes("Lịch A - Tiền nhà"), "the effect generation/owner guard blocks A in the reused instance");
      await assertCleanConsole("prop-only owner switch");
    });

    await t.test("logout/unmount while A refresh is in flight: no stale UI, no unhandled errors", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a");
      await evaluate("window.__h.resolveRecurring('owner-a')");
      await waitForText("Lịch A - Tiền nhà", "owner A's initial row");

      // Start a real refresh load for A, then abandon it via logout/unmount.
      await evaluate("window.__h.refresh()");
      await waitForPending("owner-a");
      assert.ok((await text()).includes("Đang tải lịch định kỳ..."), "A's refresh load is genuinely in flight");

      const afterLogout = await evaluate("window.__h.logout()");
      assert.equal(await evaluate("window.__h.sessionOwner()"), null, "logout clears the stored session");
      assert.ok(!afterLogout.includes("Lịch A - Tiền nhà"), "unmount removes A's row from the document");
      assert.ok(!afterLogout.includes("Giao dịch định kỳ"), "unmount removes the recurring panel entirely");

      // A different owner mounts before A's abandoned response resolves.
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPending("owner-b");
      await evaluate("window.__h.resolveRecurring('owner-b')");
      await waitForText("Lịch B - Internet", "owner B's row after the logout handoff");

      // The late A response arrives into a document that now belongs to B.
      await evaluate("window.__h.resolveRecurring('owner-a')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("Lịch B - Internet"), "B's row is unaffected by A's late response");
      assert.ok(!body.includes("Lịch A - Tiền nhà"), "A's late response never repaints after logout");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response does not resurrect A's session");
      await assertCleanConsole("logout with late in-flight response");
    });

    await t.test("runDue pending state returns to enabled after success + refresh", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPending("owner-b");
      await evaluate("window.__h.resolveRecurring('owner-b')");
      await waitForText("Lịch B - Internet", "owner B's row before run-due");

      const idle = await evaluate("window.__h.buttonState('Chạy đến hạn')");
      assert.ok(idle, "the run-due control starts in its enabled label state");
      assert.equal(idle.disabled, false, "the run-due control starts enabled");
      assert.equal(idle.busy, null, "the run-due control starts without aria-busy");

      await evaluate("window.__h.clickText('Chạy đến hạn')");
      await waitForPending("owner-b", "runDue");

      const pending = await evaluate("window.__h.buttonState('Đang xử lý...')");
      assert.ok(pending, "the button exposes its real loading label while run-due is pending");
      assert.equal(pending.disabled, true, "the pending control is disabled");
      assert.equal(pending.busy, "true", "the pending control is aria-busy");

      await evaluate("window.__h.resolveRunDue('owner-b', 2)");

      // A successful run-due triggers RecurringPanel's own refresh load.
      await waitFor(async () => (await pendingOwners()).includes("owner-b"), "the post-run-due refresh GET");
      await evaluate("window.__h.resolveRecurring('owner-b')");
      await waitForNoText("Đang tải lịch định kỳ...", "the post-run-due refresh to finish");
      await waitForText("Đã tạo 2 giao dịch đến hạn.", "the successful run-due message");
      assert.ok((await evaluate("window.__h.changed()")) >= 1, "run-due notifies the parent to refresh");

      // RED expectation: production `runDue` bumps generationRef via `void
      // load()` before its own `finally`, so `setRunning(false)` is skipped
      // and the button stays in its loading state forever. This assertion is
      // deliberately strict and must not be weakened.
      const finalButton = await evaluate("window.__h.buttonState('Chạy đến hạn')");
      if (!finalButton) {
        const stuck = await evaluate("window.__h.buttonState('Đang xử lý...')");
        assert.fail(`RED: after a successful run-due plus refresh, the run-due button must return to its enabled label, not remain stuck. observed stuckButton=${JSON.stringify(stuck)} body=${JSON.stringify((await text()).slice(0, 300))}`);
      }
      assert.equal(finalButton.disabled, false, "RED: the run-due control must be enabled again after success");
      assert.equal(finalButton.busy, null, "RED: the run-due control must no longer be aria-busy after success");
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
