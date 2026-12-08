// Disposable REAL-API Months acceptance.
//
// Proves the existing web Months page (app/src/atomic/organisms/MonthDetailPanel.tsx)
// against the real Go API, a uniquely named disposable PostgreSQL database and a
// disposable local Redis. The month ledger, categories, wallet and jar are seeded
// ONLY through supported authenticated APIs. SQL stays read-only; no production
// data, credentials or token logs are involved.
//
// It does not stub HTTP. It:
// 1. Builds and runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Pins owner A's account timezone to Asia/Ho_Chi_Minh and seeds a wallet, an
//    income/expense category, a fixed December jar and four supported-API
//    transactions: one before the December boundary, one at/after it, one
//    inside December and one exactly on the exclusive January boundary.
// 4. At 375 px, owner A opens `/months/2026-12` and checks the real
//    API-derived income, expense, net, transaction count, category totals, jar
//    context and the inclusive local date range disclosure. The range must be
//    `01/12/2026 – 31/12/2026` with `theo múi giờ tài khoản`, never a
//    time-of-day, the raw IANA identifier or the exclusive January start.
// 5. Saves a nonempty Vietnamese note through the real panel with exactly one
//    PUT, verifies API and read-only SQL persistence, then fully reloads.
// 6. Cancels a dirty-note month-change confirmation (route/month/note stay),
//    confirms it and proves January's separate real summary and empty note,
//    returns to December, discards a dirty change, then deletes the saved note
//    through the real confirmation with exactly one DELETE and verifies API/SQL
//    plus reload.
// 7. Checks the same December summary and note state at 1440 px without
//    horizontal overflow.
// 8. Proves owner B (a FRESH browser document with only B's stored session, not
//    a same-instance handoff) sees only zero/empty December state, no A note,
//    totals, category, jar or jar identity, and that every B browser request
//    uses B's Bearer. It does not claim first-frame same-instance handoff proof;
//    `npm run test:months-owner-switch` covers that separately.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/months-real-api.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = path.resolve(appRoot, "..");
const backendRoot = path.join(repoRoot, "backend");
const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const USER = os.userInfo().username;

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const waitFor = async (probe, label, timeout = 20_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

const run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.message = `${error.message}\nstdout:\n${stdout}\nstderr:\n${stderr}`;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const redisPing = (port) =>
  new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let data = "";
    const fail = (error) => {
      socket.destroy();
      reject(error);
    };
    socket.setTimeout(1500);
    socket.once("connect", () => socket.write("*1\r\n$4\r\nPING\r\n"));
    socket.on("data", (chunk) => {
      data += chunk.toString();
      if (data.includes("+PONG")) {
        socket.end();
        resolve(true);
      }
    });
    socket.once("timeout", () => fail(new Error("redis ping timed out")));
    socket.once("error", fail);
  });

const waitForExit = (child, timeout) => {
  if (!child || child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeout);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
};

const lowerHeaders = (headers) =>
  Object.fromEntries(Object.entries(headers || {}).map(([key, value]) => [key.toLowerCase(), String(value)]));

const pathnameOf = (url) => {
  try {
    return new URL(url, "http://127.0.0.1").pathname;
  } catch {
    return "";
  }
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const formatVND = (value) => {
  const sign = value < 0 ? "-" : "";
  return `${sign}${Math.abs(value).toLocaleString("vi-VN")} đ`;
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>months real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:months-real-api'></script></body></html>`;

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const storedSession = () => {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
};
const SESSION = window.__E2E_SESSION || storedSession();
if (!SESSION || !SESSION.token || !SESSION.user || !SESSION.user.id) {
  throw new Error("missing injected E2E session");
}
localStorage.setItem(SESSION_KEY, JSON.stringify(SESSION));

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

window.__confirmValue = true;
window.__confirms = [];
window.confirm = function (message) {
  window.__confirms.push(String(message));
  return window.__confirmValue;
};

const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const buttonByText = (label) => buttons().find((item) => (item.textContent || "").trim() === label);
const fieldElement = (label) => {
  const direct = document.querySelector("input[aria-label=" + JSON.stringify(label) + "], select[aria-label=" + JSON.stringify(label) + "], textarea[aria-label=" + JSON.stringify(label) + "]");
  if (direct) return direct;
  const owner = Array.prototype.slice.call(document.querySelectorAll("label"))
    .find((item) => (item.innerText || "").trim().indexOf(label) === 0);
  return owner ? owner.querySelector("input, select, textarea") : null;
};

window.__h = {
  text() { return document.body.innerText; },
  path() { return location.pathname + location.search; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  clickText(label) {
    const button = buttonByText(label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  setField(label, value) {
    const element = fieldElement(label);
    if (!element) throw new Error("field not found: " + label);
    if (element.tagName === "SELECT") {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(element, String(value));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return element.value;
  },
  getField(label) {
    const element = fieldElement(label);
    return element ? element.value : null;
  },
  hasField(label) { return Boolean(fieldElement(label)); },
  buttonState(label) {
    const button = buttonByText(label);
    if (!button) return { exists: false };
    const rect = button.getBoundingClientRect();
    return {
      exists: true,
      disabled: Boolean(button.disabled),
      width: rect.width,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      horizontallyReachable: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth,
    };
  },
  setConfirm(value) { window.__confirmValue = !!value; return window.__confirmValue; },
  confirms() { return (window.__confirms || []).slice(); },
  overflow() {
    return {
      innerWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : -1,
    };
  },
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "months-real-api-harness",
    resolveId(id) {
      if (id === "virtual:months-real-api") return "\0virtual:months-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:months-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname.startsWith("/months/")) {
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(HARNESS_HTML);
          return;
        }
        next();
      });
    },
  };
}

async function findMissingPrerequisites() {
  const missing = [];
  const check = async (label, command, args) => {
    try {
      await run(command, args);
    } catch {
      missing.push(label);
    }
  };
  await check("PostgreSQL at 127.0.0.1:5432 is not accepting connections (pg_isready)", "pg_isready", ["-h", "127.0.0.1", "-p", "5432"]);
  await check("createdb is not available", "createdb", ["--version"]);
  await check("dropdb is not available", "dropdb", ["--version"]);
  await check("psql is not available for read-only assertions", "psql", ["--version"]);
  await check("redis-server is not available", "redis-server", ["--version"]);
  await check("the Go toolchain is not available", "go", ["version"]);
  if (!existsSync(chromePath)) missing.push(`Chromium/Chrome was not found at ${chromePath} (set CHROME_BIN)`);
  if (!existsSync(backendRoot)) missing.push(`the backend directory was not found at ${backendRoot}`);
  return missing;
}

test("real-API months acceptance: API-derived totals and local date range, note PUT/DELETE, dirty month change, reloads, owner isolation, 375 px/1440 px", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API Months E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_months_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `months-a-${suffix}@example.test`;
  const ownerEmailB = `months-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const december = "2026-12";
  const january = "2027-01";
  const november = "2026-11";
  const walletName = `Ví tháng API ${suffix}`;
  const incomeCategoryName = `Lương tháng ${suffix}`;
  const expenseCategoryName = `Ăn uống tháng ${suffix}`;
  const jarName = `Hũ tháng Mười Hai ${suffix}`;
  const incomeAmount = 2_000_000;
  const expenseAmount = 500_000;
  const excludedNovemberAmount = 9_999_999;
  const excludedJanuaryAmount = 8_888_888;
  const jarAllocation = 1_000_000;
  const noteText = `Ghi chú tháng Mười Hai ${suffix} — tiếng Việt có dấu.`;
  const dirtyNoteText = `${noteText} Đang sửa dở.`;
  const discardedNoteText = `${noteText} Sẽ bỏ.`;
  const decemberStart = "2026-11-30T17:00:00.000Z";
  const januaryStart = "2026-12-31T17:00:00.000Z";

  const sqlLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;

  let databaseCreated = false;
  let workDir = "";
  let chromeProfile = "";
  let apiProcess = null;
  let redisProcess = null;
  let viteServer = null;
  let chrome = null;
  let socket = null;

  try {
    await run("createdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, databaseName]);
    databaseCreated = true;

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-months-real-api-"));
    const apiBinary = path.join(workDir, "mypocket-api");
    const migrateBinary = path.join(workDir, "mypocket-migrate");
    await run("go", ["build", "-o", apiBinary, "./cmd/api"], { cwd: backendRoot });
    await run("go", ["build", "-o", migrateBinary, "./cmd/migrate"], { cwd: backendRoot });
    await run(migrateBinary, ["up"], {
      cwd: backendRoot,
      env: { ...process.env, DATABASE_URL: databaseURL, MIGRATIONS_PATH: path.join(backendRoot, "migrations") },
    });

    const redisPort = await freePort();
    const redisDir = path.join(workDir, "redis");
    await mkdir(redisDir, { recursive: true });
    redisProcess = spawn("redis-server", ["--port", String(redisPort), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--dir", redisDir], { stdio: "ignore" });
    await waitFor(() => redisPing(redisPort), "the disposable Redis to answer PING", 20_000);

    const apiPort = await freePort();
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const apiLogs = { main: "" };
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...process.env,
        DATABASE_URL: databaseURL,
        REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
        APP_ENV: "development",
        JWT_SECRET: jwtSecret,
        OAUTH_FIXTURE_MODE: "true",
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Months Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProcess.stderr.on("data", (chunk) => { apiLogs.main = (apiLogs.main + chunk.toString()).slice(-8000); });
    await waitFor(async () => {
      if (apiProcess.exitCode !== null) throw new Error(`the API exited early with code ${apiProcess.exitCode}: ${apiLogs.main.trim().split("\n").slice(-6).join(" | ")}`);
      const response = await fetch(`${apiOrigin}/api/v1/health`).catch(() => null);
      if (!response || !response.ok) return false;
      const body = await response.json().catch(() => null);
      return body?.data?.status === "ok";
    }, "the real Go API to become healthy", 60_000);

    const httpJson = async (url, { method = "GET", token: bearer, body, headers = {} } = {}) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const response = await fetch(url, {
        method,
        headers: {
          ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...headers,
        },
        ...(payload !== undefined ? { body: payload } : {}),
      });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
      return { status: response.status, json, text, headers: lowerHeaders(Object.fromEntries(response.headers)) };
    };

    const login = async (email, password) => {
      const response = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: { email, password } });
      assert.equal(response.status, 200, `synthetic owner ${email} login failed with HTTP ${response.status}`);
      assert.ok(typeof response.json?.data?.token === "string" && response.json.data.token.length > 0, `login for ${email} returned an access token`);
      return response.json.data;
    };
    const sessionOf = (data) => ({
      token: data.token,
      user: data.user,
      expiresAt: data.expires_at,
      refreshToken: data.refresh_token,
      refreshExpiresAt: data.refresh_expires_at,
    });

    const loginA = await login(ownerEmailA, ownerPasswordA);
    const ownerBSubject = `months-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Months Owner B")}`;
    const loginBResponse = await httpJson(fixtureCallback);
    assert.equal(loginBResponse.status, 200, `the development fixture login for owner B failed with HTTP ${loginBResponse.status}`);
    assert.ok(typeof loginBResponse.json?.data?.token === "string" && loginBResponse.json.data.token.length > 0, "owner B got a real access token");
    const loginB = loginBResponse.json.data;
    const tokenA = loginA.token;
    const ownerA = loginA.user;
    const tokenB = loginB.token;
    const ownerB = loginB.user;
    assert.match(ownerA.id, UUID_RE, "owner A has a UUID");
    assert.match(ownerB.id, UUID_RE, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const timezoneA = await apiA("/auth/profile", { method: "PATCH", body: { timezone: accountTimezone, initialize_only: false } });
    assert.equal(timezoneA.status, 200, `owner A timezone pin failed with HTTP ${timezoneA.status}`);
    assert.equal(timezoneA.json.data.timezone, accountTimezone, "owner A's account timezone is Asia/Ho_Chi_Minh");
    assert.equal(timezoneA.json.data.timezone_confirmed, true, "owner A's account timezone is confirmed");
    const timezoneB = await apiB("/auth/profile", { method: "PATCH", body: { timezone: accountTimezone, initialize_only: false } });
    assert.equal(timezoneB.status, 200, `owner B timezone pin failed with HTTP ${timezoneB.status}`);
    assert.equal(timezoneB.json.data.timezone, accountTimezone, "owner B's account timezone is Asia/Ho_Chi_Minh");

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const transactionCountFor = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const monthNoteRows = (ownerID) => sqlRows(`SELECT month::text, note FROM month_notes WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY month`);
    const monthNoteCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM month_notes WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    assert.equal(await transactionCountFor(ownerA.id), 0, "SQL confirms owner A starts with no transactions");
    assert.equal(await transactionCountFor(ownerB.id), 0, "SQL confirms owner B starts with no transactions");
    assert.deepEqual(await monthNoteRows(ownerA.id), [], "SQL confirms owner A starts with no month note");
    assert.deepEqual(await monthNoteRows(ownerB.id), [], "SQL confirms owner B starts with no month note");

    // ------------------------------------------------------------------
    // Seed owner A only through supported authenticated APIs.
    // ------------------------------------------------------------------
    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `wallet fixture creation failed with HTTP ${walletResponse.status}`);
    const wallet = walletResponse.json.data;
    assert.match(wallet.id, UUID_RE, "the fixture wallet has a UUID");

    const incomeCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: incomeCategoryName, kind: "income", wallet_ids: [wallet.id], icon_key: "salary" },
    });
    assert.equal(incomeCategoryResponse.status, 201, `income category fixture creation failed with HTTP ${incomeCategoryResponse.status}`);
    const incomeCategory = incomeCategoryResponse.json.data;
    assert.match(incomeCategory.id, UUID_RE, "the income category has a UUID");

    const expenseCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: expenseCategoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "food" },
    });
    assert.equal(expenseCategoryResponse.status, 201, `expense category fixture creation failed with HTTP ${expenseCategoryResponse.status}`);
    const expenseCategory = expenseCategoryResponse.json.data;
    assert.match(expenseCategory.id, UUID_RE, "the expense category has a UUID");

    const jarResponse = await apiA("/jars", {
      method: "POST",
      body: { month: december, name: jarName, allocation_mode: "fixed", allocation_amount: jarAllocation },
    });
    assert.equal(jarResponse.status, 201, `jar fixture creation failed with HTTP ${jarResponse.status}`);
    const createdJar = jarResponse.json.data.items?.find((item) => item.name === jarName) ?? jarResponse.json.data;
    assert.match(createdJar.jar_id ?? createdJar.id, UUID_RE, "the fixed December jar has a UUID identity");
    const jarID = createdJar.jar_id ?? createdJar.id;

    const createTransaction = async (body, label) => {
      const response = await apiA("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `${label} creation failed with HTTP ${response.status}`);
      return response.json.data;
    };

    await createTransaction({
      wallet_id: wallet.id,
      category_id: expenseCategory.id,
      type: "expense",
      amount: excludedNovemberAmount,
      occurred_at: "2026-11-30T23:59:59+07:00",
      note: `november-boundary-${suffix}`,
      included_in_reports: true,
    }, "the pre-December boundary expense");
    await createTransaction({
      wallet_id: wallet.id,
      category_id: incomeCategory.id,
      type: "income",
      amount: incomeAmount,
      occurred_at: "2026-12-01T00:00:00+07:00",
      note: `december-income-${suffix}`,
      included_in_reports: true,
    }, "the December income");
    await createTransaction({
      wallet_id: wallet.id,
      category_id: expenseCategory.id,
      jar_id: jarID,
      type: "expense",
      amount: expenseAmount,
      occurred_at: "2026-12-31T23:59:59+07:00",
      note: `december-expense-${suffix}`,
      included_in_reports: true,
    }, "the December expense");
    await createTransaction({
      wallet_id: wallet.id,
      category_id: incomeCategory.id,
      type: "income",
      amount: excludedJanuaryAmount,
      occurred_at: "2027-01-01T00:00:00+07:00",
      note: `january-boundary-${suffix}`,
      included_in_reports: true,
    }, "the exclusive January boundary income");

    assert.equal(await transactionCountFor(ownerA.id), 4, "SQL confirms owner A has four supported-API transactions");
    assert.equal(await transactionCountFor(ownerB.id), 0, "SQL confirms owner B gained no transactions");

    // ------------------------------------------------------------------
    // Real API readback before the browser opens the route.
    // ------------------------------------------------------------------
    const decemberA = await apiA(`/months/${december}`);
    assert.equal(decemberA.status, 200, `owner A December summary failed with HTTP ${decemberA.status}`);
    const decA = decemberA.json.data;
    assert.equal(decA.month, december);
    assert.equal(decA.timezone, accountTimezone, "the December summary uses the pinned account timezone");
    assert.equal(new Date(decA.start_at).toISOString(), decemberStart, "the real API starts December at the account-local boundary");
    assert.equal(new Date(decA.next_start_at).toISOString(), januaryStart, "the real API ends December at the exclusive January boundary");
    assert.equal(decA.income, incomeAmount, "the real API excludes the exact January-boundary income from December");
    assert.equal(decA.expense, expenseAmount, "the real API excludes the pre-December expense from December");
    assert.equal(decA.net, incomeAmount - expenseAmount, "the real API computes December net from the local range");
    assert.equal(decA.transaction_count, 2, "the real API counts only the two December transactions");
    assert.equal(decA.categories.length, 2, "the real API returns the two December category totals");
    const incomeTotal = decA.categories.find((row) => row.category_id === incomeCategory.id);
    const expenseTotal = decA.categories.find((row) => row.category_id === expenseCategory.id);
    assert.equal(incomeTotal?.name, incomeCategoryName);
    assert.equal(incomeTotal?.type, "income");
    assert.equal(incomeTotal?.amount, incomeAmount);
    assert.equal(incomeTotal?.count, 1);
    assert.equal(expenseTotal?.name, expenseCategoryName);
    assert.equal(expenseTotal?.type, "expense");
    assert.equal(expenseTotal?.amount, expenseAmount);
    assert.equal(expenseTotal?.count, 1);
    assert.equal(decA.note, "", "the real December summary starts with an empty note");
    assert.equal(decA.jar_summary?.items?.length, 1, "the real December summary includes the fixed jar context");
    assert.equal(decA.jar_summary.items[0].jar_id, jarID);
    assert.equal(decA.jar_summary.items[0].name, jarName);
    assert.equal(decA.jar_summary.items[0].spent, expenseAmount, "the jar context uses the real linked December expense");
    assert.equal(decA.jar_summary.items[0].calculated_allocation, jarAllocation);
    assert.deepEqual(await monthNoteRows(ownerA.id), [], "SQL confirms the API read created no note row");

    const novemberA = await apiA(`/months/${november}`);
    assert.equal(novemberA.status, 200);
    assert.equal(novemberA.json.data.expense, excludedNovemberAmount, "the pre-boundary expense belongs to November");
    assert.equal(novemberA.json.data.income, 0);
    assert.equal(novemberA.json.data.transaction_count, 1, "November contains only the excluded-boundary fixture row");

    const januaryA = await apiA(`/months/${january}`);
    assert.equal(januaryA.status, 200);
    assert.equal(januaryA.json.data.income, excludedJanuaryAmount, "the exact January boundary income belongs to January");
    assert.equal(januaryA.json.data.expense, 0);
    assert.equal(januaryA.json.data.transaction_count, 1, "January contains only the exact-boundary fixture row");
    assert.equal(new Date(januaryA.json.data.start_at).toISOString(), januaryStart);

    const decemberBInitial = await apiB(`/months/${december}`);
    assert.equal(decemberBInitial.status, 200);
    assert.equal(decemberBInitial.json.data.income, 0, "owner B has no December income");
    assert.equal(decemberBInitial.json.data.expense, 0, "owner B has no December expense");
    assert.equal(decemberBInitial.json.data.net, 0);
    assert.equal(decemberBInitial.json.data.transaction_count, 0);
    assert.deepEqual(decemberBInitial.json.data.categories, [], "owner B has no December category totals");
    assert.equal(decemberBInitial.json.data.note, "", "owner B cannot read owner A's note");
    assert.deepEqual(decemberBInitial.json.data.jar_summary?.items ?? [], [], "owner B has no December jar context");

    // ------------------------------------------------------------------
    // Real app through Vite (real proxy) + headless Chromium.
    // ------------------------------------------------------------------
    process.env.VITE_BACKEND_URL = apiOrigin;
    viteServer = await createServer({
      root: appRoot,
      configFile: path.join(appRoot, "vite.config.ts"),
      plugins: [createHarnessPlugin()],
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await viteServer.listen();
    const webPort = viteServer.httpServer.address().port;
    const webOrigin = `http://127.0.0.1:${webPort}`;
    const sessionA = sessionOf(loginA);
    const sessionB = sessionOf(loginB);

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-months-real-api-chrome-"));
    const chromeArgs = [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--remote-debugging-port=0",
      `--user-data-dir=${chromeProfile}`,
      "about:blank",
    ];
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) {
      chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
    }
    chrome = spawn(chromePath, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] });
    const endpoint = await new Promise((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000);
      chrome.once("error", reject);
      chrome.stderr.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
    });

    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });

    let nextID = 0;
    const pending = new Map();
    const networkRequests = [];
    const networkResponses = [];
    const browserExceptions = [];
    const browserLogs = [];
    const dialogs = [];

    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        browserExceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "unknown exception");
      } else if (message.method === "Log.entryAdded") {
        browserLogs.push(`${message.params.entry.level}: ${message.params.entry.text}`);
      } else if (message.method === "Page.javascriptDialogOpening") {
        dialogs.push(message.params.message || "");
        send("Page.handleJavaScriptDialog", { accept: true }, message.sessionId).catch(() => {});
      } else if (message.method === "Network.requestWillBeSent") {
        const request = message.params.request;
        networkRequests.push({
          requestId: message.params.requestId,
          ts: Date.now(),
          method: request.method,
          url: request.url,
          headers: lowerHeaders(request.headers),
          postData: request.postData,
        });
      } else if (message.method === "Network.responseReceived") {
        const response = message.params.response;
        networkResponses.push({
          requestId: message.params.requestId,
          ts: Date.now(),
          status: response.status,
          url: response.url,
          headers: lowerHeaders(response.headers),
        });
      }
      if (!pending.has(message.id)) return;
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });

    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params = {}) => send(method, params, sessionId);
    const evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.enable");
    await call("Runtime.enable");
    await call("Log.enable");
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Emulation.setTimezoneOverride", { timezoneId: accountTimezone });
    const bootScript = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(sessionA)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
    });

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const pathValue = () => evaluate("window.__h.path()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const layout = () => evaluate("window.__h.overflow()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");
    const setField = (label, value) => evaluate(`window.__h.setField(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const getField = (label) => evaluate(`window.__h.getField(${JSON.stringify(label)})`);
    const hasField = (label) => evaluate(`window.__h.hasField(${JSON.stringify(label)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const setConfirm = (value) => evaluate(`window.__h.setConfirm(${JSON.stringify(value)})`);
    const confirms = () => evaluate("window.__h.confirms()");

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === true, `the field ${label}`, timeout);
    const waitForLoadingDone = (label, timeout = 30_000) => waitFor(async () => !(await hasText("Đang tải tổng kết...")), `${label} to finish loading`, timeout);
    const monthSelectValue = () => getField("Chọn tháng tổng kết");
    const noteValue = () => getField("Ghi chú tháng");

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
      await waitForLoadingDone(pathName);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      assert.equal(metrics.innerWidth, width, `${label}: the browser viewport is ${width} px wide`);
      assert.ok(metrics.scrollWidth <= width, `${label}: document scrollWidth ${metrics.scrollWidth} must fit ${width}px`);
      assert.ok(metrics.bodyScrollWidth <= width, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit ${width}px`);
    };

    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const assertBearerWindow = (requests, token, label) => {
      for (const request of requests) {
        const pathName = pathnameOf(request.url);
        if (!pathName.startsWith("/api/")) continue;
        if (pathName === "/api/v1/auth/refresh") {
          assert.equal(request.headers.authorization, undefined, `${label}: the refresh lineage must not carry a stale Bearer (${request.method} ${pathName})`);
          continue;
        }
        assert.equal(request.headers.authorization, `Bearer ${token}`, `${label}: every browser API request uses the expected owner Bearer (${request.method} ${pathName})`);
      }
    };
    const assertNoSecretInUrls = (requests) => {
      for (const request of requests) {
        assert.equal(request.url.includes(tokenA), false, "owner A's access token never appears in a browser URL");
        assert.equal(request.url.includes(tokenB), false, "owner B's access token never appears in a browser URL");
        assert.equal(request.url.includes(ownerPasswordA), false, "the synthetic password never appears in a browser URL");
      }
    };
    const fatalConsole = async () => {
      const entries = await evaluate("window.__h.consoleEntries()");
      return entries.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    };
    const noteWrites = (requests) => requests.filter((request) => ["PUT", "DELETE"].includes(request.method) && pathnameOf(request.url) === `/api/v1/months/${december}/note`);
    const waitForMonthResponse = (month, fromIndex, timeout = 30_000) =>
      waitFor(() => networkResponses.slice(fromIndex).some((response) => response.status === 200 && pathnameOf(response.url) === `/api/v1/months/${month}`),
        `the real API 200 for month ${month}`, timeout);
    const waitForNoteWrite = (method, fromIndex, timeout = 30_000) =>
      waitFor(() => networkRequests.slice(fromIndex).some((request) => request.method === method && pathnameOf(request.url) === `/api/v1/months/${december}/note`),
        `the ${method} December note write`, timeout);
    const assertRangeDisclosure = (body, startLabel, endLabel, label) => {
      assert.ok(body.includes(`${startLabel} – ${endLabel}`), `${label}: the month summary must show the inclusive ${startLabel} – ${endLabel} local range, got: ${body.replace(/\n/g, " | ")}`);
      assert.ok(body.includes("theo múi giờ tài khoản"), `${label}: the month summary must disclose the account timezone, got: ${body.replace(/\n/g, " | ")}`);
      assert.equal(body.includes("00:00"), false, `${label}: the month summary must not print a time-of-day`);
      assert.equal(body.includes(accountTimezone), false, `${label}: the month summary must not print the raw IANA timezone identifier`);
    };

    // ------------------------------------------------------------------
    // Phase 1 — owner A opens the real December month at 375 px and checks
    // the API-derived totals, category/jar context and local range disclosure.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate(`/months/${december}`);
    await waitForBody("Tổng kết tháng");
    await waitForBody("Ghi chú của tôi");
    await waitForBody("Theo nhóm");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await monthSelectValue(), december, "the real month selector starts on the deep-linked December month");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await assertNoOverflow("375 px December month", 375);
    let body = await text();
    assertRangeDisclosure(body, "01/12/2026", "31/12/2026", "375 px December month");
    assert.equal(body.includes("01/01/2027"), false, "375 px December month: the exclusive January start is not painted as part of December");
    assert.ok(body.includes(formatVND(incomeAmount)), "the UI paints the real API December income");
    assert.ok(body.includes(formatVND(expenseAmount)), "the UI paints the real API December expense");
    assert.ok(body.includes(formatVND(incomeAmount - expenseAmount)), "the UI paints the real API December net");
    assert.ok(body.includes(incomeCategoryName), "the UI paints the real December income category");
    assert.ok(body.includes(expenseCategoryName), "the UI paints the real December expense category");
    assert.ok(body.includes(jarName), "the UI paints the real December jar context");
    assert.ok(body.includes("50% phân bổ"), "the UI paints the API-computed 50% jar usage");
    assert.equal(body.includes(formatVND(excludedNovemberAmount)), false, "the pre-December expense is excluded from the painted December totals");
    assert.equal(body.includes(formatVND(excludedJanuaryAmount)), false, "the exclusive January-boundary income is excluded from the painted December totals");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 375 px December month");

    // The real month page links to the jars route for the selected month.
    marker = networkRequests.length;
    await clickText("Quản lý hũ");
    await waitFor(async () => (await pathValue()) === `/jars?month=${december}`, `the jars destination /jars?month=${december}`, 20_000);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A jar destination from the month page");
    marker = networkRequests.length;
    await navigate(`/months/${december}`);
    await waitForBody("Ghi chú của tôi");
    assert.equal(await monthSelectValue(), december, "the December deep link keeps the month selector after the jar detour");

    // ------------------------------------------------------------------
    // Phase 2 — save a nonempty Vietnamese note through the real panel with
    // exactly one PUT, then verify API/SQL and a full reload.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    const saveResponseMarker = networkResponses.length;
    await setField("Ghi chú tháng", noteText);
    assert.equal(await noteValue(), noteText, "the real note textarea holds the typed Vietnamese note");
    assert.equal((await buttonState("Lưu ghi chú")).disabled, false, "a nonempty changed note enables the save action");
    await clickText("Lưu ghi chú");
    await waitForNoteWrite("PUT", marker);
    await waitForMonthResponse(december, saveResponseMarker);
    await waitFor(async () => (await buttonState("Lưu ghi chú")).disabled === true, "the saved note to clear the dirty state", 20_000);
    const savePuts = networkRequests.slice(marker).filter((request) => request.method === "PUT" && pathnameOf(request.url) === `/api/v1/months/${december}/note`);
    assert.equal(savePuts.length, 1, "saving the note used exactly one PUT for 2026-12");
    assert.equal(savePuts[0].headers.authorization, `Bearer ${tokenA}`, "the note save uses owner A's Bearer");
    assert.deepEqual(JSON.parse(savePuts[0].postData || "{}"), { note: noteText }, "the note PUT carries the exact Vietnamese draft");
    const savedA = await apiA(`/months/${december}`);
    assert.equal(savedA.json.data.note, noteText, "the real API returns the saved December note");
    assert.equal(savedA.json.data.income, incomeAmount, "the note save did not change December income");
    assert.equal(savedA.json.data.expense, expenseAmount, "the note save did not change December expense");
    assert.deepEqual(await monthNoteRows(ownerA.id), [[`${december}-01`, noteText]], "SQL confirms the saved month_notes row");

    marker = networkRequests.length;
    await navigate(`/months/${december}`);
    await waitForBody("Ghi chú của tôi");
    await waitForField("Ghi chú tháng");
    assert.equal(await noteValue(), noteText, "a full reload restores the persisted December note");
    body = await text();
    assertRangeDisclosure(body, "01/12/2026", "31/12/2026", "reloaded December month");
    assert.ok(body.includes(formatVND(incomeAmount)), "the reloaded December month keeps the real API income");
    assert.ok(body.includes(formatVND(expenseAmount)), "the reloaded December month keeps the real API expense");
    await assertNoOverflow("375 px reloaded December month", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded December month");

    // ------------------------------------------------------------------
    // Phase 3 — a dirty note asks before changing month; cancelling keeps the
    // route, selected month and draft and issues no write.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await setField("Ghi chú tháng", dirtyNoteText);
    assert.equal(await noteValue(), dirtyNoteText, "the dirty December draft is present");
    await setConfirm(false);
    const confirmMarker = (await confirms()).length;
    await setField("Chọn tháng tổng kết", january);
    await waitFor(async () => (await confirms()).length > confirmMarker, "the dirty-note month-change confirmation", 10_000);
    assert.equal(await pathValue(), `/months/${december}`, "cancelling the dirty-note confirmation keeps the December route");
    assert.ok((await text()).includes(formatVND(incomeAmount)), "cancelling the dirty-note confirmation keeps the December summary");
    assert.equal(await noteValue(), dirtyNoteText, "cancelling the dirty-note confirmation keeps the dirty draft");
    assert.deepEqual(noteWrites(networkRequests.slice(marker)), [], "cancelling the dirty-note month change issued no note write");
    const cancelConfirms = await confirms();
    assert.ok(cancelConfirms.some((message) => message.includes("Ghi chú đang sửa chưa được lưu")), "the dirty-note confirmation copy is shown");

    // ------------------------------------------------------------------
    // Phase 4 — confirming the dirty-note change opens January's separate real
    // summary (the exact-boundary income belongs to January) with an empty note.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    const januaryResponseMarker = networkResponses.length;
    await setConfirm(true);
    await setField("Chọn tháng tổng kết", january);
    await waitFor(async () => (await pathValue()) === `/months/${january}`, "the January route", 20_000);
    await waitForMonthResponse(january, januaryResponseMarker);
    await waitForLoadingDone("the January month");
    await waitForField("Ghi chú tháng");
    assert.equal(await monthSelectValue(), january, "the month selector holds January after the confirmed change");
    assert.equal(await noteValue(), "", "January has its own empty note draft");
    body = await text();
    assertRangeDisclosure(body, "01/01/2027", "31/01/2027", "375 px January month");
    assert.ok(body.includes(formatVND(excludedJanuaryAmount)), "the exact January-boundary income paints in January");
    assert.equal(body.includes(formatVND(incomeAmount)), false, "January does not paint December's income");
    assert.equal(body.includes(formatVND(expenseAmount)), false, "January does not paint December's expense");
    await assertNoOverflow("375 px January month", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 375 px January month");

    const januarySaved = await apiA(`/months/${january}`);
    assert.equal(januarySaved.status, 200);
    assert.equal(januarySaved.json.data.income, excludedJanuaryAmount, "the real January summary has the boundary income");
    assert.equal(januarySaved.json.data.expense, 0);
    assert.equal(januarySaved.json.data.transaction_count, 1);
    assert.equal(januarySaved.json.data.note, "", "the real January summary has an empty note");
    assert.deepEqual(await monthNoteRows(ownerA.id), [[`${december}-01`, noteText]], "January navigation did not duplicate or move the December note");

    // ------------------------------------------------------------------
    // Phase 5 — return to December, discard a dirty change without writing,
    // then delete the saved note through the real confirmation with exactly one
    // DELETE and prove API/SQL plus a full reload.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    const decemberReturnMarker = networkResponses.length;
    await setField("Chọn tháng tổng kết", december);
    await waitFor(async () => (await pathValue()) === `/months/${december}`, "the December return route", 20_000);
    await waitForMonthResponse(december, decemberReturnMarker);
    await waitForLoadingDone("the returned December month");
    await waitForField("Ghi chú tháng");
    assert.equal(await noteValue(), noteText, "returning to December restores the saved note");
    body = await text();
    assertRangeDisclosure(body, "01/12/2026", "31/12/2026", "returned December month");
    assert.ok(body.includes(formatVND(incomeAmount)), "the returned December month keeps the real income");
    assert.equal(body.includes(formatVND(excludedJanuaryAmount)), false, "the returned December month does not paint January income");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A returned December month");

    marker = networkRequests.length;
    await setField("Ghi chú tháng", discardedNoteText);
    assert.equal(await noteValue(), discardedNoteText, "the discard fixture draft is present");
    await clickText("Bỏ thay đổi");
    await waitFor(async () => (await noteValue()) === noteText, "the dirty draft to reset to the saved note", 20_000);
    assert.deepEqual(noteWrites(networkRequests.slice(marker)), [], "discarding a dirty note issued no note write");

    marker = networkRequests.length;
    const deleteResponseMarker = networkResponses.length;
    await setConfirm(true);
    await clickText("Xóa ghi chú");
    await waitForNoteWrite("DELETE", marker);
    await waitForMonthResponse(december, deleteResponseMarker);
    await waitFor(async () => (await noteValue()) === "", "the deleted note to leave an empty draft", 20_000);
    const deleteRequests = networkRequests.slice(marker).filter((request) => request.method === "DELETE" && pathnameOf(request.url) === `/api/v1/months/${december}/note`);
    assert.equal(deleteRequests.length, 1, "deleting the note used exactly one DELETE for 2026-12");
    assert.equal(deleteRequests[0].headers.authorization, `Bearer ${tokenA}`, "the note delete uses owner A's Bearer");
    const deletedA = await apiA(`/months/${december}`);
    assert.equal(deletedA.json.data.note, "", "the real API returns no December note after deletion");
    assert.equal(deletedA.json.data.income, incomeAmount, "the note delete did not change December income");
    assert.equal(deletedA.json.data.expense, expenseAmount, "the note delete did not change December expense");
    assert.deepEqual(await monthNoteRows(ownerA.id), [], "SQL confirms the December month_notes row is gone");

    marker = networkRequests.length;
    await navigate(`/months/${december}`);
    await waitForBody("Ghi chú của tôi");
    await waitForField("Ghi chú tháng");
    assert.equal(await noteValue(), "", "a full reload keeps the deleted December note empty");
    body = await text();
    assertRangeDisclosure(body, "01/12/2026", "31/12/2026", "reloaded December month after delete");
    assert.ok(body.includes(formatVND(incomeAmount)), "the December totals survive the note delete");
    await assertNoOverflow("375 px reloaded December month after note delete", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded December month after note delete");

    // ------------------------------------------------------------------
    // Phase 6 — 1440 px December summary and note state without overflow.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    marker = networkRequests.length;
    await navigate(`/months/${december}`);
    await waitForBody("Ghi chú của tôi");
    await waitForField("Ghi chú tháng");
    assert.equal(await monthSelectValue(), december, "the 1440 px view binds the December month selector");
    assert.equal(await noteValue(), "", "the 1440 px view keeps the deleted note empty");
    body = await text();
    assertRangeDisclosure(body, "01/12/2026", "31/12/2026", "1440 px December month");
    assert.ok(body.includes(formatVND(incomeAmount)), "the 1440 px view paints the real December income");
    assert.ok(body.includes(formatVND(expenseAmount)), "the 1440 px view paints the real December expense");
    assert.ok(body.includes(incomeCategoryName), "the 1440 px view paints the real income category");
    assert.ok(body.includes(jarName), "the 1440 px view paints the real jar context");
    await assertNoOverflow("1440 px December month", 1440);
    const jarAction = await buttonState("Quản lý hũ");
    assert.equal(jarAction.exists, true, 'the 1440 px view exposes "Quản lý hũ"');
    assert.equal(jarAction.disabled, false, 'the 1440 px "Quản lý hũ" is enabled');
    assert.equal(jarAction.horizontallyReachable, true, 'the 1440 px "Quản lý hũ" is horizontally reachable');
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 1440 px December month");

    // ------------------------------------------------------------------
    // Phase 7 — owner B is a FRESH browser document (boot script removed,
    // only B's stored session) with the API on the same disposable stack.
    // This is fresh-session isolation, not a same-instance first-frame
    // handoff proof.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate(`/months/${december}`);
    await waitForBody("Tổng kết tháng");
    await waitForBody("Ghi chú của tôi");
    await waitForField("Ghi chú tháng");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document now holds only owner B's real session");
    assert.equal(await monthSelectValue(), december, "owner B's fresh document binds the December month");
    assert.equal(await noteValue(), "", "owner B sees an empty December note");
    body = await text();
    assertRangeDisclosure(body, "01/12/2026", "31/12/2026", "375 px owner B December month");
    for (const leaked of [noteText, incomeCategoryName, expenseCategoryName, jarName, jarID, formatVND(incomeAmount), formatVND(expenseAmount), formatVND(incomeAmount - expenseAmount)]) {
      assert.equal(body.includes(leaked), false, `owner B's December view must not paint owner A's value "${leaked}"`);
    }
    assert.ok(body.includes(formatVND(0)), "owner B's December view paints true zero totals");
    await assertNoOverflow("375 px owner B December month", 375);
    const ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh-session month issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B fresh-session December month");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");

    const decemberB = await apiB(`/months/${december}`);
    assert.equal(decemberB.status, 200);
    assert.equal(decemberB.json.data.income, 0, "owner B's real API December income is zero");
    assert.equal(decemberB.json.data.expense, 0, "owner B's real API December expense is zero");
    assert.equal(decemberB.json.data.transaction_count, 0);
    assert.deepEqual(decemberB.json.data.categories, [], "owner B's real API December categories are empty");
    assert.equal(decemberB.json.data.note, "", "owner B's real API December note is empty");
    assert.deepEqual(decemberB.json.data.jar_summary?.items ?? [], [], "owner B's real API December jar context is empty");
    assert.deepEqual(await monthNoteRows(ownerB.id), [], "SQL confirms owner B has no month note");
    assert.equal(await transactionCountFor(ownerB.id), 0, "SQL confirms owner B has no transactions");

    // ------------------------------------------------------------------
    // Phase 8 — final traffic, write-count, secret, console and SQL audit.
    // ------------------------------------------------------------------
    const allBrowserRequests = browserApiRequests();
    assert.ok(allBrowserRequests.length > 0, "the browser used the real API through the Vite proxy for the whole run");
    for (const request of allBrowserRequests) {
      const authorization = request.headers.authorization;
      assert.ok(
        authorization === undefined || authorization === `Bearer ${tokenA}` || authorization === `Bearer ${tokenB}`,
        `every browser API request uses a stored owner Bearer or the unauthenticated refresh lineage (${request.method} ${pathnameOf(request.url)})`,
      );
    }
    assertNoSecretInUrls(allBrowserRequests);
    assert.deepEqual(await fatalConsole(), [], `the real browser raised no fatal console error: ${JSON.stringify(browserLogs.slice(-10))}`);
    assert.deepEqual(browserExceptions, [], "the real browser raised no uncaught exception");
    const consoleEntries = await evaluate("window.__h.consoleEntries()");
    for (const secret of [tokenA, tokenB, ownerPasswordA]) {
      assert.equal(consoleEntries.some((entry) => entry.includes(secret)), false, "browser console output contains no owner token or password");
      assert.equal(apiLogs.main.includes(secret), false, "the captured API process output contains no owner token or password");
    }

    const allMonthNoteWrites = networkRequests.filter((request) => ["PUT", "DELETE"].includes(request.method) && /^\/api\/v1\/months\/[^/]+\/note$/.test(pathnameOf(request.url)));
    assert.equal(allMonthNoteWrites.length, 2, "the whole run issued exactly one note PUT and one note DELETE");
    assert.equal(allMonthNoteWrites.filter((request) => request.method === "PUT").length, 1, "the whole run issued exactly one note PUT");
    assert.equal(allMonthNoteWrites.filter((request) => request.method === "DELETE").length, 1, "the whole run issued exactly one note DELETE");
    assert.equal(allMonthNoteWrites.every((request) => request.headers.authorization === `Bearer ${tokenA}`), true, "both note writes use owner A's Bearer");
    assert.deepEqual(allMonthNoteWrites.map((request) => pathnameOf(request.url)).sort(), [`/api/v1/months/${december}/note`, `/api/v1/months/${december}/note`], "both note writes target 2026-12");

    assert.equal(await transactionCountFor(ownerA.id), 4, "SQL final readback: owner A still has exactly four seeded transactions");
    assert.equal(await transactionCountFor(ownerB.id), 0, "SQL final readback: owner B still has no transactions");
    assert.deepEqual(await monthNoteRows(ownerA.id), [], "SQL final readback: owner A has no month note");
    assert.deepEqual(await monthNoteRows(ownerB.id), [], "SQL final readback: owner B has no month note");
    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, tokenA]) {
      assert.equal(finalStoredSession.includes(secret), false, "the B browser session does not keep owner A's password or access token");
    }

    console.log("PASS: real-API Months acceptance — owner A's supported-API fixture straddled the Asia/Ho_Chi_Minh December boundary; the real `/months/2026-12` page painted API-derived income, expense, net, count, category and jar context with the inclusive `01/12/2026 – 31/12/2026` range and account-timezone disclosure (no time-of-day or raw IANA ID), saved one Vietnamese note with exactly one PUT and API/read-only-SQL readback, persisted it through reload, cancelled and confirmed a dirty-note month change into January's separate real summary, discarded a dirty change, deleted the note with exactly one DELETE and readback/reload, passed 1440 px without overflow, and proved owner-B fresh-document zero/empty isolation with Bearer separation; no token/password in URLs, console or captured API output.");

  } finally {
    try { socket?.close(); } catch { /* already closed */ }
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await waitForExit(chrome, 10_000);
      if (chrome.exitCode === null) chrome.kill("SIGKILL");
    }
    if (viteServer) {
      try { await viteServer.close(); } catch { /* already closed */ }
    }
    if (apiProcess && apiProcess.exitCode === null) {
      apiProcess.kill("SIGTERM");
      if (!(await waitForExit(apiProcess, 10_000))) apiProcess.kill("SIGKILL");
    }
    if (redisProcess && redisProcess.exitCode === null) {
      redisProcess.kill("SIGTERM");
      if (!(await waitForExit(redisProcess, 5_000))) redisProcess.kill("SIGKILL");
    }
    if (databaseCreated) {
      try {
        await run("dropdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "--if-exists", "--force", databaseName]);
      } catch (error) {
        console.error(`cleanup: the disposable database ${databaseName} could not be dropped: ${error.message}`);
      }
    }
    if (chromeProfile) await rm(chromeProfile, { recursive: true, force: true });
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
});
