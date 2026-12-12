// Disposable REAL-API end-to-end proof for the ordinary transaction detail
// fields (Với / Địa điểm / read-only Nhắc nhở) — the next gate of
// WEB-TRANSACTION-DETAILS-20261210.
//
// Unlike the fixture Chromium suite, this test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on
//    127.0.0.1:5432 owned by the current OS user, plus a disposable Redis on
//    an ephemeral loopback port.
// 2. Builds and runs the real Go migration binary and the real Go API against
//    that database. Owner A is the seeded owner; owner B is a second real
//    account created through the development-only OAuth fixture callback.
// 3. Seeds synthetic wallet/category fixtures for both owners only through the
//    supported API, plus one native-like owner-A row that already carries
//    `with`, `location_label` and a server-stored `remind_at`.
// 4. Serves the real app through Vite (real proxy to the Go API) and drives
//    the real /transactions router + real QuickAddSheet in a disposable
//    headless Chromium profile with real IndexedDB and real HTTP, online.
// 5. Proves: create with people/place, edit preserving the omitted key by
//    omission, clearing both with an explicit empty list/empty text, the
//    read-only native reminder surviving a web edit, duplicate copying
//    people/place but never the reminder, a fresh owner-authenticated
//    no-store capability read before every keyed write, `applied` receipts
//    for every queued mutation, and real API readback after every step
//    (the server omits empty detail fields).
// 6. Proves owner B isolation: a fresh owner-B document paints none of A's
//    data, every owner-B browser request carries B's Bearer, and B's
//    cross-owner PATCH is a real 404 that changes none of A's rows.
//
// No credentials, tokens, passwords or private transaction fields are printed
// in test output. The disposable database, Redis, Go processes, Vite server,
// Chromium profile and temporary files are cleaned up even on failure.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping or weakening an assertion.
//
// Run from the app directory:
//   node --test scripts/transaction-details-real-api.test.mjs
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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

/** "HH:mm DD/MM/YYYY" in the account timezone, like the editor's reminder fact. */
function expectedReminderFactAt(remindAt, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(remindAt));
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.hour}:${value.minute} ${value.day}/${value.month}/${value.year}`;
}

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>transaction details real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:transaction-details-real-api'></script></body></html>`;

// The browser-side harness renders the real TanStack router. It never stubs
// fetch: every API request goes through Vite's real proxy to the real Go
// server. The stored session is injected before navigation so no token ever
// appears in a URL or in this file.
const HARNESS_SOURCE = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';

const SESSION_KEY = 'mypocket.auth.session.v1';
const OUTBOX_DB = 'mypocket.offline.outbox';
const CACHE_DB = 'mypocket.quickadd.readcache';
const SESSION = window.__E2E_SESSION;

if (!SESSION || !SESSION.token || !SESSION.user || !SESSION.user.id) {
  throw new Error('missing injected E2E session');
}
localStorage.setItem(SESSION_KEY, JSON.stringify(SESSION));

const openDb = (name) => new Promise((resolve, reject) => {
  const request = indexedDB.open(name);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('blocked opening ' + name));
});
const requestValue = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

window.__h = {
  text() { return document.body.innerText; },
  exists(selector) { return !!document.querySelector(selector); },
  clickText(label) {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').trim() === label);
    if (!button) throw new Error('button not found: ' + label);
    button.click();
    return true;
  },
  clickTransactionNote(note) {
    const button = [...document.querySelectorAll('button')].find((item) => !item.disabled && (item.textContent || '').includes(note));
    if (!button) throw new Error('active transaction row not found: ' + note);
    button.click();
    return true;
  },
  buttonEnabled(label) {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').trim() === label);
    return !!button && !button.disabled;
  },
  clickAria(label) {
    const matches = [...document.querySelectorAll('button, [role=button], a')].filter((item) => item.getAttribute('aria-label') === label);
    if (matches.length === 0) throw new Error('aria control not found: ' + label);
    matches[0].click();
    return matches.length;
  },
  setInput(label, value) {
    const input = document.querySelector('input[aria-label=' + JSON.stringify(label) + '], textarea[aria-label=' + JSON.stringify(label) + ']');
    if (!input) throw new Error('input not found: ' + label);
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return input.value;
  },
  inputValue(label) {
    const input = document.querySelector('input[aria-label=' + JSON.stringify(label) + '], textarea[aria-label=' + JSON.stringify(label) + ']');
    return input ? input.value : null;
  },
  openDetails() {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').trim() === 'Thêm chi tiết');
    if (!button || button.disabled) throw new Error('details toggle not ready');
    button.click();
    return true;
  },
  hasReminderInput() { return !!document.querySelector('input[aria-label="Nhắc nhở"]'); },
  openCategoryPicker() {
    const selector = document.querySelector('button[aria-label="Nhóm"]');
    if (!selector) throw new Error('category selector not found');
    selector.click();
    return true;
  },
  categoryOptionExists(name) {
    const dialog = document.querySelector('[role="dialog"][aria-label="Chọn nhóm"]');
    if (!dialog) return false;
    return [...dialog.querySelectorAll('button')].some((item) => (item.textContent || '').includes(name));
  },
  clickCategory(name) {
    const dialog = document.querySelector('[role="dialog"][aria-label="Chọn nhóm"]');
    if (!dialog) throw new Error('category dialog not found');
    const button = [...dialog.querySelectorAll('button')].find((item) => (item.textContent || '').includes(name));
    if (!button) throw new Error('category option not found: ' + name);
    button.click();
    return true;
  },
  selectedCategoryName() {
    const selector = document.querySelector('button[aria-label="Nhóm"]');
    return selector ? selector.textContent || '' : '';
  },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')?.user?.id ?? null; }
    catch { return null; }
  },
  async rows() {
    const db = await openDb(OUTBOX_DB);
    try {
      if (!db.objectStoreNames.contains('intents')) return [];
      const rows = await requestValue(db.transaction('intents', 'readonly').objectStore('intents').getAll());
      return rows.sort((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0));
    } finally { db.close(); }
  },
  async cacheRecord(owner, resource) {
    const db = await openDb(CACHE_DB);
    try {
      return await requestValue(db.transaction('entries', 'readonly').objectStore('entries').get(JSON.stringify([location.origin, owner, resource])));
    } finally { db.close(); }
  },
  /** Which of the given private strings appear in this document; booleans only. */
  leakFlags(strings) {
    const text = document.body.innerText || '';
    return strings.map((value) => text.includes(value));
  },
};

const { router } = await import('/src/router.tsx');
createRoot(document.getElementById('root')).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "transaction-details-real-api-harness",
    resolveId(id) {
      if (id === "virtual:transaction-details-real-api") return "\0virtual:transaction-details-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:transaction-details-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/transactions") {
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
  await check("redis-server is not available", "redis-server", ["--version"]);
  await check("the Go toolchain is not available", "go", ["version"]);
  if (!existsSync(chromePath)) missing.push(`Chromium/Chrome was not found at ${chromePath} (set CHROME_BIN)`);
  if (!existsSync(backendRoot)) missing.push(`the backend directory was not found at ${backendRoot}`);
  return missing;
}

test("real-API transaction details: create/edit/clear/duplicate, reminder preservation, capability gate and owner isolation", { timeout: 720_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API transaction details E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_txndetails_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `txn-details-a-${suffix}@example.test`;
  const ownerEmailB = `txn-details-b-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;

  // Private synthetic values. They only ever leave this process inside real
  // HTTP requests / API readbacks; assertions describe shapes, not values.
  const walletNameA = `Ví chi tiết A ${suffix}`;
  const categoryNameA = `Nhóm chi tiết A ${suffix}`;
  const walletNameB = `Ví chi tiết B ${suffix}`;
  const categoryNameB = `Nhóm chi tiết B ${suffix}`;
  const createNote = `E2E chi tiết tạo ${suffix}`;
  const reminderNote = `E2E chi tiết nhắc ${suffix}`;
  const reminderNoteEdited = `E2E chi tiết nhắc đã sửa ${suffix}`;
  const duplicateNote = `E2E chi tiết nhân bản ${suffix}`;
  const ownerBNote = `E2E riêng của B ${suffix}`;
  const recallLocation = "Chợ Bến Thành E2E";
  const reminderLocation = "Sách Xuân E2E";
  const reminderPerson = "Mai";
  // Fixed instant (not "now" relative): the rendered fact is deterministic.
  const remindAt = "2026-12-12T01:37:00Z";
  const createAmount = 45_000;
  const reminderAmount = 33_000;

  const createdPeople = ["An", "Tùng", "Lan Trần"];
  const editPeople = ["An", "Bình"];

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-transaction-details-real-api-"));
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
        SEED_USER_NAME: "Transaction Details E2E A",
        SEED_USER_PASSWORD: ownerPassword,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProcess.stderr.on("data", () => { /* drain without retaining possible secrets */ });
    await waitFor(async () => {
      if (apiProcess.exitCode !== null) throw new Error(`the API exited early with code ${apiProcess.exitCode}`);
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
      return { status: response.status, json, text };
    };

    // Owner A is the seeded owner; owner B is a second real account created
    // through the development-only fixture callback (no password in UI flow).
    const loginDataA = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: { email: ownerEmailA, password: ownerPassword } });
    assert.equal(loginDataA.status, 200, "synthetic owner A login failed");
    assert.ok(typeof loginDataA.json?.data?.token === "string" && loginDataA.json.data.token.length > 0, "owner A login returned an access token");
    const ownerA = loginDataA.json.data.user;
    const tokenA = loginDataA.json.data.token;

    const ownerBSubject = `txn-details-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Transaction Details E2E B")}`;
    const loginDataB = await httpJson(fixtureCallback);
    assert.equal(loginDataB.status, 200, "the development fixture login for owner B failed");
    assert.ok(typeof loginDataB.json?.data?.token === "string" && loginDataB.json.data.token.length > 0, "owner B got a real access token");
    const ownerB = loginDataB.json.data.user;
    const tokenB = loginDataB.json.data.token;
    assert.match(ownerA.id, UUID_RE, "owner A has a UUID");
    assert.match(ownerB.id, UUID_RE, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const sessionOf = (data) => ({
      token: data.token,
      user: data.user,
      expiresAt: data.expires_at,
      refreshToken: data.refresh_token,
      refreshExpiresAt: data.refresh_expires_at,
    });
    const sessionA = sessionOf(loginDataA.json.data);
    const sessionB = sessionOf(loginDataB.json.data);

    // ------------------------------------------------------------------
    // API fixtures for both owners, only through supported endpoints.
    // ------------------------------------------------------------------
    const walletResponse = await apiA("/wallets", { method: "POST", body: { name: walletNameA, type: "basic", opening_balance: 2_000_000, is_in_total: true } });
    assert.equal(walletResponse.status, 201, "owner A wallet creation failed");
    const walletA = walletResponse.json.data;
    const categoryResponse = await apiA("/categories", { method: "POST", body: { name: categoryNameA, kind: "expense", wallet_ids: [walletA.id], icon_key: "coffee" } });
    assert.equal(categoryResponse.status, 201, "owner A category creation failed");
    const categoryA = categoryResponse.json.data;

    const walletResponseB = await apiB("/wallets", { method: "POST", body: { name: walletNameB, type: "basic", opening_balance: 500_000, is_in_total: true } });
    assert.equal(walletResponseB.status, 201, "owner B wallet creation failed");
    const walletB = walletResponseB.json.data;
    const categoryResponseB = await apiB("/categories", { method: "POST", body: { name: categoryNameB, kind: "expense", wallet_ids: [walletB.id], icon_key: "coffee" } });
    assert.equal(categoryResponseB.status, 201, "owner B category creation failed");
    const categoryB = categoryResponseB.json.data;

    const occurredNow = new Date().toISOString();

    // A native-like seeded row: only the supported API can carry `remind_at`.
    const reminderSeed = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: walletA.id,
        category_id: categoryA.id,
        type: "expense",
        amount: reminderAmount,
        occurred_at: occurredNow,
        note: reminderNote,
        included_in_reports: true,
        with: [reminderPerson],
        location_label: reminderLocation,
        remind_at: remindAt,
      },
    });
    assert.equal(reminderSeed.status, 201, "the native-like seeded row failed");
    const reminderRow = reminderSeed.json.data;
    assert.equal(reminderRow.version, 1, "the seeded row starts at version 1");
    assert.deepEqual(reminderRow.with, [reminderPerson], "the seeded row stores the people list");
    assert.equal(reminderRow.location_label, reminderLocation, "the seeded row stores the place");
    assert.equal(Date.parse(reminderRow.remind_at), Date.parse(remindAt), "the seeded row stores the reminder instant");

    // Owner B's own row, so the B document paints real B data.
    const rowBSeed = await apiB("/transactions", {
      method: "POST",
      body: {
        wallet_id: walletB.id,
        category_id: categoryB.id,
        type: "expense",
        amount: 21_000,
        occurred_at: occurredNow,
        note: ownerBNote,
        included_in_reports: true,
      },
    });
    assert.equal(rowBSeed.status, 201, "owner B's own row creation failed");
    const rowB = rowBSeed.json.data;

    // A fresh authenticated capability read is the write authority: the real
    // server must advertise the transaction-details feature for this owner.
    const capabilitiesA = await apiA("/sync/capabilities");
    assert.equal(capabilitiesA.status, 200, "the capability read failed");
    const featuresA = capabilitiesA.json?.data?.features;
    assert.ok(Array.isArray(featuresA) && featuresA.includes("transaction_details_v1"),
      "the real server advertises transaction_details_v1 to owner A");
    assert.equal(capabilitiesA.json.data.client_ids, true, "the capability read advertises client_ids");
    assert.equal(capabilitiesA.json.data.versioned_writes, true, "the capability read advertises versioned_writes");
    const capabilitiesB = await apiB("/sync/capabilities");
    assert.ok(Array.isArray(capabilitiesB.json?.data?.features) && capabilitiesB.json.data.features.includes("transaction_details_v1"),
      "owner B also receives the transaction-details feature");

    // ------------------------------------------------------------------
    // Real app through Vite (real proxy) + disposable headless Chromium.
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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-transaction-details-real-api-chrome-"));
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
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Network.requestWillBeSent") {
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
      } else if (message.method === "Runtime.exceptionThrown" && !String(message.params.exceptionDetails?.exception?.description || "").includes(tokenA) && !String(message.params.exceptionDetails?.exception?.description || "").includes(tokenB)) {
        browserExceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "unknown exception");
      } else if (message.method === "Log.entryAdded" && !`${message.params.entry.text}`.includes(tokenA) && !`${message.params.entry.text}`.includes(tokenB)) {
        browserLogs.push(`${message.params.entry.level}: ${message.params.entry.text}` + (message.params.entry.url ? ` @ ${message.params.entry.url}` : ""));
      }
      if (!pending.has(message.id)) return;
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });

    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const attachDocument = async (url, session) => {
      const target = await send("Target.createTarget", { url: "about:blank" });
      const attached = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      const call = (method, params = {}) => send(method, params, attached.sessionId);
      const evaluate = async (expression) => {
        const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
      };
      await call("Page.enable");
      await call("Runtime.enable");
      await call("Log.enable");
      await call("Network.enable");
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 1, mobile: true });
      await call("Page.addScriptToEvaluateOnNewDocument", { source: `window.__E2E_SESSION = ${JSON.stringify(session)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });` });
      await call("Page.navigate", { url });
      return { targetId: target.targetId, sessionId: attached.sessionId, call, evaluate };
    };

    // Owner A's document drives the real /transactions router.
    const documentA = await attachDocument(`${webOrigin}/transactions`, sessionA);
    const call = documentA.call;
    const evaluate = documentA.evaluate;
    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);

    try {
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real /transactions harness to load", 60_000);
    } catch (error) {
      const diagnostics = await evaluate(`({
        pathname: location.pathname,
        readyState: document.readyState,
        bodyLength: document.body ? document.body.innerText.length : 0,
        hasSession: !!window.__E2E_SESSION,
        sessionHasToken: !!(window.__E2E_SESSION && window.__E2E_SESSION.token),
        bootErrors: window.__e2eBootErrors || null,
        scripts: Array.prototype.map.call(document.scripts, (item) => item.src),
        rootChildren: document.getElementById("root") ? document.getElementById("root").childElementCount : -1,
        resources: performance.getEntriesByType("resource").map((item) => ({ name: item.name.slice(-90), status: item.responseStatus, size: item.transferSize, duration: Math.round(item.duration) })).slice(-30),
      })`).catch((caught) => ({ evaluateError: String(caught) }));
      console.error("DOM DEBUG", JSON.stringify(diagnostics));
      console.error("BROWSER EXCEPTIONS", JSON.stringify(browserExceptions));
      console.error("BROWSER LOGS", JSON.stringify(browserLogs.slice(0, 40)));
      console.error("HARNESS SERVER RESPONSES", JSON.stringify(networkResponses.filter((response) => /virtual|router|\.vite|@vite|transactions/.test(response.url)).slice(0, 40)));
      throw error;
    }
    // Wait for authenticated content first (quick-add's proven order): the
    // seeded row only paints when the panel rendered under a real session.
    await waitFor(() => hasText(reminderNote), "the authenticated transactions ledger with the seeded reminder row", 60_000);
    try {
      assert.equal(await evaluate("window.__h.sessionOwner()"), ownerA.id, "the browser stores the real owner A session");
    } catch (error) {
      const diagnostics = await evaluate(`(() => {
        const raw = localStorage.getItem('mypocket.auth.session.v1');
        let stored = null;
        try { stored = JSON.parse(raw || 'null'); } catch { stored = { parseError: true }; }
        return {
          sessionOwner: window.__h.sessionOwner(),
          rawSessionPresent: raw !== null,
          rawSessionLength: raw === null ? 0 : raw.length,
          storedUserId: stored && stored.user ? stored.user.id : null,
          storedHasToken: !!(stored && typeof stored.token === 'string' && stored.token.length > 0),
          bootErrors: window.__e2eBootErrors || null,
          bodyLength: document.body ? document.body.innerText.length : 0,
          apiCalls: performance.getEntriesByType("resource").filter((item) => item.name.includes("/api/")).map((item) => ({ name: item.name.slice(-60), status: item.responseStatus })).slice(-25),
        };
      })()`).catch((caught) => ({ evaluateError: String(caught) }));
      console.error("SESSION DEBUG", JSON.stringify(diagnostics));
      console.error("SESSION API RESPONSES", JSON.stringify(networkResponses.filter((response) => response.url.includes("/api/")).slice(-25)));
      throw error;
    }

    // ---- shared write-proof helpers --------------------------------

    // A hard reload drops the panel's React state: rows can only re-paint
    // from a fresh authenticated server fetch. An applied edit's projection
    // overlays only a base carrying its frozen expected_version, so after the
    // reload it can never re-overlay the refetched (newer) row. Anchors must
    // include one API-seeded row (never overlay-reproducible) plus the target
    // row's current server text: both painted proves the fresh base landed.
    const reloadLedger = async (anchors, label) => {
      await call("Page.reload", {});
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", `the harness after reload (${label})`, 60_000);
      await waitFor(async () => {
        for (const anchor of anchors) {
          if (!(await hasText(anchor))) return false;
        }
        return true;
      }, `the refetched server ledger to paint (${label})`, 60_000);
    };

    const appliedRows = async (predicate) => {
      const rows = await evaluate("window.__h.rows()");
      return rows.filter((row) => predicate(row) && row.state === "applied");
    };
    const waitForApplied = (predicate, expectedCount, label) =>
      waitFor(async () => (await appliedRows(predicate)).length >= expectedCount, label, 90_000);
    const writeByKey = (key) => networkRequests.find((request) =>
      request.headers["idempotency-key"] === key
      && ["POST", "PATCH"].includes(request.method)
      && pathnameOf(request.url).startsWith("/api/v1/transactions"));
    const browserWriteCountByKey = (key) => networkRequests.filter((request) =>
      request.headers["idempotency-key"] === key
      && ["POST", "PATCH"].includes(request.method)
      && pathnameOf(request.url).startsWith("/api/v1/transactions")).length;
    /** The nearest capability GET before the write must be fresh + owner-authenticated. */
    const assertFreshCapabilityBefore = (writeRequest, bearer, since) => {
      const index = networkRequests.indexOf(writeRequest);
      assert.ok(index > 0, "the keyed write was captured");
      for (let position = index - 1; position >= 0; position -= 1) {
        const candidate = networkRequests[position];
        if (candidate.method === "GET" && pathnameOf(candidate.url) === "/api/v1/sync/capabilities") {
          assert.ok(candidate.ts >= since, "a fresh capability read precedes the write");
          assert.equal(candidate.headers["authorization"], `Bearer ${bearer}`, "the capability read is owner-authenticated");
          assert.ok((candidate.headers["cache-control"] || "").toLowerCase().includes("no-store"), "the capability read forbids caching");
          assert.ok((candidate.headers["pragma"] || "").toLowerCase().includes("no-cache"), "the capability read sends Pragma no-cache");
          assert.ok(candidate.ts <= writeRequest.ts, "the capability read precedes the write on the wire");
          return candidate;
        }
      }
      throw new Error("no capability read precedes the keyed write");
    };
    const receiptOf = async (writeRequest) => {
      await waitFor(() => networkResponses.some((response) => response.requestId === writeRequest.requestId), "the keyed write's HTTP response", 15_000);
      const raw = await call("Network.getResponseBody", { requestId: writeRequest.requestId });
      return JSON.parse(raw.body);
    };
    const openCreateSheet = async () => {
      await evaluate("window.__h.clickAria('Thêm giao dịch')");
      await waitFor(() => evaluate("window.__h.exists('button[aria-label=\"Nhóm\"]')"), "the Quick Add sheet", 30_000);
      // The offline runtime is the only write path: wait until the owner's
      // real authenticated GET snapshots prove the sheet finished its fresh
      // reads (travel knowledge included) before any save.
      await waitFor(async () => {
        const wallets = await evaluate(`window.__h.cacheRecord(${JSON.stringify(ownerA.id)}, 'wallets')`);
        const categories = await evaluate(`window.__h.cacheRecord(${JSON.stringify(ownerA.id)}, 'categories')`);
        const travel = await evaluate(`window.__h.cacheRecord(${JSON.stringify(ownerA.id)}, 'travelEvents')`);
        return wallets?.data?.some((item) => item.id === walletA.id) === true
          && categories?.data?.some((item) => item.id === categoryA.id) === true
          && travel !== undefined;
      }, "fresh authenticated read-cache snapshots in IndexedDB", 30_000);
    };
    const pickSyntheticCategory = async () => {
      const category = categoryNameA;
      await evaluate("window.__h.openCategoryPicker()");
      await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Tìm kiếm nhóm\"]')"), "the category picker", 10_000);
      await evaluate(`window.__h.setInput('Tìm kiếm nhóm', ${JSON.stringify(category)})`);
      await waitFor(() => evaluate(`window.__h.categoryOptionExists(${JSON.stringify(category)})`), "the synthetic category option", 10_000);
      await evaluate(`window.__h.clickCategory(${JSON.stringify(category)})`);
      await waitFor(() => evaluate(`window.__h.selectedCategoryName().includes(${JSON.stringify(category)})`), "the synthetic category to be selected");
    };
    const saveAndWaitForClose = async (label) => {
      await waitFor(() => evaluate("window.__h.buttonEnabled('Lưu')"), `${label}: the Save button to become valid`, 30_000);
      await evaluate("window.__h.clickText('Lưu')");
      try {
        await waitFor(() => evaluate("!document.querySelector('button[aria-label=\"Nhóm\"]')"), `${label}: the sheet to close after a verified receipt`, 90_000);
      } catch (error) {
        const diagnostics = await evaluate(`(async () => ({
          bodyLength: document.body ? document.body.innerText.length : 0,
          hasConflictMessage: document.body ? document.body.innerText.includes("Xung đột phiên bản") : false,
          nonAppliedRows: (await window.__h.rows()).filter((row) => row.state !== "applied").map((row) => ({ operation: row.operation, targetId: row.targetId, state: row.state, attemptCount: row.attemptCount })),
        }))()`).catch((caught) => ({ evaluateError: String(caught) }));
        console.error(`SAVE DEBUG (${label})`, JSON.stringify(diagnostics));
        throw error;
      }
    };

    // ------------------------------------------------------------------
    // Phase 1 — create with people/place through the real QuickAddSheet.
    // ------------------------------------------------------------------
    let since = Date.now();
    await openCreateSheet();
    await evaluate("window.__h.openDetails()");
    // The detail inputs exist only after the sheet's own fresh capability
    // read proves transaction_details_v1 for this owner.
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Với\"]')"), "the capability-unlocked detail inputs", 30_000);
    const capabilitySinceSheetOpen = since;
    const sheetCapabilityReads = networkRequests.filter((request) =>
      request.method === "GET" && pathnameOf(request.url) === "/api/v1/sync/capabilities"
      && request.ts >= capabilitySinceSheetOpen && request.headers["authorization"] === `Bearer ${tokenA}`);
    assert.ok(sheetCapabilityReads.length >= 1, "the sheet made a fresh owner-authenticated capability read");
    await pickSyntheticCategory();
    await evaluate(`window.__h.setInput('Số tiền', ${JSON.stringify(String(createAmount))})`);
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(createNote)})`);
    await evaluate("window.__h.setInput('Với', ' An , Tùng, an,  Lan   Trần ')");
    await evaluate(`window.__h.setInput('Địa điểm', '  ${recallLocation}  ')`);
    await saveAndWaitForClose("create with details");

    await waitForApplied((row) => row.operation === "transaction.create" && row.body.note === createNote, 1, "the detailed create to become applied");
    const createApplied = (await appliedRows((row) => row.operation === "transaction.create" && row.body.note === createNote))[0];
    assert.match(createApplied.idempotencyKey, UUID_RE, "the create intent carries a client UUID key");
    assert.equal(createApplied.body.with?.length > 0, true, "the frozen create body carries the people");
    const createWrite = writeByKey(createApplied.idempotencyKey);
    assert.ok(createWrite, "the browser issued the keyed create POST");
    assert.equal(browserWriteCountByKey(createApplied.idempotencyKey), 1, "exactly one browser POST uses the create key");
    assert.equal(pathnameOf(createWrite.url), "/api/v1/transactions", "the create is one keyed POST to the real transactions route");
    assert.equal(createWrite.headers["authorization"], `Bearer ${tokenA}`, "the create POST carries owner A's real Bearer");
    assertFreshCapabilityBefore(createWrite, tokenA, since);
    const createRequestBody = JSON.parse(createWrite.postData);
    assert.deepEqual(createRequestBody.with, createdPeople, "the create sends native-normalized people");
    assert.equal(createRequestBody.location_label, recallLocation, "the create sends the trimmed place");
    assert.equal("remind_at" in createRequestBody, false, "a web create never schedules a reminder");
    const createReceipt = await receiptOf(createWrite);
    assert.equal(createReceipt.meta.mutation.operation, "transaction.create");
    assert.equal(createReceipt.meta.mutation.idempotency_key, createApplied.idempotencyKey);
    assert.equal(createReceipt.meta.mutation.status, "applied", "the create receipt is applied");
    assert.equal(createReceipt.meta.mutation.replayed, false, "the first create receipt is not a replay");
    const createdRowId = createApplied.body.id;
    assert.equal(createReceipt.data.id, createdRowId, "the receipt names the accepted client row ID");

    let ledgerA = await apiA("/transactions");
    assert.equal(ledgerA.status, 200, "owner A ledger readback");
    const createdRow = ledgerA.json.data.find((row) => row.id === createdRowId);
    assert.ok(createdRow, "the created row exists on the real API");
    assert.deepEqual(createdRow.with, createdPeople, "the real API stores the created people");
    assert.equal(createdRow.location_label, recallLocation, "the real API stores the created place");
    assert.equal("remind_at" in createdRow, false, "the created row has no reminder");
    assert.equal(createdRow.note, createNote, "the created row keeps its note");
    assert.equal(createdRow.amount, createAmount, "the created row keeps its amount");
    assert.equal(createdRow.category_id, categoryA.id, "the created row uses the synthetic category");
    assert.equal(createdRow.wallet_id, walletA.id, "the created row uses the synthetic wallet");
    assert.equal(createdRow.version, 1, "the created row starts at version 1");

    // ------------------------------------------------------------------
    // Phase 2 — edit people while preserving the place by omission.
    // ------------------------------------------------------------------
    since = Date.now();
    await waitFor(() => evaluate(`window.__h.clickTransactionNote(${JSON.stringify(createNote)})`), "the created row editor", 60_000);
    await waitFor(() => hasText("Sửa giao dịch"), "the editor to open", 30_000);
    // Existing values auto-open the detail section; the inputs exist only
    // after the fresh owner-bound capability read for this sheet.
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Với\"]')"), "the editor detail inputs", 30_000);
    assert.equal(await evaluate("window.__h.inputValue('Với')"), createdPeople.join(", "), "people are prefilled from the server row");
    assert.equal(await evaluate("window.__h.inputValue('Địa điểm')"), recallLocation, "the place is prefilled from the server row");
    await evaluate("window.__h.setInput('Với', 'An, Bình')");
    await saveAndWaitForClose("edit people");

    await waitForApplied((row) => row.operation === "transaction.update" && row.targetId === createdRowId, 1, "the people edit to become applied");
    const editApplied = (await appliedRows((row) => row.operation === "transaction.update" && row.targetId === createdRowId))[0];
    const editWrite = writeByKey(editApplied.idempotencyKey);
    assert.ok(editWrite, "the browser issued the keyed people edit PATCH");
    assert.equal(browserWriteCountByKey(editApplied.idempotencyKey), 1, "exactly one browser PATCH uses the edit key");
    assert.ok(pathnameOf(editWrite.url).startsWith(`/api/v1/transactions/${createdRowId}`), "the PATCH targets the created row");
    assert.equal(editWrite.headers["authorization"], `Bearer ${tokenA}`, "the PATCH carries owner A's real Bearer");
    assert.equal(editWrite.headers["mutation-contract"], "2", "the PATCH declares Mutation-Contract 2");
    assertFreshCapabilityBefore(editWrite, tokenA, since);
    const editRequestBody = JSON.parse(editWrite.postData);
    assert.deepEqual(editRequestBody.with, editPeople, "the changed people ride the PATCH");
    assert.equal("location_label" in editRequestBody, false, "an untouched place is preserved by omission");
    assert.equal("remind_at" in editRequestBody, false, "an ordinary web edit never writes the reminder key");
    assert.equal(editRequestBody.expected_version, 1, "the PATCH freezes the row version it was based on");
    const editReceipt = await receiptOf(editWrite);
    assert.equal(editReceipt.meta.mutation.operation, "transaction.update");
    assert.equal(editReceipt.meta.mutation.idempotency_key, editApplied.idempotencyKey);
    assert.equal(editReceipt.meta.mutation.status, "applied", "the people edit receipt is applied");
    assert.equal(editReceipt.meta.mutation.replayed, false, "the first PATCH is not a replay");
    assert.deepEqual(editReceipt.data.with, editPeople, "the receipt echoes the changed people");
    assert.equal("remind_at" in editReceipt.data, false, "the receipt row carries no reminder change");

    ledgerA = await apiA("/transactions");
    const afterEditRow = ledgerA.json.data.find((row) => row.id === createdRowId);
    assert.deepEqual(afterEditRow.with, editPeople, "the real API stores the edited people");
    assert.equal(afterEditRow.location_label, recallLocation, "the omitted place is preserved by the server");
    assert.equal("remind_at" in afterEditRow, false, "the row still has no reminder");
    assert.equal(afterEditRow.amount, createAmount, "the edit did not change the amount");
    assert.equal(afterEditRow.version, 2, "the row advanced exactly one version");

    // The clear step edits the same row whose visible text never changed, so
    // the next click must come from a refetched server base (deterministic
    // version), not a projected overlay of a stale base.
    await reloadLedger([createNote, reminderNote], "phase 3 entry");

    // ------------------------------------------------------------------
    // Phase 3 — clear both fields with an explicit empty list / empty text.
    // ------------------------------------------------------------------
    since = Date.now();
    // The row's visible text did not change in Phase 2, so its pre-refresh
    // button still matches; only the refetched panel carries version 2. Open
    // and inspect the editor: a stale prefill means the repaint had not
    // landed yet — cancel and re-enter until the editor holds phase 2's
    // server state, so the clear PATCH freezes the right expected_version.
    for (let clearEntryAttempts = 0; ; clearEntryAttempts += 1) {
      await waitFor(() => evaluate(`window.__h.clickTransactionNote(${JSON.stringify(createNote)})`), "the edited row editor", 60_000);
      await waitFor(() => hasText("Sửa giao dịch"), "the clear editor to open", 30_000);
      await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Với\"]')"), "the clear editor detail inputs", 30_000);
      if ((await evaluate("window.__h.inputValue('Với')")) === editPeople.join(", ")) break;
      if (clearEntryAttempts >= 10) throw new Error("the ledger never repainted the phase-2 edit before the clear attempt");
      await evaluate("window.__h.clickText('Hủy')");
      await waitFor(() => evaluate("!document.querySelector('button[aria-label=\"Nhóm\"]')"), "the stale clear editor to close", 30_000);
    }
    await evaluate("window.__h.setInput('Với', '')");
    await evaluate("window.__h.setInput('Địa điểm', '')");
    await saveAndWaitForClose("clear details");

    await waitForApplied((row) => row.operation === "transaction.update" && row.targetId === createdRowId, 2, "the clear edit to become applied");
    const clearApplied = (await appliedRows((row) => row.operation === "transaction.update" && row.targetId === createdRowId)).at(-1);
    const clearWrite = writeByKey(clearApplied.idempotencyKey);
    assert.ok(clearWrite, "the browser issued the keyed clear PATCH");
    assert.equal(browserWriteCountByKey(clearApplied.idempotencyKey), 1, "exactly one browser PATCH uses the clear key");
    assert.equal(clearWrite.headers["authorization"], `Bearer ${tokenA}`, "the clear PATCH carries owner A's real Bearer");
    assertFreshCapabilityBefore(clearWrite, tokenA, since);
    const clearRequestBody = JSON.parse(clearWrite.postData);
    assert.ok(Array.isArray(clearRequestBody.with) && clearRequestBody.with.length === 0, "a cleared people list is an explicit empty array");
    assert.equal(clearRequestBody.location_label, "", "a cleared place is explicit empty text");
    assert.equal("remind_at" in clearRequestBody, false, "the clear never writes the reminder key");
    const clearReceipt = await receiptOf(clearWrite);
    assert.equal(clearReceipt.meta.mutation.status, "applied", "the clear receipt is applied");
    ledgerA = await apiA("/transactions");
    const clearedRow = ledgerA.json.data.find((row) => row.id === createdRowId);
    assert.equal("with" in clearedRow, false, "the real API omits the cleared people field");
    assert.equal("location_label" in clearedRow, false, "the real API omits the cleared place field");
    assert.equal("remind_at" in clearedRow, false, "the cleared row still has no reminder");
    assert.equal(clearedRow.version, 3, "the clear advanced exactly one more version");
    assert.equal(clearedRow.amount, createAmount, "the clear did not change the amount");

    // ------------------------------------------------------------------
    // Phase 4 — the native-set reminder is a read-only fact that survives
    // an ordinary web edit; the editor exposes no reminder write.
    // ------------------------------------------------------------------
    since = Date.now();
    await waitFor(() => evaluate(`window.__h.clickTransactionNote(${JSON.stringify(reminderNote)})`), "the reminder row editor", 60_000);
    await waitFor(() => hasText("Sửa giao dịch"), "the reminder row editor to open", 30_000);
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Với\"]')"), "the reminder row detail inputs", 30_000);
    const timezoneA = ownerA.timezone || "Asia/Ho_Chi_Minh";
    const reminderFact = `Nhắc nhở: ${expectedReminderFactAt(remindAt, timezoneA)}`;
    await waitFor(() => hasText(reminderFact), "the read-only reminder fact", 30_000);
    assert.equal(await evaluate("window.__h.hasReminderInput()"), false, "the reminder is never an editable input on web");
    assert.equal(await evaluate("window.__h.inputValue('Với')"), reminderPerson, "the seeded people are prefilled");
    assert.equal(await evaluate("window.__h.inputValue('Địa điểm')"), reminderLocation, "the seeded place is prefilled");
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(reminderNoteEdited)})`);
    await saveAndWaitForClose("ordinary edit beside the reminder");

    await waitForApplied((row) => row.operation === "transaction.update" && row.targetId === reminderRow.id, 1, "the reminder-preserving edit to become applied");
    const reminderApplied = (await appliedRows((row) => row.operation === "transaction.update" && row.targetId === reminderRow.id))[0];
    const reminderWrite = writeByKey(reminderApplied.idempotencyKey);
    assert.ok(reminderWrite, "the browser issued the keyed reminder-row PATCH");
    assert.ok(pathnameOf(reminderWrite.url).startsWith(`/api/v1/transactions/${reminderRow.id}`), "the PATCH targets the reminder row");
    assertFreshCapabilityBefore(reminderWrite, tokenA, since);
    const reminderRequestBody = JSON.parse(reminderWrite.postData);
    assert.equal("with" in reminderRequestBody, false, "untouched people are preserved by omission");
    assert.equal("location_label" in reminderRequestBody, false, "an untouched place is preserved by omission");
    assert.equal("remind_at" in reminderRequestBody, false, "the web edit exposes no reminder write");
    assert.equal(reminderRequestBody.note, reminderNoteEdited, "the ordinary note edit rides the PATCH");
    assert.equal(reminderRequestBody.expected_version, 1, "the PATCH freezes the seeded row version");
    const reminderReceipt = await receiptOf(reminderWrite);
    assert.equal(reminderReceipt.meta.mutation.status, "applied", "the reminder-preserving edit receipt is applied");
    ledgerA = await apiA("/transactions");
    const reminderRowAfter = ledgerA.json.data.find((row) => row.id === reminderRow.id);
    assert.equal(Date.parse(reminderRowAfter.remind_at), Date.parse(remindAt), "the native reminder survived the web edit exactly as stored");
    assert.deepEqual(reminderRowAfter.with, [reminderPerson], "the seeded people are untouched");
    assert.equal(reminderRowAfter.location_label, reminderLocation, "the seeded place is untouched");
    assert.equal(reminderRowAfter.note, reminderNoteEdited, "the ordinary note edit persisted");
    assert.equal(reminderRowAfter.version, 2, "the reminder row advanced exactly one version");
    // Phase 5 clicks a row whose text changed in Phase 4: reload so the next
    // click comes from the refetched server base.
    await reloadLedger([createNote, reminderNoteEdited], "phase 5 entry");

    // ------------------------------------------------------------------
    // Phase 5 — duplicate a row with detail values: people and place are
    // copied, the reminder is not, and the new row saves through one keyed
    // create with no reminder key.
    // ------------------------------------------------------------------
    since = Date.now();
    await waitFor(() => evaluate(`window.__h.clickTransactionNote(${JSON.stringify(reminderNoteEdited)})`), "the duplicate source row editor", 60_000);
    await waitFor(() => hasText("Sửa giao dịch"), "the duplicate source editor to open", 30_000);
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Với\"]')"), "the duplicate source detail inputs", 30_000);
    await waitFor(() => hasText(reminderFact), "the duplicate source reminder fact", 30_000);
    await evaluate("window.__h.clickAria('Nhân bản')");
    // The panel closes the editor and reopens the real create form titled
    // "Nhân bản giao dịch": same detail inputs, no editor footer (no delete,
    // no second duplicate control), and never a reminder fact.
    await waitFor(async () => {
      const peopleInput = await evaluate("window.__h.exists('input[aria-label=\"Với\"]')");
      const deleteButton = await evaluate("window.__h.exists('button[aria-label=\"Xóa giao dịch\"]')");
      const title = await hasText("Nhân bản giao dịch");
      return peopleInput && !deleteButton && title;
    }, "the duplicate sheet (create form with copied people/place, no delete button)", 30_000);
    assert.ok(!(await hasText(reminderFact)), "a duplicate is a new transaction and never copies or paints the reminder");
    assert.equal(await evaluate("window.__h.hasReminderInput()"), false, "the duplicate sheet exposes no reminder input");
    assert.equal(await evaluate("window.__h.inputValue('Với')"), reminderPerson, "duplicate prefills people");
    assert.equal(await evaluate("window.__h.inputValue('Địa điểm')"), reminderLocation, "duplicate prefills the place");
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(duplicateNote)})`);
    await saveAndWaitForClose("duplicate with details");

    await waitForApplied((row) => row.operation === "transaction.create" && row.body.note === duplicateNote, 1, "the duplicate create to become applied");
    const duplicateApplied = (await appliedRows((row) => row.operation === "transaction.create" && row.body.note === duplicateNote))[0];
    const duplicateWrite = writeByKey(duplicateApplied.idempotencyKey);
    assert.ok(duplicateWrite, "the browser issued the keyed duplicate create POST");
    assert.equal(browserWriteCountByKey(duplicateApplied.idempotencyKey), 1, "exactly one browser POST uses the duplicate key");
    assert.equal(pathnameOf(duplicateWrite.url), "/api/v1/transactions", "the duplicate is one keyed create POST");
    assert.equal(duplicateWrite.headers["authorization"], `Bearer ${tokenA}`, "the duplicate POST carries owner A's real Bearer");
    assertFreshCapabilityBefore(duplicateWrite, tokenA, since);
    const duplicateRequestBody = JSON.parse(duplicateWrite.postData);
    assert.deepEqual(duplicateRequestBody.with, [reminderPerson], "duplicate copies the people");
    assert.equal(duplicateRequestBody.location_label, reminderLocation, "duplicate copies the place");
    assert.equal("remind_at" in duplicateRequestBody, false, "duplicate never copies the reminder");
    const duplicateReceipt = await receiptOf(duplicateWrite);
    assert.equal(duplicateReceipt.meta.mutation.status, "applied", "the duplicate receipt is applied");
    assert.equal(duplicateReceipt.meta.mutation.replayed, false, "the duplicate POST is not a replay");

    ledgerA = await apiA("/transactions");
    const duplicateRow = ledgerA.json.data.find((row) => row.note === duplicateNote);
    assert.ok(duplicateRow, "the duplicated row exists on the real API");
    assert.deepEqual(duplicateRow.with, [reminderPerson], "the duplicated row stores the copied people");
    assert.equal(duplicateRow.location_label, reminderLocation, "the duplicated row stores the copied place");
    assert.equal("remind_at" in duplicateRow, false, "the duplicated row has no reminder");
    assert.equal(duplicateRow.version, 1, "the duplicated row starts at version 1");
    assert.notEqual(duplicateRow.id, reminderRow.id, "the duplicate is a distinct server row");
    const reminderRowFinal = ledgerA.json.data.find((row) => row.id === reminderRow.id);
    assert.equal(Date.parse(reminderRowFinal.remind_at), Date.parse(remindAt), "the source reminder is still intact after the duplicate");

    // Every queued owner-A mutation (2 creates + 3 updates) is terminal and applied.
    const finalRows = await evaluate("window.__h.rows()");
    assert.ok(finalRows.length >= 5, "the durable outbox holds all five owner-A intents");
    assert.equal(new Set(finalRows.map((row) => row.idempotencyKey)).size, finalRows.length, "each durable intent has a distinct key");
    assert.ok(finalRows.every((row) => row.state === "applied"), "every queued mutation became applied");
    ledgerA = await apiA("/transactions");
    assert.equal(ledgerA.json.data.length, 3, "owner A's real ledger has exactly the three expected rows");

    // ------------------------------------------------------------------
    // Phase 6 — owner B: no cross-owner read or write.
    // ------------------------------------------------------------------
    const bDocumentStartedAt = Date.now();
    // Close A's document first so only B's page can talk to the API.
    await send("Target.closeTarget", { targetId: documentA.targetId });

    // No cross-owner write even against a correct version: B's keyed PATCH
    // on A's row is a real 404 and A's row stays untouched.
    const crossOwnerPatch = await apiB(`/transactions/${createdRowId}`, {
      method: "PATCH",
      headers: { "Idempotency-Key": `e2e-cross-owner-${suffix}`, "Mutation-Contract": "2" },
      body: {
        wallet_id: walletB.id,
        category_id: categoryB.id,
        type: "expense",
        amount: 12_345,
        occurred_at: new Date().toISOString(),
        included_in_reports: true,
        expected_version: 3,
      },
    });
    assert.equal(crossOwnerPatch.status, 404, "owner B's cross-owner PATCH is a real 404");
    const ledgerBCross = await apiB("/transactions");
    assert.equal(ledgerBCross.json.data.length, 1, "owner B's ledger contains only B's own row");
    assert.ok(!ledgerBCross.text.includes(createdRowId), "owner B's ledger never returns owner A's row");
    assert.ok(!ledgerBCross.text.includes(reminderRow.id), "owner B's ledger never returns the reminder row");
    ledgerA = await apiA("/transactions");
    const afterCrossRow = ledgerA.json.data.find((row) => row.id === createdRowId);
    assert.ok(afterCrossRow, "owner A's row still exists after B's attempt");
    assert.equal(afterCrossRow.amount, createAmount, "B's cross-owner PATCH changed no amount");
    assert.equal(afterCrossRow.version, 3, "B's cross-owner PATCH advanced no version");
    assert.equal("with" in afterCrossRow, false, "B's cross-owner PATCH restored no people");
    assert.equal("location_label" in afterCrossRow, false, "B's cross-owner PATCH restored no place");

    // Fresh owner-B document: B sees only B's data, under B's Bearer only.
    const documentB = await attachDocument(`${webOrigin}/transactions`, sessionB);
    const evaluateB = documentB.evaluate;
    const textB = () => evaluateB("window.__h.text()");
    try {
      await waitFor(async () => (await evaluateB("typeof window.__h")) === "object", "the owner-B harness to load", 60_000);
      await waitFor(async () => (await textB()).includes(ownerBNote), "the owner-B transactions ledger with B's own row", 60_000);
      assert.equal(await evaluateB("window.__h.sessionOwner()"), ownerB.id, "the B document stores owner B's session");

      const privateAStrings = [walletNameA, categoryNameA, createNote, reminderNote, reminderNoteEdited, duplicateNote, reminderFact];
      const leakFlags = await evaluateB(`window.__h.leakFlags(${JSON.stringify(privateAStrings)})`);
      assert.deepEqual(leakFlags, privateAStrings.map(() => false), "the owner-B document paints none of owner A's wallet, category, notes or reminder");

      const bRequests = networkRequests.filter((request) => request.ts >= bDocumentStartedAt && pathnameOf(request.url).startsWith("/api/v1"));
      assert.ok(bRequests.length > 0, "the B document made real API requests");
      assert.ok(bRequests.every((request) => request.headers["authorization"] === `Bearer ${tokenB}`),
        "every B-document API request carries B's Bearer, never A's");

      // B's own editor performs its own fresh capability read and opens the
      // same detail inputs for B's own row. It shows no reminder fact.
      await evaluateB(`window.__h.clickTransactionNote(${JSON.stringify(ownerBNote)})`);
      await waitFor(async () => (await textB()).includes("Sửa giao dịch"), "the B editor to open", 30_000);
      await waitFor(async () => await evaluateB("window.__h.buttonEnabled('Thêm chi tiết')"), "the B editor details toggle to become enabled", 30_000);
      await evaluateB("window.__h.openDetails()");
      await waitFor(async () => await evaluateB("window.__h.exists('input[aria-label=\"Với\"]')"), "B's fresh capability read to unlock its editor", 30_000);
      assert.ok(!(await textB()).includes("Nhắc nhở:"), "owner B's own row paints no reminder fact");
      const bCapabilityReads = networkRequests.filter((request) =>
        request.method === "GET" && pathnameOf(request.url) === "/api/v1/sync/capabilities"
        && request.ts >= bDocumentStartedAt && request.headers["authorization"] === `Bearer ${tokenB}`);
      assert.ok(bCapabilityReads.length >= 1, "the B document made its own fresh authenticated capability read");
      // The durable outbox is shared IndexedDB on this one profile: A's
      // terminal intents legitimately remain in it. The owner fence proved
      // here is that B's session never enqueued a single write of its own
      // against anyone's rows.
      const allOutboxRows = await evaluateB("window.__h.rows()");
      assert.ok(allOutboxRows.every((row) => row?.ownerId !== ownerB.id),
        "owner B's session never enqueued a durable write intent");
      await evaluateB("window.__h.clickText('Hủy')");
      await waitFor(async () => await evaluateB("window.__h.exists('button[aria-label=\"Nhóm\"]')") === false, "the B editor to close", 30_000);

      // B never wrote anything: A's rows are unchanged after the B phase.
      ledgerA = await apiA("/transactions");
      assert.equal(ledgerA.json.data.length, 3, "owner A still has exactly its three rows");
      const reminderRowCheck = ledgerA.json.data.find((row) => row.id === reminderRow.id);
      assert.equal(Date.parse(reminderRowCheck.remind_at), Date.parse(remindAt), "the native reminder is still intact");
      const ledgerB = await apiB("/transactions");
      assert.equal(ledgerB.json.data.length, 1, "owner B still has only its own single row");
      assert.equal(ledgerB.json.data[0].id, rowB.id, "owner B's row is its own");
    } finally {
      await send("Target.closeTarget", { targetId: documentB.targetId }).catch(() => undefined);
    }

    console.log("PASS: real-API transaction details — create/edit-omission/clear/duplicate, read-only reminder preservation, fresh capability reads, applied receipts, API readback and two-owner isolation.");
  } finally {
    try { socket?.close(); } catch { /* already gone */ }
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
    if (chromeProfile) await rm(chromeProfile, { recursive: true, force: true }).catch(() => undefined);
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
});
