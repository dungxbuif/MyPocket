// Disposable REAL-API Travel Mode acceptance.
//
// Implements the "Disposable real-API browser acceptance plan" of
// docs/work/tickets/WEB-TRAVEL-VISIBLE-PARITY-20261210-DETAIL_DESIGN.md.
//
// Proves the real `/account/travel` web panel (app/src/atomic/organisms/
// TravelModePanel.tsx) against the real Go API, a uniquely named disposable
// PostgreSQL database and a disposable loopback Redis, with Vite's real root
// router and headless Chromium. Trips, wallets and categories are NEVER
// seeded through SQL: every create/edit in this run happens through the real
// UI or a supported HTTP API. SQL stays read-only; no production data,
// credentials or token logs are involved.
//
// It does not stub browser HTTP. It:
// 1. Builds and runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process. Seeds A/B wallets and A categories
//    through supported HTTP APIs.
// 3. At 375 px, owner A opens `/account/travel`, creates a wallet-scoped
//    trip with an icon through the real editor (exactly one POST, real Go
//    201), then proves the server/API/read-only-SQL persistence.
// 4. Activates the trip through the real "Bật" row action (exactly one
//    POST /activate), moving it to ĐANG ÁP DỤNG with the honest active-count
//    status.
// 5. Edits context and dates through the real editor (exactly one PATCH; the
//    body carries only the changed fields), then clears context and dates
//    (exactly one PATCH sending "" — the Go wire semantics, never null) and
//    reads both states back after full reloads.
// 6. Changes the wallet scope to all wallets through the real selector with
//    exactly one PATCH carrying explicit `wallet_id: null`, and reads the
//    field back after reload through the editor.
// 7. Seeds three linked transactions plus one unlinked control row through
//    supported transaction APIs only, then opens the real trip detail: the
//    server ledger endpoint, server totals, account-local day groups and
//    retained list aggregates must match the API and read-only SQL.
// 8. Completes the trip from the UI (exactly one POST /complete; completion
//    deactivates and moves the row to ĐÃ HOÀN TẤT), then reopens it (exactly
//    one POST /reopen; reopening keeps it inactive in ĐÃ KẾT THÚC) with the
//    linked transactions, totals and ledger unchanged.
// 9. At 1440 px, checks the grouped list, editor and detail actions reachable
//    without horizontal overflow, and no edit issued any write.
// 10. Proves owner B (a FRESH browser document with only B's stored session,
//    not a same-instance handoff) paints no owner-A row, wallet or amount,
//    lists no A wallet in the editor, and B's real cross-owner list/ledger/
//    mutation API calls return 404 without altering A's rows.
//
// Manual transaction link (`/transactions/{id}/travel`) and the offline Travel
// outbox are intentionally OUTSIDE this test; the run asserts the browser
// never issued a request to that link endpoint.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/travel-real-api.test.mjs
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
const formatVND = (value) => `${value.toLocaleString("vi-VN")} đ`;
const TRAVEL_PATH_ROOT = "/api/v1/travel/events";

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>travel real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:travel-real-api'></script></body></html>`;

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
  fieldOptions(label) {
    const element = fieldElement(label);
    if (!element || element.tagName !== "SELECT") throw new Error("select not found: " + label);
    return Array.prototype.slice.call(element.options).map((option) => ({ value: option.value, label: (option.textContent || "").trim() }));
  },
  rowButton(tripID, label) {
    const row = document.querySelector('[data-trip-id="' + tripID + '"]');
    if (!row) throw new Error("trip row not found: " + tripID);
    const button = Array.prototype.slice.call(row.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("row button not found: " + tripID + " / " + label);
    button.click();
    return true;
  },
  groupText(name) {
    const group = document.querySelector('[data-group="' + name + '"]');
    return group ? group.innerText : "";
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
    name: "travel-real-api-harness",
    resolveId(id) {
      if (id === "virtual:travel-real-api") return "\0virtual:travel-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:travel-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/account/travel") {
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
  if (isMissingChrome()) missing.push(`Chromium/Chrome was not found at ${chromePath} (set CHROME_BIN)`);
  if (!existsSync(backendRoot)) missing.push(`the backend directory was not found at ${backendRoot}`);
  return missing;
}

function isMissingChrome() {
  return !existsSync(chromePath);
}

test("real-API travel acceptance: editor create with wallet scope and icon, activate, exact Go PATCH edit/clear semantics, wallet_id:null all-wallet change, grouped list, trip ledger with server totals, complete then reopen inactive, 375 px/1440 px, owner-B isolation", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API travel E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_travel_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `travel-a-${suffix}@example.test`;
  const ownerEmailB = `travel-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const tripName = `Hà Giang ${suffix}`;
  const createdContext = `Chạy motor ${suffix}`;
  const editedContext = `Trekking ${suffix}`;
  const createdStartsOn = "2026-12-18";
  const createdEndsOn = "2026-12-22";
  const editedStartsOn = "2026-12-20";
  const editedEndsOn = "2026-12-26";
  const iconKey = "mountain";
  const walletNameA = `Ví du lịch ${suffix}`;
  const walletNameB = `Ví B ${suffix}`;
  const expenseCategoryName = `Ăn uống du lịch ${suffix}`;
  const incomeCategoryName = `Hoàn tiền du lịch ${suffix}`;

  const linkedExpense1 = { amount: 125_000, occurred_at: "2026-12-19T10:00:00+07:00", note: "Vé cáp treo" };
  const linkedExpense2 = { amount: 50_000, occurred_at: "2026-12-20T09:15:00+07:00", note: "Cà phê Đồng Văn" };
  const linkedIncome = { amount: 200_000, occurred_at: "2026-12-19T15:30:00+07:00", note: "Hoàn tiền nhóm" };
  const controlExpense = { amount: 80_000, occurred_at: "2026-12-20T18:00:00+07:00", note: "Không thuộc chuyến" };
  const expectedExpenseTotal = linkedExpense1.amount + linkedExpense2.amount;
  const expectedIncomeTotal = linkedIncome.amount;
  const linkedCount = 3;
  const dayOne = "19/12/2026";
  const dayTwo = "20/12/2026";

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-travel-real-api-"));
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
        SEED_USER_NAME: "Travel Owner A",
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
    const ownerBSubject = `travel-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Travel Owner B")}`;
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

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const travelEventCount = (ownerID) => sqlRows(`SELECT count(*) FROM travel_events WHERE owner_id = ${sqlLiteral(ownerID)}`);
    // id, wallet_id, name, context, starts_on, ends_on, active, icon_key, completed marker
    const travelEventRows = (ownerID) => sqlRows(`SELECT id, coalesce(wallet_id, ''), name, coalesce(context, ''), coalesce(starts_on::text, ''), coalesce(ends_on::text, ''), active::text, coalesce(icon_key, ''), case when completed_at is null then '' else 'set' end FROM travel_events WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at, id`);
    const transactionRows = (ownerID) => sqlRows(`SELECT type, amount::text, coalesce(note, ''), coalesce(travel_event_id, ''), to_char(occurred_at AT TIME ZONE ${sqlLiteral(accountTimezone)}, 'YYYY-MM-DD') FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY occurred_at, id`);

    assert.deepEqual((await travelEventCount(ownerA.id)).map(Number), [0], "SQL confirms owner A starts with no trip");
    assert.deepEqual((await travelEventCount(ownerB.id)).map(Number), [0], "SQL confirms owner B starts with no trip");

    // ------------------------------------------------------------------
    // Supported-API seeds: A's wallet + expense/income categories, B's
    // wallet. The trip itself is NEVER seeded here; the UI creates it.
    // ------------------------------------------------------------------
    const walletAResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: walletNameA, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletAResponse.status, 201, `the synthetic owner-A wallet creation failed with HTTP ${walletAResponse.status}: ${walletAResponse.text}`);
    const walletA = walletAResponse.json.data;
    assert.match(walletA.id, UUID_RE, "the synthetic owner-A wallet has a UUID");

    const walletBResponse = await apiB("/wallets", {
      method: "POST",
      body: { name: walletNameB, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletBResponse.status, 201, `the synthetic owner-B wallet creation failed with HTTP ${walletBResponse.status}: ${walletBResponse.text}`);
    const walletB = walletBResponse.json.data;

    const expenseCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: expenseCategoryName, kind: "expense", wallet_ids: [walletA.id], icon_key: "coffee" },
    });
    assert.equal(expenseCategoryResponse.status, 201, `the synthetic expense category creation failed with HTTP ${expenseCategoryResponse.status}: ${expenseCategoryResponse.text}`);
    const expenseCategory = expenseCategoryResponse.json.data;

    const incomeCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: incomeCategoryName, kind: "income", wallet_ids: [walletA.id], icon_key: "gift" },
    });
    assert.equal(incomeCategoryResponse.status, 201, `the synthetic income category creation failed with HTTP ${incomeCategoryResponse.status}: ${incomeCategoryResponse.text}`);
    const incomeCategory = incomeCategoryResponse.json.data;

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-travel-real-api-chrome-"));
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
    const fieldOptions = (label) => evaluate(`window.__h.fieldOptions(${JSON.stringify(label)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const rowButton = (tripID, label) => evaluate(`window.__h.rowButton(${JSON.stringify(tripID)}, ${JSON.stringify(label)})`);
    const groupText = (group) => evaluate(`window.__h.groupText(${JSON.stringify(group)})`);

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === true, `the field ${label}`, timeout);
    const waitForNoField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === false, `the field ${label} to close`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      // A taller page can show a desktop vertical scrollbar, which reduces
      // clientWidth by its width without introducing horizontal overflow.
      const verticalScrollbarInset = width >= 1440 ? 20 : 0;
      assert.ok(metrics.clientWidth <= width && metrics.clientWidth >= width - verticalScrollbarInset, `${label}: the route lays out inside a ${width} px viewport (clientWidth ${metrics.clientWidth})`);
      assert.ok(metrics.scrollWidth <= metrics.clientWidth, `${label}: document scrollWidth ${metrics.scrollWidth} must fit clientWidth ${metrics.clientWidth}px`);
      assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit clientWidth ${metrics.clientWidth}px`);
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
    const waitForResponseStatus = (requestId, expected, label, timeout = 20_000) =>
      waitFor(() => networkResponses.some((response) => response.requestId === requestId && response.status === expected), `${label} to answer HTTP ${expected}`, timeout);

    // ------------------------------------------------------------------
    // Phase 1 — owner A opens the real empty /account/travel at 375 px.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody("Travel Mode");
    await waitForBody("Chưa có chuyến");
    await waitForBody("Chưa bật chuyến nào");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await assertNoOverflow("375 px empty travel panel", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A empty travel panel");
    const emptyListReads = networkRequests.slice(marker).filter((request) => request.method === "GET" && pathnameOf(request.url) === TRAVEL_PATH_ROOT);
    assert.ok(emptyListReads.length >= 1, "the panel issued a real travel list GET");

    const emptyListA = await apiA("/travel/events");
    assert.equal(emptyListA.status, 200);
    assert.deepEqual(emptyListA.json.data, [], "owner A's real travel list starts empty");
    assert.deepEqual(
      (await travelEventCount(ownerA.id)).map(Number),
      [0],
      "SQL confirms owner A still has no trip before the UI create",
    );

    // ------------------------------------------------------------------
    // Phase 2 — create a wallet-scoped trip with an icon through the real
    // editor: exactly one POST, real Go 201.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm");
    await waitForField("Tên chuyến");
    const iconOptions = await fieldOptions("Biểu tượng");
    assert.deepEqual(iconOptions.map((option) => option.value), ["", "airplane", "car", "beach", "mountain", "camping", "hotel", "food", "ferry"], "the editor offers the eight native icons plus the default");
    const walletOptionsCreate = await fieldOptions("Phạm vi ví");
    assert.deepEqual(walletOptionsCreate.map((option) => option.value), ["", walletA.id], "the editor offers Tất cả ví plus only owner A's wallets");
    assert.equal(walletOptionsCreate.some((option) => option.label.includes(walletNameB)), false, "owner B's wallet is absent from owner A's editor");

    await setField("Tên chuyến", tripName);
    await setField("Bối cảnh (tùy chọn)", createdContext);
    await setField("Biểu tượng", iconKey);
    await setField("Phạm vi ví", walletA.id);
    await setField("Bắt đầu", createdStartsOn);
    await setField("Kết thúc", createdEndsOn);
    await clickText("Lưu chuyến");
    await waitForNoField("Tên chuyến");
    await waitForBody(tripName);

    const createRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === TRAVEL_PATH_ROOT);
    assert.equal(createRequests.length, 1, "the trip create used exactly one browser POST");
    assert.equal(createRequests[0].headers.authorization, `Bearer ${tokenA}`, "the trip create uses owner A's Bearer");
    const createBody = JSON.parse(createRequests[0].postData || "{}");
    assert.match(createBody.id, UUID_RE, "the create carries a canonical client UUID as its replay identity");
    assert.deepEqual(
      createBody,
      {
        id: createBody.id,
        name: tripName,
        context: createdContext,
        starts_on: createdStartsOn,
        ends_on: createdEndsOn,
        wallet_id: walletA.id,
        icon_key: iconKey,
      },
      "the create body carries the exact editor draft with the wallet scope and icon",
    );
    assert.equal("active" in createBody, false, "the create body does not send an active flag");
    await waitForResponseStatus(createRequests[0].requestId, 201, "the real Go create", 20_000);

    // A second immediate save-worthy click never duplicated the write.
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === TRAVEL_PATH_ROOT).length, 1, "no duplicate create was issued after the sheet saved");
    await waitForBody("Chưa có giao dịch");

    const listAfterCreate = await apiA("/travel/events");
    assert.equal(listAfterCreate.status, 200);
    assert.equal(listAfterCreate.json.data.length, 1, "the real API returns exactly one trip");
    const createdTrip = listAfterCreate.json.data[0];
    assert.match(createdTrip.id, UUID_RE);
    assert.equal(createdTrip.owner_id, ownerA.id);
    assert.equal(createdTrip.name, tripName);
    assert.equal(createdTrip.context, createdContext);
    assert.equal(createdTrip.wallet_id, walletA.id, "the API stores the wallet-scoped create");
    assert.equal(createdTrip.starts_on, createdStartsOn);
    assert.equal(createdTrip.ends_on, createdEndsOn);
    assert.equal(createdTrip.icon_key, iconKey);
    assert.equal(createdTrip.active, false, "a fresh create is inactive until explicitly activated");
    assert.equal(createdTrip.completed_at ?? null, null);
    assert.equal(createdTrip.spent_total, 0);
    assert.equal(createdTrip.transaction_count ?? 0, 0);
    const tripID = createdTrip.id;

    assert.deepEqual(
      await travelEventRows(ownerA.id),
      [[tripID, walletA.id, tripName, createdContext, createdStartsOn, createdEndsOn, "false", iconKey, ""]],
      "SQL confirms the wallet-scoped, icon-bearing create row",
    );

    // Reload the deep link and read every editor field back.
    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody(tripName);
    await waitForBody(`${createdStartsOn} → ${createdEndsOn}`);
    const endedAfterCreate = await groupText("ended");
    assert.ok(endedAfterCreate.includes(tripName), "the fresh inactive trip lives in ĐÃ KẾT THÚC");
    assert.ok(endedAfterCreate.includes("Đã tắt"), "the fresh trip shows the inactive badge");
    assert.equal((await groupText("active")).includes(tripName), false, "the fresh trip is not in ĐANG ÁP DỤNG");
    await assertNoOverflow("375 px reload after create", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reload after create");
    await rowButton(tripID, "Sửa");
    await waitForField("Tên chuyến");
    assert.equal(await getField("Tên chuyến"), tripName, "the reloaded editor keeps the trip name");
    assert.equal(await getField("Bối cảnh (tùy chọn)"), createdContext, "the reloaded editor keeps the created context");
    assert.equal(await getField("Biểu tượng"), iconKey, "the reloaded editor selects the stored icon");
    assert.equal(await getField("Phạm vi ví"), walletA.id, "the reloaded editor selects the wallet scope");
    assert.equal(await getField("Bắt đầu"), createdStartsOn, "the reloaded editor keeps the start date");
    assert.equal(await getField("Kết thúc"), createdEndsOn, "the reloaded editor keeps the end date");
    await clickText("Hủy");
    await waitForNoField("Tên chuyến");
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "POST" || request.method === "PATCH" || request.method === "DELETE").length, 0, "the editor readback issued no write");

    // ------------------------------------------------------------------
    // Phase 3 — activate through the real "Bật" row action: exactly one
    // POST /activate, group move, honest status copy.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await rowButton(tripID, "Bật");
    await waitForBody("Đang bật 1 chuyến");
    await waitFor(async () => (await groupText("active")).includes(tripName), "the activated trip to enter ĐANG ÁP DỤNG", 20_000);
    const activateRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}/activate`);
    assert.equal(activateRequests.length, 1, "the activation used exactly one browser POST /activate");
    assert.equal(activateRequests[0].headers.authorization, `Bearer ${tokenA}`, "the activation uses owner A's Bearer");
    await waitForResponseStatus(activateRequests[0].requestId, 200, "the real Go activate", 20_000);
    const activeBody = await text();
    assert.ok(activeBody.includes("Giao dịch mới chỉ tự gắn khi đúng một chuyến phù hợp với ví"), "the status copy states the auto-link rule");
    const activeGroup = await groupText("active");
    assert.ok(activeGroup.includes(walletNameA), "the active trip paints its wallet scope");
    assert.ok(activeGroup.includes("Đang bật"), "the active trip shows the active badge");

    const listAfterActivate = await apiA("/travel/events");
    assert.equal(listAfterActivate.json.data[0].active, true, "the API reflects the activated trip");
    assert.deepEqual(
      (await travelEventRows(ownerA.id)).map((row) => [row[6], row[8]]),
      [["true", ""]],
      "SQL confirms the activation row (active=true, not completed)",
    );

    // ------------------------------------------------------------------
    // Phase 4 — edit context and dates with exact Go PATCH semantics:
    // unchanged fields stay out of the body.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await rowButton(tripID, "Sửa");
    await waitForField("Tên chuyến");
    await setField("Bối cảnh (tùy chọn)", editedContext);
    await setField("Bắt đầu", editedStartsOn);
    await setField("Kết thúc", editedEndsOn);
    await clickText("Lưu chuyến");
    await waitForNoField("Tên chuyến");
    await waitForBody(editedContext);

    const editRequests = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}`);
    assert.equal(editRequests.length, 1, "the context/date edit used exactly one browser PATCH");
    assert.equal(editRequests[0].headers.authorization, `Bearer ${tokenA}`, "the context/date edit uses owner A's Bearer");
    assert.equal(pathnameOf(editRequests[0].url), `${TRAVEL_PATH_ROOT}/${tripID}`, "the PATCH targets the created trip");
    assert.deepEqual(
      JSON.parse(editRequests[0].postData || "{}"),
      { context: editedContext, starts_on: editedStartsOn, ends_on: editedEndsOn },
      "the PATCH body carries only the changed context/dates; unchanged name/wallet/icon stay omitted",
    );
    await waitForResponseStatus(editRequests[0].requestId, 200, "the real Go PATCH edit", 20_000);

    const listAfterEdit = await apiA("/travel/events");
    const editedTrip = listAfterEdit.json.data[0];
    assert.equal(editedTrip.name, tripName, "the omitted name was preserved");
    assert.equal(editedTrip.context, editedContext);
    assert.equal(editedTrip.wallet_id, walletA.id, "the omitted wallet scope was preserved");
    assert.equal(editedTrip.icon_key, iconKey, "the omitted icon was preserved");
    assert.equal(editedTrip.starts_on, editedStartsOn);
    assert.equal(editedTrip.ends_on, editedEndsOn);
    assert.deepEqual(
      await travelEventRows(ownerA.id),
      [[tripID, walletA.id, tripName, editedContext, editedStartsOn, editedEndsOn, "true", iconKey, ""]],
      "SQL confirms the exact PATCH edit row",
    );

    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody(tripName);
    await waitForBody(`${editedStartsOn} → ${editedEndsOn}`);
    assert.ok((await groupText("active")).includes(editedContext), "the reloaded row paints the edited context and date range");
    await assertNoOverflow("375 px reload after edit", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reload after edit");

    // ------------------------------------------------------------------
    // Phase 5 — clear context and dates with "" (the exact Go wire
    // semantics; never null), then read them back after a reload.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await rowButton(tripID, "Sửa");
    await waitForField("Tên chuyến");
    await setField("Bối cảnh (tùy chọn)", "");
    await setField("Bắt đầu", "");
    await setField("Kết thúc", "");
    await clickText("Lưu chuyến");
    await waitForNoField("Tên chuyến");
    await waitForBody("Không giới hạn ngày");

    const clearRequests = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}`);
    assert.equal(clearRequests.length, 1, "the clear used exactly one browser PATCH");
    assert.equal(pathnameOf(clearRequests[0].url), `${TRAVEL_PATH_ROOT}/${tripID}`);
    assert.deepEqual(
      JSON.parse(clearRequests[0].postData || "{}"),
      { context: "", starts_on: "", ends_on: "" },
      "clearing context and dates sends the empty string, matching the Go handler (null would preserve the old value)",
    );
    await waitForResponseStatus(clearRequests[0].requestId, 200, "the real Go PATCH clear", 20_000);

    const listAfterClear = await apiA("/travel/events");
    const clearedTrip = listAfterClear.json.data[0];
    assert.equal(clearedTrip.context ?? null, null, "the API readback shows the cleared context");
    assert.equal(clearedTrip.starts_on ?? null, null, "the API readback shows the cleared start date");
    assert.equal(clearedTrip.ends_on ?? null, null, "the API readback shows the cleared end date");
    assert.equal(clearedTrip.name, tripName);
    assert.equal(clearedTrip.wallet_id, walletA.id);
    assert.deepEqual(
      await travelEventRows(ownerA.id),
      [[tripID, walletA.id, tripName, "", "", "", "true", iconKey, ""]],
      "SQL confirms the cleared context/dates",
    );

    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody(tripName);
    await waitForBody("Không giới hạn ngày");
    const reloadedAfterClear = await text();
    assert.equal(reloadedAfterClear.includes(createdContext), false, "the created context no longer paints after the clear");
    assert.equal(reloadedAfterClear.includes(editedContext), false, "the edited context no longer paints after the clear");
    assert.equal(reloadedAfterClear.includes(`${editedStartsOn} → ${editedEndsOn}`), false, "the edited date range no longer paints after the clear");
    await assertNoOverflow("375 px reload after clear", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reload after clear");

    // ------------------------------------------------------------------
    // Phase 6 — change the wallet scope to all wallets: explicit
    // wallet_id:null on the wire, then read every field back after a
    // reload.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await rowButton(tripID, "Sửa");
    await waitForField("Tên chuyến");
    assert.equal(await getField("Phạm vi ví"), walletA.id, "the editor still starts from the scoped wallet");
    await setField("Phạm vi ví", "");
    await clickText("Lưu chuyến");
    await waitForNoField("Tên chuyến");
    await waitForBody("Tất cả ví");

    const scopeRequests = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}`);
    assert.equal(scopeRequests.length, 1, "the wallet-scope change used exactly one browser PATCH");
    assert.equal(pathnameOf(scopeRequests[0].url), `${TRAVEL_PATH_ROOT}/${tripID}`);
    assert.deepEqual(
      JSON.parse(scopeRequests[0].postData || "{}"),
      { wallet_id: null },
      "changing a scoped trip to all wallets sends explicit wallet_id:null; an omitted field would preserve the scope",
    );
    await waitForResponseStatus(scopeRequests[0].requestId, 200, "the real Go PATCH wallet null", 20_000);

    const listAfterScope = await apiA("/travel/events");
    assert.equal(listAfterScope.json.data[0].wallet_id ?? null, null, "the API readback shows the all-wallet scope");
    assert.equal(
      networkRequests.filter((request) => request.method === "PATCH" && pathnameOf(request.url).startsWith(TRAVEL_PATH_ROOT)).length,
      3,
      "the three editor edits used exactly three total PATCHes so far",
    );

    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody(tripName);
    await waitForBody("Tất cả ví");
    assert.ok((await groupText("active")).includes("Tất cả ví"), "the reloaded row paints Tất cả ví");
    assert.equal((await groupText("active")).includes(walletNameA), false, "the scoped wallet name no longer paints");
    await assertNoOverflow("375 px reload after scope change", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reload after scope change");

    // Full editor field readback after the reload.
    marker = networkRequests.length;
    await rowButton(tripID, "Sửa");
    await waitForField("Tên chuyến");
    assert.equal(await getField("Tên chuyến"), tripName, "the reloaded editor reads back the trip name");
    assert.equal(await getField("Bối cảnh (tùy chọn)"), "", "the reloaded editor reads back the cleared context");
    assert.equal(await getField("Biểu tượng"), iconKey, "the reloaded editor reads back the unchanged icon");
    assert.equal(await getField("Phạm vi ví"), "", "the reloaded editor reads back the all-wallet scope");
    assert.equal(await getField("Bắt đầu"), "", "the reloaded editor reads back the cleared start date");
    assert.equal(await getField("Kết thúc"), "", "the reloaded editor reads back the cleared end date");
    await clickText("Hủy");
    await waitForNoField("Tên chuyến");
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "PATCH").length, 0, "the readback issued no PATCH");
    assert.deepEqual(
      await travelEventRows(ownerA.id),
      [[tripID, "", tripName, "", "", "", "true", iconKey, ""]],
      "SQL confirms the all-wallet row after the wallet_id:null edit",
    );

    // ------------------------------------------------------------------
    // Phase 7 — seed supported-API transactions: three linked to the
    // trip plus one unlinked control row.
    // ------------------------------------------------------------------
    const createTransaction = async (body, label) => {
      const response = await apiA("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `${label} creation failed with HTTP ${response.status}: ${response.text}`);
      return response.json.data;
    };
    await createTransaction({
      wallet_id: walletA.id,
      category_id: expenseCategory.id,
      type: "expense",
      amount: linkedExpense1.amount,
      occurred_at: linkedExpense1.occurred_at,
      note: linkedExpense1.note,
      included_in_reports: true,
      travel_event_id: tripID,
    }, "the first linked expense");
    await createTransaction({
      wallet_id: walletA.id,
      category_id: expenseCategory.id,
      type: "expense",
      amount: linkedExpense2.amount,
      occurred_at: linkedExpense2.occurred_at,
      note: linkedExpense2.note,
      included_in_reports: true,
      travel_event_id: tripID,
    }, "the second linked expense");
    await createTransaction({
      wallet_id: walletA.id,
      category_id: incomeCategory.id,
      type: "income",
      amount: linkedIncome.amount,
      occurred_at: linkedIncome.occurred_at,
      note: linkedIncome.note,
      included_in_reports: true,
      travel_event_id: tripID,
    }, "the linked income");
    await createTransaction({
      wallet_id: walletA.id,
      category_id: expenseCategory.id,
      type: "expense",
      amount: controlExpense.amount,
      occurred_at: controlExpense.occurred_at,
      note: controlExpense.note,
      included_in_reports: true,
      auto_link_travel: false,
    }, "the unlinked control expense");

    assert.deepEqual(
      await transactionRows(ownerA.id),
      [
        ["expense", String(linkedExpense1.amount), linkedExpense1.note, tripID, "2026-12-19"],
        ["income", String(linkedIncome.amount), linkedIncome.note, tripID, "2026-12-19"],
        ["expense", String(linkedExpense2.amount), linkedExpense2.note, tripID, "2026-12-20"],
        ["expense", String(controlExpense.amount), controlExpense.note, "", "2026-12-20"],
      ],
      "SQL confirms the three linked rows and the one unlinked control row",
    );
    assert.deepEqual(
      (await travelEventCount(ownerA.id)).map(Number),
      [1],
      "the seeded transactions added no second trip",
    );

    // ------------------------------------------------------------------
    // Phase 8 — the real list aggregates and trip detail ledger use the
    // server totals, account-local day groups and only linked rows.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody(tripName);
    await waitForBody(`Đã chi ${formatVND(expectedExpenseTotal)}`);
    const activeGroupSeed = await groupText("active");
    assert.ok(activeGroupSeed.includes(`Đã chi ${formatVND(expectedExpenseTotal)} · ${linkedCount} giao dịch`), "the list paints the server aggregates for the linked rows");
    assert.equal(activeGroupSeed.includes(controlExpense.note), false, "the unlinked control row never paints in the trip aggregates");
    await assertNoOverflow("375 px seeded travel list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A seeded travel list");

    const listAggregates = await apiA("/travel/events");
    assert.equal(listAggregates.json.data[0].spent_total, expectedExpenseTotal, "the API list aggregate spent total is the server expense sum");
    assert.equal(listAggregates.json.data[0].transaction_count, linkedCount, "the API list aggregate counts only linked ordinary rows");

    marker = networkRequests.length;
    await rowButton(tripID, "Chi tiết");
    await waitForBody(linkedExpense2.note);
    const detailText = await text();
    assert.ok(detailText.includes("Đã chi"), "the detail paints the server expense total label");
    assert.ok(detailText.includes(formatVND(expectedExpenseTotal)), "the detail paints the API-derived expense total");
    assert.ok(detailText.includes("Đã thu"), "the detail paints the server income total label");
    assert.ok(detailText.includes(formatVND(expectedIncomeTotal)), "the detail paints the API-derived income total");
    assert.ok(detailText.includes(`${linkedCount} giao dịch`), "the detail paints the server row count");
    assert.ok(detailText.includes(dayOne) && detailText.includes(dayTwo), "rows group under account-local day headers");
    assert.ok(detailText.includes(expenseCategoryName) && detailText.includes(incomeCategoryName), "ledger rows resolve their categories");
    assert.ok(detailText.includes(linkedExpense1.note) && detailText.includes(linkedIncome.note), "ledger rows paint their notes");
    assert.equal(detailText.includes(controlExpense.note), false, "the unlinked control row never enters the trip ledger");
    assert.ok(detailText.includes("Đang bật"), "the detail shows the trip state");
    await assertNoOverflow("375 px trip detail", 375);

    const ledgerReads = networkRequests.slice(marker).filter((request) => request.method === "GET" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}/transactions`);
    assert.ok(ledgerReads.length === 1, "the detail issued exactly one trip ledger GET");
    assert.equal(ledgerReads[0].headers.authorization, `Bearer ${tokenA}`, "the ledger GET uses owner A's Bearer");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A trip detail");

    const apiLedger = await apiA(`/travel/events/${tripID}/transactions`);
    assert.equal(apiLedger.status, 200);
    const apiLedgerData = apiLedger.json.data;
    assert.equal(apiLedgerData.event.id, tripID, "the ledger's event is the created trip");
    assert.equal(apiLedgerData.event.owner_id, ownerA.id);
    assert.equal(apiLedgerData.income_total, expectedIncomeTotal, "the server income total matches the seeded rows");
    assert.equal(apiLedgerData.expense_total, expectedExpenseTotal, "the server expense total matches the seeded rows");
    assert.equal(apiLedgerData.transactions.length, linkedCount, "the server ledger carries exactly the three linked rows");
    for (const row of apiLedgerData.transactions) {
      assert.equal(row.owner_id, ownerA.id, "every ledger row is owned by A");
      assert.equal(row.travel_event_id, tripID, "every ledger row is linked to the trip");
    }
    assert.deepEqual(
      apiLedgerData.transactions.map((row) => [row.type, row.amount]).sort(),
      [["expense", linkedExpense1.amount], ["expense", linkedExpense2.amount], ["income", linkedIncome.amount]].sort(),
      "the ledger rows match the seeded types and amounts",
    );
    assert.equal(
      networkRequests.slice(marker).filter((request) => request.method === "POST" || request.method === "PATCH" || request.method === "DELETE").length,
      0,
      "opening the detail issued no write",
    );

    // ------------------------------------------------------------------
    // Phase 9 — complete from the UI: exactly one POST /complete, the
    // trip deactivates and moves to ĐÃ HOÀN TẤT, links and totals stay.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Đánh dấu hoàn tất");
    await waitForBody("Đã hoàn tất");
    const completeRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}/complete`);
    assert.equal(completeRequests.length, 1, "the completion used exactly one browser POST /complete");
    assert.equal(completeRequests[0].headers.authorization, `Bearer ${tokenA}`, "the completion uses owner A's Bearer");
    await waitForResponseStatus(completeRequests[0].requestId, 200, "the real Go complete", 20_000);

    await clickText("Quay lại");
    await waitForBody("ĐÃ HOÀN TẤT");
    await waitFor(async () => (await groupText("completed")).includes(tripName), "the completed trip to enter ĐÃ HOÀN TẤT", 20_000);
    const completedGroup = await groupText("completed");
    assert.ok(completedGroup.includes("Đã hoàn tất"), "the completed trip shows the completion badge");
    assert.ok(completedGroup.includes(`Đã chi ${formatVND(expectedExpenseTotal)} · ${linkedCount} giao dịch`), "completion retains the list aggregates");
    assert.equal((await groupText("active")).includes(tripName), false, "the completed trip left ĐANG ÁP DỤNG");
    assert.equal((await text()).includes("Đang bật 1 chuyến"), false, "the status no longer counts the trip as active");

    const listAfterComplete = await apiA("/travel/events");
    const completedTrip = listAfterComplete.json.data[0];
    assert.ok(completedTrip.completed_at, "the API records the completion timestamp");
    assert.equal(completedTrip.active, false, "completion deactivates the trip");
    assert.equal(completedTrip.spent_total, expectedExpenseTotal, "the API retains the spent aggregate after completion");
    assert.equal(completedTrip.transaction_count, linkedCount, "the API retains the row count after completion");
    assert.deepEqual(
      (await travelEventRows(ownerA.id)).map((row) => [row[6], row[8]]),
      [["false", "set"]],
      "SQL confirms active=false with a completed timestamp",
    );
    assert.deepEqual(
      (await transactionRows(ownerA.id)).filter((row) => row[3] === tripID).length,
      linkedCount,
      "SQL confirms completion kept every linked row",
    );

    // ------------------------------------------------------------------
    // Phase 10 — reopen from the UI: exactly one POST /reopen, the trip
    // returns to ĐÃ KẾT THÚC still inactive and keeps every link.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await rowButton(tripID, "Chi tiết");
    await waitForBody(linkedExpense2.note);
    await waitForBody("Mở lại");
    await clickText("Mở lại");
    await waitForBody("Đã tắt");
    const reopenRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === `${TRAVEL_PATH_ROOT}/${tripID}/reopen`);
    assert.equal(reopenRequests.length, 1, "the reopen used exactly one browser POST /reopen");
    assert.equal(reopenRequests[0].headers.authorization, `Bearer ${tokenA}`, "the reopen uses owner A's Bearer");
    await waitForResponseStatus(reopenRequests[0].requestId, 200, "the real Go reopen", 20_000);

    await clickText("Quay lại");
    await waitForBody("ĐÃ KẾT THÚC");
    await waitFor(async () => (await groupText("ended")).includes(tripName), "the reopened trip to enter ĐÃ KẾT THÚC", 20_000);
    const endedGroup = await groupText("ended");
    assert.ok(endedGroup.includes("Đã tắt"), "reopening leaves the trip inactive");
    assert.equal(endedGroup.includes("Đang bật"), false, "the reopened trip is not shown active");
    assert.equal(await groupText("completed"), "", "the reopened trip left ĐÃ HOÀN TẤT");
    assert.ok((await text()).includes("Chưa bật chuyến nào"), "the status copy counts no active trip after reopening");

    const listAfterReopen = await apiA("/travel/events");
    const reopenedTrip = listAfterReopen.json.data[0];
    assert.equal(reopenedTrip.completed_at ?? null, null, "reopen clears the completion timestamp");
    assert.equal(reopenedTrip.active, false, "reopen keeps the trip inactive until explicitly activated");
    assert.equal(reopenedTrip.spent_total, expectedExpenseTotal, "the spent aggregate survives the reopen");
    assert.equal(reopenedTrip.transaction_count, linkedCount, "the row count survives the reopen");
    assert.deepEqual(await travelEventRows(ownerA.id), [[tripID, "", tripName, "", "", "", "false", iconKey, ""]], "SQL confirms the reopened inactive row with cleared optional fields");

    const apiLedgerAfterReopen = await apiA(`/travel/events/${tripID}/transactions`);
    assert.equal(apiLedgerAfterReopen.status, 200);
    assert.equal(apiLedgerAfterReopen.json.data.transactions.length, linkedCount, "the ledger still carries every linked row after reopen");
    assert.equal(apiLedgerAfterReopen.json.data.income_total, expectedIncomeTotal);
    assert.equal(apiLedgerAfterReopen.json.data.expense_total, expectedExpenseTotal);
    await assertNoOverflow("375 px list after reopen", 375);

    // ------------------------------------------------------------------
    // Phase 11 — 1440 px: grouped list, editor and detail actions
    // reachable without horizontal overflow and without writes.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody("ĐÃ KẾT THÚC");
    await waitForBody(`Đã chi ${formatVND(expectedExpenseTotal)}`);
    assert.equal(await evaluate("window.innerWidth"), 1440, "the browser renders the route at 1440 px");
    await assertNoOverflow("1440 px travel list", 1440);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 1440 px travel list");
    for (const label of ["Sửa", "Chi tiết"]) {
      const action = await buttonState(label);
      assert.equal(action.exists, true, `the 1440 px list exposes "${label}"`);
      assert.equal(action.disabled, false, `the 1440 px "${label}" is enabled`);
      assert.equal(action.horizontallyReachable, true, `the 1440 px "${label}" is horizontally reachable`);
    }

    marker = networkRequests.length;
    await rowButton(tripID, "Sửa");
    await waitForField("Tên chuyến");
    await assertNoOverflow("1440 px editor", 1440);
    await clickText("Hủy");
    await waitForNoField("Tên chuyến");

    marker = networkRequests.length;
    await rowButton(tripID, "Chi tiết");
    await waitForBody(linkedExpense2.note);
    const detail1440 = await buttonState("Đánh dấu hoàn tất");
    assert.equal(detail1440.exists, true, "the 1440 px detail exposes the complete action");
    assert.equal(detail1440.disabled, false);
    assert.equal(detail1440.horizontallyReachable, true, "the 1440 px complete action is horizontally reachable");
    await assertNoOverflow("1440 px trip detail", 1440);
    const reply1440 = await buttonState("Quay lại");
    assert.equal(reply1440.exists && reply1440.horizontallyReachable, true);
    await clickText("Quay lại");
    await waitForBody("ĐÃ KẾT THÚC");
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "POST" || request.method === "PATCH" || request.method === "DELETE").length, 0, "the 1440 px reachability checks issued no write");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 1440 px reachability checks");

    // ------------------------------------------------------------------
    // Phase 12 — owner B is a FRESH browser document (boot script
    // removed, only B's stored session). It paints no A data, lists no
    // A wallet, and B's real cross-owner API calls answer 404.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate("/account/travel");
    await waitForBody("Chưa có chuyến");
    await waitForBody("Chưa bật chuyến nào");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document now holds only owner B's real session");
    const ownerBBody = await text();
    for (const leaked of [tripName, createdContext, editedContext, walletNameA, linkedExpense1.note, formatVND(expectedExpenseTotal)]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's fresh travel panel must not paint owner A's value "${leaked}"`);
    }
    await assertNoOverflow("375 px owner B travel panel", 375);
    const ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh session issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B fresh-session travel panel");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");

    // B's editor lists only B's wallet.
    marker = networkRequests.length;
    await clickText("Thêm");
    await waitForField("Tên chuyến");
    const walletOptionsB = await fieldOptions("Phạm vi ví");
    assert.deepEqual(walletOptionsB.map((option) => option.value), ["", walletB.id], "owner B's editor offers Tất cả ví plus only B's wallet");
    assert.equal(walletOptionsB.some((option) => option.value === walletA.id || option.label.includes(walletNameA)), false, "owner B's editor never lists owner A's wallet");
    await clickText("Hủy");
    await waitForNoField("Tên chuyến");
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === TRAVEL_PATH_ROOT).length, 0, "owner B's editor probe issued no create");

    // B's real cross-owner calls fail closed without touching A's rows.
    const bList = await apiB("/travel/events");
    assert.equal(bList.status, 200);
    assert.deepEqual(bList.json.data, [], "owner B's real travel list is empty");
    const bLedger = await apiB(`/travel/events/${tripID}/transactions`);
    assert.equal(bLedger.status, 404, "owner B cannot read owner A's trip ledger");
    const bPatch = await apiB(`/travel/events/${tripID}`, { method: "PATCH", body: { context: `owner-b-${suffix}` } });
    assert.equal(bPatch.status, 404, "owner B cannot PATCH owner A's trip");
    const bComplete = await apiB(`/travel/events/${tripID}/complete`, { method: "POST" });
    assert.equal(bComplete.status, 404, "owner B cannot complete owner A's trip");
    const bActivate = await apiB(`/travel/events/${tripID}/activate`, { method: "POST" });
    assert.equal(bActivate.status, 404, "owner B cannot activate owner A's trip");

    const aAfterB = await apiA("/travel/events");
    assert.equal(aAfterB.json.data.length, 1, "owner B's rejected calls did not delete owner A's trip");
    const aAfterBTrip = aAfterB.json.data[0];
    assert.equal(aAfterBTrip.name, tripName, "owner B's rejected calls did not rename owner A's trip");
    assert.equal(aAfterBTrip.context ?? null, null, "owner B's rejected calls did not touch owner A's context");
    assert.equal(aAfterBTrip.active, false, "owner B's rejected calls did not change owner A's active state");
    assert.equal(aAfterBTrip.completed_at ?? null, null, "owner B's rejected calls did not change owner A's completion");
    assert.deepEqual(await travelEventRows(ownerA.id), [[tripID, "", tripName, "", "", "", "false", iconKey, ""]], "SQL confirms owner A's row is intact after owner B's 404s");
    assert.deepEqual((await travelEventCount(ownerB.id)).map(Number), [0], "SQL confirms owner B gained no trip");
    assert.deepEqual(
      (await transactionRows(ownerA.id)).filter((row) => row[3] === tripID).length,
      linkedCount,
      "SQL confirms every A link survived owner B's probes",
    );

    // ------------------------------------------------------------------
    // Phase 13 — final traffic, secret, console and read-only SQL audit.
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

    // Exactly one browser write per UI action across the entire run.
    const browserTravelWrites = networkRequests.filter((request) => ["POST", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith(TRAVEL_PATH_ROOT));
    const browserCreateWrites = browserTravelWrites.filter((request) => request.method === "POST" && pathnameOf(request.url) === TRAVEL_PATH_ROOT);
    const browserPatchWrites = browserTravelWrites.filter((request) => request.method === "PATCH");
    const browserActionWrites = browserTravelWrites.filter((request) => request.method === "POST" && pathnameOf(request.url) !== TRAVEL_PATH_ROOT);
    assert.equal(browserCreateWrites.length, 1, "the whole run issued exactly one travel create POST");
    assert.equal(browserPatchWrites.length, 3, "the whole run issued exactly three editor PATCHes (edit, clear, all-wallet)");
    assert.deepEqual(
      browserPatchWrites.map((request) => JSON.parse(request.postData || "{}")),
      [
        { context: editedContext, starts_on: editedStartsOn, ends_on: editedEndsOn },
        { context: "", starts_on: "", ends_on: "" },
        { wallet_id: null },
      ],
      "the three PATCH bodies match the exact Go wire semantics in order",
    );
    assert.deepEqual(
      browserActionWrites.map((request) => pathnameOf(request.url)).sort(),
      [
        `${TRAVEL_PATH_ROOT}/${tripID}/activate`,
        `${TRAVEL_PATH_ROOT}/${tripID}/complete`,
        `${TRAVEL_PATH_ROOT}/${tripID}/reopen`,
      ].sort(),
      "the run issued exactly one activate, one complete and one reopen POST",
    );
    assert.equal(browserTravelWrites.some((request) => request.method === "DELETE"), false, "the run issued no travel DELETE");
    for (const write of browserTravelWrites) {
      assert.equal(write.headers.authorization, `Bearer ${tokenA}`, `every travel write rode owner A's Bearer (${write.method} ${pathnameOf(write.url)})`);
    }
    assert.equal(
      networkRequests.filter((request) => /^\/api\/v1\/transactions\/[^/]+\/travel$/.test(pathnameOf(request.url))).length,
      0,
      "the run never touched the manual transaction link endpoint (outside this test's scope)",
    );

    // Final read-only SQL state.
    assert.deepEqual(await travelEventRows(ownerA.id), [[tripID, "", tripName, "", "", "", "false", iconKey, ""]], "SQL final readback: one owner-A trip, all-wallet, cleared context/dates, inactive after reopen");
    assert.deepEqual(
      await transactionRows(ownerA.id),
      [
        ["expense", String(linkedExpense1.amount), linkedExpense1.note, tripID, "2026-12-19"],
        ["income", String(linkedIncome.amount), linkedIncome.note, tripID, "2026-12-19"],
        ["expense", String(linkedExpense2.amount), linkedExpense2.note, tripID, "2026-12-20"],
        ["expense", String(controlExpense.amount), controlExpense.note, "", "2026-12-20"],
      ],
      "SQL final readback: three linked rows and one unlinked control row",
    );
    assert.deepEqual((await travelEventCount(ownerB.id)).map(Number), [0], "SQL final readback: owner B still has no trip");

    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, tokenA]) {
      assert.equal(finalStoredSession.includes(secret), false, "the fresh owner-B session holds none of owner A's password or access token");
    }

    console.log("PASS: real-API travel acceptance — owner A created a wallet-scoped trip with an icon through the real editor at 375 px (one POST, real 201), activated it (one POST /activate), edited context/dates with only-changed-fields PATCH, cleared them by sending \"\" (the exact Go wire semantics), changed the wallet scope to all wallets with explicit wallet_id:null, and read every field back after full reloads against the API and read-only SQL; three supported-API linked transactions plus one unlinked control row proved the grouped list aggregates, the trip-detail server ledger, account-local day groups and server totals; completing moved the trip to ĐÃ HOÀN TẤT while deactivating, reopening kept it inactive in ĐÃ KẾT THÚC and retained every link/total (one POST per action, no duplicate writes); 1440 px views stayed overflow-free with reachable actions; a fresh owner-B document painted no A data, listed no A wallet and its real cross-owner ledger/mutation calls answered 404 without changing A's rows; no token or password appeared in URLs, console or captured API output; the manual transaction link endpoint was never touched.");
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
    for (const process of [apiProcess]) {
      if (process && process.exitCode === null) {
        process.kill("SIGTERM");
        if (!(await waitForExit(process, 10_000))) process.kill("SIGKILL");
      }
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
