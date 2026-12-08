// Disposable REAL-API proof for the two remaining web Sổ nợ failure modes.
//
// This closes the open parity gaps "server-side link failure after the wallet
// write" and "browser lost-response create retry" for the obligations slice.
// It does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates synthetic owner A through the supported HTTP login and a distinct
//    synthetic owner B through the development OAuth fixture, plus one ordinary
//    wallet, one expense category and one obligation through the supported
//    owner APIs.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/obligations in headless Chromium at
//    375 px with owner A's stored session.
// 4. Server-side link failure: while the real pay sheet holds a validated draft,
//    a concurrent supported repayment (created + linked through the owner API)
//    reduces the remaining principal. Submitting the UI then commits the real
//    wallet transaction (HTTP 201) but the server rejects the link with a real
//    HTTP 400 because the amount now exceeds the remaining principal. The UI
//    keeps the committed transaction id in its pending-link state; after the
//    competing link is removed through the owner API, `Gắn lại` links the SAME
//    transaction once, with no second wallet transaction.
// 5. Browser lost-response create: the real UI POST commits a wallet transaction
//    (HTTP 201 plus one mutation receipt), CDP drops ONLY the browser response
//    at the Response stage, and the unchanged UI draft is retried with the exact
//    same Idempotency-Key and request bytes. The replay receipt and one ledger
//    row are proven, and the retry links the committed transaction exactly once.
// 6. Owner isolation: owner B cannot read owner A's obligations or ledger, and
//    B cannot link A's transaction into A's obligation.
//
// Product defects are reported as RED assertions; assertions are never
// weakened. If local real-API prerequisites are unavailable, the test throws a
// precise "BLOCKED" message instead of skipping. It never writes to a
// shared/dev/production database and never prints tokens/passwords. The psql
// access is read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/obligations-failure-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>obligations failure real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:obligations-failure-real-api'></script></body></html>`;
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const SESSION = window.__E2E_SESSION;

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

const ariaControl = (label) => {
  const root = activeDialog() || document;
  const control = root.querySelector('input[aria-label=' + JSON.stringify(label) + '], textarea[aria-label=' + JSON.stringify(label) + ']');
  if (!control) throw new Error("input not found: " + label);
  return control;
};

const ariaSelect = (label) => {
  const root = activeDialog() || document;
  const select = root.querySelector('select[aria-label=' + JSON.stringify(label) + ']');
  if (!select) throw new Error("select not found: " + label);
  return select;
};

const dialogButton = (label) => {
  const sheet = activeDialog();
  if (!sheet) throw new Error("editor dialog is not open");
  return Array.prototype.slice.call(sheet.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label) || null;
};

const outsideDialogButton = (label) => Array.prototype.slice.call(document.querySelectorAll("button"))
  .filter((item) => !item.closest('[role="dialog"]'))
  .find((item) => (item.textContent || "").trim() === label) || null;

window.__h = {
  text() { return document.body.innerText; },
  dialogTitle() { const sheet = activeDialog(); return sheet ? sheet.getAttribute("aria-label") || "" : ""; },
  dialogText() { const sheet = activeDialog(); return sheet ? sheet.innerText || "" : ""; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  clickText(label) {
    const button = outsideDialogButton(label);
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
  buttonState(label) {
    const button = outsideDialogButton(label);
    return button ? { text: (button.textContent || "").trim(), disabled: button.disabled === true } : null;
  },
  dialogButtonState(label) {
    const button = dialogButton(label);
    return button ? { text: (button.textContent || "").trim(), disabled: button.disabled === true } : null;
  },
  setAria(label, value) { const control = ariaControl(label); setNativeValue(control, value); return control.value; },
  ariaValue(label) { return ariaControl(label).value; },
  selectValues(label) {
    return Array.prototype.map.call(ariaSelect(label).options, (option) => option.value);
  },
  selectAriaValue(label, value) {
    const select = ariaSelect(label);
    if (!Array.prototype.some.call(select.options, (option) => option.value === value)) {
      throw new Error("select option not found: " + value + " in " + label);
    }
    setNativeValue(select, value);
    return select.value;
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
    name: "obligations-failure-real-api-harness",
    resolveId(id) {
      if (id === "virtual:obligations-failure-real-api") return "\0virtual:obligations-failure-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:obligations-failure-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/obligations") {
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

test("real-API obligations failure acceptance: server-side link rejection after the wallet write, and lost-response create retry", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API obligations failure E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_obligations_failure_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `obligations-failure-a-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(24).toString("base64url")}`;
  const ownerEmailB = `obligations-failure-b-${suffix}@example.test`;
  const walletName = `Ví sổ nợ lỗi ${suffix}`;
  const categoryName = `Trả nợ lỗi ${suffix}`;
  const counterparty = `Chủ nợ lỗi ${suffix}`;
  const noteCompeting = `tra-truoc-${suffix}`;
  const noteRejectedLink = `tra-bi-tu-choi-${suffix}`;
  const noteLostResponse = `tra-mat-phan-hoi-${suffix}`;
  const principal = 1_000_000;
  const competingAmount = 500_000;
  const rejectedLinkAmount = 600_000;
  const lostResponseAmount = 150_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-obligations-failure-real-api-"));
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
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...process.env,
        DATABASE_URL: databaseURL,
        REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        APP_ENV: "development",
        OAUTH_FIXTURE_MODE: "true",
        JWT_SECRET: randomBytes(48).toString("hex"),
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Obligations Failure Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
      },
      stdio: "ignore",
    });
    await waitFor(async () => {
      if (apiProcess.exitCode !== null) throw new Error(`the API exited early with code ${apiProcess.exitCode}`);
      const response = await fetch(`${apiOrigin}/api/v1/health`).catch(() => null);
      if (!response || !response.ok) return false;
      const body = await response.json().catch(() => null);
      return body?.data?.status === "ok";
    }, "the real Go API to become healthy", 60_000);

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
      return { status: response.status, json, text };
    };

    const login = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: { email: ownerEmailA, password: ownerPasswordA } });
    assert.equal(login.status, 200, `synthetic owner A login failed with HTTP ${login.status}`);
    const tokenA = login.json?.data?.token;
    const ownerA = login.json?.data?.user;
    assert.ok(typeof tokenA === "string" && tokenA.length > 0, "owner A login returned an access token");
    assert.equal(ownerA?.email, ownerEmailA, "owner A login returned the synthetic owner");
    assert.match(ownerA.id, UUID_RE, "owner A has a UUID");
    const accountTimezone = typeof ownerA?.timezone === "string" && ownerA.timezone ? ownerA.timezone : "Asia/Ho_Chi_Minh";

    const ownerBSubject = `obligations-failure-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Obligations Failure Owner B")}`;
    const loginBResponse = await httpJson(fixtureCallback);
    assert.equal(loginBResponse.status, 200, `the development fixture login for owner B failed with HTTP ${loginBResponse.status}`);
    const tokenB = loginBResponse.json?.data?.token;
    const ownerB = loginBResponse.json?.data?.user;
    assert.ok(typeof tokenB === "string" && tokenB.length > 0, "owner B got a real access token");
    assert.match(ownerB.id, UUID_RE, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed with HTTP ${walletResponse.status}`);
    const wallet = walletResponse.json.data;
    assert.match(wallet.id, UUID_RE, "the synthetic wallet has a UUID");

    const categoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "expense_debt" },
    });
    assert.equal(categoryResponse.status, 201, `synthetic expense category creation failed with HTTP ${categoryResponse.status}`);
    const category = categoryResponse.json.data;
    assert.match(category.id, UUID_RE, "the synthetic category has a UUID");

    const obligationResponse = await apiA("/obligations", {
      method: "POST",
      body: { direction: "borrowed", principal_amount: principal, counterparty, due_on: "2026-12-31", note: `khoan-vay-${suffix}` },
    });
    assert.equal(obligationResponse.status, 201, `synthetic obligation creation failed with HTTP ${obligationResponse.status}`);
    const obligationID = obligationResponse.json.data.id;
    assert.match(obligationID, UUID_RE, "the synthetic obligation has a UUID");

    const ownerBLedger = await apiB("/transactions");
    assert.equal(ownerBLedger.status, 200);
    assert.deepEqual(ownerBLedger.json.data, [], "owner B starts with no ledger rows");
    const ownerBObligations = await apiB("/obligations");
    assert.equal(ownerBObligations.status, 200);
    assert.deepEqual(ownerBObligations.json.data, [], "owner B cannot read owner A's obligations");

    // Read-only psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const ownerTxnRows = () => sqlRows(`SELECT id, wallet_id, type, amount, coalesce(note, ''), included_in_reports FROM transactions WHERE owner_id = '${ownerA.id}' ORDER BY created_at, id`);
    const ownerTxnCount = async () => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${ownerA.id}'`))[0][0]);
    const obligationRows = () => sqlRows(`SELECT id, direction, principal_amount, counterparty, coalesce(note, ''), version, archived_at IS NOT NULL FROM obligations WHERE owner_id = '${ownerA.id}' ORDER BY created_at, id`);
    const linkRows = () => sqlRows(`SELECT obligation_id, transaction_id FROM obligation_repayments WHERE owner_id = '${ownerA.id}' ORDER BY created_at, transaction_id`);
    const linkCount = async () => Number((await sqlRows(`SELECT count(*) FROM obligation_repayments WHERE owner_id = '${ownerA.id}'`))[0][0]);
    const mutationRows = () => sqlRows(`SELECT operation, idempotency_key FROM transaction_mutations WHERE owner_id = '${ownerA.id}' ORDER BY created_at, id`);
    const mutationCount = async () => Number((await sqlRows(`SELECT count(*) FROM transaction_mutations WHERE owner_id = '${ownerA.id}'`))[0][0]);
    const getObligation = async () => {
      const response = await apiA("/obligations");
      assert.equal(response.status, 200, `obligations readback failed with HTTP ${response.status}`);
      const rows = response.json.data;
      assert.equal(rows.length, 1, "owner A has exactly one obligation");
      return rows[0];
    };
    const getTransactions = async () => {
      const response = await apiA("/transactions");
      assert.equal(response.status, 200, `ledger readback failed with HTTP ${response.status}`);
      return response.json.data;
    };

    // The Vite proxy reads VITE_BACKEND_URL when its config is evaluated.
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

    const session = {
      token: tokenA,
      user: ownerA,
      expiresAt: login.json.data.expires_at,
      refreshToken: login.json.data.refresh_token,
      refreshExpiresAt: login.json.data.refresh_expires_at,
    };

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-obligations-failure-real-api-chrome-"));
    chrome = spawn(chromePath, [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--remote-debugging-port=0",
      `--user-data-dir=${chromeProfile}`,
      "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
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
    const droppedCommittedResponses = [];
    let dropCommittedRepaymentResponse = false;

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
        const isCommittedRepayment = dropCommittedRepaymentResponse
          && paused.request.method === "POST"
          && pathnameOf(paused.request.url) === "/api/v1/transactions"
          && Boolean(paused.responseStatusCode);
        if (isCommittedRepayment) {
          // The request already reached the backend and committed; dropping the
          // response makes the browser see an ambiguous network failure.
          droppedCommittedResponses.push({
            kind: "repayment-create",
            url: paused.request.url,
            status: paused.responseStatusCode,
          });
          dropCommittedRepaymentResponse = false;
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
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(session)};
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
    const dialogButtonState = (label) => evaluate(`window.__h.dialogButtonState(${JSON.stringify(label)})`);
    const setAria = (label, value) => evaluate(`window.__h.setAria(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const ariaValue = (label) => evaluate(`window.__h.ariaValue(${JSON.stringify(label)})`);
    const selectValues = (label) => evaluate(`window.__h.selectValues(${JSON.stringify(label)})`);
    const selectAriaValue = (label, value) => evaluate(`window.__h.selectAriaValue(${JSON.stringify(label)}, ${JSON.stringify(value)})`);

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialog = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => (await dialogTitle()) === "", "the dialog to close", 15_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForSelectValue = (label, value, timeout = 20_000) =>
      waitFor(async () => (await selectValues(label)).includes(value), `select ${label} to include ${value}`, timeout);
    const waitForResponse = (request, status, timeout = 15_000) =>
      waitFor(() => networkResponses.some((response) => response.requestId === request.requestId && response.status === status), `HTTP ${status} for ${request.method} ${pathnameOf(request.url)}`, timeout);

    const responseBody = async (request) => {
      const result = await call("Network.getResponseBody", { requestId: request.requestId });
      const raw = result.base64Encoded ? Buffer.from(result.body, "base64").toString("utf8") : result.body;
      return JSON.parse(raw);
    };

    const navigateToObligations = async () => {
      await call("Page.navigate", { url: `${webOrigin}/account/obligations` });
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
        console.error("MODULE RESPONSES", JSON.stringify(networkResponses.filter((response) => /virtual|router|\.vite|@vite/.test(response.url)).slice(0, 40)));
        console.error("BROWSER LOGS", JSON.stringify(browserLogs.slice(0, 40)));
        throw error;
      }
      await waitForBody("Sổ nợ", 60_000);
    };

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap and the seeded obligation.
    // ------------------------------------------------------------------
    await navigateToObligations();
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores owner A's real session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody(counterparty);
    assert.ok(await hasText("1.000.000 đ"), "the seeded obligation shows its real remaining amount");
    assert.ok(await hasText("Đã trả 0 đ / 1.000.000 đ"), "the fresh obligation shows zero repaid");
    assert.equal(await linkCount(), 0, "the disposable database starts with no repayment links");
    assert.equal(await ownerTxnCount(), 0, "the disposable database starts with no ledger rows");

    // ------------------------------------------------------------------
    // Phase 2 — a real server-side rejection after the wallet transaction
    // commits. A concurrent supported repayment reduces the remaining
    // principal between the UI validation and the submit, so the link is
    // rejected with a real HTTP 400 while the wallet row already exists.
    // ------------------------------------------------------------------
    await clickText("Ghi trả nợ");
    await waitForDialog("Ghi trả nợ");
    await waitForSelectValue("Chọn ví trả gốc", wallet.id);
    await setAria("Số tiền", String(rejectedLinkAmount));
    await selectAriaValue("Chọn ví trả gốc", wallet.id);
    await waitForSelectValue("Chọn danh mục trả gốc", category.id);
    await selectAriaValue("Chọn danh mục trả gốc", category.id);
    await setAria("Ghi chú", noteRejectedLink);
    assert.equal((await dialogButtonState("Ghi và gắn")).disabled, false, "the validated repayment draft can be submitted");

    // A concurrent tab records and links another repayment first, so the
    // remaining principal drops below the open draft's amount.
    const competingCreate = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: wallet.id,
        category_id: category.id,
        jar_id: null,
        type: "expense",
        amount: competingAmount,
        occurred_at: new Date().toISOString(),
        note: noteCompeting,
        included_in_reports: true,
        travel_event_id: null,
      },
    });
    assert.equal(competingCreate.status, 201, `the concurrent repayment creation failed with HTTP ${competingCreate.status}`);
    const competingTxn = competingCreate.json.data;
    const competingLink = await apiA(`/obligations/${obligationID}/repayments/${competingTxn.id}`, { method: "POST" });
    assert.equal(competingLink.status, 200, `the concurrent repayment link failed with HTTP ${competingLink.status}`);
    let obligation = await getObligation();
    assert.equal(obligation.repaid_amount, competingAmount, "the concurrent repayment reduced the server remaining amount");
    assert.equal(obligation.remaining_amount, principal - competingAmount);

    const failedLinkMark = networkRequests.length;
    await clickDialogText("Ghi và gắn");
    await waitForBody("Đã ghi giao dịch nhưng chưa gắn được vào khoản này.");
    assert.ok(await hasText("Gắn lại"), "the failed link offers the link-only retry");
    await waitForDialogClosed();

    const rejectedPosts = networkRequests.slice(failedLinkMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions");
    assert.equal(rejectedPosts.length, 1, "the browser sent exactly one wallet transaction POST before the link was rejected");
    const rejectedCreate = rejectedPosts[0];
    await waitForResponse(rejectedCreate, 201);
    assert.equal(rejectedCreate.headers.authorization, `Bearer ${tokenA}`, "the rejected-link wallet create used owner A's real Bearer");
    const rejectedKey = rejectedCreate.headers["idempotency-key"];
    assert.ok(typeof rejectedKey === "string" && rejectedKey.length > 0, "the rejected-link wallet create carried an Idempotency-Key");
    const rejectedBodyJSON = JSON.parse(rejectedCreate.postData);
    assert.equal(rejectedBodyJSON.amount, rejectedLinkAmount);
    assert.equal(rejectedBodyJSON.note, noteRejectedLink);

    await waitFor(async () => (await getTransactions()).length === 2, "the rejected-link wallet transaction to be committed", 20_000);
    const transactionsAfterRejection = await getTransactions();
    const rejectedTxn = transactionsAfterRejection.find((row) => row.note === noteRejectedLink);
    assert.ok(rejectedTxn, "the wallet transaction exists even though the link was rejected");
    assert.equal(await ownerTxnCount(), 2, "read-only SQL shows the wallet write committed before the rejected link");
    assert.equal(await linkCount(), 1, "the rejected link created no obligation link");

    const failedLinkRequest = networkRequests.slice(failedLinkMark)
      .find((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/obligations/${obligationID}/repayments/${rejectedTxn.id}`);
    assert.ok(failedLinkRequest, "the UI tried to link the created transaction id");
    await waitForResponse(failedLinkRequest, 400);
    const failedLinkProblem = await responseBody(failedLinkRequest);
    assert.equal(failedLinkProblem?.detail, "Khoản vay hoặc giao dịch trả gốc không hợp lệ.", "the real server rejected the link because the amount now exceeds the remaining principal");

    obligation = await getObligation();
    assert.equal(obligation.repaid_amount, competingAmount, "the rejected link left the server repaid amount unchanged");
    assert.equal(obligation.remaining_amount, principal - competingAmount);
    assert.deepEqual(obligation.repayment_transaction_ids, [competingTxn.id], "the rejected transaction is not linked yet");
    assert.equal((await linkRows()).length, 1, "read-only SQL still has only the concurrent link");
    assert.equal((await linkRows())[0][1], competingTxn.id);

    // The concurrent other-tab link is removed; the pending retry can now
    // link the SAME created transaction without any additional wallet write.
    const competingUnlink = await apiA(`/obligations/${obligationID}/repayments/${competingTxn.id}`, { method: "DELETE" });
    assert.equal(competingUnlink.status, 200, `removing the concurrent link failed with HTTP ${competingUnlink.status}`);
    assert.equal((await getObligation()).remaining_amount, principal, "removing the concurrent link restored the remaining amount");

    const retryLinkMark = networkRequests.length;
    await clickText("Gắn lại");
    await waitForNoBody("Đã ghi giao dịch nhưng chưa gắn được vào khoản này.");
    await waitForBody("Đã trả 600.000 đ / 1.000.000 đ");
    assert.ok(await hasText("400.000 đ"), "the successful link retry paints the new remaining amount");

    const retriedLinkRequests = networkRequests.slice(retryLinkMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/obligations/${obligationID}/repayments/${rejectedTxn.id}`);
    assert.equal(retriedLinkRequests.length, 1, "the retry links exactly once");
    await waitForResponse(retriedLinkRequests[0], 200);
    assert.equal(retriedLinkRequests[0].headers.authorization, `Bearer ${tokenA}`, "the link retry used owner A's real Bearer");

    obligation = await getObligation();
    assert.equal(obligation.repaid_amount, rejectedLinkAmount);
    assert.equal(obligation.remaining_amount, principal - rejectedLinkAmount);
    assert.deepEqual(obligation.repayment_transaction_ids, [rejectedTxn.id], "the retry linked the same created transaction");
    assert.equal(await ownerTxnCount(), 2, "the link retry created no second wallet transaction");
    assert.equal(await linkCount(), 1, "the retry left exactly one obligation link");
    const linkAfterRetry = await linkRows();
    assert.deepEqual(linkAfterRetry, [[obligationID, rejectedTxn.id]], "read-only SQL points the single link at the created transaction");
    assert.equal(
      networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions").length,
      1,
      "the whole phase posted exactly one wallet transaction from the browser",
    );
    assert.equal(await mutationCount(), 1, "the keyed browser repayment stored exactly one mutation receipt");

    // ------------------------------------------------------------------
    // Phase 3 — the real wallet create commits HTTP 201, CDP drops only the
    // browser response, and the unchanged UI draft retries with the exact
    // same Idempotency-Key and request bytes. The retry then links once.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/transactions*", requestStage: "Response" }] });
    dropCommittedRepaymentResponse = true;
    const lostCreateMark = networkRequests.length;
    await clickText("Ghi trả nợ");
    await waitForDialog("Ghi trả nợ");
    await waitForSelectValue("Chọn ví trả gốc", wallet.id);
    await setAria("Số tiền", String(lostResponseAmount));
    await selectAriaValue("Chọn ví trả gốc", wallet.id);
    await waitForSelectValue("Chọn danh mục trả gốc", category.id);
    await selectAriaValue("Chọn danh mục trả gốc", category.id);
    await setAria("Ghi chú", noteLostResponse);
    assert.equal((await dialogButtonState("Ghi và gắn")).disabled, false, "a valid lost-response draft can be submitted");
    await clickDialogText("Ghi và gắn");
    await waitFor(() => droppedCommittedResponses.length === 1, "the CDP layer to drop the committed repayment response", 20_000);
    assert.equal(droppedCommittedResponses[0].kind, "repayment-create");
    assert.equal(droppedCommittedResponses[0].status, 201, "the lost repayment response was a real HTTP 201 from the API");
    assert.equal(pathnameOf(droppedCommittedResponses[0].url), "/api/v1/transactions", "the lost response belongs to the real transaction endpoint");
    assert.deepEqual(browserLogs.filter((entry) => entry.startsWith("fetch-fail-error")), [], "the committed response was dropped through the page session");
    assert.equal(dropCommittedRepaymentResponse, false, "only one committed response was dropped");
    await call("Fetch.disable");
    await waitForDialog("Ghi trả nợ");

    const lostCreatePosts = networkRequests.slice(lostCreateMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions");
    assert.equal(lostCreatePosts.length, 1, "the browser sent exactly one wallet transaction POST before its response was lost");
    const lostCreate = lostCreatePosts[0];
    assert.equal(lostCreate.headers.authorization, `Bearer ${tokenA}`, "the lost wallet create used owner A's real Bearer");
    const lostCreateKey = lostCreate.headers["idempotency-key"];
    assert.ok(typeof lostCreateKey === "string" && lostCreateKey.length > 0, "the lost wallet create carried an Idempotency-Key");
    const lostCreateBody = JSON.parse(lostCreate.postData);
    assert.equal(lostCreateBody.wallet_id, wallet.id);
    assert.equal(lostCreateBody.category_id, category.id);
    assert.equal(lostCreateBody.type, "expense");
    assert.equal(lostCreateBody.amount, lostResponseAmount);
    assert.equal(lostCreateBody.note, noteLostResponse);

    // The backend committed the wallet row and its receipt before the retry;
    // the obligation link was never attempted because the create threw.
    await waitFor(async () => (await mutationCount()) === 2, "the real backend to commit the lost-response wallet receipt", 20_000);
    assert.equal(await ownerTxnCount(), 3, "the lost response already persisted exactly one extra wallet transaction");
    let mutationRowsAfterLoss = await mutationRows();
    assert.equal(mutationRowsAfterLoss.length, 2);
    assert.equal(mutationRowsAfterLoss[1][0], "transaction.create");
    assert.equal(mutationRowsAfterLoss[1][1], lostCreateKey, "SQL stored the exact browser key even though the response was lost");
    const committedLostTxn = (await getTransactions()).find((row) => row.note === noteLostResponse);
    assert.ok(committedLostTxn, "the committed lost-response transaction is readable through the API");
    assert.match(committedLostTxn.id, UUID_RE);
    obligation = await getObligation();
    assert.equal(obligation.repaid_amount, rejectedLinkAmount, "the lost-response create did not link yet");
    assert.equal(obligation.remaining_amount, principal - rejectedLinkAmount);
    assert.equal(await linkCount(), 1, "the lost-response create added no obligation link yet");

    // The browser still shows the editor with the unchanged frozen draft.
    assert.equal(await ariaValue("Số tiền"), "150.000", "the ambiguous create keeps the typed amount");
    assert.equal(await ariaValue("Ghi chú"), noteLostResponse, "the ambiguous create keeps the typed note");
    assert.equal((await dialogButtonState("Ghi và gắn")).disabled, false, "the ambiguous create stays retryable");

    const retryCreateMark = networkRequests.length;
    await clickDialogText("Ghi và gắn");
    await waitForDialogClosed();
    await waitForBody("Đã trả 750.000 đ / 1.000.000 đ");
    assert.ok(await hasText("250.000 đ"), "the successful retry paints the new remaining amount");

    const retriedCreatePosts = networkRequests.slice(retryCreateMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions");
    assert.equal(retriedCreatePosts.length, 1, "the UI retried the wallet create exactly once");
    const retriedCreate = retriedCreatePosts[0];
    await waitForResponse(retriedCreate, 200);
    assert.equal(retriedCreate.headers["idempotency-key"], lostCreateKey, "the create retry reuses the exact same Idempotency-Key");
    assert.equal(retriedCreate.postData, lostCreate.postData, "the create retry sends the exact frozen payload bytes");
    assert.equal(retriedCreate.headers.authorization, `Bearer ${tokenA}`, "the create retry used owner A's real Bearer");
    const retriedCreateResponse = await responseBody(retriedCreate);
    assert.equal(retriedCreateResponse?.meta?.mutation?.replayed, true, "the browser retry received the real replay receipt");
    assert.equal(retriedCreateResponse?.data?.id, committedLostTxn.id, "the replay returned the originally committed transaction");

    const retriedLink = networkRequests.slice(retryCreateMark)
      .find((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/obligations/${obligationID}/repayments/${committedLostTxn.id}`);
    assert.ok(retriedLink, "the retried create linked the originally committed transaction id");
    await waitForResponse(retriedLink, 200);

    obligation = await getObligation();
    assert.equal(obligation.repaid_amount, rejectedLinkAmount + lostResponseAmount);
    assert.equal(obligation.remaining_amount, principal - rejectedLinkAmount - lostResponseAmount);
    assert.deepEqual(obligation.repayment_transaction_ids, [rejectedTxn.id, committedLostTxn.id], "both repayment transactions are linked in server order");
    assert.equal(await ownerTxnCount(), 3, "the keyed retry appended no second ledger row");
    mutationRowsAfterLoss = await mutationRows();
    assert.equal(mutationRowsAfterLoss.length, 2, "the keyed retry appended no second mutation receipt");
    assert.equal(await linkCount(), 2, "the retry left exactly two obligation links");
    assert.deepEqual((await linkRows()).map((row) => row[1]), [rejectedTxn.id, committedLostTxn.id]);

    // ------------------------------------------------------------------
    // Phase 4 — owner isolation: B cannot read A's data or link A's row.
    // ------------------------------------------------------------------
    const ledgerB = await apiB("/transactions");
    assert.equal(ledgerB.status, 200);
    assert.deepEqual(ledgerB.json.data, [], "owner B cannot read owner A's ledger");
    const obligationsB = await apiB("/obligations");
    assert.equal(obligationsB.status, 200);
    assert.deepEqual(obligationsB.json.data, [], "owner B cannot read owner A's active obligations");
    const archivedB = await apiB("/obligations?archived=true");
    assert.equal(archivedB.status, 200);
    assert.deepEqual(archivedB.json.data, [], "owner B cannot read owner A's archived obligations");
    const crossOwnerLink = await apiB(`/obligations/${obligationID}/repayments/${committedLostTxn.id}`, { method: "POST" });
    assert.equal(crossOwnerLink.status, 400, "owner B's cross-owner link attempt is rejected by the real server");
    assert.equal(crossOwnerLink.json?.detail, "Khoản vay hoặc giao dịch trả gốc không hợp lệ.");
    assert.equal(await linkCount(), 2, "owner B's attempt wrote no link into owner A's data");

    // ------------------------------------------------------------------
    // Final audit — real writes, owner Bearer, exact SQL counts.
    // ------------------------------------------------------------------
    const writes = networkRequests.filter((request) => ["POST", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/"));
    assert.ok(writes.length > 0, "the browser did issue real API writes");
    writes.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenA}`, `every browser write used owner A's real Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal(networkRequests.some((request) => request.url.includes(tokenA)), false, "the token never appears in a browser URL");
    assert.deepEqual(browserExceptions, [], "the real browser raised no uncaught exception");
    assert.equal(
      networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions").length,
      3,
      "the browser posted the rejected-link create, the lost-response create and its replay retry",
    );
    assert.equal(await ownerTxnCount(), 3, "SQL holds the two browser transactions plus the competing API repayment");
    assert.equal(await linkCount(), 2, "SQL holds exactly the two linked browser transactions");
    const finalMutations = await mutationRows();
    assert.deepEqual(finalMutations.map((row) => row[0]), ["transaction.create", "transaction.create"], "each keyed browser create stored exactly one receipt");
    assert.deepEqual(finalMutations.map((row) => row[1]), [rejectedKey, lostCreateKey], "the receipts kept the exact keys the browser sent");
    const finalObligationRow = (await obligationRows())[0];
    assert.equal(finalObligationRow[0], obligationID);
    assert.equal(finalObligationRow[1], "borrowed");
    assert.equal(finalObligationRow[2], String(principal));
    assert.equal(finalObligationRow[3], counterparty);
    assert.equal(finalObligationRow[5], "1", "no obligation edit changed the seeded version");
    assert.equal(await sessionOwner(), ownerA.id, "the session survived the whole lifecycle");
    console.log("PASS: real-API obligations failure acceptance — a real HTTP 400 link rejection after the wallet commit keeps the created transaction id and a link-only retry links once; a committed HTTP 201 whose browser response is dropped is retried with the identical key/body (replay receipt, one ledger row) and links once; owner B cannot read or link owner A's data.");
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
