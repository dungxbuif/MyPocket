// Root web Overview shortcut acceptance on the REAL root page + TanStack router
// (disposable headless Chromium). Only `window.fetch` is stubbed, plus a fixed
// wall-clock instant close to the UTC/account-timezone month boundary.
//
// Ticket: docs/work/tickets/WEB-OVERVIEW-SHORTCUTS-20261208-DETAIL_DESIGN.md
//
// Proven at 375 px and 1440 px:
//   1. Overview renders its three approved shortcuts on the month/wallet cards.
//   2. "Quản lý" navigates to the exact /account/wallets route and paints the
//      real wallet-management panel.
//   3. "Xem chi tiết" navigates to the exact /months/2026-12 route (the
//      account-local month, not the UTC month) and paints the real month detail.
//   4. "Hũ tháng" navigates to the exact /jars?month=2026-12 route and paints the
//      real jar panel scoped to that same month.
//   5. A full document reload of each destination keeps the exact route, keeps
//      the authenticated content (never the login gate) and stays scoped.
//   6. No horizontal overflow and no fatal browser console error.
//
// Fixed instant: 2026-11-30T17:30:00Z is already 2026-12-01 00:30 in
// Asia/Ho_Chi_Minh while still being November in UTC. The account timezone comes
// from the authenticated profile, so a UTC-derived month (2026-11) or a
// browser-timezone month would fail the asserted route/search value.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>overview shortcuts</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:overview-shortcuts'></script></body></html>`;

const harnessPlugin = {
  name: "overview-shortcuts-harness",
  resolveId(id) {
    if (id === "virtual:overview-shortcuts") return "\0virtual:overview-shortcuts";
    return null;
  },
  load(id) {
    if (id === "\0virtual:overview-shortcuts") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      const isDocument = url === "/" || url === "/account" || url.startsWith("/account/") || url === "/jars" || url.startsWith("/months/") || url === "/transactions" || url === "/budgets";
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
const TOKEN = "token-owner-a";
const OWNER_ID = "owner-a";
// 2026-11-30T17:30:00Z == 2026-12-01 00:30 in Asia/Ho_Chi_Minh.
const FIXED_NOW = Date.parse("2026-11-30T17:30:00.000Z");
const ACCOUNT_TIMEZONE = "Asia/Ho_Chi_Minh";
const EXPECTED_MONTH = "2026-12";

// Pin the wall clock only; every other Date capability keeps working so the
// app's account-local month math (Intl + Date.UTC) still runs for real.
const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}
window.Date = FrozenDate;

const state = { requests: [], console: [], unknown: [] };

const profile = {
  id: OWNER_ID,
  name: "Chủ A",
  email: "owner-a@example.test",
  timezone: ACCOUNT_TIMEZONE,
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

localStorage.setItem(SESSION_KEY, JSON.stringify({
  token: TOKEN,
  user: profile,
  expiresAt: "2027-06-01T00:00:00Z",
  refreshToken: "refresh-owner-a",
  refreshExpiresAt: "2027-06-01T00:00:00Z",
}));

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const MONTH_SUMMARY = {
  month: EXPECTED_MONTH,
  timezone: ACCOUNT_TIMEZONE,
  start_at: "2026-11-30T17:00:00Z",
  next_start_at: "2026-12-31T17:00:00Z",
  is_current: true,
  is_complete: false,
  income: 0,
  expense: 0,
  net: 0,
  transaction_count: 0,
  categories: [],
  note: "",
  calculated_at: "2026-11-30T17:30:00Z",
};

const JAR_SUMMARY = {
  month: EXPECTED_MONTH,
  timezone: ACCOUNT_TIMEZONE,
  actual_income: 0,
  total_spent: 0,
  unassigned_spent: 0,
  total_allocated: 0,
  total_allocation_percent: 0,
  over_income: false,
  over_one_hundred_percent: false,
  jars: [],
  items: [],
};

window.fetch = async function (input, init = {}) {
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  state.requests.push({ method, path: pathName, search: url.search, auth });

  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture session revoked" }, 401);
  if (auth !== "Bearer " + TOKEN) return json({ error: "unauthorized" }, 401);

  if (pathName === "/api/v1/auth/profile") return json({ data: profile });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Xin chào", stats: { wallet_count: 0, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/sync/capabilities") return json({ data: { contract_version: 1, enabled: false, operations: [], receipt_metadata: "/meta/mutation", idempotency_key_required_for_offline: true, transaction_create_context: "explicit_travel_v1" } });
  if (pathName === "/api/v1/wallets") return json({ data: [] });
  if (pathName === "/api/v1/transactions") return json({ data: [] });
  if (pathName === "/api/v1/categories") return json({ data: [] });
  if (pathName === "/api/v1/travel/events") return json({ data: [] });
  if (pathName === "/api/v1/months/" + EXPECTED_MONTH) return json({ data: MONTH_SUMMARY });
  if (pathName === "/api/v1/jars") return json({ data: JAR_SUMMARY });
  if (pathName === "/api/v1/reports/insider") return json({ data: null });

  state.unknown.push(method + " " + pathName + url.search);
  return json({ data: null });
};

function pathAndSearch() {
  return location.pathname + location.search;
}
function buttonCount(label) {
  return Array.from(document.querySelectorAll("button")).filter((item) => (item.textContent || "").trim() === label).length;
}
function clickExactButton(label) {
  const matches = Array.from(document.querySelectorAll("button")).filter((item) => (item.textContent || "").trim() === label);
  if (matches.length !== 1) throw new Error("expected exactly one button '" + label + "', found " + matches.length);
  matches[0].click();
  return true;
}
function selectValue(label) {
  const select = document.querySelector("select[aria-label=" + JSON.stringify(label) + "]");
  return select ? select.value : null;
}
function backLink() {
  const link = document.querySelector('a[aria-label="Về tổng quan"]');
  return link ? { href: link.getAttribute("href") } : null;
}
function overflow() {
  const doc = document.documentElement;
  return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, bodyScrollWidth: document.body.scrollWidth };
}

window.__BOOT_ID = Math.random().toString(36).slice(2) + ":" + Math.random().toString(36).slice(2);

window.__h = {
  text: () => document.body.innerText,
  path: pathAndSearch,
  bootID: () => window.__BOOT_ID,
  buttonCount,
  clickExactButton,
  selectValue,
  backLink,
  overflow,
  requests: () => state.requests.slice(),
  unknownRequests: () => state.unknown.slice(),
  consoleEntries: () => state.console.slice(),
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let call;
let evaluate;
let currentPort = 0;

const text = () => evaluate("window.__h.text()");
const pathAndSearch = () => evaluate("window.__h.path()");
const overflow = () => evaluate("window.__h.overflow()");
const requestLines = () => evaluate("window.__h.requests()");
const bootID = () => evaluate("typeof window.__h === 'object' && window.__h !== null ? window.__h.bootID() : ''");

const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPath = (target) => waitFor(async () => (await pathAndSearch()) === target, `the exact route+search ${target}`);
const waitForButton = (label) => waitFor(
  async () => (await evaluate(`window.__h.buttonCount(${JSON.stringify(label)})`)) === 1,
  `the real rendered "${label}" shortcut`,
);
const waitForNewBoot = (previous, label) => waitFor(async () => {
  const current = await bootID();
  return current !== "" && current !== previous;
}, label);

async function setViewport(width) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height: width >= 1200 ? 900 : 812,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
}

async function assertNoOverflow(label, width) {
  const metrics = await overflow();
  assert.ok(
    metrics.scrollWidth <= width + 1 && metrics.bodyScrollWidth <= width + 1 && metrics.clientWidth === width,
    `${label}: horizontal overflow ${JSON.stringify(metrics)} at ${width}px`,
  );
}

async function assertCleanConsole(label) {
  const entries = await evaluate("window.__h.consoleEntries()");
  const fatal = entries.filter((entry) => (
    entry.startsWith("unhandled") || entry.startsWith("window.error") || entry.startsWith("Error:")
  ));
  assert.deepEqual(fatal, [], `${label}: fatal browser console entries`);
  const unexpected = entries.filter((entry) => !entry.startsWith("Warning:"));
  assert.deepEqual(unexpected, [], `${label}: no unexpected console error output`);
  assert.deepEqual(await evaluate("window.__h.unknownRequests()"), [], `${label}: no unstubbed API request`);
}

async function assertAuthenticated(label) {
  const body = await text();
  assert.ok(
    !body.includes("Đăng nhập bằng email và mật khẩu") && !body.includes("Đang kiểm tra phiên đăng nhập"),
    `${label}: authenticated content, never the login gate`,
  );
}

async function assertNoUtcMonthRequest(label) {
  const requests = await requestLines();
  assert.ok(
    !requests.some((entry) => entry.path.startsWith("/api/v1/months/") && entry.path !== "/api/v1/months/2026-12"),
    `${label}: the account-local month 2026-12 is requested, never the UTC 2026-11 month`,
  );
}

async function assertOverviewRequests(label) {
  const requests = await requestLines();
  assert.ok(
    requests.some((entry) => entry.method === "GET" && entry.path === "/api/v1/months/2026-12"),
    `${label}: Overview loads the fixed account-local month 2026-12`,
  );
  assert.ok(
    requests.every((entry) => entry.auth === "Bearer token-owner-a"),
    `${label}: every Overview read carries the authenticated owner's Bearer`,
  );
  await assertNoUtcMonthRequest(label);
}

async function openOverview(width, label) {
  const previous = await bootID();
  await call("Page.navigate", { url: `http://127.0.0.1:${currentPort}/` });
  await waitFor(async () => {
    const current = await bootID();
    return current !== "" && current !== previous;
  }, `${label}: Overview boot`);
  await waitForText("Tổng kết tháng", `${label}: the month summary card`);
  await waitForText("Đang diễn ra", `${label}: the loaded month summary`);
  await waitForButton("Xem chi tiết");
  await waitForButton("Quản lý");
  await waitForButton("Hũ tháng");
  await assertOverviewRequests(label);
  await assertAuthenticated(label);
  await assertNoOverflow(label, width);
  await assertCleanConsole(label);
}

async function clickShortcut(button, expectedRoute, label) {
  const before = await bootID();
  await evaluate(`window.__h.clickExactButton(${JSON.stringify(button)})`);
  await waitForPath(expectedRoute);
  assert.equal(await bootID(), before, `${label}: the shortcut uses in-app router navigation, not a document load`);
}

async function fullReload(expectedRoute, label) {
  const clickedURL = await pathAndSearch();
  assert.equal(clickedURL, expectedRoute, `${label}: the clicked URL is exact`);
  const previous = await bootID();
  await call("Page.navigate", { url: `http://127.0.0.1:${currentPort}${clickedURL}` });
  await waitForNewBoot(previous, `${label}: full document reload`);
  assert.equal(await pathAndSearch(), expectedRoute, `${label}: the full reload keeps the exact route+search`);
  await assertAuthenticated(label);
}

async function assertWalletManagementDestination(label) {
  await waitForText("Chọn Ví", `${label}: the real wallet-management panel`);
  const body = await text();
  assert.ok(body.includes("Thêm ví"), `${label}: the management panel offers its create row`);
  assert.ok(!body.includes("Tổng kết tháng"), `${label}: the destination is not the Overview screen`);
  const requests = await requestLines();
  assert.ok(
    requests.some((entry) => entry.method === "GET" && entry.path === "/api/v1/wallets" && entry.auth === "Bearer token-owner-a"),
    `${label}: the destination reads wallets for the authenticated owner`,
  );
}

async function assertMonthDetailDestination(label) {
  await waitForText("Kỳ báo cáo:", `${label}: the real month-detail panel`);
  const body = await text();
  assert.ok(body.includes("Ghi chú của tôi"), `${label}: the month detail owns its note editor`);
  assert.equal(
    await evaluate(`window.__h.selectValue("Chọn tháng tổng kết")`),
    "2026-12",
    `${label}: the month detail is scoped to the exact account-local month`,
  );
  assert.deepEqual(await evaluate("window.__h.backLink()"), { href: "/" }, `${label}: Back returns to Overview`);
  const requests = await requestLines();
  assert.ok(
    requests.some((entry) => entry.method === "GET" && entry.path === "/api/v1/months/2026-12" && entry.auth === "Bearer token-owner-a"),
    `${label}: the month detail reads the exact month for the authenticated owner`,
  );
  await assertNoUtcMonthRequest(label);
}

async function assertJarDestination(label) {
  await waitForText("Chưa có hũ cho tháng này.", `${label}: the real jar panel with its empty owner-scoped state`);
  const body = await text();
  assert.ok(body.includes("Hũ chi tiêu"), `${label}: the jar destination renders its own header`);
  assert.ok(body.includes("Tổng quan tháng"), `${label}: the jar destination renders its month summary card`);
  assert.equal(
    await evaluate(`window.__h.selectValue("Chọn tháng cho hũ")`),
    "2026-12",
    `${label}: the jar panel stays on the exact account-local month`,
  );
  assert.deepEqual(await evaluate("window.__h.backLink()"), { href: "/" }, `${label}: Back returns to Overview`);
  const requests = await requestLines();
  assert.ok(
    requests.some((entry) => entry.method === "GET" && entry.path === "/api/v1/jars" && entry.search === "?month=2026-12" && entry.auth === "Bearer token-owner-a"),
    `${label}: the jar panel requests exactly month=2026-12 for the authenticated owner`,
  );
  await assertNoUtcMonthRequest(label);
}

async function withBrowser(run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-overview-shortcuts-"));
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
    currentPort = port;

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
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await setViewport(375);
    await openOverview(375, "initial 375px Overview");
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
    await rm(chromeProfile, { recursive: true, force: true });
  }
}

test("Overview shortcuts: exact click route, account-local month and full reload at 375/1440", { timeout: 300_000 }, async (t) => {
  await withBrowser(async () => {
    for (const width of [375, 1440]) {
      await t.test(`${width}px: wallet, month and jar shortcuts`, async () => {
        await setViewport(width);
        await sleep(80);

        await openOverview(width, `${width}px Overview baseline`);
        await clickShortcut("Quản lý", "/account/wallets", `${width}px Quản lý`);
        await assertWalletManagementDestination(`${width}px wallet destination`);
        await assertNoOverflow(`${width}px wallet destination`, width);
        await assertCleanConsole(`${width}px wallet destination`);
        await fullReload("/account/wallets", `${width}px wallet destination`);
        await assertWalletManagementDestination(`${width}px reloaded wallet destination`);
        await assertNoOverflow(`${width}px reloaded wallet destination`, width);
        await assertCleanConsole(`${width}px reloaded wallet destination`);

        await openOverview(width, `${width}px Overview before Xem chi tiết`);
        await clickShortcut("Xem chi tiết", "/months/2026-12", `${width}px Xem chi tiết`);
        await assertMonthDetailDestination(`${width}px month destination`);
        await assertNoOverflow(`${width}px month destination`, width);
        await assertCleanConsole(`${width}px month destination`);
        await fullReload("/months/2026-12", `${width}px month destination`);
        await assertMonthDetailDestination(`${width}px reloaded month destination`);
        await assertNoOverflow(`${width}px reloaded month destination`, width);
        await assertCleanConsole(`${width}px reloaded month destination`);

        await openOverview(width, `${width}px Overview before Hũ tháng`);
        await clickShortcut("Hũ tháng", "/jars?month=2026-12", `${width}px Hũ tháng`);
        await assertJarDestination(`${width}px jar destination`);
        await assertNoOverflow(`${width}px jar destination`, width);
        await assertCleanConsole(`${width}px jar destination`);
        await fullReload("/jars?month=2026-12", `${width}px jar destination`);
        await assertJarDestination(`${width}px reloaded jar destination`);
        await assertNoOverflow(`${width}px reloaded jar destination`, width);
        await assertCleanConsole(`${width}px reloaded jar destination`);
      });
    }
  });
});
