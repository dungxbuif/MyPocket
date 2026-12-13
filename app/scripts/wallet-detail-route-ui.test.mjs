// Wallet detail route acceptance on the REAL root page + TanStack router
// (disposable headless Chromium). Only window.fetch is stubbed, per Bearer
// owner, before the router boots. Proven end to end:
//   1. Deep link and full document reload to /account/wallets/$walletId paint
//      the basic, goal and credit detail for the authenticated owner.
//   2. The wallet list row still opens /transactions?wallet_id=..., while the
//      distinct "Chi tiết" action opens /account/wallets/$walletId.
//   3. Detail -> transaction edit -> save refreshes the wallet balance/history
//      through the existing write path (no second financial writer).
//   4. A missing/foreign wallet id and a 401 wallet read show a useful
//      unavailable state without another owner's data.
//   5. 375px and desktop layout do not overflow.
import assert from "node:assert/strict";
import test from "node:test";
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>wallet detail route</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:wallet-detail-route'></script></body></html>`;

const harnessPlugin = {
  name: "wallet-detail-route-harness",
  resolveId(id) {
    if (id === "virtual:wallet-detail-route") return "\0virtual:wallet-detail-route";
    return null;
  },
  load(id) {
    if (id === "\0virtual:wallet-detail-route") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = request.url || "";
      const isDocument = url === "/" || url.startsWith("/?") || url.startsWith("/account/") || url.startsWith("/transactions");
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
const params = new URLSearchParams(location.search);
const bootOwner = params.get("owner") === "b" ? "owner-b" : "owner-a";
// The scoped ledger opens on the current account week. Keep its fixture row
// inside that week so this acceptance still tests the route after today.
const txnOccurredAt = new Date().toISOString();

const profileFor = (id) => ({
  id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const OWNERS = {
  "owner-a": {
    wallets: [
      { id: "card-basic", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 125000, is_in_total: true, description: null },
      { id: "goal-1", name: "Sổ tiết kiệm A", type: "goal", currency: "VND", opening_balance: 1000000, current_balance: 4000000, is_in_total: true, target_amount: 10000000, target_date: "2027-06-30", description: null },
      { id: "card-credit", name: "Thẻ A", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true, credit_limit: 50000000, available_credit: 49988889, last_statement_balance: 11111, statement_day: 25, payment_due_day: 5, description: null },
    ],
    categories: [
      { id: "cat-a", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê A", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
      { id: "cat-a-in", owner_id: null, parent_id: null, kind: "income", name: "Lương A", icon_key: "cash", is_system: false, is_active: true, wallet_ids: [] },
    ],
    ledger: [
      { id: "txn-a", owner_id: "owner-a", wallet_id: "card-basic", category_id: "cat-a", type: "expense", amount: 25000, occurred_at: txnOccurredAt, note: "Cà phê A", included_in_reports: true, transfer_id: null, version: 1, created_at: txnOccurredAt, updated_at: txnOccurredAt },
    ],
    creditItems: [
      { id: "txn-credit-a", owner_id: "owner-a", wallet_id: "card-credit", category_id: "cat-a", type: "expense", amount: 12000, credit_kind: "purchase", occurred_at: "2026-12-01T10:00:00Z", note: "Mua hàng của chủ A", included_in_reports: false, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z" },
    ],
  },
  "owner-b": {
    wallets: [
      { id: "wallet-b", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null },
    ],
    categories: [
      { id: "cat-b", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê B", icon_key: "coffee", is_system: false, is_active: true, wallet_ids: [] },
    ],
    ledger: [
      { id: "txn-b", owner_id: "owner-b", wallet_id: "wallet-b", category_id: "cat-b", type: "expense", amount: 35000, occurred_at: "2026-12-01T10:00:00Z", note: "Cà phê B", included_in_reports: true, transfer_id: null, version: 1, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z" },
    ],
    creditItems: [],
  },
};

const state = { requests: [], console: [], walletsUnauthorized: params.get("wallets401") === "1", profileOwner: "" };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

const statementFor = (owner, walletID) => {
  const wallet = OWNERS[owner].wallets.find((item) => item.id === walletID);
  const items = OWNERS[owner].creditItems.filter((item) => item.wallet_id === walletID);
  const balance = items.reduce((sum, item) => sum + (item.type === "expense" ? item.amount : -item.amount), 0);
  return {
    wallet_id: walletID,
    credit_limit: wallet.credit_limit,
    balance,
    available_credit: wallet.credit_limit - balance,
    amount_due: balance,
    payment_status: "due",
    items,
  };
};

window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method, auth, body: init.body || "" });

  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture session revoked" }, 401);
  if (!owner || !OWNERS[owner]) return json({ error: "unauthorized" }, 401);
  const account = OWNERS[owner];

  if (pathName === "/api/v1/auth/profile") { state.profileOwner = owner; return json({ data: profileFor(owner) }); }
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Chào", stats: { wallet_count: account.wallets.length, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/sync/capabilities") return json({ data: { contract_version: 1, enabled: true, operations: ["transaction.create", "transfer.create", "transaction.update", "transaction.delete"], receipt_metadata: "/meta/mutation", idempotency_key_required_for_offline: true, transaction_create_context: "explicit_travel_v1", client_ids: true, versioned_writes: true } });

  if (method === "GET" && pathName === "/api/v1/wallets") {
    if (state.walletsUnauthorized) return json({ error: "Phiên đăng nhập của chủ B đã hết hạn (fixture)" }, 401);
    return json({ data: account.wallets });
  }
  if (method === "GET" && pathName === "/api/v1/transactions") return json({ data: account.ledger });
  if (method === "GET" && pathName === "/api/v1/categories") return json({ data: account.categories });
  if (method === "GET" && pathName === "/api/v1/travel/events") return json({ data: [] });
  const statement = pathName.match(/^\/api\/v1\/credit\/wallets\/([^/]+)\/statement$/);
  if (method === "GET" && statement) return json({ data: statementFor(owner, decodeURIComponent(statement[1])) });

  const patch = pathName.match(/^\/api\/v1\/transactions\/([^/]+)$/);
  if (method === "PATCH" && patch) {
    const existing = account.ledger.find((item) => item.id === decodeURIComponent(patch[1]));
    if (!existing) return json({ error: "not_found" }, 404);
    const body = JSON.parse(init.body || "{}");
    const oldAmount = existing.amount;
    const nextVersion = (Number.isSafeInteger(body.expected_version) ? body.expected_version : existing.version || 1) + 1;
    Object.assign(existing, {
      amount: body.amount,
      note: body.note === undefined ? null : body.note,
      category_id: body.category_id,
      wallet_id: body.wallet_id,
      occurred_at: body.occurred_at,
      version: nextVersion,
      updated_at: "2026-12-02T10:00:00Z",
    });
    if (existing.type === "expense") {
      const wallet = account.wallets.find((item) => item.id === existing.wallet_id);
      if (wallet) wallet.current_balance -= (existing.amount - oldAmount);
    }
    return json({
      data: existing,
      meta: {
        mutation: {
          operation: "transaction.update",
          idempotency_key: headers.get("Idempotency-Key") || "",
          status: "applied",
          replayed: false,
          resources: [{ type: "transaction", id: existing.id, version: nextVersion }],
        },
      },
    });
  }

  if (method === "GET" && pathName === "/api/v1/jars") return json({ data: { month: "2026-12", timezone: "Asia/Ho_Chi_Minh", actual_income: 0, total_spent: 0, unassigned_spent: 0, total_allocated: 0, total_allocation_percent: 0, over_income: false, over_one_hundred_percent: false, jars: [], items: [] } });
  if (method === "GET") return json({ data: [] });
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

function writeStoredSession(owner) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    token: "token-" + owner,
    user: profileFor(owner),
    expiresAt: "2027-06-01T00:00:00Z",
    refreshToken: "refresh-" + owner,
    refreshExpiresAt: "2027-06-01T00:00:00Z",
  }));
}

window.__h = {
  text: () => document.body.innerText,
  path: () => location.pathname + location.search,
  requests: () => state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth),
  consoleEntries: () => state.console.slice(),
  overflow: () => ({ scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, innerWidth: window.innerWidth }),
  owner: () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } },
  clickAria(label) {
    const control = Array.from(document.querySelectorAll("button, a")).find((item) => item.getAttribute("aria-label") === label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  clickText(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickRow(label) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => {
      const labelAttr = item.getAttribute("aria-label") || "";
      return !labelAttr.startsWith("Chi tiết") && (item.textContent || "").includes(label);
    });
    if (!button) throw new Error("row not found: " + label);
    button.click();
    return true;
  },
  setInput(label, value) {
    const input = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    if (!input) throw new Error("input not found: " + label);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  detailLabels: () => Array.from(document.querySelectorAll("button[aria-label^='Chi tiết ']")).map((item) => item.getAttribute("aria-label")),
};

writeStoredSession(bootOwner);
const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const pathName = () => evaluate("window.__h.path()");
const requests = () => evaluate("window.__h.requests()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);

async function assertNoOverflow(label, width) {
  const metrics = await evaluate("window.__h.overflow()");
  assert.ok(metrics.scrollWidth <= width + 1, `${label}: document scrollWidth ${metrics.scrollWidth} must fit ${width}px`);
  assert.ok(metrics.bodyScrollWidth <= width + 1, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit ${width}px`);
}

async function assertCleanConsole(label) {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error")), [], `${label} must not raise browser errors`);
}

test("wallet detail route on the real root page: deep links, list->detail->ledger, edit refresh, isolation, 401, responsive", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-wallet-detail-route-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    server = await createServer({ root: appRoot, configFile: path.join(appRoot, "vite.config.ts"), plugins: [harnessPlugin], server: { host: "127.0.0.1", port: 0, hmr: false } });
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
    const call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const go = async (url, label) => {
      await call("Page.navigate", { url: `http://127.0.0.1:${port}${url}` });
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", `${label}: harness boot`);
    };

    await go("/account/wallets/card-basic", "first deep link");
    await waitForText("Số dư hiện tại", "the basic deep link detail");

    await t.test("375px: deep link and full reload paint the basic, goal and credit detail", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await go("/account/wallets/card-basic", "basic deep link");
      await waitForText("Số dư hiện tại", "basic detail after deep link");
      let body = await text();
      assert.ok(body.includes("Tiền mặt A"), "deep link renders the wallet name");
      assert.ok(body.includes("Cà phê A"), "deep link renders owner-scoped history");
      assert.ok(body.includes("125.000"), "deep link renders the owner balance");
      assert.equal(await pathName(), "/account/wallets/card-basic", "the typed route owns the URL");
      await assertNoOverflow("375px basic deep link", 375);

      // Full document reload: same URL, same owner, real re-bootstrap.
      await go("/account/wallets/card-basic", "basic reload");
      await waitForText("Số dư hiện tại", "basic detail after reload");
      assert.ok((await text()).includes("Cà phê A"), "reload keeps the owner-scoped history");

      await go("/account/wallets/goal-1", "goal deep link");
      await waitForText("CẦN THÊM", "goal detail after deep link");
      body = await text();
      assert.ok(body.includes("Sổ tiết kiệm A") && body.includes("Mục tiêu"), "goal deep link reuses the savings summary");
      const progressLabels = await evaluate("Array.from(document.querySelectorAll('[role=\"progressbar\"]')).map((el) => el.getAttribute('aria-label'))");
      assert.ok(progressLabels.includes("Tiến độ tiết kiệm"), "goal progress paints");
      await assertNoOverflow("375px goal deep link", 375);

      await go("/account/wallets/card-credit", "credit deep link");
      await waitForText("Mua hàng của chủ A", "credit detail after deep link");
      body = await text();
      assert.ok(body.includes("Thẻ A") && body.includes("Dư nợ hiện tại"), "credit deep link reuses the credit panel");
      assert.ok(body.includes("Thêm giao dịch") && body.includes("Thanh toán thẻ"), "credit actions stay available");
      await assertNoOverflow("375px credit deep link", 375);
      await assertCleanConsole("375px deep links");
    });

    await t.test("desktop: basic detail fits and keeps the scoped content", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await go("/account/wallets/card-basic", "desktop basic");
      await waitForText("Cà phê A", "desktop basic detail");
      assert.ok((await text()).includes("Tiền mặt A"));
      await assertNoOverflow("desktop basic detail", 1280);
      await assertCleanConsole("desktop detail");
    });

    await t.test("375px: list detail action -> detail edit save refreshes history/balance -> scoped ledger", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await go("/account/wallets", "wallet list");
      await waitForText("Chọn Ví", "the wallet list");
      const labels = await evaluate("window.__h.detailLabels()");
      assert.deepEqual(labels.sort(), ["Chi tiết Sổ tiết kiệm A", "Chi tiết Thẻ A", "Chi tiết Tiền mặt A"].sort(), "each wallet exposes its own Chi tiết action");
      assert.ok((await text()).includes("Tiền mặt A"), "the list still paints the wallets");

      await evaluate("window.__h.clickAria('Chi tiết Tiền mặt A')");
      await waitFor(async () => (await pathName()) === "/account/wallets/card-basic", "the detail route after the Chi tiết action");
      await waitForText("Số dư hiện tại", "the basic detail after the list action");
      const beforePatch = (await requests()).length;

      await evaluate("window.__h.clickRow('Cà phê A')");
      await waitForText("Sửa giao dịch", "the reused transaction editor");
      await waitFor(() => evaluate("Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === 'Lưu' && !b.disabled)"), "the editor to finish loading");
      await evaluate("window.__h.setInput('Số tiền', '35000')");
      await evaluate("window.__h.setInput('Ghi chú', 'Cà phê A đã sửa')");
      await evaluate("window.__h.clickText('Lưu')");
      await waitForText("Cà phê A đã sửa", "the refreshed detail history");
      await waitForText("115.000", "the refreshed wallet balance");

      const patchLines = (await requests()).slice(beforePatch).filter((line) => line.startsWith("PATCH /api/v1/transactions/txn-a"));
      assert.equal(patchLines.length, 1, "the edit uses exactly one existing transaction PATCH");
      assert.ok(patchLines[0].endsWith("Bearer token-owner-a"), "the edit is owner-authenticated");
      assert.ok((await text()).includes("Cà phê A đã sửa"), "the detail reloads the saved note");
      assert.ok((await text()).includes("115.000"), "the detail reloads the wallet balance");

      await evaluate("window.__h.clickText('Chọn ví')");
      await waitFor(async () => (await pathName()) === "/account/wallets", "back to the wallet list");
      await waitForText("Chọn Ví", "the restored wallet list");

      await evaluate("window.__h.clickRow('Tiền mặt A')");
      await waitFor(async () => (await pathName()).startsWith("/transactions?wallet_id=card-basic"), "the scoped ledger route");
      await waitForText("Cà phê A đã sửa", "the scoped ledger transaction");
      assert.ok((await text()).includes("Cà phê A đã sửa"), "the scoped ledger is filtered to the same wallet");
      await assertCleanConsole("list/detail/edit/ledger");
    });

    await t.test("375px: foreign deep link and 401 show unavailable states without owner A data", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      await go("/account/wallets/card-basic?owner=b", "foreign wallet deep link");
      await waitForText("Ví này không khả dụng cho tài khoản hiện tại.", "the foreign-wallet unavailable state");
      let body = await text();
      assert.ok(body.includes("Chọn ví"), "the foreign state offers back");
      assert.ok(!body.includes("Tiền mặt A") && !body.includes("Cà phê A"), "owner B cannot deep-link into owner A's wallet");
      const foreignRequests = await requests();
      assert.ok(!foreignRequests.some((line) => line.endsWith("Bearer token-owner-a")), "the foreign check never reuses A's Bearer");

      await go("/account/wallets/wallet-b?owner=b&wallets401=1", "wallet 401 deep link");
      await waitForText("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.", "the 401 unavailable state");
      body = await text();
      assert.ok(body.includes("Chọn ví"), "the 401 state still offers back");
      assert.ok(!body.includes("Tiền mặt A") && !body.includes("Cà phê A"), "the 401 state never leaks A's data");
      const unauthorizedRequests = await requests();
      assert.ok(unauthorizedRequests.some((line) => line.startsWith("POST /api/v1/auth/refresh")), "the 401 exercised the real refresh lineage");
      assert.ok(!unauthorizedRequests.some((line) => line.endsWith("Bearer token-owner-a")), "the 401 path never uses A's Bearer");
      await assertCleanConsole("foreign and 401");
    });
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill("SIGKILL");
      await Promise.race([
        new Promise((resolve) => chrome.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 3_000)),
      ]);
    }
    await server?.close();
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
});
