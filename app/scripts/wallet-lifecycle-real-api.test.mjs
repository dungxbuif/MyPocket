// Disposable REAL-API wallet lifecycle acceptance.
//
// Companion to wallet-detail-real-api.test.mjs, closing the matrix gap that
// read "full wallet creation and aggregate inclusion UI lifecycle open". Owners are NOT seeded with
// wallets: all wallets are created through the actual WalletManagementPanel
// create sheet in headless Chromium, and an excluded ("Không tính vào tổng",
// i.e. excluded from the aggregate) goal wallet is included in the total
// through the real edit sheet.
//
// It does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, builds and runs the
//    real Go migration binary and the real Go API.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Starts owner A with zero wallets and proves the empty state.
// 4. Proves client-side negative validation: a goal draft without a target
//    cannot be saved and issues no POST.
// 5. Creates basic, goal and credit wallets through the real create sheet,
//    including goal target/date/notification and credit limit/statement-day/
//    payment-day metadata. Goal is created excluded from totals.
// 6. Verifies every create with the real API and read-only SQL (type, opening
//    balance, is_in_total, target/limit metadata). No SQL writes are used.
// 7. Activates the excluded goal wallet through the real edit sheet, asserting
//    exactly one PATCH /wallets/{id}, the PATCH body, the aggregate total before
//    and after, and API/SQL readback.
// 8. Seeds one supported transaction through the transaction API (not SQL),
//    then proves the UI delete conflict: DELETE answers a real 409
//    WALLET_NOT_EMPTY, the sheet shows the error, and API/SQL keep the wallet
//    and its ledger row.
// 9. Confirms list/detail/scoped-ledger navigation and full reloads for the
//    wallets created through the UI, plus 375 px and desktop layout.
// 10. Proves owner B sees an empty list, cannot deep-link or read owner A's
//     wallets, uses only B's Bearer, and leaves SQL with no B rows.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/wallet-lifecycle-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>wallet lifecycle real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:wallet-lifecycle-real-api'></script></body></html>`;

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
  clickRow(label) {
    const button = buttons().find((item) => {
      const labelAttr = item.getAttribute("aria-label") || "";
      return labelAttr.indexOf("Chi tiết") !== 0 && (item.textContent || "").indexOf(label) >= 0;
    });
    if (!button) throw new Error("row not found: " + label);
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
  setCheckbox(label, checked) {
    const element = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    if (!element) throw new Error("checkbox not found: " + label);
    if (element.checked !== Boolean(checked)) element.click();
    return element.checked;
  },
  checkboxChecked(label) {
    const element = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    return element ? element.checked : null;
  },
  disabledText(label) {
    const button = buttonByText(label);
    return button ? Boolean(button.disabled) : null;
  },
  totalRowText() {
    const button = buttons().find((item) => (item.innerText || "").replace(/\s+/g, " ").trim().indexOf("Tổng cộng") === 0);
    return button ? button.innerText : "";
  },
  detailLabels() {
    return Array.prototype.slice.call(document.querySelectorAll("button[aria-label^='Chi tiết ']"))
      .map((item) => item.getAttribute("aria-label"));
  },
  progressLabels() {
    return Array.prototype.slice.call(document.querySelectorAll('[role="progressbar"]'))
      .map((item) => item.getAttribute("aria-label"));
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
    name: "wallet-lifecycle-real-api-harness",
    resolveId(id) {
      if (id === "virtual:wallet-lifecycle-real-api") return "\0virtual:wallet-lifecycle-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:wallet-lifecycle-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname.startsWith("/account/") || pathname === "/transactions" || pathname.startsWith("/transactions?")) {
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

test("real-API wallet lifecycle acceptance: UI-created basic/goal/credit, include excluded wallet in total, list/detail/ledger reload, delete conflict, owner isolation, 375 px/desktop", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API wallet lifecycle E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_wallet_lifecycle_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `wallet-lifecycle-a-${suffix}@example.test`;
  const ownerEmailB = `wallet-lifecycle-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const basicWalletName = `Ví chi tiêu UI ${suffix}`;
  const goalWalletName = `Ví mục tiêu UI ${suffix}`;
  const creditWalletName = `Thẻ tín dụng UI ${suffix}`;
  const invalidGoalName = `Ví thiếu mục tiêu ${suffix}`;
  const categoryName = `Cà phê lifecycle ${suffix}`;
  const transactionNote = `ghi-chu-lifecycle-${suffix}`;
  const basicOpeningBalance = 500_000;
  const goalOpeningBalance = 2_000_000;
  const goalTarget = 10_000_000;
  const creditLimit = 30_000_000;
  const creditStatementDay = 15;
  const creditPaymentDueDay = 25;
  const transactionAmount = 25_000;
  const nowIso = new Date().toISOString();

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-wallet-lifecycle-real-api-"));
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
        SEED_USER_NAME: "Wallet Lifecycle Owner A",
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
    const ownerBSubject = `wallet-lifecycle-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Wallet Lifecycle Owner B")}`;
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

    // Owner A starts empty: the whole lifecycle below is UI-driven.
    const emptyWallets = await apiA("/wallets");
    assert.equal(emptyWallets.status, 200);
    assert.deepEqual(emptyWallets.json.data, [], "owner A starts with no wallets");
    const emptyTransactions = await apiA("/transactions");
    assert.equal(emptyTransactions.status, 200);
    assert.deepEqual(emptyTransactions.json.data, [], "owner A starts with no ledger rows");

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const walletRows = (ownerID) => sqlRows(`SELECT id, type, opening_balance, is_in_total, coalesce(target_amount, 0), coalesce(credit_limit, 0), coalesce(statement_day, 0), coalesce(payment_due_day, 0) FROM wallets WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at, id`);
    const walletCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM wallets WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const transactionCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    assert.equal(await walletCount(ownerA.id), 0, "SQL confirms owner A starts with no wallets");
    assert.equal(await walletCount(ownerB.id), 0, "SQL confirms owner B has no wallets");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-wallet-lifecycle-real-api-chrome-"));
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
    const detailLabels = () => evaluate("window.__h.detailLabels()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");
    const totalRowText = () => evaluate("window.__h.totalRowText()");
    const setField = (label, value) => evaluate(`window.__h.setField(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const getField = (label) => evaluate(`window.__h.getField(${JSON.stringify(label)})`);
    const setCheckbox = (label, checked) => evaluate(`window.__h.setCheckbox(${JSON.stringify(label)}, ${checked})`);
    const checkboxChecked = (label) => evaluate(`window.__h.checkboxChecked(${JSON.stringify(label)})`);
    const disabledText = (label) => evaluate(`window.__h.disabledText(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const clickRow = (label) => evaluate(`window.__h.clickRow(${JSON.stringify(label)})`);
    const progressLabels = () => evaluate("window.__h.progressLabels()");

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
    // Phase 1 — owner A starts with the real empty list and add action.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate("/account/wallets");
    await waitForBody("Chọn Ví");
    await waitForBody("Chưa có ví.");
    await waitForBody("Thêm ví");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    assert.deepEqual(await detailLabels(), [], "the empty list has no detail actions");
    assert.equal((await totalRowText()).includes("0 đ"), true, "the empty aggregate total is zero");
    await assertNoOverflow("375 px empty wallet list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A empty wallet list");

    // ------------------------------------------------------------------
    // Phase 2 — negative client validation: a goal draft without a target
    // cannot save and issues no POST. Cancel discards it.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm ví");
    await waitForBody("Thêm Ví");
    await waitForField("Tên ví");
    await setField("Tên ví", invalidGoalName);
    await setField("Loại ví", "goal");
    await waitForField("Mục tiêu tiết kiệm (VND)");
    assert.equal(await disabledText("Lưu"), true, "a goal draft without a target keeps the create save disabled");
    await clickText("Hủy");
    await waitForNoBody("Thêm Ví");
    assert.equal(
      networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/wallets").length,
      0,
      "the invalid goal draft issued no wallet POST",
    );
    assert.equal(await walletCount(ownerA.id), 0, "SQL still shows no wallets after the invalid draft");

    // ------------------------------------------------------------------
    // Phase 3 — create a basic wallet through the real WalletManagementPanel.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm ví");
    await waitForBody("Thêm Ví");
    await setField("Tên ví", basicWalletName);
    await setField("Số tiền hiện có", String(basicOpeningBalance));
    assert.equal(await disabledText("Lưu"), false, "the basic draft becomes saveable");
    await clickText("Lưu");
    await waitForBody(basicWalletName);
    await waitForNoBody("Thêm Ví");
    const basicCreates = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/wallets");
    assert.equal(basicCreates.length, 1, "the basic create used exactly one wallet POST");
    assert.equal(basicCreates[0].headers.authorization, `Bearer ${tokenA}`, "the basic create uses owner A's Bearer");
    const basicBody = JSON.parse(basicCreates[0].postData || "{}");
    assert.deepEqual(basicBody, { name: basicWalletName, type: "basic", opening_balance: basicOpeningBalance, is_in_total: true }, "the basic create body carries the UI draft");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A basic create");

    const walletsAfterBasic = await apiA("/wallets");
    assert.equal(walletsAfterBasic.status, 200);
    const basicWallet = walletsAfterBasic.json.data.find((wallet) => wallet.name === basicWalletName);
    assert.ok(basicWallet, "the real API returns the UI-created basic wallet");
    assert.match(basicWallet.id, UUID_RE, "the UI-created basic wallet has a UUID");
    assert.equal(basicWallet.type, "basic");
    assert.equal(basicWallet.opening_balance, basicOpeningBalance);
    assert.equal(basicWallet.current_balance, basicOpeningBalance);
    assert.equal(basicWallet.is_in_total, true);
    assert.deepEqual(await walletRows(ownerA.id), [[basicWallet.id, "basic", String(basicOpeningBalance), "t", "0", "0", "0", "0"]], "SQL confirms the UI-created basic wallet");

    // ------------------------------------------------------------------
    // Phase 4 — create a goal wallet excluded from totals (dormant in the
    // aggregate) with target/date/notification metadata through the UI.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm ví");
    await waitForBody("Thêm Ví");
    await setField("Tên ví", goalWalletName);
    await setField("Loại ví", "goal");
    await waitForField("Mục tiêu tiết kiệm (VND)");
    await setField("Mục tiêu tiết kiệm (VND)", String(goalTarget));
    await setField("Số tiền ban đầu", String(goalOpeningBalance));
    await setField("Ngày kết thúc", "2027-06-30");
    await setCheckbox("Bật thông báo tiến độ", true);
    await setCheckbox("Không tính vào tổng", true);
    assert.equal(await checkboxChecked("Không tính vào tổng"), true, "the goal draft is excluded from totals");
    assert.equal(await disabledText("Lưu"), false, "the complete goal draft is saveable");
    await clickText("Lưu");
    await waitForBody(goalWalletName);
    await waitForNoBody("Thêm Ví");
    const goalCreates = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/wallets");
    assert.equal(goalCreates.length, 1, "the goal create used exactly one wallet POST");
    const goalBody = JSON.parse(goalCreates[0].postData || "{}");
    assert.equal(goalBody.type, "goal");
    assert.equal(goalBody.opening_balance, goalOpeningBalance);
    assert.equal(goalBody.target_amount, goalTarget);
    assert.equal(goalBody.target_date, "2027-06-30");
    assert.equal(goalBody.is_in_total, false);
    assert.equal(goalBody.goal_notifications_enabled, true);

    const walletsAfterGoal = await apiA("/wallets");
    const goalWallet = walletsAfterGoal.json.data.find((wallet) => wallet.name === goalWalletName);
    assert.ok(goalWallet, "the real API returns the UI-created goal wallet");
    assert.equal(goalWallet.type, "goal");
    assert.equal(goalWallet.opening_balance, goalOpeningBalance);
    assert.equal(goalWallet.target_amount, goalTarget);
    assert.equal(goalWallet.target_date, "2027-06-30");
    assert.equal(goalWallet.is_in_total, false);
    assert.equal(goalWallet.goal_notifications_enabled, true);

    // ------------------------------------------------------------------
    // Phase 5 — create a credit wallet with limit/cycle metadata via the UI.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Thêm ví");
    await waitForBody("Thêm Ví");
    await setField("Tên ví", creditWalletName);
    await setField("Loại ví", "credit");
    await waitForField("Hạn mức tín dụng (VND)");
    await setField("Hạn mức tín dụng (VND)", String(creditLimit));
    await setField("Ngày sao kê", String(creditStatementDay));
    await setField("Ngày đến hạn", String(creditPaymentDueDay));
    assert.equal(await disabledText("Lưu"), false, "the complete credit draft is saveable");
    await clickText("Lưu");
    await waitForBody(creditWalletName);
    await waitForNoBody("Thêm Ví");
    const creditCreates = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/wallets");
    assert.equal(creditCreates.length, 1, "the credit create used exactly one wallet POST");
    const creditBody = JSON.parse(creditCreates[0].postData || "{}");
    assert.equal(creditBody.type, "credit");
    assert.equal(creditBody.credit_limit, creditLimit);
    assert.equal(creditBody.statement_day, creditStatementDay);
    assert.equal(creditBody.payment_due_day, creditPaymentDueDay);
    assert.equal(creditBody.is_in_total, true);

    const walletsAfterCredit = await apiA("/wallets");
    const creditWallet = walletsAfterCredit.json.data.find((wallet) => wallet.name === creditWalletName);
    assert.ok(creditWallet, "the real API returns the UI-created credit wallet");
    assert.equal(creditWallet.type, "credit");
    assert.equal(creditWallet.credit_limit, creditLimit);
    assert.equal(creditWallet.statement_day, creditStatementDay);
    assert.equal(creditWallet.payment_due_day, creditPaymentDueDay);
    assert.equal(creditWallet.available_credit, creditLimit);
    assert.equal(walletsAfterCredit.json.data.length, 3, "the real API lists exactly the three UI-created wallets");

    assert.deepEqual(
      await walletRows(ownerA.id),
      [
        [basicWallet.id, "basic", String(basicOpeningBalance), "t", "0", "0", "0", "0"],
        [goalWallet.id, "goal", String(goalOpeningBalance), "f", String(goalTarget), "0", "0", "0"],
        [creditWallet.id, "credit", "0", "t", "0", String(creditLimit), String(creditStatementDay), String(creditPaymentDueDay)],
      ],
      "SQL confirms the three UI-created wallets and their type metadata",
    );

    // ------------------------------------------------------------------
    // Phase 6 — the UI list shows the included/excluded groups and the
    // aggregate counts only is_in_total wallets.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await waitForBody(goalWalletName);
    {
      const body = await text();
      assert.ok(body.includes("TÍNH VÀO TỔNG"), "the list shows the included-total group");
      assert.ok(body.includes("KHÔNG TÍNH VÀO TỔNG"), "the list shows the excluded/dormant group");
      assert.ok((await totalRowText()).includes("500.000 đ"), "the aggregate excludes the dormant goal wallet");
      assert.deepEqual(
        (await detailLabels()).sort(),
        [`Chi tiết ${basicWalletName}`, `Chi tiết ${goalWalletName}`, `Chi tiết ${creditWalletName}`].sort(),
        "every UI-created wallet exposes its own detail action",
      );
      assert.equal(body.includes("Thêm ví"), true, "the add action remains available with a populated list");
    }
    await assertNoOverflow("375 px populated wallet list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A populated wallet list");

    // ------------------------------------------------------------------
    // Phase 7 — activate the excluded (dormant) goal wallet into the total
    // through the real edit sheet. Exactly one PATCH, API/SQL readback.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickText("Sửa");
    await waitForBody("Xong");
    await clickRow(goalWalletName);
    await waitForBody("Sửa ví");
    await waitForField("Tên ví");
    assert.equal(await getField("Tên ví"), goalWalletName, "the edit sheet is bound to the UI-created goal wallet");
    assert.equal(await checkboxChecked("Tính vào tổng số dư"), false, "the dormant goal starts excluded from totals");
    await setCheckbox("Tính vào tổng số dư", true);
    assert.equal(await checkboxChecked("Tính vào tổng số dư"), true, "the edit sheet activates the wallet into totals");
    await clickText("Lưu ví");
    await waitForNoBody("Sửa ví");
    await waitFor(async () => (await totalRowText()).includes("2.500.000 đ"), "the activated aggregate total", 30_000);
    const activationPatches = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `/api/v1/wallets/${goalWallet.id}`);
    assert.equal(activationPatches.length, 1, "activation used exactly one wallet PATCH");
    assert.equal(activationPatches[0].headers.authorization, `Bearer ${tokenA}`, "activation uses owner A's Bearer");
    const activationBody = JSON.parse(activationPatches[0].postData || "{}");
    assert.equal(activationBody.is_in_total, true, "the activation PATCH carries is_in_total=true");
    assert.equal(activationBody.type, "goal", "the activation PATCH keeps the immutable wallet type");
    assert.equal(activationBody.target_amount, goalTarget, "the activation PATCH keeps the goal target");
    assert.equal(activationBody.name, goalWalletName, "the activation PATCH keeps the wallet name");
    const activatedListText = await text();
    assert.equal(activatedListText.includes("KHÔNG TÍNH VÀO TỔNG"), false, "the activated list no longer has an excluded group");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A goal activation");

    const walletsAfterActivation = await apiA("/wallets");
    const activatedGoal = walletsAfterActivation.json.data.find((wallet) => wallet.id === goalWallet.id);
    assert.equal(activatedGoal.is_in_total, true, "the real API reflects the activated goal wallet");
    assert.equal(activatedGoal.current_balance, goalOpeningBalance, "activation did not change the goal balance");
    assert.equal(activatedGoal.target_amount, goalTarget, "activation did not change the goal target");
    assert.equal((await walletRows(ownerA.id)).find((row) => row[0] === goalWallet.id)?.[3], "t", "SQL confirms the activated goal is_in_total=true");
    await clickText("Xong");
    await waitForBody("Sửa");

    // ------------------------------------------------------------------
    // Phase 8 — one supported ledger row through the transaction API (no SQL
    // write), then a real UI delete conflict: a non-empty wallet answers 409
    // and must survive with its ledger row.
    // ------------------------------------------------------------------
    const categoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [basicWallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `expense category creation failed with HTTP ${categoryResponse.status}`);
    const category = categoryResponse.json.data;
    const transactionResponse = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: basicWallet.id,
        category_id: category.id,
        type: "expense",
        amount: transactionAmount,
        occurred_at: nowIso,
        note: transactionNote,
        included_in_reports: true,
      },
    });
    assert.equal(transactionResponse.status, 201, `ledger row creation failed with HTTP ${transactionResponse.status}`);
    const transaction = transactionResponse.json.data;
    assert.equal(transaction.wallet_id, basicWallet.id);
    assert.equal(transaction.amount, transactionAmount);
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms one supported ledger row");

    await navigate("/account/wallets");
    await waitForBody(basicWalletName);
    await waitFor(async () => (await text()).includes("475.000 đ"), "the list to show the post-transaction basic balance", 30_000);
    await clickText("Sửa");
    await waitForBody("Xong");
    await clickRow(basicWalletName);
    await waitForBody("Sửa ví");
    await waitForBody("Xóa ví");
    marker = networkRequests.length;
    dialogs.length = 0;
    await clickText("Xóa ví");
    await waitFor(async () => dialogs.length > 0, "the delete confirmation dialog", 15_000);
    assert.ok(dialogs[0].includes("1 giao dịch"), "the delete confirmation names the retained ledger row");
    const deleteRequests = networkRequests.slice(marker).filter((request) => request.method === "DELETE" && pathnameOf(request.url) === `/api/v1/wallets/${basicWallet.id}`);
    assert.equal(deleteRequests.length, 1, "the conflict attempt used exactly one wallet DELETE");
    assert.equal(deleteRequests[0].headers.authorization, `Bearer ${tokenA}`, "the delete conflict uses owner A's Bearer");
    const deleteResponse = await waitFor(() => responseFor(deleteRequests[0].requestId), "the real DELETE response", 20_000)
      .then(() => responseFor(deleteRequests[0].requestId));
    assert.ok(deleteResponse, "the real DELETE received a response");
    assert.equal(deleteResponse.status, 409, "the real API refuses to delete a non-empty wallet with HTTP 409");
    await waitForBody("Không thể lưu thay đổi. Vui lòng thử lại.", 20_000);
    const afterConflict = await text();
    assert.ok(afterConflict.includes(basicWalletName), "the conflict error keeps the wallet in the edit sheet");
    assert.equal(await walletCount(ownerA.id), 3, "SQL confirms the refused delete kept all three wallets");
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms the refused delete kept the ledger row");
    const basicAfterConflict = (await apiA("/wallets")).json.data.find((wallet) => wallet.id === basicWallet.id);
    assert.ok(basicAfterConflict, "the real API still returns the non-empty wallet");
    assert.equal(basicAfterConflict.current_balance, basicOpeningBalance - transactionAmount, "the real API keeps the post-transaction balance");
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A delete conflict");
    await clickAria("Đóng");
    await waitForNoBody("Sửa ví");
    await clickText("Xong");
    await waitForBody("Sửa");
    await waitForBody(basicWalletName);

    // ------------------------------------------------------------------
    // Phase 9 — full reload keeps UI-created wallets and the activated
    // aggregate; the main row opens the scoped ledger and the separate
    // Chi tiết action opens the typed detail route.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate("/account/wallets");
    await waitForBody(basicWalletName);
    await waitForBody(goalWalletName);
    await waitForBody(creditWalletName);
    assert.ok((await totalRowText()).includes("2.475.000 đ"), "the reloaded aggregate includes the activated goal and the ledger expense");
    await assertNoOverflow("375 px reloaded wallet list", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded wallet list");

    marker = networkRequests.length;
    await clickRow(basicWalletName);
    await waitFor(async () => (await pathValue()) === `/transactions?wallet_id=${basicWallet.id}`, "the basic scoped ledger route from the main row", 20_000);
    await waitForBody(transactionNote);
    await waitForBody(categoryName);
    const scopedBody = await text();
    assert.equal(scopedBody.includes("Chưa có giao dịch."), false, "the scoped basic ledger shows its real row, not the empty state");
    await assertNoOverflow("375 px scoped basic ledger", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A scoped basic ledger");

    await navigate("/account/wallets");
    await waitForBody(goalWalletName);
    await clickRow(goalWalletName);
    await waitFor(async () => (await pathValue()) === `/transactions?wallet_id=${goalWallet.id}`, "the goal scoped ledger route", 20_000);
    await waitForBody("Chưa có giao dịch.");
    assert.equal((await text()).includes(transactionNote), false, "the goal scoped ledger does not show the basic row");
    await assertNoOverflow("375 px scoped goal ledger empty state", 375);

    marker = networkRequests.length;
    await navigate("/account/wallets");
    await waitForBody(basicWalletName);
    await clickAria(`Chi tiết ${basicWalletName}`);
    await waitFor(async () => (await pathValue()) === `/account/wallets/${basicWallet.id}`, "the basic detail route from Chi tiết", 20_000);
    await waitForBody("Số dư hiện tại");
    await waitForBody(transactionNote);
    let detailBody = await text();
    assert.ok(detailBody.includes(basicWalletName), "the basic detail paints the UI-created wallet name");
    assert.ok(detailBody.includes("475.000 đ"), "the basic detail paints the real post-transaction balance");
    await assertNoOverflow("375 px basic detail", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A basic detail");

    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody("Số dư hiện tại");
    await waitForBody(transactionNote);
    assert.equal(await pathValue(), `/account/wallets/${basicWallet.id}`, "the basic detail deep link survives a full reload");

    marker = networkRequests.length;
    await navigate(`/account/wallets/${goalWallet.id}`);
    await waitForBody("CẦN THÊM");
    await waitForBody("Mục tiêu");
    detailBody = await text();
    assert.ok(detailBody.includes(goalWalletName), "the goal detail paints the UI-created wallet name");
    assert.ok(detailBody.includes("2.000.000 đ"), "the goal detail paints the real current balance");
    assert.ok((await progressLabels()).includes("Tiến độ tiết kiệm"), "the goal detail paints its progress");
    await assertNoOverflow("375 px goal detail", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A goal detail");
    await navigate(`/account/wallets/${goalWallet.id}`);
    await waitForBody("CẦN THÊM");
    assert.equal(await pathValue(), `/account/wallets/${goalWallet.id}`, "the goal detail deep link survives a full reload");

    marker = networkRequests.length;
    await navigate(`/account/wallets/${creditWallet.id}`);
    await waitForBody("Dư nợ hiện tại");
    await waitForBody("Còn khả dụng");
    await waitForBody("Chưa có giao dịch tín dụng.");
    detailBody = await text();
    assert.ok(detailBody.includes(creditWalletName), "the credit detail paints the UI-created wallet name");
    assert.ok(detailBody.includes("30.000.000 đ"), "the credit detail paints the real available credit");
    assert.ok(detailBody.includes("Thêm giao dịch") && detailBody.includes("Thanh toán thẻ"), "the credit actions stay available");
    await assertNoOverflow("375 px credit detail", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A credit detail");
    await navigate(`/account/wallets/${creditWallet.id}`);
    await waitForBody("Dư nợ hiện tại");
    assert.equal(await pathValue(), `/account/wallets/${creditWallet.id}`, "the credit detail deep link survives a full reload");

    // ------------------------------------------------------------------
    // Phase 10 — desktop layout for the UI-created list and details.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await navigate("/account/wallets");
    await waitForBody(creditWalletName);
    await assertNoOverflow("desktop wallet list", 1280);
    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody(transactionNote);
    await assertNoOverflow("desktop basic detail", 1280);
    await navigate(`/account/wallets/${goalWallet.id}`);
    await waitForBody("CẦN THÊM");
    await assertNoOverflow("desktop goal detail", 1280);
    await navigate(`/account/wallets/${creditWallet.id}`);
    await waitForBody("Dư nợ hiện tại");
    await assertNoOverflow("desktop credit detail", 1280);

    // ------------------------------------------------------------------
    // Phase 11 — owner B sees an empty owner-scoped list and no owner-A read,
    // even by direct link. B's Bearer only; SQL keeps B empty.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate("/account/wallets");
    await waitForBody("Chưa có ví.");
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    let ownerBBody = await text();
    for (const leaked of [basicWalletName, goalWalletName, creditWalletName, categoryName, transactionNote]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's list must not paint owner A's value "${leaked}"`);
    }
    assert.deepEqual(await detailLabels(), [], "owner B's empty list has no owner-A detail actions");
    await assertNoOverflow("375 px owner B wallet list", 375);
    let ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's list issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B wallet list");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's list never reuses owner A's Bearer");

    const bWallets = await apiB("/wallets");
    assert.equal(bWallets.status, 200);
    assert.deepEqual(bWallets.json.data, [], "owner B's real API list is empty");
    const bTransactions = await apiB("/transactions");
    assert.equal(bTransactions.status, 200);
    assert.deepEqual(bTransactions.json.data, [], "owner B's real API ledger is empty");
    const bDeleteA = await apiB(`/wallets/${basicWallet.id}`, { method: "DELETE" });
    assert.equal(bDeleteA.status, 404, "owner B cannot delete owner A's wallet");
    assert.equal(await walletCount(ownerA.id), 3, "SQL confirms owner B's cross-owner delete wrote nothing");
    assert.equal(await walletCount(ownerB.id), 0, "SQL confirms owner B still has no wallets");

    marker = networkRequests.length;
    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody("Ví này không khả dụng cho tài khoản hiện tại.", 60_000);
    ownerBBody = await text();
    for (const leaked of [basicWalletName, goalWalletName, creditWalletName, categoryName, transactionNote, "Số dư hiện tại", "Dư nợ hiện tại"]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's direct link must not paint owner A's value "${leaked}"`);
    }
    assert.ok(ownerBBody.includes("Chọn ví"), "owner B's unavailable state offers back");
    await assertNoOverflow("375 px owner B direct link", 375);
    ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's direct link issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B direct link");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's direct link never reuses owner A's Bearer");

    // ------------------------------------------------------------------
    // Phase 12 — final traffic, console and read-only SQL audit.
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

    assert.deepEqual(
      (await walletRows(ownerA.id)).map((row) => [row[1], row[3]]),
      [["basic", "t"], ["goal", "t"], ["credit", "t"]],
      "SQL confirms the final UI-created owner-A wallet set with the activated goal",
    );
    assert.deepEqual(await walletRows(ownerB.id), [], "SQL confirms owner B still has no wallets");
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms the UI lifecycle did not add ledger rows");
    assert.equal(await transactionCount(ownerB.id), 0, "SQL confirms owner B never gained a ledger row");
    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, "mpa_"]) {
      assert.equal(finalStoredSession.includes(secret), false, "browser storage does not keep a password or device secret");
    }

    console.log("PASS: real-API wallet lifecycle acceptance — empty state, invalid draft without POST, basic/goal/credit created through the real WalletManagementPanel UI, API/SQL readback, excluded goal included in the aggregate with one PATCH, non-empty delete 409 retaining wallet+ledger, list/detail/scoped-ledger navigation and reloads, owner-B isolation with no cross-owner reads, and 375 px/desktop no-overflow.");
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
