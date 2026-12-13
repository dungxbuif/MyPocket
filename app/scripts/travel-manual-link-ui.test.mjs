// Manual existing-transaction Travel link acceptance (real Chromium).
//
// The REAL root page + router boots in a disposable headless Chromium profile;
// only window.fetch is stubbed per Bearer owner. The owner opens an ordinary
// server-backed row in the real Quick Add edit sheet and the separate
// "Chuyến đi" action drives PATCH /api/v1/transactions/{id}/travel with
// Mutation-Contract 2 under WEB-TRAVEL-MANUAL-LINK-20261210:
//   1. Only a fresh server-backed ordinary row shows the section. The trip
//      list is wallet-filtered, includes ended and completed trips, and drops
//      foreign-owner API rows.
//   2/3. Link and unlink send exactly one keyed PATCH with the exact frozen
//      body {event_id, expected_version}, validate the server receipt,
//      reload the ledger and close/reopen the editor so expected_version can
//      never be stale. The ordinary Lưu control stays a separate write.
//   4. Dirty ordinary fields block the Travel apply with a clear instruction
//      and produce no request.
//   5. A stale 409 VERSION_CONFLICT requires a reload; there is no silent
//      retry with a new key.
//   6/7. A network cut and a lost post-commit response both retain the frozen
//      key/body; the retry replays the same bytes and the server bumps the
//      version exactly once across both deliveries.
//   8. A cached offline snapshot row and a row with a waiting edit expose no
//      Travel action at all, while the same row is eligible again once the
//      ledger is live.
//   9. Owner/session fences drop a held A travel apply across a real logout →
//      B login: no A repaint, no A-token request, no ledger refresh for B.
// Every phase fits 375 px without horizontal overflow or console errors.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const waitFor = async (probe, label, timeout = 20_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

function seedFixture() {
  return {
    "owner-a": {
      wallets: [
        { id: "wallet-a-cash", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 125000, is_in_total: true, description: null },
        { id: "wallet-a-card", name: "Thẻ A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 40000, is_in_total: true, description: null },
      ],
      categories: [
        { id: "cat-a-coffee", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
        { id: "cat-a-salary", owner_id: null, parent_id: null, kind: "income", name: "Lương", icon_key: "cash", is_system: false, is_active: true, wallet_ids: [] },
      ],
      trips: [
        { id: "trip-hanoi", owner_id: "owner-a", name: "Hà Nội", context: null, wallet_id: null, starts_on: null, ends_on: null, active: true, icon_key: "airplane", completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-12-05T00:00:00Z" },
        { id: "trip-phuquoc", owner_id: "owner-a", name: "Phú Quốc", context: null, wallet_id: "wallet-a-cash", starts_on: null, ends_on: null, active: true, icon_key: "beach", completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-11-21T00:00:00Z", updated_at: "2026-12-06T00:00:00Z" },
        { id: "trip-sapa", owner_id: "owner-a", name: "Sapa cũ", context: null, wallet_id: null, starts_on: "2026-11-01", ends_on: "2026-11-04", active: false, icon_key: null, completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-10-28T00:00:00Z", updated_at: "2026-11-05T00:00:00Z" },
        { id: "trip-hue", owner_id: "owner-a", name: "Huế", context: null, wallet_id: "wallet-a-cash", starts_on: null, ends_on: null, active: false, icon_key: null, completed_at: "2026-11-25T00:00:00Z", spent_total: 0, transaction_count: 0, created_at: "2026-10-28T00:00:00Z", updated_at: "2026-11-25T00:00:00Z" },
        { id: "trip-hoian", owner_id: "owner-a", name: "Hội An", context: null, wallet_id: "wallet-a-card", starts_on: null, ends_on: null, active: true, icon_key: null, completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-10-28T00:00:00Z", updated_at: "2026-10-28T00:00:00Z" },
      ],
      ledger: [
        { id: "txn-a-coffee", owner_id: "owner-a", wallet_id: "wallet-a-cash", category_id: "cat-a-coffee", jar_id: null, type: "expense", amount: 25000, occurred_at: "SEED_NOW", note: "Sáng chính", included_in_reports: true, transfer_id: null, credit_kind: null, travel_event_id: null, created_at: "SEED_NOW", updated_at: "SEED_NOW", version: 3 },
        { id: "txn-a-linked", owner_id: "owner-a", wallet_id: "wallet-a-cash", category_id: "cat-a-coffee", jar_id: null, type: "expense", amount: 40000, occurred_at: "SEED_NOW", note: "Chiều liên kết", included_in_reports: true, transfer_id: null, credit_kind: null, travel_event_id: "trip-hanoi", created_at: "SEED_NOW", updated_at: "SEED_NOW", version: 5 },
        { id: "txn-a-salary", owner_id: "owner-a", wallet_id: "wallet-a-card", category_id: "cat-a-salary", jar_id: null, type: "income", amount: 3000000, occurred_at: "SEED_NOW", note: "Lương tháng", included_in_reports: true, transfer_id: null, credit_kind: null, travel_event_id: null, created_at: "SEED_NOW", updated_at: "SEED_NOW", version: 2 },
      ],
    },
    "owner-b": {
      wallets: [
        { id: "wallet-b-cash", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null },
      ],
      categories: [
        { id: "cat-b-tea", owner_id: null, parent_id: null, kind: "expense", name: "Trà", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
      ],
      trips: [
        { id: "trip-b-danang", owner_id: "owner-b", name: "Đà Nẵng", context: null, wallet_id: null, starts_on: null, ends_on: null, active: true, icon_key: "beach", completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z" },
      ],
      ledger: [
        { id: "txn-b-tea", owner_id: "owner-b", wallet_id: "wallet-b-cash", category_id: "cat-b-tea", jar_id: null, type: "expense", amount: 35000, occurred_at: "SEED_NOW", note: "Trà sữa B", included_in_reports: true, transfer_id: null, credit_kind: null, travel_event_id: null, created_at: "SEED_NOW", updated_at: "SEED_NOW", version: 2 },
      ],
    },
  };
}

// Harness runs inside the page; keep it free of template literals and ${} so
// the outer String.raw wrapper stays byte-faithful.
const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>travel manual link</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:travel-manual-link'></script></body></html>`;

const harnessPlugin = {
  name: "travel-manual-link-harness",
  resolveId(id) {
    if (id === "virtual:travel-manual-link") return "\0virtual:travel-manual-link";
    return null;
  },
  load(id) {
    if (id === "\0virtual:travel-manual-link") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
      const isDocument = pathname === "/" || pathname === "/transactions" || pathname === "/account";
      if (!isDocument) return next();
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(HARNESS_HTML);
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";
const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

const profileFor = (id) => ({
  id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const emails = { "owner-a": "owner-a@example.test", "owner-b": "owner-b@example.test" };

const { writeSession } = await import("/src/services/auth.ts");

function seedLedgerTimes() {
  const seed = ${JSON.stringify(seedFixture())};
  const now = new Date().toISOString();
  for (const key of Object.keys(seed)) {
    for (const row of seed[key].ledger) {
      for (const field of ["occurred_at", "created_at", "updated_at"]) {
        if (row[field] === "SEED_NOW") row[field] = now;
      }
    }
  }
  return seed;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const problem = (code, detail, status) => json({ status, code, detail }, status);
// One-shot failure flags live in sessionStorage so a flag raised before a
// full document navigation still fires exactly once on the next page load.
const loadFlags = () => {
  try { return JSON.parse(sessionStorage.getItem("mypocket.test.flags") || "{}") || {}; }
  catch { return {}; }
};
const state = { live: seedLedgerTimes(), requests: [], pending: [], gates: {}, console: [], flags: loadFlags(), travelAttempts: [], travelReceipts: {} };
const persistFlags = () => {
  try { sessionStorage.setItem("mypocket.test.flags", JSON.stringify(state.flags)); } catch { /* best effort */ }
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => state.console.push("window.error: " + String(event.message)));
window.addEventListener("unhandledrejection", (event) => state.console.push("unhandled: " + String(event.reason)));

function account(owner) { return state.live[owner]; }

function maybeDefer(owner, kind, makeValue) {
  if (!state.gates[owner + ":" + kind]) return Promise.resolve(makeValue());
  return new Promise((resolve, reject) => state.pending.push({ owner, kind, makeValue, resolve, reject, resolved: false }));
}

const TRAVEL_PATCH = /^\/api\/v1\/transactions\/([^\/]+)\/travel$/;

function handleTravel(method, pathName, owner, headers, bodyText) {
  const id = pathName.match(TRAVEL_PATCH)[1];
  const entry = {
    txnId: id,
    key: headers.get("Idempotency-Key"),
    contract: headers.get("Mutation-Contract"),
    auth: headers.get("Authorization") || "",
    body: bodyText,
    outcome: "",
  };
  state.travelAttempts.push(entry);
  if (state.flags.cutTravel) {
    entry.outcome = "cut";
    return Promise.reject(new TypeError("Failed to fetch (cut before server)"));
  }
  if (entry.key === null || entry.key === "" || !/^[\x20-\x7e]{1,128}$/.test(entry.key)) {
    entry.outcome = "invalid-key";
    return Promise.resolve(problem("INVALID_IDEMPOTENCY_KEY", "Idempotency-Key phải là một giá trị ASCII, dài từ 1 đến 128 byte.", 400));
  }
  if (entry.contract !== "2") {
    entry.outcome = "bad-contract";
    return Promise.resolve(problem("MUTATION_CONTRACT_REQUIRED", "Yêu cầu Soros máy chủ từ chối: thiếu Mutation-Contract: 2.", 400));
  }
  let body = null;
  try { body = JSON.parse(bodyText || ""); } catch { body = null; }
  const keys = body && typeof body === "object" ? Object.keys(body).sort().join(",") : "";
  if (keys !== "event_id,expected_version" || !Number.isSafeInteger(body.expected_version) || body.expected_version <= 0) {
    entry.outcome = "invalid-body";
    return Promise.resolve(problem("TRAVEL_BODY_INVALID", "Yêu cầu gắn chuyến không hợp lệ.", 400));
  }
  if (body.event_id !== null && (typeof body.event_id !== "string" || !body.event_id.trim())) {
    entry.outcome = "invalid-body";
    return Promise.resolve(problem("TRAVEL_BODY_INVALID", "Yêu cầu gắn chuyến không hợp lệ.", 400));
  }
  return maybeDefer(owner, "travelLink", () => {
    const row = account(owner).ledger.find((item) => item.id === id);
    if (!row) {
      entry.outcome = "not-found";
      return problem("NOT_FOUND", "Không tìm thấy giao dịch.", 404);
    }
    if (row.transfer_id || row.credit_kind || row.type === "adjustment") {
      entry.outcome = "not-ordinary";
      return problem("TRAVEL_TRANSACTION_INVALID", "Chỉ giao dịch thu/chi thường mới có thể gắn chuyến.", 400);
    }
    if (body.event_id !== null) {
      const event = account(owner).trips.find((item) => item.id === body.event_id);
      if (!event) {
        entry.outcome = "trip-not-found";
        return problem("NOT_FOUND", "Chuyến không tồn tại hoặc không thuộc tài khoản.", 404);
      }
      if (event.wallet_id !== null && event.wallet_id !== row.wallet_id) {
        entry.outcome = "trip-wallet";
        return problem("TRAVEL_WALLET_INVALID", "Chuyến không áp dụng cho ví của giao dịch.", 400);
      }
    }
    const stored = state.travelReceipts[owner + "|" + entry.key];
    const identity = id + "|" + (bodyText || "");
    if (stored && stored.identity !== identity) {
      entry.outcome = "key-reused";
      return problem("IDEMPOTENCY_KEY_REUSED", "Idempotency-Key đã được dùng cho nội dung khác.", 409);
    }
    let replayed = false;
    if (!stored) {
      if (row.version !== body.expected_version) {
        entry.outcome = "version-conflict";
        return problem("VERSION_CONFLICT", "Giao dịch đã thay đổi. Tải lại trước khi sửa.", 409);
      }
      row.travel_event_id = body.event_id;
      row.version = row.version + 1;
      row.updated_at = new Date().toISOString();
      state.travelReceipts[owner + "|" + entry.key] = { identity, data: JSON.stringify(row) };
    } else {
      replayed = true;
    }
    const receiptRow = JSON.parse(state.travelReceipts[owner + "|" + entry.key].data);
    if (state.flags.loseTravelResponse) {
      state.flags.loseTravelResponse = false;
      persistFlags();
      entry.outcome = replayed ? "replayed-lost" : "lost";
      throw new TypeError("Failed to fetch (response lost after commit)");
    }
    entry.outcome = replayed ? "replayed" : "applied";
    return Promise.resolve(json({
      data: receiptRow,
      meta: { mutation: { operation: "transaction.travel", idempotency_key: entry.key, status: "applied", replayed, resources: [{ type: "transaction", id, version: receiptRow.version }] } },
    }));
  }).catch((error) => { throw error; });
}

window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  const bodyText = typeof init.body === "string" ? init.body : "";
  state.requests.push({ path: pathName, method, auth });

  if (pathName === "/api/v1/login" && method === "POST") {
    const body = init.body ? JSON.parse(init.body) : {};
    const id = Object.keys(emails).find((key) => emails[key] === body.email) || "";
    if (!id) return json({ error: "email hoặc mật khẩu không đúng" }, 401);
    return json({ token: "token-" + id, expires_at: expiresAt, refresh_token: "refresh-" + id, refresh_expires_at: expiresAt, user: profileFor(id) });
  }
  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture session revoked" }, 401);
  if (!owner || !state.live[owner]) return json({ error: "unauthorized" }, 401);

  if (pathName === "/api/v1/auth/profile") return json({ data: profileFor(owner) });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Chào", stats: { wallet_count: account(owner).wallets.length, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/sync/capabilities") return json({ data: { contract_version: 1, enabled: false, operations: [], receipt_metadata: "/meta/mutation", idempotency_key_required_for_offline: true, transaction_create_context: "explicit_travel_v1" } });
  if (method === "GET" && pathName === "/api/v1/wallets") return json({ data: account(owner).wallets });
  if (method === "GET" && pathName === "/api/v1/categories") return json({ data: account(owner).categories });
  if (method === "GET" && pathName.startsWith("/api/v1/jars")) return json({ data: { month: "2026-12", timezone: "Asia/Ho_Chi_Minh", actual_income: 0, total_spent: 0, unassigned_spent: 0, total_allocated: 0, total_allocation_percent: 0, over_income: false, over_one_hundred_percent: false, jars: [], items: [] } });
  if (method === "GET" && pathName === "/api/v1/transactions") {
    if (state.flags.failTransactions) { state.flags.failTransactions = false; persistFlags(); return Promise.reject(new TypeError("Failed to fetch (transactions offline)")); }
    return maybeDefer(owner, "transactions", () => json({ data: account(owner).ledger.map((row) => ({ ...row })) }));
  }
  if (method === "GET" && pathName === "/api/v1/travel/events") {
    const rows = account(owner).trips.map((row) => ({ ...row }));
    if (owner === "owner-a" && state.flags.leakForeignTrip) {
      rows.push({ id: "trip-foreign", owner_id: "owner-b", name: "Chuyến ngoại lai", context: null, wallet_id: null, starts_on: null, ends_on: null, active: true, icon_key: null, completed_at: null, spent_total: 0, transaction_count: 0, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });
    }
    return json({ data: rows });
  }
  if (method === "PATCH" && TRAVEL_PATCH.test(pathName)) return handleTravel(method, pathName, owner, headers, bodyText);
  if (method === "GET") return json({ data: [] });
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

function sessionFor(owner) {
  return { token: "token-" + owner, user: profileFor(owner), expiresAt, refreshToken: "refresh-" + owner, refreshExpiresAt: expiresAt };
}

window.__h = {
  text: () => document.body.innerText,
  path: () => location.pathname + location.search,
  sessionOwner: () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } },
  requests: () => state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth),
  travelAttempts: () => state.travelAttempts.slice(),
  fixtureRow(owner, id) { return JSON.parse(JSON.stringify(account(owner).ledger.find((row) => row.id === id) || null)); },
  bumpRowVersion(owner, id) { const row = account(owner).ledger.find((item) => item.id === id); if (!row) throw new Error("row not found"); row.version = row.version + 1; return true; },
  setFlag(name, value) { state.flags[name] = value; persistFlags(); return true; },
  gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; },
  ungate(owner, kind) { delete state.gates[owner + ":" + kind]; return true; },
  pendingKeys: () => state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind),
  resolveKind(owner, kind) {
    const entries = state.pending.filter((entry) => !entry.resolved && entry.owner === owner && entry.kind === kind);
    for (const entry of entries) {
      entry.resolved = true;
      try { entry.resolve(entry.makeValue()); } catch (error) { entry.reject(error); }
    }
    return entries.length;
  },
  consoleEntries: () => state.console.slice(),
  overflow: () => ({ scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth }),
  selectOptions(label) {
    const select = document.querySelector("select[aria-label=" + JSON.stringify(label) + "]");
    if (!select) throw new Error("select not found: " + label);
    return { value: select.value, disabled: select.disabled, options: Array.from(select.options).map((option) => option.textContent || "") };
  },
  hasSelect(label) { return !!document.querySelector("select[aria-label=" + JSON.stringify(label) + "]"); },
  setSelect(label, value) {
    const select = document.querySelector("select[aria-label=" + JSON.stringify(label) + "]");
    if (!select) throw new Error("select not found: " + label);
    if (select.disabled) throw new Error("select is disabled: " + label);
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(select, String(value));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select.value;
  },
  setInput(label, value) {
    const input = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    if (!input) throw new Error("input not found: " + label);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  clickText(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickButtonContaining(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").includes(label) && !item.disabled);
    if (!button) throw new Error("button containing not found: " + label);
    button.click();
    return true;
  },
  buttonDisabled(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    return button.disabled;
  },
  buttonDisabledContaining(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").includes(label));
    if (!button) throw new Error("button containing not found: " + label);
    return button.disabled;
  },
  writeSessionFor(owner) { writeSession(sessionFor(owner)); return true; },
};

if (!localStorage.getItem(SESSION_KEY)) writeSession(sessionFor("owner-a"));
await import("/src/styles.css");
const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requests()");
const sessionOwner = () => evaluate("window.__h.sessionOwner()");
const travelAttempts = () => evaluate("window.__h.travelAttempts()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForGone = (needle, label, timeout = 20_000) => waitFor(async () => !(await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await evaluate("window.__h.pendingKeys()")).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);

const setSelect = (label, value) => evaluate(`window.__h.setSelect(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
const setInput = (label, value) => evaluate(`window.__h.setInput(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
const clickButtonContaining = (label) => evaluate(`window.__h.clickButtonContaining(${JSON.stringify(label)})`);
const selectSnapshot = (label) => evaluate(`window.__h.selectOptions(${JSON.stringify(label)})`);
const hasSelect = (label) => evaluate(`window.__h.hasSelect(${JSON.stringify(label)})`);
const buttonDisabled = (label) => evaluate(`window.__h.buttonDisabled(${JSON.stringify(label)})`);
const fixtureRow = (owner, id) => evaluate(`window.__h.fixtureRow(${JSON.stringify(owner)}, ${JSON.stringify(id)})`);
const setFlag = (name, value) => evaluate(`window.__h.setFlag(${JSON.stringify(name)}, ${JSON.stringify(value)})`);
const gate = (owner, kind) => evaluate(`window.__h.gate(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const ungate = (owner, kind) => evaluate(`window.__h.ungate(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);
const resolveKind = (owner, kind) => evaluate(`window.__h.resolveKind(${JSON.stringify(owner)}, ${JSON.stringify(kind)})`);

const APPLIED_BODY = (eventID, version) => `{"event_id":${eventID === null ? "null" : JSON.stringify(eventID)},"expected_version":${version}}`;
const TRAVEL_APPLY_BUTTON = "Lưu liên kết chuyến";
const TRAVEL_RETRY_BUTTON = "Thử gắn lại";
const TRAVEL_SELECT = "Chọn chuyến đi";

const openEditor = async (rowText) => {
  await clickButtonContaining(rowText);
  await waitForText("Sửa giao dịch", `the ${rowText} sheet opens`);
  await waitFor(async () => !(await text()).includes("Đang tải dữ liệu giao dịch..."), `the ${rowText} editor data to settle`);
};

// Opens an eligible row and waits until its trip picker has settled on the
// exact wallet-filtered option count, so select reads/writes never race the
// data load.
const openEditorForTravel = async (rowText, optionCount) => {
  await openEditor(rowText);
  await waitFor(async () => (await selectSnapshot(TRAVEL_SELECT)).options.length === optionCount, `the ${rowText} trip picker to settle (${optionCount} options)`);
};

const assertNoOverflow = async (label) => {
  const metrics = await evaluate("window.__h.overflow()");
  assert.ok(metrics.scrollWidth <= 376, `${label}: document scrollWidth ${metrics.scrollWidth} must fit 375px`);
  assert.ok(metrics.bodyScrollWidth <= 376, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit 375px`);
};

const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not raise browser errors or console errors`);
};

const ordinaryPatch = async () =>
  (await requests()).filter((line) => /^PATCH \/api\/v1\/transactions\/txn-[a-z-]+ [^ ]+$/.test(line));

const travelPatchLines = async () =>
  (await requests()).filter((line) => line.startsWith("PATCH /api/v1/transactions/") && line.includes("/travel "));

test("existing-row Travel link on the real root page: eligibility, wire contract, receipt, retry, fences", { timeout: 600_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-travel-manual-link-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    server = await createServer({ root: appRoot, configFile: path.join(appRoot, "vite.config.ts"), plugins: [harnessPlugin], server: { host: "127.0.0.1", port: 0, hmr: false } });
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
    const go = async (label) => {
      await call("Page.navigate", { url: `http://127.0.0.1:${port}/transactions` });
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", `${label}: harness boot`);
    };

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Runtime.evaluate", { expression: "localStorage.clear(); true", awaitPromise: true }).catch(() => undefined);
    await go("initial deep link");

    await t.test("375px: a fresh ordinary row shows the separate Chuyến đi section, wallet-filtered trips, foreign-row fail-close", async () => {
      await waitForText("Sáng chính", "owner A's ordinary row paints");
      assert.equal(await sessionOwner(), "owner-a", "the stored owner A session boots the real page");

      await setFlag("leakForeignTrip", false);
      await openEditorForTravel("Sáng chính", 5);

      // RED gate: the separate existing-row Travel action must exist.
      assert.ok((await text()).includes("Chuyến đi"), "the edit sheet shows the separate Chuyến đi section");
      assert.ok((await selectSnapshot(TRAVEL_SELECT)).value === "", "an unlinked row opens with Không gắn chuyến selected");
      const options = await selectSnapshot(TRAVEL_SELECT);
      assert.deepEqual(options.options, ["Không gắn chuyến", "Hà Nội", "Phú Quốc", "Sapa cũ", "Huế"], "the trip list offers all-wallet and wallet-matching trips including ended and completed ones");
      assert.ok(!options.options.includes("Hội An"), "a trip scoped to another wallet is not offered");
      assert.ok((await text()).includes(TRAVEL_APPLY_BUTTON), "the section carries its own apply action separate from the ordinary Lưu");
      assert.ok((await text()).includes("Lưu"), "the ordinary save control still exists");
      await clickText("Hủy");

      // A linked row shows its current link and permits explicit unlink.
      await openEditorForTravel("Chiều liên kết", 5);
      const linked = await selectSnapshot(TRAVEL_SELECT);
      assert.equal(linked.value, "trip-hanoi", "the current link is the selected trip");
      assert.deepEqual(linked.options, ["Không gắn chuyến", "Hà Nội", "Phú Quốc", "Sapa cũ", "Huế"], "the linked row offers the same wallet-filtered list");
      await clickText("Hủy");

      // Foreign-owner API rows fail closed even if the server leaks them.
      await setFlag("leakForeignTrip", true);
      await openEditorForTravel("Sáng chính", 5);
      const foreignCheck = await selectSnapshot(TRAVEL_SELECT);
      assert.ok(!foreignCheck.options.includes("Chuyến ngoại lai"), "a foreign-owner trip never becomes an option");
      await setFlag("leakForeignTrip", false);
      await clickText("Hủy");
      await assertNoOverflow("section visibility");
      await assertCleanConsole("section visibility");
    });

    await t.test("375px: link then unlink send exactly one keyed Mutation-Contract 2 PATCH each, validate the receipt and close/reopen fresh", async () => {
      await go("link subtest");
      await waitForText("Sáng chính", "owner A's row paints");

      await openEditorForTravel("Sáng chính", 5);
      await setSelect(TRAVEL_SELECT, "trip-phuquoc");
      await clickText(TRAVEL_APPLY_BUTTON);
      await waitForGone("Sửa giao dịch", "the editor closes after the verified link");

      const attempts = await travelAttempts();
      assert.equal(attempts.length, 1, "exactly one link attempt");
      assert.equal(attempts[0].outcome, "applied", "the attempt applied on the fake server");
      assert.equal(attempts[0].contract, "2", "the PATCH carries Mutation-Contract: 2");
      assert.equal(attempts[0].auth, "Bearer token-owner-a", "the PATCH rides A's stored Bearer");
      assert.match(attempts[0].key, /^[\x20-\x7e]{1,128}$/, "the PATCH carries one printable-ASCII Idempotency-Key");
      assert.equal(attempts[0].body, APPLIED_BODY("trip-phuquoc", 3), "the body is the exact frozen link payload keyed to the row version");
      assert.equal((await ordinaryPatch()).length, 0, "the travel apply never sends an ordinary PATCH");
      assert.deepEqual((await travelPatchLines()), ["PATCH /api/v1/transactions/txn-a-coffee/travel Bearer token-owner-a"], "exactly one travel PATCH reached the wire");
      const serverRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(serverRow.version, 4, "the server bumped the version exactly once");
      assert.equal(serverRow.travel_event_id, "trip-phuquoc", "the server persisted the link");
      assert.equal(serverRow.amount, 25000, "the link changed no ordinary field");
      const lines = await requests();
      const ledgerReads = lines.filter((line) => line === "GET /api/v1/transactions Bearer token-owner-a").length;
      assert.ok(ledgerReads >= 2, "the ledger was re-read after the travel apply so the close/reopen cannot carry a stale expected_version");

      // Reopen: the fresh version is used, and the explicit unlink works.
      await openEditorForTravel("Sáng chính", 5);
      const reopened = await selectSnapshot(TRAVEL_SELECT);
      assert.equal(reopened.value, "trip-phuquoc", "the reopened editor shows the server link");
      await setSelect(TRAVEL_SELECT, "");
      await clickText(TRAVEL_APPLY_BUTTON);
      await waitForGone("Sửa giao dịch", "the editor closes after the unlink");
      const unlinkAttempts = await travelAttempts();
      assert.equal(unlinkAttempts.length, 2, "the unlink is a second, separate attempt");
      assert.equal(unlinkAttempts[1].body, APPLIED_BODY(null, 4), "the unlink sends event_id:null against the reloaded version");
      assert.notEqual(unlinkAttempts[1].key, unlinkAttempts[0].key, "a new choice gets a fresh idempotency key");
      const unlinkedRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(unlinkedRow.travel_event_id, null, "the server cleared the link");
      assert.equal(unlinkedRow.version, 5, "the unlink bumped the version exactly once");
      await assertNoOverflow("link and unlink");
      await assertCleanConsole("link and unlink");
    });

    await t.test("375px: dirty ordinary fields block the Travel apply with a clear instruction and send nothing", async () => {
      await go("dirty subtest");
      await waitForText("Sáng chính", "owner A's row paints");

      await openEditor("Sáng chính");
      await setInput("Số tiền", "90000");
      const before = (await requests()).length;
      await clickText(TRAVEL_APPLY_BUTTON);
      const blocked = await text();
      assert.ok(blocked.includes("thay đổi chưa lưu"), "the blocked apply tells the owner to save or reopen first");
      assert.equal((await travelAttempts()).length, 0, "a dirty form sends no travel PATCH");
      assert.equal((await requests()).length, before, "a blocked travel apply issues no request at all");
      assert.ok((await text()).includes("Sửa giao dịch"), "the editor stays open with the persisted draft");
      await clickText("Hủy");

      const serverRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(serverRow.amount, 25000, "the discarded draft changed nothing server-side");
      assert.equal(serverRow.version, 3, "no version moved");
      await assertNoOverflow("dirty block");
      await assertCleanConsole("dirty block");
    });

    await t.test("375px: a stale 409 VERSION_CONFLICT requires a reload and never silently retries with a new key", async () => {
      await go("conflict subtest");
      await waitForText("Sáng chính", "owner A's row paints");
      await evaluate(`window.__h.bumpRowVersion("owner-a", "txn-a-coffee")`);

      await openEditorForTravel("Sáng chính", 5);
      await setSelect(TRAVEL_SELECT, "trip-sapa");
      await clickText(TRAVEL_APPLY_BUTTON);
      await waitForText("tải lại", "the conflict copy requires a ledger reload");
      const attempts = await travelAttempts();
      assert.equal(attempts.length, 1, "exactly one attempt: no hidden retry");
      assert.equal(attempts[0].outcome, "version-conflict", "the fake server answered the stale version with 409");
      assert.equal(attempts[0].body, APPLIED_BODY("trip-sapa", 3), "the client used its open-form version");
      const after = await selectSnapshot(TRAVEL_SELECT);
      assert.equal(after.disabled, false, "a terminal conflict releases the frozen attempt");
      assert.ok((await text()).includes(TRAVEL_APPLY_BUTTON), "the apply control is back to a fresh attempt");
      const serverRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(serverRow.travel_event_id, null, "the conflicted write changed nothing server-side");
      await clickText("Hủy");
      await assertNoOverflow("version conflict");
      await assertCleanConsole("version conflict");
    });

    await t.test("375px: a network cut retains the frozen key/body and the retry replays the same bytes", async () => {
      await go("cut subtest");
      await waitForText("Sáng chính", "owner A's row paints");

      await setFlag("cutTravel", true);
      await openEditorForTravel("Sáng chính", 5);
      await setSelect(TRAVEL_SELECT, "trip-sapa");
      await clickText(TRAVEL_APPLY_BUTTON);
      await waitForText(TRAVEL_RETRY_BUTTON, "the uncertain apply offers the frozen retry");
      const cut = await text();
      assert.ok(cut.includes("Thử gắn lại"), "the failure copy names the frozen retry");
      const afterCut = await selectSnapshot(TRAVEL_SELECT);
      assert.equal(afterCut.disabled, true, "the choice is locked until the prior attempt resolves");
      assert.equal(afterCut.value, "trip-sapa", "the frozen choice stays visible");
      let attempts = await travelAttempts();
      assert.equal(attempts.length, 1, "one wire attempt so far");
      assert.equal(attempts[0].outcome, "cut", "the attempt never reached a server response");
      assert.equal((await fixtureRow("owner-a", "txn-a-coffee")).version, 3, "nothing committed while the network was cut");

      await setFlag("cutTravel", false);
      await clickText(TRAVEL_RETRY_BUTTON);
      await waitForGone("Sửa giao dịch", "the retried link closes the editor");
      attempts = await travelAttempts();
      assert.equal(attempts.length, 2, "the retry is the second attempt with the same identity");
      assert.equal(attempts[1].key, attempts[0].key, "the retry keeps the frozen idempotency key");
      assert.equal(attempts[1].body, attempts[0].body, "the retry keeps the exact frozen body bytes");
      assert.equal(attempts[1].outcome, "applied", "the retry applied once");
      const serverRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(serverRow.version, 4, "the version bumped exactly once across both attempts");
      assert.equal(serverRow.travel_event_id, "trip-sapa", "the retried link persisted");
      await assertNoOverflow("cut retry");
      await assertCleanConsole("cut retry");
    });

    await t.test("375px: a lost post-commit response replays the stored receipt with one bump and accepted replayed flag", async () => {
      await go("lost-response subtest");
      await waitForText("Sáng chính", "owner A's row paints");

      await setFlag("loseTravelResponse", true);
      await openEditorForTravel("Sáng chính", 5);
      await setSelect(TRAVEL_SELECT, "trip-hue");
      await clickText(TRAVEL_APPLY_BUTTON);
      await waitForText(TRAVEL_RETRY_BUTTON, "the lost response keeps the editor uncertain");
      let attempts = await travelAttempts();
      assert.equal(attempts.length, 1, "the first delivery made exactly one wire attempt");
      assert.equal(attempts[0].outcome, "lost", "the response was lost after the commit");
      const committed = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(committed.version, 4, "the lost response still committed server-side");
      assert.equal(committed.travel_event_id, "trip-hue", "the committed link is server truth");
      assert.ok((await text()).includes("Sửa giao dịch"), "the sheet stays open: success is never optimistically claimed");

      await clickText(TRAVEL_RETRY_BUTTON);
      await waitForGone("Sửa giao dịch", "the replayed receipt closes the editor");
      attempts = await travelAttempts();
      assert.equal(attempts.length, 2, "the replay is the second delivery");
      assert.equal(attempts[1].key, attempts[0].key, "the replay reuses the frozen key");
      assert.equal(attempts[1].body, attempts[0].body, "the replay reuses the exact frozen body");
      assert.equal(attempts[1].outcome, "replayed", "the fake server answered the replay receipt");
      const serverRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(serverRow.version, 4, "the replay never bumps a second time");
      assert.equal(serverRow.travel_event_id, "trip-hue", "the replay left the committed link intact");
      const ordinary = await ordinaryPatch();
      assert.equal(ordinary.length, 0, "the ambiguous retry never sent a second link write with a new key");
      await assertNoOverflow("lost response replay");
      await assertCleanConsole("lost response replay");
    });

    await t.test("375px: a cached offline snapshot row exposes no Travel action", async () => {
      // The earlier subtests populated the owner-A IndexedDB read cache; a
      // full document reload whose live ledger GET fails paints that snapshot.
      await setFlag("failTransactions", true);
      await go("stale subtest");
      await waitForText("Đang hiển thị dữ liệu lưu gần nhất", "the cached snapshot banner");

      await openEditor("Sáng chính");
      const sheet = await text();
      assert.ok(sheet.includes("Sửa giao dịch"), "a stale ordinary row still opens the editor");
      assert.ok(!sheet.includes("Chuyến đi"), "a cached snapshot row exposes no Travel section");
      assert.ok(!sheet.includes(TRAVEL_APPLY_BUTTON), "a cached snapshot row exposes no Travel apply");
      assert.equal(await hasSelect(TRAVEL_SELECT), false, "no trip picker exists on a stale row");
      assert.equal((await travelAttempts()).length, 0, "no travel write was possible on the stale row");
      await clickText("Hủy");
      await assertNoOverflow("stale snapshot");
      await assertCleanConsole("stale snapshot");
    });

    await t.test("375px: an owner switch drops a held apply — no repaint, no A-token request, no ledger refresh", async () => {
      await go("owner fence subtest");
      await waitForText("Sáng chính", "owner A's row paints");

      await gate("owner-a", "travelLink");
      await openEditorForTravel("Sáng chính", 5);
      await setSelect(TRAVEL_SELECT, "trip-hanoi");
      await clickText(TRAVEL_APPLY_BUTTON);
      await waitForPending("owner-a", "travelLink");
      let attempts = await travelAttempts();
      assert.equal(attempts.length, 1, "the held apply reached the wire under A's token");
      assert.equal(attempts[0].auth, "Bearer token-owner-a", "the held apply started under A's Bearer");

      // The bottom sheet is a full-screen overlay, so the owner handoff a real
      // user can perform is: close the sheet with the apply still unresolved,
      // then log out and log in as B.
      await clickText("Hủy");
      await waitForGone("Sửa giao dịch", "the sheet closes with the apply still held");

      await clickText("Tài khoản");
      await waitForText("Đăng xuất", "the account panel");
      await clickText("Đăng xuất");
      await waitForText("Đăng nhập bằng email và mật khẩu", "the auth gate after logout");

      await setInput("Email", "owner-b@example.test");
      await setInput("Mật khẩu", "khong-phai-mat-khau-that");
      await clickText("Đăng nhập");
      await waitFor(async () => (await sessionOwner()) === "owner-b", "owner B's stored session");
      // The real login lands on the overview tab; open B's own ledger like a
      // user would before checking what the dropped A apply can repaint.
      await clickText("Giao dịch");
      await waitForText("Trà sữa B", "B's own ledger row paints");

      const mark = await evaluate("window.__h.requests().length");
      const resolvedCount = await resolveKind("owner-a", "travelLink");
      assert.ok(resolvedCount === 1, "the held A apply resolved with an applied receipt");
      await new Promise((resolve) => setTimeout(resolve, 500));
      const afterLines = await requests();
      assert.ok(afterLines.slice(mark).every((line) => !line.includes("Bearer token-owner-a")), "the dropped apply makes no request under A's Bearer");
      const body = await text();
      assert.ok(body.includes("Trà sữa B"), "B's own row keeps painting");
      assert.ok(!body.includes("Sáng chính"), "A's row cannot repaint under B");
      assert.ok(!body.includes("Đã cập nhật liên kết chuyến"), "the success copy never paints for a dropped apply");
      const serverRow = await fixtureRow("owner-a", "txn-a-coffee");
      assert.equal(serverRow.travel_event_id, "trip-hanoi", "the held write did commit on the server after the gate opened");
      await ungate("owner-a", "travelLink");
      await assertNoOverflow("owner fence");
      await assertCleanConsole("owner fence");
    });

    await t.test("375px: a row with a waiting queued edit exposes no Travel action, but a fresh B row does", async () => {
      await go("pending subtest");
      await waitForText("Trà sữa B", "owner B's row paints");
      assert.equal(await sessionOwner(), "owner-b", "the pending checks run as owner B");

      // Positive control: B's fresh row shows the section.
      await openEditorForTravel("Trà sữa B", 2);
      assert.ok((await text()).includes("Chuyến đi"), "B's fresh ordinary row shows the travel section");
      const bOptions = await selectSnapshot(TRAVEL_SELECT);
      assert.deepEqual(bOptions.options, ["Không gắn chuyến", "Đà Nẵng"], "B sees only B's wallet-applicable trips");
      await setInput("Số tiền", "50000");
      await clickText("Lưu");
      await waitForText("Đã lưu thay đổi trên thiết bị", "the ordinary save is a queued offline intent");

      await clickText("Hủy");
      await waitForText("Đang chờ đồng bộ", "the row paints its pending marker");
      const attempts = await travelAttempts();
      assert.equal(attempts.length, 0, "queueing the ordinary save never touches the travel route");

      // A row with a waiting edit is not openable at all: no editor — and
      // therefore no Travel action — can ever appear for it. The eligibility
      // rule itself is pinned by the pure service test (pendingIDs gate).
      const pendingRowDisabled = await evaluate(`window.__h.buttonDisabledContaining(${JSON.stringify("Trà sữa B")})`);
      assert.equal(pendingRowDisabled, true, "a row with a waiting queued edit exposes no editor and no Travel action");
      assert.equal(await hasSelect(TRAVEL_SELECT), false, "no trip picker exists while a queued edit is waiting");
      await assertNoOverflow("pending row");
      await assertCleanConsole("pending row");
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

test("source probes: the panel owns eligibility and the ordinary save stays travel-free", async () => {
  const panelSource = await readFile(new URL("../src/atomic/organisms/TransactionsPanel.tsx", import.meta.url), "utf8");
  const sheetSource = await readFile(new URL("../src/atomic/organisms/QuickAddSheet.tsx", import.meta.url), "utf8");
  const travelSource = await readFile(new URL("../src/services/travel.ts", import.meta.url), "utf8");

  assert.match(panelSource, /canLinkExistingTransactionTravel/, "TransactionsPanel decides eligibility through the shared pure rule");
  assert.match(panelSource, /travelLinkEligible=\{editingTravelLinkEligible\}/, "the panel hands the booking decision to the sheet as a prop");
  assert.match(sheetSource, /travelLinkEligible/, "the sheet accepts the parent's eligibility decision");
  assert.match(sheetSource, /buildQuickAddTransactionUpdateBody\(input, transaction\.version\)/, "the ordinary save keeps using the travel-free update body");
  assert.doesNotMatch(sheetSource, /submitMutationThroughRuntime\("transaction\.travel"/, "the travel write never enters the offline outbox");
  assert.match(travelSource, /applyTransactionTravelLink|export async function applyTransactionTravelLink/, "the focused service owns the keyed online travel write");
  assert.match(travelSource, /validateTransactionTravelLinkReceipt/, "the receipt validator lives in the focused service");
});
