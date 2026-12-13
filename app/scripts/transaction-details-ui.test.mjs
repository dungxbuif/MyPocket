// Web ordinary transaction detail fields (Với / Địa điểm / read-only Nhắc nhở)
// — WEB-TRANSACTION-DETAILS-20261210.
//
// Drives the REAL QuickAddSheet + TransactionFields in a disposable headless
// Chromium profile against real IndexedDB and a fixture API mounted on the
// project's own Vite dev server. Proves create, edit, clear, duplicate, the
// missing-capability read-only boundary, the late-capability owner fence and a
// rejected receipt when the server fails to echo detail writes. No mock
// runtime: enqueue, capability checks, keyed POST/PATCH and receipt verdicts
// run through the production services.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { QuickAddSheet } from "/src/atomic/organisms/QuickAddSheet.tsx";

const SESSION_KEY = "mypocket.auth.session.v1";
const OUTBOX_DB = "mypocket.offline.outbox";
const CACHE_DB = "mypocket.quickadd.readcache";
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const openDb = (name) => new Promise((resolve, reject) => {
  const request = indexedDB.open(name);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("blocked opening " + name));
});
const requestValue = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const dropDb = (name) => new Promise((resolve) => {
  const request = indexedDB.deleteDatabase(name);
  request.onsuccess = () => resolve(true);
  request.onerror = () => resolve(false);
  request.onblocked = () => resolve("blocked");
});

const fixtures = {
  wallets: [
    { id: "wallet-1", name: "Tiền mặt", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 250000, is_in_total: true, description: null },
  ],
  categories: [
    { id: "category-1", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê", system_key: null, icon_key: "coffee", is_system: false, is_active: true, wallet_ids: ["wallet-1"] },
  ],
  travelEvents: [
    { id: "trip-1", owner_id: "owner-a", name: "Đà Lạt", context: null, wallet_id: null, starts_on: null, ends_on: null, completed_at: null, active: true, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" },
  ],
};

window.__cfg = {
  mode: "online",
  owner: "owner-a",
  features: ["transaction_details_v1"],
  creates: [],
  mutates: [],
  capabilities: [],
  rowState: new Map(),
  holdDetails: null,
  loseOnce: false,
  dropDetailsEcho: false,
  fatalCreateEcho: false,
};

window.__console = [];
console.error = (...args) => { window.__console.push(args.map(String).join(" ")); };
window.addEventListener("error", (event) => { window.__console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__console.push("unhandled: " + String(event.reason)); });

window.fetch = async (url, init = {}) => {
  const target = String(url);
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const cfg = window.__cfg;
  if (cfg.mode === "offline") throw new TypeError("offline");
  if (target.includes("/api/v1/sync/capabilities")) {
    cfg.capabilities.push({ auth: headers.get("Authorization"), cache: headers.get("Cache-Control") });
    if (cfg.holdDetails) { const held = cfg.holdDetails; cfg.holdDetails = null; await held; }
    return json({ data: {
      contract_version: 1,
      enabled: true,
      operations: ["transaction.create", "transfer.create", "transaction.update", "transaction.delete"],
      receipt_metadata: "/meta/mutation",
      idempotency_key_required_for_offline: true,
      transaction_create_context: "explicit_travel_v1",
      client_ids: true,
      versioned_writes: true,
      features: cfg.features,
    } });
  }
  if (method === "GET") {
    if (target.endsWith("/api/v1/wallets")) return json({ data: fixtures.wallets });
    if (target.endsWith("/api/v1/categories")) return json({ data: fixtures.categories });
    if (target.endsWith("/api/v1/travel/events")) return json({ data: fixtures.travelEvents });
    if (target.includes("/api/v1/jars")) return json({ data: { month: "2026-12", timezone: "Asia/Ho_Chi_Minh", actual_income: 0, total_spent: 0, unassigned_spent: 0, total_allocated: 0, total_allocation_percent: 0, over_income: false, over_one_hundred_percent: false, jars: [], items: [] } });
    return json({ data: [] });
  }
  const key = headers.get("Idempotency-Key");
  const body = init.body ? JSON.parse(init.body) : {};
  if (method === "PATCH") {
    const targetId = decodeURIComponent(new URL(target).pathname.split("/").pop());
    cfg.mutates.push({ method, targetId, key, auth: headers.get("Authorization"), contract: headers.get("Mutation-Contract"), body: init.body });
    const state = cfg.rowState.get(targetId) || window.__h.defaultRowState();
    // The server preserves absent keys and applies present ones.
    if (Object.prototype.hasOwnProperty.call(body, "with")) state.with = body.with;
    if (Object.prototype.hasOwnProperty.call(body, "location_label")) state.location = (body.location_label || "").trim() === "" ? null : body.location_label;
    const response = { id: targetId, owner_id: cfg.owner,
      wallet_id: body.wallet_id, category_id: body.category_id, jar_id: body.jar_id ?? null,
      type: body.type, amount: body.amount, occurred_at: body.occurred_at,
      note: body.note === undefined ? null : body.note, included_in_reports: body.included_in_reports,
      travel_event_id: state.travel_event_id, transfer_id: null, version: body.expected_version + 1 };
    if (!window.__cfg.dropDetailsEcho) {
      if (state.with && state.with.length) response.with = state.with;
      if (state.location) response.location_label = state.location;
    }
    if (state.remind_at) response.remind_at = state.remind_at;
    return json({ data: response, meta: { mutation: {
      operation: "transaction.update", idempotency_key: key, status: "applied", replayed: false,
      resources: [{ type: "transaction", id: targetId, version: body.expected_version + 1 }] } } });
  }
  cfg.creates.push({ target, key, auth: headers.get("Authorization"), body: init.body });
  if (cfg.loseOnce) { cfg.loseOnce = false; throw new TypeError("socket hang up after commit"); }
  const response = { id: body.id ?? "tx-" + key, owner_id: cfg.owner,
    wallet_id: body.wallet_id, category_id: body.category_id, jar_id: body.jar_id ?? null,
    travel_event_id: body.travel_event_id ?? null, type: body.type, amount: body.amount,
    occurred_at: body.occurred_at, note: body.note === undefined ? null : body.note,
    included_in_reports: body.included_in_reports, transfer_id: null, version: 1 };
  if (body.with && body.with.length) response.with = body.with;
  if (body.location_label && body.location_label.trim() !== "") response.location_label = body.location_label;
  return json({ data: response, meta: { mutation: { operation: "transaction.create", idempotency_key: key, status: "applied", replayed: false } } }, 201);
};

let root = null;
let saved = 0;
let closed = 0;

window.__h = {
  async reset() {
    if (root) { root.unmount(); root = null; }
    await tick(80);
    await dropDb(OUTBOX_DB);
    await dropDb(CACHE_DB);
    localStorage.clear();
    saved = 0;
    closed = 0;
    Object.assign(window.__cfg, {
      mode: "online",
      owner: "owner-a",
      features: ["transaction_details_v1"],
      creates: [],
      mutates: [],
      capabilities: [],
      rowState: new Map(),
      holdDetails: null,
      loseOnce: false,
      dropDetailsEcho: false,
      fatalCreateEcho: false,
    });
    return true;
  },
  setSession(owner) {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      token: "token-" + owner,
      user: { id: owner, name: owner, email: owner + "@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" },
      expiresAt: "2027-01-01T00:00:00Z",
      refreshToken: "refresh-" + owner,
      refreshExpiresAt: "2027-01-01T00:00:00Z",
    }));
    return owner;
  },
  setFeatures(features) { window.__cfg.features = features; return true; },
  dropDetailsEcho() { window.__cfg.dropDetailsEcho = true; return true; },
  holdDetails() {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    window.__cfg.holdDetails = gate;
    window.__releaseDetails = () => { release(); return true; };
    return true;
  },
  releaseDetails() {
    const release = window.__releaseDetails;
    window.__releaseDetails = null;
    if (release) return release();
    return false;
  },
  defaultRowState: () => ({ with: ["An"], location: "Chợ Bến Thành", remind_at: "2026-12-09T01:00:00Z", travel_event_id: null }),
  transaction(overrides = {}) {
    return Object.assign({
      id: "tx-edit-1",
      owner_id: "owner-a",
      wallet_id: "wallet-1",
      category_id: "category-1",
      jar_id: null,
      travel_event_id: null,
      type: "expense",
      amount: 20000,
      occurred_at: "2026-12-08T03:00:00Z",
      note: "Cà phê cũ",
      included_in_reports: true,
      transfer_id: null,
      created_at: "2026-12-08T03:00:00Z",
      updated_at: "2026-12-08T03:00:00Z",
      version: 4,
      with: ["An"],
      location_label: "Chợ Bến Thành",
      remind_at: "2026-12-09T01:00:00Z",
    }, overrides);
  },
  mount(props = {}) {
    if (root) { root.unmount(); root = null; }
    saved = 0;
    closed = 0;
    root = createRoot(document.getElementById("root"));
    root.render(React.createElement(QuickAddSheet, Object.assign({
      onClose: () => { closed += 1; },
      onSaved: () => { saved += 1; },
    }, props)));
    return true;
  },
  unmount() { if (root) { root.unmount(); root = null; } return true; },
  text() { return document.body.innerText; },
  counters() { return { saved, closed }; },
  hasPeopleInput() { const input = document.querySelector('input[aria-label="Với"]'); return input !== null && typeof input.value === "string"; },
  hasLocationInput() { const input = document.querySelector('input[aria-label="Địa điểm"]'); return input !== null && typeof input.value === "string"; },
  peopleValue() { const input = document.querySelector('input[aria-label="Với"]'); return input ? input.value : null; },
  locationValue() { const input = document.querySelector('input[aria-label="Địa điểm"]'); return input ? input.value : null; },
  setNativeValue(selector, value) {
    const input = document.querySelector(selector);
    if (!input) throw new Error("input not found: " + selector);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  setPeople(value) { return window.__h.setNativeValue('input[aria-label="Với"]', value); },
  setLocation(value) { return window.__h.setNativeValue('input[aria-label="Địa điểm"]', value); },
  setAmount(value) { return window.__h.setNativeValue('input[aria-label="Số tiền"]', value); },
  openDetails() {
    const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").trim() === "Thêm chi tiết");
    if (!button) throw new Error("details toggle not found");
    button.click();
    return true;
  },
  click(label) {
    const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  async rows() {
    const db = await openDb(OUTBOX_DB);
    try {
      if (!db.objectStoreNames.contains("intents")) return [];
      const tx = db.transaction("intents", "readonly");
      return await requestValue(tx.objectStore("intents").getAll());
    } finally { db.close(); }
  },
  config() {
    const cfg = window.__cfg;
    return { creates: cfg.creates, mutates: cfg.mutates, capabilities: cfg.capabilities, console: window.__console };
  },
};
`;

const harnessPlugin = {
  name: "transaction-details-harness",
  resolveId(id) {
    if (id === "virtual:transaction-details") return "\0virtual:transaction-details";
    return null;
  },
  load(id) {
    if (id === "\0virtual:transaction-details") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use("/__transaction_details", (_request, response) => {
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><html><head><meta charset='utf-8'><title>transaction details</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:transaction-details'></script></body></html>");
    });
  },
};

const waitFor = async (probe, label, timeout = 10_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

test("Quick Add detail fields: create, edit, clear, duplicate, capability gate, owner fence and echo rejection", { timeout: 240_000 }, async () => {
  const server = await createServer({
    root: appRoot,
    configFile: path.join(appRoot, "vite.config.ts"),
    plugins: [harnessPlugin],
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-transaction-details-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  let chrome;
  let socket;
  try {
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
      const timeout = setTimeout(() => reject(new Error("Chrome startup timeout")), 15000);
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
    const pending = new Map();
    socket.addEventListener("message", event => {
      const message = JSON.parse(event.data);
      if (!pending.has(message.id)) return;
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params = {}) => send(method, params, sessionId);
    const evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const text = () => evaluate("window.__h.text()");
    const counters = () => evaluate("window.__h.counters()");

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/__transaction_details` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the harness to load");

    // A. A fresh create sends the normalized people and the trimmed place in one
    // keyed POST; remind_at is never part of a web create; oversized input is
    // refused client-side with product copy and no network write.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the create form to paint");
    await evaluate("window.__h.openDetails()");
    await waitFor(async () => (await evaluate("window.__h.hasPeopleInput()")), "the Với input to appear");
    await evaluate("window.__h.setAmount('45000')");
    await evaluate("window.__h.setPeople(' An ,bình, an,, Lê   Nam ')");
    await evaluate("window.__h.setLocation('  Chợ Bến Thành  ')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the detailed create to verify");
    let config = await evaluate("window.__h.config()");
    assert.equal(config.creates.length, 1, "exactly one keyed create");
    const createBody = JSON.parse(config.creates[0].body);
    assert.deepEqual(createBody.with, ["An", "bình", "Lê Nam"], "people are normalized like native before freezing");
    assert.equal(createBody.location_label, "Chợ Bến Thành", "the place is trimmed before freezing");
    assert.equal("remind_at" in createBody, false, "a web create never schedules a reminder");
    await evaluate("window.__h.unmount()");

    // A2. Client validation fails closed on the 10/80/200 limits with no POST.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the second create form to paint");
    await evaluate("window.__h.openDetails()");
    await waitFor(async () => (await evaluate("window.__h.hasPeopleInput()")), "the Với input to appear");
    await evaluate("window.__h.setAmount('45000')");
    await evaluate("window.__h.setPeople(Array.from({ length: 11 }, (_, index) => 'Tên ' + index).join(','))");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("Mục Với tối đa 10 người."), "the people-limit message");
    config = await evaluate("window.__h.config()");
    assert.equal(config.creates.length, 0, "an invalid people list never reaches HTTP");
    await evaluate("window.__h.setPeople('An')");
    await evaluate("window.__h.setLocation('ạ'.repeat(201))");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("Địa điểm tối đa 200 ký tự."), "the location-limit message");
    config = await evaluate("window.__h.config()");
    assert.equal(config.creates.length, 0, "an oversized place never reaches HTTP");
    await evaluate("window.__h.unmount()");

    // B. Editing an existing row auto-opens the detail block, prefills its
    // values, shows the native reminder as a read-only fact and sends only the
    // changed key; remind_at is preserved by pure omission.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the editor to finish loading");
    await waitFor(async () => (await evaluate("window.__h.hasPeopleInput()")), "an existing row with details auto-opens the section");
    const editText = await text();
    assert.ok(editText.includes("Nhắc nhở: 08:00 09/12/2026"), "the native reminder is shown as a read-only fact");
    assert.equal(
      await evaluate("document.querySelector('input[aria-label=\"Nhắc nhở\"]') !== null"),
      false,
      "the reminder is never an editable input on web",
    );
    assert.equal(await evaluate("window.__h.peopleValue()"), "An", "people are prefilled from the row");
    assert.equal(await evaluate("window.__h.locationValue()"), "Chợ Bến Thành", "the place is prefilled from the row");
    await evaluate("window.__h.setPeople('An, Bình, an')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the people edit to verify");
    config = await evaluate("window.__h.config()");
    assert.equal(config.mutates.length, 1, "exactly one keyed PATCH");
    const editBody = JSON.parse(config.mutates[0].body);
    assert.deepEqual(editBody.with, ["An", "Bình"], "changed people are normalized and frozen");
    assert.equal("location_label" in editBody, false, "an untouched place is preserved by omission");
    assert.equal("remind_at" in editBody, false, "an ordinary web edit never touches the reminder");
    await evaluate("window.__h.unmount()");

    // C. Clearing people and place sends an explicit empty list / empty text,
    // and the next edit starts from the cleared values.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the editor to finish loading");
    await waitFor(async () => (await evaluate("window.__h.hasPeopleInput()")), "the clear editor to open");
    await evaluate("window.__h.setPeople('')");
    await evaluate("window.__h.setLocation('')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the cleared edit to verify");
    config = await evaluate("window.__h.config()");
    const clearBody = JSON.parse(config.mutates[0].body);
    assert.deepEqual(clearBody.with, [], "a cleared people list is an explicit empty array");
    assert.equal(clearBody.location_label, "", "a cleared place is explicit empty text");
    assert.equal("remind_at" in clearBody, false);
    await evaluate("window.__h.unmount()");

    // D. Duplicate copies people and place into the new draft but never the
    // reminder (which is not editable on web either).
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.mount({ duplicateFrom: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the editor to finish loading");
    await waitFor(async () => (await evaluate("window.__h.hasPeopleInput()")), "the duplicate editor to expose detail fields");
    assert.equal(await evaluate("window.__h.peopleValue()"), "An", "duplicate prefills people");
    assert.equal(await evaluate("window.__h.locationValue()"), "Chợ Bến Thành", "duplicate prefills the place");
    const duplicateText = await text();
    assert.ok(!duplicateText.includes("Nhắc nhở:"), "a duplicate is a new transaction and shows no reminder fact");
    await evaluate("window.__h.setAmount('20000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the duplicate create to verify");
    config = await evaluate("window.__h.config()");
    assert.equal(config.creates.length, 1, "duplicate sends exactly one create");
    const duplicateBody = JSON.parse(config.creates[0].body);
    assert.deepEqual(duplicateBody.with, ["An"], "duplicate copies With");
    assert.equal(duplicateBody.location_label, "Chợ Bến Thành", "duplicate copies Địa điểm");
    assert.equal("remind_at" in duplicateBody, false, "duplicate never copies the reminder");
    await evaluate("window.__h.unmount()");

    // E. Without the transaction_details_v1 feature the existing values are
    // read-only facts, and an ordinary edit still saves without carrying detail
    // write keys (and still preserves the server-side values).
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setFeatures([])");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the editor to finish loading");
    await waitFor(async () => (await text()).includes("Chợ Bến Thành"), "the read-only detail rows to paint");
    await waitFor(async () => (await text()).includes("Máy chủ hiện chưa cho phép web sửa"), "the missing-capability note");
    assert.equal(await evaluate("window.__h.hasPeopleInput()"), false, "no people input exists without the capability");
    assert.equal(await evaluate("window.__h.hasLocationInput()"), false, "no place input exists without the capability");
    await evaluate("window.__h.setAmount('21000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the capability-less ordinary edit to verify");
    config = await evaluate("window.__h.config()");
    assert.equal(config.mutates.length, 1);
    const gatedBody = JSON.parse(config.mutates[0].body);
    assert.equal("with" in gatedBody, false, "without a capability proof the write keys are omitted");
    assert.equal("location_label" in gatedBody, false, "so the server state is preserved untouched");
    assert.equal("remind_at" in gatedBody, false);
    await evaluate("window.__h.unmount()");

    // F. Owner fence: a late capability answer that arrives after the session
    // switched owners can never unlock the detail fields or leak a write.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.holdDetails()");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the editor to finish loading");
    await waitFor(async () => (await text()).includes("Chợ Bến Thành"), "the fenced editor to paint values");
    assert.equal(await evaluate("window.__h.hasPeopleInput()"), false, "fields stay read-only while the capability is unproved");
    await evaluate("window.__h.setSession('owner-b')");
    await evaluate("window.__h.releaseDetails()");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await evaluate("window.__h.hasPeopleInput()"), false, "a late capability answer under a new owner stays read-only");
    config = await evaluate("window.__h.config()");
    assert.equal(config.mutates.length + config.creates.length, 0, "no write was ever queued or sent during the fence test");
    await evaluate("window.__h.unmount()");

    // G. When the server drops the detail echo the receipt must be rejected:
    // the row stays queued/retryable and is never reported saved.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.dropDetailsEcho()");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the editor to finish loading");
    await waitFor(async () => (await evaluate("window.__h.hasPeopleInput()")), "the rejected-echo editor to open");
    await evaluate("window.__h.setPeople('An, Bình')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the unverified edit to stay queued");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 }, "a dropped detail echo is never reported saved");
    const queuedRows = await evaluate("window.__h.rows()");
    assert.equal(queuedRows.length, 1, "the rejected edit stays durable for retry");
    assert.equal(queuedRows[0].state, "retryWait");
    assert.deepEqual(queuedRows[0].body.with, ["An", "Bình"], "the frozen identity retains the detail writes");
    await evaluate("window.__h.unmount()");

    const finalConsole = (await evaluate("window.__h.config()")).console;
    assert.equal(finalConsole.filter(entry => !entry.includes("Download the React DevTools")).length, 0, `no console errors: ${JSON.stringify(finalConsole)}`);
  } finally {
    try { socket?.close(); } catch { /* already gone */ }
    try { chrome?.kill("SIGKILL"); } catch { /* already gone */ }
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
    await server.close();
  }
});
