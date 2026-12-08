// Disposable REAL-API proof for the web Credit lost-response retry.
//
// This closes the open parity gap "browser lost-response retry" for the Credit
// slice. It does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates synthetic owner A through the supported HTTP login, a basic
//    wallet, a credit wallet and a credit-eligible purchase category through
//    the supported owner APIs, plus a second synthetic owner B through the
//    development OAuth fixture.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/credit in headless Chromium at 375 px
//    with owner A's stored session.
// 4. Entry: the real UI POST commits on the Go API, CDP drops ONLY the browser
//    response at the Response stage, the UI shows its ambiguous-retry notice,
//    and the unchanged draft is retried through the real UI with the exact same
//    Idempotency-Key and payload bytes. Read-only SQL proves one entry row, one
//    receipt, a true statement/wallet balance and no ordinary transaction write.
// 5. Payment: the same commit-then-lose-response-retry cycle for a paired card
//    payment, proving one receipt, exactly two ledger legs sharing one transfer
//    id, report exclusion, correct balances and no ordinary transaction write.
// 6. Owner isolation: owner B cannot read owner A's credit statement or see any
//    ledger/receipt row, and every Credit browser write used owner A's Bearer.
//
// Product defects are reported as RED assertions; assertions are never
// weakened. If local real-API prerequisites are unavailable, the test throws a
// precise "BLOCKED" message instead of skipping. It never writes to a shared,
// dev or production database and never prints tokens/passwords. The psql access
// is read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/credit-lost-response-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>credit lost response</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:credit-lost-response'></script></body></html>`;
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
  fieldInputValue(label) {
    const control = fieldFor(label).querySelector("input, textarea");
    return control ? control.value : "";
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
    name: "credit-lost-response-harness",
    resolveId(id) {
      if (id === "virtual:credit-lost-response") return "\0virtual:credit-lost-response";
      return null;
    },
    load(id) {
      if (id === "\0virtual:credit-lost-response") return HARNESS_SOURCE;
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

test("real-API credit browser lost-response acceptance: commit, drop only the browser response, retry entry and paired payment with the same key/body", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API credit lost-response E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_credit_lost_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `credit-lost-a-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(24).toString("base64url")}`;
  const ownerEmailB = `credit-lost-b-${suffix}@example.test`;
  const basicWalletName = `Ví trả thẻ ${suffix}`;
  const creditWalletName = `Thẻ tín dụng ${suffix}`;
  const purchaseCategoryName = `Mua hàng thẻ ${suffix}`;
  const noteEntry = `mat-phan-hoi-${suffix}`;
  const notePayment = `tra-mat-phan-hoi-${suffix}`;
  const creditLimit = 50_000_000;
  const amountEntry = 120_000;
  const amountPayment = 50_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-credit-lost-real-api-"));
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
        SEED_USER_NAME: "Credit Lost Response Owner A",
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
      return { status: response.status, json, text, headers: lowerHeaders(Object.fromEntries(response.headers)) };
    };

    const login = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: { email: ownerEmailA, password: ownerPasswordA } });
    assert.equal(login.status, 200, `synthetic owner A login failed with HTTP ${login.status}`);
    const tokenA = login.json?.data?.token;
    const ownerA = login.json?.data?.user;
    assert.ok(typeof tokenA === "string" && tokenA.length > 0, "owner A login returned an access token");
    assert.equal(ownerA?.email, ownerEmailA, "owner A login returned the synthetic owner");
    assert.match(ownerA.id, UUID_RE, "owner A has a UUID");
    const accountTimezone = typeof ownerA?.timezone === "string" && ownerA.timezone ? ownerA.timezone : "Asia/Ho_Chi_Minh";

    const ownerBSubject = `credit-lost-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Credit Lost Response Owner B")}`;
    const loginBResponse = await httpJson(fixtureCallback);
    assert.equal(loginBResponse.status, 200, `the development fixture login for owner B failed with HTTP ${loginBResponse.status}`);
    const tokenB = loginBResponse.json?.data?.token;
    const ownerB = loginBResponse.json?.data?.user;
    assert.ok(typeof tokenB === "string" && tokenB.length > 0, "owner B got a real access token");
    assert.match(ownerB.id, UUID_RE, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");
    assert.equal(ownerB.email, ownerEmailB);

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const basicResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: basicWalletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(basicResponse.status, 201, `synthetic basic wallet creation failed with HTTP ${basicResponse.status}`);
    const basicWallet = basicResponse.json.data;

    const creditResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: creditWalletName, type: "credit", opening_balance: 0, is_in_total: true, credit_limit: creditLimit },
    });
    assert.equal(creditResponse.status, 201, `synthetic credit wallet creation failed with HTTP ${creditResponse.status}`);
    const creditWallet = creditResponse.json.data;
    assert.match(creditWallet.id, UUID_RE, "the synthetic credit wallet has a UUID");
    assert.equal(creditWallet.type, "credit");
    assert.equal(creditWallet.credit_limit, creditLimit);

    const purchaseCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: purchaseCategoryName, kind: "expense", wallet_ids: [creditWallet.id], icon_key: "cart" },
    });
    assert.equal(purchaseCategoryResponse.status, 201, `synthetic purchase category creation failed with HTTP ${purchaseCategoryResponse.status}`);
    const purchaseCategory = purchaseCategoryResponse.json.data;

    const emptyLedger = await apiA("/transactions");
    assert.equal(emptyLedger.status, 200);
    assert.equal(emptyLedger.json.data.length, 0, "the disposable database starts with an empty ledger");

    // Read-only psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const ownerTxnRows = (ownerID) => sqlRows(`SELECT id, wallet_id, type, amount, coalesce(credit_kind, ''), coalesce(credit_payment_id, ''), coalesce(transfer_id, ''), included_in_reports FROM transactions WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const ownerTxnCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${ownerID}'`))[0][0]);
    const ownerMutationRows = (ownerID) => sqlRows(`SELECT operation, idempotency_key FROM transaction_mutations WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const ownerMutationCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transaction_mutations WHERE owner_id = '${ownerID}'`))[0][0]);
    const walletRows = (ownerID) => sqlRows(`SELECT w.id, w.type, w.opening_balance + COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount WHEN t.type = 'expense' THEN -t.amount ELSE 0 END), 0) FROM wallets w LEFT JOIN transactions t ON t.wallet_id = w.id AND t.owner_id = w.owner_id WHERE w.owner_id = '${ownerID}' GROUP BY w.id, w.type, w.opening_balance, w.created_at ORDER BY w.created_at, w.id`);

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-credit-lost-real-api-chrome-"));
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
    let dropEntryResponse = false;
    let dropPaymentResponse = false;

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
        const pathname = pathnameOf(paused.request.url);
        const isEntryPost = paused.request.method === "POST" && /^\/api\/v1\/credit\/wallets\/[^/]+\/entries$/.test(pathname);
        const isPaymentPost = paused.request.method === "POST" && /^\/api\/v1\/credit\/wallets\/[^/]+\/payments$/.test(pathname);
        const isDroppedEntry = dropEntryResponse && isEntryPost && paused.responseStatusCode;
        const isDroppedPayment = dropPaymentResponse && isPaymentPost && paused.responseStatusCode;
        if (isDroppedEntry || isDroppedPayment) {
          // The request already reached the backend and committed; dropping the
          // response makes the browser see an ambiguous network failure.
          droppedCommittedResponses.push({
            kind: isDroppedEntry ? "entry" : "payment",
            url: paused.request.url,
            status: paused.responseStatusCode,
          });
          if (isDroppedEntry) dropEntryResponse = false;
          if (isDroppedPayment) dropPaymentResponse = false;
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
    const setFieldInput = (label, value) => evaluate(`window.__h.setFieldInput(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const fieldInputValue = (label) => evaluate(`window.__h.fieldInputValue(${JSON.stringify(label)})`);
    const setFieldSelect = (label, option) => evaluate(`window.__h.setFieldSelect(${JSON.stringify(label)}, ${JSON.stringify(option)})`);
    const fieldOptions = (label) => evaluate(`window.__h.fieldOptions(${JSON.stringify(label)})`);
    const fieldSelectedText = (label) => evaluate(`window.__h.fieldSelectedText(${JSON.stringify(label)})`);

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialog = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => (await dialogTitle()) === "", "the editor dialog to close", 15_000);
    const waitForDialogText = (needle, timeout = 20_000) => waitFor(async () => (await dialogText()).includes(needle), `the dialog to show ${needle}`, timeout);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForResponse = (request, status, timeout = 15_000) =>
      waitFor(() => networkResponses.some((response) => response.requestId === request.requestId && response.status === status), `HTTP ${status} for ${request.method} ${pathnameOf(request.url)}`, timeout);

    const responseBody = async (request) => {
      const result = await call("Network.getResponseBody", { requestId: request.requestId });
      const raw = result.base64Encoded ? Buffer.from(result.body, "base64").toString("utf8") : result.body;
      return JSON.parse(raw);
    };

    const statement = async () => {
      const response = await apiA(`/credit/wallets/${creditWallet.id}/statement`);
      assert.equal(response.status, 200, `credit statement readback failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const walletsOfA = async () => {
      const response = await apiA("/wallets");
      assert.equal(response.status, 200, `wallet readback failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const walletBalance = async (walletID) => (await walletsOfA()).find((item) => item.id === walletID)?.current_balance;
    const sqlWalletBalance = async (walletID) => {
      const rows = await walletRows(ownerA.id);
      const row = rows.find((item) => item[0] === walletID);
      return row ? row[2] : null;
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
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores owner A's real session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody("Dư nợ hiện tại");
    assert.equal(await fieldSelectedText("Ví tín dụng"), creditWalletName, "the credit selector shows owner A's credit wallet");
    assert.deepEqual(await fieldOptions("Ví tín dụng"), [creditWalletName], "only the owned credit wallet is selectable");
    await waitForBody("Chưa có giao dịch tín dụng.");
    assert.equal(await hasText("50.000.000 đ"), true, "the statement shows the real credit limit");

    // ------------------------------------------------------------------
    // Phase 2 — entry: the backend commits, CDP drops only the browser
    // response, then the unchanged UI draft retries with the same key/body.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/credit/wallets/*/entries", requestStage: "Response" }] });
    dropEntryResponse = true;
    const entryMark = networkRequests.length;
    await clickText("Thêm giao dịch");
    await waitForDialog("Thêm giao dịch tín dụng");
    await setFieldSelect("Loại giao dịch", "Mua hàng");
    await waitFor(async () => (await fieldOptions("Nhóm")).includes(purchaseCategoryName), "the purchase category option", 15_000);
    await setFieldSelect("Nhóm", purchaseCategoryName);
    await setAria("Số tiền", String(amountEntry));
    await setFieldInput("Ghi chú", noteEntry);
    assert.equal((await dialogButtonState("Lưu")).disabled, false, "a valid entry can be saved");
    await clickDialogText("Lưu");
    await waitForDialogText("hệ thống sẽ không ghi trùng", 30_000);
    await waitFor(() => droppedCommittedResponses.length === 1, "the CDP layer to drop the committed entry response", 15_000);
    assert.equal(droppedCommittedResponses[0].kind, "entry", "the dropped response belongs to the entry create");
    assert.equal(droppedCommittedResponses[0].status, 201, "the lost entry response was a real HTTP 201 from the API");
    assert.equal(pathnameOf(droppedCommittedResponses[0].url), `/api/v1/credit/wallets/${creditWallet.id}/entries`, "the lost entry response belongs to the real entry endpoint");
    assert.deepEqual(browserLogs.filter((entry) => entry.startsWith("fetch-fail-error")), [], "the committed entry response was dropped through the page session");
    assert.equal(dropEntryResponse, false, "only one entry response was dropped");
    await call("Fetch.disable");

    const lostEntryPosts = networkRequests.slice(entryMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/entries`);
    assert.equal(lostEntryPosts.length, 1, "the browser sent exactly one entry POST before its response was lost");
    const lostEntry = lostEntryPosts[0];
    assert.equal(lostEntry.headers.authorization, `Bearer ${tokenA}`, "the lost entry POST used owner A's real Bearer");
    const lostEntryKey = lostEntry.headers["idempotency-key"];
    assert.ok(typeof lostEntryKey === "string" && lostEntryKey.length > 0, "the lost entry POST carried an Idempotency-Key");
    const lostEntryBody = JSON.parse(lostEntry.postData);
    assert.equal(lostEntryBody.kind, "purchase");
    assert.equal(lostEntryBody.category_id, purchaseCategory.id);
    assert.equal(lostEntryBody.amount, amountEntry);
    assert.equal(lostEntryBody.note, noteEntry);
    assert.ok(typeof lostEntryBody.occurred_at === "string" && lostEntryBody.occurred_at.length > 0, "the entry POST carries a frozen occurred_at");

    // The lost response was ambiguous precisely because the backend committed.
    await waitFor(async () => (await ownerMutationCount(ownerA.id)) === 1, "the real backend to commit the entry receipt before the browser retry", 20_000);
    let entryRows = await ownerTxnRows(ownerA.id);
    assert.equal(entryRows.length, 1, "the lost response already persisted exactly one credit entry row");
    const committedEntryId = entryRows[0][0];
    assert.match(committedEntryId, UUID_RE, "the committed entry has a real transaction id");
    assert.equal(entryRows[0][1], creditWallet.id, "the committed entry belongs to the credit wallet");
    assert.equal(entryRows[0][2], "expense", "a purchase persists as an expense");
    assert.equal(entryRows[0][3], String(amountEntry), "SQL stores the exact entry amount");
    assert.equal(entryRows[0][4], "purchase", "SQL stores credit_kind=purchase");
    assert.equal(entryRows[0][7], "t", "the purchase is included in reports");
    let mutationRows = await ownerMutationRows(ownerA.id);
    assert.equal(mutationRows.length, 1, "one entry receipt exists after the lost response");
    assert.equal(mutationRows[0][0], "credit.entry.create");
    assert.equal(mutationRows[0][1], lostEntryKey, "SQL stored the exact browser entry key even though the response was lost");

    let currentStatement = await statement();
    assert.equal(currentStatement.balance, -amountEntry, "the server statement already reflects the committed entry");
    assert.equal(currentStatement.available_credit, creditLimit - amountEntry);
    assert.equal(currentStatement.items.length, 1, "the statement has exactly one committed entry before the browser retry");
    assert.equal(currentStatement.items[0].note, noteEntry);

    // The browser still shows the editor and the frozen draft.
    assert.equal(await dialogTitle(), "Thêm giao dịch tín dụng", "the ambiguous entry keeps the sheet open");
    assert.equal(await ariaValue("Số tiền"), "120.000", "the ambiguous entry keeps the typed amount");
    assert.equal(await fieldInputValue("Ghi chú"), noteEntry, "the ambiguous entry keeps the typed note");
    assert.equal((await dialogButtonState("Lưu")).disabled, false, "the ambiguous entry stays retryable");

    const entryRetryMark = networkRequests.length;
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(noteEntry);
    await waitForBody("120.000 đ");
    await waitForBody("49.880.000 đ");
    const retriedEntryPosts = networkRequests.slice(entryRetryMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/entries`);
    assert.equal(retriedEntryPosts.length, 1, "the UI retried the entry exactly once");
    const retriedEntry = retriedEntryPosts[0];
    await waitForResponse(retriedEntry, 200);
    assert.equal(retriedEntry.headers["idempotency-key"], lostEntryKey, "the entry retry reuses the exact same Idempotency-Key");
    assert.equal(retriedEntry.postData, lostEntry.postData, "the entry retry sends the exact frozen payload bytes");
    assert.equal(retriedEntry.headers.authorization, `Bearer ${tokenA}`, "the entry retry used owner A's real Bearer");
    const retriedEntryResponse = await responseBody(retriedEntry);
    assert.equal(retriedEntryResponse?.meta?.mutation?.replayed, true, "the browser retry received the real replay receipt");

    entryRows = await ownerTxnRows(ownerA.id);
    assert.equal(entryRows.length, 1, "the keyed entry retry appended no second row");
    assert.equal(entryRows[0][0], committedEntryId, "the retry kept the original entry id");
    mutationRows = await ownerMutationRows(ownerA.id);
    assert.equal(mutationRows.length, 1, "the keyed entry retry appended no second receipt");
    currentStatement = await statement();
    assert.equal(currentStatement.items.length, 1, "the statement still has one entry after the retry");
    assert.equal(currentStatement.balance, -amountEntry, "the entry balance is true after the retry");
    assert.equal(await walletBalance(creditWallet.id), -amountEntry, "the credit wallet API balance is true after the retry");
    assert.equal(await sqlWalletBalance(creditWallet.id), String(-amountEntry), "the read-only SQL wallet balance is true after the retry");
    assert.equal(await ownerTxnCount(ownerA.id), 1, "SQL still holds exactly one entry row after the retry");

    // ------------------------------------------------------------------
    // Phase 3 — payment: the paired write commits, the browser response is
    // dropped, and the unchanged UI draft retries with the same key/body.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/credit/wallets/*/payments", requestStage: "Response" }] });
    dropPaymentResponse = true;
    const paymentMark = networkRequests.length;
    await clickText("Thanh toán thẻ");
    await waitForDialog("Thanh toán thẻ");
    assert.deepEqual(await fieldOptions("Ví thanh toán"), [basicWalletName], "the payment source list offers the ordinary wallet");
    await setFieldSelect("Ví thanh toán", basicWalletName);
    await setAria("Số tiền", String(amountPayment));
    await setFieldInput("Ghi chú", notePayment);
    assert.equal((await dialogButtonState("Lưu")).disabled, false, "a valid payment can be saved");
    await clickDialogText("Lưu");
    await waitForDialogText("hệ thống sẽ không ghi trùng", 30_000);
    await waitFor(() => droppedCommittedResponses.length === 2, "the CDP layer to drop the committed payment response", 15_000);
    assert.equal(droppedCommittedResponses[1].kind, "payment", "the second dropped response belongs to the payment create");
    assert.equal(droppedCommittedResponses[1].status, 201, "the lost payment response was a real HTTP 201 from the API");
    assert.equal(pathnameOf(droppedCommittedResponses[1].url), `/api/v1/credit/wallets/${creditWallet.id}/payments`, "the lost payment response belongs to the real payment endpoint");
    assert.deepEqual(browserLogs.filter((entry) => entry.startsWith("fetch-fail-error")), [], "the committed payment response was dropped through the page session");
    assert.equal(dropPaymentResponse, false, "only one payment response was dropped");
    await call("Fetch.disable");

    const lostPaymentPosts = networkRequests.slice(paymentMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/payments`);
    assert.equal(lostPaymentPosts.length, 1, "the browser sent exactly one payment POST before its response was lost");
    const lostPayment = lostPaymentPosts[0];
    assert.equal(lostPayment.headers.authorization, `Bearer ${tokenA}`, "the lost payment POST used owner A's real Bearer");
    const lostPaymentKey = lostPayment.headers["idempotency-key"];
    assert.ok(typeof lostPaymentKey === "string" && lostPaymentKey.length > 0, "the lost payment POST carried an Idempotency-Key");
    const lostPaymentBody = JSON.parse(lostPayment.postData);
    assert.equal(lostPaymentBody.source_wallet_id, basicWallet.id);
    assert.equal(lostPaymentBody.amount, amountPayment);
    assert.equal(lostPaymentBody.note, notePayment);
    assert.ok(typeof lostPaymentBody.occurred_at === "string" && lostPaymentBody.occurred_at.length > 0, "the payment POST carries a frozen occurred_at");

    await waitFor(async () => (await ownerMutationCount(ownerA.id)) === 2, "the real backend to commit the payment receipt before the browser retry", 20_000);
    let paymentRows = await ownerTxnRows(ownerA.id);
    assert.equal(paymentRows.length, 3, "the lost payment response already persisted exactly two paired legs");
    mutationRows = await ownerMutationRows(ownerA.id);
    assert.equal(mutationRows.length, 2, "the lost payment response added exactly one receipt");
    assert.equal(mutationRows[1][0], "credit.payment.create");
    assert.equal(mutationRows[1][1], lostPaymentKey, "SQL stored the exact browser payment key even though the response was lost");

    const sourceLeg = paymentRows.find((row) => row[1] === basicWallet.id);
    const creditPaymentLeg = paymentRows.find((row) => row[4] === "payment");
    assert.ok(sourceLeg, "the paired payment created one source-wallet debit");
    assert.ok(creditPaymentLeg, "the paired payment created one credit payment leg");
    assert.equal(sourceLeg[2], "expense", "the source leg is an expense");
    assert.equal(sourceLeg[3], String(amountPayment));
    assert.equal(sourceLeg[7], "f", "the source leg is excluded from reports");
    assert.equal(creditPaymentLeg[1], creditWallet.id, "the credit payment leg belongs to the credit wallet");
    assert.equal(creditPaymentLeg[2], "income", "the credit payment leg is an income adjustment");
    assert.equal(creditPaymentLeg[3], String(amountPayment));
    assert.equal(creditPaymentLeg[7], "f", "the credit payment leg is excluded from reports");
    assert.match(creditPaymentLeg[5], UUID_RE, "the credit payment leg carries a payment id");
    assert.equal(sourceLeg[6], creditPaymentLeg[5], "both payment legs share one transfer id");
    assert.equal(paymentRows.filter((row) => row[1] === basicWallet.id).length, 1, "the payment added exactly one source leg");
    assert.equal(paymentRows.filter((row) => row[1] === creditWallet.id).length, 2, "the credit wallet holds the entry and the payment leg");

    currentStatement = await statement();
    assert.equal(currentStatement.items.length, 2, "the statement has the entry and the payment credit leg");
    assert.equal(currentStatement.balance, -(amountEntry - amountPayment), "the statement balance reflects the committed payment");
    assert.equal(currentStatement.available_credit, creditLimit - amountEntry + amountPayment);
    assert.equal(await walletBalance(basicWallet.id), -amountPayment, "the ordinary wallet API balance reflects the payment");
    assert.equal(await walletBalance(creditWallet.id), -(amountEntry - amountPayment), "the credit wallet API balance reflects entry and payment");
    assert.equal(await sqlWalletBalance(basicWallet.id), String(-amountPayment), "the read-only SQL ordinary wallet balance is true");
    assert.equal(await sqlWalletBalance(creditWallet.id), String(-(amountEntry - amountPayment)), "the read-only SQL credit wallet balance is true");

    // The browser still shows the editor and the frozen draft.
    assert.equal(await dialogTitle(), "Thanh toán thẻ", "the ambiguous payment keeps the sheet open");
    assert.equal(await ariaValue("Số tiền"), "50.000", "the ambiguous payment keeps the typed amount");
    assert.equal(await fieldInputValue("Ghi chú"), notePayment, "the ambiguous payment keeps the typed note");
    assert.equal((await dialogButtonState("Lưu")).disabled, false, "the ambiguous payment stays retryable");

    const paymentRetryMark = networkRequests.length;
    await clickDialogText("Lưu");
    await waitForDialogClosed();
    await waitForBody(notePayment);
    await waitForBody("49.930.000 đ");
    const retriedPaymentPosts = networkRequests.slice(paymentRetryMark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/credit/wallets/${creditWallet.id}/payments`);
    assert.equal(retriedPaymentPosts.length, 1, "the UI retried the payment exactly once");
    const retriedPayment = retriedPaymentPosts[0];
    await waitForResponse(retriedPayment, 200);
    assert.equal(retriedPayment.headers["idempotency-key"], lostPaymentKey, "the payment retry reuses the exact same Idempotency-Key");
    assert.equal(retriedPayment.postData, lostPayment.postData, "the payment retry sends the exact frozen payload bytes");
    assert.equal(retriedPayment.headers.authorization, `Bearer ${tokenA}`, "the payment retry used owner A's real Bearer");
    const retriedPaymentResponse = await responseBody(retriedPayment);
    assert.equal(retriedPaymentResponse?.meta?.mutation?.replayed, true, "the browser payment retry received the real replay receipt");
    assert.equal(Array.isArray(retriedPaymentResponse?.data), true);
    assert.equal(retriedPaymentResponse.data.length, 2, "the payment replay returns the original two legs");

    paymentRows = await ownerTxnRows(ownerA.id);
    assert.equal(paymentRows.length, 3, "the keyed payment retry appended no extra legs");
    assert.deepEqual(
      paymentRows.filter((row) => row[4] === "payment").map((row) => row[0]),
      [creditPaymentLeg[0]],
      "the retry kept the original payment credit leg",
    );
    mutationRows = await ownerMutationRows(ownerA.id);
    assert.equal(mutationRows.length, 2, "the keyed payment retry appended no second receipt");
    currentStatement = await statement();
    assert.equal(currentStatement.items.length, 2, "the statement is unchanged after the payment retry");
    assert.equal(currentStatement.balance, -(amountEntry - amountPayment));
    assert.equal(await ownerTxnCount(ownerA.id), 3, "SQL still holds one entry plus two payment legs after the retry");
    assert.equal(await sqlWalletBalance(basicWallet.id), String(-amountPayment));
    assert.equal(await sqlWalletBalance(creditWallet.id), String(-(amountEntry - amountPayment)));

    // ------------------------------------------------------------------
    // Phase 4 — no ordinary transaction endpoint and no owner leakage.
    // ------------------------------------------------------------------
    const writes = networkRequests.filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method));
    const ordinaryWrites = writes.filter((request) => pathnameOf(request.url).startsWith("/api/v1/transactions"));
    assert.equal(ordinaryWrites.length, 0, "the Credit UI never used an ordinary transaction mutation endpoint");
    const creditWrites = writes.filter((request) => pathnameOf(request.url).startsWith("/api/v1/credit/"));
    assert.ok(creditWrites.length > 0, "the browser did issue real Credit writes");
    creditWrites.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenA}`, "every Credit browser write used owner A's real Bearer");
    });

    assert.equal(await sessionOwner(), ownerA.id, "the browser session stayed on owner A through both lost responses");
    const ownerBStatement = await apiB(`/credit/wallets/${creditWallet.id}/statement`);
    assert.equal(ownerBStatement.status, 404, "owner B cannot read owner A's credit statement");
    const ownerBLedger = await apiB("/transactions");
    assert.equal(ownerBLedger.status, 200);
    assert.equal(ownerBLedger.json.data.length, 0, "owner B sees no owner A ledger row");
    assert.equal(await ownerTxnCount(ownerB.id), 0, "SQL shows no ledger row owned by B");
    assert.equal(await ownerMutationCount(ownerB.id), 0, "SQL shows no receipt owned by B");
    assert.equal((await ownerTxnRows(ownerA.id)).length, 3, "SQL keeps exactly the three owner-A rows");
    assert.equal((await ownerMutationRows(ownerA.id)).length, 2, "SQL keeps exactly the two owner-A receipts");
    assert.equal(networkRequests.some((request) => request.url.includes(tokenA) || request.url.includes(tokenB)), false, "no token appears in a browser URL");

    // A real browser handoff to owner B must not paint owner A's credit data.
    const sessionB = {
      token: tokenB,
      user: ownerB,
      expiresAt: loginBResponse.json.data.expires_at,
      refreshToken: loginBResponse.json.data.refresh_token,
      refreshExpiresAt: loginBResponse.json.data.refresh_expires_at,
    };
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(sessionB)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });`,
    });
    const ownerBMark = networkRequests.length;
    await navigateToCredit();
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    await waitForBody("Chưa có ví tín dụng.", 30_000);
    const ownerBBody = await text();
    for (const leaked of [noteEntry, notePayment, creditWalletName, "120.000 đ", "50.000 đ"]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B must not paint owner A's value "${leaked}"`);
    }
    const ownerBReads = networkRequests.slice(ownerBMark).filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(ownerBReads.length > 0, "owner B's route issued real API reads");
    ownerBReads.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenB}`, `owner B read ${pathnameOf(request.url)} with owner B's Bearer`);
    });

    console.log("PASS: real-API credit lost-response acceptance — committed entry and paired payment responses dropped, UI retried with exact key/body, one receipt each, three true-balance ledger rows, no ordinary transaction endpoint, no owner leakage.");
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
