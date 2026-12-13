// TravelModePanel visible-parity acceptance (real Chromium).
//
// Vite serves the production TravelModePanel inside a disposable headless
// Chromium profile; only window.fetch is mocked at the browser boundary. The
// localStorage switch uses the production writeSession helper, exactly like a
// real account switch. Proven at 375 px under
// WEB-TRAVEL-VISIBLE-PARITY-20261210:
//   1. The root page keys the panel by owner and passes ownerID + the shell
//      privacy mask.
//   2. The owner-bound list groups trips as ĐANG ÁP DỤNG / ĐÃ KẾT THÚC /
//      ĐÃ HOÀN TẤT, states how many trips are active, shows per-trip wallet
//      scope, spent/count aggregates and drops API rows owned by a foreign
//      owner.
//   3. The editor offers the eight native icons, lists only the current
//      owner's wallets plus Tất cả ví, and PATCHes with exact bodies: an
//      unchanged field is omitted, clearing context/dates sends "", changing
//      a scoped trip to all wallets sends wallet_id:null, and an icon edit
//      sends the new key. Each edit is read back through the fixture list.
//   4. The trip detail reads GET /api/v1/travel/events/{id}/transactions,
//      paints the server totals and account-local day groups, obeys the
//      privacy mask, and completes→reopens a trip: completion moves the row
//      to ĐÃ HOÀN TẤT and reopening keeps it inactive in ĐÃ KẾT THÚC, each
//      with exactly one POST.
//   5. A create whose first save hits a network failure keeps the draft and
//      reuses the same frozen client UUID on retry; the failure copy is
//      online-only and never promises sync.
//   6. Owner isolation: the first transition frame to B shows loading with
//      no A content, a late owner-A completion neither repaints B nor issues
//      a read under B's token, and a same-owner re-login invalidates a held
//      completion the same way.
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

test("FinancePrototypePage keys TravelModePanel by owner and passes the mask", async () => {
  const source = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  const start = source.indexOf("<TravelModePanel");
  assert.ok(start !== -1, "FinancePrototypePage must still render TravelModePanel");
  const end = source.indexOf("/>", start);
  assert.ok(end !== -1, "TravelModePanel invocation must be self-closing JSX");
  const invocation = source.slice(start, end);
  assert.match(invocation, /key=\{auth\.user\?\.id \?\? ""\}/, "TravelModePanel must remount per owner");
  assert.match(invocation, /ownerID=\{auth\.user\?\.id \?\? ""\}/, "TravelModePanel must receive the current ownerID");
  assert.match(invocation, /masked=\{masked\}/, "TravelModePanel must obey the shell privacy mask");
});

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>travel visible parity</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:travel-visible-parity'></script></body></html>`;

const harnessPlugin = {
  name: "travel-visible-parity-harness",
  resolveId(id) {
    if (id === "virtual:travel-visible-parity") return "\0virtual:travel-visible-parity";
    return null;
  },
  load(id) {
    if (id === "\0virtual:travel-visible-parity") return HARNESS_SOURCE;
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
import { TravelModePanel } from "/src/atomic/organisms/TravelModePanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";
import "/src/styles.css";

const SESSION_KEY = "mypocket.auth.session.v1";

const profile = (id) => ({
  id: id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const WALLETS = {
  "owner-a": [
    { id: "wallet-a-cash", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
    { id: "wallet-a-card", name: "Thẻ A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
  ],
  "owner-b": [
    { id: "wallet-b-cash", name: "Ví B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
  ],
};

const CATEGORIES = {
  "owner-a": [
    { id: "cat-a-food", kind: "expense", name: "Ăn uống", icon_key: "restaurant", system_key: "expense_food", is_system: true, is_active: true, wallet_ids: [] },
    { id: "cat-a-gift", kind: "income", name: "Quà tặng", icon_key: "gift", system_key: "income_gift", is_system: true, is_active: true, wallet_ids: [] },
  ],
  "owner-b": [
    { id: "cat-b-food", kind: "expense", name: "Ăn uống B", icon_key: "restaurant", system_key: "expense_food", is_system: true, is_active: true, wallet_ids: [] },
  ],
};

function seedEvents() {
  return {
    "owner-a": [
      { id: "trip-a1", owner_id: "owner-a", name: "Đà Lạt", context: "Chuyến nghỉ dưỡng", wallet_id: null, starts_on: "2026-12-01", ends_on: "2026-12-06", active: true, icon_key: "mountain", completed_at: null, spent_total: 125000, transaction_count: 1, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-12-05T00:00:00Z" },
      { id: "trip-a2", owner_id: "owner-a", name: "Phú Quốc", context: null, wallet_id: "wallet-a-cash", starts_on: null, ends_on: null, active: true, icon_key: "rocket", completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-11-21T00:00:00Z", updated_at: "2026-12-06T00:00:00Z" },
      { id: "trip-a3", owner_id: "owner-a", name: "Sapa cũ", context: null, wallet_id: null, starts_on: "2026-11-01", ends_on: "2026-11-04", active: false, icon_key: null, completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-10-28T00:00:00Z", updated_at: "2026-11-05T00:00:00Z" },
      { id: "trip-a4", owner_id: "owner-a", name: "Huế", context: null, wallet_id: "wallet-a-card", starts_on: null, ends_on: null, active: false, icon_key: null, completed_at: "2026-11-25T00:00:00Z", spent_total: 0, transaction_count: 0, created_at: "2026-10-28T00:00:00Z", updated_at: "2026-11-25T00:00:00Z" },
    ],
    "owner-b": [
      { id: "trip-b1", owner_id: "owner-b", name: "Đà Nẵng", context: "Lễ 30/4", wallet_id: null, starts_on: null, ends_on: null, active: true, icon_key: "beach", completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z" },
    ],
  };
}

const LEDGERS = {
  "trip-a1": {
    income_total: 200000,
    expense_total: 125000,
    transactions: [
      { id: "txn-a1-1", owner_id: "owner-a", wallet_id: "wallet-a-cash", category_id: "cat-a-food", type: "expense", amount: 125000, occurred_at: "2026-12-02T03:30:00Z", note: "Vé cáp treo", included_in_reports: true, travel_event_id: "trip-a1", created_at: "2026-12-02T03:30:00Z", updated_at: "2026-12-02T03:30:00Z", version: 1 },
      { id: "txn-a1-2", owner_id: "owner-a", wallet_id: "wallet-a-card", category_id: "cat-a-gift", type: "income", amount: 200000, occurred_at: "2026-12-02T10:00:00Z", note: null, included_in_reports: true, travel_event_id: "trip-a1", created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", version: 1 },
    ],
  },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const state = { requests: [], createAttempts: [], pending: [], gates: {}, console: [], changed: 0, frames: [], recording: false, leakForeignToA: false, failCreate: false };
const EVENTS = seedEvents();

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

function ownerFromToken(auth) {
  if (auth === "Bearer token-owner-a" || auth === "Bearer token-owner-a-2") return "owner-a";
  if (auth === "Bearer token-owner-b") return "owner-b";
  return "";
}
function cloneEvent(row) { return JSON.parse(JSON.stringify(row)); }
function findEvent(owner, id) { return (EVENTS[owner] || []).find((row) => row.id === id) || null; }
function applyTravelPatch(event, body) {
  if (typeof body.name === "string" && body.name.trim() !== "") event.name = body.name.trim();
  if ("context" in body) event.context = body.context === null || String(body.context).trim() === "" ? null : String(body.context);
  if ("starts_on" in body) event.starts_on = body.starts_on === null || String(body.starts_on).trim() === "" ? null : String(body.starts_on);
  if ("ends_on" in body) event.ends_on = body.ends_on === null || String(body.ends_on).trim() === "" ? null : String(body.ends_on);
  if ("wallet_id" in body) event.wallet_id = typeof body.wallet_id === "string" && body.wallet_id.trim() !== "" ? body.wallet_id : null;
  if ("icon_key" in body) event.icon_key = typeof body.icon_key === "string" && body.icon_key.trim() !== "" ? body.icon_key : null;
  if (typeof body.active === "boolean") event.active = body.active;
  event.updated_at = "2026-12-10T00:00:00Z";
}

function maybeDefer(owner, kind, makeResponse) {
  if (state.gates[owner + ":" + kind]) {
    return new Promise((resolve) => state.pending.push({ owner, kind, makeResponse, resolve, resolved: false }));
  }
  return makeResponse();
}

window.fetch = async function (input, init = {}) {
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const bodyText = typeof init.body === "string" ? init.body : "";
  if (method === "POST" && pathName === "/api/v1/travel/events") state.createAttempts.push(JSON.parse(bodyText || "{}"));

  if (pathName === "/api/v1/auth/refresh" && method === "POST") {
    return json({ error: "Phiên đăng nhập không hợp lệ (fixture)" }, 401);
  }
  const owner = ownerFromToken(auth);
  if (method === "POST" && pathName === "/api/v1/travel/events" && state.failCreate) {
    // The network cut discards the request before it is delivered.
    throw new TypeError("Failed to fetch (fixture network cut)");
  }
  state.requests.push({ path: pathName, method, auth, body: bodyText });
  if (!owner) return json({ error: "unauthorized" }, 401);

  if (method === "GET" && pathName === "/api/v1/wallets") return maybeDefer(owner, "wallets", () => json({ data: WALLETS[owner] }));
  if (method === "GET" && pathName === "/api/v1/categories") return maybeDefer(owner, "categories", () => json({ data: CATEGORIES[owner] }));
  if (method === "GET" && pathName === "/api/v1/travel/events") {
    return maybeDefer(owner, "events", () => {
      const rows = EVENTS[owner].map(cloneEvent);
      if (owner === "owner-a" && state.leakForeignToA) {
        rows.push({ id: "trip-foreign", owner_id: "owner-b", name: "Vuyến ngoại lai", context: null, wallet_id: null, starts_on: null, ends_on: null, active: true, icon_key: null, completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });
      }
      return json({ data: rows });
    });
  }
  const ledger = pathName.match(/^\/api\/v1\/travel\/events\/([^/]+)\/transactions$/);
  if (method === "GET" && ledger) {
    return maybeDefer(owner, "ledger", () => {
      const event = findEvent(owner, ledger[1]);
      if (!event) return json({ error: "Không tìm thấy chuyến." }, 404);
      const stored = LEDGERS[ledger[1]] || { income_total: 0, expense_total: 0, transactions: [] };
      return json({ data: { event: cloneEvent(event), income_total: stored.income_total, expense_total: stored.expense_total, transactions: stored.transactions.map(cloneEvent) } });
    });
  }
  if (method === "POST" && pathName === "/api/v1/travel/events") {
    const body = JSON.parse(bodyText || "{}");
    const created = { id: body.id, owner_id: owner, name: body.name, context: body.context, wallet_id: body.wallet_id, starts_on: body.starts_on, ends_on: body.ends_on, active: body.active, icon_key: body.icon_key, completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-12-10T00:00:00Z", updated_at: "2026-12-10T00:00:00Z" };
    EVENTS[owner].push(created);
    return json({ data: cloneEvent(created) }, 201);
  }
  const byId = pathName.match(/^\/api\/v1\/travel\/events\/([^/]+)(\/[a-z]+)?$/);
  if (byId) {
    const event = findEvent(owner, byId[1]);
    if (!event) return json({ error: "Không tìm thấy chuyến." }, 404);
    if (method === "PATCH") {
      applyTravelPatch(event, JSON.parse(bodyText || "{}"));
      return json({ data: cloneEvent(event) });
    }
    if (method === "DELETE") {
      EVENTS[owner] = EVENTS[owner].filter((row) => row.id !== event.id);
      return new Response(null, { status: 204 });
    }
    if (method === "POST" && byId[2] === "/complete") {
      return maybeDefer(owner, "complete", () => {
        event.completed_at = "2026-12-10T01:00:00Z";
        event.active = false;
        event.updated_at = "2026-12-10T01:00:00Z";
        return json({ data: cloneEvent(event) });
      });
    }
    if (method === "POST" && byId[2] === "/reopen") {
      return maybeDefer(owner, "reopen", () => {
        event.completed_at = null;
        event.updated_at = "2026-12-10T01:10:00:00Z".slice(0, 19) + "Z";
        return json({ data: cloneEvent(event) });
      });
    }
    if (method === "POST" && byId[2] === "/activate") {
      if (event.completed_at) return json({ error: "Chuyến đã hoàn tất; hãy mở lại trước khi bật." }, 409);
      event.active = true;
      event.updated_at = "2026-12-10T01:20:00Z";
      return json({ data: cloneEvent(event) });
    }
    if (method === "POST" && byId[2] === "/deactivate") {
      event.active = false;
      event.updated_at = "2026-12-10T01:20:00Z";
      return json({ data: cloneEvent(event) });
    }
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

let root = null;
let current = { ownerID: "", masked: false, refreshKey: 0 };

function Probe(props) {
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push({ text: document.body.innerText });
  });
  return React.createElement(TravelModePanel, props);
}

function renderCurrent() {
  const element = React.createElement(Probe, {
    ownerID: current.ownerID,
    masked: current.masked,
    refreshKey: current.refreshKey,
    onChanged: function () { state.changed += 1; current.refreshKey += 1; renderCurrent(); },
  });
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(element);
}

function unmount() {
  if (root) { root.unmount(); root = null; }
}

function resolveAllPending() {
  for (const entry of state.pending) {
    if (!entry.resolved) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  }
}

function sessionFor(ownerID) {
  return { token: "token-" + ownerID, user: profile(ownerID), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-" + ownerID, refreshExpiresAt: "2027-06-01T00:00:00Z" };
}

async function reset() {
  unmount();
  resolveAllPending();
  clearSession();
  const seeded = seedEvents();
  EVENTS["owner-a"] = seeded["owner-a"];
  EVENTS["owner-b"] = seeded["owner-b"];
  state.gates = {};
  state.requests = [];
  state.createAttempts = [];
  state.pending = [];
  state.console.length = 0;
  state.changed = 0;
  state.recording = false;
  state.frames = [];
  state.leakForeignToA = false;
  state.failCreate = false;
  current = { ownerID: "", masked: false, refreshKey: 0 };
  document.getElementById("root").innerHTML = "";
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}

function mount(ownerID, masked) {
  unmount();
  current = { ownerID: ownerID, masked: masked === true, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return true;
}

function switchOwner(ownerID) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  renderCurrent();
  return true;
}

function reloginSameOwner() {
  // Same owner, new token plus a fresh sessionInstanceID: the panel's
  // completion fence must reject mutations captured by the replaced login.
  writeSession({ token: "token-owner-a-2", user: profile("owner-a"), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-owner-a-2", refreshExpiresAt: "2027-06-01T00:00:00Z" });
  return true;
}

async function switchOwnerFrames(ownerID) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    current.ownerID = ownerID;
    renderCurrent();
    for (let attempt = 0; attempt < 200 && state.frames.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    return state.frames.slice();
  } finally {
    state.recording = false;
  }
}

function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }
function ungate(owner, kind) { delete state.gates[owner + ":" + kind]; return true; }
function setFlag(name, value) { state[name] = value; return true; }

function pendingKeys() {
  return state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind);
}

function resolveKind(kind, owner) {
  const entries = state.pending.filter((entry) => !entry.resolved && entry.kind === kind && entry.owner === owner);
  if (!entries.length) throw new Error("no pending " + kind + " for " + owner);
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  return entries.length;
}

function buttonsIn(scope) {
  const host = scope ? document.querySelector(scope) : document;
  if (!host) throw new Error("scope not found: " + scope);
  return Array.prototype.slice.call(host.querySelectorAll("button"));
}

function clickText(label, scope) {
  const button = buttonsIn(scope).find((item) => (item.textContent || "").trim() === label);
  if (!button) throw new Error("button not found: " + label);
  button.click();
  return true;
}

function rowButton(tripID, label) {
  const row = document.querySelector('[data-trip-id="' + tripID + '"]');
  if (!row) throw new Error("trip row not found: " + tripID);
  const button = Array.prototype.slice.call(row.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
  if (!button) throw new Error("row button not found: " + tripID + " / " + label);
  button.click();
  return true;
}

function groupText(name) {
  const group = document.querySelector('[data-group="' + name + '"]');
  return group ? group.innerText : "";
}

function fieldInput(labelText) {
  const labels = Array.prototype.slice.call(document.querySelectorAll("label"));
  const found = labels.find(function (label) {
    const span = label.querySelector("span");
    return span && (span.innerText || "").trim() === labelText;
  });
  if (!found) throw new Error("field not found: " + labelText);
  const input = found.querySelector("input, select, textarea");
  if (!input) throw new Error("field input not found: " + labelText);
  return input;
}

function setText(labelText, value) {
  const input = fieldInput(labelText);
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

function selectValue(labelText, value) {
  const select = fieldInput(labelText);
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return select.value;
}

function fieldValue(labelText) { return fieldInput(labelText).value; }

function selectOptions(labelText) {
  const select = fieldInput(labelText);
  return Array.prototype.slice.call(select.options).map(function (option) { return { value: option.value, label: option.textContent.trim() }; });
}

function requestLines() { return state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth); }
function requestEntries() { return state.requests.map(function (entry) { return { method: entry.method, path: entry.path, auth: entry.auth, body: entry.body }; }); }
function createAttempts() { return state.createAttempts.slice(); }
function consoleEntries() { return state.console.slice(); }
function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

window.__h = {
  reset, mount, switchOwner, switchOwnerFrames, reloginSameOwner, gate, ungate, setFlag,
  resolveKind, pendingKeys, clickText, rowButton, groupText, setText, selectValue, fieldValue, selectOptions,
  requestLines, requestEntries, createAttempts, consoleEntries, sessionOwner,
  text: function () { return document.body.innerText; },
  changed: function () { return state.changed; },
  overflow: function () { return document.scrollingElement.scrollWidth - document.documentElement.clientWidth; },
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
const requests = () => evaluate("window.__h.requestLines()");
const changed = () => evaluate("window.__h.changed()");
const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await evaluate("window.__h.pendingKeys()")).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);

const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};

const assertNoOverflow = async (label) => {
  const delta = await evaluate("window.__h.overflow()");
  assert.ok(delta <= 0, `${label}: no horizontal overflow at 375px (delta ${delta}px)`);
};

const patchBodies = async (tripID) => {
  const entries = await evaluate("window.__h.requestEntries()");
  return entries
    .filter((entry) => entry.method === "PATCH" && entry.path === `/api/v1/travel/events/${tripID}`)
    .map((entry) => JSON.parse(entry.body));
};

test("TravelModePanel visible parity: real Chromium", { timeout: 600_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-travel-parity-"));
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
    const call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the travel harness to load");
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });

    await t.test("375px: owner-bound grouped list with scope, aggregates and foreign-row fail-close", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Đà Lạt", "owner A's trip row");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a", "the stored session is A");

      const body = await text();
      for (const heading of ["ĐANG ÁP DỤNG", "ĐÃ KẾT THÚC", "ĐÃ HOÀN TẤT"]) {
        assert.ok(body.includes(heading), `the list shows the ${heading} group`);
      }
      assert.ok(body.includes("Đang bật 2 chuyến"), "multiple active trips are counted truthfully");
      assert.ok(body.includes("Giao dịch mới chỉ tự gắn khi đúng một chuyến phù hợp với ví"), "the auto-link rule stays honest");
      const activeText = await evaluate("window.__h.groupText('active')");
      assert.ok(activeText.includes("Đà Lạt") && activeText.includes("Phú Quốc"), "both active trips live in ĐANG ÁP DỤNG");
      assert.ok(activeText.includes("Tất cả ví"), "the all-wallet trip names its scope");
      assert.ok(activeText.includes("Tiền mặt A"), "the scoped trip names its wallet");
      assert.ok(activeText.includes("Đã chi 125.000 đ · 1 giao dịch"), "server-list aggregates paint per trip");
      assert.ok(activeText.includes("Chưa có giao dịch"), "a zero-count trip says so instead of a total");
      const endedText = await evaluate("window.__h.groupText('ended')");
      assert.ok(endedText.includes("Sapa cũ"), "the inactive unfinished trip lives in ĐÃ KẾT THÚC");
      const completedText = await evaluate("window.__h.groupText('completed')");
      assert.ok(completedText.includes("Huế"), "the completed trip lives in ĐÃ HOÀN TẤT");
      assert.ok(!completedText.includes("Đang bật"), "a completed trip is never shown active");
      assert.ok(!activeText.includes("Huế") && !endedText.includes("Đà Lạt"), "groups do not overlap");

      // Foreign-owner rows served by the API must fail closed. Bounce through
      // B and back so A's list is genuinely refetched with the poisoned rows.
      await evaluate("window.__h.setFlag('leakForeignToA', true)");
      await evaluate("window.__h.switchOwner('owner-b')");
      await evaluate("window.__h.switchOwner('owner-a')");
      await waitFor(async () => (await evaluate("window.__h.requestLines()")).filter((line) => line === "GET /api/v1/travel/events Bearer token-owner-a").length >= 2, "owner A's list to be refetched");
      await waitForText("Đà Lạt", "the list repaints after the refresh");
      const afterLeak = await text();
      assert.ok(!afterLeak.includes("Vuyến ngoại lai"), "an API row owned by another owner never paints");
      assert.ok(!afterLeak.includes("Ví B"), "no foreign wallet name paints");
      await evaluate("window.__h.setFlag('leakForeignToA', false)");
      await assertNoOverflow("grouped list");
      await assertCleanConsole("grouped list");
    });

    await t.test("375px: editor icons, owner wallets and exact PATCH bodies with readback", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Đà Lạt", "owner A's trip row");

      // The eight native icons plus the default, and only A's wallets.
      await evaluate("window.__h.rowButton('trip-a1', 'Sửa')");
      const icons = await evaluate("window.__h.selectOptions('Biểu tượng')");
      assert.deepEqual(icons.map((option) => option.value), ["", "airplane", "car", "beach", "mountain", "camping", "hotel", "food", "ferry"], "the editor offers the eight native icons plus the default");
      assert.equal(await evaluate("window.__h.fieldValue('Biểu tượng')"), "mountain", "the stored icon is selected");
      const wallets = await evaluate("window.__h.selectOptions('Phạm vi ví')");
      assert.deepEqual(wallets.map((option) => option.value), ["", "wallet-a-cash", "wallet-a-card"], "the editor lists Tất cả ví plus only the owner's wallets");
      assert.ok(!wallets.some((option) => option.label.includes("Ví B")), "owner B's wallet is absent");
      assert.equal(await evaluate("window.__h.fieldValue('Phạm vi ví')"), "", "an all-wallet trip defaults to Tất cả ví");
      await evaluate("window.__h.clickText('Hủy')");

      // Scoped edit: the body carries only wallet_id.
      await evaluate("window.__h.rowButton('trip-a1', 'Sửa')");
      assert.equal(await evaluate("window.__h.selectValue('Phạm vi ví', 'wallet-a-cash')"), "wallet-a-cash");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitForText("Tiền mặt A", "the rescoped trip repaints with its wallet");
      let tripABodies = await patchBodies("trip-a1");
      assert.equal(tripABodies.length, 1, "one PATCH for the scope change");
      assert.deepEqual(tripABodies[0], { wallet_id: "wallet-a-cash" }, "unchanged name/context/dates/icon stay out of the body");

      // Back to all wallets: explicit null.
      await evaluate("window.__h.rowButton('trip-a1', 'Sửa')");
      assert.equal(await evaluate("window.__h.selectValue('Phạm vi ví', '')"), "", "Tất cả ví is selectable");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitFor(async () => !!(await evaluate("window.__h.groupText('active')")).includes("Tất cả ví"), "the reverted trip repaints as all-wallet");
      tripABodies = await patchBodies("trip-a1");
      assert.deepEqual(tripABodies[1], { wallet_id: null }, "changing a scoped trip to all wallets sends wallet_id:null");

      // An unknown stored icon renders default in the editor and an untouched
      // save never rewrites it.
      await evaluate("window.__h.rowButton('trip-a2', 'Sửa')");
      assert.equal(await evaluate("window.__h.fieldValue('Biểu tượng')"), "", "an unknown stored icon shows as the default option");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitForText("Phú Quốc", "the list repaints");
      let tripBBodies = await patchBodies("trip-a2");
      assert.deepEqual(tripBBodies[0], {}, "saving without an explicit icon edit never rewrites the unknown key");

      // Choosing an icon sends only the icon key.
      await evaluate("window.__h.rowButton('trip-a2', 'Sửa')");
      assert.equal(await evaluate("window.__h.selectValue('Biểu tượng', 'beach')"), "beach");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitForText("Phú Quốc", "the list repaints");
      tripBBodies = await patchBodies("trip-a2");
      assert.deepEqual(tripBBodies[1], { icon_key: "beach" }, "an icon edit sends only the icon key");
      assert.equal(tripBBodies[1].wallet_id, undefined, "the untouched wallet scope stays out of the body");

      // Clearing the context sends the empty string, not null.
      await evaluate("window.__h.rowButton('trip-a1', 'Sửa')");
      assert.equal(await evaluate("window.__h.selectValue('Phạm vi ví', '')"), "");
      await evaluate("window.__h.setText('Bối cảnh (tùy chọn)', '')");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitFor(async () => !(await evaluate("window.__h.text()")).includes("Chuyến nghỉ dưỡng"), "the cleared context no longer paints");
      tripABodies = await patchBodies("trip-a1");
      assert.deepEqual(tripABodies[2], { context: "" }, "clearing the context sends the empty string");

      // Clearing both dates sends "" for each; readback shows no range.
      await evaluate("window.__h.rowButton('trip-a1', 'Sửa')");
      await evaluate("window.__h.setText('Bắt đầu', '')");
      await evaluate("window.__h.setText('Kết thúc', '')");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitForText("Không giới hạn ngày", "the cleared dates read back as unlimited");
      tripABodies = await patchBodies("trip-a1");
      assert.deepEqual(tripABodies[3], { starts_on: "", ends_on: "" }, "clearing both dates sends empty strings");

      // Every mutation rode A's stored Bearer; one PATCH per editor save.
      const lines = await requests();
      assert.ok(lines.every((line) => !line.includes("token-owner-b")), "no B token request during A edits");
      assert.equal(lines.filter((line) => line.startsWith("PATCH /api/v1/travel/events/trip-a1 ")).length, 4, "exactly one PATCH per trip-a1 editor save");
      assert.equal(lines.filter((line) => line.startsWith("PATCH /api/v1/travel/events/trip-a2 ")).length, 2, "exactly one PATCH per trip-a2 editor save");
      await assertNoOverflow("editor flow");
      await assertCleanConsole("editor flow");
    });

    await t.test("375px: trip detail ledger with masked server totals and complete/reopen", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', true)");
      await waitForText("Đà Lạt", "owner A's trip row");

      await evaluate("window.__h.rowButton('trip-a1', 'Chi tiết')");
      await waitForText("Vé cáp treo", "the trip ledger row");
      const detail = await text();
      assert.ok((await requests()).some((line) => line === "GET /api/v1/travel/events/trip-a1/transactions Bearer token-owner-a"), "the detail reads the trip ledger endpoint");
      assert.ok(detail.includes("Đã chi"), "the server expense total paints");
      assert.ok(!detail.includes("125.000") && !detail.includes("200.000"), "masked totals never leak raw amounts");
      assert.ok(detail.includes("••••••"), "masked amounts use the shell mask");
      assert.ok(detail.includes("2 giao dịch"), "the server row count paints");
      assert.ok(detail.includes("02/12/2026"), "rows group under an account-local day header");
      assert.ok(detail.includes("Ăn uống") && detail.includes("Quà tặng"), "ledger rows resolve their categories");
      assert.ok(detail.includes("Đang bật"), "the detail shows the trip state");
      await assertNoOverflow("detail ledger");

      // Complete an ended trip: one POST, the row moves groups, deactivates.
      await evaluate("window.__h.clickText('Quay lại')");
      await waitForText("ĐANG ÁP DỤNG", "back on the list");
      await evaluate("window.__h.rowButton('trip-a3', 'Chi tiết')");
      await waitForText("Đánh dấu hoàn tất", "A's complete action");
      await evaluate("window.__h.clickText('Đánh dấu hoàn tất')");
      await waitForText("Đã hoàn tất", "the completed badge paints");
      await evaluate("window.__h.clickText('Quay lại')");
      await waitForText("ĐANG ÁP DỤNG", "back on the list after completion");
      let completedText = await evaluate("window.__h.groupText('completed')");
      assert.ok(completedText.includes("Sapa cũ"), "the completed trip moved to ĐÃ HOÀN TẤT");
      let endedText = await evaluate("window.__h.groupText('ended')");
      assert.ok(!endedText.includes("Sapa cũ"), "Sapa cũ left ĐÃ KẾT THÚC");

      // Reopen: one POST, back to ended and still inactive.
      await evaluate("window.__h.rowButton('trip-a3', 'Chi tiết')");
      await waitForText("Mở lại", "the reopen action");
      await evaluate("window.__h.clickText('Mở lại')");
      await waitForText("Đã tắt", "reopening keeps the trip inactive");
      await evaluate("window.__h.clickText('Quay lại')");
      await waitForText("ĐANG ÁP DỤNG", "back on the list after reopening");
      endedText = await evaluate("window.__h.groupText('ended')");
      assert.ok(endedText.includes("Sapa cũ"), "the reopened trip is back in ĐÃ KẾT THÚC");
      assert.ok(!endedText.includes("Đang bật"), "the reopened trip is not shown active");
      completedText = await evaluate("window.__h.groupText('completed')");
      assert.ok(!completedText.includes("Sapa cũ"), "Sapa cũ left ĐÃ HOÀN TẤT");
      const lines = await requests();
      assert.equal(lines.filter((line) => line === "POST /api/v1/travel/events/trip-a3/complete Bearer token-owner-a").length, 1, "exactly one complete POST");
      assert.equal(lines.filter((line) => line === "POST /api/v1/travel/events/trip-a3/reopen Bearer token-owner-a").length, 1, "exactly one reopen POST");
      await assertCleanConsole("detail lifecycle");
    });

    await t.test("375px: create keeps a frozen client UUID across an ambiguous retry, online-only copy", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Đà Lạt", "owner A's trip row");
      await evaluate("window.__h.clickText('Thêm')");
      await waitForText("Lưu chuyến", "the create editor opens");
      await evaluate("window.__h.setText('Tên chuyến', 'Chuyến mới')");

      await evaluate("window.__h.setFlag('failCreate', true)");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitForText("Cần kết nối mạng", "the network failure says it needs the network");
      const failingBody = await text();
      assert.ok(!failingBody.includes("đồng bộ"), "the failure copy never promises sync");
      assert.equal(await evaluate("window.__h.fieldValue('Tên chuyến')"), "Chuyến mới", "the draft survives the failure");
      assert.equal((await requests()).filter((line) => line.startsWith("POST /api/v1/travel/events ")).length, 0, "the cut network produced no delivered create");

      await evaluate("window.__h.setText('Tên chuyến', 'Chuyến mới chỉnh sửa')");
      await evaluate("window.__h.setFlag('failCreate', false)");
      await evaluate("window.__h.clickText('Lưu chuyến')");
      await waitForText("Chuyến mới chỉnh sửa", "the created trip appears in the list");
      const attempts = await evaluate("window.__h.createAttempts()");
      assert.equal(attempts.length, 2, "the failed create and edited retry both attempted a POST");
      assert.equal(attempts[0].id, attempts[1].id, "an edited retry keeps its original UUID after an ambiguous failure");
      const entries = await evaluate("window.__h.requestEntries()");
      const creates = entries.filter((entry) => entry.method === "POST" && entry.path === "/api/v1/travel/events");
      assert.equal(creates.length, 1, "exactly one delivered create POST after the retry");
      const payload = JSON.parse(creates[0].body);
      assert.match(payload.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "the create carries a canonical client UUID");
      assert.equal(payload.name, "Chuyến mới chỉnh sửa");
      assert.equal(payload.wallet_id, null, "a fresh all-wallet trip posts explicit null");
      await assertCleanConsole("create retry");
    });

    await t.test("375px: owner isolation — first frame, late A completion, same-owner re-login", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a')");
      await waitForText("Đà Lạt", "owner A's trip row");

      // First transition frame hides A while B's reads are deferred.
      for (const kind of ["events", "wallets", "categories"]) await evaluate(`window.__h.gate('owner-b', '${kind}')`);
      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b')");
      assert.ok(frames.length > 0, "the owner switch really rendered a transition frame");
      const first = frames[0].text;
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is B for the transition");
      for (const leaked of ["Đà Lạt", "Phú Quốc", "Sapa cũ", "Huế", "Vuyến ngoại lai"]) {
        assert.ok(!first.includes(leaked), `first transition frame must hide owner-A "${leaked}"`);
      }
      assert.ok(first.includes("Đang tải"), "first transition frame shows loading state");
      for (const kind of ["events", "wallets", "categories"]) await evaluate(`window.__h.resolveKind('${kind}', 'owner-b')`);
      for (const kind of ["events", "wallets", "categories"]) await evaluate(`window.__h.ungate('owner-b', '${kind}')`);
      await waitForText("Đà Nẵng", "owner B's trip row");
      await assertCleanConsole("first transition frame");

      // A late owner-A completion must neither repaint B nor issue a read.
      await evaluate("window.__h.switchOwner('owner-a')");
      await waitForText("Đà Lạt", "owner A's list repaints before the held mutation");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a", "the stored session is A again");
      await evaluate("window.__h.rowButton('trip-a3', 'Chi tiết')");
      await waitForText("Đánh dấu hoàn tất", "A's complete action");
      await evaluate("window.__h.gate('owner-a', 'complete')");
      await evaluate("window.__h.clickText('Đánh dấu hoàn tất')");
      await waitForPending("owner-a", "complete");
      const heldLines = await requests();
      assert.ok(heldLines.some((line) => line === "POST /api/v1/travel/events/trip-a3/complete Bearer token-owner-a"), "the held completion started under A's token");

      await evaluate("window.__h.switchOwner('owner-b')");
      await waitForText("Đà Nẵng", "B paints after the switch");
      const settledRequestCount = (await requests()).length;
      const settledChanged = await changed();
      await evaluate("window.__h.resolveKind('complete', 'owner-a')");
      await sleep(400);
      const afterLines = (await requests()).slice(settledRequestCount);
      assert.deepEqual(afterLines, [], "A's late completion must not issue any further request under B");
      assert.equal(await changed(), settledChanged, "A's late completion must not advance B's onChanged callback");
      const bBody = await text();
      assert.ok(bBody.includes("Đà Nẵng"), "B's own trip stays painted");
      for (const leaked of ["Sapa cũ", "Đà Lạt", "Huế"]) {
        assert.ok(!bBody.includes(leaked), `late A completion must not paint A trip "${leaked}" under B`);
      }
      assert.ok(!(await evaluate("window.__h.groupText('completed')")).includes("Sapa cũ"), "the completed A trip cannot appear in B's groups");
      await evaluate("window.__h.ungate('owner-a', 'complete')");
      await assertCleanConsole("late A completion");

      // Same-owner re-login invalidates a held completion the same way.
      await evaluate("window.__h.switchOwner('owner-a')");
      await waitForText("Đà Lạt", "owner A's list repaints");
      await evaluate("window.__h.rowButton('trip-a2', 'Chi tiết')");
      await waitForText("Đánh dấu hoàn tất", "the active trip detail still offers completion");
      await evaluate("window.__h.gate('owner-a', 'complete')");
      await evaluate("window.__h.clickText('Đánh dấu hoàn tất')");
      await waitForPending("owner-a", "complete");
      await evaluate("window.__h.reloginSameOwner()");
      const beforeResettle = (await requests()).length;
      const beforeChanged = await changed();
      const beforeBody = await text();
      await evaluate("window.__h.resolveKind('complete', 'owner-a')");
      await sleep(400);
      assert.equal((await requests()).length, beforeResettle, "a completion from the replaced login must not reload anything");
      assert.equal(await changed(), beforeChanged, "a completion from the replaced login must not advance onChanged");
      assert.equal(await text(), beforeBody, "a replaced-login completion cannot repaint any state");
      assert.ok(!(await text()).includes("Đã hoàn tất"), "the replaced-login completion never paints completed state");
      await assertCleanConsole("same-owner re-login fence");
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
