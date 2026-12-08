// Disposable REAL-API end-to-end acceptance for the web Settings CSV export
// (/account/settings), covering ticket WEB-SETTINGS-CSV-REAL-API-UAT-20261208.
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, builds and runs the
//    real Go migration binary and the real Go API.
// 2. Creates two synthetic owners: owner B through the development seed +
//    password login, owner A through the fixture OAuth callback on the same API
//    process. No production or shared data is touched.
// 3. Seeds owner A's ledger with 122 transactions through the supported
//    POST /api/v1/transactions API (no SQL writes), including notes with a
//    comma, a double quote, a newline and a spreadsheet formula, one row with
//    S1 `with`/`location_label`, and two rows that straddle the
//    Asia/Ho_Chi_Minh midnight boundary.
// 4. Drives the actual /account/settings route in headless Chromium at 375 px
//    and desktop against the real Go API through the Vite proxy, intercepting
//    the real browser download with CDP.
// 5. Asserts the downloaded file: UTF-8 BOM, exact eight-column header, one
//    header plus 122 rows, account-timezone dates (including the UTC->local
//    boundary), descending occurred_at order, escaped comma/quote/newline
//    notes, spreadsheet-formula defusing, resolved wallet/category names and
//    the real S1 `Với`/`Địa điểm` values.
// 6. Runs the export twice and proves each click issues fresh
//    GET /api/v1/transactions, /wallets and /categories reads under the
//    current stored owner Bearer with no cross-click cache.
// 7. Refreshes the deep link and proves the route, 375 px and 1440 px layouts
//    without horizontal overflow.
// 8. Mounts the real SettingsPanel with the real API, holds owner A's
//    transactions response, switches the owner to B mid-export and proves the
//    in-flight export is aborted with no A file or A status, then exports B and
//    asserts B's file contains only B's rows under B's Bearer.
// 9. Audits browser storage, console output and request URLs: no CSV contents or
//    credentials are ever stored or logged. The disposable database, Redis,
//    Vite, Chromium, profile and download directory are always cleaned up.
//
// Secrets and CSV contents are never printed. The test only logs counts and
// booleans. SQL is not used: all product setup and readback goes through the
// supported API. If local real-API prerequisites are unavailable, the test
// throws a precise "BLOCKED" message instead of skipping.
//
// Run from the app directory:
//   node --test scripts/settings-export-real-api.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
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
const ACCOUNT_TIMEZONE = "Asia/Ho_Chi_Minh";

const EXPECTED_HEADER = "Ngày,Loại,Ví,Danh mục,Số tiền,Ghi chú,Với,Địa điểm";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
        // Command output can contain credentials or financial rows in failure
        // diagnostics. Keep reports free of subprocess stdout/stderr.
        error.message = `${command} failed (exit ${error.code ?? "unknown"})`;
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

const dateKeyAt = (instant) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: ACCOUNT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));

/**
 * Minimal RFC-4180-ish reader for the exported file. Handles doubled quotes,
 * embedded commas and embedded newlines so record count and cells are exact.
 */
function parseCSV(text) {
  const records = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += character;
      }
      continue;
    }
    if (character === '"') {
      inQuotes = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\n") {
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
    } else if (character !== "\r") {
      cell += character;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  return records;
}

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>settings export real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:settings-export-real-api'></script></body></html>`;

const SWITCH_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>settings owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:settings-export-owner-switch'></script></body></html>`;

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

const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const buttonByText = (label) => buttons().find((item) => (item.textContent || "").trim() === label) || null;
const buttonByAria = (label) => Array.prototype.slice.call(document.querySelectorAll("button, a"))
  .find((item) => item.getAttribute("aria-label") === label) || null;
const storageDump = () => {
  const parts = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    parts.push(key + "=" + localStorage.getItem(key));
  }
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    parts.push(key + "=" + sessionStorage.getItem(key));
  }
  return parts.join("\n");
};

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

const { router } = await import("/src/router.tsx");

window.__h = {
  text() { return document.body.innerText; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  storageDump() { return storageDump(); },
  bodyHas(needle) { return document.body.innerText.indexOf(String(needle)) >= 0; },
  clickText(label) {
    const button = buttonByText(label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickAria(label) {
    const control = buttonByAria(label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  layout() {
    return {
      innerWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : -1,
    };
  },
  async go(path) {
    await router.navigate({ to: path });
    return location.pathname;
  },
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
};

createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

const SWITCH_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SettingsPanel } from "/src/atomic/organisms/SettingsPanel.tsx";

const SESSION_KEY = "mypocket.auth.session.v1";
const SESSION_A = window.__E2E_SESSION;
if (!SESSION_A || !SESSION_A.user || !SESSION_A.user.id) {
  throw new Error("missing injected E2E session");
}
localStorage.setItem(SESSION_KEY, JSON.stringify(SESSION_A));

const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const buttonByText = (label) => buttons().find((item) => (item.textContent || "").trim() === label) || null;
const storageDump = () => {
  const parts = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    parts.push(key + "=" + localStorage.getItem(key));
  }
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    parts.push(key + "=" + sessionStorage.getItem(key));
  }
  return parts.join("\n");
};

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

let setOwnerRef = null;
window.__h = {
  text() { return document.body.innerText; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storageDump() { return storageDump(); },
  bodyHas(needle) { return document.body.innerText.indexOf(String(needle)) >= 0; },
  clickText(label) {
    const button = buttonByText(label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  switchOwner(nextOwnerID, session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    setOwnerRef(String(nextOwnerID));
    return true;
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

function App() {
  const [ownerID, setOwnerID] = React.useState(SESSION_A.user.id);
  setOwnerRef = setOwnerID;
  return React.createElement(SettingsPanel, { key: ownerID, ownerID });
}

createRoot(document.getElementById("root")).render(React.createElement(App));
`;

function createHarnessPlugin() {
  return {
    name: "settings-export-real-api-harness",
    resolveId(id) {
      if (id === "virtual:settings-export-real-api") return "\0virtual:settings-export-real-api";
      if (id === "virtual:settings-export-owner-switch") return "\0virtual:settings-export-owner-switch";
      return null;
    },
    load(id) {
      if (id === "\0virtual:settings-export-real-api") return HARNESS_SOURCE;
      if (id === "\0virtual:settings-export-owner-switch") return SWITCH_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/__settings-owner-switch") {
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(SWITCH_HTML);
          return;
        }
        if (pathname === "/" || pathname === "/account/settings") {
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

test("real-API Settings CSV export: 122-row ledger download, escaping, timezone, deep link, responsive, in-flight owner switch", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API Settings CSV E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_settings_csv_${suffix.replace(/[^a-z0-9]/gi, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `settings-csv-a-${suffix}@example.test`;
  const ownerEmailB = `settings-csv-b-${suffix}@example.test`;
  const ownerPasswordB = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");

  const walletNameA = `Ví chi tiêu A ${suffix}`;
  const categoryNameA = `Ăn uống A ${suffix}`;
  const walletNameB = `Ví B ${suffix}`;
  const categoryNameB = `Chi B ${suffix}`;

  const noteComma = `Ghi chú, có dấu phẩy ${suffix}`;
  const noteQuote = `Ghi chú "có trích dẫn" ${suffix}`;
  const noteNewline = `Dòng một ${suffix}\nDòng hai ${suffix}`;
  const noteFormula = `=SUM(A1:A2) ${suffix}`;
  const noteWith = `Gặp gỡ ${suffix}`;
  const withNames = ["An", "Bình"];
  const locationLabel = `Quán cà phê, góc phố ${suffix}`;
  const noteB1 = `Giao dịch B một ${suffix}`;
  const noteB2 = `Giao dịch B hai ${suffix}`;

  const ORDINARY_COUNT = 120;
  const BOUNDARY_ROWS = [
    { occurredAt: "2026-11-30T16:59:00Z", amount: 200000 }, // 2026-11-30 23:59 Asia/Ho_Chi_Minh
    { occurredAt: "2026-11-30T17:00:00Z", amount: 200001 }, // 2026-12-01 00:00 Asia/Ho_Chi_Minh
  ];
  const TOTAL_A = ORDINARY_COUNT + BOUNDARY_ROWS.length;

  let databaseCreated = false;
  let workDir = "";
  let chromeProfile = "";
  let downloadDir = "";
  let apiProcess = null;
  let redisProcess = null;
  let viteServer = null;
  let chrome = null;
  let socket = null;

  try {
    await run("createdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, databaseName]);
    databaseCreated = true;

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-settings-csv-real-api-"));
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
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...apiEnv,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        SEED_USER_EMAIL: ownerEmailB,
        SEED_USER_NAME: "Settings CSV Owner B",
        SEED_USER_PASSWORD: ownerPasswordB,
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

    const loginB = await login(ownerEmailB, ownerPasswordB);
    const ownerASubject = `settings-csv-a-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerASubject)}&email=${encodeURIComponent(ownerEmailA)}&email_verified=true&name=${encodeURIComponent("Settings CSV Owner A")}`;
    const loginAResponse = await httpJson(fixtureCallback);
    assert.equal(loginAResponse.status, 200, `the development fixture login for owner A failed with HTTP ${loginAResponse.status}`);
    assert.ok(typeof loginAResponse.json?.data?.token === "string" && loginAResponse.json.data.token.length > 0, "owner A got a real access token");
    const loginA = loginAResponse.json.data;

    const sessionA = sessionOf(loginA);
    const sessionB = sessionOf(loginB);
    const tokenA = loginA.token;
    const ownerA = loginA.user;
    const tokenB = loginB.token;
    const ownerB = loginB.user;
    assert.match(ownerA.id, UUID_RE, "owner A has a UUID");
    assert.match(ownerB.id, UUID_RE, "owner B has a UUID");
    assert.notEqual(ownerA.id, ownerB.id, "owner A and owner B are distinct accounts");
    assert.equal(ownerA.email, ownerEmailA);
    assert.equal(ownerB.email, ownerEmailB);

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    const createWallet = async (api, name) => {
      const response = await api("/wallets", {
        method: "POST",
        body: { name, type: "basic", opening_balance: 0, is_in_total: true },
      });
      assert.equal(response.status, 201, `wallet creation for ${name} failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const createCategory = async (api, name, walletID) => {
      const response = await api("/categories", {
        method: "POST",
        body: { name, kind: "expense", wallet_ids: [walletID], icon_key: "coffee" },
      });
      assert.equal(response.status, 201, `category creation for ${name} failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const createTransaction = async (api, body) => {
      const response = await api("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `transaction creation failed with HTTP ${response.status}`);
      return response.json.data;
    };

    const walletA = await createWallet(apiA, walletNameA);
    assert.match(walletA.id, UUID_RE, "owner A's wallet has a UUID");
    const categoryA = await createCategory(apiA, categoryNameA, walletA.id);
    const walletB = await createWallet(apiB, walletNameB);
    const categoryB = await createCategory(apiB, categoryNameB, walletB.id);

    assert.equal((await apiA("/transactions")).json.data.length, 0, "owner A starts with an empty real ledger");
    assert.equal((await apiB("/transactions")).json.data.length, 0, "owner B starts with an empty real ledger");

    // 120 ordinary rows with distinct timestamps/amounts plus boundary rows.
    const ordinaryBase = Date.UTC(2026, 9, 1, 0, 0, 0);
    for (let index = 0; index < ORDINARY_COUNT; index += 1) {
      const note =
        index === 0 ? noteComma
        : index === 1 ? noteQuote
        : index === 2 ? noteNewline
        : index === 3 ? noteFormula
        : index === 6 ? noteWith
        : index === 4 ? null
        : `Giao dịch ${index} ${suffix}`;
      const body = {
        wallet_id: walletA.id,
        category_id: categoryA.id,
        type: "expense",
        amount: 100000 + index,
        occurred_at: new Date(ordinaryBase + index * 3_600_000).toISOString(),
        note,
        included_in_reports: true,
      };
      if (index === 6) {
        body.with = withNames;
        body.location_label = locationLabel;
      }
      await createTransaction(apiA, body);
    }
    for (const row of BOUNDARY_ROWS) {
      await createTransaction(apiA, {
        wallet_id: walletA.id,
        category_id: categoryA.id,
        type: "expense",
        amount: row.amount,
        occurred_at: row.occurredAt,
        note: `Biên múi giờ ${row.amount} ${suffix}`,
        included_in_reports: true,
      });
    }

    const bOccurredAt = "2026-12-02T03:00:00Z";
    await createTransaction(apiB, {
      wallet_id: walletB.id,
      category_id: categoryB.id,
      type: "expense",
      amount: 300001,
      occurred_at: bOccurredAt,
      note: noteB1,
      included_in_reports: true,
    });
    await createTransaction(apiB, {
      wallet_id: walletB.id,
      category_id: categoryB.id,
      type: "expense",
      amount: 300002,
      occurred_at: "2026-12-03T03:00:00Z",
      note: noteB2,
      included_in_reports: true,
    });

    const ledgerA = await apiA("/transactions");
    assert.equal(ledgerA.status, 200, "owner A's real ledger read succeeds");
    assert.equal(ledgerA.json.data.length, TOTAL_A, "owner A's real API ledger has exactly the seeded 122 rows");
    const ledgerB = await apiB("/transactions");
    assert.equal(ledgerB.json.data.length, 2, "owner B's real API ledger has exactly its own two rows");
    assert.equal(ledgerB.text.includes(noteComma), false, "owner B's ledger never returns owner A's rows");
    assert.equal(ledgerB.text.includes(noteB1), true, "owner B's ledger returns B's own row");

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

    downloadDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-settings-csv-downloads-"));
    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-settings-csv-chrome-"));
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
    const startedDownloads = new Map();
    const completedDownloads = [];
    const failedDownloads = [];
    let heldTransactions = null;
    let holdTransactions = false;

    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

    let call = null;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        browserExceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "unknown exception");
      } else if (message.method === "Log.entryAdded") {
        browserLogs.push(`${message.params.entry.level}: ${message.params.entry.text}`);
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
      } else if (message.method === "Browser.downloadWillBegin") {
        startedDownloads.set(message.params.guid, message.params.suggestedFilename || "");
      } else if (message.method === "Browser.downloadProgress") {
        const progress = message.params;
        if (progress.state === "completed") {
          completedDownloads.push({ guid: progress.guid, filename: startedDownloads.get(progress.guid) || "" });
        } else if (progress.state === "canceled") {
          failedDownloads.push(progress.guid);
        }
      } else if (message.method === "Fetch.requestPaused") {
        const paused = message.params;
        const isHeldTransactions = holdTransactions
          && paused.request.method === "GET"
          && pathnameOf(paused.request.url) === "/api/v1/transactions";
        if (isHeldTransactions) {
          heldTransactions = paused;
          return;
        }
        call("Fetch.continueRequest", { requestId: paused.requestId })
          .catch((error) => browserLogs.push(`fetch continue: ${String(error)}`));
      }
      if (!pending.has(message.id)) return;
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });

    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    call = (method, params = {}) => send(method, params, sessionId);
    const evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.enable");
    await call("Runtime.enable");
    await call("Log.enable");
    await call("Network.enable");
    await send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloadDir,
      eventsEnabled: true,
    });
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Emulation.setTimezoneOverride", { timezoneId: ACCOUNT_TIMEZONE });
    const bootScript = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(sessionA)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
    });

    const hasText = async (needle) => (await evaluate("window.__h.text()")).includes(needle);
    const pathname = () => evaluate("window.__h.pathname()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const layout = () => evaluate("window.__h.layout()");
    const storageDump = () => evaluate("window.__h.storageDump()");
    const consoleEntries = () => evaluate("window.__h.consoleEntries()");

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real route harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForRoute = (expected, timeout = 20_000) => waitFor(async () => (await pathname()) === expected, `the route ${expected}`, timeout);
    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const apiRequestsSince = (mark) => networkRequests.slice(mark)
      .filter((request) => request.url.startsWith(`${webOrigin}/api/`)
        && ["/api/v1/transactions", "/api/v1/wallets", "/api/v1/categories"].includes(pathnameOf(request.url)));

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitForRoute(pathName);
    };

    const waitForDownloadSince = async (mark) => {
      await waitFor(() => completedDownloads.length > mark || failedDownloads.length > 0, "the real browser CSV download to finish", 45_000);
      assert.equal(failedDownloads.length, 0, "the CSV download was not canceled");
      const entry = completedDownloads[mark];
      assert.ok(entry && entry.filename, "the browser reported a completed CSV download with a filename");
      const filePath = path.join(downloadDir, entry.filename);
      await waitFor(async () => {
        try { return (await stat(filePath)).size > 0; } catch { return false; }
      }, `the downloaded file ${entry.filename} to exist`, 15_000);
      return { entry, text: await readFile(filePath, "utf8") };
    };

    const clickExport = () => evaluate('window.__h.clickText("Tạo tệp CSV")');

    const assertExportFile = (fileText, entry, expectedRows) => {
      assert.equal(fileText.startsWith("\uFEFF"), true, "the downloaded CSV starts with a UTF-8 BOM");
      const body = fileText.slice(1);
      const records = parseCSV(body);
      assert.equal(records[0].length, 8, "the CSV header has exactly eight columns");
      assert.equal(records[0].join(","), EXPECTED_HEADER, "the CSV header matches the native eight-column contract exactly");
      assert.equal(records.length - 1, expectedRows, `the CSV has exactly ${expectedRows} data rows`);
      assert.equal(body.endsWith("\n"), true, "the CSV ends with a trailing newline");
      const filenameDate = entry.filename.match(/^mypocket-giao-dich-(\d{4}-\d{2}-\d{2})\.csv$/);
      assert.ok(filenameDate, "the download filename is mypocket-giao-dich-YYYY-MM-DD.csv");
      return { records, filenameDate: filenameDate[1] };
    };

    // ------------------------------------------------------------------
    // Phase A — real deep link at 375 px, first export.
    // ------------------------------------------------------------------
    await navigate("/account/settings");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody("Cài đặt");
    await waitForBody("Tạo tệp CSV");
    let metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "the route lays out at a 375 px client width");
    assert.ok(metrics.scrollWidth <= 375, `the 375 px route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const initialRequests = browserApiRequests();
    assert.ok(initialRequests.length > 0, "the real route issued real API requests");
    initialRequests.forEach((request) => {
      assert.equal(request.headers.authorization === `Bearer ${tokenA}`, true, `owner A's browser request uses A's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });

    const firstExportMark = networkRequests.length;
    const firstDownloadMark = completedDownloads.length;
    const firstStartedMark = startedDownloads.size;
    const filenameDateBefore = dateKeyAt(new Date());
    await clickExport();
    await waitForBody("Đang xuất dữ liệu…");
    const firstDownload = await waitForDownloadSince(firstDownloadMark);
    await waitForBody(`Đã tạo ${TOTAL_A} dòng.`);
    assert.equal(startedDownloads.size, firstStartedMark + 1, "exactly one download started for the first export");
    const first = assertExportFile(firstDownload.text, firstDownload.entry, TOTAL_A);
    const filenameDateAfter = dateKeyAt(new Date());
    assert.ok(
      first.filenameDate === filenameDateBefore || first.filenameDate === filenameDateAfter,
      "the filename date segment uses today's account-timezone date",
    );

    const firstApiReads = apiRequestsSince(firstExportMark);
    const firstPaths = firstApiReads.map((request) => pathnameOf(request.url)).sort();
    assert.deepEqual(firstPaths, ["/api/v1/categories", "/api/v1/transactions", "/api/v1/wallets"], "one export fetches transactions, wallets and categories exactly once");
    firstApiReads.forEach((request) => {
      assert.equal(request.headers.authorization === `Bearer ${tokenA}`, true, `the first export reads use owner A's stored Bearer (${pathnameOf(request.url)})`);
    });

    // Exact account-timezone dates, including the UTC midnight boundary.
    const byAmount = new Map(first.records.slice(1).map((cells) => [cells[4], cells]));
    assert.equal(byAmount.get("200001")[0], "2026-12-01", "17:00Z renders as the next account-timezone date (2026-12-01)");
    assert.equal(byAmount.get("200000")[0], "2026-11-30", "16:59Z renders as the same account-timezone date (2026-11-30)");
    assert.equal(byAmount.get("100000")[0], dateKeyAt(new Date("2026-10-01T00:00:00Z")), "the first ordinary row uses the account-timezone date");
    assert.equal(first.records[1][4], "200001", "rows are ordered by occurred_at descending (newest boundary row first)");
    assert.equal(first.records[first.records.length - 1][4], "100000", "the oldest seeded row is last");
    assert.equal(first.records[1][3], categoryNameA, "the category name is resolved through the fresh category map");
    assert.equal(first.records[1][2], walletNameA, "the wallet name is resolved through the fresh wallet map");
    assert.equal(first.records[1][1], "Chi", "an expense renders the native Chi kind label");

    // Escaping and hardening, asserted on parsed cells and the raw bytes.
    assert.equal(byAmount.get("100000")[5], noteComma, "a comma note round-trips through quoted CSV");
    assert.equal(byAmount.get("100001")[5], noteQuote, "a double-quote note round-trips through doubled quotes");
    assert.equal(byAmount.get("100002")[5], noteNewline, "a newline note round-trips through a quoted multi-line cell");
    assert.equal(byAmount.get("100003")[5], `'${noteFormula}`, "a formula-like note is defused with a leading apostrophe");
    assert.equal(byAmount.get("100006")[6], "An; Bình", "S1 with-names join with a semicolon");
    assert.equal(byAmount.get("100006")[7], locationLabel, "the S1 location label round-trips through the CSV");
    assert.equal(firstDownload.text.includes(`"${noteComma}"`), true, "the comma note is quoted in the raw file");
    assert.equal(firstDownload.text.includes(`"${noteQuote.replaceAll('"', '""')}"`), true, "the quote note is escaped in the raw file");
    assert.equal(firstDownload.text.includes(noteNewline), true, "the newline note is present as an embedded quoted line break");
    assert.equal(firstDownload.text.includes(`'${noteFormula}`), true, "the formula note is prefixed with an apostrophe in the raw file");
    assert.equal(firstDownload.text.includes(`"${locationLabel}"`), true, "the comma location label is quoted in the raw file");

    // ------------------------------------------------------------------
    // Phase B — repeated export proves fresh per-click reads (no cache).
    // ------------------------------------------------------------------
    await rm(path.join(downloadDir, firstDownload.entry.filename), { force: true });
    const secondExportMark = networkRequests.length;
    const secondDownloadMark = completedDownloads.length;
    await clickExport();
    await waitForBody("Đang xuất dữ liệu…");
    const secondDownload = await waitForDownloadSince(secondDownloadMark);
    await waitForBody(`Đã tạo ${TOTAL_A} dòng.`);
    const second = assertExportFile(secondDownload.text, secondDownload.entry, TOTAL_A);
    assert.equal(second.records.length, first.records.length, "the repeated export has the same row count");
    const secondApiReads = apiRequestsSince(secondExportMark);
    const secondPaths = secondApiReads.map((request) => pathnameOf(request.url)).sort();
    assert.deepEqual(secondPaths, ["/api/v1/categories", "/api/v1/transactions", "/api/v1/wallets"], "the repeated export re-fetches all three sources instead of caching");
    secondApiReads.forEach((request) => {
      assert.equal(request.headers.authorization === `Bearer ${tokenA}`, true, `the repeated export reads use owner A's stored Bearer (${pathnameOf(request.url)})`);
    });

    // ------------------------------------------------------------------
    // Phase C — deep-link refresh, desktop layout, storage audit.
    // ------------------------------------------------------------------
    await rm(path.join(downloadDir, secondDownload.entry.filename), { force: true });
    await call("Page.navigate", { url: `${webOrigin}/account/settings` });
    await waitForHarness();
    await waitForRoute("/account/settings");
    await waitForBody("Tạo tệp CSV");
    assert.equal(await sessionOwner(), ownerA.id, "the deep-link refresh still holds owner A's real session");
    assert.equal(await hasText("Đã tạo"), false, "a deep-link refresh never revives a previous export status");

    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    metrics = await layout();
    assert.equal(metrics.clientWidth, 1440, "the desktop viewport lays out at 1440 px");
    assert.ok(metrics.scrollWidth <= 1440, `the desktop route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(200);

    const storageBeforeSwitch = await storageDump();
    for (const marker of [EXPECTED_HEADER, noteComma, noteNewline, noteFormula, locationLabel]) {
      assert.equal(storageBeforeSwitch.includes(marker), false, "browser storage never contains exported CSV contents");
    }
    const routeConsole = await consoleEntries();
    assert.equal(routeConsole.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry)).length, 0, "the real route raised no fatal console error");
    for (const entry of routeConsole) {
      assert.equal(entry.includes(EXPECTED_HEADER), false, "the real route never logs the CSV header");
      assert.equal(entry.includes(noteComma), false, "the real route never logs an exported note");
      assert.equal(entry.includes(tokenA), false, "the real route never logs owner A's access token");
    }

    // ------------------------------------------------------------------
    // Phase D — real panel, real API, owner switch while A's export is
    // in flight. The transactions request is held at the CDP Request stage,
    // then the stored session and the panel owner change to B.
    // ------------------------------------------------------------------
    await call("Page.navigate", { url: `${webOrigin}/__settings-owner-switch` });
    await waitForHarness();
    await waitForBody("Tạo tệp CSV");
    assert.equal(await sessionOwner(), ownerA.id, "the focused real-panel page starts as owner A");

    await call("Fetch.enable", { patterns: [{ urlPattern: "*api/v1/transactions*", requestStage: "Request" }] });
    holdTransactions = true;
    const switchDownloadStartMark = startedDownloads.size;
    const switchDownloadMark = completedDownloads.length;
    await clickExport();
    await waitFor(() => heldTransactions !== null, "owner A's in-flight transactions request to be held", 20_000);
    await waitForBody("Đang xuất dữ liệu…");
    assert.equal(heldTransactions.request.method, "GET", "the held in-flight request is the ledger GET");
    assert.equal(pathnameOf(heldTransactions.request.url), "/api/v1/transactions", "the held request is the unpaginated ledger read");
    assert.equal(lowerHeaders(heldTransactions.request.headers).authorization === `Bearer ${tokenA}`, true, "the in-flight export carries owner A's Bearer");
    assert.equal(startedDownloads.size, switchDownloadStartMark, "no download starts while the ledger response is in flight");

    await evaluate(`window.__h.switchOwner(${JSON.stringify(ownerB.id)}, ${JSON.stringify(sessionB)})`);
    await waitFor(async () => (await sessionOwner()) === ownerB.id, "the focused page to switch to owner B's real session", 10_000);
    await waitForBody("Tạo tệp CSV");
    assert.equal(await hasText("Đang xuất dữ liệu…"), false, "the aborted owner-A export no longer shows an exporting state under B");
    assert.equal(await hasText(`Đã tạo ${TOTAL_A} dòng.`), false, "owner B never sees owner A's export success status");
    assert.equal(startedDownloads.size, switchDownloadStartMark, "the in-flight owner-A export never starts a download after the switch");
    assert.equal(completedDownloads.length, switchDownloadMark, "the in-flight owner-A export never completes a download after the switch");
    assert.equal(failedDownloads.length, 0, "the switch did not produce a spurious failed download");

    holdTransactions = false;
    if (heldTransactions) {
      await call("Fetch.failRequest", { requestId: heldTransactions.requestId, errorReason: "Aborted" })
        .catch(() => { /* the browser may already have canceled the aborted fetch */ });
      heldTransactions = null;
    }
    await call("Fetch.disable").catch(() => {});

    const bExportMark = networkRequests.length;
    const bDownloadMark = completedDownloads.length;
    await clickExport();
    await waitForBody("Đang xuất dữ liệu…");
    const bDownload = await waitForDownloadSince(bDownloadMark);
    await waitForBody("Đã tạo 2 dòng.");
    const bFile = assertExportFile(bDownload.text, bDownload.entry, 2);
    const bByAmount = new Map(bFile.records.slice(1).map((cells) => [cells[4], cells]));
    assert.equal(bByAmount.has("300001"), true, "owner B's CSV contains B's first real row");
    assert.equal(bByAmount.has("300002"), true, "owner B's CSV contains B's second real row");
    assert.equal(bFile.records.some((cells) => cells[5] === noteB1), true, "owner B's CSV contains B's own note");
    for (const marker of [noteComma, noteNewline, noteFormula, locationLabel, walletNameA, categoryNameA, "200001"]) {
      assert.equal(bDownload.text.includes(marker), false, "owner B's CSV never contains owner A's data");
    }
    const bApiReads = apiRequestsSince(bExportMark);
    const bPaths = bApiReads.map((request) => pathnameOf(request.url)).sort();
    assert.deepEqual(bPaths, ["/api/v1/categories", "/api/v1/transactions", "/api/v1/wallets"], "owner B's export fetches all three sources fresh");
    bApiReads.forEach((request) => {
      assert.equal(request.headers.authorization === `Bearer ${tokenB}`, true, `owner B's export reads use B's stored Bearer (${pathnameOf(request.url)})`);
    });

    // ------------------------------------------------------------------
    // Final storage, console, URL and traffic audit.
    // ------------------------------------------------------------------
    const storageAfterSwitch = await storageDump();
    for (const marker of [EXPECTED_HEADER, noteComma, noteNewline, noteFormula, locationLabel, noteB1, noteB2]) {
      assert.equal(storageAfterSwitch.includes(marker), false, "browser storage never contains any exported CSV row");
    }
    assert.equal(storageAfterSwitch.includes(ownerPasswordB), false, "browser storage never contains the synthetic password");

    const switchConsole = await consoleEntries();
    const fatalSwitchConsole = switchConsole.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    assert.equal(fatalSwitchConsole.length, 0, "the real panel raised no fatal console error during the owner switch");

    const allBrowserApiRequests = browserApiRequests();
    assert.ok(allBrowserApiRequests.length > 0, "the browser used the real API through the Vite proxy for the whole run");
    for (const request of allBrowserApiRequests) {
      assert.ok(
        request.headers.authorization === `Bearer ${tokenA}` || request.headers.authorization === `Bearer ${tokenB}`,
        `every browser API request uses a stored owner Bearer (${request.method} ${pathnameOf(request.url)})`,
      );
      assert.equal(request.url.includes(tokenA), false, "owner A's access token never appears in a browser URL");
      assert.equal(request.url.includes(tokenB), false, "owner B's access token never appears in a browser URL");
      assert.equal(request.url.includes(ownerPasswordB), false, "the synthetic password never appears in a browser URL");
      assert.equal(request.url.includes(EXPECTED_HEADER), false, "no CSV header appears in a browser URL");
    }

    const allConsole = (await consoleEntries()).concat(browserLogs);
    for (const entry of allConsole) {
      assert.equal(entry.includes(EXPECTED_HEADER), false, "browser logs never contain the CSV header");
      assert.equal(entry.includes(noteComma), false, "browser logs never contain an exported note");
      assert.equal(entry.includes(noteB1), false, "browser logs never contain an exported note");
      assert.equal(entry.includes(tokenA), false, "browser logs never contain owner A's access token");
      assert.equal(entry.includes(tokenB), false, "browser logs never contain owner B's access token");
      assert.equal(entry.includes(ownerPasswordB), false, "browser logs never contain the synthetic password");
    }
    assert.equal(browserExceptions.length, 0, "the real browser raised no uncaught exception");
    const fatalConsole = switchConsole.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    assert.equal(fatalConsole.length, 0, "the real panel raised no fatal console error during the owner switch");

    // Final real-API isolation readback.
    const finalA = await apiA("/transactions");
    const finalB = await apiB("/transactions");
    assert.equal(finalA.json.data.length, TOTAL_A, "final owner A ledger still has exactly 122 rows");
    assert.equal(finalB.json.data.length, 2, "final owner B ledger still has exactly its own two rows");
    assert.equal(finalB.text.includes(noteComma), false, "owner B's final ledger still has no owner A rows");

    console.log(`PASS: real-API Settings CSV acceptance — ${TOTAL_A} supported-API rows downloaded through the real /account/settings route at 375 px and desktop; UTF-8 BOM, exact eight-column header, row count, descending order, account-timezone boundary dates, comma/quote/newline escaping, formula defusing, S1 with/location values, fresh per-click Bearer reads, deep-link refresh, no horizontal overflow, and a real in-flight owner-A export aborted by an owner switch to B with no A file/status and a B-only download. No CSV contents or credentials in storage, console or URLs; deployed-host UAT remains open.`);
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
    if (downloadDir) await rm(downloadDir, { recursive: true, force: true });
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
});
