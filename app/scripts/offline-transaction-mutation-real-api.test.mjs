// Disposable REAL-API end-to-end proof for the web offline ordinary
// transaction update/delete lifecycle (Mutation-Contract 2).
//
// This test does not stub HTTP, IndexedDB or the form. It:
// 1. Creates a uniquely named disposable PostgreSQL database on
//    127.0.0.1:5432 owned by the current OS user, plus a disposable Redis on an
//    ephemeral loopback port.
// 2. Builds and runs the real Go migration binary and the real Go API against
//    that database.
// 3. Creates a synthetic owner/wallet/category through the supported API, then
//    creates a real server-backed ordinary transaction THROUGH the real root
//    QuickAddSheet.
// 4. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root page in a disposable headless Chromium profile with real
//    IndexedDB.
// 5. Opens the real TransactionsPanel editor online, goes offline, edits the
//    row, and proves the frozen update is durable with no PATCH and no SQL or
//    balance change.
// 6. Reconnects, waits for the foreground drain, and proves exactly one keyed
//    `Mutation-Contract: 2` PATCH, an applied receipt, a version increment and a
//    balance readback. The same key + body replayed directly against the real
//    API is acknowledged as replayed and writes nothing extra.
// 7. Goes offline again, queues a DELETE from the real editor, and proves the
//    row still exists with no write.
// 8. Reconnects and proves exactly one keyed `Mutation-Contract: 2` DELETE, an
//    applied receipt, the row absent and the balance restored. The same key
//    replay is safe.
// 9. Proves a stale frozen version is a real HTTP 409 VERSION_CONFLICT that
//    stays terminal (one attempt, no retry, no overwrite) and is reported by
//    the form after the manual retry re-reads persisted state.
// 10. Proves owner B isolation: a fresh B document paints none of A's rows and
//    B's keyed cross-owner PATCH/DELETE are real 404s.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping or weakening an assertion. It never
// writes to a shared/dev/production database and never prints tokens/passwords.
//
// Run from the app directory:
//   node --test scripts/offline-transaction-mutation-real-api.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = path.resolve(appRoot, "..");
const backendRoot = path.join(repoRoot, "backend");
const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const USER = os.userInfo().username;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>offline transaction mutation real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:offline-transaction-mutation-real-api'></script></body></html>`;

// The browser-side harness renders the real TanStack router/root page. It does
// not stub fetch: every API request goes through Vite's real proxy to the real
// Go server. The stored session and fixture credentials are injected before
// navigation so no token ever appears in a URL or in this file.
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const OUTBOX_DB = "mypocket.offline.outbox";
const CACHE_DB = "mypocket.quickadd.readcache";
const storedSession = () => {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
};
const SESSION = window.__E2E_SESSION || storedSession();

if (!SESSION || !SESSION.token || !SESSION.user || !SESSION.user.id) {
  throw new Error("missing injected E2E session");
}
localStorage.setItem(SESSION_KEY, JSON.stringify(SESSION));

const openDb = (name) => new Promise((resolve, reject) => {
  const request = indexedDB.open(name);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("blocked opening " + name));
});
const requestValue = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const dialogOf = (label) => document.querySelector("[role=dialog][aria-label=" + JSON.stringify(label) + "]");
const buttonByText = (list, label) => list.find((item) => (item.textContent || "").trim() === label);
const fieldElement = (label) => document.querySelector("input[aria-label=" + JSON.stringify(label) + "], select[aria-label=" + JSON.stringify(label) + "], textarea[aria-label=" + JSON.stringify(label) + "]");

window.__h = {
  text() { return document.body.innerText; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  exists(selector) { return !!document.querySelector(selector); },
  hasDialog(label) { return !!dialogOf(label); },
  dialogText(label) { const dialog = dialogOf(label); return dialog ? dialog.innerText : ""; },
  clickAria(label) {
    const control = Array.prototype.slice.call(document.querySelectorAll("button, a, [role=button]")).find((item) => item.getAttribute("aria-label") === label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  clickText(label) {
    const button = buttonByText(buttons(), label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickDialogText(label) {
    const dialog = document.querySelector("[role=dialog]");
    if (!dialog) throw new Error("no open dialog");
    const button = buttonByText(Array.prototype.slice.call(dialog.querySelectorAll("button")), label);
    if (!button) throw new Error("dialog button not found: " + label);
    button.click();
    return true;
  },
  clickRowContaining(needle) {
    const button = buttons().find((item) => !item.disabled && (item.textContent || "").includes(needle));
    if (!button) throw new Error("row not found: " + needle);
    button.click();
    return true;
  },
  clickDelete() {
    const button = document.querySelector('button[aria-label="Xóa giao dịch"]');
    if (!button) throw new Error("delete button not found");
    button.click();
    return true;
  },
  buttonEnabled(label) {
    const button = buttonByText(buttons(), label);
    return !!button && !button.disabled;
  },
  setInput(label, value) {
    const element = fieldElement(label);
    if (!element) throw new Error("field not found: " + label);
    if (element.tagName === "SELECT") {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const prototype = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return element.value;
  },
  getInput(label) {
    const element = fieldElement(label);
    return element ? element.value : null;
  },
  openCategoryPicker() {
    const selector = document.querySelector('button[aria-label="Nhóm"]');
    if (!selector) throw new Error("category selector not found");
    if (selector.disabled) throw new Error("category selector is disabled");
    selector.click();
    return true;
  },
  buttonAriaEnabled(label) {
    const button = document.querySelector("button[aria-label=" + JSON.stringify(label) + "]");
    return !!button && !button.disabled;
  },
  categoryOptionExists(name) {
    const dialog = document.querySelector('[role="dialog"][aria-label="Chọn nhóm"]');
    if (!dialog) return false;
    return Array.prototype.slice.call(dialog.querySelectorAll("button")).some((item) => (item.textContent || "").includes(name));
  },
  clickCategory(name) {
    const dialog = document.querySelector('[role="dialog"][aria-label="Chọn nhóm"]');
    if (!dialog) throw new Error("category dialog not found");
    const button = Array.prototype.slice.call(dialog.querySelectorAll("button")).find((item) => (item.textContent || "").includes(name));
    if (!button) throw new Error("category option not found: " + name);
    button.click();
    return true;
  },
  selectedCategoryName() {
    const selector = document.querySelector('button[aria-label="Nhóm"]');
    return selector ? selector.textContent || "" : "";
  },
  async rows() {
    const db = await openDb(OUTBOX_DB);
    try {
      if (!db.objectStoreNames.contains("intents")) return [];
      return await requestValue(db.transaction("intents", "readonly").objectStore("intents").getAll());
    } finally { db.close(); }
  },
  async rowState(key) {
    const all = await window.__h.rows();
    return all.find((row) => row.idempotencyKey === key)?.state ?? null;
  },
  async rowByKey(key) {
    const all = await window.__h.rows();
    return all.find((row) => row.idempotencyKey === key) ?? null;
  },
  async cacheRecord(owner, resource) {
    const db = await openDb(CACHE_DB);
    try {
      return await requestValue(db.transaction("entries", "readonly").objectStore("entries").get(JSON.stringify([location.origin, owner, resource])));
    } finally { db.close(); }
  },
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "offline-transaction-mutation-real-api-harness",
    resolveId(id) {
      if (id === "virtual:offline-transaction-mutation-real-api") return "\0virtual:offline-transaction-mutation-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:offline-transaction-mutation-real-api") return HARNESS_SOURCE;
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

test("real-API offline transaction update/delete: disposable Postgres/Go API/Vite/Chromium, keyed Mutation-Contract 2 writes, conflict and owner isolation", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API offline transaction mutation E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_txn_mutation_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `txn-mutation-a-${suffix}@example.test`;
  const ownerEmailB = `txn-mutation-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(24).toString("base64url")}`;
  const walletName = `Ví mutation E2E ${suffix}`;
  const categoryName = `Nhóm mutation E2E ${suffix}`;
  const openingBalance = 100_000;
  const createAmount = 45_000;
  const updatedAmount = 26_000;
  const createNote = `Giao dịch mutation ${suffix}`;
  const updatedNote = `Giao dịch mutation đã sửa ${suffix}`;
  const secondNote = `Giao dịch mutation xung đột ${suffix}`;
  const bumpedNote = `Giao dịch mutation bản máy khác ${suffix}`;
  const secondAmount = 30_000;
  const bumpedAmount = 31_000;
  const staleEditAmount = 24_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-txn-mutation-real-api-"));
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
        OAUTH_FIXTURE_MODE: "true",
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        JWT_SECRET: randomBytes(48).toString("hex"),
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Transaction Mutation Owner A",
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
    const ownerBSubject = `txn-mutation-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Transaction Mutation Owner B")}`;
    const loginBResponse = await httpJson(fixtureCallback);
    assert.equal(loginBResponse.status, 200, `the development fixture login for owner B failed with HTTP ${loginBResponse.status}`);
    assert.ok(typeof loginBResponse.json?.data?.token === "string" && loginBResponse.json.data.token.length > 0, "owner B got a real access token");
    const loginB = loginBResponse.json.data;
    const tokenA = loginA.token;
    const tokenB = loginB.token;
    const ownerA = loginA.user;
    const ownerB = loginB.user;
    assert.match(ownerA.id, UUID_PATTERN, "owner A has a UUID");
    assert.match(ownerB.id, UUID_PATTERN, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const transactionSQL = async (id) => (await sqlRows(`SELECT coalesce(note, ''), amount::text, version::text FROM transactions WHERE owner_id = ${sqlLiteral(ownerA.id)} AND id = ${sqlLiteral(id)}`))[0] ?? null;
    const transactionCount = async () => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerA.id)}`))[0][0]);
    const balanceOf = async (walletID) => (await apiA("/wallets")).json.data.find((item) => item.id === walletID)?.current_balance;

    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: openingBalance, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed: ${walletResponse.text}`);
    const wallet = walletResponse.json.data;
    assert.match(wallet.id, UUID_PATTERN, "the synthetic wallet has a UUID");

    const categoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `synthetic category creation failed: ${categoryResponse.text}`);
    const category = categoryResponse.json.data;
    assert.match(category.id, UUID_PATTERN, "the synthetic category has a UUID");
    assert.equal(await transactionCount(), 0, "SQL confirms owner A starts with no transaction");

    const capabilities = await apiA("/sync/capabilities");
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.json.data.enabled, true, "the real server advertises the offline contract");
    assert.equal(capabilities.json.data.client_ids, true);
    assert.equal(capabilities.json.data.versioned_writes, true, "the real server advertises versioned writes");
    assert.ok(capabilities.json.data.operations.includes("transaction.update"), "the real server advertises transaction.update");
    assert.ok(capabilities.json.data.operations.includes("transaction.delete"), "the real server advertises transaction.delete");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-txn-mutation-real-api-chrome-"));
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
    const dialogs = [];
    const browserExceptions = [];

    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        browserExceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "unknown exception");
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
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const bootScript = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(sessionA)};`,
    });

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const hasDialog = (label) => evaluate(`window.__h.hasDialog(${JSON.stringify(label)})`);
    const dialogText = (label) => evaluate(`window.__h.dialogText(${JSON.stringify(label)})`);
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const clickDialogText = (label) => evaluate(`window.__h.clickDialogText(${JSON.stringify(label)})`);
    const clickRowContaining = (needle) => evaluate(`window.__h.clickRowContaining(${JSON.stringify(needle)})`);
    const clickDelete = () => evaluate("window.__h.clickDelete()");
    const openCategoryPicker = () => evaluate("window.__h.openCategoryPicker()");
    const clickCategory = (name) => evaluate(`window.__h.clickCategory(${JSON.stringify(name)})`);
    const setInput = (label, value) => evaluate(`window.__h.setInput(${JSON.stringify(label)}, ${JSON.stringify(String(value))})`);
    const getInput = (label) => evaluate(`window.__h.getInput(${JSON.stringify(label)})`);
    const rows = () => evaluate("window.__h.rows()");
    const rowState = (key) => evaluate(`window.__h.rowState(${JSON.stringify(key)})`);
    const rowByKey = (key) => evaluate(`window.__h.rowByKey(${JSON.stringify(key)})`);
    const buttonEnabled = (label) => evaluate(`window.__h.buttonEnabled(${JSON.stringify(label)})`);
    const buttonAriaEnabled = (label) => evaluate(`window.__h.buttonAriaEnabled(${JSON.stringify(label)})`);

    const amountDigits = (value) => String(value ?? "").replace(/\D/g, "");
    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
      await waitFor(async () => {
        const body = await text();
        return body.includes("Tổng số dư") || body.includes("Giao dịch") || body.includes("Chưa có giao dịch.");
      }, `the real route ${pathName}`, 60_000);
    };

    const waitForSheetReady = async (title) => {
      await waitFor(async () =>
        (await hasDialog(title))
        && !(await hasText("Đang tải dữ liệu giao dịch"))
        && (await buttonAriaEnabled("Ví")), `the ${title} fields to become interactive`, 30_000);
    };

    const openEditor = async (needle) => {
      await waitFor(() => hasText(needle), `the ledger row ${needle}`, 30_000);
      await clickRowContaining(needle);
      await waitFor(() => hasDialog("Sửa giao dịch"), "the real edit sheet", 20_000);
      await waitForSheetReady("Sửa giao dịch");
      await waitFor(async () => (await getInput("Số tiền")) !== null, "the edit amount field", 20_000);
    };

    const waitForOnline = () => waitFor(async () => (await evaluate("navigator.onLine")) === true, "Chromium to report online");
    const waitForOffline = () => waitFor(async () => (await evaluate("navigator.onLine")) === false, "Chromium to report offline");
    const goOffline = async () => {
      await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await waitForOffline();
    };
    const goOnline = async () => {
      await call("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await waitForOnline();
      await evaluate("window.dispatchEvent(new Event('online')); true");
    };
    const requestsSince = (marker) => networkRequests.slice(marker);
    const transactionWritesSince = (marker) => requestsSince(marker)
      .filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions"));
    const writesFor = (method, requestPath, key) => networkRequests.filter((request) =>
      request.method === method
      && pathnameOf(request.url) === requestPath
      && request.headers["idempotency-key"] === key);
    const bodyOf = (request) => JSON.parse(request.postData || "{}");
    const responseFor = async (request) => {
      await waitFor(() => networkResponses.some((response) => response.requestId === request.requestId), `the response for ${request.method} ${pathnameOf(request.url)}`, 15_000);
      return networkResponses.find((response) => response.requestId === request.requestId);
    };
    const responseBodyFor = async (request) => {
      const body = await call("Network.getResponseBody", { requestId: request.requestId });
      return JSON.parse(body.body);
    };
    const transactionRow = async (id) => (await apiA("/transactions")).json.data.find((row) => row.id === id) ?? null;

    // ------------------------------------------------------------------
    // Phase 1 — the real root QuickAddSheet creates the ordinary row that
    // every later mutation targets. The API readback must include a version.
    // ------------------------------------------------------------------
    await navigate("/");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    const createMarker = networkRequests.length;
    await clickAria("Thêm giao dịch");
    await waitFor(() => hasDialog("Thêm giao dịch"), "the real Quick Add sheet", 30_000);
    await waitForSheetReady("Thêm giao dịch");
    await openCategoryPicker();
    await waitFor(async () => (await evaluate("window.__h.exists('input[aria-label=\"Tìm kiếm nhóm\"]')")) === true, "the category picker search", 15_000);
    await setInput("Tìm kiếm nhóm", categoryName);
    await waitFor(() => evaluate(`window.__h.categoryOptionExists(${JSON.stringify(categoryName)})`), "the synthetic category option", 10_000);
    await clickCategory(categoryName);
    await waitFor(async () => (await hasDialog("Chọn nhóm")) === false, "the category picker to close");
    await waitFor(async () => (await evaluate("window.__h.selectedCategoryName()")).includes(categoryName), "the synthetic category to be selected", 20_000);
    await setInput("Số tiền", createAmount);
    await setInput("Ghi chú", createNote);
    await waitFor(() => buttonEnabled("Lưu"), "the create Save button to become valid", 20_000);
    await clickDialogText("Lưu");
    await waitFor(async () => (await hasDialog("Thêm giao dịch")) === false, "the verified create to close the sheet", 60_000);

    const createPost = requestsSince(createMarker).find((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions");
    assert.ok(createPost, "the real UI create issued a keyed POST");
    const createWrites = writesFor("POST", "/api/v1/transactions", createPost.headers["idempotency-key"]);
    assert.equal(createWrites.length, 1, "the real UI create issued exactly one keyed POST");
    assert.match(createWrites[0].headers["idempotency-key"], UUID_PATTERN, "the real create carries a client UUID");
    assert.equal(createWrites[0].headers.authorization, `Bearer ${tokenA}`, "the create POST uses owner A's Bearer");
    await waitFor(() => networkResponses.some((response) => response.requestId === createWrites[0].requestId), "the create response", 10_000);

    const createdLedger = await apiA("/transactions");
    assert.equal(createdLedger.status, 200);
    assert.equal(createdLedger.json.data.length, 1, "the real API ledger contains exactly one create");
    const created = createdLedger.json.data[0];
    assert.match(created.id, UUID_PATTERN, "the created row has a real UUID");
    assert.equal(created.wallet_id, wallet.id);
    assert.equal(created.category_id, category.id);
    assert.equal(created.type, "expense");
    assert.equal(created.amount, createAmount);
    assert.equal(created.note, createNote);
    assert.ok(Number.isSafeInteger(created.version) && created.version > 0, `the server-backed row carries a positive version (${created.version})`);
    const transactionID = created.id;
    const initialVersion = created.version;
    assert.equal(await balanceOf(wallet.id), openingBalance - createAmount, "the create moved the wallet balance exactly once");
    assert.deepEqual(await transactionSQL(transactionID), [createNote, String(createAmount), String(initialVersion)], "SQL confirms the created row and version");

    // ------------------------------------------------------------------
    // Phase 2 — open the real editor online, go offline and queue the update
    // with the frozen target/version. Nothing may reach the wire or the SQL.
    // ------------------------------------------------------------------
    let marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await openEditor(createNote);
    assert.equal(amountDigits(await getInput("Số tiền")), String(createAmount), "the online editor loaded the server amount");
    assert.equal(await getInput("Ghi chú"), createNote, "the online editor loaded the server note");
    assert.equal(transactionWritesSince(marker).length, 0, "opening the online editor issued no transaction write");

    await goOffline();
    marker = networkRequests.length;
    await setInput("Số tiền", updatedAmount);
    await setInput("Ghi chú", updatedNote);
    await waitFor(() => buttonEnabled("Lưu"), "the offline edit Save button to become valid", 20_000);
    await clickDialogText("Lưu");
    await waitFor(async () => (await dialogText("Sửa giao dịch")).includes("Đã lưu thay đổi trên thiết bị"), "the sheet says the update is device-saved, not server-saved", 30_000);

    const updateRow = (await rows()).find((row) => row.operation === "transaction.update" && row.targetId === transactionID);
    assert.ok(updateRow, "the offline update is durable in IndexedDB");
    const updateKey = updateRow.idempotencyKey;
    assert.match(updateKey, UUID_PATTERN, "the update intent carries a client UUID");
    assert.equal(updateRow.state, "retryWait", "the unreachable capability check holds the update for retry");
    assert.equal(updateRow.body.expected_version, initialVersion, "the update froze the loaded server version");
    assert.equal(updateRow.body.amount, updatedAmount, "the update froze the edited amount");
    assert.equal(updateRow.body.note, updatedNote, "the update froze the edited note");
    assert.equal(Object.prototype.hasOwnProperty.call(updateRow.body, "travel_event_id"), false, "the ordinary update never smuggles travel");
    assert.equal(Object.prototype.hasOwnProperty.call(updateRow.body, "auto_link_travel"), false, "the ordinary update never re-links travel");
    assert.equal(transactionWritesSince(marker).length, 0, "offline never attempts a keyless or unversioned PATCH");

    const offlineRow = await transactionRow(transactionID);
    assert.equal(offlineRow.amount, createAmount, "the offline update did not reach the real API");
    assert.equal(offlineRow.version, initialVersion, "the offline update did not bump the server version");
    assert.equal(offlineRow.note, createNote);
    assert.equal(await transactionCount(), 1, "the offline update did not duplicate the row");
    assert.equal(await balanceOf(wallet.id), openingBalance - createAmount, "the offline update did not move the balance");
    assert.deepEqual(await transactionSQL(transactionID), [createNote, String(createAmount), String(initialVersion)], "SQL is unchanged while the update waits offline");

    // ------------------------------------------------------------------
    // Phase 3 — reconnect: exactly one keyed Mutation-Contract 2 PATCH, an
    // applied receipt, a version increment and a balance readback.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await goOnline();
    await waitFor(async () => (await rowState(updateKey)) === "applied", "the fresh capability + keyed PATCH + verified update receipt", 120_000);
    await waitFor(async () => (await transactionRow(transactionID))?.version === initialVersion + 1, "the server version increment", 30_000);

    const updateWrites = writesFor("PATCH", `/api/v1/transactions/${transactionID}`, updateKey);
    assert.equal(updateWrites.length, 1, "the browser issued exactly one keyed update PATCH");
    const updateRequest = updateWrites[0];
    assert.equal(updateRequest.headers.authorization, `Bearer ${tokenA}`, "the update PATCH carries the real owner Bearer");
    assert.equal(updateRequest.headers["mutation-contract"], "2", "the update PATCH advertises Mutation-Contract 2");
    assert.deepEqual(bodyOf(updateRequest), updateRow.body, "the PATCH sends the exact frozen update body");
    const updateResponse = await responseFor(updateRequest);
    assert.equal(updateResponse.status, 200, "the first keyed update is HTTP 200");
    const updateReceipt = await responseBodyFor(updateRequest);
    assert.equal(updateReceipt.meta.mutation.operation, "transaction.update");
    assert.equal(updateReceipt.meta.mutation.idempotency_key, updateKey);
    assert.equal(updateReceipt.meta.mutation.status, "applied");
    assert.equal(updateReceipt.meta.mutation.replayed, false, "the first update receipt is not a replay");
    assert.deepEqual(updateReceipt.meta.mutation.resources, [{ type: "transaction", id: transactionID, version: initialVersion + 1 }], "the update receipt names the target at the new version");
    assert.equal(updateReceipt.data.id, transactionID);
    assert.equal(updateReceipt.data.version, initialVersion + 1, "the applied row is returned at expected_version + 1");
    assert.equal(updateReceipt.data.amount, updatedAmount);
    assert.equal(updateReceipt.data.note, updatedNote);

    const capabilityBeforeUpdate = networkRequests.slice(marker).filter((request) =>
      request.method === "GET"
      && pathnameOf(request.url) === "/api/v1/sync/capabilities"
      && request.ts <= updateRequest.ts);
    assert.ok(capabilityBeforeUpdate.length > 0, "a fresh capability check precedes the update PATCH");
    assert.ok((capabilityBeforeUpdate.at(-1).headers["cache-control"] || "").toLowerCase().includes("no-store"), "the update capability check forbids caching");

    // The still-open sheet re-reads persisted state on manual retry and may
    // only then report server-saved. It must not send a second write.
    await clickText("Thử đồng bộ lại");
    await waitFor(async () => (await hasDialog("Sửa giao dịch")) === false, "the verified update to close the sheet", 20_000);
    assert.equal(writesFor("PATCH", `/api/v1/transactions/${transactionID}`, updateKey).length, 1, "the manual retry sent no second update");

    const updatedRow = await transactionRow(transactionID);
    assert.equal(updatedRow.amount, updatedAmount, "the real API stores the updated amount");
    assert.equal(updatedRow.note, updatedNote, "the real API stores the updated note");
    assert.equal(updatedRow.version, initialVersion + 1, "the update incremented the stored version exactly once");
    assert.equal(await transactionCount(), 1, "the update did not duplicate the row");
    assert.equal(await balanceOf(wallet.id), openingBalance - updatedAmount, "the wallet balance reflects the applied update");
    assert.deepEqual(await transactionSQL(transactionID), [updatedNote, String(updatedAmount), String(initialVersion + 1)], "SQL confirms the applied update");

    // Same-key update replay against the real API: acknowledged, no extra write,
    // no second version increment.
    const updateReplay = await apiA(`/transactions/${transactionID}`, {
      method: "PATCH",
      body: updateRow.body,
      headers: { "Idempotency-Key": updateKey, "Mutation-Contract": "2" },
    });
    assert.equal(updateReplay.status, 200, `same-key update replay failed: ${updateReplay.text}`);
    assert.equal(updateReplay.json.meta.mutation.operation, "transaction.update");
    assert.equal(updateReplay.json.meta.mutation.status, "applied");
    assert.equal(updateReplay.json.meta.mutation.replayed, true, "the same-key update replay is acknowledged as replayed");
    assert.equal(updateReplay.json.data.version, initialVersion + 1, "the replay returns the original applied version");
    const afterUpdateReplay = await transactionRow(transactionID);
    assert.equal(afterUpdateReplay.version, initialVersion + 1, "the same-key update replay did not increment the version again");
    assert.equal(afterUpdateReplay.amount, updatedAmount, "the same-key update replay did not rewrite the amount");
    assert.equal(await balanceOf(wallet.id), openingBalance - updatedAmount, "the same-key update replay did not move the balance again");
    assert.equal(writesFor("PATCH", `/api/v1/transactions/${transactionID}`, updateKey).length, 1, "the browser still made exactly one update PATCH");

    // ------------------------------------------------------------------
    // Phase 4 — open the refreshed editor online, go offline and queue a
    // DELETE. The row and balance must remain untouched.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await openEditor(updatedNote);
    const beforeDelete = await transactionRow(transactionID);
    assert.equal(beforeDelete.version, initialVersion + 1, "the refreshed editor reads the post-update version");
    assert.equal(beforeDelete.amount, updatedAmount);

    await goOffline();
    marker = networkRequests.length;
    await clickDelete();
    await waitFor(async () => (await dialogText("Sửa giao dịch")).includes("Đã lưu yêu cầu xóa trên thiết bị"), "the queued offline delete status in the editor", 30_000);

    const deleteRow = (await rows()).find((row) => row.operation === "transaction.delete" && row.targetId === transactionID);
    assert.ok(deleteRow, "the offline delete is durable in IndexedDB");
    const deleteKey = deleteRow.idempotencyKey;
    assert.match(deleteKey, UUID_PATTERN, "the delete intent carries a client UUID");
    assert.equal(deleteRow.state, "retryWait", "the unreachable capability check holds the delete for retry");
    assert.deepEqual(deleteRow.body, { expected_version: initialVersion + 1 }, "the delete freezes only the pre-delete version");
    assert.equal(transactionWritesSince(marker).length, 0, "offline never attempts a keyless or unversioned DELETE");

    const stillThere = await transactionRow(transactionID);
    assert.ok(stillThere, "the offline delete did not remove the real API row");
    assert.equal(stillThere.amount, updatedAmount);
    assert.equal(stillThere.version, initialVersion + 1, "the offline delete did not bump the version");
    assert.equal(await transactionCount(), 1, "the offline delete did not change the row count");
    assert.equal(await balanceOf(wallet.id), openingBalance - updatedAmount, "the offline delete did not restore the balance");
    assert.deepEqual(await transactionSQL(transactionID), [updatedNote, String(updatedAmount), String(initialVersion + 1)], "SQL still has the row while the delete waits offline");

    // ------------------------------------------------------------------
    // Phase 5 — reconnect: exactly one keyed Mutation-Contract 2 DELETE, an
    // applied receipt, the row absent and the balance restored. The same key is
    // a safe replay.
    // ------------------------------------------------------------------
    marker = networkRequests.length;
    await goOnline();
    await waitFor(async () => (await rowState(deleteKey)) === "applied", "the fresh capability + keyed DELETE + verified delete receipt", 120_000);
    await waitFor(async () => (await transactionRow(transactionID)) === null, "the server row to disappear", 30_000);

    const deleteWrites = writesFor("DELETE", `/api/v1/transactions/${transactionID}`, deleteKey);
    assert.equal(deleteWrites.length, 1, "the browser issued exactly one keyed delete DELETE");
    const deleteRequest = deleteWrites[0];
    assert.equal(deleteRequest.headers.authorization, `Bearer ${tokenA}`, "the DELETE carries the real owner Bearer");
    assert.equal(deleteRequest.headers["mutation-contract"], "2", "the DELETE advertises Mutation-Contract 2");
    assert.deepEqual(bodyOf(deleteRequest), { expected_version: initialVersion + 1 }, "the DELETE sends exactly the frozen version");
    const deleteResponse = await responseFor(deleteRequest);
    assert.equal(deleteResponse.status, 200, "the first keyed delete is HTTP 200");
    const deleteReceipt = await responseBodyFor(deleteRequest);
    assert.equal(deleteReceipt.meta.mutation.operation, "transaction.delete");
    assert.equal(deleteReceipt.meta.mutation.idempotency_key, deleteKey);
    assert.equal(deleteReceipt.meta.mutation.status, "applied");
    assert.equal(deleteReceipt.meta.mutation.replayed, false, "the first delete receipt is not a replay");
    assert.deepEqual(deleteReceipt.data, [{ id: transactionID }], "the delete receipt names the deleted row");
    assert.deepEqual(deleteReceipt.meta.mutation.resources, [{ type: "transaction", id: transactionID, version: initialVersion + 1 }], "the delete receipt carries the pre-delete version");

    assert.equal(await transactionCount(), 0, "SQL confirms the row is gone");
    assert.equal(await balanceOf(wallet.id), openingBalance, "the wallet balance is restored to the opening balance");
    assert.equal(await transactionSQL(transactionID), null, "SQL confirms no row remains");

    // A retried delete has no row to read back, so the sheet disables its retry;
    // the owner closes the form after the durable receipt was applied.
    await clickDialogText("Hủy");
    await waitFor(async () => (await hasDialog("Sửa giao dịch")) === false, "the delete sheet to close", 20_000);

    const deleteReplay = await apiA(`/transactions/${transactionID}`, {
      method: "DELETE",
      body: deleteRow.body,
      headers: { "Idempotency-Key": deleteKey, "Mutation-Contract": "2" },
    });
    assert.equal(deleteReplay.status, 200, `same-key delete replay failed: ${deleteReplay.text}`);
    assert.equal(deleteReplay.json.meta.mutation.operation, "transaction.delete");
    assert.equal(deleteReplay.json.meta.mutation.status, "applied");
    assert.equal(deleteReplay.json.meta.mutation.replayed, true, "the same-key delete replay is acknowledged as replayed");
    assert.deepEqual(deleteReplay.json.meta.mutation.resources, [{ type: "transaction", id: transactionID, version: initialVersion + 1 }], "the delete replay returns the original receipt");
    assert.equal(await transactionCount(), 0, "the same-key delete replay removed nothing else");
    assert.equal(await balanceOf(wallet.id), openingBalance, "the same-key delete replay did not move the balance again");
    assert.equal(writesFor("DELETE", `/api/v1/transactions/${transactionID}`, deleteKey).length, 1, "the browser still made exactly one delete DELETE");

    // ------------------------------------------------------------------
    // Phase 6 — a stale frozen version is a real HTTP 409 VERSION_CONFLICT.
    // Row 2 is created through the supported API (fixture); the edit itself
    // still runs through the real editor. Another device bumps the row after
    // the form loaded, so the queued update freezes an outdated version.
    // ------------------------------------------------------------------
    const secondCreate = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: wallet.id,
        category_id: category.id,
        jar_id: null,
        type: "expense",
        amount: secondAmount,
        occurred_at: new Date().toISOString(),
        note: secondNote,
        included_in_reports: true,
        travel_event_id: null,
        auto_link_travel: false,
      },
    });
    assert.equal(secondCreate.status, 201, `the second fixture row creation failed: ${secondCreate.text}`);
    const second = secondCreate.json.data;
    assert.match(second.id, UUID_PATTERN);
    assert.ok(Number.isSafeInteger(second.version) && second.version > 0, "the second row carries a positive version");
    assert.equal(await balanceOf(wallet.id), openingBalance - secondAmount);

    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await openEditor(secondNote);
    const staleVersion = second.version;
    const bump = await apiA(`/transactions/${second.id}`, {
      method: "PATCH",
      body: {
        wallet_id: wallet.id,
        category_id: category.id,
        jar_id: null,
        type: "expense",
        amount: bumpedAmount,
        occurred_at: second.occurred_at,
        included_in_reports: true,
        note: bumpedNote,
        expected_version: staleVersion,
      },
      headers: { "Idempotency-Key": randomUUID(), "Mutation-Contract": "2" },
    });
    assert.equal(bump.status, 200, `the simulated other-device edit failed: ${bump.text}`);
    assert.equal(bump.json.data.version, staleVersion + 1, "the other device bumped the server version");
    assert.equal(bump.json.data.amount, bumpedAmount);

    await goOffline();
    marker = networkRequests.length;
    await setInput("Số tiền", staleEditAmount);
    await waitFor(() => buttonEnabled("Lưu"), "the stale edit Save button to become valid", 20_000);
    await clickDialogText("Lưu");
    await waitFor(async () => (await dialogText("Sửa giao dịch")).includes("Đã lưu thay đổi trên thiết bị"), "the queued stale update status in the editor", 30_000);

    const conflictRow = (await rows()).find((row) => row.operation === "transaction.update" && row.targetId === second.id && row.state !== "applied");
    assert.ok(conflictRow, "the stale edit is durable in IndexedDB");
    const conflictKey = conflictRow.idempotencyKey;
    assert.equal(conflictRow.state, "retryWait");
    assert.equal(conflictRow.body.expected_version, staleVersion, "the queued edit froze the stale version");
    assert.equal(conflictRow.body.amount, staleEditAmount);
    assert.equal(transactionWritesSince(marker).length, 0, "the offline stale edit sent nothing");

    marker = networkRequests.length;
    await goOnline();
    await waitFor(async () => (await rowState(conflictKey)) === "conflict", "the real HTTP 409 VERSION_CONFLICT to settle the intent", 120_000);

    const conflictWrites = writesFor("PATCH", `/api/v1/transactions/${second.id}`, conflictKey);
    assert.equal(conflictWrites.length, 1, "the stale edit attempted exactly one PATCH");
    const conflictRequest = conflictWrites[0];
    assert.equal(conflictRequest.headers["mutation-contract"], "2");
    const conflictResponse = await responseFor(conflictRequest);
    assert.equal(conflictResponse.status, 409, "the stale version is a real HTTP 409");
    const conflictProblem = await responseBodyFor(conflictRequest);
    assert.equal(conflictProblem.code, "VERSION_CONFLICT", "the server names VERSION_CONFLICT");
    const conflictEntry = await rowByKey(conflictKey);
    assert.equal(conflictEntry.lastErrorCode, "VERSION_CONFLICT", "the durable row records the conflict code terminal");

    // The form re-reads persisted state on manual retry, surfaces the conflict
    // and must not retry a terminal intent.
    await clickText("Thử đồng bộ lại");
    await waitFor(async () => (await dialogText("Sửa giao dịch")).includes("đã thay đổi ở nơi khác"), "the visible stale-version conflict message", 20_000);
    await sleep(1_000);
    assert.equal(writesFor("PATCH", `/api/v1/transactions/${second.id}`, conflictKey).length, 1, "a conflict is never retried automatically or manually");

    const afterConflict = await transactionRow(second.id);
    assert.equal(afterConflict.amount, bumpedAmount, "the stale edit did not overwrite the other-device amount");
    assert.equal(afterConflict.note, bumpedNote, "the stale edit did not overwrite the other-device note");
    assert.equal(afterConflict.version, staleVersion + 1, "the stale edit did not change the server version");
    assert.equal(await balanceOf(wallet.id), openingBalance - bumpedAmount, "the stale edit did not move the balance");
    assert.deepEqual(await transactionSQL(second.id), [bumpedNote, String(bumpedAmount), String(staleVersion + 1)], "SQL confirms the conflict left the other-device row intact");

    await clickDialogText("Hủy");
    await waitFor(async () => (await hasDialog("Sửa giao dịch")) === false, "the conflicting edit sheet to close", 20_000);

    // ------------------------------------------------------------------
    // Phase 7 — owner B is a FRESH browser document (boot script removed, only
    // B's stored session) on the same disposable stack. B sees none of A's
    // data and B's keyed cross-owner writes are real 404s.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate(`/transactions?wallet_id=${wallet.id}`);
    await waitFor(async () => {
      const body = await text();
      return body.length > 20 && !body.includes("Đang tải");
    }, "the owner B ledger to finish loading", 30_000);
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document holds only owner B's real session");
    const ownerBBody = await text();
    for (const leaked of [secondNote, bumpedNote, categoryName, walletName, updatedNote, createNote]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's ledger must not paint owner A's value "${leaked}"`);
    }
    const ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh-session ledger issued real API reads");
    for (const request of ownerBRequests) {
      const pathName = pathnameOf(request.url);
      if (!pathName.startsWith("/api/")) continue;
      if (pathName === "/api/v1/auth/refresh") {
        assert.equal(request.headers.authorization, undefined, "the refresh lineage must not carry a stale Bearer");
        continue;
      }
      assert.equal(request.headers.authorization, `Bearer ${tokenB}`, `owner B's ${request.method} ${pathName} uses only B's Bearer`);
    }
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");

    const bLedger = await apiB("/transactions");
    assert.equal(bLedger.status, 200);
    assert.deepEqual(bLedger.json.data, [], "owner B's real API ledger is empty");

    const bCrossOwnerPatch = await apiB(`/transactions/${second.id}`, {
      method: "PATCH",
      body: {
        wallet_id: wallet.id,
        category_id: category.id,
        jar_id: null,
        type: "expense",
        amount: 12_345,
        occurred_at: second.occurred_at,
        included_in_reports: true,
        expected_version: staleVersion + 1,
      },
      headers: { "Idempotency-Key": randomUUID(), "Mutation-Contract": "2" },
    });
    assert.equal(bCrossOwnerPatch.status, 404, "owner B's keyed PATCH of owner A's row is a real 404");

    const bCrossOwnerDelete = await apiB(`/transactions/${second.id}`, {
      method: "DELETE",
      body: { expected_version: staleVersion + 1 },
      headers: { "Idempotency-Key": randomUUID(), "Mutation-Contract": "2" },
    });
    assert.equal(bCrossOwnerDelete.status, 404, "owner B's keyed DELETE of owner A's row is a real 404");

    const aFinal = await apiA("/transactions");
    assert.equal(aFinal.status, 200);
    assert.equal(aFinal.json.data.length, 1, "owner B's rejected writes did not add a ledger row");
    assert.equal(aFinal.json.data[0].id, second.id);
    assert.equal(aFinal.json.data[0].amount, bumpedAmount, "owner B's rejected writes left owner A's amount intact");
    assert.equal(aFinal.json.data[0].note, bumpedNote);
    assert.equal(aFinal.json.data[0].version, staleVersion + 1);
    assert.deepEqual(await transactionSQL(second.id), [bumpedNote, String(bumpedAmount), String(staleVersion + 1)], "SQL confirms owner A's row survived owner B's rejected writes");
    assert.equal(await transactionCount(), 1, "the whole run ends with exactly one owner A row");

    // ------------------------------------------------------------------
    // Final audit — one UI create, one offline update PATCH, one offline delete
    // DELETE and one stale conflict PATCH. No other browser write, no leaked
    // secret, no unexpected dialog.
    // ------------------------------------------------------------------
    const browserWrites = networkRequests
      .filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions"))
      .map((request) => `${request.method} ${pathnameOf(request.url)}`);
    assert.deepEqual(browserWrites, [
      "POST /api/v1/transactions",
      `PATCH /api/v1/transactions/${transactionID}`,
      `DELETE /api/v1/transactions/${transactionID}`,
      `PATCH /api/v1/transactions/${second.id}`,
    ], "the real browser issued exactly one create, one update, one delete and one stale conflict attempt");
    for (const request of networkRequests) {
      assert.equal(request.url.includes(tokenA), false, "owner A's access token never appears in a browser URL");
      assert.equal(request.url.includes(tokenB), false, "owner B's access token never appears in a browser URL");
      assert.equal(request.url.includes(ownerPasswordA), false, "the synthetic owner A password never appears in a browser URL");
    }
    assert.deepEqual(browserExceptions, [], "the whole browser flow threw no uncaught exception");
    assert.equal(dialogs.length, 1, "the only browser dialog was the single real delete confirmation");
    assert.match(dialogs[0], /Xóa giao dịch này/, "the delete confirmation came from the real form copy");
    assert.equal((await text()).includes(tokenA), false, "the final painted document never shows owner A's token");
    assert.equal((await text()).includes(tokenB), false, "the final painted document never shows any owner token");

    console.log(`PASS: real-API offline transaction mutation — one keyed create, one keyed Mutation-Contract 2 update (v${initialVersion}->v${initialVersion + 1}) with balance ${openingBalance - updatedAmount}, one keyed delete with balance restored ${openingBalance}, safe same-key replays, stale 409 VERSION_CONFLICT, owner B isolation.`);
    t.diagnostic(`offline transaction update/delete real-API acceptance passed: update v${initialVersion}->v${initialVersion + 1}, delete restored balance, replayed update/delete receipts, stale VERSION_CONFLICT terminal, owner B 404 isolation`);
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
    if (redisProcess && redisProcess.exitCode === null) {
      redisProcess.kill("SIGTERM");
      if (!(await waitForExit(redisProcess, 5_000))) redisProcess.kill("SIGKILL");
    }
    if (apiProcess && apiProcess.exitCode === null) {
      apiProcess.kill("SIGTERM");
      if (!(await waitForExit(apiProcess, 10_000))) apiProcess.kill("SIGKILL");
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
