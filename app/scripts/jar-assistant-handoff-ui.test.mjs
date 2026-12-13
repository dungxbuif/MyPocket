// Root web Hũ -> Trợ lý handoff acceptance on the REAL root page + TanStack
// router (disposable headless Chromium). Only `window.fetch` is stubbed, plus a
// fixed wall-clock instant close to the UTC/account-timezone month boundary.
//
// Ticket: docs/work/tickets/WEB-JAR-ASSISTANT-HANDOFF-20261209-DETAIL_DESIGN.md
//
// Proven at 375 px and 1440 px:
//   1. Each active December jar card exposes the visible secondary action
//      "Phân loại bằng Trợ lý".
//   2. Clicking it opens exactly `/assistant?month=2026-12&jar_id=<jar id>`.
//   3. Assistant paints a dismissible context indicator and a prefilled,
//      editable prompt, and never auto-sends.
//   4. Sending carries exactly one `jar_context: {month, jar_id}` in the async
//      advisor JSON request; a normal message omits it.
//   5. After success the handoff search params are removed and a reload does not
//      resend. Hidden `jar_context` / `report_context` parts are never painted.
//   6. A malformed/direct/foreign handoff URL is ignored; an inactive jar is
//      cleared with a recoverable message and no stale send.
//   7. An owner switch or same-owner re-login before submit sends no async
//      request; a switch during a held submit paints no owner-A message after
//      the response returns and never borrows a newer token.
//   8. Privacy masking renders generic indicator copy without jar name, amount
//      or note.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>jar assistant handoff</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:jar-assistant-handoff'></script></body></html>`;

const harnessPlugin = {
  name: "jar-assistant-handoff-harness",
  resolveId(id) {
    if (id === "virtual:jar-assistant-handoff") return "\0virtual:jar-assistant-handoff";
    return null;
  },
  load(id) {
    if (id === "\0virtual:jar-assistant-handoff") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      if (url !== "/" && url !== "/jars" && url !== "/assistant") return next();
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

const SESSION_KEY = "mypocket.auth.session.v1";
// 2026-11-30T17:30:00Z == 2026-12-01 00:30 in Asia/Ho_Chi_Minh.
const FIXED_NOW = Date.parse("2026-11-30T17:30:00.000Z");
const ACCOUNT_TIMEZONE = "Asia/Ho_Chi_Minh";
const EXPECTED_MONTH = "2026-12";
const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const JAR_ONE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JAR_TWO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const JAR_INACTIVE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const JAR_FOREIGN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}
window.Date = FrozenDate;

const profileA = { id: OWNER_A, name: "Chủ A", email: "owner-a@example.test", timezone: ACCOUNT_TIMEZONE, timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" };
const profileB = { id: OWNER_B, name: "Chủ B", email: "owner-b@example.test", timezone: ACCOUNT_TIMEZONE, timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" };
const SESSIONS = {
  A: { token: "token-owner-a", user: profileA, expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-owner-a", refreshExpiresAt: "2027-06-01T00:00:00Z" },
  A2: { token: "token-owner-a-relogin", user: profileA, expiresAt: "2027-06-02T00:00:00Z", refreshToken: "refresh-owner-a-relogin", refreshExpiresAt: "2027-06-02T00:00:00Z" },
  B: { token: "token-owner-b", user: profileB, expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-owner-b", refreshExpiresAt: "2027-06-01T00:00:00Z" },
};
const TOKENS = {
  "token-owner-a": "A",
  "token-owner-a-refreshed": "A",
  "token-owner-a-relogin": "A2",
  "token-owner-b": "B",
};
if (!localStorage.getItem(SESSION_KEY)) localStorage.setItem(SESSION_KEY, JSON.stringify(SESSIONS.A));

const jarNames = { one: "Hũ Ăn uống", two: "Hũ Du lịch", inactive: "Hũ cũ" };
const noteOne = "Cà phê sáng 45.000đ";
const noteTwo = "Vé tàu 120.000đ";
const amountOne = 45000;
const amountTwo = 120000;
const handoffPrompt = "Gợi ý hũ cho các khoản chi chưa phân bổ trong tháng này.";

const state = {
  requests: [],
  console: [],
  unknown: [],
  jarActive: { [JAR_ONE]: true, [JAR_TWO]: true, [JAR_INACTIVE]: false },
  holdSubmit: false,
  heldSubmit: null,
  releaseSubmit: null,
  asyncSubmitCount: 0,
  failJarReadOnce: false,
};

function jarItem(id, name, active, spent) {
  return { jar_id: id, name, allocation_mode: "none", spent, active };
}

function jarSummary() {
  const items = [
    jarItem(JAR_ONE, jarNames.one, state.jarActive[JAR_ONE], 15000),
    jarItem(JAR_TWO, jarNames.two, state.jarActive[JAR_TWO], 0),
    jarItem(JAR_INACTIVE, jarNames.inactive, state.jarActive[JAR_INACTIVE], 7000),
  ];
  return {
    month: EXPECTED_MONTH,
    timezone: ACCOUNT_TIMEZONE,
    actual_income: 5000000,
    total_spent: 22000,
    unassigned_spent: 22000,
    total_allocated: 0,
    total_allocation_percent: 0,
    over_income: false,
    over_one_hundred_percent: false,
    jars: items.map((item) => ({ jar_id: item.jar_id, name: item.name })),
    items,
  };
}

const hiddenHistory = [
  {
    id: "message-user-context",
    conversation_id: "conversation-handoff",
    seq: 1,
    role: "user",
    parts: [
      { type: "text", text: handoffPrompt },
      { type: "jar_context", data: { note: "hidden raw context", month: EXPECTED_MONTH, jar_id: JAR_ONE, summary: { private: "không được vẽ" }, unassigned_expenses: [{ id: "row-hidden", amount: 45000, note: noteOne }] } },
      { type: "report_context", data: { note: "hidden report context", secret: "không được vẽ" } },
    ],
    created_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "message-assistant",
    conversation_id: "conversation-handoff",
    seq: 2,
    role: "assistant",
    parts: [{ type: "text", text: "Đã tạo đề xuất phân loại hũ cho bạn." }],
    created_at: "2026-12-01T00:00:01Z",
  },
];

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const tokenKind = (headers) => {
  const value = new Headers(headers || {}).get("Authorization") || "";
  return TOKENS[value.replace(/^Bearer\s+/, "")] || "";
};
const profileFor = (kind) => kind === "B" ? profileB : profileA;

function emitCompletedRun() {
  return new Response("data: " + JSON.stringify({ v: 1, run_id: "run-handoff", seq: 1, type: "run.completed", payload: {} }) + "\n\n", {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

window.fetch = async function (input, init = {}) {
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const kind = tokenKind(init.headers);
  const bodyText = typeof init.body === "string" ? init.body : "";
  state.requests.push({ method, path: pathName, search: url.search, auth: kind, body: bodyText });

  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture session revoked" }, 401);
  if (!kind) return json({ error: "unauthorized" }, 401);
  const profile = profileFor(kind);

  if (pathName === "/api/v1/auth/profile") return json({ data: profile });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Xin chào", stats: { wallet_count: 0, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/sync/capabilities") return json({ data: { contract_version: 1, enabled: false, operations: [], receipt_metadata: "/meta/mutation", idempotency_key_required_for_offline: true, transaction_create_context: "explicit_travel_v1" } });
  if (pathName === "/api/v1/wallets") return json({ data: [] });
  if (pathName === "/api/v1/transactions") return json({ data: [] });
  if (pathName === "/api/v1/categories") return json({ data: [] });
  if (pathName === "/api/v1/travel/events") return json({ data: [] });
  if (pathName === "/api/v1/months/" + EXPECTED_MONTH) return json({ data: { month: EXPECTED_MONTH, timezone: ACCOUNT_TIMEZONE, start_at: "2026-11-30T17:00:00Z", next_start_at: "2026-12-31T17:00:00Z", is_current: true, is_complete: false, income: 5000000, expense: 22000, net: 4978000, transaction_count: 2, categories: [], note: "", calculated_at: "2026-11-30T17:30:00Z" } });
  if (pathName === "/api/v1/jars") {
    if (state.failJarReadOnce) {
      state.failJarReadOnce = false;
      return json({ error: "synthetic jar read failure" }, 503);
    }
    return json({ data: jarSummary() });
  }
  if (pathName.startsWith("/api/v1/jars/") && pathName.endsWith("/report")) {
    return json({ data: { jar_id: JAR_ONE, name: jarNames.one, from_month: EXPECTED_MONTH, to_month: EXPECTED_MONTH, total_spent: 15000, total_allocated: 0, allocation_months: 0, months_in_range: 1, months: [{ month: EXPECTED_MONTH, spent: 15000, allocation_covered: false }] } });
  }
  if (pathName === "/api/v1/reports/insider") return json({ data: null });
  if (pathName === "/api/v1/ai/advisor/capabilities") return json({ data: { enabled: true, write: false, parts_version: 1, tools: [], actions: [] } });
  if (pathName === "/api/v1/ai/advisor/overview") return json({ data: { view_kind: "metric_group", view: { income: 5000000, expense: 22000, net: 4978000, count: 2 }, source: { timezone: ACCOUNT_TIMEZONE }, status: "ok" } });
  if (pathName === "/api/v1/ai/advisor/conversation/messages") {
    return json({ data: url.searchParams.get("conversation_id") ? hiddenHistory : [] });
  }
  if (method === "POST" && pathName === "/api/v1/ai/advisor/messages/async") {
    state.asyncSubmitCount += 1;
    if (state.holdSubmit) {
      state.holdSubmit = false;
      await new Promise((resolve) => { state.heldSubmit = resolve; state.releaseSubmit = resolve; });
    }
    return json({ data: { run_id: "run-handoff", conversation_id: "conversation-handoff", status: "queued" } }, 202);
  }
  if (pathName === "/api/v1/ai/advisor/runs/run-handoff/events") return emitCompletedRun();

  state.unknown.push(method + " " + pathName + url.search);
  return json({ data: null });
};

function pathAndSearch() { return location.pathname + location.search; }
function buttons() { return Array.from(document.querySelectorAll("button")); }
function buttonByText(label) { return buttons().find((item) => (item.textContent || "").trim() === label); }
function controlByAria(label) { return Array.from(document.querySelectorAll("button, a, select, input, textarea")).find((item) => item.getAttribute("aria-label") === label); }
function fieldElement(label) {
  const direct = document.querySelector("input[aria-label=" + JSON.stringify(label) + "], select[aria-label=" + JSON.stringify(label) + "], textarea[aria-label=" + JSON.stringify(label) + "]");
  if (direct) return direct;
  const owner = Array.from(document.querySelectorAll("label")).find((item) => (item.innerText || "").trim().indexOf(label) === 0);
  return owner ? owner.querySelector("input, select, textarea") : null;
}
function overflow() {
  const doc = document.documentElement;
  return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, bodyScrollWidth: document.body.scrollWidth, innerWidth: window.innerWidth };
}
function setSession(kind) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(SESSIONS[kind]));
  return true;
}

window.__BOOT_ID = Math.random().toString(36).slice(2) + ":" + Math.random().toString(36).slice(2);

window.__h = {
  text: () => document.body.innerText,
  path: pathAndSearch,
  bootID: () => window.__BOOT_ID,
  overflow,
  requests: () => state.requests.slice(),
  unknownRequests: () => state.unknown.slice(),
  consoleEntries: () => state.console.slice(),
  asyncSubmitCount: () => state.asyncSubmitCount,
  asyncSubmitBodies: () => state.requests.filter((request) => request.method === "POST" && request.path === "/api/v1/ai/advisor/messages/async").map((request) => request.body),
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
  buttonCount(label) { return buttons().filter((item) => (item.textContent || "").trim() === label).length; },
  buttonState(label) {
    const button = buttonByText(label);
    if (!button) return { exists: false };
    return { exists: true, disabled: Boolean(button.disabled) };
  },
  setField(label, value) {
    const element = fieldElement(label);
    if (!element) throw new Error("field not found: " + label);
    const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, String(value));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return element.value;
  },
  getField(label) {
    const element = fieldElement(label);
    return element ? element.value : null;
  },
  hasField(label) { return Boolean(fieldElement(label)); },
  setSession,
  rotateSessionTokens() {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    if (!session) return false;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, token: "token-owner-a-refreshed", refreshToken: "refresh-owner-a-refreshed" }));
    return true;
  },
  setJarActive(jarID, active) { state.jarActive[jarID] = active; },
  failNextJarRead() { state.failJarReadOnce = true; },
  holdNextAsyncSubmit() { state.holdSubmit = true; },
  submitHeld() { return typeof state.heldSubmit === "function"; },
  releaseHeldSubmit() { if (state.releaseSubmit) { state.releaseSubmit(); state.releaseSubmit = null; } return true; },
  clearHandoffBinding() {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key && key.includes("handoff")) sessionStorage.removeItem(key);
    }
    return true;
  },
};

const { router } = await import("/src/router.tsx");
// Client-side navigation keeps in-memory page state (e.g. the privacy mask)
// alive, which a full document reload would reset.
window.__h.navigateInApp = (path, search) => router.navigate({ to: path, search });
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let call;
let evaluate;
let currentPort = 0;

const text = () => evaluate("window.__h.text()");
const pathAndSearch = () => evaluate("window.__h.path()");
const overflow = () => evaluate("window.__h.overflow()");
const bootID = () => evaluate("typeof window.__h === 'object' && window.__h !== null ? window.__h.bootID() : ''");
const asyncSubmitBodies = () => evaluate("window.__h.asyncSubmitBodies()");
const asyncSubmitCount = () => evaluate("window.__h.asyncSubmitCount()");

const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForNoText = (needle, label, timeout = 20_000) => waitFor(async () => !(await text()).includes(needle), label, timeout);
const waitForPath = (target) => waitFor(async () => (await pathAndSearch()) === target, `the exact route+search ${target}`);
const waitForButton = (label) => waitFor(
  async () => (await evaluate(`window.__h.buttonCount(${JSON.stringify(label)})`)) === 1,
  `the real rendered "${label}" action`,
);
const waitForAria = (label) => waitFor(
  async () => (await evaluate(`window.__h.hasAria(${JSON.stringify(label)})`)) === true,
  `the real rendered aria control "${label}"`,
);
const waitForFieldValue = (label, value) => waitFor(
  async () => (await evaluate(`window.__h.getField(${JSON.stringify(label)})`)) === value,
  `the field ${label} to hold ${value}`,
);
const waitForNewBoot = (previous, label) => waitFor(async () => {
  const current = await bootID();
  return current !== "" && current !== previous;
}, label);

async function setViewport(width) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height: width >= 1200 ? 900 : 812,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
}

async function assertNoOverflow(label, width) {
  const metrics = await overflow();
  const verticalScrollbarInset = width >= 1440 ? 20 : 0;
  assert.ok(
    metrics.clientWidth <= width && metrics.clientWidth >= width - verticalScrollbarInset,
    `${label}: lays out inside ${width}px (${JSON.stringify(metrics)})`,
  );
  assert.ok(metrics.scrollWidth <= metrics.clientWidth, `${label}: no document horizontal overflow ${JSON.stringify(metrics)}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth, `${label}: no body horizontal overflow ${JSON.stringify(metrics)}`);
}

async function assertCleanConsole(label) {
  const entries = await evaluate("window.__h.consoleEntries()");
  const fatal = entries.filter((entry) => (
    entry.startsWith("unhandled") || entry.startsWith("window.error") || entry.startsWith("Error:")
  ));
  assert.deepEqual(fatal, [], `${label}: fatal browser console entries`);
  const unexpected = entries.filter((entry) => !entry.startsWith("Warning:"));
  assert.deepEqual(unexpected, [], `${label}: no unexpected console error output`);
  assert.deepEqual(await evaluate("window.__h.unknownRequests()"), [], `${label}: no unstubbed API request`);
}

async function navigate(target, label) {
  const previous = await bootID();
  await call("Page.navigate", { url: `http://127.0.0.1:${currentPort}${target}` });
  await waitForNewBoot(previous, `${label}: document boot`);
  await waitFor(async () => (await pathAndSearch()) === target, `${label}: exact route ${target}`);
}

async function reload(label) {
  const previous = await bootID();
  await call("Page.reload", { ignoreCache: true });
  await waitForNewBoot(previous, `${label}: full reload`);
}

async function navigateInApp(path, search, label, expectedPath) {
  await evaluate(`window.__h.navigateInApp(${JSON.stringify(path)}, ${JSON.stringify(search)})`);
  await waitFor(async () => (await pathAndSearch()) === expectedPath, `${label}: in-app route ${expectedPath}`);
}

async function resetOwnerA() {
  await evaluate(`window.__h.setSession("A")`);
  await evaluate(`window.__h.clearHandoffBinding()`);
}

async function openJars(label) {
  await navigate("/jars?month=2026-12", label);
  await waitForText("Hũ chi tiêu", `${label}: jar page header`);
  await waitForText("Hũ tháng", `${label}: jar month section`);
  await waitForText(jarName("one"), `${label}: first jar card`);
  // Two active jars each expose the same visible action label, so wait on the
  // unique per-jar accessible name instead of a global text count.
  await waitForAria(actionAria("one"));
}

const jarName = (key) => ({ one: "Hũ Ăn uống", two: "Hũ Du lịch", inactive: "Hũ cũ" })[key];
const jarID = (key) => ({ one: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", two: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", inactive: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" })[key];
const actionAria = (key) => `Phân loại bằng Trợ lý cho ${jarName(key)}`;

async function clickJarAction(key, label) {
  await waitForAria(actionAria(key));
  await evaluate(`window.__h.clickAria(${JSON.stringify(actionAria(key))})`);
  await waitForPath(`/assistant?month=2026-12&jar_id=${jarID(key)}`);
  assert.equal(await evaluate("window.__h.asyncSubmitCount()"), 0, `${label}: opening the handoff sends nothing`);
}

async function assertHandoffVisible(label, selectedJarKey = "one") {
  await waitForText("Ngữ cảnh Hũ", `${label}: dismissible context indicator`);
  await waitForAria("Bỏ ngữ cảnh hũ");
  await waitForFieldValue("Câu hỏi tài chính", "Gợi ý hũ cho các khoản chi chưa phân bổ trong tháng này.");
  await waitForText(jarName(selectedJarKey), `${label}: validated native jar label`);
  const body = await text();
  assert.ok(!body.includes(jarName(selectedJarKey === "one" ? "two" : "one")), `${label}: another jar name is not painted by the handoff`);
  assert.ok(!body.includes("Cà phê sáng"), `${label}: no expense note is revealed by the handoff`);
  assert.ok(!body.includes("45.000"), `${label}: no amount is revealed by the handoff`);
  assert.equal(await asyncSubmitCount(), 0, `${label}: the prefilled handoff never auto-sends`);
}

async function clickSend(label) {
  await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
  await waitFor(async () => (await evaluate("window.__h.buttonState(\"Gửi\")")).exists === true, `${label}: send control present`);
}

async function withBrowser(run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-jar-handoff-"));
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
    currentPort = port;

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

    await call("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await setViewport(375);
    await openJars("initial jar page");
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

test("Hũ -> Trợ lý handoff: owner/session fence, hidden context, reload and layout", { timeout: 300_000 }, async (t) => {
  await withBrowser(async () => {
    await t.test("375px visible action, exact route, prefilled editable prompt, one POST, reload and hidden parts", async () => {
      await setViewport(375);
      await sleep(80);
      await resetOwnerA();
      await openJars("375px handoff");
      await clickJarAction("one", "375px handoff");
      await assertHandoffVisible("375px handoff");
      await assertNoOverflow("375px handoff", 375);

      await evaluate(`window.__h.setField("Câu hỏi tài chính", "Phân loại giúp tôi các khoản chi tháng này")`);
      assert.equal(await evaluate(`window.__h.getField("Câu hỏi tài chính")`), "Phân loại giúp tôi các khoản chi tháng này", "the prefilled handoff prompt is editable");

      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitFor(async () => (await asyncSubmitCount()) === marker + 1, "exactly one async advisor submission");
      await waitForPath("/assistant");
      await waitForNoText("Ngữ cảnh Hũ", "375px handoff indicator clears after success");
      await waitForText("Đã tạo đề xuất phân loại hũ cho bạn.", "375px assistant history after send");
      const bodies = await asyncSubmitBodies();
      assert.equal(bodies.length, 1, "the handoff sends exactly one async request");
      const payload = JSON.parse(bodies[0]);
      assert.equal(payload.text, "Phân loại giúp tôi các khoản chi tháng này");
      assert.deepEqual(payload.jar_context, { month: "2026-12", jar_id: jarID("one") }, "the async body carries exactly one jar_context");
      assert.equal(typeof payload.client_request_id, "string");
      const bodyText = await text();
      for (const leaked of ["jar_context", "report_context", "hidden raw context", "hidden report context", "không được vẽ", "Nội dung trợ lý chưa được hỗ trợ"]) {
        assert.equal(bodyText.includes(leaked), false, `hidden context is never painted as a raw card: ${leaked}`);
      }

      await reload("375px handoff reload");
      await waitForText("Finance Assistant", "375px reloaded assistant");
      await waitForText("Đã tạo đề xuất phân loại hũ cho bạn.", "375px reloaded history");
      assert.equal(await evaluate(`window.__h.getField("Câu hỏi tài chính")`), "", "the reload restores no handoff prompt");
      assert.equal(await evaluate("window.__h.hasAria(\"Bỏ ngữ cảnh hũ\")"), false, "the reload restores no handoff indicator");
      // A reload boots a fresh document, so the fixture request counter resets to
      // zero. Any auto-resend on reload would show up as a non-zero count here.
      assert.equal(await asyncSubmitCount(), 0, "the reload never resends the handoff");
      await assertNoOverflow("375px reloaded assistant", 375);
      await assertCleanConsole("375px handoff");
    });

    await t.test("normal assistant message omits jar_context", async () => {
      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.setField("Câu hỏi tài chính", "Tháng này tôi tiêu thế nào?")`);
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitFor(async () => (await asyncSubmitCount()) === marker + 1, "one normal async advisor submission");
      const body = JSON.parse((await asyncSubmitBodies()).at(-1));
      assert.equal("jar_context" in body, false, "a normal assistant message omits jar_context");
      assert.equal(body.text, "Tháng này tôi tiêu thế nào?");
    });

    await t.test("privacy mask renders generic dismissible copy with no financial values", async () => {
      await resetOwnerA();
      // The Hũ page intentionally hides the app header, so the mask is toggled
      // on the overview and then carried across a client-side navigation. A
      // full reload would reset the in-memory mask state.
      await navigate("/", "privacy overview");
      await waitForText("Tổng số dư", "privacy overview header");
      await evaluate(`window.__h.clickAria("Ẩn hiện số dư")`);
      await navigateInApp("/jars", { month: "2026-12" }, "privacy jar page", "/jars?month=2026-12");
      await waitForText(jarName("one"), "privacy jar page still loaded");
      await clickJarAction("two", "privacy handoff");
      await waitForText("Ngữ cảnh Hũ", "privacy handoff indicator");
      const body = await text();
      assert.ok(body.includes("Nội dung chi tiết được ẩn."), `the masked indicator uses generic copy: ${body.slice(0, 400)}`);
      for (const leaked of [jarName("one"), jarName("two"), "Cà phê sáng", "Vé tàu", "45.000", "120.000"]) {
        assert.equal(body.includes(leaked), false, `masked handoff reveals no ${leaked}`);
      }
      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.clickAria("Bỏ ngữ cảnh hũ")`);
      await waitForPath("/assistant");
      await waitForNoText("Ngữ cảnh Hũ", "dismissed handoff indicator");
      assert.equal(await evaluate(`window.__h.getField("Câu hỏi tài chính")`), "", "dismissing clears the untouched prefilled prompt");
      assert.equal(await asyncSubmitCount(), marker, "dismissing the handoff sends nothing");
    });

    await t.test("inactive jar is cleared with a recoverable message and no stale send", async () => {
      await resetOwnerA();
      await openJars("inactive jar page");
      // The card still shows an active button from the initial load; the server
      // re-check on the assistant clears the now-inactive jar before any send.
      await evaluate(`window.__h.setJarActive(${JSON.stringify(jarID("one"))}, false)`);
      await evaluate(`window.__h.clickAria(${JSON.stringify(actionAria("one"))})`);
      await waitForText("Ngữ cảnh hũ không còn khả dụng", "inactive handoff message", 30_000);
      assert.equal(await evaluate(`window.__h.getField("Câu hỏi tài chính")`), "", "an inactive jar leaves no prefilled prompt");
      assert.equal(await evaluate("window.__h.asyncSubmitCount()"), 0, "an inactive jar sends nothing");
      assert.equal(await evaluate("window.__h.hasAria(\"Bỏ ngữ cảnh hũ\")"), false, "an inactive jar clears the handoff indicator");
      await assertCleanConsole("inactive handoff");
      await evaluate(`window.__h.setJarActive(${JSON.stringify(jarID("one"))}, true)`);
    });

    await t.test("failed jar validation clears context before another question", async () => {
      await resetOwnerA();
      await openJars("jar validation failure page");
      await evaluate("window.__h.failNextJarRead()");
      await evaluate(`window.__h.clickAria(${JSON.stringify(actionAria("one"))})`);
      await waitForText("Không kiểm tra được ngữ cảnh hũ", "jar validation failure guidance");
      await waitForPath("/assistant");
      assert.equal(await evaluate("window.__h.hasAria(\"Bỏ ngữ cảnh hũ\")"), false, "the failed validation leaves no bound jar context");
      await evaluate(`window.__h.setField("Câu hỏi tài chính", "Câu hỏi chung")`);
      await clickSend("question after jar validation failure");
      await waitFor(async () => (await asyncSubmitCount()) === 1, "a normal question after validation failure");
      const body = JSON.parse((await evaluate("window.__h.asyncSubmitBodies()"))[0]);
      assert.equal(body.jar_context, undefined, "the subsequent message sends no unvalidated jar context");
      await assertCleanConsole("jar validation failure");
    });

    await t.test("malformed and unbound direct handoff URLs are ignored", async () => {
      await resetOwnerA();
      await navigate("/assistant?month=2026-13&jar_id=not-a-uuid", "malformed handoff URL");
      await waitForText("Finance Assistant", "malformed direct assistant");
      await waitForNoText("Ngữ cảnh Hũ", "malformed handoff indicator");
      assert.equal(await evaluate(`window.__h.getField("Câu hỏi tài chính")`), "", "a malformed handoff prefill is ignored");
      assert.equal(await evaluate("window.__h.asyncSubmitCount()"), 0, "a malformed handoff sends nothing");

      await navigate(`/assistant?month=2026-12&jar_id=${jarID("one")}`, "unbound direct handoff URL");
      await waitForText("Finance Assistant", "unbound direct assistant");
      await waitForNoText("Ngữ cảnh Hũ", "unbound handoff indicator");
      assert.equal(await evaluate(`window.__h.getField("Câu hỏi tài chính")`), "", "a direct URL without a session binding is ignored");
      assert.equal(await evaluate("window.__h.asyncSubmitCount()"), 0, "an unbound handoff sends nothing");
    });

    await t.test("pre-submit reload restores the bound handoff but never sends it", async () => {
      await resetOwnerA();
      await openJars("pre-submit reload jar page");
      await clickJarAction("one", "pre-submit reload handoff");
      await assertHandoffVisible("pre-submit reload handoff");
      await reload("pre-submit reload");
      await waitForText("Finance Assistant", "pre-submit reloaded assistant");
      await waitForText("Ngữ cảnh Hũ", "pre-submit reload restores the context indicator");
      await waitForAria("Bỏ ngữ cảnh hũ");
      await waitForFieldValue("Câu hỏi tài chính", "Gợi ý hũ cho các khoản chi chưa phân bổ trong tháng này.");
      assert.equal(await asyncSubmitCount(), 0, "a pre-submit reload never auto-sends");
      await evaluate(`window.__h.clickAria("Bỏ ngữ cảnh hũ")`);
      await waitForPath("/assistant");
      await waitForNoText("Ngữ cảnh Hũ", "pre-submit reload dismissal clears the indicator");
      await assertCleanConsole("pre-submit reload handoff");
    });

    await t.test("same-login token refresh preserves the handoff across reload", async () => {
      await resetOwnerA();
      await openJars("token refresh jar page");
      await clickJarAction("one", "token refresh handoff");
      await assertHandoffVisible("token refresh handoff");
      assert.equal(await evaluate("window.__h.rotateSessionTokens()"), true);
      await reload("token refresh handoff reload");
      await waitForText("Ngữ cảnh Hũ", "refreshed login still shows the bound handoff");
      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitFor(async () => (await asyncSubmitCount()) === marker + 1, "refreshed login submits once");
      const payload = JSON.parse((await asyncSubmitBodies()).at(-1));
      assert.deepEqual(payload.jar_context, { month: "2026-12", jar_id: jarID("one") });
      await assertCleanConsole("token refresh handoff");
    });

    await t.test("owner switch before submit sends no old context and no new-token request", async () => {
      await resetOwnerA();
      await openJars("owner switch jar page");
      await clickJarAction("one", "owner switch handoff");
      await assertHandoffVisible("owner switch handoff");
      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.setSession("B")`);
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitForText("Phiên đăng nhập đã thay đổi", "owner switch recoverable message");
      assert.equal(await asyncSubmitCount(), marker, "an owner switch before submit sends no async request");
      const requests = await evaluate("window.__h.requests()");
      assert.equal(requests.some((request) => request.method === "POST" && request.path === "/api/v1/ai/advisor/messages/async" && request.auth === "B"), false, "the old handoff never borrows owner B's token");
      await resetOwnerA();
    });

    await t.test("same-owner re-login before submit sends no stale context", async () => {
      await resetOwnerA();
      await openJars("relogin jar page");
      await clickJarAction("two", "relogin handoff");
      await assertHandoffVisible("relogin handoff", "two");
      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.setSession("A2")`);
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitForText("Phiên đăng nhập đã thay đổi", "same-owner relogin recoverable message");
      assert.equal(await asyncSubmitCount(), marker, "a same-owner re-login before submit sends no stale context");
      const requests = await evaluate("window.__h.requests()");
      assert.equal(requests.some((request) => request.method === "POST" && request.path === "/api/v1/ai/advisor/messages/async" && request.auth === "A2"), false, "the old handoff never borrows the new same-owner token");
      await resetOwnerA();
    });

    await t.test("owner switch during a held submit paints no late owner-A message", async () => {
      await resetOwnerA();
      await openJars("held submit jar page");
      await clickJarAction("one", "held submit handoff");
      await assertHandoffVisible("held submit handoff");
      const marker = await asyncSubmitCount();
      const lateText = "không được vẽ sau khi đổi chủ";
      await evaluate(`window.__h.setField("Câu hỏi tài chính", ${JSON.stringify(lateText)})`);
      await evaluate(`window.__h.holdNextAsyncSubmit()`);
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitFor(async () => await evaluate("window.__h.submitHeld()"), "the held async submit to reach the fixture");
      await evaluate(`window.__h.setSession("B")`);
      await evaluate(`window.__h.releaseHeldSubmit()`);
      await waitFor(async () => (await asyncSubmitCount()) === marker + 1, "the held async request completes");
      await sleep(250);
      const body = await text();
      assert.equal(body.includes(lateText), false, "a late owner-A submission does not paint after the owner switch");
      const asyncRequests = await asyncSubmitBodies();
      const heldRequest = asyncRequests.at(-1);
      assert.ok(JSON.parse(heldRequest).jar_context, "the held request was sent with owner A's jar_context before the switch");
      const requests = await evaluate("window.__h.requests()");
      assert.equal(requests.some((request) => request.method === "POST" && request.path === "/api/v1/ai/advisor/messages/async" && request.auth === "B"), false, "the in-flight handoff never becomes an owner-B request");
      await resetOwnerA();
    });

    await t.test("1440px handoff keeps its exact route, layout and single context send", async () => {
      await setViewport(1440);
      await sleep(80);
      await resetOwnerA();
      await openJars("1440px jar page");
      await clickJarAction("two", "1440px handoff");
      await assertHandoffVisible("1440px handoff", "two");
      await assertNoOverflow("1440px handoff", 1440);
      const marker = await asyncSubmitCount();
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitFor(async () => (await asyncSubmitCount()) === marker + 1, "1440px one async submission");
      await waitForPath("/assistant");
      const payload = JSON.parse((await asyncSubmitBodies()).at(-1));
      assert.deepEqual(payload.jar_context, { month: "2026-12", jar_id: jarID("two") }, "1440px sends the selected jar context once");
      await assertNoOverflow("1440px assistant after send", 1440);
      await assertCleanConsole("1440px handoff");
    });
  });
});
