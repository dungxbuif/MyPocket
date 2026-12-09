// Disposable REAL-API Finance Assistant jar-assignment acceptance.
//
// Proves the existing web `jar_assignment_confirmation` card
// (app/src/atomic/molecules/FinanceAssistantPart.tsx) against the real Go API,
// a uniquely named disposable PostgreSQL database, a disposable loopback Redis
// and the real root React router in headless Chromium. Only the browser -> Vite
// proxy hop is exercised end to end; nothing is stubbed in the page.
//
// The advisor provider is a local loopback HTTP stub that always answers 503.
// It exists so the API's availability gate passes and the REAL deterministic
// fallback (usecase.answerWithJarFallback) builds the card from the server's
// `jar_context.suggested_assignments`. A completely unconfigured provider
// fails closed at `AdvisorService.Submit` with 503 before the fallback runs, so
// no card can be created that way; no fixture row is inserted into the
// disposable database. There is no external AI provider, credential or call.
//
// It does not stub HTTP. It:
// 1. Builds and runs the real Go migration/API binaries on disposable
//    PostgreSQL 127.0.0.1:5432 plus ephemeral-loopback Redis.
// 2. Creates two synthetic owners through supported development auth: owner A
//    by the development seed + password login, owner B by the fixture OAuth
//    callback on the same API process.
// 3. Creates owner A's wallet, two active December jars and two unassigned
//    December expenses through supported HTTP APIs. Each note carries the
//    hashtag of jar 1 so the server's deterministic suggester proposes it.
// 4. Calls the synchronous authenticated `POST /api/v1/ai/advisor/messages`
//    with `jar_context.month=2026-12`. The fake provider fails, the real
//    server fallback persists the `jar_assignment_confirmation` card, and the
//    test reads the persisted proposal back through the API.
// 5. At 375 px, seeds only the owner-scoped conversation pointer, opens
//    `/assistant`, verifies the persisted proposal, changes row 1 to jar 2,
//    removes row 2, then clicks Apply. Exactly one real PATCH replace followed
//    by exactly one real POST confirm under owner A's Bearer is asserted.
// 6. Reads the transaction `jar_id`/version and the persisted action
//    states/receipt back through the API and read-only SQL, then replays the
//    confirm and proves no second financial write.
// 7. Reloads the deep link at 375 px, checks the applied card, then repeats the
//    deep link at 1440 px with no horizontal overflow.
// 8. Proves a fresh owner-B document paints no A card/financial data, receives
//    a real owner-scoped 404 for A's action, and cannot mutate A's rows.
//
// If local real-API prerequisites are unavailable, the test throws a precise
// "BLOCKED" message instead of skipping. It never writes to a shared/dev/
// production database and never prints tokens/passwords. psql access is
// read-only and restricted to the disposable database.
//
// Run from the app directory:
//   node --test scripts/assistant-jar-real-api.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const formatVND = (value) => `${value.toLocaleString("vi-VN")} ₫`;

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>assistant real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:assistant-real-api'></script></body></html>`;

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

const SESSION_KEY = "mypocket.auth.session.v1";
const CONVERSATION_KEY = window.__E2E_CONVERSATION_KEY;
const CONVERSATION_ID = window.__E2E_CONVERSATION_ID;
const storedSession = () => {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
};
const SESSION = window.__E2E_SESSION || storedSession();
if (!SESSION || !SESSION.token || !SESSION.user || !SESSION.user.id) {
  throw new Error("missing injected E2E session");
}
localStorage.setItem(SESSION_KEY, JSON.stringify(SESSION));
if (CONVERSATION_KEY && CONVERSATION_ID) localStorage.setItem(CONVERSATION_KEY, CONVERSATION_ID);

window.__consoleEntries = [];
const originalError = console.error.bind(console);
console.error = (...args) => { window.__consoleEntries.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { window.__consoleEntries.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { window.__consoleEntries.push("unhandled: " + String(event.reason)); });

const buttons = () => Array.prototype.slice.call(document.querySelectorAll("button"));
const buttonByText = (label) => buttons().find((item) => (item.textContent || "").trim() === label);
const controlByAria = (label) => Array.prototype.slice.call(document.querySelectorAll("button, a, select, input, textarea"))
  .find((item) => item.getAttribute("aria-label") === label);
const fieldElement = (label) => {
  const direct = document.querySelector("input[aria-label=" + JSON.stringify(label) + "], select[aria-label=" + JSON.stringify(label) + "], textarea[aria-label=" + JSON.stringify(label) + "]");
  if (direct) return direct;
  const owner = Array.prototype.slice.call(document.querySelectorAll("label"))
    .find((item) => (item.innerText || "").trim().indexOf(label) === 0);
  return owner ? owner.querySelector("input, select, textarea") : null;
};

window.__h = {
  text() { return document.body.innerText; },
  path() { return location.pathname + location.search; },
  pathname() { return location.pathname; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  storedSessionRaw() { return localStorage.getItem(SESSION_KEY) || ""; },
  conversationPointer() { return CONVERSATION_KEY ? (localStorage.getItem(CONVERSATION_KEY) || "") : ""; },
  clickText(label) {
    const button = buttonByText(label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  clickAria(label) {
    const control = controlByAria(label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  hasAria(label) { return Boolean(controlByAria(label)); },
  setField(label, value) {
    const element = fieldElement(label);
    if (!element) throw new Error("field not found: " + label);
    if (element.tagName === "SELECT") {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(element, String(value));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return element.value;
  },
  getField(label) {
    const element = fieldElement(label);
    return element ? element.value : null;
  },
  hasField(label) { return Boolean(fieldElement(label)); },
  selectOptions(label) {
    const element = fieldElement(label);
    return element && element.tagName === "SELECT"
      ? Array.prototype.slice.call(element.options).map((option) => ({ value: option.value, label: option.text }))
      : [];
  },
  buttonState(label) {
    const button = buttonByText(label);
    if (!button) return { exists: false };
    const rect = button.getBoundingClientRect();
    return {
      exists: true,
      disabled: Boolean(button.disabled),
      width: rect.width,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      horizontallyReachable: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth,
    };
  },
  overflow() {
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
    name: "assistant-real-api-harness",
    resolveId(id) {
      if (id === "virtual:assistant-real-api") return "\0virtual:assistant-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:assistant-real-api") return HARNESS_SOURCE;
      return null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = pathnameOf(request.url) || "/";
        if (pathname === "/assistant") {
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

test("real-API assistant jar acceptance: server fallback card, replace then confirm, persisted jar assignment, replay safety, reloads, owner isolation, 375 px/1440 px", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API assistant jar E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_assistant_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `assistant-a-${suffix}@example.test`;
  const ownerEmailB = `assistant-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";

  const december = "2026-12";
  const jarName1 = `Coffee ${suffix}`;
  const jarName2 = `Travel ${suffix}`;
  const hashtag1 = `#coffee-${suffix}`;
  const note1 = `E2E coffee one ${suffix} ${hashtag1}`;
  const note2 = `E2E coffee two ${suffix} ${hashtag1}`;
  const amount1 = 45_000;
  const amount2 = 70_000;
  const expenseInstant1 = "2026-12-03T03:00:00+07:00";
  const expenseInstant2 = "2026-12-04T03:00:00+07:00";
  const cardText = "Phân loại các khoản chi chưa gán hũ trong tháng 2026-12";

  const sqlLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;

  let databaseCreated = false;
  let workDir = "";
  let chromeProfile = "";
  let apiProcess = null;
  let redisProcess = null;
  let viteServer = null;
  let chrome = null;
  let socket = null;
  let fakeProvider = null;

  try {
    await run("createdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, databaseName]);
    databaseCreated = true;

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-assistant-real-api-"));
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

    // Local loopback provider that always fails. It is not an AI provider: it
    // only lets the API availability gate pass so the real deterministic
    // fallback path (used when a provider call fails) persists the card.
    fakeProvider = http.createServer((request, response) => {
      request.resume();
      response.statusCode = 503;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ error: "synthetic provider rejection" }));
    });
    await new Promise((resolve, reject) => {
      fakeProvider.once("error", reject);
      fakeProvider.listen(0, "127.0.0.1", resolve);
    });
    const fakeProviderPort = fakeProvider.address().port;

    const apiPort = await freePort();
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const apiLogs = { main: "" };
    apiProcess = spawn(apiBinary, [], {
      cwd: backendRoot,
      env: {
        ...process.env,
        DATABASE_URL: databaseURL,
        REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
        APP_ENV: "development",
        JWT_SECRET: jwtSecret,
        OAUTH_FIXTURE_MODE: "true",
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        SEED_USER_EMAIL: ownerEmailA,
        SEED_USER_NAME: "Assistant Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
        AI_BASE_URL: `http://127.0.0.1:${fakeProviderPort}/v1`,
        AI_API_KEY: `synthetic-${suffix}`,
        AI_MODEL: "synthetic-rejecting-model",
        AI_STORE_USAGE: "false",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProcess.stderr.on("data", (chunk) => { apiLogs.main = (apiLogs.main + chunk.toString()).slice(-12000); });
    await waitFor(async () => {
      if (apiProcess.exitCode !== null) throw new Error(`the API exited early with code ${apiProcess.exitCode}: ${apiLogs.main.trim().split("\n").slice(-6).join(" | ")}`);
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

    const loginA = await login(ownerEmailA, ownerPasswordA);
    const ownerBSubject = `assistant-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Assistant Owner B")}`;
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

    const apiA = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenA });
    const apiB = (pathname, options = {}) => httpJson(`${apiOrigin}/api/v1${pathname}`, { ...options, token: tokenB });

    // ------------------------------------------------------------------
    // Read-only SQL helpers against the disposable database only.
    // ------------------------------------------------------------------
    const sqlRows = async (sql) => {
      const { stdout } = await run("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "-d", databaseName, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
      return stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.split("|"));
    };
    const transactionRows = (ownerID) => sqlRows(`SELECT id, coalesce(jar_id::text, ''), version::text, type FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY occurred_at, id`);
    const jarRows = (ownerID) => sqlRows(`SELECT jar_id, name FROM jar_month_configs WHERE owner_id = ${sqlLiteral(ownerID)} AND month = ${sqlLiteral(`${december}-01`)} ORDER BY jar_id`);
    const actionRows = (conversationID) => sqlRows(`SELECT part->'data'->'view'->>'action_id', part->'data'->'view'->>'status', part->'data'->'view'->>'revision', coalesce(part->'data'->'view'->'receipt'->'assignment_results'->0->>'status', '') FROM advisor_messages m, jsonb_array_elements(m.parts) AS part WHERE m.conversation_id = ${sqlLiteral(conversationID)} AND m.role = 'assistant' AND part->>'type' = 'jar_assignment_confirmation' ORDER BY coalesce((part->'data'->'view'->>'revision')::bigint, 0), coalesce(part->'data'->'view'->>'action_id', '')`);
    const conversationCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM advisor_conversations WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);

    const emptyDecA = await apiA(`/jars?month=${december}`);
    assert.equal(emptyDecA.status, 200, "owner A can read the empty December month");
    assert.deepEqual(emptyDecA.json.data.items, [], "owner A starts with no December jar configuration");
    const emptyDecB = await apiB(`/jars?month=${december}`);
    assert.equal(emptyDecB.status, 200);
    assert.deepEqual(emptyDecB.json.data.items, [], "owner B starts with no December jar configuration");

    // ------------------------------------------------------------------
    // Owner A seed through supported HTTP APIs only.
    // ------------------------------------------------------------------
    const walletResponse = await apiA("/wallets", {
      method: "POST",
      body: { name: `Ví trợ lý ${suffix}`, type: "basic", opening_balance: 0, is_in_total: true },
    });
    assert.equal(walletResponse.status, 201, `the synthetic wallet creation failed with HTTP ${walletResponse.status}: ${walletResponse.text}`);
    const wallet = walletResponse.json.data;
    assert.match(wallet.id, UUID_RE, "the synthetic wallet has a UUID");

    const categoryResponse = await apiA("/categories", {
      method: "POST",
      body: { name: `Chi trợ lý ${suffix}`, kind: "expense", wallet_ids: [wallet.id], icon_key: "coffee" },
    });
    assert.equal(categoryResponse.status, 201, `the synthetic category creation failed with HTTP ${categoryResponse.status}: ${categoryResponse.text}`);
    const category = categoryResponse.json.data;

    const createJar = async (name) => {
      const response = await apiA("/jars", { method: "POST", body: { month: december, name, allocation_mode: "none" } });
      assert.equal(response.status, 201, `the synthetic jar ${name} creation failed with HTTP ${response.status}: ${response.text}`);
      assert.match(response.json.data.jar_id, UUID_RE, `the synthetic jar ${name} has a UUID`);
      assert.equal(response.json.data.name, name);
      assert.equal(response.json.data.month, `${december}-01`);
      return response.json.data.jar_id;
    };
    const jar1 = await createJar(jarName1);
    const jar2 = await createJar(jarName2);
    assert.notEqual(jar1, jar2, "the two December jars have distinct stable identities");

    const createExpense = async (body, label) => {
      const response = await apiA("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `${label} creation failed with HTTP ${response.status}: ${response.text}`);
      return response.json.data;
    };
    const transaction1 = await createExpense({
      wallet_id: wallet.id,
      category_id: category.id,
      type: "expense",
      amount: amount1,
      occurred_at: expenseInstant1,
      note: note1,
      included_in_reports: true,
    }, "the first unassigned December expense");
    const transaction2 = await createExpense({
      wallet_id: wallet.id,
      category_id: category.id,
      type: "expense",
      amount: amount2,
      occurred_at: expenseInstant2,
      note: note2,
      included_in_reports: true,
    }, "the second unassigned December expense");
    assert.match(transaction1.id, UUID_RE);
    assert.match(transaction2.id, UUID_RE);
    assert.equal(transaction1.jar_id, undefined, "the first expense starts unassigned");
    assert.equal(transaction2.jar_id, undefined, "the second expense starts unassigned");

    assert.deepEqual(await jarRows(ownerA.id), [[jar1, jarName1], [jar2, jarName2]].sort((left, right) => (left[0] < right[0] ? -1 : 1)), "SQL confirms two stable owner-A jars");
    const transactionsBefore = await transactionRows(ownerA.id);
    assert.equal(transactionsBefore.length, 2, "SQL confirms two seeded owner-A transactions");
    assert.ok(transactionsBefore.some((row) => row[0] === transaction1.id && row[1] === "" && row[2] === "1" && row[3] === "expense"), "the first expense starts with no jar at version 1");
    assert.ok(transactionsBefore.some((row) => row[0] === transaction2.id && row[1] === "" && row[2] === "1" && row[3] === "expense"), "the second expense starts with no jar at version 1");

    // ------------------------------------------------------------------
    // Real synchronous advisor message -> deterministic server fallback.
    // ------------------------------------------------------------------
    const submitResponse = await apiA("/ai/advisor/messages", {
      method: "POST",
      body: { client_request_id: `assistant-${suffix}`, text: cardText, jar_context: { month: december } },
    });
    assert.equal(submitResponse.status, 200, `the synchronous advisor message failed with HTTP ${submitResponse.status}: ${submitResponse.text}`);
    const conversationID = submitResponse.json?.data?.conversation_id;
    assert.ok(typeof conversationID === "string" && conversationID.length > 0, "the real API returned a persisted conversation id");
    assert.equal(submitResponse.json.data.status, "completed", "the fallback run completed without the AI provider");
    assert.match(submitResponse.json.data.text, /đề xuất 2 khoản/i, "the server fallback text reports both deterministic suggestions");

    const historyResponse = await apiA(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
    assert.equal(historyResponse.status, 200, "owner A can read the persisted conversation");
    const assistantMessage = historyResponse.json.data.find((message) => message.role === "assistant");
    assert.ok(assistantMessage, "the persisted conversation contains the assistant message");
    const cardPart = assistantMessage.parts.find((part) => part.type === "jar_assignment_confirmation");
    assert.ok(cardPart, "the persisted assistant message contains the jar-assignment card");
    const cardView = cardPart.data?.view;
    assert.equal(cardView.action, "assign_jar");
    assert.equal(cardView.status, "pending");
    assert.equal(cardView.month, december);
    assert.equal(cardView.conversation_id, conversationID, "the persisted card is bound to the conversation");
    assert.ok(Number(cardView.generation) >= 1, "the persisted card carries the conversation generation");
    assert.equal(cardView.revision, 1, "the fresh card starts at revision 1");
    const originalActionID = cardView.action_id;
    assert.ok(typeof originalActionID === "string" && originalActionID.length > 0, "the persisted card has an action id");
    assert.equal(cardView.assignments.length, 2, "the persisted card proposes both hashtag-matched expenses");
    const proposedByTransaction = Object.fromEntries(cardView.assignments.map((row) => [row.transaction_id, row]));
    assert.equal(proposedByTransaction[transaction1.id].jar_id, jar1, "the server proposed jar 1 for the first hashtag note");
    assert.equal(proposedByTransaction[transaction2.id].jar_id, jar1, "the server proposed jar 1 for the second hashtag note");
    assert.ok(String(proposedByTransaction[transaction1.id].reason).includes(hashtag1), "the reason cites the hashtag evidence");
    assert.equal(proposedByTransaction[transaction1.id].expected_version, 1, "the card snapshots the transaction version");

    assert.deepEqual(
      await actionRows(conversationID),
      [[originalActionID, "pending", "1", ""]],
      "SQL confirms the fallback persisted exactly one pending card",
    );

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

    // Same segments the app's ownerScopedStorage helper builds for the empty
    // API base URL (same origin) and the real owner id.
    const originSegment = encodeURIComponent(webOrigin.toLowerCase()).replaceAll(".", "%2E");
    const conversationKey = `mypocket.owner.v1.${originSegment}.${encodeURIComponent(ownerA.id)}.${encodeURIComponent("advisor.conversation").replaceAll(".", "%2E")}`;

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-assistant-real-api-chrome-"));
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
    const dialogs = [];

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
      } else if (message.method === "Page.javascriptDialogOpening") {
        dialogs.push(message.params.message || "");
        send("Page.handleJavaScriptDialog", { accept: true }, message.sessionId).catch(() => {});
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
        window.__E2E_CONVERSATION_KEY = ${JSON.stringify(conversationKey)};
        window.__E2E_CONVERSATION_ID = ${JSON.stringify(conversationID)};
        window.__e2eBootErrors = [];
        window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
        window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
    });

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const pathValue = () => evaluate("window.__h.path()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const conversationPointer = () => evaluate("window.__h.conversationPointer()");
    const layout = () => evaluate("window.__h.overflow()");
    const setField = (label, value) => evaluate(`window.__h.setField(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
    const getField = (label) => evaluate(`window.__h.getField(${JSON.stringify(label)})`);
    const hasField = (label) => evaluate(`window.__h.hasField(${JSON.stringify(label)})`);
    const hasAria = (label) => evaluate(`window.__h.hasAria(${JSON.stringify(label)})`);
    const selectOptions = (label) => evaluate(`window.__h.selectOptions(${JSON.stringify(label)})`);
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);
    const clickAria = (label) => evaluate(`window.__h.clickAria(${JSON.stringify(label)})`);

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);
    const waitForNoBody = (needle, timeout = 20_000) => waitFor(async () => !(await hasText(needle)), `the body to hide ${needle}`, timeout);
    const waitForField = (label, timeout = 20_000) => waitFor(async () => (await hasField(label)) === true, `the field ${label}`, timeout);
    const waitForAria = (label, timeout = 20_000) => waitFor(async () => (await hasAria(label)) === true, `the aria control ${label}`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      // A taller page can show a desktop vertical scrollbar, which reduces
      // clientWidth by its width without introducing horizontal overflow.
      const verticalScrollbarInset = width >= 1440 ? 20 : 0;
      assert.ok(metrics.clientWidth <= width && metrics.clientWidth >= width - verticalScrollbarInset, `${label}: the route lays out inside a ${width} px viewport (clientWidth ${metrics.clientWidth})`);
      assert.ok(metrics.scrollWidth <= metrics.clientWidth, `${label}: document scrollWidth ${metrics.scrollWidth} must fit clientWidth ${metrics.clientWidth}px`);
      assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit clientWidth ${metrics.clientWidth}px`);
    };

    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const assertBearerWindow = (requests, token, label) => {
      for (const request of requests) {
        const pathName = pathnameOf(request.url);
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
    const visibleCardText = async () => {
      const body = await text();
      const start = body.indexOf("Đề xuất gán hũ");
      if (start < 0) return "";
      return body.slice(start);
    };

    // ------------------------------------------------------------------
    // Phase 1 — owner A opens the persisted proposal at 375 px.
    // ------------------------------------------------------------------
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    await waitForBody("Đề xuất gán hũ");
    await waitForBody(note1);
    await waitForBody(note2);
    assert.equal(await sessionOwner(), ownerA.id, "the browser stores the real synthetic owner A session");
    assert.equal(await conversationPointer(), conversationID, "the browser holds the persisted owner-A conversation pointer");
    assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");

    const cardTextBefore = await visibleCardText();
    assert.ok(cardTextBefore.includes(formatVND(amount1)), "the persisted card paints the first API amount");
    assert.ok(cardTextBefore.includes(formatVND(amount2)), "the persisted card paints the second API amount");
    assert.ok(cardTextBefore.includes(hashtag1), `the persisted card paints the hashtag evidence: ${cardTextBefore}`);
    assert.equal(cardTextBefore.includes(originalActionID), false, "the raw action id is never painted");
    assert.equal(cardTextBefore.includes(conversationID), false, "the raw conversation id is never painted");

    const select1Label = `Hũ cho ${note1}`;
    const select2Label = `Hũ cho ${note2}`;
    await waitForField(select1Label);
    await waitForField(select2Label);
    assert.equal(await getField(select1Label), jar1, "row 1 starts on the persisted jar-1 proposal");
    assert.equal(await getField(select2Label), jar1, "row 2 starts on the persisted jar-1 proposal");
    const options = await selectOptions(select1Label);
    assert.ok(options.some((option) => option.value === jar1), "the row selector exposes jar 1");
    assert.ok(options.some((option) => option.value === jar2), "the row selector exposes jar 2 from the real jars API");
    assert.equal(await buttonState("Áp dụng").then((state) => state.disabled), false, "Apply is enabled before editing");
    assert.equal(networkRequests.slice(networkRequests.length - 20).some((request) => ["PATCH", "POST", "PUT", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/ai/advisor/actions")), false, "opening the card sends no action write");
    await assertNoOverflow("375 px persisted jar card", 375);
    assertBearerWindow(networkRequests.filter((request) => request.url.includes(conversationID)), tokenA, "owner A persisted conversation read");

    // ------------------------------------------------------------------
    // Phase 2 — change row 1 to jar 2, remove row 2, Apply.
    // ------------------------------------------------------------------
    await setField(select1Label, jar2);
    assert.equal(await getField(select1Label), jar2, "row 1 now selects jar 2 in the real browser");
    await clickAria(`Bỏ khoản ${note2}`);
    await waitForNoBody(note2);
    assert.equal(await hasField(select1Label), true, "row 1 stays editable after removing row 2");
    assert.equal(await hasField(select2Label), false, "the removed row no longer offers an editable selector");

    let marker = networkRequests.length;
    await clickText("Áp dụng");
    await waitForBody("Đã gán 1/1 khoản", 45_000);
    const actionWrites = networkRequests.slice(marker).filter((request) => ["PATCH", "POST", "PUT", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/ai/advisor/actions"));
    assert.equal(actionWrites.length, 2, `the edited card sends exactly one replace and one confirm: ${JSON.stringify(actionWrites.map((item) => `${item.method} ${pathnameOf(item.url)}`))}`);
    assert.equal(actionWrites[0].method, "PATCH", "the first action request is the edit");
    assert.equal(pathnameOf(actionWrites[0].url), `/api/v1/ai/advisor/actions/${originalActionID}/replace`, "the edit targets the persisted original action");
    assert.equal(actionWrites[1].method, "POST", "the second action request is the confirmation");
    assert.equal(actionWrites[0].headers.authorization, `Bearer ${tokenA}`, "the replace uses owner A's real Bearer");
    assert.equal(actionWrites[1].headers.authorization, `Bearer ${tokenA}`, "the confirm uses owner A's real Bearer");

    const replaceBody = JSON.parse(actionWrites[0].postData);
    assert.equal(replaceBody.conversation_id, conversationID, "the replace is bound to the persisted conversation");
    assert.equal(replaceBody.generation, Number(cardView.generation), "the replace is bound to the persisted generation");
    assert.equal(replaceBody.revision, 1, "the replace carries the card revision");
    assert.deepEqual(replaceBody.patch.assignments, [{ transaction_id: transaction1.id, jar_id: jar2 }], "the replace keeps only the edited row and the chosen jar");

    const afterApplyHistory = await apiA(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
    assert.equal(afterApplyHistory.status, 200);
    const appliedPart = afterApplyHistory.json.data
      .flatMap((message) => message.parts)
      .find((part) => part.type === "jar_assignment_confirmation" && part.data?.view?.status === "applied");
    assert.ok(appliedPart, "the real API persists an applied jar-assignment card");
    const appliedView = appliedPart.data.view;
    const appliedActionID = appliedView.action_id;
    assert.notEqual(appliedActionID, originalActionID, "the replace created a new persisted action identity");
    assert.equal(pathnameOf(actionWrites[1].url), `/api/v1/ai/advisor/actions/${appliedActionID}/confirm`, "the confirm targets the action id returned by the real replace");
    assert.equal(Number(appliedView.revision), 2, "the replaced action advanced to revision 2");
    assert.deepEqual(appliedView.assignments.map((row) => row.transaction_id), [transaction1.id], "the applied card contains only the kept row");
    assert.equal(appliedView.assignments[0].jar_id, jar2, "the applied card carries the browser-selected jar 2");
    assert.equal(appliedView.receipt.assignment_results[0].status, "applied", "the persisted receipt records the applied row");
    assert.equal(appliedView.receipt.assignment_results[0].jar_id, jar2);

    const transactionsAfter = await transactionRows(ownerA.id);
    assert.equal(transactionsAfter.length, 2, "the confirmation created no new transaction rows");
    assert.ok(transactionsAfter.some((row) => row[0] === transaction1.id && row[1] === jar2 && row[2] === "2"), "SQL confirms row 1 moved to jar 2 at version 2");
    assert.ok(transactionsAfter.some((row) => row[0] === transaction2.id && row[1] === "" && row[2] === "1"), "SQL confirms the removed row 2 stayed unassigned at version 1");
    assert.deepEqual(
      await actionRows(conversationID),
      [
        [originalActionID, "superseded", "1", ""],
        [appliedActionID, "applied", "2", "applied"],
      ],
      "SQL confirms the original card was superseded and the replacement was applied with its receipt",
    );

    // ------------------------------------------------------------------
    // Phase 3 — replay the confirm: no second financial write.
    // ------------------------------------------------------------------
    const replayResponse = await apiA(`/ai/advisor/actions/${appliedActionID}/confirm`, {
      method: "POST",
      body: { conversation_id: conversationID, generation: Number(cardView.generation) },
    });
    assert.equal(replayResponse.status, 200, `the confirm replay failed with HTTP ${replayResponse.status}: ${replayResponse.text}`);
    assert.equal(replayResponse.json.data.status, "applied", "the replay reports the already-applied action");
    const replayReceipt = replayResponse.json.data.receipt?.assignment_results ?? replayResponse.json.data.results;
    assert.ok(Array.isArray(replayReceipt) && replayReceipt.length === 1, "the replay returns the stored per-row receipt");
    assert.equal(replayReceipt[0].status, "applied");
    assert.deepEqual(await transactionRows(ownerA.id), transactionsAfter, "SQL confirms the confirm replay changed no transaction row or version");
    assert.deepEqual(await actionRows(conversationID), [
      [originalActionID, "superseded", "1", ""],
      [appliedActionID, "applied", "2", "applied"],
    ], "SQL confirms the replay left the persisted action states unchanged");

    // ------------------------------------------------------------------
    // Phase 4 — deep-link reload paints the persisted applied card at 375 px.
    // ------------------------------------------------------------------
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    await waitForBody("Đề xuất gán hũ");
    await waitForBody("Đã gán 1/1 khoản", 45_000);
    assert.equal(await sessionOwner(), ownerA.id);
    assert.equal(await conversationPointer(), conversationID);
    assert.equal(await hasField(select1Label), false, "the applied card no longer offers editable selectors");
    assert.equal(await buttonState("Áp dụng").then((state) => state.exists), false, "the applied card hides Apply");
    const reloadedCard = await visibleCardText();
    assert.ok(reloadedCard.includes(note1), "the reloaded card paints the applied row");
    assert.ok(reloadedCard.includes("Đã gán 1/1 khoản"), "the reloaded card paints the server applied summary");
    assert.ok(reloadedCard.includes("Đề xuất này không còn hiệu lực"), "the superseded original card stays in history as inert");
    assert.equal(await hasField(select2Label), false, "the removed row has no editable selector after reload");
    await assertNoOverflow("375 px applied jar card reload", 375);

    // ------------------------------------------------------------------
    // Phase 5 — 1440 px deep-link reload.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    marker = networkRequests.length;
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    await waitForBody("Đề xuất gán hũ");
    await waitForBody("Đã gán 1/1 khoản", 45_000);
    assert.equal(await evaluate("window.innerWidth"), 1440, "the browser renders the real route at 1440 px");
    assert.ok((await visibleCardText()).includes(note1), "the 1440 px applied card paints the persisted row");
    await assertNoOverflow("1440 px applied jar card reload", 1440);
    assertBearerWindow(networkRequests.slice(marker), tokenA, "owner A 1440 px conversation reload");

    // ------------------------------------------------------------------
    // Phase 6 — owner B is a FRESH browser document (boot script removed,
    // only B's stored session) with the API on the same disposable stack.
    // This is fresh-session isolation, not a same-instance first-frame
    // handoff proof.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    marker = networkRequests.length;
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    await waitFor(async () => !(await hasText("Đang tải Finance Assistant...")), "owner B assistant to finish loading", 30_000);
    await waitForBody("Bạn có thể hỏi");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document now holds only owner B's real session");
    assert.equal(await conversationPointer(), "", "owner B has no owner-A conversation pointer");
    const ownerBBody = await text();
    for (const leaked of [jarName1, jarName2, note1, note2, hashtag1, originalActionID, appliedActionID, conversationID, formatVND(amount1), formatVND(amount2), "Đề xuất gán hũ"]) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's assistant must not paint owner A's value "${leaked}"`);
    }
    await assertNoOverflow("375 px owner B assistant", 375);
    const ownerBRequests = networkRequests.slice(marker);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh-session assistant issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B fresh-session assistant");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");
    assert.equal(ownerBRequests.some((request) => request.url.includes(encodeURIComponent(conversationID))), false, "owner B's browser never requests owner A's conversation history");

    const bMessagesOfA = await apiB(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
    assert.equal(bMessagesOfA.status, 404, "owner B receives a real owner-scoped 404 for owner A's conversation history");
    const bConfirmA = await apiB(`/ai/advisor/actions/${appliedActionID}/confirm`, {
      method: "POST",
      body: { conversation_id: conversationID, generation: Number(cardView.generation) },
    });
    assert.equal(bConfirmA.status, 404, "owner B receives a real owner-scoped 404 for owner A's action");
    assert.deepEqual(await transactionRows(ownerA.id), transactionsAfter, "SQL confirms owner B's rejected confirm changed no owner-A transaction");
    assert.deepEqual(await actionRows(conversationID), [
      [originalActionID, "superseded", "1", ""],
      [appliedActionID, "applied", "2", "applied"],
    ], "SQL confirms owner B's rejected confirm changed no owner-A action state");
    assert.equal(await conversationCount(ownerB.id), 0, "owner B gained no advisor conversation");

    const aAfterB = await apiA(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
    assert.equal(aAfterB.status, 200, "owner A still reads the conversation after owner B's attempts");
    assert.ok(aAfterB.json.data.some((message) => message.parts.some((part) => part.type === "jar_assignment_confirmation" && part.data?.view?.status === "applied")), "owner A's applied card is intact");

    // ------------------------------------------------------------------
    // Phase 7 — final traffic, secret, console and read-only SQL audit.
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
    assert.deepEqual(dialogs, [], "the real browser opened no JavaScript dialog");
    const consoleEntries = await evaluate("window.__h.consoleEntries()");
    for (const secret of [tokenA, tokenB, ownerPasswordA]) {
      assert.equal(consoleEntries.some((entry) => entry.includes(secret)), false, "browser console output contains no owner token or password");
      assert.equal(apiLogs.main.includes(secret), false, "the captured API process output contains no owner token or password");
    }

    const allActionWrites = networkRequests.filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/ai/advisor/actions"));
    assert.deepEqual(
      allActionWrites.map((request) => `${request.method} ${pathnameOf(request.url)}`),
      [`PATCH /api/v1/ai/advisor/actions/${originalActionID}/replace`, `POST /api/v1/ai/advisor/actions/${appliedActionID}/confirm`],
      "the whole browser run issued exactly one replace and one confirm for the card",
    );
    const allTransactionWrites = networkRequests.filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && pathnameOf(request.url).startsWith("/api/v1/transactions"));
    assert.deepEqual(allTransactionWrites, [], "the browser issued no direct transaction write; only the confirm endpoint mutated the jar assignment");

    console.log("PASS: real-API assistant jar acceptance — the real Go API persisted a deterministic fallback jar card from `jar_context`, the real root router painted it from persisted history at 375 px, row 1 changed to jar 2 and row 2 was removed, exactly one PATCH replace then one POST confirm under owner A's Bearer moved only row 1 to jar 2 at version 2, the original card was superseded and the replacement applied with its receipt, a confirm replay added no second write, both deep-link reloads (375 px and 1440 px) painted the applied card without overflow, a fresh owner-B document painted no A card/financial data, B got a real 404 for A's action and changed no A row, and the run used no external AI provider, token/password in URLs, console or API logs.");
  } finally {
    try { socket?.close(); } catch { /* ignore */ }
    try { chrome?.kill("SIGKILL"); } catch { /* ignore */ }
    if (chrome) await waitForExit(chrome, 5_000);
    try { await viteServer?.close(); } catch { /* ignore */ }
    try { apiProcess?.kill("SIGTERM"); } catch { /* ignore */ }
    if (apiProcess) await waitForExit(apiProcess, 5_000);
    try { redisProcess?.kill("SIGKILL"); } catch { /* ignore */ }
    if (redisProcess) await waitForExit(redisProcess, 5_000);
    try { await new Promise((resolve) => fakeProvider?.close(() => resolve())); } catch { /* ignore */ }
    if (databaseCreated) {
      await run("dropdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, "--if-exists", databaseName]).catch(() => undefined);
    }
    if (chromeProfile) await rm(chromeProfile, { recursive: true, force: true }).catch(() => undefined);
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
});
