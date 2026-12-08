import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Regression for docs/work/bugs/WEB-PORTFOLIO-AUTH-20261208.md:
 * after a fixture login, /account/portfolio returned `thiếu Authorization`
 * because every portfolio service call omitted apiRequest's third token
 * argument. The portfolio API is owner-authenticated, so each call must read
 * the current session token at call time and send `Authorization: Bearer ...`.
 *
 * The transport is stubbed; endpoint, method and payload assertions keep the
 * six documented contracts unchanged while the auth assertions fail until the
 * service is fixed.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-portfolio",
  name: "Portfolio Owner",
  email: "portfolio@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "portfolio-session-initial";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "", refreshToken: "", refreshExpiresAt: "" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const asset = { id: "asset-1", owner_id: owner.id, symbol: "VNM", name: "Vinamilk" };
const trade = {
  id: "trade-1",
  owner_id: owner.id,
  asset_id: asset.id,
  side: "buy",
  quantity: "1.5",
  unit_price: 100000,
  fee: 500,
  occurred_at: "2026-12-08T00:00:00Z",
  note: "fixture buy",
};
const tradeInput = {
  side: "buy",
  quantity: "1.5",
  unit_price: 100000,
  fee: 500,
  occurred_at: "2026-12-08T00:00:00Z",
  note: "fixture buy",
};

const calls = [];
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  const method = (options.method ?? "GET").toUpperCase();
  let data = [];
  if (String(url).endsWith("/portfolio/summary")) {
    data = { assets: [asset], positions: [], trades: [], total_cost_basis: 0 };
  } else if (method === "POST" && String(url).endsWith("/portfolio/assets")) {
    data = asset;
  } else if (method === "PATCH") {
    data = { ...asset, latest_price: 123456 };
  } else if (method === "POST" && String(url).endsWith("/trades")) {
    data = trade;
  }
  return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
};

test.after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousLocalStorage;
  await server.close();
});

const {
  fetchPortfolioSummary,
  fetchPortfolioAssets,
  createPortfolioAsset,
  updatePortfolioPrice,
  createPortfolioTrade,
  fetchPortfolioTrades,
} = await server.ssrLoadModule("/src/services/portfolio.ts");

const scenarios = [
  {
    name: "summary",
    call: () => fetchPortfolioSummary(),
    url: "/api/v1/portfolio/summary",
    method: "GET",
    body: undefined,
  },
  {
    name: "assets",
    call: () => fetchPortfolioAssets(),
    url: "/api/v1/portfolio/assets",
    method: "GET",
    body: undefined,
  },
  {
    name: "create asset",
    call: () => createPortfolioAsset({ symbol: "VNM", name: "Vinamilk" }),
    url: "/api/v1/portfolio/assets",
    method: "POST",
    body: { symbol: "VNM", name: "Vinamilk" },
  },
  {
    name: "update price",
    call: () => updatePortfolioPrice("asset-1", 123456),
    url: "/api/v1/portfolio/assets/asset-1/price",
    method: "PATCH",
    body: { latest_price: 123456 },
  },
  {
    name: "create trade",
    call: () => createPortfolioTrade("asset-1", tradeInput),
    url: "/api/v1/portfolio/assets/asset-1/trades",
    method: "POST",
    body: tradeInput,
  },
  {
    name: "trades",
    call: () => fetchPortfolioTrades("asset-1"),
    url: "/api/v1/portfolio/assets/asset-1/trades",
    method: "GET",
    body: undefined,
  },
];

test("all six portfolio calls send the active session Bearer token", async () => {
  sessionToken = "portfolio-session-initial";
  calls.length = 0;

  for (const scenario of scenarios) {
    await scenario.call();
  }

  assert.equal(calls.length, scenarios.length, "every portfolio service call must reach the API exactly once");

  scenarios.forEach((scenario, index) => {
    const { url, options } = calls[index];
    assert.equal(url, scenario.url, `${scenario.name} endpoint must stay unchanged`);
    assert.equal((options.method ?? "GET").toUpperCase(), scenario.method, `${scenario.name} method must stay unchanged`);
    assert.deepEqual(
      scenario.body === undefined ? undefined : JSON.parse(options.body),
      scenario.body,
      `${scenario.name} payload must stay unchanged`,
    );
    assert.equal(
      options.headers.get("Authorization"),
      "Bearer portfolio-session-initial",
      `${scenario.name} must forward the active session token, not omit Authorization`,
    );
  });
});

test("each portfolio call reads the token current at call time", async () => {
  for (const [index, scenario] of scenarios.entries()) {
    sessionToken = `portfolio-session-rotated-${index}`;
    calls.length = 0;

    await scenario.call();

    assert.equal(calls.length, 1, `${scenario.name} must send one request`);
    assert.equal(
      calls[0].options.headers.get("Authorization"),
      `Bearer portfolio-session-rotated-${index}`,
      `${scenario.name} must use the session token rotated before that call`,
    );
  }
});

console.log("Portfolio auth contract passed: all six owner-authenticated calls carry the current session Bearer token.");
