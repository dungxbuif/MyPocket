// Disposable REAL-API end-to-end acceptance for the web in-app notification
// inbox route (/account/notifications).
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, builds and runs the
//    real Go migration binary and the real Go API.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Seeds the inbox rows directly in the disposable database. The API exposes
//    no notification producer: the only producer is the worker budget-threshold
//    pass (backend/cmd/worker/notifications.go), which cannot choose a title,
//    read state or created_at and therefore cannot cross a controlled
//    Asia/Ho_Chi_Minh date boundary. The direct INSERT is clearly labeled and
//    restricted to the disposable database. All SQL assertions are read-only.
// 4. Proves the real GET list and POST mark-read contract directly against the
//    real API, including already-read success and owner-B 404 on owner-A's id.
// 5. Serves the real root app through Vite (real proxy to the Go API) and drives
//    the real /account/notifications deep link in headless Chromium at 375 px
//    with the stored synthetic owner session.
// 6. Proves browser unread/read counts, stable server order, account-timezone
//    dates across the local midnight boundary, optimistic mark-read before the
//    held real response, persistence after reload, and a real 404 rollback. The
//    rollback is produced by deleting the disposable row while the browser POST
//    is paused at the request stage; it is not a stubbed fetch failure.
// 7. Proves owner B sees only its own row, B's direct POST on A's id is 404,
//    every browser API call uses the current stored Bearer, the route survives a
//    deep-link reload, 375 px has no horizontal overflow, and the web inbox
//    never registers or revokes a push/device token.
// 8. Inspects the goal-notification preference on an owner goal wallet. No
//    notification is produced by that preference in this slice, and this test
//    does not claim delivery behavior.
//
// Product defects are reported as RED assertions; assertions are never weakened.
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is limited
// to the disposable database.
//
// Run from the app directory:
//   node --test scripts/notifications-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>notifications real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:notifications-real-api'></script></body></html>`;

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

const sectionRows = (prefix) => {
  const section = Array.prototype.slice.call(document.querySelectorAll("section[aria-label]"))
    .find((item) => String(item.getAttribute("aria-label") || "").startsWith(prefix));
  if (!section) return [];
  return Array.prototype.slice.call(section.querySelectorAll(":scope > section > div"))
    .map((row) => ({ text: (row.innerText || "").trim(), root: row }));
};
const allRows = () => sectionRows("Chưa đọc").concat(sectionRows("Đã đọc"));
const findRow = (title) => allRows().find((row) => row.text.includes(title)) || null;

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

window.__h = {
  text() { return document.body.innerText; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  inbox() {
    return {
      labels: Array.prototype.slice.call(document.querySelectorAll("section[aria-label]"))
        .map((section) => String(section.getAttribute("aria-label") || ""))
        .filter((label) => label.startsWith("Chưa đọc") || label.startsWith("Đã đọc")),
      unread: sectionRows("Chưa đọc").map((row) => row.text),
      read: sectionRows("Đã đọc").map((row) => row.text),
    };
  },
  markReadButtonCount() {
    return document.querySelectorAll('button[aria-label="Đánh dấu đã đọc"]').length;
  },
  rowReadState(title) {
    const row = findRow(title);
    if (!row) return { found: false, hasMarkRead: false };
    return { found: true, hasMarkRead: !!row.root.querySelector('button[aria-label="Đánh dấu đã đọc"]') };
  },
  clickMarkReadFor(title) {
    const row = findRow(title);
    if (!row) return false;
    const button = row.root.querySelector('button[aria-label="Đánh dấu đã đọc"]');
    if (!button || button.disabled) return false;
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
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "notifications-real-api-harness",
    resolveId(id) {
      if (id === "virtual:notifications-real-api") return "\0virtual:notifications-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:notifications-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/notifications") {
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

test("real-API notifications browser acceptance: real list/read, timezone boundary, optimistic rollback, owner scope, deep link, 375 px", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API notifications E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_notifications_${suffix.replace(/[^a-z0-9]/gi, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `notifications-a-${suffix}@example.test`;
  const ownerEmailB = `notifications-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const goalWalletName = `Mục tiêu thông báo ${suffix}`;

  const titleNew = `Thông báo E2E mới nhất ${suffix}`;
  const titleOld = `Thông báo E2E trước nửa đêm ${suffix}`;
  const titleRead = `Thông báo E2E đã đọc ${suffix}`;
  const titleRollback = `Thông báo E2E hoàn tác ${suffix}`;
  const titleApi = `Thông báo E2E API ${suffix}`;
  const titleB = `Thông báo E2E của B ${suffix}`;
  const bodyNew = `Nội dung mới nhất ${suffix}`;
  const bodyOld = `Nội dung trước nửa đêm ${suffix}`;
  const bodyRead = `Nội dung đã đọc ${suffix}`;
  const bodyRollback = `Nội dung hoàn tác ${suffix}`;
  const bodyApi = `Nội dung API ${suffix}`;
  const bodyB = `Nội dung riêng của B ${suffix}`;

  // NEW is 00:30 on 06/12 in Asia/Ho_Chi_Minh; OLD is 23:30 on 05/12.
  // The pair crosses the account-timezone date boundary.
  const createdAtNew = "2026-12-05T17:30:00Z";
  const createdAtOld = "2026-12-05T16:30:00Z";
  const createdAtRead = "2026-12-04T16:30:00Z";
  const createdAtRollback = "2026-12-03T03:00:00Z";
  const createdAtApi = "2026-12-02T03:00:00Z";
  const readAt = "2026-12-04T17:00:00Z";
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const idNew = randomUUID();
  const idOld = randomUUID();
  const idRead = randomUUID();
  const idRollback = randomUUID();
  const idApi = randomUUID();
  const idB = randomUUID();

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-notifications-real-api-"));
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
    const apiLogs = { main: "" };
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...apiEnv,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Notifications Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProcess.stderr.on("data", (chunk) => { apiLogs.main = (apiLogs.main + chunk.toString()).slice(-4000); });
    await waitFor(async () => {
      if (apiProcess.exitCode !== null) throw new Error(`the API exited early with code ${apiProcess.exitCode}: ${apiLogs.main.trim().split("\n").slice(-6).join(" | ")}`);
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
    const ownerBSubject = `notifications-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Notifications Owner B")}`;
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

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    // Inspect the owner-goal notification preference through the supported
    // wallet API. This proves the preference is stored and that the inbox read
    // returns no new row from it; it does not claim goal-notification delivery.
    const goalResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: goalWalletName, type: "goal", opening_balance: 0, is_in_total: true, target_amount: 1_000_000, goal_notifications_enabled: true },
    });
    assert.equal(goalResponse.status, 201, `goal wallet creation failed with HTTP ${goalResponse.status}`);
    const goalWallet = goalResponse.json.data;
    assert.equal(goalWallet.goal_notifications_enabled, true, "the owner goal notification preference is stored");
    const emptyInbox = await apiA("/notifications");
    assert.equal(emptyInbox.status, 200);
    assert.deepEqual(emptyInbox.json.data, [], "the disposable inbox starts empty; the goal preference produced no row");

    // ------------------------------------------------------------------
    // Seed direct SQL only in the disposable database. The API has no
    // notification producer route; the worker budget pass cannot control
    // titles, read state or created_at. All later SQL is read-only.
    // ------------------------------------------------------------------
    const seedSQL = `
      INSERT INTO notifications (id, owner_id, kind, title, body, dedupe_key, read_at, created_at)
      VALUES
        (${sqlLiteral(idNew)}, ${sqlLiteral(ownerA.id)}, 'budget.threshold.v1', ${sqlLiteral(titleNew)}, ${sqlLiteral(bodyNew)}, ${sqlLiteral(`e2e-${suffix}-new`)}, NULL, '${createdAtNew}'),
        (${sqlLiteral(idOld)}, ${sqlLiteral(ownerA.id)}, 'budget.threshold.v1', ${sqlLiteral(titleOld)}, ${sqlLiteral(bodyOld)}, ${sqlLiteral(`e2e-${suffix}-old`)}, NULL, '${createdAtOld}'),
        (${sqlLiteral(idRead)}, ${sqlLiteral(ownerA.id)}, 'budget.threshold.v1', ${sqlLiteral(titleRead)}, ${sqlLiteral(bodyRead)}, ${sqlLiteral(`e2e-${suffix}-read`)}, '${readAt}', '${createdAtRead}'),
        (${sqlLiteral(idRollback)}, ${sqlLiteral(ownerA.id)}, 'budget.threshold.v1', ${sqlLiteral(titleRollback)}, ${sqlLiteral(bodyRollback)}, ${sqlLiteral(`e2e-${suffix}-rollback`)}, NULL, '${createdAtRollback}'),
        (${sqlLiteral(idApi)}, ${sqlLiteral(ownerA.id)}, 'budget.threshold.v1', ${sqlLiteral(titleApi)}, ${sqlLiteral(bodyApi)}, ${sqlLiteral(`e2e-${suffix}-api`)}, NULL, '${createdAtApi}'),
        (${sqlLiteral(idB)}, ${sqlLiteral(ownerB.id)}, 'budget.threshold.v1', ${sqlLiteral(titleB)}, ${sqlLiteral(bodyB)}, ${sqlLiteral(`e2e-${suffix}-b`)}, NULL, '2026-12-05T10:00:00Z');
    `;
    await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-v", "ON_ERROR_STOP=1", "-c", seedSQL]);

    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const notificationRows = (ownerID) => sqlRows(`SELECT id, CASE WHEN read_at IS NULL THEN 'unread' ELSE 'read' END, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM notifications WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at DESC, id DESC`);
    const goalPreferenceRows = () => sqlRows(`SELECT goal_notifications_enabled::text FROM wallets WHERE id = ${sqlLiteral(goalWallet.id)}`);

    assert.deepEqual((await goalPreferenceRows()).map((row) => row[0]), ["true"], "SQL confirms the goal notification preference is enabled on the goal wallet");
    const seededRows = await notificationRows(ownerA.id);
    assert.deepEqual(seededRows.map((row) => row[0]), [idNew, idOld, idRead, idRollback, idApi], "SQL confirms the seeded server order (created_at DESC, id DESC)");
    assert.deepEqual(seededRows.map((row) => row[1]), ["unread", "unread", "read", "unread", "unread"], "SQL confirms two unread boundary rows plus one read row and the dedicated rollback/API rows");

    // ------------------------------------------------------------------
    // Real API list + mark-read contract.
    // ------------------------------------------------------------------
    const listBefore = await apiA("/notifications");
    assert.equal(listBefore.status, 200);
    assert.deepEqual(listBefore.json.data.map((row) => row.id), [idNew, idOld, idRead, idRollback, idApi], "the real API returns stable descending server order");
    assert.deepEqual(listBefore.json.data.map((row) => row.title), [titleNew, titleOld, titleRead, titleRollback, titleApi], "the real API returns the distinct seeded titles");
    assert.equal(listBefore.json.data[0].read_at, undefined, "an unread row omits read_at");
    assert.equal(typeof listBefore.json.data[2].read_at, "string", "the seeded read row carries read_at");

    const markApiRead = await apiA(`/notifications/${idApi}/read`, { method: "POST" });
    assert.equal(markApiRead.status, 204, "the real POST mark-read answers 204");
    const markApiReadAgain = await apiA(`/notifications/${idApi}/read`, { method: "POST" });
    assert.equal(markApiReadAgain.status, 204, "re-marking an already-read row is real success");

    const listAfterApiRead = await apiA("/notifications");
    assert.deepEqual(listAfterApiRead.json.data.map((row) => row.id), [idNew, idOld, idRead, idRollback, idApi], "mark-read does not change server order");
    assert.equal(typeof listAfterApiRead.json.data.find((row) => row.id === idApi).read_at, "string", "the real API persisted the API mark-read");
    const apiReadRows = await notificationRows(ownerA.id);
    assert.deepEqual(apiReadRows.map((row) => row[0]), [idNew, idOld, idRead, idRollback, idApi], "SQL keeps descending order after mark-read");
    assert.deepEqual(apiReadRows.map((row) => row[1]), ["unread", "unread", "read", "unread", "read"], "SQL confirms the API mark-read persisted");

    const bListBefore = await apiB("/notifications");
    assert.equal(bListBefore.status, 200);
    assert.deepEqual(bListBefore.json.data.map((row) => row.id), [idB], "owner B's real API list contains only B's row");
    const bReadA = await apiB(`/notifications/${idNew}/read`, { method: "POST" });
    assert.equal(bReadA.status, 404, "owner B cannot mark owner A's notification read");
    assert.equal(bReadA.json?.code, "NOTIFICATION_NOT_FOUND", "owner B's cross-owner mark-read is a real 404");
    const aAfterBRead = await notificationRows(ownerA.id);
    assert.equal(aAfterBRead.find((row) => row[0] === idNew)[1], "unread", "owner B's 404 did not mark owner A's row");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-notifications-real-api-chrome-"));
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
    const readPauses = [];
    const browserExceptions = [];
    const browserLogs = [];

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
        const pathName = pathnameOf(paused.request.url);
        if (/^\/api\/v1\/notifications\/[^/]+\/read$/.test(pathName)) {
          readPauses.push({ ...paused, sessionId: message.sessionId });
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
    const inboxState = () => evaluate("window.__h.inbox()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const layout = () => evaluate("window.__h.layout()");
    const markReadButtonCount = () => evaluate("window.__h.markReadButtonCount()");
    const rowReadState = (title) => evaluate(`window.__h.rowReadState(${JSON.stringify(title)})`);
    const clickMarkReadFor = (title) => evaluate(`window.__h.clickMarkReadFor(${JSON.stringify(title)})`);
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForInbox = (expectedLabels, timeout = 20_000) => waitFor(async () => {
      const labels = (await inboxState()).labels;
      return labels.length === expectedLabels.length && labels.every((label, index) => label === expectedLabels[index]);
    }, `inbox sections ${expectedLabels.join(" | ")}`, timeout);
    const waitForResponse = (request, status, timeout = 15_000) => waitFor(
      () => networkResponses.some((response) => response.requestId === request.requestId && response.status === status),
      `HTTP ${status} for ${request.method} ${pathnameOf(request.url)}`,
      timeout,
    );
    const waitForReadPause = (notificationID, timeout = 15_000) => waitFor(
      () => readPauses.some((pause) => pathnameOf(pause.request.url) === `/api/v1/notifications/${notificationID}/read`),
      `the READ POST for ${notificationID} to pause`,
      timeout,
    );
    const pausedReadFor = (notificationID) => readPauses.find((pause) => pathnameOf(pause.request.url) === `/api/v1/notifications/${notificationID}/read`) || null;
    const continueReadPause = (pause) => send("Fetch.continueRequest", { requestId: pause.requestId }, pause.sessionId);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await evaluate("window.__h.pathname()")) === pathName, `the route ${pathName}`, 20_000);
    };

    const titleOfRow = (row) => [titleNew, titleOld, titleRead, titleRollback, titleApi, titleB].find((title) => row.includes(title)) || "";
    const dateLabel = (instant) => new Intl.DateTimeFormat("en-GB", { timeZone: accountTimezone, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(instant));
    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const notificationRequests = () => networkRequests.filter((request) => pathnameOf(request.url).startsWith("/api/v1/notifications"));
    const assertNoPushOrDevice = (requests, label) => {
      for (const request of requests) {
        const pathName = pathnameOf(request.url);
        assert.equal(pathName.startsWith("/api/v1/notifications/devices"), false, `${label}: the web inbox must not register or revoke a push/device token (${pathName})`);
        assert.equal(pathName.includes("/notification-imports/device-authority"), false, `${label}: the web inbox must not issue a device authority (${pathName})`);
        assert.equal(/apns/i.test(request.url), false, `${label}: the web inbox must not call APNs (${request.url})`);
        assert.equal(pathName === "/api/v1/notifications" && request.method === "POST", false, `${label}: the web inbox must not POST a notification producer (${pathName})`);
      }
    };

    // ------------------------------------------------------------------
    // Phase 1 — deep link, real owner-A state, order, timezone dates.
    // ------------------------------------------------------------------
    await navigate("/account/notifications");
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
    await waitForBody(titleNew);
    await waitForBody(titleOld);
    await waitForInbox(["Chưa đọc · 3", "Đã đọc · 2"]);
    let inbox = await inboxState();
    assert.deepEqual(inbox.unread.map(titleOfRow), [titleNew, titleOld, titleRollback], "the unread section keeps stable server order");
    assert.deepEqual(inbox.read.map(titleOfRow), [titleRead, titleApi], "the read section keeps stable server order");
    assert.ok(inbox.unread[0].includes(dateLabel(createdAtNew)), `the newest row paints the account-timezone date ${dateLabel(createdAtNew)}`);
    assert.ok(inbox.unread[1].includes(dateLabel(createdAtOld)), `the adjacent row paints the account-timezone date ${dateLabel(createdAtOld)}`);
    assert.notEqual(dateLabel(createdAtNew), dateLabel(createdAtOld), "the two unread rows cross the Asia/Ho_Chi_Minh date boundary");
    assert.ok(inbox.read[0].includes(dateLabel(createdAtRead)), "the read section paints its account-timezone date");
    assert.equal(await markReadButtonCount(), 3, "each unread row offers one mark-read action");
    assert.deepEqual(await rowReadState(titleOld), { found: true, hasMarkRead: true }, "the boundary row is unread before the browser acts");
    let metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "the route lays out at a 375 px client width");
    assert.ok(metrics.scrollWidth <= 375, `the 375 px route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const initialBrowserRequests = browserApiRequests();
    assert.ok(initialBrowserRequests.length > 0, "the real route issued real API requests");
    initialBrowserRequests.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenA}`, `every owner-A browser request uses A's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.ok(notificationRequests().some((request) => request.method === "GET" && pathnameOf(request.url) === "/api/v1/notifications"), "the browser read the real notifications API");
    assertNoPushOrDevice(browserApiRequests(), "owner A initial load");

    // ------------------------------------------------------------------
    // Phase 2 — optimistic mark-read while the real response is held.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/notifications/*/read", requestStage: "Response" }] });
    readPauses.length = 0;
    const beforeOptimistic = networkRequests.length;
    assert.ok(await clickMarkReadFor(titleNew), "owner A can click the newest unread row's mark-read action");
    await waitForReadPause(idNew);
    const optimisticPause = pausedReadFor(idNew);
    assert.ok(optimisticPause, "the real mark-read POST is paused at the response stage");
    const optimisticHeaders = lowerHeaders(optimisticPause.request.headers);
    assert.equal(optimisticHeaders.authorization, `Bearer ${tokenA}`, "the browser mark-read POST uses owner A's stored Bearer");
    await waitFor(
      () => networkRequests.slice(beforeOptimistic).some(
        (request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notifications/${idNew}/read`,
      ),
      "the optimistic POST to appear in the network log",
    );
    const optimisticPost = networkRequests.slice(beforeOptimistic).find(
      (request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notifications/${idNew}/read`,
    );
    assert.ok(optimisticPost, "the browser sent the real mark-read POST");
    await waitForInbox(["Chưa đọc · 2", "Đã đọc · 3"]);
    let afterOptimistic = await inboxState();
    assert.equal(titleOfRow(afterOptimistic.read[0]), titleNew, "the row moved to the read section before the held response resolved");
    assert.deepEqual(await rowReadState(titleNew), { found: true, hasMarkRead: false }, "the optimistic row no longer offers mark-read");
    await continueReadPause(optimisticPause);
    await call("Fetch.disable");
    await waitForResponse(optimisticPost, 204);
    await waitForInbox(["Chưa đọc · 2", "Đã đọc · 3"]);
    const listAfterBrowserRead = await apiA("/notifications");
    assert.equal(typeof listAfterBrowserRead.json.data.find((row) => row.id === idNew).read_at, "string", "the real API persisted the browser mark-read");
    const rowsAfterBrowserRead = await notificationRows(ownerA.id);
    assert.equal(rowsAfterBrowserRead.find((row) => row[0] === idNew)[1], "read", "SQL confirms the browser mark-read persisted");

    // Persistence after a deep-link reload: the server read state is painted.
    await navigate("/account/notifications");
    await waitForInbox(["Chưa đọc · 2", "Đã đọc · 3"]);
    inbox = await inboxState();
    assert.equal(titleOfRow(inbox.read[0]), titleNew, "the reloaded inbox keeps the browser-marked row read");
    assert.equal((await rowReadState(titleNew)).hasMarkRead, false, "the reloaded read row offers no mark-read action");
    assert.equal(await hasText("Không thể cập nhật thông báo."), false, "a successful mark-read leaves no rollback error");
    metrics = await layout();
    assert.ok(metrics.scrollWidth <= 375, `the reloaded route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);

    // ------------------------------------------------------------------
    // Phase 3 — real failed mark-read rollback. The POST is paused before the
    // API sees it; the disposable row is removed, so the real API answers 404.
    // This is a real response failure, not a stubbed fetch rejection.
    // ------------------------------------------------------------------
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/notifications/*/read", requestStage: "Request" }] });
    readPauses.length = 0;
    const beforeRollback = networkRequests.length;
    assert.ok(await clickMarkReadFor(titleRollback), "owner A can click the dedicated rollback row");
    await waitForReadPause(idRollback);
    const rollbackPause = pausedReadFor(idRollback);
    assert.ok(rollbackPause, "the rollback mark-read POST is paused before it reaches the API");
    await waitFor(
      () => networkRequests.slice(beforeRollback).some((request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notifications/${idRollback}/read`),
      "the rollback POST to appear in the network log",
    );
    const rollbackPost = networkRequests.slice(beforeRollback).find(
      (request) => request.method === "POST" && pathnameOf(request.url) === `/api/v1/notifications/${idRollback}/read`,
    );
    assert.equal(rollbackPost.headers.authorization, `Bearer ${tokenA}`, "the rollback POST uses owner A's stored Bearer");
    await waitForInbox(["Chưa đọc · 1", "Đã đọc · 4"]);
    assert.deepEqual(await rowReadState(titleRollback), { found: true, hasMarkRead: false }, "the rollback row is optimistically read while the request is held");

    // Direct SQL delete is a setup action in the disposable database only. The
    // subsequent HTTP 404 is produced by the real API.
    await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-v", "ON_ERROR_STOP=1", "-c", `DELETE FROM notifications WHERE id = ${sqlLiteral(idRollback)} AND owner_id = ${sqlLiteral(ownerA.id)};`]);
    const rowsAfterRollbackDelete = await notificationRows(ownerA.id);
    assert.equal(rowsAfterRollbackDelete.some((row) => row[0] === idRollback), false, "SQL confirms the rollback row is gone before the real API request continues");

    await continueReadPause(rollbackPause);
    await call("Fetch.disable");
    await waitForBody("Không thể cập nhật thông báo.", 20_000);
    await waitForInbox(["Chưa đọc · 2", "Đã đọc · 3"]);
    assert.deepEqual(await rowReadState(titleRollback), { found: true, hasMarkRead: true }, "the real 404 restored the row to unread");
    await waitForResponse(rollbackPost, 404, 20_000);
    const rollbackResponse = networkResponses.find((response) => response.requestId === rollbackPost.requestId && response.status === 404);
    assert.ok(rollbackResponse, "the browser observed the real HTTP 404");

    await navigate("/account/notifications");
    await waitForInbox(["Chưa đọc · 1", "Đã đọc · 3"]);
    inbox = await inboxState();
    assert.equal((await hasText(titleRollback)), false, "the deleted rollback row is gone after reload");
    assert.equal(await hasText("Không thể cập nhật thông báo."), false, "the reloaded inbox has no stale rollback error");
    assert.equal(await markReadButtonCount(), 1, "only the remaining unread row offers mark-read");
    const listAfterRollbackReload = await apiA("/notifications");
    assert.equal(listAfterRollbackReload.json.data.some((row) => row.id === idRollback), false, "the real API list no longer contains the deleted row");
    assert.equal(typeof listAfterRollbackReload.json.data.find((row) => row.id === idNew).read_at, "string", "the earlier browser mark-read still persists after the rollback reload");
    metrics = await layout();
    assert.ok(metrics.scrollWidth <= 375, `the rollback reload must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);

    // ------------------------------------------------------------------
    // Phase 4 — read-only section: mark the last unread row read via the real
    // API, reload, and prove the unread section is omitted.
    // ------------------------------------------------------------------
    const markOldRead = await apiA(`/notifications/${idOld}/read`, { method: "POST" });
    assert.equal(markOldRead.status, 204, "the real API marks the last unread boundary row read");
    await navigate("/account/notifications");
    await waitForInbox(["Đã đọc · 4"]);
    inbox = await inboxState();
    assert.deepEqual(inbox.labels, ["Đã đọc · 4"], "the read-only inbox omits the empty unread section");
    assert.deepEqual(inbox.read.map(titleOfRow), [titleNew, titleOld, titleRead, titleApi], "the read-only section keeps server order");
    assert.equal(await markReadButtonCount(), 0, "a read-only inbox offers no mark-read action");
    const rowsReadOnly = await notificationRows(ownerA.id);
    assert.deepEqual(rowsReadOnly.map((row) => row[0]), [idNew, idOld, idRead, idApi], "SQL confirms four read rows in server order");
    assert.deepEqual(rowsReadOnly.map((row) => row[1]), ["read", "read", "read", "read"], "SQL confirms every remaining owner-A row is read");

    // ------------------------------------------------------------------
    // Phase 5 — owner B: real browser session and real API scoping.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    const beforeOwnerB = networkRequests.length;
    await navigate("/account/notifications");
    await waitForBody(titleB, 60_000);
    await waitForInbox(["Chưa đọc · 1"]);
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    const ownerBBody = await text();
    for (const leaked of [titleNew, titleOld, titleRead, titleRollback, titleApi, bodyNew, bodyOld, bodyRead, bodyApi]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B must not paint owner A's value "${leaked}"`);
    }
    assert.ok(ownerBBody.includes(bodyB), "owner B paints its own body");
    metrics = await layout();
    assert.equal(metrics.clientWidth, 375, "owner B's route lays out at 375 px");
    assert.ok(metrics.scrollWidth <= 375, `owner B's route must not overflow horizontally (scrollWidth=${metrics.scrollWidth})`);
    const ownerBReads = networkRequests.slice(beforeOwnerB).filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    assert.ok(ownerBReads.length > 0, "owner B's route issued real API reads");
    ownerBReads.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${tokenB}`, `every owner-B browser request uses B's Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assertNoPushOrDevice(ownerBReads, "owner B load");

    const bListAfter = await apiB("/notifications");
    assert.equal(bListAfter.status, 200);
    assert.deepEqual(bListAfter.json.data.map((row) => row.id), [idB], "owner B's real API list still contains only B's row");
    const bReadAId = await apiB(`/notifications/${idNew}/read`, { method: "POST" });
    assert.equal(bReadAId.status, 404, "owner B's direct POST on owner A's id is a real 404");
    assert.equal(bReadAId.json?.code, "NOTIFICATION_NOT_FOUND");
    const rowsAfterBReadA = await notificationRows(ownerA.id);
    assert.equal(rowsAfterBReadA.find((row) => row[0] === idNew)[1], "read", "owner B's 404 did not change owner A's read row");
    assert.equal((await notificationRows(ownerB.id)).length, 1, "SQL shows owner B has exactly one inbox row");

    // ------------------------------------------------------------------
    // Phase 6 — final browser traffic, secret leakage and SQL audit.
    // ------------------------------------------------------------------
    const allBrowserRequests = browserApiRequests();
    assert.ok(allBrowserRequests.length > 0, "the browser used the real API through the Vite proxy for the whole run");
    for (const request of allBrowserRequests) {
      assert.ok(
        request.headers.authorization === `Bearer ${tokenA}` || request.headers.authorization === `Bearer ${tokenB}`,
        `every browser API request uses a stored owner Bearer (${request.method} ${pathnameOf(request.url)})`,
      );
      assert.equal(request.url.includes(tokenA), false, "owner A's access token never appears in a browser URL");
      assert.equal(request.url.includes(tokenB), false, "owner B's access token never appears in a browser URL");
      assert.equal(request.url.includes(ownerPasswordA), false, "the synthetic password never appears in a browser URL");
    }
    assertNoPushOrDevice(allBrowserRequests, "whole run");
    const notificationReadPosts = allBrowserRequests.filter((request) => request.method === "POST" && /^\/api\/v1\/notifications\/[^/]+\/read$/.test(pathnameOf(request.url)));
    assert.equal(notificationReadPosts.length, 2, "the browser sent exactly the optimistic and rollback mark-read POSTs");
    assert.equal(allBrowserRequests.some((request) => pathnameOf(request.url) === "/api/v1/notifications/devices"), false, "the web inbox never touches the device-token route");

    const finalStoredSession = await storedSessionRaw();
    for (const secret of [tokenA, ownerPasswordA, "mpa_"]) {
      assert.equal(finalStoredSession.includes(secret), false, "browser storage does not keep the previous owner token or a device secret");
    }
    const consoleEntries = await evaluate("window.__h.consoleEntries()");
    const fatalConsole = consoleEntries.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    assert.deepEqual(fatalConsole, [], `the real browser raised no fatal console error: ${JSON.stringify(consoleEntries)}`);
    assert.deepEqual(browserExceptions, [], "the real browser raised no uncaught exception");

    const finalARows = await notificationRows(ownerA.id);
    assert.deepEqual(finalARows.map((row) => row[0]), [idNew, idOld, idRead, idApi], "SQL confirms the final owner-A inbox");
    assert.deepEqual(finalARows.map((row) => row[1]), ["read", "read", "read", "read"], "SQL confirms every final owner-A row is read");
    const finalBRows = await notificationRows(ownerB.id);
    assert.deepEqual(finalBRows.map((row) => row[0]), [idB], "SQL confirms owner B's isolated row");
    assert.deepEqual((await goalPreferenceRows()).map((row) => row[0]), ["true"], "the goal notification preference remains stored and was only inspected");

    assert.equal(await sessionOwner(), ownerB.id, "the last browser session is owner B");
    console.log("PASS: real-API notifications acceptance — real GET/POST mark-read (204 + already-read + B 404), SQL-seeded disposable rows, browser unread/read counts and stable order, Asia/Ho_Chi_Minh midnight boundary, optimistic mark-read before the held 204, persistence after deep-link reload, real 404 rollback via disposable-row delete, read-only section, owner-B isolation, stored-Bearer and no push/device calls, 375 px no overflow. goal_notifications_enabled inspected only; delivery not claimed.");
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
