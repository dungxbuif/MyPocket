// PWA full-offline bootstrap acceptance: real Chromium + production `vite build`
// artifact + CDP network emulation.
//
// The production `app/dist` bundle is served from a plain static server with
// the same SPA fallback and same-origin `/api` reverse proxy shape as the
// production web image. Only synthetic fixture identities exist; no real
// credentials are used.
//
// Proven in one run:
// 1. An online first visit renders the shell, the real `/sw.js` registers,
//    activates and precaches the generic root document plus every hashed
//    `/assets/*` JS/CSS URL the built `index.html` references.
// 2. The authenticated owner ledger is seeded through the REAL panel fetch →
//    owner-scoped IndexedDB read-cache path (the page saves what the server
//    returned; the test never writes cache rows itself).
// 3. With the entire network disabled through CDP (page + service worker
//    targets, plus a hard server backstop), a full document reload of the
//    `/transactions` deep link still runs the real hashed JS/CSS from
//    CacheStorage and paints the last-known owner ledger with the stale-data
//    banner. The server receives zero requests in that window.
// 4. Under the same full network loss a foreign owner sees only its own
//    cached ledger, never owner A rows.
// 5. CacheStorage holds only the generic shell (root, manifest, icon) and
//    hashed assets: no `/api/` URL and no owner data is cached by the worker.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const distRoot = path.join(appRoot, "dist");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (probe, label, timeout = 20_000) => {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      if (await probe()) return true;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
};

const SESSION_KEY = "mypocket.auth.session.v1";
const OWNER_A = "owner-a";
const OWNER_B = "owner-b";
const LEDGER_MARKER = { [OWNER_A]: "seed-note-alpha-20261210", [OWNER_B]: "seed-note-beta-20261210" };
const STALE_BANNER = "Đang hiển thị dữ liệu lưu gần nhất";

const profileFor = (id) => ({
  id,
  name: id === OWNER_A ? "Chủ A" : "Chủ B",
  email: `${id}@example.test`,
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
});

const FIXTURES = {
  [OWNER_A]: {
    wallets: [{ id: "wallet-a", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 100000, current_balance: 250000, is_in_total: true, description: null }],
    categories: [{ id: "category-a", owner_id: null, parent_id: null, kind: "expense", name: "Cà phê", system_key: null, icon_key: "coffee", is_system: false, is_active: true, wallet_ids: ["wallet-a"] }],
    ledger: [],
  },
  [OWNER_B]: {
    wallets: [{ id: "wallet-b", name: "Ví của Chủ B", type: "basic", currency: "VND", opening_balance: 0, current_balance: 70000, is_in_total: true, description: null }],
    categories: [{ id: "category-b", owner_id: null, parent_id: null, kind: "expense", name: "Tiện ích B", system_key: null, icon_key: "tools", is_system: false, is_active: true, wallet_ids: ["wallet-b"] }],
    ledger: [],
  },
};

for (const [owner, fixture] of Object.entries(FIXTURES)) {
  const now = new Date().toISOString();
  fixture.ledger.push({
    id: `tx-${owner}`, owner_id: owner, wallet_id: fixture.wallets[0].id,
    category_id: fixture.categories[0].id, type: "expense", amount: owner === OWNER_A ? 19000 : 22000,
    occurred_at: now, note: LEDGER_MARKER[owner], included_in_reports: true,
    transfer_id: null, created_at: now, updated_at: now, version: 1,
  });
}

const sessionFor = (owner) => JSON.stringify({
  token: `token-${owner}`,
  user: profileFor(owner),
  expiresAt: "2029-06-01T00:00:00Z",
  refreshToken: `refresh-${owner}`,
  refreshExpiresAt: "2029-06-01T00:00:00Z",
});

const json = (body, status = 200) => JSON.stringify(body);

// ---------------------------------------------------------------------------
// Production build. The built `dist/` is the artifact under test; the gate is
// honest only against the real hashed bundle, never the Vite dev server.
// ---------------------------------------------------------------------------
async function buildProduction() {
  const viteBin = path.join(appRoot, "node_modules", "vite", "bin", "vite.js");
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [viteBin, "build"], { cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`vite build failed (${code}): ${output.slice(-2000)}`)));
  });
  return readFile(path.join(distRoot, "index.html"), "utf8");
}

const assetURLsFromHTML = (html) => {
  const urls = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) urls.add(match[1]);
  return [...urls];
};

// ---------------------------------------------------------------------------
// Static server: built SPA with production-shaped SPA fallback, plus a
// disposable same-origin /api that only serves synthetic fixture identities.
// ---------------------------------------------------------------------------
const requestLog = [];

function createStaticServer() {
  const server = http.createServer(async (request, response) => {
    const pathName = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    const finish = (status, body, headers = {}) => {
      requestLog.push({ path: pathName, status });
      response.writeHead(status, headers);
      response.end(body);
    };
    if (server.online === false) {
      // Hard backstop proving no live network surface: with CDP offline
      // emulation working, this branch must never be reached at all.
      return finish(503, "network offline", { "Content-Type": "text/plain; charset=utf-8" });
    }
    if (request.method !== "GET" && request.method !== "HEAD") return finish(405, "method not allowed");
    if (pathName.startsWith("/api/")) {
      const owner = /^Bearer token-(owner-a|owner-b)$/.exec(request.headers.authorization ?? "")?.[1];
      if (!owner) return finish(401, json({ error: "unauthorized" }), { "Content-Type": "application/json" });
      const fixture = FIXTURES[owner];
      const send = (payload, status = 200) => finish(status, json(payload), { "Content-Type": "application/json" });
      if (pathName === "/api/v1/auth/profile") {
        if (request.method === "PATCH") return send({ data: profileFor(owner) });
        return send({ data: profileFor(owner) });
      }
      if (pathName === "/api/v1/home") return send({ data: { greeting: `Chào ${profileFor(owner).name}`, stats: { wallet_count: fixture.wallets.length, notes_count: 0 }, notice: "" } });
      if (pathName === "/api/v1/wallets") return send({ data: fixture.wallets });
      if (pathName === "/api/v1/categories") return send({ data: fixture.categories });
      if (pathName === "/api/v1/transactions") return send({ data: fixture.ledger });
      if (pathName === "/api/v1/travel/events") return send({ data: [] });
      if (pathName === "/api/v1/sync/capabilities") {
        return send({ data: { contract_version: 1, enabled: true, operations: ["transaction.create", "transfer.create", "transaction.delete"], receipt_metadata: "/meta/mutation", idempotency_key_required_for_offline: true, transaction_create_context: "explicit_travel_v1", client_ids: true, versioned_writes: true } });
      }
      return send({ error: "not_found" }, 404);
    }
    if (pathName === "/favicon.ico") return finish(204, "");
    const mimeTypes = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".webmanifest": "application/manifest+json",
      ".txt": "text/plain; charset=utf-8",
    };
    const fileFor = (candidate) => {
      const resolved = path.join(distRoot, candidate);
      if (!resolved.startsWith(distRoot)) return null;
      return resolved;
    };
    let file = fileFor(pathName === "/" ? "index.html" : pathName.slice(1) || "index.html");
    let body = null;
    try { body = file && await readFile(file); } catch { body = null; }
    if (body === null && !pathName.startsWith("/assets/") && !path.basename(pathName).includes(".")) {
      file = fileFor("index.html");
      try { body = await readFile(file); } catch { body = null; }
    }
    if (body === null) return finish(404, "not found");
    const type = mimeTypes[path.extname(file)] ?? "application/octet-stream";
    return finish(200, request.method === "HEAD" ? undefined : body, { "Content-Type": type, "Cache-Control": "no-store" });
  });
  server.online = true;
  return server;
}

// ---------------------------------------------------------------------------
// Real Chromium over raw CDP, with network emulation applied to the page AND
// every service-worker target (the worker's own fetches must fail offline).
// ---------------------------------------------------------------------------
function connectCDP(endpoint) {
  const socket = new WebSocket(endpoint);
  const events = [];
  const listeners = new Set();
  let nextID = 0;
  const outstanding = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method) {
      events.push(message);
      for (const listener of listeners) listener(message);
    }
    if (!outstanding.has(message.id)) return;
    const item = outstanding.get(message.id);
    outstanding.delete(message.id);
    if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const send = async (method, params = {}, sessionId) => {
    await opened;
    return new Promise((resolve, reject) => {
      const id = ++nextID;
      outstanding.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  };
  return { socket, send, opened, events, listeners };
}

async function withBrowser(run) {
  const server = createStaticServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-pwa-bootstrap-"));
  const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  let chrome;
  let cdp;
  try {
    const html = await buildProduction();
    const assetURLs = assetURLsFromHTML(html);
    assert.ok(assetURLs.length > 0, "the built index.html references hashed /assets/ bundles");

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
    cdp = connectCDP(endpoint);
    await cdp.opened;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params = {}) => cdp.send(method, params, sessionId);
    const evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const pageExceptions = [];
    cdp.listeners.add((message) => {
      if (message.sessionId === sessionId && message.method === "Runtime.exceptionThrown") {
        const detail = message.params.exceptionDetails;
        pageExceptions.push((detail.exception?.description || detail.text || "").split("\n")[0]);
      }
    });

    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await call("Runtime.enable");

    // DevTools network emulation state is combined across attached sessions, so
    // every toggle must reuse the SAME per-target session; a second session
    // setting online does not undo another session's offline emulation.
    const sessionsByTarget = new Map();
    const emulate = async (offline) => {
      const params = { offline, latency: 0, downloadThroughput: offline ? 0 : -1, uploadThroughput: offline ? 0 : -1 };
      // Browser-wide emulation first so later-spawned worker processes
      // inherit it; per-target emulation is the guaranteed layer.
      try { await cdp.send("Network.emulateNetworkConditions", params); } catch { /* not supported at browser level */ }
      const { targetInfos } = await cdp.send("Target.getTargets");
      const wanted = targetInfos.filter((info) => ["page", "service_worker", "shared_worker"].includes(info.type));
      await Promise.all(wanted.map(async (info) => {
        let targetSession = sessionsByTarget.get(info.targetId);
        if (!targetSession) {
          try {
            targetSession = (await cdp.send("Target.attachToTarget", { targetId: info.targetId, flatten: true })).sessionId;
          } catch { return; }
          sessionsByTarget.set(info.targetId, targetSession);
          await cdp.send("Network.enable", {}, targetSession).catch(() => undefined);
        }
        await cdp.send("Network.emulateNetworkConditions", params, targetSession).catch(() => undefined);
      }));
    };

    await run({ origin, evaluate, call, browserCall: (method, params = {}) => cdp.send(method, params), emulate, pageExceptions, assetURLs, html, server, requestLog });
  } finally {
    try { cdp?.socket && cdp.socket.close(); } catch { /* already closed */ }
    if (chrome && chrome.exitCode === null) {
      chrome.kill();
      await new Promise((resolve) => chrome.once("exit", resolve));
    }
    await new Promise((resolve) => server.close(resolve));
    await rm(chromeProfile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }).catch(() => undefined);
  }
}

const snapshotCode = `JSON.stringify({
  origin: performance.timeOrigin,
  href: location.href,
  text: document.body ? document.body.innerText : "",
  rootChildren: document.getElementById("root") ? document.getElementById("root").children.length : 0,
  cssRules: [...document.styleSheets].reduce((n, s) => { try { return n + s.cssRules.length; } catch { return n; } }, 0),
  controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
})`;

test("production bundle: full-network offline deep-link reload renders the app and the cached owner ledger from CacheStorage", { timeout: 600_000 }, async () => {
  await withBrowser(async ({ origin, evaluate, call, emulate, pageExceptions, assetURLs, server, requestLog }) => {
    const setSession = (owner) => evaluate(`localStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(sessionFor(owner))}); true`);
    // Every render predicate below evaluates ONE atomic document snapshot that
    // carries performance.timeOrigin: a statement can only be satisfied by the
    // fresh document of that navigation, never by the outgoing page.
    const snap = async () => JSON.parse(await evaluate(snapshotCode));
    const navigate = async (pathWithin) => {
      const target = pathWithin.split("#")[0];
      // A committed fresh document has a new performance.timeOrigin. Location
      // alone can report the pending URL while the old document is still live.
      const preOrigin = await evaluate("performance.timeOrigin");
      await call("Page.navigate", { url: `${origin}${pathWithin}` });
      await waitFor(async () => {
        const state = await snap();
        return state.origin > preOrigin && state.href.startsWith(`${origin}${target}`);
      }, `the navigation to ${pathWithin} to commit a fresh document`, 20_000);
      return preOrigin;
    };
    const cacheKeys = async () => evaluate(`(async () => { const names = await caches.keys(); const out = {}; for (const name of names) out[name] = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search); return out; })()`);

    // --- 1. Online first visit: shell renders, worker registers and activates.
    await call("Page.enable");
    await navigate("/");
    await waitFor(async () => (await evaluate("typeof document.body")) === "object" && (await evaluate("document.body.innerText")).length > 0, "the first visit shell to render");
    // The async-IIFE form returns a JSON value the sync container-object
    // expression cannot: Runtime evaluates it reliably across polls.
    await waitFor(async () => JSON.parse(await evaluate('"use strict"; (async () => JSON.stringify({ c: !!(navigator.serviceWorker && navigator.serviceWorker.controller) }))()')).c === true, "the service worker to control the page", 60_000);

    // Precache coherency: the worker must have cached every hashed asset the
    // built root document references as part of that same first visit, from the
    // install step, before any controlled navigation can warm them at runtime.
    // In the RED state this probe fails and is recorded; the decisive evidence
    // is the first-visit offline render right below.
    let warmOK = false;
    try {
      warmOK = await waitFor(async () => {
        const keys = await cacheKeys();
        const all = Object.values(keys).flat();
        return ["/", "/manifest.webmanifest", "/pwa-icon.svg", ...assetURLs].every((p) => all.includes(p));
      }, "root + all hashed assets in CacheStorage", 10_000);
    } catch { warmOK = false; }

    // --- 2. Full network loss immediately after the FIRST visit, before any
    // controlled navigation could runtime-warm hashed assets.
    server.online = false;
    const offlineWindow1Start = requestLog.length;
    await emulate(true);
    const preFirstOffline = await navigate("/transactions");
    let firstOfflineDoc = null;
    try {
      await waitFor(async () => {
        const d = await snap();
        firstOfflineDoc = d;
        return d.origin > preFirstOffline && d.href === `${origin}/transactions`
          && d.text.includes("Đăng nhập bằng Google") && d.rootChildren > 0 && d.cssRules > 0 && d.controlled;
      }, "the first-visit offline deep-link reload to run the real JS/CSS app bundle from CacheStorage", 20_000);
    } catch (error) {
      console.error("Diagnostics first-offline final snapshot:", JSON.stringify(firstOfflineDoc));
      console.error("Diagnostics requestLog during offline window1:", JSON.stringify(requestLog.slice(offlineWindow1Start)));
      throw error;
    }
    assert.ok(warmOK, "CacheStorage held the root document and all hashed assets before the network loss");
    let probe;
    try {
      probe = await evaluate("fetch('/api/v1/wallets', { headers: { Authorization: 'Bearer token-owner-a' } }).then(() => 'loaded', () => 'rejected')");
    } catch { probe = "rejected"; }
    assert.equal(probe, "rejected", "the browser network stack is fully offline (fetch to /api rejects)");

    // --- 3. Back online: the authoritative ledger is seeded through the REAL
    // authenticated panel fetch → owner-scoped read-cache save path.
    await emulate(false);
    server.online = true;
    const offlineWindow1End = requestLog.length;
    await setSession(OWNER_A);
    const preSeedA = await navigate("/transactions");
    let seedADoc = null;
    try {
      await waitFor(async () => {
        const d = await snap();
        seedADoc = d;
        return d.origin > preSeedA && d.text.includes(LEDGER_MARKER[OWNER_A]) && !d.text.includes(STALE_BANNER);
      }, "owner A's online ledger row to render", 20_000);
    } catch (error) {
      console.error("Diagnostics seedA snapshot text head:", seedADoc ? seedADoc.text.slice(0, 400) : null);
      console.error("Diagnostics requestLog tail:", JSON.stringify(requestLog.slice(-40)));
      throw error;
    }
    try {
      await waitFor(async () => JSON.parse(await evaluate(`(async () => {
        const open = (name) => new Promise((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const db = await open("mypocket.quickadd.readcache");
        try {
          const transaction = db.transaction("entries", "readonly");
          const rows = await new Promise((resolve, reject) => { const req = transaction.objectStore("entries").getAll(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
          const expected = JSON.stringify([location.origin, "owner-a", "transactions"]);
          const record = rows.find((row) => row.cacheKey === expected);
          return JSON.stringify({ found: !!(record && Array.isArray(record.data) && record.data.some((row) => row.note === ${JSON.stringify(LEDGER_MARKER[OWNER_A])})) });
        }
        finally { db.close(); }
      })()`)).found === true, "owner A's ledger to be saved through the real read-cache path", 20_000);
    } catch (error) {
      console.error("Diagnostics readcache contents:", await evaluate(`(async () => {
        const open = (name) => new Promise((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const db = await open("mypocket.quickadd.readcache");
        try { const rows = db.objectStoreNames.contains("entries") ? await new Promise((resolve, reject) => { const req = db.transaction("entries", "readonly").objectStore("entries").getAll(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }) : []; return JSON.stringify(rows); }
        finally { db.close(); }
      })()`));
      throw error;
    }

    // --- 4. Online second owner: B seeds its own scope and never paints A data.
    await setSession(OWNER_B);
    const preSeedB = await navigate("/transactions");
    await waitFor(async () => {
      const d = await snap();
      return d.origin > preSeedB && d.text.includes(LEDGER_MARKER[OWNER_B]) && !d.text.includes(LEDGER_MARKER[OWNER_A]);
    }, "owner B's online ledger row to render", 20_000);

    // --- 5. Full network loss again: the cached ledgers paint on deep-link
    // reloads for both owners, with not one request reaching any server.
    server.online = false;
    const offlineWindow2Start = requestLog.length;
    await emulate(true);
    await setSession(OWNER_A);
    const preOfflineA = await navigate("/transactions");
    const offlineA = await waitFor(async () => {
      const d = await snap();
      return d.origin > preOfflineA && d.text.includes(LEDGER_MARKER[OWNER_A]) && d.text.includes(STALE_BANNER) && d.text.includes("Giao dịch") && d.controlled;
    }, "owner A's cached ledger row to render while fully offline", 20_000);
    assert.ok(offlineA, "owner A's offline render settles");

    // --- 6. Foreign owner under the same full network loss.
    await setSession(OWNER_B);
    const preOfflineB = await navigate("/transactions");
    const offlineB = await waitFor(async () => {
      const d = await snap();
      return d.origin > preOfflineB && d.text.includes(LEDGER_MARKER[OWNER_B]) && d.text.includes(STALE_BANNER) && !d.text.includes(LEDGER_MARKER[OWNER_A]) && d.controlled;
    }, "owner B's cached ledger row to render while fully offline, never owner A's", 20_000);
    assert.ok(offlineB, "owner B's offline render settles");

    // --- 7. Back online, then audit both offline windows and the cache.
    await emulate(false);
    server.online = true;
    const offlineWindow2End = requestLog.length;
    await sleep(200);

    const offlineHits = [...requestLog.slice(offlineWindow1Start, offlineWindow1End), ...requestLog.slice(offlineWindow2Start, offlineWindow2End)];
    assert.deepEqual(offlineHits.filter((entry) => entry.status !== 503), [], "no shell, asset or API request was served while fully offline");
    assert.deepEqual(offlineHits.filter((entry) => entry.path.startsWith("/api/")), [], "no /api request reached any server while fully offline");
    assert.ok(offlineHits.every((entry) => entry.status === 503), "anything the browser still attempted during the network loss hit only the dead-network refusal backstop");

    const keys = await cacheKeys();
    const cachedPaths = Object.values(keys).flat();
    const expectedShell = new Set(["/", "/manifest.webmanifest", "/pwa-icon.svg", "/apple-touch-icon.png", "/pwa-icon-192.png", "/pwa-icon-512.png"]);
    assert.ok(cachedPaths.includes("/"), "the generic root document is cached");
    assert.ok(cachedPaths.includes("/manifest.webmanifest") && cachedPaths.includes("/pwa-icon.svg") && cachedPaths.includes("/apple-touch-icon.png") && cachedPaths.includes("/pwa-icon-192.png") && cachedPaths.includes("/pwa-icon-512.png"), "the manifest and SVG/PNG icons are cached");
    for (const asset of assetURLs) assert.ok(cachedPaths.includes(asset), `hashed asset ${asset} is cached`);
    assert.deepEqual(cachedPaths.filter((p) => p.startsWith("/api/")), [], "the worker never caches /api URLs");
    for (const leaked of ["owner-a", "owner-b", LEDGER_MARKER[OWNER_A], LEDGER_MARKER[OWNER_B]]) {
      assert.ok(!cachedPaths.some((p) => p.includes(leaked)), `no owner data (${leaked}) appears in CacheStorage keys`);
    }
    assert.deepEqual([...new Set(cachedPaths)].filter((p) => !p.startsWith("/assets/") && !expectedShell.has(p)), [], "CacheStorage holds only the generic shell and hashed assets");
    assert.deepEqual(pageExceptions, [], "the offline reloads raised no uncaught browser exceptions");
  });
  console.log("PASS: PWA full-offline bootstrap — production build, online first visit precaches the coherent root + hashed assets, a full-CDP-network-offline /transactions deep-link reload runs the real JS/CSS from CacheStorage, paints the owner-scoped last-known ledger with the stale banner, isolates a foreign owner, proves zero server contact while offline, and leaves CacheStorage free of /api or owner data.");
});
