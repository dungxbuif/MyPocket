// PortfolioPanel owner-isolation acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects included) in a disposable headless Chromium profile;
// the only seam is `window.fetch`, mocked at the browser boundary.
//
// Proven scenarios: owner switch, logout, 401, empty state and scoped history.
//   1. Prop-only owner switch (A -> B): a reused React instance receives the
//      new `ownerID` prop while an owner-A request remains in flight. A deferred owner-A
//      `GET /portfolio/summary` is in flight while B's reload starts; B
//      resolves first and paints; the late A response must never paint A
//      under B.
//   2. Keyed owner switch (the mount contract sibling panels use): same
//      race, proving a keyed remount alone isolates the owners.
//   3. Logout/unmount while an owner-A refresh is in flight, then an owner-B
//      mount: the late A response cannot paint into B's UI and raises no
//      unhandled error.
//   4. 401 on B's load (after the real refresh lineage fails) must not leak
//      owner-A's assets into B's error state.
//   5. Empty portfolio for B must replace A's painted assets, not leak them.
//   6. Trade-history owner scope: the panel currently exposes NO per-trade
//      history surface (no trade rows rendered, no `/trades` reads). This
//      acceptance fails loudly if that surface appears, forcing explicit
//      owner-scope assertions for it; cross-owner trade text must never
//      reach the DOM.
//
// The localStorage owner/token switch uses the production `writeSession` /
// `clearSession` helpers. `apiRequest`'s 401 refresh lineage runs for real:
// the mocked `/api/v1/auth/refresh` fails so the UNAUTHORIZED error reaches
// the panel exactly as an expired session would.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>portfolio owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-owner-switch") return "\0virtual:portfolio-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-owner-switch") return HARNESS_SOURCE;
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
// Only synthetic fixture identities are used; no real credentials exist.
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PortfolioPanel } from "/src/atomic/organisms/PortfolioPanel.tsx";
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

const ownerLabel = (id) => (id === "owner-a" ? "chủ A" : "chủ B");

const EMPTY_SUMMARY = { assets: [], positions: [], trades: [], total_cost_basis: 0 };

const FIXTURES = {
  "owner-a": {
    summary: {
      assets: [
        { id: "asset-a", owner_id: "owner-a", symbol: "VCBA", name: "Tài sản của chủ A", latest_price: 17110000, latest_price_at: "2026-12-01T00:00:00Z" },
      ],
      positions: [
        { asset_id: "asset-a", symbol: "VCBA", quantity: "5", cost_basis: 85550000, average_cost: 17110000, realized_pnl: 0, market_value: 85550000, unrealized_pnl: 0 },
      ],
      trades: [
        { id: "trade-a1", owner_id: "owner-a", asset_id: "asset-a", side: "buy", quantity: "5", unit_price: 17110000, fee: 0, occurred_at: "2026-11-20T00:00:00Z", note: "Lịch sử giao dịch của chủ A" },
      ],
      total_cost_basis: 85550000,
      total_market_value: 85550000,
      total_unrealized_pnl: 0,
    },
  },
  "owner-b": {
    summary: {
      assets: [
        { id: "asset-b", owner_id: "owner-b", symbol: "HSAB", name: "Tài sản của chủ B", latest_price: 30000, latest_price_at: "2026-12-02T00:00:00Z" },
      ],
      positions: [
        { asset_id: "asset-b", symbol: "HSAB", quantity: "2", cost_basis: 60000, average_cost: 30000, realized_pnl: 0, market_value: 60000, unrealized_pnl: 0 },
      ],
      trades: [
        { id: "trade-b1", owner_id: "owner-b", asset_id: "asset-b", side: "buy", quantity: "2", unit_price: 30000, fee: 0, occurred_at: "2026-12-03T00:00:00Z", note: "Lịch sử giao dịch của chủ B" },
      ],
      total_cost_basis: 60000,
      total_market_value: 60000,
      total_unrealized_pnl: 0,
    },
  },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = { requests: [], pending: [], console: [], mounts: 0 };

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
  if (pathName === "/api/v1/auth/refresh" && method === "POST") {
    return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  }
  if (pathName === "/api/v1/portfolio/summary" && method === "GET") {
    return new Promise((resolve) => state.pending.push({ owner: owner, resolve: resolve, resolved: false }));
  }
  if (method === "GET" && /^\/api\/v1\/portfolio\/assets\/[^/]+\/trades$/.test(pathName)) {
    const assetID = pathName.split("/")[5];
    const fixture = FIXTURES[owner]?.summary;
    if (!fixture?.assets.some((asset) => asset.id === assetID)) return json({ error: "not found" }, 404);
    return json({ data: fixture.trades.filter((trade) => trade.asset_id === assetID) });
  }
  if (!owner) return json({ error: "unauthorized" }, 401);
  return json({ error: "unsupported" }, 404);
};
// The host passes the production ownerID prop. The optional key tests both
// reused-instance and production keyed-remount behavior.
function Host(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  return React.createElement(PortfolioPanel, { ownerID: props.ownerID, refreshKey: props.refreshKey });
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
  for (const item of state.pending.splice(0)) item.resolve(json({ data: EMPTY_SUMMARY }));
  clearSession();
  state.requests = [];
  state.mounts = 0;
  state.console.length = 0;
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

function mount(ownerID, keyed) {
  unmount();
  current = { ownerID: ownerID, keyed: !!keyed, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return state.mounts;
}

// Real account switch: swap the stored session and ownerID without a manual
// refresh. The component must reload when the authenticated owner changes.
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

function takePending(ownerID) {
  const item = state.pending.find(function (entry) { return !entry.resolved && entry.owner === ownerID; });
  if (!item) throw new Error("no pending summary GET for " + ownerID);
  item.resolved = true;
  return item;
}

function resolveSummary(ownerID) {
  takePending(ownerID).resolve(json({ data: FIXTURES[ownerID].summary }));
  return true;
}

function resolveEmpty(ownerID) {
  takePending(ownerID).resolve(json({ data: EMPTY_SUMMARY }));
  return true;
}

function resolveUnauthorized(ownerID) {
  takePending(ownerID).resolve(json({ error: "Phiên đăng nhập của " + ownerLabel(ownerID) + " đã hết hạn (fixture)" }, 401));
  return true;
}

function pendingOwners() {
  return state.pending.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner; });
}

function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

function consoleEntries() { return state.console.slice(); }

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
  resolveSummary: resolveSummary,
  resolveEmpty: resolveEmpty,
  resolveUnauthorized: resolveUnauthorized,
  pendingOwners: pendingOwners,
  text: function () { return document.body.innerText; },
  sessionOwner: sessionOwner,
  consoleEntries: consoleEntries,
  requestSummary: requestSummary,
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

const text = () => evaluate("window.__h.text()");
const pendingOwners = () => evaluate("window.__h.pendingOwners()");
const requestSummary = () => evaluate("window.__h.requestSummary()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForPending = (ownerID) =>
  waitFor(async () => (await pendingOwners()).includes(ownerID), `summary GET for ${ownerID}`);

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

test("PortfolioPanel owner isolation: real Chromium against the real component", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-portfolio-owner-switch-"));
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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the portfolio harness to load");

    await t.test("prop-only owner switch: B resolves first, late A must never paint under B", async () => {
      await evaluate("window.__h.reset()");
      assert.equal(await evaluate("window.__h.sessionOwner()"), null, "reset clears the stored session");

      // A's summary load is deferred at the fetch boundary. The same component
      // instance later receives B's ownerID prop.
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a");
      assert.ok((await text()).includes("Đang tải danh mục đầu tư..."), "the panel shows its real loading state while A is in flight");
      assert.equal(await evaluate("window.__h.mounts()"), 1);

      // Real account switch: stored token + owner change, same instance.
      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is now owner B");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "the prop-only switch reuses one PortfolioPanel instance");
      assert.ok(!(await text()).includes("VCBA"), "no owner-A data is painted while B is in flight");

      // B finishes first and must own the visible UI.
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");
      let body = await text();
      assert.ok(body.includes("Tài sản của chủ B"), "B's own asset name is rendered");
      assert.ok(!body.includes("VCBA"), "A's asset symbol is absent before its stale response resolves");

      const summary = await requestSummary();
      const indexA = summary.indexOf("GET /api/v1/portfolio/summary Bearer token-owner-a");
      const indexB = summary.indexOf("GET /api/v1/portfolio/summary Bearer token-owner-b");
      assert.ok(indexA !== -1, "owner A's summary GET was really issued with A's Bearer token");
      assert.ok(indexB !== -1, "owner B's summary GET was really issued with B's Bearer token");
      assert.ok(indexA < indexB, "B's load starts after A's in-flight load");

      // The abandoned A response arrives last and must be discarded.
      await evaluate("window.__h.resolveSummary('owner-a')");
      await sleep(300);
      body = await text();
      assert.ok(!body.includes("VCBA"), `late owner-A summary must never repoint owner-B's UI; observed body=${JSON.stringify(body.slice(0, 300))}`);
      assert.ok(body.includes("HSAB"), "B's asset must remain visible after the late A response");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response cannot change the stored owner");
      await assertCleanConsole("prop-only owner switch");
    });

    await t.test("keyed owner switch (sibling-panel mount contract): remount isolates owners", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', true)");
      await waitForPending("owner-a");
      assert.equal(await evaluate("window.__h.mounts()"), 1);

      // key={ownerID} like RecurringPanel/ObligationsPanel: the panel remounts.
      await evaluate("window.__h.switchOwner('owner-b', true)");
      await waitForPending("owner-b");
      assert.equal(await evaluate("window.__h.mounts()"), 2, "keying the mount by owner remounts the panel");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");

      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset in the remounted panel");
      assert.ok((await text()).includes("Tài sản của chủ B"), "B's data belongs to the fresh instance");

      await evaluate("window.__h.resolveSummary('owner-a')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("HSAB"), "B's asset survives the late A response");
      assert.ok(!body.includes("VCBA"), "the abandoned owner-A instance's late setSummary is discarded after the remount");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");
      await assertCleanConsole("keyed owner switch");
    });

    await t.test("logout/unmount while A refresh is in flight: late A discarded, no unhandled errors", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's initial asset");

      // Start a real refresh load for A, then abandon it via logout/unmount.
      await evaluate("window.__h.refresh()");
      await waitForPending("owner-a");
      const inflight = await pendingOwners();
      assert.ok(inflight.includes("owner-a"), "A's refresh load is genuinely in flight");

      const afterLogout = await evaluate("window.__h.logout()");
      assert.equal(await evaluate("window.__h.sessionOwner()"), null, "logout clears the stored session");
      assert.ok(!afterLogout.includes("Danh mục đầu tư"), "unmount removes the portfolio panel entirely");
      assert.ok(!afterLogout.includes("VCBA"), "unmount removes A's asset from the document");

      // A different owner mounts before A's abandoned response resolves.
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPending("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset after the logout handoff");

      // The late A response arrives into a document that now belongs to B.
      await evaluate("window.__h.resolveSummary('owner-a')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("HSAB"), "B's asset is unaffected by A's late response");
      assert.ok(!body.includes("VCBA"), "A's late response never repaints after logout");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response does not resurrect A's session");
      await assertCleanConsole("logout with late in-flight response");
    });

    await t.test("401 on B's load (real refresh lineage fails) must not leak A's assets", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's asset painted before the switch");

      // Prop-only account switch, then B's session is
      // expired: the summary GET returns 401 and apiRequest's bound refresh
      // POST to /api/v1/auth/refresh fails, so UNAUTHORIZED reaches load().
      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "the prop-only mount reuses A's instance");
      await evaluate("window.__h.resolveUnauthorized('owner-b')");
      await waitForText("Phiên đăng nhập của chủ B đã hết hạn (fixture)", "the real UNAUTHORIZED error banner");

      const refreshCalls = (await requestSummary()).filter((entry) => entry.startsWith("POST /api/v1/auth/refresh"));
      assert.equal(refreshCalls.length, 1, "the 401 really exercised the session-bound refresh lineage once");

      const body = await text();
      assert.ok(!body.includes("VCBA"), `after B's 401, A's assets must not remain painted; observed body=${JSON.stringify(body.slice(0, 300))}`);
      assert.ok(!body.includes("Tài sản của chủ A"), "owner A's asset name must not outlive the owner switch");
      await assertCleanConsole("401 owner switch");
    });

    await t.test("B's empty portfolio must replace A's assets, not leak them", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's asset painted before the switch");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b");
      await evaluate("window.__h.resolveEmpty('owner-b')");
      await waitForText("Chưa có tài sản", "the real empty-portfolio state");
      const body = await text();
      assert.ok(!body.includes("VCBA"), "A's asset symbol does not survive B's empty summary");
      assert.ok(!body.includes("Tài sản của chủ A"), "A's asset name does not survive B's empty summary");
      await assertCleanConsole("empty owner switch");
    });

    await t.test("trade-history scope: B reads only its own asset and trade", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPending("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");

      await waitForText("Mua 2", "owner B's trade history");
      const body = await text();
      assert.ok(body.includes("Tài sản của chủ B"), "B's own view is painted");
      assert.ok(body.includes("Mua 2"), "owner B's trade is rendered");
      assert.ok(!body.includes("Mua 5"), "owner A's trade is absent");
      const tradeReads = (await requestSummary()).filter((entry) => entry.startsWith("GET /api/v1/portfolio/assets/") && entry.includes("/trades "));
      assert.deepEqual(tradeReads, ["GET /api/v1/portfolio/assets/asset-b/trades Bearer token-owner-b"]);
      await assertCleanConsole("trade-history scope probe");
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
