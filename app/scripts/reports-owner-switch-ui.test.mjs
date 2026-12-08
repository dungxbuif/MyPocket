// ReportsPanel owner-isolation acceptance proof.
//
// Real browser test: Vite serves the production `ReportsPanel` React component
// (effects included) in a disposable headless Chromium profile. The only seam
// is `window.fetch`, mocked at the browser boundary, so the production
// monthly-report/Insider/wallet services and their Bearer headers run for real.
//
// Proven scenarios:
//   1. The FinancePrototypePage call site binds ReportsPanel to the authenticated
//      owner and keys the mount per owner.
//   2. Prop-only owner switch (same React instance): owner-A report, Insider,
//      wallet and selected-wallet scope cannot paint under B, including the
//      first transition commit frame. B's requests use B's Bearer token and the
//      owner-A wallet filter is reset (no `wallet_id` on B's first load).
//   3. A deferred owner-A monthly-report/Insider refresh (started by an A wallet
//      selection) cannot repaint B after B has painted.
//   4. Deferred owner-A initial report/Insider/wallet responses cannot repaint
//      B or repopulate the wallet picker after B has painted.
//   5. A failed B report load shows the truthful error state with no owner-A
//      money or Insider text.
//   6. The rendered panel has no horizontal overflow at 375px and desktop.
//
// The localStorage owner/token switch uses the production `writeSession` /
// `clearSession` helpers, exactly like a real account switch. Requests are
// asserted against the Authorization header actually sent.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>reports owner switch</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:reports-owner-switch'></script></body></html>`;

const harnessPlugin = {
  name: "reports-owner-switch-harness",
  resolveId(id) {
    if (id === "virtual:reports-owner-switch") return "\0virtual:reports-owner-switch";
    return null;
  },
  load(id) {
    if (id === "\0virtual:reports-owner-switch") return HARNESS_SOURCE;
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
import { ReportsPanel } from "/src/atomic/organisms/ReportsPanel.tsx";
import { writeSession, clearSession } from "/src/services/auth.ts";
import "/src/styles.css";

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

function nextMonth(month) {
  const parts = month.split("-").map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1], 1));
  return date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0");
}

function walletsFor(owner) {
  const label = owner === "owner-a" ? "A" : "B";
  return [{
    id: "wallet-" + label.toLowerCase(),
    name: "Ví riêng " + label,
    type: "basic",
    currency: "VND",
    opening_balance: 0,
    current_balance: owner === "owner-a" ? 2500000 : 750000,
    is_in_total: true,
  }];
}

function reportFor(owner, month, walletID) {
  const label = owner === "owner-a" ? "A" : "B";
  const walletLabel = walletID ? " ví" : "";
  const amount = walletID ? 17000000 : owner === "owner-a" ? 42000000 : 31000000;
  const income = owner === "owner-a" ? 90000000 : 50000000;
  return {
    scope: { month: month, wallet_id: walletID || undefined, granularity: "day" },
    timezone: "Asia/Ho_Chi_Minh",
    currency: "VND",
    as_of: month + "-08T00:00:00Z",
    data_revision: 1,
    snapshot_id: "snapshot-" + label + walletLabel,
    rule_version: "v1",
    totals: { income: income, expense: amount, net: income - amount, transaction_count: owner === "owner-a" ? 7 : 2 },
    series: [{ label: "01", from: month + "-01", end_exclusive: month + "-02", income: income, expense: amount, net: income - amount, transaction_count: 1 }],
    categories: [{ category_id: "cat-" + label, name: "Nhóm chi " + label + walletLabel, amount: amount, transaction_count: 1, share_bps: 10000, bucket: "expense", target_id: "target-" + label }],
    quality_flags: [],
  };
}

function insiderFor(owner, month, walletID) {
  const label = owner === "owner-a" ? "A" : "B";
  const walletLabel = walletID ? " ví" : "";
  const amount = walletID ? 17000000 : owner === "owner-a" ? 42000000 : 31000000;
  return {
    month: month,
    timezone: "Asia/Ho_Chi_Minh",
    start_at: month + "-01T00:00:00+07:00",
    next_start_at: nextMonth(month) + "-01T00:00:00+07:00",
    is_current: true,
    income: owner === "owner-a" ? 90000000 : 50000000,
    expense: amount,
    net: owner === "owner-a" ? 48000000 : 19000000,
    previous_expense: amount - 1000,
    expense_delta: 1000,
    expense_change_bps: 500,
    average_daily_expense: Math.round(amount / 30),
    days_considered: 30,
    spending_income_ratio_bps: 4000,
    top_categories: [{ category_id: "cat-" + label, name: "Danh mục Insider " + label + walletLabel, amount: amount, count: 1 }],
    top_expenses: [{ id: "expense-" + label, wallet_id: "wallet-" + label.toLowerCase(), wallet_name: "Ví riêng " + label, category_id: "cat-" + label, category_name: "Khoản chi " + label + walletLabel, amount: amount, occurred_at: month + "-08T00:00:00Z" }],
    estimated: false,
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const state = { requests: [], pending: [], console: [], mounts: 0, recording: false, frames: [] };

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

window.fetch = async function (input, init = {}) {
  const url = new URL(String(input), location.origin);
  const pathName = url.pathname;
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  const auth = headers.get("Authorization") || "";
  const owner = auth.startsWith(TOKEN_PREFIX) ? auth.slice(TOKEN_PREFIX.length) : "";
  const kind = pathName === "/api/v1/reports/monthly" ? "report" : pathName === "/api/v1/reports/insider" ? "insider" : pathName === "/api/v1/wallets" ? "wallets" : "";
  const entry = {
    path: pathName,
    method: method,
    auth: auth,
    owner: owner,
    kind: kind,
    walletID: url.searchParams.get("wallet_id") || "",
    month: url.searchParams.get("month") || "",
    search: url.search,
  };
  state.requests.push(entry);
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (!kind || method !== "GET") return json({ error: "unsupported" }, 404);
  return new Promise((resolve) => state.pending.push(Object.assign({}, entry, { resolved: false, resolve: resolve })));
};

function Host(props) {
  React.useEffect(function () { state.mounts += 1; }, []);
  // Layout effects run after this commit's DOM mutations but before the panel's
  // passive clearing effect. Recording here captures exactly what the
  // prop-only owner transition would paint.
  React.useLayoutEffect(function () {
    if (state.recording) state.frames.push({ text: document.body.innerText });
  });
  return React.createElement(ReportsPanel, { ownerID: props.ownerID, masked: false });
}

let root = null;
let current = { ownerID: "", keyed: false };

function renderCurrent() {
  const element = React.createElement(Host, { key: current.keyed ? current.ownerID : undefined, ownerID: current.ownerID });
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

async function reset() {
  unmount();
  for (const item of state.pending.splice(0)) {
    if (!item.resolved) { item.resolved = true; item.resolve(json({ error: "reset" }, 500)); }
  }
  clearSession();
  state.requests = [];
  state.mounts = 0;
  state.console.length = 0;
  state.frames = [];
  state.recording = false;
  current = { ownerID: "", keyed: false };
  document.getElementById("root").innerHTML = "";
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 0); });
  return true;
}

function mount(ownerID, keyed) {
  unmount();
  current = { ownerID: ownerID, keyed: !!keyed };
  writeSession(sessionFor(ownerID));
  renderCurrent();
  return state.mounts;
}

function switchOwner(ownerID, keyed) {
  writeSession(sessionFor(ownerID));
  current = { ownerID: ownerID, keyed: !!keyed };
  renderCurrent();
  return state.mounts;
}

async function settleFrames() {
  for (let attempt = 0; attempt < 200 && state.frames.length === 0; attempt += 1) {
    await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 5); });
  }
  await new Promise(function (resolvePromise) { setTimeout(resolvePromise, 20); });
  return state.frames.slice();
}

async function switchOwnerFrames(ownerID, keyed) {
  state.frames = [];
  state.recording = true;
  try {
    writeSession(sessionFor(ownerID));
    current = { ownerID: ownerID, keyed: !!keyed };
    renderCurrent();
    return await settleFrames();
  } finally {
    state.recording = false;
  }
}

function takePending(ownerID, kind, walletID) {
  const item = state.pending.find(function (entry) {
    return !entry.resolved && entry.owner === ownerID && entry.kind === kind && (walletID === undefined || entry.walletID === walletID);
  });
  if (!item) throw new Error("no pending " + kind + " for " + ownerID + (walletID === undefined ? "" : " wallet=" + walletID));
  item.resolved = true;
  return item;
}

function resolvePending(ownerID, kind, walletID) {
  const item = takePending(ownerID, kind, walletID);
  if (kind === "wallets") item.resolve(json({ data: walletsFor(ownerID) }));
  else if (kind === "report") item.resolve(json({ data: reportFor(ownerID, item.month, item.walletID) }));
  else item.resolve(json({ data: insiderFor(ownerID, item.month, item.walletID) }));
  return true;
}

function failPending(ownerID, kind, walletID) {
  const item = takePending(ownerID, kind, walletID);
  item.resolve(json({ error: "fixture failure for " + ownerID }, 500));
  return true;
}

function resolveAllPending(ownerID) {
  for (const item of state.pending.filter(function (entry) { return !entry.resolved && entry.owner === ownerID; })) {
    if (item.kind === "wallets") item.resolve(json({ data: walletsFor(ownerID) }));
    else if (item.kind === "report") item.resolve(json({ data: reportFor(ownerID, item.month, item.walletID) }));
    else item.resolve(json({ data: insiderFor(ownerID, item.month, item.walletID) }));
    item.resolved = true;
  }
  return true;
}

function pendingSummary() {
  return state.pending.filter(function (entry) { return !entry.resolved; }).map(function (entry) {
    return entry.owner + ":" + entry.kind + ":" + entry.walletID;
  });
}

function requestEntries() {
  return state.requests.map(function (entry) {
    return { method: entry.method, path: entry.path, auth: entry.auth, kind: entry.kind, walletID: entry.walletID, month: entry.month };
  });
}

function text() { return document.body.innerText; }

function openWalletScope() {
  const button = document.querySelector('button[aria-label="Chọn ví giao dịch"]');
  if (!button) throw new Error("wallet scope button not found");
  button.click();
  return true;
}

function walletDialogText() {
  const dialog = document.querySelector('[role="dialog"]');
  return dialog ? dialog.innerText : "";
}

function walletScopeLabel() {
  const button = document.querySelector('button[aria-label="Chọn ví giao dịch"]');
  return button ? (button.textContent || "").trim() : null;
}

function selectWallet(name) {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('[role="dialog"] button'));
  const match = buttons.find(function (item) { return (item.textContent || "").includes(name); });
  if (!match) throw new Error("wallet row not found: " + name + " in " + walletDialogText());
  match.click();
  return true;
}

function closeWalletDialog() {
  const buttons = Array.prototype.slice.call(document.querySelectorAll('[role="dialog"] button'));
  const match = buttons.find(function (item) { return (item.textContent || "").trim() === "Đóng"; });
  if (match) match.click();
  return true;
}

function metrics() {
  return {
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  };
}

function consoleEntries() { return state.console.slice(); }

window.__h = {
  reset: reset,
  mount: mount,
  switchOwner: switchOwner,
  switchOwnerFrames: switchOwnerFrames,
  resolvePending: resolvePending,
  failPending: failPending,
  resolveAllPending: resolveAllPending,
  pendingSummary: pendingSummary,
  requestEntries: requestEntries,
  text: text,
  openWalletScope: openWalletScope,
  walletDialogText: walletDialogText,
  walletScopeLabel: walletScopeLabel,
  selectWallet: selectWallet,
  closeWalletDialog: closeWalletDialog,
  metrics: metrics,
  consoleEntries: consoleEntries,
  mounts: function () { return state.mounts; },
  sessionOwner: function () {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.user?.id ?? null; }
    catch { return null; }
  },
};
`;

// ---------------------------------------------------------------------------
// Disposable harness: Vite + headless Chromium over CDP.
// ---------------------------------------------------------------------------

let server;
let chrome;
let socket;
let evaluate;
let call;

const text = () => evaluate("window.__h.text()");
const pendingSummary = () => evaluate("window.__h.pendingSummary()");
const requestEntries = () => evaluate("window.__h.requestEntries()");
const walletScopeLabel = () => evaluate("window.__h.walletScopeLabel()");
const walletDialogText = () => evaluate("window.__h.walletDialogText()");
const consoleEntries = () => evaluate("window.__h.consoleEntries()");

const waitForPending = (ownerID, kind, walletID = "") =>
  waitFor(async () => (await pendingSummary()).includes(`${ownerID}:${kind}:${walletID}`), `${ownerID} ${kind} ${walletID}`);
const waitForText = (needle, label, timeout = 15_000) =>
  waitFor(async () => (await text()).includes(needle), label, timeout);

const OWNER_A_TEXT = [
  "Nhóm chi A",
  "Danh mục Insider A",
  "Khoản chi A",
  "Ví riêng A",
  "42.000.000 đ",
  "17.000.000 đ",
];

const assertNoOwnerAText = (body, label) => {
  for (const stale of OWNER_A_TEXT) {
    assert.ok(!body.includes(stale), `${label} must not paint owner-A "${stale}": ${JSON.stringify(body.slice(0, 500))}`);
  }
};

const assertCleanConsole = async (label) => {
  const entries = await consoleEntries();
  const unhandled = entries.filter((entry) => entry.startsWith("unhandled") || entry.startsWith("window.error"));
  assert.deepEqual(unhandled, [], `${label} must not raise unhandled browser errors`);
  assert.deepEqual(entries, [], `${label} must not log console errors`);
};

test("ReportsPanel owner isolation: real Chromium against the real panel", { timeout: 300_000 }, async (t) => {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-reports-owner-switch-"));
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
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await call("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the reports harness to load");

    await t.test("prop-only owner switch: A report, Insider, wallet and wallet scope cannot paint under B", async () => {
      await evaluate("window.__h.reset()");
      assert.equal(await evaluate("window.__h.sessionOwner()"), null, "reset clears the stored session");

      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a", "report");
      await waitForPending("owner-a", "insider");
      await waitForPending("owner-a", "wallets");
      assert.equal(await evaluate("window.__h.mounts()"), 1);
      assert.ok((await text()).includes("Đang tải báo cáo tháng..."), "the panel shows its real loading state while A is in flight");

      await evaluate("window.__h.resolvePending('owner-a', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-a', 'report')");
      await evaluate("window.__h.resolvePending('owner-a', 'insider')");
      await waitForText("Nhóm chi A", "owner A's report category");
      let body = await text();
      assert.ok(body.includes("Danh mục Insider A"), "A's Insider category is rendered");
      assert.ok(body.includes("Khoản chi A"), "A's Insider expense row is rendered");
      assert.ok(body.includes("Ví riêng A"), "A's wallet name is rendered");

      // Select A's wallet so the wallet filter is a live owner-A selection.
      await evaluate("window.__h.openWalletScope()");
      await waitFor(async () => (await walletDialogText()).includes("Ví riêng A"), "A's wallet picker");
      await evaluate("window.__h.selectWallet('Ví riêng A')");
      await waitForPending("owner-a", "report", "wallet-a");
      await waitForPending("owner-a", "insider", "wallet-a");
      await waitForPending("owner-a", "wallets");
      await evaluate("window.__h.resolvePending('owner-a', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-a', 'report', 'wallet-a')");
      await evaluate("window.__h.resolvePending('owner-a', 'insider', 'wallet-a')");
      await waitForText("Nhóm chi A ví", "owner A's wallet-scoped report");
      assert.ok((await walletScopeLabel()).includes("Ví riêng A"), "owner A's wallet is selected");

      const aWalletRequests = (await requestEntries()).filter((entry) => entry.auth === "Bearer token-owner-a" && entry.walletID === "wallet-a");
      assert.ok(aWalletRequests.some((entry) => entry.kind === "report"), "A's wallet-scoped report GET was really issued");
      assert.ok(aWalletRequests.some((entry) => entry.kind === "insider"), "A's wallet-scoped Insider GET was really issued");

      const frames = await evaluate("window.__h.switchOwnerFrames('owner-b', false)");
      assert.ok(frames.length > 0, "the owner switch must commit at least one render frame to inspect");
      for (const [index, frame] of frames.entries()) {
        assertNoOwnerAText(frame.text, `owner transition commit frame ${index}`);
      }
      assert.ok(frames.some((frame) => frame.text.includes("Đang tải báo cáo tháng...")), "the transition render must show the panel's own loading state, not stale owner-A data");

      await waitForPending("owner-b", "report");
      await waitForPending("owner-b", "insider");
      await waitForPending("owner-b", "wallets");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "without a key the same panel instance receives the new ownerID");
      assert.equal(await evaluate("window.__h.sessionOwner()"), "owner-b", "the stored session is now owner B");
      assertNoOwnerAText(await text(), "owner-B loading state");

      const bEntries = (await requestEntries()).filter((entry) => entry.auth === "Bearer token-owner-b");
      const bReport = bEntries.find((entry) => entry.kind === "report");
      const bInsider = bEntries.find((entry) => entry.kind === "insider");
      assert.ok(bReport, "B's monthly report GET was issued with B's Bearer token");
      assert.ok(bInsider, "B's Insider GET was issued with B's Bearer token");
      assert.equal(bReport.walletID, "", "B's first report GET resets the owner-A wallet filter");
      assert.equal(bInsider.walletID, "", "B's first Insider GET resets the owner-A wallet filter");

      await evaluate("window.__h.resolvePending('owner-b', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-b', 'report')");
      await evaluate("window.__h.resolvePending('owner-b', 'insider')");
      await waitForText("Nhóm chi B", "owner B's report category");
      body = await text();
      assert.ok(body.includes("Danh mục Insider B"), "B's Insider category is rendered");
      assert.ok(body.includes("Khoản chi B"), "B's Insider expense row is rendered");
      assert.ok(body.includes("Ví riêng B"), "B's wallet name is rendered");
      assertNoOwnerAText(body, "owner-B painted state");
      assert.ok((await walletScopeLabel()).includes("Tổng cộng"), "B starts on the aggregate scope, not A's selected wallet");
      await assertCleanConsole("prop-only owner switch");
    });

    await t.test("deferred A wallet-scoped report/Insider responses cannot repaint B", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a", "report");
      await waitForPending("owner-a", "insider");
      await waitForPending("owner-a", "wallets");
      await evaluate("window.__h.resolvePending('owner-a', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-a', 'report')");
      await evaluate("window.__h.resolvePending('owner-a', 'insider')");
      await waitForText("Nhóm chi A", "owner A's initial report");

      await evaluate("window.__h.openWalletScope()");
      await waitFor(async () => (await walletDialogText()).includes("Ví riêng A"), "A's wallet picker before the switch");
      await evaluate("window.__h.selectWallet('Ví riêng A')");
      await waitForPending("owner-a", "report", "wallet-a");
      await waitForPending("owner-a", "insider", "wallet-a");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b", "report");
      await waitForPending("owner-b", "insider");
      await waitForPending("owner-b", "wallets");
      await evaluate("window.__h.resolvePending('owner-b', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-b', 'report')");
      await evaluate("window.__h.resolvePending('owner-b', 'insider')");
      await waitForText("Nhóm chi B", "owner B's report before A's late responses");

      await evaluate("window.__h.resolvePending('owner-a', 'report', 'wallet-a')");
      await evaluate("window.__h.resolvePending('owner-a', 'insider', 'wallet-a')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("Nhóm chi B"), "B's report survives A's late wallet-scoped responses");
      assert.ok(body.includes("Danh mục Insider B"), "B's Insider survives A's late wallet-scoped responses");
      assertNoOwnerAText(body, "late A wallet-scoped responses");
      await assertCleanConsole("deferred A wallet-scoped responses");
    });

    await t.test("deferred A initial report/Insider/wallet responses cannot repaint B or refill B's wallet picker", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a", "report");
      await waitForPending("owner-a", "insider");
      await waitForPending("owner-a", "wallets");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b", "report");
      await waitForPending("owner-b", "insider");
      await waitForPending("owner-b", "wallets");
      await evaluate("window.__h.resolvePending('owner-b', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-b', 'report')");
      await evaluate("window.__h.resolvePending('owner-b', 'insider')");
      await waitForText("Nhóm chi B", "owner B's report before A's late initial responses");

      await evaluate("window.__h.resolveAllPending('owner-a')");
      await sleep(300);
      const body = await text();
      assert.ok(body.includes("Nhóm chi B"), "B's report survives A's late initial responses");
      assertNoOwnerAText(body, "late A initial responses");

      await evaluate("window.__h.openWalletScope()");
      await waitFor(async () => (await walletDialogText()).includes("Ví riêng B"), "the wallet picker after A's late response");
      const picker = await walletDialogText();
      assert.ok(picker.includes("Ví riêng B"), "B's wallet picker keeps B's wallet");
      assert.ok(!picker.includes("Ví riêng A"), `A's late wallet response must not refill B's picker: ${JSON.stringify(picker)}`);
      await evaluate("window.__h.closeWalletDialog()");
      await assertCleanConsole("deferred A initial responses");
    });

    await t.test("B's failed report load shows the real error state with no owner-A data", async () => {
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-a', false)");
      await waitForPending("owner-a", "report");
      await waitForPending("owner-a", "insider");
      await waitForPending("owner-a", "wallets");
      await evaluate("window.__h.resolvePending('owner-a', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-a', 'report')");
      await evaluate("window.__h.resolvePending('owner-a', 'insider')");
      await waitForText("Nhóm chi A", "owner A's painted report");

      await evaluate("window.__h.switchOwner('owner-b', false)");
      await waitForPending("owner-b", "report");
      await waitForPending("owner-b", "insider");
      await waitForPending("owner-b", "wallets");
      assert.equal(await evaluate("window.__h.mounts()"), 1, "the prop-only mount reuses A's instance");
      assert.ok((await text()).includes("Đang tải báo cáo tháng..."), "B's loading state is truthful while B's report is in flight");

      await evaluate("window.__h.resolvePending('owner-b', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-b', 'insider')");
      await evaluate("window.__h.failPending('owner-b', 'report')");
      await waitForText("Không thể tải báo cáo từ dữ liệu thật.", "B's real report error banner");
      const body = await text();
      assertNoOwnerAText(body, "owner-B error state");
      assert.ok(!body.includes("Nhóm chi B"), "B's failed report must not fabricate a report body");
      assert.ok(!body.includes("Danh mục Insider B"), "B's Insider must not paint around a failed report");
      await assertCleanConsole("failed B report");
    });

    await t.test("375px and desktop: the rendered panel does not overflow horizontally", async () => {
      await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 800, deviceScaleFactor: 1, mobile: true });
      await evaluate("window.__h.reset()");
      await evaluate("window.__h.mount('owner-b', false)");
      await waitForPending("owner-b", "report");
      await waitForPending("owner-b", "insider");
      await waitForPending("owner-b", "wallets");
      await evaluate("window.__h.resolvePending('owner-b', 'wallets')");
      await evaluate("window.__h.resolvePending('owner-b', 'report')");
      await evaluate("window.__h.resolvePending('owner-b', 'insider')");
      await waitForText("Nhóm chi B", "the 375px report");

      let measured = await evaluate("window.__h.metrics()");
      assert.equal(measured.innerWidth, 375, "the viewport really is 375px wide");
      assert.ok(measured.documentScrollWidth <= measured.innerWidth, `document must not overflow at 375px: ${JSON.stringify(measured)}`);
      assert.ok(measured.bodyScrollWidth <= measured.innerWidth, `body must not overflow at 375px: ${JSON.stringify(measured)}`);

      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(50);
      measured = await evaluate("window.__h.metrics()");
      assert.equal(measured.innerWidth, 1280, "the desktop viewport is 1280px wide");
      assert.ok(measured.documentScrollWidth <= measured.innerWidth, `document must not overflow at desktop: ${JSON.stringify(measured)}`);
      assert.ok(measured.bodyScrollWidth <= measured.innerWidth, `body must not overflow at desktop: ${JSON.stringify(measured)}`);
      await assertCleanConsole("responsive widths");
    });
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise(resolve => chrome.once("exit", resolve));
    }
    await server?.close();
    await rm(chromeProfile, { recursive: true, force: true });
  }
});

test("FinancePrototypePage binds ReportsPanel to the authenticated owner and keys it per owner", async () => {
  const page = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  const panel = await readFile(new URL("../src/atomic/organisms/ReportsPanel.tsx", import.meta.url), "utf8");
  const start = page.indexOf("<ReportsPanel");
  assert.ok(start !== -1, "FinancePrototypePage must still render ReportsPanel");
  const end = page.indexOf("/>", start);
  assert.ok(end !== -1, "ReportsPanel invocation must be self-closing JSX");
  const invocation = page.slice(start, end);
  assert.match(invocation, /key=\{auth\.user\?\.id \?\? ""\}/, "ReportsPanel must remount per owner");
  assert.match(invocation, /ownerID=\{auth\.user\?\.id \?\? ""\}/, "ReportsPanel must receive the current ownerID");
  assert.match(panel, /export function ReportsPanel\(\{ ownerID/, "ReportsPanel must take an explicit ownerID prop");
});
