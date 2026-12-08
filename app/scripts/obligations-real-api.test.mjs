// Disposable REAL-API end-to-end proof for the web Sổ nợ (obligations) slice.
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates a synthetic owner through the supported HTTP login, plus one
//    ordinary wallet and one expense category through the supported owner APIs.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/obligations in headless Chromium at
//    375 px with the stored synthetic owner session.
// 4. Creates an obligation through the real editor, edits it, then proves a
//    real optimistic-version 409 keeps the edited draft and blocks save.
// 5. Records a direct repayment through the real pay sheet (wallet transaction
//    + obligation link) and reads back exactly one ledger transaction and one
//    obligation link in the API and in read-only SQL.
// 6. Unlinks the repayment through the real confirmation UI, proving the wallet
//    transaction remains and the outstanding amount is restored; re-links the
//    same transaction and proves the outstanding amount drops again with no
//    second ledger write.
// 7. Forces the obligation link (not the transaction create) to fail after the
//    wallet write, proving the UI keeps the created transaction id and the
//    "Gắn lại" retry links that same row without creating a duplicate.
// 8. Archives the obligation, checks active/archived filtering, and reloads the
//    deep-linked route (refresh) to prove the filters still read the real API.
//
// Product defects are reported as RED assertions; assertions are never weakened.
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. The psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/obligations-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>obligations real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:obligations-real-api'></script></body></html>`;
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
  clickAria(label) {
    const button = Array.prototype.slice.call(document.querySelectorAll("button"))
      .find((item) => item.getAttribute("aria-label") === label);
    if (!button) throw new Error("aria button not found: " + label);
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
    name: "obligations-real-api-harness",
    resolveId(id) {
      if (id === "virtual:obligations-real-api") return "\0virtual:obligations-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:obligations-real-api") return HARNESS_SOURCE;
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

test("real-API obligations browser acceptance: create/edit/409/direct-pay/unlink/relink/link-retry/archive", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API obligations E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_obligations_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `obligations-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const walletName = `Ví sổ nợ ${suffix}`;
  const categoryName = `Trả nợ ${suffix}`;
  const counterpartyCreate = `Chủ nợ E2E ${suffix}`;
  const counterpartyEdited = `Chủ nợ E2E đã sửa ${suffix}`;
  const noteCreate = `khoan-vay-${suffix}`;
  const notePay1 = `tra-goc-1-${suffix}`;
  const notePay2 = `tra-goc-2-${suffix}`;
  const principalCreate = 6_000_000;
  const principalEdited = 5_000_000;
  const principalConflictApi = 4_500_000;
  const principalConflictDraft = 3_000_000;
  const pay1 = 1_000_000;
  const pay2 = 500_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-obligations-real-api-"));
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
        JWT_SECRET: randomBytes(48).toString("hex"),
        SEED_USER_EMAIL: ownerEmail,
        SEED_USER_NAME: "Obligations Real API E2E",
        SEED_USER_PASSWORD: ownerPassword,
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

    const login = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: { email: ownerEmail, password: ownerPassword } });
    assert.equal(login.status, 200, `synthetic owner login failed with HTTP ${login.status}`);
    const token = login.json?.data?.token;
    const owner = login.json?.data?.user;
    assert.ok(typeof token === "string" && token.length > 0, "login returned an access token");
    assert.equal(owner?.email, ownerEmail, "login returned the synthetic owner");
    assert.match(owner.id, UUID_RE, "the synthetic owner has a UUID");
    const accountTimezone = typeof owner?.timezone === "string" && owner.timezone ? owner.timezone : "Asia/Ho_Chi_Minh";

    const api = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token });

    const walletResponse = await api("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed with HTTP ${walletResponse.status}`);
    const wallet = walletResponse.json.data;
    assert.match(wallet.id, UUID_RE, "the synthetic wallet has a UUID");

    const categoryResponse = await api("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "expense_debt" },
    });
    assert.equal(categoryResponse.status, 201, `synthetic expense category creation failed with HTTP ${categoryResponse.status}`);
    const category = categoryResponse.json.data;
    assert.match(category.id, UUID_RE, "the synthetic category has a UUID");

    const emptyLedger = await api("/transactions");
    assert.equal(emptyLedger.status, 200);
    assert.equal(emptyLedger.json.data.length, 0, "the disposable database starts with an empty ledger");
    const emptyObligations = await api("/obligations");
    assert.equal(emptyObligations.status, 200);
    assert.equal(emptyObligations.json.data.length, 0, "the disposable database starts with no obligations");

    // Read-only psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const ownerTxnRows = () => sqlRows(`SELECT id, wallet_id, type, amount, coalesce(note, ''), included_in_reports FROM transactions WHERE owner_id = '${owner.id}' ORDER BY created_at, id`);
    const ownerTxnCount = async () => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${owner.id}'`))[0][0]);
    const obligationRows = () => sqlRows(`SELECT id, direction, principal_amount, counterparty, coalesce(note, ''), version, archived_at IS NOT NULL FROM obligations WHERE owner_id = '${owner.id}' ORDER BY created_at, id`);
    const linkRows = () => sqlRows(`SELECT obligation_id, transaction_id FROM obligation_repayments WHERE owner_id = '${owner.id}' ORDER BY created_at, transaction_id`);
    const linkCount = async () => Number((await sqlRows(`SELECT count(*) FROM obligation_repayments WHERE owner_id = '${owner.id}'`))[0][0]);
    const getObligations = async (archived = false) => {
      const response = await api(archived ? "/obligations?archived=true" : "/obligations");
      assert.equal(response.status, 200, `obligations readback failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const getTransactions = async () => {
      const response = await api("/transactions");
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
      token,
      user: owner,
      expiresAt: login.json.data.expires_at,
      refreshToken: login.json.data.refresh_token,
      refreshExpiresAt: login.json.data.refresh_expires_at,
    };

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-obligations-real-api-chrome-"));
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
    const failedLinkURLs = [];
    let failNextRepaymentLink = false;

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
        const headers = Object.entries(paused.request.headers || {}).map(([name, value]) => ({ name, value: String(value) }));
        const isRepaymentLink = paused.request.method === "POST" && /^\/api\/v1\/obligations\/[^/]+\/repayments\/[^/]+$/.test(pathnameOf(paused.request.url));
        if (failNextRepaymentLink && isRepaymentLink) {
          failNextRepaymentLink = false;
          failedLinkURLs.push(paused.request.url);
          send("Fetch.failRequest", { requestId: paused.requestId, errorReason: "Failed" }, message.sessionId).catch(() => {});
        } else {
          send("Fetch.continueRequest", { requestId: paused.requestId, headers }, message.sessionId).catch(() => {});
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
        networkResponses.push({
          requestId: message.params.requestId,
          ts: Date.now(),
          status: message.params.response.status,
          url: message.params.response.url,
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
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const dialogButtonState = (label) => evaluate(`window.__h.dialogButtonState(${JSON.stringify(label)})`);
    const setAria = (label, value) => evaluate(`window.__h.setAria(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const ariaValue = (label) => evaluate(`window.__h.ariaValue(${JSON.stringify(label)})`);
    const selectValues = (label) => evaluate(`window.__h.selectValues(${JSON.stringify(label)})`);
    const selectAriaValue = (label, value) => evaluate(`window.__h.selectAriaValue(${JSON.stringify(label)}, ${JSON.stringify(value)})`);

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialog = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => (await dialogTitle()) === "", "the dialog to close", 15_000);
    const waitForDialogText = (needle, timeout = 20_000) => waitFor(async () => (await dialogText()).includes(needle), `the dialog to show ${needle}`, timeout);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForSelectValue = (label, value, timeout = 20_000) =>
      waitFor(async () => (await selectValues(label)).includes(value), `select ${label} to include ${value}`, timeout);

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
    // Phase 1 — real stored-session bootstrap on the deep-linked route.
    // ------------------------------------------------------------------
    await navigateToObligations();
    assert.equal(await sessionOwner(), owner.id, "the browser stores the real synthetic owner session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody("Chưa có khoản vay/nợ");
    const createAction = await evaluate(`window.__h.buttonState("Thêm")`);
    assert.ok(createAction && createAction.disabled === false, "the real Sổ nợ screen exposes the create action");

    // ------------------------------------------------------------------
    // Phase 2 — create through the real editor + API/SQL readback.
    // ------------------------------------------------------------------
    await clickText("Thêm");
    await waitForDialog("Thêm khoản vay/nợ");
    await setAria("Tiền gốc", String(principalCreate));
    await setAria("Đối tác", counterpartyCreate);
    await setAria("Ghi chú", noteCreate);
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(counterpartyCreate);

    const createRequests = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/obligations");
    assert.equal(createRequests.length, 1, "the browser issued exactly one obligation create POST");
    const createRequest = createRequests[0];
    await waitFor(() => networkResponses.some((response) => response.requestId === createRequest.requestId && response.status === 201), "the obligation create POST to answer 201", 15_000);
    const createKey = createRequest.headers["idempotency-key"];
    assert.ok(typeof createKey === "string" && createKey.length > 0, "the create POST carried an Idempotency-Key");
    assert.equal(createRequest.headers.authorization, `Bearer ${token}`, "the create POST used the real owner Bearer");
    const createBody = JSON.parse(createRequest.postData);
    assert.equal(createBody.direction, "borrowed");
    assert.equal(createBody.principal_amount, principalCreate);
    assert.equal(createBody.counterparty, counterpartyCreate);
    assert.equal(createBody.note, noteCreate);
    assert.match(createBody.due_on, /^\d{4}-\d{2}-\d{2}$/, "the create body carries a calendar due date");

    let obligations = await getObligations(false);
    assert.equal(obligations.length, 1, "the active API list has exactly one obligation");
    let obligation = obligations[0];
    assert.match(obligation.id, UUID_RE, "the created obligation has a UUID");
    assert.equal(obligation.direction, "borrowed");
    assert.equal(obligation.principal_amount, principalCreate);
    assert.equal(obligation.counterparty, counterpartyCreate);
    assert.equal(obligation.note, noteCreate);
    assert.equal(obligation.version, 1, "a fresh obligation starts at version 1");
    assert.equal(obligation.repaid_amount, 0);
    assert.equal(obligation.remaining_amount, principalCreate);
    // The API omits an empty projection (`json:",omitempty"`), so absent === none.
    assert.deepEqual(obligation.repayment_transaction_ids ?? [], [], "a fresh obligation has no repayment links");
    assert.deepEqual(await getObligations(true), [], "no obligation is archived yet");

    let obligationSQL = await obligationRows();
    assert.equal(obligationSQL.length, 1, "the disposable database has exactly one obligation row");
    assert.equal(obligationSQL[0][0], obligation.id);
    assert.equal(obligationSQL[0][1], "borrowed");
    assert.equal(obligationSQL[0][2], String(principalCreate));
    assert.equal(obligationSQL[0][3], counterpartyCreate);
    assert.equal(obligationSQL[0][5], "1");
    assert.equal(obligationSQL[0][6], "f", "the obligation is not archived");
    assert.equal(await linkCount(), 0);
    assert.equal(await ownerTxnCount(), 0);

    // An exact-key/body replay must not create a second debt.
    const replayCreate = await httpJson(`${apiOrigin}/api/v1/obligations`, {
      method: "POST", rawBody: createRequest.postData, token, headers: { "Idempotency-Key": createKey },
    });
    assert.equal(replayCreate.status, 200, "an exact-key/body obligation replay answers 200");
    assert.equal(replayCreate.json?.data?.id, obligation.id, "the replay returns the original obligation");
    assert.equal((await getObligations(false)).length, 1, "the obligation replay appended no row");
    const obligationID = obligation.id;

    // ------------------------------------------------------------------
    // Phase 3 — edit through the real editor with expected_version.
    // ------------------------------------------------------------------
    await clickText("Sửa");
    await waitForDialog("Sửa khoản vay/nợ");
    await setAria("Tiền gốc", String(principalEdited));
    await setAria("Đối tác", counterpartyEdited);
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(counterpartyEdited);

    const editRequests = networkRequests.filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `/api/v1/obligations/${obligationID}`);
    assert.equal(editRequests.length, 1, "the browser issued exactly one obligation PATCH");
    const editBody = JSON.parse(editRequests[0].postData);
    assert.equal(editBody.expected_version, 1, "the edit sends the loaded version");
    assert.equal(editBody.principal_amount, principalEdited);
    assert.equal(editBody.counterparty, counterpartyEdited);
    await waitFor(() => networkResponses.some((response) => response.requestId === editRequests[0].requestId && response.status === 200), "the obligation PATCH to answer 200", 15_000);

    obligation = (await getObligations(false))[0];
    assert.equal(obligation.version, 2, "a confirmed edit advances the version");
    assert.equal(obligation.principal_amount, principalEdited);
    assert.equal(obligation.counterparty, counterpartyEdited);
    assert.equal(obligation.remaining_amount, principalEdited);
    assert.equal((await obligationRows())[0][3], counterpartyEdited);

    // ------------------------------------------------------------------
    // Phase 4 — real optimistic-version 409 keeps the edited UI draft.
    // ------------------------------------------------------------------
    await clickText("Sửa");
    await waitForDialog("Sửa khoản vay/nợ");
    await setAria("Tiền gốc", String(principalConflictDraft));
    await setAria("Đối tác", `${counterpartyEdited} nháp`);

    // Advance the server version through the supported API while the stale
    // editor is open; the next UI save must lose the optimistic check.
    const forced = await api(`/obligations/${obligationID}`, {
      method: "PATCH",
      body: {
        direction: "borrowed",
        principal_amount: principalConflictApi,
        counterparty: counterpartyEdited,
        due_on: obligation.due_on,
        note: noteCreate,
        expected_version: obligation.version,
      },
    });
    assert.equal(forced.status, 200, "the concurrent supported edit advances the real version");
    assert.equal(forced.json.data.version, 3);

    await clickDialogText("Lưu");
    await waitForDialogText("Khoản vay đã được thay đổi ở nơi khác");
    assert.equal(await dialogTitle(), "Sửa khoản vay/nợ", "the 409 keeps the edit sheet open");
    assert.equal((await dialogButtonState("Lưu")).disabled, true, "the conflicted editor disables save");
    assert.equal(await ariaValue("Tiền gốc"), "3.000.000", "the 409 keeps the typed draft amount");
    const afterConflict = (await getObligations(false))[0];
    assert.equal(afterConflict.version, 3);
    assert.equal(afterConflict.principal_amount, principalConflictApi, "the stale UI save wrote nothing");

    await clickDialogText("Hủy và tải lại");
    await waitForDialogClosed();
    await waitForBody("4.500.000 đ");
    obligation = (await getObligations(false))[0];
    assert.equal(obligation.version, 3, "cancel-and-reload reads the server version");
    assert.equal(obligation.principal_amount, principalConflictApi);
    assert.equal(obligation.remaining_amount, principalConflictApi);

    // ------------------------------------------------------------------
    // Phase 5 — direct repayment: one wallet transaction + one link.
    // ------------------------------------------------------------------
    await clickText("Ghi trả nợ");
    await waitForDialog("Ghi trả nợ");
    await waitForSelectValue("Chọn ví trả gốc", wallet.id);
    await setAria("Số tiền", String(pay1));
    await selectAriaValue("Chọn ví trả gốc", wallet.id);
    // The category list is scoped to the chosen wallet, so it is populated only
    // after the wallet is selected.
    await waitForSelectValue("Chọn danh mục trả gốc", category.id);
    await selectAriaValue("Chọn danh mục trả gốc", category.id);
    await setAria("Ghi chú", notePay1);
    assert.equal((await dialogButtonState("Ghi và gắn")).disabled, false, "a valid repayment can be saved");
    await clickDialogText("Ghi và gắn");
    await waitForDialogClosed();
    await waitForBody("Lịch sử trả gốc");
    await waitForBody("3.500.000 đ");

    const payCreateRequests = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions");
    assert.equal(payCreateRequests.length, 1, "the browser issued exactly one repayment transaction POST");
    const payCreateRequest = payCreateRequests[0];
    await waitFor(() => networkResponses.some((response) => response.requestId === payCreateRequest.requestId && response.status === 201), "the repayment transaction POST to answer 201", 15_000);
    const payKey = payCreateRequest.headers["idempotency-key"];
    assert.ok(typeof payKey === "string" && payKey.length > 0, "the repayment transaction POST carried an Idempotency-Key");
    assert.equal(payCreateRequest.headers.authorization, `Bearer ${token}`, "the repayment create used the real owner Bearer");
    const payBody = JSON.parse(payCreateRequest.postData);
    assert.equal(payBody.wallet_id, wallet.id);
    assert.equal(payBody.category_id, category.id);
    assert.equal(payBody.type, "expense", "a borrowed repayment is an ordinary expense");
    assert.equal(payBody.amount, pay1);
    assert.equal(payBody.note, notePay1);
    assert.equal(payBody.jar_id, null);
    assert.equal(payBody.travel_event_id, null);
    assert.equal(payBody.included_in_reports, true);

    let transactions = await getTransactions();
    assert.equal(transactions.length, 1, "the direct repayment created exactly one ledger transaction");
    const txn1 = transactions[0];
    assert.match(txn1.id, UUID_RE);
    assert.equal(txn1.wallet_id, wallet.id);
    assert.equal(txn1.type, "expense");
    assert.equal(txn1.amount, pay1);
    assert.equal(txn1.note, notePay1);
    assert.equal(txn1.included_in_reports, true);

    obligations = await getObligations(false);
    obligation = obligations[0];
    assert.equal(obligation.repaid_amount, pay1);
    assert.equal(obligation.remaining_amount, principalConflictApi - pay1);
    assert.deepEqual(obligation.repayment_transaction_ids, [txn1.id], "the API projects exactly one linked transaction");

    const linkRequest = networkRequests.find((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/obligations/${obligationID}/repayments/${txn1.id}`);
    assert.ok(linkRequest, "the browser linked the created transaction through the repayment subresource");
    await waitFor(() => networkResponses.some((response) => response.requestId === linkRequest.requestId && response.status === 200), "the repayment link to answer 200", 15_000);
    assert.equal(linkRequest.headers.authorization, `Bearer ${token}`, "the link used the real owner Bearer");

    assert.equal(await ownerTxnCount(), 1, "read-only SQL shows exactly one ledger transaction");
    assert.equal(await linkCount(), 1, "read-only SQL shows exactly one obligation link");
    const firstLinkRows = await linkRows();
    assert.deepEqual(firstLinkRows, [[obligationID, txn1.id]], "the SQL link points at the created wallet transaction");
    const firstTxnRows = await ownerTxnRows();
    assert.equal(firstTxnRows.length, 1);
    assert.equal(firstTxnRows[0][0], txn1.id);
    assert.equal(firstTxnRows[0][1], wallet.id);
    assert.equal(firstTxnRows[0][2], "expense");
    assert.equal(firstTxnRows[0][3], String(pay1));
    assert.equal(firstTxnRows[0][4], notePay1);

    // Exact-key/body replay of the wallet create must not append a transaction.
    const replayPay = await httpJson(`${apiOrigin}/api/v1/transactions`, {
      method: "POST", rawBody: payCreateRequest.postData, token, headers: { "Idempotency-Key": payKey },
    });
    assert.equal(replayPay.status, 200, "an exact-key/body transaction replay answers 200");
    assert.equal(replayPay.json?.meta?.mutation?.replayed, true, "the transaction replay is marked as replayed");
    assert.equal(replayPay.json?.data?.id, txn1.id, "the replay returns the original transaction");
    assert.equal(await ownerTxnCount(), 1, "the exact-key/body transaction replay appended no row");
    assert.equal(await linkCount(), 1);

    // ------------------------------------------------------------------
    // Phase 6 — unlink keeps the wallet transaction, restores outstanding.
    // ------------------------------------------------------------------
    await clickAria(`Gỡ liên kết ${txn1.id}`);
    await waitForDialog("Gỡ liên kết trả gốc?");
    assert.ok((await dialogText()).includes("Giao dịch vẫn nằm trong sổ"), "unlink explains the wallet row is retained");
    await clickDialogText("Gỡ liên kết");
    await waitForDialogClosed();
    await waitForBody("4.500.000 đ");
    await waitForNoBody("Lịch sử trả gốc");

    obligation = (await getObligations(false))[0];
    assert.equal(obligation.repaid_amount, 0, "unlink restores the repaid amount to zero");
    assert.equal(obligation.remaining_amount, principalConflictApi, "unlink restores the outstanding amount");
    assert.deepEqual(obligation.repayment_transaction_ids ?? [], [], "unlink removes the projection");
    transactions = await getTransactions();
    assert.equal(transactions.length, 1, "unlink never deletes the wallet transaction");
    assert.equal(transactions[0].id, txn1.id);
    assert.equal(await ownerTxnCount(), 1, "read-only SQL still has the wallet transaction");
    assert.equal(await linkCount(), 0, "read-only SQL has no obligation link after unlink");
    assert.equal((await obligationRows())[0][6], "f", "unlink does not archive the obligation");

    // ------------------------------------------------------------------
    // Phase 7 — relink the same transaction, no second ledger write.
    // ------------------------------------------------------------------
    await clickText("Gắn trả gốc");
    await waitForDialog("Gắn giao dịch trả gốc");
    await waitForSelectValue("Chọn giao dịch trả gốc", txn1.id);
    await selectAriaValue("Chọn giao dịch trả gốc", txn1.id);
    await clickDialogText("Gắn giao dịch");
    await waitForDialogClosed();
    await waitForBody("Lịch sử trả gốc");
    await waitForBody("3.500.000 đ");

    obligation = (await getObligations(false))[0];
    assert.equal(obligation.repaid_amount, pay1);
    assert.equal(obligation.remaining_amount, principalConflictApi - pay1);
    assert.deepEqual(obligation.repayment_transaction_ids, [txn1.id], "relink points at the same transaction");
    assert.equal(await ownerTxnCount(), 1, "relink did not write another wallet transaction");
    assert.equal(await linkCount(), 1, "relink restored exactly one obligation link");
    assert.equal(networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions").length, 1, "relink issued no transaction POST");

    // ------------------------------------------------------------------
    // Phase 8 — a failed link keeps the created transaction id for retry.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/obligations/*/repayments/*", requestStage: "Request" }] });
    failNextRepaymentLink = true;
    await clickText("Ghi trả nợ");
    await waitForDialog("Ghi trả nợ");
    await waitForSelectValue("Chọn ví trả gốc", wallet.id);
    await setAria("Số tiền", String(pay2));
    await selectAriaValue("Chọn ví trả gốc", wallet.id);
    await waitForSelectValue("Chọn danh mục trả gốc", category.id);
    await selectAriaValue("Chọn danh mục trả gốc", category.id);
    await setAria("Ghi chú", notePay2);
    await clickDialogText("Ghi và gắn");
    await waitForDialogClosed();
    await waitForBody("Đã ghi giao dịch nhưng chưa gắn được vào khoản này.");
    await waitForBody("Gắn lại");

    await waitFor(async () => (await getTransactions()).length === 2, "the second wallet transaction to be committed", 20_000);
    transactions = await getTransactions();
    const txn2 = transactions.find((row) => row.note === notePay2);
    assert.ok(txn2, "the failed-link payment is still in the ledger");
    assert.notEqual(txn2.id, txn1.id);
    assert.equal(await ownerTxnCount(), 2, "the failed link still created the wallet transaction");
    assert.equal(await linkCount(), 1, "the failed link did not create a second obligation link");
    assert.ok(failedLinkURLs.some((url) => pathnameOf(url) === `/api/v1/obligations/${obligationID}/repayments/${txn2.id}`), "the UI tried to link the created transaction id and the network failed");

    obligation = (await getObligations(false))[0];
    assert.equal(obligation.repaid_amount, pay1, "the failed link did not change the outstanding amount");
    assert.equal(obligation.remaining_amount, principalConflictApi - pay1);
    assert.deepEqual(obligation.repayment_transaction_ids, [txn1.id], "the failed transaction is not linked yet");

    failNextRepaymentLink = false;
    await clickText("Gắn lại");
    await waitForNoBody("Đã ghi giao dịch nhưng chưa gắn được vào khoản này.");
    await waitForBody("3.000.000 đ");

    obligation = (await getObligations(false))[0];
    assert.equal(obligation.repaid_amount, pay1 + pay2);
    assert.equal(obligation.remaining_amount, principalConflictApi - pay1 - pay2);
    assert.deepEqual([...obligation.repayment_transaction_ids].sort(), [txn1.id, txn2.id].sort(), "both real transactions are linked");
    transactions = await getTransactions();
    assert.equal(transactions.length, 2, "the link retry created no third wallet transaction");
    assert.equal(networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions").length, 2, "exactly two wallet transactions were ever posted");
    const retryLinks = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/obligations/${obligationID}/repayments/${txn2.id}`);
    assert.equal(retryLinks.length, 2, "the failed attempt and the retry both target the same created transaction");
    assert.equal(await ownerTxnCount(), 2);
    assert.equal(await linkCount(), 2);
    const finalLinkRows = await linkRows();
    assert.deepEqual(finalLinkRows.map((row) => row[0]), [obligationID, obligationID]);
    assert.deepEqual([...finalLinkRows.map((row) => row[1])].sort(), [txn1.id, txn2.id].sort());
    await call("Fetch.disable");

    // ------------------------------------------------------------------
    // Phase 9 — archive, active/archived filters, refresh and deep link.
    // ------------------------------------------------------------------
    await clickText("Lưu trữ");
    await waitForDialog("Lưu trữ khoản vay?");
    assert.ok((await dialogText()).includes("Lịch sử trả gốc được giữ lại"), "archive explains repayment history is retained");
    await clickDialogText("Lưu trữ");
    await waitForDialogClosed();
    await waitForBody("Chưa có khoản vay/nợ");

    obligations = await getObligations(false);
    assert.equal(obligations.length, 0, "archiving removes the row from the active API list");
    const archived = await getObligations(true);
    assert.equal(archived.length, 1, "the archived API list has exactly one row");
    assert.equal(archived[0].id, obligationID);
    assert.equal(archived[0].remaining_amount, principalConflictApi - pay1 - pay2);
    assert.deepEqual([...archived[0].repayment_transaction_ids].sort(), [txn1.id, txn2.id].sort(), "archived history keeps both repayment links");
    assert.equal((await obligationRows())[0][6], "t", "read-only SQL marks the obligation archived");
    assert.equal(await ownerTxnCount(), 2, "archiving wrote no wallet transaction");
    assert.equal(await linkCount(), 2, "archiving kept both repayment links");

    await clickText("Đã lưu trữ");
    await waitForBody(counterpartyEdited);
    assert.ok((await hasText("Lịch sử trả gốc")), "the archived row keeps read-only repayment history");
    assert.ok((await hasText("1.000.000 đ")), "the first repayment amount is visible");
    assert.ok((await hasText("500.000 đ")), "the second repayment amount is visible");
    assert.equal(await hasText("Sửa"), false, "archived rows have no edit action");
    assert.equal(await hasText("Lưu trữ"), false, "archived rows have no archive action");
    assert.equal(await hasText("Gắn trả gốc"), false, "archived rows have no link action");
    assert.equal(await hasText("Ghi trả nợ"), false, "archived rows have no pay action");
    assert.equal(await hasText("Gỡ"), false, "archived rows have no unlink action");

    await clickText("Đang theo dõi");
    await waitForBody("Chưa có khoản vay/nợ");

    // Refresh the deep link: the default active filter stays empty and the
    // archived filter still reads the real API.
    const beforeRefresh = networkRequests.length;
    await call("Page.navigate", { url: `${webOrigin}/account/obligations` });
    await waitForHarness();
    await waitForBody("Sổ nợ");
    await waitForBody("Chưa có khoản vay/nợ");
    assert.equal(await sessionOwner(), owner.id, "the stored session survives the deep-link refresh");
    await clickText("Đã lưu trữ");
    await waitForBody(counterpartyEdited);
    assert.ok((await hasText("Lịch sử trả gốc")), "the refreshed archived filter still paints history");
    const refreshRequests = networkRequests.slice(beforeRefresh);
    assert.ok(refreshRequests.some((request) => request.url.includes("/api/v1/obligations?archived=true")), "the refreshed route re-read the archived API list");
    assert.equal((await getObligations(true)).length, 1, "the API still has the archived obligation after refresh");

    // ------------------------------------------------------------------
    // Final audit — real writes, owner Bearer, SQL counts.
    // ------------------------------------------------------------------
    const writes = networkRequests.filter((request) => ["POST", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/"));
    assert.ok(writes.length > 0, "the browser did issue real API writes");
    writes.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`, `every browser write used the real owner Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal(networkRequests.some((request) => request.url.includes(token)), false, "the token never appears in a browser URL");
    assert.deepEqual(browserExceptions, [], "the real browser raised no uncaught exception");

    assert.equal(networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions").length, 2, "exactly two real wallet transactions were posted across the lifecycle");
    assert.equal(await ownerTxnCount(), 2, "SQL confirms exactly two wallet transactions");
    assert.equal(await linkCount(), 2, "SQL confirms exactly two obligation links");
    const finalTxns = await ownerTxnRows();
    assert.equal(finalTxns.length, 2);
    finalTxns.forEach((row) => {
      assert.equal(row[1], wallet.id);
      assert.equal(row[2], "expense");
      assert.equal(row[5], "t", "repayment transactions stay report-included");
    });
    const finalObligations = await obligationRows();
    assert.equal(finalObligations.length, 1);
    assert.equal(finalObligations[0][6], "t");

    assert.equal(await sessionOwner(), owner.id, "the session survived the whole lifecycle");
    console.log("PASS: real-API obligations acceptance — create, edit, real 409 draft retention, one ledger transaction + one link, unlink/relink without a new write, failed-link retry without a duplicate, archive filters and deep-link refresh.");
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
