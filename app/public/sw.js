// Offline bootstrap strategy for the built web app.
//
// The cache stores ONLY the generic app shell: the root SPA document, the
// manifest, the icon and the immutable hashed `/assets/*` bundles that the
// root document itself references. `/api/` requests, owner data and any other
// unrecognized same-origin URL are never cached or intercepted. Financial
// snapshots live in the owner/origin-scoped IndexedDB read cache, and the
// foreground page alone owns the outbox and receipt validation — this worker
// has no outbox and never touches IndexedDB.
//
// The shell is kept coherent: the root document is (re)written into the cache
// only after every asset it references is cached, so a cache hit for the root
// always yields a runnable JS/CSS set. Hashed assets are additive across
// builds; a future release may garbage-collect them with a version-aware
// strategy (kept deliberately today so an open older document keeps working).
const CACHE_NAME = "mypocket-web-v2";
const ROOT_CACHE_KEY = "/";
const PRECACHE_URLS = [ROOT_CACHE_KEY, "/manifest.webmanifest", "/pwa-icon.svg"];
// Precached shell files that are subresources (not navigations) are served
// cache-first with the exact URL; anything else is passed through untouched.
const SHELL_RESOURCE_PATHS = new Set(["/manifest.webmanifest", "/pwa-icon.svg"]);
// v1 ran an unrestricted same-origin runtime cache (deep-link documents and
// other unrecognized GETs); the rename drops those stale entries on activation.

// The reminder payload is generic by contract: the lock screen must never show
// an amount, account name or any other owner data. The service worker ignores
// event.data completely and always shows this fixed copy; payloads and API
// responses are never cached.
const REMINDER_TITLE = "MyPocket";
const REMINDER_BODY = "Đến giờ ghi lại chi tiêu hôm nay.";
const REMINDER_TAG = "mypocket-daily-reminder";
const APP_ROOT = "/";

// Extract exactly the same-origin hashed bundles the built root document
// loads as module script, stylesheet or modulepreload. Arbitrary link targets
// (fonts, third-party, owner data) are never picked up.
function referencedAssetPaths(documentText) {
  const paths = new Set();
  const tags = documentText.match(/<(?:script|link)\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const isModuleScript = /^<script\b/i.test(tag) && /\btype="module"/i.test(tag);
    const rel = /\brel="([^"]*)"/i.exec(tag)?.[1] ?? "";
    const isRelevantLink = rel.split(/\s+/).includes("stylesheet") || rel.split(/\s+/).includes("modulepreload");
    if (!isModuleScript && !isRelevantLink) continue;
    const path = /\b(?:src|href)="(\/assets\/[^"]+)"/i.exec(tag)?.[1];
    if (path) paths.add(path);
  }
  return [...paths];
}

async function openCache() {
  return caches.open(CACHE_NAME);
}

// Fetch a network-fresh copy; production serves these with no-store.
function freshFetch(url) {
  return fetch(url, { cache: "reload" });
}

// Cache any not-yet-cached assets the document references, then write the
// document itself. If any asset fails, this throws and the previously cached
// coherent root/asset set stays in place.
async function cacheCoherentRoot(documentResponse) {
  const contentType = (documentResponse.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) return;
  const storedCopy = documentResponse.clone();
  const assetPaths = referencedAssetPaths(await documentResponse.clone().text());
  const cache = await openCache();
  await Promise.all(assetPaths.map(async (path) => {
    if (await cache.match(path)) return; // Hashed bundles are immutable.
    const response = await freshFetch(path);
    if (!response.ok) throw new Error(`asset warm failed: ${path}`);
    await cache.put(path, response);
  }));
  await cache.put(ROOT_CACHE_KEY, storedCopy);
}

async function installShell() {
  const cache = await openCache();
  const rootResponse = await freshFetch(ROOT_CACHE_KEY);
  if (!rootResponse.ok) throw new Error("root document warm failed");
  const shell = PRECACHE_URLS.filter((path) => path !== ROOT_CACHE_KEY);
  await Promise.all(shell.map(async (path) => {
    const response = await freshFetch(path);
    if (!response.ok) throw new Error(`shell warm failed: ${path}`);
    await cache.put(path, response);
  }));
  await cacheCoherentRoot(rootResponse);
}

function offlineShellUnavailable() {
  return new Response("MyPocket cần mạng ít nhất một lần để lưu bộ ứng dụng.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

self.addEventListener("install", (event) => {
  // A failed warm (root or any hashed asset) fails the install, so activation
  // always implies a coherent, runnable shell; the previous worker keeps
  // serving until a later attempt succeeds.
  event.waitUntil(installShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    // Network-first for the live document; the cached root is updated only
    // after its full asset set is warmed, so a failed warm never strands a
    // hashed bundle. Offline (or any network error) falls back to the cached
    // root SPA document for the router to resolve the deep link client-side.
    event.respondWith(fetch(request).then((response) => {
      if (response.ok) event.waitUntil(cacheCoherentRoot(response.clone()).catch(() => undefined));
      return response;
    }).catch(async () => (await openCache()).match(ROOT_CACHE_KEY).then((cached) => cached || offlineShellUnavailable())));
    return;
  }
  if ((url.pathname.startsWith("/assets/") || SHELL_RESOURCE_PATHS.has(url.pathname)) && url.search === "") {
    // Exact-URL cache-first for immutable hashed bundles and the precached
    // shell files. A network miss with no cache entry must fail the request —
    // never the root HTML — because JSON/CSS must not receive an HTML body.
    event.respondWith(openCache().then((cache) => cache.match(url.pathname).then((cached) => cached || fetch(request).then((response) => {
      if (!response.ok) return response;
      return cache.put(url.pathname, response.clone()).then(() => response);
    }))));
  }
  // Every other request is left to the network: unrecognized URLs are never
  // cached and no fallback is invented for them.
});

self.addEventListener("push", (event) => {
  // Deliberately no event.data read: a push service or compromised sender
  // cannot inject financial text into the notification surface.
  event.waitUntil(self.registration.showNotification(REMINDER_TITLE, {
    body: REMINDER_BODY,
    tag: REMINDER_TAG,
    data: { url: APP_ROOT },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      let clientURL;
      try {
        clientURL = new URL(client.url);
      } catch {
        continue;
      }
      if (clientURL.origin !== self.location.origin) continue;
      await client.focus();
      return;
    }
    await self.clients.openWindow(APP_ROOT);
  })());
});
