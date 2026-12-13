// Web portfolio "Đơn vị và nguồn giá" (unit + price source) acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects and production Tailwind stylesheet included) in a
// disposable headless Chromium profile at a 375px mobile viewport; the only
// seam is `window.fetch`, mocked at the browser boundary with an owner-scoped,
// mutable fixture API.
//
// Proven scenarios:
//   1. The backend catalog supplies the unit choices and only exact compatible
//      products; the editor is prefilled from the asset. One save issues a
//      version-fenced unit PATCH and then feeds the version RETURNED by that
//      response into the price-source PATCH (never the stale card version).
//      Manual price editing is reachable only in manual mode, and the whole
//      sheet fits 375px.
//   2. A 409 on the second write keeps the editor open, states that the first
//      write MAY have succeeded and that the two writes are not atomic, reloads
//      the real server state, refills the draft, and a retry uses the reloaded
//      version. It never claims the old data was kept.
//   3. A rejected first write sends no price-source request and still reloads
//      the authoritative state.
//   4. A prop-only owner switch invalidates an in-flight chain: the late
//      owner-A unit success never sends A's price-source write and never paints
//      A's data under owner B.
//   5. The manual price PATCH stays available for a manual asset and the
//      automatic card exposes no manual price control.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>portfolio unit source</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-unit-source'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-unit-source-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-unit-source") return "\0virtual:portfolio-unit-source";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-unit-source") return HARNESS_SOURCE;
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
      { id: "asset-manual", owner_id: "owner-a", symbol: "SJC", name: "Vàng nhẫn", unit_label: "lượng", unit_confirmed: true, price_mode: "manual", market_product_id: null, latest_price_source: null, latest_price: 15000000, version: 4 },
      { id: "asset-auto", owner_id: "owner-a", symbol: "AUTO", name: "Vàng tự động", unit_label: "chỉ", unit_confirmed: true, price_mode: "automatic", market_product_id: "prod-chi", latest_price_source: "btmc:SJC-CHI", latest_price: 15200000, version: 7 },
    ],
    positions: [
      { asset_id: "asset-manual", symbol: "SJC", name: "Vàng nhẫn", unit_label: "lượng", price_mode: "manual", quantity: "2", cost_basis: 26000000, average_cost: 13000000, realized_pnl: 0, market_value: 30000000, unrealized_pnl: 4000000 },
      { asset_id: "asset-auto", symbol: "AUTO", name: "Vàng tự động", unit_label: "chỉ", price_mode: "automatic", quantity: "1", cost_basis: 15000000, average_cost: 15000000, realized_pnl: 0, market_value: 15200000, unrealized_pnl: 200000 },
    ],
    trades: { "asset-manual": [], "asset-auto": [] },
  },
  "owner-b": {
    assets: [
      { id: "asset-b", owner_id: "owner-b", symbol: "HSAB", name: "Tài sản của chủ B", unit_label: "chỉ", unit_confirmed: true, price_mode: "manual", version: 2 },
    ],
    positions: [
      { asset_id: "asset-b", symbol: "HSAB", name: "Tài sản của chủ B", quantity: "2", cost_basis: 60000, average_cost: 30000, realized_pnl: 0, market_value: 60000, unrealized_pnl: 0 },
    ],
    trades: { "asset-b": [] },
  },
};

// Only configured, enabled, exact products are exposed by the catalog. The
// disabled and non-gold/non-VND entries prove the editor never widens that set.
const CATALOG = {
  asset_types: [{
    code: "gold",
    name: "Vàng",
    units: [
      { code: "chỉ", label: "Chỉ", automatic_pricing: true },
      { code: "lượng", label: "Lượng", automatic_pricing: true },
      { code: "phân", label: "Phân", automatic_pricing: false },
    ],
  }],
  products: [
    { id: "prod-chi", provider_key: "btmc", external_product_id: "SJC-CHI", name: "SJC 9999", kind: "gold", unit: "chỉ", currency: "VND", valuation_side: "buyback", enabled: true },
    { id: "prod-luong", provider_key: "doji", external_product_id: "DOJI-LUONG", name: "DOJI 9999", kind: "gold", unit: "lượng", currency: "VND", valuation_side: "buyback", enabled: true },
    { id: "prod-disabled", provider_key: "btmc", external_product_id: "OFF", name: "Sản phẩm tắt", kind: "gold", unit: "chỉ", currency: "VND", valuation_side: "buyback", enabled: false },
    { id: "prod-usd", provider_key: "btmc", external_product_id: "USD", name: "Sản phẩm USD", kind: "gold", unit: "lượng", currency: "USD", valuation_side: "buyback", enabled: true },
  ],
};
const PRODUCT_SOURCE = { "prod-chi": "btmc:SJC-CHI", "prod-luong": "doji:DOJI-LUONG" };

let server = JSON.parse(JSON.stringify(INITIAL));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  pendingSummaries: [],
  pendingUnits: [],
  pendingSources: [],
  pendingPrices: [],
  console: [],
  mounts: 0,
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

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
  if (pathName === "/api/v1/portfolio/catalog-config" && method === "GET") {
    return json({ data: CATALOG });
  }
  const tradeMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trades$/);
  if (tradeMatch && method === "GET") {
    return json({ data: [] });
  }
  const unitMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/unit$/);
  if (unitMatch && method === "PATCH") {
    return new Promise(function (resolve) {
      state.pendingUnits.push({ owner: owner, assetID: decodeURIComponent(unitMatch[1]), body: JSON.parse(init.body || "{}"), resolve: resolve, resolved: false });
    });
  }
  const sourceMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/price-source$/);
  if (sourceMatch && method === "PATCH") {
    return new Promise(function (resolve) {
      state.pendingSources.push({ owner: owner, assetID: decodeURIComponent(sourceMatch[1]), body: JSON.parse(init.body || "{}"), resolve: resolve, resolved: false });
    });
  }
  const priceMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/price$/);
  if (priceMatch && method === "PATCH") {
    return new Promise(function (resolve) {
      state.pendingPrices.push({ owner: owner, assetID: decodeURIComponent(priceMatch[1]), body: JSON.parse(init.body || "{}"), resolve: resolve, resolved: false });
    });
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

function pendingOwners(list) {
  return list.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner; });
}

function resolveSummary(ownerID) {
  takePending(state.pendingSummaries, function (entry) { return entry.owner === ownerID; }).resolve(json({ data: summaryFor(ownerID) }));
  return true;
}

function findAsset(ownerID, assetID) {
  const asset = server[ownerID].assets.find(function (entry) { return entry.id === assetID; });
  if (!asset) throw new Error("missing fixture asset " + assetID);
  return asset;
}

// Mirrors the backend repositories: a unit that already matches the confirmed
// unit is a successful no-op WITHOUT a version bump; an actual change bumps the
// version. The client must therefore chain on the returned version, not a guess.
function resolveUnit(ownerID, status, body) {
  const item = takePending(state.pendingUnits, function (entry) { return entry.owner === ownerID; });
  if (status === 200) {
    const asset = findAsset(ownerID, item.assetID);
    if (asset.unit_label !== item.body.unit_label) {
      asset.unit_label = item.body.unit_label;
      asset.unit_confirmed = true;
      asset.version += 1;
    }
    item.resolve(json({ data: asset }));
  } else {
    item.resolve(json(body, status));
  }
  return true;
}

function resolveSource(ownerID, status, body) {
  const item = takePending(state.pendingSources, function (entry) { return entry.owner === ownerID; });
  if (status === 200) {
    const asset = findAsset(ownerID, item.assetID);
    asset.price_mode = item.body.price_mode;
    if (item.body.price_mode === "manual") {
      asset.market_product_id = null;
      asset.latest_price_source = null;
    } else {
      asset.market_product_id = item.body.product_id;
      asset.latest_price_source = PRODUCT_SOURCE[item.body.product_id] || null;
    }
    asset.version += 1;
    item.resolve(json({ data: asset }));
  } else {
    item.resolve(json(body, status));
  }
  return true;
}

function resolvePrice(ownerID, status, body) {
  const item = takePending(state.pendingPrices, function (entry) { return entry.owner === ownerID; });
  if (status === 200) {
    const asset = findAsset(ownerID, item.assetID);
    asset.latest_price = item.body.latest_price;
    asset.version += 1;
    item.resolve(json({ data: asset }));
  } else {
    item.resolve(json(body, status));
  }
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

function clickTextThrice(label) {
  const button = buttonByText(label);
  button.click();
  button.click();
  button.click();
  return true;
}

function hasInput(label) {
  return document.querySelector("input[aria-label='" + label + "']") !== null;
}

function hasSelect(label) {
  return document.querySelector("select[aria-label='" + label + "']") !== null;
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

function setSelect(label, value) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) throw new Error("missing select " + label);
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return select.value;
}

function selectValue(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) throw new Error("missing select " + label);
  return select.value;
}

function selectOptions(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) return [];
  return Array.from(select.options).map(function (option) { return option.value; });
}

function dialogText() {
  const dialog = document.querySelector("[role='dialog']");
  return dialog ? dialog.innerText : "";
}

function dialogOpen() {
  return document.querySelector("[role='dialog']") !== null;
}

function rectOf(element) {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, width: rect.width, top: rect.top, bottom: rect.bottom };
}

function sheetLayout() {
  const dialog = document.querySelector("[role='dialog']");
  if (!dialog) return { open: false };
  const controls = Array.from(dialog.querySelectorAll("select, input, button")).map(function (element) {
    return {
      tag: element.tagName,
      label: element.getAttribute("aria-label") || element.textContent.trim().slice(0, 48),
      rect: rectOf(element),
    };
  });
  return {
    open: true,
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    dialog: rectOf(dialog),
    controls: controls,
  };
}

function cardText(fragment) {
  const matches = Array.from(document.querySelectorAll("section")).filter(function (section) {
    return section.innerText.includes(fragment) && section.querySelector("button[aria-label^='Đơn vị và nguồn giá']");
  });
  const card = matches[matches.length - 1];
  return card ? card.innerText : "";
}

function cardLayout(symbol) {
  const labels = ["Đơn vị và nguồn giá " + symbol, "Cập nhật giá " + symbol];
  return {
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    controls: labels.map(function (label) {
      const element = document.querySelector("button[aria-label='" + label + "']");
      return element ? { label: label, rect: rectOf(element) } : { label: label, missing: true };
    }),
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
  settlePending(state.pendingUnits, function () { return json({ error: "reset" }, 409); });
  settlePending(state.pendingSources, function () { return json({ error: "reset" }, 409); });
  settlePending(state.pendingPrices, function () { return json({ error: "reset" }, 409); });
  clearSession();
  server = JSON.parse(JSON.stringify(INITIAL));
  state.requests = [];
  state.pendingSummaries = [];
  state.pendingUnits = [];
  state.pendingSources = [];
  state.pendingPrices = [];
  state.mounts = 0;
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
  resolveUnit: resolveUnit,
  resolveSource: resolveSource,
  resolvePrice: resolvePrice,
  pendingSummaryOwners: function () { return pendingOwners(state.pendingSummaries); },
  pendingUnitOwners: function () { return pendingOwners(state.pendingUnits); },
  pendingSourceOwners: function () { return pendingOwners(state.pendingSources); },
  pendingPriceOwners: function () { return pendingOwners(state.pendingPrices); },
  clickLabel: clickLabel,
  clickText: clickText,
  clickTextThrice: clickTextThrice,
  hasInput: hasInput,
  hasSelect: hasSelect,
  inputValue: inputValue,
  setInput: setInput,
  setSelect: setSelect,
  selectValue: selectValue,
  selectOptions: selectOptions,
  dialogText: dialogText,
  dialogOpen: dialogOpen,
  sheetLayout: sheetLayout,
  cardText: cardText,
  cardLayout: cardLayout,
  text: function () { return document.body.innerText; },
  requests: function () { return state.requests.map(function (entry) { return { method: entry.method, path: entry.path, auth: entry.auth, body: entry.body }; }); },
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
const requests = () => evaluate("window.__h.requests()");
const pendingSummaryOwners = () => evaluate("window.__h.pendingSummaryOwners()");
const pendingSourceOwners = () => evaluate("window.__h.pendingSourceOwners()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const unitWrites = async () => (await requests()).filter((entry) => entry.method === "PATCH" && /\/unit$/.test(entry.path));
const sourceWrites = async () => (await requests()).filter((entry) => entry.method === "PATCH" && /\/price-source$/.test(entry.path));
const priceWrites = async () => (await requests()).filter((entry) => entry.method === "PATCH" && /\/price$/.test(entry.path));

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForDialogText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await dialogText()).includes(needle), label, timeout);

const waitForPendingSummary = (ownerID) =>
  waitFor(async () => (await pendingSummaryOwners()).includes(ownerID), `summary GET for ${ownerID}`);

const waitForPendingSource = (ownerID) =>
  waitFor(async () => (await pendingSourceOwners()).includes(ownerID), `price-source PATCH for ${ownerID}`);

const hasButton = (label) => evaluate(`document.querySelector("button[aria-label='${label}']") !== null`);
const hasInput = (label) => evaluate(`window.__h.hasInput(${JSON.stringify(label)})`);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

const assertSheetFits = async (label) => {
  const metrics = await evaluate("window.__h.sheetLayout()");
  assert.equal(metrics.open, true, `${label}: the sheet must be open`);
  assert.equal(metrics.innerWidth, 375, `${label} runs at the 375px mobile viewport: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.scrollWidth <= metrics.innerWidth, `${label} must not overflow horizontally: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `${label} body must not overflow: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.dialog.left >= 0 && metrics.dialog.right <= metrics.innerWidth + 0.5, `${label} sheet must stay inside 375px: ${JSON.stringify(metrics.dialog)}`);
  for (const control of metrics.controls) {
    assert.ok(control.rect.left >= -0.5 && control.rect.right <= metrics.innerWidth + 0.5, `${label} control ${control.label} must stay inside 375px: ${JSON.stringify(control)}`);
  }
};

test("PortfolioPanel unit/source parity: real Chromium at 375px", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-portfolio-unit-source-"));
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

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the unit/source harness to load");

    await t.test("catalog prefill, manual gating, version chaining through automatic source", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "owner A's manual asset");
      await waitForText("AUTO", "owner A's automatic asset");

      assert.equal(await hasInput("Giá hiện tại SJC"), true, "manual mode exposes the manual price input");
      assert.equal(await hasInput("Giá hiện tại AUTO"), false, "automatic mode must not expose a manual price input");
      assert.equal(await hasButton("Cập nhật giá AUTO"), false, "automatic mode must not expose a manual price button");
      assert.match(await evaluate("window.__h.cardText('Vàng tự động')"), /Giá hiện tại do nguồn tự động cung cấp/, "the automatic card explains that the source owns the price");
      assert.match(await evaluate("window.__h.cardText('Vàng tự động')"), /Đơn vị: chỉ · Giá tự động · btmc:SJC-CHI/, "the automatic card shows its confirmed unit and exact source");

      await evaluate("window.__h.clickLabel('Đơn vị và nguồn giá SJC')");
      await waitFor(async () => dialogOpen(), "the unit/source editor");
      await waitFor(async () => (await evaluate("window.__h.selectOptions('Đơn vị tài sản')")).length >= 4, "the backend unit catalog");

      assert.equal(await evaluate("window.__h.selectValue('Đơn vị tài sản')"), "lượng", "the current unit is prefilled from the asset");
      assert.equal(await evaluate("window.__h.selectValue('Nguồn giá')"), "manual", "the current manual mode is prefilled");
      assert.equal(await hasInput("Giá hiện tại SJC"), true, "the manual card remains editable behind the sheet");
      await assertSheetFits("unit/source sheet at 375px");

      await evaluate("window.__h.setSelect('Nguồn giá', 'automatic')");
      await waitFor(async () => evaluate("window.__h.hasSelect('Nguồn giá tự động')"), "the automatic product picker");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Nguồn giá tự động')"), ["", "prod-luong"], "only the enabled gold/VND buyback product matching lượng is offered");
      await evaluate("window.__h.setSelect('Nguồn giá tự động', 'prod-luong')");
      assert.equal(await evaluate("window.__h.selectValue('Nguồn giá tự động')"), "prod-luong");

      await evaluate("window.__h.setSelect('Đơn vị tài sản', 'chỉ')");
      await waitFor(async () => (await evaluate("window.__h.selectValue('Nguồn giá tự động')")) === "", "an incompatible product is cleared when the unit changes");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Nguồn giá tự động')"), ["", "prod-chi"], "the product list narrows to the selected confirmed unit");
      await evaluate("window.__h.setSelect('Nguồn giá tự động', 'prod-chi')");
      await assertSheetFits("automatic source sheet at 375px");

      await evaluate("window.__h.clickTextThrice('Lưu đơn vị / nguồn giá')");
      await waitFor(async () => (await unitWrites()).length === 1, "the version-fenced unit PATCH");
      assert.equal((await sourceWrites()).length, 0, "the price-source write must wait for the unit response");
      assert.equal((await unitWrites())[0].auth, "Bearer token-owner-a", "the unit PATCH carries the owner bearer");
      assert.deepEqual(JSON.parse((await unitWrites())[0].body), { expected_version: 4, unit_label: "chỉ" }, "three synchronous clicks send exactly one unit write for the card version");
      assert.ok((await dialogText()).includes("Đang lưu..."), "the sheet shows the shared busy state");

      await evaluate("window.__h.resolveUnit('owner-a', 200)");
      await waitForPendingSource("owner-a");
      const sources = await sourceWrites();
      assert.equal(sources.length, 1, "the unit success sends exactly one price-source write");
      assert.equal(sources[0].path, "/api/v1/portfolio/assets/asset-manual/price-source");
      assert.equal(sources[0].auth, "Bearer token-owner-a");
      assert.deepEqual(JSON.parse(sources[0].body), { expected_version: 5, price_mode: "automatic", product_id: "prod-chi" }, "the source write chains the version RETURNED by the unit response, never the stale card version");

      await evaluate("window.__h.resolveSource('owner-a', 200)");
      await waitFor(async () => !(await dialogOpen()), "the editor closes only after both server writes succeed");
      await waitForPendingSummary("owner-a");
      assert.ok((await text()).includes("Đơn vị: lượng"), "no optimistic unit repaint before the summary reload");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => !(await text()).includes("Đơn vị: lượng"), "the reloaded confirmed unit");

      assert.match(await evaluate("window.__h.cardText('Vàng nhẫn')"), /Đơn vị: chỉ · Giá tự động · btmc:SJC-CHI/, "the converted asset paints its confirmed unit and exact automatic source");
      assert.equal(await hasInput("Giá hiện tại SJC"), false, "the converted asset no longer exposes manual price editing");
      assert.equal(await hasButton("Cập nhật giá SJC"), false, "the converted asset no longer exposes the manual price button");
      const catalogCalls = (await requests()).filter((entry) => entry.path === "/api/v1/portfolio/catalog-config");
      assert.equal(catalogCalls.length, 1, "the catalog is read once for the editor");
      assert.equal(catalogCalls[0].auth, "Bearer token-owner-a", "the catalog read is owner-scoped");
      await assertCleanConsole("automatic source save");
    });

    await t.test("409 on the second write: truthful non-atomic message, reload, retry with the reloaded version", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "owner A's manual asset");

      await evaluate("window.__h.clickLabel('Đơn vị và nguồn giá SJC')");
      await waitFor(async () => dialogOpen(), "the unit/source editor");
      await waitFor(async () => (await evaluate("window.__h.selectOptions('Đơn vị tài sản')")).length >= 4, "the backend unit catalog");

      await evaluate("window.__h.setSelect('Đơn vị tài sản', 'chỉ')");
      await evaluate("window.__h.clickTextThrice('Lưu đơn vị / nguồn giá')");
      await waitFor(async () => (await unitWrites()).length === 1, "the unit PATCH");
      await evaluate("window.__h.resolveUnit('owner-a', 200)");
      await waitForPendingSource("owner-a");
      assert.deepEqual(JSON.parse((await sourceWrites())[0].body), { expected_version: 5, price_mode: "manual" }, "the manual source chains the returned version and omits product identity");

      await evaluate("window.__h.resolveSource('owner-a', 409, { code: 'PORTFOLIO_CORRECTION_CONFLICT', title: 'Conflict', detail: 'Dữ liệu danh mục đã thay đổi; hãy tải lại.' })");
      await waitForDialogText("CÓ THỂ", "the truthful partial-failure message");
      const failure = await dialogText();
      assert.match(failure, /409/, "the second-write conflict is surfaced with its status");
      assert.match(failure, /Lần ghi đơn vị CÓ THỂ đã thành công/, "the message states that the first write may have succeeded");
      assert.match(failure, /không nguyên tử/, "the message never claims atomicity");
      assert.match(failure, /trạng thái có thể đã thay đổi/, "the message says the state may have changed");
      assert.doesNotMatch(failure, /giữ nguyên dữ liệu cũ|dữ liệu cũ được giữ nguyên|không thay đổi dữ liệu/, "the message must not claim the old data was kept");
      assert.equal(await dialogOpen(), true, "the editor stays open after the partial failure");

      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => (await evaluate("window.__h.selectValue('Đơn vị tài sản')")) === "chỉ", "the draft refills from the authoritative server state");
      await waitForDialogText("CÓ THỂ", "the partial-failure message survives the reload");
      assert.equal((await sourceWrites()).length, 1, "the failed second write is not retried automatically");

      await evaluate("window.__h.clickTextThrice('Lưu đơn vị / nguồn giá')");
      await waitFor(async () => (await unitWrites()).length === 2, "the retry unit PATCH");
      assert.deepEqual(JSON.parse((await unitWrites())[1].body), { expected_version: 5, unit_label: "chỉ" }, "the retry uses the reloaded version 5, and the already-confirmed unit is a server no-op");
      await evaluate("window.__h.resolveUnit('owner-a', 200)");
      await waitFor(async () => (await sourceWrites()).length === 2, "the retry price-source PATCH");
      assert.deepEqual(JSON.parse((await sourceWrites())[1].body), { expected_version: 5, price_mode: "manual" }, "the retry chains the version returned by the no-op unit success");

      await evaluate("window.__h.resolveSource('owner-a', 200)");
      await waitFor(async () => !(await dialogOpen()), "the editor closes after the successful retry");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => !(await text()).includes("Đơn vị: lượng"), "the server-confirmed unit after retry");
      assert.match(await evaluate("window.__h.cardText('Vàng nhẫn')"), /Đơn vị: chỉ · Giá thủ công/, "the retried state is painted truthfully");
      assert.equal((await text()).includes("CÓ THỂ"), false, "the failure message clears after a successful retry");
      await assertCleanConsole("second-write conflict and retry");
    });

    await t.test("rejected first write: no price-source request, truthful message, authoritative reload", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "owner A's manual asset");

      await evaluate("window.__h.clickLabel('Đơn vị và nguồn giá SJC')");
      await waitFor(async () => dialogOpen(), "the unit/source editor");
      await waitFor(async () => (await evaluate("window.__h.selectOptions('Đơn vị tài sản')")).length >= 4, "the backend unit catalog");

      await evaluate("window.__h.setSelect('Đơn vị tài sản', 'phân')");
      await evaluate("window.__h.clickTextThrice('Lưu đơn vị / nguồn giá')");
      await waitFor(async () => (await unitWrites()).length === 1, "the unit PATCH");
      await evaluate("window.__h.resolveUnit('owner-a', 409, { code: 'PORTFOLIO_ASSET_UNIT_CONFLICT', title: 'Conflict', detail: 'Không thể đổi đơn vị đã xác nhận khi tài sản đã có giao dịch.' })");
      await waitForDialogText("409", "the unit conflict message");
      const failure = await dialogText();
      assert.match(failure, /Máy chủ từ chối lần ghi đơn vị \(409\)/, "the rejected first write is named");
      assert.match(failure, /Nguồn giá chưa được gửi/, "the message states that no source write was sent");
      assert.doesNotMatch(failure, /Lần ghi đơn vị CÓ THỂ đã thành công/, "a definitive unit rejection is not described as uncertain");
      assert.equal((await sourceWrites()).length, 0, "a rejected unit write must not chain a price-source write");

      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => (await evaluate("window.__h.selectValue('Đơn vị tài sản')")) === "lượng", "the rejected draft refills from the unchanged server state");
      assert.equal(await dialogOpen(), true, "the editor stays open for correction");
      await waitForDialogText("409", "the unit conflict message survives the reload");
      assert.equal((await sourceWrites()).length, 0, "reloading after the rejection still sends no source write");
      await assertCleanConsole("first-write conflict");
    });

    await t.test("owner switch invalidates the in-flight chain and never sends or paints the old owner's second step", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "owner A's manual asset");

      await evaluate("window.__h.clickLabel('Đơn vị và nguồn giá SJC')");
      await waitFor(async () => dialogOpen(), "owner A's unit/source editor");
      await waitFor(async () => (await evaluate("window.__h.selectOptions('Đơn vị tài sản')")).length >= 4, "the backend unit catalog");
      await evaluate("window.__h.setSelect('Đơn vị tài sản', 'chỉ')");
      await evaluate("window.__h.clickTextThrice('Lưu đơn vị / nguồn giá')");
      await waitFor(async () => (await unitWrites()).length === 1, "owner A's pending unit PATCH");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "the prop-only switch reuses the panel instance");
      assert.equal(await dialogOpen(), false, "the unit/source editor closes on owner switch");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("HSAB", "owner B's asset");

      await evaluate("window.__h.resolveUnit('owner-a', 200)");
      await sleep(300);
      assert.equal((await sourceWrites()).length, 0, "a late owner-A unit success must never send owner A's price-source write");
      assert.equal((await pendingSourceOwners()).includes("owner-a"), false, "no owner-A source request appears after the switch");
      const body = await text();
      assert.ok(body.includes("HSAB"), "owner B's asset remains painted");
      assert.equal(body.includes("Vàng nhẫn"), false, "owner A's asset never paints under owner B");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response cannot change the stored owner");
      assert.equal((await pendingSummaryOwners()).includes("owner-a"), false, "the late owner-A chain does not reload owner A");
      const ownerASummaries = (await requests()).filter((entry) => entry.method === "GET" && entry.path === "/api/v1/portfolio/summary" && entry.auth === "Bearer token-owner-a");
      assert.equal(ownerASummaries.length, 1, "owner A's summary was read exactly once, before the switch");
      await assertCleanConsole("owner switch during unit/source chain");
    });

    await t.test("manual price update stays reachable only on the manual asset", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "owner A's manual asset");

      assert.equal(await hasInput("Giá hiện tại SJC"), true, "the manual asset exposes the manual price input");
      assert.equal(await hasInput("Giá hiện tại AUTO"), false, "the automatic asset never exposes the manual price input");
      assert.equal(await evaluate("window.__h.inputValue('Giá hiện tại SJC')"), "15.000.000", "the manual input is prefilled from the asset price formatted as VND");

      await evaluate("window.__h.setInput('Giá hiện tại SJC', '16000000')");
      await evaluate("window.__h.clickLabel('Cập nhật giá SJC')");
      await waitFor(async () => (await priceWrites()).length === 1, "the manual price PATCH");
      const prices = await priceWrites();
      assert.equal(prices[0].path, "/api/v1/portfolio/assets/asset-manual/price");
      assert.equal(prices[0].auth, "Bearer token-owner-a");
      assert.deepEqual(JSON.parse(prices[0].body), { latest_price: 16000000 }, "the manual price is sent as an integer VND value");

      await evaluate("window.__h.resolvePrice('owner-a', 200)");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitFor(async () => (await evaluate("window.__h.inputValue('Giá hiện tại SJC')")) === "16.000.000", "the reloaded manual price formatted as VND");
      assert.equal(await hasInput("Giá hiện tại AUTO"), false, "the automatic asset still has no manual price control after the reload");
      await assertCleanConsole("manual price update");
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
