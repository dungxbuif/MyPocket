// Web portfolio trade-create + optional wallet-settlement acceptance proof.
//
// Real browser test: Vite serves the production `PortfolioPanel` React
// component (effects and production Tailwind stylesheet included) in a
// disposable headless Chromium profile at a 375px mobile viewport; the only
// seam is `window.fetch`, mocked at the browser boundary with an owner-scoped,
// mutable fixture API.
//
// Proven scenarios:
//   1. Portfolio-only creation stays independent of wallets: one POST, no
//      settlement member, no wallet/category reads, positive quantity, and the
//      occurred instant is account-local noon (America/New_York -> 17:00Z),
//      never browser-local noon.
//   2. Opt-in buy settlement lazily loads owner-scoped wallets/categories,
//      offers only non-credit VND wallets, filters categories by direction,
//      active flag and wallet restriction, exposes both report toggles and
//      sends the exact backend `settlement` object. Three synchronous clicks
//      send one POST; confirmed success resets the opt-in editor.
//   3. A zero fee omits `fee_category_id` and hides the fee category control.
//   4. A sell switches the principal category direction to income.
//   5. An ambiguous 5xx keeps the draft and replays the exact frozen body/key
//      including settlement; an edit invalidates the key.
//   6. A definitive 409 never claims success, keeps the draft and starts a new
//      retry identity.
//   7. Option loading error/empty wallet/no applicable category states are
//      truthful and keep create disabled; retry recovers.
//   8. Owner switch clears settlement state; a late write or late option
//      response from the previous owner cannot paint or reload the new owner,
//      whose own options load under its bearer.
//   9. Quantity precision/positivity and safe-integer VND price/fee are
//      rejected before any write.
//  10. The settled trade surface fits 375px and existing asset creation plus
//      the unit/source editor stay reachable.
//  11. A held trade POST disables every trade/settlement control and rejects
//      same-tick or synthetic edits, so the frozen body/key and the on-screen
//      draft stay stable through an ambiguous retry and a confirmed clear.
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

const PROFILE_PREFIX = "mypocket-portfolio-trade-settlement-";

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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>portfolio trade settlement</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-trade-settlement'></script></body></html>`;

const harnessPlugin = {
  name: "portfolio-trade-settlement-harness",
  resolveId(id) {
    if (id === "virtual:portfolio-trade-settlement") return "\0virtual:portfolio-trade-settlement";
    return null;
  },
  load(id) {
    if (id === "\0virtual:portfolio-trade-settlement") return HARNESS_SOURCE;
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

const TOKEN_PREFIX = "Bearer token-";
const EMPTY_SUMMARY = { assets: [], positions: [], trades: [], total_cost_basis: 0 };
const TIMEZONE = "America/New_York";

const profile = (id) => ({
  id: id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: TIMEZONE,
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const INITIAL = {
  "owner-a": {
    assets: [
      { id: "asset-a", owner_id: "owner-a", symbol: "VCBA", name: "Tài sản A", latest_price: 100000, latest_price_at: "2026-12-05T00:00:00Z" },
    ],
    positions: [
      { asset_id: "asset-a", symbol: "VCBA", name: "Tài sản A", quantity: "3", cost_basis: 300000, average_cost: 100000, realized_pnl: 0, market_value: 300000, unrealized_pnl: 0, latest_price: 100000, latest_price_at: "2026-12-05T00:00:00Z" },
    ],
    trades: { "asset-a": [] },
    wallets: [
      { id: "wallet-cash", name: "Ví tiền mặt A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
      { id: "wallet-bank", name: "Ví ngân hàng A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
      { id: "wallet-usd", name: "Ví USD A", type: "basic", currency: "USD", opening_balance: 0, current_balance: 0, is_in_total: true },
      { id: "wallet-credit", name: "Thẻ tín dụng A", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true, credit_limit: 10000000, available_credit: 10000000 },
      { id: "wallet-goal", name: "Ví mục tiêu A", type: "goal", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: false },
    ],
    categories: [
      { id: "cat-buy-cash", owner_id: "owner-a", kind: "expense", name: "Mua tài sản tiền mặt", icon_key: "x", is_system: false, is_active: true, wallet_ids: ["wallet-cash"] },
      { id: "cat-buy-bank", owner_id: "owner-a", kind: "expense", name: "Mua tài sản ngân hàng", icon_key: "x", is_system: false, is_active: true, wallet_ids: ["wallet-bank"] },
      { id: "cat-buy-hidden", owner_id: "owner-a", kind: "expense", name: "Mua tài sản đã ẩn", icon_key: "x", is_system: false, is_active: false, wallet_ids: [] },
      { id: "cat-sell-cash", owner_id: "owner-a", kind: "income", name: "Bán tài sản tiền mặt", icon_key: "x", is_system: false, is_active: true, wallet_ids: ["wallet-cash"] },
      { id: "cat-sell-all", owner_id: "owner-a", kind: "income", name: "Bán tài sản chung", icon_key: "x", is_system: false, is_active: true, wallet_ids: [] },
      { id: "cat-sell-hidden", owner_id: "owner-a", kind: "income", name: "Bán tài sản đã ẩn", icon_key: "x", is_system: false, is_active: false, wallet_ids: [] },
      { id: "cat-fee-cash", owner_id: "owner-a", kind: "expense", name: "Phí tiền mặt", icon_key: "x", is_system: false, is_active: true, wallet_ids: ["wallet-cash"] },
      { id: "cat-fee-bank", owner_id: "owner-a", kind: "expense", name: "Phí ngân hàng", icon_key: "x", is_system: false, is_active: true, wallet_ids: ["wallet-bank"] },
      { id: "cat-fee-all", owner_id: "owner-a", kind: "expense", name: "Phí chung", icon_key: "x", is_system: false, is_active: true, wallet_ids: [] },
      { id: "cat-fee-hidden", owner_id: "owner-a", kind: "expense", name: "Phí đã ẩn", icon_key: "x", is_system: false, is_active: false, wallet_ids: [] },
    ],
  },
  "owner-b": {
    assets: [
      { id: "asset-b", owner_id: "owner-b", symbol: "HSAB", name: "Tài sản B", latest_price: 30000, latest_price_at: "2026-12-03T00:00:00Z" },
    ],
    positions: [
      { asset_id: "asset-b", symbol: "HSAB", name: "Tài sản B", quantity: "2", cost_basis: 60000, average_cost: 30000, realized_pnl: 0, market_value: 60000, unrealized_pnl: 0, latest_price: 30000, latest_price_at: "2026-12-03T00:00:00Z" },
    ],
    trades: { "asset-b": [] },
    wallets: [
      { id: "wallet-b-bank", name: "Ví B ngân hàng", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
      { id: "wallet-b-credit", name: "Thẻ B", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true, credit_limit: 5000000, available_credit: 5000000 },
    ],
    categories: [
      { id: "cat-b-buy", owner_id: "owner-b", kind: "expense", name: "Mua B", icon_key: "x", is_system: false, is_active: true, wallet_ids: [] },
      { id: "cat-b-sell", owner_id: "owner-b", kind: "income", name: "Bán B", icon_key: "x", is_system: false, is_active: true, wallet_ids: [] },
    ],
  },
};

let server = JSON.parse(JSON.stringify(INITIAL));
let optionsMode = "ok";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = {
  requests: [],
  pendingSummaries: [],
  pendingHistories: [],
  pendingTrades: [],
  pendingOptions: [],
  console: [],
  mounts: 0,
  nextTradeID: 0,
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
  if (pathName === "/api/v1/wallets" || pathName === "/api/v1/categories") {
    const kind = pathName === "/api/v1/wallets" ? "wallets" : "categories";
    if (optionsMode === "pending") {
      return new Promise(function (resolve) { state.pendingOptions.push({ owner: owner, kind: kind, resolve: resolve, resolved: false }); });
    }
    if (optionsMode === "fail") return json({ error: "Không thể tải ví (fixture)" }, 500);
    const items = optionsMode === "emptyWallets" && kind === "wallets" ? [] : server[owner][kind];
    return json({ data: items });
  }
  const tradeMatch = pathName.match(/^\/api\/v1\/portfolio\/assets\/([^/]+)\/trades$/);
  if (tradeMatch && method === "GET") {
    const assetID = decodeURIComponent(tradeMatch[1]);
    return new Promise(function (resolve) { state.pendingHistories.push({ owner: owner, assetID: assetID, resolve: resolve, resolved: false }); });
  }
  if (tradeMatch && method === "POST") {
    const assetID = decodeURIComponent(tradeMatch[1]);
    return new Promise(function (resolve) {
      state.pendingTrades.push({
        owner: owner,
        assetID: assetID,
        key: headers.get("Idempotency-Key") || "",
        body: JSON.parse(init.body || "{}"),
        resolve: resolve,
        resolved: false,
      });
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

function resolveHistories(ownerID) {
  const items = state.pendingHistories.filter(function (entry) { return !entry.resolved && entry.owner === ownerID; });
  for (const item of items) {
    item.resolved = true;
    item.resolve(json({ data: (server[ownerID].trades[item.assetID] || []).slice() }));
  }
  return items.length;
}

function resolveTrade(ownerID, status, payload) {
  const item = takePending(state.pendingTrades, function (entry) { return entry.owner === ownerID; });
  if (status === 201) {
    state.nextTradeID += 1;
    const trade = Object.assign({ id: "trade-new-" + state.nextTradeID, owner_id: ownerID, asset_id: item.assetID }, item.body);
    if (!server[ownerID].trades[item.assetID]) server[ownerID].trades[item.assetID] = [];
    server[ownerID].trades[item.assetID].push(trade);
    item.resolve(json({ data: trade }, 201));
  } else {
    item.resolve(json(payload ?? { error: "fixture failure" }, status));
  }
  return true;
}

function resolvePendingOptions(ownerID) {
  const items = state.pendingOptions.filter(function (entry) { return !entry.resolved && entry.owner === ownerID; });
  for (const item of items) {
    item.resolved = true;
    item.resolve(json({ data: server[ownerID][item.kind] }));
  }
  return items.length;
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
  if (values.assetID !== undefined) setControl("Tài sản", values.assetID);
  if (values.side !== undefined) setControl("Loại", values.side);
  if (values.quantity !== undefined) setControl("Khối lượng", values.quantity);
  if (values.unitPrice !== undefined) setControl("Giá đơn vị", values.unitPrice);
  if (values.fee !== undefined) setControl("Phí", values.fee);
  if (values.occurredAt !== undefined) setControl("Ngày", values.occurredAt);
  return true;
}

function setSwitch(label, checked) {
  const input = document.querySelector("input[role='switch'][aria-label='" + label + "']");
  if (!input) throw new Error("missing switch " + label);
  if (input.checked !== checked) input.click();
  return input.checked;
}

function switchChecked(label) {
  const input = document.querySelector("input[role='switch'][aria-label='" + label + "']");
  if (!input) throw new Error("missing switch " + label);
  return input.checked;
}

function hasSelect(label) {
  return document.querySelector("select[aria-label='" + label + "']") !== null;
}

function hasSwitch(label) {
  return document.querySelector("input[role='switch'][aria-label='" + label + "']") !== null;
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

function selectOptionTexts(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) return [];
  return Array.from(select.options).map(function (option) { return option.textContent; });
}

function selectValue(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) throw new Error("missing select " + label);
  return select.value;
}

function selectDisabled(label) {
  const select = document.querySelector("select[aria-label='" + label + "']");
  if (!select) throw new Error("missing select " + label);
  return select.disabled;
}

function controlDisabled(labelStart) {
  return fieldControl(labelStart).disabled;
}

function switchDisabled(label) {
  const input = document.querySelector("input[role='switch'][aria-label='" + label + "']");
  if (!input) throw new Error("missing switch " + label);
  return input.disabled;
}

function buttonByText(label) {
  const button = Array.from(document.querySelectorAll("button")).find(function (entry) { return entry.textContent.trim() === label; });
  if (!button) throw new Error("missing button " + label);
  return button;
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

function ariaDisabled(label) {
  const button = document.querySelector("button[aria-label='" + label + "']");
  if (!button) throw new Error("missing aria button " + label);
  return button.disabled;
}

function rectOf(element) {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, width: rect.width, top: rect.top, bottom: rect.bottom };
}

function settlementLayout() {
  const selectors = [
    "select[aria-label='Ví VND']",
    "select[aria-label='Danh mục vốn mua']",
    "select[aria-label='Danh mục phí']",
    "input[role='switch'][aria-label='Tính dòng vốn vào báo cáo']",
    "input[role='switch'][aria-label='Tính phí vào báo cáo']",
  ];
  const controls = selectors.map(function (selector) {
    const element = document.querySelector(selector);
    return element ? { label: selector, rect: rectOf(element) } : { label: selector, missing: true };
  });
  controls.push({ label: "Lưu giao dịch", rect: rectOf(buttonByText("Lưu giao dịch")) });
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
  settlePending(state.pendingHistories, function () { return json({ data: [] }); });
  settlePending(state.pendingTrades, function () { return json({ error: "reset" }, 409); });
  settlePending(state.pendingOptions, function () { return json({ data: [] }); });
  clearSession();
  server = JSON.parse(JSON.stringify(INITIAL));
  optionsMode = "ok";
  state.requests = [];
  state.pendingSummaries = [];
  state.pendingHistories = [];
  state.pendingTrades = [];
  state.pendingOptions = [];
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

function Host(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  return React.createElement(AccountTimezoneProvider, { value: TIMEZONE }, React.createElement(PortfolioPanel, { ownerID: props.ownerID, refreshKey: props.refreshKey }));
}

let root = null;
let current = { ownerID: "", refreshKey: 0 };

function renderCurrent() {
  const element = React.createElement(Host, { ownerID: current.ownerID, refreshKey: current.refreshKey });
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
  current = { ownerID: ownerID, refreshKey: 0 };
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

function setOptionsMode(mode) {
  optionsMode = mode;
  return true;
}

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  unmount: unmount,
  resolveSummary: resolveSummary,
  resolveHistories: resolveHistories,
  resolveTrade: resolveTrade,
  resolvePendingOptions: resolvePendingOptions,
  setOptionsMode: setOptionsMode,
  pendingSummaryOwners: function () { return pendingOwners(state.pendingSummaries); },
  pendingHistoryKeys: function () { return state.pendingHistories.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.owner + ":" + entry.assetID; }); },
  pendingTrades: function () { return state.pendingTrades.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return { owner: entry.owner, assetID: entry.assetID, key: entry.key, body: entry.body }; }); },
  pendingOptionOwners: function () { return pendingOwners(state.pendingOptions); },
  fillTrade: fillTrade,
  dialogOpen: dialogOpen,
  openTradeSheet: openTradeSheet,
  setControl: setControl,
  controlValue: function (labelStart) { return fieldControl(labelStart).value; },
  setSwitch: setSwitch,
  switchChecked: switchChecked,
  hasSelect: hasSelect,
  hasSwitch: hasSwitch,
  setSelect: setSelect,
  selectOptions: selectOptions,
  selectOptionTexts: selectOptionTexts,
  selectValue: selectValue,
  selectDisabled: selectDisabled,
  controlDisabled: controlDisabled,
  switchDisabled: switchDisabled,
  clickText: clickText,
  clickTextThrice: clickTextThrice,
  textDisabled: textDisabled,
  ariaDisabled: ariaDisabled,
  settlementLayout: settlementLayout,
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

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requests()");
const pendingTrades = () => evaluate("window.__h.pendingTrades()");
const pendingSummaryOwners = () => evaluate("window.__h.pendingSummaryOwners()");
const pendingHistoryKeys = () => evaluate("window.__h.pendingHistoryKeys()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const tradePosts = async () => (await requests()).filter((entry) => entry.method === "POST" && /\/portfolio\/assets\/[^/]+\/trades$/.test(entry.path));
const optionReads = async () => (await requests()).filter((entry) => entry.method === "GET" && (entry.path === "/api/v1/wallets" || entry.path === "/api/v1/categories"));

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForNoText = (needle, label, timeout = 15_000) =>
  waitFor(async () => !(await text()).includes(needle), label, timeout);

const waitForPendingSummary = (ownerID) =>
  waitFor(async () => (await pendingSummaryOwners()).includes(ownerID), `summary GET for ${ownerID}`);

const waitForPendingTrade = (ownerID) =>
  waitFor(async () => (await pendingTrades()).some((entry) => entry.owner === ownerID), `trade POST for ${ownerID}`);

const waitForSelectOptions = (label, count) =>
  waitFor(async () => (await evaluate(`window.__h.selectOptions(${JSON.stringify(label)})`)).length === count, `select options for ${label} (${count})`);

const waitForSelectValue = (label, value) =>
  waitFor(async () => (await evaluate(`window.__h.selectValue(${JSON.stringify(label)})`)) === value, `${label} = ${value}`);

const waitForButton = (label) =>
  waitFor(async () => evaluate(`Array.from(document.querySelectorAll('button')).some((entry) => entry.textContent.trim() === ${JSON.stringify(label)})`), `button ${label}`);

const settleInitialLoad = async (ownerID, assetName) => {
  await waitForPendingSummary(ownerID);
  await evaluate(`window.__h.resolveSummary(${JSON.stringify(ownerID)})`);
  await waitForText(assetName, `${ownerID}'s asset`);
  await waitFor(async () => (await pendingHistoryKeys()).some((key) => key.startsWith(`${ownerID}:`)), `history GET for ${ownerID}`);
  await evaluate(`window.__h.resolveHistories(${JSON.stringify(ownerID)})`);
};

const waitForDialog = (expected, label, timeout = 15_000) =>
  waitFor(async () => (await evaluate("window.__h.dialogOpen()")) === expected, label, timeout);

const openTradeSheet = async () => {
  if (!(await evaluate("window.__h.dialogOpen()"))) {
    await evaluate("window.__h.openTradeSheet()");
    await waitForDialog(true, "the trade sheet to open");
  }
};

const openOwner = async (ownerID = "owner-a") => {
  await evaluate("window.__h.reset()");
  await evaluate(`window.__h.mount(${JSON.stringify(ownerID)})`);
  await settleInitialLoad(ownerID, ownerID === "owner-a" ? "Tài sản A" : "Tài sản B");
  await openTradeSheet();
};

const settleReload = async (ownerID, assetName) => {
  await waitForPendingSummary(ownerID);
  await evaluate(`window.__h.resolveSummary(${JSON.stringify(ownerID)})`);
  await waitForText(assetName, `${ownerID}'s reloaded asset`);
  await waitFor(async () => (await pendingHistoryKeys()).some((key) => key.startsWith(`${ownerID}:`)), `reloaded history GET for ${ownerID}`);
  await evaluate(`window.__h.resolveHistories(${JSON.stringify(ownerID)})`);
};

const fillDraft = async (overrides = {}) => {
  await evaluate(`window.__h.fillTrade(${JSON.stringify({
    assetID: "asset-a",
    side: "buy",
    quantity: "1,5",
    unitPrice: "100000",
    fee: "2500",
    occurredAt: "2026-12-06",
    ...overrides,
  })})`);
};

const enableSettlement = async (label = "Trừ tiền từ ví") => {
  await evaluate(`window.__h.setSwitch(${JSON.stringify(label)}, true)`);
  await waitForSelectOptions("Ví VND", 4);
};

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

const assertSettlementFits = async (label) => {
  const metrics = await evaluate("window.__h.settlementLayout()");
  assert.equal(metrics.innerWidth, 375, `${label} runs at the 375px mobile viewport`);
  assert.ok(metrics.scrollWidth <= metrics.innerWidth, `${label} must not overflow horizontally: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `${label} body must not overflow: ${JSON.stringify(metrics)}`);
  for (const control of metrics.controls) {
    assert.equal(control.missing, undefined, `${label} control ${control.label} must exist`);
    assert.ok(control.rect.left >= -0.5 && control.rect.right <= metrics.innerWidth + 0.5, `${label} control ${control.label} must stay inside 375px: ${JSON.stringify(control)}`);
  }
};

test("PortfolioPanel trade create with optional wallet settlement: real Chromium at 375px", { timeout: 300_000 }, async (t) => {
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
    const call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the trade-settlement harness to load");

    await t.test("portfolio-only trade: account-local noon, exact body, one POST, no settlement and no wallet reads", async () => {
      await openOwner("owner-a");

      assert.equal(await evaluate("window.__h.hasSelect('Ví VND')"), false, "the settlement editor is hidden until opted in");
      await fillDraft();
      assert.equal(await evaluate("window.__h.switchChecked('Trừ tiền từ ví')"), false, "settlement defaults to off");

      await evaluate("window.__h.clickTextThrice('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      const posts = await tradePosts();
      assert.equal(posts.length, 1, "three synchronous clicks send exactly one trade POST");
      assert.equal(posts[0].auth, "Bearer token-owner-a", "the trade is owner-authenticated");
      assert.ok(posts[0].key.length > 0, "the caller supplies a stable Idempotency-Key");
      const body = JSON.parse(posts[0].body);
      assert.deepEqual(body, {
        side: "buy",
        quantity: "1.5",
        unit_price: 100000,
        fee: 2500,
        occurred_at: "2026-12-06T17:00:00.000Z",
      }, "portfolio-only body has no settlement and uses account-local noon, not browser-local noon");
      assert.equal(Object.hasOwn(body, "settlement"), false, "settlement is omitted when the toggle is off");
      assert.equal((await optionReads()).length, 0, "portfolio-only creation reads no wallets or categories");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await waitForDialog(false, "the confirmed trade closes the sheet");
      await settleReload("owner-a", "Tài sản A");
      await openTradeSheet();
      await waitFor(async () => (await evaluate("window.__h.controlValue('Khối lượng')")) === "", "the confirmed trade to clear the quantity");
      assert.equal(await evaluate("window.__h.controlValue('Phí')"), "0", "the confirmed trade resets the fee draft");
      assert.equal(await evaluate("window.__h.switchChecked('Trừ tiền từ ví')"), false, "success keeps settlement off");
      assert.equal((await tradePosts()).length, 1, "a confirmed trade is never resent");
      await assertCleanConsole("portfolio-only trade create");
    });

    await t.test("buy settlement: owner-scoped lazy options, direction/wallet filtering, both report toggles and exact settlement body", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "2" });
      await enableSettlement();

      assert.deepEqual(await evaluate("window.__h.selectOptions('Ví VND')"), ["", "wallet-cash", "wallet-bank", "wallet-goal"], "only non-credit VND wallets are offered");
      const walletTexts = await evaluate("window.__h.selectOptionTexts('Ví VND')");
      assert.equal(walletTexts.some((entry) => entry.includes("USD")), false, "a non-VND wallet is never offered");
      assert.equal(walletTexts.some((entry) => entry.includes("Thẻ tín dụng")), false, "a credit wallet is never offered");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Danh mục vốn mua')"), ["", "cat-buy-cash", "cat-fee-cash", "cat-fee-all"], "buy principal only offers active expense categories scoped to the wallet");
      const principalTexts = await evaluate("window.__h.selectOptionTexts('Danh mục vốn mua')");
      assert.equal(principalTexts.some((entry) => entry.includes("đã ẩn")), false, "inactive categories are excluded");
      assert.equal(principalTexts.some((entry) => entry.includes("Bán tài sản")), false, "income categories are excluded from a buy principal");
      assert.equal(principalTexts.some((entry) => entry.includes("ngân hàng")), false, "categories restricted to another wallet are excluded");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Danh mục phí')"), ["", "cat-buy-cash", "cat-fee-cash", "cat-fee-all"], "fee options are active expense categories applicable to the wallet");

      const reads = await optionReads();
      assert.equal(reads.length, 2, "turning settlement on loads wallets and categories exactly once");
      assert.deepEqual(reads.map((entry) => entry.auth), ["Bearer token-owner-a", "Bearer token-owner-a"], "option reads are owner-scoped");

      await evaluate("window.__h.setSelect('Ví VND', 'wallet-bank')");
      await waitForSelectValue("Danh mục vốn mua", "cat-buy-bank");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Danh mục vốn mua')"), ["", "cat-buy-bank", "cat-fee-bank", "cat-fee-all"], "changing the wallet re-filters the principal categories");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Danh mục phí')"), ["", "cat-buy-bank", "cat-fee-bank", "cat-fee-all"], "changing the wallet re-filters the fee categories");

      await evaluate("window.__h.setSelect('Danh mục phí', 'cat-fee-bank')");
      await evaluate("window.__h.setSwitch('Tính dòng vốn vào báo cáo', true)");
      await evaluate("window.__h.setSwitch('Tính phí vào báo cáo', true)");
      await assertSettlementFits("settled buy surface at 375px");

      await evaluate("window.__h.clickTextThrice('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      const posts = await tradePosts();
      assert.equal(posts.length, 1, "three synchronous clicks send exactly one settled trade POST");
      const body = JSON.parse(posts[0].body);
      assert.deepEqual(body, {
        side: "buy",
        quantity: "2",
        unit_price: 100000,
        fee: 2500,
        occurred_at: "2026-12-06T17:00:00.000Z",
        settlement: {
          wallet_id: "wallet-bank",
          principal_category_id: "cat-buy-bank",
          principal_included_in_reports: true,
          fee_category_id: "cat-fee-bank",
          fee_included_in_reports: true,
        },
      }, "the exact backend settlement object is sent with the trade body");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await waitForDialog(false, "confirmed success closes the trade sheet");
      await settleReload("owner-a", "Tài sản A");
      await openTradeSheet();
      await waitFor(async () => (await evaluate("window.__h.controlValue('Khối lượng')")) === "", "success to clear the settled draft");
      assert.equal(await evaluate("window.__h.hasSelect('Ví VND')"), false, "confirmed success resets the opt-in settlement editor");
      assert.equal((await tradePosts()).length, 1, "a confirmed settled trade is never resent");
      await assertCleanConsole("buy settlement");
    });

    await t.test("a held trade POST locks trade and settlement controls so synthetic edits cannot change the frozen body/key or draft", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "2", fee: "2500" });
      await enableSettlement();
      await evaluate("window.__h.setSelect('Ví VND', 'wallet-bank')");
      await waitForSelectValue("Danh mục vốn mua", "cat-buy-bank");
      await evaluate("window.__h.setSelect('Danh mục phí', 'cat-fee-bank')");

      // Submit and mutate in the same tick, before React can paint any
      // `disabled` attribute or the shared `saving` state.
      await evaluate(`(() => {
        window.__h.clickText('Lưu giao dịch');
        window.__h.setControl('Tài sản', '');
        window.__h.setControl('Loại', 'sell');
        window.__h.setControl('Khối lượng', '9');
        window.__h.setControl('Giá đơn vị', '200000');
        window.__h.setControl('Phí', '1');
        window.__h.setControl('Ngày', '2026-12-07');
        window.__h.setSelect('Ví VND', 'wallet-cash');
        window.__h.setSwitch('Tính dòng vốn vào báo cáo', true);
        window.__h.setSwitch('Trừ tiền từ ví', false);
        return true;
      })()`);
      await waitForPendingTrade("owner-a");
      const posts = await tradePosts();
      assert.equal(posts.length, 1, "a held trade sends exactly one POST even when controls are mutated in the same tick");
      const first = (await pendingTrades())[0];
      assert.deepEqual(first.body, {
        side: "buy",
        quantity: "2",
        unit_price: 100000,
        fee: 2500,
        occurred_at: "2026-12-06T17:00:00.000Z",
        settlement: {
          wallet_id: "wallet-bank",
          principal_category_id: "cat-buy-bank",
          principal_included_in_reports: false,
          fee_category_id: "cat-fee-bank",
          fee_included_in_reports: false,
        },
      }, "same-tick edits are rejected before they can change the frozen body");

      // After the pending render every trade and settlement control is disabled.
      await waitFor(async () => (await evaluate("window.__h.controlDisabled('Khối lượng')")) === true, "the trade controls to lock for the held POST");
      for (const label of ["Tài sản", "Loại", "Khối lượng", "Giá đơn vị", "Phí", "Ngày"]) {
        assert.equal(await evaluate(`window.__h.controlDisabled(${JSON.stringify(label)})`), true, `${label} must be disabled while the POST is held`);
      }
      for (const label of ["Ví VND", "Danh mục vốn mua", "Danh mục phí"]) {
        assert.equal(await evaluate(`window.__h.selectDisabled(${JSON.stringify(label)})`), true, `${label} must be disabled while the POST is held`);
      }
      for (const label of ["Trừ tiền từ ví", "Tính dòng vốn vào báo cáo", "Tính phí vào báo cáo"]) {
        assert.equal(await evaluate(`window.__h.switchDisabled(${JSON.stringify(label)})`), true, `${label} must be disabled while the POST is held`);
      }
      assert.equal(await evaluate("window.__h.ariaDisabled('Lưu giao dịch')"), true, "the submit button is disabled while the POST is held");

      // Even a synthetic edit that bypasses the disabled form cannot touch the
      // React draft; the controlled inputs snap back to the frozen values.
      await evaluate(`(() => {
        window.__h.setControl('Tài sản', '');
        window.__h.setControl('Loại', 'sell');
        window.__h.setControl('Khối lượng', '7');
        window.__h.setControl('Giá đơn vị', '300000');
        window.__h.setControl('Phí', '77');
        window.__h.setControl('Ngày', '2026-12-08');
        window.__h.setSelect('Ví VND', 'wallet-cash');
        window.__h.setSelect('Danh mục vốn mua', 'cat-buy-cash');
        window.__h.setSelect('Danh mục phí', 'cat-fee-cash');
        return true;
      })()`);
      assert.equal(await evaluate("window.__h.controlValue('Tài sản')"), "asset-a", "the asset selection is unchanged");
      assert.equal(await evaluate("window.__h.controlValue('Loại')"), "buy", "the side is unchanged");
      assert.equal(await evaluate("window.__h.controlValue('Khối lượng')"), "2", "the quantity draft is unchanged");
      assert.equal(await evaluate("window.__h.controlValue('Giá đơn vị')"), "100.000", "the unit price draft is unchanged");
      assert.equal(await evaluate("window.__h.controlValue('Phí')"), "2.500", "the fee draft is unchanged");
      assert.equal(await evaluate("window.__h.controlValue('Ngày')"), "2026-12-06", "the date draft is unchanged");
      assert.equal(await evaluate("window.__h.selectValue('Ví VND')"), "wallet-bank", "the settlement wallet is unchanged");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục vốn mua')"), "cat-buy-bank", "the principal category is unchanged");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục phí')"), "cat-fee-bank", "the fee category is unchanged");
      assert.equal(await evaluate("window.__h.switchChecked('Trừ tiền từ ví')"), true, "the settlement opt-in is unchanged");
      assert.equal(await evaluate("window.__h.switchChecked('Tính dòng vốn vào báo cáo')"), false, "the report toggle is unchanged");

      const stillHeld = (await pendingTrades())[0];
      assert.equal(stillHeld.key, first.key, "the frozen idempotency key is unchanged by an attempted edit");
      assert.deepEqual(stillHeld.body, first.body, "the frozen body is unchanged by an attempted edit");
      assert.equal((await tradePosts()).length, 1, "a locked edit can never enqueue a second POST");

      // An ambiguous result keeps the same frozen body/key and the original draft.
      await evaluate("window.__h.resolveTrade('owner-a', 503, { detail: 'Máy chủ chưa xác nhận giao dịch.' })");
      await waitForText("cùng mã chống trùng", "the ambiguous notice after the held trade");
      await waitFor(async () => (await evaluate("window.__h.ariaDisabled('Lưu giao dịch')")) === false, "the trade form to unlock after the ambiguous result");
      assert.equal(await evaluate("window.__h.controlValue('Khối lượng')"), "2", "the draft survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.controlValue('Giá đơn vị')"), "100.000", "the unit price survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.controlValue('Phí')"), "2.500", "the fee survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.controlValue('Ngày')"), "2026-12-06", "the date survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.selectValue('Ví VND')"), "wallet-bank", "the settlement wallet survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục vốn mua')"), "cat-buy-bank", "the principal category survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục phí')"), "cat-fee-bank", "the fee category survives the held ambiguous result");
      assert.equal(await evaluate("window.__h.switchChecked('Tính dòng vốn vào báo cáo')"), false, "the attempted report toggle never became state");

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitFor(async () => (await pendingTrades()).length === 1, "the retry POST after the held trade");
      const retried = (await pendingTrades())[0];
      assert.equal(retried.key, first.key, "the retry replays the frozen key");
      assert.deepEqual(retried.body, first.body, "the retry replays the frozen body, not the rejected synthetic edits");
      assert.equal((await tradePosts()).length, 2, "the retry is the only additional caller attempt");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await waitForDialog(false, "the confirmed held trade closes the sheet");
      await settleReload("owner-a", "Tài sản A");
      await openTradeSheet();
      await waitFor(async () => (await evaluate("window.__h.controlValue('Khối lượng')")) === "", "the confirmed held trade to clear its draft");
      assert.equal(await evaluate("window.__h.controlValue('Giá đơn vị')"), "", "a confirmed trade clears the unit price");
      assert.equal(await evaluate("window.__h.controlValue('Phí')"), "0", "a confirmed trade resets the fee");
      assert.equal(await evaluate("window.__h.controlValue('Ngày')"), "2026-12-06", "a confirmed trade keeps the date");
      assert.equal(await evaluate("window.__h.hasSelect('Ví VND')"), false, "a confirmed trade resets the settlement editor");
      assert.equal((await tradePosts()).length, 2, "a confirmed trade is never resent");
      await assertCleanConsole("held trade control lock");
    });

    await t.test("zero fee hides the fee category and omits fee_category_id", async () => {
      await openOwner("owner-a");
      await fillDraft({ fee: "0" });
      await enableSettlement();

      assert.equal(await evaluate("window.__h.hasSelect('Danh mục phí')"), false, "a zero fee hides the fee category control");
      assert.equal(await evaluate("window.__h.hasSwitch('Tính phí vào báo cáo')"), false, "a zero fee hides the fee report toggle");

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      const body = JSON.parse((await tradePosts())[0].body);
      assert.equal(body.fee, 0);
      assert.deepEqual(body.settlement, {
        wallet_id: "wallet-cash",
        principal_category_id: "cat-buy-cash",
        principal_included_in_reports: false,
        fee_included_in_reports: false,
      }, "zero-fee settlement omits fee_category_id and keeps the fee report flag");
      assert.equal(Object.hasOwn(body.settlement, "fee_category_id"), false, "fee_category_id is absent, not null or empty");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await settleReload("owner-a", "Tài sản A");
      await assertCleanConsole("zero-fee settlement");
    });

    await t.test("sell switches the principal direction to income and filters inactive categories", async () => {
      await openOwner("owner-a");
      await fillDraft({ side: "sell" });
      await enableSettlement("Cộng tiền vào ví");

      await waitForSelectValue("Danh mục tiền bán", "cat-sell-cash");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Danh mục tiền bán')"), ["", "cat-sell-cash", "cat-sell-all"], "a sell offers only active income categories applicable to the wallet");
      const principalTexts = await evaluate("window.__h.selectOptionTexts('Danh mục tiền bán')");
      assert.equal(principalTexts.some((entry) => entry.includes("đã ẩn")), false, "inactive income categories are excluded");
      assert.equal(principalTexts.some((entry) => entry.includes("Mua tài sản")), false, "expense categories are excluded from a sell principal");
      assert.equal(await evaluate("window.__h.hasSelect('Danh mục vốn mua')"), false, "the buy principal label is replaced for a sell");

      await evaluate("window.__h.setSelect('Danh mục tiền bán', 'cat-sell-all')");
      await evaluate("window.__h.setSelect('Danh mục phí', 'cat-fee-cash')");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      const body = JSON.parse((await tradePosts())[0].body);
      assert.equal(body.side, "sell");
      assert.deepEqual(body.settlement, {
        wallet_id: "wallet-cash",
        principal_category_id: "cat-sell-all",
        principal_included_in_reports: false,
        fee_category_id: "cat-fee-cash",
        fee_included_in_reports: false,
      }, "a sell settlement uses an income principal and an expense fee");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await settleReload("owner-a", "Tài sản A");
      await assertCleanConsole("sell settlement");
    });

    await t.test("ambiguous 5xx keeps the draft and replays the exact frozen settlement body/key; an edit invalidates it", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "1" });
      await enableSettlement();
      await evaluate("window.__h.setSelect('Ví VND', 'wallet-bank')");
      await waitForSelectValue("Danh mục vốn mua", "cat-buy-bank");
      await evaluate("window.__h.setSelect('Danh mục phí', 'cat-fee-bank')");

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      const first = (await pendingTrades())[0];
      await evaluate("window.__h.resolveTrade('owner-a', 503, { detail: 'Máy chủ tạm thời không phản hồi.' })");
      await waitForText("cùng mã chống trùng", "the ambiguous retry notice");
      await waitForButton("Lưu giao dịch");
      assert.equal(await evaluate("window.__h.controlValue('Khối lượng')"), "1", "the draft survives an ambiguous failure");
      assert.equal(await evaluate("window.__h.selectValue('Ví VND')"), "wallet-bank", "the settlement wallet selection survives");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục vốn mua')"), "cat-buy-bank", "the principal category survives");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục phí')"), "cat-fee-bank", "the fee category survives");
      assert.equal(await evaluate("window.__h.switchChecked('Trừ tiền từ ví')"), true, "settlement stays opted in for the retry");

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitFor(async () => (await pendingTrades()).length === 1, "the retry POST");
      const second = (await pendingTrades())[0];
      assert.equal(second.key, first.key, "the retry reuses the same idempotency key");
      assert.deepEqual(second.body, first.body, "the retry reuses the exact canonical body including settlement");
      assert.equal((await tradePosts()).length, 2, "both caller attempts were sent; no hidden adapter retry");

      await evaluate("window.__h.resolveTrade('owner-a', 503, { detail: 'Máy chủ vẫn chưa phản hồi.' })");
      await waitFor(async () => (await evaluate("window.__h.ariaDisabled('Lưu giao dịch')")) === false, "the trade form to unlock after the second ambiguous response");
      await evaluate("window.__h.setControl('Phí', '3000')");
      await waitForNoText("cùng mã chống trùng", "the stale retry notice to clear on edit");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitFor(async () => (await pendingTrades()).length === 1, "the edited POST");
      const third = (await pendingTrades())[0];
      assert.notEqual(third.key, first.key, "an edited settlement draft must not reuse the previous key");
      assert.equal(third.body.fee, 3000, "the edited body carries the new fee");
      assert.deepEqual(third.body.settlement, first.body.settlement, "the unchanged settlement selections are preserved");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await settleReload("owner-a", "Tài sản A");
      await assertCleanConsole("ambiguous settlement retry");
    });

    await t.test("definitive 409 never claims success, keeps the draft and starts a new retry identity", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "5", fee: "0" });
      await enableSettlement();

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      const first = (await pendingTrades())[0];
      await evaluate("window.__h.resolveTrade('owner-a', 409, { code: 'PORTFOLIO_INSUFFICIENT_QUANTITY', title: 'Conflict', detail: 'Không thể bán vượt quá khối lượng đang nắm giữ.' })");

      await waitForText("vượt quá khối lượng", "the insufficient-quantity refusal");
      assert.match(await text(), /409/, "the refusal carries the server status");
      assert.equal((await text()).includes("Không nhận được phản hồi chắc chắn"), false, "a definitive rejection is not reported as ambiguous");
      assert.equal((await pendingSummaryOwners()).length, 0, "a 409 never triggers a success reload");
      assert.equal(await evaluate("window.__h.controlValue('Khối lượng')"), "5", "a 409 keeps the draft for correction");
      assert.equal(await evaluate("window.__h.switchChecked('Trừ tiền từ ví')"), true, "a 409 keeps the settlement opt-in");

      await waitFor(async () => (await evaluate("window.__h.ariaDisabled('Lưu giao dịch')")) === false, "the trade form to unlock after the definitive 409");
      await evaluate("window.__h.setControl('Khối lượng', '1')");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitFor(async () => (await pendingTrades()).length === 1, "the corrected retry POST");
      const second = (await pendingTrades())[0];
      assert.notEqual(second.key, first.key, "a definitively rejected attempt cannot replay its key");
      assert.equal(second.body.quantity, "1");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await settleReload("owner-a", "Tài sản A");
      await assertCleanConsole("definitive settlement conflict");
    });

    await t.test("settlement option error, empty wallets and no applicable category states stay truthful and disabled", async () => {
      await openOwner("owner-a");
      await fillDraft();

      await evaluate("window.__h.setOptionsMode('fail')");
      await evaluate("window.__h.setSwitch('Trừ tiền từ ví', true)");
      await waitForText("Không thể tải ví", "the option-load error");
      assert.equal(await evaluate("window.__h.textDisabled('Lưu giao dịch')"), true, "create stays disabled while the options failed");
      assert.equal((await tradePosts()).length, 0, "a failed option load never sends a trade");

      await evaluate("window.__h.setOptionsMode('ok')");
      await evaluate("window.__h.clickText('Tải lại ví và danh mục')");
      await waitForSelectOptions("Ví VND", 4);
      await waitForSelectValue("Ví VND", "wallet-cash");
      assert.equal(await evaluate("window.__h.selectValue('Ví VND')"), "wallet-cash", "recovery selects an eligible wallet");

      await evaluate("window.__h.setOptionsMode('emptyWallets')");
      await evaluate("window.__h.clickText('Tải lại ví và danh mục')");
      await waitForSelectOptions("Ví VND", 1);
      await waitForText("Chưa có ví VND nào có thể liên kết", "the empty wallet message");
      assert.equal(await evaluate("window.__h.selectDisabled('Ví VND')"), true, "an empty wallet list disables the wallet select");
      assert.equal(await evaluate("window.__h.textDisabled('Lưu giao dịch')"), true, "an empty wallet list disables create");

      await evaluate("window.__h.setOptionsMode('ok')");
      await evaluate("window.__h.clickText('Tải lại ví và danh mục')");
      await waitForSelectOptions("Ví VND", 4);
      await evaluate("window.__h.setSelect('Ví VND', 'wallet-goal')");
      await waitForText("chưa có danh mục chi (vốn mua)", "the no-applicable-category message");
      assert.deepEqual(await evaluate("window.__h.selectOptions('Danh mục vốn mua')"), [""], "a goal wallet has no applicable expense principal category");
      assert.equal(await evaluate("window.__h.textDisabled('Lưu giao dịch')"), true, "create stays disabled without an applicable principal category");

      await evaluate("window.__h.setSelect('Ví VND', 'wallet-cash')");
      await waitForSelectValue("Danh mục vốn mua", "cat-buy-cash");
      assert.equal(await evaluate("window.__h.textDisabled('Lưu giao dịch')"), false, "a valid wallet/category pair re-enables create");
      assert.equal((await tradePosts()).length, 0, "none of the invalid option states reached the API");
      await assertCleanConsole("settlement option states");
    });

    await t.test("owner switch clears settlement state and a late previous-owner write cannot paint or reload", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "2" });
      await enableSettlement();
      await evaluate("window.__h.setSelect('Ví VND', 'wallet-bank')");
      await waitForSelectValue("Danh mục vốn mua", "cat-buy-bank");
      await evaluate("window.__h.setSelect('Danh mục phí', 'cat-fee-bank')");

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      await waitForDialog(false, "owner switch closes the trade sheet");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("Tài sản B", "owner B's asset");
      await waitFor(async () => (await pendingHistoryKeys()).some((key) => key.startsWith("owner-b:")), "owner B's history GET");
      await evaluate("window.__h.resolveHistories('owner-b')");
      await openTradeSheet();

      assert.equal(await evaluate("window.__h.switchChecked('Trừ tiền từ ví')"), false, "owner switch resets the settlement opt-in");
      assert.equal(await evaluate("window.__h.hasSelect('Ví VND')"), false, "owner switch hides the previous owner's settlement editor");
      assert.equal(await evaluate("window.__h.controlValue('Khối lượng')"), "", "owner switch clears the previous owner's trade draft");

      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await sleep(250);
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the visible session remains owner B");
      assert.equal((await pendingSummaryOwners()).length, 0, "the late write must not reload owner B");
      assert.equal((await text()).includes("Ví ngân hàng A"), false, "owner A's settlement options never paint under owner B");

      await evaluate("window.__h.setSwitch('Trừ tiền từ ví', true)");
      await waitForSelectOptions("Ví VND", 2);
      assert.deepEqual(await evaluate("window.__h.selectOptions('Ví VND')"), ["", "wallet-b-bank"], "owner B loads only its own eligible wallet");
      const reads = await optionReads();
      assert.deepEqual(reads.slice(-2).map((entry) => entry.auth), ["Bearer token-owner-b", "Bearer token-owner-b"], "owner B's option reads are owner-scoped");
      await assertCleanConsole("owner switch with a late settled write");
    });

    await t.test("late settlement options from the previous owner are discarded, not painted for the new owner", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.setOptionsMode('pending')");
      await evaluate("window.__h.mount('owner-a')");
      await settleInitialLoad("owner-a", "Tài sản A");
      await openTradeSheet();

      await evaluate("window.__h.setSwitch('Trừ tiền từ ví', true)");
      await waitFor(async () => (await evaluate("window.__h.pendingOptionOwners()")).filter((owner) => owner === "owner-a").length === 2, "owner A's deferred wallet/category reads");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForPendingSummary("owner-b");
      await waitForDialog(false, "owner switch closes the trade sheet during pending options");
      await evaluate("window.__h.resolveSummary('owner-b')");
      await waitForText("Tài sản B", "owner B's asset");
      await waitFor(async () => (await pendingHistoryKeys()).some((key) => key.startsWith("owner-b:")), "owner B's history GET");
      await evaluate("window.__h.resolveHistories('owner-b')");

      await evaluate("window.__h.setOptionsMode('ok')");
      await evaluate("window.__h.resolvePendingOptions('owner-a')");
      await sleep(250);
      assert.equal((await text()).includes("Ví tiền mặt A"), false, "owner A's late option response never paints under owner B");

      await openTradeSheet();
      await evaluate("window.__h.setSwitch('Trừ tiền từ ví', true)");
      await waitForSelectOptions("Ví VND", 2);
      assert.deepEqual(await evaluate("window.__h.selectOptions('Ví VND')"), ["", "wallet-b-bank"], "owner B still loads its own options instead of reusing owner A's late response");
      assert.equal(await evaluate("window.__h.selectValue('Danh mục vốn mua')"), "cat-b-buy", "owner B's own principal category is selected");
      await assertCleanConsole("late option isolation");
    });

    await t.test("quantity precision/positivity and safe-integer VND price/fee are rejected before any write", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "1.123456789" });

      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForText("tối đa 8 chữ số", "the quantity precision limit");
      assert.equal((await pendingTrades()).length, 0, "an over-precise quantity never reaches the API");

      await evaluate("window.__h.setControl('Khối lượng', '0')");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForText("Khối lượng phải là số thập phân dương", "the positive-quantity requirement");
      assert.equal((await pendingTrades()).length, 0, "a zero quantity never reaches the API");

      await evaluate("window.__h.setControl('Khối lượng', '1')");
      await evaluate("window.__h.setControl('Giá đơn vị', '9007199254740992')");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForText("số nguyên VND không âm", "the safe-integer requirement");
      assert.equal((await pendingTrades()).length, 0, "an unsafe-integer price never reaches the API");

      await evaluate("window.__h.setControl('Giá đơn vị', '100000')");
      assert.equal(await evaluate("window.__h.controlValue('Giá đơn vị')"), "100.000", "AmountField formats VND unit price");
      await evaluate("window.__h.setControl('Phí', '9007199254740992')");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForText("số nguyên VND không âm", "the safe-integer fee requirement");
      assert.equal((await pendingTrades()).length, 0, "an unsafe-integer fee never reaches the API");

      await evaluate("window.__h.setControl('Phí', '2500')");
      await evaluate("window.__h.clickText('Lưu giao dịch')");
      await waitForPendingTrade("owner-a");
      assert.equal((await pendingTrades())[0].body.quantity, "1", "a corrected draft can be submitted");
      await evaluate("window.__h.resolveTrade('owner-a', 201)");
      await settleReload("owner-a", "Tài sản A");
      await assertCleanConsole("trade validation");
    });

    await t.test("settled trade surface fits 375px and existing asset/unit surfaces stay reachable", async () => {
      await openOwner("owner-a");
      await fillDraft({ quantity: "1" });
      await enableSettlement();
      await evaluate("window.__h.setSelect('Ví VND', 'wallet-bank')");
      await waitForSelectValue("Danh mục vốn mua", "cat-buy-bank");
      await evaluate("window.__h.setSelect('Danh mục phí', 'cat-fee-bank')");
      await assertSettlementFits("settled trade surface at 375px");

      assert.equal(await evaluate("window.__h.controlValue('Ngày')"), "2026-12-06", "the trade date draft is retained");
      const pageText = await text();
      assert.match(pageText, /Ghi giao dịch/, "the trade form stays present");
      assert.match(pageText, /Thêm tài sản/, "asset creation stays present");
      const unitLabels = await evaluate("Array.from(document.querySelectorAll('button[aria-label]')).map((entry) => entry.getAttribute('aria-label')).filter((label) => label.startsWith('Đơn vị và nguồn giá '))");
      assert.ok(unitLabels.includes("Đơn vị và nguồn giá VCBA"), "the existing unit/source editor stays reachable");
      assert.equal(await evaluate("window.__h.hasSelect('Ví VND')"), true, "the settled editor remains open for inspection");
      assert.equal((await tradePosts()).length, 0, "layout inspection sends no write");
      await assertCleanConsole("375px settled surface");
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

console.log("Portfolio trade-settlement UI passed: optional exact settlement, filtering, frozen retry, held-POST control lock, owner isolation, option states and 375px.");
