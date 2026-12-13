// Daily reminder browser acceptance: real Chromium + Vite/CDP.
//
// The harness mounts the production SettingsPanel at 375 px and 1440 px. Only
// the browser-level network, PushManager and Notification APIs are faked at the
// page boundary; the real service client, shared bases and panel run unchanged.
// Proven: permission-on-click and register-before-enable, save time, denied and
// unsupported copy, iOS Home Screen guidance, registration failure with no
// enable PUT, disable/revoke-all with local unsubscribe, A->B privacy fencing
// with a held A read, logout revocation with A's captured token, and the real
// /sw.js showing only generic copy for a malicious CDP push payload.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>daily reminder</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:daily-reminder'></script></body></html>`;
const PROBE_HTML = `<!doctype html><html><head><meta charset='utf-8'></head><body><p>sw probe</p></body></html>`;

const harnessPlugin = {
  name: "daily-reminder-harness",
  resolveId(id) {
    if (id === "virtual:daily-reminder") return "\0virtual:daily-reminder";
    return null;
  },
  load(id) {
    if (id === "\0virtual:daily-reminder") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url === "/" || request.url.startsWith("/?")) {
        response.statusCode = 200;
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(HARNESS_HTML);
        return;
      }
      if (request.url === "/sw-probe") {
        response.statusCode = 200;
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(PROBE_HTML);
        return;
      }
      next();
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SettingsPanel } from "/src/atomic/organisms/SettingsPanel.tsx";
import { writeSession, clearSession, logoutSession } from "/src/services/auth.ts";
import { writeOwnerScopedJSON, listOwnerScopedKeys } from "/src/services/ownerScopedStorage.ts";
import { installDailyReminderSessionBoundary } from "/src/services/dailyReminder.ts";

installDailyReminderSessionBoundary();

const TOKEN_PREFIX = "Bearer token-";
const profile = (id) => ({
  id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const json = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json" } });
const problem = (code, status) => json({ code, title: "Conflict", detail: code }, status || 409);
const noContent = () => new Response(null, { status: 204 });
const clone = (value) => JSON.parse(JSON.stringify(value));

const capability = () => ({
  sender_configured: true,
  delivery_available: true,
  can_enable: true,
  operational: true,
  vapid_public_key: "AQID",
});

const freshStatus = (owner) => ({
  enabled: false,
  minute_of_day: owner === "owner-b" ? 480 : 1260,
  timezone: "Asia/Ho_Chi_Minh",
  subscriptions: [],
  capability: capability(),
});

const state = {
  requests: [],
  pending: [],
  gates: {},
  status: { "owner-a": freshStatus("owner-a"), "owner-b": freshStatus("owner-b") },
  registerStatus: {},
  saveStatus: {},
  permission: "default",
  permissionRequests: 0,
  subscriptionActive: false,
  unsubscribes: 0,
  pushedKeys: [],
  console: [],
  frames: [],
  recording: false,
  serviceWorkerAvailable: true,
  pushManagerAvailable: true,
  iosTab: false,
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

function define(target, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, get: () => value, set: () => undefined });
  return () => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else delete target[key];
  };
}

let restorePushManager = null;
let restoreUserAgent = null;
let restorePlatform = null;
let restoreMaxTouch = null;
let restoreStandalone = null;

function applyEnvironment() {
  const fakeSubscription = {
    endpoint: "https://fcm.googleapis.com/wp/fixture-endpoint",
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/wp/fixture-endpoint", keys: { p256dh: "p256dh-fixture", auth: "auth-fixture" } }),
    getKey: () => null,
    unsubscribe: async () => { state.unsubscribes += 1; state.subscriptionActive = false; return true; },
  };
  window.__fakeSubscription = fakeSubscription;
  const registration = {
    pushManager: {
      getSubscription: async () => (state.subscriptionActive ? fakeSubscription : null),
      subscribe: async (options) => {
        state.pushedKeys.push(String(options.applicationServerKey));
        state.subscriptionActive = true;
        return fakeSubscription;
      },
    },
  };
  define(navigator, "serviceWorker", state.serviceWorkerAvailable ? {
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
  } : undefined);
  if (!state.pushManagerAvailable) {
    const descriptor = Object.getOwnPropertyDescriptor(window, "PushManager");
    if (descriptor) { delete window.PushManager; restorePushManager = () => Object.defineProperty(window, "PushManager", descriptor); }
    else restorePushManager = null;
  }
  class FakeNotification {}
  Object.defineProperty(FakeNotification, "permission", { configurable: true, get: () => state.permission });
  FakeNotification.requestPermission = async () => {
    state.permissionRequests += 1;
    state.permission = "granted";
    return "granted";
  };
  define(window, "Notification", FakeNotification);
  if (state.iosTab) {
    restoreUserAgent = define(navigator, "userAgent", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15");
    restorePlatform = define(navigator, "platform", "iPhone");
    restoreMaxTouch = define(navigator, "maxTouchPoints", 5);
    restoreStandalone = define(navigator, "standalone", false);
  }
}

function clearEnvironment() {
  restorePushManager?.(); restorePushManager = null;
  restoreUserAgent?.(); restoreUserAgent = null;
  restorePlatform?.(); restorePlatform = null;
  restoreMaxTouch?.(); restoreMaxTouch = null;
  restoreStandalone?.(); restoreStandalone = null;
}

function ownerOf(headers) {
  const auth = headers.get("Authorization") || "";
  return auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
}

function maybeDefer(owner, kind, makeResponse) {
  if (state.gates[owner + ":" + kind]) {
    return new Promise((resolve) => state.pending.push({ owner, kind, makeResponse, resolve, resolved: false }));
  }
  return makeResponse();
}

window.fetch = async function (input, init) { return abortableFetch(handleFetch(input, init), init && init.signal); };

async function handleFetch(input, init) {
  init = init || {};
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const owner = ownerOf(headers);
  state.requests.push({ path: pathName, method, auth: headers.get("Authorization") || "", body: init.body ? String(init.body) : "" });
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture revoked" }, 401);

  if (method === "GET" && pathName === "/api/v1/notifications/daily-reminder") {
    return maybeDefer(owner, "status", () => json({ data: clone(state.status[owner]) }));
  }
  if (method === "PUT" && pathName === "/api/v1/notifications/daily-reminder") {
    const body = JSON.parse(init.body);
    state.pushedKeys.push("PUT:" + JSON.stringify(body));
    if (state.saveStatus[owner]) return problem("DAILY_REMINDER_SAVE_FAILED", state.saveStatus[owner]);
    state.status[owner].enabled = body.enabled === true;
    state.status[owner].minute_of_day = body.minute_of_day;
    return json({ data: clone(state.status[owner]) });
  }
  if (method === "POST" && pathName === "/api/v1/notifications/web-push-subscriptions") {
    if (state.registerStatus[owner]) return problem("WEB_PUSH_SUBSCRIPTION_INVALID", state.registerStatus[owner]);
    const body = JSON.parse(init.body || "{}");
    const id = "sub-" + owner + "-1";
    state.status[owner].subscriptions = [{ id, endpoint_host: "fcm.googleapis.com", device_label: body.device_label || "Web browser", created_at: "2026-12-08T00:00:00Z", updated_at: "2026-12-08T00:00:00Z" }];
    state.pushedKeys.push("REGISTER:" + body.endpoint + ":" + body.keys.p256dh + ":" + body.keys.auth);
    return json({ data: state.status[owner].subscriptions[0] });
  }
  const one = pathName.match(/^\/api\/v1\/notifications\/web-push-subscriptions\/([^/]+)$/);
  if (method === "DELETE" && one) {
    return maybeDefer(owner, "revoke", () => {
      state.status[owner].subscriptions = state.status[owner].subscriptions.filter((item) => item.id !== one[1]);
      return noContent();
    });
  }
  if (method === "DELETE" && pathName === "/api/v1/notifications/web-push-subscriptions") {
    const revoked = state.status[owner].subscriptions.length;
    state.status[owner].subscriptions = [];
    state.status[owner].enabled = false;
    return json({ data: { revoked } });
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
}

// The production logout path aborts its bounded DELETE through an AbortSignal.
// The fake fetch must honour it, otherwise an "offline" case would hang until
// the harness resolves the request instead of rejecting like a real browser.
function abortableFetch(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((value) => { signal.removeEventListener("abort", onAbort); resolve(value); }, (error) => { signal.removeEventListener("abort", onAbort); reject(error); });
  });
};

let root = null;
let current = { ownerID: "", refreshKey: 0 };

function frameSnapshot() {
  return {
    text: document.body.innerText,
    switchChecked: document.querySelector('input[role="switch"]')?.checked ?? null,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

function Probe(props) {
  React.useLayoutEffect(() => { if (state.recording) state.frames.push(frameSnapshot()); });
  return React.createElement(SettingsPanel, props);
}

function renderCurrent() {
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(React.createElement(Probe, { key: current.ownerID, ownerID: current.ownerID, refreshKey: current.refreshKey }));
}

function unmount() { if (root) { root.unmount(); root = null; } }

function sessionFor(ownerID) {
  return { token: "token-" + ownerID, user: profile(ownerID), expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-" + ownerID, refreshExpiresAt: "2027-06-01T00:00:00Z" };
}

function resolveAllPending() {
  for (const entry of state.pending) if (!entry.resolved) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
}

async function reset() {
  unmount(); resolveAllPending(); clearSession(); clearEnvironment();
  state.requests = []; state.pending = []; state.gates = {}; state.status = { "owner-a": freshStatus("owner-a"), "owner-b": freshStatus("owner-b") };
  state.registerStatus = {}; state.saveStatus = {}; state.permission = "default"; state.permissionRequests = 0;
  state.subscriptionActive = false; state.unsubscribes = 0; state.pushedKeys = []; state.console.length = 0;
  state.frames = []; state.recording = false; state.serviceWorkerAvailable = true; state.pushManagerAvailable = true; state.iosTab = false;
  current = { ownerID: "", refreshKey: 0 };
  document.getElementById("root").innerHTML = "";
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}

function mount(ownerID) {
  unmount(); current = { ownerID, refreshKey: 0 }; writeSession(sessionFor(ownerID)); applyEnvironment(); renderCurrent(); return true;
}

async function switchOwnerFrames(ownerID) {
  state.frames = []; state.recording = true;
  // Hold the new owner's first status read so the loading transition frame is
  // observable; release it after capturing so B can paint its own preference.
  state.gates[ownerID + ":status"] = true;
  try {
    writeSession(sessionFor(ownerID));
    current = { ownerID, refreshKey: 0 };
    renderCurrent();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const frames = state.frames.slice();
    delete state.gates[ownerID + ":status"];
    for (const entry of state.pending) {
      if (!entry.resolved && entry.owner === ownerID && entry.kind === "status") {
        entry.resolved = true;
        entry.resolve(entry.makeResponse());
      }
    }
    return frames;
  } finally { state.recording = false; }
}

function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }
function pendingKeys() { return state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind); }
function resolveKind(owner, kind) {
  const entries = state.pending.filter((entry) => !entry.resolved && entry.owner === owner && entry.kind === kind);
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  return entries.length;
}
function setRegisterStatus(owner, status) { state.registerStatus[owner] = status; return true; }
function setSaveStatus(owner, status) { state.saveStatus[owner] = status; return true; }

function clickSwitch() {
  const input = document.querySelector('input[role="switch"]');
  if (!input) return false;
  input.click();
  return true;
}
function switchState() {
  const input = document.querySelector('input[role="switch"]');
  return input ? { checked: input.checked, disabled: input.disabled } : null;
}
function setTime(value) {
  const input = document.querySelector('input[type="time"]');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}
function clickButton(label) {
  const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === label);
  if (!button) return false;
  button.click();
  return true;
}
function clickButtonContains(label) {
  const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").includes(label));
  if (!button) return false;
  button.click();
  return true;
}

function requestLines() { return state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth + (entry.body ? " " + entry.body : "")); }
function consoleEntries() { return state.console.slice(); }
function pushedKeys() { return state.pushedKeys.slice(); }
function unsubscribeCount() { return state.unsubscribes; }
function permissionRequests() { return state.permissionRequests; }
function subscriptionActive() { return state.subscriptionActive; }
function snapshot() { return frameSnapshot(); }
function text() { return document.body.innerText; }
function sessionOwner() {
  try { return JSON.parse(localStorage.getItem("mypocket.auth.session.v1") || "null")?.user?.id ?? null; }
  catch { return null; }
}
function logout() { clearSession(); return true; }
let pendingLogout = null;
function startLogout(boundMs) {
  // Mirrors the real page: the click starts a bounded logout and renders a
  // pending state; tests observe the in-flight window before it settles.
  pendingLogout = logoutSession(boundMs == null ? 3000 : boundMs).catch(() => false);
  return true;
}
async function logoutSettled() { return pendingLogout ? await pendingLogout : false; }
function seedOwnerScopedMarker(ownerID) { writeOwnerScopedJSON("daily-reminder-fixture", { ownerID }, ownerID); return true; }
function ownerScopedKeys() { return listOwnerScopedKeys(); }
function switchSession(ownerID) { writeSession(sessionFor(ownerID)); return true; }
function replaceSameOwnerSession() {
  const session = JSON.parse(localStorage.getItem("mypocket.auth.session.v1") || "null");
  if (!session) return false;
  localStorage.setItem("mypocket.auth.session.v1", JSON.stringify({ ...session, token: "token-owner-a-new-login", refreshToken: "refresh-owner-a-new-login", sessionInstanceID: crypto.randomUUID() }));
  return true;
}
function rotateAccessToken() {
  const session = JSON.parse(localStorage.getItem("mypocket.auth.session.v1") || "null");
  if (!session) return false;
  localStorage.setItem("mypocket.auth.session.v1", JSON.stringify({ ...session, token: session.token + "-refreshed" }));
  return true;
}
function markStatus(owner, patch) { Object.assign(state.status[owner], patch); return true; }
function setPermission(permission) { state.permission = permission; return true; }
function setIOS(value) { state.iosTab = value; return true; }
function disablePushManager() { state.pushManagerAvailable = false; return true; }
function setServiceWorkerAvailable(value) { state.serviceWorkerAvailable = value; return true; }
function statusText(owner) { return JSON.stringify(state.status[owner]); }
function refresh() { current.refreshKey += 1; renderCurrent(); return true; }

window.__h = {
  reset, mount, switchOwnerFrames, gate, resolveKind, pendingKeys, setRegisterStatus, setSaveStatus,
  clickSwitch, switchState, setTime, clickButton, clickButtonContains, requestLines, consoleEntries,
  pushedKeys, unsubscribeCount, permissionRequests, subscriptionActive, snapshot, text, sessionOwner, logout, markStatus,
  setPermission, setIOS, disablePushManager, setServiceWorkerAvailable, statusText, refresh,
  startLogout, logoutSettled, seedOwnerScopedMarker, ownerScopedKeys, switchSession, replaceSameOwnerSession, rotateAccessToken,
};
`;

let server;
let chrome;
let socket;
let evaluate;
let events = [];

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requestLines()");
const pushedKeys = () => evaluate("window.__h.pushedKeys()");
const snapshot = () => evaluate("window.__h.snapshot()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await evaluate("window.__h.pendingKeys()")).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);

const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};

async function mountOwner(owner = "owner-a") {
  await evaluate("window.__h.reset()");
  await evaluate(`window.__h.mount('${owner}')`);
  await waitForText("Bật nhắc ghi chi tiêu hằng ngày", `${owner} enabled reminder card`);
  // The heading paints before the status read settles, so wait for the actual
  // capability-gated switch instead of racing the loading frame.
  await waitFor(async () => (await evaluate("window.__h.switchState()")) !== null, `${owner} reminder switch to render`);
}

async function withBrowser(run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-daily-reminder-"));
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
    const origin = `http://127.0.0.1:${port}`;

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
    events = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method) events.push(message);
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
    const call = (method, params = {}) => send(method, params, sessionId);
    const browserCall = (method, params = {}) => send(method, params);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.navigate", { url: `${origin}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the daily reminder harness to load");
    await run({ origin, call, browserCall, port });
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

test("375px/1440px: enable registers before enabling, saves account-local time, disables and revokes", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ call }) => {
    await mountOwner("owner-a");
    let view = await snapshot();
    assert.equal(view.overflow, false, "375 px has no horizontal overflow");
    assert.deepEqual(await evaluate("window.__h.switchState()"), { checked: false, disabled: false }, "reminder starts off");
    assert.equal(await evaluate('document.querySelector(\'input[type="time"]\').value'), "21:00", "defaults to 21:00");

    assert.equal(await evaluate("window.__h.clickSwitch()"), true, "the switch is the explicit user click");
    await waitFor(async () => (await evaluate("window.__h.permissionRequests()")) === 1, "one permission request");
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "the reminder turns on after successful registration");
    const keys = await pushedKeys();
    assert.ok(keys.some((line) => line.startsWith("REGISTER:https://fcm.googleapis.com/wp/fixture-endpoint:p256dh-fixture:auth-fixture")), "subscribes with the returned VAPID key and sends the PushSubscription");
    const registerIndex = keys.findIndex((line) => line.startsWith("REGISTER:"));
    const enableIndex = keys.findIndex((line) => line.startsWith('PUT:{"enabled":true'));
    assert.ok(registerIndex >= 0 && enableIndex > registerIndex, "the server subscription is registered before the preference is enabled");
    assert.ok((await evaluate("window.__h.subscriptionActive()")), "the browser holds the subscription");

    // Save the account-local hour/minute. 07:30 = 450 minutes since midnight.
    assert.equal(await evaluate('window.__h.setTime("07:30")'), true);
    assert.equal(await evaluate('window.__h.clickButton("Lưu giờ")'), true);
    await waitForText("Đã lưu giờ nhắc.", "time saved confirmation");
    const saveLine = (await requests()).filter((line) => line.startsWith("PUT /api/v1/notifications/daily-reminder ")).at(-1);
    assert.ok(saveLine.includes('"minute_of_day":450') && saveLine.includes('"enabled":true'), `saves minute 450 while enabled: ${saveLine}`);

    // Explicit revoke-all confirmation revokes every browser and locally unsubscribes.
    assert.equal(await evaluate('window.__h.clickButtonContains("Thu hồi tất cả trình duyệt")'), true);
    await waitForText("Thu hồi tất cả đăng ký nhận nhắc?", "revoke-all confirmation");
    assert.equal(await evaluate('window.__h.clickButton("Thu hồi")'), true);
    await waitForText("Đã thu hồi tất cả trình duyệt nhận nhắc", "revoke-all confirmation");
    assert.ok((await requests()).some((line) => line.startsWith("DELETE /api/v1/notifications/web-push-subscriptions ")), "revoke-all calls the collection DELETE");
    assert.ok((await evaluate("window.__h.unsubscribeCount()")) >= 1, "revoke-all unsubscribes this browser locally");
    assert.equal(await evaluate("window.__h.subscriptionActive()"), false, "the local PushSubscription is gone");

    // Disable path after re-enabling: preference off first, then revoke one + local unsubscribe.
    assert.equal(await evaluate("window.__h.clickSwitch()"), true, "re-enable for the disable path");
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "reminder re-enabled");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true, "disable switch");
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === false, "reminder turns off");
    const afterDisable = await requests();
    const offLine = afterDisable.filter((line) => line.startsWith("PUT /api/v1/notifications/daily-reminder ")).at(-1);
    assert.ok(offLine.includes('"enabled":false'), `disable writes the preference off: ${offLine}`);
    assert.ok(afterDisable.some((line) => line.startsWith("DELETE /api/v1/notifications/web-push-subscriptions/sub-owner-a-1 ")), "disable revokes this browser's server subscription");
    assert.ok((await evaluate("window.__h.unsubscribeCount()")) >= 2, "disable unsubscribes locally");
    await assertCleanConsole("enable/save/disable/revoke-all");

    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate("window.__h.mount('owner-a')");
    await waitForText("Thông báo có thể đến trễ vài phút", "desktop reminder card");
    view = await snapshot();
    assert.equal(view.overflow, false, "1440 px has no horizontal overflow");
    assert.ok(view.text.includes("Thông báo có thể đến trễ vài phút"), "truthful arrival copy is present");
    assert.ok(!/đúng giờ|chính xác từng phút|bảo đảm đến/i.test(view.text), "the UI does not promise exact arrival");
  });
});

test("denied, unsupported and iOS Safari tab hide the switch and give truthful next steps", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    // Permission denied: no request is made and the user is told how to fix it.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setPermission('denied')");
    // Hold the status read so the loading frame is deterministic: the denied
    // copy is only rendered once the card leaves its loading phase, so waiting
    // on the always-present heading raced that phase transition.
    await evaluate("window.__h.gate('owner-a', 'status')");
    await evaluate("window.__h.mount('owner-a')");
    await waitForText("Đang tải cài đặt nhắc…", "denied card loading state");
    assert.equal(await evaluate("window.__h.switchState()"), null, "no switch while the denied status is loading");
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'status')"), 1, "the held denied status read is released");
    await waitForText("đang chặn thông báo cho trang này", "denied reminder copy");
    assert.equal(await evaluate("window.__h.switchState()"), null, "no switch is exposed when permission is denied");
    let body = await text();
    assert.ok(body.includes("đang chặn thông báo cho trang này"), "denied copy names the browser permission setting");
    assert.ok(body.includes("Mở cài đặt trang"), "denied copy is actionable");
    assert.equal(await evaluate("window.__h.permissionRequests()"), 0, "no permission prompt without a supported click");

    // No Push API: no switch and an honest unsupported message.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.disablePushManager()");
    await evaluate("window.__h.mount('owner-a')");
    await waitForText("không hỗ trợ nhắc nền", "unsupported reminder card");
    assert.equal(await evaluate("window.__h.switchState()"), null, "no switch without PushManager");
    body = await text();
    assert.ok(body.includes("Chrome, Edge, Firefox hoặc Safari"), "unsupported copy suggests supported browsers");

    // iOS Safari tab: explain Add to Home Screen before any permission request.
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setIOS(true)");
    await evaluate("window.__h.mount('owner-a')");
    await waitForText("thêm MyPocket vào Màn hình chính", "iOS Home Screen guidance");
    assert.equal(await evaluate("window.__h.switchState()"), null, "an iOS tab exposes no switch");
    body = await text();
    assert.ok(body.includes("Thêm vào Màn hình chính"), "iOS copy names the Share sheet action");
    assert.equal(await evaluate("window.__h.permissionRequests()"), 0, "iOS guidance does not trigger permission");
    await assertCleanConsole("denied/unsupported/iOS states");
  });
});

test("registration failure leaves the switch off, sends no enable PUT and removes the orphan", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await evaluate("window.__h.reset()");
    await evaluate("window.__h.setRegisterStatus('owner-a', 500)");
    await evaluate("window.__h.mount('owner-a')");
    await waitForText("Bật nhắc ghi chi tiêu hằng ngày", "reminder card before the failed registration");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitForText("Không đăng ký được trình duyệt nhận nhắc", "registration failure copy");
    assert.equal((await evaluate("window.__h.switchState()"))?.checked, false, "the switch stays off");
    assert.ok(!(await requests()).some((line) => line.startsWith('PUT /api/v1/notifications/daily-reminder ') && line.includes('"enabled":true')), "no enable PUT after a failed registration");
    assert.equal(await evaluate("window.__h.subscriptionActive()"), false, "the orphan browser subscription is removed");
    assert.ok((await evaluate("window.__h.unsubscribeCount()")) >= 1, "local unsubscribe happened");
    await assertCleanConsole("registration failure");
  });
});

test("logout awaits bounded server revocation before clearing the session and unsubscribes locally", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwner("owner-a");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "reminder enabled before logout");

    // A durable owner-scoped marker makes immediate isolation observable.
    assert.equal(await evaluate("window.__h.seedOwnerScopedMarker('owner-a')"), true);
    assert.equal((await evaluate("window.__h.ownerScopedKeys()")).length, 1, "the owner marker was seeded");

    await evaluate("window.__h.gate('owner-a', 'revoke')");
    assert.equal(await evaluate("window.__h.startLogout()"), true, "logout starts with its default bound");
    await waitForPending("owner-a", "revoke");

    // While the DELETE is in flight: the departing token is used, owner data is
    // already isolated, and only the session remains for bounded revocation.
    assert.ok((await requests()).some((line) => line === "DELETE /api/v1/notifications/web-push-subscriptions/sub-owner-a-1 Bearer token-owner-a"), "logout revokes the remembered subscription with the departing token");
    assert.deepEqual(await evaluate("window.__h.ownerScopedKeys()"), [], "owner-scoped data is purged before the network wait finishes");
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a", "the stored session is kept while the bounded revocation is in flight");
    await waitFor(async () => (await evaluate("window.__h.unsubscribeCount()")) >= 1, "local unsubscribe starts during held DELETE");
    assert.equal(await evaluate("window.__h.subscriptionActive()"), false, "the browser subscription is removed before remote revocation settles");

    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'revoke')"), 1, "the held revocation is released");
    assert.equal(await evaluate("window.__h.logoutSettled()"), true, "logout completes after the revocation");
    await waitFor(async () => (await evaluate("window.__h.unsubscribeCount()")) >= 1, "logout unsubscribes locally");
    assert.equal(await evaluate("window.__h.sessionOwner()"), null, "the session is cleared only after revocation");
    assert.equal(await evaluate("window.__h.subscriptionActive()"), false, "the browser no longer holds a push subscription");
    assert.deepEqual(await evaluate("window.__h.ownerScopedKeys()"), [], "no owner-scoped data survives logout");
    await assertCleanConsole("logout boundary");
  });
});

test("offline logout still completes at the bound, keeps family isolation and unsubscribes locally", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwner("owner-a");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "reminder enabled before offline logout");

    assert.equal(await evaluate("window.__h.seedOwnerScopedMarker('owner-a')"), true);
    // An unreachable/slow server: the DELETE never answers, so only the bound
    // can complete logout.
    await evaluate("window.__h.gate('owner-a', 'revoke')");
    const started = Date.now();
    assert.equal(await evaluate("window.__h.startLogout(250)"), true);
    await waitForPending("owner-a", "revoke");
    assert.equal(await evaluate("window.__h.logoutSettled()"), true, "logout resolves at the bound, not when the server answers");
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2_000, `offline logout stays bounded (${elapsed} ms)`);

    assert.equal(await evaluate("window.__h.sessionOwner()"), null, "an offline logout still clears auth");
    await waitFor(async () => (await evaluate("window.__h.unsubscribeCount()")) >= 1, "the aborted revocation still unsubscribes locally");
    assert.equal(await evaluate("window.__h.subscriptionActive()"), false, "the browser no longer holds a push subscription");
    assert.deepEqual(await evaluate("window.__h.ownerScopedKeys()"), [], "owner-scoped data stays isolated");
    await assertCleanConsole("offline logout");
  });
});

test("a session written while logout is still revoking is never signed out", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwner("owner-a");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "reminder enabled before the race");

    await evaluate("window.__h.gate('owner-a', 'revoke')");
    assert.equal(await evaluate("window.__h.startLogout()"), true);
    await waitForPending("owner-a", "revoke");

    // B logs in before A's revocation answers. The late logout completion must
    // not remove B's session or purge B's owner-scoped data.
    assert.equal(await evaluate("window.__h.switchSession('owner-b')"), true, "the stored session switches to B mid-logout");
    assert.equal(await evaluate("window.__h.seedOwnerScopedMarker('owner-b')"), true);
    assert.ok((await evaluate("window.__h.resolveKind('owner-a', 'revoke')")) >= 1, "A's revocation answers after the switch");
    assert.equal(await evaluate("window.__h.logoutSettled()"), false, "A's late logout does not complete over B");
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "logout never clears the session that replaced the departing one");
    assert.equal((await evaluate("window.__h.ownerScopedKeys()")).length, 1, "B's owner-scoped data survives A's late logout completion");
    await assertCleanConsole("logout racing an owner switch");
  });
});

test("access-token refresh during revocation remains in the departing logout lineage", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwner("owner-a");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "reminder enabled before token refresh");
    await evaluate("window.__h.gate('owner-a', 'revoke')");
    assert.equal(await evaluate("window.__h.startLogout()"), true);
    await waitForPending("owner-a", "revoke");
    assert.equal(await evaluate("window.__h.rotateAccessToken()"), true, "the bound access token is refreshed");
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'revoke')"), 1);
    assert.equal(await evaluate("window.__h.logoutSettled()"), true, "refresh keeps the same logout lineage");
    assert.equal(await evaluate("window.__h.sessionOwner()"), null, "the refreshed departing session is cleared");
  });
});

test("a same-owner replacement login in another tab survives the old logout", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwner("owner-a");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "reminder enabled before same-owner replacement");
    await evaluate("window.__h.gate('owner-a', 'revoke')");
    assert.equal(await evaluate("window.__h.startLogout()"), true);
    await waitForPending("owner-a", "revoke");
    assert.equal(await evaluate("window.__h.replaceSameOwnerSession()"), true);
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'revoke')"), 1);
    assert.equal(await evaluate("window.__h.logoutSettled()"), false, "old logout detects a new login instance");
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-a", "new same-owner login remains signed in");
  });
});

test("A->B owner switch hides A on the first frame, revokes A's browser and ignores a late A read", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwner("owner-a");
    assert.equal(await evaluate("window.__h.clickSwitch()"), true);
    await waitFor(async () => (await evaluate("window.__h.switchState()"))?.checked === true, "A reminder enabled");

    // A same-owner refresh is genuinely in flight on A's token when B arrives.
    await evaluate("window.__h.gate('owner-a', 'status')");
    await evaluate("window.__h.refresh()");
    await waitForPending("owner-a", "status");

    const frames = await evaluate("window.__h.switchOwnerFrames('owner-b')");
    assert.ok(frames.length > 0, "the owner switch rendered a transition frame");
    assert.ok(frames[0].text.includes("Đang tải cài đặt nhắc…"), `transition shows B loading: ${JSON.stringify(frames[0].text)}`);
    for (const leak of ["trình duyệt đã đăng ký", "Đang bật cho tài khoản này", "Đã lưu giờ nhắc"]) {
      assert.ok(!frames[0].text.includes(leak), `first B frame must not paint A's "${leak}"`);
    }
    assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session switched to B");

    await waitForText("Đang tắt.", "B's own disabled preference");
    assert.equal(await evaluate('document.querySelector(\'input[type="time"]\').value'), "08:00", "B's own account-local time is shown");

    // A's server subscription is revoked with A's captured token, then B is not repainted by A's late read.
    await waitFor(async () => (await requests()).some((line) => line === "DELETE /api/v1/notifications/web-push-subscriptions/sub-owner-a-1 Bearer token-owner-a"), "owner switch revokes A's remembered subscription with A's token");
    assert.ok((await evaluate("window.__h.unsubscribeCount()")) >= 1, "owner switch unsubscribes the device locally");

    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'status')"), 1, "the held A status read was released once");
    await sleep(300);
    const body = await text();
    assert.ok(body.includes("Đang tắt."), "B remains painted after A's late response");
    assert.ok(!body.includes("trình duyệt đã đăng ký"), "A's late status cannot repaint B");
    const bReads = (await requests()).filter((line) => line.startsWith("GET /api/v1/notifications/daily-reminder ") && line.endsWith("Bearer token-owner-b"));
    assert.ok(bReads.length >= 1, "B read the reminder status under B's Bearer");
    await assertCleanConsole("owner switch with late A read");
  });
});

test("real /sw.js push shows only generic copy for a malicious payload", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ origin, call, browserCall }) => {
    await call("ServiceWorker.enable");
    await browserCall("ServiceWorker.enable").catch(() => undefined);
    await call("Page.navigate", { url: `${origin}/sw-probe` });
    await waitFor(async () => (await evaluate("document.readyState")) === "complete", "the SW probe page");
    await evaluate("navigator.serviceWorker.register('/sw.js').then(() => true)");
    await waitFor(async () => (await evaluate("navigator.serviceWorker.ready.then((r) => Boolean(r.active))")), "an activated service worker");

    await waitFor(() => events.some((event) => event.method === "ServiceWorker.workerRegistrationUpdated"), "a service-worker registration event");
    const registration = [...events].reverse()
      .filter((event) => event.method === "ServiceWorker.workerRegistrationUpdated")
      .map((event) => event.params.registrations.find((item) => !item.isDeleted && item.scopeURL === `${origin}/`))
      .find(Boolean);
    assert.ok(registration?.registrationId, "the real worker registration id is available");

    await browserCall("Browser.grantPermissions", { origin, permissions: ["notifications"] });
    await call("Browser.grantPermissions", { origin, permissions: ["notifications"] }).catch(() => undefined);
    // Permission grant and worker registration propagate asynchronously; deliver
    // only after the page reports granted, otherwise showNotification is silently
    // rejected and getNotifications() never sees anything.
    await waitFor(async () => (await evaluate("Notification.permission")) === "granted", "notification permission to become granted", 10_000);
    const payload = JSON.stringify({
      title: "Số dư 12.345.678 VND",
      body: "Ví Techcombank · owner-a@example.test",
      owner_id: "owner-a",
      amount: 12345678,
    });
    const deliver = () => call("ServiceWorker.deliverPushMessage", { origin, registrationId: registration.registrationId, data: payload })
      .catch(() => browserCall("ServiceWorker.deliverPushMessage", { origin, registrationId: registration.registrationId, data: payload }));
    const notificationCount = () => evaluate("navigator.serviceWorker.ready.then((r) => r.getNotifications()).then((list) => list.length)");

    // The same tag replaces, so bounded redelivery cannot create duplicates and
    // absorbs an occasional CDP delivery/registration race.
    let displayed = false;
    for (let attempt = 0; attempt < 8 && !displayed; attempt += 1) {
      await deliver().catch(() => undefined);
      displayed = await waitFor(async () => (await notificationCount()) > 0, "a displayed notification", 2_500)
        .then(() => true)
        .catch(() => false);
    }
    assert.equal(displayed, true, "the service worker displayed a notification after bounded redelivery");

    const notifications = await evaluate(`navigator.serviceWorker.ready.then((r) => r.getNotifications()).then((list) => list.map((notification) => {
      const value = { title: notification.title, body: notification.body, tag: notification.tag, url: notification.data && notification.data.url };
      notification.close();
      return value;
    }))`);
    assert.equal(notifications.length, 1, "exactly one generic reminder is shown");
    assert.equal(notifications[0].title, "MyPocket");
    assert.equal(notifications[0].body, "Đến giờ ghi lại chi tiêu hôm nay.");
    assert.equal(notifications[0].tag, "mypocket-daily-reminder");
    assert.equal(notifications[0].url, "/");
    const serialized = JSON.stringify(notifications);
    for (const secret of ["12.345.678", "Techcombank", "owner-a"]) {
      assert.ok(!serialized.includes(secret), `the displayed notification must not contain ${secret}`);
    }
    const exceptions = events.filter((event) => event.method === "Runtime.exceptionThrown");
    assert.deepEqual(exceptions, [], "the push/notification path raised no uncaught exception");
  });
});
