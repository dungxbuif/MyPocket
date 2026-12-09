import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
const previousStorage = globalThis.localStorage;
const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");

class MemoryStorage {
  #map = new Map();
  get length() { return this.#map.size; }
  key(index) { return Array.from(this.#map.keys())[index] ?? null; }
  getItem(key) { return this.#map.has(key) ? this.#map.get(key) : null; }
  setItem(key, value) { this.#map.set(key, String(value)); }
  removeItem(key) { this.#map.delete(key); }
  clear() { this.#map.clear(); }
  keys() { return Array.from(this.#map.keys()); }
}

const storage = new MemoryStorage();
globalThis.localStorage = storage;
Object.defineProperty(globalThis, "location", { value: { origin: "https://app.mypocket.test" }, configurable: true, writable: true });

const OWNER_A = "0b6f0a3c-aaaa-4aaa-8aaa-000000000001";
const OWNER_B = "0b6f0a3c-bbbb-4bbb-8bbb-000000000002";
const ORIGIN_A = "https://money.example.test";
const ORIGIN_B = "https://staging.example.test";
const KIND = "advisor.conversation";

const sessionOutput = (ownerID, token = "access-token") => ({
  token,
  user: { id: ownerID, name: "Test", email: `${ownerID}@example.test`, timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" },
  expiresAt: "2026-12-31T00:00:00Z",
  refreshToken: "refresh-token",
  refreshExpiresAt: "2027-01-31T00:00:00Z",
});

try {
  const helper = await server.ssrLoadModule("/src/services/ownerScopedStorage.ts");
  const auth = await server.ssrLoadModule("/src/services/auth.ts");
  const {
    legacyAdvisorConversationKey,
    listOwnerScopedKeys,
    ownerScopeKey,
    purgeAllOwnerScopes,
    purgeOwnerScope,
    readOwnerScopedJSON,
    readOwnerScopedString,
    resolveStorageOrigin,
    writeOwnerScopedJSON,
    writeOwnerScopedString,
  } = helper;

  // 1. Namespace isolation: same owner + different origin and different owner + same origin never share a key.
  storage.clear();
  const keyAA = ownerScopeKey(KIND, OWNER_A, ORIGIN_A);
  const keyAB = ownerScopeKey(KIND, OWNER_A, ORIGIN_B);
  const keyBA = ownerScopeKey(KIND, OWNER_B, ORIGIN_A);
  assert.equal(new Set([keyAA, keyAB, keyBA]).size, 3, "origin and owner both participate in the key");
  writeOwnerScopedString(KIND, "conversation-a-1", OWNER_A, { origin: ORIGIN_A });
  writeOwnerScopedString(KIND, "conversation-a-2", OWNER_A, { origin: ORIGIN_B });
  writeOwnerScopedString(KIND, "conversation-b-1", OWNER_B, { origin: ORIGIN_A });
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A }), "conversation-a-1");
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_B }), "conversation-a-2");
  assert.equal(readOwnerScopedString(KIND, OWNER_B, { origin: ORIGIN_A }), "conversation-b-1");
  assert.equal(readOwnerScopedString(KIND, OWNER_B, { origin: ORIGIN_B }), null, "no value leaks across origin");
  assert.equal(readOwnerScopedString(KIND, "00000000-0000-4000-8000-000000000000", { origin: ORIGIN_A }), null, "no value leaks across owner");
  console.log("owner-scope: origin+owner namespace isolation");

  // 2. Purge one owner only, across every origin, leaving the other owner intact.
  purgeOwnerScope(OWNER_A);
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A }), null);
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_B }), null);
  assert.equal(readOwnerScopedString(KIND, OWNER_B, { origin: ORIGIN_A }), "conversation-b-1", "purge is owner-scoped");
  console.log("owner-scope: purgeOwnerScope removes only that owner");

  // 3. Purge all removes scoped + legacy pointers but leaves unrelated/auth keys.
  storage.setItem("mypocket.auth.session.v1", "keep-session");
  storage.setItem("unrelated.key", "keep");
  storage.setItem(legacyAdvisorConversationKey(OWNER_A), "legacy-a");
  purgeAllOwnerScopes();
  assert.deepEqual(listOwnerScopedKeys(), []);
  assert.equal(storage.getItem("mypocket.auth.session.v1"), "keep-session");
  assert.equal(storage.getItem("unrelated.key"), "keep");
  console.log("owner-scope: purgeAllOwnerScopes clears scopes and legacy keys only");

  // 4. Corrupt values fall back for that owner only and are removed, never read from another owner.
  storage.clear();
  writeOwnerScopedString(KIND, "owner-b-value", OWNER_B, { origin: ORIGIN_A });
  storage.setItem(ownerScopeKey(KIND, OWNER_A, ORIGIN_A), "{not-json");
  assert.deepEqual(readOwnerScopedJSON(KIND, OWNER_A, { fallback: true }, { origin: ORIGIN_A }), { fallback: true });
  assert.equal(storage.getItem(ownerScopeKey(KIND, OWNER_A, ORIGIN_A)), null, "corrupt value is discarded");
  assert.equal(readOwnerScopedString(KIND, OWNER_B, { origin: ORIGIN_A }), "owner-b-value", "other owner survives corruption");

  writeOwnerScopedJSON(KIND, { conversation_id: "json-a" }, OWNER_A, { origin: ORIGIN_A });
  assert.deepEqual(readOwnerScopedJSON(KIND, OWNER_A, null, { origin: ORIGIN_A }), { conversation_id: "json-a" });
  storage.setItem(ownerScopeKey(KIND, OWNER_A, ORIGIN_A), "null");
  assert.equal(readOwnerScopedJSON(KIND, OWNER_A, "empty", { origin: ORIGIN_A }), "empty");
  assert.equal(storage.getItem(ownerScopeKey(KIND, OWNER_A, ORIGIN_A)), null, "null payload is discarded");
  console.log("owner-scope: corrupt payload fallback is owner-local");

  // 5. Legacy pointer migrates only for the same owner; another owner's legacy pointer stays untouched.
  storage.clear();
  storage.setItem(legacyAdvisorConversationKey(OWNER_A), "legacy-conversation-a");
  storage.setItem(legacyAdvisorConversationKey(OWNER_B), "legacy-conversation-b");
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A, legacyKeys: [legacyAdvisorConversationKey(OWNER_A)] }), "legacy-conversation-a");
  assert.equal(storage.getItem(legacyAdvisorConversationKey(OWNER_A)), null, "migrated legacy key is removed");
  assert.equal(storage.getItem(ownerScopeKey(KIND, OWNER_A, ORIGIN_A)), "legacy-conversation-a");
  assert.equal(storage.getItem(legacyAdvisorConversationKey(OWNER_B)), "legacy-conversation-b", "foreign legacy pointer is not read or deleted");
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A, legacyKeys: [] }), "legacy-conversation-a");
  console.log("owner-scope: legacy migration is owner-bound");

  // 6. Account switch purges the previous owner's scoped data, keeps the new owner's own data.
  storage.clear();
  auth.writeSession(sessionOutput(OWNER_A));
  writeOwnerScopedString(KIND, "conversation-a", OWNER_A, { origin: ORIGIN_A });
  writeOwnerScopedString(KIND, "conversation-b", OWNER_B, { origin: ORIGIN_A });
  auth.writeSession(sessionOutput(OWNER_B));
  assert.equal(auth.readSession()?.user.id, OWNER_B);
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A }), null, "previous owner data is purged on switch");
  assert.equal(readOwnerScopedString(KIND, OWNER_B, { origin: ORIGIN_A }), "conversation-b");
  console.log("owner-scope: account switch purges previous owner only");

  // 7. Same-owner re-login keeps the conversation pointer (safe bootstrap).
  storage.clear();
  auth.writeSession(sessionOutput(OWNER_A));
  const firstLoginInstance = auth.readSession()?.sessionInstanceID;
  assert.ok(firstLoginInstance, "login receives a client-only instance id");
  writeOwnerScopedString(KIND, "conversation-a", OWNER_A, { origin: ORIGIN_A });
  auth.writeSession(sessionOutput(OWNER_A, "rotated-token"));
  assert.equal(auth.readSession()?.token, "rotated-token");
  assert.notEqual(auth.readSession()?.sessionInstanceID, firstLoginInstance, "a same-owner re-login is a new instance");
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A }), "conversation-a");
  console.log("owner-scope: same-owner re-login preserves pointer");

  // 8. Logout removes the session and every owner pointer (startup/bootstrap unchanged).
  auth.clearSession();
  assert.equal(auth.readSession(), null);
  assert.deepEqual(listOwnerScopedKeys(), []);
  console.log("owner-scope: logout purges session + scoped data");

  // Older stored sessions gain one stable instance id in place; a later token
  // refresh copies that id rather than inventing another login.
  storage.setItem("mypocket.auth.session.v1", JSON.stringify(sessionOutput(OWNER_A)));
  const legacyInstance = auth.readSession()?.sessionInstanceID;
  assert.ok(legacyInstance, "legacy session receives an instance id");
  assert.equal(auth.readSession()?.sessionInstanceID, legacyInstance, "the upgraded id is stable across reads");
  assert.equal(JSON.parse(storage.getItem("mypocket.auth.session.v1")).sessionInstanceID, legacyInstance);
  console.log("owner-scope: legacy auth session receives one stable instance id");

  // 9. Malformed session cannot leave another owner's pointer readable.
  storage.clear();
  writeOwnerScopedString(KIND, "conversation-a", OWNER_A, { origin: ORIGIN_A });
  storage.setItem(legacyAdvisorConversationKey(OWNER_A), "legacy-conversation-a");
  storage.setItem("mypocket.auth.session.v1", "{broken");
  assert.equal(auth.readSession(), null);
  assert.equal(storage.getItem("mypocket.auth.session.v1"), null);
  assert.deepEqual(listOwnerScopedKeys(), [], "unattributable scopes are purged after corrupt session");

  writeOwnerScopedString(KIND, "conversation-a", OWNER_A, { origin: ORIGIN_A });
  storage.setItem("mypocket.auth.session.v1", JSON.stringify({ token: "token-without-owner" }));
  assert.equal(auth.readSession(), null, "session without user id is rejected");
  assert.deepEqual(listOwnerScopedKeys(), []);
  console.log("owner-scope: malformed session purges unattributable scopes");

  // 10. A login with no trustworthy previous session starts clean before writing.
  storage.clear();
  writeOwnerScopedString(KIND, "orphan-conversation", OWNER_A, { origin: ORIGIN_A });
  auth.writeSession(sessionOutput(OWNER_B));
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: ORIGIN_A }), null, "orphan scope cannot survive a fresh login");
  assert.equal(auth.readSession()?.user.id, OWNER_B);
  console.log("owner-scope: fresh login clears orphaned scopes");

  // 11. Origin resolution normalizes API base URLs to an origin.
  assert.equal(resolveStorageOrigin(""), "https://app.mypocket.test");
  assert.equal(resolveStorageOrigin("/api"), "https://app.mypocket.test");
  assert.equal(resolveStorageOrigin("https://API.Example.test/v1"), "https://api.example.test");
  console.log("owner-scope: origin resolution");

  // 12. The origin segment is collision-free and reversible: distinct origins
  // (even ones that deliberately share a host/path prefix) never share a
  // namespace, while raw path/case variants of one origin collapse to one key.
  storage.clear();
  const { ownerScopePrefix } = helper;
  const { STORAGE_KEYS } = await server.ssrLoadModule("/src/config/app.ts");
  const root = STORAGE_KEYS.OWNER_SCOPE_ROOT;
  const originVariants = new Map([
    ["https://money.example.test", "https://money.example.test"],
    ["https://MONEY.Example.Test", "https://money.example.test"],
    ["https://money.example.test/", "https://money.example.test"],
    ["https://money.example.test/app?tab=assistant#top", "https://money.example.test"],
    ["https://money.example.test.evil.test", "https://money.example.test.evil.test"],
    ["https://staging.money.example.test", "https://staging.money.example.test"],
    ["https://money.example.test:8443", "https://money.example.test:8443"],
    ["https://money.example.test:9443", "https://money.example.test:9443"],
    ["http://money.example.test", "http://money.example.test"],
    ["https://[::1]:8080", "https://[::1]:8080"],
    ["https://127.0.0.1:8080", "https://127.0.0.1:8080"],
  ]);
  const canonicalOrigins = [...new Set(originVariants.values())];
  assert.equal(canonicalOrigins.length, 8, "fixture covers 8 distinct normalized origins");

  for (const [raw, normalized] of originVariants) {
    const prefix = ownerScopePrefix(OWNER_A, raw);
    assert.equal(prefix, ownerScopePrefix(OWNER_A, normalized), `raw origin ${raw} normalizes to ${normalized}`);
    const encodedOrigin = prefix.slice(root.length).split(".")[0];
    assert.equal(decodeURIComponent(encodedOrigin), normalized, "origin segment decodes back to the normalized origin");
    assert.ok(!/[/:#]/.test(encodedOrigin), "origin segment is a safe key token");
  }

  const distinctPrefixes = canonicalOrigins.map(origin => ownerScopePrefix(OWNER_A, origin));
  assert.equal(new Set(distinctPrefixes).size, canonicalOrigins.length, "distinct origins never share a namespace");

  canonicalOrigins.forEach((origin, index) => {
    writeOwnerScopedString(KIND, `conversation-${index}`, OWNER_A, { origin });
  });
  canonicalOrigins.forEach((origin, index) => {
    assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin }), `conversation-${index}`, `origin ${origin} reads back only its own value`);
  });
  assert.equal(readOwnerScopedString(KIND, OWNER_A, { origin: "https://unknown.example.test" }), null, "an unseen origin starts empty");
  console.log("owner-scope: origin segment is collision-free and reversible");

  // 13. The assistant panel no longer touches raw localStorage and persists through the helper.
  const panelPath = fileURLToPath(new URL("../src/atomic/organisms/FinanceAssistantPanel.tsx", import.meta.url));
  const panelSource = readFileSync(panelPath, "utf8");
  assert.ok(!/localStorage/.test(panelSource), "assistant panel must not read/write raw localStorage");
  assert.match(panelSource, /readOwnerScopedString/);
  assert.match(panelSource, /writeOwnerScopedString/);
  assert.match(panelSource, /key=\{ownerID\}/, "owner change must remount conversation state");
  console.log("owner-scope: assistant panel uses the scoped helper");

  console.log("Owner-scoped storage tests passed.");
} finally {
  globalThis.localStorage = previousStorage;
  if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
  else delete globalThis.location;
  await server.close();
}
