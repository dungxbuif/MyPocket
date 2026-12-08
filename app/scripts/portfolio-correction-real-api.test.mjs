// Disposable REAL-API end-to-end proof for the web portfolio trade correction.
//
// Unlike the focused portfolio-correction Chromium tests, this test does not
// stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates a synthetic owner fixture (asset + initial trade WITHOUT any
//    wallet settlement) through the supported portfolio API only.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives
//    the real root React route at /account/portfolio in disposable headless
//    Chromium with the stored synthetic owner session.
// 4. Opens the replacement "Sửa giao dịch" editor, previews the correction
//    and proves the preview is strictly read-only: asset version, projected
//    position and the portfolio_trade_revisions count are all unchanged, and
//    the preview POST carried no Idempotency-Key.
// 5. Confirms the immutable replace with the panel's one stable
//    Idempotency-Key, then proves via API readback plus read-only psql checks
//    that the asset version advanced exactly once, the position and history
//    project the replacement, exactly ONE revision row exists and the
//    immutable source trade row in portfolio_trades is untouched.
// 6. Re-POSTs the exact captured key/body and verifies the server replays the
//    original receipt (X-Idempotent-Replay: true, same revision id, no second
//    revision, no further version advance).
// 7. Reloads the route and repeats the proof for a "Hủy giao dịch" (void)
//    correction with its own stable key, its own receipt replay, a projected
//    empty position/history and a second — and only second — revision.
// 8. Proves there is no wallet ledger side effect: /api/v1/transactions stays
//    empty and the owner-scoped transactions table stays at zero rows across
//    every correction, preview and replay.
// 9. Proves every browser portfolio request used the real synthetic owner
//    Bearer token and the token never leaked into a URL.
//
// Product defects are reported as RED assertions; assertions are never
// weakened. If local real-API prerequisites are unavailable, the test throws a
// precise "BLOCKED" message instead of skipping. It never writes to a
// shared/dev/production database and never prints tokens/passwords. The psql
// access is read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/portfolio-correction-real-api.test.mjs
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

// "YYYY-MM-DD" for an instant in the account timezone, mirroring the shared
// dateKeyAt contract used by the panel's source-field prefill.
const dateKeyAt = (instant, timezone) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(instant));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>portfolio correction real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-correction-real-api'></script></body></html>`;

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

const dialogFieldControl = (labelStart) => {
  const root = activeDialog();
  if (!root) throw new Error("correction dialog is not open");
  const label = Array.from(root.querySelectorAll("label")).find((entry) => (entry.textContent || "").trim().indexOf(labelStart) === 0);
  return label ? label.querySelector("select,input,textarea") : null;
};

window.__h = {
  text() { return document.body.innerText; },
  dialogTitle() {
    const sheet = activeDialog();
    return sheet ? sheet.getAttribute("aria-label") || "" : "";
  },
  dialogOpen() { return !!activeDialog(); },
  dialogText() { const sheet = activeDialog(); return sheet ? sheet.innerText : ""; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  setDialogControl(labelStart, value) {
    const control = dialogFieldControl(labelStart);
    if (!control) throw new Error("form field not found in correction dialog: " + labelStart);
    setNativeValue(control, value);
    return control.value;
  },
  dialogControlValue(labelStart) {
    const control = dialogFieldControl(labelStart);
    return control ? control.value : null;
  },
  dialogControlDisabled(labelStart) {
    const control = dialogFieldControl(labelStart);
    return control ? control.disabled === true : null;
  },
  dialogButton(label) {
    const root = activeDialog();
    if (!root) throw new Error("correction dialog is not open");
    const button = Array.from(root.querySelectorAll("button")).find((entry) => (entry.textContent || "").trim() === label);
    if (!button) throw new Error("dialog button not found: " + label);
    return button;
  },
  clickDialogButton(label) {
    const button = this.dialogButton(label);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  dialogButtonDisabled(label) { return this.dialogButton(label).disabled === true; },
  openCorrection(tradeID, operation) {
    const label = (operation === "void" ? "Hủy giao dịch " : "Sửa giao dịch ") + tradeID;
    const button = document.querySelector("button[aria-label=" + JSON.stringify(label) + "]");
    if (!button) throw new Error("row action not found: " + label);
    if (button.disabled) throw new Error("row action is disabled: " + label);
    button.click();
    return true;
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
    name: "portfolio-correction-real-api-harness",
    resolveId(id) {
      if (id === "virtual:portfolio-correction-real-api") return "\0virtual:portfolio-correction-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:portfolio-correction-real-api") return HARNESS_SOURCE;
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

test("real-API portfolio trade-correction browser acceptance: read-only preview, immutable replace + void with one stable key each, receipt replay, no wallet side effect", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API portfolio-correction E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_pfcorr_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `pfcorr-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const assetSymbol = `VNS${Date.now().toString(36).toUpperCase()}`;
  const assetName = `Tài sản sửa giao dịch ${suffix}`;
  const replaceReason = `Sửa khối lượng ghi nhận ${suffix}`;
  const voidReason = `Ghi nhầm giao dịch ${suffix}`;
  const sourceQuantity = "2";
  const correctedQuantity = "6";
  const unitPrice = 50_000;
  const sourceFee = 1_000;
  const occurredAt = "2026-12-01T00:00:00Z";
  const costBefore = Number(sourceQuantity) * unitPrice + sourceFee; // 101000
  const costAfter = Number(correctedQuantity) * unitPrice + sourceFee; // 301000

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-pfcorr-real-api-"));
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
        SEED_USER_NAME: "Portfolio Correction Real API E2E",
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
      return { status: response.status, json, text };
    };

    // Read-only, owner-scoped psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    };
    const revisionRows = () => sqlRows(`SELECT id, revision, operation FROM portfolio_trade_revisions WHERE owner_id = '${ownerID}' AND asset_id = '${assetID}' ORDER BY revision`);
    const ledgerRow = () => sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = '${ownerID}'`).then((rows) => Number(rows[0] ?? "error"));
    const sourceTradeRow = () => sqlRows(`SELECT side, quantity_scaled, unit_price, fee, occurred_at, note FROM portfolio_trades WHERE owner_id = '${ownerID}' AND id = '${tradeID}'`).then((rows) => rows[0] ?? null);

    // Synthetic owner fixture: asset + initial trade, both via the supported
    // portfolio API. The trade deliberately carries no wallet settlement, so a
    // correction must never be able to touch the wallet ledger.
    const assetResponse = await api("/portfolio/assets", { method: "POST", body: { symbol: assetSymbol, name: assetName } });
    assert.equal(assetResponse.status, 201, `synthetic portfolio asset creation failed with HTTP ${assetResponse.status}`);
    const asset = assetResponse.json.data;
    const assetID = asset.id;
    assert.equal(asset.owner_id, ownerID);
    assert.ok(typeof asset.version === "number" && asset.version >= 1, "the created asset exposes an optimistic version");

    const tradeResponse = await api(`/portfolio/assets/${assetID}/trades`, {
      method: "POST",
      body: { side: "buy", quantity: sourceQuantity, unit_price: unitPrice, fee: sourceFee, occurred_at: occurredAt },
    });
    assert.equal(tradeResponse.status, 201, `synthetic portfolio trade creation failed with HTTP ${tradeResponse.status}`);
    const trade = tradeResponse.json.data;
    const tradeID = trade.id;
    assert.equal(trade.owner_id, ownerID);
    assert.equal(trade.asset_id, assetID);
    assert.equal(trade.side, "buy");
    assert.equal(trade.quantity, sourceQuantity);
    assert.equal(trade.unit_price, unitPrice);
    assert.equal(trade.fee, sourceFee);

    const ledgerRead = async (label) => {
      const response = await api("/transactions");
      assert.equal(response.status, 200, `wallet ledger readback failed at ${label} with HTTP ${response.status}`);
      return response.json.data;
    };
    assert.equal((await ledgerRead("fixture setup")).length, 0, "the disposable database starts with an empty wallet ledger");

    const readSummary = async (label) => {
      const response = await api("/portfolio/summary");
      assert.equal(response.status, 200, `portfolio summary readback failed at ${label} with HTTP ${response.status}`);
      return response.json.data;
    };
    const readTrades = async (label) => {
      const response = await api(`/portfolio/assets/${assetID}/trades`);
      assert.equal(response.status, 200, `trade history readback failed at ${label} with HTTP ${response.status}`);
      return response.json.data;
    };
    const positionOf = (summary) => summary.positions.find((position) => position.asset_id === assetID);

    const initialSummary = await readSummary("fixture setup");
    const initialAsset = initialSummary.assets.find((entry) => entry.id === assetID);
    const version0 = initialAsset.version;
    assert.ok(Number.isInteger(version0) && version0 >= 1, "the summary exposes the created asset version");
    const initialPosition = positionOf(initialSummary);
    assert.equal(initialPosition.quantity, sourceQuantity, "the initial position projects the source quantity");
    assert.equal(initialPosition.cost_basis, costBefore, "the initial position projects the source cost basis");
    const sourceTrades = await readTrades("fixture setup");
    assert.equal(sourceTrades.length, 1, "the source history has exactly one immutable trade");
    const sourceOccurredAt = sourceTrades[0].occurred_at;
    assert.equal(await ledgerRow(), 0, "the owner has no wallet ledger rows before any correction");
    const sourceRowSnapshot = await sourceTradeRow();
    assert.ok(sourceRowSnapshot, "the immutable source trade row exists in the disposable database");
    assert.equal((await revisionRows()).length, 0, "no correction revision exists before the browser flow");
    const expectedSourceDateKey = dateKeyAt(sourceOccurredAt, accountTimezone);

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-pfcorr-real-api-chrome-"));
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
    const dialogTitle = () => evaluate("window.__h.dialogTitle()");
    const dialogText = () => evaluate("window.__h.dialogText()");
    const dialogOpen = () => evaluate("window.__h.dialogOpen()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialogTitle = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} editor dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => !(await dialogOpen()), "the correction editor to close", 20_000);
    const waitForDialogText = (needle, label, timeout = 30_000) => waitFor(async () => (await dialogText()).includes(needle), label, timeout);
    const waitForText = (needle, label, timeout = 30_000) => waitFor(() => hasText(needle), label, timeout);

    const openCorrection = (operation) => evaluate(`window.__h.openCorrection(${JSON.stringify(tradeID)}, ${JSON.stringify(operation)})`);
    const clickDialogButton = (label) => evaluate(`window.__h.clickDialogButton(${JSON.stringify(label)})`);
    const dialogButtonDisabled = (label) => evaluate(`window.__h.dialogButtonDisabled(${JSON.stringify(label)})`);
    const setDialogControl = (label, value) => evaluate(`window.__h.setDialogControl(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const dialogControlValue = (label) => evaluate(`window.__h.dialogControlValue(${JSON.stringify(label)})`);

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
    const previewPath = `/api/v1/portfolio/assets/${assetID}/trade-corrections/preview`;
    const commitPath = `/api/v1/portfolio/assets/${assetID}/trade-corrections`;
    const postsTo = (list, pathname) => list.filter((request) => request.method === "POST" && pathnameOf(request.url) === pathname);

    // Re-POST the exact captured key/body against the real API and expect the
    // stored receipt to be replayed instead of a second revision being written.
    const replayCommit = async (key, bodyText) => {
      const response = await fetch(`${apiOrigin}${commitPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": key,
        },
        body: bodyText,
      });
      const json = await response.json().catch(() => null);
      return { status: response.status, replayHeader: response.headers.get("x-idempotent-replay"), json };
    };

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap at the portfolio route.
    // ------------------------------------------------------------------
    await navigateToPortfolio();
    assert.equal(await sessionOwner(), ownerID, "the browser stores the real synthetic owner session");
    await waitForText(assetSymbol, "the synthetic asset row", 30_000);
    await waitForText("Mua 2", "the initial trade history row", 30_000);
    assert.ok((await text()).includes("1 giao dịch"), "the history row count renders one trade");
    assert.ok((await text()).includes("Đơn giá 50.000 đ · Phí 1.000 đ"), "the source row renders its immutable fields");

    // ------------------------------------------------------------------
    // Phase 2 — open the replace editor; immutable source fields prefill.
    // ------------------------------------------------------------------
    await openCorrection("replace");
    await waitForDialogTitle("Sửa giao dịch");
    assert.equal(await dialogControlValue("Loại"), "buy", "the source side prefills the editor");
    assert.equal(await dialogControlValue("Khối lượng"), sourceQuantity, "the source quantity prefills the editor");
    assert.equal(await dialogControlValue("Giá đơn vị"), String(unitPrice), "the source unit price prefills the editor");
    assert.equal(await dialogControlValue("Phí"), String(sourceFee), "the source fee prefills the editor");
    assert.equal(await dialogControlValue("Ngày"), expectedSourceDateKey, "the source date prefills in the authenticated account timezone");
    assert.equal(await dialogButtonDisabled("Xác nhận sửa"), true, "confirmation is impossible before a review");

    await setDialogControl("Lý do", replaceReason);
    await setDialogControl("Khối lượng", correctedQuantity);

    // ------------------------------------------------------------------
    // Phase 3 — preview is strictly read-only.
    // ------------------------------------------------------------------
    const previewMark = networkRequests.length;
    assert.equal(await clickDialogButton("Xem thay đổi"), true);
    await waitForDialogText("Xem trước thay đổi", "the reviewed position delta");
    let review = await dialogText();
    assert.ok(review.includes(`${sourceQuantity} → ${correctedQuantity}`), "the review shows before/after quantity");
    assert.ok(review.includes(`+${Number(correctedQuantity) - Number(sourceQuantity)}`), "the review shows the quantity delta");
    assert.ok(review.includes(`${costBefore.toLocaleString("vi-VN")} đ → ${costAfter.toLocaleString("vi-VN")} đ`), "the review shows before/after cost basis");
    assert.ok(review.includes(`+${(costAfter - costBefore).toLocaleString("vi-VN")} đ`), "the review shows the cost delta");
    assert.ok(review.includes(`Phiên bản danh mục: ${version0} → ${version0}`), "the real preview reports the current asset version, not a written one");
    assert.equal(await dialogButtonDisabled("Xác nhận sửa"), false, "confirmation unlocks after the read-only review");

    const replacePreviewRequests = postsTo(portfolioRequestsSince(previewMark), previewPath);
    assert.equal(replacePreviewRequests.length, 1, "preview issued exactly one read-only POST");
    const replacePreviewRequest = replacePreviewRequests[0];
    assert.equal(replacePreviewRequest.headers.authorization, `Bearer ${token}`, "the preview used the real owner Bearer");
    assert.equal(replacePreviewRequest.headers["idempotency-key"], undefined, "the read-only preview reserved no idempotency receipt");
    const replacePreviewBody = JSON.parse(replacePreviewRequest.postData);
    assert.deepEqual(replacePreviewBody, {
      source_trade_id: tradeID,
      expected_asset_version: version0,
      operation: "replace",
      reason: replaceReason,
      replacement: { side: "buy", quantity: correctedQuantity, unit_price: unitPrice, fee: sourceFee, occurred_at: sourceOccurredAt },
    }, "the preview sends the source id, current asset version, operation, reason and explicit replacement fields");
    assert.equal(postsTo(portfolioRequestsSince(previewMark), commitPath).length, 0, "the review wrote no correction before confirmation");

    // Read-only proof: API readback and read-only psql checks are unchanged.
    const afterPreviewSummary = await readSummary("after preview");
    assert.equal(afterPreviewSummary.assets.find((entry) => entry.id === assetID).version, version0, "the preview did not advance the asset version");
    const afterPreviewPosition = positionOf(afterPreviewSummary);
    assert.equal(afterPreviewPosition.quantity, sourceQuantity, "the preview did not change the projected quantity");
    assert.equal(afterPreviewPosition.cost_basis, costBefore, "the preview did not change the projected cost basis");
    assert.equal((await revisionRows()).length, 0, "the preview created no revision row");
    assert.deepEqual(await sourceTradeRow(), sourceRowSnapshot, "the preview did not rewrite the immutable source trade row");
    assert.equal(await ledgerRow(), 0, "the preview created no wallet ledger row");

    // ------------------------------------------------------------------
    // Phase 4 — confirm the immutable replace with one stable key.
    // ------------------------------------------------------------------
    const commitMark = networkRequests.length;
    assert.equal(await clickDialogButton("Xác nhận sửa"), true);
    await waitForDialogClosed();
    await waitForText(`Mua ${correctedQuantity}`, "the corrected history row after readback");

    const replaceCommitRequests = postsTo(portfolioRequestsSince(commitMark), commitPath);
    assert.equal(replaceCommitRequests.length, 1, "the browser issued exactly one commit POST");
    const replaceCommitRequest = replaceCommitRequests[0];
    const replaceKey = replaceCommitRequest.headers["idempotency-key"];
    assert.ok(typeof replaceKey === "string" && replaceKey.length > 0, "the commit carried one stable non-empty Idempotency-Key");
    assert.equal(replaceCommitRequest.headers.authorization, `Bearer ${token}`, "the commit used the real owner Bearer");
    const replaceCommitBody = JSON.parse(replaceCommitRequest.postData);
    assert.deepEqual(replaceCommitBody, replacePreviewBody, "the commit repeats the exact reviewed body");

    const afterReplaceSummary = await readSummary("after replace");
    const afterReplaceAsset = afterReplaceSummary.assets.find((entry) => entry.id === assetID);
    assert.equal(afterReplaceAsset.version, version0 + 1, "the committed replace advanced the asset version exactly once");
    const afterReplacePosition = positionOf(afterReplaceSummary);
    assert.equal(afterReplacePosition.quantity, correctedQuantity, "the API projects the replacement quantity");
    assert.equal(afterReplacePosition.cost_basis, costAfter, "the API projects the replacement cost basis");

    const projectedTrades = await readTrades("after replace");
    assert.equal(projectedTrades.length, 1, "the projected history still has exactly one trade");
    assert.equal(projectedTrades[0].id, tradeID, "the projection keeps the immutable source trade identity");
    assert.equal(projectedTrades[0].side, "buy");
    assert.equal(projectedTrades[0].quantity, correctedQuantity, "the projected history reads back the replacement quantity");
    assert.equal(projectedTrades[0].unit_price, unitPrice);
    assert.equal(projectedTrades[0].fee, sourceFee);
    assert.equal(Date.parse(projectedTrades[0].occurred_at), Date.parse(sourceOccurredAt), "the unchanged reviewed date kept the original instant verbatim (the projector renders it as UTC)");

    const replaceRevisions = await revisionRows();
    assert.equal(replaceRevisions.length, 1, "the committed replace wrote exactly one revision");
    assert.equal(replaceRevisions[0].split("|")[1], "1", "the revision is the first for the source trade");
    assert.equal(replaceRevisions[0].split("|")[2], "replace", "the revision records the replace operation");
    const replaceRevisionID = replaceRevisions[0].split("|")[0];
    assert.deepEqual(await sourceTradeRow(), sourceRowSnapshot, "the replace revision never rewrote the immutable source trade row");
    assert.equal(await ledgerRow(), 0, "the replace correction created no wallet ledger row");
    assert.equal((await ledgerRead("after replace")).length, 0, "the wallet ledger API reads back empty after the replace");

    // ------------------------------------------------------------------
    // Phase 5 — retry the exact key/body: the receipt replays, nothing new.
    // ------------------------------------------------------------------
    const replaceReplay = await replayCommit(replaceKey, replaceCommitRequest.postData);
    assert.equal(replaceReplay.status, 200, `the exact key/body retry replays with HTTP 200 (got ${replaceReplay.status})`);
    assert.equal(replaceReplay.replayHeader, "true", "the server marked the retry as an idempotent replay");
    assert.equal(replaceReplay.json?.data?.revision_id, replaceRevisionID, "the replay returned the original revision receipt");
    assert.equal(replaceReplay.json?.data?.asset_version, version0 + 1, "the replay did not advance the asset version again");
    assert.equal((await revisionRows()).length, 1, "the exact key/body retry appended no second revision");
    const afterReplaceReplaySummary = await readSummary("after replace replay");
    assert.equal(afterReplaceReplaySummary.assets.find((entry) => entry.id === assetID).version, version0 + 1, "the replay left the asset version unchanged");
    assert.equal(positionOf(afterReplaceReplaySummary).quantity, correctedQuantity, "the replay left the projected quantity unchanged");
    assert.deepEqual(await sourceTradeRow(), sourceRowSnapshot, "the replay never rewrote the immutable source trade row");

    // ------------------------------------------------------------------
    // Phase 6 — full route reload, then an immutable void correction.
    // ------------------------------------------------------------------
    await navigateToPortfolio();
    await waitForText(`Mua ${correctedQuantity}`, "the corrected row persists after a full page reload", 30_000);

    await openCorrection("void");
    await waitForDialogTitle("Hủy giao dịch");
    assert.equal(await dialogControlValue("Khối lượng"), null, "the void editor exposes no replacement fields");
    assert.equal(await dialogButtonDisabled("Xem thay đổi"), true, "the void review requires a reason");
    assert.equal(await dialogButtonDisabled("Xác nhận sửa"), true, "void confirmation is impossible before a review");

    await setDialogControl("Lý do", voidReason);
    const voidPreviewMark = networkRequests.length;
    assert.equal(await clickDialogButton("Xem thay đổi"), true);
    await waitForDialogText("Xem trước thay đổi", "the void position delta");
    review = await dialogText();
    assert.ok(review.includes(`${correctedQuantity} → 0`), "the void review shows the quantity removal");
    assert.ok(review.includes(`-${correctedQuantity}`), "the void review shows the negative quantity delta");
    assert.ok(review.includes(`${costAfter.toLocaleString("vi-VN")} đ → 0 đ`), "the void review shows the cost-basis removal");
    assert.ok(review.includes(`-${costAfter.toLocaleString("vi-VN")} đ`), "the void review shows the negative cost delta");

    const voidPreviewRequests = postsTo(portfolioRequestsSince(voidPreviewMark), previewPath);
    assert.equal(voidPreviewRequests.length, 1, "the void preview issued exactly one read-only POST");
    assert.equal(voidPreviewRequests[0].headers["idempotency-key"], undefined, "the void preview reserved no idempotency receipt");
    const voidPreviewBody = JSON.parse(voidPreviewRequests[0].postData);
    assert.deepEqual(voidPreviewBody, {
      source_trade_id: tradeID,
      expected_asset_version: version0 + 1,
      operation: "void",
      reason: voidReason,
    }, "the void preview sends no replacement fields and the reloaded asset version");
    assert.equal("replacement" in voidPreviewBody, false, "the void body must not encode an implicit reversal replacement");

    const voidCommitMark = networkRequests.length;
    assert.equal(await clickDialogButton("Xác nhận sửa"), true);
    await waitForDialogClosed();
    await waitForText("Chưa có giao dịch.", "the projected history emptied after void");

    const voidCommitRequests = postsTo(portfolioRequestsSince(voidCommitMark), commitPath);
    assert.equal(voidCommitRequests.length, 1, "the browser issued exactly one void commit POST");
    const voidCommitRequest = voidCommitRequests[0];
    const voidKey = voidCommitRequest.headers["idempotency-key"];
    assert.ok(typeof voidKey === "string" && voidKey.length > 0, "the void commit carried one stable non-empty Idempotency-Key");
    assert.notEqual(voidKey, replaceKey, "the void confirmation used its own retry identity");
    assert.equal(voidCommitRequest.headers.authorization, `Bearer ${token}`, "the void commit used the real owner Bearer");
    assert.deepEqual(JSON.parse(voidCommitRequest.postData), voidPreviewBody, "the void commit repeats the reviewed body verbatim");

    const afterVoidSummary = await readSummary("after void");
    assert.equal(afterVoidSummary.assets.find((entry) => entry.id === assetID).version, version0 + 2, "the committed void advanced the asset version exactly once");
    const afterVoidPosition = positionOf(afterVoidSummary);
    assert.equal(afterVoidPosition.quantity, "0", "the API projects the voided quantity");
    assert.equal(afterVoidPosition.cost_basis, 0, "the API projects the voided cost basis");
    assert.equal((await readTrades("after void")).length, 0, "the projected history no longer contains the voided trade");

    const voidRevisions = await revisionRows();
    assert.equal(voidRevisions.length, 2, "the void correction appended exactly one more revision");
    assert.equal(voidRevisions[1].split("|")[1], "2", "the void revision is the second for the source trade");
    assert.equal(voidRevisions[1].split("|")[2], "void", "the void revision records the void operation");
    const voidRevisionID = voidRevisions[1].split("|")[0];
    assert.deepEqual(await sourceTradeRow(), sourceRowSnapshot, "the void revision never removed or rewrote the immutable source trade row");
    assert.equal(await ledgerRow(), 0, "the void correction created no wallet ledger row");
    assert.equal((await ledgerRead("after void")).length, 0, "the wallet ledger API reads back empty after the void");

    // ------------------------------------------------------------------
    // Phase 7 — retry the exact void key/body: the receipt replays again.
    // ------------------------------------------------------------------
    const voidReplay = await replayCommit(voidKey, voidCommitRequest.postData);
    assert.equal(voidReplay.status, 200, `the exact void key/body retry replays with HTTP 200 (got ${voidReplay.status})`);
    assert.equal(voidReplay.replayHeader, "true", "the server marked the void retry as an idempotent replay");
    assert.equal(voidReplay.json?.data?.revision_id, voidRevisionID, "the void replay returned the original void receipt");
    assert.equal(voidReplay.json?.data?.asset_version, version0 + 2, "the void replay did not advance the asset version again");
    assert.equal((await revisionRows()).length, 2, "the void retry appended no third revision");

    // ------------------------------------------------------------------
    // Phase 8 — owner Bearer coverage and final no-side-effect proof.
    // ------------------------------------------------------------------
    const browserPortfolioRequests = networkRequests.filter((request) => request.url.includes("/api/v1/portfolio"));
    assert.ok(browserPortfolioRequests.length > 0, "the browser actually drove the real portfolio API");
    browserPortfolioRequests.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`, `every browser portfolio request used the real synthetic owner Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal(networkRequests.some((request) => request.url.includes(token)), false, "the token never appears in a browser URL");
    assert.equal(await sessionOwner(), ownerID, "the session survived the whole correction lifecycle");

    const finalSummary = await readSummary("final");
    assert.equal(finalSummary.assets.find((entry) => entry.id === assetID).version, version0 + 2, "the final readback keeps exactly two committed revisions");
    assert.equal(await ledgerRow(), 0, "no wallet ledger row was ever created by any correction, preview or replay");
    assert.equal((await ledgerRead("final")).length, 0, "the final wallet ledger readback is empty");

    console.log("PASS: real-API portfolio trade-correction acceptance — read-only preview, immutable replace then void with one stable key each, exact-key receipt replays, no second revision and no wallet ledger side effect.");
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


