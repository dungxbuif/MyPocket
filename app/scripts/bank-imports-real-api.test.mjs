// Disposable REAL-API end-to-end acceptance for the web bank-notification
// imports management route (/account/bank-imports).
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates synthetic owners through supported HTTP login flows (owner A by
//    the development seed + password login, owner B by the development-only
//    fixture OAuth callback on the same single API process), plus ordinary
//    wallets, a credit wallet and expense/income categories through the
//    supported owner APIs.
// 3. Seeds pending bank imports through the SUPPORTED shortcut/device-authority
//    contract: the session issues a scoped `POST /api/v1/notification-imports`
//    credential, and that credential submits the real raw notification text.
//    No direct SQL is used for setup. The exact submit replay is replayed and
//    a changed-body submit with the same request id must answer 409.
// 4. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/bank-imports in headless Chromium at
//    375 px with the stored synthetic owner session.
// 5. Proves mapping management: blank create sheet, masked-identifier rejection
//    with no request, full-identifier create, masked API/DOM list, full value
//    only in SQL, blank sheet on reopen, delete through confirmation.
// 6. Approves one import through the real UI. The first approval response is
//    failed AFTER the backend committed it (CDP Fetch at the response stage),
//    so the browser sees a real network error while the disposable database has
//    one ledger row. The UI retry must reuse the identical Idempotency-Key and
//    body, receive the real replay receipt and leave exactly one ledger row.
// 7. Proves the exact browser key/body replay against the real API returns the
//    same import/transaction with no new row, and that a conflicting approval
//    key against the committed import answers the real 409. A changed approval
//    override body with the same key is characterized (the handler treats the
//    override as one-time commit input and does not hash it) and must not create
//    a second row or change the committed targets.
// 8. Rejects the second import through the UI and proves no ledger row exists.
// 9. Reloads the deep link, proves owner scoping with owner B (API and browser),
//    the owner Bearer on every browser write, no token/secret/raw-text URL or
//    body leakage, and no horizontal overflow at 375 px. Read-only SQL against
//    the disposable database verifies rows, receipts and the masked policy.
//
// Product defects are reported as RED assertions; assertions are never weakened.
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords/device secrets. The
// psql access is read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/bank-imports-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>bank imports real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:bank-imports-real-api'></script></body></html>`;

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

const setNativeValue = (element, value) => {
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype
    : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, String(value));
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
};

const activeDialog = () => document.querySelector('[role="dialog"]');
const rootFor = (label) => activeDialog() || document;
const ariaControl = (label) => {
  const control = rootFor(label).querySelector(
    'input[aria-label=' + JSON.stringify(label) + '], textarea[aria-label=' + JSON.stringify(label) + '], select[aria-label=' + JSON.stringify(label) + ']'
  );
  if (!control) throw new Error("control not found: " + label);
  return control;
};
const outsideButton = (label) => Array.prototype.slice.call(document.querySelectorAll("button"))
  .filter((item) => !item.closest('[role="dialog"]'))
  .find((item) => (item.textContent || "").trim() === label) || null;
const dialogButton = (label) => {
  const sheet = activeDialog();
  if (!sheet) throw new Error("no dialog open");
  return Array.prototype.slice.call(sheet.querySelectorAll("button"))
    .find((item) => (item.textContent || "").trim() === label) || null;
};
const rowRoot = (source) => document.querySelector('[aria-label=' + JSON.stringify("Thông báo từ " + source) + ']');

window.__h = {
  text() { return document.body.innerText; },
  dialogTitle() { const sheet = activeDialog(); return sheet ? sheet.getAttribute("aria-label") || "" : ""; },
  dialogText() { const sheet = activeDialog(); return sheet ? sheet.innerText || "" : ""; },
  dialogOpen() { return !!activeDialog(); },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  clickText(label) {
    const button = outsideButton(label);
    if (!button) throw new Error("button not found: " + label);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  clickDialogText(label) {
    const button = dialogButton(label);
    if (!button) throw new Error("dialog button not found: " + label);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  clickAria(label) {
    const button = Array.prototype.slice.call(document.querySelectorAll("button"))
      .find((item) => item.getAttribute("aria-label") === label);
    if (!button) throw new Error("aria button not found: " + label);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  clickRowText(source, label) {
    const root = rowRoot(source);
    if (!root) throw new Error("row not found: " + source);
    const button = Array.prototype.slice.call(root.querySelectorAll("button"))
      .find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("row button not found: " + label + " in " + source);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  rowButtonState(source, label) {
    const root = rowRoot(source);
    if (!root) return null;
    const button = Array.prototype.slice.call(root.querySelectorAll("button"))
      .find((item) => (item.textContent || "").trim() === label);
    return button ? { disabled: button.disabled === true, busy: button.getAttribute("aria-busy") } : null;
  },
  rowButtonLabels(source) {
    const root = rowRoot(source);
    if (!root) return null;
    return Array.prototype.map.call(root.querySelectorAll("button"), (item) => (item.textContent || "").trim());
  },
  buttonState(label) {
    const button = outsideButton(label);
    return button ? { disabled: button.disabled === true, busy: button.getAttribute("aria-busy") } : null;
  },
  dialogButtonState(label) {
    const button = dialogButton(label);
    return button ? { disabled: button.disabled === true, busy: button.getAttribute("aria-busy") } : null;
  },
  setAria(label, value) { const control = ariaControl(label); setNativeValue(control, value); return control.value; },
  ariaValue(label) { return ariaControl(label).value; },
  selectValues(label) { return Array.prototype.map.call(ariaControl(label).options, (option) => option.value); },
  selectTexts(label) { return Array.prototype.map.call(ariaControl(label).options, (option) => (option.textContent || "").trim()); },
  selectValue(label) { return ariaControl(label).value; },
  selectAriaValue(label, value) {
    const select = ariaControl(label);
    if (!Array.prototype.some.call(select.options, (option) => option.value === value)) {
      throw new Error("select option not found: " + value + " in " + label);
    }
    setNativeValue(select, value);
    return select.value;
  },
  layout() {
    return {
      innerWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : -1,
    };
  },
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
};

const originalError = console.error.bind(console);
window.__consoleEntries = [];
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "bank-imports-real-api-harness",
    resolveId(id) {
      if (id === "virtual:bank-imports-real-api") return "\0virtual:bank-imports-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:bank-imports-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/bank-imports") {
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

test("real-API bank imports browser acceptance: shortcut-seeded review, approve/reject, lost-response keyed retry, mapping mask/delete, owner scoping, deep link", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API bank imports E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_bank_imports_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `bank-imports-a-${suffix}@example.test`;
  const ownerEmailB = `bank-imports-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");

  const walletName1 = `Ví nhận thông báo ${suffix}`;
  const walletName2 = `Ví đối chiếu ${suffix}`;
  const creditWalletName = `Thẻ tín dụng ${suffix}`;
  const categoryName1 = `Chi thông báo ${suffix}`;
  const categoryName2 = `Chi đối chiếu ${suffix}`;
  const incomeCategoryName = `Thu thông báo ${suffix}`;
  const source1 = `Techcombank E2E ${suffix}`;
  const source2 = `MB E2E ${suffix}`;
  const mappingSource = `Vietcombank mapping ${suffix}`;

  const identifierDigits = `${String(Date.now()).slice(-8)}${String(Math.floor(Math.random() * 10_000)).padStart(4, "0")}`;
  const identifierA = `9704${identifierDigits}`;
  const mappingIdentifier = `1903${identifierDigits.slice(0, 10)}`;
  const maskOf = (value) => value.length <= 4 ? value : `${value.slice(0, 2)}${"*".repeat(value.length - 4)}${value.slice(-2)}`;
  const maskedIdentifierA = maskOf(identifierA);
  const maskedMappingIdentifier = maskOf(mappingIdentifier);

  const rawSentinel1 = `raw-${suffix}-one`;
  const rawSentinel2 = `raw-${suffix}-two`;
  const rawSentinelConflict = `raw-${suffix}-conflict`;
  const notificationText1 = `- 125.000 đ Tài khoản: ${identifierA} Thanh toán cho đơn hàng ${rawSentinel1}`;
  const notificationText2 = `- 99.000 đ Tài khoản: ${identifierA} Thanh toán cho đơn hàng ${rawSentinel2}`;
  const amountApprove = 125_000;
  const amountReject = 99_000;
  const occurredAt = "2026-12-05T11:30:00Z";
  const requestIDApprove = `req-approve-${suffix}`;
  const requestIDReject = `req-reject-${suffix}`;
  const submitKeyApprove = `shortcut-approve-${suffix}`;
  const submitKeyReject = `shortcut-reject-${suffix}`;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-bank-imports-real-api-"));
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
      // Development-only fixture OAuth login. It is the supported way to create
      // a second synthetic owner in the same disposable database without a
      // second API process (whose empty Google subject would collide).
      OAUTH_FIXTURE_MODE: "true",
    };
    const apiPort = await freePort();
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const apiLogs = { main: "" };
    const appendLog = (key, chunk) => { apiLogs[key] = (apiLogs[key] + chunk.toString()).slice(-4000); };
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...apiEnv,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Bank Imports Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProcess.stderr.on("data", (chunk) => appendLog("main", chunk));
    const waitForHealth = (process, origin, logKey) => waitFor(async () => {
      if (process.exitCode !== null) throw new Error(`the ${logKey} API exited early with code ${process.exitCode}: ${apiLogs[logKey].trim().split("\n").slice(-6).join(" | ")}`);
      const response = await fetch(`${origin}/api/v1/health`).catch(() => null);
      if (!response || !response.ok) return false;
      const body = await response.json().catch(() => null);
      return body?.data?.status === "ok";
    }, "the real Go API to become healthy", 60_000);
    await waitForHealth(apiProcess, apiOrigin, "main");

    const httpJson = async (url, { method = "GET", token: bearer, body, rawBody, headers = {} } = {}) => {
      const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined;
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
    const ownerBSubject = `bank-imports-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Bank Imports Owner B")}`;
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
    assert.equal(ownerA.email, ownerEmailA);
    assert.equal(ownerB.email, ownerEmailB);
    const accountTimezone = typeof ownerA?.timezone === "string" && ownerA.timezone ? ownerA.timezone : "Asia/Ho_Chi_Minh";

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const wallet1Response = await apiA("/wallets", { method: "POST", body: { name: walletName1, type: "basic", opening_balance: 0, is_in_total: true } });
    assert.equal(wallet1Response.status, 201, `wallet 1 creation failed with HTTP ${wallet1Response.status}`);
    const wallet1 = wallet1Response.json.data;
    const wallet2Response = await apiA("/wallets", { method: "POST", body: { name: walletName2, type: "basic", opening_balance: 0, is_in_total: true } });
    assert.equal(wallet2Response.status, 201, `wallet 2 creation failed with HTTP ${wallet2Response.status}`);
    const wallet2 = wallet2Response.json.data;
    const creditResponse = await apiA("/wallets", { method: "POST", body: { name: creditWalletName, type: "credit", opening_balance: 0, is_in_total: true, credit_limit: 10_000_000 } });
    assert.equal(creditResponse.status, 201, `credit wallet creation failed with HTTP ${creditResponse.status}`);
    const creditWallet = creditResponse.json.data;
    assert.match(wallet1.id, UUID_RE);
    assert.match(wallet2.id, UUID_RE);
    assert.match(creditWallet.id, UUID_RE);

    const makeCategory = async (name, kind, icon) => {
      const response = await apiA("/categories", { method: "POST", body: { name, kind, wallet_ids: [], icon_key: icon } });
      assert.equal(response.status, 201, `category ${name} creation failed with HTTP ${response.status}`);
      assert.match(response.json.data.id, UUID_RE);
      return response.json.data;
    };
    const category1 = await makeCategory(categoryName1, "expense", "cart");
    const category2 = await makeCategory(categoryName2, "expense", "cart");
    const incomeCategory = await makeCategory(incomeCategoryName, "income", "salary");

    const emptyLedger = await apiA("/transactions");
    assert.equal(emptyLedger.status, 200);
    assert.equal(emptyLedger.json.data.length, 0, "the disposable database starts with an empty ledger");
    const emptyImports = await apiA("/notification-imports?limit=100");
    assert.equal(emptyImports.status, 200);
    assert.equal(emptyImports.json.data.length, 0, "the disposable database starts with no imports");
    const emptyMappings = await apiA("/notification-imports/mappings");
    assert.equal(emptyMappings.status, 200);
    assert.deepEqual(emptyMappings.json.data, [], "the disposable database starts with no mappings");

    // ------------------------------------------------------------------
    // Seed pending imports through the supported shortcut/device contract.
    // The session issues a scoped credential; that credential submits the raw
    // notification. No direct SQL is used for setup.
    // ------------------------------------------------------------------
    const authorityResponse = await apiA("/notification-imports/device-authority", { method: "POST", body: { ttl_seconds: 3600 } });
    assert.equal(authorityResponse.status, 201, `device authority issue failed with HTTP ${authorityResponse.status}`);
    const deviceSecret = authorityResponse.json?.data?.secret;
    assert.ok(typeof deviceSecret === "string" && deviceSecret.startsWith("mpa_"), "the shortcut credential is a scoped mpa_ secret");
    assert.deepEqual(authorityResponse.json.data.allowed_operations, ["POST /api/v1/notification-imports"], "the credential is ingestion-only");

    const submitURL = `${apiOrigin}/api/v1/notification-imports`;
    const submitImport = (requestID, key, sourceApplication, notificationText, amount, categoryID) =>
      httpJson(submitURL, {
        method: "POST",
        token: deviceSecret,
        headers: { "Idempotency-Key": key },
        body: {
          request_id: requestID,
          source_application: sourceApplication,
          account_identifier: identifierA,
          notification_text: notificationText,
          mode: "review",
          wallet_id: wallet1.id,
          category_id: categoryID,
          included_in_reports: true,
          occurred_at: occurredAt,
        },
      });

    const submit1 = await submitImport(requestIDApprove, submitKeyApprove, source1, notificationText1, amountApprove, category1.id);
    assert.equal(submit1.status, 201, `the shortcut submit for import 1 failed with HTTP ${submit1.status}`);
    assert.equal(submit1.json?.data?.status, "pending_review");
    assert.equal(submit1.json?.data?.type, "expense");
    assert.equal(submit1.json?.data?.amount, amountApprove);
    assert.equal(submit1.json?.data?.account_identifier, maskedIdentifierA, "the submit response already masks the account identifier");
    assert.equal(submit1.json?.data?.wallet_id, wallet1.id);
    assert.equal(submit1.json?.data?.category_id, category1.id);
    const import1 = submit1.json.data;

    // Exact submit replay: same request id, key and body replays the receipt.
    const submit1Replay = await submitImport(requestIDApprove, submitKeyApprove, source1, notificationText1, amountApprove, category1.id);
    assert.equal(submit1Replay.status, 201, "an exact shortcut submit replay answers 201 (pending row is still 201)");
    assert.equal(submit1Replay.headers["x-idempotent-replay"], "true", "the exact submit replay is marked as replayed");
    assert.equal(submit1Replay.json?.data?.id, import1.id, "the exact submit replay returns the original import");

    // Same request id + same key + changed body must answer the real 409.
    const submitConflict = await submitImport(requestIDApprove, submitKeyApprove, source1, `- 126.000 đ Tài khoản: ${identifierA} Thanh toán ${rawSentinelConflict}`, 126_000, category1.id);
    assert.equal(submitConflict.status, 409, "a changed shortcut body for a used request id answers 409");
    assert.equal(submitConflict.json?.code, "BANK_NOTIFICATION_CONFLICT");

    // The scoped credential cannot read or manage the inbox.
    const authorityRead = await httpJson(submitURL, { token: deviceSecret });
    assert.equal(authorityRead.status, 403, "the ingestion-only credential cannot read imports");
    const authorityMappings = await httpJson(`${apiOrigin}/api/v1/notification-imports/mappings`, { token: deviceSecret });
    assert.equal(authorityMappings.status, 403, "the ingestion-only credential cannot manage mappings");

    const submit2 = await submitImport(requestIDReject, submitKeyReject, source2, notificationText2, amountReject, category1.id);
    assert.equal(submit2.status, 201, `the shortcut submit for import 2 failed with HTTP ${submit2.status}`);
    const import2 = submit2.json.data;
    assert.equal(import2.status, "pending_review");
    assert.equal(import2.amount, amountReject);

    const seededImports = await apiA("/notification-imports?limit=100");
    assert.equal(seededImports.status, 200);
    assert.equal(seededImports.json.data.length, 2, "two pending imports were seeded through the shortcut contract");
    assert.equal(seededImports.json.data.some((row) => row.status !== "pending_review"), false, "both seeded imports await review");
    assert.equal(seededImports.json.data.every((row) => !("notification_text" in row) && !("source_text" in row)), true, "the API never returns the raw notification text");

    const otherOwnerImportsBefore = await apiB("/notification-imports?limit=100");
    assert.equal(otherOwnerImportsBefore.status, 200);
    assert.deepEqual(otherOwnerImportsBefore.json.data, [], "the seeded imports belong only to owner A");

    // Read-only psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const importRows = (ownerID) => sqlRows(`SELECT id, request_id, status, coalesce(transaction_id, ''), coalesce(approval_idempotency_key, ''), coalesce(review_reason, ''), coalesce(account_identifier, ''), coalesce(type, ''), coalesce(amount, 0) FROM bank_notification_imports WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const ownerTxnRows = (ownerID) => sqlRows(`SELECT id, wallet_id, category_id, type, amount, coalesce(note, ''), included_in_reports FROM transactions WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const ownerTxnCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${ownerID}'`))[0][0]);
    const mutationRows = (ownerID) => sqlRows(`SELECT operation, idempotency_key, status FROM transaction_mutations WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const mappingRows = (ownerID) => sqlRows(`SELECT id, source_application, account_identifier, wallet_id, category_id, mode FROM bank_notification_mappings WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const importByRequest = async (requestID) => (await importRows(ownerA.id)).find((row) => row[1] === requestID);

    const seededSQL = await importRows(ownerA.id);
    assert.equal(seededSQL.length, 2, "SQL shows the two shortcut-submitted import rows");
    assert.equal(seededSQL.every((row) => row[2] === "pending_review"), true, "SQL shows both rows pending review");
    assert.equal(seededSQL.find((row) => row[1] === requestIDApprove)[6], identifierA, "SQL retains the full account identifier for matching");
    assert.equal(await ownerTxnCount(ownerA.id), 0, "seeding a review import never writes a ledger transaction");

    // ------------------------------------------------------------------
    // Real app through Vite (real proxy) + headless Chromium at 375 px.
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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-bank-imports-real-api-chrome-"));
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
    const failedApprovalResponses = [];
    let failNextApprovalResponse = false;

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
      } else if (message.method === "Fetch.requestPaused") {
        const paused = message.params;
        const isApproval = paused.request.method === "POST" && /^\/api\/v1\/notification-imports\/[^/]+\/approve$/.test(pathnameOf(paused.request.url));
        if (failNextApprovalResponse && isApproval && paused.responseStatusCode) {
          failNextApprovalResponse = false;
          failedApprovalResponses.push({
            url: paused.request.url,
            status: paused.responseStatusCode,
            headers: lowerHeaders((paused.responseHeaders || []).reduce((acc, header) => ({ ...acc, [header.name]: header.value }), {})),
          });
          send("Fetch.failRequest", { requestId: paused.requestId, errorReason: "Failed" }, message.sessionId).catch((error) => {
            browserLogs.push(`fetch-fail-error: ${error.message}`);
          });
        } else {
          send("Fetch.continueRequest", { requestId: paused.requestId }, message.sessionId).catch(() => {});
        }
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
    const dialogTitle = () => evaluate("window.__h.dialogTitle()");
    const dialogText = () => evaluate("window.__h.dialogText()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const clickDialogText = (label) => evaluate(`window.__h.clickDialogText(${JSON.stringify(label)})`);
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const clickRowText = (source, label) => evaluate(`window.__h.clickRowText(${JSON.stringify(source)}, ${JSON.stringify(label)})`);
    const rowButtonState = (source, label) => evaluate(`window.__h.rowButtonState(${JSON.stringify(source)}, ${JSON.stringify(label)})`);
    const rowButtonLabels = (source) => evaluate(`window.__h.rowButtonLabels(${JSON.stringify(source)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const dialogButtonState = (label) => evaluate(`window.__h.dialogButtonState(${JSON.stringify(label)})`);
    const setAria = (label, value) => evaluate(`window.__h.setAria(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const ariaValue = (label) => evaluate(`window.__h.ariaValue(${JSON.stringify(label)})`);
    const selectValues = (label) => evaluate(`window.__h.selectValues(${JSON.stringify(label)})`);
    const selectTexts = (label) => evaluate(`window.__h.selectTexts(${JSON.stringify(label)})`);
    const selectValue = (label) => evaluate(`window.__h.selectValue(${JSON.stringify(label)})`);
    const selectAriaValue = (label, value) => evaluate(`window.__h.selectAriaValue(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const layout = () => evaluate("window.__h.layout()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialog = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => (await evaluate("window.__h.dialogOpen()")) === false, "the editor dialog to close", 15_000);
    const waitForDialogText = (needle, timeout = 20_000) => waitFor(async () => (await dialogText()).includes(needle), `the dialog to show ${needle}`, timeout);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForSelectValue = (label, value, timeout = 20_000) =>
      waitFor(async () => (await selectValue(label)) === value, `select ${label} to be ${value}`, timeout);
    const waitForResponse = (request, status, timeout = 15_000) =>
      waitFor(() => networkResponses.some((response) => response.requestId === request.requestId && response.status === status), `HTTP ${status} for ${request.method} ${pathnameOf(request.url)}`, timeout);

    const navigate = async (path) => {
      await call("Page.navigate", { url: `${webOrigin}${path}` });
      try {
        await waitForHarness();
      } catch (error) {
        const diagnostics = await evaluate(`({
          href: location.href,
          readyState: document.readyState,
          body: document.body ? document.body.innerText.slice(0, 2000) : "",
          hasSession: !!window.__E2E_SESSION,
          harnessType: typeof window.__h,
          bootErrors: window.__e2eBootErrors || null,
          consoleEntries: window.__consoleEntries || null,
          scripts: Array.prototype.map.call(document.scripts, (item) => item.src),
          rootChildren: document.getElementById("root") ? document.getElementById("root").childElementCount : -1,
        })`).catch((caught) => ({ evaluateError: String(caught) }));
        console.error("HARNESS DEBUG", JSON.stringify(diagnostics));
        console.error("BROWSER EXCEPTIONS", JSON.stringify(browserExceptions));
        console.error("BROWSER LOGS", JSON.stringify(browserLogs.slice(0, 40)));
        throw error;
      }
    };

    // ------------------------------------------------------------------
    // Phase 1 — deep-linked real route, pending rows, masked identifiers,
    // selector scope at 375 px.
    // ------------------------------------------------------------------
    await navigate("/account/bank-imports");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody("Thông báo ngân hàng");
    await waitForBody(source1);
    await waitForBody(source2);
    await waitForBody("Chờ duyệt");
    let body = await text();
    assert.ok(body.includes(maskedIdentifierA), "the pending rows paint the masked account identifier");
    assert.ok(body.includes("125.000 đ"), "import 1 paints its real amount");
    assert.ok(body.includes("99.000 đ"), "import 2 paints its real amount");
    const occurredDateLabel = new Intl.DateTimeFormat("en-GB", { timeZone: accountTimezone, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(occurredAt));
    assert.ok(body.includes(occurredDateLabel), `the row paints the account-timezone date (${occurredDateLabel})`);
    assert.equal(body.includes(identifierA), false, "the full account identifier is never painted");
    assert.equal(body.includes(rawSentinel1), false, "the raw notification text is never painted");
    assert.equal(body.includes(rawSentinel2), false, "the second raw notification text is never painted");

    const walletLabel1 = `Ví cho thông báo từ ${source1}`;
    const categoryLabel1 = `Danh mục cho thông báo từ ${source1}`;
    await waitForSelectValue(walletLabel1, wallet1.id);
    await waitForSelectValue(categoryLabel1, category1.id);
    const walletTexts = await selectTexts(walletLabel1);
    assert.ok(walletTexts.includes(walletName1) && walletTexts.includes(walletName2), "both owned ordinary wallets are selectable");
    assert.equal(walletTexts.includes(creditWalletName), false, "a credit wallet is never offered for a bank import");
    const categoryTexts = await selectTexts(categoryLabel1);
    assert.ok(categoryTexts.includes(categoryName1) && categoryTexts.includes(categoryName2), "expense categories are offered");
    assert.equal(categoryTexts.includes(incomeCategoryName), false, "an income category is not offered for an expense import");
    let metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "the route lays out at a 375 px client width");
    assert.ok(metrics.scrollWidth <= 375, `the 375 px route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);

    const initialReads = networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(initialReads.length > 0, "the real route issued real API reads");
    initialReads.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenA}`, `every owner-A read uses A's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });

    // ------------------------------------------------------------------
    // Phase 2 — mapping: blank form, masked rejection, full-identifier
    // create, masked API/DOM readback, blank reopen and confirmed delete.
    // ------------------------------------------------------------------
    const mappingPostsBefore = () => networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/notification-imports/mappings");
    await clickText("Thêm mapping");
    await waitForDialog("Thêm mapping");
    assert.equal(await ariaValue("Ứng dụng ngân hàng"), "", "the create sheet starts with a blank source application");
    assert.equal(await ariaValue("Số tài khoản đầy đủ"), "", "the create sheet starts with a blank full identifier, never a masked API value");
    assert.equal(await ariaValue("Ví cho mapping"), "", "the create sheet starts with no wallet");
    assert.equal(await ariaValue("Danh mục cho mapping"), "", "the create sheet starts with no category");
    assert.equal((await dialogButtonState("Lưu mapping")).disabled, false, "the sheet submits through its own validation");

    await setAria("Ứng dụng ngân hàng", mappingSource);
    await setAria("Số tài khoản đầy đủ", maskedMappingIdentifier);
    await waitForDialogText("Không dùng giá trị đã che làm số tài khoản. Nhập số đầy đủ.");
    assert.equal(mappingPostsBefore().length, 0, "a masked identifier never reaches the API");
    await clickDialogText("Lưu mapping");
    await waitForDialogText("Không dùng giá trị đã che làm số tài khoản. Nhập số đầy đủ.");
    assert.equal(await dialogTitle(), "Thêm mapping", "the masked identifier keeps the create sheet open");
    assert.equal(mappingPostsBefore().length, 0, "the masked submit issued no mapping POST");

    await setAria("Số tài khoản đầy đủ", mappingIdentifier);
    assert.equal(await ariaValue("Số tài khoản đầy đủ"), mappingIdentifier);
    await selectAriaValue("Ví cho mapping", wallet2.id);
    await selectAriaValue("Danh mục cho mapping", category1.id);
    await selectAriaValue("Chế độ mapping", "review");
    assert.equal((await dialogButtonState("Lưu mapping")).disabled, false, "a full valid mapping can be saved");
    await clickDialogText("Lưu mapping");
    await waitForDialogClosed();
    await waitForBody(maskedMappingIdentifier);
    await waitForBody(mappingSource);

    const mappingPosts = mappingPostsBefore();
    assert.equal(mappingPosts.length, 1, "the browser issued exactly one real mapping POST");
    assert.equal(mappingPosts[0].headers.authorization, `Bearer ${tokenA}`, "the mapping POST used owner A's Bearer");
    const mappingBody = JSON.parse(mappingPosts[0].postData);
    assert.equal(mappingBody.source_application, mappingSource);
    assert.equal(mappingBody.account_identifier, mappingIdentifier, "the create POST carries the typed full identifier");
    assert.equal(mappingBody.wallet_id, wallet2.id);
    assert.equal(mappingBody.category_id, category1.id);
    assert.equal(mappingBody.mode, "review");
    assert.equal(mappingBody.included_in_reports, true);
    assert.equal(Object.hasOwn(mappingBody, "notification_text"), false, "the mapping body never carries raw notification text");

    const mappingsAfterCreate = await apiA("/notification-imports/mappings");
    assert.equal(mappingsAfterCreate.status, 200);
    assert.equal(mappingsAfterCreate.json.data.length, 1, "the API lists exactly one mapping");
    const createdMapping = mappingsAfterCreate.json.data[0];
    assert.equal(createdMapping.account_identifier, maskedMappingIdentifier, "the API returns the masked identifier");
    assert.notEqual(createdMapping.account_identifier, mappingIdentifier);
    assert.equal(createdMapping.wallet_id, wallet2.id);
    assert.equal(createdMapping.category_id, category1.id);
    let mappingSQL = await mappingRows(ownerA.id);
    assert.equal(mappingSQL.length, 1, "SQL has exactly one mapping row");
    assert.equal(mappingSQL[0][2], mappingIdentifier, "SQL retains the full identifier for matching");
    assert.equal(mappingSQL[0][3], wallet2.id);
    assert.equal(mappingSQL[0][4], category1.id);

    body = await text();
    assert.ok(body.includes(maskedMappingIdentifier), "the mapping list paints the masked identifier");
    assert.equal(body.includes(mappingIdentifier), false, "the mapping list never paints the full identifier");
    const storedAfterCreate = await storedSessionRaw();
    assert.equal(storedAfterCreate.includes(mappingIdentifier), false, "the typed full identifier is never persisted in browser storage");

    await clickText("Thêm mapping");
    await waitForDialog("Thêm mapping");
    assert.equal(await ariaValue("Số tài khoản đầy đủ"), "", "reopening the create sheet never prefills the masked API identifier");
    assert.equal(await ariaValue("Ứng dụng ngân hàng"), "", "reopening the create sheet starts blank");
    await clickDialogText("Hủy");
    await waitForDialogClosed();

    await clickAria(`Xóa mapping ${mappingSource}`);
    await waitForDialog("Xóa mapping");
    const deleteCopy = await dialogText();
    assert.ok(deleteCopy.includes(maskedMappingIdentifier), "the delete confirmation shows the masked identifier");
    assert.ok(deleteCopy.includes("Sổ giao dịch không thay đổi."), "the delete confirmation explains the ledger is unchanged");
    await clickDialogText("Xóa");
    await waitForDialogClosed();
    await waitForNoBody(mappingSource);
    await waitForBody("Chưa có mapping nhập tự động.");
    const mappingsAfterDelete = await apiA("/notification-imports/mappings");
    assert.deepEqual(mappingsAfterDelete.json.data, [], "the mapping delete removed the API row");
    mappingSQL = await mappingRows(ownerA.id);
    assert.equal(mappingSQL.length, 0, "SQL shows no mapping after delete");
    assert.equal(await ownerTxnCount(ownerA.id), 0, "mapping management never writes a ledger transaction");

    // ------------------------------------------------------------------
    // Phase 3 — approve import 1 through the UI; the backend commits but the
    // response is lost, then the UI retries with the identical key/body.
    // ------------------------------------------------------------------
    await selectAriaValue(walletLabel1, wallet2.id);
    await selectAriaValue(categoryLabel1, category2.id);
    await waitForSelectValue(walletLabel1, wallet2.id);
    await waitForSelectValue(categoryLabel1, category2.id);

    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/notification-imports/*/approve", requestStage: "Response" }] });
    failNextApprovalResponse = true;
    const requestsBeforeApprove = networkRequests.length;
    await clickRowText(source1, "Duyệt");
    await waitForBody("Không duyệt được giao dịch này.", 30_000);
    await waitFor(() => failedApprovalResponses.length === 1, "the CDP layer to fail the committed approval response", 15_000);
    assert.equal(failedApprovalResponses[0].status, 200, "the lost approval response was a real HTTP 200 from the API");
    assert.equal(pathnameOf(failedApprovalResponses[0].url), `/api/v1/notification-imports/${import1.id}/approve`, "the lost response belongs to import 1");

    await waitFor(async () => (await importByRequest(requestIDApprove))?.[2] === "committed", "the real backend to commit import 1 before the browser retry", 20_000);
    assert.equal(await ownerTxnCount(ownerA.id), 1, "the lost response already persisted exactly one ledger transaction");
    const committedBeforeRetry = await importByRequest(requestIDApprove);
    const committedTxnID = committedBeforeRetry[3];
    assert.match(committedTxnID, UUID_RE, "the committed import points at a real transaction");
    assert.equal(await rowButtonState(source1, "Duyệt") !== null, true, "the stale browser row still offers the retry");
    await call("Fetch.disable");

    const firstApproval = networkRequests.slice(requestsBeforeApprove)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notification-imports/${import1.id}/approve`)
      .at(-1);
    assert.ok(firstApproval, "the browser really sent the approval POST that lost its response");
    assert.equal(firstApproval.headers.authorization, `Bearer ${tokenA}`, "the approval POST used owner A's Bearer");
    const approvalKey = firstApproval.headers["idempotency-key"];
    assert.match(approvalKey, /^bank-import-approval-/, "the approval POST carries the panel idempotency key");
    assert.deepEqual(JSON.parse(firstApproval.postData), { wallet_id: wallet2.id, category_id: category2.id }, "the approval POST carries the selected override");
    assert.equal(committedBeforeRetry[4], approvalKey, "the committed row stored the exact browser approval key even though the response was lost");

    await clickRowText(source1, "Duyệt");
    await waitForBody("Đã ghi", 30_000);
    const approvals = networkRequests
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notification-imports/${import1.id}/approve`);
    assert.equal(approvals.length, 2, "the unchanged draft retried the approval exactly once");
    assert.equal(approvals[1].headers["idempotency-key"], approvalKey, "the retry reuses the identical Idempotency-Key");
    assert.equal(approvals[1].postData, approvals[0].postData, "the retry sends the identical approval body");
    await waitForResponse(approvals[1], 200);
    const replayResponse = networkResponses.find((response) => response.requestId === approvals[1].requestId && response.status === 200);
    assert.equal(replayResponse.headers["x-idempotent-replay"], "true", "the browser retry received the real replay receipt");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "the keyed browser retry appended no second ledger transaction");

    const committedAfterRetry = await importByRequest(requestIDApprove);
    assert.equal(committedAfterRetry[2], "committed");
    assert.equal(committedAfterRetry[3], committedTxnID, "the retry kept the original transaction id");
    assert.equal(committedAfterRetry[4], approvalKey, "SQL stores the browser approval key");
    assert.equal(committedAfterRetry[5], "", "a committed import has no review reason left");
    const approveTxnSQL = await ownerTxnRows(ownerA.id);
    assert.equal(approveTxnSQL.length, 1);
    assert.equal(approveTxnSQL[0][0], committedTxnID);
    assert.equal(approveTxnSQL[0][1], wallet2.id);
    assert.equal(approveTxnSQL[0][2], category2.id);
    assert.equal(approveTxnSQL[0][3], "expense");
    assert.equal(approveTxnSQL[0][4], String(amountApprove));
    assert.equal(approveTxnSQL[0][5], `Imported from ${source1} bank notification`);
    assert.equal(approveTxnSQL[0][6], "t");
    assert.equal((await rowButtonLabels(source1)).includes("Duyệt"), false, "the committed row offers no second approval");

    // ------------------------------------------------------------------
    // Phase 4 — direct API replay of the exact browser key/body, then the
    // real conflict for a reused committed import key.
    // ------------------------------------------------------------------
    const approveURL = `${apiOrigin}/api/v1/notification-imports/${import1.id}/approve`;
    const exactReplay = await httpJson(approveURL, {
      method: "POST", rawBody: firstApproval.postData, token: tokenA, headers: { "Idempotency-Key": approvalKey },
    });
    assert.equal(exactReplay.status, 200, "an exact browser key/body replay answers 200");
    assert.equal(exactReplay.headers["x-idempotent-replay"], "true", "the exact replay is marked as replayed");
    assert.equal(exactReplay.json?.data?.id, import1.id, "the exact replay returns the same import");
    assert.equal(exactReplay.json?.data?.transaction_id, committedTxnID, "the exact replay returns the same transaction");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "the exact replay appended no row");

    const conflictingKey = `${approvalKey}-conflict`;
    const keyConflict = await httpJson(approveURL, {
      method: "POST", rawBody: firstApproval.postData, token: tokenA, headers: { "Idempotency-Key": conflictingKey },
    });
    assert.equal(keyConflict.status, 409, "a conflicting approval key against a committed import answers the real 409");
    assert.equal(keyConflict.json?.code, "BANK_NOTIFICATION_CONFLICT");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "the key conflict appended no row");

    // Characterization requested by the acceptance goal: the approval handler
    // uses the override body only at first commit. A same-key/different-body
    // replay must never create a second ledger row or change the committed
    // targets; the observed HTTP status is recorded rather than assumed.
    const differentBody = await httpJson(approveURL, {
      method: "POST", token: tokenA,
      rawBody: JSON.stringify({ wallet_id: wallet1.id, category_id: category1.id }),
      headers: { "Idempotency-Key": approvalKey },
    });
    const sameKeyDifferentBodyStatus = differentBody.status;
    // Characterization of the real contract: a committed import answers a
    // matching approval key with a replay of the original receipt BEFORE it
    // looks at the (first-commit-only) override body or X-Request-Hash. The web
    // client is safe because the service rotates the key whenever the wallet or
    // category draft changes (proven by bank-notification-imports.test.mjs and
    // the UI retry above), so a changed body can never reuse an old key.
    assert.equal(sameKeyDifferentBodyStatus, 200, "a matching approval key replays even when the override body differs");
    assert.equal(differentBody.json?.data?.transaction_id, committedTxnID, "the same-key replay returns the original transaction");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "a same-key/different-body replay appended no ledger row");
    const afterDifferentBody = await importByRequest(requestIDApprove);
    assert.equal(afterDifferentBody[3], committedTxnID, "a same-key/different-body replay kept the committed transaction id");
    assert.equal((await ownerTxnRows(ownerA.id))[0][1], wallet2.id, "the committed wallet target is unchanged");
    console.log("NOTE: approval idempotency is key-based. A matching key replays the original receipt (HTTP 200) and ignores the first-commit-only override body; the real 409 guards a conflicting key (proven above) and a changed submit body (proven at seeding).");

    // ------------------------------------------------------------------
    // Phase 5 — reject import 2 through the UI; reject never writes a row.
    // ------------------------------------------------------------------
    assert.equal(await rowButtonState(source2, "Bỏ qua") !== null, true, "the second pending import offers its reject action");
    await clickRowText(source2, "Bỏ qua");
    await waitForBody("Đã bỏ qua", 30_000);
    const rejected = await importByRequest(requestIDReject);
    assert.equal(rejected[2], "rejected", "SQL marks import 2 rejected");
    assert.equal(rejected[3], "", "a rejected import has no transaction id");
    assert.equal(rejected[4], "", "a rejected import has no approval key");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "rejecting the second import appended no ledger transaction");
    assert.equal((await rowButtonLabels(source2)).includes("Duyệt"), false, "the rejected row offers no approve action");
    assert.equal((await rowButtonLabels(source2)).includes("Bỏ qua"), false, "the rejected row offers no reject action");
    const afterRejectList = await apiA("/notification-imports?limit=100");
    assert.equal(afterRejectList.json.data.find((row) => row.id === import2.id)?.status, "rejected");
    assert.equal(afterRejectList.json.data.find((row) => row.id === import1.id)?.status, "committed");

    // ------------------------------------------------------------------
    // Phase 6 — deep-link reload keeps both terminal rows and one ledger row.
    // ------------------------------------------------------------------
    const beforeReload = networkRequests.length;
    await navigate("/account/bank-imports");
    await waitForBody(source1);
    await waitForBody(source2);
    await waitForBody("Đã ghi");
    await waitForBody("Đã bỏ qua");
    assert.equal(await sessionOwner(), ownerA.id, "the stored owner A session survives the deep-link refresh");
    assert.equal((await rowButtonLabels(source1)).includes("Duyệt"), false, "the refreshed committed row is read-only");
    assert.equal((await rowButtonLabels(source2)).includes("Bỏ qua"), false, "the refreshed rejected row is read-only");
    metrics = await layout();
    assert.ok(metrics.scrollWidth <= 375, `the refreshed route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const reloadReads = networkRequests.slice(beforeReload).filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(reloadReads.some((request) => pathnameOf(request.url) === "/api/v1/notification-imports"), "the refreshed route re-read the real imports API");
    reloadReads.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenA}`, `every refreshed owner-A read uses A's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal(await ownerTxnCount(ownerA.id), 1, "reloading the deep link wrote no ledger row");

    // Desktop presentation uses the same owner-scoped route and terminal rows.
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    metrics = await layout();
    assert.equal(metrics.clientWidth, 1440, "the desktop route lays out at 1440 px");
    assert.ok(metrics.scrollWidth <= 1440, `the desktop route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    assert.ok((await text()).includes(source1) && (await text()).includes(source2), "both owner-A import rows remain visible on desktop");
    assert.equal((await rowButtonLabels(source1)).includes("Duyệt"), false, "desktop committed row stays read-only");
    assert.equal((await rowButtonLabels(source2)).includes("Bỏ qua"), false, "desktop rejected row stays read-only");
    assert.deepEqual(await buttonState("Thêm mapping"), { disabled: false, busy: null }, "desktop mapping action remains reachable");
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });

    // ------------------------------------------------------------------
    // Phase 7 — owner B: real browser session and real API scoping.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    const beforeOwnerB = networkRequests.length;
    await navigate("/account/bank-imports");
    await waitForBody("Thông báo ngân hàng", 60_000);
    await waitForBody("Chưa có thông báo ngân hàng");
    await waitForBody("Chưa có mapping nhập tự động.");
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    const ownerBBody = await text();
    for (const leaked of [source1, source2, maskedIdentifierA, mappingSource, maskedMappingIdentifier, identifierA, mappingIdentifier]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B must not paint owner A's value "${leaked}"`);
    }
    metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "owner B's empty route lays out at 375 px");
    assert.ok(metrics.scrollWidth <= 375, `owner B's route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const ownerBReads = networkRequests.slice(beforeOwnerB).filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(ownerBReads.length > 0, "owner B's route issued real API reads");
    ownerBReads.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenB}`, `every owner-B read uses B's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });

    const bImports = await apiB("/notification-imports?limit=100");
    assert.equal(bImports.status, 200);
    assert.deepEqual(bImports.json.data, [], "owner B's real import list is empty");
    const bMappings = await apiB("/notification-imports/mappings");
    assert.deepEqual(bMappings.json.data, [], "owner B's real mapping list is empty");
    const bLedger = await apiB("/transactions");
    assert.deepEqual(bLedger.json.data, [], "owner B's real ledger is empty");
    const bApproveA = await apiB(`/notification-imports/${import1.id}/approve`, { method: "POST", headers: { "Idempotency-Key": `b-approve-${suffix}` }, body: {} });
    assert.equal(bApproveA.status, 404, "owner B cannot approve owner A's import through the real API");
    assert.equal(bApproveA.json?.code, "BANK_NOTIFICATION_NOT_FOUND");
    const bRejectA = await apiB(`/notification-imports/${import2.id}/reject`, { method: "POST" });
    assert.equal(bRejectA.status, 404, "owner B cannot reject owner A's import through the real API");
    assert.equal(await importByRequest(requestIDApprove).then((row) => row[2]), "committed", "owner B's attempt did not change owner A's import");
    assert.equal(await importByRequest(requestIDReject).then((row) => row[2]), "rejected", "owner B's reject attempt did not change owner A's import");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "owner B's attempts wrote no owner-A ledger row");
    assert.equal(await ownerTxnCount(ownerB.id), 0, "owner B has no ledger row");

    // ------------------------------------------------------------------
    // Phase 8 — browser traffic, secret/raw-text leakage and SQL audit.
    // ------------------------------------------------------------------
    const browserApiRequests = networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(browserApiRequests.length > 0, "the browser used the real API through the Vite proxy");
    for (const request of browserApiRequests) {
      const authorization = request.headers.authorization || "";
      assert.ok(
        authorization === `Bearer ${tokenA}` || authorization === `Bearer ${tokenB}`,
        `every browser API request uses a real stored owner Bearer (${request.method} ${pathnameOf(request.url)})`,
      );
      for (const secret of [deviceSecret, tokenA, tokenB]) {
        assert.equal(request.url.includes(secret), false, `no credential value appears in a browser URL (${pathnameOf(request.url)})`);
      }
      for (const value of [identifierA, mappingIdentifier, maskedIdentifierA, maskedMappingIdentifier, rawSentinel1, rawSentinel2, rawSentinelConflict]) {
        assert.equal(request.url.includes(value), false, `no account identifier or raw text appears in a browser URL (${pathnameOf(request.url)})`);
      }
      if (request.postData) {
        assert.equal(request.postData.includes(deviceSecret), false, "the shortcut device secret never reaches the browser");
        assert.equal(request.postData.includes(rawSentinel1), false, "the raw notification text 1 never enters a browser payload");
        assert.equal(request.postData.includes(rawSentinel2), false, "the raw notification text 2 never enters a browser payload");
        assert.equal(request.postData.includes(rawSentinelConflict), false, "the conflicting raw notification text never enters a browser payload");
        assert.equal(request.postData.includes(identifierA), false, "the notification account identifier never enters a browser payload");
      }
    }
    const collectionPosts = browserApiRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/notification-imports");
    assert.equal(collectionPosts.length, 0, "the browser never submits a raw notification import");
    assert.equal(browserApiRequests.some((request) => pathnameOf(request.url).includes("/device-authority")), false, "the browser never issues or revokes a device authority");
    const browserApprovals = browserApiRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notification-imports/${import1.id}/approve`);
    assert.equal(browserApprovals.length, 2, "the browser sent the lost approval and its identical retry");
    const browserRejects = browserApiRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notification-imports/${import2.id}/reject`);
    assert.equal(browserRejects.length, 1, "the browser rejected import 2 exactly once");
    const browserMappingDeletes = browserApiRequests.filter((request) => request.method === "DELETE" && /^\/api\/v1\/notification-imports\/mappings\/[^/]+$/.test(pathnameOf(request.url)));
    assert.equal(browserMappingDeletes.length, 1, "the browser deleted the mapping exactly once");
    const bodiesWithMappingIdentifier = browserApiRequests.filter((request) => (request.postData || "").includes(mappingIdentifier));
    assert.equal(bodiesWithMappingIdentifier.length, 1, "the typed full mapping identifier appears only in the mapping create payload");

    const finalStoredSession = await storedSessionRaw();
    for (const value of [identifierA, mappingIdentifier, rawSentinel1, rawSentinel2, deviceSecret]) {
      assert.equal(finalStoredSession.includes(value), false, "browser storage never keeps a full identifier, raw text or device secret");
    }
    const consoleEntries = await evaluate("window.__h.consoleEntries()");
    const fatalConsole = consoleEntries.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    assert.deepEqual(fatalConsole, [], `the real browser raised no fatal console error: ${JSON.stringify(consoleEntries)}`);
    assert.deepEqual(browserExceptions, [], "the real browser raised no uncaught exception");

    const finalImports = await importRows(ownerA.id);
    assert.equal(finalImports.length, 2, "SQL has exactly two owner-A import rows");
    const finalApproveRow = finalImports.find((row) => row[1] === requestIDApprove);
    const finalRejectRow = finalImports.find((row) => row[1] === requestIDReject);
    assert.equal(finalApproveRow[2], "committed");
    assert.equal(finalApproveRow[3], committedTxnID);
    assert.equal(finalApproveRow[4], approvalKey);
    assert.equal(finalRejectRow[2], "rejected");
    assert.equal(finalRejectRow[3], "");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "SQL confirms exactly one owner-A ledger transaction for the whole lifecycle");
    assert.equal((await ownerTxnRows(ownerA.id))[0][0], committedTxnID);
    assert.equal((await mappingRows(ownerA.id)).length, 0, "SQL confirms the mapping was deleted");
    const mutations = await mutationRows(ownerA.id);
    assert.equal(mutations.length, 1, "one durable transaction receipt exists for the committed import");
    assert.equal(mutations[0][0], "transaction.create");
    assert.equal(mutations[0][1], `bank-import:${requestIDApprove}`);
    assert.equal(mutations[0][2], "completed");

    const [sourceTextRow] = await sqlRows(`SELECT position('${rawSentinel1}' in source_text) FROM bank_notification_imports WHERE owner_id = '${ownerA.id}' AND request_id = '${requestIDApprove}'`);
    assert.ok(Number(sourceTextRow[0]) > 0, "the server retained the canonical raw notification text; the browser never needed it");

    assert.equal(await sessionOwner(), ownerB.id, "the last browser session is owner B");
    console.log(`PASS: real-API bank imports acceptance — shortcut-seeded pending rows (real 409 body conflict), UI approve with lost committed response + identical-key retry and one ledger row, exact browser key/body replay + real key 409, UI reject with no ledger row, full-identifier mapping create/mask/delete, owner scoping (API+browser), deep link and 375 px layout. same-key/different-body status=${sameKeyDifferentBodyStatus}.`);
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
