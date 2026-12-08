import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused web-adapter contract for the native `Đơn vị và nguồn giá` surface:
 *
 *   GET   /api/v1/portfolio/catalog-config
 *   PATCH /api/v1/portfolio/assets/{id}/unit
 *   PATCH /api/v1/portfolio/assets/{id}/price-source
 *
 * The catalog is the only source of units and exact configured products. Both
 * writes are owner-authenticated and version-fenced, so the unit response must
 * carry the next asset version used by the price-source call. A manual source
 * must omit product identity; an automatic source must carry exactly one
 * product id. Server conflicts propagate unchanged and are never retried here.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-unit-source",
  name: "Unit Source Owner",
  email: "unit-source@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "unit-source-initial";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-unit-source", refreshExpiresAt: "2027-06-01T00:00:00Z" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const catalog = {
  asset_types: [{
    code: "gold",
    name: "Vàng",
    units: [
      { code: "chỉ", label: "Chỉ", automatic_pricing: true },
      { code: "lượng", label: "Lượng", automatic_pricing: true },
    ],
  }],
  products: [{
    id: "prod-chi",
    provider_key: "btmc",
    external_product_id: "SJC-CHI",
    name: "SJC 9999",
    kind: "gold",
    unit: "chỉ",
    currency: "VND",
    valuation_side: "buyback",
    enabled: true,
  }],
};

const unitAsset = {
  id: "asset/1",
  owner_id: owner.id,
  symbol: "SJC",
  name: "Vàng nhẫn 9999",
  unit_label: "lượng",
  unit_confirmed: true,
  price_mode: "manual",
  version: 4,
};

const automaticAsset = {
  ...unitAsset,
  price_mode: "automatic",
  market_product_id: "prod-chi",
  latest_price_source: "btmc:SJC-CHI",
  version: 5,
};

const manualAsset = {
  ...unitAsset,
  price_mode: "manual",
  market_product_id: null,
  latest_price_source: null,
  version: 6,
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
  const response = nextResponse ?? { status: 200, data: unitAsset };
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

const { fetchPortfolioCatalogConfig, updatePortfolioAssetUnit, updatePortfolioPriceSource } = await server.ssrLoadModule("/src/services/portfolio.ts");

const resetCalls = () => {
  calls.length = 0;
  nextResponse = null;
};

test("catalog config is typed, owner-authenticated and reads the current token at call time", async () => {
  sessionToken = "catalog-token";
  resetCalls();
  nextResponse = { status: 200, data: catalog };

  const result = await fetchPortfolioCatalogConfig();

  assert.deepEqual(result, catalog, "the nested asset types, units and exact products are preserved");
  assert.equal(calls.length, 1, "catalog fetch issues exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/catalog-config");
  assert.equal(call.method, "GET");
  assert.equal(call.body, undefined);
  assert.equal(call.headers.get("Authorization"), "Bearer catalog-token");
});

test("unit PATCH sends only expected_version/unit_label to the encoded asset route with the owner bearer", async () => {
  sessionToken = "unit-token";
  resetCalls();
  nextResponse = { status: 200, data: unitAsset };

  const result = await updatePortfolioAssetUnit("asset/1", { expected_version: 3, unit_label: "lượng" });

  assert.deepEqual(result, unitAsset, "the unit response carries the authoritative next asset version");
  assert.equal(result.version, 4);
  assert.equal(calls.length, 1, "unit update issues exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset%2F1/unit");
  assert.equal(call.method, "PATCH");
  assert.deepEqual(JSON.parse(call.body), { expected_version: 3, unit_label: "lượng" });
  assert.equal(call.headers.get("Authorization"), "Bearer unit-token");
  assert.match(call.headers.get("Content-Type") ?? "", /application\/json/);
});

test("manual price source omits product identity and uses the version returned by the unit write", async () => {
  sessionToken = "manual-source-token";
  resetCalls();
  nextResponse = { status: 200, data: manualAsset };

  const result = await updatePortfolioPriceSource("asset/1", { expected_version: 4, price_mode: "manual" });

  assert.deepEqual(result, manualAsset);
  assert.equal(calls.length, 1, "price-source update issues exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset%2F1/price-source");
  assert.equal(call.method, "PATCH");
  const body = JSON.parse(call.body);
  assert.deepEqual(body, { expected_version: 4, price_mode: "manual" });
  assert.equal(Object.hasOwn(body, "product_id"), false, "manual mode must not send a product id");
  assert.equal(call.headers.get("Authorization"), "Bearer manual-source-token");
});

test("automatic price source sends exactly one compatible product id and its bearer", async () => {
  sessionToken = "automatic-source-token";
  resetCalls();
  nextResponse = { status: 200, data: automaticAsset };

  const result = await updatePortfolioPriceSource("asset/1", { expected_version: 4, price_mode: "automatic", product_id: "prod-chi" });

  assert.deepEqual(result, automaticAsset);
  assert.equal(calls.length, 1, "price-source update issues exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset%2F1/price-source");
  assert.deepEqual(JSON.parse(call.body), { expected_version: 4, price_mode: "automatic", product_id: "prod-chi" });
  assert.equal(call.headers.get("Authorization"), "Bearer automatic-source-token");
});

test("each write reads the token rotated immediately before that call", async () => {
  for (const [index, scenario] of [
    { name: "unit", call: () => updatePortfolioAssetUnit("asset-1", { expected_version: 1, unit_label: "chỉ" }) },
    { name: "price-source", call: () => updatePortfolioPriceSource("asset-1", { expected_version: 2, price_mode: "manual" }) },
  ].entries()) {
    sessionToken = `unit-source-rotated-${index}`;
    resetCalls();

    await scenario.call();

    assert.equal(calls.length, 1, `${scenario.name} must send one request`);
    assert.equal(calls[0].headers.get("Authorization"), `Bearer unit-source-rotated-${index}`, `${scenario.name} must use the session token current at call time`);
  }
});

test("unit 409 conflict propagates its problem payload without retry", async () => {
  const conflict = {
    code: "PORTFOLIO_ASSET_UNIT_CONFLICT",
    title: "Conflict",
    detail: "Không thể đổi đơn vị đã xác nhận khi tài sản đã có giao dịch.",
  };
  resetCalls();
  nextResponse = { status: 409, data: conflict };

  await assert.rejects(
    () => updatePortfolioAssetUnit("asset-1", { expected_version: 3, unit_label: "lượng" }),
    error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "HTTP_ERROR");
      assert.deepEqual(error.payload, conflict);
      assert.match(error.message, /Không thể đổi đơn vị/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "a unit conflict must not be retried by the adapter");
});

test("price-source 409 conflict propagates unchanged so the caller can reload and retry with the current version", async () => {
  const conflict = {
    code: "PORTFOLIO_CORRECTION_CONFLICT",
    title: "Conflict",
    detail: "Dữ liệu danh mục đã thay đổi; hãy tải lại.",
  };
  resetCalls();
  nextResponse = { status: 409, data: conflict };

  await assert.rejects(
    () => updatePortfolioPriceSource("asset-1", { expected_version: 4, price_mode: "automatic", product_id: "prod-chi" }),
    error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "HTTP_ERROR");
      assert.deepEqual(error.payload, conflict);
      assert.match(error.message, /tải lại/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "a price-source conflict must not be retried by the adapter");
});

console.log("Portfolio unit/source adapter contract passed: catalog is typed, both writes are owner-authenticated, exact-body and conflict-safe.");
