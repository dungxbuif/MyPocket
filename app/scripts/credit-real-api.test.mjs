// Disposable REAL-API end-to-end proof for the web Credit ledger slice.
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates a synthetic owner through the supported HTTP login, plus a basic
//    wallet, a credit wallet and credit-eligible expense/income categories
//    through the supported owner APIs.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/credit in headless Chromium at 375 px
//    with the stored synthetic owner session.
// 4. Proves the credit wallet selector, entry create and statement readback,
//    including the exact browser POST body/Idempotency-Key, an exact-key/body
//    replay that appends nothing, and a direct same-key/different-body 409.
// 5. Proves a payment from an ordinary wallet creates exactly one paired
//    transfer (source debit + credit adjustment), that an exact-key/body replay
//    appends no extra legs, and that the Credit UI never calls an ordinary
//    transaction mutation endpoint.
// 6. Proves delete of an entry and of a payment through the real UI/backend,
//    verifying balances and remaining rows after each step.
// 7. Feasible UI 409: a real entry POST is paused with CDP Fetch and its
//    Idempotency-Key is forced to a previously used key with a different body;
//    the real 409 keeps the sheet/draft and shows the save error.
// 8. Read-only SQL against the disposable database verifies row counts, the
//    paired payment legs, report exclusion and one receipt per real key.
//
// Product defects are reported as RED assertions; assertions are never weakened.
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. The psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/credit-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>credit real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:credit-real-api'></script></body></html>`;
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

const fieldFor = (labelText) => {
  const roots = [activeDialog(), document].filter(Boolean);
  for (const root of roots) {
    const labels = Array.prototype.slice.call(root.querySelectorAll("label"));
    const match = labels.find((label) => {
      const heading = label.firstElementChild;
      return (heading ? heading.textContent : label.textContent || "").trim() === labelText;
    });
    if (match) return match;
  }
  throw new Error("form field not found: " + labelText);
};

const ariaInput = (label) => {
  const root = activeDialog() || document;
  const input = root.querySelector('input[aria-label=' + JSON.stringify(label) + '], textarea[aria-label=' + JSON.stringify(label) + ']');
  if (!input) throw new Error("input not found: " + label);
  return input;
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
    return button ? { text: (button.textContent || "").trim(), disabled: button.disabled === true, busy: button.getAttribute("aria-busy") } : null;
  },
  dialogButtonState(label) {
    const button = dialogButton(label);
    return button ? { text: (button.textContent || "").trim(), disabled: button.disabled === true, busy: button.getAttribute("aria-busy") } : null;
  },
  setAria(label, value) { const input = ariaInput(label); setNativeValue(input, value); return input.value; },
  ariaValue(label) { return ariaInput(label).value; },
  setFieldInput(label, value) {
    const control = fieldFor(label).querySelector("input, textarea");
    if (!control) throw new Error("field input not found: " + label);
    setNativeValue(control, value);
    return control.value;
  },
  fieldOptions(label) {
    const select = fieldFor(label).querySelector("select");
    if (!select) throw new Error("field select not found: " + label);
    return Array.prototype.map.call(select.options, (option) => (option.textContent || "").trim());
  },
  setFieldSelect(label, optionText) {
    const select = fieldFor(label).querySelector("select");
    if (!select) throw new Error("field select not found: " + label);
    const option = Array.prototype.slice.call(select.options).find((item) => (item.textContent || "").trim() === optionText);
    if (!option) throw new Error("option not found: " + optionText + " in " + label + " options=" + Array.prototype.map.call(select.options, (item) => (item.textContent || "").trim()).join("|"));
    setNativeValue(select, option.value);
    return option.value;
  },
  fieldSelectedText(label) {
    const select = fieldFor(label).querySelector("select");
    return select && select.selectedIndex >= 0 ? (select.options[select.selectedIndex].textContent || "").trim() : "";
  },
  clickDeleteFor(kindLabel) {
    const target = "Xóa bút toán " + kindLabel;
    const button = Array.prototype.slice.call(document.querySelectorAll("button"))
      .filter((item) => !item.closest('[role="dialog"]'))
      .find((item) => item.getAttribute("aria-label") === target);
    if (!button) throw new Error("delete button not found: " + target);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  deleteButtonCount(kindLabel) {
    const target = "Xóa bút toán " + kindLabel;
    return Array.prototype.slice.call(document.querySelectorAll("button"))
      .filter((item) => !item.closest('[role="dialog"]'))
      .filter((item) => item.getAttribute("aria-label") === target).length;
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
    name: "credit-real-api-harness",
    resolveId(id) {
      if (id === "virtual:credit-real-api") return "\0virtual:credit-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:credit-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/credit") {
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

test("real-API credit browser acceptance: select wallet, entry+readback, exact-key replay, paired payment replay, UI 409, delete entry+payment balances", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API credit E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_credit_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `credit-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const basicWalletName = `Ví trả thẻ ${suffix}`;
  const creditWalletName = `Thẻ tín dụng ${suffix}`;
  const purchaseCategoryName = `Mua hàng thẻ ${suffix}`;
  const refundCategoryName = `Hoàn tiền thẻ ${suffix}`;
  const noteA = `mua-${suffix}`;
  const noteB = `hoan-${suffix}`;
  const noteC = `tra-${suffix}`;
  const noteConflict = `xung-dot-${suffix}`;
  const creditLimit = 50_000_000;
  const amountA = 120_000;
  const amountB = 20_000;
  const amountC = 50_000;
  const amountConflict = 130_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-credit-real-api-"));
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
        SEED_USER_NAME: "Credit Real API E2E",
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

    const basicResponse = await api("/wallets", {
      method: "POST",
      body: { name: basicWalletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(basicResponse.status, 201, `synthetic basic wallet creation failed with HTTP ${basicResponse.status}`);
    const basicWallet = basicResponse.json.data;

    const creditResponse = await api("/wallets", {
      method: "POST",
      body: { name: creditWalletName, type: "credit", opening_balance: 0, is_in_total: true, credit_limit: creditLimit },
    });
    assert.equal(creditResponse.status, 201, `synthetic credit wallet creation failed with HTTP ${creditResponse.status}`);
    const creditWallet = creditResponse.json.data;
    assert.match(creditWallet.id, UUID_RE, "the synthetic credit wallet has a UUID");
    assert.equal(creditWallet.type, "credit");
    assert.equal(creditWallet.credit_limit, creditLimit);

    const purchaseCategoryResponse = await api("/categories", {
      method: "POST",
      body: { name: purchaseCategoryName, kind: "expense", wallet_ids: [creditWallet.id], icon_key: "cart" },
    });
    assert.equal(purchaseCategoryResponse.status, 201, `synthetic purchase category creation failed with HTTP ${purchaseCategoryResponse.status}`);
    const purchaseCategory = purchaseCategoryResponse.json.data;

    const refundCategoryResponse = await api("/categories", {
      method: "POST",
      body: { name: refundCategoryName, kind: "income", wallet_ids: [creditWallet.id], icon_key: "cart" },
    });
    assert.equal(refundCategoryResponse.status, 201, `synthetic refund category creation failed with HTTP ${refundCategoryResponse.status}`);
    const refundCategory = refundCategoryResponse.json.data;

    const emptyLedger = await api("/transactions");
    assert.equal(emptyLedger.status, 200);
    assert.equal(emptyLedger.json.data.length, 0, "the disposable database starts with an empty ledger");

    // Read-only psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const ownerTxns = () => sqlRows(`SELECT id, wallet_id, type, amount, coalesce(credit_kind, ''), coalesce(credit_payment_id, ''), coalesce(transfer_id, ''), included_in_reports FROM transactions WHERE owner_id = '${owner.id}' ORDER BY created_at, id`);
    const ownerTxnCount = async () => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${owner.id}'`))[0][0]);
    const walletTxnCount = async (walletID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${owner.id}' AND wallet_id = '${walletID}'`))[0][0]);
    const mutationRows = () => sqlRows(`SELECT operation, idempotency_key FROM transaction_mutations WHERE owner_id = '${owner.id}' ORDER BY created_at, id`);
    const walletRows = () => sqlRows(`SELECT w.id, w.type, w.opening_balance + COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount WHEN t.type = 'expense' THEN -t.amount ELSE 0 END), 0) FROM wallets w LEFT JOIN transactions t ON t.wallet_id = w.id AND t.owner_id = w.owner_id WHERE w.owner_id = '${owner.id}' GROUP BY w.id, w.type, w.opening_balance, w.created_at ORDER BY w.created_at, w.id`);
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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-credit-real-api-chrome-"));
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
    let forceKey = "";
    let forcedRequestId = "";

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
        const isEntryPost = paused.request.method === "POST" && /^\/api\/v1\/credit\/wallets\/[^/]+\/entries$/.test(pathnameOf(paused.request.url));
        if (forceKey && isEntryPost) {
          const filtered = headers.filter((header) => header.name.toLowerCase() !== "idempotency-key");
          filtered.push({ name: "Idempotency-Key", value: forceKey });
          forcedRequestId = paused.requestId;
          send("Fetch.continueRequest", { requestId: paused.requestId, headers: filtered }, message.sessionId).catch(() => {});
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
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const dialogButtonState = (label) => evaluate(`window.__h.dialogButtonState(${JSON.stringify(label)})`);
    const setAria = (label, value) => evaluate(`window.__h.setAria(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const ariaValue = (label) => evaluate(`window.__h.ariaValue(${JSON.stringify(label)})`);
    const setFieldInput = (label, value) => evaluate(`window.__h.setFieldInput(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const setFieldSelect = (label, option) => evaluate(`window.__h.setFieldSelect(${JSON.stringify(label)}, ${JSON.stringify(option)})`);
    const fieldOptions = (label) => evaluate(`window.__h.fieldOptions(${JSON.stringify(label)})`);
    const fieldSelectedText = (label) => evaluate(`window.__h.fieldSelectedText(${JSON.stringify(label)})`);
    const clickDeleteFor = (kindLabel) => evaluate(`window.__h.clickDeleteFor(${JSON.stringify(kindLabel)})`);
    const deleteButtonCount = (kindLabel) => evaluate(`window.__h.deleteButtonCount(${JSON.stringify(kindLabel)})`);

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialog = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => (await dialogTitle()) === "", "the editor dialog to close", 15_000);
    const waitForDialogText = (needle, timeout = 20_000) => waitFor(async () => (await dialogText()).includes(needle), `the dialog to show ${needle}`, timeout);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForResponse = (request, status, timeout = 15_000) =>
      waitFor(() => networkResponses.some((response) => response.requestId === request.requestId && response.status === status), `HTTP ${status} for ${request.method} ${pathnameOf(request.url)}`, timeout);

    const statement = async () => {
      const response = await api(`/credit/wallets/${creditWallet.id}/statement`);
      assert.equal(response.status, 200, `credit statement readback failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const ledger = async () => {
      const response = await api("/transactions");
      assert.equal(response.status, 200, `ledger readback failed with HTTP ${response.status}`);
      return response.json.data;
    };

    const navigateToCredit = async () => {
      await call("Page.navigate", { url: `${webOrigin}/account/credit` });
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
      await waitForBody("Sổ tín dụng", 60_000);
    };

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap and wallet selection.
    // ------------------------------------------------------------------
    await navigateToCredit();
    assert.equal(await sessionOwner(), owner.id, "the browser stores the real synthetic owner session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody("Dư nợ hiện tại");
    assert.equal(await fieldSelectedText("Ví tín dụng"), creditWalletName, "the credit selector shows only the owned credit wallet");
    assert.deepEqual(await fieldOptions("Ví tín dụng"), [creditWalletName], "only the owned credit wallet is selectable");
    await waitForBody("Chưa có giao dịch tín dụng.");
    assert.equal(await hasText("50.000.000 đ"), true, "the statement shows the real credit limit");

    // ------------------------------------------------------------------
    // Phase 2 — UI validation: required draft fields and eligible sources.
    // ------------------------------------------------------------------
    await clickText("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch tín dụng");
    assert.equal((await dialogButtonState("Lưu")).disabled, true, "an empty entry cannot be saved");
    assert.deepEqual(await fieldOptions("Loại giao dịch"), ["Mua hàng", "Hoàn tiền", "Phí", "Lãi"], "all four credit entry kinds are offered");
    assert.ok((await fieldOptions("Nhóm")).includes(purchaseCategoryName), "the purchase category is available for the credit wallet");
    await clickDialogText("Hủy");
    await waitForDialogClosed();

    await clickText("Thanh toán thẻ");
    await waitForDialog("Thanh toán thẻ");
    assert.equal((await dialogButtonState("Lưu")).disabled, true, "an empty payment cannot be saved");
    assert.deepEqual(await fieldOptions("Ví thanh toán"), [basicWalletName], "the payment source list excludes the credit wallet and offers the ordinary wallet");
    await clickDialogText("Hủy");
    await waitForDialogClosed();

    // ------------------------------------------------------------------
    // Phase 3 — entry create through the real UI + statement readback.
    // ------------------------------------------------------------------
    await clickText("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch tín dụng");
    await setFieldSelect("Loại giao dịch", "Mua hàng");
    await waitFor(async () => (await fieldOptions("Nhóm")).includes(purchaseCategoryName), "the purchase category option", 15_000);
    await setFieldSelect("Nhóm", purchaseCategoryName);
    await setAria("Số tiền", String(amountA));
    await setFieldInput("Ghi chú", noteA);
    assert.equal((await dialogButtonState("Lưu")).disabled, false, "a valid entry can be saved");
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(noteA);
    await waitForBody("120.000 đ");
    await waitForBody("49.880.000 đ");

    let currentStatement = await statement();
    assert.equal(currentStatement.wallet_id, creditWallet.id);
    assert.equal(currentStatement.credit_limit, creditLimit);
    assert.equal(currentStatement.balance, -amountA, "one purchase reduces the signed credit balance");
    assert.equal(currentStatement.available_credit, creditLimit - amountA);
    assert.equal(currentStatement.items.length, 1, "the statement lists exactly one entry");
    let entryA = currentStatement.items[0];
    assert.equal(entryA.credit_kind, "purchase");
    assert.equal(entryA.type, "expense");
    assert.equal(entryA.amount, amountA);
    assert.equal(entryA.note, noteA);
    assert.equal(entryA.included_in_reports, true);
    assert.equal(await ownerTxnCount(), 1, "one real credit row exists in the disposable database");

    const entryCreates = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/entries`);
    assert.equal(entryCreates.length, 1, "the browser issued exactly one credit entry POST");
    const entryARequest = entryCreates[0];
    await waitForResponse(entryARequest, 201);
    const entryAKey = entryARequest.headers["idempotency-key"];
    assert.ok(typeof entryAKey === "string" && entryAKey.length > 0, "the entry POST carried an Idempotency-Key");
    const entryABody = JSON.parse(entryARequest.postData);
    assert.equal(entryABody.kind, "purchase");
    assert.equal(entryABody.category_id, purchaseCategory.id);
    assert.equal(entryABody.amount, amountA);
    assert.equal(entryABody.note, noteA);
    assert.equal(entryARequest.headers.authorization, `Bearer ${token}`, "the entry POST used the real owner Bearer");

    // Exact key + exact body replay: the server replays the receipt, no new row.
    const replayA = await httpJson(`${apiOrigin}${pathnameOf(entryARequest.url)}`, { method: "POST", rawBody: entryARequest.postData, token, headers: { "Idempotency-Key": entryAKey } });
    assert.equal(replayA.status, 200, "an exact-key/body entry replay answers 200");
    assert.equal(replayA.json?.meta?.mutation?.replayed, true, "the entry replay is marked as replayed");
    assert.equal(replayA.json?.data?.id, entryA.id, "the replay returns the original entry");
    assert.equal(await ownerTxnCount(), 1, "the exact-key/body entry replay appended no row");
    assert.equal((await statement()).items.length, 1, "the statement still has one entry after replay");

    // Same key with a different body must be rejected, not written again.
    const conflict = await httpJson(`${apiOrigin}${pathnameOf(entryARequest.url)}`, {
      method: "POST",
      rawBody: JSON.stringify({ ...entryABody, amount: entryABody.amount + 10_000 }),
      token,
      headers: { "Idempotency-Key": entryAKey },
    });
    assert.equal(conflict.status, 409, "a reused Idempotency-Key with a different body answers 409");
    assert.equal(conflict.json?.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(await ownerTxnCount(), 1, "the 409 appended no row");
    // ------------------------------------------------------------------
    // Phase 4 — refund entry readback.
    // ------------------------------------------------------------------
    await clickText("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch tín dụng");
    await setFieldSelect("Loại giao dịch", "Hoàn tiền");
    await waitFor(async () => (await fieldOptions("Nhóm")).includes(refundCategoryName), "the refund category option", 15_000);
    await setFieldSelect("Nhóm", refundCategoryName);
    await setAria("Số tiền", String(amountB));
    await setFieldInput("Ghi chú", noteB);
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(noteB);
    await waitForBody("100.000 đ");
    await waitForBody("49.900.000 đ");

    currentStatement = await statement();
    assert.equal(currentStatement.balance, -(amountA - amountB), "the refund raises the signed credit balance");
    assert.equal(currentStatement.available_credit, creditLimit - amountA + amountB);
    assert.equal(currentStatement.items.length, 2, "the statement lists both entries");
    const entryB = currentStatement.items.find((item) => item.note === noteB);
    assert.ok(entryB, "the refund entry is in the statement");
    assert.equal(entryB.credit_kind, "refund");
    assert.equal(entryB.type, "income");
    assert.equal(entryB.amount, amountB);
    assert.equal(entryB.included_in_reports, true);
    assert.equal(await ownerTxnCount(), 2, "two real credit rows exist");

    // ------------------------------------------------------------------
    // Phase 5 — payment from the ordinary wallet creates one paired transfer.
    // ------------------------------------------------------------------
    await clickText("Thanh toán thẻ");
    await waitForDialog("Thanh toán thẻ");
    await setFieldSelect("Ví thanh toán", basicWalletName);
    await setAria("Số tiền", String(amountC));
    await setFieldInput("Ghi chú", noteC);
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(noteC);
    await waitForBody("Thanh toán");
    await waitForBody("50.000 đ");
    await waitForBody("49.950.000 đ");

    currentStatement = await statement();
    assert.equal(currentStatement.balance, -(amountA - amountB) + amountC, "the payment raises the signed credit balance");
    assert.equal(currentStatement.available_credit, creditLimit - amountA + amountB + amountC);
    assert.equal(currentStatement.items.length, 3, "the statement lists two entries and one payment leg");
    const paymentCredit = currentStatement.items.find((item) => item.credit_kind === "payment");
    assert.ok(paymentCredit, "the credit payment leg is in the statement");
    assert.equal(paymentCredit.type, "income");
    assert.equal(paymentCredit.amount, amountC);
    assert.equal(paymentCredit.note, noteC);
    assert.equal(paymentCredit.included_in_reports, false);
    assert.match(paymentCredit.credit_payment_id, UUID_RE, "the payment leg carries a payment id");

    let ledgerRows = await ledger();
    assert.equal(ledgerRows.length, 4, "the ledger holds two entries plus the two payment legs");
    const sourceLeg = ledgerRows.find((row) => row.wallet_id === basicWallet.id);
    assert.ok(sourceLeg, "the ordinary wallet has exactly one payment leg");
    assert.equal(sourceLeg.type, "expense");
    assert.equal(sourceLeg.amount, amountC);
    assert.equal(sourceLeg.included_in_reports, false);
    assert.equal(sourceLeg.credit_payment_id, undefined, "the source debit links through transfer_id only");
    assert.equal(sourceLeg.credit_kind, undefined, "the source debit is an ordinary transfer leg");
    assert.equal(sourceLeg.transfer_id, paymentCredit.credit_payment_id, "both payment legs share the transfer id");
    assert.equal(ledgerRows.filter((row) => row.wallet_id === basicWallet.id).length, 1, "the payment creates exactly one source debit");
    assert.equal(await ownerTxnCount(), 4, "the payment created exactly two rows");
    assert.equal(await walletTxnCount(basicWallet.id), 1);
    assert.equal(await walletTxnCount(creditWallet.id), 3);

    let wallets = await api("/wallets");
    assert.equal(wallets.status, 200);
    assert.equal(wallets.json.data.find((item) => item.id === basicWallet.id).current_balance, -amountC, "the ordinary wallet balance reflects the payment");
    assert.equal(wallets.json.data.find((item) => item.id === creditWallet.id).current_balance, -(amountA - amountB) + amountC, "the credit wallet balance reflects the entries and payment");

    const paymentCreates = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/payments`);
    assert.equal(paymentCreates.length, 1, "the browser issued exactly one credit payment POST");
    const paymentRequest = paymentCreates[0];
    await waitForResponse(paymentRequest, 201);
    const paymentKey = paymentRequest.headers["idempotency-key"];
    assert.ok(typeof paymentKey === "string" && paymentKey.length > 0, "the payment POST carried an Idempotency-Key");
    const paymentBody = JSON.parse(paymentRequest.postData);
    assert.equal(paymentBody.source_wallet_id, basicWallet.id);
    assert.equal(paymentBody.amount, amountC);
    assert.equal(paymentBody.note, noteC);
    assert.equal(paymentRequest.headers.authorization, `Bearer ${token}`, "the payment POST used the real owner Bearer");

    // Exact key + exact body replay of the payment: no extra legs.
    const replayC = await httpJson(`${apiOrigin}${pathnameOf(paymentRequest.url)}`, { method: "POST", rawBody: paymentRequest.postData, token, headers: { "Idempotency-Key": paymentKey } });
    assert.equal(replayC.status, 200, "an exact-key/body payment replay answers 200");
    assert.equal(replayC.json?.meta?.mutation?.replayed, true, "the payment replay is marked as replayed");
    assert.equal(Array.isArray(replayC.json?.data), true);
    assert.equal(replayC.json.data.length, 2, "the payment replay returns the original pair");
    assert.deepEqual(
      replayC.json.data.map((row) => row.id).sort(),
      [sourceLeg.id, paymentCredit.id].sort(),
      "the payment replay returns the original two legs",
    );
    assert.equal(await ownerTxnCount(), 4, "the exact-key/body payment replay appended no legs");
    assert.equal(await walletTxnCount(basicWallet.id), 1);
    assert.equal(await walletTxnCount(creditWallet.id), 3);

    // ------------------------------------------------------------------
    // Phase 6 — UI 409: force a used key onto a different real body.
    // ------------------------------------------------------------------
    forceKey = entryAKey;
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/credit/wallets/*/entries", requestStage: "Request" }] });
    await clickText("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch tín dụng");
    await setFieldSelect("Loại giao dịch", "Mua hàng");
    await waitFor(async () => (await fieldOptions("Nhóm")).includes(purchaseCategoryName), "the purchase category option", 15_000);
    await setFieldSelect("Nhóm", purchaseCategoryName);
    await setAria("Số tiền", String(amountConflict));
    await setFieldInput("Ghi chú", noteConflict);
    await clickDialogText("Lưu");
    await waitForDialogText("Không thể lưu thao tác tín dụng.");
    assert.equal(await dialogTitle(), "Thêm giao dịch tín dụng", "the 409 keeps the entry sheet open");
    assert.equal((await dialogButtonState("Lưu")).busy, null, "the failed save returns to an idle save control");
    assert.equal(await ariaValue("Số tiền"), "130.000", "the 409 keeps the typed draft amount");
    assert.ok(forcedRequestId, "the CDP Fetch layer actually paused and rewrote the entry request");
    await waitFor(() => networkResponses.some((response) => pathnameOf(response.url) === `/api/v1/credit/wallets/${creditWallet.id}/entries` && response.status === 409), "the forced entry request to answer 409", 15_000);
    assert.equal(await ownerTxnCount(), 4, "the UI 409 appended no row");
    assert.equal((await statement()).items.length, 3, "the statement is unchanged after the UI 409");
    forceKey = "";
    await call("Fetch.disable");
    await clickDialogText("Hủy");
    await waitForDialogClosed();
    assert.equal(await hasText(noteConflict), false, "the rejected draft note never appears in the statement");
    // ------------------------------------------------------------------
    // Phase 7 — delete a refund entry through the confirmation UI.
    // ------------------------------------------------------------------
    await clickDeleteFor("Hoàn tiền");
    await waitForDialog("Xóa bút toán tín dụng?");
    const deleteCopy = await dialogText();
    assert.ok(deleteCopy.includes("Dư nợ thẻ thay đổi ngay."), "the delete confirmation explains the debt change");
    assert.ok(deleteCopy.includes("Khoản thanh toán thẻ sẽ bị xóa cùng cả khoản trừ ở ví nguồn."), "the delete confirmation explains paired payment deletion");
    await clickDialogText("Xóa");
    await waitForDialogClosed();
    await waitForNoBody(noteB);
    await waitForBody("70.000 đ");
    await waitForBody("49.930.000 đ");

    currentStatement = await statement();
    assert.equal(currentStatement.balance, -(amountA - amountC), "deleting the refund leaves the purchase and payment");
    assert.equal(currentStatement.available_credit, creditLimit - amountA + amountC);
    assert.equal(currentStatement.items.length, 2, "the refund row is gone");
    assert.equal(currentStatement.items.some((item) => item.note === noteB), false, "the deleted refund is absent from the readback");
    assert.equal(await ownerTxnCount(), 3, "deleting one entry removed exactly one row");
    assert.equal(await walletTxnCount(basicWallet.id), 1);
    assert.equal(await walletTxnCount(creditWallet.id), 2);

    // ------------------------------------------------------------------
    // Phase 8 — delete the purchase entry through the UI.
    // ------------------------------------------------------------------
    await clickDeleteFor("Mua hàng");
    await waitForDialog("Xóa bút toán tín dụng?");
    await clickDialogText("Xóa");
    await waitForDialogClosed();
    await waitForNoBody(noteA);
    await waitForBody("50.000 đ");
    await waitForBody("50.050.000 đ");

    currentStatement = await statement();
    assert.equal(currentStatement.balance, amountC, "only the payment credit leg remains");
    assert.equal(currentStatement.available_credit, creditLimit + amountC);
    assert.equal(currentStatement.items.length, 1, "only the payment leg remains in the statement");
    assert.equal(currentStatement.items[0].credit_kind, "payment");
    assert.equal(await ownerTxnCount(), 2, "the purchase entry is gone; the paired payment legs remain");
    assert.equal(await walletTxnCount(creditWallet.id), 1);
    assert.equal(await walletTxnCount(basicWallet.id), 1);

    // ------------------------------------------------------------------
    // Phase 9 — delete the payment from the credit row: both legs must go.
    // ------------------------------------------------------------------
    assert.equal(await deleteButtonCount("Thanh toán"), 1, "the payment credit row exposes the shared delete control");
    await clickDeleteFor("Thanh toán");
    await waitForDialog("Xóa bút toán tín dụng?");
    await clickDialogText("Xóa");
    await waitForDialogClosed();
    await waitForNoBody(noteC);
    await waitForBody("Chưa có giao dịch tín dụng.");
    await waitForBody("0 đ");
    await waitForBody("50.000.000 đ");

    currentStatement = await statement();
    assert.equal(currentStatement.balance, 0, "deleting the payment removes both legs from the credit balance");
    assert.equal(currentStatement.available_credit, creditLimit);
    assert.equal(currentStatement.items.length, 0, "the statement is empty after deleting every row");
    assert.equal(await ownerTxnCount(), 0, "the paired payment delete removed the source leg too");
    assert.equal(await walletTxnCount(basicWallet.id), 0);
    assert.equal(await walletTxnCount(creditWallet.id), 0);
    ledgerRows = await ledger();
    assert.equal(ledgerRows.length, 0, "the owner ledger is empty after all deletes");

    wallets = await api("/wallets");
    assert.equal(wallets.status, 200);
    assert.equal(wallets.json.data.find((item) => item.id === basicWallet.id).current_balance, 0, "the ordinary wallet balance returns to zero");
    assert.equal(wallets.json.data.find((item) => item.id === creditWallet.id).current_balance, 0, "the credit wallet balance returns to zero");

    const finalRows = await walletRows();
    assert.equal(finalRows.find((row) => row[0] === basicWallet.id)[2], "0");
    assert.equal(finalRows.find((row) => row[0] === creditWallet.id)[2], "0");

    // ------------------------------------------------------------------
    // Phase 10 — browser traffic and receipt audit.
    // ------------------------------------------------------------------
    const writes = networkRequests.filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method));
    const ordinaryWrites = writes.filter((request) => pathnameOf(request.url).startsWith("/api/v1/transactions"));
    assert.equal(ordinaryWrites.length, 0, "the Credit UI never used an ordinary transaction mutation endpoint");

    const creditWrites = writes.filter((request) => pathnameOf(request.url).startsWith("/api/v1/credit/"));
    assert.ok(creditWrites.length > 0, "the browser did issue real Credit writes");
    creditWrites.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`, "every Credit browser write used the real owner Bearer");
    });

    const finalEntryCreates = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/entries`);
    const finalPaymentCreates = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/payments`);
    const entryDeletes = networkRequests.filter((request) => request.method === "DELETE" && /^\/api\/v1\/credit\/wallets\/[^/]+\/entries\/[^/]+$/.test(pathnameOf(request.url)));
    assert.equal(finalEntryCreates.length, 3, "two real entry creates plus the intercepted 409 attempt");
    assert.equal(finalPaymentCreates.length, 1, "exactly one real payment create");
    assert.equal(entryDeletes.length, 3, "the UI deleted two entries and one payment through the entry subresource");
    entryDeletes.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`);
    });
    await waitFor(() => entryDeletes.every((request) => networkResponses.some((response) => response.requestId === request.requestId && response.status === 204)), "every credit delete to answer 204", 15_000);
    assert.equal(networkRequests.some((request) => request.url.includes(token)), false, "the token never appears in a browser URL");

    const mutations = await mutationRows();
    assert.equal(mutations.length, 3, "one receipt per real create key; replays and the 409 added none");
    const entryReceipts = mutations.filter((row) => row[0] === "credit.entry.create");
    const paymentReceipts = mutations.filter((row) => row[0] === "credit.payment.create");
    assert.equal(entryReceipts.length, 2, "two entry receipts");
    assert.equal(paymentReceipts.length, 1, "one payment receipt");
    assert.ok(entryReceipts.some((row) => row[1] === entryAKey), "the first entry key has one receipt");
    assert.ok(paymentReceipts.some((row) => row[1] === paymentKey), "the payment key has one receipt");

    assert.equal(await sessionOwner(), owner.id, "the session survived the whole lifecycle");
    console.log("PASS: real-API credit acceptance — wallet select, entry+statement readback, exact-key replays, paired payment, UI 409, delete entry/payment balances, no ordinary transaction endpoint.");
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
