// Finance Assistant budget-confirmation card acceptance on the REAL root page +
// TanStack router (disposable headless Chromium). Only window.fetch is stubbed.
//
// Proves the web `budget_confirmation` part (both the normalized part type and
// the `budget_update_proposal` alias) is no longer an unsupported fallback and
// mirrors the native review card:
//   1. create and update copies show name, masked limit, date range and
//      optional wallet/category scope with distinct labels;
//   2. the card is inert until the owner presses its single confirm action;
//      repeated clicks send exactly one confirm request with the persisted
//      conversation_id and generation under the captured owner token;
//   3. a matching saved budget or `status:"applied"` replay paints success;
//      a 200 `rejected` is terminal and
//      an unknown 200 status or a network failure keeps the proposal visible
//      with history-reload guidance;
//   4. persisted applied/rejected cards are read-only and malformed or missing
//      action bindings show an explanation without a live confirmation control;
//   5. an owner switch or a same-owner re-login during the held confirm can
//      neither finish the old action nor paint for the new session.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (probe, label, timeout = 20_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(80);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>assistant budget confirmation</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:assistant-budget-confirmation'></script></body></html>`;

const harnessPlugin = {
  name: "assistant-budget-confirmation-harness",
  resolveId(id) {
    if (id === "virtual:assistant-budget-confirmation") return "\0virtual:assistant-budget-confirmation";
    return null;
  },
  load(id) {
    if (id === "\0virtual:assistant-budget-confirmation") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      const isDocument = url === "/" || url === "/assistant" || url === "/owner-test" || url === "/masked-test";
      if (!isDocument) return next();
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(HARNESS_HTML);
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import "/src/styles.css";
import { router } from "/src/router.tsx";
import { FinanceAssistantPanel } from "/src/atomic/organisms/FinanceAssistantPanel.tsx";

const SESSION_KEY = "mypocket.auth.session.v1";
const LEGACY_CONVERSATION_KEY = "mypocket.advisor.conversation";
window.__BOOT_ID = String(Date.now()) + ":" + Math.random();
const params = new URLSearchParams(location.search);
const state = {
  actions: [],
  console: [],
  failConfirm: params.get("fail") === "confirm",
  rejectConfirm: params.get("mode") === "reject",
  unknownConfirm: params.get("mode") === "unknown",
  resourceConfirm: params.get("mode") === "resource" || params.get("mode") === "resource-mismatch",
  holdConfirm: params.get("hold") === "confirm",
  releaseConfirm: null,
};

function profile(owner) {
  return {
    id: owner,
    name: owner === "owner-a" ? "Chủ A" : "Chủ B",
    email: owner + "@example.test",
    timezone: "Asia/Ho_Chi_Minh",
    timezone_confirmed: true,
    created_at: "2026-01-01T00:00:00Z",
  };
}
function writeSession(owner, version = "") {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    token: "token-" + owner + version,
    user: profile(owner),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    refreshToken: "refresh-" + owner + version,
    refreshExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  }));
}
writeSession("owner-a");
localStorage.setItem(LEGACY_CONVERSATION_KEY + ":owner-a", "conv-1");

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const createView = {
  action_id: "budget-1",
  action: "create_budget",
  conversation_id: "conv-1",
  generation: 2,
  status: "pending",
  name: "Ăn uống",
  limit_amount: 4000000,
  start_date: "2026-09-01",
  end_date: "2026-09-30",
  wallet_id: "11111111-1111-4111-8111-111111111112",
};
const updateView = {
  action_id: "budget-2",
  action: "update_budget",
  budget_id: "11111111-1111-4111-8111-111111111111",
  conversation_id: "conv-1",
  generation: 2,
  status: "pending",
  name: "Ăn uống mới",
  limit_amount: 5000000,
  start_date: "2026-09-01",
  end_date: "2026-09-30",
  category_id: "33333333-3333-4333-8333-333333333333",
};
function currentView() {
  const base = params.get("kind") === "update" ? updateView : createView;
  const state = params.get("state");
  if (state === "applied") return { ...base, status: "applied", receipt: { action_id: base.action_id } };
  if (state === "rejected") return { ...base, status: "rejected" };
  if (state === "unbound") { const copy = { ...base }; delete copy.action_id; copy.generation = 0; return copy; }
  if (state === "invalid") return { ...base, name: "", limit_amount: 0, start_date: "2026-13-01", end_date: "2026-09-xx" };
  return base;
}
const partType = params.get("kind") === "update" ? "budget_update_proposal" : "budget_confirmation";
const message = {
  id: "msg-1",
  conversation_id: "conv-1",
  seq: 1,
  role: "assistant",
  created_at: "2026-11-06T03:00:00Z",
  parts: [
    { type: "text", text: "Mình đề xuất một ngân sách cho tháng này." },
    { type: partType, data: { view: currentView(), source: { timezone: "Asia/Ho_Chi_Minh" } } },
  ],
};
function authOf(init) {
  return new Headers(init.headers || {}).get("Authorization") || "";
}
function parseBody(init) {
  try { return init.body ? JSON.parse(init.body) : null; } catch { return null; }
}

window.fetch = async function (input, init) {
  init = init || {};
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const auth = authOf(init);
  if (pathName === "/api/v1/auth/profile") return json({ data: profile(auth.includes("owner-b") ? "owner-b" : "owner-a") });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Xin chào", stats: { wallet_count: 0, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/wallets") return json({ data: [] });
  if (pathName === "/api/v1/ai/advisor/capabilities") return json({ data: { enabled: true, write: true, parts_version: 1, tools: [], actions: ["create_budget", "update_budget"] } });
  if (pathName === "/api/v1/ai/advisor/overview") return json({ data: null });
  if (pathName === "/api/v1/ai/advisor/conversation/messages") {
    return json({ data: auth.includes("owner-b") ? [] : [message] });
  }
  if (pathName.startsWith("/api/v1/ai/advisor/actions/") && pathName.endsWith("/confirm") && method === "POST") {
    state.actions.push({ method, path: pathName, body: parseBody(init), auth });
    const applied = () => json({ data: { status: "applied", receipt: { action_id: "budget-applied" } } });
    if (state.resourceConfirm) {
      const proposal = params.get("kind") === "update" ? updateView : createView;
      return json({ data: {
        id: proposal.budget_id || "22222222-2222-4222-8222-222222222222",
        owner_id: params.get("mode") === "resource-mismatch" ? "owner-b" : "owner-a",
        name: proposal.name,
        limit_amount: proposal.limit_amount,
        start_date: proposal.start_date,
        end_date: proposal.end_date,
        wallet_id: proposal.wallet_id || null,
        category_id: proposal.category_id || null,
      } }, params.get("kind") === "update" ? 200 : 201);
    }
    if (state.failConfirm) return json({ error: "fixture confirm failure" }, 500);
    if (state.rejectConfirm) return json({ data: { status: "rejected", receipt: { action_id: "budget-rejected" } } });
    if (state.unknownConfirm) return json({ data: {} });
    if (state.holdConfirm) return new Promise((resolve) => { state.releaseConfirm = () => resolve(applied()); });
    return applied();
  }
  return json({ data: null });
};

function text() { return document.body.innerText; }
function actions() { return state.actions.slice(); }
function overflow() {
  const doc = document.documentElement;
  return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, bodyScrollWidth: document.body.scrollWidth };
}
function clickText(label) {
  const element = [...document.querySelectorAll("button, a")].find((item) => item.textContent.trim() === label);
  if (!element) return false;
  element.click();
  return true;
}
function clickConfirmTwice() {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim().startsWith("Xác nhận "));
  if (!button) return false;
  button.click();
  button.click();
  return true;
}
function hasConfirmButton() {
  return [...document.querySelectorAll("button")].some((item) => item.textContent.trim().startsWith("Xác nhận "));
}

let setOwner = () => undefined;
function OwnerHarness() {
  const [owner, set] = React.useState("owner-a");
  setOwner = (next) => {
    writeSession(next);
    set(next);
  };
  return React.createElement(FinanceAssistantPanel, { key: owner, ownerID: owner, masked: false });
}

window.__h = {
  text, actions, overflow, clickText, clickConfirmTwice, hasConfirmButton,
  path: () => location.pathname,
  consoleEntries: () => state.console.slice(),
  releaseConfirm: () => { if (!state.releaseConfirm) return false; state.releaseConfirm(); state.releaseConfirm = null; return true; },
  confirmPending: () => !!state.releaseConfirm,
  relogin: (owner) => { writeSession(owner, "-v2"); },
  switchOwner: (owner) => { setOwner(owner); },
};

const root = createRoot(document.getElementById("root"));
if (location.pathname === "/owner-test") {
  root.render(React.createElement(OwnerHarness));
} else if (location.pathname === "/masked-test") {
  root.render(React.createElement(FinanceAssistantPanel, { ownerID: "owner-a", masked: true }));
} else {
  root.render(React.createElement(RouterProvider, { router }));
}
`;

let server;
let chrome;
let socket;
let call;
let evaluate;

const text = () => evaluate("window.__h.text()");
const overflow = () => evaluate("window.__h.overflow()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const actions = () => evaluate("window.__h.actions()");

async function setViewport(width) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height: width >= 1200 ? 900 : 812,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
}

async function assertNoOverflow(label) {
  const metrics = await overflow();
  assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1 && metrics.bodyScrollWidth <= metrics.clientWidth + 1, `${label}: horizontal overflow ${JSON.stringify(metrics)}`);
}

async function goto(port, startPath) {
  await call("Page.navigate", { url: `http://127.0.0.1:${port}${startPath}` });
  await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the assistant harness to load");
}

async function withBrowser(startPath, run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-assistant-budget-confirmation-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    server = await createServer({
      root: appRoot,
      configFile: path.join(appRoot, "vite.config.ts"),
      plugins: [harnessPlugin],
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await server.listen();
    const port = server.httpServer.address().port;
    const chromeArgs = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
    if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) chromeArgs.push("--no-sandbox", "--disable-dev-shm-usage");
    chromeArgs.push("--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, "about:blank");
    chrome = spawn(chromePath, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] });
    const endpoint = await new Promise((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000);
      chrome.once("error", reject);
      chrome.stderr.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let nextID = 0;
    const outstanding = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!outstanding.has(message.id)) return;
      const item = outstanding.get(message.id);
      outstanding.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextID;
      outstanding.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    await setViewport(375);
    await goto(port, startPath);
    await run(port);
  } finally {
    socket?.close();
    socket = undefined;
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise((resolve) => chrome.once("exit", resolve));
    }
    chrome = undefined;
    await server?.close();
    server = undefined;
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
}

test("375px: budget create card renders review rows, stays inert until click and sends exactly one confirm for repeated clicks", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the budget confirmation card");
    const body = await text();
    assert.match(body, /Ngân sách mới/);
    assert.match(body, /Ăn uống/);
    assert.match(body, /Giới hạn/);
    assert.match(body, /4\.000\.000/);
    assert.match(body, /2026-09-01 → 2026-09-30/, "the card shows the start and end dates");
    assert.match(body, /Phạm vi ví/);
    assert.match(body, /Ví đã chọn/);
    assert.equal((await actions()).length, 0, "the card is inert until the owner confirms");
    await assertNoOverflow("375px pending card");

    assert.equal(await evaluate("window.__h.clickConfirmTwice()"), true, "Confirm is reachable");
    await waitForText("Đã tạo ngân sách sau khi bạn xác nhận.", "the applied confirmation");
    const recorded = await actions();
    assert.equal(recorded.length, 1, `repeated clicks send exactly one confirm: ${JSON.stringify(recorded)}`);
    assert.equal(recorded[0].method + " " + recorded[0].path, "POST /api/v1/ai/advisor/actions/budget-1/confirm");
    assert.deepEqual(recorded[0].body, { conversation_id: "conv-1", generation: 2 });
    assert.equal(recorded[0].auth, "Bearer token-owner-a", "the confirm uses the current owner session");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), false, "no second confirm action after success");
    await setViewport(1440);
    await sleep(80);
    await assertNoOverflow("1440px applied card");
  });
});

test("1440px: the budget_update_proposal alias renders update labels and confirms the update action", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?kind=update", async () => {
    await waitForText("Đề xuất cập nhật ngân sách", "the budget update card");
    await setViewport(1440);
    await sleep(80);
    const body = await text();
    assert.match(body, /Cập nhật ngân sách/);
    assert.match(body, /Ăn uống mới/);
    assert.match(body, /5\.000\.000/);
    assert.match(body, /Danh mục/);
    assert.match(body, /Danh mục đã chọn/);
    assert.doesNotMatch(body, /Ví đã chọn/, "no wallet scope is invented for a category-scoped update");
    assert.equal((await actions()).length, 0, "the update card is inert until the owner confirms");
    await assertNoOverflow("1440px pending update card");

    assert.equal(await evaluate("window.__h.clickText('Xác nhận cập nhật ngân sách')"), true, "the update confirm is reachable");
    await waitForText("Đã cập nhật ngân sách sau khi bạn xác nhận.", "the applied update");
    const recorded = await actions();
    assert.equal(recorded.length, 1, "exactly one confirm is sent");
    assert.equal(recorded[0].method + " " + recorded[0].path, "POST /api/v1/ai/advisor/actions/budget-2/confirm");
    assert.deepEqual(recorded[0].body, { conversation_id: "conv-1", generation: 2 });
  });
});

test("first backend dispatch returns a saved budget resource for create and update", { timeout: 300_000 }, async () => {
  for (const [pathWithin, button, success] of [
    ["/assistant?mode=resource", "Xác nhận tạo ngân sách", "Đã tạo ngân sách sau khi bạn xác nhận."],
    ["/assistant?kind=update&mode=resource", "Xác nhận cập nhật ngân sách", "Đã cập nhật ngân sách sau khi bạn xác nhận."],
  ]) {
    await withBrowser(pathWithin, async () => {
      await waitForText(button, "the budget resource confirmation action");
      assert.equal(await evaluate(`window.__h.clickText(${JSON.stringify(button)})`), true);
      await waitForText(success, "the matching saved budget resource to be accepted");
      assert.equal((await actions()).length, 1, "one backend dispatch confirms the proposal");
    });
  }
});

test("a saved budget resource for another owner cannot confirm this proposal", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?mode=resource-mismatch", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the owner-bound budget proposal");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), true);
    await waitForText("Đề xuất chưa được áp dụng", "the mismatched resource guidance");
    assert.doesNotMatch(await text(), /Đã tạo ngân sách sau khi bạn xác nhận\./);
    assert.equal((await actions()).length, 1);
  });
});

test("375px: privacy mode masks the proposed budget limit", { timeout: 300_000 }, async () => {
  await withBrowser("/masked-test", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the masked budget confirmation card");
    const body = await text();
    assert.doesNotMatch(body, /4\.000\.000/, "masked mode never paints the limit");
    assert.match(body, /••••/, "masked mode paints the privacy placeholder");
    await assertNoOverflow("375px masked card");
  });
});

test("persisted applied and rejected budget proposals are read-only", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?state=applied", async (port) => {
    await waitForText("Đề xuất tạo ngân sách", "the persisted applied card");
    assert.match(await text(), /Đã tạo ngân sách sau khi bạn xác nhận\./);
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), false, "an applied card has no confirm control");
    assert.equal((await actions()).length, 0, "an applied card sends no action");

    await goto(port, "/assistant?state=rejected");
    await waitForText("Đề xuất tạo ngân sách", "the persisted rejected card");
    assert.match(await text(), /Đề xuất này không còn hiệu lực\./);
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), false, "a rejected card has no confirm control");
    assert.equal((await actions()).length, 0, "a rejected card sends no action");
  });
});

test("375px: a failed confirm keeps the proposal actionable and never claims success", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?fail=confirm", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the budget confirmation card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), true, "Confirm is reachable");
    await waitForText("fixture confirm failure", "the action failure message");
    const body = await text();
    assert.match(body, /fixture confirm failure/);
    assert.match(body, /tải lại lịch sử/, "an ambiguous failure points at history reload");
    assert.doesNotMatch(body, /Đã tạo ngân sách sau khi bạn xác nhận\./);
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays actionable after failure");
    assert.equal((await actions()).filter((item) => item.method === "POST").length, 1, "no duplicate confirm request is sent");
    await assertNoOverflow("375px failed card");
  });
});

test("a 200 rejected confirm is terminal and never claims success", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?mode=reject", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the budget confirmation card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), true, "Confirm is reachable");
    await waitForText("Đề xuất đã bị từ chối", "the rejected-action guidance");
    const body = await text();
    assert.match(body, /Tải lại lịch sử trò chuyện/, "a rejected 200 points at history reload");
    assert.doesNotMatch(body, /Đã tạo ngân sách sau khi bạn xác nhận\./, "a rejected 200 never paints success");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), false, "a rejected action is terminal");
    assert.equal((await actions()).filter((item) => item.method === "POST").length, 1, "no duplicate confirm request is sent");
    await assertNoOverflow("375px rejected card");
  });
});

test("a 200 with an unknown status cannot paint success and stays recoverable", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?mode=unknown", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the budget confirmation card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), true, "Confirm is reachable");
    await waitForText("Đề xuất chưa được áp dụng", "the unknown-status guidance");
    const body = await text();
    assert.match(body, /Tải lại lịch sử trò chuyện/, "an unknown status points at history reload");
    assert.doesNotMatch(body, /Đã tạo ngân sách sau khi bạn xác nhận\./, "an unknown status never paints success");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the unknown state stays recoverable");
    assert.equal((await actions()).filter((item) => item.method === "POST").length, 1, "exactly one confirm was sent");
  });
});

test("malformed or missing action binding shows an explanation without a live confirmation control", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?state=invalid", async (port) => {
    await waitForText("Đề xuất ngân sách chưa đủ dữ liệu để xác nhận.", "the malformed-proposal explanation");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), false, "a malformed proposal has no confirm control");
    assert.equal((await actions()).length, 0, "a malformed proposal sends nothing");

    await goto(port, "/assistant?state=unbound");
    await waitForText("chưa có liên kết hành động", "the missing-binding explanation");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), false, "an unbound proposal has no confirm control");
    assert.equal((await actions()).length, 0, "an unbound proposal sends nothing");
    await assertNoOverflow("375px unbound card");
  });
});

test("owner switch remounts the conversation and ignores a late confirm response", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test?hold=confirm", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the owner-a budget card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), true, "Confirm is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "POST"), "the pending confirm");
    assert.equal(await evaluate("window.__h.confirmPending()"), true, "the confirm response is gated");
    await evaluate("window.__h.switchOwner('owner-b')");
    await waitForText("Bạn có thể hỏi", "the owner-b conversation");
    assert.doesNotMatch(await text(), /Đề xuất tạo ngân sách/, "the previous owner's proposal is gone");
    assert.doesNotMatch(await text(), /4\.000\.000|Ăn uống/, "no owner-a proposal data leaks into owner-b");
    assert.equal(await evaluate("window.__h.releaseConfirm()"), true, "the late response is released");
    await sleep(200);
    assert.doesNotMatch(await text(), /Đã tạo ngân sách/, "a late response cannot paint success for the new owner");
    const recorded = await actions();
    assert.equal(recorded.filter((item) => item.method === "POST").length, 1, "no second confirm is sent after the switch");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "no action is sent with the new owner token");
    await assertNoOverflow("owner handoff");
  });
});

test("a same-owner re-login during the confirm cannot finish the old action", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test?hold=confirm", async () => {
    await waitForText("Đề xuất tạo ngân sách", "the owner-a budget card");
    assert.equal(await evaluate("window.__h.clickText('Xác nhận tạo ngân sách')"), true, "Confirm is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "POST"), "the held confirm");
    assert.equal(await evaluate("window.__h.confirmPending()"), true, "the confirm response is gated");
    await evaluate("window.__h.relogin('owner-a')");
    assert.equal(await evaluate("window.__h.releaseConfirm()"), true, "the late response is released");
    await waitForText("Phiên đăng nhập đã thay đổi", "the stale-session message");
    await sleep(200);
    const body = await text();
    assert.doesNotMatch(body, /Đã tạo ngân sách/, "a same-owner re-login cannot paint the old session's success");
    const recorded = await actions();
    assert.equal(recorded.filter((item) => item.method === "POST").length, 1, "the old action is never extended with another request");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "the in-flight confirm keeps its original token");
    assert.equal(await evaluate("window.__h.hasConfirmButton()"), true, "the proposal stays actionable for the current session");
  });
});
