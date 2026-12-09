// Disposable REAL-API Finance Assistant generic-confirmation acceptance for
// the six remaining persisted proposal actions:
//   update_transaction, delete_transaction, recategorize_transaction,
//   transfer_wallet, create_category, update_category.
//
// Continuation of scripts/assistant-generic-real-api.test.mjs (which covers
// create_transaction) per the "Six-action real-API continuation" section of
// docs/work/tickets/WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210-DETAIL_DESIGN.md.
//
// It does not stub browser HTTP and it never writes with SQL. It:
// 1. Builds and runs the real Go migration/API binaries on a uniquely named
//    disposable PostgreSQL database plus an ephemeral loopback Redis.
// 2. Creates two synthetic owners through supported development auth.
// 3. Seeds owner A's wallets, categories and three ordinary transactions only
//    through supported HTTP APIs before any proposal exists.
// 4. Runs six sequential synchronous advisor messages against a loopback
//    OpenAI-compatible provider fixture. Every scenario calls the required
//    fresh read tool(s) first (get_transaction, get_category,
//    get_wallet_balances), honoring the run-local proposal snapshot contract
//    in AdvisorResourceSnapshots: update_transaction also references the
//    wallet and category, so its run reads all three before proposing;
//    create_category needs no read. Then comes the propose_* tool, then final
//    text. No proposal row is inserted by SQL.
// 5. Inspects each persisted pending part (transaction_confirmation /
//    transfer_confirmation / category_confirmation) and, at 375 px, confirms
//    each card with exactly one real browser POST
//    /api/v1/ai/advisor/actions/{id}/confirm under owner A's Bearer, with no
//    write before the click and no direct browser transaction/category write.
// 6. Asserts the observed first dispatch status (200/201/204 per action),
//    API and read-only SQL state, replay with no second write, applied
//    reload, 375/1440 layout, and fresh owner-B document isolation with real
//    cross-owner 404s.
// 7. Explicitly reproduces the omitted-field effects the independent design
//    review flagged as possibly destructive:
//      * update_transaction with omitted occurred_at/note (card shows neither)
//        — actual persisted result is recorded, not silently accepted;
//      * update_category with omitted wallet_ids/parent_id/icon_key.
//    Those are API/proposal semantics decisions; this test documents the real
//    behavior with loud diagnostics so a human can resolve the semantics.
//
// Run from the app directory:
//   node --test scripts/assistant-generic-siblings-real-api.test.mjs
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>assistant siblings real api</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:assistant-siblings-real-api'></script></body></html>`;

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

window.__h = {
  text() { return document.body.innerText; },
  path() { return location.pathname + location.search; },
  sessionOwner() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
  conversationPointer() { return CONVERSATION_KEY ? (localStorage.getItem(CONVERSATION_KEY) || "") : ""; },
  clickText(label) {
    const button = buttonByText(label);
    if (!button) throw new Error("button not found: " + label);
    button.click();
    return true;
  },
  cardText(title) {
    const groups = Array.prototype.slice.call(document.querySelectorAll('[role="group"]'));
    const found = groups.find((group) => (group.getAttribute("aria-label") || "") === title);
    return found ? (found.innerText || found.textContent || "") : "";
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
    name: "assistant-siblings-real-api-harness",
    resolveId(id) {
      if (id === "virtual:assistant-siblings-real-api") return "\0virtual:assistant-siblings-real-api";
      return null;
    },
    load(id) {
      if (id === "\0virtual:assistant-siblings-real-api") return HARNESS_SOURCE;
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

test("real-API assistant siblings acceptance: update/delete/recategorize transaction, wallet transfer, create/update category — provider-driven persisted proposals, one browser confirm each, first-dispatch statuses, API/SQL readback, replay safety, omitted-field effect report, reloads, owner isolation, 375 px/1440 px", { timeout: 900_000 }, async (t) => {
  const missing = await findMissingPrerequisites();
  if (missing.length > 0) {
    const message = `BLOCKED: real-API assistant siblings E2E prerequisites are unavailable: ${missing.join("; ")}`;
    t.diagnostic(message);
    console.error(message);
    throw new Error(message);
  }

  const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const databaseName = `mypocket_e2e_assistant_siblings_${suffix.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;
  const databaseURL = `postgres://${encodeURIComponent(USER)}@127.0.0.1:5432/${databaseName}?sslmode=disable`;
  const ownerEmailA = `assistant-siblings-a-${suffix}@example.test`;
  const ownerEmailB = `assistant-siblings-b-${suffix}@example.test`;
  const ownerPasswordA = `e2e-${randomBytes(18).toString("base64url")}`;
  const jwtSecret = randomBytes(48).toString("hex");
  const accountTimezone = "Asia/Ho_Chi_Minh";
  const aiKey = `synthetic-siblings-${suffix}`;

  // Seeded identifiers (filled through supported APIs only).
  const walletNameA = `Ví nguồn trợ lý ${suffix}`;
  const walletNameB = `Ví đích trợ lý ${suffix}`;
  const categoryNameExpense = `Chi cần sửa ${suffix}`;
  const categoryNameRecategorize = `Chi mới để đổi ${suffix}`;
  const categoryNameIncome = `Thu cần xóa ${suffix}`;
  const categoryNameParent = `Nhóm cha trợ lý ${suffix}`;
  const categoryNameTarget = `Nhóm cần cập nhật ${suffix}`;
  const categoryNameTargetUpdated = `Nhóm đã cập nhật ${suffix}`;
  const categoryNameCreated = `Danh mục thêm mới ${suffix}`;

  const SEED_INSTANT = "2026-12-02T02:15:00Z";
  const SEED_INSTANT_SQL = "2026-12-02T02:15:00"; // to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS')
  const UPDATE_FROM_AMOUNT = 100_000;
  const UPDATE_TO_AMOUNT = 60_000;
  const DELETE_AMOUNT = 70_000;
  const RECAT_AMOUNT = 80_000;
  const TRANSFER_AMOUNT = 90_000;
  const UPDATE_NOTE = "Ghi chú gốc cần giữ khi sửa";
  const RECAT_NOTE = "Ghi chú gốc cần giữ khi đổi danh mục";

  // Per-scenario conversation copy. Titles and confirm labels mirror
  // GENERIC_ACTION_COPY in app/src/atomic/molecules/FinanceAssistantPart.tsx.
  const appliedCopy = "Đã thực hiện sau khi bạn xác nhận.";
  const sUpdate = { key: "update", title: "Sửa giao dịch", confirm: "Xác nhận sửa giao dịch", part: "transaction_confirmation", action: "update_transaction", status: 200 };
  const sDelete = { key: "delete", title: "Xóa giao dịch", confirm: "Xác nhận xóa giao dịch", part: "transaction_confirmation", action: "delete_transaction", status: 204 };
  const sRecat = { key: "recat", title: "Đổi danh mục", confirm: "Xác nhận đổi danh mục", part: "transaction_confirmation", action: "recategorize_transaction", status: 200 };
  const sTransfer = { key: "transfer", title: "Chuyển tiền giữa ví", confirm: "Xác nhận chuyển tiền", part: "transfer_confirmation", action: "transfer_wallet", status: 201 };
  const sCreateCategory = { key: "create-category", title: "Danh mục mới", confirm: "Xác nhận tạo danh mục", part: "category_confirmation", action: "create_category", status: 201 };
  const sUpdateCategory = { key: "update-category", title: "Sửa danh mục", confirm: "Xác nhận sửa danh mục", part: "category_confirmation", action: "update_category", status: 200 };
  const scenarios = [sUpdate, sDelete, sRecat, sTransfer, sCreateCategory, sUpdateCategory];
  const promptText = {
    [sUpdate.key]: `Hãy sửa khoản chi của tôi theo đề xuất để tôi bấm xác nhận (${suffix}).`,
    [sDelete.key]: `Hãy chuẩn bị xóa đúng một khoản thu của tôi để tôi bấm xác nhận (${suffix}).`,
    [sRecat.key]: `Hãy chuẩn bị đổi danh mục của một khoản chi của tôi để tôi bấm xác nhận (${suffix}).`,
    [sTransfer.key]: `Hãy chuẩn bị chuyển tiền giữa hai ví của tôi để tôi bấm xác nhận (${suffix}).`,
    [sCreateCategory.key]: `Hãy chuẩn bị một danh mục chi mới để tôi bấm xác nhận (${suffix}).`,
    [sUpdateCategory.key]: `Hãy chuẩn bị sửa tên một danh mục của tôi để tôi bấm xác nhận (${suffix}).`,
  };
  const finalText = {
    [sUpdate.key]: `Thẻ sửa giao dịch đã sẵn sàng; bạn xem và bấm xác nhận nhé.`,
    [sDelete.key]: `Thẻ xóa đã sẵn sàng; bạn xem và bấm xác nhận nhé.`,
    [sRecat.key]: `Thẻ đổi danh mục đã sẵn sàng; bạn xem và bấm xác nhận nhé.`,
    [sTransfer.key]: `Thẻ chuyển tiền đã sẵn sàng; bạn xem và bấm xác nhận nhé.`,
    [sCreateCategory.key]: `Thẻ tạo danh mục đã sẵn sàng; bạn xem và bấm xác nhận nhé.`,
    [sUpdateCategory.key]: `Thẻ sửa danh mục đã sẵn sàng; bạn xem và bấm xác nhận nhé.`,
  };
  // Provider request count expected after each scenario's advisor message
  // (reads + proposal + final text per the design table; update also reads
  // the referenced wallet and category for the run-local snapshot contract).
  const cumulativeProviderTurns = [5, 8, 12, 15, 17, 20];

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

  const seed = { w1: null, w2: null, c1: null, c2: null, ci: null, cp: null, cu: null, tUpdate: null, tDelete: null, tRecat: null };
  const providerRequests = [];

  try {
    await run("createdb", ["-h", "127.0.0.1", "-p", "5432", "-U", USER, databaseName]);
    databaseCreated = true;

    workDir = await mkdtemp(path.join(os.tmpdir(), "mypocket-assistant-siblings-real-api-"));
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

    // Local loopback OpenAI-compatible provider. It is not an external AI
    // provider: the REAL Go advisor client posts its tool loop here. The
    // twenty scripted turns follow the design table — fresh read tool(s),
    // then the propose_* tool, then final text per scenario. Only
    // create_category needs no read; the update run additionally reads the
    // referenced wallet and category because the run-local proposal snapshot
    // contract requires every referenced resource to have been read. Script
    // entries resolve lazily so the seeded UUIDs can be created first through
    // supported APIs.
    const toolCallResponse = (callID, name, args) => ({
      id: `chatcmpl-${callID}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "synthetic-siblings-model",
      usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: callID, type: "function", function: { name, arguments: JSON.stringify(args) } }],
        },
      }],
    });
    const finalTextResponse = (text) => ({
      id: `chatcmpl-final-${suffix}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "synthetic-siblings-model",
      usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }],
    });
    const providerScript = [
      // update_transaction: fresh get_transaction + get_wallet_balances +
      // get_category. The run-local proposal snapshot contract
      // (AdvisorResourceSnapshots.ValidateProposal) requires every referenced
      // resource — transaction, wallet and category — to have been read in
      // this run, so the propose tool itself re-reads all three. The proposal
      // omits occurred_at/note/included_in_reports (the reviewed omission
      // case), then final text.
      () => toolCallResponse(`call-read-update-1-${suffix}`, "get_transaction", { transaction_id: seed.tUpdate.id }),
      () => toolCallResponse(`call-read-update-2-${suffix}`, "get_wallet_balances", { wallet_ids: [seed.w1.id] }),
      () => toolCallResponse(`call-read-update-3-${suffix}`, "get_category", { category_id: seed.c1.id }),
      () => toolCallResponse(`call-propose-update-${suffix}`, "propose_update_transaction", {
        transaction_id: seed.tUpdate.id,
        wallet_id: seed.w1.id,
        category_id: seed.c1.id,
        type: "expense",
        amount: UPDATE_TO_AMOUNT,
        expected_version: 1,
      }),
      () => finalTextResponse(finalText[sUpdate.key]),
      // delete_transaction: fresh get_transaction, propose, final text.
      () => toolCallResponse(`call-read-delete-${suffix}`, "get_transaction", { transaction_id: seed.tDelete.id }),
      () => toolCallResponse(`call-propose-delete-${suffix}`, "propose_delete_transaction", {
        transaction_id: seed.tDelete.id,
        expected_version: 1,
      }),
      () => finalTextResponse(finalText[sDelete.key]),
      // recategorize_transaction: fresh get_transaction + get_category,
      // propose, final text.
      () => toolCallResponse(`call-read-recat-1-${suffix}`, "get_transaction", { transaction_id: seed.tRecat.id }),
      () => toolCallResponse(`call-read-recat-2-${suffix}`, "get_category", { category_id: seed.c2.id }),
      () => toolCallResponse(`call-propose-recat-${suffix}`, "propose_recategorize_transaction", {
        transaction_id: seed.tRecat.id,
        category_id: seed.c2.id,
        expected_version: 1,
      }),
      () => finalTextResponse(finalText[sRecat.key]),
      // transfer_wallet: fresh get_wallet_balances covering both wallets,
      // propose (omitting occurred_at/note), final text.
      () => toolCallResponse(`call-read-transfer-${suffix}`, "get_wallet_balances", { wallet_ids: [seed.w1.id, seed.w2.id] }),
      () => toolCallResponse(`call-propose-transfer-${suffix}`, "propose_transfer_wallet", {
        source_wallet_id: seed.w1.id,
        destination_wallet_id: seed.w2.id,
        amount: TRANSFER_AMOUNT,
      }),
      () => finalTextResponse(finalText[sTransfer.key]),
      // create_category: no read (no references proposed), propose, final text.
      () => toolCallResponse(`call-propose-create-category-${suffix}`, "propose_create_category", {
        name: categoryNameCreated,
        kind: "expense",
      }),
      () => finalTextResponse(finalText[sCreateCategory.key]),
      // update_category: fresh get_category, propose (omitting
      // wallet_ids/parent_id/icon_key — the reviewed omission case), final.
      () => toolCallResponse(`call-read-update-category-${suffix}`, "get_category", { category_id: seed.cu.id }),
      () => toolCallResponse(`call-propose-update-category-${suffix}`, "propose_update_category", {
        category_id: seed.cu.id,
        name: categoryNameTargetUpdated,
        kind: "expense",
        expected_version: 1,
      }),
      () => finalTextResponse(finalText[sUpdateCategory.key]),
    ];
    assert.equal(providerScript.length, 20, "exactly twenty scripted provider turns across the six scenarios");
    fakeProvider = http.createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        providerRequests.push({ url: request.url, headers: lowerHeaders(request.headers), body: Buffer.concat(chunks).toString("utf8") });
        const next = providerScript[providerRequests.length - 1];
        if (!next) {
          response.statusCode = 503;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ error: "synthetic provider sequence exhausted" }));
          return;
        }
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(next()));
      });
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
        SEED_USER_NAME: "Assistant Siblings Owner A",
        SEED_USER_PASSWORD: ownerPasswordA,
        AI_BASE_URL: `http://127.0.0.1:${fakeProviderPort}/v1`,
        AI_API_KEY: aiKey,
        AI_MODEL: "synthetic-siblings-model",
        AI_STORE_USAGE: "false",
        AI_ADVISOR_GROUNDING_ENABLED: "false",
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
    const ownerBSubject = `assistant-siblings-b-${suffix}`;
    const fixtureCallback = `${apiOrigin}/api/v1/auth/google/callback?subject=${encodeURIComponent(ownerBSubject)}&email=${encodeURIComponent(ownerEmailB)}&email_verified=true&name=${encodeURIComponent("Assistant Siblings Owner B")}`;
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
    // columns: id | wallet_id | category_id | type | amount | version | note | occurred_at(UTC) | included_in_reports
    const txRow = (id) => sqlRows(`SELECT id, wallet_id, coalesce(category_id::text, ''), type, amount::text, version::text, coalesce(note, ''), to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'), included_in_reports::text FROM transactions WHERE id = ${sqlLiteral(id)}`);
    const txRowsAll = (ownerID) => sqlRows(`SELECT id, wallet_id, coalesce(category_id::text, ''), type, amount::text, version::text, coalesce(note, ''), to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'), included_in_reports::text FROM transactions WHERE owner_id = ${sqlLiteral(ownerID)} ORDER BY occurred_at, id`);
    const txExistsAtOrAfter = (id, isoMarker) => sqlRows(`SELECT count(*) FROM transactions WHERE id = ${sqlLiteral(id)} AND occurred_at > timestamptz ${sqlLiteral(isoMarker)}`);
    const categoryRow = (id) => sqlRows(`SELECT version::text, icon_key, coalesce(parent_id, ''), name, kind FROM categories WHERE id = ${sqlLiteral(id)}`);
    const categoryLinks = (id) => sqlRows(`SELECT wallet_id FROM category_wallets WHERE category_id = ${sqlLiteral(id)} ORDER BY wallet_id`);
    const confirmationRows = (conversationID) => sqlRows(`SELECT part->'data'->'view'->>'action_id', part->'data'->'view'->>'status', part->'data'->'view'->>'revision' FROM advisor_messages m, jsonb_array_elements(m.parts) AS part WHERE m.conversation_id = ${sqlLiteral(conversationID)} AND part->>'type' IN ('transaction_confirmation', 'transfer_confirmation', 'category_confirmation') ORDER BY m.seq, coalesce(part->'data'->'view'->>'action_id', '')`);
    const conversationCount = async (ownerID) => Number((await sqlRows(`SELECT count(*) FROM advisor_conversations WHERE owner_id = ${sqlLiteral(ownerID)}`))[0][0]);
    const actionStatusRow = async (conversationIDValue, actionID) => {
      const rows = (await confirmationRows(conversationIDValue)).filter((row) => row[0] === actionID);
      assert.equal(rows.length, 1, `SQL sees exactly one persisted confirmation row for the clicked action`);
      return rows[0];
    };

    // ------------------------------------------------------------------
    // Seed owner A through supported HTTP APIs only. The three transactions
    // exist BEFORE any proposal so each confirm mutates a real row.
    // ------------------------------------------------------------------
    const createWallet = async (name) => {
      const response = await apiA("/wallets", { method: "POST", body: { name, type: "basic", opening_balance: 0, is_in_total: true } });
      assert.equal(response.status, 201, `the synthetic wallet ${name} creation failed with HTTP ${response.status}: ${response.text}`);
      assert.match(response.json.data.id, UUID_RE, `wallet ${name} has a UUID`);
      return response.json.data;
    };
    seed.w1 = await createWallet(walletNameA);
    seed.w2 = await createWallet(walletNameB);

    const createCategory = async (body) => {
      const response = await apiA("/categories", { method: "POST", body });
      assert.equal(response.status, 201, `the synthetic category creation failed with HTTP ${response.status}: ${response.text}`);
      assert.match(response.json.data.id, UUID_RE, "the synthetic category has a UUID");
      return response.json.data;
    };
    seed.c1 = await createCategory({ name: categoryNameExpense, kind: "expense", wallet_ids: [seed.w1.id], icon_key: "coffee" });
    seed.c2 = await createCategory({ name: categoryNameRecategorize, kind: "expense", wallet_ids: [seed.w1.id], icon_key: "shopping" });
    seed.ci = await createCategory({ name: categoryNameIncome, kind: "income", icon_key: "gift" });
    seed.cp = await createCategory({ name: categoryNameParent, kind: "expense", icon_key: "tag" });
    seed.cu = await createCategory({ name: categoryNameTarget, kind: "expense", parent_id: seed.cp.id, wallet_ids: [seed.w1.id], icon_key: "coffee" });

    const createTransaction = async (body) => {
      const response = await apiA("/transactions", { method: "POST", body });
      assert.equal(response.status, 201, `the synthetic transaction creation failed with HTTP ${response.status}: ${response.text}`);
      assert.match(response.json.data.id, UUID_RE, "the synthetic transaction has a UUID id");
      return response.json.data;
    };
    seed.tUpdate = await createTransaction({ wallet_id: seed.w1.id, category_id: seed.c1.id, type: "expense", amount: UPDATE_FROM_AMOUNT, occurred_at: SEED_INSTANT, note: UPDATE_NOTE, included_in_reports: true });
    seed.tDelete = await createTransaction({ wallet_id: seed.w1.id, category_id: seed.ci.id, type: "income", amount: DELETE_AMOUNT, occurred_at: SEED_INSTANT, included_in_reports: true });
    seed.tRecat = await createTransaction({ wallet_id: seed.w1.id, category_id: seed.c1.id, type: "expense", amount: RECAT_AMOUNT, occurred_at: SEED_INSTANT, note: RECAT_NOTE, included_in_reports: true });

    assert.equal((await txRowsAll(ownerA.id)).length, 3, "SQL confirms owner A starts with the three seeded transactions");
    assert.deepEqual((await categoryLinks(seed.cu.id)).map((row) => row[0]), [seed.w1.id], "the seeded update-category target has one wallet link");
    assert.deepEqual((await categoryRow(seed.cu.id))[0], ["1", "coffee", seed.cp.id, categoryNameTarget, "expense"], "the seeded update-category target starts at version 1 with its parent, icon and name");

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

    chromeProfile = await mkdtemp(path.join(os.tmpdir(), "mypocket-assistant-siblings-real-api-chrome-"));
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

    const text = () => evaluate("window.__h.text()");
    const hasText = async (needle) => (await text()).includes(needle);
    const pathValue = () => evaluate("window.__h.path()");
    const sessionOwner = () => evaluate("window.__h.sessionOwner()");
    const conversationPointer = () => evaluate("window.__h.conversationPointer()");
    const cardText = (title) => evaluate(`window.__h.cardText(${JSON.stringify(title)})`);
    const layout = () => evaluate("window.__h.overflow()");
    const buttonState = (label) => evaluate(`window.__h.buttonState(${JSON.stringify(label)})`);
    const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);

    const waitForHarness = () => waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the real root-page harness to load", 60_000);
    const waitForBody = (needle, timeout = 30_000) => waitFor(() => hasText(needle), `the body to show ${needle}`, timeout);

    const navigate = async (pathName) => {
      await call("Page.navigate", { url: `${webOrigin}${pathName}` });
      await waitForHarness();
      await waitFor(async () => (await pathValue()) === pathName, `the route ${pathName}`, 20_000);
    };

    const assertNoOverflow = async (label, width) => {
      const metrics = await layout();
      const verticalScrollbarInset = width >= 1440 ? 20 : 0;
      assert.ok(metrics.clientWidth <= width && metrics.clientWidth >= width - verticalScrollbarInset, `${label}: the route lays out inside a ${width} px viewport (clientWidth ${metrics.clientWidth})`);
      assert.ok(metrics.scrollWidth <= metrics.clientWidth, `${label}: document scrollWidth ${metrics.scrollWidth} must fit clientWidth ${metrics.clientWidth}px`);
      assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth, `${label}: body scrollWidth ${metrics.bodyScrollWidth} must fit clientWidth ${metrics.clientWidth}px`);
    };

    const browserApiRequests = () => networkRequests.filter((request) => request.url.startsWith(`${webOrigin}/api/`));
    const writeRequestsIn = (slice) => slice.filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
      && (pathnameOf(request.url).startsWith("/api/v1/ai/advisor/actions")
        || pathnameOf(request.url).startsWith("/api/v1/transactions")
        || pathnameOf(request.url).startsWith("/api/v1/categories")));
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

    // Same owner-scoped storage segments the app's ownerScopedStorage helper
    // builds for the same-origin API base and owner A's id.
    const originSegment = encodeURIComponent(webOrigin.toLowerCase()).replaceAll(".", "%2E");
    const conversationKey = `mypocket.owner.v1.${originSegment}.${encodeURIComponent(ownerA.id)}.${encodeURIComponent("advisor.conversation").replaceAll(".", "%2E")}`;

    // ------------------------------------------------------------------
    // Advisor helpers.
    // ------------------------------------------------------------------
    let conversationID = "";
    // One conversation rotates its generation only on explicit reset, so every
    // run and card in this conversation shares one positive generation value.
    let conversationGeneration = null;
    const loadPendingCard = async (scenario) => {
      const historyResponse = await apiA(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
      assert.equal(historyResponse.status, 200, "owner A can read the persisted conversation");
      const cards = historyResponse.json.data
        .flatMap((message) => message.parts)
        .filter((part) => part.type === scenario.part && part.data?.view?.action === scenario.action);
      assert.equal(cards.length, 1, `the persisted conversation holds exactly one ${scenario.action} card`);
      const view = cards[0].data.view;
      assert.ok(typeof view.action_id === "string" && view.action_id.length > 0, `the persisted ${scenario.action} card has an action id`);
      assert.equal(view.status, "pending", `the persisted ${scenario.action} card is pending`);
      assert.equal(view.conversation_id, conversationID, `the persisted ${scenario.action} card is bound to the conversation`);
      if (conversationGeneration === null) {
        conversationGeneration = Number(view.generation);
        assert.ok(Number.isInteger(conversationGeneration) && conversationGeneration > 0, `the persisted ${scenario.action} card carries the conversation generation`);
      } else {
        assert.equal(Number(view.generation), conversationGeneration, `the ${scenario.action} card runs inside the same unconsumed conversation generation`);
      }
      assert.equal(view.revision, 1, `the fresh ${scenario.action} card starts at revision 1`);
      const row = await actionStatusRow(conversationID, view.action_id);
      assert.deepEqual(row, [view.action_id, "pending", "1"], `SQL confirms the ${scenario.action} card is the only pending row for that action id`);
      return view;
    };

    const submitScenario = async (scenario) => {
      const response = await apiA("/ai/advisor/messages", {
        method: "POST",
        body: { client_request_id: `assistant-siblings-${suffix}-${scenario.key}`, text: promptText[scenario.key] },
      });
      assert.equal(response.status, 200, `the synchronous ${scenario.action} advisor message failed with HTTP ${response.status}: ${response.text}`);
      assert.equal(response.json.data.status, "completed", `the ${scenario.action} advisor run completed synchronously`);
      if (!conversationID) {
        conversationID = response.json.data.conversation_id;
        assert.ok(typeof conversationID === "string" && conversationID.length > 0, "the real API returned a persisted conversation id");
      } else {
        assert.equal(response.json.data.conversation_id, conversationID, `the ${scenario.action} advisor message continues owner A's conversation`);
      }
      const expectedTurns = cumulativeProviderTurns[scenarios.indexOf(scenario)];
      assert.equal(providerRequests.length, expectedTurns, `the advisor loop made exactly the scripted ${scenario.action} provider turns (total ${providerRequests.length})`);
      const view = await loadPendingCard(scenario);
      scenario.view = view;
      return view;
    };

    // The boot script injects owner A's session and the persisted
    // conversation pointer for every navigation of this tab, mirroring what
    // the stock app itself would have stored. It is registered after the
    // first advisor message pins the conversation id.
    let bootScript = null;
    const installBootScript = async () => {
      if (bootScript) return;
      bootScript = await call("Page.addScriptToEvaluateOnNewDocument", {
        source: `window.__E2E_SESSION = ${JSON.stringify(sessionA)};
          window.__E2E_CONVERSATION_KEY = ${JSON.stringify(conversationKey)};
          window.__E2E_CONVERSATION_ID = ${JSON.stringify(conversationID)};
          window.__e2eBootErrors = [];
          window.addEventListener("error", (event) => { window.__e2eBootErrors.push(String(event.message) + " @ " + String(event.filename || "") + ":" + String(event.lineno || "")); });
          window.addEventListener("unhandledrejection", (event) => { window.__e2eBootErrors.push("unhandled: " + String(event.reason)); });`,
      });
    };

    // One scenario in the browser: open the persisted pending card, verify it
    // paints with no write, click its confirm exactly once and prove the
    // observed first-dispatch status. pendingText checks run pre-click.
    const confirmInBrowser = async (scenario, checkPending) => {
      const loadMarker = networkRequests.length;
      await navigate("/assistant");
      await waitForBody("Finance Assistant");
      await waitForBody(scenario.title);
      const pendingText = await cardText(scenario.title);
      assert.ok(pendingText.length > 0, `the persisted ${scenario.action} card paints a review card`);
      assert.equal(pendingText.includes(scenario.view.action_id), false, `the ${scenario.action} card never paints the raw action id`);
      assert.equal(pendingText.includes(conversationID), false, `the ${scenario.action} card never paints the raw conversation id`);
      assert.equal(await sessionOwner(), ownerA.id, "the browser still stores the real synthetic owner A session");
      assert.equal(await conversationPointer(), conversationID, "the browser still holds the persisted owner-A conversation pointer");
      assert.equal(await evaluate("window.innerWidth"), 375, "the browser renders the real route at 375 px");
      assert.deepEqual(
        writeRequestsIn(networkRequests.slice(loadMarker)).map((request) => `${request.method} ${pathnameOf(request.url)}`),
        [],
        `opening the persisted ${scenario.action} card sends no action, transaction or category write`,
      );
      const state = await buttonState(scenario.confirm);
      assert.equal(state.exists, true, `the pending ${scenario.action} card offers its confirm button`);
      assert.equal(state.disabled, false, `the ${scenario.action} confirm is enabled before the click`);
      if (checkPending) await checkPending(pendingText);
      await assertNoOverflow(`375 px pending ${scenario.action} card`, 375);
      // Exactly one confirm click.
      const clickMarker = networkRequests.length;
      const clickStartedAtISO = new Date(Date.now() - 2_000).toISOString();
      await clickText(scenario.confirm);
      // Older cards already paint the applied copy, so wait on THIS card's
      // own applied state rather than the shared success text.
      await waitFor(async () => (await cardText(scenario.title)).includes(appliedCopy), `the ${scenario.action} card to paint the persisted applied state`, 45_000);
      const appliedText = await cardText(scenario.title);
      assert.ok(appliedText.includes(appliedCopy), `the ${scenario.action} card paints success only after the real first-dispatch resource: ${appliedText}`);
      const writes = writeRequestsIn(networkRequests.slice(clickMarker));
      assert.equal(writes.length, 1, `the ${scenario.action} card sends exactly one confirm: ${JSON.stringify(writes.map((item) => `${item.method} ${pathnameOf(item.url)}`))}`);
      const confirmRequest = writes[0];
      assert.equal(confirmRequest.method, "POST", `the ${scenario.action} action request is the confirm POST`);
      assert.equal(pathnameOf(confirmRequest.url), `/api/v1/ai/advisor/actions/${scenario.view.action_id}/confirm`, `the ${scenario.action} confirm targets the persisted original action`);
      assert.equal(confirmRequest.headers.authorization, `Bearer ${tokenA}`, `the ${scenario.action} confirm uses owner A's real Bearer`);
      const confirmBody = JSON.parse(confirmRequest.postData);
      assert.deepEqual(confirmBody, { conversation_id: conversationID, generation: Number(scenario.view.generation) }, `the ${scenario.action} confirm carries exactly the persisted conversation binding`);
      const confirmResponseEntry = networkResponses.find((response) => response.requestId === confirmRequest.requestId);
      assert.equal(confirmResponseEntry?.status, scenario.status, `the ${scenario.action} first dispatch returned the expected status (HTTP ${confirmResponseEntry?.status})`);
      return { confirmRequest, observedStatus: confirmResponseEntry?.status, clickStartedAtISO, appliedText, pendingText };
    };

    const replayConfirm = async (actionID, generation, label) => {
      const direct = await apiA(`/ai/advisor/actions/${actionID}/confirm`, {
        method: "POST",
        body: { conversation_id: conversationID, generation },
      });
      assert.equal(direct.status, 200, `the ${label} confirm replay failed with HTTP ${direct.status}: ${direct.text}`);
      assert.equal(direct.json.data.status, "applied", `the ${label} replay reports the already-applied action`);
      assert.equal(direct.json.data.receipt?.action_id, actionID, `the ${label} replay returns the stored receipt`);
      const row = await actionStatusRow(conversationID, actionID);
      assert.deepEqual(row, [actionID, "applied", "1"], `SQL confirms the ${label} replay left the persisted action state unchanged`);
    };

    // ------------------------------------------------------------------
    // Scenario 1 — update_transaction (omitted occurred_at/note).
    // ------------------------------------------------------------------
    const updateCard = await submitScenario(sUpdate);
    await installBootScript();
    assert.equal(updateCard.transaction_id, seed.tUpdate.id, "the persisted update card pins the seeded transaction");
    assert.equal(updateCard.wallet_id, seed.w1.id);
    assert.equal(updateCard.category_id, seed.c1.id);
    assert.equal(updateCard.type, "expense");
    assert.equal(updateCard.amount, UPDATE_TO_AMOUNT);
    assert.ok(!updateCard.occurred_at, "the persisted update card proposed no instant (omitted field under review)");
    assert.equal(updateCard.note ?? null, null, "the persisted update card proposed no note (omitted field under review)");
    assert.equal(updateCard.expected_version, 1, "the persisted update card carries the snapshot version");

    const preUpdate = await txRowsAll(ownerA.id);
    const updateEvidence = await confirmInBrowser(sUpdate, (pendingText) => {
      assert.ok(pendingText.includes("Chi"), `the persisted update card paints the proposed type: ${pendingText}`);
      assert.ok(pendingText.includes(formatVND(UPDATE_TO_AMOUNT)), `the persisted update card paints the proposed amount: ${pendingText}`);
      assert.ok(pendingText.includes("Danh mục đã chọn"), `the persisted update card paints the category reference: ${pendingText}`);
      assert.ok(pendingText.includes("Ví đã chọn"), `the persisted update card paints the wallet reference: ${pendingText}`);
      assert.equal(/Thời điểm/.test(pendingText), false, "the pending update card paints no date row for the omitted instant");
      assert.equal(/Ghi chú/.test(pendingText), false, "the pending update card paints no note row for the omitted note");
    });
    assert.equal(updateEvidence.observedStatus, 200, "the update_transaction first dispatch returned the updated transaction resource");

    const ledgerUpdateResponse = await apiA(`/transactions?wallet_id=${encodeURIComponent(seed.w1.id)}`);
    assert.equal(ledgerUpdateResponse.status, 200);
    const updateRowAPI = (Array.isArray(ledgerUpdateResponse.json.data) ? ledgerUpdateResponse.json.data : ledgerUpdateResponse.json.data?.items ?? []).find((row) => row.id === seed.tUpdate.id);
    assert.ok(updateRowAPI, "the API ledger still lists the updated transaction");
    assert.equal(updateRowAPI.amount, UPDATE_TO_AMOUNT);
    assert.equal(updateRowAPI.type, "expense");
    assert.equal(updateRowAPI.category_id, seed.c1.id);
    assert.equal(updateRowAPI.version, 2, "the updated row advanced to version 2");

    const updateRowSQL = (await txRow(seed.tUpdate.id))[0];
    assert.deepEqual(
      updateRowSQL.slice(0, 6),
      [seed.tUpdate.id, seed.w1.id, seed.c1.id, "expense", String(UPDATE_TO_AMOUNT), "2"],
      "SQL agrees with the API on the updated row at version +1 with no extra row",
    );
    assert.equal((await txRowsAll(ownerA.id)).length, preUpdate.length, "SQL confirms the update created no extra row");
    assert.equal(updateRowSQL[8], "true", "SQL confirms the omitted included_in_reports kept the row reportable");
    // OMITTED-FIELD EFFECT — recorded honestly, not accepted as parity. The
    // canonical replacement handler defaulted the omitted instant to now and
    // wrote the omitted note as null; the card showed neither change.
    assert.notEqual(updateRowSQL[7], SEED_INSTANT_SQL, "the omitted occurred_at did not keep the seeded instant");
    assert.equal((await txExistsAtOrAfter(seed.tUpdate.id, updateEvidence.clickStartedAtISO))[0][0], "1", "the omitted occurred_at reset the row instant to the server's now (destructive omission effect)");
    assert.equal(updateRowSQL[6], "", "SQL confirms the omitted note was cleared by the complete-replacement update (destructive omission effect)");
    t.diagnostic(`OMITTED-FIELD EFFECT (reported, not accepted as parity): update_transaction proposal omitted occurred_at and note; after confirm the row instant was reset to server now (was ${SEED_INSTANT_SQL}) and the note was cleared (was ${JSON.stringify(UPDATE_NOTE)}), while included_in_reports stayed true. The persisted card displayed neither change before the click.`);

    // ------------------------------------------------------------------
    // Scenario 2 — delete_transaction.
    // ------------------------------------------------------------------
    const deleteCard = await submitScenario(sDelete);
    assert.equal(deleteCard.transaction_id, seed.tDelete.id, "the persisted delete card pins the seeded transaction");
    assert.equal(deleteCard.expected_version, 1);
    assert.ok(deleteCard.amount === undefined || deleteCard.amount === null, "the delete card carries no replacement amount");

    const preDelete = await txRowsAll(ownerA.id);
    const deleteEvidence = await confirmInBrowser(sDelete, (pendingText) => {
      assert.ok(pendingText.includes("Giao dịch đã chọn"), `the persisted delete card references the chosen transaction generically: ${pendingText}`);
      assert.ok(pendingText.includes("Giao dịch sẽ bị xóa khỏi sổ và số dư ví thay đổi."), `the destructive delete warning is visible: ${pendingText}`);
      assert.equal(pendingText.includes(formatVND(DELETE_AMOUNT)), false, "the delete card paints no replacement amount");
    });
    assert.equal(deleteEvidence.observedStatus, 204, "the delete_transaction first dispatch returned the expected empty 204");

    const afterDelete = await txRowsAll(ownerA.id);
    assert.equal(afterDelete.length, preDelete.length - 1, "exactly the selected ordinary row was removed");
    assert.equal((await txRow(seed.tDelete.id)).length, 0, "SQL confirms the seeded delete target row is gone");
    const updateRowAfterDelete = (await txRow(seed.tUpdate.id))[0];
    assert.deepEqual(updateRowAfterDelete.slice(0, 6), [seed.tUpdate.id, seed.w1.id, seed.c1.id, "expense", String(UPDATE_TO_AMOUNT), "2"], "the earlier update_transaction result stayed untouched");

    // ------------------------------------------------------------------
    // Scenario 3 — recategorize_transaction (contrast: non-proposed fields
    // preserved because the canonical dispatch rebuilds from the row).
    // ------------------------------------------------------------------
    const recatCard = await submitScenario(sRecat);
    assert.equal(recatCard.transaction_id, seed.tRecat.id, "the persisted recategorize card pins the seeded transaction");
    assert.equal(recatCard.category_id, seed.c2.id, "the persisted recategorize card proposes the new category");
    assert.equal(recatCard.expected_version, 1);
    assert.ok(recatCard.amount === undefined || recatCard.amount === null, "the recategorize card proposes no amount change");

    const recatEvidence = await confirmInBrowser(sRecat, (pendingText) => {
      assert.ok(pendingText.includes("Danh mục đã chọn"), `the persisted recategorize card paints the proposed category reference: ${pendingText}`);
      assert.equal(pendingText.includes(formatVND(RECAT_AMOUNT)), false, "the recategorize card paints no amount row");
    });
    assert.equal(recatEvidence.observedStatus, 200, "the recategorize_transaction first dispatch returned the updated transaction resource");

    const recatRowSQL = (await txRow(seed.tRecat.id))[0];
    assert.deepEqual(
      recatRowSQL.slice(0, 6),
      [seed.tRecat.id, seed.w1.id, seed.c2.id, "expense", String(RECAT_AMOUNT), "2"],
      "SQL confirms only the category changed at version 2",
    );
    assert.equal(recatRowSQL[6], RECAT_NOTE, "the recategorize dispatch preserved the row note (rebuilt from the row)");
    assert.equal(recatRowSQL[7], SEED_INSTANT_SQL, "the recategorize dispatch preserved the row instant (rebuilt from the row)");
    assert.equal(recatRowSQL[8], "true", "the recategorize dispatch preserved the report flag");
    assert.equal((await txRowsAll(ownerA.id)).length, afterDelete.length, "the recategorize added no row");
    t.diagnostic("OMITTED-FIELD CONTRAST: recategorize_transaction omits nothing destructive — its confirm payload is rebuilt from the current row, so note/instant/report flag were preserved while update_transaction's complete replacement cleared them.");

    // ------------------------------------------------------------------
    // Scenario 4 — transfer_wallet.
    // ------------------------------------------------------------------
    const transferCard = await submitScenario(sTransfer);
    assert.equal(transferCard.source_wallet_id, seed.w1.id);
    assert.equal(transferCard.destination_wallet_id, seed.w2.id);
    assert.equal(transferCard.amount, TRANSFER_AMOUNT);
    assert.ok(!transferCard.occurred_at, "the persisted transfer card proposed no instant");
    assert.equal(transferCard.note ?? null, null, "the persisted transfer card proposed no note");

    const walletsBalances = async () => {
      const response = await apiA("/wallets");
      assert.equal(response.status, 200);
      const rows = Array.isArray(response.json.data) ? response.json.data : response.json.data?.items ?? [];
      return Object.fromEntries(rows.map((row) => [row.id, row.current_balance]));
    };
    const beforeTransfer = await walletsBalances();
    const rowsBeforeTransfer = await txRowsAll(ownerA.id);
    const transferEvidence = await confirmInBrowser(sTransfer, (pendingText) => {
      assert.ok(pendingText.includes(formatVND(TRANSFER_AMOUNT)), `the persisted transfer card paints the proposed amount: ${pendingText}`);
      assert.ok(pendingText.includes("Ví nguồn đã chọn") && pendingText.includes("Ví đích đã chọn"), `the transfer card references both wallets generically: ${pendingText}`);
      assert.equal(/Thời điểm/.test(pendingText), false, "the pending transfer card paints no date row for the omitted instant");
    });
    assert.equal(transferEvidence.observedStatus, 201, "the transfer_wallet first dispatch returned the created pair");

    const afterTransfer = await txRowsAll(ownerA.id);
    assert.equal(afterTransfer.length, rowsBeforeTransfer.length + 2, "exactly two transfer leg rows were created");
    const transferLegs = await sqlRows(`SELECT id, wallet_id, type, amount::text, transfer_id, included_in_reports::text FROM transactions WHERE owner_id = ${sqlLiteral(ownerA.id)} AND transfer_id IS NOT NULL ORDER BY wallet_id`);
    assert.equal(transferLegs.length, 2, "SQL sees exactly the two opposite rows sharing the transfer identity");
    const [legOut, legIn] = transferLegs;
    assert.equal(legOut[1], seed.w1.id, "the expense leg leaves the source wallet");
    assert.equal(legOut[2], "expense");
    assert.equal(legIn[1], seed.w2.id, "the income leg lands in the destination wallet");
    assert.equal(legIn[2], "income");
    assert.equal(legOut[3], String(TRANSFER_AMOUNT), "the source leg carries the proposed amount");
    assert.equal(legIn[3], String(TRANSFER_AMOUNT), "the destination leg carries the proposed amount");
    assert.equal(legOut[4], legIn[4], "both legs share one transfer id");
    assert.match(legOut[4], UUID_RE, "the shared transfer id is a UUID");
    assert.equal(legOut[5], "false", "the transfer legs are excluded from reports");
    assert.equal(legIn[5], "false", "the transfer legs are excluded from reports");
    const afterTransferBalances = await walletsBalances();
    assert.equal(afterTransferBalances[seed.w1.id] - beforeTransfer[seed.w1.id], -TRANSFER_AMOUNT, "the source wallet balance moved by exactly the transferred amount");
    assert.equal(afterTransferBalances[seed.w2.id] - beforeTransfer[seed.w2.id], TRANSFER_AMOUNT, "the destination wallet balance moved by exactly the transferred amount");

    // ------------------------------------------------------------------
    // Scenario 5 — create_category (no read proposal).
    // ------------------------------------------------------------------
    const createCategoryCard = await submitScenario(sCreateCategory);
    assert.equal(createCategoryCard.name, categoryNameCreated);
    assert.equal(createCategoryCard.kind, "expense");
    assert.ok(!createCategoryCard.parent_id, "the persisted create-category card proposes no parent");
    assert.ok(!createCategoryCard.wallet_ids, "the persisted create-category card proposes no wallet scope");
    assert.ok(!createCategoryCard.icon_key, "the persisted create-category card proposes no icon");

    const rowsBeforeCategoryCreate = await txRowsAll(ownerA.id);
    const createCategoryEvidence = await confirmInBrowser(sCreateCategory, (pendingText) => {
      assert.ok(pendingText.includes(categoryNameCreated), `the persisted create-category card paints the proposed name: ${pendingText}`);
      assert.ok(pendingText.includes("Chi"), `the persisted create-category card paints the proposed kind: ${pendingText}`);
    });
    assert.equal(createCategoryEvidence.observedStatus, 201, "the create_category first dispatch returned the created category");

    const categoriesListResponse = await apiA("/categories");
    assert.equal(categoriesListResponse.status, 200);
    const categoriesList = Array.isArray(categoriesListResponse.json.data) ? categoriesListResponse.json.data : categoriesListResponse.json.data?.items ?? [];
    const createdCategory = categoriesList.find((row) => row.name === categoryNameCreated && row.owner_id === ownerA.id);
    assert.ok(createdCategory, "the API lists the confirmed category under owner A");
    assert.equal(createdCategory.kind, "expense");
    assert.equal(createdCategory.version, 1, "the created category starts at version 1");
    assert.equal((await txRowsAll(ownerA.id)).length, rowsBeforeCategoryCreate.length, "the category confirmation created no financial row");
    assert.deepEqual((await categoryRow(createdCategory.id))[0], ["1", "tag", "", categoryNameCreated, "expense"], "SQL confirms owner category version 1 with the default icon and no parent");
    assert.deepEqual(await categoryLinks(createdCategory.id), [], "SQL confirms the created category has no wallet link");
    sCreateCategory.resourceID = createdCategory.id;

    // ------------------------------------------------------------------
    // Scenario 6 — update_category (omitted wallet_ids/parent_id/icon_key).
    // ------------------------------------------------------------------
    const updateCategoryCard = await submitScenario(sUpdateCategory);
    assert.equal(updateCategoryCard.category_id, seed.cu.id, "the persisted update-category card pins the seeded category");
    assert.equal(updateCategoryCard.name, categoryNameTargetUpdated);
    assert.equal(updateCategoryCard.kind, "expense");
    assert.equal(updateCategoryCard.expected_version, 1);
    assert.ok(!updateCategoryCard.wallet_ids, "the persisted update-category card omits the wallet scope (omitted field under review)");
    assert.ok(!updateCategoryCard.parent_id, "the persisted update-category card omits the parent (omitted field under review)");
    assert.ok(!updateCategoryCard.icon_key, "the persisted update-category card omits the icon (omitted field under review)");

    const updateCategoryEvidence = await confirmInBrowser(sUpdateCategory, (pendingText) => {
      assert.ok(pendingText.includes(categoryNameTargetUpdated), `the persisted update-category card paints the new name: ${pendingText}`);
      assert.ok(pendingText.includes("Chi"), `the persisted update-category card paints the kind: ${pendingText}`);
    });
    assert.equal(updateCategoryEvidence.observedStatus, 200, "the update_category first dispatch returned the updated category");

    const updatedCategoryRow = (await categoryRow(seed.cu.id))[0];
    assert.deepEqual(updatedCategoryRow, ["2", "tag", "", categoryNameTargetUpdated, "expense"], "SQL confirms the proposed name/kind at version 2");
    assert.ok(updatedCategoryRow[2] !== seed.cp.id, "the omitted parent_id cleared the parent link (destructive omission effect)");
    assert.equal(updatedCategoryRow[1], "tag", "the omitted icon_key reset the icon to the default (destructive omission effect)");
    assert.deepEqual(await categoryLinks(seed.cu.id), [], "SQL confirms the omitted wallet_ids cleared the wallet scope (destructive omission effect)");
    t.diagnostic(`OMITTED-FIELD EFFECT (reported, not accepted as parity): update_category proposal omitted wallet_ids/parent_id/icon_key; after confirm SQL wallet links=0 (was 1), parent_id='' (was ${seed.cp.id}), icon_key='tag' (was 'coffee'), while the proposed name/kind change applied at version 2. The persisted card displayed none of those side effects before the click.`);

    // ------------------------------------------------------------------
    // Replay every action through the API: no second write anywhere.
    // ------------------------------------------------------------------
    const snapshotBeforeReplay = {
      transactions: await txRowsAll(ownerA.id),
      updatedRow: await txRow(seed.tUpdate.id),
      recatRow: await txRow(seed.tRecat.id),
      tranferLegs: await sqlRows(`SELECT id, wallet_id, type, amount::text, transfer_id, included_in_reports::text FROM transactions WHERE owner_id = ${sqlLiteral(ownerA.id)} AND transfer_id IS NOT NULL ORDER BY wallet_id`),
      updatedCategory: await categoryRow(seed.cu.id),
      createdCategory: await categoryRow(sCreateCategory.resourceID),
      createdCategoryLinks: await categoryLinks(sCreateCategory.resourceID),
      updatedCategoryLinks: await categoryLinks(seed.cu.id),
    };
    for (const scenario of scenarios) {
      await replayConfirm(scenario.view.action_id, Number(scenario.view.generation), scenario.action);
    }
    assert.deepEqual(await txRowsAll(ownerA.id), snapshotBeforeReplay.transactions, "SQL confirms no replay changed any owner-A transaction row or version");
    assert.deepEqual(await txRow(seed.tUpdate.id), snapshotBeforeReplay.updatedRow, "the updated transaction is unchanged after all replays");
    assert.deepEqual(await txRow(seed.tRecat.id), snapshotBeforeReplay.recatRow, "the recategorized transaction is unchanged after all replays");
    assert.deepEqual(
      await sqlRows(`SELECT id, wallet_id, type, amount::text, transfer_id, included_in_reports::text FROM transactions WHERE owner_id = ${sqlLiteral(ownerA.id)} AND transfer_id IS NOT NULL ORDER BY wallet_id`),
      snapshotBeforeReplay.tranferLegs,
      "the transfer pair is unchanged after all replays",
    );
    assert.deepEqual(await categoryRow(seed.cu.id), snapshotBeforeReplay.updatedCategory, "the updated category is unchanged after all replays");
    assert.deepEqual(await categoryRow(sCreateCategory.resourceID), snapshotBeforeReplay.createdCategory, "the created category is unchanged after all replays");
    assert.deepEqual(await categoryLinks(sCreateCategory.resourceID), snapshotBeforeReplay.createdCategoryLinks, "the created category links are unchanged after all replays");
    assert.deepEqual(await categoryLinks(seed.cu.id), snapshotBeforeReplay.updatedCategoryLinks, "the updated category links are unchanged after all replays");

    // ------------------------------------------------------------------
    // Applied reload at 375 px: every card paints the persisted applied state.
    // ------------------------------------------------------------------
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    for (const scenario of scenarios) {
      const reloaded = await cardText(scenario.title);
      assert.ok(reloaded.includes(appliedCopy), `the reloaded ${scenario.action} card paints the server-applied state`);
      assert.ok(!reloaded.includes(scenario.confirm), `the reloaded applied ${scenario.action} card has no confirm control`);
      assert.equal(reloaded.includes(scenario.view.action_id), false, `the reloaded ${scenario.action} card never paints the raw action id`);
    }
    assert.equal(await conversationPointer(), conversationID);
    await assertNoOverflow("375 px applied cards reload", 375);

    // ------------------------------------------------------------------
    // 1440 px deep-link reload.
    // ------------------------------------------------------------------
    const marker1440 = networkRequests.length;
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    for (const scenario of scenarios) {
      const wide = await cardText(scenario.title);
      assert.ok(wide.includes(appliedCopy), `the 1440 px ${scenario.action} card paints the persisted applied state`);
    }
    assert.equal(await evaluate("window.innerWidth"), 1440, "the browser renders the real route at 1440 px");
    await assertNoOverflow("1440 px applied cards reload", 1440);
    assertBearerWindow(networkRequests.slice(marker1440), tokenA, "owner A 1440 px conversation reload");

    // ------------------------------------------------------------------
    // Fresh owner-B document: no A data, real 404s, no mutation.
    // ------------------------------------------------------------------
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier: bootScript.identifier });
    await evaluate(`localStorage.setItem("mypocket.auth.session.v1", ${JSON.stringify(JSON.stringify(sessionB))})`);
    const markerB = networkRequests.length;
    await navigate("/assistant");
    await waitForBody("Finance Assistant");
    await waitFor(async () => !(await hasText("Đang tải Finance Assistant...")), "owner B assistant to finish loading", 30_000);
    await waitForBody("Bạn có thể hỏi");
    assert.equal(await sessionOwner(), ownerB.id, "the fresh browser document now holds only owner B's real session");
    assert.equal(await conversationPointer(), "", "owner B has no owner-A conversation pointer");
    const ownerBBody = await text();
    const ownerALeaks = [
      walletNameA, walletNameB, categoryNameExpense, categoryNameRecategorize, categoryNameIncome, categoryNameParent,
      categoryNameTarget, categoryNameTargetUpdated, categoryNameCreated,
      formatVND(UPDATE_TO_AMOUNT), formatVND(TRANSFER_AMOUNT),
      seed.tUpdate.id, seed.tDelete.id, seed.tRecat.id, seed.cu.id, sCreateCategory.resourceID,
      conversationID, ...scenarios.map((scenario) => scenario.view.action_id),
      ...Object.values(finalText), ...Object.values(promptText),
    ];
    for (const leaked of ownerALeaks) {
      assert.equal(ownerBBody.includes(leaked), false, `owner B's assistant must not paint owner A's value "${leaked}"`);
    }
    await assertNoOverflow("375 px owner B assistant", 375);
    const ownerBRequests = networkRequests.slice(markerB);
    assert.ok(ownerBRequests.length > 0, "owner B's fresh-session assistant issued real API reads");
    assertBearerWindow(ownerBRequests, tokenB, "owner B fresh-session assistant");
    assert.equal(ownerBRequests.some((request) => request.headers.authorization === `Bearer ${tokenA}`), false, "owner B's fresh session never reuses owner A's Bearer");
    assert.equal(ownerBRequests.some((request) => request.url.includes(encodeURIComponent(conversationID))), false, "owner B's browser never requests owner A's conversation history");
    assert.deepEqual(
      writeRequestsIn(ownerBRequests).map((request) => `${request.method} ${pathnameOf(request.url)}`),
      [],
      "owner B's browsing issued no write",
    );

    const bMessagesOfA = await apiB(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
    assert.equal(bMessagesOfA.status, 404, "owner B receives a real owner-scoped 404 for owner A's conversation history");
    for (const scenario of [sTransfer, sUpdateCategory]) {
      const bConfirmA = await apiB(`/ai/advisor/actions/${scenario.view.action_id}/confirm`, {
        method: "POST",
        body: { conversation_id: conversationID, generation: Number(scenario.view.generation) },
      });
      assert.equal(bConfirmA.status, 404, `owner B receives a real owner-scoped 404 for the cross-owner confirm of A's ${scenario.action}`);
    }
    assert.deepEqual(await txRowsAll(ownerA.id), snapshotBeforeReplay.transactions, "SQL confirms owner B's rejected confirms changed no owner-A transaction");
    assert.deepEqual((await categoryRow(seed.cu.id))[0], ["2", "tag", "", categoryNameTargetUpdated, "expense"], "owner A's updated category is untouched after owner B's attempts");
    assert.deepEqual((await categoryRow(sCreateCategory.resourceID))[0], ["1", "tag", "", categoryNameCreated, "expense"], "owner A's created category is untouched after owner B's attempts");
    assert.equal(await conversationCount(ownerB.id), 0, "owner B gained no advisor conversation");
    assert.equal((await sqlRows(`SELECT count(*) FROM transactions WHERE owner_id = ${sqlLiteral(ownerB.id)}`))[0][0], "0", "owner B has no transaction row");

    const aAfterB = await apiA(`/ai/advisor/conversation/messages?conversation_id=${encodeURIComponent(conversationID)}`);
    assert.equal(aAfterB.status, 200, "owner A still reads the conversation after owner B's attempts");
    const appliedActions = aAfterB.json.data
      .flatMap((message) => message.parts)
      .filter((part) => ["transaction_confirmation", "transfer_confirmation", "category_confirmation"].includes(part.type));
    assert.equal(appliedActions.length, scenarios.length, "the conversation holds exactly one persisted card per scenario");
    assert.ok(appliedActions.every((part) => part.data?.view?.status === "applied"), "all six persisted cards are still applied after owner B's attempts");

    // ------------------------------------------------------------------
    // Final provider, traffic, secret, console and SQL audits.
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
    assert.equal(providerRequests.length, 20, "the whole run drove exactly the twenty scripted provider turns");
    for (const request of providerRequests) {
      assert.equal(pathnameOf(request.url), "/v1/chat/completions", "the real advisor client posts to the OpenAI-compatible endpoint");
      assert.equal(request.headers.authorization, `Bearer ${aiKey}`, "every provider request carries the configured AI key only");
      assert.equal(request.body.includes(tokenA), false, "the loopback provider never received owner A's access token");
      assert.equal(request.body.includes(tokenB), false, "the loopback provider never received owner B's access token");
      assert.equal(request.body.includes(ownerPasswordA), false, "the loopback provider never received the synthetic password");
    }
    // Fresh read tool results flowed to the provider before each proposal.
    assert.equal(providerRequests[1].body.includes(seed.tUpdate.id), true, "the update proposal turn saw the fresh get_transaction result");
    assert.equal(providerRequests[2].body.includes(seed.w1.id), true, "the update proposal turn saw the fresh get_wallet_balances result for the referenced wallet");
    assert.equal(providerRequests[3].body.includes(seed.c1.id), true, "the update proposal turn saw the fresh get_category result for the referenced category");
    assert.equal(providerRequests[4].body.includes("transaction_update_proposal"), true, "the final update turn saw the proposal result");
    assert.equal(providerRequests[6].body.includes(seed.tDelete.id), true, "the delete proposal was preceded by the get_transaction result");
    assert.equal(providerRequests[7].body.includes("transaction_delete_proposal"), true, "the final delete turn saw the proposal result");
    assert.equal(providerRequests[9].body.includes(seed.tRecat.id), true, "the recategorize proposal was preceded by the get_transaction result");
    assert.equal(providerRequests[10].body.includes(seed.c2.id), true, "the recategorize proposal was preceded by the get_category result");
    assert.equal(providerRequests[11].body.includes("transaction_recategorize_proposal"), true, "the final recategorize turn saw the proposal result");
    assert.equal(providerRequests[13].body.includes(seed.w1.id) && providerRequests[13].body.includes(seed.w2.id), true, "the transfer proposal was preceded by the get_wallet_balances result for both wallets");
    assert.equal(providerRequests[14].body.includes("wallet_transfer_proposal"), true, "the final transfer turn saw the proposal result");
    assert.equal(providerRequests[15].body.includes("category_creation_proposal"), false, "the create-category scenario started before any category proposal existed");
    assert.equal(providerRequests[16].body.includes("category_creation_proposal"), true, "the final create-category turn saw the proposal result with no prior read tool");
    assert.equal(providerRequests[18].body.includes(seed.cu.id), true, "the update-category proposal was preceded by the get_category result");
    assert.equal(providerRequests[19].body.includes("category_update_proposal"), true, "the final update-category turn saw the proposal result");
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
      scenarios.map((scenario) => `POST /api/v1/ai/advisor/actions/${scenario.view.action_id}/confirm`),
      "the whole browser run issued exactly one confirm per scenario and no replace",
    );
    const allFinancialWrites = networkRequests.filter((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
      && (pathnameOf(request.url).startsWith("/api/v1/transactions") || pathnameOf(request.url).startsWith("/api/v1/categories")));
    assert.deepEqual(allFinancialWrites, [], "the browser issued no direct transaction or category write; only the confirm endpoint mutated finance");

    console.log("PASS: real-API assistant siblings acceptance — the real Go advisor loop drove twenty scripted loopback OpenAI-compatible turns (fresh get_transaction/get_category/get_wallet_balances reads, including the update run's wallet and category snapshot reads, then propose_update_transaction, propose_delete_transaction, propose_recategorize_transaction, propose_transfer_wallet, propose_create_category, propose_update_category, then final text), each synchronous message persisted one pending confirmation card bound to owner A's conversation, and at 375 px each card painted its proposal with no auto-write and sent exactly one real confirm under owner A's Bearer with the observed first dispatch matching the contract (update 200 on a versioned row, delete 204 removing only that row, recategorize 200 changing only the category while preserving note/instant, transfer 201 creating two opposite excluded-from-report legs that moved the balances, create_category 201 for one version-1 owner category with no financial row, update_category 200 at version 2). API and read-only SQL agreed on every persisted effect, replays returned applied with no second write, reloads painted all six applied read-only cards at 375 px and 1440 px without overflow, and a fresh owner-B document painted no A data and received real 404s for A's conversation and cross-owner confirms. The review-flagged omitted-field effects were reproduced and recorded, NOT accepted as parity: an update_transaction proposal without occurred_at/note reset the row instant to server now and cleared the note, and an update_category proposal without wallet_ids/parent_id/icon_key cleared the wallet scope and parent and reset the icon to the default.");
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
