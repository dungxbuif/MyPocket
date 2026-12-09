// Disposable REAL-API end-to-end proof for the Quick Add offline create lifecycle.
//
// Unlike the focused unit/browser harnesses, this test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on
//    127.0.0.1:5432 owned by the current OS user, plus a disposable Redis on an
//    ephemeral loopback port.
// 2. Builds and runs the real Go migration binary and the real Go API against
//    that database.
// 3. Creates synthetic owner/wallet/category fixtures through the supported API
//    (the API seeds the configured owner; wallets/categories are normal POSTs).
// 4. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root page in a disposable headless Chromium profile with real
//    IndexedDB.
// 5. Goes offline with CDP network emulation, saves an ordinary transaction,
//    and proves the intent is durable in IndexedDB with no POST attempted.
// 6. Comes online, waits for the page-owned foreground retry, and proves a fresh
//    no-store capability check, one keyed POST, a validated receipt (`applied`),
//    and exactly one ledger row read back through the real API.
// 7. Replays the same idempotency key + body directly against the real API and
//    proves `replayed:true` with still exactly one ledger row and one balance
//    change.
// 8. Drops the response to a second committed create POST, then queues a
//    dependent delete; replay resolves the parent before a versioned DELETE.
// 9. Edits a provisional never-sent create from Transactions while offline,
//    then proves one keyed POST contains the edited body and balances read back.
// 10. Drops the response to a third committed create POST, edits that
//     attempted provisional row from the cached Transactions ledger while
//     offline, and proves the frozen parent body/key, one held child PATCH
//     intent, then an ordered create replay before a Mutation-Contract 2
//     PATCH carrying the persisted parent receipt version.
//
// The optional transfer-pair branch is intentionally not exercised here; the
// ordinary transaction branch is the release gate for this slice.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping or weakening an assertion. It never
// writes to a shared/dev/production database and never prints tokens/passwords.
//
// Run from the app directory:
//   node --test scripts/quick-add-real-api.test.mjs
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
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

const waitForNot = (probe, label, timeout = 20_000) => waitFor(async () => !(await probe()), label, timeout);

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
    return new URL(url).pathname;
  } catch {
    return "";
  }
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>quick add real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:quick-add-real-api'></script></body></html>`;

// The browser-side harness renders the real TanStack router/root page. It does
// not stub fetch: every API request goes through Vite's real proxy to the real
// Go server. The stored session and fixture name are injected before navigation
// so no token ever appears in a URL or in this file.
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
      return await requestValue(db.transaction('intents', 'readonly').objectStore('intents').getAll());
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
      return await requestValue(db.transaction('entries', 'readonly').objectStore('entries').get(JSON.stringify([location.origin, owner, resource])));
    } finally { db.close(); }
  },
};

const { router } = await import('/src/router.tsx');
createRoot(document.getElementById('root')).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "quick-add-real-api-harness",
    resolveId(id) {
      if (id === "virtual:quick-add-real-api") return "\0virtual:quick-add-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:quick-add-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url === "/" || request.url.startsWith("/?")) {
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

test("real-API Quick Add offline create and dependent delete/update: disposable Postgres/Go API/Vite/Chromium", { timeout: 720_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API Quick Add E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_quickadd_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `quick-add-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const walletName = `Ví E2E ${suffix}`;
  const categoryName = `Nhóm E2E ${suffix}`;
  const note = `E2E Quick Add ${suffix}`;
  const amount = 45_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-quick-add-real-api-"));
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
        SEED_USER_NAME: "Quick Add Real API E2E",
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

    const httpJson = async (url, { method = "GET", token: bearer, body, headers = {} } = {}) => {
      const response = await fetch(url, {
        method,
        headers: {
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
      return { status: response.status, json, text };
    };

    const login = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: { email: ownerEmail, password: ownerPassword } });
    assert.equal(login.status, 200, `synthetic owner login failed: ${login.text}`);
    const token = login.json?.data?.token;
    const owner = login.json?.data?.user;
    assert.ok(typeof token === "string" && token.length > 0, "login returned an access token");
    assert.equal(owner?.email, ownerEmail, "login returned the synthetic owner");

    const api = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token });
    const walletResponse = await api("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: 100_000, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed: ${walletResponse.text}`);
    const wallet = walletResponse.json.data;

    const categoryResponse = await api("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `synthetic category creation failed: ${categoryResponse.text}`);
    const category = categoryResponse.json.data;
    assert.equal(category.id?.length > 0, true, "synthetic category has an id");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-quick-add-real-api-chrome-"));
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
    let dropNextCreateResponse = false;
    let createResponseDropped = false;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Fetch.requestPaused" && dropNextCreateResponse &&
        message.params?.request?.method === "POST" && pathnameOf(message.params.request.url) === "/api/v1/transactions" &&
        message.params.responseStatusCode) {
        dropNextCreateResponse = false;
        createResponseDropped = true;
        void send("Fetch.failRequest", { requestId: message.params.requestId, errorReason: "Failed" }, sessionId);
      }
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
          headers: lowerHeaders(message.params.response.headers),
        });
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
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(session)};`,
    });

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap against the real API.
    // ------------------------------------------------------------------
    await call("Page.navigate", { url: `${webOrigin}/` });
    try {
      await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    } catch (error) {
      // Never print request headers or storage contents: they can contain the
      // synthetic Bearer. Only page location/text are safe diagnostics.
      const diagnostics = await evaluate(`({
        href: location.href,
        readyState: document.readyState,
        body: document.body ? document.body.innerText.slice(0, 2000) : "",
        hasSession: !!window.__E2E_SESSION,
      })`).catch((caught) => ({ evaluateError: String(caught) }));
      console.error("HARNESS DEBUG", JSON.stringify(diagnostics));
      throw error;
    }
    await waitFor(() => hasText("Tổng số dư"), "the authenticated root page", 60_000);
    assert.equal(await evaluate("window.__h.sessionOwner()"), owner.id, "the browser stores the real synthetic owner session");
    try {
      let overviewReloads = 0;
      await waitFor(async () => {
        if (await hasText(walletName)) return true;
        if (overviewReloads < 2 && await hasText("Không thể tải dữ liệu tổng quan")) {
          overviewReloads += 1;
          await call("Page.reload");
        }
        return false;
      }, "the real API wallet to paint on the overview", 60_000);
    } catch (error) {
      const body = await text().catch(() => "unavailable");
      const requests = networkRequests.filter((request) => request.method === "GET").map((request) => pathnameOf(request.url)).slice(-20);
      const responses = networkResponses.filter((response) => response.url.includes("/api/v1/")).map((response) => ({ path: pathnameOf(response.url), status: response.status, requestId: response.requestId }));
      const apiReads = await Promise.all(["/wallets", "/transactions", "/categories"].map(async (path) => ({ path, result: await api(path) })));
      console.error("OVERVIEW DEBUG", JSON.stringify({ body: body.slice(0, 1500), requests, responses, apiReads }));
      throw error;
    }

    // Seed the Quick Add read cache with a real online sheet open. The cache is
    // the only offline source for wallet/category/travel choices.
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => evaluate("window.__h.exists('button[aria-label=\"Nhóm\"]')"), "the online Quick Add sheet", 30_000);
    await waitFor(async () => {
      const wallets = await evaluate(`window.__h.cacheRecord(${JSON.stringify(owner.id)}, 'wallets')`);
      const categories = await evaluate(`window.__h.cacheRecord(${JSON.stringify(owner.id)}, 'categories')`);
      const travel = await evaluate(`window.__h.cacheRecord(${JSON.stringify(owner.id)}, 'travelEvents')`);
      return wallets?.data?.some((item) => item.id === wallet.id) === true
        && categories?.data?.some((item) => item.id === category.id) === true
        && travel !== undefined;
    }, "successful authenticated GET snapshots in IndexedDB", 30_000);
    await evaluate("window.__h.clickText('Hủy')");
    await waitForNot(() => evaluate("window.__h.exists('button[aria-label=\"Nhóm\"]')"), "the online sheet to close");

    // ------------------------------------------------------------------
    // Phase 2 — go offline, queue one ordinary transaction, prove no POST.
    // ------------------------------------------------------------------
    const offlineStartedAt = Date.now();
    await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await waitFor(() => evaluate("navigator.onLine === false"), "Chromium to report offline");

    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => hasText("dữ liệu lưu gần nhất"), "the cached offline Quick Add paint", 30_000);
    await evaluate("window.__h.openCategoryPicker()");
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Tìm kiếm nhóm\"]')"), "the category picker", 10_000);
    await evaluate(`window.__h.setInput('Tìm kiếm nhóm', ${JSON.stringify(categoryName)})`);
    await waitFor(() => evaluate(`window.__h.categoryOptionExists(${JSON.stringify(categoryName)})`), "the synthetic cached category option", 10_000);
    await evaluate(`window.__h.clickCategory(${JSON.stringify(categoryName)})`);
    await waitForNot(() => evaluate("window.__h.exists('[role=\"dialog\"][aria-label=\"Chọn nhóm\"]')"), "the category picker to close");
    await waitFor(() => evaluate(`window.__h.selectedCategoryName().includes(${JSON.stringify(categoryName)})`), "the synthetic category to be selected");
    await evaluate(`window.__h.setInput('Số tiền', ${JSON.stringify(String(amount))})`);
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(note)})`);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Lưu')"), "the Save button to become valid");
    await evaluate("window.__h.clickText('Lưu')");

    await waitFor(() => hasText("đang chờ đồng bộ"), "the queued offline status in the open sheet", 20_000);
    assert.ok(await hasText("Hàng đợi Quick Add"), "the page queue card appears while the sheet is open");
    assert.ok(await hasText("1 giao dịch đang chờ đồng bộ"), "the card reports one waiting intent");

    const queuedRows = await evaluate("window.__h.rows()");
    assert.equal(queuedRows.length, 1, "the offline intent is durable in IndexedDB");
    const queued = queuedRows[0];
    const idempotencyKey = queued.idempotencyKey;
    assert.match(idempotencyKey, UUID_PATTERN, "the intent carries a client UUID");
    assert.equal(queued.state, "retryWait", "an unreachable capability check holds the row for retry");
    assert.equal(queued.operation, "transaction.create");
    assert.match(queued.body.id, UUID_PATTERN, "the queued ordinary create has a stable client row ID");
    assert.equal(queued.body.wallet_id, wallet.id, "the synthetic wallet is frozen");
    assert.equal(queued.body.category_id, category.id, "the synthetic category is frozen");
    assert.equal(queued.body.type, "expense");
    assert.equal(queued.body.amount, amount);
    assert.equal(queued.body.note, note);
    assert.equal(queued.body.travel_event_id, null, "the explicit no-trip choice is frozen");
    assert.equal(queued.body.auto_link_travel, false, "replay never re-links travel");
    assert.equal(queued.body.included_in_reports, true);
    assert.equal(typeof queued.body.occurred_at, "string");

    const postsWhileOffline = networkRequests.filter((request) =>
      request.method === "POST"
      && pathnameOf(request.url) === "/api/v1/transactions"
      && request.ts >= offlineStartedAt);
    assert.equal(postsWhileOffline.length, 0, "offline save never attempts a keyless or keyed POST fallback");

    const offlineLedger = await api("/transactions");
    assert.equal(offlineLedger.status, 200);
    assert.equal(offlineLedger.json.data.length, 0, "the offline intent is not a ledger row");
    const offlineWallets = await api("/wallets");
    assert.equal(offlineWallets.json.data.find((item) => item.id === wallet.id)?.current_balance, 100_000, "the offline intent did not change the balance");

    // ------------------------------------------------------------------
    // Phase 3 — bring the real network online and wait for the page-owned
    // foreground retry (the persisted ~30s capability cooldown elapses).
    // ------------------------------------------------------------------
    const onlineStartedAt = Date.now();
    await call("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await waitFor(() => evaluate("navigator.onLine === true"), "Chromium to report online");
    await evaluate("window.dispatchEvent(new Event('online')); true");

    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(idempotencyKey)})`)) === "applied",
      "the fresh capability + keyed POST + verified receipt", 90_000);
    await waitForNot(() => hasText("Hàng đợi Quick Add"), "the queue card to disappear after the verified receipt", 30_000);

    const postIndex = networkRequests.findIndex((request) =>
      request.method === "POST"
      && pathnameOf(request.url) === "/api/v1/transactions"
      && request.headers["idempotency-key"] === idempotencyKey
      && request.ts >= onlineStartedAt);
    assert.ok(postIndex >= 0, "the browser issued the keyed create POST");
    const post = networkRequests[postIndex];
    assert.ok(post.headers["authorization"] === `Bearer ${token}`, "the POST carries the real owner Bearer");
    assert.deepEqual(JSON.parse(post.postData), queued.body, "the POST sends the exact frozen body");

    let capability = null;
    for (let index = postIndex - 1; index >= 0; index -= 1) {
      const candidate = networkRequests[index];
      if (candidate.method === "GET" && pathnameOf(candidate.url) === "/api/v1/sync/capabilities" && candidate.ts >= onlineStartedAt) {
        capability = candidate;
        break;
      }
    }
    assert.ok(capability, "a capability check precedes the create POST");
    assert.ok(capability.headers["authorization"] === `Bearer ${token}`, "the capability check is owner-authenticated");
    assert.ok((capability.headers["cache-control"] || "").toLowerCase().includes("no-store"), "the capability request forbids caching");
    assert.ok((capability.headers["pragma"] || "").toLowerCase().includes("no-cache"), "the capability request also sends Pragma no-cache");

    const browserPostsForIntent = networkRequests.filter((request) =>
      request.method === "POST"
      && pathnameOf(request.url) === "/api/v1/transactions"
      && request.headers["idempotency-key"] === idempotencyKey);
    assert.equal(browserPostsForIntent.length, 1, "exactly one browser POST uses the frozen key");

    await waitFor(() => networkResponses.some((response) => response.requestId === post.requestId), "the create response", 10_000);
    const postResponse = networkResponses.find((response) => response.requestId === post.requestId);
    assert.equal(postResponse.status, 201, "the first keyed write is a 201 created response");

    const responseBody = await call("Network.getResponseBody", { requestId: post.requestId });
    const receipt = JSON.parse(responseBody.body);
    assert.equal(receipt.meta.mutation.operation, "transaction.create");
    assert.equal(receipt.meta.mutation.idempotency_key, idempotencyKey);
    assert.equal(receipt.meta.mutation.status, "applied");
    assert.equal(receipt.meta.mutation.replayed, false, "the first receipt is not a replay");
    assert.equal(typeof receipt.data.id, "string");
    assert.equal(receipt.data.id, queued.body.id, "the real API accepted the frozen client row ID");

    // ------------------------------------------------------------------
    // Phase 4 — read the ledger back through the real API: exactly one row.
    // ------------------------------------------------------------------
    const ledgerResponse = await api("/transactions");
    assert.equal(ledgerResponse.status, 200);
    const ledger = ledgerResponse.json.data;
    assert.equal(ledger.length, 1, "the real API ledger contains exactly one row");
    const ledgerRow = ledger[0];
    assert.equal(ledgerRow.id, receipt.data.id, "the receipt names the persisted ledger row");
    assert.equal(ledgerRow.owner_id, owner.id);
    assert.equal(ledgerRow.wallet_id, wallet.id);
    assert.equal(ledgerRow.category_id, category.id);
    assert.equal(ledgerRow.type, "expense");
    assert.equal(ledgerRow.amount, amount);
    assert.equal(ledgerRow.note, note);
    assert.equal(ledgerRow.included_in_reports, true);
    assert.equal(ledgerRow.travel_event_id ?? null, null);
    assert.equal(ledgerRow.transfer_id ?? null, null);
    assert.equal(Date.parse(ledgerRow.occurred_at), Date.parse(queued.body.occurred_at), "the ledger instant matches the frozen instant");

    const afterCreateWallets = await api("/wallets");
    assert.equal(afterCreateWallets.json.data.find((item) => item.id === wallet.id)?.current_balance, 100_000 - amount,
      "the wallet balance changed exactly once");

    // ------------------------------------------------------------------
    // Phase 5 — same-key replay directly against the real API: the server
    // returns the original receipt and creates no second row or balance move.
    // ------------------------------------------------------------------
    const replay = await api("/transactions", {
      method: "POST",
      body: queued.body,
      headers: { "Idempotency-Key": idempotencyKey },
    });
    assert.equal(replay.status, 200, `same-key replay failed: ${replay.text}`);
    assert.equal(replay.json.meta.mutation.operation, "transaction.create");
    assert.equal(replay.json.meta.mutation.idempotency_key, idempotencyKey);
    assert.equal(replay.json.meta.mutation.status, "applied");
    assert.equal(replay.json.meta.mutation.replayed, true, "the same-key replay is acknowledged as replayed");
    assert.equal(replay.json.data.id, ledgerRow.id, "the replay returns the original ledger row");

    const afterReplayLedger = await api("/transactions");
    assert.equal(afterReplayLedger.status, 200);
    assert.equal(afterReplayLedger.json.data.length, 1, "the same-key replay created no second ledger row");
    const afterReplayWallets = await api("/wallets");
    assert.equal(afterReplayWallets.json.data.find((item) => item.id === wallet.id)?.current_balance, 100_000 - amount,
      "the same-key replay did not move the balance again");
    assert.equal(networkRequests.filter((request) =>
      request.method === "POST"
      && pathnameOf(request.url) === "/api/v1/transactions"
      && request.headers["idempotency-key"] === idempotencyKey).length, 1,
      "the browser still made exactly one POST for the intent");

    // A verified receipt refreshes the visible ledger through the real API.
    if (await evaluate("window.__h.exists('button[aria-label=\"Nhóm\"]')")) {
      await evaluate("window.__h.clickText('Hủy')");
    }
    await waitForNot(() => evaluate("window.__h.exists('button[aria-label=\"Nhóm\"]')"), "the sheet to close after verification");
    await waitFor(() => hasText(note), "the refreshed overview to show the committed transaction", 30_000);

    // ------------------------------------------------------------------
    // Phase 6 — a second create reaches Go but its response is dropped. The
    // frozen request is ambiguous, so the owner asks
    // to delete it. The child remains durable until the create receipt is
    // verified and supplies its version; only then may DELETE reach Go.
    // ------------------------------------------------------------------
    const deletedNote = `E2E dependent delete ${suffix}`;
    const deletedAmount = 7_000;
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/transactions", requestStage: "Response" }] });
    dropNextCreateResponse = true;
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => evaluate("!!document.querySelector('button[aria-label=\"Nhóm\"]:not([disabled])')"), "Quick Add for the dependent create", 30_000);
    await evaluate("window.__h.openCategoryPicker()");
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Tìm kiếm nhóm\"]')"), "the dependent create category picker", 10_000);
    await evaluate(`window.__h.setInput('Tìm kiếm nhóm', ${JSON.stringify(categoryName)})`);
    await waitFor(() => evaluate(`window.__h.categoryOptionExists(${JSON.stringify(categoryName)})`), "the dependent create category option", 10_000);
    await evaluate(`window.__h.clickCategory(${JSON.stringify(categoryName)})`);
    await evaluate(`window.__h.setInput('Số tiền', ${JSON.stringify(String(deletedAmount))})`);
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(deletedNote)})`);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Lưu')"), "dependent create Save");
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(async () => createResponseDropped && (await evaluate("window.__h.rows()")).some((row) => row.operation === "transaction.create" && row.body.note === deletedNote && row.state === "retryWait"), "ambiguous dependent create");
    await call("Fetch.disable");
    await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await waitFor(() => evaluate("navigator.onLine === false"), "offline hold after ambiguous create");
    await evaluate("window.__h.clickText('Hủy')");
    await evaluate("window.confirm = () => true; true");
    await waitFor(() => evaluate("window.__h.clickText('Yêu cầu xóa sau đồng bộ')"), "the attempted create delete control", 30_000);
    const deletedCreate = (await evaluate("window.__h.rows()")).find((row) => row.operation === "transaction.create" && row.body.note === deletedNote);
    try {
      await waitFor(async () => (await evaluate("window.__h.rows()")).some((row) => row.operation === "transaction.delete" && row.targetId === deletedCreate.body.id), "the dependent delete to persist");
    } catch (error) {
      console.error("DEPENDENT QUEUE DEBUG", JSON.stringify({ rows: await evaluate("window.__h.rows()"), body: (await text()).slice(0, 900), owner: await evaluate("window.__h.sessionOwner()") }));
      throw error;
    }
    const deletedChild = (await evaluate("window.__h.rows()")).find((row) => row.operation === "transaction.delete" && row.targetId === deletedCreate.body.id);
    assert.equal(deletedChild.body.expected_version, 1, "the unsent child holds only a local placeholder");
    const beforeDependentOnline = Date.now();
    await call("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await waitFor(() => evaluate("navigator.onLine === true"), "online mode for the dependent chain");
    await evaluate("window.dispatchEvent(new Event('online')); true");
    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(deletedChild.idempotencyKey)})`)) === "applied", "the dependent DELETE receipt", 90_000);
    const chainRequests = networkRequests.filter((request) => request.ts >= beforeDependentOnline && pathnameOf(request.url).startsWith("/api/v1/transactions") && (request.method === "POST" || request.method === "DELETE"));
    const createRequest = chainRequests.find((request) => request.method === "POST" && request.headers["idempotency-key"] === deletedCreate.idempotencyKey);
    const deleteRequest = chainRequests.find((request) => request.method === "DELETE" && request.headers["idempotency-key"] === deletedChild.idempotencyKey);
    assert.ok(createRequest && deleteRequest && chainRequests.indexOf(createRequest) < chainRequests.indexOf(deleteRequest), "the browser sends the create before its dependent DELETE");
    assert.equal(JSON.parse(createRequest.postData).id, deletedCreate.body.id);
    assert.equal(deleteRequest.headers["mutation-contract"], "2");
    assert.equal(JSON.parse(deleteRequest.postData).expected_version, 1, "the child sends the verified create version");
    assert.equal((await evaluate("window.__h.rows()")).find((row) => row.rowId === deletedCreate.rowId).serverVersion, 1, "the verified parent version is durable");
    const afterDependentLedger = await api("/transactions");
    assert.equal(afterDependentLedger.status, 200);
    assert.deepEqual(afterDependentLedger.json.data.map((row) => row.id), [ledgerRow.id], "the created-then-deleted row is absent");
    const afterDependentWallets = await api("/wallets");
    assert.equal(afterDependentWallets.json.data.find((item) => item.id === wallet.id)?.current_balance, 100_000 - amount, "create then delete leaves the confirmed balance unchanged");

    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(button => (button.textContent || '').includes(${JSON.stringify(note)}))`), "online Transactions ledger to warm its offline cache", 30_000);
    await evaluate("window.__h.clickText('Tổng quan')");

    // Phase 7 — edit a never-sent provisional row through Transactions. The
    // browser must send one keyed POST containing the edited fields on resume.
    const draftNote = `E2E provisional edit ${suffix}`;
    const editedDraftNote = `E2E provisional edited ${suffix}`;
    await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await waitFor(() => evaluate("navigator.onLine === false"), "offline before provisional edit");
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => hasText("dữ liệu lưu gần nhất"), "cached provisional form", 30_000);
    await evaluate("window.__h.openCategoryPicker()");
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Tìm kiếm nhóm\"]')"), "provisional category picker", 10_000);
    await evaluate(`window.__h.setInput('Tìm kiếm nhóm', ${JSON.stringify(categoryName)})`);
    await waitFor(() => evaluate(`window.__h.categoryOptionExists(${JSON.stringify(categoryName)})`), "provisional category", 10_000);
    await evaluate(`window.__h.clickCategory(${JSON.stringify(categoryName)})`);
    await evaluate("window.__h.setInput('Số tiền', '9000')");
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(draftNote)})`);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Lưu')"), "provisional create Save");
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(async () => (await evaluate("window.__h.rows()")).some(row => row.operation === "transaction.create" && row.body.note === draftNote), "provisional create queued");
    await waitFor(() => hasText("Đã lưu trên thiết bị"), "provisional create status", 30_000);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Hủy')"), "provisional sheet can close", 30_000);
    const draftCreate = (await evaluate("window.__h.rows()")).find(row => row.operation === "transaction.create" && row.body.note === draftNote);
    await evaluate("window.__h.clickText('Hủy')");
    await waitFor(() => evaluate("!document.querySelector('button[aria-label=\"Nhóm\"]')"), "provisional sheet to close", 30_000);
    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(() => hasText(draftNote), "provisional row in Transactions", 30_000);
    try {
      await waitFor(() => evaluate(`window.__h.clickTransactionNote(${JSON.stringify(draftNote)})`), "provisional row editor", 30_000);
    } catch (error) {
      console.error("PROVISIONAL EDIT DEBUG", JSON.stringify({
        body: (await text()).slice(0, 1400),
        buttons: await evaluate(`[...document.querySelectorAll('button')].filter(button => (button.textContent || '').includes(${JSON.stringify(draftNote)})).map(button => ({ text: button.textContent, disabled: button.disabled }))`),
        rows: (await evaluate("window.__h.rows()")).filter(row => row.body?.note === draftNote),
      }));
      throw error;
    }
    await waitFor(() => hasText("Sửa giao dịch"), "provisional editor open", 30_000);
    await evaluate("window.__h.setInput('Số tiền', '11000')");
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(editedDraftNote)})`);
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(async () => (await evaluate("window.__h.rows()")).some(row => row.rowId === draftCreate.rowId && row.body.note === editedDraftNote), "provisional create rewritten");
    const rewrittenDraft = (await evaluate("window.__h.rows()")).find(row => row.rowId === draftCreate.rowId);
    assert.equal(rewrittenDraft.idempotencyKey, draftCreate.idempotencyKey);
    assert.equal(rewrittenDraft.body.id, draftCreate.body.id);
    assert.equal(rewrittenDraft.body.travel_event_id, draftCreate.body.travel_event_id);
    assert.equal(rewrittenDraft.body.amount, 11_000);
    assert.equal((await evaluate("window.__h.rows()")).filter(row => row.targetId === draftCreate.body.id).length, 0, "unsent edit needs no child PATCH");
    await evaluate("window.__h.clickText('Hủy')");
    await call("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await waitFor(() => evaluate("navigator.onLine === true"), "online after provisional edit");
    await evaluate("window.dispatchEvent(new Event('online')); true");
    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(draftCreate.idempotencyKey)})`)) === "applied", "edited create receipt", 90_000);
    const editedWrites = networkRequests.filter(request => request.method === "POST" && pathnameOf(request.url) === "/api/v1/transactions" && request.headers["idempotency-key"] === draftCreate.idempotencyKey);
    assert.equal(editedWrites.length, 1);
    assert.equal(JSON.parse(editedWrites[0].postData).amount, 11_000);
    assert.equal(JSON.parse(editedWrites[0].postData).note, editedDraftNote);
    const editedServerRow = (await api("/transactions")).json.data.find(row => row.id === draftCreate.body.id);
    assert.equal(editedServerRow?.amount, 11_000);
    assert.equal(editedServerRow?.note, editedDraftNote);
    assert.equal((await api("/wallets")).json.data.find(item => item.id === wallet.id)?.current_balance, 100_000 - amount - 11_000);

    // ------------------------------------------------------------------
    // Phase 8 — an attempted create becomes the parent of a dependent
    // PATCH. Like phase 6, a new keyed create POST must commit on Go
    // while only its Chromium response is dropped, so the frozen request
    // is genuinely ambiguous. The offline edit from the cached
    // Transactions ledger may not rewrite the attempted parent body/key
    // and may not PATCH before the parent receipt is verified; reconnect
    // must replay the create first and then send one keyed
    // Mutation-Contract 2 PATCH with the persisted receipt version.
    // ------------------------------------------------------------------
    const attemptedNote = `E2E attempted create ${suffix}`;
    const attemptedAmount = 12_000;
    const patchedNote = `E2E attempted create edited ${suffix}`;
    const patchedAmount = 15_000;
    const ledgerBeforeAttempt = await api("/transactions");
    const walletsBeforeAttempt = await api("/wallets");
    assert.equal(ledgerBeforeAttempt.status, 200);
    assert.equal(walletsBeforeAttempt.status, 200);
    const ledgerCountBeforeAttempt = ledgerBeforeAttempt.json.data.length;
    const balanceBeforeAttempt = walletsBeforeAttempt.json.data.find((item) => item.id === wallet.id)?.current_balance;
    assert.ok(Number.isSafeInteger(balanceBeforeAttempt));

    // Warm the Transactions read cache with a fresh online ledger read.
    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(() => hasText(editedDraftNote), "the committed phase 7 row to warm the Transactions cache", 30_000);
    await evaluate("window.__h.clickText('Tổng quan')");

    createResponseDropped = false;
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/transactions", requestStage: "Response" }] });
    dropNextCreateResponse = true;
    await evaluate("window.__h.clickAria('Thêm giao dịch')");
    await waitFor(() => evaluate("!!document.querySelector('button[aria-label=\"Nhóm\"]:not([disabled])')"), "Quick Add for the attempted create", 30_000);
    await evaluate("window.__h.openCategoryPicker()");
    await waitFor(() => evaluate("window.__h.exists('input[aria-label=\"Tìm kiếm nhóm\"]')"), "the attempted create category picker", 10_000);
    await evaluate(`window.__h.setInput('Tìm kiếm nhóm', ${JSON.stringify(categoryName)})`);
    await waitFor(() => evaluate(`window.__h.categoryOptionExists(${JSON.stringify(categoryName)})`), "the attempted create category option", 10_000);
    await evaluate(`window.__h.clickCategory(${JSON.stringify(categoryName)})`);
    await evaluate(`window.__h.setInput('Số tiền', ${JSON.stringify(String(attemptedAmount))})`);
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(attemptedNote)})`);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Lưu')"), "attempted create Save");
    const attemptedPostStartedAt = Date.now();
    await evaluate("window.__h.clickText('Lưu')");
    await waitFor(() => createResponseDropped, "the attempted create response to be dropped", 30_000);
    await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await waitFor(() => evaluate("navigator.onLine === false"), "offline hold after the attempted create");
    await waitFor(async () => (await evaluate("window.__h.rows()")).some((row) => row.operation === "transaction.create" && row.body.note === attemptedNote && row.state === "retryWait"),
      "the attempted create whose only its browser response failed", 30_000);
    await call("Fetch.disable");

    // The response drop must not have been a failed write: Go committed the
    // keyed create even though the browser never saw the receipt.
    const attemptedCreate = (await evaluate("window.__h.rows()")).find((row) => row.operation === "transaction.create" && row.body.note === attemptedNote);
    assert.ok(attemptedCreate, "the attempted create is durable in IndexedDB");
    assert.match(attemptedCreate.idempotencyKey, UUID_PATTERN, "the attempted create keeps a client UUID key");
    assert.match(attemptedCreate.body.id, UUID_PATTERN, "the attempted create keeps its stable client row ID");
    assert.equal(attemptedCreate.state, "retryWait", "the ambiguous create waits for a verified receipt");
    assert.ok(attemptedCreate.attemptCount >= 1, "the create POST was attempted before its response was dropped");
    const attemptedKey = attemptedCreate.idempotencyKey;
    const attemptedBody = JSON.stringify(attemptedCreate.body);
    const droppedPostRequest = networkRequests.find((request) => request.method === "POST"
      && pathnameOf(request.url) === "/api/v1/transactions"
      && request.headers["idempotency-key"] === attemptedKey
      && request.ts >= attemptedPostStartedAt && request.ts < Date.now());
    assert.ok(droppedPostRequest, "the browser issued the create POST whose response was dropped");
    assert.equal(networkResponses.some((response) => response.requestId === droppedPostRequest.requestId), false,
      "Chromium received no create response for the committed first POST");

    const committedLedger = await api("/transactions");
    assert.equal(committedLedger.status, 200);
    const committedRow = committedLedger.json.data.find((row) => row.id === attemptedCreate.body.id);
    assert.ok(committedRow, "the dropped create response still committed on the real Go API");
    assert.equal(committedRow.amount, attemptedAmount);
    assert.equal(committedRow.note, attemptedNote);
    assert.equal(committedRow.version, 1, "the committed ambiguous create starts at version 1");

    // Close the queued sheet precisely, then wait for the durable queue.
    await waitFor(() => hasText("Đã lưu trên thiết bị"), "the ambiguous create to show queued status", 30_000);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Hủy')"), "the attempted-create sheet to finish saving", 30_000);
    await evaluate("window.__h.clickText('Hủy')");
    await waitFor(() => evaluate("!document.querySelector('button[aria-label=\"Nhóm\"]')"), "the attempted-create sheet to close", 30_000);
    await waitFor(async () => (await evaluate("window.__h.rows()")).some((row) => row.idempotencyKey === attemptedKey && row.state === "retryWait"),
      "the closed sheet to leave the attempted create queued", 30_000);
    const afterClose = (await evaluate("window.__h.rows()")).find((row) => row.idempotencyKey === attemptedKey);
    assert.equal(JSON.stringify(afterClose.body), attemptedBody, "the frozen create body survived the sheet close without a rewrite");
    assert.equal((await evaluate("window.__h.rows()")).filter((row) => row.targetId === attemptedCreate.body.id).length, 0,
      "no dependent child exists before the edit");

    const committedWallets = await api("/wallets");
    assert.equal(committedWallets.json.data.find((item) => item.id === wallet.id)?.current_balance, balanceBeforeAttempt - attemptedAmount,
      "the committed ambiguous create already moved the real wallet balance once");

    // Open the provisional row from the warmed Transactions ledger.
    await evaluate("window.__h.clickText('Giao dịch')");
    await waitFor(() => hasText(attemptedNote), "the attempted provisional row in the cached Transactions list", 30_000);
    try {
      await waitFor(() => evaluate(`window.__h.clickTransactionNote(${JSON.stringify(attemptedNote)})`), "the attempted provisional row editor", 30_000);
    } catch (error) {
      console.error("ATTEMPTED EDIT DEBUG", JSON.stringify({
        body: (await text()).slice(0, 1400),
        buttons: await evaluate(`[...document.querySelectorAll('button')].filter(button => (button.textContent || '').includes(${JSON.stringify(attemptedNote)})).map(button => ({ text: button.textContent, disabled: button.disabled }))`),
        rows: (await evaluate("window.__h.rows()")).filter(row => row.body?.note === attemptedNote || row.targetId === attemptedCreate.body.id),
      }));
      throw error;
    }
    await waitFor(() => hasText("Sửa giao dịch"), "the attempted create editor open", 30_000);
    await evaluate(`window.__h.setInput('Số tiền', ${JSON.stringify(String(patchedAmount))})`);
    await evaluate(`window.__h.setInput('Ghi chú', ${JSON.stringify(patchedNote)})`);
    await evaluate("window.__h.clickText('Lưu')");

    // The attempted parent may not be rewritten; the edit becomes exactly one
    // child PATCH intent behind the parent, held until its receipt resolves.
    let updateChild = null;
    try {
      await waitFor(async () => {
        updateChild = (await evaluate("window.__h.rows()")).find((row) => row.operation === "transaction.update" && row.targetId === attemptedCreate.body.id) ?? null;
        return !!updateChild;
      }, "one dependent transaction.update child", 30_000);
    } catch (error) {
      console.error("DEPENDENT PATCH DEBUG", JSON.stringify({
        body: (await text()).slice(0, 1400),
        rows: (await evaluate("window.__h.rows()")).filter(row => row.idempotencyKey === attemptedKey || row.targetId === attemptedCreate.body.id),
      }));
      throw error;
    }
    assert.match(updateChild.idempotencyKey, UUID_PATTERN, "the child PATCH intent carries its own UUID key");
    assert.notEqual(updateChild.idempotencyKey, attemptedKey, "the dependent PATCH uses a separate key from its parent");
    assert.equal(updateChild.body.amount, patchedAmount, "the child PATCH freezes the edited amount");
    assert.equal(updateChild.body.note, patchedNote, "the child PATCH freezes the edited note");
    assert.equal(updateChild.body.wallet_id, wallet.id, "the child PATCH keeps the frozen wallet");
    assert.equal(Date.parse(updateChild.body.occurred_at), Date.parse(attemptedCreate.body.occurred_at), "the child PATCH keeps the frozen occurred_at instant");
    assert.ok(Number.isSafeInteger(updateChild.body.expected_version) && updateChild.body.expected_version >= 1,
      "the child PATCH holds a local version placeholder before its parent receipt");
    assert.equal(updateChild.attemptCount, 0, "the held child is never claimed before its parent receipt");

    const attemptedParent = (await evaluate("window.__h.rows()")).find((row) => row.idempotencyKey === attemptedKey);
    assert.equal(attemptedParent.idempotencyKey, attemptedKey, "the attempted parent keeps its idempotency key");
    assert.equal(JSON.stringify(attemptedParent.body), attemptedBody, "the attempted parent body stays byte-for-byte frozen");
    assert.notEqual(attemptedParent.state, "applied", "the parent is still unverified while offline");
    assert.equal((await evaluate("window.__h.rows()")).filter((row) => row.targetId === attemptedCreate.body.id).length, 1,
      "exactly one dependent child targets the provisional row");
    assert.equal(networkRequests.filter((request) => request.ts >= attemptedPostStartedAt && request.method === "PATCH"
      && pathnameOf(request.url).startsWith("/api/v1/transactions")).length, 0,
      "no PATCH reached the network before the parent receipt");

    await waitFor(() => hasText("Đã lưu thay đổi trên thiết bị"), "the dependent update to show queued status", 30_000);
    await waitFor(() => evaluate("window.__h.buttonEnabled('Hủy')"), "the dependent-update editor to finish saving", 30_000);
    await evaluate("window.__h.clickText('Hủy')");
    await waitFor(() => evaluate("!document.querySelector('button[aria-label=\"Nhóm\"]')"), "the dependent-update editor to close", 30_000);
    await waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(button => (button.textContent || '').includes(${JSON.stringify(patchedNote)}) && (button.textContent || '').includes('Đang chờ đồng bộ'))`),
      "the pending dependent edit to overlay the provisional ledger row", 30_000);

    // Reconnect: the create must replay first under its frozen key, and only
    // then may one Mutation-Contract 2 PATCH send the persisted version.
    const patchOnlineStartedAt = Date.now();
    await call("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await waitFor(() => evaluate("navigator.onLine === true"), "online after the dependent update");
    await evaluate("window.dispatchEvent(new Event('online')); true");
    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(attemptedKey)})`)) === "applied", "the replayed create receipt", 90_000);
    await waitFor(async () => (await evaluate(`window.__h.rowState(${JSON.stringify(updateChild.idempotencyKey)})`)) === "applied", "the dependent PATCH receipt", 90_000);

    const patchChainRequests = networkRequests.filter((request) => request.ts >= patchOnlineStartedAt
      && (request.method === "POST" || request.method === "PATCH")
      && pathnameOf(request.url).startsWith("/api/v1/transactions"));
    const replayCreateRequest = patchChainRequests.find((request) => request.method === "POST" && request.headers["idempotency-key"] === attemptedKey);
    const patchRequest = patchChainRequests.find((request) => request.method === "PATCH" && request.headers["idempotency-key"] === updateChild.idempotencyKey);
    assert.ok(replayCreateRequest && patchRequest, "reconnect sends the create replay and the dependent PATCH");
    assert.ok(patchChainRequests.indexOf(replayCreateRequest) < patchChainRequests.indexOf(patchRequest),
      "the attempted create replay precedes its dependent PATCH");
    assert.deepEqual(JSON.parse(replayCreateRequest.postData), JSON.parse(attemptedBody), "the replay POST sends the identical frozen body");
    assert.ok(replayCreateRequest.headers["authorization"] === `Bearer ${token}`, "the replay POST carries the real owner Bearer");
    assert.equal(networkRequests.filter((request) => request.method === "POST"
      && pathnameOf(request.url) === "/api/v1/transactions"
      && request.headers["idempotency-key"] === attemptedKey && request.ts >= patchOnlineStartedAt).length, 1,
      "reconnect replays the ambiguous create POST under the same key exactly once");
    assert.equal(networkRequests.filter((request) => request.method === "PATCH" && request.headers["idempotency-key"] === updateChild.idempotencyKey).length, 1,
      "exactly one browser PATCH uses the child key");

    const persistedParent = (await evaluate("window.__h.rows()")).find((row) => row.idempotencyKey === attemptedKey);
    assert.equal(persistedParent.state, "applied");
    assert.ok(Number.isSafeInteger(persistedParent.serverVersion) && persistedParent.serverVersion >= 1,
      "the parent persisted a positive receipt version");

    assert.equal(patchRequest.headers["mutation-contract"], "2", "the dependent PATCH declares Mutation-Contract 2");
    assert.ok(patchRequest.headers["authorization"] === `Bearer ${token}`, "the PATCH carries the real owner Bearer");
    const patchPayload = JSON.parse(patchRequest.postData);
    assert.equal(patchPayload.expected_version, persistedParent.serverVersion,
      "the PATCH sends the persisted parent receipt version, not a guessed one");
    assert.equal(patchPayload.amount, patchedAmount, "the PATCH sends the edited amount");
    assert.equal(patchPayload.note, patchedNote, "the PATCH sends the edited note");

    await waitFor(() => networkResponses.some((response) => response.requestId === replayCreateRequest.requestId), "the create replay response", 10_000);
    const replayResponse = networkResponses.find((response) => response.requestId === replayCreateRequest.requestId);
    assert.equal(replayResponse.status, 200, "the replayed create is acknowledged as 200, not a second 201");
    const replayReceiptRaw = await call("Network.getResponseBody", { requestId: replayCreateRequest.requestId });
    const replayReceipt = JSON.parse(replayReceiptRaw.body);
    assert.equal(replayReceipt.meta.mutation.operation, "transaction.create");
    assert.equal(replayReceipt.meta.mutation.idempotency_key, attemptedKey);
    assert.equal(replayReceipt.meta.mutation.status, "applied");
    assert.equal(replayReceipt.meta.mutation.replayed, true, "the server replayed the committed create instead of double writing");
    assert.equal(replayReceipt.data.id, attemptedCreate.body.id, "the replay names the frozen client row ID");
    assert.equal(persistedParent.serverVersion, replayReceipt.data.version, "the outbox stores the version from the verified create receipt");
    assert.ok(patchRequest.ts > replayResponse.ts, "the PATCH starts after the replay receipt reached Chromium");

    await waitFor(() => networkResponses.some((response) => response.requestId === patchRequest.requestId), "the dependent PATCH response", 10_000);
    assert.equal(networkResponses.find((response) => response.requestId === patchRequest.requestId).status, 200, "the dependent PATCH is applied");

    // Final real-API readback: exactly one created-and-updated row/version.
    const finalLedger = await api("/transactions");
    assert.equal(finalLedger.status, 200);
    assert.equal(finalLedger.json.data.length, ledgerCountBeforeAttempt + 1, "the chain adds exactly one committed row");
    const finalRows = finalLedger.json.data.filter((row) => row.id === attemptedCreate.body.id);
    assert.equal(finalRows.length, 1, "the attempted create exists as exactly one final server row");
    const finalRow = finalRows[0];
    assert.equal(finalRow.amount, patchedAmount, "the server reflects the patched amount exactly once");
    assert.equal(finalRow.note, patchedNote, "the server reflects the patched note exactly once");
    assert.equal(finalRow.version, 2, "the created row advances exactly one version through the PATCH");
    assert.equal(finalRow.wallet_id, wallet.id);
    assert.equal(finalRow.category_id, category.id);
    assert.equal(finalRow.type, "expense");
    assert.equal(finalRow.included_in_reports, true);
    assert.equal(finalRow.travel_event_id ?? null, null, "the explicit no-travel choice survived the chain");
    const finalWallets = await api("/wallets");
    assert.equal(finalWallets.json.data.find((item) => item.id === wallet.id)?.current_balance, balanceBeforeAttempt - patchedAmount,
      "the wallet balance reflects exactly one create updated once by the PATCH");

    assert.equal(await evaluate("window.__h.sessionOwner()"), owner.id, "the session survived the whole lifecycle");
    console.log("PASS: real-API Quick Add offline create and dependent delete/update — verified receipts, ordered keyed writes, no duplicate or balance drift.");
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
