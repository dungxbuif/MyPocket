import assert from "node:assert/strict";
import { createServer } from "vite";

// Deterministic SSE session-fence contract for Advisor runs.
//
// The web events GET must use the same bound-refresh-token and one-retry
// machinery as the JSON client while leaving the stream body untouched. A 401
// is retried only before the body is consumed. Every poll must use the captured
// session instance: same-session token rotation continues, but owner switch,
// logout or a same-owner re-login stops the old run before any event paints.
//
// Ticket: docs/work/tickets/WEB-ADVISOR-SSE-REFRESH-20261209-DETAIL_DESIGN.md

const SESSION_KEY = "mypocket.auth.session.v1";
const RUN_ID = "run-1";
const EVENTS_PATH = `/api/v1/ai/advisor/runs/${RUN_ID}/events`;
const REFRESH_PATH = "/api/v1/auth/refresh";

const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;

const server = await createServer({ server: { middlewareMode: true }, appType: "custom", optimizeDeps: { noDiscovery: true } });
const { followAdvisorRun } = await server.ssrLoadModule("/src/services/aiAdvisor.ts");
const auth = await server.ssrLoadModule("/src/services/auth.ts");

const mkSession = (owner, token, refreshToken, sessionInstanceID) => ({
  token,
  user: { id: owner, name: owner, email: `${owner}@mypocket.test` },
  expiresAt: "2026-09-30T00:00:00Z",
  refreshToken,
  refreshExpiresAt: "2026-11-30T00:00:00Z",
  sessionInstanceID,
});

const fence = (ownerID, sessionInstanceID) => ({ ownerID, sessionInstanceID });

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const waitFor = async (probe, label, timeout = 3000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
};

const withTimeout = (promise, label, timeout = 5000) => {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), timeout);
  });
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    guard,
  ]);
};

const defer = () => {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};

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

const sseResponse = (events) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

const runEvent = (seq, type) => ({ v: 1, run_id: RUN_ID, seq, type, payload: {} });

let calls = [];
const pathOf = (call) => new URL(call.url, "http://mypocket.test").pathname;
const callsTo = (path) => calls.filter((call) => pathOf(call) === path);
const refreshBodies = () => callsTo(REFRESH_PATH).map((call) => JSON.parse(call.options.body));
const authorizationOf = (call) =>
  call.options.headers instanceof Headers
    ? call.options.headers.get("Authorization")
    : call.options.headers?.Authorization ?? null;

let storage = new Map();
const storageApi = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, String(value)); },
  removeItem: (key) => { storage.delete(key); },
};

function installSession(session) {
  storage = new Map([[SESSION_KEY, JSON.stringify(session)]]);
  globalThis.localStorage = storageApi;
}

function rewriteSession(session) {
  storage.set(SESSION_KEY, JSON.stringify(session));
  globalThis.localStorage = storageApi;
}

function storedSession() {
  const raw = storage.get(SESSION_KEY);
  return raw ? JSON.parse(raw) : null;
}

function installFetch(handler) {
  calls = [];
  globalThis.fetch = (url, options = {}) => {
    const snapshot = {
      ...options,
      headers: options.headers instanceof Headers ? new Headers(options.headers) : options.headers,
    };
    calls.push({ url: String(url), options: snapshot });
    return handler(String(url), options);
  };
}

// 1. One pre-body 401 → exactly one refresh → one retry with the rotated Bearer
//    → ordered events. The session instance survives the rotation.
async function caseRefreshThenRetry() {
  installSession(mkSession("owner-a", "old-access", "old-refresh", "instance-a"));
  let eventsCalls = 0;
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return rotationPayload("new-access", "new-refresh");
    if (pathOf({ url }) === EVENTS_PATH) {
      eventsCalls += 1;
      return eventsCalls === 1
        ? jsonResponse({ detail: "expired" }, 401)
        : sseResponse([runEvent(1, "run.started"), runEvent(2, "run.completed")]);
    }
    return jsonResponse({ detail: "unexpected" }, 500);
  });
  const collected = [];
  await withTimeout(followAdvisorRun(RUN_ID, (event) => collected.push(event.seq), new AbortController().signal, fence("owner-a", "instance-a")), "case 1 follow");
  assert.deepEqual(collected, [1, 2], "ordered events are delivered once");
  assert.equal(callsTo(REFRESH_PATH).length, 1, "exactly one refresh");
  assert.deepEqual(refreshBodies(), [{ refresh_token: "old-refresh" }], "refresh uses the bound session lineage");
  const events = callsTo(EVENTS_PATH);
  assert.equal(events.length, 2, "the failed request and its single retry");
  assert.equal(authorizationOf(events[0]), "Bearer old-access");
  assert.equal(authorizationOf(events[1]), "Bearer new-access", "the retry uses the rotated Bearer");
  const stored = storedSession();
  assert.equal(stored.token, "new-access");
  assert.equal(stored.refreshToken, "new-refresh");
  assert.equal(stored.sessionInstanceID, "instance-a", "token rotation preserves the login instance");
  assert.equal(auth.readSession()?.sessionInstanceID, "instance-a", "readSession keeps the same instance");
  console.log("PASS case 1: 401 → one refresh → one retry → ordered events.");
}

// 2. The retry itself 401s: one refresh only, then fail; never loop.
async function case401AfterRefresh() {
  installSession(mkSession("owner-a", "old-access", "old-refresh", "instance-a"));
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return rotationPayload("new-access", "new-refresh");
    if (pathOf({ url }) === EVENTS_PATH) return jsonResponse({ detail: "expired" }, 401);
    return jsonResponse({ detail: "unexpected" }, 500);
  });
  await assert.rejects(
    withTimeout(followAdvisorRun(RUN_ID, () => undefined, new AbortController().signal, fence("owner-a", "instance-a")), "case 2 follow"),
    /Không thể kết nối luồng sự kiện trợ lý/,
  );
  assert.equal(callsTo(REFRESH_PATH).length, 1, "a retry 401 must not refresh again");
  assert.equal(callsTo(EVENTS_PATH).length, 2, "one failed request plus one retry, no loop");
  console.log("PASS case 2: 401 after refresh fails without a second refresh.");
}

// 3. Owner switch before the first 401 resolves: no refresh and no retry under
//    the new session; the old run stops silently.
async function caseOwnerSwitchBefore401() {
  installSession(mkSession("owner-a", "A-access", "A-refresh", "instance-a"));
  const held401 = defer();
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return rotationPayload("B-fresh", "B-rotated");
    return pathOf({ url }) === EVENTS_PATH ? held401.promise : jsonResponse({ detail: "unexpected" }, 500);
  });
  const collected = [];
  const follow = followAdvisorRun(RUN_ID, (event) => collected.push(event.seq), new AbortController().signal, fence("owner-a", "instance-a"));
  follow.catch(() => undefined);
  await flush();
  assert.equal(callsTo(EVENTS_PATH).length, 1, "the first poll started under A");
  rewriteSession(mkSession("owner-b", "B-access", "B-refresh", "instance-b"));
  held401.resolve(jsonResponse({ detail: "expired" }, 401));
  await withTimeout(follow, "case 3 follow");
  assert.deepEqual(collected, [], "no event paints after the owner switch");
  assert.equal(callsTo(REFRESH_PATH).length, 0, "the stale poll must not refresh under B");
  assert.equal(callsTo(EVENTS_PATH).length, 1, "no retry under the new owner");
  assert.equal(storedSession().token, "B-access", "B's session stays untouched");
  console.log("PASS case 3: owner switch before 401 stops the old run without refreshing.");
}

// 4. Owner switch while the refresh is in flight: A's late refresh must not
//    overwrite B and the old run must not retry.
async function caseOwnerSwitchDuringRefresh() {
  installSession(mkSession("owner-a", "A-access", "A-refresh", "instance-a"));
  const heldRefresh = defer();
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return heldRefresh.promise;
    if (pathOf({ url }) === EVENTS_PATH) return jsonResponse({ detail: "expired" }, 401);
    return jsonResponse({ detail: "unexpected" }, 500);
  });
  const collected = [];
  const follow = followAdvisorRun(RUN_ID, (event) => collected.push(event.seq), new AbortController().signal, fence("owner-a", "instance-a"));
  follow.catch(() => undefined);
  await waitFor(() => callsTo(REFRESH_PATH).length === 1, "the refresh to start under A");
  rewriteSession(mkSession("owner-b", "B-access", "B-refresh", "instance-b"));
  heldRefresh.resolve(rotationPayload("A-rotated", "A-rotated-refresh"));
  await withTimeout(follow, "case 4 follow");
  assert.deepEqual(collected, [], "no event paints after the owner switch");
  assert.equal(callsTo(EVENTS_PATH).length, 1, "no retry after the owner switch");
  const stored = storedSession();
  assert.equal(stored.user.id, "owner-b");
  assert.equal(stored.token, "B-access", "A's late refresh must not overwrite B");
  assert.equal(stored.refreshToken, "B-refresh");
  assert.equal(stored.sessionInstanceID, "instance-b");
  console.log("PASS case 4: owner switch during refresh preserves B and stops the run.");
}

// 5. Same-owner re-login while a poll is in flight: the new login instance stops
//    the old run, so the late event is never delivered.
async function caseSameOwnerReloginStopsRun() {
  installSession(mkSession("owner-a", "A-access", "A-refresh", "instance-a"));
  const heldEvents = defer();
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return rotationPayload("A2-fresh", "A2-rotated");
    return pathOf({ url }) === EVENTS_PATH ? heldEvents.promise : jsonResponse({ detail: "unexpected" }, 500);
  });
  const collected = [];
  const follow = followAdvisorRun(RUN_ID, (event) => collected.push(event.seq), new AbortController().signal, fence("owner-a", "instance-a"));
  follow.catch(() => undefined);
  await flush();
  rewriteSession(mkSession("owner-a", "A2-access", "A2-refresh", "instance-a2"));
  heldEvents.resolve(sseResponse([runEvent(1, "run.completed")]));
  await withTimeout(follow, "case 5 follow");
  assert.deepEqual(collected, [], "a same-owner re-login stops the old run before delivery");
  assert.equal(callsTo(REFRESH_PATH).length, 0, "no refresh under the new login instance");
  assert.equal(storedSession().token, "A2-access", "the new same-owner token is never borrowed");
  console.log("PASS case 5: same-owner re-login stops the old run.");
}

// 6. Logout while a poll is in flight: no event paints and no session returns.
async function caseLogoutStopsRun() {
  installSession(mkSession("owner-a", "A-access", "A-refresh", "instance-a"));
  const heldEvents = defer();
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return rotationPayload("A-fresh", "A-rotated");
    return pathOf({ url }) === EVENTS_PATH ? heldEvents.promise : jsonResponse({ detail: "unexpected" }, 500);
  });
  const collected = [];
  const follow = followAdvisorRun(RUN_ID, (event) => collected.push(event.seq), new AbortController().signal, fence("owner-a", "instance-a"));
  follow.catch(() => undefined);
  await flush();
  storage.delete(SESSION_KEY);
  heldEvents.resolve(sseResponse([runEvent(1, "run.completed")]));
  await withTimeout(follow, "case 6 follow");
  assert.deepEqual(collected, [], "logout stops the old run before delivery");
  assert.equal(callsTo(REFRESH_PATH).length, 0, "logout never refreshes");
  assert.equal(storedSession(), null, "logout stays logged out");
  console.log("PASS case 6: logout stops the old run.");
}

// 7. A second poll after rotation reuses the same session instance and its
//    current (rotated) token, keeping the bounded after_seq replay.
async function caseSecondPollAfterRotation() {
  installSession(mkSession("owner-a", "old-access", "old-refresh", "instance-a"));
  let eventsCalls = 0;
  installFetch((url) => {
    if (pathOf({ url }) === REFRESH_PATH) return rotationPayload("new-access", "new-refresh");
    if (pathOf({ url }) === EVENTS_PATH) {
      eventsCalls += 1;
      if (eventsCalls === 1) return jsonResponse({ detail: "expired" }, 401);
      if (eventsCalls === 2) return sseResponse([runEvent(1, "run.started")]);
      return sseResponse([runEvent(2, "run.completed")]);
    }
    return jsonResponse({ detail: "unexpected" }, 500);
  });
  const collected = [];
  await withTimeout(followAdvisorRun(RUN_ID, (event) => collected.push(event.seq), new AbortController().signal, fence("owner-a", "instance-a")), "case 7 follow");
  assert.deepEqual(collected, [1, 2], "both polls are delivered in order");
  assert.equal(callsTo(REFRESH_PATH).length, 1, "rotation happens once");
  const events = callsTo(EVENTS_PATH);
  assert.equal(events.length, 3, "failed request, retry and next replay poll");
  const nextPoll = new URL(events[2].url, "http://mypocket.test");
  assert.equal(nextPoll.searchParams.get("after_seq"), "1", "the next poll keeps bounded after_seq replay");
  assert.equal(authorizationOf(events[2]), "Bearer new-access", "the next poll uses the rotated token for the same instance");
  assert.equal(storedSession().sessionInstanceID, "instance-a");
  console.log("PASS case 7: second poll continues after rotation with the same instance.");
}

const cases = [
  ["case 1 refresh then retry", caseRefreshThenRetry],
  ["case 2 401 after refresh", case401AfterRefresh],
  ["case 3 owner switch before 401", caseOwnerSwitchBefore401],
  ["case 4 owner switch during refresh", caseOwnerSwitchDuringRefresh],
  ["case 5 same-owner re-login", caseSameOwnerReloginStopsRun],
  ["case 6 logout", caseLogoutStopsRun],
  ["case 7 second poll after rotation", caseSecondPollAfterRotation],
];

let failures = 0;
try {
  for (const [name, run] of cases) {
    try {
      await run();
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${name}: ${String(error?.message ?? error)}`);
    }
  }
  if (failures > 0) {
    console.error(`Advisor SSE refresh contract: ${failures} of ${cases.length} case(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log("Advisor SSE refresh session-fence contract passed: all 7 cases.");
  }
} finally {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
}
