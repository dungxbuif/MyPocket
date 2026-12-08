// Disposable REAL-API budgets acceptance.
//
// Proves the existing web Budgets page (app/src/atomic/organisms/BudgetsPanel.tsx)
// against the real Go API, a uniquely named disposable PostgreSQL database and
// a disposable local Redis. Budgets are NOT seeded: every create/edit happens
// through the real BudgetEditorForm in headless Chromium. The only non-form
// mutations are supported public API calls for the wallet/category/transaction
// fixtures; SQL stays read-only.
//
// It does not stub HTTP. It:
// 1. Builds and runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. At 375 px, proves owner A starts empty, creates a budget through the form,
//    survives a full reload/deep link, edits name/limit with exactly one PATCH,
//    reloads and sees the edited values.
// 4. Seeds one expense transaction through the transaction API, then proves the
//    API-computed spent amount and remaining money in the UI match the API.
// 5. At 1440 px, creates a second (wallet-scoped) budget, reloads, edits it with
//    exactly one PATCH, reloads and sees the edited values. It also asserts the
//    first budget's spent figure now derives from the seeded ledger row.
// 6. Proves owner B sees an empty list, cannot read or PATCH owner A's budget,
//    and every browser request after the owner switch uses B's Bearer.
// 7. Checks no horizontal overflow and no console errors at both widths.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/budgets-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>budgets real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:budgets-real-api'></script></body></html>`;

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
  clickBudgetAction(name, label) {
    const button = buttons().find((item) => {
      if ((item.textContent || "").trim() !== label) return false;
      return ((item.parentElement && item.parentElement.innerText) || "").includes(name);
    });
    if (!button) throw new Error("budget action not found: " + name + " / " + label);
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
  disabledText(label) {
    const button = buttonByText(label);
    return button ? Boolean(button.disabled) : null;
  },
  progressLabels() {
    return Array.prototype.slice.call(document.querySelectorAll('[role="progressbar"]'))
      .map((item) => item.getAttribute("aria-label"));
  },
  summaryGauge() {
    const gauge = document.querySelector('[data-testid="budget-summary-gauge"]');
    if (!gauge) return null;
    const title = gauge.querySelector("title");
    return title ? (title.textContent || "") : "";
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
    name: "budgets-real-api-harness",
    resolveId(id) {
      if (id === "virtual:budgets-real-api") return "\0virtual:budgets-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:budgets-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/budgets" || pathname === "/account/budgets") {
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

test("real-API budgets acceptance: form create, full reload, one-PATCH edit, API-computed spent, owner isolation, 375 px/1440 px", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API budgets E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_budgets_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `budgets-a-${suffix}@example.test`;
  const ownerEmailB = `budgets-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const walletName = `Ví ngân sách UI ${suffix}`;
  const categoryName = `Cà phê ngân sách ${suffix}`;
  const budgetOneName = `Ngân sách một ${suffix}`;
  const budgetOneEditedName = `Ngân sách một đã sửa ${suffix}`;
  const budgetTwoName = `Ngân sách hai ${suffix}`;
  const budgetTwoEditedName = `Ngân sách hai đã sửa ${suffix}`;
  const budgetOneLimit = 5_000_000;
  const budgetOneEditedLimit = 6_500_000;
  const budgetTwoLimit = 3_000_000;
  const budgetTwoEditedLimit = 3_750_000;
  const transactionAmount = 1_250_000;
  const transactionNote = `ghi-chu-ngan-sach-${suffix}`;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-budgets-real-api-"));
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

    const apiEnv = {
      ...process.env,
      DATABASE_URL: databaseURL,
      REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
      APP_ENV: "development",
      JWT_SECRET: jwtSecret,
      OAUTH_FIXTURE_MODE: "true",
    };
    const apiPort = await freePort();
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const apiLogs = { main: "" };
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...apiEnv,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Budgets Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProcess.stderr.on("data", (chunk) => { apiLogs.main = (apiLogs.main + chunk.toString()).slice(-4000); });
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
    const ownerBSubject = `budgets-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Budgets Owner B")}`;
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

    const emptyBudgetsA = await apiA("/budgets");
    assert.equal(emptyBudgetsA.status, 200);
    assert.deepEqual(emptyBudgetsA.json.data.items, [], "owner A starts with no budgets");
    assert.equal(emptyBudgetsA.json.data.limit_amount, 0);
    assert.equal(emptyBudgetsA.json.data.spent, 0);
    const emptyBudgetsB = await apiB("/budgets");
    assert.equal(emptyBudgetsB.status, 200);
    assert.deepEqual(emptyBudgetsB.json.data.items, [], "owner B starts with no budgets");

    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `wallet fixture creation failed with HTTP ${walletResponse.status}`);
    const wallet = walletResponse.json.data;
    assert.match(wallet.id, UUID_RE, "the fixture wallet has a UUID");

    const categoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `expense category fixture creation failed with HTTP ${categoryResponse.status}`);
    const category = categoryResponse.json.data;
    assert.match(category.id, UUID_RE, "the fixture category has a UUID");

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const budgetRows = (ownerID) => sqlRows(`SELECT id, owner_id, name, limit_amount, coalesce(wallet_id, ''), coalesce(category_id, ''), start_date::text, end_date::text FROM budgets WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY start_date, created_at, id`);
    const budgetRowFor = async (budgetID) => (await budgetRows(ownerA.id)).find((row) => row[0] === budgetID) ?? null;
    const budgetCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM budgets WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const transactionCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    assert.equal(await budgetCount(ownerA.id), 0, "SQL confirms owner A starts with no budgets");
    assert.equal(await budgetCount(ownerB.id), 0, "SQL confirms owner B has no budgets");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-budgets-real-api-chrome-"));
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
    const progressLabels = () => evaluate("window.__h.progressLabels()");
    const summaryGauge = () => evaluate("window.__h.summaryGauge()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");
    const setField = (label, value) => evaluate(`window.__h.setField(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const getField = (label) => evaluate(`window.__h.getField(${JSON.stringify(label)})`);
    const disabledText = (label) => evaluate(`window.__h.disabledText(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const clickBudgetAction = (name, label) => evaluate(`window.__h.clickBudgetAction(${JSON.stringify(name)}, ${JSON.stringify(label)})`);

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForField = (label, timeout = 20_000) => waitFor(async () => (await getField(label)) !== null, `the field ${label}`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      assert.equal(metrics.clientWidth, width, `${label}: the route lays out at a ${width} px client width`);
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
    const responseFor = (requestId) => networkResponses.find((response) => response.requestId === requestId);

    // ------------------------------------------------------------------
    // Phase 1 — owner A starts with the real empty list on /budgets.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody("Ngân sách");
    await waitForBody("Chưa có ngân sách.");
    await waitForBody("Thêm");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    assert.equal((await text()).includes("Các ngân sách đang chạy"), false, "the empty state has no summary card");
    await assertNoOverflow("375 px empty budgets list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A empty budgets list");

    // ------------------------------------------------------------------
    // Phase 2 — create the first budget through the real editor form at
    // 375 px. Default dates are the account-timezone current month.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm");
    await waitForBody("Thêm ngân sách");
    await waitForField("Tên ngân sách");
    await setField("Tên ngân sách", budgetOneName);
    await setField("Hạn mức", String(budgetOneLimit));
    assert.equal(await disabledText("Lưu"), false, "the complete budget draft becomes saveable");
    await clickText("Lưu");
    await waitForNoBody("Hủy");
    await waitForBody(budgetOneName);
    const createRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/budgets");
    assert.equal(createRequests.length, 1, "the budget create used exactly one budget POST");
    assert.equal(createRequests[0].headers.authorization, `Bearer ${tokenA}`, "the budget create uses owner A's Bearer");
    const createBody = JSON.parse(createRequests[0].postData || "{}");
    assert.equal(createBody.name, budgetOneName, "the create body carries the form name");
    assert.equal(createBody.limit_amount, budgetOneLimit, "the create body carries the form limit");
    assert.equal(createBody.wallet_id, null, "the default budget applies to all wallets");
    assert.equal(createBody.category_id, null, "the default budget applies to all expense groups");
    assert.match(createBody.start_date, /^\d{4}-\d{2}-\d{2}$/, "the create body carries a start date");
    assert.match(createBody.end_date, /^\d{4}-\d{2}-\d{2}$/, "the create body carries an end date");
    assert.ok(createBody.end_date >= createBody.start_date, "the create body has a non-empty date interval");

    const budgetsAfterCreate = await apiA("/budgets");
    assert.equal(budgetsAfterCreate.status, 200);
    const budgetOne = budgetsAfterCreate.json.data.items.find((budget) => budget.name === budgetOneName);
    assert.ok(budgetOne, "the real API returns the form-created budget");
    assert.match(budgetOne.id, UUID_RE, "the form-created budget has a UUID");
    assert.equal(budgetOne.owner_id, ownerA.id, "the API scopes the budget to owner A");
    assert.equal(budgetOne.limit_amount, budgetOneLimit);
    assert.equal(budgetOne.start_date, createBody.start_date, "the API persisted the form start date");
    assert.equal(budgetOne.end_date, createBody.end_date, "the API persisted the form end date");
    assert.equal(budgetOne.spent, 0, "the new budget has no spent amount yet");
    assert.equal(budgetOne.ended, false, "the current-month budget is active");
    assert.ok(budgetOne.days_remaining > 0, "the API computes active days remaining");
    assert.equal(budgetsAfterCreate.json.data.limit_amount, budgetOneLimit, "the summary limit is the active budget limit");
    assert.equal(budgetsAfterCreate.json.data.spent, 0, "the summary spent starts at zero");

    assert.deepEqual(
      await budgetRowFor(budgetOne.id),
      [budgetOne.id, ownerA.id, budgetOneName, String(budgetOneLimit), "", "", createBody.start_date, createBody.end_date],
      "SQL confirms the form-created budget row",
    );

    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody(budgetOneName);
    await waitForBody("Các ngân sách đang chạy");
    assert.ok((await text()).includes(`${formatVND(0)} / ${formatVND(budgetOneLimit)}`), "the reloaded row paints the API-computed zero spent and limit");
    assert.ok((await text()).includes("Đã chi"), "the reloaded summary paints the spent metric");
    assert.ok((await text()).includes(formatVND(budgetOneLimit)), "the reloaded summary paints the limit");
    assert.match(await summaryGauge(), /^Đã dùng: \d+%$/, "the summary budget gauge is present with its API-driven percent");
    await assertNoOverflow("375 px reloaded budget list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded budget list");

    // ------------------------------------------------------------------
    // Phase 3 — edit name and limit through the same form with exactly one
    // PATCH, then reload and see the edited values.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickBudgetAction(budgetOneName, "Sửa / Xóa");
    await waitForBody("Hủy");
    await waitForField("Tên ngân sách");
    assert.equal(await getField("Tên ngân sách"), budgetOneName, "the edit sheet is bound to the form-created budget");
    assert.equal(Number(String(await getField("Hạn mức")).replace(/\D/g, "")), budgetOneLimit, "the edit sheet is bound to the stored limit");
    await setField("Tên ngân sách", budgetOneEditedName);
    await setField("Hạn mức", String(budgetOneEditedLimit));
    assert.equal(await disabledText("Lưu"), false, "the edited budget draft stays saveable");
    await clickText("Lưu");
    await waitForNoBody("Hủy");
    await waitForBody(budgetOneEditedName);
    const editRequests = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `/api/v1/budgets/${budgetOne.id}`);
    assert.equal(editRequests.length, 1, "the budget edit used exactly one budget PATCH");
    assert.equal(editRequests[0].headers.authorization, `Bearer ${tokenA}`, "the budget edit uses owner A's Bearer");
    const editBody = JSON.parse(editRequests[0].postData || "{}");
    assert.equal(editBody.name, budgetOneEditedName, "the edit PATCH carries the edited name");
    assert.equal(editBody.limit_amount, budgetOneEditedLimit, "the edit PATCH carries the edited limit");
    assert.equal(editBody.wallet_id, null, "the edit PATCH keeps the all-wallet scope");
    assert.equal(editBody.category_id, null, "the edit PATCH keeps the all-group scope");
    assert.equal(editBody.start_date, createBody.start_date, "the edit PATCH keeps the start date");
    assert.equal(editBody.end_date, createBody.end_date, "the edit PATCH keeps the end date");

    const budgetsAfterEdit = await apiA("/budgets");
    const editedBudgetOne = budgetsAfterEdit.json.data.items.find((budget) => budget.id === budgetOne.id);
    assert.equal(editedBudgetOne.name, budgetOneEditedName, "the real API reflects the edited budget name");
    assert.equal(editedBudgetOne.limit_amount, budgetOneEditedLimit, "the real API reflects the edited budget limit");
    assert.equal(editedBudgetOne.spent, 0, "the edit did not invent a spent amount");
    assert.deepEqual(
      await budgetRowFor(budgetOne.id),
      [budgetOne.id, ownerA.id, budgetOneEditedName, String(budgetOneEditedLimit), "", "", createBody.start_date, createBody.end_date],
      "SQL confirms the one-PATCH budget edit",
    );

    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody(budgetOneEditedName);
    assert.ok((await text()).includes(`${formatVND(0)} / ${formatVND(budgetOneEditedLimit)}`), "the reloaded row paints the edited API limit");
    await assertNoOverflow("375 px edited budget list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A edited budget list");

    // ------------------------------------------------------------------
    // Phase 4 — seed one expense through the supported transaction API and
    // prove the UI spent/remaining figures against the API response.
    // ------------------------------------------------------------------
    const occurredAt = `${createBody.start_date}T12:00:00+07:00`;
    const transactionResponse = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: wallet.id,
        category_id: category.id,
        type: "expense",
        amount: transactionAmount,
        occurred_at: occurredAt,
        note: transactionNote,
        included_in_reports: true,
      },
    });
    assert.equal(transactionResponse.status, 201, `ledger row creation failed with HTTP ${transactionResponse.status}`);
    const transaction = transactionResponse.json.data;
    assert.equal(transaction.wallet_id, wallet.id);
    assert.equal(transaction.category_id, category.id);
    assert.equal(transaction.amount, transactionAmount);
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms one supported ledger row");

    const budgetsAfterSpend = await apiA("/budgets");
    assert.equal(budgetsAfterSpend.status, 200);
    const spentBudgetOne = budgetsAfterSpend.json.data.items.find((budget) => budget.id === budgetOne.id);
    assert.equal(spentBudgetOne.spent, transactionAmount, "the real API computes the budget spent from the transaction");
    assert.equal(budgetsAfterSpend.json.data.spent, transactionAmount, "the summary spent matches the deduplicated ledger row");
    assert.equal(budgetsAfterSpend.json.data.limit_amount, budgetOneEditedLimit, "the summary limit keeps the edited value");

    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody(budgetOneEditedName);
    await waitFor(async () => (await text()).includes(`${formatVND(transactionAmount)} / ${formatVND(budgetOneEditedLimit)}`), "the list to paint the API-computed spent amount", 30_000);
    assert.ok((await text()).includes(formatVND(transactionAmount)), "the UI paints the real API spent figure");
    assert.ok((await text()).includes(formatVND(budgetOneEditedLimit - transactionAmount)), "the UI paints the real API remaining figure");
    assert.match(await summaryGauge(), /^Đã dùng: \d+%$/, "the summary gauge remains present with real spent data");
    await assertNoOverflow("375 px budget list with real spent", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A budget list with real spent");
    assert.deepEqual(
      await budgetRowFor(budgetOne.id),
      [budgetOne.id, ownerA.id, budgetOneEditedName, String(budgetOneEditedLimit), "", "", createBody.start_date, createBody.end_date],
      "SQL confirms the transaction did not rewrite the budget row",
    );

    // ------------------------------------------------------------------
    // Phase 5 — 1440 px: create a second, wallet-scoped budget through the
    // form, reload, edit it with exactly one PATCH, reload.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody(budgetOneEditedName);
    await assertNoOverflow("1440 px budget list", 1440);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A desktop budget list");

    marker = networkRequests.length;
    await clickText("Thêm");
    await waitForBody("Thêm ngân sách");
    await waitForField("Tên ngân sách");
    await setField("Tên ngân sách", budgetTwoName);
    await setField("Hạn mức", String(budgetTwoLimit));
    await clickAria("Ví áp dụng");
    await waitForBody("Tổng cộng");
    await clickAria(walletName);
    await waitForBody(walletName);
    assert.equal(await disabledText("Lưu"), false, "the wallet-scoped budget draft becomes saveable");
    await clickText("Lưu");
    await waitForNoBody("Hủy");
    await waitForBody(budgetTwoName);
    const secondCreateRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/budgets");
    assert.equal(secondCreateRequests.length, 1, "the second budget create used exactly one budget POST");
    assert.equal(secondCreateRequests[0].headers.authorization, `Bearer ${tokenA}`, "the second budget create uses owner A's Bearer");
    const secondCreateBody = JSON.parse(secondCreateRequests[0].postData || "{}");
    assert.equal(secondCreateBody.name, budgetTwoName);
    assert.equal(secondCreateBody.limit_amount, budgetTwoLimit);
    assert.equal(secondCreateBody.wallet_id, wallet.id, "the picker scoped the second budget to the fixture wallet");
    assert.equal(secondCreateBody.category_id, null, "the second budget still covers all expense groups");

    const budgetsAfterSecondCreate = await apiA("/budgets");
    const budgetTwo = budgetsAfterSecondCreate.json.data.items.find((budget) => budget.name === budgetTwoName);
    assert.ok(budgetTwo, "the real API returns the second form-created budget");
    assert.match(budgetTwo.id, UUID_RE, "the second budget has a UUID");
    assert.equal(budgetTwo.wallet_id, wallet.id, "the real API persisted the wallet scope");
    assert.equal(budgetTwo.start_date, secondCreateBody.start_date);
    assert.equal(budgetTwo.end_date, secondCreateBody.end_date);
    assert.equal(budgetTwo.spent, transactionAmount, "the wallet-scoped budget derives spent from the seeded transaction");
    assert.equal(budgetsAfterSecondCreate.json.data.limit_amount, budgetOneEditedLimit + budgetTwoLimit, "the summary limit sums both active budgets");
    assert.equal(budgetsAfterSecondCreate.json.data.spent, transactionAmount, "the summary spent still deduplicates the single ledger row");
    assert.deepEqual(
      await budgetRowFor(budgetTwo.id),
      [budgetTwo.id, ownerA.id, budgetTwoName, String(budgetTwoLimit), wallet.id, "", secondCreateBody.start_date, secondCreateBody.end_date],
      "SQL confirms the wallet-scoped budget row",
    );

    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody(budgetTwoName);
    await waitFor(async () => (await text()).includes(`${formatVND(transactionAmount)} / ${formatVND(budgetTwoLimit)}`), "the second row to paint its API-computed spent", 30_000);
    assert.ok((await text()).includes(`${formatVND(transactionAmount)} / ${formatVND(budgetOneEditedLimit)}`), "the first row keeps its own API-computed spent");
    await assertNoOverflow("1440 px reloaded budget list", 1440);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A desktop reloaded budget list");

    marker = networkRequests.length;
    await clickBudgetAction(budgetTwoName, "Sửa / Xóa");
    await waitForBody("Hủy");
    await waitForField("Tên ngân sách");
    assert.equal(await getField("Tên ngân sách"), budgetTwoName, "the edit sheet is bound to the second budget");
    assert.equal(Number(String(await getField("Hạn mức")).replace(/\D/g, "")), budgetTwoLimit, "the second edit sheet is bound to the stored limit");
    await setField("Tên ngân sách", budgetTwoEditedName);
    await setField("Hạn mức", String(budgetTwoEditedLimit));
    await clickText("Lưu");
    await waitForNoBody("Hủy");
    await waitForBody(budgetTwoEditedName);
    const secondEditRequests = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `/api/v1/budgets/${budgetTwo.id}`);
    assert.equal(secondEditRequests.length, 1, "the second budget edit used exactly one budget PATCH");
    const secondEditBody = JSON.parse(secondEditRequests[0].postData || "{}");
    assert.equal(secondEditBody.name, budgetTwoEditedName);
    assert.equal(secondEditBody.limit_amount, budgetTwoEditedLimit);
    assert.equal(secondEditBody.wallet_id, wallet.id, "the second edit keeps the wallet scope");
    assert.equal(secondEditBody.category_id, null);
    assert.equal(secondEditBody.start_date, secondCreateBody.start_date);
    assert.equal(secondEditBody.end_date, secondCreateBody.end_date);

    const budgetsAfterSecondEdit = await apiA("/budgets");
    const editedBudgetTwo = budgetsAfterSecondEdit.json.data.items.find((budget) => budget.id === budgetTwo.id);
    assert.equal(editedBudgetTwo.name, budgetTwoEditedName, "the real API reflects the second edited name");
    assert.equal(editedBudgetTwo.limit_amount, budgetTwoEditedLimit, "the real API reflects the second edited limit");
    assert.equal(editedBudgetTwo.spent, transactionAmount, "the second edit kept the derived spent amount");
    assert.deepEqual(
      await budgetRowFor(budgetTwo.id),
      [budgetTwo.id, ownerA.id, budgetTwoEditedName, String(budgetTwoEditedLimit), wallet.id, "", secondCreateBody.start_date, secondCreateBody.end_date],
      "SQL confirms the second one-PATCH budget edit",
    );

    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody(budgetTwoEditedName);
    await waitFor(async () => (await text()).includes(`${formatVND(transactionAmount)} / ${formatVND(budgetTwoEditedLimit)}`), "the edited second row to paint its limit", 30_000);
    await assertNoOverflow("1440 px edited budget list", 1440);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A desktop edited budget list");
    assert.equal(await budgetCount(ownerA.id), 2, "SQL confirms owner A has exactly the two form-created budgets");

    // ------------------------------------------------------------------
    // Phase 6 — the compatibility route /account/budgets paints the same
    // server-persisted budgets after a full reload.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    marker = networkRequests.length;
    await navigate("/account/budgets");
    await waitForBody(budgetOneEditedName);
    await waitForBody(budgetTwoEditedName);
    await waitFor(async () => (await text()).includes(`${formatVND(transactionAmount)} / ${formatVND(budgetTwoEditedLimit)}`), "the compatibility route to paint the edited spent row", 30_000);
    await assertNoOverflow("375 px compatibility budget list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A compatibility budget list");

    // ------------------------------------------------------------------
    // Phase 7 — owner B sees an empty owner-scoped list and no owner-A read,
    // even through the compatibility route. B's Bearer only; SQL keeps B empty.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate("/budgets");
    await waitForBody("Chưa có ngân sách.");
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    let ownerBBody = await text();
    for (const leaked of [budgetOneName, budgetOneEditedName, budgetTwoName, budgetTwoEditedName, walletName, categoryName, transactionNote]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's list must not paint owner A's value "${leaked}"`);
    }
    assert.equal(await summaryGauge(), null, "owner B's empty list has no owner-A summary gauge");
    assert.equal((await progressLabels()).length, 0, "owner B's empty list has no owner-A budget progress bars");
    await assertNoOverflow("375 px owner B budget list", 375);
    let ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's list issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B budget list");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's list never reuses owner A's Bearer");

    const bBudgets = await apiB("/budgets");
    assert.equal(bBudgets.status, 200);
    assert.deepEqual(bBudgets.json.data.items, [], "owner B's real API budget list is empty");
    assert.equal(bBudgets.json.data.limit_amount, 0);
    assert.equal(bBudgets.json.data.spent, 0);
    const bPatchA = await apiB(`/budgets/${budgetOne.id}`, {
      method: "PATCH",
      body: { name: "owner-b-write", limit_amount: 1, wallet_id: null, category_id: null, start_date: createBody.start_date, end_date: createBody.end_date },
    });
    assert.equal(bPatchA.status, 404, "owner B cannot PATCH owner A's budget");
    assert.equal(await budgetCount(ownerA.id), 2, "SQL confirms owner B's cross-owner PATCH wrote nothing");
    assert.equal(await budgetCount(ownerB.id), 0, "SQL confirms owner B still has no budgets");

    marker = networkRequests.length;
    await navigate("/account/budgets");
    await waitForBody("Chưa có ngân sách.");
    ownerBBody = await text();
    for (const leaked of [budgetOneEditedName, budgetTwoEditedName, walletName, categoryName, transactionNote]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's compatibility route must not paint owner A's value "${leaked}"`);
    }
    await assertNoOverflow("375 px owner B compatibility budget list", 375);
    ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's compatibility route issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B compatibility budget list");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's compatibility route never reuses owner A's Bearer");

    // ------------------------------------------------------------------
    // Phase 8 — final traffic, console and read-only SQL audit.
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

    const finalRowsA = await budgetRows(ownerA.id);
    assert.deepEqual(
      finalRowsA.map((row) => [row[2], row[3]]),
      [[budgetOneEditedName, String(budgetOneEditedLimit)], [budgetTwoEditedName, String(budgetTwoEditedLimit)]],
      "SQL confirms the final owner-A form-created/edited budget set",
    );
    assert.deepEqual(await budgetRows(ownerB.id), [], "SQL confirms owner B still has no budgets");
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms the budgets lifecycle added no extra ledger rows");
    assert.equal(await transactionCount(ownerB.id), 0, "SQL confirms owner B never gained a ledger row");
    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, "mpa_", tokenA]) {
      assert.equal(finalStoredSession.includes(secret), false, "browser storage does not keep owner A's password or access token after the owner switch");
    }

    console.log("PASS: real-API budgets acceptance — owner A empty state, form create at 375 px, API/SQL readback, full reload deep links on /budgets and /account/budgets, one-PATCH name/limit edit plus reload, API-computed spent/remaining from a supported transaction, second wallet-scoped form create/edit/reload at 1440 px, owner-B empty list and 404 cross-owner PATCH with Bearer isolation, no horizontal overflow and no console errors.");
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



