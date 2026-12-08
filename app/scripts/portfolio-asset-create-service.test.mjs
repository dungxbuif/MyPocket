import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused web-adapter contract for catalog-first asset creation:
 *
 *   GET  /api/v1/portfolio/catalog-config
 *   POST /api/v1/portfolio/assets
 *
 * The create body carries exactly the trimmed `symbol`, `name` and catalog
 * `unit_label`; manual pricing is the default so no product identity is sent.
 * The caller owns the stable `Idempotency-Key` and reuses it with the exact
 * same body after an ambiguous attempt. The adapter never generates, rotates
 * or retries the key on its own.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-asset-create",
  name: "Asset Create Owner",
  email: "asset-create@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "asset-create-initial";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-asset-create", refreshExpiresAt: "2027-06-01T00:00:00Z" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const createdAsset = {
  id: "asset-new",
  owner_id: owner.id,
  symbol: "SJC",
  name: "Vàng nhẫn 9999",
  unit_label: "chỉ",
  unit_confirmed: true,
  price_mode: "manual",
  version: 1,
};

const calls = [];
let nextResponse = null;

globalThis.fetch = async (url, options = {}) => {
  const headers = new Headers(options.headers);
  calls.push({
    url: String(url),
    method: (options.method ?? "GET").toUpperCase(),
    headers,
    body: typeof options.body === "string" ? options.body : undefined,
  });
  const response = nextResponse ?? { status: 201, data: createdAsset };
  nextResponse = null;
  return new Response(JSON.stringify(response.status >= 400 ? response.data : { data: response.data }), {
    status: response.status,
    headers: { "content-type": "application/json" },
  });
};

test.after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousLocalStorage;
  await server.close();
});

const { createPortfolioAsset } = await server.ssrLoadModule("/src/services/portfolio.ts");

const resetCalls = () => {
  calls.length = 0;
  nextResponse = null;
};

test("create sends exactly symbol/name/unit_label with the caller's stable key and current bearer", async () => {
  sessionToken = "asset-create-token";
  resetCalls();
  nextResponse = { status: 201, data: createdAsset };

  const result = await createPortfolioAsset({ symbol: "SJC", name: "Vàng nhẫn 9999", unit_label: "chỉ" }, "create-key-1");

  assert.deepEqual(result, createdAsset, "the created asset is returned unchanged");
  assert.equal(calls.length, 1, "create issues exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets");
  assert.equal(call.method, "POST");
  assert.deepEqual(JSON.parse(call.body), { symbol: "SJC", name: "Vàng nhẫn 9999", unit_label: "chỉ" }, "the body carries the catalog unit and no product identity");
  assert.equal(Object.hasOwn(JSON.parse(call.body), "product_id"), false, "manual pricing is the default");
  assert.equal(call.headers.get("Idempotency-Key"), "create-key-1", "the caller-provided key is sent verbatim");
  assert.equal(call.headers.get("Authorization"), "Bearer asset-create-token", "create is owner-authenticated");
  assert.match(call.headers.get("Content-Type") ?? "", /application\/json/);
});

test("ambiguous 5xx propagates unchanged so the caller can replay the exact body/key", async () => {
  resetCalls();
  nextResponse = { status: 503, data: { code: "UNAVAILABLE", title: "Unavailable", detail: "Máy chủ tạm thời không phản hồi." } };

  await assert.rejects(
    () => createPortfolioAsset({ symbol: "SJC", name: "Vàng nhẫn 9999", unit_label: "chỉ" }, "create-key-retry"),
    error => {
      assert.equal(error.status, 503);
      assert.equal(error.code, "HTTP_ERROR");
      assert.match(error.message, /tạm thời/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "the adapter must not retry or rotate the key itself");
  assert.equal(calls[0].headers.get("Idempotency-Key"), "create-key-retry");
});

test("the same frozen body and key can be replayed verbatim after an ambiguous failure", async () => {
  resetCalls();
  nextResponse = { status: 503, data: { detail: "Hết thời gian chờ." } };
  const body = { symbol: "SJC", name: "Vàng nhẫn 9999", unit_label: "lượng" };
  await assert.rejects(() => createPortfolioAsset(body, "frozen-create-key"));

  nextResponse = { status: 201, data: createdAsset };
  await createPortfolioAsset(body, "frozen-create-key");

  assert.equal(calls.length, 2, "the caller makes both attempts; the adapter adds no hidden retry");
  assert.equal(calls[0].body, calls[1].body, "the retry sends the exact same canonical body");
  assert.equal(calls[0].headers.get("Idempotency-Key"), calls[1].headers.get("Idempotency-Key"), "the retry reuses the same key");
  assert.equal(calls[1].headers.get("Idempotency-Key"), "frozen-create-key");
});

test("a definitive 409 propagates its duplicate-symbol problem without being treated as success", async () => {
  const conflict = {
    code: "PORTFOLIO_ASSET_CONFLICT",
    title: "Conflict",
    detail: "Mã tài sản đã tồn tại trong danh mục.",
  };
  resetCalls();
  nextResponse = { status: 409, data: conflict };

  await assert.rejects(
    () => createPortfolioAsset({ symbol: "SJC", name: "Vàng nhẫn 9999", unit_label: "chỉ" }, "create-key-conflict"),
    error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "HTTP_ERROR");
      assert.deepEqual(error.payload, conflict);
      assert.match(error.message, /đã tồn tại/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "a conflict must not be retried by the adapter");
});

test("each create reads the session token current at call time", async () => {
  for (const [index, key] of ["create-rotate-0", "create-rotate-1"].entries()) {
    sessionToken = `asset-create-rotated-${index}`;
    resetCalls();
    nextResponse = { status: 201, data: createdAsset };

    await createPortfolioAsset({ symbol: `S${index}`, name: "Tài sản", unit_label: "chỉ" }, key);

    assert.equal(calls.length, 1, "each create sends one request");
    assert.equal(calls[0].headers.get("Authorization"), `Bearer asset-create-rotated-${index}`, "the current session bearer is used");
  }
});

console.log("Portfolio asset-create adapter contract passed: exact catalog body, caller-owned idempotency key and conflict-safe propagation.");
