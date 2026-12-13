// Finance Assistant jar-assignment card acceptance on the REAL root page +
// TanStack router (disposable headless Chromium). Only window.fetch is stubbed.
//
// Proves the web `jar_assignment_confirmation` part is no longer an unsupported
// fallback and mirrors the native card:
//   1. persisted proposal rows render with note, amount, date/category, reason,
//      suggested jar, rejected-row copy and privacy masking;
//   2. the card is inert until Apply; edits go through PATCH replace first and
//      only the returned action id may be confirmed;
//   3. duplicate clicks cannot send two actions, failures keep the editable
//      proposal, and applied rows show the server per-row result badges;
//   4. an owner switch remounts the conversation and a late action response
//      cannot paint or send under the new owner.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>assistant jar assignment</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:assistant-jar-assignment'></script></body></html>`;

const harnessPlugin = {
  name: "assistant-jar-assignment-harness",
  resolveId(id) {
    if (id === "virtual:assistant-jar-assignment") return "\0virtual:assistant-jar-assignment";
    return null;
  },
  load(id) {
    if (id === "\0virtual:assistant-jar-assignment") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      const isDocument = url === "/" || url === "/account" || url === "/assistant" || url === "/owner-test";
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
  gets: [],
  console: [],
  failConfirm: params.get("fail") === "confirm",
  failReplace: params.get("fail") === "replace",
  rejectOnRetry: params.get("fail") === "reject",
  holdReplace: params.get("hold") === "replace",
  appliedCard: params.get("state") === "applied",
  confirmCalls: 0,
  releaseConfirm: null,
  releaseReplace: null,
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
const pendingView = {
  action_id: "act-1",
  action: "assign_jar",
  conversation_id: "conv-1",
  generation: 3,
  month: "2026-11",
  revision: 2,
  status: "pending",
  assignments: [
    {
      transaction_id: "t1", jar_id: "j1", jar_name: "Ăn uống", note: "Cà phê",
      amount: 45000, occurred_at: "2026-11-02T03:00:00Z", category_name: "Đồ uống",
      reason: "Giống các khoản cà phê trước", status: "proposed", expected_version: 4,
    },
    {
      transaction_id: "t2", jar_id: "j2", jar_name: "Di chuyển", note: "Xe buýt",
      amount: 7000, occurred_at: "2026-11-03T03:00:00Z", category_name: "Đi lại",
      reason: "3 khoản tương tự đã gắn hũ Di chuyển", status: "proposed", expected_version: 2,
    },
    {
      transaction_id: "t3", jar_id: "", jar_name: "", note: "Lương",
      amount: 10000000, occurred_at: "2026-11-05T03:00:00Z", category_name: "Thu nhập",
      status: "rejected", reject_reason: "Chỉ khoản chi thường mới được gắn hũ.", reason: "",
    },
  ],
};
const appliedView = {
  ...pendingView,
  status: "applied",
  assignments: pendingView.assignments.map((row) => row.transaction_id === "t3"
    ? { ...row, jar_id: "j3", jar_name: "Mua sắm", status: "proposed", reject_reason: "" }
    : row),
  receipt: {
    action_id: "act-1",
    assignment_results: [
      { transaction_id: "t1", jar_id: "j1", status: "applied", detail: "" },
      { transaction_id: "t2", jar_id: "j2", status: "unchanged", detail: "Giao dịch đã ở hũ này." },
      { transaction_id: "t3", jar_id: "j3", status: "conflict", detail: "Giao dịch đã thay đổi sau khi đề xuất; hãy tạo lại đề xuất." },
    ],
  },
};
const message = {
  id: "msg-1",
  conversation_id: "conv-1",
  seq: 1,
  role: "assistant",
  created_at: "2026-11-06T03:00:00Z",
  parts: [
    { type: "text", text: "Mình tìm thấy vài khoản chi nên gán hũ." },
    { type: "jar_assignment_confirmation", data: { view: state.appliedCard ? appliedView : pendingView, source: { timezone: "Asia/Ho_Chi_Minh" } } },
  ],
};
const jarSummary = {
  month: "2026-11",
  timezone: "Asia/Ho_Chi_Minh",
  actual_income: 0,
  total_spent: 0,
  unassigned_spent: 0,
  total_allocated: 0,
  total_allocation_percent: 0,
  over_income: false,
  over_one_hundred_percent: false,
  jars: [
    { jar_id: "j1", name: "Ăn uống" },
    { jar_id: "j2", name: "Di chuyển" },
    { jar_id: "j3", name: "Mua sắm" },
  ],
  items: [
    { jar_id: "j1", name: "Ăn uống", allocation_mode: "none", spent: 0, active: true },
    { jar_id: "j2", name: "Di chuyển", allocation_mode: "none", spent: 0, active: true },
    { jar_id: "j3", name: "Mua sắm", allocation_mode: "none", spent: 0, active: true },
  ],
};
const confirmBody = (actionID) => ({
  status: "applied",
  applied_count: 1,
  total_count: 1,
  results: [{ transaction_id: "t1", jar_id: "j3", status: "applied", detail: "" }],
});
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
  if (pathName === "/api/v1/ai/advisor/capabilities") return json({ data: { enabled: true, write: true, parts_version: 1, tools: [], actions: ["assign_jar"] } });
  if (pathName === "/api/v1/ai/advisor/overview") return json({ data: null });
  if (pathName === "/api/v1/jars") { state.gets.push(method + " " + pathName); return json({ data: jarSummary }); }
  if (pathName === "/api/v1/ai/advisor/conversation/messages") {
    state.gets.push(method + " " + pathName);
    return json({ data: auth.includes("owner-b") ? [] : [message] });
  }
  if (pathName === "/api/v1/ai/advisor/actions/act-1/replace" && method === "PATCH") {
    state.actions.push({ method, path: pathName, body: parseBody(init), auth });
    if (state.failReplace) return json({ error: "fixture replace failure" }, 500);
    const replaced = { data: { action_id: "act-2", view: { ...pendingView, action_id: "act-2", revision: 3, assignments: [{ ...pendingView.assignments[0], jar_id: "j3" }] } } };
    if (state.holdReplace) return new Promise((resolve) => { state.releaseReplace = () => resolve(json(replaced)); });
    return json(replaced);
  }
  if (pathName === "/api/v1/ai/advisor/actions/act-2/confirm" && method === "POST") {
    state.actions.push({ method, path: pathName, body: parseBody(init), auth });
    return json({ data: confirmBody("act-2") });
  }
  if (pathName === "/api/v1/ai/advisor/actions/act-1/confirm" && method === "POST") {
    state.actions.push({ method, path: pathName, body: parseBody(init), auth });
    state.confirmCalls += 1;
    if (state.failConfirm) return json({ error: "fixture confirm failure" }, 500);
    if (state.rejectOnRetry) {
      if (state.confirmCalls === 1) return json({ error: "fixture confirm failure" }, 500);
      return json({ data: { status: "rejected", receipt: { action_id: "act-1" } } });
    }
    if (pathName === "/api/v1/ai/advisor/actions/act-1/confirm" && location.pathname === "/owner-test" && !state.holdReplace) {
      return new Promise((resolve) => { state.releaseConfirm = () => resolve(json({ data: confirmBody("act-1") })); });
    }
    return json({ data: confirmBody("act-1") });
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
function clickLabel(label) {
  const element = document.querySelector('[aria-label="' + label + '"]');
  if (!element) return false;
  element.click();
  return true;
}
function chooseJar(note, jarID) {
  const select = document.querySelector('select[aria-label="Hũ cho ' + note + '"]');
  if (!select) return false;
  select.value = jarID;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}
function doubleApply() {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === "Áp dụng");
  if (!button) return false;
  button.click();
  button.click();
  return true;
}
function hasEditableSelect() { return document.querySelector("select[aria-label^='Hũ cho ']") !== null; }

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
  text, actions, overflow, clickText, clickLabel, chooseJar, doubleApply, hasEditableSelect,
  path: () => location.pathname,
  gets: () => state.gets.slice(),
  consoleEntries: () => state.console.slice(),
  releaseConfirm: () => { if (!state.releaseConfirm) return false; state.releaseConfirm(); state.releaseConfirm = null; return true; },
  confirmPending: () => !!state.releaseConfirm,
  releaseReplace: () => { if (!state.releaseReplace) return false; state.releaseReplace(); state.releaseReplace = null; return true; },
  replacePending: () => !!state.releaseReplace,
  relogin: (owner) => { writeSession(owner, "-v2"); },
  switchOwner: (owner) => { setOwner(owner); },
};

const root = createRoot(document.getElementById("root"));
if (location.pathname === "/owner-test") {
  root.render(React.createElement(OwnerHarness));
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

async function withBrowser(startPath, run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-assistant-jar-assignment-"));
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
    await call("Page.navigate", { url: `http://127.0.0.1:${port}${startPath}` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the assistant harness to load");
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

test("375px: persisted jar card is inert, edits replace-then-confirm, guards duplicate clicks and shows results", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant", async () => {
    await waitForText("Đề xuất gán hũ", "the jar assignment card");
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), true, "proposal rows expose the shared jar selector");
    assert.match(await text(), /Cà phê/);
    assert.match(await text(), /45\.000/);
    assert.match(await text(), /Đồ uống/);
    assert.match(await text(), /Giống các khoản cà phê trước/);
    assert.match(await text(), /Không đề xuất/);
    assert.match(await text(), /Chỉ khoản chi thường mới được gắn hũ\./);
    assert.equal((await actions()).length, 0, "the card is inert until Apply");
    await assertNoOverflow("375px pending card");

    assert.equal(await evaluate("window.__h.chooseJar('Cà phê', 'j3')"), true, "the row jar can be changed");
    assert.equal(await evaluate("window.__h.clickLabel('Bỏ khoản Xe buýt')"), true, "a proposed row can be removed");
    assert.doesNotMatch(await text(), /Xe buýt/, "the removed row disappears before apply");
    assert.equal(await evaluate("window.__h.doubleApply()"), true, "Apply is reachable");
    await waitForText("Đã gán 1/1 khoản", "the confirm summary");

    const recorded = await actions();
    assert.equal(recorded.length, 2, `exactly one replace and one confirm: ${JSON.stringify(recorded)}`);
    assert.deepEqual(recorded.map((item) => item.method + " " + item.path), [
      "PATCH /api/v1/ai/advisor/actions/act-1/replace",
      "POST /api/v1/ai/advisor/actions/act-2/confirm",
    ]);
    assert.deepEqual(recorded[0].body, {
      conversation_id: "conv-1",
      generation: 3,
      revision: 2,
      patch: { assignments: [{ transaction_id: "t1", jar_id: "j3" }] },
    });
    assert.deepEqual(recorded[1].body, { conversation_id: "conv-1", generation: 3 });
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "actions use the current owner session");
    assert.match(await text(), /Đã gán/);
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), false, "controls disappear after success");
    await setViewport(1440);
    await sleep(80);
    await assertNoOverflow("1440px applied card");
  });
});

test("1440px: an already applied card shows server-persisted per-row results from the receipt", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?state=applied", async () => {
    await waitForText("Đề xuất gán hũ", "the applied jar assignment card");
    await setViewport(1440);
    await sleep(80);
    const body = await text();
    assert.match(body, /Đã gán 1\/3 khoản/, "the summary is derived from the persisted receipt");
    assert.match(body, /Đã gán/);
    assert.match(body, /Không đổi/);
    assert.match(body, /Xung đột – đã đổi ở nơi khác/);
    assert.match(body, /Giao dịch đã ở hũ này\./);
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), false, "an applied card cannot be edited");
    assert.equal((await actions()).length, 0, "an applied card sends no action");
    await assertNoOverflow("1440px applied card");
  });
});

test("375px: privacy mode masks jar-assignment amounts", { timeout: 300_000 }, async () => {
  await withBrowser("/account", async () => {
    await waitForText("Trợ lý tài chính", "the Account Assistant row");
    assert.equal(await evaluate("window.__h.clickLabel('Ẩn hiện số dư')"), true, "the shared mask control is available before Assistant");
    await sleep(80);
    assert.equal(await evaluate("window.__h.clickText('Trợ lý tài chính')"), true, "Open Assistant");
    await waitForText("Đề xuất gán hũ", "the masked jar assignment card");
    const body = await text();
    assert.doesNotMatch(body, /45\.000/, "masked mode never paints the amount");
    assert.match(body, /••••/, "masked mode paints the privacy placeholder");
    await assertNoOverflow("375px masked card");
  });
});

test("375px: a failed confirm keeps the editable proposal and never claims success", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?fail=confirm", async () => {
    await waitForText("Đề xuất gán hũ", "the jar assignment card");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "Apply is reachable");
    await waitForText("fixture confirm failure", "the action failure message");
    assert.match(await text(), /fixture confirm failure/);
    assert.doesNotMatch(await text(), /Đã gán 1\/1 khoản/);
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), true, "the proposal stays editable after failure");
    await assertNoOverflow("375px failed card");
  });
});

test("owner switch remounts the conversation and ignores a late action response", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test", async () => {
    await waitForText("Đề xuất gán hũ", "the owner-a jar assignment card");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "Apply is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "POST"), "the pending confirm");
    assert.equal(await evaluate("window.__h.confirmPending()"), true, "the confirm response is gated");
    await evaluate("window.__h.switchOwner('owner-b')");
    await waitForText("Bạn có thể hỏi", "the owner-b conversation");
    assert.doesNotMatch(await text(), /Đề xuất gán hũ/, "the previous owner's proposal is gone");
    assert.equal(await evaluate("window.__h.releaseConfirm()"), true, "the late response is released");
    await sleep(200);
    assert.doesNotMatch(await text(), /Đã gán/, "a late response cannot paint success for the new owner");
    const recorded = await actions();
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "no action is sent with the new owner token");
    await assertNoOverflow("owner handoff");
  });
});

test("owner switch during replace sends no confirm and paints no owner-a data", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test?hold=replace", async () => {
    await waitForText("Đề xuất gán hũ", "the owner-a jar assignment card");
    assert.equal(await evaluate("window.__h.chooseJar('Cà phê', 'j3')"), true, "the row jar can be changed");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "Apply is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "PATCH"), "the held replace");
    assert.equal(await evaluate("window.__h.replacePending()"), true, "the replace response is gated");
    await evaluate("window.__h.switchOwner('owner-b')");
    await waitForText("Bạn có thể hỏi", "the owner-b conversation");
    assert.equal(await evaluate("window.__h.releaseReplace()"), true, "the late replace response is released");
    await sleep(200);
    const recorded = await actions();
    assert.deepEqual(recorded.map((item) => item.method + " " + item.path), ["PATCH /api/v1/ai/advisor/actions/act-1/replace"], "the replace response cannot trigger a confirm under the new owner");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "the in-flight replace keeps its original owner token");
    const body = await text();
    assert.doesNotMatch(body, /Đề xuất gán hũ|Đã gán/, "no owner-a card or result is painted for owner-b");
    assert.doesNotMatch(body, /45\.000|Cà phê|Giống các khoản cà phê trước/, "no owner-a proposal data leaks into owner-b");
    await assertNoOverflow("owner switch during replace");
  });
});

test("a same-owner re-login during replace cannot continue the old action", { timeout: 300_000 }, async () => {
  await withBrowser("/owner-test?hold=replace", async () => {
    await waitForText("Đề xuất gán hũ", "the owner-a jar assignment card");
    assert.equal(await evaluate("window.__h.chooseJar('Cà phê', 'j3')"), true, "the row jar can be changed");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "Apply is reachable");
    await waitFor(async () => (await actions()).some((item) => item.method === "PATCH"), "the held replace");
    assert.equal(await evaluate("window.__h.replacePending()"), true, "the replace response is gated");
    await evaluate("window.__h.relogin('owner-a')");
    assert.equal(await evaluate("window.__h.releaseReplace()"), true, "the late replace response is released");
    await waitForText("Phiên đăng nhập đã thay đổi", "the stale-session message");
    await sleep(200);
    const recorded = await actions();
    assert.deepEqual(recorded.map((item) => item.method), ["PATCH"], "a new same-owner session cannot send the follow-up confirm");
    assert.ok(recorded.every((item) => item.auth === "Bearer token-owner-a"), "the in-flight replace keeps its original token");
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), true, "the proposal remains editable for the current session");
  });
});

test("a failed replace does not promise a safe retry", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?fail=replace", async () => {
    await waitForText("Đề xuất gán hũ", "the jar assignment card");
    assert.equal(await evaluate("window.__h.chooseJar('Cà phê', 'j3')"), true, "the row jar can be changed");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "Apply is reachable");
    await waitForText("Không thể lưu chỉnh sửa", "the replace failure message");
    const body = await text();
    assert.match(body, /fixture replace failure/);
    assert.match(body, /tải lại lịch sử trò chuyện/, "an ambiguous replace points at reload, not a blind retry");
    assert.doesNotMatch(body, /Bạn có thể thử lại/, "a lost replace response is not described as safely retryable");
    assert.equal((await actions()).filter((item) => item.method === "POST").length, 0, "a failed replace never confirms");
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), true, "the proposal stays editable after a replace failure");
    await assertNoOverflow("375px replace failure");
  });
});

test("a 200 rejected confirm after a retry never claims success", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?fail=reject", async () => {
    await waitForText("Đề xuất gán hũ", "the jar assignment card");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "first Apply is reachable");
    await waitForText("fixture confirm failure", "the first confirm failure");
    assert.doesNotMatch(await text(), /Đã gán/, "a failed first confirm never claims success");
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), true, "the proposal stays editable after the first failure");

    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), true, "retry Apply is reachable");
    await waitForText("Đề xuất đã bị từ chối", "the rejected-action guidance");
    const body = await text();
    assert.match(body, /Tải lại lịch sử trò chuyện/, "a rejected 200 points at history reload");
    assert.doesNotMatch(body, /Đã gán 0\/0 khoản/, "a 200 rejected response never paints the applied summary");
    assert.doesNotMatch(body, /Đã gán \d+\/\d+ khoản|Đã áp dụng đề xuất gán hũ/, "a rejected 200 never paints success");
    assert.equal(await evaluate("window.__h.hasEditableSelect()"), false, "a rejected action is terminal");
    const recorded = await actions();
    assert.equal(recorded.filter((item) => item.method === "POST").length, 2, "only the original attempt and its retry are sent");
    assert.equal(await evaluate("window.__h.clickText('Áp dụng')"), false, "there is no further Apply after rejection");
    await sleep(120);
    assert.equal((await actions()).filter((item) => item.method === "POST").length, 2, "a rejected action sends no duplicate financial request");
    await assertNoOverflow("375px rejected action");
  });
});
