// Disposable REAL-API end-to-end proof for the web recurring panel.
//
// Unlike the focused recurring Chromium tests, this test does not stub HTTP. It:
// 1. Creates a uniquely named disposable PostgreSQL database on 127.0.0.1:5432
//    plus a disposable Redis on an ephemeral loopback port.
// 2. Builds and runs the real Go migration binary and the real Go API.
// 3. Creates synthetic owner/wallet/category fixtures through the supported API.
// 4. Serves the real app through Vite (real proxy to the Go API) and drives the
//    real root React route at /account/recurring in disposable headless Chromium.
// 5. Creates a schedule through the editor controls, reloads the route and reads
//    it back, edits name + interval and pauses then reads back, resumes with a
//    yearly frequency and a due timestamp slightly in the past, clicks
//    "Chạy đến hạn", and verifies exactly one generated ledger row via the API.
// 6. Clicks run-due again and proves no duplicate ledger row is created.
// 7. Deletes the schedule through the row control and confirms the list is empty
//    while the generated transaction remains.
//
// Product defects are reported as RED assertions; assertions are never weakened.
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords.
//
// Run from the app directory:
//   node --test scripts/recurring-real-api.test.mjs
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

// Local wall-clock "YYYY-MM-DDTHH:mm" for the account timezone, offset into the
// past. Truncating to the minute keeps the due instant safely in the past.
const localDateTimeMinutesAgo = (timezone, minutes) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(Date.now() - minutes * 60_000));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>recurring real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:recurring-real-api'></script></body></html>`;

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

const fieldFor = (labelText) => {
  const sheet = activeDialog();
  if (!sheet) throw new Error("editor dialog is not open");
  const labels = Array.prototype.slice.call(sheet.querySelectorAll("label"));
  const match = labels.find((label) => {
    const heading = label.firstElementChild;
    return (heading ? heading.textContent : label.textContent || "").trim() === labelText;
  });
  if (!match) throw new Error("form field not found: " + labelText);
  return match;
};

const ariaInput = (label, scope) => {
  const root = scope || activeDialog() || document;
  const input = root.querySelector('input[aria-label=' + JSON.stringify(label) + '], textarea[aria-label=' + JSON.stringify(label) + ']');
  if (!input) throw new Error("input not found: " + label);
  return input;
};

const listRow = (name) => {
  const sections = Array.prototype.slice.call(document.querySelectorAll("section"));
  return sections.find((section) => !section.closest('[role="dialog"]') && (section.innerText || "").includes(name)) || null;
};

window.__h = {
  text() { return document.body.innerText; },
  dialogTitle() {
    const sheet = activeDialog();
    return sheet ? sheet.getAttribute("aria-label") || "" : "";
  },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  clickText(label) {
    const button = Array.prototype.slice.call(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickRowAction(name, label) {
    const row = listRow(name);
    if (!row) throw new Error("row not found: " + name);
    const button = Array.prototype.slice.call(row.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    if (!button) throw new Error("row action not found: " + label + " in " + name);
    button.click();
    return true;
  },
  rowExists(name) { return !!listRow(name); },
  rowText(name) { const row = listRow(name); return row ? row.innerText || "" : ""; },
  buttonState(label) {
    const button = Array.prototype.slice.call(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
    return button ? { text: (button.textContent || "").trim(), disabled: button.disabled === true, busy: button.getAttribute("aria-busy") } : null;
  },
  setAria(label, value) { const input = ariaInput(label); setNativeValue(input, value); return input.value; },
  ariaValue(label) { return ariaInput(label).value; },
  setFieldInput(label, value) {
    const control = fieldFor(label).querySelector("input, textarea");
    if (!control) throw new Error("field input not found: " + label);
    setNativeValue(control, value);
    return control.value;
  },
  fieldInputValue(label) {
    const control = fieldFor(label).querySelector("input, textarea");
    if (!control) throw new Error("field input not found: " + label);
    return control.value;
  },
  fieldOptions(label) {
    const select = fieldFor(label).querySelector("select");
    if (!select) throw new Error("field select not found: " + label);
    return Array.prototype.map.call(select.options, (option) => (option.textContent || "").trim());
  },
  setFieldSelect(label, optionText) {
    const select = fieldFor(label).querySelector("select");
    if (!select) throw new Error("field select not found: " + label);
    const option = Array.prototype.slice.call(select.options).find((item) => (item.textContent || "").trim() === optionText);
    if (!option) throw new Error("option not found: " + optionText + " in " + label + " options=" + Array.prototype.map.call(select.options, (item) => item.textContent.trim()).join("|"));
    setNativeValue(select, option.value);
    return option.value;
  },
  fieldSelectedText(label) {
    const select = fieldFor(label).querySelector("select");
    return select && select.selectedIndex >= 0 ? (select.options[select.selectedIndex].textContent || "").trim() : "";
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
    name: "recurring-real-api-harness",
    resolveId(id) {
      if (id === "virtual:recurring-real-api") return "\0virtual:recurring-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:recurring-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/" || pathname === "/account/recurring") {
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

test("real-API recurring browser acceptance: create, reload, edit+pause, resume yearly due, run-due once then no duplicate, delete schedule keeps ledger", { timeout: 600_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API recurring E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_recurring_${suffix.replace(/-/g, "_")}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmail = `recurring-e2e-${suffix}@example.test`;
  const ownerPassword = `e2e-${randomBytes(24).toString("base64url")}`;
  const walletName = `Ví định kỳ ${suffix}`;
  const categoryName = `Nhóm định kỳ ${suffix}`;
  const initialName = `Lịch định kỳ ${suffix}`;
  const editedName = `Lịch đã sửa ${suffix}`;
  const amount = 15_000;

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

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-recurring-real-api-"));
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
        SEED_USER_NAME: "Recurring Real API E2E",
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
    assert.equal(login.status, 200, `synthetic owner login failed with HTTP ${login.status}`);
    const token = login.json?.data?.token;
    const owner = login.json?.data?.user;
    assert.ok(typeof token === "string" && token.length > 0, "login returned an access token");
    assert.equal(owner?.email, ownerEmail, "login returned the synthetic owner");
    const accountTimezone = typeof owner?.timezone === "string" && owner.timezone ? owner.timezone : "Asia/Ho_Chi_Minh";

    const api = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token });
    const walletResponse = await api("/wallets", {
      method: "POST",
      body: { name: walletName, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `synthetic wallet creation failed with HTTP ${walletResponse.status}`);
    const wallet = walletResponse.json.data;

    const categoryResponse = await api("/categories", {
      method: "POST",
      body: { name: categoryName, kind: "expense", wallet_ids: [wallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `synthetic category creation failed with HTTP ${categoryResponse.status}`);
    const category = categoryResponse.json.data;
    assert.ok(typeof category.id === "string" && category.id.length > 0, "synthetic category has an id");

    const emptyLedger = await api("/transactions");
    assert.equal(emptyLedger.status, 200);
    assert.equal(emptyLedger.json.data.length, 0, "the disposable database starts with an empty ledger");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-recurring-real-api-chrome-"));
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
      if (message.method === "Runtime.exceptionThrown") {
        browserExceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "unknown exception");
      } else if (message.method === "Log.entryAdded") {
        browserLogs.push(`${message.params.entry.level}: ${message.params.entry.text}`);
      }
      if (message.method === "Page.javascriptDialogOpening") {
        // Accept the real delete confirmation exactly like a user click.
        send("Page.handleJavaScriptDialog", { accept: true }, message.sessionId).catch(() => {});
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
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");

    const waitForHarness = () =>
      waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForDialog = (title) => waitFor(async () => (await dialogTitle()) === title, `the ${title} dialog`, 15_000);
    const waitForDialogClosed = () => waitFor(async () => (await dialogTitle()) === "", "the editor dialog to close", 15_000);
    const waitForRow = (name) => waitFor(() => evaluate(`window.__h.rowExists(${JSON.stringify(name)})`), `the schedule row ${name}`, 30_000);
    const waitForNoRow = (name) => waitFor(async () => !(await evaluate(`window.__h.rowExists(${JSON.stringify(name)})`)), `the schedule row ${name} to disappear`, 30_000);
    const rowText = (name) => evaluate(`window.__h.rowText(${JSON.stringify(name)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const clickRowAction = (name, label) => evaluate(`window.__h.clickRowAction(${JSON.stringify(name)}, ${JSON.stringify(label)})`);
    const setAria = (label, value) => evaluate(`window.__h.setAria(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const ariaValue = (label) => evaluate(`window.__h.ariaValue(${JSON.stringify(label)})`);
    const setFieldInput = (label, value) => evaluate(`window.__h.setFieldInput(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const setFieldSelect = (label, option) => evaluate(`window.__h.setFieldSelect(${JSON.stringify(label)}, ${JSON.stringify(option)})`);
    const fieldSelectedText = (label) => evaluate(`window.__h.fieldSelectedText(${JSON.stringify(label)})`);
    const fieldOptions = (label) => evaluate(`window.__h.fieldOptions(${JSON.stringify(label)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);

    const navigateToRecurring = async () => {
      await call("Page.navigate", { url: `${webOrigin}/account/recurring` });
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
        console.error("MODULE RESPONSES", JSON.stringify(networkResponses.filter((response) => /virtual|router|\.vite|@vite/.test(response.url)).slice(0, 40)));
        console.error("BROWSER LOGS", JSON.stringify(browserLogs.slice(0, 40)));
        throw error;
      }
      await waitFor(() => hasText("Giao dịch định kỳ"), "the authenticated recurring panel", 60_000);
    };

    const recurringList = async () => {
      const response = await api("/recurring");
      assert.equal(response.status, 200, `recurring list readback failed with HTTP ${response.status}`);
      return response.json.data;
    };
    const ledgerList = async () => {
      const response = await api("/transactions");
      assert.equal(response.status, 200, `ledger readback failed with HTTP ${response.status}`);
      return response.json.data;
    };

    // ------------------------------------------------------------------
    // Phase 1 — real stored-session bootstrap at the recurring route.
    // ------------------------------------------------------------------
    await navigateToRecurring();
    assert.equal(await sessionOwner(), owner.id, "the browser stores the real synthetic owner session");
    await waitFor(() => hasText("Chưa có lịch định kỳ."), "the empty recurring list", 30_000);

    // ------------------------------------------------------------------
    // Phase 2 — create a schedule through the real editor controls.
    // ------------------------------------------------------------------
    await clickText("Thêm");
    await waitForDialog("Thêm lịch định kỳ");
    await setFieldSelect("Ví", walletName);
    await waitFor(async () => (await fieldOptions("Nhóm")).includes(categoryName), "the synthetic category option for the wallet", 15_000);
    await setFieldSelect("Nhóm", categoryName);
    await setAria("Tên lịch", initialName);
    await setAria("Số tiền", String(amount));
    assert.equal(await fieldSelectedText("Tần suất"), "Hàng tháng", "the create form starts at monthly cadence");
    assert.equal(await ariaValue("Khoảng lặp"), "1", "the create form starts at interval 1");
    await clickText("Lưu lịch");
    await waitForDialogClosed();
    await waitForRow(initialName);

    let row = await rowText(initialName);
    assert.ok(row.includes("15.000 đ"), "the created row renders the signed amount");
    assert.ok(row.includes("Hàng tháng"), "the created row renders monthly cadence");
    assert.ok(row.includes(walletName), "the created row renders the synthetic wallet");
    assert.ok(row.includes("Đang bật"), "the created row is active");

    let schedules = await recurringList();
    assert.equal(schedules.length, 1, "the browser create produced exactly one real recurring schedule");
    let schedule = schedules[0];
    const scheduleId = schedule.id;
    assert.match(scheduleId, /^[0-9a-f-]{36}$/i, "the real schedule has a UUID");
    assert.equal(schedule.owner_id, owner.id);
    assert.equal(schedule.name, initialName);
    assert.equal(schedule.wallet_id, wallet.id);
    assert.equal(schedule.category_id, category.id);
    assert.equal(schedule.type, "expense");
    assert.equal(schedule.amount, amount);
    assert.equal(schedule.frequency, "monthly");
    assert.equal(schedule.interval, 1);
    assert.equal(schedule.active, true);

    // ------------------------------------------------------------------
    // Phase 3 — reload the route and read the schedule back.
    // ------------------------------------------------------------------
    await navigateToRecurring();
    await waitForRow(initialName);
    row = await rowText(initialName);
    assert.ok(row.includes("15.000 đ"), "the reloaded row still renders the amount");
    assert.ok(row.includes("Hàng tháng"), "the reloaded row still renders monthly cadence");
    assert.ok(row.includes("Đang bật"), "the reloaded row is still active");

    // ------------------------------------------------------------------
    // Phase 4 — edit name + interval, pause, then read back.
    // ------------------------------------------------------------------
    await clickRowAction(initialName, "Sửa");
    await waitForDialog("Sửa lịch định kỳ");
    await setAria("Tên lịch", editedName);
    await setAria("Khoảng lặp", "3");
    await setFieldSelect("Trạng thái", "Tạm dừng");
    await clickText("Lưu lịch");
    await waitForDialogClosed();
    await waitForRow(editedName);
    await waitForNoRow(initialName);

    row = await rowText(editedName);
    assert.ok(row.includes("Mỗi 3 tháng"), "the paused row renders interval greater than one");
    assert.ok(row.includes("Tạm dừng"), "the paused row renders its paused state");

    schedules = await recurringList();
    assert.equal(schedules.length, 1, "editing the schedule did not duplicate it");
    schedule = schedules[0];
    assert.equal(schedule.id, scheduleId);
    assert.equal(schedule.name, editedName, "the real API kept the edited name");
    assert.equal(schedule.interval, 3, "the real API kept the edited interval");
    assert.equal(schedule.frequency, "monthly");
    assert.equal(schedule.active, false, "the real API recorded the paused state");

    await navigateToRecurring();
    await waitForRow(editedName);
    row = await rowText(editedName);
    assert.ok(row.includes("Mỗi 3 tháng"), "the reloaded paused row keeps the edited interval");
    assert.ok(row.includes("Tạm dừng"), "the reloaded paused row keeps the paused badge");
    schedules = await recurringList();
    assert.equal(schedules[0].name, editedName);
    assert.equal(schedules[0].interval, 3);
    assert.equal(schedules[0].active, false);

    // ------------------------------------------------------------------
    // Phase 5 — resume with yearly cadence and a due timestamp in the past.
    // ------------------------------------------------------------------
    const dueLocal = localDateTimeMinutesAgo(accountTimezone, 2);
    await clickRowAction(editedName, "Sửa");
    await waitForDialog("Sửa lịch định kỳ");
    assert.equal(await ariaValue("Khoảng lặp"), "3", "the editor resumes the persisted interval");
    await setFieldSelect("Tần suất", "Hàng năm");
    await setFieldSelect("Trạng thái", "Đang bật");
    await setFieldInput("Lần chạy kế tiếp", dueLocal);
    await clickText("Lưu lịch");
    await waitForDialogClosed();
    await waitForRow(editedName);
    await waitFor(async () => (await rowText(editedName)).includes("Mỗi 3 năm"), "the yearly cadence row", 15_000);
    row = await rowText(editedName);
    assert.ok(row.includes("Đang bật"), "the resumed row is active");

    schedules = await recurringList();
    assert.equal(schedules.length, 1);
    schedule = schedules[0];
    assert.equal(schedule.id, scheduleId);
    assert.equal(schedule.frequency, "yearly", "the real API recorded the yearly frequency");
    assert.equal(schedule.interval, 3, "the real API kept the interval while resuming");
    assert.equal(schedule.active, true, "the real API recorded the resumed active state");
    assert.ok(Date.parse(schedule.next_run_at) < Date.now(), "the real API stored a next-run instant slightly in the past");
    assert.ok(Date.parse(schedule.next_run_at) > Date.now() - 20 * 60_000, "the stored next-run instant is the synthetic recent past");
    // ------------------------------------------------------------------
    // Phase 6 — run due once: one generated owner ledger row via real API.
    // ------------------------------------------------------------------
    assert.equal((await ledgerList()).length, 0, "the schedule alone created no ledger row");
    await clickText("Chạy đến hạn");
    await waitFor(() => hasText("Đã tạo 1 giao dịch đến hạn."), "the first run-due created count", 30_000);
    await waitFor(async () => {
      const state = await buttonState("Chạy đến hạn");
      return !!state && state.disabled === false && state.busy === null;
    }, "the run-due control to return to its enabled label", 30_000);

    let ledger = await ledgerList();
    assert.equal(ledger.length, 1, "run-due generated exactly one owner ledger row");
    const generated = ledger[0];
    const generatedID = generated.id;
    assert.equal(generated.owner_id, owner.id, "the generated row belongs to the synthetic owner");
    assert.equal(generated.wallet_id, wallet.id, "the generated row uses the schedule wallet");
    assert.equal(generated.category_id, category.id, "the generated row uses the schedule category");
    assert.equal(generated.type, "expense", "the generated row keeps the schedule type");
    assert.equal(generated.amount, amount, "the generated row keeps the schedule amount");
    assert.ok(String(generated.note || "").includes(editedName), "the generated row carries the default recurring note");
    assert.ok(Date.parse(generated.occurred_at) <= Date.now(), "the generated row is posted at the due instant");

    schedules = await recurringList();
    assert.equal(schedules.length, 1);
    const firstNextRun = schedules[0].next_run_at;
    assert.equal(schedules[0].active, true, "the schedule stays active after a yearly run");
    assert.ok(Date.parse(firstNextRun) > Date.now(), "run-due advanced the schedule into the future");

    // ------------------------------------------------------------------
    // Phase 7 — click run-due again: created count 0, no duplicate row.
    // ------------------------------------------------------------------
    await clickText("Chạy đến hạn");
    await waitFor(() => hasText("Đã tạo 0 giao dịch đến hạn."), "the second run-due created zero", 30_000);
    ledger = await ledgerList();
    assert.equal(ledger.length, 1, "the second run-due created no duplicate ledger row");
    assert.equal(ledger[0].id, generatedID, "the original generated row is unchanged");
    schedules = await recurringList();
    assert.equal(schedules.length, 1);
    assert.equal(schedules[0].next_run_at, firstNextRun, "the second run-due did not advance the schedule again");

    // ------------------------------------------------------------------
    // Phase 8 — delete the schedule; the generated transaction remains.
    // ------------------------------------------------------------------
    await clickRowAction(editedName, "Xóa");
    await waitForNoRow(editedName);
    await waitFor(() => hasText("Chưa có lịch định kỳ."), "the empty list after delete", 30_000);
    schedules = await recurringList();
    assert.equal(schedules.length, 0, "the delete removed the schedule from the real API");
    ledger = await ledgerList();
    assert.equal(ledger.length, 1, "deleting the schedule did not delete the generated transaction");
    assert.equal(ledger[0].id, generatedID);
    assert.equal(ledger[0].amount, amount);

    await navigateToRecurring();
    await waitFor(() => hasText("Chưa có lịch định kỳ."), "the empty list after reloading", 30_000);
    assert.equal(await evaluate(`window.__h.rowExists(${JSON.stringify(editedName)})`), false, "the deleted schedule is absent after reload");
    ledger = await ledgerList();
    assert.equal(ledger.length, 1, "the generated transaction remains after reload");
    assert.equal(ledger[0].id, generatedID);

    // ------------------------------------------------------------------
    // Phase 9 — browser traffic proves the real controls hit the real API.
    // ------------------------------------------------------------------
    const schedulePath = `/api/v1/recurring/${scheduleId}`;
    const creates = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/recurring");
    const patches = networkRequests.filter((request) => request.method === "PATCH" && pathnameOf(request.url) === schedulePath);
    const runDues = networkRequests.filter((request) => request.method === "POST" && pathnameOf(request.url) === "/api/v1/recurring/run-due");
    const deletes = networkRequests.filter((request) => request.method === "DELETE" && pathnameOf(request.url) === schedulePath);
    assert.equal(creates.length, 1, "the browser issued exactly one create POST");
    assert.equal(patches.length, 2, "the browser issued one pause PATCH and one resume PATCH");
    assert.equal(runDues.length, 2, "the browser issued two run-due POSTs");
    assert.equal(deletes.length, 1, "the browser issued exactly one delete");
    [...creates, ...patches, ...runDues, ...deletes].forEach((request) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`, "every recurring browser write used the real synthetic owner Bearer");
    });

    const createBody = JSON.parse(creates[0].postData);
    assert.equal(createBody.name, initialName);
    assert.equal(createBody.wallet_id, wallet.id);
    assert.equal(createBody.category_id, category.id);
    assert.equal(createBody.type, "expense");
    assert.equal(createBody.amount, amount);
    assert.equal(createBody.frequency, "monthly");
    assert.equal(createBody.interval, 1);
    assert.equal(createBody.active, true);

    const pauseBody = JSON.parse(patches[0].postData);
    const resumeBody = JSON.parse(patches[1].postData);
    assert.equal(pauseBody.name, editedName, "the pause PATCH carried the edited name");
    assert.equal(pauseBody.interval, 3, "the pause PATCH carried the typed interval");
    assert.equal(pauseBody.active, false, "the pause PATCH carried the paused state");
    assert.equal(resumeBody.name, editedName);
    assert.equal(resumeBody.frequency, "yearly", "the resume PATCH carried the yearly frequency");
    assert.equal(resumeBody.interval, 3);
    assert.equal(resumeBody.active, true, "the resume PATCH carried the active state");
    assert.ok(Date.parse(resumeBody.next_run_at) < Date.now(), "the resume PATCH carried the past due instant");

    assert.equal(networkRequests.some((request) => request.url.includes(token)), false, "the token never appears in a browser URL");
    assert.equal(await sessionOwner(), owner.id, "the session survived the whole lifecycle");

    console.log("PASS: real-API recurring acceptance — create/reload/edit+pause/resume yearly/run-due once/no duplicate/delete keeps ledger.");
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

