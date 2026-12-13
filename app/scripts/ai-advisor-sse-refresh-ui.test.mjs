// Browser proof for Advisor SSE access-token refresh on the real panel
// (disposable headless Chromium). Only window.fetch is stubbed.
//
// Ticket: docs/work/tickets/WEB-ADVISOR-SSE-REFRESH-20261209-DETAIL_DESIGN.md
//
// Proves:
//   1. The events GET survives one 401 by refreshing inside the same login
//      instance, retries once with the rotated Bearer and paints the final
//      persisted history exactly once.
//   2. A same-owner re-login during a held event response is a new session
//      instance: the old run's content never paints under the new login.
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
const ANSWER = "Câu trả lời đã hoàn tất sau khi làm mới.";
const OLD_CONTENT = "Nội dung cũ của chủ A không được vẽ.";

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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>advisor sse refresh</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:advisor-sse-refresh'></script></body></html>`;

const harnessPlugin = {
  name: "advisor-sse-refresh-harness",
  resolveId(id) {
    if (id === "virtual:advisor-sse-refresh") return "\0virtual:advisor-sse-refresh";
    return null;
  },
  load(id) {
    if (id === "\0virtual:advisor-sse-refresh") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      if (url !== "/" && url !== "/assistant") return next();
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(HARNESS_HTML);
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import "/src/styles.css";
import { FinanceAssistantPanel } from "/src/atomic/organisms/FinanceAssistantPanel.tsx";

const SESSION_KEY = "mypocket.auth.session.v1";
const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const ANSWER = "Câu trả lời đã hoàn tất sau khi làm mới.";
const OLD_CONTENT = "Nội dung cũ của chủ A không được vẽ.";
const B_GREETING = "Xin chào chủ B.";

const profile = (id) => ({
  id,
  name: id === OWNER_A ? "Chủ A" : "Chủ B",
  email: id === OWNER_A ? "owner-a@example.test" : "owner-b@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const SESSIONS = {
  A: { token: "token-a", user: profile(OWNER_A), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-a", refreshExpiresAt: "2027-06-01T00:00:00Z", sessionInstanceID: "instance-a" },
  A2: { token: "token-a2", user: profile(OWNER_A), expiresAt: "2027-06-02T00:00:00Z", refreshToken: "refresh-a2", refreshExpiresAt: "2027-06-02T00:00:00Z", sessionInstanceID: "instance-a2" },
  B: { token: "token-b", user: profile(OWNER_B), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-b", refreshExpiresAt: "2027-06-01T00:00:00Z", sessionInstanceID: "instance-b" },
};
const TOKEN_KIND = { "token-a": "A", "token-a-new": "A", "token-a2": "A2", "token-b": "B" };

if (!localStorage.getItem(SESSION_KEY)) localStorage.setItem(SESSION_KEY, JSON.stringify(SESSIONS.A));

const state = {
  requests: [],
  console: [],
  unknown: [],
  refreshCalls: 0,
  eventsCalls: 0,
  asyncCalls: 0,
  holdEvents: false,
  heldEvents: null,
  releaseEvents: null,
  conversations: { A: [], A2: [], B: [{ id: "welcome-b", conversation_id: "conv-b", seq: 1, role: "assistant", parts: [{ type: "text", text: B_GREETING }], created_at: "2026-12-01T00:00:00Z" }] },
  conversationID: { A: "", A2: "", B: "" },
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const tokenKind = (headers) => {
  const value = new Headers(headers || {}).get("Authorization") || "";
  return TOKEN_KIND[value.replace(/^Bearer\s+/, "")] || "";
};
const runEvent = (seq, type) => ({ v: 1, run_id: "run-sse", seq, type, payload: {} });
const sse = (events) => new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

function appendMessage(kind, role, text) {
  const seq = state.conversations[kind].length + 1;
  state.conversations[kind].push({
    id: kind + "-" + seq,
    conversation_id: state.conversationID[kind] || "conv-" + kind,
    seq,
    role,
    parts: [{ type: "text", text }],
    created_at: "2026-12-01T00:00:0" + seq + "Z",
  });
}

window.fetch = async function (input, init = {}) {
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const kind = tokenKind(init.headers);
  const bodyText = typeof init.body === "string" ? init.body : "";
  state.requests.push({ method, path: pathName, search: url.search, auth: kind, body: bodyText });

  if (method === "POST" && pathName === "/api/v1/auth/refresh") {
    state.refreshCalls += 1;
    const body = JSON.parse(bodyText || "{}");
    if (body.refresh_token !== "refresh-a") return json({ error: "revoked" }, 401);
    return json({ data: { token: "token-a-new", expires_at: "2027-07-01T00:00:00Z", refresh_token: "refresh-a-new", refresh_expires_at: "2027-08-01T00:00:00Z" } });
  }
  if (!kind) return json({ error: "unauthorized" }, 401);

  if (pathName === "/api/v1/ai/advisor/capabilities") return json({ data: { enabled: true, write: false, parts_version: 1, tools: [], actions: [] } });
  if (pathName === "/api/v1/ai/advisor/overview") return json({ data: null });
  if (pathName === "/api/v1/ai/advisor/conversation/messages") {
    return json({ data: state.conversations[kind] });
  }
  if (method === "POST" && pathName === "/api/v1/ai/advisor/messages/async") {
    state.asyncCalls += 1;
    const conversationID = state.conversationID[kind] || "conv-" + kind;
    state.conversationID[kind] = conversationID;
    appendMessage(kind, "user", JSON.parse(bodyText).text);
    return json({ data: { run_id: "run-sse", conversation_id: conversationID, status: "queued" } }, 202);
  }
  if (pathName === "/api/v1/ai/advisor/runs/run-sse/events") {
    state.eventsCalls += 1;
    if (kind === "A" && state.eventsCalls === 1) return json({ error: "expired" }, 401);
    if (kind === "A" && state.holdEvents) {
      state.holdEvents = false;
      await new Promise((resolve) => { state.heldEvents = resolve; state.releaseEvents = resolve; });
      appendMessage(kind, "assistant", OLD_CONTENT);
      return sse([runEvent(1, "run.completed")]);
    }
    if (kind === "A") appendMessage(kind, "assistant", ANSWER);
    return sse([runEvent(1, "run.started"), runEvent(2, "run.completed")]);
  }

  state.unknown.push(method + " " + pathName + url.search);
  return json({ data: null });
};

let setOwner = () => undefined;
function App() {
  const [ownerID, set] = React.useState(OWNER_A);
  setOwner = set;
  return React.createElement(FinanceAssistantPanel, { key: ownerID, ownerID, masked: false });
}

const rootRoute = createRootRoute({ component: App });
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/" });
const router = createRouter({ routeTree: rootRoute.addChildren([indexRoute]) });

window.__BOOT_ID = Math.random().toString(36).slice(2);
function text() { return document.body.innerText; }
function occurrences(needle) { return text().split(needle).length - 1; }
function controlByAria(label) {
  return Array.from(document.querySelectorAll("button, a, select, input, textarea")).find((item) => item.getAttribute("aria-label") === label);
}
function fieldElement(label) {
  const direct = document.querySelector("input[aria-label=" + JSON.stringify(label) + "], textarea[aria-label=" + JSON.stringify(label) + "]");
  if (direct) return direct;
  const owner = Array.from(document.querySelectorAll("label")).find((item) => (item.innerText || "").trim().indexOf(label) === 0);
  return owner ? owner.querySelector("input, textarea") : null;
}

window.__h = {
  text,
  occurrences,
  requests: () => state.requests.slice(),
  consoleEntries: () => state.console.slice(),
  unknownRequests: () => state.unknown.slice(),
  refreshCalls: () => state.refreshCalls,
  eventsCalls: () => state.eventsCalls,
  asyncCalls: () => state.asyncCalls,
  storedSession: () => JSON.parse(localStorage.getItem(SESSION_KEY) || "null"),
  setField(label, value) {
    const element = fieldElement(label);
    if (!element) throw new Error("field not found: " + label);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(element, String(value));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return element.value;
  },
  clickAria(label) {
    const control = controlByAria(label);
    if (!control) throw new Error("aria control not found: " + label);
    control.click();
    return true;
  },
  setSession(kind) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(SESSIONS[kind]));
    if (kind === "B") setOwner(OWNER_B);
    return true;
  },
  holdNextEvents() { state.holdEvents = true; },
  eventsHeld() { return typeof state.heldEvents === "function"; },
  releaseEvents() { if (state.releaseEvents) { state.releaseEvents(); state.releaseEvents = null; } return true; },
};

createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let call;
let evaluate;
let currentPort = 0;

const text = () => evaluate("window.__h.text()");
const occurrences = (needle) => evaluate(`window.__h.occurrences(${JSON.stringify(needle)})`);
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);

async function setViewport(width) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height: width >= 1200 ? 900 : 812,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
}

async function assertCleanConsole(label) {
  const entries = await evaluate("window.__h.consoleEntries()");
  const fatal = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(fatal, [], `${label}: fatal browser console entries`);
  assert.deepEqual(await evaluate("window.__h.unknownRequests()"), [], `${label}: no unstubbed API request`);
}

async function submit(label) {
  await evaluate(`window.__h.setField("Câu hỏi tài chính", "Tháng này tôi tiêu thế nào?")`);
  await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
  await waitFor(async () => (await evaluate("window.__h.asyncCalls()")) === 1, `${label}: one async submission`);
}

async function withBrowser(run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-sse-refresh-"));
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
    const { targetId } = await send("Target.createTarget", { url: `http://127.0.0.1:${port}/` });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await setViewport(375);
    await waitForText("Finance Assistant", "initial assistant panel");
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

test("Advisor SSE refresh: one retry within the login, then stop the old run at re-login", { timeout: 300_000 }, async (t) => {
  await withBrowser(async () => {
    await t.test("401 refreshes once, retries with the rotated Bearer and paints final history once", async () => {
      await submit("refresh");
      await waitForText(ANSWER, "final assistant history after refresh");
      assert.equal(await occurrences(ANSWER), 1, "the final assistant answer paints exactly once");
      assert.equal(await evaluate("window.__h.refreshCalls()"), 1, "exactly one refresh");
      assert.equal(await evaluate("window.__h.eventsCalls()"), 2, "one failed events GET and one retry");
      const requests = await evaluate("window.__h.requests()");
      const refresh = requests.find((request) => request.method === "POST" && request.path === "/api/v1/auth/refresh");
      assert.equal(JSON.parse(refresh.body).refresh_token, "refresh-a", "the refresh uses the bound login lineage");
      const events = requests.filter((request) => request.path === "/api/v1/ai/advisor/runs/run-sse/events");
      assert.equal(events.length, 2, "the events GET is retried exactly once");
      assert.equal(events[1].auth, "A", "the retry uses the rotated same-owner token");
      const stored = await evaluate("window.__h.storedSession()");
      assert.equal(stored.token, "token-a-new", "the rotated token is persisted");
      assert.equal(stored.refreshToken, "refresh-a-new");
      assert.equal(stored.sessionInstanceID, "instance-a", "rotation keeps the same login instance");
      await assertCleanConsole("SSE refresh");
    });

    await t.test("a same-owner replacement login stops the held old run before it paints", async () => {
      await evaluate(`window.__h.setField("Câu hỏi tài chính", "Câu hỏi của phiên cũ")`);
      await evaluate("window.__h.holdNextEvents()");
      await evaluate(`window.__h.clickAria("Gửi câu hỏi tài chính")`);
      await waitFor(async () => (await evaluate("window.__h.eventsHeld()")) === true, "the old run's event response is held");
      await evaluate(`window.__h.setSession("A2")`);
      await evaluate("window.__h.releaseEvents()");
      await sleep(300);
      const body = await text();
      assert.equal(body.includes(OLD_CONTENT), false, "the old run's content never paints after a replacement login");
      assert.equal(await occurrences(OLD_CONTENT), 0, "the old content appears zero times");
      const requests = await evaluate("window.__h.requests()");
      const oldEvents = requests.filter((request) => request.path === "/api/v1/ai/advisor/runs/run-sse/events");
      assert.equal(oldEvents.at(-1).auth, "A", "the held request used the old login, not the replacement token");
      assert.equal(requests.some((request) => request.auth === "A2" && request.path.endsWith("/events")), false, "the old run never borrows the replacement login token");
      await assertCleanConsole("same-owner replacement login");
    });
  });
});
