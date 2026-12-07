import assert from "node:assert/strict";
import { createServer } from "vite";

// Deterministic auth-refresh session-binding contract tests.
// Cross-session scenarios use deferred fetch responses so the owner switch
// (or logout) provably happens while the old request is in flight.

const SESSION_KEY = "mypocket.auth.session.v1";
const REFRESH_PATH = "/api/v1/auth/refresh";
const PROTECTED_PATH = "/api/v1/accounts";

const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
const { apiRequest } = await server.ssrLoadModule("/src/services/api.ts");

const mkSession = (id, token, refreshToken) => ({
  token,
  user: { id, name: id, email: `${id}@mypocket.test` },
  expiresAt: "2026-09-30T00:00:00Z",
  refreshToken,
  refreshExpiresAt: "2026-11-30T00:00:00Z",
});

const defer = () => {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const rotationPayload = (token, refreshToken) =>
  jsonResponse({
    data: {
      token,
      expires_at: "2026-12-09T00:00:00Z",
      refresh_token: refreshToken,
      refresh_expires_at: "2027-01-09T00:00:00Z",
    },
  });

let calls = [];
const callsTo = (suffix) => calls.filter((call) => call.url.endsWith(suffix));
const refreshBodies = () => callsTo(REFRESH_PATH).map((call) => JSON.parse(call.options.body));
const authorizationOf = (call) =>
  call.options.headers instanceof Headers
    ? call.options.headers.get("Authorization")
    : call.options.headers?.Authorization ?? null;

function installStorage(initial) {
  const map = new Map(Object.entries(initial));
  globalThis.localStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
  return map;
}

function installFetch(handler) {
  calls = [];
  globalThis.fetch = (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
}

// Case 1 — preserved login-flow contract: one 401, one refresh, rotated
// tokens persisted, single retry with the rotated access token.
async function caseOneShotRefresh() {
  const storage = installStorage({ [SESSION_KEY]: JSON.stringify(mkSession("u1", "expired-access", "mpr_refresh")) });
  installFetch((url) => {
    if (url.endsWith(REFRESH_PATH)) return rotationPayload("fresh-access", "mpr_rotated");
    if (callsTo(PROTECTED_PATH).length === 1) return jsonResponse({ detail: "expired" }, 401);
    return jsonResponse({ data: { ok: true } });
  });
  const result = await apiRequest(PROTECTED_PATH, {}, "expired-access");
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 3, "one failed request, one refresh and one retry");
  assert.match(authorizationOf(calls[2]), /fresh-access/);
  assert.equal(JSON.parse(storage.get(SESSION_KEY)).refreshToken, "mpr_rotated");
  console.log("PASS case 1: one-shot refresh, rotation persistence and retry.");
}

// Case 2 — owner switch BEFORE the 401 resolves: the stale request must not
// refresh, write or retry under B's session. Old code refreshed with B's
// refresh token and retried with B's Bearer.
async function caseOwnerSwitchBefore401MustStop() {
  const storage = installStorage({ [SESSION_KEY]: JSON.stringify(mkSession("owner-a", "A2-access", "A2-refresh")) });
  const firstProtected401 = defer();
  installFetch((url) => {
    if (url.endsWith(REFRESH_PATH)) return rotationPayload("B2-fresh-access", "B2-rotated-refresh");
    return callsTo(PROTECTED_PATH).length === 1 ? firstProtected401.promise : jsonResponse({ data: { ok: true } });
  });
  const request = apiRequest(PROTECTED_PATH, {}, "A2-access");
  await flush();
  storage.set(SESSION_KEY, JSON.stringify(mkSession("owner-b", "B-access", "B-refresh")));
  firstProtected401.resolve(jsonResponse({ detail: "expired" }, 401));
  await assert.rejects(
    request,
    (error) => error.code === "UNAUTHORIZED",
    "stale request must surface 401 instead of refreshing under the new session",
  );
  assert.equal(callsTo(REFRESH_PATH).length, 0, "owner switch before 401 must not refresh (old code used B's refresh token)");
  assert.equal(callsTo(PROTECTED_PATH).length, 1, "no retry under the new session");
  assert.equal(JSON.parse(storage.get(SESSION_KEY)).token, "B-access", "B's session must stay untouched");
  console.log("PASS case 2: owner switch before 401 stops stale refresh/retry.");
}

// Case 3 — owner switch WHILE refresh is in flight: A's refresh response must
// not overwrite B's stored session, and A's request must not retry.
async function caseOwnerSwitchDuringRefreshMustNotOverwrite() {
  const storage = installStorage({ [SESSION_KEY]: JSON.stringify(mkSession("owner-a", "A3-access", "A3-refresh")) });
  const refreshResult = defer();
  installFetch((url) => {
    if (url.endsWith(REFRESH_PATH)) return refreshResult.promise;
    return callsTo(PROTECTED_PATH).length === 1
      ? jsonResponse({ detail: "expired" }, 401)
      : jsonResponse({ data: { ok: true } });
  });
  const request = apiRequest(PROTECTED_PATH, {}, "A3-access");
  await flush();
  assert.equal(callsTo(REFRESH_PATH).length, 1, "refresh starts under A while A is current");
  assert.equal(refreshBodies()[0].refresh_token, "A3-refresh", "refresh must use the requesting session's lineage");
  storage.set(SESSION_KEY, JSON.stringify(mkSession("owner-b", "B3-access", "B3-refresh")));
  refreshResult.resolve(rotationPayload("A3-rotated-access", "A3-rotated-refresh"));
  await assert.rejects(request, (error) => error.code === "UNAUTHORIZED");
  const stored = JSON.parse(storage.get(SESSION_KEY));
  assert.equal(stored.user.id, "owner-b", "B's session must not be overwritten by A's late refresh");
  assert.equal(stored.refreshToken, "B3-refresh");
  assert.equal(callsTo(PROTECTED_PATH).length, 1, "no retry after owner switch");
  console.log("PASS case 3: owner switch during refresh preserves B's session.");
}

// Case 4 — logout WHILE refresh is in flight: 401 on A, refresh starts, then
// clearSession() removes the session. The late refresh response must not
// re-create (write) a session after logout.
async function caseLogoutDuringRefreshMustNotRewriteSession() {
  const storage = installStorage({ [SESSION_KEY]: JSON.stringify(mkSession("owner-a", "A4-access", "A4-refresh")) });
  const refreshResult = defer();
  installFetch((url) => {
    if (url.endsWith(REFRESH_PATH)) return refreshResult.promise;
    return callsTo(PROTECTED_PATH).length === 1
      ? jsonResponse({ detail: "expired" }, 401)
      : jsonResponse({ data: { ok: true } });
  });
  const request = apiRequest(PROTECTED_PATH, {}, "A4-access");
  await flush();
  assert.equal(callsTo(REFRESH_PATH).length, 1, "refresh starts while A is still logged in");
  storage.delete(SESSION_KEY);
  refreshResult.resolve(rotationPayload("A4-rotated-access", "A4-rotated-refresh"));
  await assert.rejects(request, (error) => error.code === "UNAUTHORIZED");
  assert.equal(storage.has(SESSION_KEY), false, "logout must stay logged out (old code re-created the session)");
  assert.equal(callsTo(PROTECTED_PATH).length, 1, "no retry after logout");
  console.log("PASS case 4: logout during refresh stays logged out.");
}

// Case 5 — same-owner concurrent 401s: both requests share exactly one
// refresh and both retry with the rotated access token; rotation persists.
async function caseSameOwnerConcurrent401sShareOneRefresh() {
  const storage = installStorage({ [SESSION_KEY]: JSON.stringify(mkSession("owner-a", "A5-access", "A5-refresh")) });
  const firstProtected401 = defer();
  const secondProtected401 = defer();
  const refreshResult = defer();
  installFetch((url) => {
    if (url.endsWith(REFRESH_PATH)) return refreshResult.promise;
    const hit = callsTo(PROTECTED_PATH).length;
    if (hit === 1) return firstProtected401.promise;
    if (hit === 2) return secondProtected401.promise;
    return jsonResponse({ data: { ok: true } });
  });
  const first = apiRequest(PROTECTED_PATH, {}, "A5-access");
  const second = apiRequest(PROTECTED_PATH, {}, "A5-access");
  await flush();
  firstProtected401.resolve(jsonResponse({ detail: "expired" }, 401));
  secondProtected401.resolve(jsonResponse({ detail: "expired" }, 401));
  await flush();
  assert.equal(callsTo(REFRESH_PATH).length, 1, "same-owner concurrent 401s dedupe to one refresh");
  refreshResult.resolve(rotationPayload("A5-rotated-access", "A5-rotated-refresh"));
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.deepEqual(firstResult, { ok: true });
  assert.deepEqual(secondResult, { ok: true });
  const retries = callsTo(PROTECTED_PATH).slice(2);
  assert.equal(retries.length, 2, "both requests retry exactly once");
  for (const retry of retries) {
    assert.equal(authorizationOf(retry), "Bearer A5-rotated-access", "retries use the rotated token");
  }
  assert.equal(JSON.parse(storage.get(SESSION_KEY)).refreshToken, "A5-rotated-refresh");
  console.log("PASS case 5: same-owner concurrent 401s share one refresh and retry with rotation.");
}

// Case 6 — completed rotation is a session boundary for stragglers: a
// request that started before the rotation and 401s afterwards must not
// refresh again under the rotated session (old code refreshed with the new
// refresh token and retried).
async function caseCompletedRotationIsABoundary() {
  const storage = installStorage({ [SESSION_KEY]: JSON.stringify(mkSession("owner-a", "A6-access", "A6-refresh")) });
  const refreshResult = defer();
  const straggler401 = defer();
  installFetch((url) => {
    if (url.endsWith(REFRESH_PATH)) return refreshResult.promise;
    const hit = callsTo(PROTECTED_PATH).length;
    if (hit === 1) return jsonResponse({ detail: "expired" }, 401);
    if (hit === 2) return straggler401.promise;
    return jsonResponse({ data: { ok: true } });
  });
  const first = apiRequest(PROTECTED_PATH, {}, "A6-access");
  await flush();
  const straggler = apiRequest(PROTECTED_PATH, {}, "A6-access");
  await flush();
  assert.equal(callsTo(REFRESH_PATH).length, 1, "first request owns the in-flight refresh");
  refreshResult.resolve(rotationPayload("A6-rotated-access", "A6-rotated-refresh"));
  await first;
  assert.equal(JSON.parse(storage.get(SESSION_KEY)).refreshToken, "A6-rotated-refresh");
  const refreshCallsAfterRotation = callsTo(REFRESH_PATH).length;
  straggler401.resolve(jsonResponse({ detail: "expired" }, 401));
  await assert.rejects(straggler, (error) => error.code === "UNAUTHORIZED");
  assert.equal(
    callsTo(REFRESH_PATH).length,
    refreshCallsAfterRotation,
    "straggler must not refresh under the rotated session lineage",
  );
  assert.equal(callsTo(PROTECTED_PATH).length, 3, "straggler must not retry");
  console.log("PASS case 6: straggler 401 after rotation does not refresh or retry.");
}

const cases = [
  ["case 1 single-owner one-shot refresh", caseOneShotRefresh],
  ["case 2 owner switch before 401", caseOwnerSwitchBefore401MustStop],
  ["case 3 owner switch during refresh", caseOwnerSwitchDuringRefreshMustNotOverwrite],
  ["case 4 logout during refresh", caseLogoutDuringRefreshMustNotRewriteSession],
  ["case 5 same-owner concurrent 401s", caseSameOwnerConcurrent401sShareOneRefresh],
  ["case 6 straggler after completed rotation", caseCompletedRotationIsABoundary],
];

let failures = 0;
try {
  for (const [name, run] of cases) {
    try {
      await run();
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${name}: ${String(error?.message ?? error).split("\n")[0]}`);
    }
  }
  if (failures > 0) {
    console.error(`Auth refresh contract: ${failures} of ${cases.length} case(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log("Auth refresh session-binding contract passed: all 6 cases.");
  }
} finally {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
}
