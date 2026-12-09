// Disposable REAL-API end-to-end acceptance for the web wallet detail route
// (/account/wallets/$walletId) and the two distinct wallet-list actions.
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, builds and runs the
//    real Go migration binary and the real Go API.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Creates a basic, goal and credit wallet for owner A through the supported
//    wallet API, plus wallet-scoped categories, then seeds supported ledger rows
//    through the transaction/credit APIs (no SQL writes):
//      - basic expense (opens the basic detail/history path),
//      - goal income transfer (goal progress/history),
//      - credit purchase (credit statement).
// 4. Serves the real root app through Vite (real proxy to the Go API) and drives
//    the real /account/wallets and /account/wallets/$walletId routes in headless
//    Chromium at 375 px and desktop with the stored synthetic owner session.
// 5. Proves the main list row still opens the scoped transaction ledger while the
//    separate "Chi tiết" action opens the typed detail route.
// 6. Proves basic/goal/credit deep links and full reloads, the real detail
//    transaction edit (exactly one PATCH) and API/SQL readback, the scoped
//    ledger, a missing id, owner-B isolation (including a direct link), and
//    correct owner Bearer traffic.
// 7. Proves a browser 401 from the REAL API: the GET /wallets request is held at
//    the CDP request stage, the browser's own session family is revoked through
//    POST /auth/logout, and the held request then receives a real 401 (the
//    refresh lineage also answers a real 401). This is not a stubbed response.
// 8. Read-only SQL assertions against the disposable database verify wallet
//    types, ledger amounts/notes, credit kind and owner isolation. No SQL write
//    is used for setup; the only writes are supported HTTP API calls.
//
// Product defects are reported as RED assertions; assertions are never
// weakened. If local real-API prerequisites are unavailable, the test throws a
// precise "BLOCKED" message instead of skipping. It never writes to a shared/
// dev/production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/wallet-detail-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>wallet detail real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:wallet-detail-real-api'></script></body></html>`;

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

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

window.__h = {
  text() { return document.body.innerText; },
  path() { return location.pathname + location.search; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  detailLabels() {
    return Array.prototype.slice.call(document.querySelectorAll("button[aria-label^='Chi tiết ']"))
      .map((item) => item.getAttribute("aria-label"));
  },
  clickAria(label) {
    const control = Array.prototype.slice.call(document.querySelectorAll("button, a"))
      .find((item) => item.getAttribute("aria-label") === label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  clickText(label) {
    const button = Array.prototype.slice.call(document.querySelectorAll("button"))
      .find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickRow(label) {
    const button = Array.prototype.slice.call(document.querySelectorAll("button")).find((item) => {
      const labelAttr = item.getAttribute("aria-label") || "";
      return labelAttr.indexOf("Chi tiết") !== 0 && (item.textContent || "").indexOf(label) >= 0;
    });
    if (!button) throw new Error("row not found: " + label);
    button.click();
    return true;
  },
  setInput(label, value) {
    const input = document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
    if (!input) throw new Error("input not found: " + label);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value;
  },
  saveEnabled() {
    return Array.prototype.slice.call(document.querySelectorAll("button"))
      .some((item) => (item.textContent || "").trim() === "Lưu" && !item.disabled);
  },
  overflow() {
    return {
      innerWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : -1,
    };
  },
  progressLabels() {
    return Array.prototype.slice.call(document.querySelectorAll('[role="progressbar"]'))
      .map((item) => item.getAttribute("aria-label"));
  },
  consoleEntries() { return (window.__consoleEntries || []).slice(); },
};

const { router } = await import("/src/router.tsx");
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

function createHarnessPlugin() {
  return {
    name: "wallet-detail-real-api-harness",
    resolveId(id) {
      if (id === "virtual:wallet-detail-real-api") return "\0virtual:wallet-detail-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:wallet-detail-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname.startsWith("/account/") || pathname === "/transactions" || pathname.startsWith("/transactions?")) {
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

test("real-API wallet detail acceptance: list row vs Chi tiết, basic/goal/credit deep links, edit readback, scope, owner/401 isolation, 375 px/desktop", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API wallet detail E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_wallet_detail_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `wallet-detail-a-${suffix}@example.test`;
  const ownerEmailB = `wallet-detail-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const basicWalletName = `Ví chi tiêu ${suffix}`;
  const goalWalletName = `Ví mục tiêu ${suffix}`;
  const creditWalletName = `Thẻ tín dụng ${suffix}`;
  const basicCategoryName = `Cà phê E2E ${suffix}`;
  const creditCategoryName = `Mua hàng E2E ${suffix}`;
  const basicNoteInitial = `ghi-chu-co-ban-${suffix}`;
  const basicNoteEdited = `ghi-chu-da-sua-${suffix}`;
  const goalNote = `nap-muc-tieu-${suffix}`;
  const creditNote = `mua-hang-tin-dung-${suffix}`;
  const basicInitialAmount = 25_000;
  const basicEditedAmount = 35_000;
  const basicOpeningBalance = 100_000;
  const goalTarget = 10_000_000;
  const goalDeposit = 4_000_000;
  const creditLimit = 50_000_000;
  const creditAmount = 12_000;
  const nowIso = new Date().toISOString();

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-wallet-detail-real-api-"));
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
        SEED_USER_NAME: "Wallet Detail Owner A",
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
    const ownerBSubject = `wallet-detail-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Wallet Detail Owner B")}`;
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

    // ------------------------------------------------------------------
    // Supported wallet/transaction API setup. No SQL writes.
    // ------------------------------------------------------------------
    const basicResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: basicWalletName, type: "basic", opening_balance: basicOpeningBalance, is_in_total: true },
    });
    assert.equal(basicResponse.status, 201, `basic wallet creation failed with HTTP ${basicResponse.status}`);
    const basicWallet = basicResponse.json.data;
    assert.equal(basicWallet.type, "basic");
    assert.match(basicWallet.id, UUID_RE, "the basic wallet has a UUID");

    const goalResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: goalWalletName, type: "goal", opening_balance: 0, is_in_total: true, target_amount: goalTarget, target_date: "2027-06-30" },
    });
    assert.equal(goalResponse.status, 201, `goal wallet creation failed with HTTP ${goalResponse.status}`);
    const goalWallet = goalResponse.json.data;
    assert.equal(goalWallet.type, "goal");
    assert.equal(goalWallet.target_amount, goalTarget);

    const creditResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: creditWalletName, type: "credit", opening_balance: 0, is_in_total: true, credit_limit: creditLimit },
    });
    assert.equal(creditResponse.status, 201, `credit wallet creation failed with HTTP ${creditResponse.status}`);
    const creditWallet = creditResponse.json.data;
    assert.equal(creditWallet.type, "credit");
    assert.equal(creditWallet.credit_limit, creditLimit);

    const basicCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: basicCategoryName, kind: "expense", wallet_ids: [basicWallet.id], icon_key: "coffee" },
    });
    assert.equal(basicCategoryResponse.status, 201, `basic expense category creation failed with HTTP ${basicCategoryResponse.status}`);
    const basicCategory = basicCategoryResponse.json.data;

    const creditCategoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: creditCategoryName, kind: "expense", wallet_ids: [creditWallet.id], icon_key: "cart" },
    });
    assert.equal(creditCategoryResponse.status, 201, `credit expense category creation failed with HTTP ${creditCategoryResponse.status}`);
    const creditCategory = creditCategoryResponse.json.data;

    const categoriesResponse = await apiA("/categories");
    assert.equal(categoriesResponse.status, 200);
    const goalCategory = categoriesResponse.json.data.find((category) => category.system_key === "income_transfer_in");
    assert.ok(goalCategory, "the seeded system income_transfer_in category exists for the goal deposit");

    const basicTransactionResponse = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: basicWallet.id,
        category_id: basicCategory.id,
        type: "expense",
        amount: basicInitialAmount,
        occurred_at: nowIso,
        note: basicNoteInitial,
        included_in_reports: true,
      },
    });
    assert.equal(basicTransactionResponse.status, 201, `basic transaction creation failed with HTTP ${basicTransactionResponse.status}`);
    const basicTransaction = basicTransactionResponse.json.data;
    assert.equal(basicTransaction.amount, basicInitialAmount);
    assert.equal(basicTransaction.wallet_id, basicWallet.id);

    const goalTransactionResponse = await apiA("/transactions", {
      method: "POST",
      body: {
        wallet_id: goalWallet.id,
        category_id: goalCategory.id,
        type: "income",
        amount: goalDeposit,
        occurred_at: nowIso,
        note: goalNote,
        included_in_reports: false,
      },
    });
    assert.equal(goalTransactionResponse.status, 201, `goal deposit creation failed with HTTP ${goalTransactionResponse.status}`);
    const goalTransaction = goalTransactionResponse.json.data;
    assert.equal(goalTransaction.amount, goalDeposit);
    assert.equal(goalTransaction.wallet_id, goalWallet.id);

    const creditEntryResponse = await apiA(`/credit/wallets/${creditWallet.id}/entries`, {
      method: "POST",
      body: { kind: "purchase", category_id: creditCategory.id, amount: creditAmount, occurred_at: nowIso, note: creditNote },
    });
    assert.equal(creditEntryResponse.status, 201, `credit purchase creation failed with HTTP ${creditEntryResponse.status}`);
    const creditEntry = creditEntryResponse.json.data;
    assert.equal(creditEntry.amount, creditAmount);
    assert.equal(creditEntry.credit_kind, "purchase");

    const walletsReadback = await apiA("/wallets");
    assert.equal(walletsReadback.status, 200);
    const walletByID = new Map(walletsReadback.json.data.map((wallet) => [wallet.id, wallet]));
    assert.equal(walletByID.get(basicWallet.id)?.current_balance, basicOpeningBalance - basicInitialAmount, "the API balance reflects the basic expense");
    assert.equal(walletByID.get(goalWallet.id)?.current_balance, goalDeposit, "the API balance reflects the goal deposit");
    assert.equal(walletByID.get(creditWallet.id)?.current_balance, -creditAmount, "the API credit balance reflects the purchase");
    assert.equal(walletByID.get(creditWallet.id)?.available_credit, creditLimit - creditAmount, "the API available credit reflects the purchase");

    const statementReadback = await apiA(`/credit/wallets/${creditWallet.id}/statement`);
    assert.equal(statementReadback.status, 200);
    assert.equal(statementReadback.json.data.items.length, 1, "the real credit statement contains the seeded purchase");
    assert.equal(statementReadback.json.data.items[0].note, creditNote);

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const walletRows = (ownerID) => sqlRows(`SELECT id, type FROM wallets WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY created_at, id`);
    const transactionRow = (ownerID, transactionID) => sqlRows(`SELECT wallet_id, type, amount, coalesce(note, ''), coalesce(credit_kind, '') FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} AND id = ${sqlLiteral(transactionID)}`);
    const transactionCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    assert.deepEqual((await walletRows(ownerA.id)).map((row) => row[1]), ["basic", "goal", "credit"], "SQL confirms the three owner-A wallet types");
    assert.deepEqual(await walletRows(ownerB.id), [], "SQL confirms owner B has no wallets");
    assert.deepEqual(await transactionRow(ownerA.id, basicTransaction.id), [[basicWallet.id, "expense", String(basicInitialAmount), basicNoteInitial, ""]], "SQL confirms the initial basic ledger row");
    assert.deepEqual(await transactionRow(ownerA.id, goalTransaction.id), [[goalWallet.id, "income", String(goalDeposit), goalNote, ""]], "SQL confirms the goal deposit row");
    assert.deepEqual(await transactionRow(ownerA.id, creditEntry.id), [[creditWallet.id, "expense", String(creditAmount), creditNote, "purchase"]], "SQL confirms the credit purchase row");
    assert.equal(await transactionCount(ownerA.id), 3, "SQL confirms three owner-A ledger rows before the browser edit");
    assert.equal(await transactionCount(ownerB.id), 0, "SQL confirms owner B has no ledger rows");

    // Owner-B cross-owner API proof (real 404 on owner-A credit wallet).
    const bWallets = await apiB("/wallets");
    assert.equal(bWallets.status, 200);
    assert.deepEqual(bWallets.json.data, [], "owner B's wallet list is empty");
    const bCreditStatement = await apiB(`/credit/wallets/${creditWallet.id}/statement`);
    assert.equal(bCreditStatement.status, 404, "owner B cannot read owner A's credit statement");
    const bTransactions = await apiB("/transactions");
    assert.equal(bTransactions.status, 200);
    assert.deepEqual(bTransactions.json.data, [], "owner B's ledger is empty");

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
    const sessionA = sessionOf(loginA);
    const sessionB = sessionOf(loginB);

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-wallet-detail-real-api-chrome-"));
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
    const walletPauses = [];
    let holdWallets = false;
    let releaseWallets = false;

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
        if (pathName === "/api/v1/wallets") {
          if (holdWallets && !releaseWallets) {
            // `requestId` is the Fetch interception id; `networkId` is the
            // Network domain id used by `Network.responseReceived`.
            walletPauses.push({ ...paused, sessionId: message.sessionId });
          } else {
            send("Fetch.continueRequest", { requestId: paused.requestId }, message.sessionId).catch(() => {});
          }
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
    const pathValue = () => evaluate("window.__h.path()");
    const pathname = () => evaluate("window.__h.pathname()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const layout = () => evaluate("window.__h.overflow()");
    const detailLabels = () => evaluate("window.__h.detailLabels()");
    const progressLabels = () => evaluate("window.__h.progressLabels()");
    const storedSessionRaw = () => evaluate("window.__h.storedSessionRaw()");

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 30_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      assert.equal(metrics.clientWidth, width, `${label}: the route lays out at a ${width} px client width`);
      assert.ok(metrics.scrollWidth <= width, `${label}: document scrollWidth ${metrics.scrollWidth} must fit ${width}px`);
      assert.ok(metrics.bodyScrollWidth <= width, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit ${width}px`);
    };

    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const assertBearerWindow = (requests, token, label) => {
      for (const request of requests) {
        const pathName = pathnameOf(request.url);
        // Document navigations and static assets are not API traffic; only the
        // real XHR/fetch calls to /api/ carry (or omit) the owner Bearer.
        if (!pathName.startsWith("/api/")) continue;
        if (pathName === "/api/v1/auth/refresh") {
          assert.equal(request.headers.authorization, undefined, `${label}: the refresh lineage must not carry a stale Bearer (${request.method} ${pathName})`);
          continue;
        }
        assert.equal(request.headers.authorization, `Bearer ${token}`, `${label}: every browser API request uses the expected owner Bearer (${request.method} ${pathName})`);
      }
    };
    const assertNoSecretInUrls = (requests) => {
      for (const request of requests) {
        assert.equal(request.url.includes(tokenA), false, "owner A's access token never appears in a browser URL");
        assert.equal(request.url.includes(tokenB), false, "owner B's access token never appears in a browser URL");
        assert.equal(request.url.includes(ownerPasswordA), false, "the synthetic password never appears in a browser URL");
      }
    };
    const fatalConsole = async () => {
      const entries = await evaluate("window.__h.consoleEntries()");
      return entries.filter((entry) => /window\.error|unhandled|TypeError/i.test(entry));
    };

    // ------------------------------------------------------------------
    // Phase 1 — owner A Overview → wallet list: the visible "Quản lý" action
    // opens the list; the main row keeps the scoped ledger while a separate
    // "Chi tiết" action opens the detail route.
    // ------------------------------------------------------------------
    const beforeList = networkRequests.length;
    await navigate("/");
    await waitForBody("Ví của tôi");
    await waitForBody("Quản lý");
    await waitForBody(basicWalletName);
    await waitForBody(goalWalletName);
    await waitForBody(creditWalletName);
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session on Overview");
    assert.equal(await evaluate("window.innerWidth"), 375, "the Overview renders the real route at 375 px");
    await evaluate('window.__h.clickText("Quản lý")');
    await waitFor(async () => (await pathValue()) === "/account/wallets", "the wallet list route from the visible Overview Quản lý action", 20_000);
    assert.equal(await pathValue(), "/account/wallets", "the real Overview Quản lý action lands on /account/wallets");
    await waitForBody("Chọn Ví");
    await waitForBody(basicWalletName);
    await waitForBody(goalWalletName);
    await waitForBody(creditWalletName);
    assert.equal(await sessionOwner(), ownerA.id, "the browser still holds the real synthetic owner A session on the wallet list");
    assert.deepEqual(
      (await detailLabels()).sort(),
      [`Chi tiết ${basicWalletName}`, `Chi tiết ${goalWalletName}`, `Chi tiết ${creditWalletName}`].sort(),
      "every wallet exposes its own distinct Chi tiết action",
    );
    assert.match(await text(), /Tổng cộng/, "the aggregate list row stays");
    await assertNoOverflow("375 px wallet list", 375);
    assertBearerWindow(networkRequests.slice(beforeList), tokenA, "owner A wallet list");

    await evaluate(`window.__h.clickRow(${JSON.stringify(basicWalletName)})`);
    await waitFor(async () => (await pathValue()).startsWith(`/transactions?wallet_id=${basicWallet.id}`), "the scoped ledger route from the main row", 20_000);
    await waitForBody(basicCategoryName);
    await waitForBody(basicNoteInitial);
    const scopedLedgerBody = await text();
    assert.equal(scopedLedgerBody.includes(goalNote), false, "the basic scoped ledger hides the goal deposit");
    assert.equal(scopedLedgerBody.includes(creditNote), false, "the basic scoped ledger hides the credit purchase");
    await assertNoOverflow("375 px scoped ledger", 375);

    // ------------------------------------------------------------------
    // Phase 2 — the separate Chi tiết action opens the typed detail route.
    // ------------------------------------------------------------------
    const beforeDetail = networkRequests.length;
    await navigate("/account/wallets");
    await waitForBody(basicWalletName);
    await evaluate(`window.__h.clickAria(${JSON.stringify(`Chi tiết ${basicWalletName}`)})`);
    await waitFor(async () => (await pathValue()) === `/account/wallets/${basicWallet.id}`, "the basic detail route from the Chi tiết action", 20_000);
    await waitForBody("Số dư hiện tại");
    await waitForBody(basicCategoryName);
    await waitForBody(basicNoteInitial);
    let body = await text();
    assert.ok(body.includes(basicWalletName), "the basic deep link paints the wallet name");
    assert.ok(body.includes("75.000"), "the basic detail paints the owner balance");
    assert.ok(body.includes("Chọn ví"), "the detail route offers the back action");
    await assertNoOverflow("375 px basic detail after Chi tiết", 375);
    assertBearerWindow(networkRequests.slice(beforeDetail), tokenA, "owner A basic detail");

    // Full document reload keeps the typed deep link and the real data.
    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody("Số dư hiện tại");
    await waitForBody(basicNoteInitial);
    assert.equal(await pathValue(), `/account/wallets/${basicWallet.id}`, "the typed wallet route owns the reloaded URL");
    assertNoSecretInUrls(browserApiRequests());

    // ------------------------------------------------------------------
    // Phase 3 — detail transaction edit through the existing write path.
    // ------------------------------------------------------------------
    const beforeEdit = networkRequests.length;
    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody(basicCategoryName);
    await evaluate(`window.__h.clickRow(${JSON.stringify(basicCategoryName)})`);
    await waitForBody("Sửa giao dịch");
    await waitFor(() => evaluate("window.__h.saveEnabled()"), "the reused transaction editor to become valid", 20_000);
    await evaluate(`window.__h.setInput("Số tiền", ${JSON.stringify(String(basicEditedAmount))})`);
    await evaluate(`window.__h.setInput("Ghi chú", ${JSON.stringify(basicNoteEdited)})`);
    await evaluate('window.__h.clickText("Lưu")');
    await waitForBody(basicNoteEdited, 30_000);
    await waitForBody("65.000", 30_000);

    const editRequests = networkRequests.slice(beforeEdit);
    const patches = editRequests.filter((request) => request.method === "PATCH" && pathnameOf(request.url) === `/api/v1/transactions/${basicTransaction.id}`);
    assert.equal(patches.length, 1, "the edit used exactly one existing transaction PATCH");
    assert.equal(patches[0].headers.authorization, `Bearer ${tokenA}`, "the edit PATCH uses owner A's stored Bearer");
    const patchBody = JSON.parse(patches[0].postData || "{}");
    assert.equal(patchBody.amount, basicEditedAmount, "the PATCH body carries the edited amount");
    assert.equal(patchBody.note, basicNoteEdited, "the PATCH body carries the edited note");
    assert.equal(patchBody.wallet_id, basicWallet.id, "the PATCH stays on the same wallet");
    body = await text();
    assert.ok(body.includes(basicNoteEdited), "the detail reloads the saved note");
    assert.ok(body.includes("65.000"), "the detail reloads the recalculated wallet balance");
    assert.ok(!body.includes("75.000"), "the stale balance is gone");
    assertBearerWindow(editRequests, tokenA, "owner A detail edit");
    await assertNoOverflow("375 px detail after edit", 375);

    const ledgerAfterEdit = await apiA("/transactions");
    assert.equal(ledgerAfterEdit.status, 200);
    const editedRow = ledgerAfterEdit.json.data.find((row) => row.id === basicTransaction.id);
    assert.ok(editedRow, "the real API still returns the edited transaction");
    assert.equal(editedRow.amount, basicEditedAmount, "the real API readback has the edited amount");
    assert.equal(editedRow.note, basicNoteEdited, "the real API readback has the edited note");
    const walletsAfterEdit = await apiA("/wallets");
    const basicAfterEdit = walletsAfterEdit.json.data.find((wallet) => wallet.id === basicWallet.id);
    assert.equal(basicAfterEdit.current_balance, basicOpeningBalance - basicEditedAmount, "the real API balance reflects the edit");
    assert.deepEqual(await transactionRow(ownerA.id, basicTransaction.id), [[basicWallet.id, "expense", String(basicEditedAmount), basicNoteEdited, ""]], "SQL confirms the edited basic ledger row");

    // ------------------------------------------------------------------
    // Phase 4 — goal deep link and reload reuse the savings summary.
    // ------------------------------------------------------------------
    const beforeGoal = networkRequests.length;
    await navigate(`/account/wallets/${goalWallet.id}`);
    await waitForBody("CẦN THÊM");
    await waitForBody(goalNote);
    body = await text();
    assert.ok(body.includes(goalWalletName), "the goal deep link paints the wallet name");
    assert.ok(body.includes("Mục tiêu"), "the goal summary paints its target");
    assert.ok(body.includes("4.000.000"), "the goal summary paints the real current balance");
    assert.ok((await progressLabels()).includes("Tiến độ tiết kiệm"), "the goal summary paints its progress");
    await assertNoOverflow("375 px goal detail", 375);
    assertBearerWindow(networkRequests.slice(beforeGoal), tokenA, "owner A goal detail");

    await navigate(`/account/wallets/${goalWallet.id}`);
    await waitForBody("CẦN THÊM");
    await waitForBody(goalNote);
    assert.equal(await pathValue(), `/account/wallets/${goalWallet.id}`, "the goal deep-link reload keeps the typed route");

    // ------------------------------------------------------------------
    // Phase 5 — credit deep link and reload reuse the credit panel/statement.
    // ------------------------------------------------------------------
    const beforeCredit = networkRequests.length;
    await navigate(`/account/wallets/${creditWallet.id}`);
    await waitForBody("Dư nợ hiện tại");
    await waitForBody(creditNote);
    body = await text();
    assert.ok(body.includes(creditWalletName), "the credit deep link paints the wallet name");
    assert.ok(body.includes("Còn khả dụng"), "the credit detail paints available credit");
    assert.ok(body.includes("Thêm giao dịch") && body.includes("Thanh toán thẻ"), "the credit actions stay available");
    await assertNoOverflow("375 px credit detail", 375);
    assertBearerWindow(networkRequests.slice(beforeCredit), tokenA, "owner A credit detail");

    await navigate(`/account/wallets/${creditWallet.id}`);
    await waitForBody("Dư nợ hiện tại");
    await waitForBody(creditNote);
    assert.equal(await pathValue(), `/account/wallets/${creditWallet.id}`, "the credit deep-link reload keeps the typed route");

    // ------------------------------------------------------------------
    // Phase 6 — desktop layout for the reused detail panels.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody(basicNoteEdited);
    await assertNoOverflow("desktop basic detail", 1280);
    await navigate(`/account/wallets/${creditWallet.id}`);
    await waitForBody(creditNote);
    await assertNoOverflow("desktop credit detail", 1280);
    await navigate("/account/wallets");
    await waitForBody(basicWalletName);
    await assertNoOverflow("desktop wallet list", 1280);

    // ------------------------------------------------------------------
    // Phase 7 — missing id fails closed with a useful unavailable state.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    const missingID = randomUUID();
    const beforeMissing = networkRequests.length;
    await navigate(`/account/wallets/${missingID}`);
    await waitForBody("Ví này không khả dụng cho tài khoản hiện tại.");
    body = await text();
    assert.ok(body.includes("Chọn ví"), "the missing-wallet state offers back");
    assert.equal(body.includes(basicWalletName), false, "a missing id never falls back to another wallet");
    assert.equal(body.includes(basicNoteEdited), false, "a missing id never paints another wallet's history");
    await assertNoOverflow("375 px missing wallet", 375);
    assertBearerWindow(networkRequests.slice(beforeMissing), tokenA, "owner A missing wallet");

    // ------------------------------------------------------------------
    // Phase 8 — owner B cannot view owner A's wallet, even by direct link.
    // ------------------------------------------------------------------
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    const beforeOwnerB = networkRequests.length;
    await navigate(`/account/wallets/${basicWallet.id}`);
    await waitForBody("Ví này không khả dụng cho tài khoản hiện tại.", 60_000);
    assert.equal(await sessionOwner(), ownerB.id, "the browser now holds owner B's real session");
    body = await text();
    for (const leaked of [basicWalletName, goalWalletName, creditWalletName, basicNoteEdited, basicNoteInitial, goalNote, creditNote, "Số dư hiện tại", "Dư nợ hiện tại"]) {
      assert.equal(body.includes(leaked), false, `owner B must not paint owner A's value "${leaked}"`);
    }
    assert.ok(body.includes("Chọn ví"), "owner B's unavailable state offers back");
    await assertNoOverflow("375 px owner B direct link", 375);
    const ownerBRequests = networkRequests.slice(beforeOwnerB);
    assert.ok(ownerBRequests.length > 0, "owner B's direct link issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B direct link");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's direct link never reuses owner A's Bearer");

    const bWalletsAfter = await apiB("/wallets");
    assert.deepEqual(bWalletsAfter.json.data, [], "owner B's real API list still contains no wallets");
    const bCreditAfter = await apiB(`/credit/wallets/${creditWallet.id}/statement`);
    assert.equal(bCreditAfter.status, 404, "owner B's real API cross-owner credit read is still 404");
    assert.deepEqual((await walletRows(ownerB.id)), [], "SQL still shows owner B has no wallets");

    // ------------------------------------------------------------------
    // Phase 9 — a REAL browser 401. The GET /wallets request is held at the
    // CDP request stage; the browser's own session family is revoked through
    // POST /auth/logout; the held request then receives a real 401 and the
    // refresh lineage also receives a real 401.
    // ------------------------------------------------------------------
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionA))})`);
    await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/wallets", requestStage: "Request" }] });
    holdWallets = true;
    walletPauses.length = 0;
    const beforeUnauthorized = networkRequests.length;
    await call("Page.navigate", { url: `${webOrigin}/account/wallets/${basicWallet.id}` });
    await waitForHarness();
    await waitFor(() => walletPauses.length > 0, "the real GET /wallets request to be held", 30_000);
    const heldWalletRequest = walletPauses[0];
    assert.equal(lowerHeaders(heldWalletRequest.request.headers).authorization, `Bearer ${tokenA}`, "the held wallet read uses owner A's stored Bearer");

    const logout = await httpJson(`${apiOrigin}/api/v1/auth/logout`, {
      method: "POST",
      token: tokenA,
      body: { refresh_token: sessionA.refreshToken },
    });
    assert.equal(logout.status, 204, "the synthetic owner A session family was revoked through the real logout route");
    const invalidAfterLogout = await httpJson(`${apiOrigin}/api/v1/wallets`, { token: tokenA });
    assert.equal(invalidAfterLogout.status, 401, "the revoked real API token now answers 401 directly");

    releaseWallets = true;
    for (const paused of [...walletPauses]) {
      await send("Fetch.continueRequest", { requestId: paused.requestId }, paused.sessionId).catch(() => {});
    }
    await call("Fetch.disable");
    await waitForBody("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.", 30_000);
    body = await text();
    assert.equal(body.includes(basicWalletName), false, "the 401 state never paints owner A's wallet");
    assert.equal(body.includes(basicNoteEdited), false, "the 401 state never paints owner A's history");
    assert.ok(body.includes("Chọn ví"), "the 401 state offers back");
    await assertNoOverflow("375 px 401 detail", 375);
    const heldWalletNetworkID = heldWalletRequest.networkId;
    assert.ok(typeof heldWalletNetworkID === "string" && heldWalletNetworkID.length > 0, "the held wallet read has a Network domain id");
    await waitFor(
      () => networkResponses.some((response) => response.requestId === heldWalletNetworkID && response.status === 401),
      "the held real wallet read to answer 401",
      20_000,
    );
    await waitFor(
      () => networkResponses.some((response) => pathnameOf(response.url) === "/api/v1/auth/refresh" && response.status === 401),
      "the real refresh lineage to answer 401",
      20_000,
    );
    const unauthorizedRequests = networkRequests.slice(beforeUnauthorized);
    const unauthorizedWalletReads = unauthorizedRequests.filter((request) => request.method === "GET" && pathnameOf(request.url) === "/api/v1/wallets");
    assert.ok(unauthorizedWalletReads.length > 0, "the browser issued the real GET /wallets read during the 401 phase");
    for (const request of unauthorizedWalletReads) {
      assert.equal(request.headers.authorization, `Bearer ${tokenA}`, "the 401 wallet read used owner A's Bearer before revocation");
    }
    assert.equal(unauthorizedRequests.some((request) => request.headers.authorization === `Bearer ${tokenB}`), false, "the 401 phase never reuses owner B's Bearer");

    // ------------------------------------------------------------------
    // Phase 10 — final traffic, console and read-only SQL audit.
    // ------------------------------------------------------------------
    const allBrowserRequests = browserApiRequests();
    assert.ok(allBrowserRequests.length > 0, "the browser used the real API through the Vite proxy for the whole run");
    for (const request of allBrowserRequests) {
      const authorization = request.headers.authorization;
      assert.ok(
        authorization === undefined || authorization === `Bearer ${tokenA}` || authorization === `Bearer ${tokenB}`,
        `every browser API request uses a stored owner Bearer or the unauthenticated refresh lineage (${request.method} ${pathnameOf(request.url)})`,
      );
    }
    assertNoSecretInUrls(allBrowserRequests);
    assert.deepEqual(await fatalConsole(), [], `the real browser raised no fatal console error: ${JSON.stringify(browserLogs.slice(-10))}`);
    assert.deepEqual(browserExceptions, [], "the real browser raised no uncaught exception");

    assert.deepEqual((await walletRows(ownerA.id)).map((row) => row[1]), ["basic", "goal", "credit"], "SQL confirms the final owner-A wallet set");
    assert.deepEqual((await walletRows(ownerB.id)), [], "SQL confirms owner B still has no wallets");
    assert.deepEqual(await transactionRow(ownerA.id, basicTransaction.id), [[basicWallet.id, "expense", String(basicEditedAmount), basicNoteEdited, ""]], "SQL confirms the final edited basic ledger row");
    assert.deepEqual(await transactionRow(ownerA.id, goalTransaction.id), [[goalWallet.id, "income", String(goalDeposit), goalNote, ""]], "SQL confirms the goal deposit row is unchanged");
    assert.deepEqual(await transactionRow(ownerA.id, creditEntry.id), [[creditWallet.id, "expense", String(creditAmount), creditNote, "purchase"]], "SQL confirms the credit purchase row is unchanged");
    assert.equal(await transactionCount(ownerA.id), 3, "SQL confirms the browser edit did not add a ledger row");
    assert.equal(await transactionCount(ownerB.id), 0, "SQL confirms owner B never gained a ledger row");
    const finalStoredSession = await storedSessionRaw();
    for (const secret of [ownerPasswordA, "mpa_"]) {
      assert.equal(finalStoredSession.includes(secret), false, "browser storage does not keep a password or device secret");
    }

    console.log("PASS: real-API wallet detail acceptance — basic/goal/credit wallets from the supported API, list row vs distinct Chi tiết action, typed detail deep links + reloads, real transaction edit with one PATCH and API/SQL readback, scoped ledger, missing id, owner-B direct-link isolation with a real 404, a real API 401 after session revocation (held GET /wallets + refresh lineage), correct owner Bearer traffic, and 375 px/desktop no-overflow.");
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
