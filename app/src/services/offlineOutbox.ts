/**
 * Durable browser outbox for keyed `transaction.create` / `transfer.create`.
 *
 * One adapter is bound to a single `(owner, normalized API origin)` scope. Rows
 * live in IndexedDB (never CacheStorage, never memory-only) so an offline Save
 * survives a tab restart. The store performs no HTTP, auth, capability check or
 * UI work: a caller claims the oldest eligible intent under a bounded lease,
 * sends the frozen body with the frozen key, then settles with the lease token.
 *
 * Contract: docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md.
 * Created-row dependency design:
 * docs/work/tickets/WEB-OFFLINE-CREATED-ROW-DEPENDENCIES-20261210-DETAIL_DESIGN.md.
 * Native reference: OutboxStore.swift / OutboxModels.swift (states, frozen
 * `auto_link_travel: false`, FIFO lease, CAS settle, blockedAuth logout hold,
 * expired-lease replay with the same key/body).
 *
 * Browser difference: rows are protected only by the browser/OS profile; there
 * is no Keychain-equivalent at-rest encryption.
 */
import { resolveStorageOrigin } from "./ownerScopedStorage";
import {
  MAX_TRANSACTION_PEOPLE,
  MAX_TRANSACTION_PERSON_RUNES,
  MAX_TRANSACTION_LOCATION_RUNES,
} from "./transactions";

export const OFFLINE_OUTBOX_OPERATIONS = [
  "transaction.create",
  "transfer.create",
  "transaction.update",
  "transaction.delete",
] as const;

export type OfflineOutboxOperation = (typeof OFFLINE_OUTBOX_OPERATIONS)[number];

export const OFFLINE_OUTBOX_CREATE_OPERATIONS = ["transaction.create", "transfer.create"] as const;
export const OFFLINE_OUTBOX_MUTATION_OPERATIONS = ["transaction.update", "transaction.delete"] as const;

export type OfflineOutboxCreateOperation = (typeof OFFLINE_OUTBOX_CREATE_OPERATIONS)[number];
export type OfflineOutboxMutationOperation = (typeof OFFLINE_OUTBOX_MUTATION_OPERATIONS)[number];

export type OfflineOutboxState =
  | "pending"
  | "sending"
  | "applied"
  | "retryWait"
  | "conflict"
  | "rejected"
  | "blockedAuth"
  | "cancelled";

export type OfflineOutboxFailureCode =
  | "storage_unavailable"
  | "invalid_payload"
  | "invalid_account"
  | "intent_conflict"
  | "target_busy"
  | "invalid_state"
  | "lease_lost"
  | "corrupt_store";

export class OfflineOutboxError extends Error {
  readonly code: OfflineOutboxFailureCode;

  constructor(code: OfflineOutboxFailureCode, message: string = code) {
    super(message);
    this.name = "OfflineOutboxError";
    this.code = code;
  }
}

export type OfflineOutboxBody = Readonly<Record<string, unknown>>;

export type OfflineOutboxRow = Readonly<{
  schemaVersion: 1;
  rowId: string;
  ownerId: string;
  origin: string;
  operation: OfflineOutboxOperation;
  idempotencyKey: string;
  /**
   * Server row id for a `transaction.update` / `transaction.delete` intent.
   * Always null for creates. It stays outside the JSON body so the DELETE wire
   * shape only carries `expected_version` while identity still includes the
   * exact target.
   */
  targetId: string | null;
  body: OfflineOutboxBody;
  createdAt: number;
  sequence: number;
  state: OfflineOutboxState;
  attemptCount: number;
  nextAttemptAt: number | null;
  leaseId: string | null;
  leaseExpiresAt: number | null;
  lastErrorCode: string | null;
  /** Verified positive create receipt version, persisted before dependent writes. */
  serverVersion?: number;
  updatedAt: number;
}>;

export type OfflineOutboxIntent = {
  operation: OfflineOutboxOperation;
  /** UUID. Normalized to lowercase and frozen with the body. */
  idempotencyKey: string;
  body: Record<string, unknown>;
  /** Required for update/delete, absent/null for create operations. */
  targetId?: string | null;
};

export type OfflineOutboxOutcome =
  | { type: "applied"; resourceIds: readonly string[]; resourceVersion?: number }
  | { type: "retry"; at: number; errorCode: string }
  | { type: "conflict"; errorCode: string }
  | { type: "rejected"; errorCode: string };

export type OfflineOutboxClaim = Readonly<{
  row: OfflineOutboxRow;
  leaseId: string;
  leaseExpiresAt: number;
}>;

export type OfflineOutboxOptions = {
  ownerId: string;
  /** Explicit origin for tests/future servers; defaults to the API base URL. */
  origin?: string;
  /** Bounded in milliseconds. Defaults to one minute. */
  leaseDurationMs?: number;
};

export type OfflineOutbox = {
  enqueue: (intent: OfflineOutboxIntent, now?: number) => Promise<OfflineOutboxRow>;
  list: () => Promise<OfflineOutboxRow[]>;
  /**
   * Atomically claims the oldest non-terminal row that is not dependency-held:
   * a mutation whose target matches a queued client-id create in this scope is
   * skipped while that parent waits or is terminal/cancelled, so held children
   * never starve later unrelated rows. The parent states are read in the same
   * IndexedDB transaction as the claim.
   */
  claimNext: (now?: number) => Promise<OfflineOutboxClaim | null>;
  /** Compare-and-swap on the lease token. A stale token throws `lease_lost`. */
  settle: (input: { rowId: string; leaseId: string; outcome: OfflineOutboxOutcome }) => Promise<OfflineOutboxRow>;
  /**
   * Explicitly abandon a terminal create/update/delete failure; retains the
   * audit row. Abandoning a terminal create also cancels its waiting dependent
   * mutations for the frozen client row id in the same owner-bound IndexedDB
   * transaction, so no orphaned child stays queued behind a dead parent.
   */
  cancelTerminal: (rowId: string, now?: number) => Promise<OfflineOutboxRow>;
  /**
   * Cancel an unsent `transaction.create` in one IndexedDB readwrite
   * transaction: allowed only while this owner's row is still `pending`,
   * `retryWait`, or `blockedAuth` with `attemptCount === 0` and no lease, so no POST DELETE or
   * create replay can follow. The row is kept as a `cancelled` audit record
   * with its frozen body and idempotency key, and `claimNext` can never pick
   * it up. Any waiting dependent mutation for its client row id is cancelled
   * in the same transaction, so it can never be stranded behind a create that
   * will never be sent. Any sent, attempted, applied or terminal row throws
   * `invalid_state` without writing.
   */
  cancelUnsentCreate: (rowId: string, now?: number) => Promise<OfflineOutboxRow>;
  /**
   * Atomically rewrite the frozen body of this owner's provably unsent
   * ordinary `transaction.create` in one IndexedDB readwrite transaction:
   * allowed only while the row is still `pending`, `retryWait`, or `blockedAuth` with
   * `attemptCount === 0` and no lease, so no POST can ever have carried the
   * old body and idempotent replay under the same key stays exact. The
   * idempotency key, row id, client `body.id`, owner, origin, sequence and the
   * frozen `travel_event_id` are preserved and `auto_link_travel` stays
   * `false`; the caller supplies the complete set of edited ordinary fields,
   * which are validated with the full create contract (`invalid_payload` on
   * any weakness, a changed client row id or a changed travel decision).
   * Anything sent, attempted, applied, terminal, cancelled, foreign-owner,
   * foreign-origin, legacy-no-ID or unknown throws `invalid_state` without
   * writing, so a sender claim that leased the row first fails the rewrite
   * closed.
   */
  rewriteUnsentCreate: (rowId: string, editedBody: Record<string, unknown>, now?: number) => Promise<OfflineOutboxRow>;
  /** Logout: hold pending/sending/retry rows for this owner. */
  blockForAuth: (now?: number) => Promise<void>;
  /** Same-owner login: release this owner's held rows. */
  resumeAuth: (now?: number) => Promise<void>;
  close: () => Promise<void>;
};

const DB_NAME = "mypocket.offline.outbox";
const DB_VERSION = 1;
const INTENTS = "intents";
const META = "meta";
const DEFAULT_LEASE_MS = 60_000;
const MAX_LEASE_MS = 15 * 60_000;
const WAITING_STATES: ReadonlySet<OfflineOutboxState> = new Set(["pending", "sending", "retryWait", "blockedAuth"]);

/** A first capability rejection happens before HTTP, even though claimNext leased once. */
export function isProvablyUnsentCreate(row: OfflineOutboxRow): boolean {
  return row.operation === "transaction.create" &&
    (row.state === "pending" || row.state === "retryWait" || row.state === "blockedAuth") &&
    row.leaseId === null && row.leaseExpiresAt === null &&
    (row.attemptCount === 0 || (row.attemptCount === 1 && typeof row.lastErrorCode === "string" && row.lastErrorCode.startsWith("CAPABILITY_")));
}

// Strict RFC 3339 instant; offsets are accepted so the frozen form may keep
// the owner's timezone. Date-only/lenient dates and rolled-over dates fail.
const INSTANT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_CODE_PATTERN = /^[A-Za-z0-9_]{1,128}$/;

function invalid(message: string): never {
  throw new OfflineOutboxError("invalid_payload", message);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value === value.trim() && !value.includes("\u0000");
}

function accountIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value === value.trim() && !value.includes("\u0000");
}

function instant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = INSTANT_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7];
  const sign = match[8];
  const offsetHour = match[9] ? Number(match[9]) : 0;
  const offsetMinute = match[10] ? Number(match[10]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (offsetHour > 23 || offsetMinute > 59) return null;
  const millis = fraction ? Math.floor(Number(`0.${fraction}`) * 1000) : 0;
  const value_ = new Date(0);
  value_.setUTCFullYear(year, month - 1, day);
  value_.setUTCHours(hour, minute, second, millis);
  if (
    value_.getUTCFullYear() !== year ||
    value_.getUTCMonth() !== month - 1 ||
    value_.getUTCDate() !== day ||
    value_.getUTCHours() !== hour ||
    value_.getUTCMinutes() !== minute ||
    value_.getUTCSeconds() !== second
  ) {
    return null;
  }
  const offsetMillis = (sign === "-" ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60_000;
  return value_.getTime() - offsetMillis;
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

/** Content identity: sorted keys and `occurred_at` compared as an instant. */
function contentKey(body: Record<string, unknown>, targetId: string | null): string {
  return JSON.stringify({ targetId, body: canonical(body) });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      const milliseconds = key === "occurred_at" && typeof item === "string" ? instant(item) : null;
      sorted[key] = milliseconds === null ? canonical(item) : milliseconds;
    }
    return sorted;
  }
  return value;
}

type PreparedIntent = { identity: string[]; contentKey: string; row: OfflineOutboxRow };

function positiveVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    invalid("expected_version must be a positive integer");
  }
  return value;
}

/**
 * Frozen ordinary `transaction.create` / `transaction.update` detail contract
 * for the `transaction_details_v1` fields: `with` must already be the fully
 * normalized people list (trimmed, collapsed-whitespace, nonempty,
 * case-insensitively unique names within the 10/80 limits) and `location_label`
 * must already be trimmed text within 200 runes. Key presence is the write
 * signal: an empty array/empty text clears, an omitted key preserves.
 * `remind_at` is never a web field, so even a null occurrence is rejected —
 * the web cannot claim a reminder on any wire body.
 */
export function validateFrozenTransactionDetailBody(body: Record<string, unknown>): void {
  if (Object.prototype.hasOwnProperty.call(body, "remind_at")) {
    const remindAt = body.remind_at;
    if (typeof remindAt !== "string") invalid("remind_at must be an RFC 3339 instant or empty string");
    if (remindAt !== "" && instant(remindAt) === null) invalid("remind_at must be an RFC 3339 instant");
  }
  const people = body.with;
  if (people !== undefined) {
    if (!Array.isArray(people)) invalid("with must be an array of names");
    if (people.length > MAX_TRANSACTION_PEOPLE) invalid("with exceeds the people limit");
    const seen = new Set<string>();
    for (const name of people) {
      if (typeof name !== "string" || name === "") invalid("a person name must be a nonempty string");
      if (name !== name.trim() || name !== name.split(/\s+/).filter((part) => part !== "").join(" ")) {
        invalid("a person name must already be normalized");
      }
      if (Array.from(name).length > MAX_TRANSACTION_PERSON_RUNES) invalid("a person name exceeds the length limit");
      const folded = name.toLowerCase();
      if (seen.has(folded)) invalid("person names must be case-insensitively unique");
      seen.add(folded);
    }
  }
  const location = body.location_label;
  if (location !== undefined) {
    if (typeof location !== "string") invalid("location_label must be a string");
    if (location !== location.trim()) invalid("location_label must already be trimmed");
    if (Array.from(location).length > MAX_TRANSACTION_LOCATION_RUNES) invalid("location_label exceeds the length limit");
  }
}

/**
 * Full ordinary `transaction.create` body contract, shared by enqueue and the
 * unsent-create rewrite so an edited draft can never be weaker than a fresh
 * one. Only the shape is checked here; wrapping key/travel policy is frozen
 * by the callers.
 */
function validateOrdinaryCreateBody(body: Record<string, unknown>): void {
  const amount = body.amount;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) invalid("amount must be a positive integer");
  if (instant(body.occurred_at) === null) invalid("occurred_at must be an RFC 3339 instant");
  if (body.id !== undefined && (typeof body.id !== "string" || !UUID_PATTERN.test(body.id) || body.id !== body.id.toLowerCase())) invalid("id must be a canonical lowercase UUID");
  if (!identifier(body.wallet_id)) invalid("wallet_id");
  if (!identifier(body.category_id)) invalid("category_id");
  if (body.type !== "income" && body.type !== "expense") invalid("type");
  if (body.jar_id !== undefined && body.jar_id !== null && !identifier(body.jar_id)) invalid("jar_id");
  if (!Object.prototype.hasOwnProperty.call(body, "travel_event_id")) invalid("travel_event_id must be explicit");
  if (body.travel_event_id !== null && !identifier(body.travel_event_id)) invalid("travel_event_id");
  if (typeof body.included_in_reports !== "boolean") invalid("included_in_reports");
  validateFrozenTransactionDetailBody(body);
}

function prepareIntent(intent: OfflineOutboxIntent, now: number, ownerId: string, origin: string): PreparedIntent {
  if (!intent || typeof intent !== "object") invalid("intent must be an object");
  if (!(OFFLINE_OUTBOX_OPERATIONS as readonly string[]).includes(intent.operation)) invalid("unsupported operation");
  if (typeof intent.idempotencyKey !== "string" || !UUID_PATTERN.test(intent.idempotencyKey)) invalid("key must be a UUID");
  if (!Number.isSafeInteger(now) || now < 0) invalid("invalid clock");
  if (!intent.body || typeof intent.body !== "object" || Array.isArray(intent.body)) invalid("body must be an object");

  const body = cloneJSON(intent.body) as Record<string, unknown>;
  const isCreate = (OFFLINE_OUTBOX_CREATE_OPERATIONS as readonly string[]).includes(intent.operation);
  let targetId: string | null = null;

  if (isCreate) {
    if (intent.targetId !== undefined && intent.targetId !== null) invalid("creates must not carry a target id");
    const amount = body.amount;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) invalid("amount must be a positive integer");
    if (instant(body.occurred_at) === null) invalid("occurred_at must be an RFC 3339 instant");

    if (intent.operation === "transaction.create") {
      validateOrdinaryCreateBody(body);
      // Ordinary transactions never re-run server travel defaults on replay.
      body.auto_link_travel = false;
    } else {
      if (Object.prototype.hasOwnProperty.call(body, "id")) invalid("client id is only supported for ordinary transaction creates");
      if (!identifier(body.source_wallet_id) || !identifier(body.destination_wallet_id)) invalid("wallet ids");
      if (body.source_wallet_id === body.destination_wallet_id) invalid("transfer wallets must differ");
    }
  } else if (intent.operation === "transaction.update") {
    if (Object.prototype.hasOwnProperty.call(body, "id")) invalid("id is not an update field");
    if (!identifier(intent.targetId)) invalid("target id");
    targetId = intent.targetId;
    positiveVersion(body.expected_version);
    if (!identifier(body.wallet_id)) invalid("wallet_id");
    if (!identifier(body.category_id)) invalid("category_id");
    if (body.type !== "income" && body.type !== "expense") invalid("type");
    const updateAmount = body.amount;
    if (typeof updateAmount !== "number" || !Number.isSafeInteger(updateAmount) || updateAmount <= 0) invalid("amount must be a positive integer");
    if (instant(body.occurred_at) === null) invalid("occurred_at must be an RFC 3339 instant");
    if (body.jar_id !== undefined && body.jar_id !== null && !identifier(body.jar_id)) invalid("jar_id");
    if (typeof body.included_in_reports !== "boolean") invalid("included_in_reports");
    // This PATCH slice never changes travel; a travel edit must use the
    // versioned travel route instead of being silently ignored.
    if (Object.prototype.hasOwnProperty.call(body, "travel_event_id")) invalid("travel is not editable through this patch");
    if (Object.prototype.hasOwnProperty.call(body, "auto_link_travel")) invalid("auto_link_travel is create-only");
    validateFrozenTransactionDetailBody(body);
  } else {
    // transaction.delete: the target lives in the row; only the version is body.
    if (!identifier(intent.targetId)) invalid("target id");
    targetId = intent.targetId;
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== "expected_version") invalid("delete body must only carry expected_version");
    positiveVersion(body.expected_version);
  }

  const key = intent.idempotencyKey.toLowerCase();
  const row: OfflineOutboxRow = {
    schemaVersion: 1,
    rowId: crypto.randomUUID(),
    ownerId,
    origin,
    operation: intent.operation,
    idempotencyKey: key,
    targetId,
    body: freezeDeep(body),
    createdAt: now,
    sequence: 0,
    state: "pending",
    attemptCount: 0,
    nextAttemptAt: null,
    leaseId: null,
    leaseExpiresAt: null,
    lastErrorCode: null,
    updatedAt: now,
  };
  return { identity: [origin, ownerId, intent.operation, key], contentKey: contentKey(body, targetId), row };
}

/**
 * Old create rows were written before `targetId` existed. They remain valid and
 * are normalized to `null` on every read instead of being rewritten or dropped.
 */
function normalizeStoredRow(row: OfflineOutboxRow): OfflineOutboxRow {
  const targetId = row.targetId === undefined ? null : row.targetId;
  return row.targetId === targetId ? row : { ...row, targetId };
}

/**
 * Dependency safety gate for a mutation whose target is the frozen
 * `body.id` client row id of a queued ordinary create (the parent).
 *
 * The parent states are read from the same owner/origin scope — never across
 * owners — because the child's gate only reflects rows the sender could
 * actually settle. A parent that never existed here leaves the mutation an
 * ordinary server-row intent with unchanged semantics. The gate only controls
 * claimability and cancellation; it never invents or rewrites the child's
 * `expected_version` (receipt/version resolution belongs to the sender).
 */
type DependentCreateGate = "independent" | "waiting" | "released" | "blocked";

/** Maps client row id → states of every matching create in this scope. */
function dependentCreateStates(rows: readonly OfflineOutboxRow[]): Map<string, OfflineOutboxState[]> {
  const states = new Map<string, OfflineOutboxState[]>();
  for (const stored of rows) {
    const row = normalizeStoredRow(stored);
    if (row.operation !== "transaction.create") continue;
    const clientRowId = row.body.id;
    if (typeof clientRowId !== "string") continue;
    const existing = states.get(clientRowId);
    if (existing) existing.push(row.state);
    else states.set(clientRowId, [row.state]);
  }
  return states;
}

function classifyDependent(states: readonly OfflineOutboxState[] | undefined): DependentCreateGate {
  if (!states || states.length === 0) return "independent";
  // A waiting parent (pending/sending/retryWait/blockedAuth) holds the child:
  // the delete must not race ahead of the create it depends on.
  if (states.some((state) => WAITING_STATES.has(state))) return "waiting";
  // A terminal or cancelled parent blocks the child; only an explicit discard
  // of that parent (which cancels the child) can recover the pair.
  if (states.some((state) => state === "conflict" || state === "rejected" || state === "cancelled")) return "blocked";
  // Only an applied create — written after the sender validated the create
  // receipt — authorizes the child. It does not by itself prove the child's
  // version; the sender resolves the version from the receipt.
  return "released";
}

function freezeRow(row: OfflineOutboxRow): OfflineOutboxRow {
  return Object.freeze({ ...row, body: freezeDeep(row.body) });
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
      if (!database.objectStoreNames.contains(INTENTS)) {
        const store = database.createObjectStore(INTENTS, { keyPath: "rowId" });
        store.createIndex("identity", ["origin", "ownerId", "operation", "idempotencyKey"], { unique: true });
        store.createIndex("scope", ["origin", "ownerId"]);
      }
      if (!database.objectStoreNames.contains(META)) database.createObjectStore(META, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

function storageFailure(error: unknown): OfflineOutboxError {
  if (error instanceof OfflineOutboxError) return error;
  return new OfflineOutboxError("storage_unavailable", error instanceof Error ? error.message : String(error));
}

export async function openOfflineOutbox(options: OfflineOutboxOptions): Promise<OfflineOutbox> {
  if (!options || !accountIdentifier(options.ownerId)) throw new OfflineOutboxError("invalid_account");
  const ownerId = options.ownerId;
  const origin = resolveStorageOrigin(options.origin);
  if (!origin) throw new OfflineOutboxError("invalid_account", "origin is empty");
  const leaseMs = options.leaseDurationMs === undefined ? DEFAULT_LEASE_MS : options.leaseDurationMs;
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0 || leaseMs > MAX_LEASE_MS) invalid("leaseDurationMs out of bounds");

  let database: IDBDatabase;
  try {
    database = await openDatabase();
  } catch (error) {
    throw storageFailure(error);
  }
  const scope = [origin, ownerId];
  const scopeKey = JSON.stringify(scope);

  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw storageFailure(error);
    }
  };

  const bySequence = (left: OfflineOutboxRow, right: OfflineOutboxRow) => left.sequence - right.sequence;

  const enqueue: OfflineOutbox["enqueue"] = (intent, now = Date.now()) =>
    run(async () => {
      const prepared = prepareIntent(intent, now, ownerId, origin);
      const transaction = database.transaction([INTENTS, META], "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const existing = (await requestValue(store.index("identity").get(prepared.identity))) as OfflineOutboxRow | undefined;
        if (existing) {
          const normalizedExisting = normalizeStoredRow(existing);
          if (contentKey(normalizedExisting.body as Record<string, unknown>, normalizedExisting.targetId) !== prepared.contentKey) {
            throw new OfflineOutboxError("intent_conflict", "same identity with a different body");
          }
          await finished;
          return freezeRow(normalizedExisting);
        }
        // An edit/delete of a target that already has a non-terminal mutation is
        // refused outright: the initial slice never speculatively chains
        // versions. Creates carry no target and are unaffected.
        if (prepared.row.targetId !== null) {
          const rows = (await requestValue(store.index("scope").getAll(scope))) as OfflineOutboxRow[];
          const busy = rows.some((row) => {
            const normalized = normalizeStoredRow(row);
            return normalized.targetId === prepared.row.targetId && WAITING_STATES.has(normalized.state);
          });
          if (busy) {
            throw new OfflineOutboxError("target_busy", "another mutation for this transaction is still waiting");
          }
          // A dependent delete of a client-id create may queue behind that
          // create while it waits or once it is applied, but never behind a
          // terminal or cancelled create: that row will not exist, so the
          // child could only strand. Recovery is the parent's discard path.
          const gate = classifyDependent(dependentCreateStates(rows).get(prepared.row.targetId));
          if (gate === "blocked") {
            throw new OfflineOutboxError("invalid_state", "the client-id create for this target is terminal or cancelled");
          }
        }
        const meta = transaction.objectStore(META);
        const counter = (await requestValue(meta.get(scopeKey))) as { sequence?: unknown } | undefined;
        const sequence = Number.isSafeInteger(counter?.sequence) ? (counter?.sequence as number) + 1 : 1;
        meta.put({ key: scopeKey, sequence });
        const row: OfflineOutboxRow = { ...prepared.row, sequence };
        store.add(row);
        await finished;
        return freezeRow(row);
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const list: OfflineOutbox["list"] = () =>
    run(async () => {
      const transaction = database.transaction(INTENTS, "readonly");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      const rows = (await requestValue(transaction.objectStore(INTENTS).index("scope").getAll(scope))) as OfflineOutboxRow[];
      await finished;
      return rows.map(normalizeStoredRow).sort(bySequence).map(freezeRow);
    });

  const claimNext: OfflineOutbox["claimNext"] = (now = Date.now()) =>
    run(async () => {
      if (!Number.isSafeInteger(now) || now < 0) invalid("invalid clock");
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const rows = (await requestValue(store.index("scope").getAll(scope)) as OfflineOutboxRow[]).map(normalizeStoredRow).sort(bySequence);
        // The parent creates are read in the same IndexedDB transaction as the
        // claim, so a child cannot slip ahead of a parent settle that is still
        // committing. The scan stays FIFO except for dependency-held children.
        const createStates = dependentCreateStates(rows);
        const createRows = new Map<string, OfflineOutboxRow[]>();
        for (const row of rows) {
          if (row.operation !== "transaction.create" || typeof row.body.id !== "string") continue;
          createRows.set(row.body.id, [...(createRows.get(row.body.id) ?? []), row]);
        }
        for (const head of rows) {
          if (!WAITING_STATES.has(head.state)) continue;
          let resolvedBody = head.body;
          if (head.targetId !== null) {
            const gate = classifyDependent(createStates.get(head.targetId));
            // A child behind a waiting parent is held; behind a terminal or
            // cancelled parent it stays blocked for paired recovery. Either way
            // the scan continues so unrelated later rows are never starved.
            if (gate === "waiting" || gate === "blocked") continue;
            if (gate === "released") {
              const parents = createRows.get(head.targetId);
              const parentVersion = parents?.length === 1 ? parents[0].serverVersion : undefined;
              // An old applied create without a persisted receipt version is
              // insufficient proof for a versioned dependent write.
              if (typeof parentVersion !== "number" || !Number.isSafeInteger(parentVersion) || parentVersion <= 0) continue;
              const frozenExpected = head.body.expected_version;
              if (typeof frozenExpected !== "number" || !Number.isSafeInteger(frozenExpected) || frozenExpected <= 0) continue;
              if (head.attemptCount === 0) {
                // A child queued behind the create before its receipt version
                // was known carries a placeholder version below `parentVersion`.
                // Resolve that placeholder up to the parent's receipt version
                // before the first lease, but never downgrade a later mutation
                // whose frozen `expected_version` already moved past the create.
                if (frozenExpected < parentVersion) {
                  resolvedBody = freezeDeep({ ...head.body, expected_version: parentVersion });
                }
              } else if (frozenExpected < parentVersion) {
                continue;
              }
            }
          }
          if (head.state === "blockedAuth") {
            await finished;
            return null;
          }
          if (head.state === "sending") {
            if (head.leaseExpiresAt === null) throw new OfflineOutboxError("corrupt_store", "sending row without a lease");
            if (head.leaseExpiresAt > now) {
              await finished;
              return null;
            }
          } else if (head.state === "retryWait") {
            if (head.nextAttemptAt === null) throw new OfflineOutboxError("corrupt_store", "retry row without a time");
            if (head.nextAttemptAt > now) {
              await finished;
              return null;
            }
          }
          if (head.attemptCount >= Number.MAX_SAFE_INTEGER) throw new OfflineOutboxError("corrupt_store", "attempt count overflow");
          const leaseId = crypto.randomUUID();
          const leaseExpiresAt = now + leaseMs;
          const claimed: OfflineOutboxRow = {
            ...head,
            body: resolvedBody,
            state: "sending",
            attemptCount: head.attemptCount + 1,
            nextAttemptAt: null,
            leaseId,
            leaseExpiresAt,
            updatedAt: now,
          };
          store.put(claimed);
          await finished;
          return Object.freeze({ row: freezeRow(claimed), leaseId, leaseExpiresAt });
        }
        await finished;
        return null;
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const settle: OfflineOutbox["settle"] = input =>
    run(async () => {
      if (!input || !identifier(input.rowId) || !identifier(input.leaseId)) invalid("settle input");
      const outcome = outcomeFields(input.outcome);
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const stored = (await requestValue(store.get(input.rowId))) as OfflineOutboxRow | undefined;
        const row = stored ? normalizeStoredRow(stored) : undefined;
        if (!row || row.ownerId !== ownerId || row.origin !== origin) {
          throw new OfflineOutboxError("invalid_state", "row is outside this scope");
        }
        if (row.state !== "sending" || row.leaseId !== input.leaseId) {
          throw new OfflineOutboxError("lease_lost", "lease is no longer current");
        }
        const settled: OfflineOutboxRow = {
          ...row,
          ...outcome,
          leaseId: null,
          leaseExpiresAt: null,
          updatedAt: Date.now(),
        };
        store.put(settled);
        await finished;
        return freezeRow(settled);
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  /**
   * Cancel every waiting mutation that targets the given client row id of a
   * create that is being abandoned, inside the caller's IndexedDB transaction.
   * Terminal children keep their own recovery path; wait-free rows are never
   * touched, so audit history is preserved.
   */
  const cancelDependentChildren = async (store: IDBObjectStore, childTargetId: string, now: number): Promise<void> => {
    const rows = (await requestValue(store.index("scope").getAll(scope))) as OfflineOutboxRow[];
    for (const stored of rows) {
      const row = normalizeStoredRow(stored);
      if (row.targetId !== childTargetId || !WAITING_STATES.has(row.state)) continue;
      // An attempted child might already have committed remotely. Never make
      // it look as if parent discard guaranteed zero DELETE writes.
      if (row.attemptCount !== 0 || row.leaseId !== null || row.leaseExpiresAt !== null) {
        throw new OfflineOutboxError("invalid_state", "an attempted dependent mutation cannot be cancelled with its parent");
      }
      store.put({ ...row, state: "cancelled", nextAttemptAt: null, leaseId: null, leaseExpiresAt: null, updatedAt: now });
    }
  };

  const cancelTerminal: OfflineOutbox["cancelTerminal"] = (rowId, now = Date.now()) =>
    run(async () => {
      if (!identifier(rowId) || !Number.isSafeInteger(now) || now < 0) invalid("cancel input");
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const stored = (await requestValue(store.get(rowId))) as OfflineOutboxRow | undefined;
        const row = stored ? normalizeStoredRow(stored) : undefined;
        if (
          !row || row.ownerId !== ownerId || row.origin !== origin
          || (row.operation !== "transaction.update" && row.operation !== "transaction.delete" && row.operation !== "transaction.create")
          || (row.state !== "conflict" && row.state !== "rejected")
        ) {
          throw new OfflineOutboxError("invalid_state", "only this owner's terminal create or mutation may be abandoned");
        }
        const cancelled: OfflineOutboxRow = {
          ...row,
          state: "cancelled",
          nextAttemptAt: null,
          leaseId: null,
          leaseExpiresAt: null,
          updatedAt: now,
        };
        store.put(cancelled);
        // A terminal create that a dependent child waits on takes the child
        // with it: both rows settle in this one owner-bound transaction, so no
        // orphaned delete can linger behind a dead parent.
        const childTargetId: unknown = row.body.id;
        if (row.operation === "transaction.create" && typeof childTargetId === "string") {
          await cancelDependentChildren(store, childTargetId, now);
        }
        await finished;
        return freezeRow(cancelled);
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const cancelUnsentCreate: OfflineOutbox["cancelUnsentCreate"] = (rowId, now = Date.now()) =>
    run(async () => {
      if (!identifier(rowId) || !Number.isSafeInteger(now) || now < 0) invalid("cancel input");
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const stored = (await requestValue(store.get(rowId))) as OfflineOutboxRow | undefined;
        const row = stored ? normalizeStoredRow(stored) : undefined;
        if (
          !row || row.ownerId !== ownerId || row.origin !== origin
          || row.operation !== "transaction.create"
          || !isProvablyUnsentCreate(row)
        ) {
          throw new OfflineOutboxError("invalid_state", "only this owner's provably unsent created transaction may be cancelled");
        }
        // Keep the cancelled row as an audit record: the frozen body/key and
        // every identity field stay untouched, so the decision stays provable
        // and a replaced intent must use a fresh identity.
        const cancelled: OfflineOutboxRow = {
          ...row,
          state: "cancelled",
          nextAttemptAt: null,
          leaseId: null,
          leaseExpiresAt: null,
          updatedAt: now,
        };
        store.put(cancelled);
        // A create that will never be sent strands any dependent child waiting
        // on it; cancelling the pair together in this transaction keeps the
        // queue free of permanently blocked rows.
        const childTargetId: unknown = row.body.id;
        if (typeof childTargetId === "string") {
          await cancelDependentChildren(store, childTargetId, now);
        }
        await finished;
        return freezeRow(cancelled);
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const rewriteUnsentCreate: OfflineOutbox["rewriteUnsentCreate"] = (rowId, editedBody, now = Date.now()) =>
    run(async () => {
      if (!identifier(rowId) || !Number.isSafeInteger(now) || now < 0) invalid("rewrite input");
      if (!editedBody || typeof editedBody !== "object" || Array.isArray(editedBody)) invalid("edited body must be an object");
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const stored = (await requestValue(store.get(rowId))) as OfflineOutboxRow | undefined;
        const row = stored ? normalizeStoredRow(stored) : undefined;
        if (
          !row || row.ownerId !== ownerId || row.origin !== origin
          || row.operation !== "transaction.create"
          || !isProvablyUnsentCreate(row)
        ) {
          throw new OfflineOutboxError("invalid_state", "only this owner's provably unsent ordinary create may be rewritten");
        }
        // Identity anchor: without a canonical frozen client row id there is no
        // stable provisional row whose edited body could safely reuse the same
        // idempotency key, so a legacy no-ID create must keep its frozen body.
        const frozenClientId = row.body.id;
        if (typeof frozenClientId !== "string" || !UUID_PATTERN.test(frozenClientId) || frozenClientId !== frozenClientId.toLowerCase()) {
          throw new OfflineOutboxError("invalid_state", "a create without a canonical client row id cannot be rewritten");
        }
        const body = cloneJSON(editedBody) as Record<string, unknown>;
        if (body.id !== undefined && body.id !== frozenClientId) invalid("client row id cannot change for the same idempotency key");
        body.id = frozenClientId;
        if (body.travel_event_id !== undefined && body.travel_event_id !== row.body.travel_event_id) invalid("the frozen travel decision cannot be edited");
        body.travel_event_id = row.body.travel_event_id;
        validateOrdinaryCreateBody(body);
        // Ordinary transactions never re-run server travel defaults on replay.
        body.auto_link_travel = false;
        // In-place rewrite: every identity field, the queue position and the
        // holding state survive; only the never-attempted body content moves,
        // within this single owner-bound IndexedDB transaction.
        const rewritten: OfflineOutboxRow = {
          ...row,
          state: row.state === "retryWait" ? "pending" : row.state,
          body: freezeDeep(body),
          attemptCount: 0,
          nextAttemptAt: null,
          lastErrorCode: null,
          leaseId: null,
          leaseExpiresAt: null,
          updatedAt: now,
        };
        store.put(rewritten);
        await finished;
        return freezeRow(rewritten);
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const blockForAuth: OfflineOutbox["blockForAuth"] = (now = Date.now()) =>
    run(async () => {
      if (!Number.isSafeInteger(now) || now < 0) invalid("invalid clock");
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const rows = (await requestValue(store.index("scope").getAll(scope))) as OfflineOutboxRow[];
        for (const row of rows) {
          if (row.state !== "pending" && row.state !== "sending" && row.state !== "retryWait") continue;
          store.put({ ...row, state: "blockedAuth", leaseId: null, leaseExpiresAt: null, nextAttemptAt: null, updatedAt: now });
        }
        await finished;
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const resumeAuth: OfflineOutbox["resumeAuth"] = (now = Date.now()) =>
    run(async () => {
      if (!Number.isSafeInteger(now) || now < 0) invalid("invalid clock");
      const transaction = database.transaction(INTENTS, "readwrite");
      const finished = transactionDone(transaction);
      finished.catch(() => undefined);
      try {
        const store = transaction.objectStore(INTENTS);
        const rows = (await requestValue(store.index("scope").getAll(scope))) as OfflineOutboxRow[];
        for (const row of rows) {
          if (row.state !== "blockedAuth") continue;
          store.put({ ...row, state: "pending", leaseId: null, leaseExpiresAt: null, nextAttemptAt: null, updatedAt: now });
        }
        await finished;
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    });

  const close: OfflineOutbox["close"] = async () => {
    database.close();
  };

  return { enqueue, list, claimNext, settle, cancelTerminal, cancelUnsentCreate, rewriteUnsentCreate, blockForAuth, resumeAuth, close };
}

function outcomeFields(outcome: OfflineOutboxOutcome): Pick<OfflineOutboxRow, "state" | "nextAttemptAt" | "lastErrorCode"> & Partial<Pick<OfflineOutboxRow, "serverVersion">> {
  if (!outcome || typeof outcome !== "object") invalid("outcome");
  if (outcome.type === "applied") {
    const ids = outcome.resourceIds;
    if (!Array.isArray(ids) || ids.length === 0) invalid("applied needs resource ids");
    const seen = new Set<string>();
    for (const id of ids) {
      if (!identifier(id) || seen.has(id)) invalid("resource ids must be unique identifiers");
      seen.add(id);
    }
    if (outcome.resourceVersion !== undefined) positiveVersion(outcome.resourceVersion);
    return {
      state: "applied", nextAttemptAt: null, lastErrorCode: null,
      ...(outcome.resourceVersion !== undefined ? { serverVersion: outcome.resourceVersion } : {}),
    };
  }
  if (!ERROR_CODE_PATTERN.test(outcome.errorCode ?? "")) invalid("error code");
  if (outcome.type === "retry") {
    if (!Number.isSafeInteger(outcome.at) || outcome.at < 0) invalid("retry time");
    return { state: "retryWait", nextAttemptAt: outcome.at, lastErrorCode: outcome.errorCode };
  }
  if (outcome.type === "conflict" || outcome.type === "rejected") {
    return { state: outcome.type, nextAttemptAt: null, lastErrorCode: outcome.errorCode };
  }
  return invalid("outcome type");
}
