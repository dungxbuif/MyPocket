// Disposable REAL-API end-to-end proof for web portfolio asset CREATE.
//
// This test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port, then builds and
//    runs the real Go migration binary and the real Go API.
// 2. Creates a synthetic owner through the supported HTTP login only and reads
//    the real backend-owned `GET /api/v1/portfolio/catalog-config` so the only
//    selectable units are the server's catalog units.
// 3. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/portfolio in disposable headless
//    Chromium with the stored synthetic owner session.
// 4. Selects a real backend catalog unit in the real create form and captures
//    the exact browser POST body and Idempotency-Key. The response status is
//    observed from the browser network log, not from a mocked client.
// 5. Re-POSTs the exact captured key/body against the real API and proves the
//    server replays the original receipt (Idempotent-Replayed: true, same asset
//    id/created_at) with exactly one owner asset in the API and in read-only SQL.
// 6. Re-submits the now-duplicate symbol from the UI and proves the real 409
//    keeps the draft, never claims success and appends no asset.
// 7. Proves every browser portfolio request carried the real synthetic owner
//    Bearer token and the token never leaked into a URL.
//
// Product defects are reported as RED assertions; assertions are never
// weakened. If local real-API prerequisites are unavailable, the test throws a
// precise "BLOCKED" message instead of skipping. It never writes to a
// shared/dev/production database and never prints tokens/passwords. The psql
// access is read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/portfolio-asset-create-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>portfolio asset create real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:portfolio-asset-create-real-api'></script></body></html>`;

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

const inputByLabel = (label) => document.querySelector("input[aria-label=" + JSON.stringify(label) + "]");
const selectByLabel = (label) => document.querySelector("select[aria-label=" + JSON.stringify(label) + "]");

window.__h = {
  text() { return document.body.innerText; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  hasInput(label) { return inputByLabel(label) !== null; },
  inputValue(label) {
    const input = inputByLabel(label);
    if (!input) throw new Error("input not found: " + label);
    return input.value;
  },
  setInput(label, value) {
    const input = inputByLabel(label);
    if (!input) throw new Error("input not found: " + label);
    setNativeValue(input, value);
    return input.value;
  },
  hasSelect(label) { return selectByLabel(label) !== null; },
  selectValue(label) {
    const select = selectByLabel(label);
    if (!select) throw new Error("select not found: " + label);
    return select.value;
  },
  selectOptions(label) {
    const select = selectByLabel(label);
    return select ? Array.from(select.options).map((option) => option.value) : [];
  },
  setSelect(label, value) {
    const select = selectByLabel(label);
    if (!select) throw new Error("select not found: " + label);
    setNativeValue(select, value);
    return select.value;
  },
  button(label) {
    const button = Array.from(document.querySelectorAll("button")).find((entry) => (entry.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    return button;
  },
  clickText(label) {
    const button = this.button(label);
    if (button.disabled) return false;
    button.click();
    return true;
  },
  textDisabled(label) { return this.button(label).disabled === true; },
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
    name: "portfolio-asset-create-real-api-harness",
    resolveId(id) {
      if (id === "virtual:portfolio-asset-create-real-api") return "\0virtual:portfolio-asset-create-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:portfolio-asset-create-real-api") return HARNESS_SOURCE;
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

test("real-API portfolio asset CREATE acceptance: browser creates from the real catalog with a stable key, exact-key receipt replay, one owner asset, and duplicate-symbol 409 keeps the draft", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API portfolio asset CREATE E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_pfcreate_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `pfcreate-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const symbol = `AC${Date.now().toString(36).toUpperCase()}`;
  const name = `Tài sản tạo thật ${suffix}`;
  const duplicateName = `Tài sản trùng mã ${suffix}`;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-pfcreate-real-api-"));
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
        SEED_USER_NAME: "Portfolio Asset Create Real API E2E",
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

    const api = async (pathname, { method = "GET", body, headers = {} } = {}) => {
      const response = await httpJson(`${apiOrigin}/api/v1${pathname}`, { method, token, body: body === undefined ? undefined : JSON.stringify(body), headers });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
      return { status: response.status, json, text, headers: response.headers };
    };

    // Read-only psql probes against the disposable database only.
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    };
    const assetRows = () => sqlRows(`SELECT id, symbol, name, coalesce(unit_label, ''), unit_confirmed, price_mode, version FROM portfolio_assets WHERE owner_id = '${ownerID}' ORDER BY created_at, id`);
    const mutationRows = () => sqlRows(`SELECT status, idempotency_key, coalesce(response_json->>'id', '') FROM transaction_mutations WHERE owner_id = '${ownerID}' AND operation = 'portfolio.asset_create' ORDER BY created_at, id`);

    // The real backend-owned catalog supplies the only valid create units.
    const catalogResponse = await api("/portfolio/catalog-config");
    assert.equal(catalogResponse.status, 200, `real catalog-config readback failed with HTTP ${catalogResponse.status}`);
    const catalogUnits = (catalogResponse.json?.data?.asset_types ?? []).flatMap((type) => type.units ?? []);
    assert.ok(catalogUnits.length > 0, "the real backend catalog exposes at least one unit");
    catalogUnits.forEach((unit) => {
      assert.ok(typeof unit.code === "string" && unit.code.trim().length > 0, "every real catalog unit has a code");
      assert.ok(typeof unit.label === "string" && unit.label.trim().length > 0, "every real catalog unit has a label");
    });
    const catalogUnit = catalogUnits[0];
    const unitCode = catalogUnit.code;
    const expectedCatalogOptions = ["", ...catalogUnits.map((unit) => unit.code)].sort();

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-pfcreate-real-api-chrome-"));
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
    const networkResponses = new Map();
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
      if (message.method === "Network.responseReceived") {
        networkResponses.set(message.params.requestId, {
          status: message.params.response.status,
          url: message.params.response.url,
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
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__E2E_SESSION = ${JSON.stringify(session)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
    });

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const hasInput = (label) => evaluate(`window.__h.hasInput(${JSON.stringify(label)})`);
    const inputValue = (label) => evaluate(`window.__h.inputValue(${JSON.stringify(label)})`);
    const setInput = (label, value) => evaluate(`window.__h.setInput(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const selectOptions = (label) => evaluate(`window.__h.selectOptions(${JSON.stringify(label)})`);
    const selectValue = (label) => evaluate(`window.__h.selectValue(${JSON.stringify(label)})`);
    const setSelect = (label, value) => evaluate(`window.__h.setSelect(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const textDisabled = (label) => evaluate(`window.__h.textDisabled(${JSON.stringify(label)})`);
    const consoleEntries = () => evaluate("window.__h.consoleEntries()");

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForText = (needle, label, timeout = 30_000) => waitFor(() => hasText(needle), label, timeout);
    const waitForControlValue = (label, value, timeout = 30_000) => waitFor(async () => (await inputValue(label)) === value, `${label} = ${value}`, timeout);

    const symbolField = "Mã tài sản mới";
    const nameField = "Tên tài sản mới";
    const unitField = "Đơn vị tài sản mới";
    const createButton = "Thêm tài sản";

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
      await waitFor(() => hasInput(symbolField), "the real asset create form", 60_000);
    };

    const portfolioRequestsSince = (mark) => networkRequests.slice(mark).filter((request) => request.url.includes("/api/v1/portfolio"));
    const createPostsSince = (mark) => portfolioRequestsSince(mark).filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/portfolio/assets");
    const responseStatus = (request) => networkResponses.get(request.requestId)?.status;

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap and the real catalog units.
    // ------------------------------------------------------------------
    await navigateToPortfolio();
    assert.equal(await sessionOwner(), ownerID, "the browser stores the real synthetic owner session");
    await waitForText("Danh mục đầu tư", "the authenticated portfolio panel", 60_000);
    await waitFor(async () => (await selectOptions(unitField)).length > 1, "the real backend catalog units in the create select", 30_000);
    const offeredUnits = await selectOptions(unitField);
    assert.deepEqual(offeredUnits.slice().sort(), expectedCatalogOptions, "the create unit picker offers exactly the real backend catalog units");
    assert.equal(await textDisabled(createButton), true, "create stays disabled until a catalog unit is selected");

    // ------------------------------------------------------------------
    // Phase 2 — browser creates from a real backend catalog unit.
    // ------------------------------------------------------------------
    assert.equal(await setInput(symbolField, `  ${symbol}  `), `  ${symbol}  `);
    assert.equal(await setInput(nameField, `  ${name}  `), `  ${name}  `);
    assert.equal(await textDisabled(createButton), true, "symbol/name alone cannot enable create");
    assert.match(await text(), /Chọn một đơn vị từ danh mục/, "the missing catalog unit is explained before submit");
    assert.equal((await createPostsSince(0)).length, 0, "an invalid draft sends no create request");

    assert.equal(await setSelect(unitField, unitCode), unitCode, "the browser selects a real backend catalog unit");
    assert.equal(await textDisabled(createButton), false, "a real catalog unit enables create");

    const createMark = networkRequests.length;
    assert.equal(await clickText(createButton), true, "the owner submits the catalog-first create");
    await waitFor(() => createPostsSince(createMark).length === 1, "the browser create POST", 30_000);
    const createPosts = createPostsSince(createMark);
    assert.equal(createPosts.length, 1, "the browser sends exactly one create POST");
    const createPost = createPosts[0];
    assert.equal(createPost.headers.authorization, `Bearer ${token}`, "the create POST used the real synthetic owner Bearer");
    const createKey = createPost.headers["idempotency-key"];
    assert.ok(typeof createKey === "string" && createKey.length > 0, "the create POST carried one stable non-empty Idempotency-Key");
    const createBodyText = createPost.postData;
    assert.ok(typeof createBodyText === "string" && createBodyText.length > 0, "the browser create POST carried a JSON body");
    assert.deepEqual(JSON.parse(createBodyText), { symbol, name, unit_label: unitCode }, "the captured create body is the trimmed symbol/name plus the real catalog unit");

    await waitForText(symbol, "the created asset card after success", 30_000);
    await waitForControlValue(symbolField, "", 30_000);
    await waitFor(async () => responseStatus(createPost) === 201, "the real create POST to answer HTTP 201", 30_000);

    // ------------------------------------------------------------------
    // Phase 3 — owner-scoped API readback: exactly one asset with the
    // captured catalog unit.
    // ------------------------------------------------------------------
    const assetsResponse = await api("/portfolio/assets");
    assert.equal(assetsResponse.status, 200, `owner asset readback failed with HTTP ${assetsResponse.status}`);
    const assets = assetsResponse.json.data;
    assert.equal(assets.length, 1, "the owner API exposes exactly one portfolio asset");
    const created = assets[0];
    assert.equal(created.owner_id, ownerID, "the created asset is owner-scoped");
    assert.equal(created.symbol, symbol);
    assert.equal(created.name, name);
    assert.equal(created.unit_label, unitCode, "the API readback keeps the real catalog unit");
    assert.equal(created.unit_confirmed, true);
    assert.equal(created.price_mode, "manual");
    assert.equal(created.version, 1);

    // ------------------------------------------------------------------
    // Phase 4 — read-only SQL: exactly one owner asset row.
    // ------------------------------------------------------------------
    const createdAssetRows = await assetRows();
    assert.equal(createdAssetRows.length, 1, "the disposable database holds exactly one owner asset");
    const [dbID, dbSymbol, dbName, dbUnit, dbConfirmed, dbPriceMode, dbVersion] = createdAssetRows[0].split("|");
    assert.equal(dbID, created.id, "the API asset id maps to the single database row");
    assert.equal(dbSymbol, symbol);
    assert.equal(dbName, name);
    assert.equal(dbUnit, unitCode);
    assert.equal(dbConfirmed, "t", "the created unit is confirmed");
    assert.equal(dbPriceMode, "manual", "manual pricing is the default");
    assert.equal(dbVersion, "1", "a new asset starts at version 1");

    // ------------------------------------------------------------------
    // Phase 5 — re-POST the exact captured key/body: the receipt replays.
    // ------------------------------------------------------------------
    const replayResponse = await fetch(`${apiOrigin}/api/v1/portfolio/assets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Idempotency-Key": createKey,
      },
      body: createBodyText,
    });
    const replayBody = await replayResponse.json().catch(() => null);
    assert.equal(replayResponse.status, 200, `the exact key/body replay answers HTTP 200 (got ${replayResponse.status})`);
    assert.equal(replayResponse.headers.get("idempotent-replayed"), "true", "the server marked the exact-key replay as an idempotent replay");
    assert.equal(replayBody?.data?.id, created.id, "the replay returned the original asset receipt");
    assert.equal(Date.parse(replayBody?.data?.created_at), Date.parse(created.created_at), "the replay returned the original receipt timestamp");
    assert.equal(replayBody?.data?.symbol, symbol);
    assert.equal(replayBody?.data?.name, name);
    assert.equal(replayBody?.data?.unit_label, unitCode);
    assert.equal((await assetRows()).length, 1, "the exact key/body replay appended no second asset");
    const receipts = await mutationRows();
    assert.equal(receipts.length, 1, "exactly one completed asset-create receipt exists for the owner");
    const [receiptStatus, receiptKey, receiptAssetID] = receipts[0].split("|");
    assert.equal(receiptStatus, "completed");
    assert.equal(receiptKey, createKey, "the stored receipt belongs to the captured Idempotency-Key");
    assert.equal(receiptAssetID, created.id, "the stored receipt is the original asset");

    // ------------------------------------------------------------------
    // Phase 6 — the real 409 keeps the duplicate draft instead of claiming
    // success.
    // ------------------------------------------------------------------
    const duplicateMark = networkRequests.length;
    assert.equal(await setInput(symbolField, symbol), symbol);
    assert.equal(await setInput(nameField, duplicateName), duplicateName);
    assert.equal(await setSelect(unitField, unitCode), unitCode);
    assert.equal(await textDisabled(createButton), false, "the duplicate draft is ready to submit");
    assert.equal(await clickText(createButton), true, "the owner submits the duplicate symbol");
    await waitFor(() => createPostsSince(duplicateMark).length === 1, "the duplicate create POST", 30_000);
    const duplicatePosts = createPostsSince(duplicateMark);
    assert.equal(duplicatePosts.length, 1, "the duplicate attempt sends exactly one create POST");
    const duplicatePost = duplicatePosts[0];
    assert.equal(duplicatePost.headers.authorization, `Bearer ${token}`, "the duplicate attempt used the real synthetic owner Bearer");
    assert.deepEqual(JSON.parse(duplicatePost.postData), { symbol, name: duplicateName, unit_label: unitCode }, "the duplicate attempt sends the exact edited body");
    await waitFor(async () => responseStatus(duplicatePost) === 409, "the real duplicate POST to answer HTTP 409", 30_000);
    await waitForText("đã tồn tại", "the duplicate-symbol refusal", 30_000);
    assert.match(await text(), /409/, "the refusal carries the real server status");
    assert.equal(await inputValue(symbolField), symbol, "the real 409 keeps the symbol draft");
    assert.equal(await inputValue(nameField), duplicateName, "the real 409 keeps the name draft");
    assert.equal(await selectValue(unitField), unitCode, "the real 409 keeps the selected catalog unit");
    assert.equal((await text()).includes("Không nhận được phản hồi chắc chắn"), false, "a definitive 409 is never reported as an ambiguous result");

    const assetsAfterDuplicate = await api("/portfolio/assets");
    assert.equal(assetsAfterDuplicate.status, 200, `owner asset readback after the 409 failed with HTTP ${assetsAfterDuplicate.status}`);
    assert.equal(assetsAfterDuplicate.json.data.length, 1, "the real 409 appended no owner asset");
    assert.equal((await assetRows()).length, 1, "the real 409 appended no database asset row");

    // ------------------------------------------------------------------
    // Phase 7 — owner Bearer coverage, no token leakage and the session.
    // ------------------------------------------------------------------
    const browserPortfolioRequests = networkRequests.filter((request) => request.url.includes("/api/v1/portfolio"));
    assert.ok(browserPortfolioRequests.length > 0, "the browser actually drove the real portfolio API");
    browserPortfolioRequests.forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`, `every browser portfolio request used the real synthetic owner Bearer (${request.method} ${pathnameOf(request.url)})`);
    });
    assert.equal(networkRequests.some((request) => request.url.includes(token)), false, "the token never appears in a browser URL");
    assert.equal(await sessionOwner(), ownerID, "the session survived the whole create lifecycle");

    console.log("PASS: real-API portfolio asset CREATE acceptance — browser created from the real backend catalog with one stable key, exact-key receipt replay returned the original asset, exactly one owner asset exists in the API and database, and the duplicate-symbol 409 kept the draft.");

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
