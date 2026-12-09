// Focused contract for the persistent Quick Add queue card's per-intent rows.
//
// The aggregate card keeps reporting counts only. When the root passes the
// owner-bound outbox rows, the card must additionally show each waiting or
// terminal `transaction.update` / `transaction.delete` intent with a human
// action, a safe target hint and distinct state copy. Applied, cancelled,
// and foreign-owner rows never appear. An unsent ordinary create may be
// explicitly cancelled. Conflict/rejection offers only
// explicit callbacks; the component never retries, rebases or calls the API.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const componentPath = new URL("../src/atomic/organisms/QuickAddQueueStatus.tsx", import.meta.url);

const server = await createServer({
  root: appRoot,
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
});

const { QuickAddQueueStatus } = await server.ssrLoadModule("/src/atomic/organisms/QuickAddQueueStatus.tsx");

const snapshot = (overrides = {}) => ({
  ownerId: "owner-a",
  pending: 0,
  blockedAuth: 0,
  conflict: 0,
  rejected: 0,
  draining: false,
  storageFailed: false,
  nextAttemptAt: null,
  ...overrides,
});

let sequence = 0;
const row = (overrides = {}) => ({
  schemaVersion: 1,
  rowId: `row-${++sequence}`,
  ownerId: "owner-a",
  origin: "https://api.example.com",
  operation: "transaction.update",
  idempotencyKey: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
  targetId: "txn-aaaaaaaaaaaa",
  body: {
    expected_version: 3,
    wallet_id: "wallet-a",
    category_id: "cat-a",
    type: "expense",
    amount: 45000,
    occurred_at: "2026-12-09T03:00:00Z",
    note: "Mua cà phê",
    included_in_reports: true,
  },
  createdAt: 1,
  sequence,
  state: "pending",
  attemptCount: 0,
  nextAttemptAt: null,
  leaseId: null,
  leaseExpiresAt: null,
  lastErrorCode: null,
  updatedAt: 1,
  ...overrides,
});

const render = (props) => renderToStaticMarkup(React.createElement(QuickAddQueueStatus, props));

test("renders owner-matched update/delete intents under the aggregate card", () => {
  const calls = { retry: 0, reload: 0, discard: [] };
  const rows = [
    row({ state: "pending", body: { ...row().body, note: "Chờ gửi" } }),
    row({ state: "sending", body: { ...row().body, note: "Đang gửi" } }),
    row({ state: "retryWait", body: { ...row().body, note: "Thử lại" }, nextAttemptAt: 99 }),
    row({ state: "blockedAuth", body: { ...row().body, note: "Giữ phiên" } }),
    row({ state: "conflict", body: { ...row().body, note: "Xung đột" }, lastErrorCode: "VERSION_CONFLICT" }),
    row({
      state: "rejected",
      operation: "transaction.delete",
      targetId: "txn-bbbbbbbbbbbb",
      body: { expected_version: 4 },
      lastErrorCode: "422_VALIDATION",
    }),
    // Never rendered: terminal success/abandon, foreign owner, applied create.
    row({ state: "applied", body: { ...row().body, note: "Đã áp dụng" } }),
    row({ state: "cancelled", targetId: "txn-cccccccccccc", body: { expected_version: 5 } }),
    row({ ownerId: "owner-b", state: "pending", body: { ...row().body, note: "Của người khác" } }),
    row({ operation: "transaction.create", targetId: null, state: "applied", body: { ...row().body, note: "Tạo mới" } }),
  ];

  const html = render({
    snapshot: snapshot({ pending: 4, blockedAuth: 1, conflict: 1, rejected: 1 }),
    onRetry: () => { calls.retry += 1; },
    rows,
    onReloadServer: () => { calls.reload += 1; },
    onDiscard: (rowId) => { calls.discard.push(rowId); },
  });

  // Existing aggregate counts and copy stay intact.
  assert.match(html, /Hàng đợi Quick Add/);
  assert.match(html, /4 giao dịch đang chờ đồng bộ/);
  assert.match(html, /1 giao dịch đang giữ vì phiên đăng nhập đã thay đổi/);
  assert.match(html, /1 giao dịch bị máy chủ báo xung đột/);
  assert.match(html, /1 giao dịch bị máy chủ từ chối/);

  // Human-readable action and safe target hint.
  assert.equal(html.match(/Sửa giao dịch/g)?.length, 5, "five waiting/terminal updates");
  assert.equal(html.match(/Xóa giao dịch/g)?.length, 1, "one rejected delete");
  assert.match(html, /Ghi chú: Chờ gửi/);
  assert.match(html, /Ghi chú: Đang gửi/);
  assert.match(html, /Ghi chú: Thử lại/);
  assert.match(html, /Ghi chú: Giữ phiên/);
  assert.match(html, /Ghi chú: Xung đột/);
  assert.match(html, /Mã giao dịch: txn-bbbbbbbb…/);

  // Distinct state copy for every rendered state.
  assert.match(html, /Đang chờ gửi/);
  assert.match(html, /Đang gửi/);
  assert.match(html, /Sẽ thử lại/);
  assert.match(html, /Tạm giữ do phiên đăng nhập thay đổi/);
  assert.match(html, /Xung đột phiên bản/);
  assert.match(html, /Máy chủ từ chối/);

  // Generic terminal wording, never the server error body/code.
  assert.match(html, /Giao dịch trên máy chủ đã thay đổi/);
  assert.match(html, /không được máy chủ chấp nhận/);
  assert.doesNotMatch(html, /VERSION_CONFLICT/);
  assert.doesNotMatch(html, /422_VALIDATION/);
  assert.doesNotMatch(html, /expected_version/);

  // Only terminal conflict/rejection offers the two explicit actions.
  assert.equal(html.match(/<button[^>]*>Tải sổ mới<\/button>/g)?.length, 2);
  assert.equal(html.match(/<button[^>]*>Bỏ yêu cầu<\/button>/g)?.length, 2);
  assert.equal(html.match(/<button[^>]*>Thử đồng bộ<\/button>/g)?.length, 1, "only the aggregate retry remains");

  // Excluded rows are absent; rendering never fires a callback or a retry.
  assert.doesNotMatch(html, /Đã áp dụng/);
  assert.doesNotMatch(html, /Của người khác/);
  assert.doesNotMatch(html, /Tạo mới/);
  assert.equal(calls.retry, 0);
  assert.equal(calls.reload, 0);
  assert.deepEqual(calls.discard, []);
});

test("keeps the aggregate-only card when no rows are supplied", () => {
  const html = render({
    snapshot: snapshot({ pending: 2 }),
    onRetry: () => undefined,
  });
  assert.match(html, /Hàng đợi Quick Add/);
  assert.match(html, /2 giao dịch đang chờ đồng bộ/);
  assert.match(html, /Thử đồng bộ/);
  assert.doesNotMatch(html, /Sửa giao dịch/);
  assert.doesNotMatch(html, /Xóa giao dịch/);
  assert.doesNotMatch(html, /Tải sổ mới/);
  assert.doesNotMatch(html, /Bỏ yêu cầu/);
});

test("still hides the card when there is nothing to report", () => {
  assert.equal(render({ snapshot: snapshot(), onRetry: () => undefined }), "");
  assert.equal(render({ snapshot: snapshot(), onRetry: () => undefined, rows: [] }), "");
});

test("falls back to a safe amount or generic hint for malformed bodies", () => {
  const rows = [
    row({ state: "pending", body: { ...row().body, note: "   ", amount: 125000 } }),
    row({ state: "sending", body: {} }),
    row({ state: "retryWait", operation: "transaction.delete", targetId: null, body: {} }),
  ];
  const html = render({
    snapshot: snapshot({ pending: 3 }),
    onRetry: () => undefined,
    rows,
  });
  assert.equal(html.match(/Ghi chú:/g), null, "no empty note hint");
  assert.match(html, /Số tiền: 125\.000 đ/);
  assert.match(html, /Giao dịch trên máy chủ/);
  assert.match(html, /Mã giao dịch: không xác định/);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test("terminal actions are inert callbacks wired to the row, never background work", async () => {
  const source = await readFile(componentPath, "utf8");
  assert.match(source, /onReloadServer\?\.\(\)/, "reload is an explicit callback");
  assert.match(source, /onDiscard\?\.\(row\.rowId\)/, "discard reports the exact row id");
  assert.doesNotMatch(source, /fetch\(|openOfflineOutbox|enqueueMutation|retryNow/);
});

test("only an owner-matched never-sent create offers explicit cancellation", () => {
  const unsent = row({ operation: "transaction.create", targetId: null, body: { type: "expense", amount: 18000, note: "Chưa gửi" } });
  const html = render({
    snapshot: snapshot({ pending: 3 }),
    onRetry: () => undefined,
    rows: [
      unsent,
      row({ operation: "transaction.create", targetId: null, state: "blockedAuth", body: { note: "Giữ chưa gửi" } }),
      row({ operation: "transaction.create", targetId: null, state: "retryWait", attemptCount: 1, body: { note: "Đã thử gửi" } }),
      row({ operation: "transaction.create", targetId: null, state: "sending", attemptCount: 1, leaseId: "lease", body: { note: "Đang gửi" } }),
      row({ operation: "transaction.create", targetId: null, state: "pending", leaseExpiresAt: 99, body: { note: "Có hạn thuê" } }),
      row({ operation: "transaction.create", targetId: null, state: "conflict", attemptCount: 1, body: { note: "Tạo lỗi" } }),
      row({ operation: "transaction.create", targetId: null, ownerId: "owner-b", body: { note: "Khác chủ" } }),
    ],
    onCancelUnsentCreate: () => undefined,
  });
  assert.match(html, /Ghi chú: Chưa gửi/);
  assert.match(html, /Ghi chú: Giữ chưa gửi/);
  assert.match(html, /Ghi chú: Đã thử gửi/);
  assert.match(html, /Ghi chú: Đang gửi/);
  assert.doesNotMatch(html, /Khác chủ/);
  assert.match(html, /Tạo lỗi/);
  assert.equal(html.match(/<button[^>]*>Bỏ giao dịch chưa gửi<\/button>/g)?.length, 2);
});

test("terminal ordinary create remains visible for joined discard recovery", () => {
  const html = render({
    snapshot: snapshot({ rejected: 1 }),
    rows: [row({ operation: "transaction.create", targetId: null, state: "rejected", attemptCount: 1, body: { type: "expense", amount: 18000, note: "Tạo lỗi" } })],
    onRetry: () => undefined,
    onDiscard: () => undefined,
  });
  assert.match(html, /Ghi chú: Tạo lỗi/);
  assert.match(html, /Bỏ yêu cầu/);
});

test("attempted client-ID create offers a dependent delete request in the queue", () => {
  const clientId = "11111111-1111-4111-8111-111111111111";
  const parent = row({ operation: "transaction.create", targetId: null, state: "retryWait", attemptCount: 1, body: { type: "expense", amount: 18000, id: clientId } });
  const html = render({ snapshot: snapshot({ pending: 1 }), rows: [parent], onRetry: () => undefined, onQueueDeleteAfterCreate: () => undefined });
  assert.match(html, /Yêu cầu xóa sau đồng bộ/);
  const alreadyQueued = render({ snapshot: snapshot({ pending: 2 }), rows: [parent, row({ operation: "transaction.delete", rowId: "child", targetId: clientId, body: { expected_version: 1 } })], onRetry: () => undefined, onQueueDeleteAfterCreate: () => undefined });
  assert.doesNotMatch(alreadyQueued, /Yêu cầu xóa sau đồng bộ/);
});

test.after(async () => {
  await server.close();
});
