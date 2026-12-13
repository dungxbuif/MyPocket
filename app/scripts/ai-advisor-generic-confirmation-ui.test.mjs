// Finance Assistant generic confirmation cards (transaction create/update/delete/
// recategorize, wallet transfer, category create/update) on the REAL root page +
// TanStack router (disposable headless Chromium). Only window.fetch is stubbed.
//
// Native normalizes the seven persisted proposal aliases to three confirmation
// kinds (`AssistantCardType.normalized`); this suite proves the web parity:
//   1. all seven aliases render their native review card (title/subtitle/rows/
//      destructive delete warning), never the unsupported fallback;
//   2. the card is inert until the owner's single confirm click; repeated
//      clicks send exactly one confirm with the persisted conversation_id,
//      generation and the captured owner Bearer;
//   3. the first backend dispatch returns the canonical domain resource (not an
//      action status), so success needs action-specific proof: a transaction
//      resource matching the proposed id/fields, two transfer rows sharing one
//      transfer id and both wallets/amount, or a category resource matching
//      id/name/kind; delete is proven only by the observed HTTP 204 and an
//      empty 200 body is never proof;
//   4. a replay `status:"applied"` succeeds; `rejected` and unknown statuses
//      never paint success; a network failure keeps the proposal actionable
//      with history-reload guidance, and because the backend marks a failed
//      dispatch rejected, the retry meets a terminal `rejected` status;
//   5. malformed or unbound proposals are read-only without a live control;
//      privacy mask hides money; an owner switch or same-owner re-login during
//      a held confirm can never finish the old action;
//   6. the independent contract-review corrections: `occurred_at` is optional
//      for transaction create/update and transfer (the canonical handler
//      defaults it to now, so proof never matches dates when no instant was
//      proposed), category `kind:"debt"` is tool-valid, first-dispatch
//      category proof requires owner evidence, every alias sends the exact
//      persisted confirm body under the captured owner Bearer, long unbroken
//      names/notes wrap at 375 px, and no direct financial write ever leaves
//      the browser;
//   7. the canonical correction: TransactionHandler.validateTransactionInput
//      returns HTTP 400 when category_id is absent, so the proposal tools
//      require a category UUID on create/update and the web card keeps an
//      older malformed proposal visible but read-only with its own
//      explanation instead of promising a confirmation that cannot execute.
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

const waitFor = async (probe, label, timeout = 20_000) => {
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>assistant generic confirmation</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:assistant-generic-confirmation'></script></body></html>`;

const harnessPlugin = {
  name: "assistant-generic-confirmation-harness",
  resolveId(id) {
    if (id === "virtual:assistant-generic-confirmation") return "\0virtual:assistant-generic-confirmation";
    return null;
  },
  load(id) {
    if (id === "\0virtual:assistant-generic-confirmation") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      const isDocument = url === "/" || url === "/assistant" || url === "/owner-test" || url === "/masked-test";
      if (!isDocument) return next();
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(HARNESS_HTML);
    });
  },
};

// The seven persisted proposal aliases with the exact fields the Go proposal
// tools persist (backend/internal/usecase/ai_advisor_tools.go).
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import "/src/styles.css";
import { router } from "/src/router.tsx";
import { FinanceAssistantPanel } from "/src/atomic/organisms/FinanceAssistantPanel.tsx";

const SESSION_KEY = "mypocket.auth.session.v1";
const LEGACY_CONVERSATION_KEY = "mypocket.advisor.conversation";
window.__BOOT_ID = String(Date.now()) + ":" + Math.random();
const params = new URLSearchParams(location.search);
const state = {
  actions: [],
  console: [],
  forbiddenWrites: [],
  failConfirm: params.get("fail") === "confirm",
  confirmFailures: 0,
  rejectConfirm: params.get("mode") === "reject",
  unknownConfirm: params.get("mode") === "unknown",
  resourceConfirm: params.get("mode") === "resource" || params.get("mode") === "resource-mismatch" || params.get("mode") === "transfer-mismatch" || params.get("mode") === "cat-no-owner",
  transferMismatch: params.get("mode") === "transfer-mismatch",
  foreignOwner: params.get("mode") === "resource-mismatch",
  categoryNoOwner: params.get("mode") === "cat-no-owner",
  delete200: params.get("mode") === "delete-200",
  holdConfirm: params.get("hold") === "confirm",
  releaseConfirm: null,
};

const W_A = "11111111-1111-4111-8111-111111111111";
const W_B = "12121212-1212-4121-8121-121212121212";
const CAT_FOOD = "22222222-2222-4222-8222-222222222222";
const CAT_OTHER = "32323232-3232-4232-8232-323232323232";
const TXN_ID = "53535353-5353-4533-8533-535353535353";

// Whitespace-free strings prove 375 px wrapping without relying on the browser
// finding a space.
const LONG_NAME = "DanhMucMotaRatDaiKhongCoKhoangTrang".repeat(4);
const LONG_NOTE = "GhiChuMotKhoanChiRatDaiKhongCoKhoangTrang".repeat(20);
// The server clock the canonical handler substitutes when a proposal omits
// occurred_at; proof must never match dates when no instant was proposed.
const SERVER_NOW = "2026-12-10T04:58:00Z";

const VIEWS = {
  create: { action_id: "act-create", action: "create_transaction", conversation_id: "conv-1", generation: 2, status: "pending", wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 35000, occurred_at: "2026-12-05T08:30:00Z", note: "Cà phê sáng", included_in_reports: true },
  update: { action_id: "act-update", action: "update_transaction", conversation_id: "conv-1", generation: 2, status: "pending", transaction_id: TXN_ID, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 50000, occurred_at: "2026-12-06T02:00:00Z", note: "Sửa tiền", included_in_reports: true, expected_version: 1 },
  delete: { action_id: "act-delete", action: "delete_transaction", conversation_id: "conv-1", generation: 2, status: "pending", transaction_id: TXN_ID, expected_version: 1 },
  recategorize: { action_id: "act-recat", action: "recategorize_transaction", conversation_id: "conv-1", generation: 2, status: "pending", transaction_id: TXN_ID, category_id: CAT_OTHER, expected_version: 3 },
  transfer: { action_id: "act-transfer", action: "transfer_wallet", conversation_id: "conv-1", generation: 2, status: "pending", source_wallet_id: W_A, destination_wallet_id: W_B, amount: 200000, occurred_at: "2026-12-07T01:00:00Z", note: "Chuyển tiết kiệm" },
  "cat-create": { action_id: "act-cat-create", action: "create_category", conversation_id: "conv-1", generation: 2, status: "pending", name: "Sở thích", kind: "expense" },
  "cat-update": { action_id: "act-cat-update", action: "update_category", conversation_id: "conv-1", generation: 2, status: "pending", category_id: CAT_OTHER, name: "Giải trí", kind: "expense", expected_version: 2 },
  // Tool-valid minimal shapes from the Go proposal schemas: the canonical
  // transaction handler requires category_id on create/update (handled at
  // ledger write time), occurred_at stays optional on create/update and
  // transfer (the persisted view carries an empty string when the server
  // defaults it to now), and a category proposal may propose kind:"debt".
  "create-minimal": { action_id: "act-create-minimal", action: "create_transaction", conversation_id: "conv-1", generation: 2, status: "pending", wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 900000, occurred_at: "", note: "" },
  "update-noon": { action_id: "act-update-noon", action: "update_transaction", conversation_id: "conv-1", generation: 2, status: "pending", transaction_id: TXN_ID, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 50000, occurred_at: "", included_in_reports: true, expected_version: 1 },
  "transfer-noon": { action_id: "act-transfer-noon", action: "transfer_wallet", conversation_id: "conv-1", generation: 2, status: "pending", source_wallet_id: W_A, destination_wallet_id: W_B, amount: 120000, occurred_at: "", note: "" },
  "cat-debt": { action_id: "act-cat-debt", action: "create_category", conversation_id: "conv-1", generation: 2, status: "pending", name: "Vay mẹ", kind: "debt" },
  "cat-create-long": { action_id: "act-cat-create-long", action: "create_category", conversation_id: "conv-1", generation: 2, status: "pending", name: LONG_NAME, kind: "expense" },
  "update-clear-note": { action_id: "act-update-clear-note", action: "update_transaction", conversation_id: "conv-1", generation: 2, status: "pending", transaction_id: TXN_ID, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 50000, note: "", included_in_reports: false, expected_version: 1 },
  "cat-update-clear": { action_id: "act-cat-update-clear", action: "update_category", conversation_id: "conv-1", generation: 2, status: "pending", category_id: CAT_OTHER, name: "Giải trí", kind: "expense", parent_id: "", wallet_ids: [], icon_key: "tag", expected_version: 2 },
};
const PART_TYPES = {
  create: "transaction_creation_proposal",
  update: "transaction_update_proposal",
  delete: "transaction_delete_proposal",
  recategorize: "transaction_recategorize_proposal",
  transfer: "wallet_transfer_proposal",
  "cat-create": "category_creation_proposal",
  "cat-update": "category_update_proposal",
  "create-minimal": "transaction_creation_proposal",
  "update-clear-note": "transaction_update_proposal",
  "cat-update-clear": "category_update_proposal",
  "update-noon": "transaction_update_proposal",
  "transfer-noon": "wallet_transfer_proposal",
  "cat-debt": "category_creation_proposal",
  "cat-create-long": "category_creation_proposal",
};

function profile(owner) {
  return {
    id: owner,
    name: owner === "owner-a" ? "Chủ A" : "Chủ B",
    email: owner + "@example.test",
    timezone: "Asia/Ho_Chi_Minh",
    timezone_confirmed: true,
    created_at: "2026-01-01T00:00:00Z",
  };
}
function writeSession(owner, version = "") {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    token: "token-" + owner + version,
    user: profile(owner),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    refreshToken: "refresh-" + owner + version,
    refreshExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  }));
}
writeSession("owner-a");
localStorage.setItem(LEGACY_CONVERSATION_KEY + ":owner-a", "conv-1");

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

// A Page navigation reloads this harness, so the confirm log that must survive
// across visited aliases lives in sessionStorage.
function allActions() {
  try { return JSON.parse(sessionStorage.getItem("actions") || "[]"); } catch { return []; }
}
function pushAction(entry) {
  state.actions.push(entry);
  try { sessionStorage.setItem("actions", JSON.stringify([...allActions(), entry])); } catch { }
}

// The card may only compose the persisted advisor confirm endpoint. Any
// mutation that targets a financial resource directly is a contract violation
// and is recorded as a forbidden write for the suite to fail on.
const DIRECT_WRITE_METHODS = ["POST", "PATCH", "PUT", "DELETE"];
const DIRECT_WRITE_PATHS = /^\/api\/v1\/(transactions|transfers|wallets|categories|jars|budgets|obligations|portfolio|recurring)(\/|$)/;
function allForbiddenWrites() {
  try { return JSON.parse(sessionStorage.getItem("forbidden-writes") || "[]"); } catch { return []; }
}
function pushForbiddenWrite(entry) {
  state.forbiddenWrites.push(entry);
  try { sessionStorage.setItem("forbidden-writes", JSON.stringify(allForbiddenWrites().concat(entry))); } catch { }
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function kind() { return params.get("kind") || "create"; }
function currentView() {
  const base = VIEWS[kind()];
  const viewState = params.get("state");
  if (viewState === "applied") return { ...base, status: "applied", receipt: { action_id: base.action_id } };
  if (viewState === "rejected") return { ...base, status: "rejected" };
  if (viewState === "unbound") { const copy = { ...base }; delete copy.action_id; copy.generation = 0; return copy; }
  if (viewState === "invalid-action") return { ...base, action: "ledger_burn" };
  if (viewState === "invalid-fields") return { ...base, amount: 0, wallet_id: "", category_id: "" };
  // An older persisted proposal can predate the canonical requirement that a
  // create/update names a category; it stays visible, read-only and explained.
  if (viewState === "missing-category") { const copy = { ...base }; delete copy.category_id; return copy; }
  if (viewState === "long-note") return { ...base, note: LONG_NOTE };
  return base;
}
const message = {
  id: "msg-1",
  conversation_id: "conv-1",
  seq: 1,
  role: "assistant",
  created_at: "2026-11-06T03:00:00Z",
  parts: [
    { type: "text", text: "Mình có một đề xuất cho bạn." },
    { type: PART_TYPES[kind()], data: { view: currentView(), source: { timezone: "Asia/Ho_Chi_Minh" } } },
  ],
};
function authOf(init) {
  return new Headers(init.headers || {}).get("Authorization") || "";
}
function parseBody(init) {
  try { return init.body ? JSON.parse(init.body) : null; } catch { return null; }
}

// First backend dispatch returns the canonical domain resource for the reused
// ordinary handler. The advisor dispatch carries Idempotency-Key: <action id>
// server-side, so the transaction/transfer handlers attach the realistic
// meta.mutation receipt; the category handler returns plain data with HTTP
// 200. An omitted proposal occurred_at becomes the server's now (SERVER_NOW).
function mutationMeta(operation, key, resources) {
  const mutation = { operation: operation, idempotency_key: key, status: "applied", replayed: false };
  if (resources) mutation.resources = resources;
  return { mutation: mutation };
}
function firstDispatchResponse() {
  const owner = state.foreignOwner ? "owner-b" : "owner-a";
  if (kind() === "create") return json({ data: { id: "45454545-4545-4545-8545-454545454545", owner_id: owner, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 35000, occurred_at: "2026-12-05T08:30:00Z", note: "Cà phê sáng", included_in_reports: true }, meta: mutationMeta("transaction.create", "act-create") }, 201);
  if (kind() === "create-minimal") return json({ data: { id: "49494949-4949-4549-8549-494949494949", owner_id: owner, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 900000, occurred_at: SERVER_NOW, note: null, included_in_reports: true }, meta: mutationMeta("transaction.create", "act-create-minimal") }, 201);
  if (kind() === "update") return json({ data: { id: TXN_ID, owner_id: owner, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 50000, occurred_at: "2026-12-06T02:00:00Z", note: "Sửa tiền", included_in_reports: true, version: 2 }, meta: mutationMeta("transaction.update", "act-update", [{ id: TXN_ID, version: 2 }]) }, 200);
  if (kind() === "update-noon") return json({ data: { id: TXN_ID, owner_id: owner, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 50000, occurred_at: SERVER_NOW, note: null, included_in_reports: true, version: 2 }, meta: mutationMeta("transaction.update", "act-update-noon", [{ id: TXN_ID, version: 2 }]) }, 200);
  if (kind() === "update-clear-note") return json({ data: { id: TXN_ID, owner_id: owner, wallet_id: W_A, category_id: CAT_FOOD, type: "expense", amount: 50000, occurred_at: "2026-12-06T02:00:00Z", note: null, included_in_reports: false, version: 2 }, meta: mutationMeta("transaction.update", "act-update-clear-note", [{ id: TXN_ID, version: 2 }]) }, 200);
  if (kind() === "recategorize") return json({ data: { id: TXN_ID, owner_id: owner, wallet_id: W_A, category_id: CAT_OTHER, type: "expense", amount: 40000, occurred_at: "2026-12-05T08:30:00Z", note: null, included_in_reports: true, version: 4 }, meta: mutationMeta("transaction.update", "act-recat", [{ id: TXN_ID, version: 4 }]) }, 200);
  if (kind() === "delete") return new Response(null, { status: 204 });
  if (kind() === "transfer" || kind() === "transfer-noon") {
    const mismatched = state.transferMismatch;
    const when = mismatched ? "2026-12-07T01:00:00Z" : kind() === "transfer-noon" ? SERVER_NOW : "2026-12-07T01:00:00Z";
    const transferID = mismatched ? "tr-1" : "transfer-noon-1";
    return json({ data: [
      { id: "65656565-6565-4655-8655-656565656565", owner_id: owner, wallet_id: W_A, category_id: "sys-out", type: "expense", amount: kind() === "transfer-noon" ? 120000 : 200000, occurred_at: when, note: kind() === "transfer-noon" ? "" : "Chuyển tiết kiệm", included_in_reports: false, transfer_id: transferID },
      { id: "75757575-7575-4575-8575-757575757575", owner_id: owner, wallet_id: W_B, category_id: "sys-in", type: "income", amount: kind() === "transfer-noon" ? 120000 : 200000, occurred_at: when, note: kind() === "transfer-noon" ? "" : "Chuyển tiết kiệm", included_in_reports: false, transfer_id: mismatched ? "transfer-2" : transferID },
    ], meta: mutationMeta("transfer.create", kind() === "transfer-noon" ? "act-transfer-noon" : "act-transfer") }, 201);
  }
  if (kind() === "cat-create") return json({ data: { id: "85858585-8585-4585-8585-858585858585", owner_id: owner, name: "Sở thích", kind: "expense", version: 1 } }, 200);
  if (kind() === "cat-update") return json({ data: { id: CAT_OTHER, owner_id: owner, name: "Giải trí", kind: "expense", version: 3 } }, 200);
  if (kind() === "cat-update-clear") return json({ data: { id: CAT_OTHER, owner_id: owner, name: "Giải trí", kind: "expense", parent_id: null, wallet_ids: [], icon_key: "tag", version: 3 } }, 200);
  if (kind() === "cat-debt") {
    const row = state.categoryNoOwner
      ? { id: "97979797-9797-4597-8597-979797979797", name: "Vay mẹ", kind: "debt", version: 1 }
      : { id: "97979797-9797-4597-8597-979797979797", owner_id: owner, name: "Vay mẹ", kind: "debt", version: 1 };
    return json({ data: row }, 200);
  }
  return json({ data: null });
}

window.fetch = async function (input, init) {
  init = init || {};
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const auth = authOf(init);
  if (DIRECT_WRITE_METHODS.includes(method) && DIRECT_WRITE_PATHS.test(pathName)) {
    pushForbiddenWrite({ method, path: pathName });
    return json({ error: "the browser may not write financial resources directly" }, 400);
  }
  if (pathName === "/api/v1/auth/profile") return json({ data: profile(auth.includes("owner-b") ? "owner-b" : "owner-a") });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Xin chào", stats: { wallet_count: 0, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/wallets") return json({ data: [] });
  if (pathName === "/api/v1/ai/advisor/capabilities") return json({ data: { enabled: true, write: true, parts_version: 1, tools: [], actions: ["create_transaction", "update_transaction", "delete_transaction", "recategorize_transaction", "transfer_wallet", "create_category", "update_category"] } });
  if (pathName === "/api/v1/ai/advisor/overview") return json({ data: null });
  if (pathName === "/api/v1/ai/advisor/conversation/messages") {
    return json({ data: auth.includes("owner-b") ? [] : [message] });
  }
  if (pathName.startsWith("/api/v1/ai/advisor/actions/") && pathName.endsWith("/confirm") && method === "POST") {
    pushAction({ method, path: pathName, body: parseBody(init), auth });
    const applied = () => json({ data: { status: "applied", receipt: { action_id: "applied-1" } } });
    if (state.resourceConfirm) return firstDispatchResponse();
    if (state.delete200) return new Response(null, { status: 200 });
    if (state.failConfirm) {
      // The real backend's deferred MarkAction records a failed dispatch as
      // rejected, so the next confirm of the same action returns that
      // status instead of a second failure.
      state.confirmFailures += 1;
      if (state.confirmFailures === 1) return json({ error: "fixture confirm failure" }, 500);
      return json({ data: { status: "rejected", receipt: { action_id: "rejected-after-failed-dispatch" } } });
    }
    if (state.rejectConfirm) return json({ data: { status: "rejected", receipt: { action_id: "rejected-1" } } });
    if (state.unknownConfirm) return json({ data: {} });
    if (state.holdConfirm) return new Promise((resolve) => { state.releaseConfirm = () => resolve(applied()); });
    return applied();
  }
  return json({ data: null });
};

function text() { return document.body.innerText; }
function actions() { return state.actions.slice(); }
function overflow() {
  const doc = document.documentElement;
  return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, bodyScrollWidth: document.body.scrollWidth };
}
function clickText(label) {
  const element = [...document.querySelectorAll("button, a")].find((item) => item.textContent.trim() === label);
  if (!element) return false;
  element.click();
  return true;
}
function clickConfirmTwice() {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim().startsWith("Xác nhận "));
  if (!button) return false;
  button.click();
  button.click();
  return true;
}
function hasConfirmButton() {
  return [...document.querySelectorAll("button")].some((item) => item.textContent.trim().startsWith("Xác nhận "));
}

let setOwner = () => undefined;
function OwnerHarness() {
  const [owner, set] = React.useState("owner-a");
  setOwner = (next) => {
    writeSession(next);
    set(next);
  };
  return React.createElement(FinanceAssistantPanel, { key: owner, ownerID: owner, masked: false });
}

window.__h = {
  text, actions, allActions, overflow, clickText, clickConfirmTwice, hasConfirmButton,
  forbiddenWrites: () => state.forbiddenWrites.slice(),
  allForbiddenWrites: () => allForbiddenWrites(),
  path: () => location.pathname,
  consoleEntries: () => state.console.slice(),
  releaseConfirm: () => { if (!state.releaseConfirm) return false; state.releaseConfirm(); state.releaseConfirm = null; return true; },
  confirmPending: () => !!state.releaseConfirm,
  relogin: (owner) => { writeSession(owner, "-v2"); },
  switchOwner: (owner) => { setOwner(owner); },
};

const root = createRoot(document.getElementById("root"));
if (location.pathname === "/owner-test") {
  root.render(React.createElement(OwnerHarness));
} else if (location.pathname === "/masked-test") {
  root.render(React.createElement(FinanceAssistantPanel, { ownerID: "owner-a", masked: true }));
} else {
  root.render(React.createElement(RouterProvider, { router }));
}
`;

let server;
let chrome;
let socket;
let call;
let evaluate;

const text = () => evaluate("window.__h.text()");
const overflow = () => evaluate("window.__h.overflow()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const actions = () => evaluate("window.__h.actions()");
const allActions = () => evaluate("window.__h.allActions()");
const allForbiddenWrites = () => evaluate("window.__h.allForbiddenWrites()");

async function assertNoDirectFinancialWrite(label) {
  const writes = await allForbiddenWrites();
  assert.equal(writes.length, 0, `${label}: the card composed a direct financial write ${JSON.stringify(writes)}`);
}

async function setViewport(width) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height: width >= 1200 ? 900 : 812,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
}

async function assertNoOverflow(label) {
  const metrics = await overflow();
  assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1 && metrics.bodyScrollWidth <= metrics.clientWidth + 1, `${label}: horizontal overflow ${JSON.stringify(metrics)}`);
}

async function goto(port, startPath) {
  await call("Page.navigate", { url: `http://127.0.0.1:${port}${startPath}` });
  await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the assistant harness to load");
}

async function withBrowser(startPath, run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-assistant-generic-confirmation-"));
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
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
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
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    await setViewport(375);
    await goto(port, startPath);
    await run(port);
  } finally {
    socket?.close();
    socket = undefined;
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise((resolve) => chrome.once("exit", resolve));
    }
    chrome = undefined;
    await server?.close();
    server = undefined;
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
}

const LONG_NAME = "DanhMucMotaRatDaiKhongCoKhoangTrang".repeat(4);
const LONG_NOTE = "GhiChuMotKhoanChiRatDaiKhongCoKhoangTrang".repeat(20);

const ALIAS_CARDS = [
  ["create", "/assistant?kind=create", "Giao dịch mới", "Xác nhận thêm giao dịch"],
  ["update", "/assistant?kind=update", "Sửa giao dịch", "Xác nhận sửa giao dịch"],
  ["delete", "/assistant?kind=delete", "Xóa giao dịch", "Xác nhận xóa giao dịch"],
  ["recategorize", "/assistant?kind=recategorize", "Đổi danh mục", "Xác nhận đổi danh mục"],
  ["transfer", "/assistant?kind=transfer", "Chuyển tiền giữa ví", "Xác nhận chuyển tiền"],
  ["cat-create", "/assistant?kind=cat-create", "Danh mục mới", "Xác nhận tạo danh mục"],
  ["cat-update", "/assistant?kind=cat-update", "Sửa danh mục", "Xác nhận sửa danh mục"],
];

test("all seven native alias part types render their confirmation card, never the unsupported fallback", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=create", async (port) => {
    for (const [alias, startPath, title, confirmLabel] of ALIAS_CARDS) {
      await goto(port, startPath);
      await waitForText(title, `the ${alias} alias confirmation card`);
      const body = await text();
      assert.doesNotMatch(body, /chưa hỗ trợ hiển thị/, `${alias} is not the unsupported fallback`);
      assert.doesNotMatch(body, /Nội dung trợ lý chưa được hỗ trợ/, `${alias} is not the malformed-envelope fallback`);
      assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, `${alias} renders its confirmation control`);
      assert.equal((await actions()).length, 0, `${alias} never writes before the owner confirms`);
      assert.equal((await allActions()).length, 0, `no earlier test page confirmed anything under ${alias}`);
      await assertNoOverflow(`375px ${alias} card`);
      if (alias === "delete") assert.match(body, /Giao dịch sẽ bị xóa khỏi sổ và số dư ví thay đổi\./, "delete shows the destructive warning");
      if (alias === "delete") assert.match(body, /Giao dịch đã chọn/, "delete names the target transaction generically");
    }
    await setViewport(1440);
    await sleep(80);
    await goto(port, "/assistant?kind=transfer");
    await waitForText("Chuyển tiền giữa ví", "the 1440px transfer card");
    await assertNoOverflow("1440px transfer card");
    await assertNoDirectFinancialWrite("inert alias rendering");
  });
});

test("375px: transaction create alias shows the proposed fields, stays inert until click and sends exactly one confirm for repeated clicks", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=create", async () => {
    await waitForText("Giao dịch mới", "the create_transaction confirmation card");
    const body = await text();
    assert.match(body, /Thêm vào sổ/, "the native subtitle is shown");
    assert.match(body, /Loại/);
    assert.match(body, /Chi/);
    assert.match(body, /Số tiền/);
    assert.match(body, /35\.000/, "the proposed amount is painted");
    assert.match(body, /Thời điểm/);
    assert.match(body, /2026-12-05T08:30:00Z/, "the proposed occurred_at is painted");
    assert.match(body, /Ví đã chọn/);
    assert.match(body, /Danh mục đã chọn/);
    assert.match(body, /Cà phê sáng/);
    assert.equal((await actions()).length, 0, "the card is inert until the owner confirms");
    await assertNoOverflow("375px pending create card");

    assert.equal(await evaluate("window.__h.clickConfirmTwice()"), true, "Confirm is reachable");
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the applied confirmation");
    const recorded = await actions();
    assert.equal(recorded.length, 1, `repeated clicks send exactly one confirm: ${JSON.stringify(recorded)}`);
    assert.equal(recorded[0].method + " " + recorded[0].path, "POST /api/v1/ai/advisor/actions/act-create/confirm");
    assert.deepEqual(recorded[0].body, { conversation_id: "conv-1", generation: 2 });
    assert.equal(recorded[0].auth, "Bearer token-owner-a", "the confirm uses the current owner session");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), false, "no second confirm action after success");
    await setViewport(1440);
    await sleep(80);
    await assertNoOverflow("1440px applied create card");
  });
});

test("first dispatch returns the domain resource: transaction create, update and recategorize succeed only on a matching resource", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=create&mode=resource", async (port) => {
    await waitForText("Giao dịch mới", "the create resource card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching created transaction resource");
    assert.equal((await allActions()).length, 1);

    await goto(port, "/assistant?kind=update&mode=resource");
    await waitForText("Sửa giao dịch", "the update resource card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận sửa giao dịch')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching updated transaction resource");
    assert.equal((await allActions()).length, 2, "the update dispatch is recorded");

    await goto(port, "/assistant?kind=recategorize&mode=resource");
    await waitForText("Đổi danh mục", "the recategorize resource card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận đổi danh mục')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching recategorized transaction resource");
    assert.equal((await allActions()).length, 3, "the recategorize dispatch is recorded");
  });
});

test("transfer first dispatch succeeds only on two rows sharing one transfer ID and both proposed wallets", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=transfer&mode=resource", async (port) => {
    await waitForText("Chuyển tiền giữa ví", "the transfer resource card");
    const body = await text();
    assert.match(body, /Ví nguồn đã chọn/);
    assert.match(body, /Ví đích đã chọn/);
    assert.match(body, /200\.000/);
    assert.equal(await evaluate("window.__h.clickText('Xác nhận chuyển tiền')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching two transfer rows");
    assert.equal((await allActions()).length, 1);

    await goto(port, "/assistant?kind=transfer&mode=transfer-mismatch");
    await waitForText("Chuyển tiền giữa ví", "the mismatched transfer card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận chuyển tiền')"), true);
    await waitForText("Đề xuất chưa được áp dụng", "the mismatched transfer guidance");
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "rows that are not one transfer pair never paint success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays recoverable");
    assert.equal((await allActions()).length, 2, "exactly one confirm per visit was sent");
  });
});

test("category first dispatch succeeds only on a resource matching the proposed id, name and kind", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=cat-create&mode=resource", async (port) => {
    await waitForText("Danh mục mới", "the category create resource card");
    assert.match(await text(), /Sở thích/);
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo danh mục')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching created category resource");
    assert.equal((await allActions()).length, 1);

    await goto(port, "/assistant?kind=cat-update&mode=resource");
    await waitForText("Sửa danh mục", "the category update resource card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận sửa danh mục')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching updated category resource");
    assert.equal((await allActions()).length, 2);
  });
});

test("every alias confirm sends exactly the persisted body under the captured owner Bearer and never a direct financial write", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=create", async (port) => {
    const aliasActionIDs = { create: "act-create", update: "act-update", delete: "act-delete", recategorize: "act-recat", transfer: "act-transfer", "cat-create": "act-cat-create", "cat-update": "act-cat-update" };
    let seen = 0;
    for (const [alias, startPath, title, confirmLabel] of ALIAS_CARDS) {
      await goto(port, startPath);
      await waitForText(title, `the ${alias} alias confirmation card`);
      assert.equal(await evaluate(`window.__h.clickText(${JSON.stringify(confirmLabel)})`), true, `${alias} confirm is reachable`);
      await waitForText("Đã thực hiện sau khi bạn xác nhận.", `the ${alias} applied receipt`);
      const recorded = await allActions();
      assert.equal(recorded.length, seen + 1, `exactly one confirm was sent for ${alias}`);
      seen += 1;
      const entry = recorded[recorded.length - 1];
      assert.equal(entry.method + " " + entry.path, `POST /api/v1/ai/advisor/actions/${aliasActionIDs[alias]}/confirm`, `${alias} confirms its own persisted action`);
      assert.deepEqual(entry.body, { conversation_id: "conv-1", generation: 2 }, `${alias} sends the exact persisted conversation binding`);
      assert.equal(entry.auth, "Bearer token-owner-a", `${alias} uses the captured owner Bearer`);
    }
    await assertNoDirectFinancialWrite("all alias confirms");
  });
});

test("a proposal-optional occurred_at stays actionable: minimal create with its required category, absent-date update and transfer omit the date row and accept the server-defaulted resource", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=create-minimal&mode=resource", async (port) => {
    await waitForText("Giao dịch mới", "the minimal tool-valid create card");
    const minimal = await text();
    assert.doesNotMatch(minimal, /Thời điểm/, "no date row when no instant was proposed");
    assert.match(minimal, /Danh mục đã chọn/, "the required category row is painted");
    assert.match(minimal, /900\.000/, "the minimal amount is painted");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the server-defaulted resource proves the minimal create");
    assert.equal((await allActions()).length, 1);

    await goto(port, "/assistant?kind=update-noon&mode=resource");
    await waitForText("Sửa giao dịch", "the absent-date update card");
    assert.doesNotMatch(await text(), /Thời điểm/, "no date row when no instant was proposed");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận sửa giao dịch')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the server-defaulted update resource is accepted without a date match");
    assert.equal((await allActions()).length, 2);

    await goto(port, "/assistant?kind=transfer-noon&mode=resource");
    await waitForText("Chuyển tiền giữa ví", "the absent-date transfer card");
    assert.doesNotMatch(await text(), /Thời điểm/, "no date row when no instant was proposed");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận chuyển tiền')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the server-defaulted transfer rows are accepted without a date match");
    assert.equal((await allActions()).length, 3);

    const recorded = await allActions();
    assert.deepEqual(recorded.map((item) => item.path), [
      "/api/v1/ai/advisor/actions/act-create-minimal/confirm",
      "/api/v1/ai/advisor/actions/act-update-noon/confirm",
      "/api/v1/ai/advisor/actions/act-transfer-noon/confirm",
    ], "the absent-date proposals confirm their own persisted actions");
    await assertNoDirectFinancialWrite("optional occurred_at confirms");
  });
});

test("debt-kind category proposals stay actionable and first-dispatch category proof requires owner evidence", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=cat-debt&mode=resource", async (port) => {
    await waitForText("Danh mục mới", "the debt category card");
    const body = await text();
    assert.match(body, /Vay mẹ/, "the proposed debt category name is painted");
    assert.match(body, /debt/, "the debt kind is shown like the native raw kind");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo danh mục')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the matching debt category resource");
    assert.equal((await allActions()).length, 1);

    await goto(port, "/assistant?kind=cat-debt&mode=cat-no-owner");
    await waitForText("Danh mục mới", "the ownerless category resource card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo danh mục')"), true);
    await waitForText("Đề xuất chưa được áp dụng", "a resource without owner evidence is never proof");
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "an ownerless category resource never paints success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays recoverable");
    assert.equal((await allActions()).length, 2);
    await assertNoDirectFinancialWrite("debt category confirms");
  });
});

test("long unbroken proposal names and notes wrap without 375px horizontal overflow", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=cat-create-long", async (port) => {
    await waitForText("Danh mục mới", "the long-unbroken-name category card");
    assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(LONG_NAME)})`), true, "the long unbroken name is painted in full");
    await assertNoOverflow("375px long unbroken category name");

    await goto(port, "/assistant?kind=create&state=long-note");
    await waitForText("Giao dịch mới", "the long-unbroken-note create card");
    assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(LONG_NOTE)})`), true, "the long unbroken note is painted in full");
    await assertNoOverflow("375px long unbroken note");
    await setViewport(1440);
    await sleep(80);
    await assertNoOverflow("1440px long unbroken note");
  });
});

test("a foreign-owner resource cannot confirm the proposal and delete success requires the observed 204", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=create&mode=resource-mismatch", async (port) => {
    await waitForText("Giao dịch mới", "the foreign-owner resource card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true);
    await waitForText("Đề xuất chưa được áp dụng", "the foreign-owner guidance");
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "an owner-b resource never confirms owner-a's proposal");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays recoverable");
    assert.equal((await allActions()).length, 1);

    await goto(port, "/assistant?kind=delete&mode=resource");
    await waitForText("Xóa giao dịch", "the delete card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận xóa giao dịch')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "the observed 204 proves the delete");
    assert.equal((await allActions()).length, 2);

    await goto(port, "/assistant?kind=delete&mode=delete-200");
    await waitForText("Xóa giao dịch", "the delete-200 card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận xóa giao dịch')"), true);
    await waitForText("Đề xuất chưa được áp dụng", "an empty 200 body is not delete proof");
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "a 200 without 204 never paints delete success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the unproven delete stays recoverable");
    assert.equal((await allActions()).length, 3);
  });
});

test("a 200 rejected confirm is terminal and an unknown 200 status never paints success", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?mode=reject", async (port) => {
    await waitForText("Giao dịch mới", "the rejected card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true);
    await waitForText("Đề xuất đã bị từ chối", "the rejected-action guidance");
    const body = await text();
    assert.match(body, /Tải lại lịch sử trò chuyện/, "a rejected 200 points at history reload");
    assert.doesNotMatch(body, /Đã thực hiện sau khi bạn xác nhận\./, "a rejected 200 never paints success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "a rejected action is terminal");
    assert.equal((await allActions()).filter((item) => item.method === "POST").length, 1);

    await goto(port, "/assistant?mode=unknown");
    await waitForText("Giao dịch mới", "the unknown-status card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true);
    await waitForText("Đề xuất chưa được áp dụng", "the unknown-status guidance");
    assert.match(await text(), /Tải lại lịch sử trò chuyện/, "an unknown status points at history reload");
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "an unknown status never paints success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the unknown state stays recoverable");
    assert.equal((await allActions()).filter((item) => item.method === "POST").length, 2);
  });
});

test("a failed confirm dispatch shows recoverable guidance and its retry meets the rejected status the backend recorded", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?fail=confirm", async () => {
    await waitForText("Giao dịch mới", "the create card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true, "Confirm is reachable");
    await waitForText("fixture confirm failure", "the action failure message");
    const body = await text();
    assert.match(body, /tải lại lịch sử/, "an ambiguous failure points at history reload");
    assert.doesNotMatch(body, /Đã thực hiện sau khi bạn xác nhận\./);
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays actionable after failure");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true, "a retry is allowed because no second write kind is issued");
    // The backend's deferred MarkAction records the failed dispatch as
    // `rejected`, so the retried confirm returns that persisted status
    // instead of a second failure.
    await waitForText("Đề xuất đã bị từ chối", "the rejected status recorded for the failed dispatch");
    assert.match(await text(), /Tải lại lịch sử trò chuyện/, "the rejected retry points at history reload");
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "the rejected retry never paints success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "the rejected action is terminal");
    const recorded = await actions();
    assert.equal(recorded.filter((item) => item.method === "POST").length, 2, "the retry only replays the same confirm");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "both confirms use the same captured owner session");
    await assertNoDirectFinancialWrite("failed then rejected dispatch");
    await assertNoOverflow("375px failed card");
  });
});

test("persisted applied and rejected proposal cards are read-only", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?state=applied", async (port) => {
    await waitForText("Giao dịch mới", "the persisted applied card");
    assert.match(await text(), /Đã thực hiện sau khi bạn xác nhận\./);
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), false, "an applied card has no confirm control");
    assert.equal((await actions()).length, 0, "an applied card sends no action");

    await goto(port, "/assistant?state=rejected");
    await waitForText("Giao dịch mới", "the persisted rejected card");
    assert.match(await text(), /Đề xuất này không còn hiệu lực\./);
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), false, "a rejected card has no confirm control");
    assert.equal((await actions()).length, 0, "a rejected card sends no action");
  });
});

test("malformed or unbound proposals are read-only without a live confirmation control", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?state=invalid-action", async (port) => {
    await waitForText("Đề xuất chưa đủ dữ liệu để xác nhận.", "the unallowlisted action explanation");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "an unknown action has no confirm control");
    assert.equal((await actions()).length, 0, "an unknown action sends nothing");

    await goto(port, "/assistant?state=invalid-fields");
    await waitForText("Đề xuất chưa đủ dữ liệu để xác nhận.", "the malformed-fields explanation");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "a malformed proposal has no confirm control");
    assert.equal((await actions()).length, 0, "a malformed proposal sends nothing");

    // The canonical transaction handler rejects a create/update without a
    // category with HTTP 400, so an older persisted proposal missing it stays
    // visible with its own explanation and never offers a confirm that would
    // certainly fail.
    await goto(port, "/assistant?kind=create&state=missing-category");
    await waitForText("Đề xuất thiếu danh mục bắt buộc", "the missing-required-category create explanation");
    assert.match(await text(), /Hãy yêu cầu trợ lý tạo đề xuất có danh mục\./, "the explanation directs the owner back to the assistant");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "a category-less create has no confirm control");
    assert.equal((await actions()).length, 0, "a category-less create sends nothing");

    await goto(port, "/assistant?kind=update&state=missing-category");
    await waitForText("Đề xuất thiếu danh mục bắt buộc", "the missing-required-category update explanation");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "a category-less update has no confirm control");
    assert.equal((await actions()).length, 0, "a category-less update sends nothing");

    await goto(port, "/assistant?state=unbound");
    await waitForText("chưa có liên kết hành động", "the missing-binding explanation");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), false, "an unbound proposal has no confirm control");
    assert.equal((await actions()).length, 0, "an unbound proposal sends nothing");
    await assertNoOverflow("375px unbound card");
  });
});

test("375px: privacy mode masks the proposed amount", { timeout: 300_000 }, async () => {
  await withBrowser("/masked-test?kind=create", async () => {
    await waitForText("Giao dịch mới", "the masked confirmation card");
    const body = await text();
    assert.doesNotMatch(body, /35\.000/, "masked mode never paints the amount");
    assert.match(body, /••••/, "masked mode paints the privacy placeholder");
    await assertNoOverflow("375px masked card");
  });
});

test("owner switch remounts the conversation and ignores a late confirm response", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test?kind=create&hold=confirm", async () => {
    await waitForText("Giao dịch mới", "the owner-a create card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true, "Confirm is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "POST"), "the pending confirm");
    assert.equal(await evaluate("window.__h.confirmPending()"), true, "the confirm response is gated");
    await evaluate("window.__h.switchOwner('owner-b')");
    await waitForText("Bạn có thể hỏi", "the owner-b conversation");
    assert.doesNotMatch(await text(), /Giao dịch mới|mới|Cà phê sang|35\.000/, "the previous owner's proposal is gone");
    assert.doesNotMatch(await text(), /35\.000|Cà phê/, "no owner-a proposal data leaks into owner-b");
    assert.equal(await evaluate("window.__h.releaseConfirm()"), true, "the late response is released");
    await sleep(200);
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "a late response cannot paint success for the new owner");
    const recorded = await actions();
    assert.equal(recorded.filter((item) => item.method === "POST").length, 1, "no second confirm is sent after the switch");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "no action is sent with the new owner token");
    await assertNoOverflow("owner handoff");
  });
});

test("a same-owner re-login during the confirm cannot finish the old action", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test?kind=create&hold=confirm", async () => {
    await waitForText("Giao dịch mới", "the owner-a create card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận thêm giao dịch')"), true, "Confirm is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "POST"), "the held confirm");
    assert.equal(await evaluate("window.__h.confirmPending()"), true, "the confirm response is gated");
    await evaluate("window.__h.relogin('owner-a')");
    assert.equal(await evaluate("window.__h.releaseConfirm()"), true, "the late response is released");
    await waitForText("Phiên đăng nhập đã thay đổi", "the stale-session message");
    await sleep(200);
    assert.doesNotMatch(await text(), /Đã thực hiện sau khi bạn xác nhận\./, "a same-owner re-login cannot paint the old session's success");
    const recorded = await actions();
    assert.equal(recorded.filter((item) => item.method === "POST").length, 1, "the old action is never extended with another request");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "the in-flight confirm keeps its original token");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays actionable for the current session");
  });
});

test("375px: update cards explicitly display cleared optional fields before confirm", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=update-clear-note&mode=resource", async (port) => {
    await waitForText("Sửa giao dịch", "the clear-note transaction update card");
    const txBody = await text();
    assert.match(txBody, /Ghi chú/, "explicit note clear renders the note row");
    assert.match(txBody, /Xóa ghi chú/, "explicit note clear explains that the note will be cleared");
    assert.match(txBody, /Tính vào báo cáo/, "explicit included_in_reports renders the report row");
    assert.match(txBody, /Không/, "explicit included_in_reports=false renders Không");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận sửa giao dịch')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "clear-note confirm succeeds with matching cleared resource");
    await assertNoOverflow("375px clear-note update card");

    await goto(port, "/assistant?kind=cat-update-clear&mode=resource");
    await waitForText("Sửa danh mục", "the clear-fields category update card");
    const catBody = await text();
    assert.match(catBody, /Nhóm cha/, "explicit parent clear renders the parent row");
    assert.match(catBody, /Bỏ nhóm cha/, "explicit parent clear explains parent removal");
    assert.match(catBody, /Ví áp dụng/, "explicit wallet_ids=[] renders the wallet scope row");
    assert.match(catBody, /Tất cả ví \(bỏ giới hạn\)/, "explicit wallet_ids=[] explains clearing wallet scope");
    assert.match(catBody, /Biểu tượng/, "explicit icon_key renders the icon row");
    assert.match(catBody, /tag/, "explicit icon_key value is visible");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận sửa danh mục')"), true);
    await waitForText("Đã thực hiện sau khi bạn xác nhận.", "category clear confirm succeeds with matching cleared resource");
    await assertNoOverflow("375px clear-fields category card");
  });
});
