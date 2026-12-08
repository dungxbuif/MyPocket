// Disposable REAL-API end-to-end acceptance for the web account API-key panel
// (/account/api-keys), covering ticket WEB-API-KEYS-REAL-API-UAT-20261208.
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, builds and runs the
//    real Go migration binary and the real Go API.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Drives the actual /account/api-keys panel in headless Chromium at 375 px
//    and desktop against the real Go API through the Vite proxy.
// 4. Owner A creates a key through the real create editor: exactly one POST, a
//    masked one-time secret absent from the DOM until explicit reveal, exact
//    reveal/copy behavior, a metadata GET that never returns the secret, and a
//    real API-key Authorization probe against /api/v1/api-keys.
// 5. Read-only SQL proves the persisted owner-A row and that only a SHA-256
//    digest (never the secret) is stored. The page computes the digest of the
//    revealed secret and SQL is compared against it.
// 6. A second key proves leave/return (client-side navigation) erases the
//    one-time secret block while keeping the active row, then the explicit
//    revoke confirmation removes the row, persists revoked_at and leaves the
//    real key unauthorized (401).
// 7. Expiry is exercised with a disposable API-created expiring key (the
//    native/web create UI has no expiry input): the row paints its account-
//    timezone expiry label, and after a disposable SQL backdate the row paints
//    "Đã hết hạn" and the key no longer authenticates. UI expiry creation is
//    not claimed.
// 8. Owner B's real API and browser session cannot list or revoke owner A's
//    key; B's browser paints no A value and every browser API call carries the
//    current stored owner Bearer.
// 9. A committed create whose browser response is dropped at the CDP Response
//    stage proves the panel does not retry, never claims a secret, reloads the
//    list and explains revoke/recreate. This is real (the Go API committed).
// 10. Deep-link refresh, 375 px and desktop no horizontal overflow, no secret
//     material in browser storage, and final read-only SQL/API readback.
//
// Secrets are never printed: reveal/copy/digest/auth probes run inside the page
// and only booleans/statuses/44-char digests cross into node. Tokens and
// passwords are never logged. psql is restricted to the disposable database and
// all product-data SQL after fixture creation is read-only except two clearly
// labeled disposable setup actions: one SQL backdate for the expiry authorization
// boundary and the response-drop fixture.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping.
//
// Run from the app directory:
//   node --test scripts/api-keys-real-api.test.mjs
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
const ACCOUNT_TIMEZONE = "Asia/Ho_Chi_Minh";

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
        // Command output can contain credentials in failure diagnostics.
        // Keep test reports free of subprocess stdout/stderr.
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>api keys real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:api-keys-real-api'></script></body></html>`;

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
const dialogButtonByText = (label) => {
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) return null;
  return Array.prototype.slice.call(dialog.querySelectorAll("button"))
    .find((item) => (item.textContent || "").trim() === label) || null;
};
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
const captured = {};
const SECRET_RE = /^mpk_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{40,}$/;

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
  bodyHasSecretPrefix() { return document.body.innerText.indexOf("mpk_") >= 0; },
  secretBlockPresent() { return document.body.innerText.indexOf("Secret chỉ hiển thị một lần") >= 0; },
  maskPresent() { return document.body.innerText.indexOf("••••••••••••") >= 0; },
  createEditorVisible() { return !!document.querySelector('input[aria-label="Tên API key"]'); },
  dialogOpen() { return !!document.querySelector('[role="dialog"]'); },
  ambiguousNoticePresent() { return document.body.innerText.indexOf("Không nhận được phản hồi sau khi tạo API key.") >= 0; },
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
  clickDialogText(label) {
    const button = dialogButtonByText(label);
    if (!button) throw new Error("dialog button not found: " + label);
    button.click();
    return true;
  },
  setKeyName(value) {
    const element = document.querySelector('input[aria-label="Tên API key"]');
    if (!element) throw new Error("name field not found");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(element, String(value));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return element.value;
  },
  captureRevealedSecret(label) {
    const node = Array.prototype.slice.call(document.querySelectorAll(".break-all"))
      .find((element) => SECRET_RE.test((element.textContent || "").trim()));
    if (!node) return { found: false };
    const secret = (node.textContent || "").trim();
    captured[String(label)] = secret;
    return {
      found: true,
      length: secret.length,
      maskedPlaceholderGone: document.body.innerText.indexOf("••••••••••••") < 0,
    };
  },
  async copyMatches(label) {
    const secret = captured[String(label)];
    if (!secret) return { compared: false };
    const text = await navigator.clipboard.readText();
    return { compared: true, matches: text === secret };
  },
  async secretDigest(label) {
    const secret = captured[String(label)];
    if (!secret) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const bytes = Array.from(new Uint8Array(digest));
    return btoa(String.fromCharCode.apply(null, bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  async probeKeyAuth(label) {
    const secret = captured[String(label)];
    if (!secret) return { sent: false };
    // Deliberate real API-key Authorization probe; tagged so the owner-Bearer
    // audit can distinguish it. The secret is never returned to node.
    const response = await fetch("/api/v1/api-keys", {
      headers: { Authorization: "Bearer " + secret, "X-E2E-Key-Probe": "1" },
    });
    return { sent: true, status: response.status };
  },
  rowNames() {
    return Array.prototype.slice.call(document.querySelectorAll("button[aria-label^='Thu hồi API key ']"))
      .map((item) => String(item.getAttribute("aria-label") || "").slice("Thu hồi API key ".length));
  },
  revokeRow(name) {
    const button = buttonByAria("Thu hồi API key " + name);
    if (!button) throw new Error("revoke control not found");
    button.click();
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

function createHarnessPlugin() {
  return {
    name: "api-keys-real-api-harness",
    resolveId(id) {
      if (id === "virtual:api-keys-real-api") return "\0virtual:api-keys-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:api-keys-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/api-keys") {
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

test("real-API API-key browser acceptance: create, one-time secret, reload/leave, revoke, expiry, owner isolation, deep link, responsive", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API API-key E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_api_keys_${suffix.replace(/[^a-z0-9]/gi, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `api-keys-a-${suffix}@example.test`;
  const ownerEmailB = `api-keys-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");

  const primaryName = `Khóa chính E2E ${suffix}`;
  const leaveName = `Khóa rời E2E ${suffix}`;
  const expiringName = `Khóa hết hạn E2E ${suffix}`;
  const ambiguousName = `Khóa mất phản hồi E2E ${suffix}`;

  const futureExpiryIso = "2099-01-01T00:00:00Z";
  const pastExpiryIso = "2020-01-01T00:00:00Z";
  const expiryLabel = (instant) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
      timeZone: ACCOUNT_TIMEZONE,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
    return `Hết hạn ${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
  };
  const futureExpiryLabel = expiryLabel(futureExpiryIso);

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-api-keys-real-api-"));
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
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "API Keys Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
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
    const ownerBSubject = `api-keys-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("API Keys Owner B")}`;
    const loginBResponse = await httpJson(fixtureCallback);
    assert.equal(loginBResponse.status, 200, `the development fixture login for owner B failed with HTTP ${loginBResponse.status}`);
    assert.ok(typeof loginBResponse.json?.data?.token === "string" && loginBResponse.json.data.token.length > 0, "owner B got a real access token");
    const loginB = loginBResponse.json.data;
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
    const keyAuth = (secret) => httpJson(`${apiOrigin}/api/v1/api-keys`, { token: secret });

    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const keyRows = (ownerID) => sqlRows(`SELECT id, name, CASE WHEN revoked_at IS NULL THEN 'active' ELSE 'revoked' END, CASE WHEN expires_at IS NULL THEN 'none' WHEN expires_at <= now() THEN 'expired' ELSE 'future' END, COALESCE(secret_hash, '') FROM user_api_keys WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at DESC, id DESC`);
    const keyCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM user_api_keys WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    const initialKeys = await apiA("/api-keys");
    assert.equal(initialKeys.status, 200, "owner A starts with a real empty API-key list");
    assert.deepEqual(initialKeys.json.data, [], "owner A starts with no API keys");
    assert.equal((await keyCount(ownerA.id)), 0, "SQL confirms owner A starts with no keys");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-api-keys-real-api-chrome-"));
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
    const fetchInterceptErrors = [];
    let dropCreateResponse = false;
    let droppedCreateResponses = 0;
    let droppedCreateStatus = null;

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
      } else if (message.method === "Fetch.requestPaused") {
        const paused = message.params;
        const isDroppedCreate = dropCreateResponse
          && paused.request.method === "POST"
          && pathnameOf(paused.request.url) === "/api/v1/api-keys"
          && typeof paused.responseStatusCode === "number";
        if (isDroppedCreate) {
          // The request already reached the backend and committed; dropping the
          // response makes the browser see an ambiguous network failure.
          dropCreateResponse = false;
          droppedCreateResponses += 1;
          droppedCreateStatus = paused.responseStatusCode;
          call("Fetch.failRequest", { requestId: paused.requestId, errorReason: "Failed" })
            .catch((error) => fetchInterceptErrors.push(`failRequest: ${String(error)}`));
        } else {
          call("Fetch.continueRequest", { requestId: paused.requestId })
            .catch((error) => fetchInterceptErrors.push(`continueRequest: ${String(error)}`));
        }
        return;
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
    await send("Browser.grantPermissions", {
      permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
      origin: webOrigin,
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
    const rowNames = () => evaluate("window.__h.rowNames()");
    const secretBlockPresent = () => evaluate("window.__h.secretBlockPresent()");
    const maskPresent = () => evaluate("window.__h.maskPresent()");
    const bodyHasSecretPrefix = () => evaluate("window.__h.bodyHasSecretPrefix()");
    const ambiguousNoticePresent = () => evaluate("window.__h.ambiguousNoticePresent()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");
    const storageDump = () => evaluate("window.__h.storageDump()");

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForRoute = (expected, timeout = 20_000) => waitFor(async () => (await pathname()) === expected, `the route ${expected}`, timeout);
    const waitForRowNames = (expected, timeout = 20_000) => waitFor(async () => {
      const names = await rowNames();
      return expected.every((name) => names.includes(name));
    }, `rows ${expected.join(" | ")}`, timeout);
    const waitForRowAbsent = (name, timeout = 20_000) => waitFor(async () => !(await rowNames()).includes(name), `the row ${name} to disappear`, timeout);
    const waitForResponse = (request, status, timeout = 15_000) => waitFor(
      () => networkResponses.some((response) => response.requestId === request.requestId && response.status === status),
      `HTTP ${status} for ${request.method} ${pathnameOf(request.url)}`,
      timeout,
    );
    const createPostsSince = (mark) => networkRequests.slice(mark)
      .filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/api-keys");
    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const isKeyProbe = (request) => request.headers["x-e2e-key-probe"] === "1";

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitForRoute(pathName);
    };

    // ------------------------------------------------------------------
    // Phase A — real deep link, empty state, 375 px.
    // ------------------------------------------------------------------
    await navigate("/account/api-keys");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody("API keys");
    await waitForBody("Chưa có API key.");
    let metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "the route lays out at a 375 px client width");
    assert.ok(metrics.scrollWidth <= 375, `the 375 px route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const initialBrowserRequests = browserApiRequests();
    assert.ok(initialBrowserRequests.length > 0, "the real route issued real API requests");
    initialBrowserRequests.forEach((request) => {
      assert.equal(request.headers.authorization === `Bearer ${tokenA}`, true, `owner A's browser request uses A's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });

    // ------------------------------------------------------------------
    // Phase B — create through the real editor: one POST, masked one-time
    // secret, explicit reveal/copy, digest and real authorization.
    // ------------------------------------------------------------------
    await evaluate('window.__h.clickText("Tạo API key")');
    await waitFor(() => evaluate("window.__h.createEditorVisible()"), "the create editor", 10_000);
    assert.equal(await evaluate(`window.__h.setKeyName(${JSON.stringify(primaryName)})`), primaryName, "the create editor accepts the key name");
    const primaryMark = networkRequests.length;
    await evaluate('window.__h.clickAria("Tạo API key")');
    await waitFor(() => secretBlockPresent(), "the masked one-time secret block", 20_000);
    const primaryPosts = createPostsSince(primaryMark);
    assert.equal(primaryPosts.length, 1, "owner A's create issued exactly one POST (no automatic retry)");
    const primaryPost = primaryPosts[0];
    assert.equal(primaryPost.headers.authorization === `Bearer ${tokenA}`, true, "the create POST uses owner A's stored Bearer");
    assert.equal(primaryPost.headers["idempotency-key"], undefined, "the non-idempotent create sends no Idempotency-Key");
    assert.deepEqual(JSON.parse(primaryPost.postData), { name: primaryName }, "the create body is only the validated name");
    await waitForResponse(primaryPost, 201);
    assert.equal(await bodyHasSecretPrefix(), false, "the masked secret is absent from the DOM before reveal");
    assert.equal(await maskPresent(), true, "the masked placeholder is rendered");
    assert.equal(await secretBlockPresent(), true, "the one-time secret block is present");

    const listAfterPrimary = await apiA("/api-keys");
    assert.equal(listAfterPrimary.status, 200, "the real metadata GET succeeds");
    assert.equal(listAfterPrimary.text.includes("mpk_"), false, "the metadata GET never returns a secret");
    assert.equal(listAfterPrimary.text.includes('"secret"'), false, "the metadata GET has no secret field");
    const primaryKey = listAfterPrimary.json.data.find((key) => key.name === primaryName);
    assert.ok(primaryKey, "the real metadata GET returns the created key");
    assert.match(primaryKey.id, UUID_RE, "the created key has a UUID");
    assert.equal(primaryKey.revoked_at, undefined, "the new key is active");
    assert.equal(primaryKey.owner_id, ownerA.id, "the metadata belongs to owner A");
    const primaryId = primaryKey.id;

    await evaluate('window.__h.clickText("Hiện API key")');
    await waitFor(() => bodyHasSecretPrefix(), "the explicitly revealed secret", 10_000);
    const capturedPrimary = await evaluate('window.__h.captureRevealedSecret("primary")');
    assert.equal(capturedPrimary.found, true, "the revealed block contains a real API-key-shaped secret");
    assert.ok(capturedPrimary.length > 40, "the revealed secret has a realistic length");
    assert.equal(capturedPrimary.maskedPlaceholderGone, true, "the masked placeholder is replaced on reveal");
    const primaryDigest = await evaluate('window.__h.secretDigest("primary")');
    assert.match(primaryDigest, /^[A-Za-z0-9_-]{43}$/, "the page computed the SHA-256 digest of the revealed secret");
    const primaryAuthAlive = await evaluate('window.__h.probeKeyAuth("primary")');
    assert.equal(primaryAuthAlive.sent, true, "the browser attempted a real API-key authorization probe");
    assert.equal(primaryAuthAlive.status, 200, "the created API key authenticates against the real API");
    await evaluate('window.__h.clickText("Sao chép API key")');
    await waitFor(async () => {
      const result = await evaluate('window.__h.copyMatches("primary")');
      return result && result.compared === true && result.matches === true;
    }, "the exact revealed secret to reach the clipboard", 15_000);
    await waitForBody("Đã sao chép API key.");

    const primaryRow = (await keyRows(ownerA.id)).find((row) => row[0] === primaryId);
    assert.ok(primaryRow, "SQL returns the persisted owner-A key");
    assert.equal(primaryRow[1], primaryName, "SQL stores the key name");
    assert.equal(primaryRow[2], "active", "SQL shows the new key active");
    assert.equal(primaryRow[3], "none", "SQL shows no expiry for the UI-created key");
    assert.equal(primaryRow[4] === primaryDigest, true, "SQL stores only the SHA-256 digest of the revealed secret");
    assert.equal(primaryRow[4].startsWith("mpk_"), false, "SQL never stores the plaintext secret");

    // ------------------------------------------------------------------
    // Phase C — second key proves leave/return erases the one-time secret,
    // then the real revoke confirmation removes it and kills authorization.
    // ------------------------------------------------------------------
    const leaveMark = networkRequests.length;
    await evaluate('window.__h.clickText("Tạo API key")');
    await waitFor(() => evaluate("window.__h.createEditorVisible()"), "the create editor for the leave key", 10_000);
    assert.equal(await evaluate(`window.__h.setKeyName(${JSON.stringify(leaveName)})`), leaveName);
    await evaluate('window.__h.clickAria("Tạo API key")');
    await waitForRowNames([leaveName]);
    const leavePosts = createPostsSince(leaveMark);
    assert.equal(leavePosts.length, 1, "the second create also issued exactly one POST");
    await waitForResponse(leavePosts[0], 201);
    assert.equal(await evaluate("window.__h.maskPresent()"), true, "the new one-time secret starts masked");
    await evaluate('window.__h.clickText("Hiện API key")');
    await waitFor(() => bodyHasSecretPrefix(), "the revealed leave-key secret", 10_000);
    const capturedLeave = await evaluate('window.__h.captureRevealedSecret("leave")');
    assert.equal(capturedLeave.found, true, "the leave key revealed a real secret");
    const leaveDigest = await evaluate('window.__h.secretDigest("leave")');
    const leaveKey = (await apiA("/api-keys")).json.data.find((key) => key.name === leaveName);
    assert.ok(leaveKey, "the real metadata GET returns the leave key");
    const leaveId = leaveKey.id;
    const leaveRowBefore = (await keyRows(ownerA.id)).find((row) => row[0] === leaveId);
    assert.equal(leaveRowBefore[4] === leaveDigest, true, "SQL stores the leave key only as a digest");

    await evaluate('window.__h.go("/account")');
    await waitForRoute("/account");
    await evaluate('window.__h.go("/account/api-keys")');
    await waitForRoute("/account/api-keys");
    await waitForRowNames([primaryName, leaveName]);
    assert.equal(await secretBlockPresent(), false, "leaving and returning erases the one-time secret block");
    assert.equal(await maskPresent(), false, "no masked placeholder survives navigation");
    assert.equal(await bodyHasSecretPrefix(), false, "no revealed secret survives navigation");

    await evaluate(`window.__h.revokeRow(${JSON.stringify(leaveName)})`);
    await waitFor(() => evaluate("window.__h.dialogOpen()"), "the revoke confirmation dialog", 10_000);
    const leaveRevokeMark = networkRequests.length;
    await evaluate('window.__h.clickDialogText("Thu hồi")');
    await waitForRowAbsent(leaveName);
    const leaveDelete = networkRequests.slice(leaveRevokeMark)
      .find((request) => request.method === "DELETE" && pathnameOf(request.url) === `/api/v1/api-keys/${leaveId}`);
    assert.ok(leaveDelete, "the explicit revoke sent DELETE /api/v1/api-keys/{id}");
    assert.equal(leaveDelete.headers.authorization === `Bearer ${tokenA}`, true, "the revoke uses owner A's stored Bearer");
    await waitForResponse(leaveDelete, 204);
    const leaveAuthDead = await evaluate('window.__h.probeKeyAuth("leave")');
    assert.equal(leaveAuthDead.sent, true);
    assert.equal(leaveAuthDead.status, 401, "a revoked key no longer authenticates");
    const leaveRowAfter = (await keyRows(ownerA.id)).find((row) => row[0] === leaveId);
    assert.equal(leaveRowAfter[2], "revoked", "SQL persists revoked_at for the revoked key");
    const leaveMetaAfter = (await apiA("/api-keys")).json.data.find((key) => key.id === leaveId);
    assert.equal(typeof leaveMetaAfter.revoked_at, "string", "the metadata API exposes revoked_at");

    // ------------------------------------------------------------------
    // Phase D — expiry: disposed API-created expiring key (no UI create) and
    // a disposable SQL backdate prove the label and authorization boundary.
    // ------------------------------------------------------------------
    const expiringCreate = await apiA("/api-keys", { method: "POST", body: { name: expiringName, expires_at: futureExpiryIso } });
    assert.equal(expiringCreate.status, 201, "the real API creates a disposable expiring key");
    const expiringId = expiringCreate.json.data.id;
    const expiringSecret = expiringCreate.json.data.secret;
    assert.match(expiringId, UUID_RE);
    await evaluate('window.__h.clickText("Làm mới")');
    await waitForRowNames([primaryName, expiringName]);
    await waitForBody(futureExpiryLabel);
    assert.equal(await hasText(expiringName), true, "the expiring key row is visible");
    const expiringAuthAlive = await keyAuth(expiringSecret);
    assert.equal(expiringAuthAlive.status, 200, "the not-yet-expired key authenticates");

    // Disposable setup action only: backdate the expiring key so the real
    // authorization boundary (expired => 401) can be proven without sleeping.
    await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-v", "ON_ERROR_STOP=1", "-c",
      `UPDATE user_api_keys SET expires_at = ${sqlLiteral(pastExpiryIso)}, updated_at = now() WHERE id = ${sqlLiteral(expiringId)} AND owner_id = ${sqlLiteral(ownerA.id)};`]);
    await evaluate('window.__h.clickText("Làm mới")');
    await waitForBody("Đã hết hạn");
    assert.equal(await hasText(expiringName), true, "the expired key row remains visible");
    const expiringAuthDead = await keyAuth(expiringSecret);
    assert.equal(expiringAuthDead.status, 401, "an expired key no longer authenticates");

    // ------------------------------------------------------------------
    // Phase E — owner A revokes the primary key through the real UI.
    // ------------------------------------------------------------------
    await evaluate(`window.__h.revokeRow(${JSON.stringify(primaryName)})`);
    await waitFor(() => evaluate("window.__h.dialogOpen()"), "the primary revoke confirmation", 10_000);
    const primaryRevokeMark = networkRequests.length;
    await evaluate('window.__h.clickDialogText("Thu hồi")');
    await waitForRowAbsent(primaryName);
    const primaryDelete = networkRequests.slice(primaryRevokeMark)
      .find((request) => request.method === "DELETE" && pathnameOf(request.url) === `/api/v1/api-keys/${primaryId}`);
    assert.ok(primaryDelete, "the primary explicit revoke sent the real DELETE");
    await waitForResponse(primaryDelete, 204);
    const primaryAuthDead = await evaluate('window.__h.probeKeyAuth("primary")');
    assert.equal(primaryAuthDead.sent, true);
    assert.equal(primaryAuthDead.status, 401, "the revoked primary key no longer authenticates");
    assert.equal((await keyRows(ownerA.id)).find((row) => row[0] === primaryId)[2], "revoked", "SQL persists the primary revocation");

    // ------------------------------------------------------------------
    // Phase F — owner B: real API and browser isolation.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    const bMark = networkRequests.length;
    await navigate("/account/api-keys");
    await waitForBody("Chưa có API key.");
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    const ownerBText = await evaluate("window.__h.text()");
    for (const leaked of [primaryName, leaveName, expiringName, "Secret chỉ hiển thị một lần", "mpk_"]) {
      assert.equal(ownerBText.includes(leaked), false, `owner B must not paint owner A's value "${leaked}"`);
    }
    assert.equal(await bodyHasSecretPrefix(), false, "owner B's DOM contains no key material");
    metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "owner B's route lays out at 375 px");
    assert.ok(metrics.scrollWidth <= 375, `owner B's route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const ownerBRequests = networkRequests.slice(bMark).filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(ownerBRequests.length > 0, "owner B's route issued real API reads");
    ownerBRequests.forEach((request) => {
      assert.equal(request.headers.authorization === `Bearer ${tokenB}`, true, `every owner-B browser request uses B's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal((await storedSessionRaw()).includes(tokenA), false, "the owner-B session does not keep owner A's token");

    const bList = await apiB("/api-keys");
    assert.equal(bList.status, 200, "owner B's real API-key list succeeds");
    assert.deepEqual(bList.json.data, [], "owner B cannot see owner A's keys");
    const bDeleteExpiring = await apiB(`/api-keys/${expiringId}`, { method: "DELETE" });
    assert.equal(bDeleteExpiring.status, 404, "owner B cannot revoke owner A's expiring key");
    assert.equal(bDeleteExpiring.json?.code, "api_key_not_found", "the cross-owner revoke is a real 404");
    const bDeletePrimary = await apiB(`/api-keys/${primaryId}`, { method: "DELETE" });
    assert.equal(bDeletePrimary.status, 404, "owner B cannot revoke owner A's primary key id");
    assert.equal((await keyRows(ownerA.id)).find((row) => row[0] === expiringId)[3], "expired", "owner B's 404 did not change owner A's key");
    assert.equal(await keyCount(ownerB.id), 0, "SQL shows owner B has no API keys");

    // ------------------------------------------------------------------
    // Phase G — back to owner A, deep-link refresh, desktop, storage audit.
    // ------------------------------------------------------------------
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionA))})`);
    const aBackMark = networkRequests.length;
    await navigate("/account/api-keys");
    await waitForBody(expiringName);
    assert.equal(await pathname(), "/account/api-keys", "the deep link survives a full refresh");
    assert.equal(await sessionOwner(), ownerA.id, "the refreshed browser is owner A again");
    assert.equal(await hasText("Đã hết hạn"), true, "the expired key still paints its label");
    assert.equal(await hasText(primaryName), false, "the revoked primary key is filtered from the active list");
    assert.equal(await hasText(leaveName), false, "the revoked leave key is filtered from the active list");
    assert.equal(await secretBlockPresent(), false, "a refreshed route never revives a one-time secret");
    assert.equal(await maskPresent(), false, "no masked placeholder exists after refresh");
    assert.equal(await bodyHasSecretPrefix(), false, "no key material exists after refresh");
    const aBackRequests = networkRequests.slice(aBackMark).filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(aBackRequests.length > 0, "the refreshed owner-A route issued real API reads");
    aBackRequests.forEach((request) => {
      if (!isKeyProbe(request)) {
        assert.equal(request.headers.authorization === `Bearer ${tokenA}`, true, `every refreshed owner-A request uses A's Bearer (${request.method} ${pathnameOf(request.url)})`);
      }
    });

    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    metrics = await layout();
    assert.equal(metrics.clientWidth, 1440, "the desktop viewport lays out at 1440 px");
    assert.ok(metrics.scrollWidth <= 1440, `the desktop route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(200);

    const dump = await storageDump();
    assert.equal(dump.includes("mpk_"), false, "browser storage keeps no API-key material");
    assert.equal(dump.includes(ownerPasswordA), false, "browser storage keeps no synthetic password");
    assert.equal(dump.includes(tokenB), false, "the owner-A session storage keeps no owner-B token");

    // ------------------------------------------------------------------
    // Phase H — committed create whose browser response is dropped at the CDP
    // Response stage. The backend commits; the panel must not retry or claim a
    // secret and must explain revoke/recreate.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*api/v1/api-keys*", requestStage: "Response" }] });
    dropCreateResponse = true;
    const ambiguousMark = networkRequests.length;
    await evaluate('window.__h.clickText("Tạo API key")');
    await waitFor(() => evaluate("window.__h.createEditorVisible()"), "the create editor for the dropped response", 10_000);
    assert.equal(await evaluate(`window.__h.setKeyName(${JSON.stringify(ambiguousName)})`), ambiguousName);
    await evaluate('window.__h.clickAria("Tạo API key")');
    await waitFor(() => ambiguousNoticePresent(), "the ambiguous-create notice after the dropped response", 30_000);
    await waitForRowNames([ambiguousName]);
    assert.deepEqual(fetchInterceptErrors.filter((entry) => entry.startsWith("failRequest")), [], "the committed response was dropped through the page session");
    dropCreateResponse = false;
    await call("Fetch.disable");
    assert.equal(droppedCreateResponses, 1, "exactly one committed create response was dropped before reaching the browser");
    assert.equal(droppedCreateStatus, 201, "the dropped response was the backend's real 201 (the create had already committed)");
    const ambiguousPosts = createPostsSince(ambiguousMark);
    assert.equal(ambiguousPosts.length, 1, "the panel did not automatically retry the non-idempotent create");
    assert.equal(await secretBlockPresent(), false, "the panel never claims a secret after a lost response");
    assert.equal(await maskPresent(), false);
    assert.equal(await bodyHasSecretPrefix(), false);
    assert.equal((await evaluate("window.__h.text()")).includes("thu hồi key đó"), true, "the ambiguous notice explains revoke/recreate");
    const ambiguousRow = (await keyRows(ownerA.id)).find((row) => row[1] === ambiguousName);
    assert.ok(ambiguousRow, "SQL confirms the backend committed the dropped-response create");
    assert.equal(ambiguousRow[2], "active", "the committed ambiguous key is active and revocable");

    // ------------------------------------------------------------------
    // Final browser traffic, storage, console and SQL audit.
    // ------------------------------------------------------------------
    const allBrowserRequests = browserApiRequests();
    assert.ok(allBrowserRequests.length > 0, "the browser used the real API through the Vite proxy for the whole run");
    for (const request of allBrowserRequests) {
      if (isKeyProbe(request)) {
        assert.ok(String(request.headers.authorization || "").startsWith("Bearer mpk_"), `the API-key authorization probe uses the created key (${request.method} ${pathnameOf(request.url)})`);
      } else {
        assert.ok(
          request.headers.authorization === `Bearer ${tokenA}` || request.headers.authorization === `Bearer ${tokenB}`,
          `every browser API request uses a stored owner Bearer (${request.method} ${pathnameOf(request.url)})`,
        );
      }
      assert.equal(request.url.includes(tokenA), false, "owner A's access token never appears in a browser URL");
      assert.equal(request.url.includes(tokenB), false, "owner B's access token never appears in a browser URL");
      assert.equal(request.url.includes(ownerPasswordA), false, "the synthetic password never appears in a browser URL");
      assert.equal(request.url.includes("mpk_"), false, "no API key appears in a browser URL");
    }
    const allCreatePosts = allBrowserRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/api-keys");
    assert.equal(allCreatePosts.length, 3, "the browser issued exactly the three explicit create POSTs and no automatic retries");

    const consoleEntries = await evaluate("window.__h.consoleEntries()");
    const fatalConsole = consoleEntries.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    assert.equal(fatalConsole.length, 0, "the real browser raised no fatal console error");
    assert.equal(browserExceptions.length, 0, "the real browser raised no uncaught exception");

    const finalRows = await keyRows(ownerA.id);
    const byName = Object.fromEntries(finalRows.map((row) => [row[1], row]));
    assert.equal(byName[primaryName][2], "revoked", "final SQL keeps the primary key revoked");
    assert.equal(byName[leaveName][2], "revoked", "final SQL keeps the leave key revoked");
    assert.equal(byName[expiringName][2], "active", "final SQL keeps the expiring key active but expired");
    assert.equal(byName[expiringName][3], "expired", "final SQL confirms the expiring key is expired");
    assert.equal(byName[ambiguousName][2], "active", "final SQL keeps the dropped-response key active");
    assert.equal(byName[ambiguousName][3], "none", "final SQL confirms the dropped-response key has no expiry");
    assert.equal(await keyCount(ownerB.id), 0, "final SQL confirms owner B never received an API key");
    const finalMeta = await apiA("/api-keys");
    assert.equal(finalMeta.text.includes("mpk_"), false, "the final metadata API response still never returns a secret");

    console.log("PASS: real-API API-key acceptance — real UI create with exactly one POST, masked one-time secret absent from the DOM, explicit reveal/copy, SQL digest readback, metadata GET without secret, leave/return secret erasure, explicit revoke with persisted revoked_at and real 401, API-created expiry label plus backdated 401, owner-B no-read/no-revoke and Bearer isolation, deep-link refresh, 375 px/desktop no overflow, no secret in browser storage, and a committed create whose browser response was dropped (no retry, no secret claim, revoke/recreate guidance). No CLI expiry creation claimed; deployed-host UAT remains open.");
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

// __APPEND_END__




