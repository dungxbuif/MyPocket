// Disposable REAL-API end-to-end proof for the web portfolio trade wallet
// settlement.
//
// Unlike the focused portfolio-trade-settlement Chromium test, this test does
// not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates a synthetic owner fixture through the supported HTTP API only:
//    one VND non-credit wallet, active expense (principal + fee) and income
//    categories scoped to that wallet, and two portfolio assets. A
//    portfolio-only trade is later posted through the same real API to prove it
//    never touches the wallet ledger.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/portfolio in disposable headless
//    Chromium with the stored synthetic owner session.
// 4. Opts into settlement, submits a buy carrying a fee and both report
//    toggles, and captures the exact browser POST body/key.
// 5. Simulates an ambiguous lost response AFTER the backend committed: the CDP
//    Fetch domain is enabled at the response stage and the response is dropped,
//    so the browser never sees the success. The panel keeps the frozen
//    body/key; the retry from the UI must reuse them verbatim.
// 6. Proves via API readback plus read-only psql checks that exactly ONE trade,
//    ONE cash link and exactly the principal + fee ledger rows exist, with the
//    correct direction, amount, categories and report flags, and that every
//    readback row is owner-scoped.
// 7. Re-POSTs the exact captured key/body and verifies the server replays the
//    original receipt (Idempotent-Replayed: true, same trade id) with no
//    duplicate trade, link or ledger row.
// 8. Repeats the browser flow for a settled sell (income principal, expense
//    fee) so both directions are covered.
// 9. Posts a portfolio-only trade (no settlement) through the real API and
//    proves it creates no cash link and no wallet ledger row.
// 10. Proves every browser portfolio request carried the real synthetic owner
//     Bearer token and the token never leaked into a URL.
//
// Product defects are reported as RED assertions; assertions are never
// weakened. If local real-API prerequisites are unavailable, the test throws a
// precise "BLOCKED" message instead of skipping. It never writes to a
// shared/dev/production database and never prints tokens/passwords. The psql
// access is read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/portfolio-trade-settlement-real-api.test.mjs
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

// Reproduces the shared `instantFromLocalDateTime` contract the panel uses to
// encode a calendar date as account-local noon.
const pad2 = (value) => String(value).padStart(2, "0");
const localParts = (milliseconds, timeZone) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(milliseconds));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour) % 24,
    minute: Number(values.minute),
    second: Number(values.second),
  };
};
const localKey = (parts) =>
  `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
const instantFromLocalDateTime = (value, timeZone) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error(`invalid local date-time: ${value}`);
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const naive = Date.UTC(year, month - 1, day, hour, minute, second);
  const desiredKey = localKey({ year, month, day, hour, minute, second });
  const offsets = new Set();
  for (let hours = -48; hours <= 48; hours += 3) {
    const sample = naive + hours * 60 * 60 * 1000;
    const local = localParts(sample, timeZone);
    offsets.add(Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - sample);
  }
  const matches = [...offsets]
    .map((offset) => naive - offset)
    .filter((candidate) => localKey(localParts(candidate, timeZone)) === desiredKey)
    .sort((left, right) => left - right);
  if (matches.length === 0) throw new Error(`no instant represents ${value} in ${timeZone}`);
  return new Date(matches[matches.length - 1]).toISOString();
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>portfolio trade settlement real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-trade-settlement-real-api'></script></body></html>`;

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

const fieldControl = (labelStart) => {
  const label = Array.from(document.querySelectorAll("label")).find((entry) => (entry.textContent || "").trim().indexOf(labelStart) === 0);
  return label ? label.querySelector("select,input,textarea") : null;
};
const selectByLabel = (label) => document.querySelector("select[aria-label=" + JSON.stringify(label) + "]");
const switchByLabel = (label) => document.querySelector("input[role='switch'][aria-label=" + JSON.stringify(label) + "]");

window.__h = {
  text() { return document.body.innerText; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  hasField(labelStart) { return fieldControl(labelStart) !== null; },
  setControl(labelStart, value) {
    const control = fieldControl(labelStart);
    if (!control) throw new Error("form field not found: " + labelStart);
    setNativeValue(control, value);
    return control.value;
  },
  controlValue(labelStart) {
    const control = fieldControl(labelStart);
    return control ? control.value : null;
  },
  setSelect(label, value) {
    const select = selectByLabel(label);
    if (!select) throw new Error("select not found: " + label);
    setNativeValue(select, value);
    return select.value;
  },
  selectValue(label) {
    const select = selectByLabel(label);
    return select ? select.value : null;
  },
  selectOptions(label) {
    const select = selectByLabel(label);
    return select ? Array.from(select.options).map((option) => option.value) : [];
  },
  hasSelect(label) { return selectByLabel(label) !== null; },
  setSwitch(label, checked) {
    const input = switchByLabel(label);
    if (!input) throw new Error("switch not found: " + label);
    if (input.checked !== checked) input.click();
    return input.checked;
  },
  switchChecked(label) {
    const input = switchByLabel(label);
    if (!input) throw new Error("switch not found: " + label);
    return input.checked;
  },
  hasSwitch(label) { return switchByLabel(label) !== null; },
  button(label) {
    const button = Array.from(document.querySelectorAll("button")).find((entry) => (entry.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    return button;
  },
  clickButton(label) {
    const button = this.button(label);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  buttonDisabled(label) { return this.button(label).disabled === true; },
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
    name: "portfolio-trade-settlement-real-api-harness",
    resolveId(id) {
      if (id === "virtual:portfolio-trade-settlement-real-api") return "\0virtual:portfolio-trade-settlement-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:portfolio-trade-settlement-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/portfolio") {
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

test("real-API portfolio trade-settlement browser acceptance: owner-scoped wallet/category fixture, settled buy after a lost response retried with the same key, exact-key receipt replay, settled sell, and no ledger side effect for a portfolio-only trade", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API portfolio trade-settlement E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_pfsettle_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `pfsettle-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const symbolStem = Date.now().toString(36).toUpperCase();
  const tradedSymbol = `SET${symbolStem}`;
  const onlySymbol = `ONL${symbolStem}`;
  const tradedName = `Tài sản tất toán ${suffix}`;
  const onlyName = `Tài sản chỉ danh mục ${suffix}`;
  const walletName = `Ví VND tất toán ${suffix}`;
  const principalExpenseName = `Vốn mua tất toán ${suffix}`;
  const feeExpenseName = `Phí tất toán ${suffix}`;
  const principalIncomeName = `Tiền bán tất toán ${suffix}`;
  const buyDate = "2026-12-06";
  const sellDate = "2026-12-07";
  const buyQuantity = "2";
  const sellQuantity = "1";
  const buyUnitPrice = 100_000;
  const sellUnitPrice = 120_000;
  const buyFee = 2_500;
  const sellFee = 1_000;
  const buyPrincipal = Number(buyQuantity) * buyUnitPrice; // 200000
  const sellPrincipal = Number(sellQuantity) * sellUnitPrice; // 120000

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-pfsettle-real-api-"));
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
        SEED_USER_NAME: "Portfolio Trade Settlement Real API E2E",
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
        ...(body !== undefined ? { body } : {}),
      });
      return response;
    };

    const login = await httpJson(`${apiOrigin}/api/v1/login`, { method: "POST", body: JSON.stringify({ email: ownerEmail, password: ownerPassword }) });
    assert.equal(login.status, 200, `synthetic owner login failed with HTTP ${login.status}`);
    const loginBody = await login.json();
    const token = loginBody?.data?.token;
    const owner = loginBody?.data?.user;
    assert.ok(typeof token === "string" && token.length > 0, "login returned an access token");
    assert.equal(owner?.email, ownerEmail, "login returned the synthetic owner");
    const ownerID = owner.id;
    const accountTimezone = typeof owner?.timezone === "string" && owner.timezone ? owner.timezone : "Asia/Ho_Chi_Minh";

    const api = async (pathname, { method = "GET", body, headers = {} } = {}) => {
      const response = await httpJson(`${apiOrigin}/api/v1${pathname}`, { method, token, body: body === undefined ? undefined : JSON.stringify(body), headers });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
      return { status: response.status, json, text, headers: response.headers };
    };

    // Read-only, owner-scoped psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    };
    const tradeRows = (assetID) => sqlRows(`SELECT id, side, quantity_scaled, unit_price, fee, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM portfolio_trades WHERE owner_id = '${ownerID}' AND asset_id = '${assetID}' ORDER BY created_at, id`);
    const linkRows = (tradeID) => sqlRows(`SELECT wallet_id, principal_transaction_id, coalesce(fee_transaction_id, ''), principal_category_id, principal_included_in_reports, coalesce(fee_category_id, ''), fee_included_in_reports FROM portfolio_trade_cash_links WHERE owner_id = '${ownerID}' AND trade_id = '${tradeID}'`);
    const walletTransactionRows = () => sqlRows(`SELECT id, type, amount, coalesce(category_id, ''), included_in_reports, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM transactions WHERE owner_id = '${ownerID}' AND wallet_id = '${walletID}' ORDER BY amount DESC, id`);
    const transactionRowsByID = (ids) => sqlRows(`SELECT id, type, amount, coalesce(category_id, ''), included_in_reports, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM transactions WHERE owner_id = '${ownerID}' AND id IN (${ids.map((id) => `'${id}'`).join(",")}) ORDER BY amount DESC, id`);
    const parseTransaction = (row) => {
      const [id, type, amount, categoryID, included, occurredAt] = row.split("|");
      return { id, type, amount: Number(amount), categoryID, included, occurredAt };
    };

    // Synthetic owner fixture: one VND non-credit wallet, active direction
    // categories scoped to it, and the two portfolio assets, all through the
    // supported HTTP API only.
    const walletResponse = await api("/wallets", { method: "POST", body: { name: walletName, type: "basic" } });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed with HTTP ${walletResponse.status}`);
    const wallet = walletResponse.json.data;
    const walletID = wallet.id;
    assert.equal(wallet.owner_id, ownerID);
    assert.equal(wallet.type, "basic");
    assert.equal(wallet.currency, "VND");

    const createCategory = async (name, kind) => {
      const response = await api("/categories", { method: "POST", body: { name, kind, icon_key: "tag", wallet_ids: [walletID] } });
      assert.equal(response.status, 201, `synthetic ${kind} category "${name}" creation failed with HTTP ${response.status}`);
      const category = response.json.data;
      assert.equal(category.kind, kind);
      assert.notEqual(category.is_active, false, "synthetic category is active");
      return category.id;
    };
    const principalExpenseID = await createCategory(principalExpenseName, "expense");
    const feeExpenseID = await createCategory(feeExpenseName, "expense");
    const principalIncomeID = await createCategory(principalIncomeName, "income");

    const createAsset = async (symbol, name) => {
      const response = await api("/portfolio/assets", { method: "POST", body: { symbol, name } });
      assert.equal(response.status, 201, `synthetic portfolio asset ${symbol} creation failed with HTTP ${response.status}`);
      const asset = response.json.data;
      assert.equal(asset.owner_id, ownerID);
      return asset.id;
    };
    const tradedAssetID = await createAsset(tradedSymbol, tradedName);
    const onlyAssetID = await createAsset(onlySymbol, onlyName);

    const ledgerRead = async (label) => {
      const response = await api("/transactions");
      assert.equal(response.status, 200, `wallet ledger readback failed at ${label} with HTTP ${response.status}`);
      return response.json.data;
    };
    assert.equal((await ledgerRead("fixture setup")).length, 0, "the disposable database starts with an empty wallet ledger");
    assert.equal((await walletTransactionRows()).length, 0, "the owner has no wallet ledger rows before any settlement");

    const expectedBuyOccurredAt = instantFromLocalDateTime(`${buyDate}T12:00:00`, accountTimezone);
    const expectedSellOccurredAt = instantFromLocalDateTime(`${sellDate}T12:00:00`, accountTimezone);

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
      expiresAt: loginBody.data.expires_at,
      refreshToken: loginBody.data.refresh_token,
      refreshExpiresAt: loginBody.data.refresh_expires_at,
    };

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-pfsettle-real-api-chrome-"));
    const chromeArgs = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) {
      chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
    }
    chromeArgs.push("--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, "about:blank");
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
    const browserExceptions = [];
    const browserLogs = [];
    let dropTradeResponse = false;
    let droppedTradeResponses = 0;
    const fetchInterceptErrors = [];
    const tradePostPath = `/api/v1/portfolio/assets/${tradedAssetID}/trades`;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        browserExceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "unknown exception");
      } else if (message.method === "Log.entryAdded") {
        browserLogs.push(`${message.params.entry.level}: ${message.params.entry.text}`);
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
      }
      if (message.method === "Fetch.requestPaused") {
        const paused = message.params;
        const isDroppedTradeResponse = dropTradeResponse && paused.request.method === "POST" && pathnameOf(paused.request.url) === tradePostPath;
        if (isDroppedTradeResponse) {
          // The request already reached the backend and committed; dropping the
          // response makes the browser see an ambiguous network failure.
          droppedTradeResponses += 1;
          call("Fetch.failRequest", { requestId: paused.requestId, errorReason: "Failed" }).catch((error) => fetchInterceptErrors.push(`failRequest: ${String(error)}`));
        } else {
          call("Fetch.continueRequest", { requestId: paused.requestId }).catch((error) => fetchInterceptErrors.push(`continueRequest: ${String(error)}`));
        }
        return;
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
    await call("Log.enable");
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await call("Emulation.setTimezoneOverride", { timezoneId: accountTimezone });
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(session)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
    });

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const setControl = (label, value) => evaluate(`window.__h.setControl(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const controlValue = (label) => evaluate(`window.__h.controlValue(${JSON.stringify(label)})`);
    const setSelect = (label, value) => evaluate(`window.__h.setSelect(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const selectValue = (label) => evaluate(`window.__h.selectValue(${JSON.stringify(label)})`);
    const selectOptions = (label) => evaluate(`window.__h.selectOptions(${JSON.stringify(label)})`);
    const hasSwitch = (label) => evaluate(`window.__h.hasSwitch(${JSON.stringify(label)})`);
    const switchChecked = (label) => evaluate(`window.__h.switchChecked(${JSON.stringify(label)})`);
    const setSwitch = (label, checked) => evaluate(`window.__h.setSwitch(${JSON.stringify(label)}, ${checked})`);
    const clickButton = (label) => evaluate(`window.__h.clickButton(${JSON.stringify(label)})`);
    const buttonDisabled = (label) => evaluate(`window.__h.buttonDisabled(${JSON.stringify(label)})`);

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForText = (needle, label, timeout = 30_000) => waitFor(() => hasText(needle), label, timeout);
    const waitForControlValue = (label, value, timeout = 30_000) => waitFor(async () => (await controlValue(label)) === value, `${label} = ${value}`, timeout);
    const waitForSelectValue = (label, value, timeout = 30_000) => waitFor(async () => (await selectValue(label)) === value, `${label} = ${value}`, timeout);
    const waitForSelectOption = (label, value, timeout = 30_000) => waitFor(async () => (await selectOptions(label)).includes(value), `${label} offers ${value}`, timeout);

    const navigateToPortfolio = async () => {
      await call("Page.navigate", { url: `${webOrigin}/account/portfolio` });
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
        console.error("BROWSER LOGS", JSON.stringify(browserLogs.slice(0, 40)));
        throw error;
      }
      await waitForText("Danh mục đầu tư", "the authenticated portfolio panel", 60_000);
    };

    const portfolioRequestsSince = (mark) => networkRequests.slice(mark).filter((request) => request.url.includes("/api/v1/portfolio"));
    const tradePostsSince = (mark) => portfolioRequestsSince(mark).filter((request) => request.method === "POST" && pathnameOf(request.url) === tradePostPath);

    // Re-POST the exact captured key/body against the real API and expect the
    // stored receipt to be replayed instead of a second trade being written.
    const replayTrade = async (key, bodyText) => {
      const response = await fetch(`${apiOrigin}${tradePostPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": key,
        },
        body: bodyText,
      });
      const json = await response.json().catch(() => null);
      return { status: response.status, replayHeader: response.headers.get("idempotent-replayed"), json };
    };

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap at the portfolio route.
    // ------------------------------------------------------------------
    await navigateToPortfolio();
    assert.equal(await sessionOwner(), ownerID, "the browser stores the real synthetic owner session");
    await waitForText(tradedSymbol, "the traded asset row", 30_000);
    await waitForText(onlySymbol, "the portfolio-only asset row", 30_000);
    assert.equal(await evaluate(`window.__h.hasField(${JSON.stringify("Tài sản")})`), true, "the real trade editor is reachable at the root route");

    // ------------------------------------------------------------------
    // Phase 2 — fill a settled buy with a fee and both report toggles on.
    // ------------------------------------------------------------------
    assert.equal(await hasSwitch("Trừ tiền từ ví"), true, "the buy settlement opt-in is offered");
    assert.equal(await switchChecked("Trừ tiền từ ví"), false, "settlement defaults to off");
    assert.equal(await evaluate(`window.__h.hasSelect("Ví VND")`), false, "the settlement editor is hidden until opted in");

    assert.equal(await setControl("Tài sản", tradedAssetID), tradedAssetID, "the trade editor selects the traded asset");
    assert.equal(await setControl("Loại", "buy"), "buy");
    assert.equal(await setControl("Khối lượng", buyQuantity), buyQuantity);
    assert.equal(await setControl("Giá đơn vị", String(buyUnitPrice)), String(buyUnitPrice));
    assert.equal(await setControl("Phí", String(buyFee)), String(buyFee));
    assert.equal(await setControl("Ngày", buyDate), buyDate);

    assert.equal(await setSwitch("Trừ tiền từ ví", true), true, "the owner opts into settlement");
    await waitForSelectOption("Ví VND", walletID);
    assert.equal(await setSelect("Ví VND", walletID), walletID, "the only eligible VND non-credit wallet is selected");
    await waitForSelectOption("Danh mục vốn mua", principalExpenseID);
    assert.equal(await setSelect("Danh mục vốn mua", principalExpenseID), principalExpenseID, "the expense principal category is selected");
    await waitForSelectOption("Danh mục phí", feeExpenseID);
    assert.equal(await setSelect("Danh mục phí", feeExpenseID), feeExpenseID, "the expense fee category is selected");
    assert.equal(await setSwitch("Tính dòng vốn vào báo cáo", true), true, "the principal includes in reports");
    assert.equal(await setSwitch("Tính phí vào báo cáo", true), true, "the fee includes in reports");
    assert.equal(await switchChecked("Tính dòng vốn vào báo cáo"), true);
    assert.equal(await switchChecked("Tính phí vào báo cáo"), true);
    assert.equal(await buttonDisabled("Lưu giao dịch"), false, "the settled buy is ready to submit");

    // ------------------------------------------------------------------
    // Phase 3 — submit once, drop the response AFTER the backend commit, and
    // retry from the UI with the exact frozen body/key.
    // ------------------------------------------------------------------
    const buyMark = networkRequests.length;
    await call("Fetch.enable", { patterns: [{ urlPattern: "*api/v1/portfolio/assets/*/trades*", requestStage: "Response" }] });
    dropTradeResponse = true;
    assert.equal(await clickButton("Lưu giao dịch"), true);
    await waitForText("cùng mã chống trùng", "the ambiguous retry notice after the lost response", 30_000);
    assert.deepEqual(fetchInterceptErrors.filter((entry) => entry.startsWith("failRequest")), [], "the committed response was dropped through the page session");
    dropTradeResponse = false;
    await call("Fetch.disable");
    assert.equal(droppedTradeResponses, 1, "exactly one committed success response was dropped before reaching the browser");

    const lostPosts = tradePostsSince(buyMark);
    assert.equal(lostPosts.length, 1, "the browser sent exactly one settled buy POST before the response was lost");
    const lostPost = lostPosts[0];
    assert.equal(lostPost.headers.authorization, `Bearer ${token}`, "the settled buy used the real synthetic owner Bearer");
    const lostKey = lostPost.headers["idempotency-key"];
    assert.ok(typeof lostKey === "string" && lostKey.length > 0, "the settled buy carried one stable non-empty Idempotency-Key");
    const buyBody = JSON.parse(lostPost.postData);
    assert.deepEqual(buyBody, {
      side: "buy",
      quantity: buyQuantity,
      unit_price: buyUnitPrice,
      fee: buyFee,
      occurred_at: expectedBuyOccurredAt,
      settlement: {
        wallet_id: walletID,
        principal_category_id: principalExpenseID,
        principal_included_in_reports: true,
        fee_category_id: feeExpenseID,
        fee_included_in_reports: true,
      },
    }, "the settled buy sends the exact backend settlement object with both report toggles");

    // The lost response is ambiguous precisely because the backend already
    // committed before the browser lost it.
    const committedDuringLoss = await tradeRows(tradedAssetID);
    assert.equal(committedDuringLoss.length, 1, "the backend committed the trade before the response was dropped");
    const committedTradeID = committedDuringLoss[0].split("|")[0];

    const retryMark = networkRequests.length;
    assert.equal(await clickButton("Lưu giao dịch"), true, "the owner retries the ambiguous trade from the UI");
    await waitFor(async () => tradePostsSince(retryMark).length === 1, "the retried settled buy POST", 30_000);
    await waitForText("Mua 2", "the settled buy history row after receipt replay", 30_000);
    await waitForControlValue("Khối lượng", "", 30_000);

    const retriedPosts = tradePostsSince(retryMark);
    assert.equal(retriedPosts.length, 1, "the retry sent exactly one more settled buy POST");
    const retriedPost = retriedPosts[0];
    assert.equal(retriedPost.headers["idempotency-key"], lostKey, "the UI retry reuses the exact same Idempotency-Key");
    assert.equal(retriedPost.postData, lostPost.postData, "the UI retry reuses the exact frozen settled buy body");
    assert.equal(retriedPost.headers.authorization, `Bearer ${token}`, "the retry used the real synthetic owner Bearer");

    // ------------------------------------------------------------------
    // Phase 4 — exactly one trade, one cash link and the principal + fee rows.
    // ------------------------------------------------------------------
    const buyTradeRows = await tradeRows(tradedAssetID);
    assert.equal(buyTradeRows.length, 1, "the failed-then-retried settled buy created exactly one trade");
    const [buyTradeID, buySide, buyQuantityScaled, buyUnitPriceDB, buyFeeDB, buyOccurredAtDB] = buyTradeRows[0].split("|");
    assert.equal(buyTradeID, committedTradeID, "the retry replayed the already-committed trade instead of appending a duplicate");
    assert.equal(buySide, "buy");
    assert.equal(buyQuantityScaled, "200000000", "the bought quantity is stored at the fixed-point scale");
    assert.equal(Number(buyUnitPriceDB), buyUnitPrice);
    assert.equal(Number(buyFeeDB), buyFee);
    assert.equal(Date.parse(buyOccurredAtDB), Date.parse(expectedBuyOccurredAt), "the buy occurred at account-local noon");

    const buyLinkRows = await linkRows(buyTradeID);
    assert.equal(buyLinkRows.length, 1, "the settled buy owns exactly one cash link");
    const [linkWalletID, principalTransactionID, feeTransactionID, linkPrincipalCategoryID, linkPrincipalFlag, linkFeeCategoryID, linkFeeFlag] = buyLinkRows[0].split("|");
    assert.equal(linkWalletID, walletID);
    assert.ok(principalTransactionID, "the cash link references a principal ledger row");
    assert.ok(feeTransactionID, "the cash link references a fee ledger row");
    assert.equal(linkPrincipalCategoryID, principalExpenseID);
    assert.equal(linkPrincipalFlag, "t", "the principal report flag is stored as true");
    assert.equal(linkFeeCategoryID, feeExpenseID);
    assert.equal(linkFeeFlag, "t", "the fee report flag is stored as true");

    const buyTransactions = (await transactionRowsByID([principalTransactionID, feeTransactionID])).map(parseTransaction);
    assert.equal(buyTransactions.length, 2, "the settled buy wrote exactly the principal + fee ledger rows");
    const buyPrincipalRow = buyTransactions.find((row) => row.id === principalTransactionID);
    const buyFeeRow = buyTransactions.find((row) => row.id === feeTransactionID);
    assert.ok(buyPrincipalRow, "the principal ledger row exists");
    assert.ok(buyFeeRow, "the fee ledger row exists");
    assert.equal(buyPrincipalRow.type, "expense", "a buy principal is an expense");
    assert.equal(buyPrincipalRow.amount, buyPrincipal, "the principal amount is quantity * unit price");
    assert.equal(buyPrincipalRow.categoryID, principalExpenseID);
    assert.equal(buyPrincipalRow.included, "t", "the principal row is included in reports");
    assert.equal(Date.parse(buyPrincipalRow.occurredAt), Date.parse(expectedBuyOccurredAt), "the principal row uses the trade instant");
    assert.equal(buyFeeRow.type, "expense", "a buy fee is an expense");
    assert.equal(buyFeeRow.amount, buyFee, "the fee row carries the fee amount");
    assert.equal(buyFeeRow.categoryID, feeExpenseID);
    assert.equal(buyFeeRow.included, "t", "the fee row is included in reports");
    assert.equal(Date.parse(buyFeeRow.occurredAt), Date.parse(expectedBuyOccurredAt), "the fee row uses the trade instant");
    assert.equal((await walletTransactionRows()).length, 2, "the wallet ledger holds exactly the two settled buy rows");

    // Owner-scoped API readback projects the same settlement link.
    const buyTradesRead = await api(`/portfolio/assets/${tradedAssetID}/trades`);
    assert.equal(buyTradesRead.status, 200, `settled buy readback failed with HTTP ${buyTradesRead.status}`);
    assert.equal(buyTradesRead.json.data.length, 1, "the owner reads back exactly one trade");
    const readTrade = buyTradesRead.json.data[0];
    assert.equal(readTrade.id, buyTradeID);
    assert.equal(readTrade.owner_id, ownerID, "the projected trade is owner-scoped");
    assert.equal(readTrade.side, "buy");
    assert.equal(readTrade.quantity, buyQuantity);
    assert.equal(readTrade.unit_price, buyUnitPrice);
    assert.equal(readTrade.fee, buyFee);
    assert.deepEqual(readTrade.settlement, {
      wallet_id: walletID,
      principal_transaction_id: principalTransactionID,
      fee_transaction_id: feeTransactionID,
      principal_category_id: principalExpenseID,
      principal_included_in_reports: true,
      fee_category_id: feeExpenseID,
      fee_included_in_reports: true,
    }, "the trade readback projects the exact settlement link");

    const unauthenticatedRead = await fetch(`${apiOrigin}/api/v1/portfolio/assets/${tradedAssetID}/trades`);
    assert.equal(unauthenticatedRead.status, 401, "the trade readback is owner-authenticated, not shared");

    // ------------------------------------------------------------------
    // Phase 5 — re-POST the exact captured key/body: the receipt replays.
    // ------------------------------------------------------------------
    const buyReplay = await replayTrade(lostKey, lostPost.postData);
    assert.equal(buyReplay.status, 200, `the exact key/body replay answers HTTP 200 (got ${buyReplay.status})`);
    assert.equal(buyReplay.replayHeader, "true", "the server marked the exact-key retry as an idempotent replay");
    assert.equal(buyReplay.json?.data?.id, buyTradeID, "the replay returned the original trade receipt");
    assert.equal(buyReplay.json?.data?.settlement?.principal_transaction_id, principalTransactionID, "the replay returned the original settlement receipt");
    assert.equal((await tradeRows(tradedAssetID)).length, 1, "the exact key/body replay appended no second trade");
    assert.equal((await linkRows(buyTradeID)).length, 1, "the exact key/body replay appended no second cash link");
    assert.equal((await walletTransactionRows()).length, 2, "the exact key/body replay appended no extra ledger rows");

    // ------------------------------------------------------------------
    // Phase 6 — settled sell: income principal, expense fee, report flags on.
    // ------------------------------------------------------------------
    assert.equal(await controlValue("Tài sản"), tradedAssetID, "the sold asset stays selected after the buy readback");
    assert.equal(await setControl("Loại", "sell"), "sell");
    assert.equal(await setControl("Khối lượng", sellQuantity), sellQuantity);
    assert.equal(await setControl("Giá đơn vị", String(sellUnitPrice)), String(sellUnitPrice));
    assert.equal(await setControl("Phí", String(sellFee)), String(sellFee));
    assert.equal(await setControl("Ngày", sellDate), sellDate);
    assert.equal(await hasSwitch("Cộng tiền vào ví"), true, "the sell settlement opt-in is offered");
    assert.equal(await setSwitch("Cộng tiền vào ví", true), true, "the owner opts into sell settlement");
    await waitForSelectOption("Ví VND", walletID);
    assert.equal(await setSelect("Ví VND", walletID), walletID);
    await waitForSelectOption("Danh mục tiền bán", principalIncomeID);
    assert.equal(await setSelect("Danh mục tiền bán", principalIncomeID), principalIncomeID, "the sell principal is an income category");
    await waitForSelectOption("Danh mục phí", feeExpenseID);
    assert.equal(await setSelect("Danh mục phí", feeExpenseID), feeExpenseID, "the sell fee stays an expense category");
    assert.equal(await setSwitch("Tính dòng vốn vào báo cáo", true), true);
    assert.equal(await setSwitch("Tính phí vào báo cáo", true), true);
    assert.equal(await buttonDisabled("Lưu giao dịch"), false, "the settled sell is ready to submit");

    const sellMark = networkRequests.length;
    assert.equal(await clickButton("Lưu giao dịch"), true);
    await waitForText("Bán 1", "the settled sell history row after readback", 30_000);
    await waitForControlValue("Khối lượng", "", 30_000);

    const sellPosts = tradePostsSince(sellMark);
    assert.equal(sellPosts.length, 1, "the browser issued exactly one settled sell POST");
    const sellPost = sellPosts[0];
    assert.equal(sellPost.headers.authorization, `Bearer ${token}`, "the settled sell used the real synthetic owner Bearer");
    const sellKey = sellPost.headers["idempotency-key"];
    assert.ok(typeof sellKey === "string" && sellKey.length > 0, "the settled sell carried one stable non-empty Idempotency-Key");
    assert.notEqual(sellKey, lostKey, "the sell uses its own retry identity");
    assert.deepEqual(JSON.parse(sellPost.postData), {
      side: "sell",
      quantity: sellQuantity,
      unit_price: sellUnitPrice,
      fee: sellFee,
      occurred_at: expectedSellOccurredAt,
      settlement: {
        wallet_id: walletID,
        principal_category_id: principalIncomeID,
        principal_included_in_reports: true,
        fee_category_id: feeExpenseID,
        fee_included_in_reports: true,
      },
    }, "the settled sell sends an income principal and an expense fee with both report toggles");

    const sellTradeRows = await tradeRows(tradedAssetID);
    assert.equal(sellTradeRows.length, 2, "the settled sell is the asset's second immutable trade");
    const sellTradeRow = sellTradeRows.find((row) => row.split("|")[1] === "sell");
    assert.ok(sellTradeRow, "the sell trade row exists");
    const [sellTradeID, sellSide, sellQuantityScaled, sellUnitPriceDB, sellFeeDB, sellOccurredAtDB] = sellTradeRow.split("|");
    assert.equal(sellSide, "sell");
    assert.equal(sellQuantityScaled, "100000000", "the sold quantity is stored at the fixed-point scale");
    assert.equal(Number(sellUnitPriceDB), sellUnitPrice);
    assert.equal(Number(sellFeeDB), sellFee);
    assert.equal(Date.parse(sellOccurredAtDB), Date.parse(expectedSellOccurredAt), "the sell occurred at account-local noon");

    const sellLinkRows = await linkRows(sellTradeID);
    assert.equal(sellLinkRows.length, 1, "the settled sell owns exactly one cash link");
    const [sellLinkWalletID, sellPrincipalTransactionID, sellFeeTransactionID, sellLinkPrincipalCategoryID, sellLinkPrincipalFlag, sellLinkFeeCategoryID, sellLinkFeeFlag] = sellLinkRows[0].split("|");
    assert.equal(sellLinkWalletID, walletID);
    assert.equal(sellLinkPrincipalCategoryID, principalIncomeID, "the sell link references the income principal");
    assert.equal(sellLinkPrincipalFlag, "t");
    assert.equal(sellLinkFeeCategoryID, feeExpenseID, "the sell link references the expense fee");
    assert.equal(sellLinkFeeFlag, "t");

    const sellTransactions = (await transactionRowsByID([sellPrincipalTransactionID, sellFeeTransactionID])).map(parseTransaction);
    assert.equal(sellTransactions.length, 2, "the settled sell wrote exactly the principal + fee ledger rows");
    const sellPrincipalRow = sellTransactions.find((row) => row.id === sellPrincipalTransactionID);
    const sellFeeRow = sellTransactions.find((row) => row.id === sellFeeTransactionID);
    assert.ok(sellPrincipalRow, "the sell principal ledger row exists");
    assert.ok(sellFeeRow, "the sell fee ledger row exists");
    assert.equal(sellPrincipalRow.type, "income", "a sell principal is income");
    assert.equal(sellPrincipalRow.amount, sellPrincipal);
    assert.equal(sellPrincipalRow.categoryID, principalIncomeID);
    assert.equal(sellPrincipalRow.included, "t");
    assert.equal(sellFeeRow.type, "expense", "a sell fee is an expense");
    assert.equal(sellFeeRow.amount, sellFee);
    assert.equal(sellFeeRow.categoryID, feeExpenseID);
    assert.equal(sellFeeRow.included, "t");
    assert.equal((await walletTransactionRows()).length, 4, "the wallet ledger holds exactly two rows per settled trade");

    const sellTradesRead = await api(`/portfolio/assets/${tradedAssetID}/trades`);
    assert.equal(sellTradesRead.status, 200, `settled sell readback failed with HTTP ${sellTradesRead.status}`);
    assert.equal(sellTradesRead.json.data.length, 2, "the owner reads back both settled trades");
    sellTradesRead.json.data.forEach((trade) => assert.equal(trade.owner_id, ownerID, "every projected trade is owner-scoped"));
    const sellReadTrade = sellTradesRead.json.data.find((trade) => trade.id === sellTradeID);
    assert.ok(sellReadTrade, "the owner reads back the settled sell");
    assert.deepEqual(sellReadTrade.settlement, {
      wallet_id: walletID,
      principal_transaction_id: sellPrincipalTransactionID,
      fee_transaction_id: sellFeeTransactionID,
      principal_category_id: principalIncomeID,
      principal_included_in_reports: true,
      fee_category_id: feeExpenseID,
      fee_included_in_reports: true,
    }, "the sell readback projects the exact settlement link");

    // ------------------------------------------------------------------
    // Phase 7 — a portfolio-only trade never touches the wallet ledger.
    // ------------------------------------------------------------------
    const ledgerRowCountBeforePortfolioOnly = (await walletTransactionRows()).length;
    assert.equal(ledgerRowCountBeforePortfolioOnly, 4);
    const onlyResponse = await api(`/portfolio/assets/${onlyAssetID}/trades`, {
      method: "POST",
      headers: { "Idempotency-Key": `pfsettle-only-${suffix}` },
      body: { side: "buy", quantity: "3", unit_price: 10_000, fee: 0, occurred_at: "2026-12-08T05:00:00Z" },
    });
    assert.equal(onlyResponse.status, 201, `portfolio-only trade creation failed with HTTP ${onlyResponse.status}`);
    const onlyTrade = onlyResponse.json.data;
    assert.equal(onlyTrade.settlement, undefined, "a portfolio-only trade has no settlement projection");
    assert.equal((await tradeRows(onlyAssetID)).length, 1, "the portfolio-only trade is recorded in the portfolio history");
    assert.equal((await linkRows(onlyTrade.id)).length, 0, "the portfolio-only trade creates no cash link");
    assert.equal((await walletTransactionRows()).length, ledgerRowCountBeforePortfolioOnly, "the portfolio-only trade creates no wallet ledger row");

    // ------------------------------------------------------------------
    // Phase 8 — owner Bearer coverage, final readback and no leakage.
    // ------------------------------------------------------------------
    const browserPortfolioRequests = networkRequests.filter((request) => request.url.includes("/api/v1/portfolio"));
    assert.ok(browserPortfolioRequests.length > 0, "the browser actually drove the real portfolio API");
    browserPortfolioRequests.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`, `every browser portfolio request used the real synthetic owner Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal(networkRequests.some((request) => request.url.includes(token)), false, "the token never appears in a browser URL");

    const finalLedger = await ledgerRead("final");
    assert.equal(finalLedger.length, 4, "the final wallet ledger readback holds exactly four settlement rows");
    assert.deepEqual(finalLedger.map((row) => `${row.type}:${row.amount}:${row.included_in_reports}`).sort(), [
      "expense:1000:true",
      "expense:200000:true",
      "expense:2500:true",
      "income:120000:true",
    ].sort(), "the final wallet ledger readback reflects only the two settled trades and their report flags");

    assert.equal(await sessionOwner(), ownerID, "the session survived the whole settlement lifecycle");
    console.log("PASS: real-API portfolio trade-settlement acceptance — owner-scoped fixture, settled buy retried after a lost response with the same key, exact-key receipt replay, settled sell, and no ledger side effect for a portfolio-only trade.");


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
