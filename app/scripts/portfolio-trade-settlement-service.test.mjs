import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused web-adapter contract for portfolio trade creation with optional
 * wallet settlement:
 *
 *   POST /api/v1/portfolio/assets/{id}/trades
 *
 * The adapter forwards the caller's exact body and stable `Idempotency-Key`.
 * A portfolio-only trade omits `settlement`; an opted-in trade carries the
 * backend settlement object verbatim. Zero fee means `fee_category_id` is
 * omitted by the caller and must never be invented by the adapter. The adapter
 * never generates, rotates or retries the key on its own.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-trade-settlement",
  name: "Trade Settlement Owner",
  email: "trade-settlement@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "trade-settlement-initial";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "2027-06-01T00:00:00Z", refreshToken: "refresh-trade-settlement", refreshExpiresAt: "2027-06-01T00:00:00Z" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const trade = {
  id: "trade-settlement-1",
  owner_id: owner.id,
  asset_id: "asset-1",
  side: "buy",
  quantity: "1.5",
  unit_price: 100000,
  fee: 2500,
  occurred_at: "2026-12-06T05:00:00Z",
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
  const response = nextResponse ?? { status: 201, data: trade };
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

const { createPortfolioTrade } = await server.ssrLoadModule("/src/services/portfolio.ts");

const resetCalls = () => {
  calls.length = 0;
  nextResponse = null;
};

const portfolioOnlyBody = {
  side: "buy",
  quantity: "1.5",
  unit_price: 100000,
  fee: 2500,
  occurred_at: "2026-12-06T05:00:00.000Z",
};

const settledBody = {
  ...portfolioOnlyBody,
  settlement: {
    wallet_id: "wallet-cash",
    principal_category_id: "category-buy",
    principal_included_in_reports: true,
    fee_category_id: "category-fee",
    fee_included_in_reports: false,
  },
};

test("portfolio-only trade sends no settlement and carries the caller's stable key", async () => {
  sessionToken = "trade-settlement-token";
  resetCalls();
  nextResponse = { status: 201, data: trade };

  const result = await createPortfolioTrade("asset-1", portfolioOnlyBody, "trade-key-1");

  assert.deepEqual(result, trade, "the created trade is returned unchanged");
  assert.equal(calls.length, 1, "trade create issues exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset-1/trades");
  assert.equal(call.method, "POST");
  const body = JSON.parse(call.body);
  assert.deepEqual(body, portfolioOnlyBody, "the portfolio-only body is forwarded verbatim");
  assert.equal(Object.hasOwn(body, "settlement"), false, "settlement is omitted unless the caller opts in");
  assert.equal(call.headers.get("Idempotency-Key"), "trade-key-1", "the caller-provided key is sent verbatim");
  assert.equal(call.headers.get("Authorization"), "Bearer trade-settlement-token", "trade create is owner-authenticated");
  assert.match(call.headers.get("Content-Type") ?? "", /application\/json/);
});

test("opted-in trade sends the exact backend settlement object including fee identity", async () => {
  resetCalls();
  nextResponse = { status: 201, data: trade };

  await createPortfolioTrade("asset-1", settledBody, "trade-key-settled");

  assert.equal(calls.length, 1, "one request");
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body, settledBody, "the entire body, including settlement, is forwarded verbatim");
  assert.deepEqual(body.settlement, {
    wallet_id: "wallet-cash",
    principal_category_id: "category-buy",
    principal_included_in_reports: true,
    fee_category_id: "category-fee",
    fee_included_in_reports: false,
  });
  assert.equal(calls[0].headers.get("Idempotency-Key"), "trade-key-settled");
});

test("zero-fee settlement omits fee_category_id and the adapter never invents it", async () => {
  const zeroFeeBody = {
    ...portfolioOnlyBody,
    fee: 0,
    settlement: {
      wallet_id: "wallet-cash",
      principal_category_id: "category-sell",
      principal_included_in_reports: false,
      fee_included_in_reports: true,
    },
  };
  resetCalls();
  nextResponse = { status: 201, data: { ...trade, fee: 0 } };

  await createPortfolioTrade("asset-1", zeroFeeBody, "trade-key-zero-fee");

  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body, zeroFeeBody, "the exact zero-fee body is forwarded");
  assert.equal(Object.hasOwn(body.settlement, "fee_category_id"), false, "fee_category_id stays absent at zero fee");
  assert.equal(body.settlement.fee_included_in_reports, true, "the zero-fee report flag is still sent");
});

test("ambiguous 5xx propagates unchanged so the caller can replay the exact body/key", async () => {
  resetCalls();
  nextResponse = { status: 503, data: { code: "UNAVAILABLE", title: "Unavailable", detail: "Máy chủ tạm thời không phản hồi." } };

  await assert.rejects(
    () => createPortfolioTrade("asset-1", settledBody, "trade-key-retry"),
    error => {
      assert.equal(error.status, 503);
      assert.equal(error.code, "HTTP_ERROR");
      assert.match(error.message, /tạm thời/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "the adapter must not retry or rotate the key itself");
  assert.equal(calls[0].headers.get("Idempotency-Key"), "trade-key-retry");
});

test("the same frozen settlement body and key can be replayed verbatim after an ambiguous failure", async () => {
  resetCalls();
  nextResponse = { status: 502, data: { detail: "Cổng nối bị ngắt." } };
  await assert.rejects(() => createPortfolioTrade("asset-1", settledBody, "frozen-trade-key"));

  nextResponse = { status: 201, data: trade };
  await createPortfolioTrade("asset-1", settledBody, "frozen-trade-key");

  assert.equal(calls.length, 2, "the caller makes both attempts; the adapter adds no hidden retry");
  assert.equal(calls[0].body, calls[1].body, "the retry sends the exact same canonical body including settlement");
  assert.equal(calls[0].headers.get("Idempotency-Key"), calls[1].headers.get("Idempotency-Key"), "the retry reuses the same key");
  assert.equal(calls[1].headers.get("Idempotency-Key"), "frozen-trade-key");
});

test("a definitive 409 propagates its refusal without being treated as success", async () => {
  const conflict = {
    code: "PORTFOLIO_INSUFFICIENT_QUANTITY",
    title: "Conflict",
    detail: "Không thể bán vượt quá khối lượng đang nắm giữ.",
  };
  resetCalls();
  nextResponse = { status: 409, data: conflict };

  await assert.rejects(
    () => createPortfolioTrade("asset-1", { ...settledBody, side: "sell" }, "trade-key-conflict"),
    error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "HTTP_ERROR");
      assert.deepEqual(error.payload, conflict);
      assert.match(error.message, /vượt quá khối lượng/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "a conflict must not be retried by the adapter");
});

test("each trade create reads the session token current at call time", async () => {
  for (const [index, key] of ["trade-rotate-0", "trade-rotate-1"].entries()) {
    sessionToken = `trade-settlement-rotated-${index}`;
    resetCalls();
    nextResponse = { status: 201, data: trade };

    await createPortfolioTrade("asset-1", portfolioOnlyBody, key);

    assert.equal(calls.length, 1, "each create sends one request");
    assert.equal(calls[0].headers.get("Authorization"), `Bearer trade-settlement-rotated-${index}`, "the current session bearer is used");
  }
});

console.log("Portfolio trade-settlement adapter contract passed: exact bodies, zero-fee omission, caller-owned key and conflict-safe propagation.");
