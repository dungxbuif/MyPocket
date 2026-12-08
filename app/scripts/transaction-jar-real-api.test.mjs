// Disposable REAL-API manual transaction-jar acceptance.
//
// Proves the existing web Quick Add expense editor
// (app/src/atomic/organisms/QuickAddSheet.tsx) against the real Go API, a
// uniquely named disposable PostgreSQL database and a disposable local Redis.
// Wallet, categories and the December jar are created only through supported
// authenticated APIs; the linked expense and its jar-removal edit happen only
// through the real browser UI. SQL stays read-only; no production data,
// credentials or token logs are involved and HTTP is never stubbed.
//
// It:
// 1. Builds/runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth.
// 3. At 375 px, owner A opens the real root page, fills the real Quick Add
//    editor, selects the December jar and saves. The wall clock is pinned to an
//    account-local December instant, the browser timezone is the account
//    timezone, and the POST body/API/read-only SQL must carry the exact jar id.
//    The jar's derived monthly spent must rise by the amount.
// 4. Reloads `/transactions?wallet_id=...`, opens the real edit sheet and
//    proves the persisted jar is selected. At 1440 px the same reloaded edit
//    sheet exposes the selected jar option without horizontal overflow.
// 5. Removes the jar through the real edit sheet: exactly one PATCH with
//    `jar_id:null`, no second create, and API/read-only-SQL readback proves the
//    stored link is cleared and the jar monthly spent returns to zero.
// 6. Proves the UI hides/clears the jar field for income and the system
//    transfer-out category, that failed client validation keeps the draft and
//    issues no POST, and that the backend remains the final eligibility guard.
// 7. Loads owner B as a FRESH browser document (not a same-instance handoff):
//    B sees no A ledger/jar, B's cross-owner PATCH is a real 404, and every
//    post-switch browser request uses only B's Bearer.
//
// If local real-API prerequisites are unavailable the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords.
//
// Run from the app directory:
//   node --test scripts/transaction-jar-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>transaction jar real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:transaction-jar-real-api'></script></body></html>`;

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const storedSession = () => {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
};
const SESSION = window.__E2E_SESSION || storedSession();
if (!SESSION || !SESSION.token || !SESSION.user || !SESSION.user.id) throw new Error("missing injected E2E session");
localStorage.setItem(SESSION_KEY, JSON.stringify(SESSION));

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const dialogButtons = () => Array.prototype.slice.call(document.querySelectorAll("[role=dialog] button"));
const buttonByText = (list, label) => list.find((item) => (item.textContent || "").trim() === label);
const fieldElement = (label) => {
  const direct = document.querySelector("input[aria-label=" + JSON.stringify(label) + "], select[aria-label=" + JSON.stringify(label) + "], textarea[aria-label=" + JSON.stringify(label) + "]");
  if (direct) return direct;
  const owner = Array.prototype.slice.call(document.querySelectorAll("label")).find((item) => (item.innerText || "").trim().indexOf(label) === 0);
  return owner ? owner.querySelector("input, select, textarea") : null;
};

window.__h = {
  text() { return document.body.innerText; },
  path() { return location.pathname + location.search; },
  sessionOwner() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; } catch { return null; } },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  hasDialog(label) { return !!document.querySelector("[role=dialog][aria-label=" + JSON.stringify(label) + "]"); },
  clickAria(label) { const control = Array.prototype.slice.call(document.querySelectorAll("button, a, [role=button]")).find((item) => item.getAttribute("aria-label") === label); if (!control) throw new Error("aria control not found: " + label); control.click(); return true; },
  clickDialogAria(label) { const control = dialogButtons().find((item) => item.getAttribute("aria-label") === label); if (!control) throw new Error("dialog aria control not found: " + label); control.click(); return true; },
  clickDialogText(label) { const button = buttonByText(dialogButtons(), label); if (!button) throw new Error("dialog button not found: " + label); button.click(); return true; },
  clickRowContaining(needle) { const button = buttons().find((item) => !item.disabled && (item.textContent || "").includes(needle)); if (!button) throw new Error("row not found: " + needle); button.click(); return true; },
  setField(label, value) {
    const element = fieldElement(label);
    if (!element) throw new Error("field not found: " + label);
    if (element.tagName === "SELECT") {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return element.value;
  },
  getField(label) { const element = fieldElement(label); return element ? element.value : null; },
  hasField(label) { return Boolean(fieldElement(label)); },
  selectOptions(label) { const element = fieldElement(label); if (!element || element.tagName !== "SELECT") return []; return Array.prototype.slice.call(element.options).map((option) => ({ value: option.value, text: option.textContent || "", selected: option.selected })); },
  fieldState(label) { const element = fieldElement(label); if (!element) return { exists: false }; const rect = element.getBoundingClientRect(); return { exists: true, value: element.value, disabled: Boolean(element.disabled), width: rect.width, height: rect.height, left: rect.left, right: rect.right, horizontallyReachable: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth }; },
  ariaControlText(label) { const control = Array.prototype.slice.call(document.querySelectorAll("button, a, [role=button]")).find((item) => item.getAttribute("aria-label") === label); return control ? (control.textContent || "").trim() : null; },
  ariaDisabled(label) { const control = Array.prototype.slice.call(document.querySelectorAll("button, a, [role=button]")).find((item) => item.getAttribute("aria-label") === label); return control ? Boolean(control.disabled) : null; },
  buttonState(label) { const button = buttonByText(buttons(), label); if (!button) return { exists: false }; const rect = button.getBoundingClientRect(); return { exists: true, disabled: Boolean(button.disabled), width: rect.width, height: rect.height, left: rect.left, right: rect.right, horizontallyReachable: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth }; },
  overflow() { return { innerWidth: window.innerWidth, clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body ? document.body.scrollWidth : -1 }; },
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
  openCategoryPicker() { const selector = document.querySelector("button[aria-label='Nhóm']"); if (!selector) throw new Error("category selector not found"); selector.click(); return true; },
  categoryOptionExists(name) { const dialog = document.querySelector("[role=dialog][aria-label='Chọn nhóm']"); if (!dialog) return false; return Array.prototype.slice.call(dialog.querySelectorAll("button")).some((item) => (item.textContent || "").includes(name)); },
  clickCategory(name) { const dialog = document.querySelector("[role=dialog][aria-label='Chọn nhóm']"); if (!dialog) throw new Error("category dialog not found"); const button = Array.prototype.slice.call(dialog.querySelectorAll("button")).find((item) => (item.textContent || "").includes(name)); if (!button) throw new Error("category option not found: " + name); button.click(); return true; },
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "transaction-jar-real-api-harness",
    resolveId(id) {
      if (id === "virtual:transaction-jar-real-api") return "\0virtual:transaction-jar-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:transaction-jar-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        const isDocument = request.method === "GET"
          && !pathname.startsWith("/api/")
          && !pathname.startsWith("/src/")
          && !pathname.startsWith("/@")
          && !pathname.startsWith("/node_modules/")
          && !/\.[a-z0-9]+$/i.test(pathname);
        if (isDocument) {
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

test("real-API transaction-jar acceptance: UI create with selected jar, reload, 1440 px, one PATCH removal, eligibility, owner isolation", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API transaction-jar E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_txn_jar_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `txn-jar-a-${suffix}@example.test`;
  const ownerEmailB = `txn-jar-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";
  // 2026-12-08T03:00:00Z is 2026-12-08 10:00 in Asia/Ho_Chi_Minh: an
  // account-local December instant, so a UTC/account-timezone mix-up is caught.
  const fixedNow = "2026-12-08T03:00:00.000Z";
  const december = "2026-12";
  const amount = 45_000;
  const jarAllocation = 200_000;
  const jarName = `Hũ giao dịch API ${suffix}`;
  const categoryName = `Nhóm hũ E2E ${suffix}`;
  const incomeCategoryName = `Nhóm thu E2E ${suffix}`;
  const note = `Giao dịch gắn hũ ${suffix}`;
  const draftNote = `Bản nháp chưa lưu ${suffix}`;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-txn-jar-real-api-"));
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
        SEED_USER_NAME: "Transaction Jar Owner A",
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
    const ownerBSubject = `txn-jar-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Transaction Jar Owner B")}`;
    const loginBResponse = await httpJson(fixtureCallback);
    assert.equal(loginBResponse.status, 200, `the development fixture login for owner B failed with HTTP ${loginBResponse.status}`);
    assert.ok(typeof loginBResponse.json?.data?.token === "string" && loginBResponse.json.data.token.length > 0, "owner B got a real access token");
    const loginB = loginBResponse.json.data;
    const tokenA = loginA.token;
    const tokenB = loginB.token;
    const ownerA = loginA.user;
    const ownerB = loginB.user;
    assert.match(ownerA.id, UUID_RE, "owner A has a UUID");
    assert.match(ownerB.id, UUID_RE, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const transactionRows = (ownerID) => sqlRows(`SELECT id, coalesce(jar_id::text, ''), type, amount::text, coalesce(category_id::text, ''), included_in_reports::text FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at, id`);
    const transactionCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const jarSpentSQL = async (ownerID, jarID) => Number((await sqlRows(`SELECT coalesce(sum(amount), 0) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} AND jar_id = ${sqlLiteral(jarID)} AND type = 'expense' AND included_in_reports = true`))[0][0]);
    const jarCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM jars WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: `Ví giao dịch E2E ${suffix}`, type: "basic", opening_balance: 500_000, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed: ${walletResponse.text}`);
    const wallet = walletResponse.json.data;

    const categoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `synthetic expense category creation failed: ${categoryResponse.text}`);
    const category = categoryResponse.json.data;

    const incomeCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: incomeCategoryName, kind: "income", wallet_ids: [wallet.id], icon_key: "briefcase" },
    });
    assert.equal(incomeCategoryResponse.status, 201, `synthetic income category creation failed: ${incomeCategoryResponse.text}`);
    const incomeCategory = incomeCategoryResponse.json.data;

    const categoriesResponse = await apiA("/categories");
    assert.equal(categoriesResponse.status, 200, "owner A can list categories");
    const transferOutCategory = categoriesResponse.json.data.find((item) => item.system_key === "expense_transfer_out");
    assert.ok(transferOutCategory?.id, "the supported catalog exposes the system transfer-out category");

    const jarResponse = await apiA("/jars", {
      method: "POST",
      body: { month: december, name: jarName, allocation_mode: "fixed", allocation_amount: jarAllocation },
    });
    assert.equal(jarResponse.status, 201, `synthetic December jar creation failed: ${jarResponse.text}`);
    const jarID = jarResponse.json.data.jar_id;
    assert.match(jarID, UUID_RE, "the API-created December jar has a stable UUID identity");

    const initialJars = await apiA(`/jars?month=${december}`);
    assert.equal(initialJars.status, 200);
    assert.equal(initialJars.json.data.items.length, 1, "owner A starts with exactly one December jar configuration");
    assert.equal(initialJars.json.data.items[0].spent, 0, "the generated jar starts with no December spending");
    assert.equal(await transactionCount(ownerA.id), 0, "SQL confirms owner A starts with no transaction");
    const emptyB = await apiB(`/jars?month=${december}`);
    assert.equal(emptyB.status, 200);
    assert.deepEqual(emptyB.json.data.items, [], "owner B starts with no December jar configuration");

    // Real app through Vite (real proxy) + headless Chromium.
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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-txn-jar-real-api-chrome-"));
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
    const setField = (label, value) => evaluate(`window.__h.setField(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const getField = (label) => evaluate(`window.__h.getField(${JSON.stringify(label)})`);
    const hasField = (label) => evaluate(`window.__h.hasField(${JSON.stringify(label)})`);
    const selectOptions = (label) => evaluate(`window.__h.selectOptions(${JSON.stringify(label)})`);
    const fieldState = (label) => evaluate(`window.__h.fieldState(${JSON.stringify(label)})`);
    const ariaControlText = (label) => evaluate(`window.__h.ariaControlText(${JSON.stringify(label)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const hasDialog = (label) => evaluate(`window.__h.hasDialog(${JSON.stringify(label)})`);
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const clickDialogAria = (label) => evaluate(`window.__h.clickDialogAria(${JSON.stringify(label)})`);
    const clickDialogText = (label) => evaluate(`window.__h.clickDialogText(${JSON.stringify(label)})`);
    const clickRowContaining = (needle) => evaluate(`window.__h.clickRowContaining(${JSON.stringify(needle)})`);
    const openCategoryPicker = () => evaluate("window.__h.openCategoryPicker()");
    const clickCategory = (name) => evaluate(`window.__h.clickCategory(${JSON.stringify(name)})`);

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === true, `the field ${label}`, timeout);
    const waitForNoField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === false, `the field ${label} to close`, timeout);
    const waitForDialog = (label, timeout = 20_000) => waitFor(() => hasDialog(label), `the dialog ${label}`, timeout);
    const waitForDialogGone = (label, timeout = 20_000) => waitFor(async () => (await hasDialog(label)) === false, `the dialog ${label} to close`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      assert.equal(metrics.innerWidth, width, `${label}: the route lays out at a ${width} px viewport`);
      assert.ok(metrics.clientWidth <= width, `${label}: clientWidth ${metrics.clientWidth} must fit ${width}px`);
      assert.ok(metrics.scrollWidth <= metrics.clientWidth, `${label}: document scrollWidth ${metrics.scrollWidth} must fit the ${metrics.clientWidth}px content box`);
      assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit the ${metrics.clientWidth}px content box`);
    };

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
    const jarSelectLabel = "Chọn hũ cho giao dịch";
    const jarOptionFor = async (jarId) => (await selectOptions(jarSelectLabel)).find((option) => option.value === jarId);
    const openRowEditor = async () => {
      await waitForBody(note);
      await clickRowContaining(note);
      await waitForDialog("Sửa giao dịch");
      await waitForField(jarSelectLabel);
      await waitFor(async () => (await jarOptionFor(jarID))?.text === jarName, "the real December jar configuration to load in the edit sheet", 30_000);
    };
    const closeRowEditor = async () => {
      await clickDialogText("Hủy");
      await waitForDialogGone("Sửa giao dịch");
    };
    const selectWallet = async (name) => {
      await waitFor(async () => (await evaluate(`window.__h.ariaDisabled("Ví")`)) === false, "the wallet selector to become enabled");
      await clickDialogAria("Ví");
      await waitForDialog("Chọn ví");
      await clickDialogAria(name);
      await waitForDialogGone("Chọn ví");
    };
    const chooseCategory = async (name) => {
      await openCategoryPicker();
      await waitForDialog("Chọn nhóm");
      await clickCategory(name);
      await waitForDialogGone("Chọn nhóm");
    };

    // ------------------------------------------------------------------
    // Phase 1 — 375 px: create the expense through the real Quick Add sheet
    // with the December jar selected. Exactly one POST must carry that id.
    // ------------------------------------------------------------------
    await navigate("/");
    await waitForBody("Tổng số dư");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real root route at 375 px");
    await assertNoOverflow("375 px overview before create", 375);

    let marker = networkRequests.length;
    await clickAria("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch");
    await waitForField(jarSelectLabel);
    const dateText = await ariaControlText("Ngày giao dịch");
    assert.match(String(dateText), /2026/, `the editor date is the pinned account-local year (${dateText})`);
    assert.equal((await jarOptionFor(jarID))?.text, jarName, "the December jar option is listed by its stable name");
    assert.equal(await getField(jarSelectLabel), "", "a new expense starts with no jar selected");

    await selectWallet(wallet.name);
    await chooseCategory(categoryName);
    await setField("Số tiền", String(amount));
    await setField("Ghi chú", note);
    await setField(jarSelectLabel, jarID);
    assert.equal(await getField(jarSelectLabel), jarID, "the selected jar is bound in the real editor");
    await waitFor(async () => (await buttonState("Lưu")).disabled === false, "the create Save button to become valid");

    marker = networkRequests.length;
    await clickDialogText("Lưu");
    await waitForDialogGone("Thêm giao dịch", 60_000);

    const createRequests = networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions");
    assert.equal(createRequests.length, 1, "the UI create issued exactly one transaction POST");
    assert.equal(createRequests[0].headers.authorization, `Bearer ${tokenA}`, "the create POST uses owner A's Bearer");
    assert.match(createRequests[0].headers["idempotency-key"] || "", UUID_RE, "the create POST carries a stable client idempotency key");
    const createBody = JSON.parse(createRequests[0].postData || "{}");
    assert.equal(createBody.jar_id, jarID, "the real create payload carries the selected jar id");
    assert.equal(createBody.wallet_id, wallet.id, "the create payload carries the synthetic wallet");
    assert.equal(createBody.category_id, category.id, "the create payload carries the selected expense category");
    assert.equal(createBody.type, "expense");
    assert.equal(createBody.amount, amount);
    assert.equal(createBody.note, note);
    assert.equal(createBody.included_in_reports, true);
    assert.equal(createBody.auto_link_travel, false);
    assert.equal(createBody.travel_event_id ?? null, null);
    const occurredLocalMonth = new Intl.DateTimeFormat("en-CA", { timeZone: accountTimezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(createBody.occurred_at));
    assert.ok(occurredLocalMonth.startsWith(december), `the create instant is an account-local December date (${occurredLocalMonth})`);
    await waitFor(() => networkResponses.some((response) => response.requestId === createRequests[0].requestId), "the create response", 10_000);
    assert.equal(networkResponses.find((response) => response.requestId === createRequests[0].requestId)?.status, 201, "the first keyed create is HTTP 201");

    const ledgerAfterCreate = await apiA("/transactions");
    assert.equal(ledgerAfterCreate.status, 200);
    assert.equal(ledgerAfterCreate.json.data.length, 1, "the real API ledger contains exactly one row");
    const createdRow = ledgerAfterCreate.json.data[0];
    assert.match(createdRow.id, UUID_RE, "the persisted expense has a real UUID");
    assert.equal(createdRow.jar_id, jarID, "the returned and stored expense carries the selected jar id");
    assert.equal(createdRow.wallet_id, wallet.id);
    assert.equal(createdRow.category_id, category.id);
    assert.equal(createdRow.type, "expense");
    assert.equal(createdRow.amount, amount);
    assert.equal(createdRow.note, note);
    const transactionID = createdRow.id;

    const jarsAfterCreate = await apiA(`/jars?month=${december}`);
    assert.equal(jarsAfterCreate.status, 200);
    assert.equal(jarsAfterCreate.json.data.items.length, 1);
    assert.equal(jarsAfterCreate.json.data.items[0].jar_id, jarID);
    assert.equal(jarsAfterCreate.json.data.items[0].spent, amount, "the jar monthly spent rises by the expense amount");
    assert.equal(jarsAfterCreate.json.data.total_spent, amount);
    assert.equal(jarsAfterCreate.json.data.unassigned_spent, 0, "the linked expense is not counted as unassigned");

    assert.deepEqual(
      await transactionRows(ownerA.id),
      [[transactionID, jarID, "expense", String(amount), category.id, "true"]],
      "SQL confirms the single created expense stores the jar id",
    );
    assert.equal(await jarSpentSQL(ownerA.id, jarID), amount, "SQL confirms the jar-derived spend");
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms exactly one ledger row after create");
    assert.equal(await jarCount(ownerA.id), 1, "the run created exactly one stable jar");

    // ------------------------------------------------------------------
    // Phase 2 — a full document reload of the scoped ledger and the real edit
    // sheet must show the persisted jar link at 375 px.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await waitForBody(categoryName);
    await assertNoOverflow("375 px reloaded scoped ledger", 375);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A reloaded scoped ledger");
    await openRowEditor();
    assert.equal(await getField(jarSelectLabel), jarID, "the reloaded edit sheet selects the persisted jar");
    const persistedOption = await jarOptionFor(jarID);
    assert.equal(persistedOption?.text, jarName);
    assert.equal(persistedOption?.selected, true, "the persisted jar option is the selected option");
    const reloadedDate = await ariaControlText("Ngày giao dịch");
    assert.match(String(reloadedDate), /2026/, `the reloaded editor keeps the account-local year (${reloadedDate})`);
    await assertNoOverflow("375 px edit sheet with persisted jar", 375);
    await closeRowEditor();
    assert.equal(
      networkRequests.slice(marker).filter((request) => ["POST", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions")).length,
      0,
      "opening and closing the persisted edit sheet issued no transaction write",
    );

    // ------------------------------------------------------------------
    // Phase 3 — 1440 px: the reloaded edit sheet still exposes the selected
    // December jar option and fits without horizontal overflow.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await waitForBody(note);
    await assertNoOverflow("1440 px scoped ledger", 1440);
    await clickRowContaining(note);
    await waitForDialog("Sửa giao dịch");
    await waitForField(jarSelectLabel);
    await waitFor(async () => (await jarOptionFor(jarID))?.text === jarName, "the 1440 px edit sheet to load the December jar configuration", 30_000);
    const wideJar = await fieldState(jarSelectLabel);
    assert.equal(wideJar.exists, true, "the 1440 px edit sheet exposes the jar control");
    assert.equal(wideJar.value, jarID, "the 1440 px edit sheet selects the persisted jar");
    assert.equal(wideJar.horizontallyReachable, true, "the 1440 px jar control is horizontally reachable");
    assert.equal((await jarOptionFor(jarID))?.text, jarName);
    await assertNoOverflow("1440 px edit sheet", 1440);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 1440 px edit sheet");
    await closeRowEditor();

    // ------------------------------------------------------------------
    // Phase 4 — 375 px removal: clear the jar in the real edit sheet and prove
    // exactly one PATCH with jar_id:null, no second create, and a cleared link.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await openRowEditor();
    assert.equal(await getField(jarSelectLabel), jarID);
    assert.equal(await setField(jarSelectLabel, ""), "", "the real jar select clears to the no-jar option");
    assert.equal((await jarOptionFor(""))?.text, "Không gắn hũ", "the no-jar option remains available");
    await waitFor(async () => (await buttonState("Lưu")).disabled === false, "the edit Save button to become valid");
    await clickDialogText("Lưu");
    await waitForDialogGone("Sửa giao dịch");

    const patchRequests = networkRequests.slice(marker).filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `/api/v1/transactions/${transactionID}`);
    assert.equal(patchRequests.length, 1, "the removal edit issued exactly one transaction PATCH");
    assert.equal(patchRequests[0].headers.authorization, `Bearer ${tokenA}`);
    const patchBody = JSON.parse(patchRequests[0].postData || "{}");
    assert.equal("jar_id" in patchBody, true, "the removal PATCH explicitly sends jar_id");
    assert.equal(patchBody.jar_id, null, "the removal PATCH sends jar_id:null");
    assert.equal(patchBody.wallet_id, wallet.id);
    assert.equal(patchBody.category_id, category.id);
    assert.equal(patchBody.type, "expense");
    assert.equal(patchBody.amount, amount);
    assert.equal(patchBody.included_in_reports, true);
    assert.equal(
      networkRequests.slice(marker).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions").length,
      0,
      "the edit-to-remove flow issued no second create POST",
    );

    const ledgerAfterRemoval = await apiA("/transactions");
    assert.equal(ledgerAfterRemoval.status, 200);
    assert.equal(ledgerAfterRemoval.json.data.length, 1, "the removal edit did not create a second ledger row");
    const clearedRow = ledgerAfterRemoval.json.data[0];
    assert.equal(clearedRow.id, transactionID, "the same ledger row is edited");
    assert.equal(clearedRow.jar_id ?? null, null, "the stored expense no longer carries a jar id");
    assert.equal(clearedRow.amount, amount, "the removal edit keeps the amount");

    const jarsAfterRemoval = await apiA(`/jars?month=${december}`);
    assert.equal(jarsAfterRemoval.status, 200);
    assert.equal(jarsAfterRemoval.json.data.items.length, 1, "the active December jar configuration still exists");
    assert.equal(jarsAfterRemoval.json.data.items[0].jar_id, jarID);
    assert.equal(jarsAfterRemoval.json.data.items[0].spent, 0, "the jar monthly spent returns to zero after removal");
    assert.equal(jarsAfterRemoval.json.data.total_spent, amount, "the month still counts the expense as spending");
    assert.equal(jarsAfterRemoval.json.data.unassigned_spent, amount, "the unlinked expense becomes unassigned spending");

    assert.deepEqual(
      await transactionRows(ownerA.id),
      [[transactionID, "", "expense", String(amount), category.id, "true"]],
      "SQL confirms the stored jar link is cleared and no row was duplicated",
    );
    assert.equal(await jarSpentSQL(ownerA.id, jarID), 0, "SQL confirms the jar-derived spend is zero after removal");
    assert.equal(await transactionCount(ownerA.id), 1, "SQL confirms exactly one ledger row after the removal edit");

    // ------------------------------------------------------------------
    // Phase 5 — the real editor hides and clears the jar for income and for
    // the system transfer-out category. Client validation keeps the draft and
    // issues no write.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await clickAria("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch");
    await waitForField(jarSelectLabel);
    await selectWallet(wallet.name);
    await chooseCategory(categoryName);
    await setField(jarSelectLabel, jarID);
    assert.equal(await getField(jarSelectLabel), jarID);

    await clickDialogText("Khoản thu");
    await waitForNoField(jarSelectLabel);
    assert.equal(await hasField(jarSelectLabel), false, "an income draft hides the jar field");
    await clickDialogText("Khoản chi");
    await waitForField(jarSelectLabel);
    assert.equal(await getField(jarSelectLabel), "", "switching back to expense keeps the jar cleared");
    await chooseCategory(categoryName);
    await setField(jarSelectLabel, jarID);
    assert.equal(await getField(jarSelectLabel), jarID);

    await chooseCategory("Tiền chuyển đi");
    await waitForNoField(jarSelectLabel);
    assert.equal(await hasField(jarSelectLabel), false, "the system transfer-out category hides the jar field");
    await chooseCategory(categoryName);
    await waitForField(jarSelectLabel);
    assert.equal(await getField(jarSelectLabel), "", "choosing transfer-out cleared the previously selected jar");
    await clickDialogText("Hủy");
    await waitForDialogGone("Thêm giao dịch");
    assert.equal(
      networkRequests.slice(marker).filter((request) => ["POST", "PATCH", "PUT", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions")).length,
      0,
      "the income/transfer-out eligibility checks issued no transaction write",
    );

    marker = networkRequests.length;
    await clickAria("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch");
    await waitForField(jarSelectLabel);
    await selectWallet(wallet.name);
    await chooseCategory(categoryName);
    await setField("Ghi chú", draftNote);
    await setField("Số tiền", "0");
    const invalidSave = await buttonState("Lưu");
    assert.equal(invalidSave.exists, true);
    assert.equal(invalidSave.disabled, true, "an unsaveable draft keeps Save disabled");
    await clickDialogText("Lưu");
    await sleep(500);
    assert.equal(await hasDialog("Thêm giao dịch"), true, "the failed validation keeps the draft open");
    assert.equal(await getField("Ghi chú"), draftNote, "the failed validation keeps the typed draft recoverable");
    await setField("Số tiền", "30000");
    await waitFor(async () => (await buttonState("Lưu")).disabled === false, "the corrected draft to become saveable again");
    assert.equal(await getField("Ghi chú"), draftNote, "the corrected draft still holds the typed note");
    await clickDialogText("Hủy");
    await waitForDialogGone("Thêm giao dịch");
    assert.equal(
      networkRequests.slice(marker).filter((request) => ["POST", "PATCH", "PUT", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions")).length,
      0,
      "the failed validation and recovery issued no transaction write",
    );

    // ------------------------------------------------------------------
    // Phase 6 — the backend stays the final jar eligibility guard even when a
    // client sends jar_id directly. None of these rejected writes may persist.
    // ------------------------------------------------------------------
    const decemberInstant = "2026-12-08T10:00:00+07:00";
    const randomJarID = "11111111-1111-4111-8111-111111111111";
    const incomeJar = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: wallet.id,
        category_id: incomeCategory.id,
        jar_id: jarID,
        type: "income",
        amount: 10_000,
        occurred_at: decemberInstant,
        included_in_reports: true,
        auto_link_travel: false,
      },
    });
    assert.equal(incomeJar.status, 400, "the backend rejects a jar on income");
    assert.equal(incomeJar.json?.detail, "Chỉ có thể gắn một hũ đang dùng cho khoản chi thường.");

    const transferOutJar = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: wallet.id,
        category_id: transferOutCategory.id,
        jar_id: jarID,
        type: "expense",
        amount: 10_000,
        occurred_at: decemberInstant,
        included_in_reports: true,
        auto_link_travel: false,
      },
    });
    assert.equal(transferOutJar.status, 400, "the backend rejects a jar on the transfer-out category");
    assert.equal(transferOutJar.json?.detail, "Không thể gắn hũ cho giao dịch chuyển nội bộ.");

    const unknownJar = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: wallet.id,
        category_id: category.id,
        jar_id: randomJarID,
        type: "expense",
        amount: 10_000,
        occurred_at: decemberInstant,
        included_in_reports: true,
        auto_link_travel: false,
      },
    });
    assert.equal(unknownJar.status, 400, "the backend rejects an unknown jar for the transaction month");
    assert.equal(unknownJar.json?.detail, "Hũ không có trong cấu hình tháng của giao dịch.");

    assert.equal(await transactionCount(ownerA.id), 1, "the rejected direct writes created no ledger row");
    assert.equal(await jarSpentSQL(ownerA.id, jarID), 0, "the rejected direct writes added no jar spending");

    // ------------------------------------------------------------------
    // Phase 7 — owner B is a FRESH browser document (boot script removed, only
    // B's stored session) on the same disposable stack.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await waitForBody("Chưa có giao dịch.");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document holds only owner B's real session");
    const ownerBBody = await text();
    for (const leaked of [note, jarName, categoryName]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's ledger must not paint owner A's value "${leaked}"`);
    }
    await assertNoOverflow("375 px owner B scoped ledger", 375);
    const ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh-session ledger issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B fresh-session ledger");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");

    const bLedger = await apiB("/transactions");
    assert.equal(bLedger.status, 200);
    assert.deepEqual(bLedger.json.data, [], "owner B's real API ledger is empty");
    const bDecember = await apiB(`/jars?month=${december}`);
    assert.equal(bDecember.status, 200);
    assert.deepEqual(bDecember.json.data.items, [], "owner B's real API December jar list is empty");
    const bCrossOwnerPatch = await apiB(`/transactions/${transactionID}`, {
      method: "PATCH",
      body: { wallet_id: wallet.id, category_id: category.id, jar_id: jarID, type: "expense", amount, occurred_at: decemberInstant, included_in_reports: true },
    });
    assert.equal(bCrossOwnerPatch.status, 404, "owner B cannot PATCH owner A's transaction");

    const aFinal = await apiA("/transactions");
    assert.equal(aFinal.status, 200);
    assert.equal(aFinal.json.data.length, 1, "owner B's rejected write left exactly one owner A row");
    assert.equal(aFinal.json.data[0].id, transactionID);
    assert.equal(aFinal.json.data[0].jar_id ?? null, null, "owner B's rejected write did not restore the jar link");
    assert.deepEqual(
      await transactionRows(ownerA.id),
      [[transactionID, "", "expense", String(amount), category.id, "true"]],
      "SQL confirms owner A's row and cleared jar link survived owner B's rejected write",
    );
    assert.equal(await jarCount(ownerA.id), 1, "the whole run still created exactly one stable jar");
    assert.equal(await transactionCount(ownerA.id), 1, "the whole run still has exactly one owner A ledger row");

    // ------------------------------------------------------------------
    // Final audit — one browser create, one browser removal PATCH, no other
    // browser write, no fatal error, no leaked secret, no unexpected dialog.
    // ------------------------------------------------------------------
    const browserWrites = networkRequests
      .filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions"))
      .map((request) => `${request.method} ${pathnameOf(request.url)}`);
    assert.deepEqual(
      browserWrites,
      ["POST /api/v1/transactions", `PATCH /api/v1/transactions/${transactionID}`],
      "the real browser issued exactly one create POST and one removal PATCH, and no other transaction write",
    );
    assert.equal(
      networkRequests.filter((request) => request.method === "DELETE" && pathnameOf(request.url).startsWith("/api/v1/transactions")).length,
      0,
      "the flow issued no transaction DELETE",
    );
    assertNoSecretInUrls(networkRequests);
    assert.deepEqual(await fatalConsole(), [], "the whole browser flow logged no fatal error");
    assert.deepEqual(dialogs, [], "the whole browser flow opened no unexpected JavaScript dialog");
    assert.equal((await text()).includes(tokenA), false, "owner B's painted document never shows owner A's token");
    assert.equal((await text()).includes(tokenB), false, "the painted document never shows an owner token");

    t.diagnostic(`transaction-jar real-API acceptance passed: 375 px create with jar, monthly spent ${amount}, one PATCH jar_id:null, 1440 px edit sheet, income/transfer-out hiding, backend guard, owner B isolation`);
  } finally {
    try { socket?.close(); } catch { /* already closed */ }
    if (chrome) { chrome.kill("SIGKILL"); await waitForExit(chrome, 5_000); }
    if (viteServer) { await viteServer.close().catch(() => undefined); }
    if (redisProcess) { redisProcess.kill("SIGKILL"); await waitForExit(redisProcess, 5_000); }
    if (apiProcess) { apiProcess.kill("SIGKILL"); await waitForExit(apiProcess, 5_000); }
    if (databaseCreated) {
      await run("dropdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "--if-exists", databaseName]).catch(() => undefined);
    }
    if (workDir) { await rm(workDir, { recursive: true, force: true }).catch(() => undefined); }
    if (chromeProfile) { await rm(chromeProfile, { recursive: true, force: true }).catch(() => undefined); }
  }
});




