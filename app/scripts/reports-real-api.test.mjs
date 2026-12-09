// Disposable REAL-API Reports acceptance.
//
// Proves the existing web Reports page (app/src/atomic/organisms/ReportsPanel.tsx)
// against the real Go API, a uniquely named disposable PostgreSQL database and a
// disposable local Redis. Wallets, categories and transactions are seeded ONLY
// through supported authenticated APIs. SQL stays read-only; no production data,
// credentials or token logs are involved.
//
// It does not stub HTTP. It:
// 1. Builds and runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Pins the wall clock and browser timezone at an account-local month
//    boundary: 2026-11-30T17:30:00Z is already 2026-12-01 00:30 in
//    Asia/Ho_Chi_Minh but still November in UTC, so the Reports month must come
//    from the authenticated account timezone rather than the browser clock.
// 4. Creates two owner-A wallets, two expense categories and five supported-API
//    transactions: included income, included expenses in different wallets, one
//    pre-boundary expense that belongs to November and one explicit
//    included_in_reports=false December expense.
// 5. At 375 px, enters `/reports` through the real root app. Asserts the real
//    monthly-report and Insider requests carry A's Bearer, the exact
//    account-local month and no stale wallet filter. Compares painted income,
//    expense, net, category groups, bar chart and daily trend polylines to the
//    real API response, and the API totals/categories to read-only SQL facts.
// 6. Opens the visible shared `WalletScopeSelector`, selects owner A's first
//    wallet, and proves the report/Insider requests, painted totals, categories
//    and Insider rows change to that wallet's real scope.
// 7. Reloads the `/reports` deep link and re-verifies the authenticated
//    aggregate report. At 1440 px it confirms content/action reachability and
//    no horizontal overflow.
// 8. Proves owner B (a FRESH browser document with only B's stored session, not
//    a same-instance handoff) paints only B's real API values, never A's money,
//    category or wallet labels, and that B's cross-owner monthly report is a
//    real 404 with zero A values in B's Insider scope.
//
// The month-navigation candidate in Draft MR !34 is excluded: this test never
// exercises a Reports month picker.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/reports-real-api.test.mjs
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
const expectedPolylines = (series) => {
  const maximum = Math.max(1, ...series.flatMap((point) => [point.income, point.expense]));
  const line = (key) => series.map((point, index) => {
    const x = series.length === 1 ? 0 : index / (series.length - 1) * 100;
    const y = 40 - Math.min(1, Math.max(0, point[key] / maximum)) * 40;
    return `${x},${y}`;
  }).join(" ");
  return [line("income"), line("expense")];
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>reports real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:reports-real-api'></script></body></html>`;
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

const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const buttonByText = (label) => buttons().find((item) => (item.textContent || "").trim() === label);
const ariaControl = (label) => Array.prototype.slice.call(document.querySelectorAll("button, a, [role=button]")).find((item) => item.getAttribute("aria-label") === label);
const dialogByLabel = (label) => Array.prototype.slice.call(document.querySelectorAll("[role=dialog]")).find((item) => item.getAttribute("aria-label") === label);

window.__h = {
  text() { return document.body.innerText; },
  path() { return location.pathname + location.search; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  clickAria(label) { const control = ariaControl(label); if (!control) throw new Error("aria control not found: " + label); control.click(); return true; },
  clickText(label) { const button = buttonByText(label); if (!button) throw new Error("button not found: " + label); button.click(); return true; },
  ariaControlText(label) { const control = ariaControl(label); return control ? (control.textContent || "").trim() : null; },
  ariaControlState(label) {
    const control = ariaControl(label);
    if (!control) return { exists: false };
    const rect = control.getBoundingClientRect();
    return {
      exists: true,
      disabled: Boolean(control.disabled),
      width: rect.width,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      horizontallyReachable: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth,
    };
  },
  hasDialog(label) { return Boolean(dialogByLabel(label)); },
  dialogText(label) { const dialog = dialogByLabel(label); return dialog ? dialog.innerText : ""; },
  clickDialogContaining(label, needle) {
    const dialog = dialogByLabel(label);
    if (!dialog) throw new Error("dialog not found: " + label);
    const button = Array.prototype.slice.call(dialog.querySelectorAll("button")).find((item) => !item.disabled && (item.textContent || "").includes(needle));
    if (!button) throw new Error("dialog option not found: " + needle);
    button.click();
    return true;
  },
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
  polylines() {
    return Array.prototype.slice.call(document.querySelectorAll("svg polyline")).map((item) => item.getAttribute("points") || "");
  },
  chartLabels() {
    return Array.prototype.slice.call(document.querySelectorAll("[role=img]")).map((item) => item.getAttribute("aria-label") || "");
  },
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
    name: "reports-real-api-harness",
    resolveId(id) {
      if (id === "virtual:reports-real-api") return "\0virtual:reports-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:reports-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/reports") {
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
test("real-API Reports acceptance: account-local month, API/SQL totals, categories, trend, wallet scope, reload, 1440 px, owner isolation", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API Reports E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_reports_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `reports-a-${suffix}@example.test`;
  const ownerEmailB = `reports-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";
  // 2026-11-30T17:30:00Z is 2026-12-01 00:30 in Asia/Ho_Chi_Minh and still
  // 2026-11-30 in UTC. The browser timezone is UTC, so the Reports month can
  // only be 2026-12 if it comes from the authenticated account timezone.
  const fixedNow = "2026-11-30T17:30:00.000Z";
  const month = "2026-12";
  const utcMonth = "2026-11";
  const decemberStart = "2026-11-30T17:00:00.000Z";
  const januaryStart = "2026-12-31T17:00:00.000Z";
  const walletAName = `Ví chính báo cáo ${suffix}`;
  const walletBName = `Ví phụ báo cáo ${suffix}`;
  const foodCategoryName = `Ăn uống báo cáo ${suffix}`;
  const transportCategoryName = `Di chuyển báo cáo ${suffix}`;
  const ownerBWalletName = `Ví B báo cáo ${suffix}`;
  const ownerBCategoryName = `Chi B báo cáo ${suffix}`;
  const incomeAmount = 5_000_000;
  const foodAmount = 300_000;
  const transportAmount = 200_000;
  const preBoundaryAmount = 9_999_999;
  const excludedFlagAmount = 888_888;
  const aggregateExpense = foodAmount + transportAmount;
  const aggregateNet = incomeAmount - aggregateExpense;
  const wallet1Net = incomeAmount - foodAmount;
  const ownerBIncome = 1_000_000;
  const ownerBExpense = 100_000;
  const ownerBNet = ownerBIncome - ownerBExpense;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-reports-real-api-"));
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
        SEED_USER_NAME: "Reports Owner A",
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
    const sessionOf = (data, profile) => ({
      token: data.token,
      user: profile ?? data.user,
      expiresAt: data.expires_at,
      refreshToken: data.refresh_token,
      refreshExpiresAt: data.refresh_expires_at,
    });

    const loginA = await login(ownerEmailA, ownerPasswordA);
    const ownerBSubject = `reports-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Reports Owner B")}`;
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
    const profileA = await apiA("/auth/profile");
    assert.equal(profileA.status, 200);
    const timezoneB = await apiB("/auth/profile", { method: "PATCH", body: { timezone: accountTimezone, initialize_only: false } });
    assert.equal(timezoneB.status, 200, `owner B timezone pin failed with HTTP ${timezoneB.status}`);
    assert.equal(timezoneB.json.data.timezone, accountTimezone, "owner B's account timezone is Asia/Ho_Chi_Minh");
    const profileB = await apiB("/auth/profile");
    assert.equal(profileB.status, 200);

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const transactionCountFor = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const eligibleMonthRow = async (ownerID, walletID = "") => {
      const walletPredicate = walletID ? ` AND wallet_id = ${sqlLiteral(walletID)}` : "";
      const rows = await sqlRows(`SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0), COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0), count(*) FROM transactions t WHERE owner_id = ${sqlLiteral(ownerID)} AND occurred_at >= ${sqlLiteral(decemberStart)} AND occurred_at < ${sqlLiteral(januaryStart)} AND included_in_reports = TRUE AND type IN ('income', 'expense') AND transfer_id IS NULL AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = t.category_id AND c.system_key IN ('income_transfer_in', 'expense_transfer_out'))${walletPredicate}`);
      return rows[0].map(Number);
    };
    const eligibleCategories = (ownerID, walletID = "") => {
      const walletPredicate = walletID ? ` AND t.wallet_id = ${sqlLiteral(walletID)}` : "";
      return sqlRows(`SELECT c.name, SUM(t.amount), count(*) FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.owner_id = ${sqlLiteral(ownerID)} AND t.occurred_at >= ${sqlLiteral(decemberStart)} AND t.occurred_at < ${sqlLiteral(januaryStart)} AND t.included_in_reports = TRUE AND t.type = 'expense' AND t.transfer_id IS NULL AND NOT EXISTS (SELECT 1 FROM categories rc WHERE rc.id = t.category_id AND rc.system_key IN ('income_transfer_in', 'expense_transfer_out'))${walletPredicate} GROUP BY c.name ORDER BY SUM(t.amount) DESC, c.name`);
    };

    assert.equal(await transactionCountFor(ownerA.id), 0, "SQL confirms owner A starts with no transactions");
    assert.equal(await transactionCountFor(ownerB.id), 0, "SQL confirms owner B starts with no transactions");

    // ------------------------------------------------------------------
    // Seed both owners only through supported authenticated APIs.
    // ------------------------------------------------------------------
    const createWallet = async (api, name, label) => {
      const response = await api("/wallets", { method: "POST", body: { name, type: "basic", opening_balance: 0, is_in_total: true } });
      assert.equal(response.status, 201, `${label} wallet creation failed with HTTP ${response.status}`);
      assert.match(response.json.data.id, UUID_RE, `${label} wallet has a UUID`);
      return response.json.data;
    };
    const createCategory = async (api, name, kind, walletIDs, label) => {
      const response = await api("/categories", { method: "POST", body: { name, kind, wallet_ids: walletIDs, icon_key: kind === "income" ? "salary" : "food" } });
      assert.equal(response.status, 201, `${label} category creation failed with HTTP ${response.status}`);
      assert.match(response.json.data.id, UUID_RE, `${label} category has a UUID`);
      return response.json.data;
    };
    const createTransaction = async (api, body, label) => {
      const response = await api("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `${label} creation failed with HTTP ${response.status}`);
      return response.json.data;
    };

    const walletA = await createWallet(apiA, walletAName, "owner A primary");
    const walletB = await createWallet(apiA, walletBName, "owner A secondary");
    const incomeCategory = await createCategory(apiA, `Thu nhập báo cáo ${suffix}`, "income", [walletA.id], "owner A income");
    const foodCategory = await createCategory(apiA, foodCategoryName, "expense", [walletA.id, walletB.id], "owner A food");
    const transportCategory = await createCategory(apiA, transportCategoryName, "expense", [walletB.id], "owner A transport");

    await createTransaction(apiA, {
      wallet_id: walletA.id,
      category_id: incomeCategory.id,
      type: "income",
      amount: incomeAmount,
      occurred_at: "2026-12-01T00:15:00+07:00",
      note: `reports-income-${suffix}`,
      included_in_reports: true,
    }, "the included December income");
    await createTransaction(apiA, {
      wallet_id: walletA.id,
      category_id: foodCategory.id,
      type: "expense",
      amount: foodAmount,
      occurred_at: "2026-12-02T12:00:00+07:00",
      note: `reports-food-${suffix}`,
      included_in_reports: true,
    }, "the included primary-wallet food expense");
    await createTransaction(apiA, {
      wallet_id: walletB.id,
      category_id: transportCategory.id,
      type: "expense",
      amount: transportAmount,
      occurred_at: "2026-12-03T09:00:00+07:00",
      note: `reports-transport-${suffix}`,
      included_in_reports: true,
    }, "the included secondary-wallet transport expense");
    await createTransaction(apiA, {
      wallet_id: walletA.id,
      category_id: foodCategory.id,
      type: "expense",
      amount: preBoundaryAmount,
      occurred_at: "2026-11-30T23:30:00+07:00",
      note: `reports-pre-boundary-${suffix}`,
      included_in_reports: true,
    }, "the local pre-December boundary expense");
    await createTransaction(apiA, {
      wallet_id: walletB.id,
      category_id: foodCategory.id,
      type: "expense",
      amount: excludedFlagAmount,
      occurred_at: "2026-12-04T10:00:00+07:00",
      note: `reports-excluded-${suffix}`,
      included_in_reports: false,
    }, "the December expense explicitly excluded from reports");

    const ownerBWallet = await createWallet(apiB, ownerBWalletName, "owner B");
    const ownerBIncomeCategory = await createCategory(apiB, `Thu B báo cáo ${suffix}`, "income", [ownerBWallet.id], "owner B income");
    const ownerBCategory = await createCategory(apiB, ownerBCategoryName, "expense", [ownerBWallet.id], "owner B");
    await createTransaction(apiB, {
      wallet_id: ownerBWallet.id,
      category_id: ownerBIncomeCategory.id,
      type: "income",
      amount: ownerBIncome,
      occurred_at: "2026-12-02T08:00:00+07:00",
      note: `reports-b-income-${suffix}`,
      included_in_reports: true,
    }, "owner B income");
    await createTransaction(apiB, {
      wallet_id: ownerBWallet.id,
      category_id: ownerBCategory.id,
      type: "expense",
      amount: ownerBExpense,
      occurred_at: "2026-12-02T11:00:00+07:00",
      note: `reports-b-expense-${suffix}`,
      included_in_reports: true,
    }, "owner B expense");

    assert.equal(await transactionCountFor(ownerA.id), 5, "SQL confirms owner A has five supported-API transactions");
    assert.equal(await transactionCountFor(ownerB.id), 2, "SQL confirms owner B has two supported-API transactions");
    // ------------------------------------------------------------------
    // Real API + read-only SQL readback before the browser opens the route.
    // ------------------------------------------------------------------
    const assertReportTotals = (report, expected, label) => {
      assert.deepEqual(
        { income: report.totals.income, expense: report.totals.expense, net: report.totals.net, transaction_count: report.totals.transaction_count },
        expected,
        `${label}: the real API totals are factual`,
      );
    };
    const assertCategory = (categories, expected, index, label) => {
      const category = categories[index];
      assert.ok(category, `${label}: category ${index} exists`);
      assert.equal(category.name, expected.name, `${label}: category name`);
      assert.equal(category.amount, expected.amount, `${label}: category amount`);
      assert.equal(category.transaction_count, expected.count, `${label}: category transaction count`);
      assert.equal(category.bucket, "root", `${label}: category bucket`);
    };

    const reportA = await apiA(`/reports/monthly?month=${month}&granularity=day`);
    assert.equal(reportA.status, 200, `owner A monthly report failed with HTTP ${reportA.status}`);
    assert.equal(reportA.json.data.scope.month, month);
    assert.equal(reportA.json.data.scope.wallet_id, undefined, "the aggregate report has no wallet filter");
    assert.equal(reportA.json.data.scope.granularity, "day");
    assert.equal(reportA.json.data.timezone, accountTimezone, "the report uses the pinned account timezone");
    assert.equal(new Date(reportA.json.data.current_range.from).toISOString(), decemberStart, "the report starts at the account-local December boundary");
    assertReportTotals(reportA.json.data, { income: incomeAmount, expense: aggregateExpense, net: aggregateNet, transaction_count: 3 }, "owner A aggregate report");
    assert.equal(reportA.json.data.categories.length, 2, "the aggregate report has two expense category groups");
    assertCategory(reportA.json.data.categories, { name: foodCategoryName, amount: foodAmount, count: 1 }, 0, "owner A aggregate report");
    assertCategory(reportA.json.data.categories, { name: transportCategoryName, amount: transportAmount, count: 1 }, 1, "owner A aggregate report");
    assert.equal(reportA.json.data.series.reduce((sum, point) => sum + point.income, 0), incomeAmount, "the aggregate series sums to income");
    assert.equal(reportA.json.data.series.reduce((sum, point) => sum + point.expense, 0), aggregateExpense, "the aggregate series sums to expense");
    assert.equal(reportA.json.data.series.some((point) => point.expense === preBoundaryAmount || point.expense === excludedFlagAmount), false, "the aggregate series excludes the pre-boundary and report-excluded expenses");

    const insiderA = await apiA(`/reports/insider?month=${month}`);
    assert.equal(insiderA.status, 200, `owner A Insider failed with HTTP ${insiderA.status}`);
    assert.equal(insiderA.json.data.month, month);
    assert.equal(insiderA.json.data.timezone, accountTimezone);
    assert.equal(new Date(insiderA.json.data.start_at).toISOString(), decemberStart);
    assert.equal(insiderA.json.data.income, incomeAmount);
    assert.equal(insiderA.json.data.expense, aggregateExpense);
    assert.equal(insiderA.json.data.net, aggregateNet);
    assert.deepEqual(insiderA.json.data.top_categories.map((row) => [row.name, row.amount, row.count]), [[foodCategoryName, foodAmount, 1], [transportCategoryName, transportAmount, 1]], "the aggregate Insider ranks both expense categories");
    assert.deepEqual(insiderA.json.data.top_expenses.map((row) => [row.category_name, row.wallet_name, row.amount]), [[foodCategoryName, walletAName, foodAmount], [transportCategoryName, walletBName, transportAmount]], "the aggregate Insider top expenses are the two included expenses");

    const reportA1 = await apiA(`/reports/monthly?month=${month}&granularity=day&wallet_id=${walletA.id}`);
    assert.equal(reportA1.status, 200, `owner A wallet report failed with HTTP ${reportA1.status}`);
    assert.equal(reportA1.json.data.scope.wallet_id, walletA.id);
    assertReportTotals(reportA1.json.data, { income: incomeAmount, expense: foodAmount, net: wallet1Net, transaction_count: 2 }, "owner A wallet report");
    assert.equal(reportA1.json.data.categories.length, 1, "the wallet report has one expense category");
    assertCategory(reportA1.json.data.categories, { name: foodCategoryName, amount: foodAmount, count: 1 }, 0, "owner A wallet report");

    const insiderA1 = await apiA(`/reports/insider?month=${month}&wallet_id=${walletA.id}`);
    assert.equal(insiderA1.status, 200);
    assert.equal(insiderA1.json.data.wallet_filter, walletA.id, "the wallet Insider echoes the owner wallet filter");
    assert.equal(insiderA1.json.data.expense, foodAmount);
    assert.deepEqual(insiderA1.json.data.top_categories.map((row) => [row.name, row.amount]), [[foodCategoryName, foodAmount]], "the wallet Insider has only the primary-wallet category");
    assert.deepEqual(insiderA1.json.data.top_expenses.map((row) => [row.category_name, row.wallet_name, row.amount]), [[foodCategoryName, walletAName, foodAmount]], "the wallet Insider has only the primary-wallet expense");

    assert.deepEqual(await eligibleMonthRow(ownerA.id), [incomeAmount, aggregateExpense, 3], "SQL confirms the aggregate report totals");
    assert.deepEqual(await eligibleMonthRow(ownerA.id, walletA.id), [incomeAmount, foodAmount, 2], "SQL confirms the primary-wallet report totals");
    assert.deepEqual(await eligibleCategories(ownerA.id), [[foodCategoryName, String(foodAmount), "1"], [transportCategoryName, String(transportAmount), "1"]], "SQL confirms the aggregate category facts");
    assert.deepEqual(await eligibleCategories(ownerA.id, walletA.id), [[foodCategoryName, String(foodAmount), "1"]], "SQL confirms the primary-wallet category facts");

    const reportB = await apiB(`/reports/monthly?month=${month}&granularity=day`);
    assert.equal(reportB.status, 200);
    assertReportTotals(reportB.json.data, { income: ownerBIncome, expense: ownerBExpense, net: ownerBNet, transaction_count: 2 }, "owner B report");
    assert.equal(reportB.json.data.categories.length, 1);
    assertCategory(reportB.json.data.categories, { name: ownerBCategoryName, amount: ownerBExpense, count: 1 }, 0, "owner B report");

    const crossOwnerReportB = await apiB(`/reports/monthly?month=${month}&granularity=day&wallet_id=${walletA.id}`);
    assert.equal(crossOwnerReportB.status, 404, "owner B's monthly report with owner A's wallet is a real 404");
    const crossOwnerInsiderB = await apiB(`/reports/insider?month=${month}&wallet_id=${walletA.id}`);
    assert.equal(crossOwnerInsiderB.status, 200);
    assert.equal(crossOwnerInsiderB.json.data.expense, 0, "owner B's Insider with owner A's wallet returns no A spend");
    assert.deepEqual(crossOwnerInsiderB.json.data.top_categories, [], "owner B's Insider with owner A's wallet returns no A categories");
    assert.deepEqual(crossOwnerInsiderB.json.data.top_expenses, [], "owner B's Insider with owner A's wallet returns no A expenses");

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
    const sessionA = sessionOf(loginA, profileA.json.data);
    const sessionB = sessionOf(loginB, profileB.json.data);

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-reports-real-api-chrome-"));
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
    await call("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    const bootScript = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(sessionA)};
        (() => {
          const RealDate = Date;
          const FIXED_NOW = ${Date.parse(fixedNow)};
          class FrozenDate extends RealDate {
            constructor(...args) { if (args.length === 0) super(FIXED_NOW); else super(...args); }
            static now() { return FIXED_NOW; }
          }
          window.Date = FrozenDate;
        })();
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message)); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
    });
    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const pathValue = () => evaluate("window.__h.path()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const layout = () => evaluate("window.__h.overflow()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const ariaControlText = (label) => evaluate(`window.__h.ariaControlText(${JSON.stringify(label)})`);
    const ariaControlState = (label) => evaluate(`window.__h.ariaControlState(${JSON.stringify(label)})`);
    const hasDialog = (label) => evaluate(`window.__h.hasDialog(${JSON.stringify(label)})`);
    const dialogText = (label) => evaluate(`window.__h.dialogText(${JSON.stringify(label)})`);
    const clickDialogContaining = (label, needle) => evaluate(`window.__h.clickDialogContaining(${JSON.stringify(label)}, ${JSON.stringify(needle)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const polylines = () => evaluate("window.__h.polylines()");
    const chartLabels = () => evaluate("window.__h.chartLabels()");

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForDialog = (label, timeout = 20_000) => waitFor(() => hasDialog(label), `the dialog ${label}`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
      await waitFor(async () => !(await hasText("Đang tải báo cáo tháng...")), `${pathName} to finish loading`, 30_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      assert.equal(metrics.innerWidth, width, `${label}: the browser viewport is ${width} px wide`);
      assert.ok(metrics.scrollWidth <= width, `${label}: document scrollWidth ${metrics.scrollWidth} must fit ${width}px`);
      assert.ok(metrics.bodyScrollWidth <= width, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit ${width}px`);
    };

    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const readsOf = (requests, pathName) => requests.filter((request) => request.method === "GET" && pathnameOf(request.url) === pathName);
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
    const assertNoAValues = (body, label) => {
      for (const leaked of [
        walletAName, walletBName, foodCategoryName, transportCategoryName,
        formatVND(incomeAmount), formatVND(foodAmount), formatVND(transportAmount),
        formatVND(aggregateExpense), formatVND(aggregateNet), formatVND(preBoundaryAmount), formatVND(excludedFlagAmount),
        walletA.id, walletB.id, foodCategory.id, transportCategory.id,
      ]) {
        assert.equal(body.includes(leaked), false, `${label}: must not paint owner A's value "${leaked}"`);
      }
    };
    const expectedBarLabel = (income, expense) => {
      const maximum = Math.max(income, expense, 1);
      return `Thu và chi trong tháng: ${Math.round(income / maximum * 100)}, ${Math.round(expense / maximum * 100)}`;
    };

    // ------------------------------------------------------------------
    // Phase 1 — owner A opens the real `/reports` route at 375 px. The month
    // must be the account-local 2026-12 even though the browser clock/timezone
    // are still in UTC November.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate("/reports");
    await waitForBody("Tổng quan báo cáo");
    await waitForBody("Theo nhóm");
    await waitForBody("Hoạt động trong tháng");
    await waitForBody("Money Insider");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await assertNoOverflow("375 px owner A aggregate report", 375);

    let body = await text();
    assert.ok(body.includes("Tổng quan báo cáo"), "the report overview section is painted");
    assert.ok(body.includes("Xu hướng chi tiêu"), "the trend section is painted");
    assert.ok(body.includes(formatVND(incomeAmount)), "the UI paints the real API aggregate income");
    assert.ok(body.includes(formatVND(aggregateExpense)), "the UI paints the real API aggregate expense");
    assert.ok(body.includes(formatVND(aggregateNet)), "the UI paints the real API aggregate net");
    assert.ok(body.includes(foodCategoryName), "the UI paints the real food category");
    assert.ok(body.includes(transportCategoryName), "the UI paints the real transport category");
    assert.ok(body.includes(formatVND(foodAmount)), "the UI paints the real food category amount");
    assert.ok(body.includes(formatVND(transportAmount)), "the UI paints the real transport category amount");
    assert.ok(body.indexOf(foodCategoryName) < body.indexOf(transportCategoryName), "the category groups follow the API amount order");
    assert.equal((body.match(/Chi · 1 giao dịch/g) ?? []).length >= 2, true, "both category groups paint their API transaction counts");
    assert.ok(body.includes(`${reportA.json.data.totals.transaction_count} giao dịch được tính vào báo cáo`), "the activity section paints the API transaction count");
    assert.equal(body.includes(formatVND(preBoundaryAmount)), false, "the pre-December boundary expense is excluded from the painted totals");
    assert.equal(body.includes(formatVND(excludedFlagAmount)), false, "the included_in_reports=false expense is excluded from the painted totals");
    assert.ok(body.includes(`Trung bình ${formatVND(insiderA.json.data.average_daily_expense)}/ngày`), "Insider paints the API average daily expense");
    assert.ok(body.includes(`trong ${insiderA.json.data.days_considered} ngày`), "Insider paints the API days considered");
    assert.ok(body.includes(walletAName), "Insider paints the real primary-wallet name");
    assert.ok(body.includes(walletBName), "Insider paints the real secondary-wallet name");

    const labels = await chartLabels();
    assert.ok(labels.includes(expectedBarLabel(incomeAmount, aggregateExpense)), `the bar chart is derived from the API totals: ${JSON.stringify(labels)}`);
    assert.ok(labels.includes("Xu hướng thu chi"), "the trend chart is present");
    assert.deepEqual(await polylines(), expectedPolylines(reportA.json.data.series), "the trend polylines are derived from the real API daily series");
    assert.equal(await ariaControlText("Chọn ví giao dịch"), "Tổng cộng", "the shared wallet selector starts at the aggregate scope");

    const initialReads = networkRequests.slice(marker);
    const initialReports = readsOf(initialReads, "/api/v1/reports/monthly");
    const initialInsider = readsOf(initialReads, "/api/v1/reports/insider");
    assert.ok(initialReports.length >= 1, "the real page requested the monthly report through the Vite proxy");
    assert.ok(initialInsider.length >= 1, "the real page requested Money Insider through the Vite proxy");
    for (const request of [...initialReports, ...initialInsider]) {
      const url = new URL(request.url);
      assert.equal(url.searchParams.get("month"), month, `the current-month request uses the account-local ${month}, not UTC ${utcMonth}`);
      assert.equal(url.searchParams.get("wallet_id"), null, "the initial report/Insider requests carry no stale wallet filter");
    }
    assert.equal(initialReports.every((request) => new URL(request.url).searchParams.get("granularity") === "day"), true, "every initial monthly report asks for the daily series");
    assertBearerWindow(initialReads, tokenA, "owner A 375 px aggregate report");
    // ------------------------------------------------------------------
    // Phase 2 — select owner A's primary wallet through the visible shared
    // picker and prove the report/Insider scope and painted values change.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickAria("Chọn ví giao dịch");
    await waitForDialog("Chọn Ví");
    const pickerText = await dialogText("Chọn Ví");
    assert.ok(pickerText.includes(walletAName), "the real picker lists owner A's primary wallet");
    assert.ok(pickerText.includes(walletBName), "the real picker lists owner A's secondary wallet");
    assert.ok(pickerText.includes("Tổng cộng"), "the real picker keeps the aggregate choice");
    await clickDialogContaining("Chọn Ví", walletAName);
    await waitFor(async () => (await hasDialog("Chọn Ví")) === false, "the wallet picker to close", 20_000);
    await waitFor(async () => {
      const current = await text();
      return current.includes(formatVND(wallet1Net)) && !current.includes(transportCategoryName) && !current.includes(walletBName);
    }, "the wallet-scoped report and Insider to paint", 30_000);
    assert.equal(await ariaControlText("Chọn ví giao dịch"), walletAName, "the selector chip shows the selected wallet");

    body = await text();
    assert.ok(body.includes(formatVND(incomeAmount)), "the wallet report keeps the real primary-wallet income");
    assert.ok(body.includes(formatVND(foodAmount)), "the wallet report paints the real primary-wallet expense");
    assert.ok(body.includes(formatVND(wallet1Net)), "the wallet report paints the real primary-wallet net");
    assert.equal(body.includes(formatVND(aggregateExpense)), false, "the wallet report no longer paints the aggregate expense");
    assert.ok(body.includes(foodCategoryName), "the wallet report keeps the food category");
    assert.equal(body.includes(transportCategoryName), false, "the wallet report drops the secondary-wallet category");
    assert.equal((body.match(/Chi · 1 giao dịch/g) ?? []).length, 1, "the wallet report has exactly one category group");
    assert.equal(body.includes(walletBName), false, "Insider drops the secondary-wallet label under the wallet scope");
    assert.ok(body.includes(`Trung bình ${formatVND(insiderA1.json.data.average_daily_expense)}/ngày`), "Insider paints the wallet-scoped API average");
    assert.ok(body.includes(`${insiderA1.json.data.days_considered} ngày`), "Insider paints the wallet-scoped API days");

    const walletLabels = await chartLabels();
    assert.ok(walletLabels.includes(expectedBarLabel(incomeAmount, foodAmount)), `the wallet bar chart is derived from the wallet API totals: ${JSON.stringify(walletLabels)}`);
    assert.deepEqual(await polylines(), expectedPolylines(reportA1.json.data.series), "the wallet trend polylines are derived from the wallet API series");

    const walletReads = networkRequests.slice(marker);
    const walletReports = readsOf(walletReads, "/api/v1/reports/monthly");
    const walletInsider = readsOf(walletReads, "/api/v1/reports/insider");
    assert.ok(walletReports.length >= 1, "selecting a wallet requested the scoped monthly report");
    assert.ok(walletInsider.length >= 1, "selecting a wallet requested the scoped Money Insider");
    for (const request of [...walletReports, ...walletInsider]) {
      const url = new URL(request.url);
      assert.equal(url.searchParams.get("wallet_id"), walletA.id, "every wallet-scoped report/Insider request carries the selected owner A wallet");
      assert.equal(url.searchParams.get("month"), month, "the wallet-scoped request keeps the account-local month");
    }
    assertBearerWindow(walletReads, tokenA, "owner A wallet-scoped report");

    const walletApiReport = await apiA(`/reports/monthly?month=${month}&granularity=day&wallet_id=${walletA.id}`);
    assertReportTotals(walletApiReport.json.data, { income: incomeAmount, expense: foodAmount, net: wallet1Net, transaction_count: 2 }, "owner A wallet report rerun");
    assert.deepEqual(await eligibleMonthRow(ownerA.id, walletA.id), [incomeAmount, foodAmount, 2], "SQL still confirms the primary-wallet facts after the UI selection");

    // ------------------------------------------------------------------
    // Phase 3 — reload the `/reports` deep link. The authenticated aggregate
    // report must come back with no persisted wallet filter.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate("/reports");
    await waitForBody("Tổng quan báo cáo");
    await waitForBody("Theo nhóm");
    await waitForBody("Money Insider");
    assert.equal(await sessionOwner(), ownerA.id, "the reload keeps owner A's authenticated session");
    assert.equal(await ariaControlText("Chọn ví giao dịch"), "Tổng cộng", "a full reload returns the selector to the aggregate scope");
    body = await text();
    assert.ok(body.includes(formatVND(aggregateExpense)), "the reloaded report paints the aggregate expense");
    assert.ok(body.includes(formatVND(aggregateNet)), "the reloaded report paints the aggregate net");
    assert.ok(body.includes(foodCategoryName) && body.includes(transportCategoryName), "the reloaded report paints both category groups");
    assert.deepEqual(await polylines(), expectedPolylines(reportA.json.data.series), "the reloaded trend matches the aggregate API series");
    await assertNoOverflow("375 px reloaded owner A aggregate report", 375);
    const reloadReads = networkRequests.slice(marker);
    for (const request of [...readsOf(reloadReads, "/api/v1/reports/monthly"), ...readsOf(reloadReads, "/api/v1/reports/insider")]) {
      assert.equal(new URL(request.url).searchParams.get("wallet_id"), null, "the reloaded deep link sends no stale wallet filter");
      assert.equal(new URL(request.url).searchParams.get("month"), month, "the reloaded deep link keeps the account-local month");
    }
    assertBearerWindow(reloadReads, tokenA, "owner A reloaded report");

    // ------------------------------------------------------------------
    // Phase 4 — 1440 px content/action reachability and no overflow.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    marker = networkRequests.length;
    await navigate("/reports");
    await waitForBody("Tổng quan báo cáo");
    await waitForBody("Money Insider");
    body = await text();
    assert.ok(body.includes(formatVND(incomeAmount)), "the 1440 px report paints the real aggregate income");
    assert.ok(body.includes(formatVND(aggregateExpense)), "the 1440 px report paints the real aggregate expense");
    assert.ok(body.includes(foodCategoryName) && body.includes(transportCategoryName), "the 1440 px report paints both real category groups");
    await assertNoOverflow("1440 px owner A aggregate report", 1440);
    const selectorAction = await ariaControlState("Chọn ví giao dịch");
    assert.equal(selectorAction.exists, true, "the 1440 px report exposes the shared wallet selector");
    assert.equal(selectorAction.disabled, false, "the 1440 px wallet selector is enabled");
    assert.equal(selectorAction.horizontallyReachable, true, "the 1440 px wallet selector is horizontally reachable");
    await clickAria("Chọn ví giao dịch");
    await waitForDialog("Chọn Ví");
    assert.ok((await dialogText("Chọn Ví")).includes(walletBName), "the 1440 px picker lists owner A's wallets");
    await evaluate(`window.__h.clickText("Đóng")`);
    await waitFor(async () => (await hasDialog("Chọn Ví")) === false, "the 1440 px wallet picker to close", 20_000);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 1440 px report");

    // ------------------------------------------------------------------
    // Phase 5 — owner B is a FRESH browser document (boot script removed,
    // only B's stored session) with the API on the same disposable stack.
    // This is fresh-session isolation, not a same-instance handoff proof.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate("/reports");
    await waitForBody("Tổng quan báo cáo");
    await waitForBody("Theo nhóm");
    await waitForBody("Money Insider");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document now holds only owner B's real session");
    assert.equal(await ariaControlText("Chọn ví giao dịch"), "Tổng cộng", "owner B's report starts at B's aggregate scope");
    body = await text();
    assert.ok(body.includes(formatVND(ownerBIncome)), "owner B's report paints B's real API income");
    assert.ok(body.includes(formatVND(ownerBExpense)), "owner B's report paints B's real API expense");
    assert.ok(body.includes(formatVND(ownerBNet)), "owner B's report paints B's real API net");
    assert.ok(body.includes(ownerBCategoryName), "owner B's report paints B's real category");
    assert.ok(body.includes(ownerBWalletName), "owner B's Insider paints B's real wallet name");
    assertNoAValues(body, "375 px owner B report");
    await assertNoOverflow("375 px owner B report", 375);
    const labelsB = await chartLabels();
    assert.ok(labelsB.includes(expectedBarLabel(ownerBIncome, ownerBExpense)), "owner B's bar chart is derived from B's API totals");
    assert.deepEqual(await polylines(), expectedPolylines(reportB.json.data.series), "owner B's trend is derived from B's API series");

    const ownerBReads = networkRequests.slice(marker);
    const ownerBReports = readsOf(ownerBReads, "/api/v1/reports/monthly");
    const ownerBInsider = readsOf(ownerBReads, "/api/v1/reports/insider");
    assert.ok(ownerBReports.length >= 1, "owner B's fresh-session report issued real API reads");
    assert.ok(ownerBInsider.length >= 1, "owner B's fresh-session Insider issued real API reads");
    for (const request of [...ownerBReports, ...ownerBInsider]) {
      assert.equal(new URL(request.url).searchParams.get("wallet_id"), null, "owner B's first report has no owner A wallet filter");
      assert.equal(new URL(request.url).searchParams.get("month"), month, "owner B's report uses the account-local month");
    }
    assertBearerWindow(ownerBReads, tokenB, "owner B fresh-session report");
    assert.equal(ownerBReads.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");

    assert.equal(await transactionCountFor(ownerA.id), 5, "SQL confirms owner A's rows are unchanged after the B document");
    assert.equal(await transactionCountFor(ownerB.id), 2, "SQL confirms owner B kept only its own two rows");
    assert.deepEqual(await eligibleMonthRow(ownerB.id), [ownerBIncome, ownerBExpense, 2], "SQL confirms owner B's separate report totals");

    // ------------------------------------------------------------------
    // Phase 6 — final traffic, secret, console and SQL audit.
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
    assert.deepEqual(dialogs, [], "the real browser raised no unexpected JavaScript dialog");
    const consoleEntries = await evaluate("window.__h.consoleEntries()");
    for (const secret of [tokenA, tokenB, ownerPasswordA]) {
      assert.equal(consoleEntries.some((entry) => entry.includes(secret)), false, "browser console output contains no owner token or password");
      assert.equal(apiLogs.main.includes(secret), false, "the captured API process output contains no owner token or password");
    }
    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, tokenA]) {
      assert.equal(finalStoredSession.includes(secret), false, "the B browser session does not keep owner A's password or access token");
    }
    assert.deepEqual(await eligibleMonthRow(ownerA.id), [incomeAmount, aggregateExpense, 3], "SQL final readback: owner A's eligible report facts are unchanged");
    assert.equal(await transactionCountFor(ownerA.id), 5, "SQL final readback: owner A still has exactly five seeded transactions");
    assert.equal(await transactionCountFor(ownerB.id), 2, "SQL final readback: owner B still has exactly two seeded transactions");

    console.log("PASS: real-API Reports acceptance — with the browser clock/timezone pinned at the Asia/Ho_Chi_Minh month boundary (2026-11-30T17:30:00Z = 2026-12-01 00:30 local, still November UTC), the real `/reports` page requested 2026-12 with A's Bearer and no stale wallet filter; painted aggregate income 5,000,000 đ, expense 500,000 đ, net 4,500,000 đ, two API-ordered category groups and an API-derived daily trend; API and read-only SQL agreed, with the pre-boundary and included_in_reports=false rows excluded. The visible shared picker listed both owner-A wallets; selecting the primary wallet changed the report/Insider requests to `wallet_id`, repainted income 5,000,000 đ / expense 300,000 đ / net 4,700,000 đ, dropped the secondary category and displayed only the primary-wallet Insider rows. A full deep-link reload restored the authenticated aggregate report with no wallet filter; 1440 px had no overflow and the selector opened/closed reachably. A fresh owner-B document painted only B's real 1,000,000 đ / 100,000 đ values and B's category/wallet, never A's money, labels or IDs; B's cross-owner monthly report was a real 404, B's scoped Insider returned no A rows, every request used the active owner's Bearer, and no token/password appeared in URLs, console or captured API output. No product source changed.");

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
