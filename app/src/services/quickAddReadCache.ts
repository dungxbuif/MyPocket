/**
 * Owner + API-origin scoped, durable read cache for Quick Add dependencies.
 *
 * Quick Add needs wallets, categories and (optionally) travel events, and the
 * cold offline editor follow-up needs the last authenticated ledger
 * rows, before it can render a trustworthy form. This service stores the
 * result of a *successful authenticated GET* in IndexedDB so a reopened page
 * can paint the last-known lists instead of showing an empty form. It performs
 * no HTTP, auth or capability work itself: callers save only after an
 * authenticated GET succeeded and load only for the owner that owns the
 * current session.
 *
 * Deliberate limits (browser offline parity, Slice F):
 * - A loaded record is *last known*, never fresh. `isFresh` is always `false`
 *   and consumers must refresh in the background before presenting anything as
 *   current. Cached wallet balances therefore must not be shown as fresh.
 * - No bearer token, refresh token, API key or password is ever stored here.
 * - Records are namespaced by normalized API origin + owner id. A record with a
 *   different owner/origin under the same slot is treated as corruption and
 *   deleted instead of being returned.
 * - Absent, unreadable or malformed data fails closed (`null` for loads,
 *   `storage_unavailable` for writes); there is no in-memory fallback.
 * - IndexedDB is protected only by the browser/OS profile. This is weaker than
 *   the native Keychain-backed cache and must not be described as encrypted at
 *   rest.
 *
 * Contract: docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md and
 * docs/work/tickets/WEB-OFFLINE-PARITY-20261208-AUDIT.md (Slice F).
 * Native reference: mobile-ios/MyPocketIOS/Core/Offline/MPReadThroughCache.swift.
 */
import type { Category } from "./categories";
import { resolveStorageOrigin } from "./ownerScopedStorage";
import type { Transaction } from "./transactions";
import type { TravelEvent } from "./travel";
import type { Wallet } from "./wallets";

export const QUICK_ADD_CACHE_RESOURCES = ["wallets", "categories", "travelEvents", "transactions"] as const;

export type QuickAddCacheResource = (typeof QUICK_ADD_CACHE_RESOURCES)[number];

export type QuickAddCachePayloads = {
  wallets: readonly Wallet[];
  categories: readonly Category[];
  travelEvents: readonly TravelEvent[];
  /** Server ledger rows; each must carry a positive integer `version` and
   *  the bound owner's `owner_id`. */
  transactions: readonly Transaction[];
};

export type QuickAddCacheRecord<R extends QuickAddCacheResource = QuickAddCacheResource> = Readonly<{
  schemaVersion: 1;
  ownerId: string;
  /** Normalized API origin the authenticated GET was served from. */
  origin: string;
  resource: R;
  /** When the successful GET result was saved (milliseconds since epoch). */
  cachedAt: number;
  /** Always false: the value is last known, not a fresh server answer. */
  isFresh: false;
  data: readonly QuickAddCachePayloads[R][number][];
}>;

export type QuickAddReadCacheFailureCode =
  | "storage_unavailable"
  | "invalid_account"
  | "invalid_payload"
  | "owner_mismatch";

export class QuickAddReadCacheError extends Error {
  readonly code: QuickAddReadCacheFailureCode;

  constructor(code: QuickAddReadCacheFailureCode, message: string = code) {
    super(message);
    this.name = "QuickAddReadCacheError";
    this.code = code;
  }
}

export type QuickAddReadCacheOptions = {
  /** Owner id from the authenticated session that performed the GET. */
  ownerId: string;
  /** Explicit origin for tests/future servers; defaults to the API base URL. */
  origin?: string;
};

export type QuickAddReadCache = {
  /** Saves a successful authenticated GET result for this owner/origin. */
  save<R extends QuickAddCacheResource>(
    resource: R,
    data: QuickAddCachePayloads[R],
    now?: number,
  ): Promise<QuickAddCacheRecord<R>>;
  /** Returns the last-known value, or `null` when absent/corrupt/foreign. */
  load<R extends QuickAddCacheResource>(resource: R): Promise<QuickAddCacheRecord<R> | null>;
  /** Logout/account boundary: removes every cached resource for this scope. */
  clear(): Promise<void>;
  close(): Promise<void>;
};

const DB_NAME = "mypocket.quickadd.readcache";
const DB_VERSION = 1;
const ENTRIES = "entries";
const MAX_ITEMS = 5000;

// Credential-like keys are refused at any depth. A read cache must never become
// a token store, even if a caller accidentally passes a session-shaped object.
const FORBIDDEN_KEY_PATTERN =
  /^(?:access_?token|refresh_?token|id_?token|token|authorization|bearer|password|passcode|secret|api_?key)$/i;

const WALLET_TYPES: ReadonlySet<string> = new Set(["basic", "goal", "credit"]);

function invalid(message: string): never {
  throw new QuickAddReadCacheError("invalid_payload", message);
}

function accountIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value === value.trim() && !value.includes("\u0000");
}

function identifier(value: unknown): value is string {
  return accountIdentifier(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** Deep JSON clone that rejects anything IndexedDB/JSON would silently lose. */
function cloneJSON(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid("non-finite number");
    return value;
  }
  if (Array.isArray(value)) return value.map(cloneJSON);
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) invalid("non-plain object");
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY_PATTERN.test(key)) invalid("credential-like field");
      Object.defineProperty(copy, key, {
        value: cloneJSON((value as Record<string, unknown>)[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy;
  }
  return invalid("unsupported value");
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      freezeDeep((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function requiredString(item: Record<string, unknown>, key: string): string {
  if (!identifier(item[key])) invalid(`${key} must be a non-empty string`);
  return item[key] as string;
}

function requiredBoolean(item: Record<string, unknown>, key: string): boolean {
  if (typeof item[key] !== "boolean") invalid(`${key} must be a boolean`);
  return item[key] as boolean;
}

function requiredFiniteNumber(item: Record<string, unknown>, key: string): number {
  if (typeof item[key] !== "number" || !Number.isFinite(item[key])) invalid(`${key} must be a finite number`);
  return item[key] as number;
}

/** Versions and ordinary amounts are financial primitives: only a safe
 *  positive integer is trustworthy enough to freeze and replay against. */
function requiredPositiveInteger(item: Record<string, unknown>, key: string): number {
  const value = item[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) invalid(`${key} must be a positive integer`);
  return value;
}

function optionalNullableString(item: Record<string, unknown>, key: string): void {
  if (!hasOwn(item, key)) return;
  const value = item[key];
  if (value !== null && typeof value !== "string") invalid(`${key} must be a string or null`);
}

function optionalNullableNumber(item: Record<string, unknown>, key: string): void {
  if (!hasOwn(item, key)) return;
  const value = item[key];
  if (value !== null && (typeof value !== "number" || !Number.isFinite(value))) invalid(`${key} must be a finite number or null`);
}

function requiredStringArray(item: Record<string, unknown>, key: string): void {
  const value = item[key];
  if (!Array.isArray(value) || !value.every(identifier)) invalid(`${key} must be an array of ids`);
}

/**
 * Wallets are a normal read for Quick Add. `owner_id` is optional in the API
 * shape, but if present it must match the bound owner.
 */
function validateWallet(item: Record<string, unknown>, ownerId: string): void {
  requiredString(item, "id");
  requiredString(item, "name");
  const type = requiredString(item, "type");
  if (!WALLET_TYPES.has(type)) invalid("unsupported wallet type");
  requiredString(item, "currency");
  requiredFiniteNumber(item, "opening_balance");
  requiredFiniteNumber(item, "current_balance");
  requiredBoolean(item, "is_in_total");
  optionalNullableString(item, "description");
  optionalNullableString(item, "target_date");
  optionalNullableNumber(item, "credit_limit");
  optionalNullableNumber(item, "last_statement_balance");
  checkOwner(item, ownerId, false);
}

function validateCategory(item: Record<string, unknown>, ownerId: string): void {
  requiredString(item, "id");
  requiredString(item, "kind");
  requiredString(item, "name");
  requiredString(item, "icon_key");
  requiredBoolean(item, "is_system");
  requiredStringArray(item, "wallet_ids");
  // System categories legitimately have no owner; a personal category must.
  checkOwner(item, ownerId, false);
}

function validateTravelEvent(item: Record<string, unknown>, ownerId: string): void {
  requiredString(item, "id");
  requiredString(item, "name");
  requiredBoolean(item, "active");
  requiredString(item, "created_at");
  requiredString(item, "updated_at");
  optionalNullableString(item, "context");
  optionalNullableString(item, "starts_on");
  optionalNullableString(item, "ends_on");
  optionalNullableString(item, "wallet_id");
  optionalNullableString(item, "completed_at");
  checkOwner(item, ownerId, true);
}

const TRANSACTION_TYPES: ReadonlySet<string> = new Set(["income", "expense", "adjustment"]);

/**
 * Cache the complete ledger so offline totals and lists never silently omit
 * adjustment, transfer or credit rows. Editor eligibility is decided by the
 * consumer; this read cache only validates ownership and safe row primitives.
 */
function validateTransaction(item: Record<string, unknown>, ownerId: string): void {
  requiredString(item, "id");
  const type = requiredString(item, "type");
  if (!TRANSACTION_TYPES.has(type)) invalid("unsupported transaction type");
  requiredString(item, "wallet_id");
  requiredPositiveInteger(item, "amount");
  requiredPositiveInteger(item, "version");
  requiredBoolean(item, "included_in_reports");
  const occurredAt = requiredString(item, "occurred_at");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(occurredAt) || Number.isNaN(Date.parse(occurredAt))) {
    invalid("occurred_at must be RFC 3339");
  }
  checkOwner(item, ownerId, true);
}

/**
 * Rejects a payload whose rows belong to another owner. This is the second
 * guard against cross-owner leakage after the storage namespace itself.
 */
function checkOwner(item: Record<string, unknown>, ownerId: string, required: boolean): void {
  if (!hasOwn(item, "owner_id")) {
    if (required) throw new QuickAddReadCacheError("owner_mismatch", "owner_id is required");
    return;
  }
  const value = item.owner_id;
  if (value === null) {
    if (required) throw new QuickAddReadCacheError("owner_mismatch", "owner_id is required");
    return;
  }
  if (typeof value !== "string" || value.trim() === "" || value.includes("\u0000")) {
    invalid("owner_id must be a non-empty string");
  }
  if (value !== ownerId) throw new QuickAddReadCacheError("owner_mismatch", "row belongs to another owner");
}

function validateItem(resource: QuickAddCacheResource, item: Record<string, unknown>, ownerId: string): void {
  if (resource === "wallets") validateWallet(item, ownerId);
  else if (resource === "categories") validateCategory(item, ownerId);
  else if (resource === "transactions") validateTransaction(item, ownerId);
  else validateTravelEvent(item, ownerId);
}

/**
 * Validates and freezes a cache payload. Rows are kept as the server returned
 * them (so a refresh can patch in place), but every list must be structurally
 * sound and owner-consistent before it can be stored or returned.
 */
function validatePayload<R extends QuickAddCacheResource>(
  resource: R,
  data: unknown,
  ownerId: string,
): readonly QuickAddCachePayloads[R][number][] {
  if (!Array.isArray(data)) invalid("payload must be an array");
  if (data.length > MAX_ITEMS) invalid("payload is too large");

  const seen = new Set<string>();
  const items = data.map((raw) => {
    const cloned = cloneJSON(raw);
    if (!isRecord(cloned)) invalid("each row must be an object");
    validateItem(resource, cloned, ownerId);
    const id = cloned.id as string;
    if (seen.has(id)) invalid("duplicate row id");
    seen.add(id);
    return Object.freeze(cloned);
  });
  return Object.freeze(items) as readonly QuickAddCachePayloads[R][number][];
}

function freezeRecord<R extends QuickAddCacheResource>(record: QuickAddCacheRecord<R>): QuickAddCacheRecord<R> {
  return Object.freeze({ ...record, data: freezeDeep(record.data) });
}

function isResource(value: unknown): value is QuickAddCacheResource {
  return typeof value === "string" && (QUICK_ADD_CACHE_RESOURCES as readonly string[]).includes(value);
}

type StoredEntry = QuickAddCacheRecord & {
  cacheKey: string;
};

function parseStoredEntry<R extends QuickAddCacheResource>(
  stored: unknown,
  resource: R,
  ownerId: string,
  origin: string,
): QuickAddCacheRecord<R> | null {
  if (!isRecord(stored)) return null;
  if (stored.schemaVersion !== 1) return null;
  if (stored.ownerId !== ownerId || stored.origin !== origin || stored.resource !== resource) return null;
  if (stored.isFresh !== false) return null;
  if (typeof stored.cachedAt !== "number" || !Number.isSafeInteger(stored.cachedAt) || stored.cachedAt < 0) return null;
  if (!Array.isArray(stored.data)) return null;
  try {
    const data = validatePayload(resource, stored.data, ownerId);
    return freezeRecord({
      schemaVersion: 1,
      ownerId,
      origin,
      resource,
      cachedAt: stored.cachedAt,
      isFresh: false,
      data,
    } as QuickAddCacheRecord<R>);
  } catch {
    // Any malformed, credential-shaped or foreign row makes the whole record
    // untrustworthy. The caller gets `null` and the slot is deleted.
    return null;
  }
}

function cacheKey(origin: string, ownerId: string, resource: QuickAddCacheResource): string {
  return JSON.stringify([origin, ownerId, resource]);
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("transaction failed"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable"));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(ENTRIES)) {
        const store = database.createObjectStore(ENTRIES, { keyPath: "cacheKey" });
        store.createIndex("scope", ["origin", "ownerId"]);
        store.createIndex("owner", "ownerId");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

function storageFailure(error: unknown): QuickAddReadCacheError {
  if (error instanceof QuickAddReadCacheError) return error;
  return new QuickAddReadCacheError("storage_unavailable", error instanceof Error ? error.message : String(error));
}

/**
 * Opens a cache bound to one `(ownerId, origin)` scope. The scope is fixed for
 * the lifetime of the returned adapter; an account switch must close it and
 * open a new one (or call `clear` on the old owner's scope).
 */
export async function openQuickAddReadCache(options: QuickAddReadCacheOptions): Promise<QuickAddReadCache> {
  if (!options || !accountIdentifier(options.ownerId)) {
    throw new QuickAddReadCacheError("invalid_account", "owner id is required");
  }
  const ownerId = options.ownerId;
  const origin = resolveStorageOrigin(options.origin);
  if (!origin) throw new QuickAddReadCacheError("invalid_account", "origin is empty");

  let database: IDBDatabase;
  try {
    database = await openDatabase();
  } catch (error) {
    throw storageFailure(error);
  }

  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw storageFailure(error);
    }
  };

  const save: QuickAddReadCache["save"] = (resource, data, now = Date.now()) =>
    run(async () => {
      if (!isResource(resource)) invalid("unsupported resource");
      if (!Number.isSafeInteger(now) || now < 0) invalid("invalid clock");
      const validated = validatePayload(resource, data, ownerId);
      const record = freezeRecord({
        schemaVersion: 1,
        ownerId,
        origin,
        resource,
        cachedAt: now,
        isFresh: false,
        data: validated,
      } as QuickAddCacheRecord<typeof resource>);

      const transaction = database.transaction(ENTRIES, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const entry: StoredEntry = {
          ...(record as QuickAddCacheRecord),
          cacheKey: cacheKey(origin, ownerId, resource),
        };
        transaction.objectStore(ENTRIES).put(entry);
        await finished;
        return record;
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          // already finished
        }
        throw error;
      }
    });

  const load: QuickAddReadCache["load"] = (resource) =>
    run(async () => {
      if (!isResource(resource)) invalid("unsupported resource");
      const key = cacheKey(origin, ownerId, resource);
      const transaction = database.transaction(ENTRIES, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(ENTRIES);
        const stored = (await requestValue(store.get(key))) as unknown;
        if (stored === undefined) {
          await finished;
          return null;
        }
        const parsed = parseStoredEntry(stored, resource, ownerId, origin);
        if (parsed === null) {
          // Corrupt, unserializable or foreign-owner record: never leak it.
          store.delete(key);
          await finished;
          return null;
        }
        await finished;
        return parsed;
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          // already finished
        }
        throw error;
      }
    });

  const clear: QuickAddReadCache["clear"] = () =>
    run(async () => {
      const transaction = database.transaction(ENTRIES, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(ENTRIES);
        const keys = await requestValue(store.index("scope").getAllKeys([origin, ownerId]));
        for (const key of keys) store.delete(key);
        await finished;
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          // already finished
        }
        throw error;
      }
    });

  const close: QuickAddReadCache["close"] = async () => {
    database.close();
  };

  return { save, load, clear, close };
}

/**
 * Logout/account boundary. Removes every cached resource for one owner across
 * every API origin on this device, leaving other owners untouched. The caller
 * should invoke this only after the session is no longer valid.
 */
export async function purgeQuickAddReadCacheForOwner(ownerId: string): Promise<number> {
  if (!accountIdentifier(ownerId)) {
    throw new QuickAddReadCacheError("invalid_account", "owner id is required");
  }
  let database: IDBDatabase;
  try {
    database = await openDatabase();
  } catch (error) {
    throw storageFailure(error);
  }
  try {
    const transaction = database.transaction(ENTRIES, "readwrite");
    const finished = transactionDone(transaction);
    finished.catch(() => undefined);
    try {
      const store = transaction.objectStore(ENTRIES);
      const keys = await requestValue(store.index("owner").getAllKeys(ownerId));
      for (const key of keys) store.delete(key);
      await finished;
      return keys.length;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // already finished
      }
      throw error;
    }
  } catch (error) {
    throw storageFailure(error);
  } finally {
    database.close();
  }
}
