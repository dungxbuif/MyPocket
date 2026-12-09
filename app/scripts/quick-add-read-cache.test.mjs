// Real Chromium E2E for the owner + API-origin scoped Quick Add read cache.
//
// No fake IndexedDB: a disposable headless Chrome profile is the only storage.
// The page is served by the project's own Vite dev server so the TypeScript
// service is imported exactly as the app imports it. CDP wiring follows
// app/scripts/offline-outbox-browser.test.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const DB_NAME = "mypocket.quickadd.readcache";
const STORE = "entries";

const harness = {
  name: "quick-add-read-cache-harness",
  configureServer(server) {
    server.middlewares.use("/__quick_add_read_cache_harness", (_request, response) => {
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><html><head><meta charset='utf-8'><title>read cache</title></head><body></body></html>");
    });
  },
};

const server = await createServer({
  root: appRoot,
  configFile: path.join(appRoot, "vite.config.ts"),
  plugins: [harness],
  server: { host: "127.0.0.1", port: 0 },
});

const suite = String.raw`async () => {
  const results = [];
  const check = (name, pass, detail) => results.push({ name, pass: pass === true, detail: detail === undefined ? null : detail });
  const codes = async (fn) => {
    try { await fn(); return "none"; }
    catch (error) { return error && error.code ? error.code : "uncoded:" + String(error && error.message || error); }
  };

  const openDb = () => new Promise((resolve, reject) => {
    const request = indexedDB.open("mypocket.quickadd.readcache");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const requestValue = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const rawGet = async (key) => {
    const db = await openDb();
    try {
      const tx = db.transaction("entries", "readonly");
      return await requestValue(tx.objectStore("entries").get(key));
    } finally { db.close(); }
  };
  const rawPut = async (entry) => {
    const db = await openDb();
    try {
      const tx = db.transaction("entries", "readwrite");
      tx.objectStore("entries").put(entry);
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  };
  const rawCount = async () => {
    const db = await openDb();
    try {
      const tx = db.transaction("entries", "readonly");
      return await requestValue(tx.objectStore("entries").count());
    } finally { db.close(); }
  };
  const dropDatabase = () => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("mypocket.quickadd.readcache");
    request.onsuccess = () => resolve(true);
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve("blocked");
  });
  const cacheKey = (origin, ownerId, resource) => JSON.stringify([origin, ownerId, resource]);

  let mod;
  try { mod = await import("/src/services/quickAddReadCache.ts"); }
  catch (error) { return { fatal: "import failed: " + String(error && error.stack || error) }; }
  check("service exposes openQuickAddReadCache", typeof mod.openQuickAddReadCache === "function");
  check("service exposes purgeQuickAddReadCacheForOwner", typeof mod.purgeQuickAddReadCacheForOwner === "function");
  if (typeof mod.openQuickAddReadCache !== "function") return { fatal: "missing export", results };

  try { await dropDatabase(); } catch (error) { return { fatal: "cleanup failed: " + String(error) }; }

  const OWNER_A = "owner-a";
  const OWNER_B = "owner-b";
  // A path/case variant of the same origin must share one scope.
  const ORIGIN_A = "https://money.example.test/v1";
  const ORIGIN_A_NORMALIZED = "https://money.example.test";
  const ORIGIN_A_VARIANT = "https://MONEY.Example.Test/v9";
  const ORIGIN_B = "https://staging.example.test";
  const SAVED_AT = 1700000000000;

  const wallet = (overrides) => Object.assign({
    id: "wallet-1",
    name: "Tiền mặt",
    type: "basic",
    currency: "VND",
    opening_balance: 100000,
    current_balance: 250000,
    is_in_total: true,
    description: null,
  }, overrides);
  const category = (overrides) => Object.assign({
    id: "category-1",
    owner_id: null,
    parent_id: null,
    kind: "expense",
    name: "Cà phê",
    system_key: null,
    icon_key: "coffee",
    is_system: false,
    is_active: true,
    wallet_ids: ["wallet-1"],
  }, overrides);
  const travelEvent = (overrides) => Object.assign({
    id: "trip-1",
    owner_id: OWNER_A,
    name: "Đà Lạt",
    context: null,
    starts_on: "2026-12-01",
    ends_on: "2026-12-05",
    active: true,
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  }, overrides);
  // An ordinary server ledger row as GET /transactions returns it: it always
  // carries the required owner id and a positive integer version.
  const txn = (overrides) => Object.assign({
    id: "txn-1",
    owner_id: OWNER_A,
    wallet_id: "wallet-1",
    category_id: "category-1",
    type: "expense",
    amount: 45000,
    occurred_at: "2026-12-09T02:00:00Z",
    note: "Cà phê",
    included_in_reports: true,
    created_at: "2026-12-09T02:00:00Z",
    updated_at: "2026-12-09T02:00:00Z",
    version: 1,
  }, overrides);

  let a;
  try {
    a = await mod.openQuickAddReadCache({ ownerId: OWNER_A, origin: ORIGIN_A });
  } catch (error) {
    return { fatal: "open failed: " + String(error && error.code) + " " + String(error && error.message) };
  }

  // A saved list is last-known, never fresh, and is frozen against mutation.
  const savedWallets = await a.save("wallets", [wallet()], SAVED_AT);
  check("saved record is marked stale", savedWallets.isFresh === false, savedWallets.isFresh);
  check("saved record is bound to the owner", savedWallets.ownerId === OWNER_A, savedWallets.ownerId);
  check("saved record normalizes the origin", savedWallets.origin === ORIGIN_A_NORMALIZED, savedWallets.origin);
  check("saved record keeps the resource", savedWallets.resource === "wallets", savedWallets.resource);
  check("saved record keeps the clock", savedWallets.cachedAt === SAVED_AT, savedWallets.cachedAt);
  check("saved record is frozen", Object.isFrozen(savedWallets));
  check("saved data is frozen", Object.isFrozen(savedWallets.data) && Object.isFrozen(savedWallets.data[0]));
  const mutated = Reflect.set(savedWallets.data[0], "current_balance", 1);
  check("frozen balance rejects mutation", mutated === false && savedWallets.data[0].current_balance === 250000, savedWallets.data[0].current_balance);
  check("a cached balance is present but not fresh", savedWallets.data[0].current_balance === 250000 && savedWallets.isFresh === false);

  const loadedWallets = await a.load("wallets");
  check("load returns the saved wallets", !!loadedWallets && loadedWallets.data.length === 1 && loadedWallets.data[0].id === "wallet-1");
  check("load never upgrades freshness", !!loadedWallets && loadedWallets.isFresh === false, loadedWallets && loadedWallets.isFresh);
  check("load preserves the save time", !!loadedWallets && loadedWallets.cachedAt === SAVED_AT, loadedWallets && loadedWallets.cachedAt);
  check("loaded data is frozen", !!loadedWallets && Object.isFrozen(loadedWallets.data[0]));
  check("absent resource loads as null", (await a.load("travelEvents")) === null);

  // Every allowlisted Quick Add resource round-trips.
  await a.save("categories", [category(), category({ id: "category-2", name: "Ăn uống", wallet_ids: ["wallet-1"] })], SAVED_AT);
  await a.save("travelEvents", [travelEvent()], SAVED_AT);
  const loadedCategories = await a.load("categories");
  const loadedTravel = await a.load("travelEvents");
  check("categories round-trip", !!loadedCategories && loadedCategories.data.length === 2);
  check("travel events round-trip", !!loadedTravel && loadedTravel.data[0].name === "Đà Lạt");

  // The transactions resource: the cold offline editor follow-up. A valid
  // owner-A ordinary row with a positive integer version round-trips as stale,
  // immutable data.
  const savedLedger = await a.save("transactions", [txn()], SAVED_AT);
  check("saved ledger is marked stale", savedLedger.isFresh === false, savedLedger.isFresh);
  check("saved ledger is bound to the owner", savedLedger.ownerId === OWNER_A, savedLedger.ownerId);
  check("saved ledger normalizes the origin", savedLedger.origin === ORIGIN_A_NORMALIZED, savedLedger.origin);
  check("saved ledger keeps the resource", savedLedger.resource === "transactions", savedLedger.resource);
  check("saved ledger keeps the clock", savedLedger.cachedAt === SAVED_AT, savedLedger.cachedAt);
  check("saved ledger is frozen", Object.isFrozen(savedLedger) && Object.isFrozen(savedLedger.data) && Object.isFrozen(savedLedger.data[0]));
  const ledgerVersionMutated = Reflect.set(savedLedger.data[0], "version", 9);
  check("frozen ledger version rejects mutation", ledgerVersionMutated === false && savedLedger.data[0].version === 1, savedLedger.data[0].version);
  const loadedLedger = await a.load("transactions");
  check("ledger round-trips with its version", !!loadedLedger && loadedLedger.data.length === 1 && loadedLedger.data[0].id === "txn-1" && loadedLedger.data[0].version === 1, loadedLedger && loadedLedger.data[0].version);
  check("ledger load never upgrades freshness", !!loadedLedger && loadedLedger.isFresh === false, loadedLedger && loadedLedger.isFresh);
  check("ledger load preserves the save time", !!loadedLedger && loadedLedger.cachedAt === SAVED_AT, loadedLedger && loadedLedger.cachedAt);
  check("loaded ledger row is frozen", !!loadedLedger && Object.isFrozen(loadedLedger.data[0]));

  // Durability across closing and reopening the adapter.
  await a.close();
  a = await mod.openQuickAddReadCache({ ownerId: OWNER_A, origin: ORIGIN_A_VARIANT });
  const reopened = await a.load("wallets");
  check("wallets survive reopen", !!reopened && reopened.data[0].id === "wallet-1");
  check("origin variants share one scope", !!reopened && reopened.origin === ORIGIN_A_NORMALIZED, reopened && reopened.origin);
  check("reopened data is frozen", !!reopened && Object.isFrozen(reopened.data));
  const reopenedLedger = await a.load("transactions");
  check("transactions survive reopen", !!reopenedLedger && reopenedLedger.data[0].id === "txn-1" && reopenedLedger.data[0].version === 1 && reopenedLedger.origin === ORIGIN_A_NORMALIZED, reopenedLedger && reopenedLedger.data[0].version);

  // Owner and origin isolation: a cache hit never crosses either boundary.
  const b = await mod.openQuickAddReadCache({ ownerId: OWNER_B, origin: ORIGIN_A });
  check("another owner starts empty", (await b.load("wallets")) === null);
  const otherOrigin = await mod.openQuickAddReadCache({ ownerId: OWNER_A, origin: ORIGIN_B });
  check("same owner on another origin starts empty", (await otherOrigin.load("wallets")) === null);
  await b.save("wallets", [wallet({ id: "wallet-b", name: "Ví B", current_balance: 9000 })], SAVED_AT);
  const aWallets = await a.load("wallets");
  check("another owner's save cannot overwrite this owner", !!aWallets && aWallets.data[0].id === "wallet-1", aWallets && aWallets.data[0].id);
  check("another owner reads only their own row", (await b.load("wallets")).data[0].id === "wallet-b");
  await otherOrigin.save("wallets", [wallet({ id: "wallet-origin-b" })], SAVED_AT);

  // Owner and origin isolation for the cached ledger snapshot.
  check("another owner starts with no ledger", (await b.load("transactions")) === null);
  check("same owner on another origin starts with no ledger", (await otherOrigin.load("transactions")) === null);
  await b.save("transactions", [txn({ id: "txn-b", owner_id: OWNER_B, note: "Row of B" })], SAVED_AT);
  check("another owner's ledger save cannot overwrite this owner", (await a.load("transactions")).data[0].id === "txn-1");
  check("another owner reads only their own ledger row", (await b.load("transactions")).data[0].id === "txn-b");

  // Rows that belong to another owner are rejected before they are stored.
  check("foreign travel owner rejected", (await codes(() => a.save("travelEvents", [travelEvent({ owner_id: OWNER_B })]))) === "owner_mismatch");
  check("foreign category owner rejected", (await codes(() => a.save("categories", [category({ owner_id: OWNER_B })]))) === "owner_mismatch");
  check("foreign wallet owner rejected", (await codes(() => a.save("wallets", [wallet({ owner_id: OWNER_B })]))) === "owner_mismatch");
  check("travel event needs an owner", (await codes(() => a.save("travelEvents", [travelEvent({ owner_id: null })]))) === "owner_mismatch");

  // A ledger row without a trustworthy version, shape or owner fails closed.
  check("missing ledger version rejected", (await codes(() => a.save("transactions", [txn({ version: undefined })]))) === "invalid_payload");
  check("zero ledger version rejected", (await codes(() => a.save("transactions", [txn({ version: 0 })]))) === "invalid_payload");
  check("negative ledger version rejected", (await codes(() => a.save("transactions", [txn({ version: -2 })]))) === "invalid_payload");
  check("fractional ledger version rejected", (await codes(() => a.save("transactions", [txn({ version: 1.5 })]))) === "invalid_payload");
  check("string ledger version rejected", (await codes(() => a.save("transactions", [txn({ version: "2" })]))) === "invalid_payload");
  check("zero ledger amount rejected", (await codes(() => a.save("transactions", [txn({ amount: 0 })]))) === "invalid_payload");
  check("fractional ledger amount rejected", (await codes(() => a.save("transactions", [txn({ amount: 45.5 })]))) === "invalid_payload");
  check("missing ledger occurred_at rejected", (await codes(() => a.save("transactions", [txn({ occurred_at: "" })]))) === "invalid_payload");
  check("malformed ledger occurred_at rejected", (await codes(() => a.save("transactions", [txn({ occurred_at: "yesterday" })]))) === "invalid_payload");
  check("missing ledger wallet rejected", (await codes(() => a.save("transactions", [txn({ wallet_id: "" })]))) === "invalid_payload");
  check("nonboolean report flag rejected", (await codes(() => a.save("transactions", [txn({ included_in_reports: "yes" })]))) === "invalid_payload");
  const mixedLedger = await codes(() => a.save("transactions", [
    txn(),
    txn({ id: "txn-adjustment", type: "adjustment", category_id: null, adjustment_direction: "increase" }),
    txn({ id: "txn-transfer", transfer_id: "transfer-1" }),
    txn({ id: "txn-credit", credit_kind: "purchase" }),
  ]));
  check("full server ledger with adjustment, transfer and credit rows is cacheable", mixedLedger === "none", mixedLedger);
  check("mixed ledger remains complete after reload", (await a.load("transactions"))?.data.length === 4);
  check("unsupported type rejected", (await codes(() => a.save("transactions", [txn({ type: "transfer" })]))) === "invalid_payload");
  check("missing ledger row id rejected", (await codes(() => a.save("transactions", [txn({ id: "" })]))) === "invalid_payload");
  check("duplicate ledger row ids rejected", (await codes(() => a.save("transactions", [txn(), txn({ note: "again" })]))) === "invalid_payload");
  check("ledger row needs an owner", (await codes(() => a.save("transactions", [txn({ owner_id: null })]))) === "owner_mismatch");
  check("foreign ledger owner rejected", (await codes(() => a.save("transactions", [txn({ owner_id: OWNER_B })]))) === "owner_mismatch");
  check("nested token in a ledger row rejected", (await codes(() => a.save("transactions", [Object.assign(txn(), { meta: { token: "secret" } })]))) === "invalid_payload");
  check("top-level api key in a ledger row rejected", (await codes(() => a.save("transactions", [Object.assign(txn(), { api_key: "secret" })]))) === "invalid_payload");

  // Credentials can never enter the cache, at any depth.
  check("top-level token rejected", (await codes(() => a.save("wallets", [Object.assign(wallet(), { access_token: "secret" })]))) === "invalid_payload");
  check("nested token rejected", (await codes(() => a.save("wallets", [Object.assign(wallet(), { meta: { token: "secret" } })]))) === "invalid_payload");
  check("api key rejected", (await codes(() => a.save("wallets", [Object.assign(wallet(), { api_key: "secret" })]))) === "invalid_payload");

  // Structural payload validation fails closed.
  check("non-array payload rejected", (await codes(() => a.save("wallets", wallet()))) === "invalid_payload");
  check("duplicate row ids rejected", (await codes(() => a.save("wallets", [wallet(), wallet()]))) === "invalid_payload");
  check("missing row id rejected", (await codes(() => a.save("wallets", [wallet({ id: "" })]))) === "invalid_payload");
  check("unknown wallet type rejected", (await codes(() => a.save("wallets", [wallet({ type: "debit" })]))) === "invalid_payload");
  check("string balance rejected", (await codes(() => a.save("wallets", [wallet({ current_balance: "250000" })]))) === "invalid_payload");
  check("non-finite balance rejected", (await codes(() => a.save("wallets", [wallet({ current_balance: NaN })]))) === "invalid_payload");
  check("numeric credit wallet fields accepted", (await a.save("wallets", [wallet({ type: "credit", credit_limit: 3000000, last_statement_balance: -200000 })])).data[0].credit_limit === 3000000);
  check("string credit limit rejected", (await codes(() => a.save("wallets", [wallet({ type: "credit", credit_limit: "3000000" })]))) === "invalid_payload");
  check("category wallet ids must be strings", (await codes(() => a.save("categories", [category({ wallet_ids: [1] })]))) === "invalid_payload");
  check("travel active flag required", (await codes(() => a.save("travelEvents", [travelEvent({ active: "yes" })]))) === "invalid_payload");
  check("non-plain object rejected", (await codes(() => a.save("wallets", [Object.assign(wallet(), { description: new Date() })]))) === "invalid_payload");
  check("unknown resource rejected", (await codes(() => a.save("reports", []))) === "invalid_payload");
  check("invalid clock rejected", (await codes(() => a.save("wallets", [wallet()], -1))) === "invalid_payload");

  // The raw stored entry contains only cache fields and no credential material.
  const rawEntry = await rawGet(cacheKey(ORIGIN_A_NORMALIZED, OWNER_A, "wallets"));
  check("raw entry exists", !!rawEntry);
  const rawKeys = Object.keys(rawEntry || {}).sort();
  check(
    "raw entry stores only cache fields",
    JSON.stringify(rawKeys) === JSON.stringify(["cacheKey", "cachedAt", "data", "isFresh", "origin", "ownerId", "resource", "schemaVersion"].sort()),
    rawKeys,
  );
  check("raw entry contains no token", !/token|authorization|bearer|password|secret|api[_-]?key/i.test(JSON.stringify(rawEntry)));

  // Saving the same resource again replaces it instead of duplicating.
  const countBeforeOverwrite = await rawCount();
  await a.save("wallets", [wallet({ current_balance: 300000 })], SAVED_AT + 1000);
  check("saving again overwrites", (await a.load("wallets")).data[0].current_balance === 300000);
  check("saving again does not add a slot", (await rawCount()) === countBeforeOverwrite, await rawCount());

  // Corrupt or foreign records in the owner's own slot fail closed AND are purged.
  const keyForWallets = cacheKey(ORIGIN_A_NORMALIZED, OWNER_A, "wallets");
  const goodEntry = await rawGet(keyForWallets);
  await rawPut(Object.assign({}, goodEntry, { schemaVersion: 999 }));
  check("unknown schema fails closed", (await a.load("wallets")) === null);
  check("unknown schema is deleted", (await rawGet(keyForWallets)) === undefined);

  await rawPut(Object.assign({}, goodEntry, { data: "not-an-array" }));
  check("corrupt data fails closed", (await a.load("wallets")) === null);
  check("corrupt data is deleted", (await rawGet(keyForWallets)) === undefined);

  await rawPut(Object.assign({}, goodEntry, { data: [wallet({ id: "" })] }));
  check("invalid cached rows fail closed", (await a.load("wallets")) === null);
  check("invalid cached rows are deleted", (await rawGet(keyForWallets)) === undefined);

  await rawPut(Object.assign({}, goodEntry, { isFresh: true }));
  check("a record cannot claim freshness", (await a.load("wallets")) === null);
  check("freshness claim is deleted", (await rawGet(keyForWallets)) === undefined);

  await rawPut(Object.assign({}, goodEntry, { ownerId: OWNER_B }));
  check("a foreign-owner record is not returned", (await a.load("wallets")) === null);
  check("a foreign-owner record is deleted", (await rawGet(keyForWallets)) === undefined);

  await rawPut(Object.assign({}, goodEntry, { data: [Object.assign(wallet(), { meta: { token: "secret" } })] }));
  check("cached credentials fail closed", (await a.load("wallets")) === null);
  check("cached credentials are deleted", (await rawGet(keyForWallets)) === undefined);

  // A corrupt persisted transactions record fails closed and is removed too.
  const keyForTransactions = cacheKey(ORIGIN_A_NORMALIZED, OWNER_A, "transactions");
  const goodLedgerEntry = await rawGet(keyForTransactions);
  check("stored ledger entry exists before corruption", !!goodLedgerEntry);
  await rawPut(Object.assign({}, goodLedgerEntry, { data: [txn({ version: 0 })] }));
  check("cached zero ledger version fails closed", (await a.load("transactions")) === null);
  check("cached zero ledger version record is deleted", (await rawGet(keyForTransactions)) === undefined);

  await rawPut(Object.assign({}, goodLedgerEntry, { data: [txn({ owner_id: OWNER_B })] }));
  check("cached foreign ledger owner fails closed", (await a.load("transactions")) === null);
  check("cached foreign ledger record is deleted", (await rawGet(keyForTransactions)) === undefined);

  await rawPut(Object.assign({}, goodLedgerEntry, { data: [Object.assign(txn(), { access_token: "secret" })] }));
  check("cached ledger credentials fail closed", (await a.load("transactions")) === null);
  check("cached ledger credentials record is deleted", (await rawGet(keyForTransactions)) === undefined);

  await rawPut(Object.assign({}, goodLedgerEntry, { data: "not-an-array" }));
  check("corrupt ledger data fails closed", (await a.load("transactions")) === null);
  check("corrupt ledger record is deleted", (await rawGet(keyForTransactions)) === undefined);

  await a.save("wallets", [wallet()], SAVED_AT);
  await a.save("transactions", [txn()], SAVED_AT);

  // Scope clear removes only this owner+origin, leaving other scopes intact.
  await a.clear();
  check("clear removes this scope's wallets", (await a.load("wallets")) === null);
  check("clear removes this scope's categories", (await a.load("categories")) === null);
  check("clear removes this scope's travel events", (await a.load("travelEvents")) === null);
  check("clear removes this scope's transactions", (await a.load("transactions")) === null);
  check("clear leaves another origin intact", (await otherOrigin.load("wallets")).data[0].id === "wallet-origin-b");
  check("clear leaves another owner's wallet intact", (await b.load("wallets")).data[0].id === "wallet-b");
  check("clear leaves another owner's ledger intact", (await b.load("transactions")).data[0].id === "txn-b");

  // Logout purge removes one owner across every origin, leaving other owners.
  await a.save("wallets", [wallet()], SAVED_AT);
  const purged = await mod.purgeQuickAddReadCacheForOwner(OWNER_A);
  check("purge reports the removed owner rows", purged === 2, purged);
  check("purge clears this origin", (await a.load("wallets")) === null);
  check("purge clears every origin for the owner", (await otherOrigin.load("wallets")) === null);
  check("purge leaves other owners intact", (await b.load("wallets")).data[0].id === "wallet-b");

  // Storage failures fail closed: no in-memory or keyless fallback.
  const realOpen = indexedDB.open;
  indexedDB.open = function () { throw new DOMException("denied", "SecurityError"); };
  const openCode = await codes(() => mod.openQuickAddReadCache({ ownerId: OWNER_A, origin: ORIGIN_A }));
  indexedDB.open = realOpen;
  check("storage open failure fails closed", openCode === "storage_unavailable", openCode);

  const realPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function () { throw new DOMException("full", "QuotaExceededError"); };
  const writeCode = await codes(() => b.save("wallets", [wallet({ id: "wallet-b", current_balance: 999999 })]));
  IDBObjectStore.prototype.put = realPut;
  check("storage write failure fails closed", writeCode === "storage_unavailable", writeCode);
  const afterFailure = await b.load("wallets");
  check("failed save does not overwrite the cached value", !!afterFailure && afterFailure.data[0].current_balance === 9000, afterFailure && afterFailure.data[0].current_balance);

  await a.close();
  await b.close();
  await otherOrigin.close();
  await dropDatabase();
  return { results };
}`;

const chromeProfile = await mkdtemp(path.join(tmpdir(), "mypocket-read-cache-browser-"));
const chromePath = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let chrome;
let socket;
try {
  await server.listen();
  const port = server.httpServer.address().port;

  chrome = spawn(chromePath, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const endpoint = await new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error("Chrome startup timeout")), 15000);
    chrome.once("error", reject);
    chrome.stderr.on("data", chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  socket = new WebSocket(endpoint);
  await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
  let nextID = 0;
  const pending = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (!pending.has(message.id)) return;
    const item = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextID;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const call = (method, params = {}) => send(method, params, sessionId);
  const evaluate = async expression => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };

  await call("Page.navigate", { url: `http://127.0.0.1:${port}/__quick_add_read_cache_harness` });
  await evaluate("document.readyState === 'complete' || document.readyState === 'interactive'");
  const report = await evaluate(`(${suite})()`);
  assert.ok(report && !report.fatal, report && report.fatal);
  const failed = report.results.filter(result => !result.pass);
  assert.deepEqual(failed, [], `failed read-cache checks: ${JSON.stringify(failed, null, 2)}`);
  console.log(`PASS: real Chromium IndexedDB Quick Add read cache — ${report.results.length}/${report.results.length} checks on ${DB_NAME}/${STORE}.`);
} finally {
  socket?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise(resolve => chrome.once("exit", resolve));
  }
  await server.close();
  await rm(chromeProfile, { recursive: true, force: true });
}
