/**
 * Narrow owner-bound Quick Add offline coordinator.
 *
 * One runtime is bound to a single `(owner, normalized API origin)` scope. It
 * composes the already-verified pieces instead of reimplementing them:
 * - `offlineOutbox`: durable IndexedDB rows, FIFO lease, CAS settle,
 *   blockedAuth hold/resume,
 * - `offlineSender`: fresh capability check + keyed POST + receipt validation,
 * - `syncCapabilities`: the strict server capability gate.
 *
 * The runtime owns only the coordinator seams a page needs: freeze the supplied
 * UUID/body before any await, re-check the owner session around the enqueue
 * boundary, expose queue status, and hold/resume the owner's queue at account
 * boundaries. It never schedules background work and never installs listeners;
 * a visible page owns every wake trigger. It never sends without a key and
 * never reports a locally queued intent as server-saved.
 *
 * Contract: docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md.
 */
import { APP_CONFIG } from "../config/app";
import { readSession } from "./auth";
import {
  OfflineOutboxError,
  openOfflineOutbox,
  type OfflineOutbox,
  type OfflineOutboxOperation,
  type OfflineOutboxRow,
  type OfflineOutboxState,
} from "./offlineOutbox";
import {
  createOfflineSender,
  type OfflineSenderResult,
  type OfflineSenderSession,
} from "./offlineSender";
import { resolveStorageOrigin } from "./ownerScopedStorage";
import {
  createSyncCapabilitiesClient,
  type SyncCapabilitiesClient,
  type SyncCapabilityFailureReason,
} from "./syncCapabilities";

export const QUICK_ADD_OFFLINE_OPERATIONS = [
  "transaction.create",
  "transfer.create",
  "transaction.update",
  "transaction.delete",
] as const;

export type QuickAddOfflineOperation = (typeof QUICK_ADD_OFFLINE_OPERATIONS)[number];

export const QUICK_ADD_CREATE_OPERATIONS = ["transaction.create", "transfer.create"] as const;
export const QUICK_ADD_MUTATION_OPERATIONS = ["transaction.update", "transaction.delete"] as const;

export type QuickAddCreateOperation = (typeof QUICK_ADD_CREATE_OPERATIONS)[number];
export type QuickAddMutationOperation = (typeof QUICK_ADD_MUTATION_OPERATIONS)[number];

export type QuickAddErrorCode =
  | "invalid_request"
  | "invalid_account"
  | "intent_conflict"
  | "target_busy"
  | "invalid_state"
  | "auth_unavailable"
  | "session_changed"
  | "storage_unavailable"
  | "closed"
  | "internal_error";

export class QuickAddOfflineError extends Error {
  readonly code: QuickAddErrorCode;

  constructor(code: QuickAddErrorCode, message: string = code) {
    super(message);
    this.name = "QuickAddOfflineError";
    this.code = code;
  }
}

export type QuickAddCreateInput = {
  operation: QuickAddCreateOperation;
  /** Caller-provided UUID. Frozen with the body before the first await. */
  idempotencyKey: string;
  /** Validated by the store; cloned and frozen before any await here. */
  body: Record<string, unknown>;
};

export type QuickAddQueueReceipt = {
  rowId: string;
  operation: QuickAddOfflineOperation;
  idempotencyKey: string;
  targetId: string | null;
  state: OfflineOutboxState;
  /** True when the intent is durable locally but not server-confirmed. */
  queued: boolean;
  /** True only when this exact intent was already settled by a verified receipt. */
  serverApplied: boolean;
};

export type QuickAddIntentStatus = {
  rowId: string;
  operation: QuickAddOfflineOperation;
  idempotencyKey: string;
  targetId: string | null;
  state: OfflineOutboxState;
  attemptCount: number;
  nextAttemptAt: number | null;
  lastErrorCode: string | null;
  createdAt: number;
  updatedAt: number;
};

export type QuickAddMatchInput = {
  operation: QuickAddOfflineOperation;
  /** Compared by canonical content, not key order or instant spelling. */
  body: Record<string, unknown>;
  /** Required for mutation matches; absent/null only matches creates. */
  targetId?: string | null;
};

export type QuickAddMutationInput = {
  operation: QuickAddMutationOperation;
  /** Caller-provided UUID. Frozen with the body before the first await. */
  idempotencyKey: string;
  /** Exact server row id. Kept outside the body for the DELETE wire shape. */
  targetId: string;
  body: Record<string, unknown>;
};

export type QuickAddReusableIntent = {
  rowId: string;
  operation: QuickAddOfflineOperation;
  idempotencyKey: string;
  state: OfflineOutboxState;
  /**
   * Exact frozen durable body for a reusable `transaction.create`, including a
   * stage-2 client row ID. The sheet re-enqueues this body with the same key so
   * closing/reopening cannot change the receipt identity. Absent for transfers
   * and mutations, whose drafted body is already the durable body.
   */
  body?: Readonly<Record<string, unknown>>;
};

export type QuickAddDrainReport = {
  status: OfflineSenderResult["status"];
  sent: number;
  applied: number;
  capabilityReason?: SyncCapabilityFailureReason;
};

export type QuickAddOutboxFactory = (input: {
  ownerId: string;
  origin: string;
  leaseDurationMs?: number;
}) => Promise<OfflineOutbox>;

export type QuickAddOfflineRuntimeOptions = {
  /** Owner this runtime is bound to for its whole lifetime. */
  ownerId: string;
  /** Explicit origin for tests/future servers; defaults to the API base URL. */
  origin?: string;
  /** Create-route base URL; defaults to the app config (or the bound origin). */
  apiBaseUrl?: string;
  getSession?: () => OfflineSenderSession | null;
  capabilities?: Pick<SyncCapabilitiesClient, "check">;
  fetchImpl?: typeof fetch;
  now?: () => number;
  jitter?: () => number;
  leaseDurationMs?: number;
  /** Test/future-server seam; production opens the real IndexedDB adapter. */
  openOutbox?: QuickAddOutboxFactory;
};

export type QuickAddOfflineRuntime = {
  readonly ownerId: string;
  readonly origin: string;
  enqueueCreate: (input: QuickAddCreateInput) => Promise<QuickAddQueueReceipt>;
  /** Read one active client-ID create in this owner and origin. */
  getCreateRow: (rowId: string) => Promise<OfflineOutboxRow | null>;
  /** Replace an unsent create atomically, preserving its identity and travel. */
  rewriteUnsentCreate: (rowId: string, body: Record<string, unknown>) => Promise<QuickAddQueueReceipt>;
  cancelUnsentCreate: (rowId: string) => Promise<void>;
  /** Durable versioned edit/delete intent with an exact target and version. */
  enqueueMutation: (input: QuickAddMutationInput) => Promise<QuickAddQueueReceipt>;
  /**
   * Finds the oldest non-terminal intent with the same operation and canonical
   * frozen body. For `transaction.create` the stored client row ID is the only
   * excluded body field, so a reopened sheet can reuse the same key and the
   * exact frozen body. Applied/cancelled/rejected/conflict rows are never
   * returned, so a verified identical entry is never silently coalesced.
   */
  findReusableIntent: (input: QuickAddMatchInput) => Promise<QuickAddReusableIntent | null>;
  drain: () => Promise<QuickAddDrainReport>;
  listStatuses: () => Promise<QuickAddIntentStatus[]>;
  /** Logout/account switch: hold this owner's waiting rows. */
  blockAuth: () => Promise<void>;
  /** Same-owner login: release this owner's held rows. */
  resumeAuth: () => Promise<void>;
  close: () => Promise<void>;
};

const WAITING_STATES: ReadonlySet<OfflineOutboxState> = new Set(["pending", "sending", "retryWait", "blockedAuth"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type FrozenCreateInput = {
  operation: QuickAddCreateOperation;
  idempotencyKey: string;
  body: Readonly<Record<string, unknown>>;
};

type FrozenMutationInput = {
  operation: QuickAddMutationOperation;
  idempotencyKey: string;
  targetId: string;
  body: Readonly<Record<string, unknown>>;
};

type FrozenMatchInput = {
  operation: QuickAddOfflineOperation;
  body: Readonly<Record<string, unknown>>;
  targetId: string | null;
};

function invalid(message: string): never {
  throw new QuickAddOfflineError("invalid_request", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value === value.trim() && !value.includes("\u0000");
}

/** Strict JSON clone: no Dates, Maps, functions or non-finite numbers. */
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

/**
 * Snapshots the caller's UUID and body synchronously, before any await. The
 * caller may keep mutating its own object afterwards; the queued intent cannot
 * change. Field validation stays authoritative in `offlineOutbox`.
 */
function freezeCreateInput(input: QuickAddCreateInput): FrozenCreateInput {
  if (!isRecord(input)) invalid("intent must be an object");
  if (!(QUICK_ADD_CREATE_OPERATIONS as readonly string[]).includes(input.operation as string)) {
    invalid("unsupported create operation");
  }
  if (typeof input.idempotencyKey !== "string" || !UUID_PATTERN.test(input.idempotencyKey)) {
    invalid("idempotency key must be a UUID");
  }
  if (!isRecord(input.body)) invalid("body must be an object");
  const body = cloneJSON(input.body) as Record<string, unknown>;
  return Object.freeze({
    operation: input.operation,
    idempotencyKey: input.idempotencyKey.toLowerCase(),
    body: freezeDeep(body),
  });
}

function freezeMutationInput(input: QuickAddMutationInput): FrozenMutationInput {
  if (!isRecord(input)) invalid("intent must be an object");
  if (!(QUICK_ADD_MUTATION_OPERATIONS as readonly string[]).includes(input.operation as string)) {
    invalid("unsupported mutation operation");
  }
  if (typeof input.idempotencyKey !== "string" || !UUID_PATTERN.test(input.idempotencyKey)) {
    invalid("idempotency key must be a UUID");
  }
  if (!identifier(input.targetId)) invalid("target id is required");
  if (!isRecord(input.body)) invalid("body must be an object");
  const body = cloneJSON(input.body) as Record<string, unknown>;
  return Object.freeze({
    operation: input.operation,
    idempotencyKey: input.idempotencyKey.toLowerCase(),
    targetId: input.targetId,
    body: freezeDeep(body),
  });
}

function freezeMatchInput(input: QuickAddMatchInput): FrozenMatchInput {
  if (!isRecord(input)) invalid("intent must be an object");
  if (!(QUICK_ADD_OFFLINE_OPERATIONS as readonly string[]).includes(input.operation as string)) {
    invalid("unsupported operation");
  }
  if (!isRecord(input.body)) invalid("body must be an object");
  const isCreate = (QUICK_ADD_CREATE_OPERATIONS as readonly string[]).includes(input.operation as string);
  let targetId: string | null = null;
  if (isCreate) {
    if (input.targetId !== undefined && input.targetId !== null) invalid("creates must not carry a target id");
  } else {
    if (!identifier(input.targetId)) invalid("target id is required");
    targetId = input.targetId;
  }
  const body = cloneJSON(input.body) as Record<string, unknown>;
  // Mirrors the outbox freeze: ordinary transactions never auto-link on replay.
  if (input.operation === "transaction.create") body.auto_link_travel = false;
  return Object.freeze({
    operation: input.operation,
    body: freezeDeep(body),
    targetId,
  });
}

function instantMillis(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Canonical form matches the outbox content identity: sorted keys, instants. */
function canonicalBody(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalBody);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      const milliseconds = key === "occurred_at" ? instantMillis(item) : null;
      sorted[key] = milliseconds === null ? canonicalBody(item) : milliseconds;
    }
    return sorted;
  }
  return value;
}

function bodyContentKey(body: Record<string, unknown>): string {
  return JSON.stringify(canonicalBody(body));
}

/**
 * Content identity for a stored create draft. The stored `id` is the durable
 * client row ID, not a drafted field, so it is the only key excluded; every
 * other stored field must still equal the canonical draft. `canonicalBody`
 * returns a fresh object, so deleting there never touches the durable row.
 */
function createDraftContentKey(body: Record<string, unknown>): string {
  const canonical = canonicalBody(body) as Record<string, unknown>;
  delete canonical.id;
  return JSON.stringify(canonical);
}

function readOwnerSession(): OfflineSenderSession | null {
  const session = readSession();
  if (!session || !session.token || !session.user?.id) return null;
  return { ownerId: session.user.id, token: session.token };
}

function safeSession(read: () => OfflineSenderSession | null): OfflineSenderSession | null {
  try {
    const session = read();
    if (!session || !identifier(session.ownerId) || typeof session.token !== "string" || !session.token) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function toRuntimeError(error: unknown): QuickAddOfflineError {
  if (error instanceof QuickAddOfflineError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "invalid_payload") return new QuickAddOfflineError("invalid_request", error instanceof Error ? error.message : "invalid payload");
  if (code === "invalid_account") return new QuickAddOfflineError("invalid_account", "invalid account");
  if (code === "intent_conflict") return new QuickAddOfflineError("intent_conflict", "intent conflict");
  if (code === "target_busy") return new QuickAddOfflineError("target_busy", "target busy");
  if (code === "invalid_state") return new QuickAddOfflineError("invalid_state", "intent is no longer editable");
  if (code === "storage_unavailable" || code === "corrupt_store") {
    return new QuickAddOfflineError("storage_unavailable", "durable storage is unavailable");
  }
  if (error instanceof OfflineOutboxError) {
    return new QuickAddOfflineError("storage_unavailable", error.message);
  }
  return new QuickAddOfflineError("internal_error", error instanceof Error ? error.message : String(error));
}

function toStatus(row: OfflineOutboxRow): QuickAddIntentStatus {
  return {
    rowId: row.rowId,
    operation: row.operation,
    idempotencyKey: row.idempotencyKey,
    targetId: row.targetId,
    state: row.state,
    attemptCount: row.attemptCount,
    nextAttemptAt: row.nextAttemptAt,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Opens the owner-bound coordinator. Opening is the only async step that
 * touches storage; after it resolves the active session is re-checked so a
 * runtime for owner A can never be handed to a page now logged in as owner B.
 */
export async function openQuickAddOfflineRuntime(
  options: QuickAddOfflineRuntimeOptions,
): Promise<QuickAddOfflineRuntime> {
  const ownerId = typeof options?.ownerId === "string" ? options.ownerId.trim() : "";
  if (!ownerId) throw new QuickAddOfflineError("invalid_account", "an owner id is required");
  const origin = resolveStorageOrigin(options.origin ?? APP_CONFIG.API_BASE_URL);
  if (!origin) throw new QuickAddOfflineError("invalid_account", "an origin is required");

  const getSession = options.getSession ?? readOwnerSession;
  const now = options.now ?? (() => Date.now());
  const apiBaseUrl = options.apiBaseUrl ?? (APP_CONFIG.API_BASE_URL || origin);
  const openOutbox = options.openOutbox ?? openOfflineOutbox;

  let outbox: OfflineOutbox;
  try {
    outbox = await openOutbox({ ownerId, origin, leaseDurationMs: options.leaseDurationMs });
  } catch (error) {
    throw toRuntimeError(error);
  }

  const openedSession = safeSession(getSession);
  if (openedSession && openedSession.ownerId !== ownerId) {
    await outbox.close();
    throw new QuickAddOfflineError("session_changed", "the active session changed while storage was opening");
  }

  const capabilities = options.capabilities
    ?? createSyncCapabilitiesClient({ getSession, fetchImpl: options.fetchImpl, now });
  const sender = createOfflineSender({
    ownerId,
    outbox,
    capabilities,
    getSession,
    fetchImpl: options.fetchImpl,
    now,
    jitter: options.jitter,
    apiBaseUrl,
  });

  let closed = false;

  function ensureOpen(): void {
    if (closed) throw new QuickAddOfflineError("closed", "runtime is closed");
  }

  function requireOwnedSession(): OfflineSenderSession {
    const session = safeSession(getSession);
    if (!session) throw new QuickAddOfflineError("auth_unavailable", "no authenticated session");
    if (session.ownerId !== ownerId) {
      throw new QuickAddOfflineError("session_changed", "the active session belongs to another owner");
    }
    return session;
  }

  function ensureStillOwned(started: OfflineSenderSession): void {
    const current = safeSession(getSession);
    if (!current || current.ownerId !== ownerId || current.token !== started.token) {
      throw new QuickAddOfflineError("session_changed", "the active session changed during the operation");
    }
  }

  async function enqueueCreate(input: QuickAddCreateInput): Promise<QuickAddQueueReceipt> {
    ensureOpen();
    // Frozen synchronously: no caller mutation can race the storage await.
    const frozen = freezeCreateInput(input);
    const started = requireOwnedSession();
    let row: OfflineOutboxRow;
    try {
      row = await outbox.enqueue(
        { operation: frozen.operation, idempotencyKey: frozen.idempotencyKey, body: { ...frozen.body } },
        now(),
      );
    } catch (error) {
      throw toRuntimeError(error);
    }
    // The row stays durable for this owner even if the session just changed,
    // but the caller must not receive a "queued for the active owner" receipt.
    ensureStillOwned(started);
    return {
      rowId: row.rowId,
      operation: row.operation,
      idempotencyKey: row.idempotencyKey,
      targetId: row.targetId,
      state: row.state,
      queued: WAITING_STATES.has(row.state),
      serverApplied: row.state === "applied",
    };
  }

  async function getCreateRow(rowId: string): Promise<OfflineOutboxRow | null> {
    ensureOpen();
    const started = requireOwnedSession();
    let row: OfflineOutboxRow | undefined;
    try { row = (await outbox.list()).find(candidate => candidate.rowId === rowId); }
    catch (error) { throw toRuntimeError(error); }
    ensureStillOwned(started);
    return row?.operation === "transaction.create" && UUID_PATTERN.test(String(row.body.id ?? "")) &&
      row.body.id === String(row.body.id).toLowerCase() && WAITING_STATES.has(row.state) ? row : null;
  }

  async function rewriteUnsentCreate(rowId: string, body: Record<string, unknown>): Promise<QuickAddQueueReceipt> {
    ensureOpen();
    const frozen = structuredClone(body);
    const started = requireOwnedSession();
    let row: OfflineOutboxRow;
    try { row = await outbox.rewriteUnsentCreate(rowId, frozen, now()); }
    catch (error) { throw toRuntimeError(error); }
    ensureStillOwned(started);
    return { rowId: row.rowId, operation: row.operation, idempotencyKey: row.idempotencyKey,
      targetId: row.targetId, state: row.state, queued: true, serverApplied: false };
  }

  async function cancelUnsentCreate(rowId: string): Promise<void> {
    ensureOpen();
    const started = requireOwnedSession();
    try { await outbox.cancelUnsentCreate(rowId, now()); }
    catch (error) { throw toRuntimeError(error); }
    ensureStillOwned(started);
  }

  async function enqueueMutation(input: QuickAddMutationInput): Promise<QuickAddQueueReceipt> {
    ensureOpen();
    const frozen = freezeMutationInput(input);
    const started = requireOwnedSession();
    let row: OfflineOutboxRow;
    try {
      row = await outbox.enqueue(
        {
          operation: frozen.operation,
          idempotencyKey: frozen.idempotencyKey,
          targetId: frozen.targetId,
          body: { ...frozen.body },
        },
        now(),
      );
    } catch (error) {
      throw toRuntimeError(error);
    }
    // Durable for this owner even if the session just changed, but the caller
    // must never receive a "queued for the active owner" receipt.
    ensureStillOwned(started);
    return {
      rowId: row.rowId,
      operation: row.operation,
      idempotencyKey: row.idempotencyKey,
      targetId: row.targetId,
      state: row.state,
      queued: WAITING_STATES.has(row.state),
      serverApplied: row.state === "applied",
    };
  }

  async function findReusableIntent(input: QuickAddMatchInput): Promise<QuickAddReusableIntent | null> {
    ensureOpen();
    const frozen = freezeMatchInput(input);
    const started = requireOwnedSession();
    let rows: OfflineOutboxRow[];
    try {
      rows = await outbox.list();
    } catch (error) {
      throw toRuntimeError(error);
    }
    ensureStillOwned(started);
    const wanted = bodyContentKey(frozen.body as Record<string, unknown>);
    for (const row of rows) {
      if (row.operation !== frozen.operation) continue;
      if (row.targetId !== frozen.targetId) continue;
      // Terminal rows are deliberately excluded: a verified identical draft must
      // become a new ledger entry, never a silent replay of an old receipt.
      if (!WAITING_STATES.has(row.state)) continue;
      const storedBody = row.body as Record<string, unknown>;
      // Only an ordinary create carries a stored client row ID outside the
      // draft; transfers and mutations compare the whole frozen body.
      const storedKey = frozen.operation === "transaction.create"
        ? createDraftContentKey(storedBody)
        : bodyContentKey(storedBody);
      if (storedKey !== wanted) continue;
      const reusable: QuickAddReusableIntent = {
        rowId: row.rowId,
        operation: row.operation,
        idempotencyKey: row.idempotencyKey,
        state: row.state,
      };
      // The outbox already deep-freezes this body; return that exact object (never
      // a copy) so the sheet re-enqueues the same key and payload after a close.
      if (frozen.operation === "transaction.create") reusable.body = row.body;
      return reusable;
    }
    return null;
  }

  async function drain(): Promise<QuickAddDrainReport> {
    ensureOpen();
    requireOwnedSession();
    let result: OfflineSenderResult;
    try {
      result = await sender.drain();
    } catch (error) {
      throw toRuntimeError(error);
    }
    // The sender re-checks owner/token after every async boundary and settles
    // through the lease CAS. Never upgrade its report: only `applied` counts a
    // verified receipt.
    const report: QuickAddDrainReport = {
      status: result.status,
      sent: result.sent,
      applied: result.applied,
    };
    if (result.capabilityReason !== undefined) report.capabilityReason = result.capabilityReason;
    return report;
  }

  async function listStatuses(): Promise<QuickAddIntentStatus[]> {
    ensureOpen();
    const started = requireOwnedSession();
    let rows: OfflineOutboxRow[];
    try {
      rows = await outbox.list();
    } catch (error) {
      throw toRuntimeError(error);
    }
    ensureStillOwned(started);
    return rows.map(toStatus);
  }

  async function blockAuth(): Promise<void> {
    ensureOpen();
    // Legitimate on logout, where there may be no session left to compare.
    try {
      await outbox.blockForAuth(now());
    } catch (error) {
      throw toRuntimeError(error);
    }
  }

  async function resumeAuth(): Promise<void> {
    ensureOpen();
    const started = requireOwnedSession();
    try {
      await outbox.resumeAuth(now());
    } catch (error) {
      throw toRuntimeError(error);
    }
    ensureStillOwned(started);
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    try {
      await outbox.close();
    } catch (error) {
      throw toRuntimeError(error);
    }
  }

  return { ownerId, origin, enqueueCreate, getCreateRow, rewriteUnsentCreate, cancelUnsentCreate, enqueueMutation, findReusableIntent, drain, listStatuses, blockAuth, resumeAuth, close };
}
