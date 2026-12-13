import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { createServer } from "vite";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Focused contract tests for the web API-key client and panel
 * (app/src/services/apiKeys.ts, app/src/atomic/organisms/ApiKeysPanel.tsx)
 * against the documented /api/v1/api-keys backend handler, with a stubbed
 * transport. Covers the one-time-secret memory-only policy and the
 * ambiguous-create (non-idempotent) policy.
 * Top-level setup stays live until every test has run.
 */

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;
const previousSessionStorage = globalThis.sessionStorage;

let storedSession = { token: "owner-a-token", sessionInstanceID: "sess-owner-a", user: { id: "owner-a", name: "A", email: "a@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
const storageWrites = [];

globalThis.localStorage = {
  getItem: () => JSON.stringify(storedSession),
  setItem: (_key, value) => { storageWrites.push(String(value)); },
  removeItem: () => {},
};
globalThis.sessionStorage = {
  getItem: () => null,
  setItem: (_key, value) => { storageWrites.push(String(value)); },
  removeItem: () => {},
};

const calls = [];
let responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });

globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  return responder();
};

test.after(() => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousLocalStorage;
  globalThis.sessionStorage = previousSessionStorage;
});

const api = await server.ssrLoadModule("/src/services/apiKeys.ts");
const panel = await server.ssrLoadModule("/src/atomic/organisms/ApiKeysPanel.tsx");
const { ApiError } = await server.ssrLoadModule("/src/services/api.ts");

const baseKey = {
  id: "key-1",
  owner_id: "owner-a",
  name: "Tích hợp báo cáo",
  scopes: [],
  expires_at: null,
  revoked_at: null,
  last_used_at: null,
  created_at: "2026-12-08T09:00:00Z",
  updated_at: "2026-12-08T09:00:00Z",
};

const revokedKey = { ...baseKey, id: "key-revoked", revoked_at: "2026-12-08T10:00:00Z" };
const expiringKey = { ...baseKey, id: "key-expiring", expires_at: "2099-01-01T00:00:00Z" };

function resetCalls() {
  calls.length = 0;
}

test("list calls the owner-scoped api-keys path and active filtering drops revoked metadata", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: [baseKey, revokedKey, expiringKey] }), { status: 200, headers: { "content-type": "application/json" } });
  const loaded = await api.fetchAPIKeys();
  assert.equal(calls[0].url, "/api/v1/api-keys");
  assert.equal(calls[0].options.method, undefined);
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.deepEqual(api.activeAPIKeys(loaded).map(key => key.id), ["key-1", "key-expiring"], "revoked rows never show in the active list");
});

test("create posts only the trimmed name with no Idempotency-Key and returns the one-time secret", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: { id: "key-new", name: "Bảng điều khiển", scopes: [], secret: "mpk_example.verylongsecretvalue1234567890" } }), { status: 201, headers: { "content-type": "application/json" } });
  const created = await api.createAPIKey("  Bảng điều khiển  ");
  assert.equal(calls[0].url, "/api/v1/api-keys");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), { name: "Bảng điều khiển" }, "no scopes and no expiry are sent, like the native create");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), null, "the backend create has no replay contract; a key must never be sent");
  assert.equal(created.id, "key-new");
  assert.equal(created.secret, "mpk_example.verylongsecretvalue1234567890");
});

test("name validation mirrors the backend ErrAPIKeyNameInvalid rule", () => {
  assert.equal(api.parseAPIKeyName("  Tích hợp  "), "Tích hợp");
  assert.equal(api.parseAPIKeyName("   "), null);
  assert.equal(api.parseAPIKeyName(""), null);
  assert.equal(api.parseAPIKeyName("k".repeat(80)), "k".repeat(80));
  assert.equal(api.parseAPIKeyName("k".repeat(81)), null);
});

test("revoke deletes the encoded id and treats 204 as success; 404 fails loudly", async () => {
  resetCalls();
  responder = () => new Response(null, { status: 204 });
  await api.revokeAPIKey("key extra 9");
  assert.equal(calls[0].url, "/api/v1/api-keys/key%20extra%209");
  assert.equal(calls[0].options.method, "DELETE");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");

  responder = () => new Response(JSON.stringify({ title: "Not Found", status: 404, detail: "gone", code: "api_key_not_found" }), { status: 404, headers: { "content-type": "application/problem+json" } });
  await assert.rejects(() => api.revokeAPIKey("key-1"), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 404);
    return true;
  });
});

test("ambiguous create detection: NETWORK failures only; HTTP answers are not ambiguous", async () => {
  resetCalls();
  responder = () => { throw new TypeError("network timeout after commit"); };
  await assert.rejects(
    () => api.createAPIKey("Bảng điều khiển"),
    error => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "NETWORK");
      assert.equal(error.status, 0);
      assert.equal(api.isAmbiguousCreateFailure(error), true, "no-response failures are ambiguous: the key may or may not exist");
      return true;
    },
    "the timeout surfaces as a network failure, never a fake success",
  );
  assert.equal(calls.filter(call => call.url === "/api/v1/api-keys" && call.options.method === "POST").length, 1, "exactly one create attempt: no automatic retry exists");

  responder = () => new Response(JSON.stringify({ title: "Bad Request", status: 400, detail: "cấu hình API key không hợp lệ", code: "api_key_invalid" }), { status: 400, headers: { "content-type": "application/problem+json" } });
  await assert.rejects(
    () => api.createAPIKey("x".repeat(81)),
    error => {
      assert.equal(api.isAmbiguousCreateFailure(error), false, "a server-rejected create is confirmed not to exist");
      return true;
    },
  );
  assert.equal(api.isAmbiguousCreateFailure(new Error("Không phải lỗi API")), false);
  assert.equal(api.isAmbiguousCreateFailure(new ApiError("UNAUTHORIZED", 401, "đăng nhập", null)), false);
});

test("expired detection follows expires_at against now", () => {
  const expired = { expires_at: "2020-01-01T00:00:00Z" };
  const future = { expires_at: "2099-01-01T00:00:00Z" };
  const none = { expires_at: null };
  assert.equal(api.isAPIKeyExpired(expired), true);
  assert.equal(api.isAPIKeyExpired(future), false);
  assert.equal(api.isAPIKeyExpired(none), false);
  assert.equal(api.isAPIKeyExpired(future, new Date("2100-01-01T00:00:00Z")), true);
});

test("owner switch: every call reads the currently stored session token", async () => {
  resetCalls();
  responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  await api.fetchAPIKeys();
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  storedSession = { token: "owner-b-token", sessionInstanceID: "sess-owner-b", user: { id: "owner-b", name: "B", email: "b@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
  await api.revokeAPIKey("key-1");
  assert.equal(calls[1].options.headers.get("Authorization"), "Bearer owner-b-token", "the next owner's request can never reuse the previous token");
});

test("the one-time secret is never written to any browser storage", async () => {
  resetCalls();
  storageWrites.length = 0;
  responder = () => {
    const call = calls[calls.length - 1];
    if (call.url === "/api/v1/api-keys" && call.options.method === "POST") {
      return new Response(JSON.stringify({ data: { id: "key-secret", name: "S", scopes: [], secret: "mpk_secret.secret-value-test-payload" } }), { status: 201, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ data: [baseKey] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const created = await api.createAPIKey("S");
  await api.fetchAPIKeys();
  for (const write of storageWrites) {
    assert.ok(!write.includes(created.secret), "no storage write may contain the secret");
    assert.ok(!write.includes("mpk_"), "no storage write may contain an API key prefix either");
  }
  assert.equal(storageWrites.length, 0, "the client itself performs no storage writes in this flow");
});

test("source guardrail: client and panel never touch storage, logs or console with the secret", () => {
  for (const file of ["../src/services/apiKeys.ts", "../src/atomic/organisms/ApiKeysPanel.tsx"]) {
    const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    assert.ok(!/localStorage|sessionStorage/.test(source), `${file} must not touch browser storage`);
    assert.ok(!/console\.(log|info|warn|error|debug)/.test(source), `${file} must not log anything`);
    assert.ok(!/document\.cookie/.test(source), `${file} must not write cookies`);
  }
});

// --- Rendered panel states (server render, no effects run) ---

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const noop = () => {};
const TIMEZONE = "Asia/Ho_Chi_Minh";
const SECRET = "mpk_example.abcd1234efgh5678ijkl9012";

test("masked one-time secret never appears in the DOM or accessibility tree", () => {
  const html = render(panel.ApiKeysSecretBlock, {
    secret: SECRET,
    revealed: false,
    copyMessage: "",
    copyError: "",
    onToggleReveal: noop,
    onCopy: noop,
  });
  assert.ok(!html.includes(SECRET), "the masked block must not contain the secret");
  assert.ok(!html.includes("mpk_"), "not even the key prefix may leak");
  assert.match(html, /••••••••••••/);
  assert.match(html, /Secret chỉ hiển thị một lần/);
  assert.match(html, /Hiện API key/);
  assert.match(html, /Sao chép API key/);
});

test("explicit reveal swaps the mask but keeps selection bounded to the copy action", () => {
  const html = render(panel.ApiKeysSecretBlock, {
    secret: SECRET,
    revealed: true,
    copyMessage: "Đã sao chép API key.",
    copyError: "",
    onToggleReveal: noop,
    onCopy: noop,
  });
  assert.ok(html.includes(SECRET), "the revealed value is the exact in-memory secret");
  assert.match(html, /select-none/, "revealed value disables ordinary text selection like the native control");
  assert.match(html, /Ẩn API key/);
  assert.match(html, /Đã sao chép API key\./);
  assert.match(html, /aria-pressed="true"/, "the reveal toggle is announced as a pressed state");
  assert.ok(!html.includes("••••••••••••"), "the placeholder is gone once revealed");
});

test("copy failure is surfaced, never silently treated as success", () => {
  const html = render(panel.ApiKeysSecretBlock, {
    secret: SECRET,
    revealed: false,
    copyMessage: "",
    copyError: "Không sao chép được API key.",
    onToggleReveal: noop,
    onCopy: noop,
  });
  assert.match(html, /Không sao chép được API key\./);
  assert.ok(!html.includes(SECRET));
});

test("key rows show full-access authority, optional expiry and a destructive revoke action", () => {
  const plain = render(panel.ApiKeyRowCard, { apiKey: baseKey, timezone: TIMEZONE, onRevoke: noop });
  assert.match(plain, /Tích hợp báo cáo/);
  assert.match(plain, /Toàn quyền tài khoản/);
  assert.ok(!plain.includes("Hết hạn"), "no expiry line without expires_at");
  assert.match(plain, /Thu hồi/);
  assert.match(plain, /aria-label="Thu hồi API key Tích hợp báo cáo"/);
  assert.match(plain, /bg-danger/, "revoke is the shared destructive button variant");

  const expiring = render(panel.ApiKeyRowCard, { apiKey: expiringKey, timezone: TIMEZONE, onRevoke: noop });
  assert.match(expiring, /Hết hạn 01\/01\/2099 07:00/);

  const expired = render(panel.ApiKeyRowCard, { apiKey: { ...baseKey, expires_at: "2020-01-01T00:00:00Z" }, timezone: TIMEZONE, onRevoke: noop });
  assert.match(expired, /Đã hết hạn/);
});

test("revoke confirmation repeats the native destructive copy and stays cancellable", () => {
  const html = render(panel.RevokeApiKeyConfirmModal, { apiKey: baseKey, busy: false, onCancel: noop, onConfirm: noop });
  assert.match(html, /Thu hồi API key\?/);
  assert.match(html, /Ứng dụng đang dùng key này \(ví dụ MCP\) sẽ mất quyền truy cập ngay và không khôi phục được\./);
  assert.match(html, /Hủy/);
  assert.match(html, />Thu hồi</);
  assert.match(html, /role="dialog"/);
});

test("create editor shows the name field and validation error without calling the API", () => {
  const html = render(panel.ApiKeysCreateEditor, { name: "", busy: false, error: "Nhập tên API key.", onNameChange: noop, onCancel: noop, onSubmit: noop });
  assert.match(html, /Tên key/);
  assert.match(html, /aria-label="Tên API key"/);
  assert.match(html, /Nhập tên API key\./);
  assert.match(html, /Tạo/);
  assert.match(html, /Hủy/);
});

test("full-access warning matches the native copy", () => {
  const html = render(panel.ApiKeysFullAccessWarning, {});
  assert.match(html, /API key có toàn quyền đọc và thay đổi dữ liệu tài khoản của bạn\. Chỉ chia sẻ với dịch vụ bạn tin tưởng\./);
});

test("the whole panel renders route-ready in its initial state: loading, no secret anywhere", () => {
  const html = render(panel.ApiKeysPanel, { ownerID: "owner-a" });
  assert.match(html, /API keys/);
  assert.match(html, /Đang tải API key…/);
  assert.match(html, /Tạo API key/);
  assert.match(html, /Làm mới/);
  assert.match(html, /API key có toàn quyền đọc và thay đổi dữ liệu tài khoản của bạn/, "full-access warning renders before any data");
  assert.ok(!html.includes("mpk_"), "no secret prefix may render before data exists");
  assert.ok(!html.includes("Secret chỉ hiển thị một lần"), "the one-time block appears only while a created secret exists");
  assert.ok(!html.includes("••••••••••••"));
});

test("ambiguous-create guidance copy explains revocation instead of claiming a secret", () => {
  const notice = panel.AMBIGUOUS_CREATE_NOTICE;
  assert.match(notice, /Không nhận được phản hồi sau khi tạo API key\./);
  assert.match(notice, /Không tự động thử lại/);
  assert.match(notice, /thu hồi key đó/);
  assert.ok(!notice.includes("mpk_"));
});

await server.close();
