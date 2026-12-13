// Web portfolio trade-history acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects included) in a disposable headless Chromium profile; the
// only seam is `window.fetch`, mocked at the browser boundary with an
// owner-scoped, mutable fixture API.
//
// Proven scenarios:
//   1. Trade history is read from `GET /portfolio/assets/{id}/trades` and
//      rendered per asset in chronological order with buy/sell, quantity,
//      unit price in VND, fee and occurred date.
//   2. Creating a trade posts exactly once (three rapid clicks), then reloads
//      both `/portfolio/summary` and the per-asset history; the new row and
//      the refreshed cost basis are read back from the fixture API. No wallet,
//      budget or jar route is touched.
//   3. A prop-only owner switch while the previous owner's history request is
//      still deferred: the late history response never paints under the new
//      owner.
//   4. A 401 on the new owner's history load (after the real refresh lineage
//      fails) drops the previous owner's history instead of leaking it.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>portfolio trade history</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-trade-history'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-trade-history-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-trade-history") return "\0virtual:portfolio-trade-history";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-trade-history") return HARNESS_SOURCE;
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

// The browser-side harness installs the disposable owner-scoped API and the
// stored session BEFORE importing the real panel, then renders it via React.
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PortfolioPanel } from "/src/atomic/organisms/PortfolioPanel.tsx";
import { AccountTimezoneProvider } from "/src/services/AccountTimezoneContext.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";
const EMPTY_SUMMARY = { assets: [], positions: [], trades: [], total_cost_basis: 0 };

const profile = (id) => ({
  id: id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const ownerLabel = (id) => (id === "owner-a" ? "chủ A" : "chủ B");

const INITIAL = {
  "owner-a": {
    assets: [
      { id: "asset-a", owner_id: "owner-a", symbol: "VCBA", name: "Tài sản của chủ A", latest_price: 17110000, latest_price_at: "2026-12-05T00:00:00Z" },
    ],
    positions: [
      { asset_id: "asset-a", symbol: "VCBA", name: "Tài sản của chủ A", quantity: "3", cost_basis: 51330000, average_cost: 17110000, realized_pnl: 2250000, market_value: 51330000, unrealized_pnl: 0, latest_price: 17110000, latest_price_at: "2026-12-05T00:00:00Z" },
    ],
    /* Deliberately newest-first: the panel must sort chronologically. */
    trades: {
      "asset-a": [
        { id: "trade-a-sell", owner_id: "owner-a", asset_id: "asset-a", side: "sell", quantity: "2", unit_price: 17250000, fee: 22000, occurred_at: "2026-12-05T00:00:00Z" },
        { id: "trade-a-buy", owner_id: "owner-a", asset_id: "asset-a", side: "buy", quantity: "5", unit_price: 17110000, fee: 0, occurred_at: "2026-12-01T00:00:00Z" },
      ],
    },
  },
  "owner-b": {
    assets: [
      { id: "asset-b", owner_id: "owner-b", symbol: "HSAB", name: "Tài sản của chủ B", latest_price: 30000, latest_price_at: "2026-12-03T00:00:00Z" },
    ],
    positions: [
      { asset_id: "asset-b", symbol: "HSAB", name: "Tài sản của chủ B", quantity: "2", cost_basis: 60000, average_cost: 30000, realized_pnl: 0, market_value: 60000, unrealized_pnl: 0, latest_price: 30000, latest_price_at: "2026-12-03T00:00:00Z" },
    ],
    trades: {
      "asset-b": [
        { id: "trade-b-buy", owner_id: "owner-b", asset_id: "asset-b", side: "buy", quantity: "2", unit_price: 30000, fee: 0, occurred_at: "2026-12-03T00:00:00Z" },
      ],
    },
  },
};

let server = JSON.parse(JSON.stringify(INITIAL));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = { requests: [], pendingSummaries: [], pendingHistories: [], pendingWrites: [], console: [], mounts: 0, nextTradeID: 0 };

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

// The disposable owner-scoped API. Only fetch is mocked.
window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method: method, auth: auth, body: typeof init.body === "string" ? init.body : "" });
  if (pathName === "/api/v1/auth/refresh" && method === "POST") {
    return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  }
  if (pathName === "/api/v1/portfolio/summary" && method === "GET") {
    return new Promise(function (resolve) { state.pendingSummaries.push({ owner: owner, resolve: resolve, resolved: false }); });
  }
  const tradeMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trades$/);
  if (tradeMatch && method === "GET") {
    if (!owner) return json({ error: "unauthorized" }, 401);
    const assetID = decodeURIComponent(tradeMatch[1]);
    return new Promise(function (resolve) { state.pendingHistories.push({ owner: owner, assetID: assetID, resolve: resolve, resolved: false }); });
  }
  if (tradeMatch && method === "POST") {
    if (!owner) return json({ error: "unauthorized" }, 401);
    const assetID = decodeURIComponent(tradeMatch[1]);
    return new Promise(function (resolve) { state.pendingWrites.push({ owner: owner, assetID: assetID, body: JSON.parse(init.body || "{}"), resolve: resolve, resolved: false }); });
  }
  if (!owner) return json({ error: "unauthorized" }, 401);
  return json({ error: "unsupported" }, 404);
};
function summaryFor(ownerID) {
  const owner = server[ownerID];
  return {
    assets: owner.assets.slice(),
    positions: owner.positions.slice(),
    trades: [],
    total_cost_basis: owner.positions.reduce(function (sum, position) { return sum + position.cost_basis; }, 0),
    total_market_value: owner.positions.reduce(function (sum, position) { return sum + (position.market_value == null ? 0 : position.market_value); }, 0),
    total_unrealized_pnl: owner.positions.reduce(function (sum, position) { return sum + (position.unrealized_pnl == null ? 0 : position.unrealized_pnl); }, 0),
  };
}

function takePending(list, predicate) {
  const item = list.find(function (entry) { return !entry.resolved && (!predicate || predicate(entry)); });
  if (!item) throw new Error("no matching pending fixture request");
  item.resolved = true;
  return item;
}

function resolveSummary(ownerID) {
  takePending(state.pendingSummaries, function (entry) { return entry.owner === ownerID; }).resolve(json({ data: summaryFor(ownerID) }));
  return true;
}

function resolveSummaryUnauthorized(ownerID) {
  takePending(state.pendingSummaries, function (entry) { return entry.owner === ownerID; }).resolve(json({ error: "Phiên đăng nhập của " + ownerLabel(ownerID) + " đã hết hạn (fixture)" }, 401));
  return true;
}

function resolveHistory(ownerID, assetID) {
  const item = takePending(state.pendingHistories, function (entry) { return entry.owner === ownerID && entry.assetID === assetID; });
  const owner = server[ownerID];
  item.resolve(json({ data: (owner.trades[assetID] || []).slice() }));
  return true;
}

function resolveHistoryUnauthorized(ownerID, assetID) {
  const item = takePending(state.pendingHistories, function (entry) { return entry.owner === ownerID && entry.assetID === assetID; });
  item.resolve(json({ error: "Phiên đăng nhập của " + ownerLabel(ownerID) + " đã hết hạn (fixture)" }, 401));
  return true;
}

// Settles the deferred POST and applies its write to the fixture server, so
// the panel's follow-up summary/history reloads read the created trade back.
function resolveWrite() {
  const item = takePending(state.pendingWrites);
  const owner = server[item.owner];
  state.nextTradeID += 1;
  const trade = Object.assign({ id: "trade-new-" + state.nextTradeID, owner_id: item.owner, asset_id: item.assetID }, item.body);
  if (!owner.trades[item.assetID]) owner.trades[item.assetID] = [];
  owner.trades[item.assetID].push(trade);
  const position = owner.positions.find(function (entry) { return entry.asset_id === item.assetID; });
  if (position && item.body.side === "buy") {
    const quantity = Number(item.body.quantity);
    const cost = quantity * item.body.unit_price + item.body.fee;
    position.quantity = String(Number(position.quantity) + quantity);
    position.cost_basis += cost;
    position.average_cost = Math.round(position.cost_basis / Number(position.quantity));
    position.market_value = position.cost_basis;
  }
  item.resolve(json({ data: trade }));
  return trade;
}

function fieldControl(labelStart) {
  const byAria = document.querySelector("input[aria-label='" + labelStart + "'], select[aria-label='" + labelStart + "']");
  if (byAria) return byAria;
  const label = Array.from(document.querySelectorAll("label")).find(function (entry) { return entry.textContent.trim().indexOf(labelStart) === 0; });
  if (!label) throw new Error("missing field " + labelStart);
  const control = label.querySelector("select,input");
  if (!control) throw new Error("missing control for " + labelStart);
  return control;
}

function dialogOpen() {
  return !!document.querySelector("[role='dialog']");
}

function openTradeSheet() {
  const opener = document.querySelector("button[aria-label='Mở ghi giao dịch']");
  if (!opener) throw new Error("missing opener button Mở ghi giao dịch");
  opener.click();
  return true;
}

function setControl(labelStart, value) {
  const control = fieldControl(labelStart);
  const prototype = control.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value").set.call(control, value);
  control.dispatchEvent(new Event(control.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
  return control.value;
}

function fillTrade(values) {
  setControl("Tài sản", values.assetID);
  setControl("Loại", values.side);
  setControl("Khối lượng", values.quantity);
  setControl("Giá đơn vị", values.unitPrice);
  setControl("Phí", values.fee);
  setControl("Ngày", values.occurredAt);
  return true;
}

function buttonByText(label) {
  const button = Array.from(document.querySelectorAll("button")).find(function (entry) { return entry.textContent.trim() === label; });
  if (!button) throw new Error("missing button " + label);
  return button;
}

// Three synchronous clicks on one render tick: the panel must issue one POST.
function submitTradeClicks() {
  const button = buttonByText("Lưu giao dịch");
  if (button.disabled) throw new Error("trade submit button is disabled");
  button.click();
  button.click();
  button.click();
  return state.requests.filter(function (entry) { return entry.method === "POST" && /\/trades$/.test(entry.path); }).length;
}

function requestSummary() {
  return state.requests.map(function (entry) { return entry.method + " " + entry.path + " " + entry.auth; });
}

function tradePostBodies() {
  return state.requests.filter(function (entry) { return entry.method === "POST" && /\/trades$/.test(entry.path); }).map(function (entry) { return JSON.parse(entry.body); });
}

function pendingHistoryKeys() {
  return state.pendingHistories.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner + ":" + entry.assetID; });
}

function pendingSummaryOwners() {
  return state.pendingSummaries.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner; });
}

function pendingWriteCount() {
  return state.pendingWrites.filter(function (entry) { return !entry.resolved; }).length;
}

// The host passes the production ownerID prop; no key, so a real prop-only
// account switch reuses the same PortfolioPanel instance. The account
// timezone arrives through the same context provider the production shell uses.
function Host(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  return React.createElement(AccountTimezoneProvider, { value: props.timezone }, React.createElement(PortfolioPanel, { ownerID: props.ownerID, refreshKey: props.refreshKey }));
}

let root = null;
let current = { ownerID: "", refreshKey: 0, timezone: "Asia/Ho_Chi_Minh" };

function renderCurrent() {
  const element = React.createElement(Host, { ownerID: current.ownerID, refreshKey: current.refreshKey, timezone: current.timezone });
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

function settlePending(list, body) {
  for (const item of list.splice(0)) {
    if (!item.resolved) {
      item.resolved = true;
      item.resolve(json(body));
    }
  }
}

async function reset() {
  unmount();
  settlePending(state.pendingSummaries, { data: EMPTY_SUMMARY });
  settlePending(state.pendingHistories, { data: [] });
  settlePending(state.pendingWrites, { error: "reset" });
  clearSession();
  server = JSON.parse(JSON.stringify(INITIAL));
  state.requests = [];
  state.pendingSummaries = [];
  state.pendingHistories = [];
  state.pendingWrites = [];
  state.mounts = 0;
  state.nextTradeID = 0;
  state.console.length = 0;
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

function mount(ownerID, timezone) {
  unmount();
  current = { ownerID: ownerID, refreshKey: 0, timezone: timezone || "Asia/Ho_Chi_Minh" };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return state.mounts;
}

function setTimezone(timezone) {
  current.timezone = timezone;
  renderCurrent();
  return current.timezone;
}

function switchOwner(ownerID) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  renderCurrent();
  return state.mounts;
}

function clickButton(label) {
  buttonByText(label).click();
  return true;
}

function buttonDisabled(label) {
  return buttonByText(label).disabled;
}

function busyButtonCount() {
  return document.querySelectorAll("button[aria-busy='true']").length;
}

function logout() {
  clearSession();
  unmount();
  return document.body.innerText;
}

function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  setTimezone: setTimezone,
  clickButton: clickButton,
  buttonDisabled: buttonDisabled,
  busyButtonCount: busyButtonCount,
  logout: logout,
  unmount: unmount,
  resolveSummary: resolveSummary,
  resolveSummaryUnauthorized: resolveSummaryUnauthorized,
  resolveHistory: resolveHistory,
  resolveHistoryUnauthorized: resolveHistoryUnauthorized,
  resolveWrite: resolveWrite,
  fillTrade: fillTrade,
  dialogOpen: dialogOpen,
  openTradeSheet: openTradeSheet,
  submitTradeClicks: submitTradeClicks,
  pendingHistoryKeys: pendingHistoryKeys,
  pendingSummaryOwners: pendingSummaryOwners,
  pendingWriteCount: pendingWriteCount,
  text: function () { return document.body.innerText; },
  sessionOwner: sessionOwner,
  requestSummary: requestSummary,
  tradePostBodies: tradePostBodies,
  consoleEntries: function () { return state.console.slice(); },
  mounts: function () { return state.mounts; },
};
`;

// ---------------------------------------------------------------------------
// Disposable harness: Vite + headless Chromium over CDP.
// ---------------------------------------------------------------------------

let viteServer;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const requestSummary = () => evaluate("window.__h.requestSummary()");
const pendingHistoryKeys = () => evaluate("window.__h.pendingHistoryKeys()");
const pendingSummaryOwners = () => evaluate("window.__h.pendingSummaryOwners()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForPendingSummary = (ownerID) =>
  waitFor(async () => (await pendingSummaryOwners()).includes(ownerID), `summary GET for ${ownerID}`);

const openTradeSheet = async () => {
  if (!(await evaluate("window.__h.dialogOpen()"))) {
    await evaluate("window.__h.openTradeSheet()");
    await waitFor(async () => evaluate("window.__h.dialogOpen()"), "the trade sheet to open");
  }
};

const waitForPendingHistory = (ownerID, assetID) =>
  waitFor(async () => (await pendingHistoryKeys()).includes(`${ownerID}:${assetID}`), `history GET for ${ownerID}/${assetID}`);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

test("PortfolioPanel trade history: real Chromium against the real component", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-portfolio-trade-history-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    viteServer = await createServer({
      root: appRoot,
      configFile: path.join(appRoot, "vite.config.ts"),
      plugins: [harnessPlugin],
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await viteServer.listen();
    const port = viteServer.httpServer.address().port;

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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the trade-history harness to load");

    await t.test("renders per-asset history from /trades: chronological buy/sell with quantity, VND price, fee and date", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's asset");

      await waitForPendingHistory("owner-a", "asset-a");
      assert.ok((await text()).includes("Đang tải lịch sử giao dịch..."), "the panel paints its real history loading state while the /trades GET is deferred");
      await evaluate("window.__h.resolveHistory('owner-a', 'asset-a')");
      await waitForText("2 giao dịch", "owner A's two history rows");

      const body = await text();
      assert.ok(body.includes("Mua 5"), "buy row shows side and quantity");
      assert.ok(body.includes("Đơn giá 17.110.000 đ · Phí 0 đ"), "buy row shows VND unit price and fee");
      assert.ok(body.includes("01/12/2026"), "buy row shows the occurred date");
      assert.ok(body.includes("Bán 2"), "sell row shows side and quantity");
      assert.ok(body.includes("Đơn giá 17.250.000 đ · Phí 22.000 đ"), "sell row shows VND unit price and fee");
      assert.ok(body.includes("05/12/2026"), "sell row shows the occurred date");
      assert.ok(body.indexOf("01/12/2026") < body.indexOf("05/12/2026"), `history is chronological even though the API returned newest-first; observed body=${JSON.stringify(body.slice(0, 400))}`);

      // The account timezone is configurable. 2026-12-01T00:00Z and
      // 2026-12-05T00:00Z cross a calendar date boundary in America/Los_Angeles,
      // so a hardcoded Asia/Ho_Chi_Minh formatter is visible here.
      await evaluate("window.__h.setTimezone('America/Los_Angeles')");
      await waitForText("30/11/2026", "the buy date rendered in the account timezone America/Los_Angeles");
      await waitForText("04/12/2026", "the sell date rendered in the account timezone America/Los_Angeles");
      const shifted = await text();
      assert.ok(!shifted.includes("01/12/2026") && !shifted.includes("05/12/2026"), "history dates follow the account timezone instead of a hardcoded one");
      await evaluate("window.__h.setTimezone('Asia/Ho_Chi_Minh')");
      await waitForText("01/12/2026", "the buy date rendered back in Asia/Ho_Chi_Minh");

      const requests = await requestSummary();
      const tradeReads = requests.filter((entry) => /^GET \/api\/v1\/portfolio\/assets\/asset-a\/trades /.test(entry));
      assert.deepEqual(tradeReads, ["GET /api/v1/portfolio/assets/asset-a/trades Bearer token-owner-a"], "the panel reads the owner-scoped /trades route with the stored session token");
      assert.ok(!requests.some((entry) => /wallet|budget|jar/i.test(entry)), "trade history never calls wallet, budget or jar routes");
      await assertCleanConsole("history rendering");
    });

    await t.test("creating a trade posts once, then the summary and per-asset history are reloaded and read back", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForPendingHistory("owner-a", "asset-a");
      await evaluate("window.__h.resolveHistory('owner-a', 'asset-a')");
      await waitForText("2 giao dịch", "owner A's initial history");

      await openTradeSheet();
      await evaluate(`window.__h.fillTrade(${JSON.stringify({ assetID: "asset-a", side: "buy", quantity: "1.5", unitPrice: "100000", fee: "2500", occurredAt: "2026-12-06" })})`);
      assert.equal(await evaluate("window.__h.submitTradeClicks()"), 1, "three rapid clicks before the POST resolves must submit exactly one trade");
      await waitFor(async () => (await evaluate("window.__h.pendingWriteCount()")) === 1, "the single deferred trade POST");
      assert.equal(await evaluate("window.__h.pendingWriteCount()"), 1, "only one trade submission is in flight");

      const posts = await evaluate("window.__h.tradePostBodies()");
      assert.equal(posts.length, 1, "exactly one POST /trades request was issued");
      // The account is Asia/Ho_Chi_Minh: local noon is 05:00 UTC regardless
      // of the browser/container timezone.
      const expectedOccurredAt = "2026-12-06T05:00:00.000Z";
      assert.deepEqual(posts[0], { side: "buy", quantity: "1.5", unit_price: 100000, fee: 2500, occurred_at: expectedOccurredAt }, "the POST body carries quantity, unit price VND, fee and occurred_at");

      await evaluate("window.__h.resolveWrite()");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForPendingHistory("owner-a", "asset-a");
      await evaluate("window.__h.resolveHistory('owner-a', 'asset-a')");
      await waitForText("Mua 1.5", "the created trade row after readback");
      await waitForText("51.482.500 đ", "the refreshed total cost basis after readback");

      const body = await text();
      assert.ok(body.includes("Đơn giá 100.000 đ · Phí 2.500 đ"), "the created row reads back its VND unit price and fee");
      assert.ok(body.includes("06/12/2026"), "the created row reads back its occurred date");
      assert.ok(body.includes("3 giao dịch"), "the per-asset history now has three trades");
      assert.ok(body.includes("4.5"), "the asset quantity reflects the refreshed summary");

      const requests = await requestSummary();
      const postsAfter = requests.filter((entry) => entry.startsWith("POST /api/v1/portfolio/assets/asset-a/trades"));
      assert.equal(postsAfter.length, 1, "the trade was never submitted twice");
      const summaryReads = requests.filter((entry) => entry.startsWith("GET /api/v1/portfolio/summary"));
      const historyReads = requests.filter((entry) => entry.startsWith("GET /api/v1/portfolio/assets/asset-a/trades"));
      assert.equal(summaryReads.length, 2, "creating a trade reloads the summary once");
      assert.equal(historyReads.length, 2, "creating a trade reloads the per-asset history once");
      assert.ok(!requests.some((entry) => /wallet|budget|jar/i.test(entry)), "creating a portfolio trade does not fake wallet effects");

      // Cross-owner write-lock safety: owner A's trade POST settles while
      // owner B's trade POST is still pending. The late A completion must not
      // release B's lock and let a concurrent write slip through.
      await openTradeSheet();
      await evaluate(`window.__h.fillTrade(${JSON.stringify({ assetID: "asset-a", side: "buy", quantity: "2", unitPrice: "120000", fee: "0", occurredAt: "2026-12-07" })})`);
      await evaluate("window.__h.clickButton('Lưu giao dịch')");
      await waitFor(async () => (await evaluate("window.__h.pendingWriteCount()")) === 1, "owner A's second deferred trade POST");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset after the switch");
      await waitForPendingHistory("owner-b", "asset-b");
      await evaluate("window.__h.resolveHistory('owner-b', 'asset-b')");
      await waitForText("Mua 2", "owner B's initial history");

      await openTradeSheet();
      await evaluate(`window.__h.fillTrade(${JSON.stringify({ assetID: "asset-b", side: "buy", quantity: "1", unitPrice: "25000", fee: "0", occurredAt: "2026-12-08" })})`);
      await evaluate("window.__h.clickButton('Lưu giao dịch')");
      await waitFor(async () => (await evaluate("window.__h.pendingWriteCount()")) === 2, "owner A and owner B trade POSTs both pending");

      // Owner A's late POST settles while owner B's POST is still in flight.
      await evaluate("window.__h.resolveWrite()");
      await sleep(300);
      assert.equal(await evaluate("window.__h.pendingWriteCount()"), 1, "owner B's write is still pending after owner A's late write settles");
      assert.ok((await evaluate("window.__h.busyButtonCount()")) >= 1, "owner B's write controls stay busy while its write is pending");
      assert.ok(!(await text()).includes("120.000"), "owner A's late write never repaints owner B's summary");

      // The shared lock must still block the other write surface on B; a
      // boolean lock released by A's late finally would issue this PATCH.
      await evaluate("window.__h.clickButton('Cập nhật')");
      const afterSettle = await requestSummary();
      assert.ok(!afterSettle.some((entry) => entry.startsWith("PATCH /api/v1/portfolio/assets/")), "a late owner-A write settlement must not release owner B's write lock");
      assert.equal(afterSettle.filter((entry) => entry.startsWith("POST /api/v1/portfolio/assets/")).length, 3, "owner A's late settlement does not resubmit either owner's trade");

      await evaluate("window.__h.resolveWrite()");
      await waitForPendingSummary("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForPendingHistory("owner-b", "asset-b");
      await evaluate("window.__h.resolveHistory('owner-b', 'asset-b')");
      await waitForText("Mua 1", "owner B's created trade after readback");

      const finalBody = await text();
      assert.ok(finalBody.includes("Đơn giá 25.000 đ · Phí 0 đ"), "owner B reads back its own created trade");
      assert.ok(finalBody.includes("08/12/2026"), "owner B reads back its created trade date");
      assert.ok(!finalBody.includes("120.000") && !finalBody.includes("07/12/2026"), "owner A's in-flight trade never reaches owner B");
      await assertCleanConsole("trade create readback");
    });
    await t.test("prop-only owner switch during a deferred history GET: the late owner-A history never paints under owner B", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForPendingHistory("owner-a", "asset-a");
      assert.ok((await text()).includes("VCBA"), "owner A's summary is painted while its history stays deferred");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "the prop-only switch reuses one PortfolioPanel instance");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is now owner B");
      assert.ok(!(await text()).includes("VCBA"), "owner A's asset is gone while owner B loads");

      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");
      await waitForPendingHistory("owner-b", "asset-b");
      await evaluate("window.__h.resolveHistory('owner-b', 'asset-b')");
      await waitForText("Mua 2", "owner B's history row");

      let body = await text();
      assert.ok(body.includes("Đơn giá 30.000 đ · Phí 0 đ"), "owner B sees its own trade price and fee");
      assert.ok(body.includes("03/12/2026"), "owner B sees its own occurred date");

      // The abandoned owner-A history response arrives last.
      await evaluate("window.__h.resolveHistory('owner-a', 'asset-a')");
      await sleep(300);
      body = await text();
      assert.ok(body.includes("HSAB"), "owner B's asset survives the late owner-A history response");
      assert.ok(body.includes("30.000 đ"), "owner B's trade row survives the late owner-A history response");
      assert.ok(!body.includes("Tài sản của chủ A"), "owner A's asset name never reaches owner B's DOM");
      assert.ok(!body.includes("17.110.000"), `late owner-A buy price must be discarded; observed body=${JSON.stringify(body.slice(0, 500))}`);
      assert.ok(!body.includes("17.250.000"), "late owner-A sell price must be discarded");
      assert.ok(!body.includes("01/12/2026") && !body.includes("05/12/2026"), "late owner-A trade dates must be discarded");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response cannot change the stored owner");
      await assertCleanConsole("owner switch with deferred history");
    });

    await t.test("401 on owner B's history load (real refresh lineage fails) drops owner A's history", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForPendingHistory("owner-a", "asset-a");
      await evaluate("window.__h.resolveHistory('owner-a', 'asset-a')");
      await waitForText("2 giao dịch", "owner A's painted history before the switch");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");
      await waitForPendingHistory("owner-b", "asset-b");
      await evaluate("window.__h.resolveHistoryUnauthorized('owner-b', 'asset-b')");
      await waitForText("Phiên đăng nhập của chủ B đã hết hạn (fixture)", "the real UNAUTHORIZED history error banner");

      const requests = await requestSummary();
      assert.equal(requests.filter((entry) => entry.startsWith("POST /api/v1/auth/refresh")).length, 1, "the 401 really exercised the session-bound refresh lineage once");

      const body = await text();
      assert.ok(body.includes("HSAB"), "owner B's summary remains after its history 401");
      assert.ok(!body.includes("VCBA"), "owner A's asset must not survive the 401 owner switch");
      assert.ok(!body.includes("17.110.000") && !body.includes("17.250.000"), `owner A's trade rows must not be shown around the 401; observed body=${JSON.stringify(body.slice(0, 500))}`);
      assert.ok(!body.includes("2 giao dịch"), "owner A's history count must not survive the switch");
      await assertCleanConsole("401 history owner switch");
    });
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise(resolve => chrome.once("exit", resolve));
    }
    await viteServer?.close();
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
});
