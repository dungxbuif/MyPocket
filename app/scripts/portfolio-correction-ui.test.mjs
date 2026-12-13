// Web portfolio trade-correction acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects included) in a disposable headless Chromium profile; the
// only seam is `window.fetch`, mocked at the browser boundary with an
// owner-scoped, mutable fixture API.
//
// Proven scenarios:
//   1. Replace: the editor prefills immutable source fields, preview is a
//      read-only POST with the exact reviewed body, edits invalidate the
//      review, and only the explicit confirmation commits that same body with
//      one stable Idempotency-Key before reloading summary and history.
//   2. Void: requires a reason, sends no replacement fields, previews the
//      before/after position delta and commits without a wallet entry.
//   3. A lost commit response keeps the frozen body/key for retry; duplicate
//      clicks never issue duplicate corrections.
//   4. A 409 keeps the draft, clears the stale review and reports the truthful
//      conflict without reloading or writing.
//   5. An owner switch clears the editor/review and late preview/commit
//      callbacks cannot paint or reload under the new owner.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>portfolio correction ui</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-correction-ui'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-correction-ui-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-correction-ui") return "\0virtual:portfolio-correction-ui";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-correction-ui") return HARNESS_SOURCE;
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
import { PortfolioPanel } from "/src/atomic/organisms/PortfolioPanel.tsx";
import { AccountTimezoneProvider } from "/src/services/AccountTimezoneContext.tsx";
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

const INITIAL = {
  "owner-a": {
    assets: [{ id: "asset-a", owner_id: "owner-a", symbol: "VCBA", name: "Tài sản của chủ A", latest_price: 100000, latest_price_at: "2026-12-05T00:00:00Z", version: 7 }],
    positions: [{ asset_id: "asset-a", symbol: "VCBA", name: "Tài sản của chủ A", quantity: "5", cost_basis: 500000, average_cost: 100000, realized_pnl: 0, market_value: 500000, unrealized_pnl: 0, latest_price: 100000, latest_price_at: "2026-12-05T00:00:00Z" }],
    trades: { "asset-a": [{ id: "trade-a-buy", owner_id: "owner-a", asset_id: "asset-a", side: "buy", quantity: "5", unit_price: 100000, fee: 0, occurred_at: "2026-12-01T00:00:00Z" }] },
  },
  "owner-b": {
    assets: [{ id: "asset-b", owner_id: "owner-b", symbol: "HSAB", name: "Tài sản của chủ B", latest_price: 30000, latest_price_at: "2026-12-03T00:00:00Z", version: 2 }],
    positions: [{ asset_id: "asset-b", symbol: "HSAB", name: "Tài sản của chủ B", quantity: "2", cost_basis: 60000, average_cost: 30000, realized_pnl: 0, market_value: 60000, unrealized_pnl: 0, latest_price: 30000, latest_price_at: "2026-12-03T00:00:00Z" }],
    trades: { "asset-b": [{ id: "trade-b-buy", owner_id: "owner-b", asset_id: "asset-b", side: "buy", quantity: "2", unit_price: 30000, fee: 0, occurred_at: "2026-12-03T00:00:00Z" }] },
  },
};

let server = JSON.parse(JSON.stringify(INITIAL));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = { requests: [], pendingSummaries: [], pendingHistories: [], previews: [], commits: [], console: [], mounts: 0, revisions: 0 };

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });
const summaryFor = (ownerID) => {
  const owner = server[ownerID];
  return {
    assets: owner.assets.slice(),
    positions: owner.positions.slice(),
    trades: [],
    total_cost_basis: owner.positions.reduce((sum, position) => sum + position.cost_basis, 0),
    total_market_value: owner.positions.reduce((sum, position) => sum + (position.market_value == null ? 0 : position.market_value), 0),
    total_unrealized_pnl: owner.positions.reduce((sum, position) => sum + (position.unrealized_pnl == null ? 0 : position.unrealized_pnl), 0),
  };
};

window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  const body = typeof init.body === "string" ? init.body : "";
  const idempotencyKey = headers.get("Idempotency-Key");
  state.requests.push({ path: pathName, method: method, auth: auth, body: body, idempotencyKey: idempotencyKey });
  if (pathName === "/api/v1/auth/refresh" && method === "POST") return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  if (pathName === "/api/v1/portfolio/summary" && method === "GET") {
    if (!owner) return json({ error: "unauthorized" }, 401);
    return new Promise((resolve) => { state.pendingSummaries.push({ owner: owner, resolve: resolve, resolved: false }); });
  }
  const tradeMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trades$/);
  if (tradeMatch && method === "GET") {
    if (!owner) return json({ error: "unauthorized" }, 401);
    const assetID = decodeURIComponent(tradeMatch[1]);
    return new Promise((resolve) => { state.pendingHistories.push({ owner: owner, assetID: assetID, resolve: resolve, resolved: false }); });
  }
  const previewMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trade-corrections\/preview$/);
  if (previewMatch && method === "POST") {
    if (!owner) return json({ error: "unauthorized" }, 401);
    const assetID = decodeURIComponent(previewMatch[1]);
    return new Promise((resolve) => { state.previews.push({ owner: owner, assetID: assetID, body: JSON.parse(body || "{}"), idempotencyKey: idempotencyKey, resolve: resolve, resolved: false }); });
  }
  const commitMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trade-corrections$/);
  if (commitMatch && method === "POST") {
    if (!owner) return json({ error: "unauthorized" }, 401);
    const assetID = decodeURIComponent(commitMatch[1]);
    return new Promise((resolve, reject) => { state.commits.push({ owner: owner, assetID: assetID, body: JSON.parse(body || "{}"), idempotencyKey: idempotencyKey, resolve: resolve, reject: reject, resolved: false }); });
  }
  if (!owner) return json({ error: "unauthorized" }, 401);
  return json({ error: "unsupported" }, 404);
};

const takePending = (list, label) => {
  const item = list.find((entry) => !entry.resolved);
  if (!item) throw new Error("no pending " + label);
  item.resolved = true;
  return item;
};

function resolveSummary(ownerID) {
  const item = state.pendingSummaries.find((entry) => !entry.resolved && entry.owner === ownerID);
  if (!item) throw new Error("no pending summary for " + ownerID);
  item.resolved = true;
  item.resolve(json({ data: summaryFor(ownerID) }));
  return true;
}

function resolveHistory(ownerID, assetID) {
  const item = state.pendingHistories.find((entry) => !entry.resolved && entry.owner === ownerID && entry.assetID === assetID);
  if (!item) throw new Error("no pending history for " + ownerID + "/" + assetID);
  item.resolved = true;
  item.resolve(json({ data: (server[ownerID].trades[assetID] || []).slice() }));
  return true;
}

function correctionResult(item, before, after) {
  state.revisions += 1;
  return { revision_id: "revision-" + state.revisions, asset_version: item.body.expected_asset_version + 1, before: before, after: after, affected_trade_ids: ["trade-later-" + item.owner] };
}

function resolvePreview() {
  const item = takePending(state.previews, "preview");
  const position = server[item.owner].positions.find((entry) => entry.asset_id === item.assetID);
  const before = Object.assign({}, position);
  let after;
  if (item.body.operation === "void") {
    after = Object.assign({}, position, { quantity: "0", cost_basis: 0, average_cost: 0, market_value: 0, unrealized_pnl: 0 });
  } else {
    const replacement = item.body.replacement;
    const quantity = Number(replacement.quantity);
    const cost = quantity * replacement.unit_price + (replacement.fee || 0);
    after = Object.assign({}, position, { quantity: replacement.quantity, cost_basis: cost, average_cost: Math.round(cost / quantity), market_value: cost, unrealized_pnl: 0 });
  }
  item.resolve(json({ data: correctionResult(item, before, after) }));
  return true;
}

function resolveCommit() {
  const item = takePending(state.commits, "commit");
  const owner = server[item.owner];
  const position = owner.positions.find((entry) => entry.asset_id === item.assetID);
  const before = Object.assign({}, position);
  let after;
  if (item.body.operation === "void") {
    owner.trades[item.assetID] = [];
    after = Object.assign({}, position, { quantity: "0", cost_basis: 0, average_cost: 0, market_value: 0, unrealized_pnl: 0 });
  } else {
    const replacement = item.body.replacement;
    const trade = (owner.trades[item.assetID] || []).find((entry) => entry.id === item.body.source_trade_id);
    if (trade) Object.assign(trade, { side: replacement.side, quantity: replacement.quantity, unit_price: replacement.unit_price, fee: replacement.fee || 0, occurred_at: replacement.occurred_at });
    const quantity = Number(replacement.quantity);
    const cost = quantity * replacement.unit_price + (replacement.fee || 0);
    after = Object.assign({}, position, { quantity: replacement.quantity, cost_basis: cost, average_cost: Math.round(cost / quantity), market_value: cost, unrealized_pnl: 0 });
  }
  Object.assign(position, after);
  const asset = owner.assets.find((entry) => entry.id === item.assetID);
  if (asset) asset.version = item.body.expected_asset_version + 1;
  item.resolve(json({ data: correctionResult(item, before, after) }));
  return true;
}

function rejectCommitUnknown() {
  const item = takePending(state.commits, "commit");
  item.reject(new Error("Mất kết nối khi xác nhận (fixture)"));
  return true;
}

function failCommitConflict() {
  const item = takePending(state.commits, "commit");
  item.resolve(json({ error: "Phiên bản danh mục đã thay đổi", code: "PORTFOLIO_VERSION_CONFLICT" }, 409));
  return true;
}
function dialog() { return document.querySelector("[role='dialog']"); }
function dialogFieldControl(labelStart) {
  const root = dialog();
  if (!root) return null;
  const label = Array.from(root.querySelectorAll("label")).find((entry) => entry.textContent.trim().indexOf(labelStart) === 0);
  return label ? label.querySelector("select,input,textarea") : null;
}
function setDialogControl(labelStart, value) {
  const control = dialogFieldControl(labelStart);
  if (!control) throw new Error("missing dialog field " + labelStart);
  const prototype = control.tagName === "SELECT" ? HTMLSelectElement.prototype : control.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value").set.call(control, value);
  control.dispatchEvent(new Event(control.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
  return control.value;
}
function dialogControlValue(labelStart) {
  const control = dialogFieldControl(labelStart);
  return control ? control.value : null;
}
function dialogControlDisabled(labelStart) {
  const control = dialogFieldControl(labelStart);
  return control ? control.disabled : null;
}
function dialogButton(label) {
  const root = dialog();
  if (!root) throw new Error("dialog is not open");
  const button = Array.from(root.querySelectorAll("button")).find((entry) => entry.textContent.trim() === label);
  if (!button) throw new Error("missing dialog button " + label);
  return button;
}
function clickDialogButton(label, clicks) {
  const button = dialogButton(label);
  if (button.disabled) return false;
  const count = clicks || 1;
  for (let index = 0; index < count; index += 1) button.click();
  return true;
}
function dialogButtonDisabled(label) { return dialogButton(label).disabled; }
function openCorrection(tradeID, operation) {
  const label = (operation === "void" ? "Hủy giao dịch " : "Sửa giao dịch ") + tradeID;
  const button = document.querySelector("button[aria-label='" + label + "']");
  if (!button) throw new Error("missing row action " + label);
  if (button.disabled) throw new Error("row action is disabled " + label);
  button.click();
  return true;
}
function dialogOpen() { return !!dialog(); }
function dialogText() { const root = dialog(); return root ? root.innerText : ""; }

function Host(props) {
  React.useEffect(() => { state.mounts += 1; }, []);
  return React.createElement(AccountTimezoneProvider, { value: props.timezone }, React.createElement(PortfolioPanel, { ownerID: props.ownerID, refreshKey: props.refreshKey }));
}

let root = null;
let current = { ownerID: "", refreshKey: 0, timezone: "Asia/Ho_Chi_Minh" };

function renderCurrent() {
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(React.createElement(Host, { ownerID: current.ownerID, refreshKey: current.refreshKey, timezone: current.timezone }));
}
function unmount() { if (root) { root.unmount(); root = null; } }
function sessionFor(ownerID) {
  return { token: "token-" + ownerID, user: profile(ownerID), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-" + ownerID, refreshExpiresAt: "2027-06-01T00:00:00Z" };
}
function settlePending(list) {
  for (const item of list.splice(0)) {
    if (!item.resolved) {
      item.resolved = true;
      if (item.reject) item.reject(new Error("reset"));
      else item.resolve(json({ error: "reset" }, 409));
    }
  }
}
async function reset() {
  unmount();
  settlePending(state.pendingSummaries);
  settlePending(state.pendingHistories);
  settlePending(state.previews);
  settlePending(state.commits);
  clearSession();
  server = JSON.parse(JSON.stringify(INITIAL));
  state.requests = [];
  state.pendingSummaries = [];
  state.pendingHistories = [];
  state.previews = [];
  state.commits = [];
  state.mounts = 0;
  state.revisions = 0;
  state.console.length = 0;
  document.getElementById("root").innerHTML = "";
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  return true;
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
function setTimezone(timezone) {
  current.timezone = timezone;
  renderCurrent();
  return current.timezone;
}
function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}
function requestSummary() { return state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth); }
function previewDetails() { return state.previews.map((entry) => ({ body: entry.body, idempotencyKey: entry.idempotencyKey, assetID: entry.assetID }));
}
function commitDetails() { return state.commits.map((entry) => ({ body: entry.body, idempotencyKey: entry.idempotencyKey, assetID: entry.assetID }));
}
function pendingPreviewCount() { return state.previews.filter((entry) => !entry.resolved).length; }
function pendingCommitCount() { return state.commits.filter((entry) => !entry.resolved).length; }
function pendingSummaryOwners() { return state.pendingSummaries.filter((entry) => !entry.resolved).map((entry) => entry.owner); }
function pendingHistoryKeys() { return state.pendingHistories.filter((entry) => !entry.resolved).map((entry) => entry.owner + ":" + entry.assetID); }

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  setTimezone: setTimezone,
  resolveSummary: resolveSummary,
  resolveHistory: resolveHistory,
  resolvePreview: resolvePreview,
  resolveCommit: resolveCommit,
  rejectCommitUnknown: rejectCommitUnknown,
  failCommitConflict: failCommitConflict,
  openCorrection: openCorrection,
  setDialogControl: setDialogControl,
  dialogControlValue: dialogControlValue,
  dialogControlDisabled: dialogControlDisabled,
  clickDialogButton: clickDialogButton,
  dialogButtonDisabled: dialogButtonDisabled,
  dialogOpen: dialogOpen,
  dialogText: dialogText,
  pendingSummaryOwners: pendingSummaryOwners,
  pendingHistoryKeys: pendingHistoryKeys,
  pendingPreviewCount: pendingPreviewCount,
  pendingCommitCount: pendingCommitCount,
  previewDetails: previewDetails,
  commitDetails: commitDetails,
  requestSummary: requestSummary,
  sessionOwner: sessionOwner,
  mounts: () => state.mounts,
  text: () => document.body.innerText,
  consoleEntries: () => state.console.slice(),
};
`;
let viteServer;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const dialogText = () => evaluate("window.__h.dialogText()");
const requests = () => evaluate("window.__h.requestSummary()");
const previews = () => evaluate("window.__h.previewDetails()");
const commits = () => evaluate("window.__h.commitDetails()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForDialogText = (needle, label, timeout = 15_000) => waitFor(async () => (await dialogText()).includes(needle), label, timeout);
const waitForPendingSummary = (ownerID) => waitFor(async () => (await evaluate("window.__h.pendingSummaryOwners()")).includes(ownerID), `summary GET for ${ownerID}`);
const waitForPendingHistory = (ownerID, assetID) => waitFor(async () => (await evaluate("window.__h.pendingHistoryKeys()")).includes(`${ownerID}:${assetID}`), `history GET for ${ownerID}/${assetID}`);
const waitForPendingPreview = () => waitFor(async () => (await evaluate("window.__h.pendingPreviewCount()")) === 1, "the deferred preview POST");
const waitForPendingCommit = (count = 1) => waitFor(async () => (await evaluate("window.__h.pendingCommitCount()")) === count, `the deferred commit POST (${count})`);

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

const mountLoaded = async (ownerID, assetID) => {
  await evaluate(`window.__h.mount(${JSON.stringify(ownerID)})`);
  await waitForPendingSummary(ownerID);
  await evaluate(`window.__h.resolveSummary(${JSON.stringify(ownerID)})`);
  await waitForPendingHistory(ownerID, assetID);
  await evaluate(`window.__h.resolveHistory(${JSON.stringify(ownerID)}, ${JSON.stringify(assetID)})`);
  await waitForText(assetID === "asset-a" ? "VCBA" : "HSAB", `${ownerID}'s asset`);
};

const reloadAfterCommit = async (ownerID, assetID) => {
  await waitForPendingSummary(ownerID);
  await evaluate(`window.__h.resolveSummary(${JSON.stringify(ownerID)})`);
  await waitForPendingHistory(ownerID, assetID);
  await evaluate(`window.__h.resolveHistory(${JSON.stringify(ownerID)}, ${JSON.stringify(assetID)})`);
};

test("PortfolioPanel trade correction: real Chromium against the real component", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-portfolio-correction-ui-"));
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
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the correction harness to load");
    await t.test("a changed trade date resolves to noon in the authenticated account timezone, not the browser timezone", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      assert.equal(await evaluate(`window.__h.setTimezone("Pacific/Honolulu")`), "Pacific/Honolulu");
      await waitForText("30/11/2026", "the source row re-rendered in the account timezone");
      await evaluate(`window.__h.openCorrection("trade-a-buy", "replace")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "the replace editor");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Ngày")`), "2026-11-30", "the source date prefill uses the account timezone");
      await evaluate(`window.__h.setDialogControl("Lý do", "Đổi ngày giao dịch")`);
      await evaluate(`window.__h.setDialogControl("Ngày", "2026-12-20")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitForPendingPreview();
      const body = (await previews())[0].body;
      assert.ok(body.replacement, "a changed date still sends explicit replacement fields");
      assert.equal(
        body.replacement.occurred_at,
        "2026-12-20T22:00:00.000Z",
        "noon on 2026-12-20 in Pacific/Honolulu (UTC-10) must be sent, regardless of the headless browser timezone",
      );
      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "the timezone review");
      await evaluate(`window.__h.clickDialogButton("Đóng")`);
      await waitFor(async () => !(await evaluate("window.__h.dialogOpen()")), "the editor to close after the timezone review");
      await assertCleanConsole("account timezone occurred_at");
    });

    await t.test("replace: prefilled source, read-only preview with the exact body, edits invalidate review, confirm sends one frozen body/key then reloads", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      assert.ok((await text()).includes("1 giao dịch"), "owner A starts with one history row");

      await evaluate(`window.__h.openCorrection("trade-a-buy", "replace")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "the replace editor");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Khối lượng")`), "5", "source quantity is prefilled");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Giá đơn vị")`), "100000", "source unit price is prefilled");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Phí")`), "0", "source fee is prefilled");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Loại")`), "buy", "source side is prefilled");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Ngày")`), "2026-12-01", "source date is prefilled in the account timezone");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xác nhận sửa")`), true, "confirmation is impossible before review");

      await evaluate(`window.__h.setDialogControl("Lý do", "Sửa giá ghi nhận")`);
      await evaluate(`window.__h.setDialogControl("Khối lượng", "6")`);
      assert.equal(await evaluate(`window.__h.clickDialogButton("Xem thay đổi", 3)`), true);
      await waitForPendingPreview();
      assert.equal((await previews()).length, 1, "three rapid preview clicks issue exactly one read-only request");
      assert.equal((await commits()).length, 0, "review must not write a revision before confirmation");

      const firstPreview = (await previews())[0];
      assert.deepEqual(firstPreview.body, {
        source_trade_id: "trade-a-buy",
        expected_asset_version: 7,
        operation: "replace",
        reason: "Sửa giá ghi nhận",
        replacement: { side: "buy", quantity: "6", unit_price: 100000, fee: 0, occurred_at: "2026-12-01T00:00:00Z" },
      }, "preview sends the source id, current asset version, operation, reason and explicit replacement fields");
      assert.equal(firstPreview.idempotencyKey, null, "preview never reserves an idempotency receipt");
      let reqs = await requests();
      assert.ok(reqs.includes("POST /api/v1/portfolio/assets/asset-a/trade-corrections/preview Bearer token-owner-a"));
      assert.ok(!reqs.some((entry) => entry.startsWith("POST /api/v1/portfolio/assets/asset-a/trade-corrections ")), "no commit fired before confirmation");
      assert.ok(!reqs.some((entry) => /wallet|budget|jar/i.test(entry)), "correction never touches wallet, budget or jar routes");

      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "the reviewed position delta");
      let body = await dialogText();
      assert.ok(body.includes("5 → 6"), "review shows before/after quantity");
      assert.ok(body.includes("+1"), "review shows the quantity delta");
      assert.ok(body.includes("500.000 đ → 600.000 đ"), "review shows before/after cost basis");
      assert.ok(body.includes("+100.000 đ"), "review shows the cost-basis delta");
      assert.ok(body.includes("Phiên bản danh mục: 7 → 8"), "review shows the asset version transition");
      assert.ok(body.includes("trade-later-owner-a"), "review lists affected trade ids");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xác nhận sửa")`), false, "confirmation unlocks only after review");

      // Editing the reviewed body must invalidate the preview before any commit.
      await evaluate(`window.__h.setDialogControl("Khối lượng", "7")`);
      await waitFor(async () => !(await dialogText()).includes("Xem trước thay đổi"), "the review to be invalidated by an edit");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xác nhận sửa")`), true, "an edited draft cannot be confirmed with the stale review");

      await evaluate(`window.__h.setDialogControl("Khối lượng", "6")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitFor(async () => (await evaluate("window.__h.pendingPreviewCount()")) === 1, "the second deferred preview");
      assert.equal((await previews()).length, 2, "re-review issues a new read-only preview");
      assert.deepEqual((await previews())[1].body.replacement.quantity, "6");
      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "the second review");

      assert.equal(await evaluate(`window.__h.clickDialogButton("Xác nhận sửa", 3)`), true);
      await waitForPendingCommit();
      assert.equal((await commits()).length, 1, "three rapid confirmation clicks issue exactly one commit");
      const commit = (await commits())[0];
      assert.deepEqual(commit.body, (await previews())[1].body, "commit repeats the exact reviewed body");
      assert.ok(typeof commit.idempotencyKey === "string" && commit.idempotencyKey.length > 0, "commit carries one stable non-empty Idempotency-Key");
      reqs = await requests();
      assert.ok(reqs.includes("POST /api/v1/portfolio/assets/asset-a/trade-corrections Bearer token-owner-a"));

      await evaluate("window.__h.resolveCommit()");
      await reloadAfterCommit("owner-a", "asset-a");
      await waitFor(async () => !(await evaluate("window.__h.dialogOpen()")), "the editor to close after a successful commit");
      await waitForText("Mua 6", "the corrected history row after readback");
      body = await text();
      assert.ok(body.includes("Đơn giá 100.000 đ · Phí 0 đ"), "the corrected row reads back its replacement fields");
      assert.ok(body.includes("600.000 đ"), "the refreshed total cost basis reads back");
      reqs = await requests();
      assert.equal(reqs.filter((entry) => entry.startsWith("GET /api/v1/portfolio/summary")).length, 2, "a successful commit reloads the summary");
      assert.equal(reqs.filter((entry) => entry.startsWith("GET /api/v1/portfolio/assets/asset-a/trades")).length, 2, "a successful commit reloads the history");
      assert.equal(reqs.filter((entry) => entry.startsWith("POST /api/v1/portfolio/assets/asset-a/trade-corrections ")).length, 1, "the revision was written once");
      assert.ok(!reqs.some((entry) => /wallet|budget|jar/i.test(entry)), "the correction never creates a wallet ledger entry");
      await assertCleanConsole("replace correction");
    });
    await t.test("void: reason is required, preview sends no replacement and the committed reversal reloads an empty position", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      await evaluate(`window.__h.openCorrection("trade-a-buy", "void")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "the void editor");
      assert.ok((await evaluate("window.__h.dialogText()")).includes("Hủy giao dịch"), "the void editor is titled as a cancellation");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Khối lượng")`), null, "void does not expose replacement fields");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xem thay đổi")`), true, "void review requires a reason");
      assert.equal(await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`), false);
      await sleep(150);
      assert.equal(await evaluate("window.__h.pendingPreviewCount()"), 0, "no preview request is sent without a reason");

      await evaluate(`window.__h.setDialogControl("Lý do", "Ghi nhầm giao dịch")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitForPendingPreview();
      const preview = (await previews())[0];
      assert.deepEqual(preview.body, { source_trade_id: "trade-a-buy", expected_asset_version: 7, operation: "void", reason: "Ghi nhầm giao dịch" }, "void sends no replacement fields");
      assert.equal("replacement" in preview.body, false, "void must not encode an implicit reversal replacement");
      assert.equal(preview.idempotencyKey, null, "void preview stays keyless");
      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "the void review");
      const reviewed = await dialogText();
      assert.ok(reviewed.includes("5 → 0"), "void review shows the quantity removal");
      assert.ok(reviewed.includes("-5"), "void review shows the negative quantity delta");
      assert.ok(reviewed.includes("500.000 đ → 0 đ"), "void review shows the cost-basis removal");
      assert.ok(reviewed.includes("-500.000 đ"), "void review shows the negative cost delta");

      await evaluate(`window.__h.clickDialogButton("Xác nhận sửa")`);
      await waitForPendingCommit();
      assert.deepEqual((await commits())[0].body, preview.body, "void commit repeats the reviewed body verbatim");
      const voidKey = (await commits())[0].idempotencyKey;
      assert.ok(typeof voidKey === "string" && voidKey.length > 0, "void commit carries its own idempotency key");
      await evaluate("window.__h.resolveCommit()");
      await reloadAfterCommit("owner-a", "asset-a");
      await waitFor(async () => !(await evaluate("window.__h.dialogOpen()")), "the void editor to close");
      await waitForText("Chưa có giao dịch.", "the emptied history after void");
      assert.ok((await text()).includes("0 đ"), "the voided position and cost basis read back as zero");
      const reqs = await requests();
      assert.equal(reqs.filter((entry) => entry.startsWith("POST /api/v1/portfolio/assets/asset-a/trade-corrections ")).length, 1, "void writes exactly one revision");
      assert.ok(!reqs.some((entry) => /wallet|budget|jar/i.test(entry)), "void creates no wallet entry");
      await assertCleanConsole("void correction");
    });

    await t.test("a lost commit response keeps the frozen body and key for retry; repeated clicks never duplicate the request", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      await evaluate(`window.__h.openCorrection("trade-a-buy", "replace")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "the replace editor");
      await evaluate(`window.__h.setDialogControl("Lý do", "Sửa khối lượng")`);
      await evaluate(`window.__h.setDialogControl("Khối lượng", "6")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitForPendingPreview();
      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "the review before the lost response");

      assert.equal(await evaluate(`window.__h.clickDialogButton("Xác nhận sửa", 3)`), true);
      await waitForPendingCommit();
      assert.equal((await commits()).length, 1, "three clicks in one tick issue one commit");
      await evaluate("window.__h.rejectCommitUnknown()");
      await waitForDialogText("Không nhận được phản hồi chắc chắn từ máy chủ", "the ambiguous-write warning");
      assert.equal(await evaluate("window.__h.dialogOpen()"), true, "an ambiguous commit keeps the editor open");
      assert.ok((await dialogText()).includes("Xem trước thay đổi"), "the reviewed body stays visible for retry");
      assert.equal(await evaluate(`window.__h.dialogControlDisabled("Khối lượng")`), true, "an ambiguous commit freezes the reviewed fields");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xem thay đổi")`), true, "an ambiguous commit cannot be re-previewed under a new identity");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xác nhận sửa")`), false, "the same confirmation is available for retry");
      assert.ok((await dialogText()).includes("Không thể đóng trình sửa"), "the notice explains that the editor must stay open until the retry resolves");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Đóng")`), true, "the dismiss control is blocked while the retry identity is frozen");
      assert.equal(await evaluate(`window.__h.clickDialogButton("Đóng")`), false);
      await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await sleep(150);
      assert.equal(await evaluate("window.__h.dialogOpen()"), true, "neither the close control nor Escape can discard the frozen retry");
      assert.equal((await commits()).length, 1, "a blocked dismissal sends no request and drops nothing");

      await evaluate(`window.__h.clickDialogButton("Xác nhận sửa")`);
      await waitFor(async () => (await evaluate("window.__h.pendingCommitCount()")) === 1, "the retried commit");
      const attempts = await commits();
      assert.equal(attempts.length, 2, "the retry is a second request only after the first truly settled");
      assert.deepEqual(attempts[1].body, attempts[0].body, "retry resends the exact frozen body");
      assert.equal(attempts[1].idempotencyKey, attempts[0].idempotencyKey, "retry reuses the exact frozen Idempotency-Key");
      assert.ok(attempts[0].idempotencyKey.length > 0);

      await evaluate("window.__h.resolveCommit()");
      await reloadAfterCommit("owner-a", "asset-a");
      await waitFor(async () => !(await evaluate("window.__h.dialogOpen()")), "the editor to close after the keyed retry succeeds");
      await waitForText("Mua 6", "the retried correction after readback");
      await assertCleanConsole("ambiguous commit retry");
    });
    await t.test("a 409 keeps the draft, drops the stale review, reports the truthful conflict and never reloads or writes", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      await evaluate(`window.__h.openCorrection("trade-a-buy", "replace")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "the replace editor");
      await evaluate(`window.__h.setDialogControl("Lý do", "Sửa khối lượng")`);
      await evaluate(`window.__h.setDialogControl("Khối lượng", "6")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitForPendingPreview();
      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "the review before the conflict");

      await evaluate(`window.__h.clickDialogButton("Xác nhận sửa")`);
      await waitForPendingCommit();
      await evaluate("window.__h.failCommitConflict()");
      await waitForDialogText("Xung đột phiên bản (409)", "the truthful version conflict");
      const body = await dialogText();
      assert.ok(body.includes("Phiên bản danh mục đã thay đổi"), "the server conflict message is shown unchanged");
      assert.ok(body.includes("Bản nháp vẫn được giữ"), "the conflict explains that the draft is retained");
      assert.equal(await evaluate("window.__h.dialogOpen()"), true, "a conflict keeps the editor open");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Khối lượng")`), "6", "the edited draft survives the conflict");
      assert.equal(await evaluate(`window.__h.dialogControlValue("Lý do")`), "Sửa khối lượng", "the rationale survives the conflict");
      assert.ok(!body.includes("Xem trước thay đổi"), "the stale review is no longer confirmable");
      assert.equal(await evaluate(`window.__h.dialogButtonDisabled("Xác nhận sửa")`), true, "confirmation is blocked until a fresh review");

      const reqs = await requests();
      assert.equal((await commits()).length, 1, "the conflict is not retried automatically");
      assert.equal(reqs.filter((entry) => entry.startsWith("GET /api/v1/portfolio/summary")).length, 1, "a conflict does not reload the summary");
      assert.equal(reqs.filter((entry) => entry.startsWith("GET /api/v1/portfolio/assets/asset-a/trades")).length, 1, "a conflict does not reload the history");
      assert.ok(!(await text()).includes("Mua 6"), "nothing was committed by the rejected request");
      assert.ok(!reqs.some((entry) => /wallet|budget|jar/i.test(entry)), "a conflict writes no ledger entry");
      await assertCleanConsole("409 conflict");
    });

    await t.test("an owner switch clears the editor and a late preview response cannot paint under the new owner", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      await evaluate(`window.__h.openCorrection("trade-a-buy", "replace")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "owner A's correction editor");
      await evaluate(`window.__h.setDialogControl("Lý do", "Sửa giá của A")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitForPendingPreview();

      await evaluate(`window.__h.switchOwner("owner-b")`);
      await waitForPendingSummary("owner-b");
      assert.equal(await evaluate("window.__h.dialogOpen()"), false, "the owner switch immediately clears the old editor");
      await evaluate(`window.__h.resolveSummary("owner-b")`);
      await waitForPendingHistory("owner-b", "asset-b");
      await evaluate(`window.__h.resolveHistory("owner-b", "asset-b")`);
      await waitForText("HSAB", "owner B's asset");

      // The abandoned owner-A preview settles last.
      await evaluate("window.__h.resolvePreview()");
      await sleep(300);
      assert.equal(await evaluate("window.__h.dialogOpen()"), false, "the late owner-A preview cannot reopen a review");
      const body = await text();
      assert.ok(body.includes("HSAB"), "owner B's asset survives the late preview");
      assert.ok(!body.includes("VCBA"), "owner A's asset never reaches owner B");
      assert.ok(!body.includes("Xem trước thay đổi"), "the late preview cannot paint its review");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late response cannot change the stored owner");
      await assertCleanConsole("owner switch with a pending preview");
    });

    await t.test("an owner switch during a pending commit leaves the new owner untouched; the late success neither paints nor reloads", async () => {
      await evaluate("window.__h.reset()");
      await mountLoaded("owner-a", "asset-a");
      await evaluate(`window.__h.openCorrection("trade-a-buy", "replace")`);
      await waitFor(async () => await evaluate("window.__h.dialogOpen()"), "owner A's correction editor");
      await evaluate(`window.__h.setDialogControl("Lý do", "Sửa khối lượng của A")`);
      await evaluate(`window.__h.setDialogControl("Khối lượng", "6")`);
      await evaluate(`window.__h.clickDialogButton("Xem thay đổi")`);
      await waitForPendingPreview();
      await evaluate("window.__h.resolvePreview()");
      await waitForDialogText("Xem trước thay đổi", "owner A's review");
      await evaluate(`window.__h.clickDialogButton("Xác nhận sửa")`);
      await waitForPendingCommit();

      await evaluate(`window.__h.switchOwner("owner-b")`);
      await waitForPendingSummary("owner-b");
      assert.equal(await evaluate("window.__h.dialogOpen()"), false, "the owner switch clears owner A's pending editor");
      await evaluate(`window.__h.resolveSummary("owner-b")`);
      await waitForPendingHistory("owner-b", "asset-b");
      await evaluate(`window.__h.resolveHistory("owner-b", "asset-b")`);
      await waitForText("HSAB", "owner B's asset");
      const beforeLate = await requests();

      // Owner A's commit settles while owner B is painted.
      await evaluate("window.__h.resolveCommit()");
      await sleep(400);
      const afterLate = await requests();
      assert.equal(
        afterLate.filter((entry) => entry.startsWith("GET /api/v1/portfolio/summary")).length,
        beforeLate.filter((entry) => entry.startsWith("GET /api/v1/portfolio/summary")).length,
        "the late owner-A commit must not trigger a reload",
      );
      assert.equal(await evaluate("window.__h.dialogOpen()"), false, "the late commit cannot reopen or close a new editor");
      const body = await text();
      assert.ok(body.includes("HSAB"), "owner B's asset remains");
      assert.ok(!body.includes("Mua 6"), "owner A's late committed correction never reaches owner B");
      assert.ok(!body.includes("VCBA"), "owner A's asset never reaches owner B");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the late commit cannot change the stored owner");
      await assertCleanConsole("owner switch with a pending commit");
    });



  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise((resolve) => chrome.once("exit", resolve));
    }
    await viteServer?.close();
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
});
