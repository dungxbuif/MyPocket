// Disposable REAL-API jars acceptance.
//
// Proves the existing web Jars page (app/src/atomic/organisms/JarManagementPanel.tsx)
// against the real Go API, a uniquely named disposable PostgreSQL database and a
// disposable local Redis. Jars are NOT seeded: the only jar create/edit in this
// run happens through the real month sheet in headless Chromium. SQL stays
// read-only; no production data, credentials or token logs are involved.
//
// It does not stub HTTP. It:
// 1. Builds and runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. At 375 px, owner A opens `/jars?month=2026-12`, creates a fixed-allocation
//    jar through the real sheet (exactly one POST), and verifies the API and
//    read-only SQL persistence.
// 4. Edits the same jar through "Sửa tháng này" to 150,000 VND with exactly one
//    monthly PUT for `2026-12`, reloads the deep link and verifies the summary
//    and row.
// 5. Changes to `2027-01` through the real month selector. The server
//    initializes January from December's saved 150,000 VND configuration; the
//    test proves that copy, then edits only January to a 25% allocation with
//    exactly one PUT for `2027-01` and proves December's snapshot still has
//    150,000 VND.
// 6. Reloads both deep links and reads the two month configurations back through
//    the API and read-only SQL; the stable jar identity is never replaced.
// 7. After those monthly assertions, seeds a 30,000 VND December linked expense,
//    a 200,000 VND January income and a 50,000 VND January linked expense through
//    supported APIs, then proves the real cumulative selector/report to January
//    (80,000 VND spend, 200,000 VND allocation) and to December (30,000 VND,
//    no January amounts) with API/read-only-SQL agreement at 375 px.
// 8. At 1440 px, checks both month views, the cumulative card and that
//    "Sửa tháng này" is reachable without horizontal overflow or a hidden write.
// 9. Proves owner B (a FRESH browser document with only B's stored session, not a
//    same-instance handoff) sees no owner-A jar in the browser or owner API,
//    cannot read/edit owner A's stable jar ID (real 404), and that A's rows are
//    unchanged. It does not claim first-frame same-instance handoff proof.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/jars-real-api.test.mjs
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
const monthLabel = (value) => {
  const [year, month] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, 1, 12));
  return new Intl.DateTimeFormat("vi-VN", { month: "long", year: "numeric", timeZone: "UTC" }).format(date);
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>jars real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:jars-real-api'></script></body></html>`;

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
  clickAria(label) {
    const control = Array.prototype.slice.call(document.querySelectorAll("button, a"))
      .find((item) => item.getAttribute("aria-label") === label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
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
  overflow() {
    return {
      innerWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : -1,
    };
  },
  sectionText(label) {
    const heading = Array.prototype.slice.call(document.querySelectorAll("h1, h2, h3"))
      .find((item) => (item.textContent || "").trim() === label);
    const section = heading ? heading.closest("section") : null;
    return section ? section.innerText : "";
  },
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "jars-real-api-harness",
    resolveId(id) {
      if (id === "virtual:jars-real-api") return "\0virtual:jars-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:jars-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/jars") {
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

test("real-API jars acceptance: form create, one monthly PUT edit, January copy then percent edit, December snapshot, cumulative history to January/December, reloads, owner isolation, 375 px/1440 px", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API jars E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_jars_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `jars-a-${suffix}@example.test`;
  const ownerEmailB = `jars-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const december = "2026-12";
  const january = "2027-01";
  const jarName = `Hũ tháng API ${suffix}`;
  const createdAllocation = 100_000;
  const editedAllocation = 150_000;
  const januaryPercent = 25;
  const decemberExpenseAmount = 30_000;
  const januaryIncomeAmount = 200_000;
  const januaryExpenseAmount = 50_000;
  const januaryCalculatedAllocation = januaryIncomeAmount * januaryPercent / 100;
  const cumulativeThroughJanuarySpent = decemberExpenseAmount + januaryExpenseAmount;
  const cumulativeThroughJanuaryAllocated = editedAllocation + januaryCalculatedAllocation;
  const cumulativeThroughJanuaryVariance = cumulativeThroughJanuaryAllocated - cumulativeThroughJanuarySpent;
  const decemberExpenseInstant = "2026-12-15T12:00:00+07:00";
  const januaryIncomeInstant = "2027-01-05T09:00:00+07:00";
  const januaryExpenseInstant = "2027-01-10T12:00:00+07:00";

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-jars-real-api-"));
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
        SEED_USER_NAME: "Jars Owner A",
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
    const ownerBSubject = `jars-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Jars Owner B")}`;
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
    const jarRows = (ownerID) => sqlRows(`SELECT id, owner_id FROM jars WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at, id`);
    const jarCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM jars WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const jarConfigRows = (ownerID) => sqlRows(`SELECT jar_id, month::text, name, allocation_mode, coalesce(allocation_amount::text, ''), coalesce(allocation_percent_bps::text, ''), active::text FROM jar_month_configs WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY month, jar_id`);
    const jarConfigRowFor = async (ownerID, month) => {
      const rows = await jarConfigRows(ownerID);
      const matches = rows.filter((row) => row[1] === `${month}-01`);
      return matches;
    };
    const transactionRows = (ownerID) => sqlRows(`SELECT coalesce(jar_id::text, ''), type, amount::text, included_in_reports::text, to_char(occurred_at AT TIME ZONE ${sqlLiteral(accountTimezone)}, 'YYYY-MM') FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY occurred_at, id`);
    const jarSpendByMonth = (ownerID, jarID) => sqlRows(`SELECT to_char(date_trunc('month', t.occurred_at AT TIME ZONE ${sqlLiteral(accountTimezone)}), 'YYYY-MM'), SUM(t.amount)::text FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.owner_id = ${sqlLiteral(ownerID)} AND t.jar_id = ${sqlLiteral(jarID)} AND t.type = 'expense' AND t.included_in_reports = true AND COALESCE(c.system_key, '') <> 'expense_transfer_out' GROUP BY 1 ORDER BY 1`);

    const emptyDecA = await apiA(`/jars?month=${december}`);
    assert.equal(emptyDecA.status, 200, "owner A can read the empty December month");
    assert.deepEqual(emptyDecA.json.data.items, [], "owner A starts with no December jar configuration");
    assert.deepEqual(emptyDecA.json.data.jars, [], "owner A starts with no stable jars");
    assert.equal(emptyDecA.json.data.total_allocated, 0);
    assert.equal(emptyDecA.json.data.month, december);
    const emptyDecB = await apiB(`/jars?month=${december}`);
    assert.equal(emptyDecB.status, 200);
    assert.deepEqual(emptyDecB.json.data.items, [], "owner B starts with no December jar configuration");
    assert.equal(await jarCount(ownerA.id), 0, "SQL confirms owner A starts with no stable jars");
    assert.equal(await jarCount(ownerB.id), 0, "SQL confirms owner B starts with no stable jars");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-jars-real-api-chrome-"));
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

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === true, `the field ${label}`, timeout);
    const waitForNoField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === false, `the field ${label} to close`, timeout);
    const monthSelectValue = () => getField("Chọn tháng cho hũ");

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
    const waitForJarMonthResponse = (month, fromIndex, timeout = 30_000) =>
      waitFor(() => networkResponses.slice(fromIndex).some((response) => response.status === 200 && pathnameOf(response.url) === "/api/v1/jars" && response.url.includes(`month=${month}`)),
        `the real API 200 for jars ${month}`, timeout);
    const openEditSheet = async (expectedMode, expectedAmount) => {
      await clickText("Sửa tháng này");
      await waitForField("Tên hũ");
      assert.equal(await getField("Tên hũ"), jarName, "the month sheet is bound to the stable jar identity");
      assert.equal(await getField("Phân bổ"), expectedMode, `the month sheet is bound to the ${expectedMode} allocation mode`);
      assert.equal(String(await getField(expectedMode === "percent" ? "Tỷ lệ (%)" : "Số tiền (VND)")), String(expectedAmount), `the month sheet is bound to the ${expectedAmount} allocation value`);
    };
    const closeEditSheet = async () => {
      await clickText("Đóng");
      await waitForNoField("Tên hũ");
    };

    // ------------------------------------------------------------------
    // Phase 1 — owner A opens the real empty December month at 375 px.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate(`/jars?month=${december}`);
    await waitForBody("Hũ chi tiêu");
    await waitForBody("Chưa có hũ cho tháng này.");
    await waitForBody("Thêm hũ");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await monthSelectValue(), december, "the real month selector starts on the deep-linked December month");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await assertNoOverflow("375 px empty December jar month", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A empty December jar month");

    // ------------------------------------------------------------------
    // Phase 2 — create a fixed-allocation jar through the real sheet at
    // 375 px. The default draft is "Không đặt".
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm hũ");
    await waitForField("Tên hũ");
    assert.equal(await hasField("Số tiền (VND)"), false, "the default no-allocation draft hides the fixed amount field");
    assert.equal(await hasField("Tỷ lệ (%)"), false, "the default no-allocation draft hides the percent field");
    await setField("Tên hũ", jarName);
    await setField("Phân bổ", "fixed");
    await waitForField("Số tiền (VND)");
    await setField("Số tiền (VND)", String(createdAllocation));
    await clickText("Tạo hũ");
    await waitForNoField("Số tiền (VND)");
    await waitForBody(jarName);
    await waitForBody(`Phân bổ ${formatVND(createdAllocation)}`);

    const createRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/jars");
    assert.equal(createRequests.length, 1, "the jar create used exactly one jar POST");
    assert.equal(createRequests[0].headers.authorization, `Bearer ${tokenA}`, "the jar create uses owner A's Bearer");
    const createBody = JSON.parse(createRequests[0].postData || "{}");
    assert.equal(createBody.month, december, "the create body carries the selected December month");
    assert.equal(createBody.name, jarName, "the create body carries the form jar name");
    assert.equal(createBody.allocation_mode, "fixed", "the create body carries the fixed allocation mode");
    assert.equal(createBody.allocation_amount, createdAllocation, "the create body carries the 100,000 VND fixed allocation");
    assert.equal("allocation_percent" in createBody, false, "the fixed create body sends no percent value");

    const decAfterCreate = await apiA(`/jars?month=${december}`);
    assert.equal(decAfterCreate.status, 200);
    assert.equal(decAfterCreate.json.data.month, december);
    assert.equal(decAfterCreate.json.data.items.length, 1, "the real API returns exactly one December jar item");
    const createdJar = decAfterCreate.json.data.items[0];
    assert.match(createdJar.jar_id, UUID_RE, "the form-created jar has a stable UUID identity");
    assert.equal(createdJar.name, jarName, "the API stores the form jar name");
    assert.equal(createdJar.allocation_mode, "fixed", "the API stores the fixed allocation mode");
    assert.equal(createdJar.allocation_amount, createdAllocation, "the API stores the 100,000 VND allocation");
    assert.equal(createdJar.calculated_allocation, createdAllocation, "the API computes the fixed allocation as its amount");
    assert.equal(createdJar.spent, 0, "the new jar has no December spend");
    assert.equal(createdJar.active, true, "the December configuration is active");
    assert.equal(decAfterCreate.json.data.total_allocated, createdAllocation, "the December summary allocation is the created amount");
    assert.deepEqual(decAfterCreate.json.data.jars.map((item) => item.jar_id), [createdJar.jar_id], "the API lists the created stable jar identity");
    const stableJarID = createdJar.jar_id;

    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, december),
      [[stableJarID, `${december}-01`, jarName, "fixed", String(createdAllocation), "", "true"]],
      "SQL confirms the form-created December configuration row",
    );
    assert.deepEqual(await jarRows(ownerA.id), [[stableJarID, ownerA.id]], "SQL confirms one stable jar identity for owner A");

    marker = networkRequests.length;
    await navigate(`/jars?month=${december}`);
    await waitForBody(jarName);
    await waitForBody(`Phân bổ ${formatVND(createdAllocation)}`);
    assert.equal(await monthSelectValue(), december, "the December deep link keeps the month selector after a full reload");
    await assertNoOverflow("375 px reloaded December jar month", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded December jar month");

    // ------------------------------------------------------------------
    // Phase 3 — edit the same jar through "Sửa tháng này" to 150,000 VND
    // with exactly one monthly PUT for December, then reload.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await openEditSheet("fixed", createdAllocation);
    await setField("Số tiền (VND)", String(editedAllocation));
    await clickText("Lưu thay đổi");
    await waitForNoField("Số tiền (VND)");
    await waitForBody(`Phân bổ ${formatVND(editedAllocation)}`);

    const decemberEditRequests = networkRequests.slice(marker).filter((request) => request.method === "PUT" && pathnameOf(request.url) === `/api/v1/jars/${stableJarID}/months/${december}`);
    assert.equal(decemberEditRequests.length, 1, "the December edit used exactly one PUT for 2026-12");
    assert.equal(decemberEditRequests[0].headers.authorization, `Bearer ${tokenA}`, "the December edit uses owner A's Bearer");
    const decemberEditBody = JSON.parse(decemberEditRequests[0].postData || "{}");
    assert.equal(decemberEditBody.month, december, "the December PUT targets 2026-12");
    assert.equal(decemberEditBody.name, jarName, "the December PUT keeps the stable jar name");
    assert.equal(decemberEditBody.allocation_mode, "fixed", "the December PUT keeps the fixed mode");
    assert.equal(decemberEditBody.allocation_amount, editedAllocation, "the December PUT carries 150,000 VND");
    assert.equal("allocation_percent" in decemberEditBody, false, "the fixed December PUT sends no percent value");

    const decAfterEdit = await apiA(`/jars?month=${december}`);
    assert.equal(decAfterEdit.status, 200);
    assert.equal(decAfterEdit.json.data.items.length, 1);
    const editedJar = decAfterEdit.json.data.items[0];
    assert.equal(editedJar.jar_id, stableJarID, "the December edit keeps the stable jar identity");
    assert.equal(editedJar.allocation_mode, "fixed");
    assert.equal(editedJar.allocation_amount, editedAllocation, "the real API reflects the 150,000 VND December edit");
    assert.equal(editedJar.calculated_allocation, editedAllocation);
    assert.equal(decAfterEdit.json.data.total_allocated, editedAllocation, "the December summary reflects the edited allocation");
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, december),
      [[stableJarID, `${december}-01`, jarName, "fixed", String(editedAllocation), "", "true"]],
      "SQL confirms the one-PUT December edit",
    );
    assert.deepEqual(await jarRows(ownerA.id), [[stableJarID, ownerA.id]], "the December edit did not create a second stable jar");

    marker = networkRequests.length;
    await navigate(`/jars?month=${december}`);
    await waitForBody(jarName);
    await waitForBody(`Phân bổ ${formatVND(editedAllocation)}`);
    assert.ok((await text()).includes(formatVND(editedAllocation)), "the reloaded December summary paints the edited allocation");
    await assertNoOverflow("375 px edited December jar month", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A edited December jar month");

    // ------------------------------------------------------------------
    // Phase 4 — change to January through the real month selector. The
    // server initializes January from December's saved 150,000 VND config.
    // ------------------------------------------------------------------
    const winterResponseMarker = networkResponses.length;
    marker = networkRequests.length;
    assert.equal(await setField("Chọn tháng cho hũ", january), january, "the real month selector accepts 2027-01");
    await waitFor(async () => (await pathValue()) === `/jars?month=${january}`, `the January route /jars?month=${january}`, 20_000);
    await waitForJarMonthResponse(january, winterResponseMarker);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "the January jar month to finish loading", 20_000);
    await waitForBody(jarName);
    assert.equal(await monthSelectValue(), january, "the month selector now holds 2027-01");
    assert.ok((await text()).includes(`Phân bổ ${formatVND(editedAllocation)}`), "January first paints the December-copied 150,000 VND allocation");
    const januaryReads = networkRequests.slice(marker).filter((request) => request.method === "GET" && pathnameOf(request.url) === "/api/v1/jars" && request.url.includes(`month=${january}`));
    assert.ok(januaryReads.length >= 1, "changing the month issued a real January jar GET");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A January jar month");

    const janAfterCopy = await apiA(`/jars?month=${january}`);
    assert.equal(janAfterCopy.status, 200);
    assert.equal(janAfterCopy.json.data.month, january);
    assert.equal(janAfterCopy.json.data.items.length, 1, "the server initialized exactly one January jar item from December");
    const copiedJar = janAfterCopy.json.data.items[0];
    assert.equal(copiedJar.jar_id, stableJarID, "the January copy keeps December's stable jar identity");
    assert.equal(copiedJar.name, jarName);
    assert.equal(copiedJar.allocation_mode, "fixed", "January inherits the fixed allocation mode");
    assert.equal(copiedJar.allocation_amount, editedAllocation, "the server initializes January from December's 150,000 VND configuration");
    assert.equal(copiedJar.calculated_allocation, editedAllocation, "the January fixed allocation computes from the copied amount");
    assert.equal(copiedJar.active, true);
    assert.equal(janAfterCopy.json.data.total_allocated, editedAllocation, "the January summary starts from the copied allocation");
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, january),
      [[stableJarID, `${january}-01`, jarName, "fixed", String(editedAllocation), "", "true"]],
      "SQL confirms the server-copied January configuration",
    );
    assert.equal(await jarCount(ownerA.id), 1, "the January copy reuses the stable jar identity");

    // ------------------------------------------------------------------
    // Phase 5 — edit ONLY January to a 25% allocation with exactly one PUT
    // and prove December's snapshot still has 150,000 VND.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    const januarySaveResponseMarker = networkResponses.length;
    await openEditSheet("fixed", editedAllocation);
    await setField("Phân bổ", "percent");
    await waitForField("Tỷ lệ (%)");
    assert.equal(await hasField("Số tiền (VND)"), false, "switching to percent hides the fixed amount field");
    await setField("Tỷ lệ (%)", String(januaryPercent));
    await clickText("Lưu thay đổi");
    await waitForNoField("Tỷ lệ (%)");
    await waitForJarMonthResponse(january, januarySaveResponseMarker);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "the edited January jar month to finish loading", 20_000);

    const januaryEditRequests = networkRequests.slice(marker).filter((request) => request.method === "PUT" && pathnameOf(request.url) === `/api/v1/jars/${stableJarID}/months/${january}`);
    assert.equal(januaryEditRequests.length, 1, "the January edit used exactly one PUT for 2027-01");
    assert.equal(januaryEditRequests[0].headers.authorization, `Bearer ${tokenA}`, "the January edit uses owner A's Bearer");
    const januaryEditBody = JSON.parse(januaryEditRequests[0].postData || "{}");
    assert.equal(januaryEditBody.month, january, "the January PUT targets 2027-01");
    assert.equal(januaryEditBody.name, jarName, "the January PUT keeps the stable jar name");
    assert.equal(januaryEditBody.allocation_mode, "percent", "the January PUT switches only January to percent");
    assert.equal(januaryEditBody.allocation_percent, januaryPercent, "the January PUT carries the 25% allocation");
    assert.equal("allocation_amount" in januaryEditBody, false, "the percent January PUT sends no fixed amount");

    const janAfterEdit = await apiA(`/jars?month=${january}`);
    assert.equal(janAfterEdit.status, 200);
    const percentJar = janAfterEdit.json.data.items[0];
    assert.equal(percentJar.jar_id, stableJarID, "the January percent edit keeps the stable jar identity");
    assert.equal(percentJar.allocation_mode, "percent", "the real API stores the January percent mode");
    assert.equal(percentJar.allocation_percent, januaryPercent, "the real API stores the 25% January allocation");
    assert.equal(percentJar.allocation_amount, undefined, "the January percent config has no fixed amount");
    assert.equal(percentJar.calculated_allocation, 0, "January computes 0 VND from percent mode because the month has no included income");
    assert.equal(percentJar.active, true);
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, january),
      [[stableJarID, `${january}-01`, jarName, "percent", "", String(januaryPercent * 100), "true"]],
      "SQL confirms the January percent configuration is stored as 2500 basis points",
    );

    const decAfterJanuaryEdit = await apiA(`/jars?month=${december}`);
    assert.equal(decAfterJanuaryEdit.status, 200);
    const decemberSnapshot = decAfterJanuaryEdit.json.data.items[0];
    assert.equal(decemberSnapshot.jar_id, stableJarID, "the December snapshot keeps the stable jar identity");
    assert.equal(decemberSnapshot.allocation_mode, "fixed", "the January percent edit did not change December's mode");
    assert.equal(decemberSnapshot.allocation_amount, editedAllocation, "the January percent edit did not mutate December's 150,000 VND snapshot");
    assert.equal(decemberSnapshot.calculated_allocation, editedAllocation);
    assert.equal(decAfterJanuaryEdit.json.data.total_allocated, editedAllocation, "the December summary still has 150,000 VND allocated");
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, december),
      [[stableJarID, `${december}-01`, jarName, "fixed", String(editedAllocation), "", "true"]],
      "SQL confirms December still holds 150,000 VND after the January edit",
    );
    assert.equal(await jarCount(ownerA.id), 1, "the two month edits never duplicated the stable jar");

    // The January row now reflects the percent config; the UI does not print
    // a percent figure, so read the saved mode/value back through the sheet.
    assert.equal((await text()).includes(`Phân bổ ${formatVND(editedAllocation)}`), false, "January no longer paints the old 150,000 VND allocation");
    marker = networkRequests.length;
    await openEditSheet("percent", januaryPercent);
    await closeEditSheet();
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "PUT").length, 0, "reopening the January sheet issued no monthly write");

    // ------------------------------------------------------------------
    // Phase 6 — reload both deep links and read the two month
    // configurations back through the API and read-only SQL.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate(`/jars?month=${january}`);
    await waitForBody(jarName);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "the reloaded January month to finish loading", 20_000);
    assert.equal(await monthSelectValue(), january, "the January deep link keeps the month selector after a full reload");
    await assertNoOverflow("375 px reloaded January jar month", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded January jar month");
    marker = networkRequests.length;
    await openEditSheet("percent", januaryPercent);
    await closeEditSheet();
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "PUT").length, 0, "the reloaded January sheet read issued no monthly write");

    marker = networkRequests.length;
    await navigate(`/jars?month=${december}`);
    await waitForBody(jarName);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "the reloaded December month to finish loading", 20_000);
    assert.equal(await monthSelectValue(), december, "the December deep link keeps the month selector after a full reload");
    assert.ok((await text()).includes(`Phân bổ ${formatVND(editedAllocation)}`), "the reloaded December row still paints 150,000 VND");
    await assertNoOverflow("375 px reloaded December jar month after January edit", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded December jar month after the January edit");
    marker = networkRequests.length;
    await openEditSheet("fixed", editedAllocation);
    await closeEditSheet();
    assert.equal(networkRequests.slice(marker).filter((request) => request.method === "PUT").length, 0, "the reloaded December sheet read issued no monthly write");

    const finalDecember = await apiA(`/jars?month=${december}`);
    assert.equal(finalDecember.status, 200);
    assert.equal(finalDecember.json.data.items[0].jar_id, stableJarID);
    assert.equal(finalDecember.json.data.items[0].allocation_mode, "fixed");
    assert.equal(finalDecember.json.data.items[0].allocation_amount, editedAllocation, "the API readback keeps December at 150,000 VND");
    const finalJanuary = await apiA(`/jars?month=${january}`);
    assert.equal(finalJanuary.status, 200);
    assert.equal(finalJanuary.json.data.items[0].jar_id, stableJarID);
    assert.equal(finalJanuary.json.data.items[0].allocation_mode, "percent");
    assert.equal(finalJanuary.json.data.items[0].allocation_percent, januaryPercent, "the API readback keeps January at 25%");
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, december),
      [[stableJarID, `${december}-01`, jarName, "fixed", String(editedAllocation), "", "true"]],
      "SQL final readback: December is one fixed 150,000 VND configuration",
    );
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, january),
      [[stableJarID, `${january}-01`, jarName, "percent", "", String(januaryPercent * 100), "true"]],
      "SQL final readback: January is one 25% configuration",
    );
    assert.equal(await jarCount(ownerA.id), 1, "SQL final readback: one stable jar identity across both months");
    assert.equal((await jarRows(ownerA.id)).length, 1);

    // ------------------------------------------------------------------
    // Phase 6b — seed three supported-API transactions AFTER the monthly
    // configuration assertions: a 30,000 VND December expense linked to the
    // stable jar, a 200,000 VND January income that drives the 25% allocation,
    // and a 50,000 VND January expense linked to the same stable jar.
    // ------------------------------------------------------------------
    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: `Ví cộng dồn ${suffix}`, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `the synthetic cumulative wallet creation failed with HTTP ${walletResponse.status}: ${walletResponse.text}`);
    const cumulativeWallet = walletResponse.json.data;
    assert.match(cumulativeWallet.id, UUID_RE, "the synthetic cumulative wallet has a UUID");

    const expenseCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: `Chi cộng dồn ${suffix}`, kind: "expense", wallet_ids: [cumulativeWallet.id], icon_key: "coffee" },
    });
    assert.equal(expenseCategoryResponse.status, 201, `the synthetic expense category creation failed with HTTP ${expenseCategoryResponse.status}: ${expenseCategoryResponse.text}`);
    const cumulativeExpenseCategory = expenseCategoryResponse.json.data;

    const incomeCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: `Thu cộng dồn ${suffix}`, kind: "income", wallet_ids: [cumulativeWallet.id], icon_key: "briefcase" },
    });
    assert.equal(incomeCategoryResponse.status, 201, `the synthetic income category creation failed with HTTP ${incomeCategoryResponse.status}: ${incomeCategoryResponse.text}`);
    const cumulativeIncomeCategory = incomeCategoryResponse.json.data;

    const createCumulativeTransaction = async (body, label) => {
      const response = await apiA("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `${label} creation failed with HTTP ${response.status}: ${response.text}`);
      return response.json.data;
    };
    await createCumulativeTransaction({
      wallet_id: cumulativeWallet.id,
      category_id: cumulativeExpenseCategory.id,
      jar_id: stableJarID,
      type: "expense",
      amount: decemberExpenseAmount,
      occurred_at: decemberExpenseInstant,
      note: `jars-cumulative-december-${suffix}`,
      included_in_reports: true,
    }, "the December linked expense");
    await createCumulativeTransaction({
      wallet_id: cumulativeWallet.id,
      category_id: cumulativeIncomeCategory.id,
      type: "income",
      amount: januaryIncomeAmount,
      occurred_at: januaryIncomeInstant,
      note: `jars-cumulative-january-income-${suffix}`,
      included_in_reports: true,
    }, "the January income");
    await createCumulativeTransaction({
      wallet_id: cumulativeWallet.id,
      category_id: cumulativeExpenseCategory.id,
      jar_id: stableJarID,
      type: "expense",
      amount: januaryExpenseAmount,
      occurred_at: januaryExpenseInstant,
      note: `jars-cumulative-january-${suffix}`,
      included_in_reports: true,
    }, "the January linked expense");

    assert.deepEqual(await transactionRows(ownerA.id), [
      [stableJarID, "expense", String(decemberExpenseAmount), "true", december],
      ["", "income", String(januaryIncomeAmount), "true", january],
      [stableJarID, "expense", String(januaryExpenseAmount), "true", january],
    ], "SQL confirms the three supported-API transactions and their account-local months");
    assert.deepEqual(
      await jarSpendByMonth(ownerA.id, stableJarID),
      [[december, String(decemberExpenseAmount)], [january, String(januaryExpenseAmount)]],
      "SQL confirms the jar-linked spend per account-local month",
    );
    assert.equal(await jarCount(ownerA.id), 1, "the seeded transactions added no stable jar");

    // ------------------------------------------------------------------
    // Phase 6c — 375 px cumulative history through the real
    // "Chọn hũ xem cộng dồn" selector: to 2027-01 the API-derived totals are
    // 80,000 VND spend and 200,000 VND allocation with the December/January
    // breakdown and no-carryover copy.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate(`/jars?month=${january}`);
    await waitForBody(jarName);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "the seeded January jar month to finish loading", 20_000);
    await waitFor(async () => !(await hasText("Đang tải báo cáo cộng dồn...")), "the January cumulative report to finish loading", 30_000);
    await waitForBody("2026-12 – 2027-01. Không cộng dồn số dư.");
    assert.equal(await getField("Chọn hũ xem cộng dồn"), stableJarID, "the cumulative selector is bound to the stable jar identity");
    assert.equal(await setField("Chọn hũ xem cộng dồn", stableJarID), stableJarID, "the real cumulative selector accepts the stable jar");
    assert.equal(await monthSelectValue(), january, "the seeded January deep link keeps the month selector");
    await assertNoOverflow("375 px January cumulative history", 375);
    const januaryCumulativeReads = networkRequests.slice(marker).filter((request) => request.method === "GET" && pathnameOf(request.url) === `/api/v1/jars/${stableJarID}/report` && new URL(request.url, webOrigin).searchParams.get("to") === january);
    assert.ok(januaryCumulativeReads.length >= 1, "the cumulative selector issued a real January report GET");
    assert.equal(januaryCumulativeReads[0].headers.authorization, `Bearer ${tokenA}`, "the January cumulative report GET uses owner A's Bearer");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A seeded January cumulative history");

    let cumulativeText = await evaluate(`window.__h.sectionText("Cộng dồn")`);
    let cumulativeLines = cumulativeText.split("\n").map((line) => line.trim()).filter(Boolean);
    assert.ok(cumulativeText.includes("2026-12 – 2027-01. Không cộng dồn số dư."), "the January cumulative card paints the API's inclusive range and no-carryover copy");
    assert.ok(cumulativeLines.includes(formatVND(cumulativeThroughJanuarySpent)), "the January cumulative card paints the API's 80,000 VND total spend");
    assert.ok(cumulativeLines.includes(formatVND(cumulativeThroughJanuaryAllocated)), "the January cumulative card paints the API's 200,000 VND total allocation");
    assert.ok(cumulativeLines.includes(formatVND(decemberExpenseAmount)), "the January cumulative breakdown paints December's 30,000 VND spend");
    assert.ok(cumulativeLines.includes(formatVND(januaryExpenseAmount)), "the January cumulative breakdown paints January's 50,000 VND spend");

    const januaryCumulative = await apiA(`/jars/${stableJarID}/report?to=${january}`);
    assert.equal(januaryCumulative.status, 200, "owner A can read the real January cumulative report");
    const januaryCumulativeData = januaryCumulative.json.data;
    assert.equal(januaryCumulativeData.jar_id, stableJarID, "the January cumulative report keeps the stable jar identity");
    assert.equal(januaryCumulativeData.name, jarName);
    assert.equal(januaryCumulativeData.from_month, december, "the January cumulative report starts at the first configured month");
    assert.equal(januaryCumulativeData.to_month, january);
    assert.equal(januaryCumulativeData.total_spent, cumulativeThroughJanuarySpent, "the API cumulative spend is 80,000 VND");
    assert.equal(januaryCumulativeData.total_allocated, cumulativeThroughJanuaryAllocated, "the API cumulative allocation is 200,000 VND (December fixed 150,000 + January 25% of 200,000)");
    assert.equal(januaryCumulativeData.allocation_months, 2, "both cumulative months carry an allocation");
    assert.equal(januaryCumulativeData.months_in_range, 2, "the inclusive range spans December and January");
    assert.equal(januaryCumulativeData.allocation_variance, cumulativeThroughJanuaryVariance, "the API cumulative variance is 120,000 VND");
    assert.deepEqual(januaryCumulativeData.months, [
      { month: december, name: jarName, spent: decemberExpenseAmount, calculated_allocation: editedAllocation, allocation_covered: true },
      { month: january, name: jarName, spent: januaryExpenseAmount, calculated_allocation: januaryCalculatedAllocation, allocation_covered: true },
    ], "the January cumulative API returns the exact December/January breakdown");

    // ------------------------------------------------------------------
    // Phase 6d — switch to December through the real month selector: the
    // cumulative to-month becomes 2026-12 and the January amounts disappear.
    // ------------------------------------------------------------------
    const decemberCumulativeResponseMarker = networkResponses.length;
    marker = networkRequests.length;
    assert.equal(await setField("Chọn tháng cho hũ", december), december, "the real month selector switches the cumulative view to 2026-12");
    await waitFor(async () => (await pathValue()) === `/jars?month=${december}`, `the December route after the cumulative switch`, 20_000);
    await waitForJarMonthResponse(december, decemberCumulativeResponseMarker);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "the December jar month to finish loading", 20_000);
    await waitFor(async () => !(await hasText("Đang tải báo cáo cộng dồn...")), "the December cumulative report to finish loading", 30_000);
    await waitForBody("2026-12 – 2026-12. Không cộng dồn số dư.");
    assert.equal(await monthSelectValue(), december, "the month selector holds 2026-12 for the cumulative proof");
    assert.equal(await getField("Chọn hũ xem cộng dồn"), stableJarID, "the December cumulative selector keeps the stable jar identity");
    await assertNoOverflow("375 px December cumulative history", 375);
    const decemberCumulativeReads = networkRequests.slice(marker).filter((request) => request.method === "GET" && pathnameOf(request.url) === `/api/v1/jars/${stableJarID}/report` && new URL(request.url, webOrigin).searchParams.get("to") === december);
    assert.ok(decemberCumulativeReads.length >= 1, "switching to December issued a real December report GET");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A seeded December cumulative history");

    cumulativeText = await evaluate(`window.__h.sectionText("Cộng dồn")`);
    cumulativeLines = cumulativeText.split("\n").map((line) => line.trim()).filter(Boolean);
    assert.ok(cumulativeText.includes("2026-12 – 2026-12. Không cộng dồn số dư."), "the December cumulative card stops at December");
    assert.ok(cumulativeLines.includes(formatVND(decemberExpenseAmount)), "the December cumulative card paints December's 30,000 VND spend");
    assert.ok(cumulativeLines.includes(formatVND(editedAllocation)), "the December cumulative card paints December's 150,000 VND allocation");
    assert.equal(cumulativeText.includes(january), false, "the December cumulative card has no January month key");
    assert.equal(cumulativeText.includes(monthLabel(january)), false, "the December cumulative breakdown has no January row");
    assert.equal(cumulativeLines.includes(formatVND(januaryExpenseAmount)), false, "the December cumulative breakdown has no January 50,000 VND row");
    assert.equal(cumulativeLines.includes(formatVND(januaryIncomeAmount)), false, "the December cumulative card has no January income amount");

    const decemberCumulative = await apiA(`/jars/${stableJarID}/report?to=${december}`);
    assert.equal(decemberCumulative.status, 200, "owner A can read the real December cumulative report");
    assert.deepEqual(
      {
        from: decemberCumulative.json.data.from_month,
        to: decemberCumulative.json.data.to_month,
        spent: decemberCumulative.json.data.total_spent,
        allocated: decemberCumulative.json.data.total_allocated,
        allocationMonths: decemberCumulative.json.data.allocation_months,
        monthsInRange: decemberCumulative.json.data.months_in_range,
        variance: decemberCumulative.json.data.allocation_variance,
      },
      { from: december, to: december, spent: decemberExpenseAmount, allocated: editedAllocation, allocationMonths: 1, monthsInRange: 1, variance: editedAllocation - decemberExpenseAmount },
      "the December cumulative API stops at December with no January amounts",
    );
    assert.deepEqual(decemberCumulative.json.data.months, [
      { month: december, name: jarName, spent: decemberExpenseAmount, calculated_allocation: editedAllocation, allocation_covered: true },
    ], "the December cumulative API returns only the December breakdown row");
    assert.deepEqual(
      await jarSpendByMonth(ownerA.id, stableJarID),
      [[december, String(decemberExpenseAmount)], [january, String(januaryExpenseAmount)]],
      "SQL confirms both seeded ledger months remain factual while the report stops at December",
    );
    assert.equal(await jarCount(ownerA.id), 1, "the cumulative proof never duplicated the stable jar");

    // ------------------------------------------------------------------
    // Phase 7 — 1440 px: both month views and "Sửa tháng này" reachability
    // without horizontal overflow.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const [month, label, expectedMode, expectedValue] of [
      [december, "December", "fixed", editedAllocation],
      [january, "January", "percent", januaryPercent],
    ]) {
      marker = networkRequests.length;
      await navigate(`/jars?month=${month}`);
      await waitForBody(jarName);
      await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), `the 1440 px ${label} month to finish loading`, 20_000);
      assert.equal(await monthSelectValue(), month, `the 1440 px ${label} view binds the month selector`);
      await assertNoOverflow(`1440 px ${label} jar month`, 1440);
      const action = await buttonState("Sửa tháng này");
      assert.equal(action.exists, true, `the 1440 px ${label} view exposes "Sửa tháng này"`);
      assert.equal(action.disabled, false, `the 1440 px ${label} "Sửa tháng này" is enabled`);
      assert.equal(action.horizontallyReachable, true, `the 1440 px ${label} "Sửa tháng này" is horizontally reachable`);
      marker = networkRequests.length;
      await openEditSheet(expectedMode, expectedValue);
      await closeEditSheet();
      assert.equal(networkRequests.slice(marker).filter((request) => request.method === "PUT").length, 0, `the 1440 px ${label} action check issued no monthly write`);
      await waitFor(async () => !(await hasText("Đang tải báo cáo cộng dồn...")), `the 1440 px ${label} cumulative report to finish loading`, 30_000);
      assert.equal(await getField("Chọn hũ xem cộng dồn"), stableJarID, `the 1440 px ${label} cumulative selector keeps the stable jar identity`);
      const cumulativeLines1440 = (await evaluate(`window.__h.sectionText("Cộng dồn")`)).split("\n").map((line) => line.trim()).filter(Boolean);
      const expectedCumulativeSpent = month === january ? cumulativeThroughJanuarySpent : decemberExpenseAmount;
      assert.ok(cumulativeLines1440.includes(`2026-12 – ${month}. Không cộng dồn số dư.`), `the 1440 px ${label} cumulative card paints the inclusive API range`);
      assert.ok(cumulativeLines1440.includes(formatVND(expectedCumulativeSpent)), `the 1440 px ${label} cumulative card paints the API total spend`);
      assertBearerWindow(networkRequests.slice(marker), tokenA, `owner A 1440 px ${label} jar month`);
    }

    // ------------------------------------------------------------------
    // Phase 8 — owner B is a FRESH browser document (boot script removed,
    // only B's stored session) with the API on the same disposable stack.
    // This is fresh-session isolation, not a same-instance first-frame
    // handoff proof.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate(`/jars?month=${december}`);
    await waitFor(async () => !(await hasText("Đang tải hũ tháng này...")), "owner B December month to finish loading", 20_000);
    await waitForBody("Chưa có hũ cho tháng này.");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document now holds only owner B's real session");
    const ownerBBody = await text();
    for (const leaked of [jarName, stableJarID, `Phân bổ ${formatVND(editedAllocation)}`]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's December view must not paint owner A's value "${leaked}"`);
    }
    await assertNoOverflow("375 px owner B jar month", 375);
    let ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh-session month issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B fresh-session jar month");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");

    const bDecember = await apiB(`/jars?month=${december}`);
    assert.equal(bDecember.status, 200);
    assert.deepEqual(bDecember.json.data.items, [], "owner B's real API December jar list is empty");
    assert.deepEqual(bDecember.json.data.jars, [], "owner B's real API has no stable jars");
    const bJanuary = await apiB(`/jars?month=${january}`);
    assert.equal(bJanuary.status, 200);
    assert.deepEqual(bJanuary.json.data.items, [], "owner B's real API January jar list is empty");
    const bReportA = await apiB(`/jars/${stableJarID}/report?to=${december}`);
    assert.equal(bReportA.status, 404, "owner B cannot read owner A's cumulative jar report");
    const bEditDecemberA = await apiB(`/jars/${stableJarID}/months/${december}`, {
      method: "PUT",
      body: { month: december, name: "owner-b-write", allocation_mode: "fixed", allocation_amount: 999_999 },
    });
    assert.equal(bEditDecemberA.status, 404, "owner B cannot PUT owner A's December jar configuration");
    const bEditJanuaryA = await apiB(`/jars/${stableJarID}/months/${january}`, {
      method: "PUT",
      body: { month: january, name: "owner-b-write", allocation_mode: "percent", allocation_percent: 99 },
    });
    assert.equal(bEditJanuaryA.status, 404, "owner B cannot PUT owner A's January jar configuration");

    const aDecemberAfterB = await apiA(`/jars?month=${december}`);
    assert.equal(aDecemberAfterB.json.data.items[0].name, jarName, "owner B's cross-owner edit did not rename owner A's December jar");
    assert.equal(aDecemberAfterB.json.data.items[0].allocation_mode, "fixed");
    assert.equal(aDecemberAfterB.json.data.items[0].allocation_amount, editedAllocation, "owner B's cross-owner edit did not change owner A's December snapshot");
    const aJanuaryAfterB = await apiA(`/jars?month=${january}`);
    assert.equal(aJanuaryAfterB.json.data.items[0].allocation_mode, "percent");
    assert.equal(aJanuaryAfterB.json.data.items[0].allocation_percent, januaryPercent, "owner B's cross-owner edit did not change owner A's January percent");
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, december),
      [[stableJarID, `${december}-01`, jarName, "fixed", String(editedAllocation), "", "true"]],
      "SQL confirms owner B's rejected write left owner A's December row intact",
    );
    assert.deepEqual(
      await jarConfigRowFor(ownerA.id, january),
      [[stableJarID, `${january}-01`, jarName, "percent", "", String(januaryPercent * 100), "true"]],
      "SQL confirms owner B's rejected write left owner A's January row intact",
    );
    assert.equal(await jarCount(ownerB.id), 0, "SQL confirms owner B gained no stable jar");
    assert.deepEqual(await jarConfigRows(ownerB.id), [], "SQL confirms owner B gained no jar month configuration");

    // ------------------------------------------------------------------
    // Phase 9 — final traffic, secret, console and read-only SQL audit.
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

    const allJarWrites = networkRequests.filter((request) => ["POST", "PUT", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/jars"));
    const jarCreateWrites = allJarWrites.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/jars");
    const jarMonthPuts = allJarWrites.filter((request) => request.method === "PUT");
    assert.equal(jarCreateWrites.length, 1, "the whole run issued exactly one jar POST");
    assert.equal(jarMonthPuts.length, 2, "the whole run issued exactly one monthly PUT for December and one for January");
    assert.deepEqual(
      jarMonthPuts.map((request) => pathnameOf(request.url)).sort(),
      [`/api/v1/jars/${stableJarID}/months/${december}`, `/api/v1/jars/${stableJarID}/months/${january}`].sort(),
      "the two monthly PUTs target only the two edited months of the stable jar",
    );
    assert.equal(allJarWrites.some((request) => request.method === "DELETE"), false, "the run issued no jar DELETE");

    assert.equal(await jarCount(ownerA.id), 1, "SQL confirms owner A still has exactly one stable jar");
    assert.equal((await jarConfigRows(ownerA.id)).length, 2, "SQL confirms exactly two month configurations for owner A");
    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, tokenA]) {
      assert.equal(finalStoredSession.includes(secret), false, "the B browser session does not keep owner A's password or access token");
    }

    console.log("PASS: real-API jars acceptance — owner A created a fixed jar through the real sheet (one POST) at 375 px, edited December to 150,000 VND (one PUT for 2026-12), reloaded, changed to 2027-01 through the real month selector where the server copied December's 150,000 VND, edited only January to 25% (one PUT for 2027-01) without mutating December, reloaded both deep links with API/read-only-SQL readback, then seeded a 30,000 VND December linked expense, a 200,000 VND January income and a 50,000 VND January linked expense through supported APIs and proved the real cumulative selector/report to January (80,000 VND spend, 200,000 VND allocation, December/January breakdown, no-carryover copy) and to December (30,000 VND with no January amounts) with API/read-only-SQL agreement; checked both month views, the cumulative card and action reachability at 1440 px with no overflow, and proved owner-B fresh-session no-read/no-write isolation with Bearer separation; no token/password in URLs, console or captured API output.");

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
