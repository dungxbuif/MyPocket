// RecurringPanel strict-interval and in-memory draft parity.
//
// This is a REAL browser test: Vite serves the actual production
// `RecurringPanel` React component (effects included) inside a disposable
// headless Chromium profile, and the only seam is `window.fetch`, mocked at
// the browser boundary. Every assertion drives real base controls (buttons,
// text inputs, selects) and inspects DOM state, request bodies and unhandled
// browser errors. Nothing inspects source text or re-implements the panel.
//
// Proven scenarios:
//   1. The interval field mirrors native MPFormat.parsePositiveInteger: it
//      trims surrounding whitespace and accepts ASCII digits including leading
//      zeros ("01" and " 01 " both save as 1) while rejecting empty/whitespace-
//      only input, internal whitespace, `1.000`, `1e3`, non-ASCII numerals,
//      zero and unsafe integers. Rejected text is never sanitized: the user's
//      exact draft stays in the input, an error is shown and no PATCH is sent.
//   2. For an existing schedule, Hủy then reopening the same row in the mounted
//      panel resumes the draft (name + interval). Opening another row starts
//      that row's own draft.
//   3. A successful save clears that row's draft; after a later server refresh
//      the editor reopens from server values, not the old draft.
//   4. Leaving the route (unmount) and switching authenticated owner clear the
//      in-memory drafts.
//   5. A pending save disables duplicate submission: two synchronous clicks
//      produce exactly one PATCH and the button exposes its loading state.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><title>recurring draft parity</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:recurring-draft-parity'></script></body></html>`;

const harnessPlugin = {
  name: "recurring-draft-parity-harness",
  resolveId(id) {
    if (id === "virtual:recurring-draft-parity") return "\0virtual:recurring-draft-parity";
    return null;
  },
  load(id) {
    if (id === "\0virtual:recurring-draft-parity") return HARNESS_SOURCE;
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

// The browser-side harness: installs the disposable API and stored session
// BEFORE importing the real panel, then renders it through React. Only
// synthetic fixture identities are used; no real credentials exist here.
const HARNESS_SOURCE = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RecurringPanel } from "/src/atomic/organisms/RecurringPanel.tsx";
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

const walletA = { id: "wallet-a", name: "Ví A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 100000, is_in_total: true, description: null };
const categoryA = { id: "category-a", owner_id: null, parent_id: null, kind: "expense", name: "Nhóm A", system_key: null, icon_key: null, is_system: false, is_active: true, wallet_ids: ["wallet-a"] };
const walletB = { id: "wallet-b", name: "Ví B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 250000, is_in_total: true, description: null };
const categoryB = { id: "category-b", owner_id: null, parent_id: null, kind: "expense", name: "Nhóm B", system_key: null, icon_key: null, is_system: false, is_active: true, wallet_ids: ["wallet-b"] };

const BASE_ROWS = {
  "owner-a": [
    { id: "sched-a1", owner_id: "owner-a", name: "Lịch A1 - Tiền nhà", wallet_id: "wallet-a", category_id: "category-a", type: "expense", amount: 5000000, note: null, frequency: "monthly", interval: 1, next_run_at: "2027-01-05T02:00:00Z", ends_at: null, active: true },
    { id: "sched-a2", owner_id: "owner-a", name: "Lịch A2 - Internet", wallet_id: "wallet-a", category_id: "category-a", type: "expense", amount: 300000, note: null, frequency: "monthly", interval: 1, next_run_at: "2027-01-08T02:00:00Z", ends_at: null, active: true },
  ],
  "owner-b": [
    { id: "sched-b1", owner_id: "owner-b", name: "Lịch B - Internet", wallet_id: "wallet-b", category_id: "category-b", type: "expense", amount: 300000, note: null, frequency: "monthly", interval: 1, next_run_at: "2027-01-08T02:00:00Z", ends_at: null, active: true },
  ],
};

const clone = (value) => JSON.parse(JSON.stringify(value));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = {
  rows: clone(BASE_ROWS),
  requests: [],
  pendingPatch: [],
  patchRequests: [],
  console: [],
  changed: 0,
  mounts: 0,
};

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

// The disposable API. Only fetch is mocked, at the browser boundary.
window.fetch = async function (input, init = {}) {
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  state.requests.push({ path: pathName, method: method, auth: auth });
  const fixture = state.rows[owner];
  if (!fixture) return json({ error: "unauthorized" }, 401);
  if (pathName === "/api/v1/wallets") return json({ data: owner === "owner-a" ? [walletA] : [walletB] });
  if (pathName === "/api/v1/categories") return json({ data: owner === "owner-a" ? [categoryA] : [categoryB] });
  if (pathName === "/api/v1/recurring" && method === "GET") return json({ data: clone(fixture) });
  if (pathName.startsWith("/api/v1/recurring/") && method === "PATCH") {
    const id = decodeURIComponent(pathName.slice("/api/v1/recurring/".length));
    const body = init.body ? JSON.parse(String(init.body)) : {};
    state.patchRequests.push({ owner: owner, id: id, body: body });
    return new Promise(function (resolve) {
      state.pendingPatch.push({ owner: owner, id: id, body: body, resolve: resolve, resolved: false });
    });
  }
  return json({ error: "unsupported" }, 404);
};
// Host keeps the real panel mounted; the mount counter proves route leave
// unmounts while prop-only owner switches reuse the same instance.
function Host(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  return React.createElement(RecurringPanel, {
    ownerID: props.ownerID,
    refreshKey: props.refreshKey,
    onChanged: function () { state.changed += 1; },
  });
}

let root = null;
let current = { ownerID: "", keyed: false, refreshKey: 0 };

function renderCurrent() {
  const element = React.createElement(Host, {
    key: current.keyed ? current.ownerID : undefined,
    ownerID: current.ownerID,
    refreshKey: current.refreshKey,
  });
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(element);
}

function unmount() {
  if (root) {
    root.unmount();
    root = null;
  }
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

function findRow(id) {
  for (const owner of Object.keys(state.rows)) {
    const row = state.rows[owner].find(function (entry) { return entry.id === id; });
    if (row) return row;
  }
  return null;
}

async function reset() {
  unmount();
  for (const item of state.pendingPatch.splice(0)) {
    if (!item.resolved) item.resolve(json({ data: findRow(item.id) }));
  }
  clearSession();
  state.rows = clone(BASE_ROWS);
  state.requests = [];
  state.patchRequests = [];
  state.changed = 0;
  state.mounts = 0;
  state.console.length = 0;
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

function mount(ownerID, keyed) {
  unmount();
  current = { ownerID: ownerID, keyed: !!keyed, refreshKey: 0 };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return state.mounts;
}

function switchOwner(ownerID, keyed) {
  writeSession(sessionFor(ownerID));
  current.ownerID = ownerID;
  current.keyed = !!keyed;
  renderCurrent();
  return state.mounts;
}

function refresh() {
  current.refreshKey += 1;
  renderCurrent();
  return current.refreshKey;
}

function logout() {
  clearSession();
  unmount();
  return document.body.innerText;
}

function dialog() {
  return document.querySelector('[role="dialog"]');
}

function editRow(name) {
  const sections = Array.prototype.slice.call(document.querySelectorAll("section"));
  const row = sections.find(function (section) {
    return !section.closest('[role="dialog"]') && (section.innerText || "").includes(name);
  });
  if (!row) throw new Error("row not found: " + name + " body=" + document.body.innerText.slice(0, 240));
  const button = Array.prototype.slice.call(row.querySelectorAll("button")).find(function (item) { return (item.textContent || "").trim() === "Sửa"; });
  if (!button) throw new Error("edit button not found in row: " + name);
  button.click();
  return true;
}

function inputByLabel(label) {
  const sheet = dialog();
  if (!sheet) throw new Error("editor dialog is not open");
  const input = sheet.querySelector('input[aria-label="' + label + '"]');
  if (!input) throw new Error("input not found: " + label);
  return input;
}

function setInput(label, value) {
  const input = inputByLabel(label);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input.value;
}

function inputValue(label) {
  return inputByLabel(label).value;
}

function clickText(label) {
  const buttons = Array.prototype.slice.call(document.querySelectorAll("button"));
  const match = buttons.find(function (item) { return (item.textContent || "").trim() === label; });
  if (!match) throw new Error("button not found: " + label + " body=" + document.body.innerText.slice(0, 240));
  match.click();
  return true;
}

function clickSaveTwice() {
  const button = Array.prototype.slice.call(document.querySelectorAll("button")).find(function (item) { return (item.textContent || "").trim() === "Lưu lịch"; });
  if (!button) throw new Error("save button not found");
  button.click();
  button.click();
  return true;
}

function buttonState(label) {
  const buttons = Array.prototype.slice.call(document.querySelectorAll("button"));
  const match = buttons.find(function (item) { return (item.textContent || "").trim() === label; });
  if (!match) return null;
  return { text: (match.textContent || "").trim(), disabled: match.disabled === true, busy: match.getAttribute("aria-busy") };
}

function patchCount(id) {
  return state.patchRequests.filter(function (entry) { return entry.id === id; }).length;
}

function patchBodies() {
  return state.patchRequests.map(function (entry) { return { id: entry.id, body: entry.body }; });
}

function pendingPatchIDs() {
  return state.pendingPatch.filter(function (entry) { return !entry.resolved; }).map(function (entry) { return entry.id; });
}

function resolvePatch(id, overrides) {
  const item = state.pendingPatch.find(function (entry) { return !entry.resolved && entry.id === id; });
  if (!item) throw new Error("no pending PATCH for " + id);
  item.resolved = true;
  const rows = state.rows[item.owner];
  const index = rows.findIndex(function (row) { return row.id === id; });
  const merged = Object.assign({}, rows[index], item.body, overrides || {});
  rows[index] = merged;
  item.resolve(json({ data: merged }));
  return merged;
}

function mutateRow(id, patch) {
  for (const owner of Object.keys(state.rows)) {
    const row = state.rows[owner].find(function (entry) { return entry.id === id; });
    if (row) Object.assign(row, patch);
  }
  return findRow(id);
}

function text() {
  return document.body.innerText;
}

function consoleEntries() {
  return state.console.slice();
}

function requestSummary() {
  return state.requests.map(function (entry) { return entry.method + " " + entry.path + " " + entry.auth; });
}

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  refresh: refresh,
  logout: logout,
  unmount: unmount,
  editRow: editRow,
  setInput: setInput,
  inputValue: inputValue,
  clickText: clickText,
  clickSaveTwice: clickSaveTwice,
  buttonState: buttonState,
  patchCount: patchCount,
  patchBodies: patchBodies,
  pendingPatchIDs: pendingPatchIDs,
  resolvePatch: resolvePatch,
  mutateRow: mutateRow,
  text: text,
  consoleEntries: consoleEntries,
  requestSummary: requestSummary,
  mounts: function () { return state.mounts; },
  changed: function () { return state.changed; },
};
`;

// ---------------------------------------------------------------------------
// Disposable harness: Vite + headless Chromium over CDP.
// ---------------------------------------------------------------------------

let server;
let chrome;
let socket;
let evaluate;

const text = () => evaluate("window.__h.text()");
const dialogOpen = () => evaluate('!!document.querySelector(\'[role="dialog"]\')');
const requestSummary = () => evaluate("window.__h.requestSummary()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");
const patchCount = (id) => evaluate(`window.__h.patchCount(${JSON.stringify(id)})`);
const intervalValue = () => evaluate(`window.__h.inputValue(${JSON.stringify("Khoảng lặp")})`);
const nameValue = () => evaluate(`window.__h.inputValue(${JSON.stringify("Tên lịch")})`);
const setInput = (label, value) => evaluate(`window.__h.setInput(${JSON.stringify(label)}, ${JSON.stringify(value)})`);
const editRow = (name) => evaluate(`window.__h.editRow(${JSON.stringify(name)})`);
const clickText = (label) => evaluate(`window.__h.clickText(${JSON.stringify(label)})`);

const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const waitForNoText = (needle, label, timeout = 15_000) =>
  waitFor(async () => !(await text()).includes(needle), label, timeout);

const waitForDialog = () => waitFor(dialogOpen, "the editor dialog to open");
const waitForDialogClosed = () => waitFor(async () => !(await dialogOpen()), "the editor dialog to close");

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

test("RecurringPanel strict interval and draft parity: real Chromium against the real component", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-recurring-draft-parity-"));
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

    // Root Linux containers (the Docker executor CI) run as uid 0, where
    // Chromium refuses to start without --no-sandbox, and the container's
    // small /dev/shm needs --disable-dev-shm-usage. Local macOS keeps the
    // standard launch arguments.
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
      chrome.stderr.on("data", chunk => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
    let nextID = 0;
    const outstanding = new Map();
    socket.addEventListener("message", event => {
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
    evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the recurring draft harness to load");

    await t.test("interval mirrors native trimming/leading-zero parse and preserves rejected text", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A's schedule rows");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();

      const invalidValues = ["", "   ", "1 2", "1.000", "1e3", "١٢", "０２", "0", "9007199254740993"];
      for (const invalid of invalidValues) {
        assert.equal(await setInput("Khoảng lặp", invalid), invalid, "the input reflects the exact typed text");
        await clickText("Lưu lịch");
        await sleep(120);
        assert.equal(await intervalValue(), invalid, `rejected value ${JSON.stringify(invalid)} must not be sanitized`);
        assert.equal(await patchCount("sched-a1"), 0, `rejected value ${JSON.stringify(invalid)} must not send a PATCH`);
        assert.ok((await text()).includes("Khoảng lặp phải là số nguyên dương"), `rejected value ${JSON.stringify(invalid)} must show a validation error`);
      }

      // Reopen so the sheet's local error state starts clean, then prove
      // zero-padded ASCII digits are accepted as 1 while the draft keeps "01".
      await clickText("Hủy");
      await waitForDialogClosed();
      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      assert.equal(await setInput("Khoảng lặp", "01"), "01");
      assert.equal(await intervalValue(), "01", "a zero-padded draft keeps its exact text until save");
      assert.ok(!(await text()).includes("Khoảng lặp phải là số nguyên dương"), "accepted zero-padded text shows no interval error");
      await clickText("Lưu lịch");
      await waitFor(async () => (await evaluate("window.__h.pendingPatchIDs()")).includes("sched-a1"), "the zero-padded PATCH");
      const zeroPaddedBodies = await evaluate("window.__h.patchBodies()");
      assert.equal(zeroPaddedBodies.at(-1).body.interval, 1, "\"01\" saves as the parsed integer 1");
      await evaluate('window.__h.resolvePatch("sched-a1", {})');
      await waitForDialogClosed();

      // Native parsing trims surrounding whitespace, so " 01 " also saves as 1.
      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      assert.equal(await setInput("Khoảng lặp", " 01 "), " 01 ");
      assert.equal(await intervalValue(), " 01 ", "a padded draft keeps its exact text until save");
      assert.ok(!(await text()).includes("Khoảng lặp phải là số nguyên dương"), "accepted padded text shows no interval error");
      await clickText("Lưu lịch");
      await waitFor(async () => (await evaluate("window.__h.pendingPatchIDs()")).includes("sched-a1"), "the padded PATCH");
      const paddedBodies = await evaluate("window.__h.patchBodies()");
      assert.equal(paddedBodies.at(-1).body.interval, 1, "\" 01 \" saves as the parsed integer 1");
      await evaluate('window.__h.resolvePatch("sched-a1", {})');
      await waitForDialogClosed();
      await assertCleanConsole("strict interval");
    });

    await t.test("Hủy then reopen resumes the same row draft; another row starts its own", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A's rows before draft test");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      await setInput("Khoảng lặp", "3");
      await setInput("Tên lịch", "Nháp A1");
      await clickText("Hủy");
      await waitForDialogClosed();
      assert.equal(await patchCount("sched-a1"), 0, "Hủy must not write");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      assert.equal(await intervalValue(), "3", "reopening the same schedule resumes its interval draft");
      assert.equal(await nameValue(), "Nháp A1", "reopening the same schedule resumes its name draft");

      await clickText("Hủy");
      await waitForDialogClosed();

      await editRow("Lịch A2 - Internet");
      await waitForDialog();
      assert.equal(await intervalValue(), "1", "a different schedule starts from its own interval");
      assert.equal(await nameValue(), "Lịch A2 - Internet", "a different schedule starts from its own name");

      await clickText("Hủy");
      await waitForDialogClosed();

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      assert.equal(await intervalValue(), "3", "the first schedule's own draft is still intact");
      assert.equal(await nameValue(), "Nháp A1", "the first schedule's name draft is still intact");
      assert.equal(await patchCount("sched-a1"), 0, "the whole draft test writes nothing");

      await clickText("Hủy");
      await waitForDialogClosed();
      await assertCleanConsole("draft retention");
    });
    await t.test("successful save clears the row draft and reopens from server data", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A's rows before save");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      await setInput("Khoảng lặp", "4");
      await setInput("Tên lịch", "Đã lưu A1");

      // Two synchronous clicks before React can re-render: the ref guard must
      // still admit exactly one write.
      await evaluate("window.__h.clickSaveTwice()");
      await waitFor(async () => (await evaluate("window.__h.pendingPatchIDs()")).includes("sched-a1"), "the deferred save PATCH");
      assert.equal(await patchCount("sched-a1"), 1, "double submit must issue exactly one PATCH");
      const pendingButton = await evaluate('window.__h.buttonState("Đang xử lý...")');
      assert.ok(pendingButton, "the footer exposes its loading label while saving");
      assert.equal(pendingButton.disabled, true, "the pending save button is disabled");
      assert.equal(pendingButton.busy, "true", "the pending save button is aria-busy");

      await evaluate('(() => { const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === "Đang xử lý..."); if (button) button.click(); return true; })()');
      await sleep(120);
      assert.equal(await patchCount("sched-a1"), 1, "clicking the disabled pending button must not add a PATCH");

      const submitted = await evaluate("window.__h.patchBodies()");
      assert.equal(submitted.at(-1).body.interval, 4, "the pending PATCH carries the parsed interval");
      await evaluate('window.__h.resolvePatch("sched-a1", {})');
      await waitForDialogClosed();
      await waitForText("Đã lưu A1", "the saved row after reload");

      // Simulate the server/another client changing the row after save, then a
      // real panel refresh. If the draft were retained, reopening would show
      // the old interval 4 instead of the refreshed 9.
      await evaluate('window.__h.mutateRow("sched-a1", { interval: 9, name: "Máy chủ A1" })');
      await evaluate("window.__h.refresh()");
      await waitForText("Máy chủ A1", "the refreshed server row");

      await editRow("Máy chủ A1");
      await waitForDialog();
      assert.equal(await intervalValue(), "9", "successful save cleared the draft; the editor seeds from refreshed server data");
      assert.equal(await nameValue(), "Máy chủ A1", "the name also comes from refreshed server data");

      await clickText("Hủy");
      await waitForDialogClosed();
      await assertCleanConsole("save clears draft");
    });

    await t.test("leaving the route clears in-memory drafts", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A before route leave");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      await setInput("Khoảng lặp", "5");
      await clickText("Hủy");
      await waitForDialogClosed();

      await evaluate("window.__h.unmount()");
      assert.ok(!(await text()).includes("Giao dịch định kỳ"), "route leave unmounts the panel");

      await evaluate("window.__h.mount('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A after route return");
      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      assert.equal(await intervalValue(), "1", "an unmounted panel must not keep the old draft");
      await clickText("Hủy");
      await waitForDialogClosed();
      await assertCleanConsole("route leave clears drafts");
    });

    await t.test("switching authenticated owner clears in-memory drafts", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A before owner switch");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      await setInput("Khoảng lặp", "6");
      await clickText("Hủy");
      await waitForDialogClosed();

      // Prop-only switches reuse one mounted instance, so only the panel's
      // owner reset (not a remount) can clear the draft map.
      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForText("Lịch B - Internet", "owner B after the switch");
      await evaluate("window.__h.switchOwner('owner-a', false)");
      await waitForText("Lịch A1 - Tiền nhà", "owner A after switching back");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "prop-only owner switches reuse the same mounted panel");

      await editRow("Lịch A1 - Tiền nhà");
      await waitForDialog();
      assert.equal(await intervalValue(), "1", "owner switch must clear the previous owner's draft");
      await clickText("Hủy");
      await waitForDialogClosed();
      await assertCleanConsole("owner switch clears drafts");
    });

  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise(resolve => chrome.once("exit", resolve));
    }
    await server?.close();
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
});

