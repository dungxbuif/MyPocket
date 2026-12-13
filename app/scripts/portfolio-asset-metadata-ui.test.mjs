// Web portfolio asset metadata (rename/delete) acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects and production Tailwind stylesheet included) in a
// disposable headless Chromium profile at a 375px mobile viewport; the only
// seam is `window.fetch`, mocked at the browser boundary with an owner-scoped,
// mutable fixture API.
//
// Proven scenarios:
//   1. Zero-trade assets expose delete, traded assets never do. Delete requires
//      explicit confirmation, sends one owner-authenticated DELETE and keeps the
//      card painted until the server answers 204; success reloads summary.
//   2. Rename is prefilled, validates empty fields, sends one trimmed PATCH,
//      never optimistically repaints the old symbol, reloads summary/history on
//      success and keeps the immutable trade row.
//   3. A 409 duplicate-symbol PATCH keeps the editor draft and error, leaves the
//      card unchanged and does not reload as if it succeeded.
//   4. A 409 delete refusal keeps the card and history, shows a useful message
//      and reconciles the owner-scoped history so the delete action disappears.
//   5. A prop-only owner switch invalidates a pending rename: the editor closes
//      and the late owner-A 200 never paints A's asset or reloads A's summary.
//   6. A prop-only owner switch invalidates a pending delete: the confirmation
//      closes and a late owner-A 204 never removes or reloads owner B's data.
//   7. UTF-8 metadata uses backend byte limits, not JS string length; an exact
//      32-byte symbol and an exact 160-byte UNBROKEN Vietnamese name save and
//      render at 375px without horizontal overflow while the quantity stays
//      visible.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>portfolio asset metadata</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-asset-metadata'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-asset-metadata-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-asset-metadata") return "\0virtual:portfolio-asset-metadata";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-asset-metadata") return HARNESS_SOURCE;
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
import "/src/styles.css";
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

const INITIAL = {
  "owner-a": {
    assets: [
      { id: "asset-unused", owner_id: "owner-a", symbol: "UNUSA", name: "Tài sản chưa giao dịch", version: 1 },
      { id: "asset-traded", owner_id: "owner-a", symbol: "VCBA", name: "Chứng chỉ quỹ A", version: 3 },
    ],
    positions: [
      { asset_id: "asset-traded", symbol: "VCBA", name: "Chứng chỉ quỹ A", quantity: "5", cost_basis: 85550000, average_cost: 17110000, realized_pnl: 0, market_value: 85550000, unrealized_pnl: 0 },
    ],
    trades: {
      "asset-unused": [],
      "asset-traded": [
        { id: "trade-a1", owner_id: "owner-a", asset_id: "asset-traded", side: "buy", quantity: "5", unit_price: 17110000, fee: 0, occurred_at: "2026-11-20T00:00:00Z", note: "Lịch sử giao dịch của chủ A" },
      ],
    },
  },
  "owner-b": {
    assets: [
      { id: "asset-b", owner_id: "owner-b", symbol: "HSAB", name: "Tài sản của chủ B", version: 2 },
    ],
    positions: [
      { asset_id: "asset-b", symbol: "HSAB", name: "Tài sản của chủ B", quantity: "2", cost_basis: 60000, average_cost: 30000, realized_pnl: 0, market_value: 60000, unrealized_pnl: 0 },
    ],
    trades: {
      "asset-b": [
        { id: "trade-b1", owner_id: "owner-b", asset_id: "asset-b", side: "buy", quantity: "2", unit_price: 30000, fee: 0, occurred_at: "2026-12-03T00:00:00Z" },
      ],
    },
  },
};

let server = JSON.parse(JSON.stringify(INITIAL));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  pendingSummaries: [],
  pendingPatches: [],
  pendingDeletes: [],
  console: [],
  mounts: 0,
  nextTradeID: 0,
};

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
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (pathName === "/api/v1/portfolio/summary" && method === "GET") {
    return new Promise(function (resolve) { state.pendingSummaries.push({ owner: owner, resolve: resolve, resolved: false }); });
  }
  const assetMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)$/);
  if (assetMatch && method === "PATCH") {
    return new Promise(function (resolve) {
      state.pendingPatches.push({ owner: owner, assetID: decodeURIComponent(assetMatch[1]), body: JSON.parse(init.body || "{}"), resolve: resolve, resolved: false });
    });
  }
  if (assetMatch && method === "DELETE") {
    return new Promise(function (resolve) {
      state.pendingDeletes.push({ owner: owner, assetID: decodeURIComponent(assetMatch[1]), resolve: resolve, resolved: false });
    });
  }
  const tradeMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trades$/);
  if (tradeMatch && method === "GET") {
    const assetID = decodeURIComponent(tradeMatch[1]);
    const ownerData = server[owner];
    if (!ownerData.assets.some(function (asset) { return asset.id === assetID; })) return json({ error: "not found" }, 404);
    return json({ data: (ownerData.trades[assetID] || []).slice() });
  }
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

function pendingSummaryOwners() {
  return state.pendingSummaries.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner; });
}

function resolvePatch(ownerID, status, body) {
  const item = takePending(state.pendingPatches, function (entry) { return entry.owner === ownerID; });
  if (status === 200) {
    const asset = server[ownerID].assets.find(function (entry) { return entry.id === item.assetID; });
    asset.symbol = item.body.symbol == null ? asset.symbol : item.body.symbol;
    asset.name = item.body.name == null ? asset.name : item.body.name;
    asset.version += 1;
    item.resolve(json({ data: asset }));
  } else {
    item.resolve(json(body, status));
  }
  return true;
}

function resolveDelete(ownerID, status, body) {
  const item = takePending(state.pendingDeletes, function (entry) { return entry.owner === ownerID; });
  if (status === 204) {
    const owner = server[ownerID];
    owner.assets = owner.assets.filter(function (asset) { return asset.id !== item.assetID; });
    owner.positions = owner.positions.filter(function (position) { return position.asset_id !== item.assetID; });
    delete owner.trades[item.assetID];
    item.resolve(new Response(null, { status: 204 }));
  } else {
    item.resolve(json(body, status));
  }
  return true;
}

function makeServerTraded(ownerID, assetID) {
  const owner = server[ownerID];
  state.nextTradeID += 1;
  const asset = owner.assets.find(function (entry) { return entry.id === assetID; });
  const trade = { id: "trade-late-" + state.nextTradeID, owner_id: ownerID, asset_id: assetID, side: "buy", quantity: "1", unit_price: 25000, fee: 0, occurred_at: "2026-12-06T00:00:00Z" };
  owner.trades[assetID] = [trade];
  owner.positions.push({ asset_id: assetID, symbol: asset.symbol, quantity: "1", cost_basis: 25000, average_cost: 25000, realized_pnl: 0, market_value: 25000, unrealized_pnl: 0 });
  return true;
}

function byLabel(label) {
  const button = document.querySelector("button[aria-label='" + label + "']");
  if (!button) throw new Error("missing button " + label);
  return button;
}

function buttonByText(label) {
  const button = Array.from(document.querySelectorAll("button")).find(function (entry) { return entry.textContent.trim() === label; });
  if (!button) throw new Error("missing button " + label);
  return button;
}

function clickLabel(label) {
  byLabel(label).click();
  return true;
}

function clickText(label) {
  buttonByText(label).click();
  return true;
}

function clickLabelThrice(label) {
  const button = byLabel(label);
  button.click();
  button.click();
  button.click();
  return true;
}

function clickTextThrice(label) {
  const button = buttonByText(label);
  button.click();
  button.click();
  button.click();
  return true;
}

function buttonDisabled(label) {
  return buttonByText(label).disabled;
}

function inputValue(label) {
  const input = document.querySelector("input[aria-label='" + label + "']");
  if (!input) throw new Error("missing input " + label);
  return input.value;
}

function setInput(label, value) {
  const input = document.querySelector("input[aria-label='" + label + "']");
  if (!input) throw new Error("missing input " + label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return input.value;
}

function dialogText() {
  const dialog = document.querySelector("[role='dialog']");
  return dialog ? dialog.innerText : "";
}

function dialogOpen() {
  return document.querySelector("[role='dialog']") !== null;
}

function buttonState(label) {
  const button = byLabel(label);
  return { text: button.textContent.trim(), disabled: button.disabled, busy: button.getAttribute("aria-busy") };
}

function requestSummary() {
  return state.requests.map(function (entry) { return entry.method + " " + entry.path + " " + entry.auth; });
}

function writes() {
  return state.requests.filter(function (entry) {
    return (entry.method === "PATCH" || entry.method === "DELETE") && /^\/api\/v1\/portfolio\/assets\/[^/]+$/.test(entry.path);
  }).map(function (entry) { return { method: entry.method, path: entry.path, auth: entry.auth, body: entry.body }; });
}

function layout() {
  const labels = ["Sửa tên và mã UNUSA", "Xóa tài sản UNUSA", "Sửa tên và mã VCBA"];
  const rects = labels.map(function (label) {
    const button = document.querySelector("button[aria-label='" + label + "']");
    if (!button) return { label: label, missing: true };
    const rect = button.getBoundingClientRect();
    return { label: label, left: rect.left, right: rect.right };
  });
  return {
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    rects: rects,
  };
}

// Locates the painted asset card whose name is nameFragment (the exact-limit
// unbroken name) and measures the header quantity beside it. The outer panel is
// also a <section>, so the deepest matching section is the card itself; the
// first .money node inside that card is the header quantity, before metrics.
function cardHeader(nameFragment) {
  const matches = Array.from(document.querySelectorAll("section")).filter(function (section) {
    return section.innerText.includes(nameFragment) && section.querySelector("button[aria-label^='Sửa tên và mã']");
  });
  const card = matches[matches.length - 1];
  if (!card) return { found: false };
  const quantity = card.querySelector(".money");
  if (!quantity) return { found: true, quantityText: null };
  const rect = quantity.getBoundingClientRect();
  return {
    found: true,
    quantityText: quantity.textContent.trim(),
    quantityLeft: rect.left,
    quantityRight: rect.right,
    quantityWidth: rect.width,
    innerWidth: window.innerWidth,
  };
}

function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

function settlePending(list, makeResponse) {
  for (const item of list.splice(0)) {
    if (!item.resolved) {
      item.resolved = true;
      item.resolve(makeResponse(item));
    }
  }
}

async function reset() {
  unmount();
  settlePending(state.pendingSummaries, function () { return json({ data: EMPTY_SUMMARY }); });
  settlePending(state.pendingPatches, function () { return json({ error: "reset" }, 409); });
  settlePending(state.pendingDeletes, function () { return json({ error: "reset" }, 409); });
  clearSession();
  server = JSON.parse(JSON.stringify(INITIAL));
  state.requests = [];
  state.pendingSummaries = [];
  state.pendingPatches = [];
  state.pendingDeletes = [];
  state.mounts = 0;
  state.nextTradeID = 0;
  state.console.length = 0;
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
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

function mount(ownerID) {
  unmount();
  current = { ownerID: ownerID, refreshKey: 0, timezone: "Asia/Ho_Chi_Minh" };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return state.mounts;
}

function switchOwner(ownerID) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  renderCurrent();
  return state.mounts;
}

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  unmount: unmount,
  resolveSummary: resolveSummary,
  resolvePatch: resolvePatch,
  resolveDelete: resolveDelete,
  makeServerTraded: makeServerTraded,
  pendingSummaryOwners: pendingSummaryOwners,
  clickLabel: clickLabel,
  clickText: clickText,
  clickLabelThrice: clickLabelThrice,
  clickTextThrice: clickTextThrice,
  buttonDisabled: buttonDisabled,
  buttonState: buttonState,
  inputValue: inputValue,
  setInput: setInput,
  dialogText: dialogText,
  dialogOpen: dialogOpen,
  text: function () { return document.body.innerText; },
  requestSummary: requestSummary,
  writes: writes,
  layout: layout,
  cardHeader: cardHeader,
  sessionOwner: sessionOwner,
  consoleEntries: function () { return state.console.slice(); },
  mounts: function () { return state.mounts; },
};
`;

// ---------------------------------------------------------------------------
// Disposable harness: Vite + headless Chromium over CDP at 375px.
// ---------------------------------------------------------------------------

let viteServer;
let chrome;
let socket;
let evaluate;
let call;

const text = () => evaluate("window.__h.text()");
const dialogText = () => evaluate("window.__h.dialogText()");
const dialogOpen = () => evaluate("window.__h.dialogOpen()");
const writes = () => evaluate("window.__h.writes()");
const requestSummary = () => evaluate("window.__h.requestSummary()");
const pendingSummaryOwners = () => evaluate("window.__h.pendingSummaryOwners()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForDialogText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await dialogText()).includes(needle), label, timeout);

const waitForPendingSummary = (ownerID) =>
  waitFor(async () => (await pendingSummaryOwners()).includes(ownerID), `summary GET for ${ownerID}`);

const hasButton = (label) => evaluate(`document.querySelector("button[aria-label='${label}']") !== null`);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

const assertNoHorizontalOverflow = async (label) => {
  const metrics = await evaluate("window.__h.layout()");
  assert.equal(metrics.innerWidth, 375, `${label} runs at the 375px mobile viewport: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.scrollWidth <= metrics.innerWidth, `${label} must not overflow horizontally: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `${label} body must not overflow: ${JSON.stringify(metrics)}`);
  for (const rect of metrics.rects) {
    if (rect.missing) continue;
    assert.ok(rect.left >= 0 && rect.right <= metrics.innerWidth + 0.5, `${label} action ${rect.label} must stay inside 375px: ${JSON.stringify(rect)}`);
  }
};

test("PortfolioPanel asset metadata parity: real Chromium at 375px", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-portfolio-asset-metadata-"));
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
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    // Mobile portrait width for every scenario unless a case states otherwise.
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the asset-metadata harness to load");

    await t.test("delete: zero-trade asset only, explicit confirmation, no optimistic removal, reload on 204", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's traded asset");
      await waitForText("UNUSA", "owner A's unused asset");

      await waitFor(async () => hasButton("Xóa tài sản UNUSA"), "delete affordance for the zero-trade asset");
      assert.equal(await hasButton("Xóa tài sản VCBA"), false, "a traded asset must not expose delete");
      assert.equal(await hasButton("Sửa tên và mã UNUSA"), true, "rename stays available for an unused asset");
      assert.equal(await hasButton("Sửa tên và mã VCBA"), true, "rename stays available for a traded asset");
      await assertNoHorizontalOverflow("zero-trade card");

      await evaluate("window.__h.clickLabel('Xóa tài sản UNUSA')");
      await waitForDialogText("UNUSA", "explicit delete confirmation naming the asset");
      assert.match(await dialogText(), /Không thể hoàn tác/, "the confirmation states that deletion is irreversible");

      await evaluate("window.__h.clickLabel('Xác nhận xóa tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "DELETE"), "the DELETE request");
      const deletes = (await writes()).filter(entry => entry.method === "DELETE");
      assert.equal(deletes.length, 1, "one confirmation sends exactly one DELETE");
      assert.equal(deletes[0].auth, "Bearer token-owner-a", "DELETE carries the owner bearer");
      assert.equal(deletes[0].path, "/api/v1/portfolio/assets/asset-unused");
      assert.equal(deletes[0].body, "");

      const busy = await evaluate("window.__h.buttonState('Xác nhận xóa tài sản')");
      assert.equal(busy.busy, "true", "the confirmation shows its busy state");
      assert.equal(busy.disabled, true, "the confirmation cannot be submitted twice");
      assert.ok((await text()).includes("UNUSA"), "the card must stay painted until the server confirms 204");
      assert.ok((await text()).includes("VCBA"), "the other card is unaffected");

      await evaluate("window.__h.resolveDelete('owner-a', 204)");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => !(await text()).includes("UNUSA"), "the deleted asset disappears only after the reloaded summary");
      const body = await text();
      assert.ok(body.includes("VCBA"), "remaining assets survive the delete reload");
      assert.ok(!body.includes("Tài sản chưa giao dịch"), "the deleted asset name is gone");

      const requests = await requestSummary();
      assert.ok(requests.every(entry => !/wallet|budget|jar/i.test(entry)), "portfolio metadata never touches wallet/budget/jar routes");
      await assertCleanConsole("delete success");
    });

    await t.test("rename: prefilled editor, local validation, one trimmed PATCH, no optimistic rename, reload keeps history", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's traded asset");

      await evaluate("window.__h.clickLabel('Sửa tên và mã VCBA')");
      await waitFor(async () => dialogOpen(), "the rename editor");
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản')"), "VCBA", "symbol is prefilled from the asset");
      assert.equal(await evaluate("window.__h.inputValue('Tên tài sản')"), "Chứng chỉ quỹ A", "name is prefilled from the asset");

      await evaluate("window.__h.setInput('Tên tài sản', '')");
      await waitForDialogText("Nhập mã và tên tài sản.", "local validation for an empty name");
      assert.equal(await evaluate("window.__h.buttonDisabled('Lưu tài sản')"), true, "an invalid draft cannot be submitted");

      await evaluate("window.__h.setInput('Mã tài sản', '  VCBB  ')");
      await evaluate("window.__h.setInput('Tên tài sản', '  Quỹ đổi tên  ')");
      assert.equal(await evaluate("window.__h.buttonDisabled('Lưu tài sản')"), false, "a valid draft enables save");

      await evaluate("window.__h.clickTextThrice('Lưu tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "PATCH"), "the PATCH request");
      const patches = (await writes()).filter(entry => entry.method === "PATCH");
      assert.equal(patches.length, 1, "three synchronous clicks send exactly one PATCH");
      assert.equal(patches[0].path, "/api/v1/portfolio/assets/asset-traded");
      assert.equal(patches[0].auth, "Bearer token-owner-a");
      assert.deepEqual(JSON.parse(patches[0].body), { symbol: "VCBB", name: "Quỹ đổi tên" }, "the draft is trimmed before PATCH");
      assert.ok((await text()).includes("VCBA"), "the old symbol stays painted while the PATCH is pending");
      assert.ok(!(await text()).includes("VCBB"), "no optimistic rename before server confirmation");
      const saving = await evaluate("Array.from(document.querySelectorAll('button')).some(function (button) { return button.textContent.trim() === 'Đang lưu...' && button.getAttribute('aria-busy') === 'true'; })");
      assert.equal(saving, true, "the editor shows the shared busy state");

      await evaluate("window.__h.resolvePatch('owner-a', 200)");
      await waitForPendingSummary("owner-a");
      assert.equal(await dialogOpen(), false, "the editor closes only after the server accepts the PATCH");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBB", "the server-confirmed symbol");

      const body = await text();
      assert.ok(body.includes("Quỹ đổi tên"), "the server-confirmed name is painted");
      assert.ok(!body.includes("VCBA"), "the old symbol is replaced after reload");
      assert.ok(body.includes("Mua 5"), "the immutable trade history survives the rename");
      const requests = await requestSummary();
      assert.ok(requests.includes("GET /api/v1/portfolio/assets/asset-traded/trades Bearer token-owner-a"), "history reloads with the owner token after rename");
      assert.ok(requests.every(entry => !/wallet|budget|jar/i.test(entry)), "rename never touches wallet/budget/jar routes");
      await assertNoHorizontalOverflow("renamed card");
      await assertCleanConsole("rename success");
    });

    await t.test("utf8: Vietnamese input is limited by the backend's UTF-8 byte counts, not JS string length", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's traded asset");

      await evaluate("window.__h.clickLabel('Sửa tên và mã VCBA')");
      await waitFor(async () => dialogOpen(), "the rename editor");

      // 11 x "ệ" is 11 JavaScript characters but 33 UTF-8 bytes. The Go
      // repository's `len(symbol) > 32` rejects it, so this must never PATCH.
      const byteOverflowSymbol = "ệ".repeat(11);
      assert.equal([...byteOverflowSymbol].length, 11, "the fixture is under the character limit");
      assert.equal(Buffer.byteLength(byteOverflowSymbol, "utf8"), 33, "the fixture is over the backend byte limit");
      await evaluate(`window.__h.setInput('Mã tài sản', ${JSON.stringify(byteOverflowSymbol)})`);
      await waitForDialogText("Mã tài sản tối đa 32 byte", "byte-aware symbol limit");
      assert.equal(await evaluate("window.__h.buttonDisabled('Lưu tài sản')"), true, "an 11-character, 33-byte symbol cannot be saved");
      await evaluate("window.__h.clickTextThrice('Lưu tài sản')");
      await sleep(200);
      assert.equal((await writes()).length, 0, "an over-limit multibyte symbol never turns into a PATCH");

      // 54 x "ệ" is 54 JavaScript characters but 162 UTF-8 bytes, over 160.
      await evaluate("window.__h.setInput('Mã tài sản', 'VCBB')");
      const byteOverflowName = "ệ".repeat(54);
      assert.equal([...byteOverflowName].length, 54, "the fixture is under the character limit");
      assert.equal(Buffer.byteLength(byteOverflowName, "utf8"), 162, "the fixture is over the backend byte limit");
      await evaluate(`window.__h.setInput('Tên tài sản', ${JSON.stringify(byteOverflowName)})`);
      await waitForDialogText("Tên tài sản tối đa 160 byte", "byte-aware name limit");
      assert.equal(await evaluate("window.__h.buttonDisabled('Lưu tài sản')"), true, "a 54-character, 162-byte name cannot be saved");
      await evaluate("window.__h.clickTextThrice('Lưu tài sản')");
      await sleep(200);
      assert.equal((await writes()).length, 0, "an over-limit multibyte name never turns into a PATCH");

      // Exact backend boundaries: 30 + 2 = 32 bytes and 156 + 4 = 160 bytes.
      // The name is deliberately ONE unbroken Vietnamese token (no spaces) at
      // the exact 160-byte limit, so the 375px card cannot wrap on spaces and
      // must break the word itself. Both values are padded so trimming is
      // proven before byte counting.
      const boundarySymbol = "ệ".repeat(10) + "aa";
      const boundaryName = "Tàisảnchứngchỉquỹ".repeat(6) + "àà";
      assert.equal(Buffer.byteLength(boundarySymbol, "utf8"), 32);
      assert.equal(Buffer.byteLength(boundaryName, "utf8"), 160);
      assert.equal(/\s/.test(boundaryName), false, "the exact-limit name is unbroken (no spaces to wrap on)");
      await evaluate(`window.__h.setInput('Mã tài sản', ${JSON.stringify(`  ${boundarySymbol}  `)})`);
      await evaluate(`window.__h.setInput('Tên tài sản', ${JSON.stringify(`  ${boundaryName}  `)})`);
      await sleep(100);
      assert.equal(await evaluate("window.__h.buttonDisabled('Lưu tài sản')"), false, "exactly 32-byte symbol and 160-byte name enable save");
      assert.ok(!(await dialogText()).includes("byte"), "the byte-limit messages clear once the trimmed draft fits");

      await evaluate("window.__h.clickTextThrice('Lưu tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "PATCH"), "the exact-boundary Vietnamese PATCH");
      const patches = (await writes()).filter(entry => entry.method === "PATCH");
      assert.equal(patches.length, 1, "valid multibyte input sends exactly one PATCH");
      assert.deepEqual(JSON.parse(patches[0].body), { symbol: boundarySymbol, name: boundaryName }, "trim preserves the multibyte value byte-for-byte");

      await evaluate("window.__h.resolvePatch('owner-a', 200)");
      await waitForPendingSummary("owner-a");
      assert.equal(await dialogOpen(), false, "the editor closes only after the server accepts the named UTF-8 bytes");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText(boundaryName, "the server-confirmed Vietnamese name");
      await assertNoHorizontalOverflow("utf8 metadata card");
      const header = await evaluate(`window.__h.cardHeader(${JSON.stringify(boundaryName)})`);
      assert.equal(header.found, true, "the exact-limit card is painted");
      assert.equal(header.quantityText, "5", "the held quantity stays painted beside the long name");
      assert.ok(header.quantityWidth > 0 && header.quantityLeft >= 0 && header.quantityRight <= header.innerWidth + 0.5, `the header quantity must stay visible inside 375px: ${JSON.stringify(header)}`);
      await assertCleanConsole("utf8 metadata save");
    });

    await t.test("409 duplicate symbol: draft and error stay, card is unchanged, no success reload", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's traded asset");

      await evaluate("window.__h.clickLabel('Sửa tên và mã VCBA')");
      await waitFor(async () => dialogOpen(), "the rename editor");
      await evaluate("window.__h.setInput('Mã tài sản', 'DUP')");
      await evaluate("window.__h.clickText('Lưu tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "PATCH"), "the conflicting PATCH");
      await evaluate("window.__h.resolvePatch('owner-a', 409, { code: 'PORTFOLIO_ASSET_CONFLICT', title: 'Conflict', detail: 'Mã tài sản đã tồn tại trong danh mục.' })");
      await waitForDialogText("409", "duplicate-symbol conflict feedback");
      const dialog = await dialogText();
      assert.match(dialog, /Mã tài sản đã tồn tại/);
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản')"), "DUP", "the rejected draft is retained for correction");
      assert.ok((await text()).includes("VCBA"), "the card keeps the old symbol after the conflict");
      assert.ok(!(await text()).includes("DUP ·"), "the rejected symbol is not painted on the card");

      await sleep(300);
      assert.equal((await pendingSummaryOwners()).includes("owner-a"), false, "a 409 must not trigger a success-style summary reload");
      await evaluate("window.__h.clickText('Hủy')");
      await waitFor(async () => !(await dialogOpen()), "the editor closes on cancel");
      assert.ok((await text()).includes("VCBA"), "cancel leaves the asset unchanged");
      await assertCleanConsole("rename conflict");
    });

    await t.test("409 delete refusal: card and history are preserved, 409 is surfaced, delete affordance reconciles away", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("UNUSA", "owner A's unused asset");
      await waitFor(async () => hasButton("Xóa tài sản UNUSA"), "delete affordance for the zero-trade asset");

      await evaluate("window.__h.clickLabel('Xóa tài sản UNUSA')");
      await waitForDialogText("UNUSA", "delete confirmation");
      await evaluate("window.__h.clickLabel('Xác nhận xóa tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "DELETE"), "the DELETE request");

      // The server learned about a trade after this client's history read.
      await evaluate("window.__h.makeServerTraded('owner-a', 'asset-unused')");
      await evaluate("window.__h.resolveDelete('owner-a', 409, { code: 'portfolio_asset_has_trades', title: 'Conflict', detail: 'Không thể xóa tài sản đã có giao dịch; hãy dùng giao dịch bù trừ.' })");
      await waitForDialogText("409", "the delete conflict message");
      const dialog = await dialogText();
      assert.match(dialog, /Lịch sử được giữ nguyên/);
      assert.ok((await text()).includes("UNUSA"), "a refused delete must not remove the card");

      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => !(await hasButton("Xóa tài sản UNUSA")), "the delete affordance disappears after history reconciles");
      await waitForText("Mua 1", "the server-confirmed trade history");
      await evaluate("window.__h.clickText('Hủy')");
      await waitFor(async () => !(await dialogOpen()), "the confirmation closes");
      assert.ok((await text()).includes("UNUSA"), "the asset remains after the user closes the conflict");
      await assertCleanConsole("delete conflict");
    });

    await t.test("owner switch invalidates a pending rename and never paints the old owner", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("VCBA", "owner A's traded asset");

      await evaluate("window.__h.clickLabel('Sửa tên và mã VCBA')");
      await waitFor(async () => dialogOpen(), "owner A's rename editor");
      await evaluate("window.__h.setInput('Mã tài sản', 'LATE')");
      await evaluate("window.__h.clickText('Lưu tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "PATCH"), "owner A's pending PATCH");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");
      assert.equal(await dialogOpen(), false, "the rename editor closes on owner switch");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "the prop-only switch reuses the panel instance");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");

      await evaluate("window.__h.resolvePatch('owner-a', 200)");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("HSAB"), "owner B's asset remains painted");
      assert.ok(!body.includes("LATE"), "the late owner-A rename never paints under B");
      assert.ok(!body.includes("VCBA"), "owner A's traded asset never paints under B");
      assert.equal((await pendingSummaryOwners()).includes("owner-a"), false, "the late owner-A response does not reload owner A");
      const ownerASummaries = (await requestSummary()).filter(entry => entry === "GET /api/v1/portfolio/summary Bearer token-owner-a");
      assert.equal(ownerASummaries.length, 1, "owner A's summary was read exactly once, before the switch");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response cannot change the stored owner");
      await assertNoHorizontalOverflow("owner B after late rename");
      await assertCleanConsole("owner switch during rename");
    });

    await t.test("owner switch invalidates a pending delete and never removes or reloads the new owner", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("UNUSA", "owner A's unused asset");
      await waitFor(async () => hasButton("Xóa tài sản UNUSA"), "owner A's delete affordance");

      await evaluate("window.__h.clickLabel('Xóa tài sản UNUSA')");
      await waitForDialogText("UNUSA", "owner A's delete confirmation");
      await evaluate("window.__h.clickLabel('Xác nhận xóa tài sản')");
      await waitFor(async () => (await writes()).some(entry => entry.method === "DELETE"), "owner A's pending DELETE");
      assert.ok((await text()).includes("UNUSA"), "the card is still painted while DELETE is pending");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      assert.equal(await dialogOpen(), false, "the delete confirmation closes on owner switch");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");

      await evaluate("window.__h.resolveDelete('owner-a', 204)");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("HSAB"), "owner B's asset survives the late owner-A delete");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");
      assert.equal((await pendingSummaryOwners()).includes("owner-a"), false, "the late owner-A delete does not reload owner A");
      const ownerASummaries = (await requestSummary()).filter(entry => entry === "GET /api/v1/portfolio/summary Bearer token-owner-a");
      assert.equal(ownerASummaries.length, 1, "owner A's summary was read exactly once, before the switch");
      await assertCleanConsole("owner switch during delete");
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
