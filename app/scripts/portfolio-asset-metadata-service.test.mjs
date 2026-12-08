import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused web-adapter contract for the owner-authenticated portfolio asset
 * metadata pair documented in docs/design/pages/portfolio/README.md:
 *
 *   PATCH  /api/v1/portfolio/assets/{id}
 *   DELETE /api/v1/portfolio/assets/{id}
 *
 * The PATCH body carries only symbol/name. DELETE must send no body and treat
 * HTTP 204 as success. Both calls read the stored owner token at call time,
 * encode the asset id and propagate server conflicts (409) unchanged so the
 * panel can keep the card and show a useful message.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-metadata",
  name: "Metadata Owner",
  email: "metadata@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "metadata-session-initial";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-metadata", refreshExpiresAt: "2027-06-01T00:00:00Z" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const updatedAsset = {
  id: "asset-1",
  owner_id: owner.id,
  symbol: "SJC",
  name: "Vàng nhẫn 9999",
  version: 4,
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
  const response = nextResponse ?? { status: 200, data: updatedAsset };
  nextResponse = null;
  if (response.empty) return new Response(null, { status: response.status });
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

const { updatePortfolioAsset, deletePortfolioAsset } = await server.ssrLoadModule("/src/services/portfolio.ts");

const resetCalls = () => {
  calls.length = 0;
  nextResponse = null;
};

test("PATCH sends only symbol/name to the asset metadata route with the owner bearer", async () => {
  sessionToken = "metadata-patch-token";
  resetCalls();

  const result = await updatePortfolioAsset("asset-1", { symbol: "SJC", name: "Vàng nhẫn 9999" });

  assert.deepEqual(result, updatedAsset);
  assert.equal(calls.length, 1, "metadata update must issue exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset-1");
  assert.equal(call.method, "PATCH");
  assert.deepEqual(JSON.parse(call.body), { symbol: "SJC", name: "Vàng nhẫn 9999" });
  assert.equal(call.headers.get("Authorization"), "Bearer metadata-patch-token");
  assert.match(call.headers.get("Content-Type") ?? "", /application\/json/);
});

test("DELETE targets the same asset route, sends no body and accepts an empty 204", async () => {
  sessionToken = "metadata-delete-token";
  resetCalls();
  nextResponse = { status: 204, empty: true };

  const result = await deletePortfolioAsset("asset-1");

  assert.equal(result, null, "204 with an empty body resolves to null");
  assert.equal(calls.length, 1, "delete must issue exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset-1");
  assert.equal(call.method, "DELETE");
  assert.equal(call.body, undefined, "delete must not send a JSON body");
  assert.equal(call.headers.get("Authorization"), "Bearer metadata-delete-token");
});

test("both calls URL-encode the asset id", async () => {
  resetCalls();

  await updatePortfolioAsset("asset/with space", { name: "Tên mới" });
  nextResponse = { status: 204, empty: true };
  await deletePortfolioAsset("asset/with space");

  assert.deepEqual(
    calls.map(call => `${call.method} ${call.url}`),
    [
      "PATCH /api/v1/portfolio/assets/asset%2Fwith%20space",
      "DELETE /api/v1/portfolio/assets/asset%2Fwith%20space",
    ],
  );
});

test("each call reads the owner token current at call time", async () => {
  for (const [index, scenario] of [
    { name: "PATCH", call: () => updatePortfolioAsset("asset-1", { symbol: "AAA" }) },
    { name: "DELETE", call: () => { nextResponse = { status: 204, empty: true }; return deletePortfolioAsset("asset-1"); } },
  ].entries()) {
    sessionToken = `metadata-session-rotated-${index}`;
    resetCalls();

    await scenario.call();

    assert.equal(calls.length, 1, `${scenario.name} must send one request`);
    assert.equal(calls[0].headers.get("Authorization"), `Bearer metadata-session-rotated-${index}`, `${scenario.name} must use the session token rotated before that call`);
  }
});

test("a 409 duplicate symbol propagates without retry or silent rewrite", async () => {
  const conflict = {
    code: "PORTFOLIO_ASSET_CONFLICT",
    title: "Conflict",
    detail: "Mã tài sản đã tồn tại trong danh mục.",
  };
  resetCalls();
  nextResponse = { status: 409, data: conflict };

  await assert.rejects(
    () => updatePortfolioAsset("asset-1", { symbol: "SJC" }),
    error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "HTTP_ERROR");
      assert.deepEqual(error.payload, conflict);
      assert.match(error.message, /Mã tài sản đã tồn tại/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "a conflict must not be retried");
});

test("a 409 delete refusal propagates with its trade-history detail", async () => {
  const conflict = {
    code: "portfolio_asset_has_trades",
    title: "Conflict",
    detail: "Không thể xóa tài sản đã có giao dịch; hãy dùng giao dịch bù trừ.",
  };
  resetCalls();
  nextResponse = { status: 409, data: conflict };

  await assert.rejects(
    () => deletePortfolioAsset("asset-traded"),
    error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "HTTP_ERROR");
      assert.match(error.message, /Không thể xóa tài sản đã có giao dịch/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "a refused delete must not be retried");
});

console.log("Portfolio asset metadata contract passed: PATCH is body-scoped, DELETE is bodyless and 204-safe, both are owner-authenticated and 409-safe.");
