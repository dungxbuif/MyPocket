const CACHE_NAME = "mypocket-web-v1";
const APP_SHELL = ["/", "/manifest.webmanifest", "/pwa-icon.svg"];

// The reminder payload is generic by contract: the lock screen must never show
// an amount, account name or any other owner data. The service worker ignores
// event.data completely and always shows this fixed copy; payloads and API
// responses are never cached.
const REMINDER_TITLE = "MyPocket";
const REMINDER_BODY = "Đến giờ ghi lại chi tiêu hôm nay.";
const REMINDER_TAG = "mypocket-daily-reminder";
const APP_ROOT = "/";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(request).then((response) => {
    if (response.ok) {
      const copy = response.clone();
      void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
    }
    return response;
  }).catch(() => caches.match(request).then((cached) => cached || caches.match("/"))));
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
