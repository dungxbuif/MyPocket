// Web portfolio catalog-first asset creation acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects and production Tailwind stylesheet included) in a
// disposable headless Chromium profile at a 375px mobile viewport; the only
// seam is `window.fetch`, mocked at the browser boundary with an owner-scoped,
// mutable fixture API.
//
// Proven scenarios:
//   1. The backend catalog supplies the only valid units; create stays disabled
//      until a catalog unit is selected, then sends the trimmed symbol/name plus
//      that unit with one stable Idempotency-Key. Three synchronous clicks send
//      exactly one POST; success clears the draft and reloads.
//   2. An ambiguous 5xx keeps the draft and shows the retry notice; the retry
//      replays the exact same body and key. Editing the draft or switching owner
//      invalidates the frozen identity.
//   3. A definitive 409 surfaces the duplicate-symbol refusal, keeps the draft
//      and never claims success.
//   4. A failing or empty catalog shows truthful loading/error/retry states and
//      keeps create disabled.
//   5. Go UTF-8 byte limits reject an over-long Vietnamese name before any POST.
//   6. The create surface fits 375px without horizontal overflow.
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

const PROFILE_PREFIX = "mypocket-portfolio-asset-create-";

// Chromium's zygote/renderer children can still be writing the disposable
// profile when the browser process exits, so rmdir may transiently race new
// entries (ENOTEMPTY) or an open handle (EBUSY). Retry only those codes for a
// bounded window, then surface the real failure instead of hiding it.
const TRANSIENT_PROFILE_REMOVE_CODES = new Set(["ENOTEMPTY", "EBUSY"]);

const removeDisposableProfile = async (profilePath, attempts = 50, delayMs = 100) => {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await rm(profilePath, { recursive: true, force: true, maxRetries: 0 });
      return;
    } catch (error) {
      lastError = error;
      if (!TRANSIENT_PROFILE_REMOVE_CODES.has(error?.code)) throw error;
      if (attempt === attempts) break;
      await sleep(delayMs);
    }
  }
  throw new Error(`failed to remove disposable Chromium profile ${profilePath} after ${attempts} attempts`, { cause: lastError });
};

const waitForChildExit = (child) => (
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => child.once("exit", resolve))
);

// The browser is spawned detached so its pid is a process-group leader; signal
// the whole group so zygote/renderer children cannot outlive cleanup.
const signalChrome = (child, signal) => {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    try { child.kill(signal); } catch (error) { if (error?.code !== "ESRCH") throw error; }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error?.code === "ESRCH") return;
    try {
      process.kill(child.pid, signal);
    } catch (fallbackError) {
      if (fallbackError?.code !== "ESRCH") throw fallbackError;
    }
  }
};

const stopChrome = async (child) => {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = waitForChildExit(child);
  signalChrome(child, "SIGTERM");
  const exitedGracefully = await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)]);
  if (exitedGracefully) return;
  signalChrome(child, "SIGKILL");
  await Promise.race([exited, sleep(5_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    throw new Error(`Chromium (pid ${child.pid}) did not exit after SIGKILL`);
  }
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>portfolio asset create</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-asset-create'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-asset-create-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-asset-create") return "\0virtual:portfolio-asset-create";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-asset-create") return HARNESS_SOURCE;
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
import "/src/styles.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { PortfolioPanel } from "/src/atomic/organisms/PortfolioPanel.tsx";
import { AccountTimezoneProvider } from "/src/services/AccountTimezoneContext.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";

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
      { id: "asset-existing", owner_id: "owner-a", symbol: "OLD", name: "Tài sản cũ", unit_label: "chỉ", unit_confirmed: true, price_mode: "manual", version: 2 },
    ],
    positions: [],
    trades: { "asset-existing": [] },
  },
  "owner-b": { assets: [], positions: [], trades: {} },
};

const CATALOG = {
  asset_types: [{
    code: "gold",
    name: "Vàng",
    units: [
      { code: "chỉ", label: "Chỉ", automatic_pricing: true },
      { code: "lượng", label: "Lượng", automatic_pricing: true },
    ],
  }],
  products: [],
};

let server = JSON.parse(JSON.stringify(INITIAL));
let catalogMode = "ok";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  pendingSummaries: [],
  pendingCatalogs: [],
  pendingCreates: [],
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
  state.requests.push({ path: pathName, method: method, auth: auth, key: headers.get("Idempotency-Key") || "", body: typeof init.body === "string" ? init.body : "" });
  if (pathName === "/api/v1/auth/refresh" && method === "POST") {
    return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  }
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (pathName === "/api/v1/portfolio/summary" && method === "GET") {
    return new Promise(function (resolve) { state.pendingSummaries.push({ owner: owner, resolve: resolve, resolved: false }); });
  }
  if (pathName === "/api/v1/portfolio/catalog-config" && method === "GET") {
    if (catalogMode === "pending") {
      return new Promise(function (resolve) { state.pendingCatalogs.push({ resolve: resolve, resolved: false }); });
    }
    if (catalogMode === "fail") return json({ error: "Danh mục chưa khả dụng (fixture)" }, 500);
    if (catalogMode === "empty") return json({ data: { asset_types: [], products: [] } });
    return json({ data: CATALOG });
  }
  if (pathName === "/api/v1/portfolio/assets" && method === "POST") {
    return new Promise(function (resolve) {
      state.pendingCreates.push({
        owner: owner,
        auth: auth,
        key: headers.get("Idempotency-Key") || "",
        body: JSON.parse(init.body || "{}"),
        resolve: resolve,
        resolved: false,
      });
    });
  }
  const tradeMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trades$/);
  if (tradeMatch && method === "GET") {
    return json({ data: [] });
  }
  return json({ error: "unsupported" }, 404);
};

function summaryFor(ownerID) {
  const inventory = server[ownerID];
  return {
    assets: inventory.assets.slice(),
    positions: inventory.positions.slice(),
    trades: [],
    total_cost_basis: 0,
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

let nextAssetID = 1;

function resolveCreate(ownerID, status, payload) {
  const item = takePending(state.pendingCreates, function (entry) { return entry.owner === ownerID; });
  if (status === 201) {
    const asset = {
      id: "asset-created-" + (nextAssetID++),
      owner_id: ownerID,
      symbol: item.body.symbol,
      name: item.body.name,
      unit_label: item.body.unit_label,
      unit_confirmed: true,
      price_mode: "manual",
      version: 1,
    };
    server[ownerID].assets.push(asset);
    item.resolve(json({ data: asset }, 201));
  } else {
    item.resolve(json(payload, status));
  }
  return true;
}

function setCatalogMode(mode) {
  catalogMode = mode;
  return true;
}

function resolveCatalog(status, payload) {
  const item = takePending(state.pendingCatalogs);
  if (status === 200) item.resolve(json({ data: payload ?? CATALOG }));
  else item.resolve(json(payload ?? { error: "catalog failed" }, status));
  return true;
}

function pendingCreateCount() {
  return state.pendingCreates.filter(function (entry) { return !entry.resolved; }).length;
}

function buttonByText(label) {
  const dialog = document.querySelector("[role='dialog']");
  const scoped = dialog ? Array.from(dialog.querySelectorAll("button")).find(function (entry) { return entry.textContent.trim() === label; }) : null;
  if (scoped) return scoped;
  const button = Array.from(document.querySelectorAll("button")).find(function (entry) { return entry.textContent.trim() === label; });
  if (!button) throw new Error("missing button " + label);
  return button;
}

function dialogOpen() {
  return !!document.querySelector("[role='dialog']");
}

function openCreateSheet() {
  const opener = document.querySelector("button[aria-label='Mở thêm tài sản']");
  if (!opener) throw new Error("missing opener button Mở thêm tài sản");
  opener.click();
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

function textDisabled(label) {
  return buttonByText(label).disabled;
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

function selectOptions(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) return [];
  return Array.from(select.options).map(function (option) { return option.value; });
}

function selectValue(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) throw new Error("missing select " + label);
  return select.value;
}

function rectOf(element) {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, width: rect.width, top: rect.top, bottom: rect.bottom };
}

function createLayout() {
  const selectors = [
    "input[aria-label='Mã tài sản mới']",
    "input[aria-label='Tên tài sản mới']",
    "select[aria-label='Đơn vị tài sản mới']",
  ];
  const controls = selectors.map(function (selector) {
    const element = document.querySelector(selector);
    return element ? { label: selector, rect: rectOf(element) } : { label: selector, missing: true };
  });
  controls.push({ label: "Thêm tài sản", rect: rectOf(buttonByText("Thêm tài sản")) });
  return {
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    controls: controls,
  };
}

function sessionOwner() {
  try { return JSON.parse(localStorage.getItem("mypocket.auth.session.v1") || "null")?.user?.id ?? null; }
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
  settlePending(state.pendingCatalogs, function () { return json({ data: { asset_types: [], products: [] } }); });
  settlePending(state.pendingCreates, function () { return json({ error: "reset" }, 409); });
  clearSession();
  server = JSON.parse(JSON.stringify(INITIAL));
  catalogMode = "ok";
  state.requests = [];
  state.pendingSummaries = [];
  state.pendingCatalogs = [];
  state.pendingCreates = [];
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
  resolveCatalog: resolveCatalog,
  resolveCreate: resolveCreate,
  setCatalogMode: setCatalogMode,
  pendingSummaryOwners: function () { return pendingOwners(state.pendingSummaries); },
  pendingCreates: function () { return state.pendingCreates.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return { owner: entry.owner, auth: entry.auth, key: entry.key, body: entry.body }; }); },
  pendingCreateCount: pendingCreateCount,
  clickText: clickText,
  clickTextThrice: clickTextThrice,
  dialogOpen: dialogOpen,
  openCreateSheet: openCreateSheet,
  textDisabled: textDisabled,
  hasSelect: hasSelect,
  inputValue: inputValue,
  setInput: setInput,
  setSelect: setSelect,
  selectValue: selectValue,
  selectOptions: selectOptions,
  createLayout: createLayout,
  text: function () { return document.body.innerText; },
  requests: function () { return state.requests.map(function (entry) { return { method: entry.method, path: entry.path, auth: entry.auth, key: entry.key, body: entry.body }; }); },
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
const requests = () => evaluate("window.__h.requests()");
const pendingCreates = () => evaluate("window.__h.pendingCreates()");
const pendingSummaryOwners = () => evaluate("window.__h.pendingSummaryOwners()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const createPosts = async () => (await requests()).filter((entry) => entry.method === "POST" && entry.path === "/api/v1/portfolio/assets");
const catalogReads = async () => (await requests()).filter((entry) => entry.method === "GET" && entry.path === "/api/v1/portfolio/catalog-config");

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForNoText = (needle, label, timeout = 15_000) =>
  waitFor(async () => !(await text()).includes(needle), label, timeout);

const waitForPendingSummary = (ownerID) =>
  waitFor(async () => (await pendingSummaryOwners()).includes(ownerID), `summary GET for ${ownerID}`);

const waitForCatalogOptions = (count) =>
  waitFor(async () => (await evaluate("window.__h.selectOptions('Đơn vị tài sản mới')")).length === count, `catalog unit options (${count})`);

const waitForPendingCreate = (ownerID) =>
  waitFor(async () => (await pendingCreates()).some((entry) => entry.owner === ownerID), `create POST for ${ownerID}`);

const waitForDialog = (expected, label, timeout = 15_000) =>
  waitFor(async () => (await evaluate("window.__h.dialogOpen()")) === expected, label, timeout);

const openCreateSheet = async () => {
  await evaluate("window.__h.openCreateSheet()");
  await waitForDialog(true, "the add-asset sheet to open");
};

const openOwnerA = async () => {
  await evaluate("window.__h.reset()");
  await evaluate("window.__h.mount('owner-a')");
  await waitForPendingSummary("owner-a");
  await evaluate("window.__h.resolveSummary('owner-a')");
  await waitForText("Tài sản cũ", "owner A's existing asset");
  await openCreateSheet();
  await waitForCatalogOptions(3);
};

const fillDraft = async (symbol, name, unit) => {
  if (symbol !== undefined) await evaluate(`window.__h.setInput('Mã tài sản mới', ${JSON.stringify(symbol)})`);
  if (name !== undefined) await evaluate(`window.__h.setInput('Tên tài sản mới', ${JSON.stringify(name)})`);
  if (unit !== undefined) await evaluate(`window.__h.setSelect('Đơn vị tài sản mới', ${JSON.stringify(unit)})`);
};

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

const assertCreateFits = async (label) => {
  const metrics = await evaluate("window.__h.createLayout()");
  assert.equal(metrics.innerWidth, 375, `${label} runs at the 375px mobile viewport`);
  assert.ok(metrics.scrollWidth <= metrics.innerWidth, `${label} must not overflow horizontally: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `${label} body must not overflow: ${JSON.stringify(metrics)}`);
  for (const control of metrics.controls) {
    assert.equal(control.missing, undefined, `${label} control ${control.label} must exist`);
    assert.ok(control.rect.left >= -0.5 && control.rect.right <= metrics.innerWidth + 0.5, `${label} control ${control.label} must stay inside 375px: ${JSON.stringify(control)}`);
  }
};

test("PortfolioPanel catalog-first asset creation: real Chromium at 375px", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), PROFILE_PREFIX));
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
    chrome = spawn(chromePath, chromeArgs, {
      stdio: ["ignore", "ignore", "pipe"],
      detached: process.platform !== "win32",
    });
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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the asset-create harness to load");

    await t.test("catalog unit gates create, exact trimmed body/key, rapid clicks, success clears and reloads", async () => {
      await openOwnerA();

      assert.deepEqual(await evaluate("window.__h.selectOptions('Đơn vị tài sản mới')"), ["", "chỉ", "lượng"], "only the backend catalog units are offered");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "create is disabled without a catalog unit");

      await fillDraft("  SJC  ", "  Vàng nhẫn 9999  ", undefined);
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "symbol/name alone cannot enable create");
      assert.match(await text(), /Chọn một đơn vị từ danh mục/, "the missing catalog unit is explained before submit");
      assert.equal((await createPosts()).length, 0, "an invalid draft sends no request");

      await evaluate("window.__h.setSelect('Đơn vị tài sản mới', 'chỉ')");
      assert.equal(await evaluate("window.__h.selectValue('Đơn vị tài sản mới')"), "chỉ");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), false, "a valid catalog unit enables create");
      await assertCreateFits("create surface at 375px");

      await evaluate("window.__h.clickTextThrice('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      const posts = await createPosts();
      assert.equal(posts.length, 1, "three synchronous clicks send exactly one create POST");
      assert.equal(posts[0].auth, "Bearer token-owner-a", "create carries the owner bearer");
      assert.ok(posts[0].key.length > 0, "create sends a stable Idempotency-Key");
      assert.deepEqual(JSON.parse(posts[0].body), { symbol: "SJC", name: "Vàng nhẫn 9999", unit_label: "chỉ" }, "the body is trimmed and carries exactly the catalog unit");
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản mới')"), "  SJC  ", "the draft is retained while the create is in flight");

      await evaluate("window.__h.resolveCreate('owner-a', 201)");
      await waitForPendingSummary("owner-a");
      await waitForDialog(false, "the confirmed create closes the add-asset sheet");

      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "the reloaded created asset");
      assert.match(await text(), /Vàng nhẫn 9999/, "the owner-scoped reload paints the created asset");
      assert.equal((await createPosts()).length, 1, "a confirmed create is never resent");

      await openCreateSheet();
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản mới')"), "", "the confirmed create clears the draft");
      assert.equal(await evaluate("window.__h.inputValue('Tên tài sản mới')"), "", "the confirmed create clears the name");
      assert.equal(await evaluate("window.__h.selectValue('Đơn vị tài sản mới')"), "", "the confirmed create clears the unit");
      await assertCleanConsole("catalog-first create success");
    });

    await t.test("ambiguous 5xx keeps draft and replays the exact frozen body/key", async () => {
      await openOwnerA();
      await fillDraft("SJC", "Vàng nhẫn 9999", "chỉ");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      const first = (await pendingCreates())[0];
      assert.ok(first.key.length > 0);

      await evaluate("window.__h.resolveCreate('owner-a', 503, { detail: 'Máy chủ tạm thời không phản hồi.' })");
      await waitForText("cùng mã chống trùng", "the ambiguous retry notice");
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản mới')"), "SJC", "the draft survives an ambiguous failure");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), false, "the retry action stays available");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      const second = (await pendingCreates())[0];
      assert.equal(second.key, first.key, "the retry reuses the same idempotency key");
      assert.deepEqual(second.body, first.body, "the retry reuses the same canonical body");
      assert.equal((await createPosts()).length, 2, "both caller attempts were sent; no hidden adapter retry");

      await evaluate("window.__h.resolveCreate('owner-a', 201)");
      await waitForPendingSummary("owner-a");
      await waitForDialog(false, "success closes the sheet after the retry");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "the created asset after retry");
      await openCreateSheet();
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản mới')"), "", "success clears the draft after the retry");
      await assertCleanConsole("ambiguous retry");
    });

    await t.test("editing after an ambiguous failure invalidates the frozen key", async () => {
      await openOwnerA();
      await fillDraft("SJC", "Vàng nhẫn 9999", "chỉ");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      const first = (await pendingCreates())[0];
      await evaluate("window.__h.resolveCreate('owner-a', 500, { detail: 'Lỗi máy chủ.' })");
      await waitForText("cùng mã chống trùng", "the ambiguous notice");

      await evaluate("window.__h.setInput('Mã tài sản mới', 'NEW')");
      await waitForNoText("cùng mã chống trùng", "the stale retry notice to clear on edit");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      const second = (await pendingCreates())[0];
      assert.notEqual(second.key, first.key, "an edited draft must not reuse the previous key");
      assert.equal(second.body.symbol, "NEW", "the new request carries the edited body");

      await evaluate("window.__h.resolveCreate('owner-a', 201)");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("NEW", "the newly created asset");
      await assertCleanConsole("edited draft after ambiguity");
    });

    await t.test("definitive 409 surfaces the duplicate refusal and keeps the draft", async () => {
      await openOwnerA();
      await fillDraft("SJC", "Vàng nhẫn 9999", "lượng");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      await evaluate("window.__h.resolveCreate('owner-a', 409, { code: 'PORTFOLIO_ASSET_CONFLICT', title: 'Conflict', detail: 'Mã tài sản đã tồn tại trong danh mục.' })");

      await waitForText("đã tồn tại", "the duplicate-symbol refusal");
      assert.match(await text(), /409/, "the refusal carries the server status");
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản mới')"), "SJC", "a 409 keeps the draft for correction");
      assert.equal(await evaluate("window.__h.selectValue('Đơn vị tài sản mới')"), "lượng", "a 409 keeps the selected unit");
      assert.equal((await pendingSummaryOwners()).includes("owner-a"), false, "a 409 never triggers a success reload");
      assert.equal((await text()).includes("Không nhận được phản hồi chắc chắn"), false, "a definitive rejection is not reported as ambiguous");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      await evaluate("window.__h.resolveCreate('owner-a', 201)");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await waitForText("SJC", "the corrected retry");
      await assertCleanConsole("definitive conflict");
    });

    await t.test("owner switch clears the draft and frozen retry identity", async () => {
      await openOwnerA();
      await fillDraft("SJC", "Vàng nhẫn 9999", "chỉ");

      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");
      const ownerAKey = (await pendingCreates())[0].key;
      await evaluate("window.__h.resolveCreate('owner-a', 503, { detail: 'Mất kết nối.' })");
      await waitForText("cùng mã chống trùng", "the ambiguous notice for owner A");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      await waitForDialog(false, "owner switch closes the add-asset sheet");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("Chưa có tài sản", "owner B's empty state");
      await openCreateSheet();
      await waitForCatalogOptions(3);
      assert.equal(await evaluate("window.__h.inputValue('Mã tài sản mới')"), "", "owner switch clears the symbol draft");
      assert.equal(await evaluate("window.__h.selectValue('Đơn vị tài sản mới')"), "", "owner switch clears the unit draft");
      assert.equal((await text()).includes("cùng mã chống trùng"), false, "owner switch drops the previous owner's retry notice");

      await fillDraft("B1", "Tài sản B", "lượng");
      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-b");
      const ownerB = (await pendingCreates())[0];
      assert.notEqual(ownerB.key, ownerAKey, "the new owner starts with a fresh key");
      assert.equal(ownerB.auth, "Bearer token-owner-b", "the create is owner-scoped");
      assert.deepEqual(ownerB.body, { symbol: "B1", name: "Tài sản B", unit_label: "lượng" });

      await evaluate("window.__h.resolveCreate('owner-b', 201)");
      await waitForPendingSummary("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("B1", "owner B's created asset");
      await assertCleanConsole("owner switch");
    });

    await t.test("late create response from the previous owner cannot paint or reload for the new owner", async () => {
      await openOwnerA();
      await fillDraft("SJC", "Vàng nhẫn 9999", "chỉ");
      await evaluate("window.__h.clickText('Thêm tài sản')");
      await waitForPendingCreate("owner-a");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("Chưa có tài sản", "owner B's empty state");

      await evaluate("window.__h.resolveCreate('owner-a', 201)");
      await sleep(250);
      assert.equal((await text()).includes("SJC"), false, "owner A's late create must not paint under owner B");
      assert.equal((await pendingSummaryOwners()).includes("owner-b"), false, "the late callback must not reload owner B");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the visible session remains owner B");
      await assertCleanConsole("late create isolation");
    });

    await t.test("catalog loading state is shown until the backend catalog arrives", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.setCatalogMode('pending')");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await openCreateSheet();
      await waitForText("Đang tải danh mục đơn vị...", "the catalog loading state");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Đơn vị tài sản mới')"), [""], "no unit is offered while the catalog is pending");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "create stays disabled while the catalog is pending");

      await evaluate("window.__h.resolveCatalog(200)");
      await waitForCatalogOptions(3);
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "a loaded catalog still needs a selected unit");
      await assertCleanConsole("catalog loading state");
    });

    await t.test("catalog failure and empty catalog show retry states and keep create disabled", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.setCatalogMode('fail')");
      await evaluate("window.__h.mount('owner-a')");
      await waitForPendingSummary("owner-a");
      await evaluate("window.__h.resolveSummary('owner-a')");
      await openCreateSheet();
      await waitForText("Danh mục chưa khả dụng", "the catalog failure message");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Đơn vị tài sản mới')"), [""], "a failed catalog offers no unit");
      await fillDraft("SJC", "Vàng nhẫn 9999", undefined);
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "create stays disabled without a catalog unit");

      await evaluate("window.__h.setCatalogMode('empty')");
      await evaluate("window.__h.clickText('Tải lại danh mục')");
      await waitForText("chưa có đơn vị khả dụng", "the empty catalog message");
      assert.equal((await catalogReads()).length, 2, "retry reads the catalog again");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "an empty catalog cannot enable create");

      await evaluate("window.__h.setCatalogMode('ok')");
      await evaluate("window.__h.clickText('Tải lại danh mục')");
      await waitForCatalogOptions(3);
      await evaluate("window.__h.setSelect('Đơn vị tài sản mới', 'chỉ')");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), false, "a recovered catalog enables create");
      await assertCreateFits("recovered catalog create surface at 375px");
      await assertCleanConsole("catalog failure/empty/retry");
    });

    await t.test("UTF-8 byte limits reject an over-long name before any request", async () => {
      await openOwnerA();
      await fillDraft("SJC", "ạ".repeat(81), "chỉ");

      await waitForText("160 byte UTF-8", "the UTF-8 name limit");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), true, "an over-limit UTF-8 name disables create");
      assert.equal((await createPosts()).length, 0, "an over-limit draft never reaches the API");

      await fillDraft(undefined, "Vàng", undefined);
      await waitForNoText("160 byte UTF-8", "the stale limit message to clear");
      assert.equal(await evaluate("window.__h.textDisabled('Thêm tài sản')"), false, "a valid short name re-enables create");
      await assertCleanConsole("UTF-8 validation");
    });

    await t.test("existing unit/source editor stays reachable", async () => {
      await openOwnerA();
      const labels = await evaluate("Array.from(document.querySelectorAll('button[aria-label]')).map((entry) => entry.getAttribute('aria-label')).filter((label) => label.startsWith('Đơn vị và nguồn giá '))");
      assert.ok(labels.includes("Đơn vị và nguồn giá OLD"), "the existing per-asset unit/source action is unchanged");
      await assertCleanConsole("unit/source editor intact");
    });
  } finally {
    const cleanupErrors = [];
    try { socket?.close(); } catch (error) { cleanupErrors.push(error); }
    try { await stopChrome(chrome); } catch (error) { cleanupErrors.push(error); }
    try { await viteServer?.close(); } catch (error) { cleanupErrors.push(error); }
    try { await removeDisposableProfile(chromeProfile); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, `UI harness cleanup failed for disposable profile ${chromeProfile}`);
    }
  }
});

console.log("Portfolio asset-create UI passed: catalog-gated create, exact body/key retry, owner isolation, failure states and 375px.");
