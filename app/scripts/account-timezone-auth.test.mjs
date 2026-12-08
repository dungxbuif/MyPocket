import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";

/**
 * Regression for the coordinator browser-QA finding on
 * docs/work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md:
 * after a successful fixture login, selecting UTC in AccountPanel and saving
 * returned `thiếu Authorization` because the profile PATCH was called without
 * the active session Bearer token.
 *
 * updateAccountTimezone already accepts an optional token, so this test proves
 * two things instead of only matching source text:
 *   1. the real auth service, given the real getStoredToken() value, actually
 *      forwards `Authorization: Bearer <active session token>` on the PATCH;
 *   2. AccountPanel supplies getStoredToken() for that profile mutation.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;

const SESSION_KEY = "mypocket.auth.session.v1";
const owner = {
  id: "owner-timezone",
  name: "Timezone Owner",
  email: "timezone@example.test",
  timezone: "Asia/Ho_Chi_Minh",
  timezone_confirmed: true,
  created_at: "2026-01-01T00:00:00Z",
};

let sessionToken = "session-access-token";
globalThis.localStorage = {
  getItem: key => key === SESSION_KEY
    ? JSON.stringify({ token: sessionToken, user: owner, expiresAt: "", refreshToken: "", refreshExpiresAt: "" })
    : null,
  setItem: () => {},
  removeItem: () => {},
};

const calls = [];
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  const body = JSON.parse(options.body ?? "{}");
  return new Response(JSON.stringify({ data: { ...owner, timezone: body.timezone ?? owner.timezone } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

test.after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousLocalStorage;
  await server.close();
});

const { getStoredToken, updateAccountTimezone } = await server.ssrLoadModule("/src/services/auth.ts");

test("updateAccountTimezone forwards the active stored session token as Bearer", async () => {
  calls.length = 0;

  const updated = await updateAccountTimezone("UTC", false, getStoredToken());

  assert.equal(calls.length, 1, "one profile PATCH must be sent");
  assert.equal(calls[0].url, "/api/v1/auth/profile");
  assert.equal(calls[0].options.method, "PATCH");
  assert.equal(
    calls[0].options.headers.get("Authorization"),
    "Bearer session-access-token",
    "the stored session token must be forwarded, not omitted",
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), { timezone: "UTC", initialize_only: false });
  assert.equal(updated.timezone, "UTC");
});

test("the forwarded Bearer follows session rotation, not a hard-coded token", async () => {
  sessionToken = "rotated-session-token";
  calls.length = 0;

  await updateAccountTimezone("UTC", false, getStoredToken());

  assert.equal(
    calls[0].options.headers.get("Authorization"),
    "Bearer rotated-session-token",
    "a refreshed session must be used for the next profile mutation",
  );
});

test("AccountPanel passes the stored session token to the profile mutation", async () => {
  const source = await readFile(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");

  assert.match(
    source,
    /import \{[^}]*\bgetStoredToken\b[^}]*\} from "\.\.\/\.\.\/services\/auth"/,
    "AccountPanel must import getStoredToken from the auth service",
  );

  const call = /updateAccountTimezone\(([\s\S]*?)\);/.exec(source);
  assert.ok(call, "AccountPanel must call updateAccountTimezone");
  assert.match(
    call[1].trim(),
    /^timezoneValue,\s*false,\s*getStoredToken\(\)$/,
    "the profile mutation must pass the active stored token as the third argument",
  );
});

test("AccountPanel keeps the existing account rows and timezone state", async () => {
  const source = await readFile(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");

  for (const label of ["Ví của tôi", "Ngân sách", "Sổ nợ", "Sổ tín dụng", "Cài đặt", "Tháng", "Báo cáo"]) {
    assert.match(source, new RegExp(`label="${label}"`), `account row ${label} must be preserved`);
  }
  assert.match(source, /useState\(user\?\.timezone/, "timezone state must stay derived from the owner profile");
  assert.match(source, /onTimezoneChange\(updated\)/, "the saved profile must still update the page timezone context");
});

console.log("Account timezone auth contract passed: profile PATCH carries the active session Bearer token.");
