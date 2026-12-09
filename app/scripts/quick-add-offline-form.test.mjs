// Quick Add offline FORM slice.
//
// Part 1 proves the pure contracts the sheet depends on: Travel selection,
// frozen create bodies and the queued-vs-verified state mapping.
// Part 2 drives the real QuickAddSheet in a disposable Chromium profile against
// real IndexedDB, so cache paint, queued status, fail-closed storage and the
// foreground drain are exercised through the actual form, not a mock.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

// ---------------------------------------------------------------------------
// Part 1: pure service contracts (Vite SSR, no browser required)
// ---------------------------------------------------------------------------
const ssr = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
const api = await ssr.ssrLoadModule("/src/services/transactions.ts");

const travel = (overrides) => ({
  id: "trip-1",
  owner_id: "owner-a",
  name: "Đà Lạt",
  context: null,
  wallet_id: null,
  starts_on: null,
  ends_on: null,
  completed_at: null,
  active: true,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...overrides,
});

const transactionInput = {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 45000,
  occurred_at: "2026-12-08T03:00:00Z",
  note: "  Cà phê  ",
  included_in_reports: true,
  travel_event_id: null,
};

assert.equal(api.travelEventApplies(travel({ wallet_id: null }), "wallet-1"), true, "unrestricted trip applies");
assert.equal(api.travelEventApplies(travel({ wallet_id: "wallet-1" }), "wallet-1"), true, "matching wallet applies");
assert.equal(api.travelEventApplies(travel({ wallet_id: "wallet-2" }), "wallet-1"), false, "another wallet is excluded");

assert.equal(
  api.defaultTravelEventID([travel()], "wallet-1"),
  "trip-1",
  "one active applicable trip is selected explicitly",
);
assert.equal(
  api.defaultTravelEventID([travel(), travel({ id: "trip-2" })], "wallet-1"),
  null,
  "several active trips stay unlinked instead of guessing",
);
assert.equal(
  api.defaultTravelEventID([
    travel({ id: "ended", active: false }),
    travel({ id: "completed", completed_at: "2026-12-02T00:00:00Z" }),
    travel({ id: "other-wallet", wallet_id: "wallet-2" }),
  ], "wallet-1"),
  null,
  "inactive, completed and other-wallet trips are never auto-linked",
);

const body = api.buildQuickAddTransactionBody(transactionInput, "trip-1");
assert.deepEqual(body, {
  wallet_id: "wallet-1",
  category_id: "category-1",
  jar_id: null,
  type: "expense",
  amount: 45000,
  occurred_at: "2026-12-08T03:00:00Z",
  included_in_reports: true,
  travel_event_id: "trip-1",
  auto_link_travel: false,
  note: "Cà phê",
}, "ordinary create freezes an explicit trip, disables auto-link and trims the note");
assert.equal("note" in api.buildQuickAddTransactionBody({ ...transactionInput, note: "   " }, null), false, "empty notes are omitted");
assert.equal(api.buildQuickAddTransactionBody(transactionInput, null).travel_event_id, null, "no-trip is explicit");
assert.equal(api.buildQuickAddTransactionBody(transactionInput, null).auto_link_travel, false, "an ordinary draft never re-links later");

const transferBody = api.buildQuickAddTransferBody({
  source_wallet_id: "wallet-1",
  destination_wallet_id: "wallet-2",
  amount: 25000,
  occurred_at: "2026-12-08T03:05:00Z",
  note: "  Nạp ví  ",
});
assert.deepEqual(transferBody, {
  source_wallet_id: "wallet-1",
  destination_wallet_id: "wallet-2",
  amount: 25000,
  occurred_at: "2026-12-08T03:05:00Z",
  note: "Nạp ví",
}, "transfer body keeps the exact frozen transfer fields");

assert.equal(api.classifyQuickAddCreateState("applied"), "verified", "only applied is verified");
for (const state of ["pending", "sending", "retryWait", null, undefined, "unknown"]) {
  assert.equal(api.classifyQuickAddCreateState(state), "queued", `${state} must stay queued`);
}
assert.equal(api.classifyQuickAddCreateState("blockedAuth"), "blocked");
assert.equal(api.classifyQuickAddCreateState("conflict"), "conflict");
assert.equal(api.classifyQuickAddCreateState("rejected"), "rejected");

const sheetSource = await readFile(new URL("../src/atomic/organisms/QuickAddSheet.tsx", import.meta.url), "utf8");
const fieldsSource = await readFile(new URL("../src/atomic/molecules/TransactionFields.tsx", import.meta.url), "utf8");

// New ordinary/transfer creates go through the owner-bound runtime: stable
// draft identity, durable enqueue, foreground drain, then status classification.
assert.match(sheetSource, /findReusableIntent\(\{ operation, body \}\)/);
assert.match(sheetSource, /enqueueCreate\(\{ operation, idempotencyKey, body \}\)/);
assert.match(sheetSource, /await runtime\.drain\(\)/);
assert.match(sheetSource, /await runtime\.listStatuses\(\)/);
assert.match(sheetSource, /classifyQuickAddCreateState\(persistedState\)/);
assert.equal(sheetSource.includes("await createTransaction("), false, "new ordinary creates never POST directly");
assert.equal(sheetSource.includes("await createTransfer("), false, "new transfer creates never POST directly");
assert.match(sheetSource, /findReusableIntent\(\{ operation, body, targetId \}\)/, "edits/deletes reuse by target too");
assert.match(sheetSource, /enqueueMutation\(\{ operation, idempotencyKey, targetId, body \}\)/, "edits/deletes use the durable versioned runtime");
assert.match(sheetSource, /buildQuickAddTransactionUpdateBody\(input, transaction\.version\)/, "an edit freezes the server version");
assert.match(sheetSource, /buildQuickAddTransactionDeleteBody\(transaction\.version\)/, "a delete freezes the server version");
assert.equal(sheetSource.includes("await updateTransaction("), false, "edits never PATCH directly");
assert.equal(sheetSource.includes("await deleteTransaction("), false, "deletes never DELETE directly");
assert.match(sheetSource, /COPY\.versionUnavailable/, "a missing version fails closed in the form");
assert.match(sheetSource, /target_busy/, "a second pending mutation is surfaced to the owner");

// The verified branch is the only place a create may call onSaved.
const verifiedIndex = sheetSource.indexOf('if (category === "verified")');
const createSavedIndex = sheetSource.indexOf("onSaved()", verifiedIndex);
assert.ok(verifiedIndex >= 0 && createSavedIndex > verifiedIndex, "verified receipts own the onSaved callback");
const queuedIndex = sheetSource.indexOf("setQueueCategory(category)");
assert.ok(queuedIndex > createSavedIndex, "queued results are reported through a distinct status");

// Cache first, then a background authenticated refresh; snapshots save only for
// the owner that started the fetch, and an owner change clears the paint.
assert.ok(
  sheetSource.indexOf('cache.load("wallets")') < sheetSource.indexOf("fetchWallets()"),
  "cached wallets paint before the network refresh",
);
assert.match(sheetSource, /if \(ownerChanged\(\)\) \{ abandon\(\); return; \}/);
assert.match(sheetSource, /cache\.save\("wallets", nextWallets, savedAt\)/);
assert.match(sheetSource, /cache\.save\("categories", nextCategories, savedAt\)/);
assert.match(sheetSource, /cache\.save\("travelEvents", nextEvents, savedAt\)/);
assert.match(sheetSource, /Đang hiển thị dữ liệu lưu gần nhất lúc/);
assert.match(sheetSource, /Đã lưu trên thiết bị\. Giao dịch đang chờ đồng bộ/);
assert.match(sheetSource, /chưa được máy chủ xác nhận/);

// Travel is a visible choice, including the explicit no-trip option.
assert.match(fieldsSource, /aria-label="Chọn chuyến đi"/);
assert.match(fieldsSource, /<option value="">Không gắn chuyến<\/option>/);

await ssr.close();
console.log("PASS: Quick Add offline form service contracts (travel, frozen bodies, queued state, sheet wiring).");

// ---------------------------------------------------------------------------
// Part 2: disposable Chromium drives the real QuickAddSheet + IndexedDB
// ---------------------------------------------------------------------------
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { QuickAddSheet } from "/src/atomic/organisms/QuickAddSheet.tsx";
import { openQuickAddReadCache } from "/src/services/quickAddReadCache.ts";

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
    { id: "wallet-2", name: "Ngân hàng", type: "basic", currency: "VND", opening_balance: 50000, current_balance: 80000, is_in_total: true, description: null },
  ],
  categories: [
    { id: "category-1", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê", system_key: null, icon_key: "coffee", is_system: false, is_active: true, wallet_ids: ["wallet-1"] },
    { id: "category-2", owner_id: null, parent_id: null, kind: "expense", name: "Ăn uống", system_key: null, icon_key: "food", is_system: false, is_active: true, wallet_ids: ["wallet-1"] },
  ],
  travelEvents: [
    { id: "trip-1", owner_id: "owner-a", name: "Đà Lạt", context: null, wallet_id: null, starts_on: null, ends_on: null, completed_at: null, active: true, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" },
  ],
};
const SAVED_AT = 1_760_000_000_000;
let root = null;
let saved = 0;
let closed = 0;
let queueChanged = 0;

const config = () => window.__cfg;
window.__console = [];
const originalConsoleError = console.error.bind(console);
console.error = (...args) => { window.__console.push(args.map(String).join(" ")); originalConsoleError(...args); };
window.addEventListener("error", (event) => { window.__console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__console.push("unhandled: " + String(event.reason)); });

window.__cfg = {
  mode: "online",
  owner: "owner-a",
  creates: [],
  capabilities: [],
  posts: new Map(),
  mutations: new Map(),
  mutates: [],
  mutationReceipts: new Map(),
  gate: null,
  gateStarted: false,
  loseOnce: false,
  loseMutationOnce: false,
  confirmDelete: true,
};
// Headless dialogs would block the delete flow; the test decides the answer.
window.confirm = () => window.__cfg.confirmDelete !== false;

window.fetch = async (url, init = {}) => {
  const target = String(url);
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const cfg = config();
  if (cfg.mode === "offline") throw new TypeError("offline");
  const isCapability = target.includes("/api/v1/sync/capabilities");
  if (isCapability) {
    cfg.capabilities.push({ cache: headers.get("Cache-Control"), auth: headers.get("Authorization") });
    if (cfg.mode === "capability404") return json({ error: "not_found" }, 404);
    return json({ data: {
      contract_version: 1,
      enabled: true,
      operations: ["transaction.create", "transfer.create", "transaction.update", "transaction.delete"],
      receipt_metadata: "/meta/mutation",
      idempotency_key_required_for_offline: true,
      transaction_create_context: "explicit_travel_v1",
      client_ids: true,
      versioned_writes: true,
    } });
  }
  if (method === "GET") {
    if (cfg.mode === "slowGet") {
      cfg.gateStarted = true;
      await cfg.gate;
    }
    if (target.endsWith("/api/v1/wallets")) return json({ data: fixtures.wallets });
    if (target.endsWith("/api/v1/categories")) return json({ data: fixtures.categories });
    if (target.endsWith("/api/v1/travel/events")) return json({ data: fixtures.travelEvents });
    if (target.includes("/api/v1/jars")) return json({ data: { month: "2026-12", timezone: "Asia/Ho_Chi_Minh", actual_income: 0, total_spent: 0, unassigned_spent: 0, total_allocated: 0, total_allocation_percent: 0, over_income: false, over_one_hundred_percent: false, jars: [], items: [] } });
    return json({ data: [] });
  }
  const key = headers.get("Idempotency-Key");
  const body = init.body ? JSON.parse(init.body) : {};
  if (method === "PATCH" || method === "DELETE") {
    const targetId = decodeURIComponent(new URL(target).pathname.split("/").pop());
    cfg.mutates.push({ method, target, key, auth: headers.get("Authorization"), contract: headers.get("Mutation-Contract"), body: init.body });
    cfg.posts.set(key, (cfg.posts.get(key) || 0) + 1);
    const replayedMutation = (cfg.mutationReceipts.get(key) || 0) > 0;
    if (!replayedMutation) cfg.mutationReceipts.set(key, 1);
    if (cfg.loseMutationOnce) {
      cfg.loseMutationOnce = false;
      throw new TypeError("socket hang up after versioned commit");
    }
    if (cfg.mode === "conflict") return json({ code: "VERSION_CONFLICT", detail: "stale version" }, 409);
    if (method === "DELETE") {
      return json({ data: [{ id: targetId }], meta: { mutation: { operation: "transaction.delete", idempotency_key: key, status: "applied", replayed: replayedMutation, resources: [{ type: "transaction", id: targetId, version: body.expected_version }] } } });
    }
    return json({ data: {
      id: targetId,
      owner_id: cfg.owner,
      wallet_id: body.wallet_id,
      category_id: body.category_id === undefined ? null : body.category_id,
      jar_id: body.jar_id === undefined ? null : body.jar_id,
      travel_event_id: null,
      type: body.type,
      amount: body.amount,
      occurred_at: body.occurred_at,
      note: body.note === undefined ? null : body.note,
      included_in_reports: body.included_in_reports,
      transfer_id: null,
      version: body.expected_version + 1,
    }, meta: { mutation: { operation: "transaction.update", idempotency_key: key, status: "applied", replayed: replayedMutation, resources: [{ type: "transaction", id: targetId, version: body.expected_version + 1 }] } } });
  }
  cfg.creates.push({ target, key, auth: headers.get("Authorization"), body: init.body });
  if (cfg.mode === "rejectCreate") return json({ error: "invalid" }, 422);
  cfg.posts.set(key, (cfg.posts.get(key) || 0) + 1);
  const replayed = (cfg.mutations.get(key) || 0) > 0;
  if (!replayed) cfg.mutations.set(key, 1);
  if (cfg.loseOnce) {
    cfg.loseOnce = false;
    throw new TypeError("socket hang up after commit");
  }
  const owner = cfg.owner;
  if (target.endsWith("/api/v1/transactions/transfer")) {
    const shared = {
      owner_id: owner,
      amount: body.amount,
      occurred_at: body.occurred_at,
      note: body.note === undefined ? null : body.note,
      included_in_reports: false,
      transfer_id: "transfer-" + key,
      category_id: null,
      jar_id: null,
      travel_event_id: null,
    };
    return json({ data: [
      { ...shared, id: "tx-out-" + key, wallet_id: body.source_wallet_id, type: "expense" },
      { ...shared, id: "tx-in-" + key, wallet_id: body.destination_wallet_id, type: "income" },
    ], meta: { mutation: { operation: "transfer.create", idempotency_key: key, status: "applied", replayed } } }, replayed ? 200 : 201);
  }
  return json({ data: {
    id: body.id ?? "tx-" + key,
    owner_id: owner,
    wallet_id: body.wallet_id,
    category_id: body.category_id === undefined ? null : body.category_id,
    jar_id: body.jar_id === undefined ? null : body.jar_id,
    travel_event_id: body.travel_event_id === undefined ? null : body.travel_event_id,
    type: body.type,
    amount: body.amount,
    occurred_at: body.occurred_at,
    note: body.note === undefined ? null : body.note,
    included_in_reports: body.included_in_reports,
    transfer_id: null,
    version: 1,
  }, meta: { mutation: { operation: "transaction.create", idempotency_key: key, status: "applied", replayed } } }, replayed ? 200 : 201);
};

window.__h = {
  async reset() {
    if (root) { root.unmount(); root = null; }
    await tick(80);
    await dropDb(OUTBOX_DB);
    await dropDb(CACHE_DB);
    localStorage.clear();
    saved = 0;
    closed = 0;
    queueChanged = 0;
    Object.assign(window.__cfg, {
      mode: "online",
      owner: "owner-a",
      creates: [],
      capabilities: [],
      posts: new Map(),
      mutations: new Map(),
      mutates: [],
      mutationReceipts: new Map(),
      gate: null,
      gateStarted: false,
      loseOnce: false,
      loseMutationOnce: false,
      confirmDelete: true,
    });
    fixtures.wallets = [
      { id: "wallet-1", name: "Tiền mặt", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 250000, is_in_total: true, description: null },
      { id: "wallet-2", name: "Ngân hàng", type: "basic", currency: "VND", opening_balance: 50000, current_balance: 80000, is_in_total: true, description: null },
    ];
    fixtures.categories = [
      { id: "category-1", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê", system_key: null, icon_key: "coffee", is_system: false, is_active: true, wallet_ids: ["wallet-1"] },
      { id: "category-2", owner_id: null, parent_id: null, kind: "expense", name: "Ăn uống", system_key: null, icon_key: "food", is_system: false, is_active: true, wallet_ids: ["wallet-1"] },
    ];
    fixtures.travelEvents = [
      { id: "trip-1", owner_id: "owner-a", name: "Đà Lạt", context: null, wallet_id: null, starts_on: null, ends_on: null, completed_at: null, active: true, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" },
    ];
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
  setMode(mode) { window.__cfg.mode = mode; return mode; },
  setOwner(owner) { window.__cfg.owner = owner; return owner; },
  trip(id, name) {
    return { id, owner_id: "owner-a", name, context: null, wallet_id: null, starts_on: null, ends_on: null, completed_at: null, active: true, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" };
  },
  setTravel(events) { fixtures.travelEvents = events; return true; },
  loseNextResponse() { window.__cfg.loseOnce = true; return true; },
  transaction(overrides = {}) {
    return Object.assign({
      id: "tx-edit-1",
      owner_id: "owner-a",
      wallet_id: "wallet-1",
      category_id: "category-1",
      jar_id: null,
      travel_event_id: "trip-1",
      type: "expense",
      amount: 20000,
      occurred_at: "2026-12-08T03:00:00Z",
      note: "Cà phê cũ",
      included_in_reports: true,
      transfer_id: null,
      created_at: "2026-12-08T03:00:00Z",
      updated_at: "2026-12-08T03:00:00Z",
      version: 4,
    }, overrides);
  },
  addFutureTrip() {
    fixtures.travelEvents.push({ id: "trip-future", owner_id: "owner-a", name: "Hà Nội", context: null, wallet_id: null, starts_on: null, ends_on: null, completed_at: null, active: true, created_at: "2026-12-08T00:00:00Z", updated_at: "2026-12-08T00:00:00Z" });
    return fixtures.travelEvents.length;
  },
  async seed(owner) {
    const cache = await openQuickAddReadCache({ ownerId: owner });
    await cache.save("wallets", fixtures.wallets, SAVED_AT);
    await cache.save("categories", fixtures.categories, SAVED_AT);
    await cache.save("travelEvents", fixtures.travelEvents.map((event) => ({ ...event, owner_id: owner })), SAVED_AT);
    await cache.close();
    return true;
  },
  async seedWithoutTravel(owner) {
    const cache = await openQuickAddReadCache({ ownerId: owner });
    await cache.save("wallets", fixtures.wallets, SAVED_AT);
    await cache.save("categories", fixtures.categories, SAVED_AT);
    await cache.close();
    return true;
  },
  mount(props = {}) {
    if (root) { root.unmount(); root = null; }
    saved = 0;
    closed = 0;
    root = createRoot(document.getElementById("root"));
    root.render(React.createElement(QuickAddSheet, Object.assign({
      onClose: () => { closed += 1; },
      onSaved: () => { saved += 1; },
      onQueueChanged: () => { queueChanged += 1; },
    }, props)));
    return true;
  },
  unmount() { if (root) { root.unmount(); root = null; } return true; },
  text() { return document.body.innerText; },
  counters() { return { saved, closed }; },
  queueChanges() { return queueChanged; },
  travelValue() {
    const select = document.querySelector('select[aria-label="Chọn chuyến đi"]');
    return select ? select.value : null;
  },
  pickTravel(id) {
    const select = document.querySelector('select[aria-label="Chọn chuyến đi"]');
    if (!select) throw new Error("travel selector not found");
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(select, id);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select.value;
  },
  setAmount(value) {
    const input = document.querySelector('input[aria-label="Số tiền"]');
    if (!input) throw new Error("amount input not found");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  setNote(value) {
    const input = document.querySelector('input[aria-label="Ghi chú"]');
    if (!input) throw new Error("note input not found");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  openDetails() {
    const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").trim() === "Thêm chi tiết");
    if (!button) throw new Error("details toggle not found");
    button.click();
    return true;
  },
  setTime(value) {
    const input = document.querySelector('input[aria-label="Giờ giao dịch"]');
    if (!input) throw new Error("time input not found");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  async pickToday() {
    const now = new Date();
    const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
    const open = document.querySelector('button[aria-label="Ngày giao dịch"]');
    if (!open) throw new Error("day button not found");
    open.click();
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const cell = document.querySelector('button[data-day="' + day + '"]');
      if (cell) { cell.click(); return day; }
      await tick(10);
    }
    throw new Error("day cell not found: " + day);
  },
  click(label) {
    const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickDelete() {
    const button = document.querySelector('button[aria-label="Xóa giao dịch"]');
    if (!button) throw new Error("delete button not found");
    button.click();
    return true;
  },
  blockIndexedDb(on) {
    if (on) {
      window.__realIdbOpen = window.__realIdbOpen || indexedDB.open;
      indexedDB.open = function () { throw new DOMException("denied", "SecurityError"); };
    } else if (window.__realIdbOpen) {
      indexedDB.open = window.__realIdbOpen;
    }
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
  async makeRetryReady(key) {
    const db = await openDb(OUTBOX_DB);
    try {
      const tx = db.transaction("intents", "readwrite");
      const store = tx.objectStore("intents");
      const rows = await requestValue(store.getAll());
      for (const row of rows) {
        if (row.idempotencyKey !== key) continue;
        store.put({ ...row, state: "pending", nextAttemptAt: null, leaseId: null, leaseExpiresAt: null });
      }
      await new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); tx.onerror = () => reject(tx.error); });
      return true;
    } finally { db.close(); }
  },
  async cacheRecord(owner, resource) {
    const db = await openDb(CACHE_DB);
    try {
      const tx = db.transaction("entries", "readonly");
      return await requestValue(tx.objectStore("entries").get(JSON.stringify([location.origin, owner, resource])));
    } finally { db.close(); }
  },
  config() {
    return {
      creates: window.__cfg.creates,
      capabilities: window.__cfg.capabilities,
      posts: [...window.__cfg.posts.entries()],
      mutations: [...window.__cfg.mutations.entries()],
      mutates: window.__cfg.mutates,
      gateStarted: window.__cfg.gateStarted,
      console: window.__console,
    };
  },
  makeGate() {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    window.__cfg.gate = gate;
    window.__cfg.gateStarted = false;
    window.__cfg.release = () => { window.__cfg.gateStarted = true; release(); };
    return true;
  },
  releaseGate() { if (window.__cfg.release) window.__cfg.release(); return true; },
};
`;

const harnessPlugin = {
  name: "quick-add-offline-form-harness",
  resolveId(id) {
    if (id === "virtual:quick-add-offline-form") return "\0virtual:quick-add-offline-form";
    return null;
  },
  load(id) {
    if (id === "\0virtual:quick-add-offline-form") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use("/__quick_add_offline_form", (_request, response) => {
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><html><head><meta charset='utf-8'><title>quick add offline form</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:quick-add-offline-form'></script></body></html>");
    });
  },
};

const waitFor = async (probe, label, timeout = 8000) => {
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test("Quick Add offline form paints last-known data, queues, and only reports verified receipts", { timeout: 180_000 }, async () => {
  const server = await createServer({
    root: appRoot,
    configFile: path.join(appRoot, "vite.config.ts"),
    plugins: [harnessPlugin],
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-quick-add-form-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  let chrome;
  let socket;
  try {
    await server.listen();
    const port = server.httpServer.address().port;
    chrome = spawn(chromePath, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
    const rows = () => evaluate("window.__h.rows()");
    const config = () => evaluate("window.__h.config()");

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/__quick_add_offline_form` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the harness to load");

    // A1. Offline open paints the owner-bound cache with an honest label, then a
    // queued create is durable but never reported as saved.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seed('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "cached wallets to paint");
    const cachedText = await text();
    assert.ok(cachedText.includes("dữ liệu lưu gần nhất lúc"), "a cached open is labelled last-known");
    assert.ok(!cachedText.includes("Đang tải dữ liệu giao dịch..."), "painted cache ends the loading state");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-1", "the sole applicable trip is visibly selected");
    await evaluate("window.__h.setAmount('45000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the offline queued status");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 }, "a queued create never calls onSaved/onClose");
    assert.ok(await evaluate("window.__h.queueChanges()") >= 1, "the page is notified while the queued form remains open");
    const offlineRows = await rows();
    assert.equal(offlineRows.length, 1, "the offline intent is durable in IndexedDB");
    assert.equal(offlineRows[0].state, "retryWait", "a failed capability check settles to retryWait");
    assert.equal(offlineRows[0].body.travel_event_id, "trip-1", "the sole trip is frozen explicitly");
    assert.equal(offlineRows[0].body.auto_link_travel, false, "replay never re-runs travel linking");
    assert.equal(offlineRows[0].body.wallet_id, "wallet-1");
    assert.equal(offlineRows[0].body.category_id, "category-1");
    assert.equal(Object.prototype.hasOwnProperty.call(offlineRows[0].body, "note"), false, "an empty note is not frozen as undefined");
    assert.equal((await config()).creates.length, 0, "offline never posts a keyless or keyed fallback");
    await evaluate("window.__h.unmount()");

    // A2. A commit with a lost response stays queued; the foreground retry
    // reuses the same UUID/body and is verified as one ledger mutation. A trip
    // that becomes active after the first attempt cannot re-link the draft.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the ambiguous-write form to load");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-1");
    await evaluate("window.__h.setAmount('45000')");
    await evaluate("window.__h.loseNextResponse()");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the ambiguous queued status");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 }, "a lost response is never reported saved");
    const ambiguousRows = await rows();
    assert.equal(ambiguousRows[0].state, "retryWait", "an ambiguous response keeps the intent for replay");
    const ambiguousConfig = await config();
    assert.equal(ambiguousConfig.creates.length, 1, "the first attempt reached the server");
    assert.equal(ambiguousConfig.mutations[0][1], 1, "the server committed exactly once");
    await evaluate("window.__h.addFutureTrip()");
    await evaluate(`window.__h.makeRetryReady(${JSON.stringify(ambiguousRows[0].idempotencyKey)})`);
    await evaluate("window.__h.click('Thử đồng bộ lại')");
    await waitFor(async () => (await counters()).saved === 1, "the verified retry to call onSaved");
    assert.equal((await counters()).closed, 1, "a verified receipt closes the sheet");
    const retriedRows = await rows();
    assert.equal(retriedRows[0].state, "applied", "only a validated receipt marks applied");
    const retriedConfig = await config();
    assert.equal(retriedConfig.creates.length, 2, "the retry is one additional POST");
    assert.equal(retriedConfig.creates[1].key, ambiguousRows[0].idempotencyKey, "the retry reuses the frozen UUID");
    assert.deepEqual(JSON.parse(retriedConfig.creates[1].body), ambiguousRows[0].body, "the retry sends the exact frozen body");
    assert.match(ambiguousRows[0].body.id, UUID_PATTERN, "the first attempt and replay share a client row ID");
    assert.equal(retriedRows[0].body.travel_event_id, "trip-1", "the future trip never re-links the queued draft");
    assert.equal(retriedConfig.mutations[0][1], 1, "replay still leaves one ledger mutation");
    assert.ok(retriedConfig.capabilities.length > 0 && retriedConfig.capabilities.every((entry) => entry.cache === "no-store" && entry.auth === "Bearer token-owner-a"), "every drain uses a fresh, authenticated capability check");
    await evaluate("window.__h.unmount()");

    // B. Several active trips stay unlinked until the owner chooses one.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.setTravel([window.__h.trip('trip-1','Đà Lạt'), window.__h.trip('trip-2','Hà Nội')])");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the online form to load");
    assert.equal(await evaluate("window.__h.travelValue()"), "", "multiple trips are never guessed");
    await evaluate("window.__h.pickTravel('trip-2')");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-2", "the owner can choose a trip explicitly");
    await evaluate("window.__h.setAmount('22000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the selected-trip create to verify");
    const selectedRows = await rows();
    assert.equal(selectedRows[0].body.travel_event_id, "trip-2", "the explicit choice is frozen");
    await evaluate("window.__h.unmount()");

    // C. A missing server capability holds the intent and performs zero POSTs.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('capability404')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the capability-404 form to load");
    await evaluate("window.__h.setAmount('31000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the unsupported status");
    assert.equal((await config()).creates.length, 0, "an unknown capability never falls back to a direct POST");
    assert.equal((await rows())[0].state, "retryWait", "the held intent keeps its key for recovery");
    assert.equal((await counters()).saved, 0, "an unsupported create is not saved");
    await evaluate("window.__h.unmount()");

    // D. Storage failure fails closed: no request and no false success.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.blockIndexedDb(true)");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the online form without storage");
    await evaluate("window.__h.setAmount('12000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("không thể lưu bản nháp an toàn"), "the fail-closed storage error");
    assert.equal((await config()).creates.length, 0, "unavailable IndexedDB blocks the financial write");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 });
    await evaluate("window.__h.blockIndexedDb(false)");
    await evaluate("window.__h.unmount()");

    // E. An owner switch while the GETs are still reading cannot paint or save
    // the old owner's snapshot.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('slowGet')");
    await evaluate("window.__h.makeGate()");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await config()).gateStarted === true, "the slow GETs to start");
    await evaluate("window.__h.setSession('owner-b')");
    await evaluate("window.__h.releaseGate()");
    await waitFor(async () => (await text()).includes("Phiên đăng nhập đã thay đổi"), "the owner-change guard");
    assert.ok(!(await text()).includes("Tiền mặt"), "the old owner's wallets are not painted");
    assert.equal(await evaluate("window.__h.cacheRecord('owner-a','wallets')"), undefined, "the old owner's snapshot is not saved after the switch");
    await evaluate("window.__h.unmount()");

    // F. A verified ordinary create: keyed POST after a fresh capability check,
    // receipt validation, then onSaved/onClose.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the verified form to load");
    await waitFor(async () => {
      const cached = await evaluate("window.__h.cacheRecord('owner-a','wallets')");
      return !!cached && cached.isFresh === false && cached.data.length === 2;
    }, "the successful GET snapshot to be saved");
    assert.equal(await evaluate("window.__h.travelValue()"), "trip-1", "the sole trip is selected");
    await evaluate("window.__h.setAmount('54321')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the verified create");
    assert.equal((await counters()).closed, 1);
    const verifiedConfig = await config();
    assert.equal(verifiedConfig.creates.length, 1);
    assert.ok(verifiedConfig.creates[0].target.endsWith("/api/v1/transactions"));
    assert.match(verifiedConfig.creates[0].key, UUID_PATTERN, "the durable intent uses a UUID");
    assert.equal(verifiedConfig.creates[0].auth, "Bearer token-owner-a");
    assert.equal(JSON.parse(verifiedConfig.creates[0].body).amount, 54321);
    assert.equal((await rows())[0].state, "applied");
    // Re-entering the exact verified content is a new ledger entry, not a replay
    // of the applied receipt. Only non-terminal intents may be coalesced.
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 2, "the identical verified create to be a new entry");
    const repeatConfig = await config();
    assert.equal(repeatConfig.creates.length, 2, "verified identical content is never coalesced");
    assert.notEqual(repeatConfig.creates[0].key, repeatConfig.creates[1].key, "a verified duplicate gets a new UUID");
    assert.notEqual(JSON.parse(repeatConfig.creates[0].body).id, JSON.parse(repeatConfig.creates[1].body).id, "two distinct creates never share a client row ID");
    const repeatRows = await rows();
    assert.equal(repeatRows.length, 2, "both verified entries stay durable");
    assert.ok(repeatRows.every((row) => row.state === "applied"), "both entries were verified");
    await evaluate("window.__h.unmount()");

    // G. Transfer uses the same owner-bound queue and the transfer route.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount({ transferOnly: true })");
    await waitFor(async () => (await text()).includes("Chuyển tiền đến ví khác"), "the transfer form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the transfer wallet defaults");
    await evaluate("window.__h.setAmount('30000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the verified transfer");
    const transferConfig = await config();
    assert.equal(transferConfig.creates.length, 1);
    assert.ok(transferConfig.creates[0].target.endsWith("/api/v1/transactions/transfer"));
    const transferBody = JSON.parse(transferConfig.creates[0].body);
    assert.equal(transferBody.amount, 30000);
    assert.equal(Object.prototype.hasOwnProperty.call(transferBody, "travel_event_id"), false, "transfer has no travel field");
    assert.equal((await rows())[0].operation, "transfer.create");
    assert.equal((await rows())[0].state, "applied");
    await evaluate("window.__h.unmount()");

    // H. Close a queued offline draft and reopen it: the same content must reuse
    // the original frozen UUID, then verify as exactly one ledger mutation.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seed('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the reopen scenario to load");
    await evaluate("window.__h.openDetails()");
    await evaluate("window.__h.pickToday()");
    await evaluate("window.__h.setTime('09:30')");
    await evaluate("window.__h.setAmount('45000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the first offline queue");
    const firstQueued = await rows();
    assert.equal(firstQueued.length, 1, "the first offline draft is durable");
    assert.equal(firstQueued[0].state, "retryWait", "the offline draft waits for retry");
    const queuedKey = firstQueued[0].idempotencyKey;
    await evaluate("window.__h.unmount()");

    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the reopened offline form to load");
    await evaluate("window.__h.openDetails()");
    await evaluate("window.__h.pickToday()");
    await evaluate("window.__h.setTime('09:30')");
    await evaluate("window.__h.setAmount('45000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the reopened offline queue");
    const reopenedQueued = await rows();
    assert.equal(reopenedQueued.length, 1, "the reopened identical draft does not add a second row");
    assert.equal(reopenedQueued[0].idempotencyKey, queuedKey, "the reopened draft reuses the frozen UUID before enqueue");
    assert.match(reopenedQueued[0].body.id, UUID_PATTERN, "the reopened draft keeps a client row ID");
    assert.equal((await config()).creates.length, 0, "the reopened offline draft still posts nothing");

    await evaluate("window.__h.setMode('online')");
    await evaluate(`window.__h.makeRetryReady(${JSON.stringify(queuedKey)})`);
    await evaluate("window.__h.click('Thử đồng bộ lại')");
    await waitFor(async () => (await counters()).saved === 1, "the reopened draft to verify");
    const reconciledConfig = await config();
    assert.equal(reconciledConfig.creates.length, 1, "the reopened draft sends one keyed POST");
    assert.equal(reconciledConfig.creates[0].key, queuedKey, "the POST uses the reused UUID");
    assert.equal(reconciledConfig.mutations.length, 1, "the ledger receives one mutation");
    assert.equal(reconciledConfig.mutations[0][1], 1, "one ledger write only");
    const reconciledRows = await rows();
    assert.equal(reconciledRows.length, 1, "the single durable intent settles");
    assert.equal(reconciledRows[0].state, "applied", "the reused intent verifies normally");
    await evaluate("window.__h.unmount()");

    // I. Reopening with different content must mint a new UUID.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seed('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the changed-content scenario to load");
    await evaluate("window.__h.openDetails()");
    await evaluate("window.__h.pickToday()");
    await evaluate("window.__h.setTime('09:30')");
    await evaluate("window.__h.setAmount('41000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the changed-content first queue");
    const changedFirst = await rows();
    assert.equal(changedFirst.length, 1);
    const changedKey = changedFirst[0].idempotencyKey;
    await evaluate("window.__h.unmount()");

    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the reopened changed-content form to load");
    await evaluate("window.__h.openDetails()");
    await evaluate("window.__h.pickToday()");
    await evaluate("window.__h.setTime('09:30')");
    await evaluate("window.__h.setAmount('41001')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the changed-content second queue");
    const changedRows = await rows();
    assert.equal(changedRows.length, 2, "different content creates a second intent");
    assert.equal(new Set(changedRows.map((row) => row.idempotencyKey)).size, 2, "different content gets a new UUID");
    assert.ok(changedRows.some((row) => row.idempotencyKey === changedKey), "the original queued UUID is still present");
    await evaluate("window.__h.unmount()");

    // J. A missing Travel snapshot is unknown, not an implicit no-trip choice.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seedWithoutTravel('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the partial cached form to load");
    await evaluate("window.__h.setAmount('42000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("Chưa có dữ liệu chuyến đi đã lưu"), "missing Travel snapshot to be rejected");
    assert.equal((await rows()).length, 0, "an unknown Travel context cannot enter the outbox");
    assert.equal((await counters()).saved, 0, "the missing Travel snapshot is never reported saved");
    await evaluate("window.__h.unmount()");

    // K. A verified ordinary edit goes through the versioned runtime: one keyed
    // PATCH carrying Mutation-Contract 2 and the exact frozen expected_version.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the edit form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the edit wallets to load");
    await evaluate("window.__h.setAmount('26000')");
    await evaluate("window.__h.setNote('Đã sửa')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the verified edit");
    const editConfig = await config();
    assert.equal(editConfig.creates.length, 0, "an edit never POSTs a create");
    assert.equal(editConfig.mutates.length, 1, "an edit sends exactly one versioned write");
    const editCall = editConfig.mutates[0];
    assert.equal(editCall.method, "PATCH");
    assert.ok(editCall.target.endsWith("/api/v1/transactions/tx-edit-1"), "the path names the server row");
    assert.equal(editCall.contract, "2", "the edit advertises Mutation-Contract 2");
    assert.match(editCall.key, UUID_PATTERN, "the durable edit carries a UUID");
    assert.equal(editCall.auth, "Bearer token-owner-a");
    const editBody = JSON.parse(editCall.body);
    assert.equal(editBody.expected_version, 4, "the edit freezes the loaded server version");
    assert.equal(editBody.amount, 26000);
    assert.equal(editBody.note, "Đã sửa");
    assert.equal(Object.prototype.hasOwnProperty.call(editBody, "travel_event_id"), false, "ordinary PATCH never smuggles travel");
    assert.equal((await counters()).closed, 1, "a verified edit closes the sheet");
    const editRows = await rows();
    assert.equal(editRows.length, 1);
    assert.equal(editRows[0].operation, "transaction.update");
    assert.equal(editRows[0].targetId, "tx-edit-1");
    assert.equal(editRows[0].body.expected_version, 4);
    assert.equal(editRows[0].state, "applied");
    await evaluate("window.__h.unmount()");

    // L. A verified delete freezes only expected_version and names the row in
    // the path; a row without a server version never sends anything.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the delete form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the delete wallets to load");
    await evaluate("window.__h.clickDelete()");
    await waitFor(async () => (await counters()).saved === 1, "the verified delete");
    const deleteConfig = await config();
    assert.equal(deleteConfig.mutates.length, 1);
    const deleteCall = deleteConfig.mutates[0];
    assert.equal(deleteCall.method, "DELETE");
    assert.ok(deleteCall.target.endsWith("/api/v1/transactions/tx-edit-1"));
    assert.equal(deleteCall.contract, "2");
    assert.deepEqual(JSON.parse(deleteCall.body), { expected_version: 4 }, "the delete body carries only the version");
    assert.equal((await counters()).closed, 1, "a verified delete closes the sheet");
    const deleteRows = await rows();
    assert.equal(deleteRows[0].operation, "transaction.delete");
    assert.equal(deleteRows[0].targetId, "tx-edit-1");
    assert.equal(deleteRows[0].state, "applied");
    await evaluate("window.__h.unmount()");

    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction({ version: 0 }) })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the versionless form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the versionless wallets to load");
    await evaluate("window.__h.clickDelete()");
    await waitFor(async () => (await text()).includes("Không thể xác định phiên bản hiện tại"), "the missing-version guard");
    assert.equal((await config()).mutates.length, 0, "a row without a version never reaches the wire");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 });
    await evaluate("window.__h.unmount()");

    // M. Offline edit: the change is durable with its target and frozen
    // version and nothing reaches the wire. Reopening online with the same
    // content reuses that frozen intent and verifies exactly one PATCH.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seed('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the offline edit form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the offline edit wallets to load");
    await evaluate("window.__h.setAmount('26000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the offline edit queue");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 }, "a queued edit is never reported saved");
    const offlineEditRows = await rows();
    assert.equal(offlineEditRows.length, 1);
    assert.equal(offlineEditRows[0].operation, "transaction.update");
    assert.equal(offlineEditRows[0].targetId, "tx-edit-1");
    assert.equal(offlineEditRows[0].body.expected_version, 4, "the queued edit keeps the frozen version");
    assert.equal(offlineEditRows[0].body.amount, 26000);
    assert.equal(Object.prototype.hasOwnProperty.call(offlineEditRows[0].body, "travel_event_id"), false, "no unsupported travel change is queued");
    assert.equal(offlineEditRows[0].state, "retryWait");
    assert.equal((await config()).mutates.length, 0, "offline never sends a keyless or unversioned PATCH");
    await evaluate("window.__h.unmount()");

    await evaluate("window.__h.setMode('online')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the reopened edit form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the reopened edit wallets to load");
    await evaluate("window.__h.setAmount('26000')");
    await evaluate(`window.__h.makeRetryReady(${JSON.stringify(offlineEditRows[0].idempotencyKey)})`);
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await counters()).saved === 1, "the reopened edit to verify");
    const retriedEditConfig = await config();
    assert.equal(retriedEditConfig.mutates.length, 1, "the reopened edit sends one PATCH");
    assert.equal(retriedEditConfig.mutates[0].key, offlineEditRows[0].idempotencyKey, "the reopened edit reuses the frozen key");
    assert.deepEqual(JSON.parse(retriedEditConfig.mutates[0].body), offlineEditRows[0].body, "the reopened edit sends the exact frozen body");
    assert.equal((await rows())[0].state, "applied", "only the verified receipt settles the edit");
    await evaluate("window.__h.unmount()");

    // A second, different edit of the same row while one is waiting fails
    // closed instead of stacking two version chains on one target.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seed('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the waiting-target form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the waiting-target wallets to load");
    await evaluate("window.__h.setAmount('26000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the waiting edit queue");
    await evaluate("window.__h.unmount()");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the busy-target form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the busy-target wallets to load");
    await evaluate("window.__h.setAmount('27000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang có một thay đổi khác chờ đồng bộ"), "the target-busy guard");
    assert.equal((await rows()).length, 1, "the blocked change adds no second row");
    assert.equal((await config()).mutates.length, 0);
    await evaluate("window.__h.unmount()");

    // N. A stale version is a visible conflict, never a silent overwrite.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.setMode('conflict')");
    await evaluate("window.__h.mount({ transaction: window.__h.transaction() })");
    await waitFor(async () => (await text()).includes("Sửa giao dịch"), "the conflicting edit form to load");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the conflicting edit wallets to load");
    await evaluate("window.__h.setAmount('26000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đã thay đổi ở nơi khác"), "the conflict message");
    const conflictRows = await rows();
    assert.equal(conflictRows[0].state, "conflict", "a 409 is terminal");
    assert.equal(conflictRows[0].lastErrorCode, "VERSION_CONFLICT");
    assert.deepEqual(await counters(), { saved: 0, closed: 0 }, "a conflict is never reported saved");
    assert.equal((await config()).mutates.length, 1, "a conflict is not retried in a loop");
    await evaluate("window.__h.unmount()");

    // A provisional create can be edited after capability failure without a
    // second create or an early PATCH; its client ID and trip stay frozen.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setSession('owner-a')");
    await evaluate("window.__h.seed('owner-a')");
    await evaluate("window.__h.setMode('offline')");
    await evaluate("window.__h.mount()");
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the offline create form to load");
    await evaluate("window.__h.setAmount('41000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the provisional create to queue");
    const provisional = (await rows())[0];
    assert.ok(UUID_PATTERN.test(provisional.body.id));
    await evaluate("window.__h.unmount()");
    await evaluate(`window.__h.mount({ transaction: window.__h.transaction({ id: ${JSON.stringify(provisional.body.id)}, amount: 41000, version: 1 }), offlineCreateRowID: ${JSON.stringify(provisional.rowId)} })`);
    await waitFor(async () => (await text()).includes("Tiền mặt"), "the provisional editor to load");
    await evaluate("window.__h.setAmount('42000')");
    await evaluate("window.__h.click('Lưu')");
    await waitFor(async () => (await text()).includes("đang chờ đồng bộ"), "the rewritten draft to remain queued");
    const editedProvisional = await rows();
    assert.equal(editedProvisional.length, 1);
    assert.equal(editedProvisional[0].rowId, provisional.rowId);
    assert.equal(editedProvisional[0].idempotencyKey, provisional.idempotencyKey);
    assert.equal(editedProvisional[0].body.id, provisional.body.id);
    assert.equal(editedProvisional[0].body.travel_event_id, provisional.body.travel_event_id);
    assert.equal(editedProvisional[0].body.amount, 42000);
    assert.equal((await config()).creates.length, 0);
    assert.equal((await config()).mutates.length, 0);
    await evaluate("window.__h.unmount()");

    console.log("PASS: real Chromium Quick Add offline form — cached paint, queued vs verified, owner switch, fail-closed storage and versioned edit/delete.");
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise(resolve => chrome.once("exit", resolve));
    }
    await server.close();
    await rm(chromeProfile, { recursive: true, force: true });
  }
});
