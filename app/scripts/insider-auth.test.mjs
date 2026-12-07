import assert from "node:assert/strict";
import { createServer } from "vite";

// Focused service contract for WEB-INSIDER-AUTH-20261208:
// the Money Insider request must carry the active stored session token as a
// Bearer header on the owner-authenticated /api/v1/reports/insider endpoint,
// keep the month/wallet/category query intact, and keep the existing 401 ->
// refresh -> rotate -> retry behavior of apiRequest.

// Note: the refresh request in api.ts uses a plain object for its headers, so
// the mock must snapshot Authorization defensively and not mutate history:
// apiRequest reuses and mutates the same Headers instance on its retry.

const SESSION_KEY = "mypocket.auth.session.v1";
const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;

const makeSession = (token, refreshToken) => JSON.stringify({
  token,
  refreshToken,
  expiresAt: "2026-12-31T00:00:00Z",
  refreshExpiresAt: "2027-01-31T00:00:00Z",
  user: { id: "u1" },
});

const storage = new Map([[SESSION_KEY, makeSession("fixture-access", "mpr_refresh")]]);
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
};

let calls = [];
let failInsiderWith401 = false;
globalThis.fetch = async (url, options = {}) => {
  const authorization = options?.headers?.get?.("Authorization") ?? null;
  const request = { url: String(url), authorization };
  calls.push(request);
  if (String(url).endsWith("/api/v1/auth/refresh")) {
    return new Response(
      JSON.stringify({
        data: {
          token: "rotated-access",
          expires_at: "2027-01-01T00:00:00Z",
          refresh_token: "mpr_rotated",
          refresh_expires_at: "2027-02-01T00:00:00Z",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  if (failInsiderWith401) {
    failInsiderWith401 = false;
    return new Response(JSON.stringify({ detail: "expired" }), { status: 401, headers: { "content-type": "application/problem+json" } });
  }
  const query = String(url).split("?")[1] ?? "";
  return new Response(
    JSON.stringify({ data: { month: new URLSearchParams(query).get("month"), estimated: false } }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

const assertInsiderCall = (call, expectedUrl, expectedAuthorization) => {
  assert.equal(call.url.endsWith(expectedUrl), true, `insider URL ${call.url}`);
  assert.equal(call.authorization, expectedAuthorization, `Authorization header on ${expectedUrl}`);
};

try {
  const { fetchMoneyInsider } = await server.ssrLoadModule("/src/services/insider.ts");

  // Case 1: active fixture token sent as Bearer, endpoint and filters preserved.
  calls = [];
  const summary = await fetchMoneyInsider("2026-12", { walletID: "wallet-1", categoryID: "cat-9" });
  assert.equal(calls.length, 1, "a single request, no refresh needed");
  assertInsiderCall(
    calls[0],
    "/api/v1/reports/insider?month=2026-12&wallet_id=wallet-1&category_id=cat-9",
    "Bearer fixture-access",
  );
  assert.equal(summary.month, "2026-12");

  // Case 2: a stale token triggers the existing refresh path; the rotated
  // token is stored and the retried insider request carries the new Bearer.
  storage.set(SESSION_KEY, makeSession("stale-access", "mpr_refresh"));
  calls = [];
  failInsiderWith401 = true;
  const rotatedSummary = await fetchMoneyInsider("2026-12");
  assert.equal(calls.length, 3, "one failed request, one refresh and one retry");
  assertInsiderCall(calls[0], "/api/v1/reports/insider?month=2026-12", "Bearer stale-access");
  assert.equal(calls[1].url.endsWith("/api/v1/auth/refresh"), true, "second call is the refresh route");
  assertInsiderCall(calls[2], "/api/v1/reports/insider?month=2026-12", "Bearer rotated-access");
  assert.equal(rotatedSummary.month, "2026-12");
  assert.equal(JSON.parse(storage.get(SESSION_KEY)).refreshToken, "mpr_rotated");

  console.log("Insider auth contract passed: active Bearer, rotated-token retry, endpoint and filters preserved.");
} finally {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
}
