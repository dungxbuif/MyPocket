import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

/**
 * Service-worker contract for the daily reminder. The worker is executed in a
 * fake ServiceWorkerGlobalScope so `push` and `notificationclick` are the real
 * handlers from app/public/sw.js, not a reimplementation.
 *
 * Proven: the push handler shows only the fixed generic title/body, ignores a
 * malicious/oversized payload entirely, never touches the cache or network, and
 * the click handler closes the notification and focuses an existing same-origin
 * window (or opens the app root when none exists).
 */

const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

function loadWorker({ windows = [] } = {}) {
  const listeners = new Map();
  const state = {
    notifications: [],
    focused: [],
    opened: [],
    cacheTouched: 0,
    fetchTouched: 0,
  };
  const clients = windows.map((url) => ({
    url,
    focus: async () => { state.focused.push(url); },
  }));
  const sandbox = {
    URL,
    Promise,
    console,
    caches: {
      open: () => { state.cacheTouched += 1; return Promise.reject(new Error("cache must not be used by push")); },
      keys: async () => [],
      delete: async () => true,
      match: async () => undefined,
    },
    fetch: () => { state.fetchTouched += 1; return Promise.reject(new Error("network must not be used by push")); },
    self: null,
  };
  sandbox.self = {
    location: { origin: "https://money.example.test" },
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    skipWaiting: async () => undefined,
    registration: {
      showNotification: async (title, options) => { state.notifications.push({ title, options }); },
    },
    clients: {
      claim: async () => undefined,
      matchAll: async () => clients,
      openWindow: async (url) => { state.opened.push(url); return null; },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "sw.js" });
  return { listeners, state };
}

function eventWithData(payload) {
  const event = {
    waited: null,
    data: {
      json: () => payload,
      text: () => JSON.stringify(payload),
      arrayBuffer: () => new ArrayBuffer(0),
    },
    waitUntil: (promise) => { event.waited = promise; },
  };
  return event;
}

test("push shows only the generic reminder and ignores the payload", async () => {
  const { listeners, state } = loadWorker();
  const push = listeners.get("push")?.[0];
  assert.equal(typeof push, "function", "sw.js registers a push listener");

  const pushEvent = eventWithData({
    title: "Số dư 12.345.678 VND",
    body: "Ví Techcombank · owner-a@example.test",
    owner_id: "owner-a",
    amount: 12345678,
    url: "/transactions?wallet=secret",
  });
  push(pushEvent);
  await pushEvent.waited;

  assert.equal(state.notifications.length, 1);
  const [{ title, options }] = state.notifications;
  assert.equal(title, "MyPocket");
  assert.equal(options.body, "Đến giờ ghi lại chi tiêu hôm nay.");
  assert.equal(options.tag, "mypocket-daily-reminder");
  assert.deepEqual({ url: options.data.url }, { url: "/" });
  const serialized = JSON.stringify(state.notifications);
  for (const secret of ["12.345.678", "Techcombank", "owner-a", "secret"]) {
    assert.ok(!serialized.includes(secret), `notification must not contain payload data: ${secret}`);
  }
  assert.equal(state.cacheTouched, 0, "push must not touch the cache");
  assert.equal(state.fetchTouched, 0, "push must not fetch API or payload data");
});

test("push works when event.data is absent", async () => {
  const { listeners, state } = loadWorker();
  const push = listeners.get("push")?.[0];
  const event = { waitUntil: (promise) => { event.waited = promise; } };
  push(event);
  await event.waited;
  assert.equal(state.notifications[0].options.body, "Đến giờ ghi lại chi tiêu hôm nay.");
});

test("notification click focuses an existing same-origin window", async () => {
  const { listeners, state } = loadWorker({ windows: ["https://elsewhere.test/app", "https://money.example.test/account"] });
  const click = listeners.get("notificationclick")?.[0];
  assert.equal(typeof click, "function", "sw.js registers a notificationclick listener");
  let closed = false;
  const event = {
    notification: { close: () => { closed = true; } },
    waitUntil: (promise) => { event.waited = promise; },
  };
  click(event);
  await event.waited;
  assert.equal(closed, true, "the notification is closed");
  assert.deepEqual(state.focused, ["https://money.example.test/account"], "focuses the same-origin app window");
  assert.deepEqual(state.opened, [], "does not open a duplicate window");
});

test("notification click opens the app root when no window exists", async () => {
  const { listeners, state } = loadWorker({ windows: ["https://elsewhere.test/app"] });
  const click = listeners.get("notificationclick")?.[0];
  const event = {
    notification: { close: () => undefined },
    waitUntil: (promise) => { event.waited = promise; },
  };
  click(event);
  await event.waited;
  assert.deepEqual(state.opened, ["/"], "opens the root app");
});

test("version 1 transaction_reminder payload renders fixed native copy, opaque tag and opens /transactions", async () => {
  const { listeners, state } = loadWorker();
  const push = listeners.get("push")?.[0];
  const tag = "0123456789abcdef0123456789abcdef";
  const pushEvent = eventWithData({
    version: 1,
    kind: "transaction_reminder",
    tag,
    title: "Injected title 999.000 đ",
    body: "Injected secret note",
    url: "https://evil.example.test/phish",
    owner_id: "owner-a",
  });
  push(pushEvent);
  await pushEvent.waited;

  assert.equal(state.notifications.length, 1);
  const [{ title, options }] = state.notifications;
  assert.equal(title, "MyPocket");
  assert.equal(options.body, "Bạn có một nhắc nhở giao dịch.");
  assert.equal(options.tag, `mypocket-tx-${tag}`);
  assert.deepEqual({ url: options.data.url }, { url: "/transactions" });
  const serialized = JSON.stringify(state.notifications);
  for (const secret of ["Injected", "999.000", "evil.example.test", "owner-a"]) {
    assert.ok(!serialized.includes(secret), `transaction notification must not leak payload field: ${secret}`);
  }
  assert.equal(state.cacheTouched, 0);
  assert.equal(state.fetchTouched, 0);

  // Unknown version or invalid tag fails closed safely.
  const unknownVersion = eventWithData({ version: 2, kind: "transaction_reminder", tag });
  push(unknownVersion);
  await unknownVersion.waited;
  assert.equal(state.notifications[1].options.body, "Đến giờ ghi lại chi tiêu hôm nay.");
  assert.equal(state.notifications[1].options.data.url, "/");

  const badTag = eventWithData({ version: 1, kind: "transaction_reminder", tag: "bad tag/with spaces!" });
  push(badTag);
  await badTag.waited;
  assert.equal(state.notifications[2].options.body, "Bạn có một nhắc nhở giao dịch.");
  assert.equal(state.notifications[2].options.tag, "mypocket-transaction-reminder");
});

test("notification click opens /transactions only for allowlisted transaction reminder route", async () => {
  const { listeners, state } = loadWorker({ windows: ["https://elsewhere.test/app"] });
  const click = listeners.get("notificationclick")?.[0];
  const txClick = {
    notification: { data: { url: "/transactions" }, close: () => undefined },
    waitUntil: (promise) => { txClick.waited = promise; },
  };
  click(txClick);
  await txClick.waited;
  assert.deepEqual(state.opened, ["/transactions"]);

  // Arbitrary URL in notification data falls back to app root.
  const badClick = {
    notification: { data: { url: "https://evil.example.test/steal" }, close: () => undefined },
    waitUntil: (promise) => { badClick.waited = promise; },
  };
  click(badClick);
  await badClick.waited;
  assert.deepEqual(state.opened, ["/transactions", "/"]);
});

test("service worker source never caches, fetches or logs push payload data", () => {
  const pushBlock = source.slice(source.indexOf("function resolveReminderNotification"), source.indexOf('addEventListener("notificationclick"'));
  assert.ok(pushBlock.length > 0, "push resolver and listener exist");
  const code = pushBlock.replace(/\/\/.*$/gm, "");
  assert.ok(!/caches\./.test(code), "push must not use the cache");
  assert.ok(!/\bfetch\(/.test(code), "push must not fetch data");
  assert.ok(!/\.title\b|\.body\b|\.url\b/.test(source.slice(source.indexOf("function resolveReminderNotification"), source.indexOf("function allowlistedNotificationRoute"))), "push resolver must never read title/body/url from payload");
  assert.ok(!/console\./.test(source), "the worker must not log");
});
