import assert from "node:assert/strict";
import test, { after } from "node:test";
import React from "react";
import { createServer } from "vite";
import { renderToStaticMarkup } from "react-dom/server";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });

const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;
const session = {
  token: "token-123",
  user: { id: "owner-1", name: "Chủ ví", email: "owner@example.com", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" },
};
globalThis.localStorage = {
  getItem: key => (key === "mypocket.auth.session.v1" ? JSON.stringify(session) : null),
  setItem: () => {},
  removeItem: () => {},
};

after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
});

const service = await server.ssrLoadModule("/src/services/notifications.ts");
const panel = await server.ssrLoadModule("/src/atomic/organisms/NotificationsPanel.tsx");

const TIMEZONE = "Asia/Ho_Chi_Minh";
const unreadItem = {
  id: "notice-1",
  owner_id: "owner-1",
  kind: "goal",
  title: "Sắp đạt mục tiêu",
  body: "Bạn còn 100.000 đ để hoàn thành mục tiêu.",
  read_at: null,
  created_at: "2026-12-05T18:30:00Z",
};
const readItem = {
  id: "notice-2",
  owner_id: "owner-1",
  kind: "budget",
  title: "Đã ghi nhận ngân sách",
  body: "Ngân sách tháng này đã được cập nhật.",
  read_at: "2026-12-06T02:00:00Z",
  created_at: "2026-12-04T01:00:00Z",
};

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const noop = () => {};

test("service reads and marks the owner-scoped inbox with the stored bearer", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options, headers: new Headers(options.headers) });
    if (calls.length === 1) {
      return new Response(JSON.stringify({ data: [unreadItem, readItem] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 204 });
  };

  const items = await service.fetchNotifications();
  assert.deepEqual(items.map(item => item.id), ["notice-1", "notice-2"]);
  assert.equal(calls[0].url, "/api/v1/notifications");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer token-123");
  assert.equal(calls[0].headers.get("Content-Type"), null, "GET does not invent a JSON content type");

  await service.markNotificationRead("notice/1");
  assert.equal(calls[1].url, "/api/v1/notifications/notice%2F1/read", "the id is URI-encoded into the read path");
  assert.equal(calls[1].options.method, "POST");
  assert.equal(calls[1].headers.get("Authorization"), "Bearer token-123");
});

test("date and section helpers keep account-timezone and server order", () => {
  assert.equal(service.notificationDate("2026-12-05T18:30:00Z", TIMEZONE), "06/12/2026", "an instant crossing midnight in the account zone uses that zone's date");
  assert.equal(service.notificationDate("2026-12-05T16:59:59Z", TIMEZONE), "05/12/2026");
  assert.equal(service.notificationDate("not-an-instant", TIMEZONE), "not-an-instant", "unparseable instants never claim a date");

  const split = service.splitNotifications([unreadItem, readItem, { ...unreadItem, id: "notice-3" }]);
  assert.deepEqual(split.unread.map(item => item.id), ["notice-1", "notice-3"], "server order is preserved inside unread");
  assert.deepEqual(split.read.map(item => item.id), ["notice-2"]);
  assert.equal(service.notificationSectionTitle(true, 2), "Chưa đọc · 2");
  assert.equal(service.notificationSectionTitle(false, 1), "Đã đọc · 1");
});

test("owner gate rejects slower refreshes and previous-owner responses", () => {
  const gate = new service.NotificationRequestGate("owner-a");
  const first = gate.start("owner-a");
  assert.equal(gate.accepts(first), true);

  const refresh = gate.start("owner-a");
  assert.equal(gate.accepts(first), false, "an earlier same-owner response is stale");
  assert.equal(gate.accepts(refresh), true);

  const switched = gate.start("owner-b");
  assert.equal(gate.accepts(refresh), false, "the previous owner never paints after a switch");
  assert.equal(gate.accepts(switched), true);

  const returned = gate.start("owner-a");
  assert.equal(gate.accepts(switched), false, "switching back still rejects the abandoned owner request");
  assert.equal(gate.accepts(returned), true);
});

test("mark-read is optimistic and rolls back only the failed row", () => {
  const initial = panel.initialNotificationInbox();
  assert.equal(initial.loading, true);
  assert.deepEqual(initial.items, []);

  const loaded = panel.notificationInboxReducer(initial, { type: "loaded", items: [unreadItem, { ...unreadItem, id: "notice-3" }, readItem] });
  assert.equal(loaded.loading, false);
  assert.equal(loaded.error, "");

  const read = panel.notificationInboxReducer(loaded, { type: "read", id: "notice-1", readAt: "2026-12-06T03:00:00Z" });
  assert.equal(read.items.find(item => item.id === "notice-1").read_at, "2026-12-06T03:00:00Z");
  assert.equal(read.items.find(item => item.id === "notice-3").read_at, null, "other unread rows stay untouched");

  const rolledBack = panel.notificationInboxReducer(read, { type: "unread", id: "notice-1", message: "Không thể cập nhật thông báo." });
  assert.equal(rolledBack.items.find(item => item.id === "notice-1").read_at, null);
  assert.equal(rolledBack.items.find(item => item.id === "notice-3").read_at, null);
  assert.equal(rolledBack.error, "Không thể cập nhật thông báo.");

  const switched = panel.notificationInboxReducer(rolledBack, { type: "reset" });
  assert.deepEqual(switched, { items: [], loading: true, error: "" }, "an owner switch clears every previous-owner row");
});

test("unread and read sections preserve native copy and only unread rows offer mark-read", () => {
  const unread = render(panel.NotificationsSection, { title: service.notificationSectionTitle(true, 1), items: [unreadItem], timezone: TIMEZONE, onMarkRead: noop });
  assert.match(unread, /Chưa đọc · 1/);
  assert.match(unread, /Sắp đạt mục tiêu/);
  assert.match(unread, /Bạn còn 100\.000 đ/);
  assert.match(unread, /06\/12\/2026/);
  assert.match(unread, /Mới/);
  assert.match(unread, /Đánh dấu đã đọc/);

  const read = render(panel.NotificationsSection, { title: service.notificationSectionTitle(false, 1), items: [readItem], timezone: TIMEZONE, onMarkRead: noop });
  assert.match(read, /Đã đọc · 1/);
  assert.match(read, /Đã ghi nhận ngân sách/);
  assert.match(read, /04\/12\/2026/);
  assert.doesNotMatch(read, /Mới/);
  assert.doesNotMatch(read, /Đánh dấu đã đọc/);
});

test("loading, empty and error states stay visible with retry", () => {
  assert.match(render(panel.NotificationsLoadingState, {}), /Đang tải thông báo\.\.\./);
  const empty = render(panel.NotificationsEmptyState, {});
  assert.match(empty, /Chưa có thông báo/);
  assert.match(empty, /Thông báo trong ứng dụng sẽ xuất hiện tại đây/);
  const error = render(panel.NotificationsErrorState, { message: "Không thể tải thông báo.", onRetry: noop });
  assert.match(error, /Không tải được thông báo/);
  assert.match(error, /Không thể tải thông báo\./);
  assert.match(error, /Thử lại/);

  const firstPaint = render(panel.NotificationsPanel, { ownerID: "owner-1" });
  assert.match(firstPaint, /Thông báo/);
  assert.match(firstPaint, /Đang tải thông báo\.\.\./);
});

test("the inbox slice never exposes push-token or device registration", () => {
  const exposed = [...Object.keys(service), ...Object.keys(panel)];
  assert.equal(exposed.some(name => /push|device|apns/i.test(name)), false, "inbox exports stay free of APNs/device-token surface");
});
