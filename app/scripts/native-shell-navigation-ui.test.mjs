// Native shell navigation acceptance on the REAL root page + TanStack router
// (disposable headless Chromium). Only window.fetch is stubbed.
// Proven at 375 px and 1440 px:
//   1. Bottom-nav labels/order are overview, transactions, budgets, account,
//      with the centered Add action; Assistant is no longer a primary tab.
//   2. Account exposes "Trợ lý tài chính"; Account -> Assistant hides header,
//      bottom nav, Feedback bubble and install prompt, and the shared Back
//      header returns to Account.
//   3. A direct /assistant deep link and full reload keep Back visible while
//      loading and while the advisor read fails. No horizontal overflow and no
//      shell control stays in the accessibility tree on Assistant.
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

const HARNESS_HTML = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>native shell navigation</title></head><body><div id='root'></div><script type='module' src='/@id/__x00__virtual:native-shell-navigation'></script></body></html>`;

const harnessPlugin = {
  name: "native-shell-navigation-harness",
  resolveId(id) {
    if (id === "virtual:native-shell-navigation") return "\0virtual:native-shell-navigation";
    return null;
  },
  load(id) {
    if (id === "\0virtual:native-shell-navigation") return HARNESS_SOURCE;
    return null;
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = (request.url || "").split("?")[0];
      const isDocument = url === "/" || url === "/account" || url === "/assistant";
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

const SESSION_KEY = "mypocket.auth.session.v1";
window.__BOOT_ID = String(Date.now()) + ":" + Math.random();
const params = new URLSearchParams(location.search);
const state = {
  requests: [],
  console: [],
  advisorStatus: Number(params.get("advisorStatus") || 0),
  gateAdvisor: params.get("gate") === "1",
  releaseAdvisor: null,
};

const profile = {
  id: "owner-a",
  name: "Chủ A",
  email: "owner-a@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

localStorage.setItem(SESSION_KEY, JSON.stringify({
  token: "token-owner-a",
  user: profile,
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
  refreshToken: "refresh-owner-a",
  refreshExpiresAt: new Date(Date.now() + 86400000).toISOString(),
}));

const originalError = console.error.bind(console);
console.error = (...args) => { state.console.push(args.map(String).join(" ")); originalError(...args); };
window.addEventListener("error", (event) => { state.console.push("window.error: " + String(event.message)); });
window.addEventListener("unhandledrejection", (event) => { state.console.push("unhandled: " + String(event.reason)); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

window.fetch = async function (input, init) {
  init = init || {};
  const pathName = new URL(String(input), location.origin).pathname;
  const method = (init.method || "GET").toUpperCase();
  state.requests.push(method + " " + pathName);
  if (pathName === "/api/v1/auth/profile") return json({ data: profile });
  if (pathName === "/api/v1/home") return json({ data: { greeting: "Xin chào", stats: { wallet_count: 0, notes_count: 0 }, notice: "" } });
  if (pathName === "/api/v1/wallets") return json({ data: [] });
  if (pathName === "/api/v1/ai/advisor/capabilities") {
    if (state.advisorStatus) return json({ error: "fixture advisor failure" }, state.advisorStatus);
    if (state.gateAdvisor) {
      return new Promise((resolve) => {
        state.releaseAdvisor = () => resolve(json({ data: { enabled: true, write: false, parts_version: 1, tools: [] } }));
      });
    }
    return json({ data: { enabled: true, write: false, parts_version: 1, tools: [] } });
  }
  if (pathName === "/api/v1/ai/advisor/overview") return json({ data: null });
  if (pathName === "/api/v1/ai/advisor/conversation/messages") return json({ data: [] });
  return json({ data: null });
};

function navItems() {
  return [...document.querySelectorAll("nav div.grid > button")].map((button) => button.textContent.trim());
}
function navExists() { return !!document.querySelector("nav"); }
function headerExists() { return !!document.querySelector("header.sticky"); }
function feedbackExists() { return !!document.querySelector('[aria-label="Gửi phản hồi"]'); }
function installPromptExists() { return document.body.innerText.includes("Cài MyPocket") || !!document.querySelector('[aria-label="Đóng gợi ý cài đặt"]'); }
function backInfo() {
  const element = document.querySelector('a[aria-label="Về tài khoản"]');
  if (!element) return null;
  element.focus();
  const rect = element.getBoundingClientRect();
  return {
    tag: element.tagName,
    href: element.getAttribute("href"),
    height: rect.height,
    width: rect.width,
    focused: document.activeElement === element,
  };
}
function overflow() {
  const doc = document.documentElement;
  return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, bodyScrollWidth: document.body.scrollWidth };
}
function clickLinkText(text) {
  const element = [...document.querySelectorAll("a")].find((link) => link.textContent.includes(text));
  if (!element) return false;
  element.click();
  return true;
}
function clickBack() {
  const element = document.querySelector('a[aria-label="Về tài khoản"]');
  if (!element) return false;
  element.click();
  return true;
}
function fireInstallPrompt() {
  const event = new Event("beforeinstallprompt", { cancelable: true });
  event.prompt = async () => undefined;
  event.userChoice = Promise.resolve({ outcome: "dismissed" });
  window.dispatchEvent(event);
}
function releaseAdvisor() {
  if (!state.releaseAdvisor) return false;
  state.releaseAdvisor();
  state.releaseAdvisor = null;
  return true;
}
function advisorPending() { return !!state.releaseAdvisor; }

window.__h = {
  text: () => document.body.innerText,
  path: () => location.pathname,
  navItems,
  navExists,
  headerExists,
  feedbackExists,
  installPromptExists,
  backInfo,
  overflow,
  clickLinkText,
  clickBack,
  fireInstallPrompt,
  releaseAdvisor,
  advisorPending,
  requests: () => state.requests.slice(),
  consoleEntries: () => state.console.slice(),
};

createRoot(document.getElementById("root")).render(React.createElement(RouterProvider, { router }));
`;

let server;
let chrome;
let socket;
let call;
let evaluate;

const text = () => evaluate("window.__h.text()");
const pathName = () => evaluate("window.__h.path()");
const overflow = () => evaluate("window.__h.overflow()");
const waitForText = (needle, label, timeout = 20_000) => waitFor(async () => (await text()).includes(needle), label, timeout);
const waitForPath = (target) => waitFor(async () => (await pathName()) === target, `path ${target}`);
const bootID = () => evaluate("typeof window.__h === 'object' && window.__h !== null ? (window.__BOOT_ID || '') : ''");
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

async function assertNoOverflow(label) {
  const metrics = await overflow();
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1 && metrics.bodyScrollWidth <= metrics.clientWidth + 1,
    `${label}: horizontal overflow ${JSON.stringify(metrics)}`,
  );
}

async function assertShellVisible(label) {
  assert.equal(await evaluate("window.__h.navExists()"), true, `${label}: bottom navigation is visible`);
  assert.equal(await evaluate("window.__h.headerExists()"), true, `${label}: shell header is visible`);
  assert.equal(await evaluate("window.__h.feedbackExists()"), true, `${label}: Feedback bubble is visible`);
}

async function assertAssistantImmersive(label) {
  assert.equal(await evaluate("window.__h.navExists()"), false, `${label}: bottom navigation is not in the DOM`);
  assert.equal(await evaluate("window.__h.headerExists()"), false, `${label}: shell header is not in the DOM`);
  assert.equal(await evaluate("window.__h.feedbackExists()"), false, `${label}: Feedback bubble is not in the DOM`);
  assert.equal(await evaluate("window.__h.installPromptExists()"), false, `${label}: install prompt is not in the DOM`);
  assert.equal(await evaluate("document.querySelectorAll('h1').length"), 1, `${label}: Assistant has one page-level heading`);
  const back = await evaluate("window.__h.backInfo()");
  assert.ok(back, `${label}: a visible Back action must exist`);
  assert.equal(back.tag, "A", `${label}: Back reuses the shared link/button base`);
  assert.equal(back.href, "/account", `${label}: Back points at Account, including direct deep links`);
  assert.ok(back.height >= 44 && back.width >= 44, `${label}: Back keeps a 44px target`);
  assert.equal(back.focused, true, `${label}: Back is keyboard focusable`);
}

async function withBrowser(startPath, run) {
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-native-shell-navigation-"));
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
    call = (method, params = {}) => send(method, params, sessionId);
    evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };

    await setViewport(375);
    await call("Page.navigate", { url: `http://127.0.0.1:${port}${startPath}` });
    await waitFor(async () => (await evaluate("typeof window.__h")) === "object", "the shell harness to load");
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

test("375px and 1440px: bottom navigation matches the native shell", { timeout: 300_000 }, async () => {
  await withBrowser("/account", async () => {
    await waitForText("Trợ lý tài chính", "the Account Assistant row");
    for (const width of [375, 1440]) {
      await setViewport(width);
      await sleep(80);
      const items = await evaluate("window.__h.navItems()");
      assert.deepEqual(items, ["Tổng quan", "Giao dịch", "Ngân sách", "Tài khoản"], `${width}px: nav labels and order`);
      assert.ok(!items.includes("Trợ lý"), `${width}px: Assistant is not a primary tab`);
      assert.equal(
        await evaluate("document.querySelector('button[aria-label=\"Thêm giao dịch\"]') !== null"),
        true,
        `${width}px: the centered Add action remains reachable`,
      );
      await assertShellVisible(`${width}px account`);
      await assertNoOverflow(`${width}px account`);
    }
  });
});

test("375px and 1440px: Account -> Assistant -> Back hides shell controls and returns", { timeout: 300_000 }, async () => {
  await withBrowser("/account", async () => {
    await waitForText("Trợ lý tài chính", "the Account Assistant row");
    for (const width of [375, 1440]) {
      await setViewport(width);
      await sleep(80);
      await evaluate("window.__h.fireInstallPrompt()");
      await waitFor(async () => evaluate("window.__h.installPromptExists()"), `${width}px install prompt`);
      assert.equal(await evaluate("window.__h.clickLinkText('Trợ lý tài chính')"), true, `${width}px: the Account row opens Assistant`);
      await waitForPath("/assistant");
      await waitFor(async () => (await evaluate("window.__h.backInfo()")) !== null, `${width}px Back action`);
      await assertAssistantImmersive(`${width}px assistant`);
      await waitForText("Finance Assistant", `${width}px assistant content`);
      await assertNoOverflow(`${width}px assistant`);

      assert.equal(await evaluate("window.__h.clickBack()"), true, `${width}px: Back is clickable`);
      await waitForPath("/account");
      await waitForText("Trợ lý tài chính", `${width}px return to Account`);
      await assertShellVisible(`${width}px returned account`);
      await assertNoOverflow(`${width}px returned account`);
    }
  });
});

test("375px and 1440px: direct /assistant deep link keeps Back in loading, refresh and error", { timeout: 300_000 }, async () => {
  await withBrowser("/assistant?gate=1", async (port) => {
    await waitForText("Đang tải Finance Assistant", "the assistant loading state");
    await waitFor(async () => evaluate("window.__h.advisorPending()"), "the gated advisor read");
    await assertAssistantImmersive("loading deep link");
    await assertNoOverflow("loading deep link");

    assert.equal(await evaluate("window.__h.releaseAdvisor()"), true, "the gated advisor read is released");
    await waitForText("Bạn có thể hỏi", "the loaded assistant");

    await setViewport(1440);
    let previousBoot = await bootID();
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/assistant` });
    await waitForNewBoot(previousBoot, "the plain assistant deep link");
    await waitForText("Bạn có thể hỏi", "the plain assistant deep link");
    previousBoot = await bootID();
    await call("Page.reload");
    await waitForNewBoot(previousBoot, "the reloaded shell harness");
    await waitForText("Bạn có thể hỏi", "the assistant after reload");
    await assertAssistantImmersive("reloaded deep link");
    await assertNoOverflow("reloaded deep link");

    previousBoot = await bootID();
    await call("Page.navigate", { url: `http://127.0.0.1:${port}/assistant?advisorStatus=500` });
    await waitForNewBoot(previousBoot, "the error shell harness");
    await waitForText("fixture advisor failure", "the assistant error state");
    await assertAssistantImmersive("assistant error");
    await assertNoOverflow("assistant error");
  });
});
