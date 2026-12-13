// NotificationsPanel owner-switch acceptance (real Chromium + Vite/CDP).
//
// Vite serves the production NotificationsPanel inside a headless Chromium
// profile at 375 px; only window.fetch is mocked at the browser boundary. Every
// request is answered by the Bearer token in that request, exactly like the
// other owner-switch suites. Proven:
//   1. A has an unread notice. The stored session and owner prop switch to B
//      while B's list GET is held. The first transition commit frame, captured
//      in a layout effect before passive effects, shows loading and no A
//      title/body/mark-read action. A held A list GET released after the switch
//      cannot repaint B.
//   2. A mark-read POST is held after its optimistic dispatch. After switching
//      to B and painting B, releasing A success/failure must not render A, undo
//      B, create a B error, or issue any request (including with A's token).
//      The transition frame also proves A's action cannot be clicked once the
//      owner prop has moved to B.
//   3. Same-owner optimistic mark-read still rolls back on failure and keeps a
//      successful read, with no regression.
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

const waitFor = async (probe, label, timeout = 15_000) => {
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>notifications owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:notifications-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "notifications-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:notifications-owner-switch") return "\0virtual:notifications-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:notifications-owner-switch") return HARNESS_SOURCE;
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
      next();
    });
  },
};

const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { NotificationsPanel } from "/src/atomic/organisms/NotificationsPanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";

const SESSION_KEY = "mypocket.auth.session.v1";
const TOKEN_PREFIX = "Bearer token-";

const profile = (id) => ({
  id: id,
  name: id === "owner-a" ? "Chủ A" : "Chủ B",
  email: id + "@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const NOTICES = {
  "owner-a": [{
    id: "notice-a-1",
    owner_id: "owner-a",
    kind: "goal",
    title: "Thông báo A",
    body: "Nội dung của A",
    read_at: null,
    created_at: "2026-12-05T18:30:00Z",
  }],
  "owner-b": [{
    id: "notice-b-1",
    owner_id: "owner-b",
    kind: "budget",
    title: "Thông báo B",
    body: "Nội dung của B",
    read_at: null,
    created_at: "2026-12-06T02:00:00Z",
  }],
};

const json = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });

const state = {
  requests: [],
  pending: [],
  gates: {},
  console: [],
  recording: false,
  frames: [],
  readStatus: 0,
  listStatus: {},
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

function resetFixture() {
  state.pending = [];
  state.gates = {};
  state.requests = [];
  state.console.length = 0;
  state.frames = [];
  state.recording = false;
  state.readStatus = 0;
  state.listStatus = {};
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

window.fetch = async function (input, init) {
  init = init || {};
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const owner = ownerOf(headers);
  state.requests.push({ path: pathName, method, auth: headers.get("Authorization") || "" });
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (method === "POST" && pathName === "/api/v1/auth/refresh") return json({ error: "fixture session revoked" }, 401);

  if (method === "GET" && pathName === "/api/v1/notifications") {
    return maybeDefer(owner, "list", () => {
      const status = state.listStatus[owner] || 0;
      if (status) return json({ error: "fixture list failure" }, status);
      return json({ data: NOTICES[owner] || [] });
    });
  }
  const read = pathName.match(/^\/api\/v1\/notifications\/([^/]+)\/read$/);
  if (method === "POST" && read) {
    return maybeDefer(owner, "read", () => (state.readStatus ? json({ error: "fixture mark-read failure" }, state.readStatus) : noContent()));
  }
  return json({ error: "unsupported " + method + " " + pathName }, 404);
};

let root = null;
let current = { ownerID: "", refreshKey: 0 };

function frameSnapshot() {
  const buttons = Array.from(document.querySelectorAll("button")).map((button) => ({
    label: button.getAttribute("aria-label") || "",
    text: (button.textContent || "").trim(),
    disabled: button.disabled === true,
  }));
  return { text: document.body.innerText, buttons };
}

function Probe(props) {
  // Layout effects run after this commit's DOM mutations but before the panel's
  // passive owner-clearing effect. Recording here captures exactly what the
  // prop-only owner transition render paints.
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push(frameSnapshot());
  });
  return React.createElement(NotificationsPanel, props);
}

function renderCurrent() {
  const element = React.createElement(Probe, { ownerID: current.ownerID, refreshKey: current.refreshKey });
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(element);
}

function unmount() {
  if (root) { root.unmount(); root = null; }
}

function sessionFor(ownerID) {
  return {
    token: "token-" + ownerID,
    user: profile(ownerID),
    expiresAt: "2027-06-01T00:00:00Z",
    refreshToken: "refresh-" + ownerID,
    refreshExpiresAt: "2027-06-01T00:00:00Z",
  };
}

function resolveAllPending() {
  for (const entry of state.pending) {
    if (!entry.resolved) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  }
}

async function reset() {
  unmount();
  resolveAllPending();
  clearSession();
  resetFixture();
  current = { ownerID: "", refreshKey: 0 };
  document.getElementById("root").innerHTML = "";
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}

function mount(ownerID) {
  unmount();
  current = { ownerID: ownerID, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return true;
}

function switchOwner(ownerID) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  renderCurrent();
  return true;
}

async function switchOwnerFrames(ownerID) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    current.ownerID = ownerID;
    renderCurrent();
    for (let attempt = 0; attempt < 200 && state.frames.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    return state.frames.slice();
  } finally {
    state.recording = false;
  }
}

function gate(owner, kind) { state.gates[owner + ":" + kind] = true; return true; }

function pendingKeys() {
  return state.pending.filter((entry) => !entry.resolved).map((entry) => entry.owner + "/" + entry.kind);
}

function resolveKind(owner, kind) {
  const entries = state.pending.filter((entry) => !entry.resolved && entry.owner === owner && entry.kind === kind);
  for (const entry of entries) { entry.resolved = true; entry.resolve(entry.makeResponse()); }
  return entries.length;
}

function setReadStatus(status) { state.readStatus = status; return true; }
function setListStatus(owner, status) { state.listStatus[owner] = status; return true; }

function markReadButton() {
  return document.querySelector('button[aria-label="Đánh dấu đã đọc"]');
}

function clickMarkRead() {
  const button = markReadButton();
  if (!button) return false;
  button.click();
  return true;
}

function clickRefresh() {
  const button = Array.from(document.querySelectorAll("button")).find((item) => (item.textContent || "").trim() === "Làm mới");
  if (!button) throw new Error("missing refresh button");
  button.click();
  return true;
}

function markReadButtonCount() {
  return document.querySelectorAll('button[aria-label="Đánh dấu đã đọc"]').length;
}

function requestLines() { return state.requests.map((entry) => entry.method + " " + entry.path + " " + entry.auth); }
function consoleEntries() { return state.console.slice(); }
function sessionOwner() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
  catch { return null; }
}

window.__h = {
  reset, mount, switchOwner, switchOwnerFrames, gate, resolveKind, pendingKeys,
  setReadStatus, clickMarkRead, markReadButtonCount, requestLines, consoleEntries,
  sessionOwner, snapshot: frameSnapshot, clickRefresh, setListStatus,
  text: () => document.body.innerText,
};
`;

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const requests = () => evaluate("window.__h.requestLines()");
const pendingKeys = () => evaluate("window.__h.pendingKeys()");
const sessionOwner = () => evaluate("window.__h.sessionOwner()");
const snapshot = () => evaluate("window.__h.snapshot()");
const waitForText = (needle, label, timeout = 15_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPending = (owner, kind) => waitFor(async () => (await pendingKeys()).includes(`${owner}/${kind}`), `pending ${kind} for ${owner}`);

const A_LEAKS = ["Thông báo A", "Nội dung của A"];
const MARK_READ_ERROR_TEXT = "Không thể cập nhật thông báo.";
const MARK_READ_LABEL = "Đánh dấu đã đọc";

const assertNoAContent = (label, frame) => {
  for (const leaked of A_LEAKS) {
    assert.ok(!frame.text.includes(leaked), `${label}: must not paint owner-A "${leaked}"`);
  }
};

const assertNoALeak = (label, frame) => {
  assertNoAContent(label, frame);
  assert.ok(
    !frame.buttons.some((button) => button.label === MARK_READ_LABEL),
    `${label}: must not expose owner-A's mark-read affordance`,
  );
};

const assertNoBError = async (label) => {
  assert.ok(!(await text()).includes(MARK_READ_ERROR_TEXT), `${label}: must not paint a B mark-read error`);
};

const assertCleanConsole = async (label) => {
  const entries = await evaluate("window.__h.consoleEntries()");
  assert.deepEqual(entries, [], `${label} must not log or raise browser errors`);
};

const assertAllRequestsUseB = async (label, sinceIndex) => {
  const after = (await requests()).slice(sinceIndex);
  for (const line of after) {
    assert.ok(line.endsWith("Bearer token-owner-b"), `${label}: post-switch request must use B's Bearer: ${line}`);
  }
};

async function mountOwnerA() {
  await evaluate("window.__h.reset()");
  await evaluate("window.__h.mount('owner-a')");
  await waitForText("Thông báo A", "owner A's unread notice");
  assert.equal(await evaluate("window.__h.markReadButtonCount()"), 1, "owner A's unread row offers exactly one mark-read action");
  assert.equal(await sessionOwner(), "owner-a", "the stored session is A");
}

async function paintOwnerB() {
  await evaluate("window.__h.gate('owner-b', 'list')");
  const frames = await evaluate("window.__h.switchOwnerFrames('owner-b')");
  assert.ok(frames.length > 0, "the owner switch really rendered a transition frame");
  assert.equal(await sessionOwner(), "owner-b", "the stored session switched to B");
  const transition = frames[0];
  assert.ok(transition.text.includes("Đang tải thông báo..."), `transition render shows B's loading state: ${JSON.stringify(transition.text)}`);
  assertNoALeak("first transition frame", transition);
  const beforeClick = (await requests()).length;
  assert.ok(!(await evaluate("window.__h.clickMarkRead()")), "A's mark-read action is not clickable after the owner prop moved to B");
  assert.equal((await requests()).length, beforeClick, "the impossible click issued no request");
  await evaluate("window.__h.resolveKind('owner-b', 'list')");
  await waitForText("Thông báo B", "owner B's notice");
  return frames;
}

async function withBrowser(run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-notifications-owner-switch-"));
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
    const call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the notifications harness to load");
    await run();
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

test("375px: first transition frame hides A and a held A list GET cannot repaint B", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwnerA();

    // A refresh is genuinely in flight on A's token when the session switches.
    await evaluate("window.__h.gate('owner-a', 'list')");
    await evaluate("window.__h.clickRefresh()");
    await waitForPending("owner-a", "list");
    const held = (await requests()).filter((line) => line.startsWith("GET /api/v1/notifications ") && line.endsWith("Bearer token-owner-a")).at(-1);
    assert.ok(held, "the held list GET really started on A's Bearer");
    const beforeSwitch = (await requests()).length;

    await paintOwnerB();

    // B is painted from B's own response; the abandoned A read resolves last.
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'list')"), 1, "the held A list GET was released once");
    await sleep(300);

    const body = await text();
    assert.ok(body.includes("Thông báo B") && body.includes("Nội dung của B"), "B's notice remains painted after A's late response");
    assert.ok(!body.includes("Thông báo A") && !body.includes("Nội dung của A"), "A's late list response cannot repaint B");
    await assertNoBError("late A list");

    const after = (await requests()).slice(beforeSwitch);
    for (const line of after) assert.ok(line.endsWith("Bearer token-owner-b"), `post-switch request must use B's Bearer: ${line}`);
    const bLists = after.filter((line) => line.startsWith("GET /api/v1/notifications "));
    assert.equal(bLists.length, 1, "the late A response cannot trigger a second B list load");
    await assertCleanConsole("late A list after owner switch");
  });
});

test("375px: B 401 shows an error and never falls back to A", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwnerA();
    await evaluate("window.__h.setListStatus('owner-b', 401)");
    await evaluate("window.__h.gate('owner-b', 'list')");
    const beforeSwitch = (await requests()).length;
    const frames = await evaluate("window.__h.switchOwnerFrames('owner-b')");
    assert.ok(frames.length > 0, "the owner switch really rendered a transition frame");
    assert.ok(frames[0].text.includes("Đang tải thông báo..."), "B starts in the loading state");
    assertNoALeak("B 401 transition frame", frames[0]);

    assert.equal(await evaluate("window.__h.resolveKind('owner-b', 'list')"), 1, "B's 401 list response was released");
    await waitForText("Không tải được thông báo", "B's load error state");
    await waitForText("Không thể tải thông báo.", "B's load error message");

    const body = await text();
    assertNoAContent("B 401 error", await snapshot());
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 0, "the error state offers no mark-read action");
    assert.ok(body.includes("Thử lại"), "the error state still offers retry");

    const after = (await requests()).slice(beforeSwitch);
    assert.ok(!after.some((line) => line.endsWith("Bearer token-owner-a")), "B's 401 path must never use A's token");
    assert.ok(after.some((line) => line.startsWith("GET /api/v1/notifications ") && line.endsWith("Bearer token-owner-b")), "the failed B read used B's Bearer");
    await assertCleanConsole("B 401 after owner switch");
  });
});

test("375px: held A mark-read success cannot repaint, undo B or issue a request", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwnerA();

    await evaluate("window.__h.gate('owner-a', 'read')");
    assert.ok(await evaluate("window.__h.clickMarkRead()"), "A's unread action is clickable while A is the owner");
    await waitForPending("owner-a", "read");
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 0, "the optimistic read removes A's action before the POST resolves");
    const held = (await requests()).at(-1);
    assert.ok(held.startsWith("POST /api/v1/notifications/notice-a-1/read ") && held.endsWith("Bearer token-owner-a"), `the held mark-read really used A's token: ${held}`);
    const beforeSwitch = (await requests()).length;

    await paintOwnerB();
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 1, "B's own unread action is the only one painted");

    const beforeRelease = (await requests()).length;
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'read')"), 1, "the held A mark-read success was released once");
    await sleep(300);

    assert.equal((await requests()).length, beforeRelease, "A's success completion must issue no request at all");
    await assertAllRequestsUseB("A mark-read success", beforeSwitch);
    await assertNoBError("A mark-read success");
    const body = await text();
    assert.ok(body.includes("Thông báo B") && body.includes("Nội dung của B"), "B's notice is still painted");
    assert.ok(body.includes("Mới"), "B's unread badge was not undone by A's completion");
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 1, "B's own action is still available");
    assertNoAContent("after A mark-read success", await snapshot());
    await assertCleanConsole("held A mark-read success");
  });
});

test("375px: held A mark-read failure cannot paint a B error or undo B", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwnerA();

    await evaluate("window.__h.gate('owner-a', 'read')");
    assert.ok(await evaluate("window.__h.clickMarkRead()"), "A's unread action is clickable while A is the owner");
    await waitForPending("owner-a", "read");
    const beforeSwitch = (await requests()).length;

    await paintOwnerB();
    const beforeRelease = (await requests()).length;
    await evaluate("window.__h.setReadStatus(500)");
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'read')"), 1, "the held A mark-read failure was released once");
    await sleep(300);

    assert.equal((await requests()).length, beforeRelease, "A's failed completion must issue no request at all");
    await assertAllRequestsUseB("A mark-read failure", beforeSwitch);
    await assertNoBError("A mark-read failure");
    const body = await text();
    assert.ok(body.includes("Thông báo B") && body.includes("Nội dung của B"), "B's notice is still painted");
    assert.ok(body.includes("Mới"), "B's unread state was not rolled back by A's failure");
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 1, "B's own action is still available after A's failure");
    assertNoAContent("after A mark-read failure", await snapshot());
    await assertCleanConsole("held A mark-read failure");
  });
});

test("375px: same-owner optimistic mark-read rolls back on failure and stays read on success", { timeout: 300_000 }, async () => {
  await withBrowser(async () => {
    await mountOwnerA();

    await evaluate("window.__h.gate('owner-a', 'read')");
    assert.ok(await evaluate("window.__h.clickMarkRead()"), "A's unread action is clickable");
    await waitForPending("owner-a", "read");
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 0, "the row is optimistically read");
    assert.ok((await text()).includes("Đã đọc · 1"), "the optimistic row moved to the read section");

    await evaluate("window.__h.setReadStatus(500)");
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'read')"), 1, "the same-owner failure resolved once");
    await waitForText(MARK_READ_ERROR_TEXT, "the same-owner rollback error");
    const rolledBack = await text();
    assert.ok(rolledBack.includes("Mới") && rolledBack.includes("Chưa đọc · 1"), "the failed row returned to unread");
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 1, "the failed row offers its action again");

    await evaluate("window.__h.setReadStatus(0)");
    assert.ok(await evaluate("window.__h.clickMarkRead()"), "the rolled-back row can be retried");
    await waitForPending("owner-a", "read");
    assert.equal(await evaluate("window.__h.resolveKind('owner-a', 'read')"), 1, "the same-owner success resolved once");
    await sleep(200);
    const settled = await text();
    assert.ok(!settled.includes(MARK_READ_ERROR_TEXT), "a successful read clears the rollback error");
    assert.equal(await evaluate("window.__h.markReadButtonCount()"), 0, "the successful read keeps the row read");
    assert.ok(settled.includes("Đã đọc · 1"), "the successful row stays in the read section");

    const lists = (await requests()).filter((line) => line.startsWith("GET /api/v1/notifications "));
    assert.equal(lists.length, 1, "optimistic mark-read never reloads the list");
    await assertCleanConsole("same-owner mark-read");
  });
});
