import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

/**
 * Focused web-adapter contract for the owner-authenticated portfolio trade
 * correction pair documented in docs/guides/portfolio-ios.md:
 *
 *   POST /api/v1/portfolio/assets/{id}/trade-corrections/preview
 *   POST /api/v1/portfolio/assets/{id}/trade-corrections
 *
 * Both calls must send the same body to the same asset-scoped URL with the
 * owner token read at call time. Preview is read-only and therefore carries no
 * Idempotency-Key; commit must forward the caller's stable key verbatim and
 * never invent a new one. Server conflicts propagate unchanged.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-correction",
  name: "Correction Owner",
  email: "correction@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "correction-session-initial";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "", refreshToken: "", refreshExpiresAt: "" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const correctionInput = {
  source_trade_id: "trade-1",
  expected_asset_version: 7,
  operation: "replace",
  reason: "Sửa giá ghi nhận",
  replacement: {
    side: "buy",
    quantity: "1.5",
    unit_price: 100000,
    fee: 500,
    occurred_at: "2026-12-01T00:00:00Z",
    note: "corrected receipt",
  },
};

const correctionResult = {
  revision_id: "revision-1",
  asset_version: 8,
  before: { asset_id: "asset-1", quantity: "1.5", cost_basis: 150500, average_cost: 100333, realized_pnl: 0 },
  after: { asset_id: "asset-1", quantity: "1.5", cost_basis: 150000, average_cost: 100000, realized_pnl: 0 },
  affected_trade_ids: ["trade-later-1", "trade-later-2"],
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
  const response = nextResponse ?? { status: 200, body: { data: correctionResult } };
  nextResponse = null;
  return new Response(JSON.stringify(response.body), {
    status: response.status,
    headers: { "content-type": "application/json" },
  });
};

test.after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousLocalStorage;
  await server.close();
});

const { previewPortfolioTradeCorrection, commitPortfolioTradeCorrection } = await server.ssrLoadModule("/src/services/portfolio.ts");

const resetCalls = () => {
  calls.length = 0;
  nextResponse = null;
};

test("preview posts the exact correction body to the asset preview URL with the owner token and no idempotency key", async () => {
  sessionToken = "correction-preview-token";
  resetCalls();

  const result = await previewPortfolioTradeCorrection("asset-1", correctionInput);

  assert.deepEqual(result, correctionResult);
  assert.equal(calls.length, 1, "preview must issue exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset-1/trade-corrections/preview");
  assert.equal(call.method, "POST");
  assert.deepEqual(JSON.parse(call.body), correctionInput, "preview body must match the shared correction input exactly");
  assert.equal(call.headers.get("Authorization"), "Bearer correction-preview-token");
  assert.equal(call.headers.has("Idempotency-Key"), false, "preview is read-only and must never reserve an idempotency receipt");
});

test("commit reuses the same body and asset-scoped URL and sends the caller's stable key", async () => {
  sessionToken = "correction-commit-token";
  resetCalls();

  const result = await commitPortfolioTradeCorrection("asset-1", correctionInput, "correction-key-stable-1");

  assert.deepEqual(result, correctionResult);
  assert.equal(calls.length, 1, "commit must issue exactly one request");
  const [call] = calls;
  assert.equal(call.url, "/api/v1/portfolio/assets/asset-1/trade-corrections");
  assert.equal(call.method, "POST");
  assert.deepEqual(JSON.parse(call.body), correctionInput, "commit body must match the shared correction input exactly");
  assert.equal(call.headers.get("Authorization"), "Bearer correction-commit-token");
  assert.equal(call.headers.get("Idempotency-Key"), "correction-key-stable-1", "commit must forward the caller key verbatim");
});

test("preview and commit send the same body to the same asset-scoped base URL", async () => {
  resetCalls();

  await previewPortfolioTradeCorrection("asset/with space", correctionInput);
  await commitPortfolioTradeCorrection("asset/with space", correctionInput, "correction-key-shared");

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(call => JSON.parse(call.body)),
    [correctionInput, correctionInput],
    "both steps must use exactly the same reviewed body",
  );
  assert.equal(
    calls[0].url,
    "/api/v1/portfolio/assets/asset%2Fwith%20space/trade-corrections/preview",
    "preview path must encode the asset id",
  );
  assert.equal(
    calls[1].url,
    "/api/v1/portfolio/assets/asset%2Fwith%20space/trade-corrections",
    "commit path must encode the same asset id",
  );
});

test("each correction call reads the owner token current at call time", async () => {
  const scenarios = [
    {
      name: "preview",
      call: () => previewPortfolioTradeCorrection("asset-1", correctionInput),
    },
    {
      name: "commit",
      call: () => commitPortfolioTradeCorrection("asset-1", correctionInput, "correction-key-rotation"),
    },
  ];

  for (const [index, scenario] of scenarios.entries()) {
    sessionToken = `correction-session-rotated-${index}`;
    resetCalls();

    await scenario.call();

    assert.equal(calls.length, 1, `${scenario.name} must send one request`);
    assert.equal(
      calls[0].headers.get("Authorization"),
      `Bearer correction-session-rotated-${index}`,
      `${scenario.name} must use the session token rotated before that call`,
    );
  }
});

test("commit never invents a key and preview never inherits one", async () => {
  sessionToken = "correction-session-key";
  resetCalls();

  await commitPortfolioTradeCorrection("asset-1", correctionInput, "caller-key-a");
  await previewPortfolioTradeCorrection("asset-1", correctionInput);
  await commitPortfolioTradeCorrection("asset-1", correctionInput, "caller-key-b");

  assert.deepEqual(
    calls.map(call => call.headers.get("Idempotency-Key")),
    ["caller-key-a", null, "caller-key-b"],
    "commit forwards each caller key unchanged while preview stays keyless",
  );
});

test("409 conflicts from preview and commit propagate without weakening the error contract", async () => {
  const conflict = {
    error: "Phiên bản danh mục đã thay đổi",
    code: "PORTFOLIO_VERSION_CONFLICT",
  };

  for (const [name, call] of [
    ["preview", () => previewPortfolioTradeCorrection("asset-1", correctionInput)],
    ["commit", () => commitPortfolioTradeCorrection("asset-1", correctionInput, "correction-key-conflict")],
  ]) {
    resetCalls();
    nextResponse = { status: 409, body: conflict };

    await assert.rejects(
      call,
      error => {
        assert.equal(error.status, 409, `${name} must preserve the 409 status`);
        assert.equal(error.code, "HTTP_ERROR", `${name} must stay an HTTP error, not an auth or network failure`);
        assert.deepEqual(error.payload, conflict, `${name} must preserve the server conflict payload`);
        return true;
      },
      `${name} must reject on a stale-version conflict`,
    );
    assert.equal(calls.length, 1, `${name} must not retry or swallow the conflict`);
  }
});

console.log("Portfolio correction contract passed: preview is keyless, commit forwards the caller key, both are owner-authenticated and 409-safe.");
