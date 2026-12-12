import { APP_CONFIG } from "../config/app";
import { readSession } from "./auth";

export const SYNC_CAPABILITIES_PATH = "/api/v1/sync/capabilities";
export const MIN_CAPABILITY_COOLDOWN_MS = 30_000;

export const OFFLINE_SYNC_OPERATIONS = [
  "transaction.create",
  "transfer.create",
  "transaction.update",
  "transaction.delete",
] as const;
export type OfflineSyncOperation = (typeof OFFLINE_SYNC_OPERATIONS)[number];

export const OFFLINE_SYNC_MUTATION_OPERATIONS = ["transaction.update", "transaction.delete"] as const;
export type OfflineSyncMutationOperation = (typeof OFFLINE_SYNC_MUTATION_OPERATIONS)[number];

/** Server feature flag that unlocks the ordinary transaction detail fields. */
export const TRANSACTION_DETAILS_FEATURE = "transaction_details_v1";
/** Server feature flag that advertises per-transaction Web Push reminder support. */
export const TRANSACTION_REMINDERS_FEATURE = "transaction_reminders_v1";

export type SyncCapabilitySession = {
  ownerId: string;
  token: string;
  /** Present for browser sessions; a re-login can replace the same token. */
  sessionInstanceID?: string;
};

export type SyncCapabilitiesPayload = {
  contractVersion: 1;
  enabled: true;
  operations: string[];
  receiptMetadata: "/meta/mutation";
  idempotencyKeyRequiredForOffline: true;
  transactionCreateContext?: string;
  /** Server honours client-generated ids; retained for explicit mutation gates. */
  clientIds: boolean;
  /** Server implements Mutation-Contract 2 versioned writes. */
  versionedWrites: boolean;
  /**
   * Advertised feature flags (e.g. `transaction_details_v1`). An older server
   * omits the list, which means no feature is supported — never malformed.
   */
  features: string[];
};

export type SyncCapabilityFailureReason =
  | "auth_unavailable"
  | "session_changed"
  | "network_error"
  | "not_supported"
  | "http_error"
  | "malformed"
  | "disabled"
  | "unsupported_version"
  | "unsupported_contract"
  | "operation_not_advertised"
  | "transaction_context_unsupported"
  | "client_ids_unsupported"
  | "versioned_writes_unsupported"
  | "cooldown";

export type SyncCapabilityDecision =
  | {
      allowed: true;
      operation: OfflineSyncOperation;
      ownerId: string;
      capabilities: SyncCapabilitiesPayload;
    }
  | {
      allowed: false;
      operation: OfflineSyncOperation;
      reason: SyncCapabilityFailureReason;
      status?: number;
      retryAfterMs?: number;
    };

export type SyncCapabilityParseResult =
  | { ok: true; capabilities: SyncCapabilitiesPayload }
  | { ok: false; reason: "malformed" | "disabled" | "unsupported_version" | "unsupported_contract" };

export type SyncCapabilityOperationResult =
  | { allowed: true }
  | { allowed: false; reason: "operation_not_advertised" | "transaction_context_unsupported" | "versioned_writes_unsupported" };

export type SyncCapabilitiesClientOptions = {
  getSession?: () => SyncCapabilitySession | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  cooldownMs?: number;
};

export type SyncCapabilitiesClient = {
  check(operation: OfflineSyncOperation): Promise<SyncCapabilityDecision>;
  reset(): void;
};

export type SyncWakeEventSource = {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
};

export type SyncWakeDocument = SyncWakeEventSource & {
  visibilityState?: string;
  hidden?: boolean;
};

export type SyncWakeControllerOptions = {
  ownerId: string;
  drain: () => void | Promise<void>;
  getSession?: () => SyncCapabilitySession | null;
  window?: SyncWakeEventSource | null;
  document?: SyncWakeDocument | null;
};

export type SyncWakeController = {
  start(): void;
  stop(): void;
  retryNow(): void;
  handleOnline(): void;
  handleVisibilityChange(): void;
  handleLogin(ownerId: string): void;
  isListening(): boolean;
};

/**
 * Strict parser for GET /api/v1/sync/capabilities. The endpoint wraps its
 * payload in `{ data, meta }`; every gate field must have the exact v1 shape.
 * Extra forward-compatible fields are ignored, but a missing or retyped gate
 * field is malformed rather than implicitly supported.
 */
export function parseSyncCapabilities(body: unknown): SyncCapabilityParseResult {
  if (!isRecord(body) || !isRecord(body.data)) {
    return { ok: false, reason: "malformed" };
  }
  const data = body.data;

  if (typeof data.contract_version !== "number" || !Number.isInteger(data.contract_version)) {
    return { ok: false, reason: "malformed" };
  }
  if (data.contract_version !== 1) {
    return { ok: false, reason: "unsupported_version" };
  }
  if (typeof data.enabled !== "boolean") {
    return { ok: false, reason: "malformed" };
  }
  if (!data.enabled) {
    return { ok: false, reason: "disabled" };
  }
  if (!Array.isArray(data.operations) || !data.operations.every((operation) => typeof operation === "string")) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof data.receipt_metadata !== "string") {
    return { ok: false, reason: "malformed" };
  }
  if (data.receipt_metadata !== "/meta/mutation") {
    return { ok: false, reason: "unsupported_contract" };
  }
  if (typeof data.idempotency_key_required_for_offline !== "boolean") {
    return { ok: false, reason: "malformed" };
  }
  if (!data.idempotency_key_required_for_offline) {
    return { ok: false, reason: "unsupported_contract" };
  }
  if (data.transaction_create_context !== undefined && typeof data.transaction_create_context !== "string") {
    return { ok: false, reason: "malformed" };
  }
  // `client_ids` and `versioned_writes` gate the mutation slice. An older
  // server may omit them, which means unsupported rather than malformed; a
  // present but retyped field is malformed.
  if (data.client_ids !== undefined && typeof data.client_ids !== "boolean") {
    return { ok: false, reason: "malformed" };
  }
  if (data.versioned_writes !== undefined && typeof data.versioned_writes !== "boolean") {
    return { ok: false, reason: "malformed" };
  }
  // `features` gates optional field slices like transaction details. Following
  // the `client_ids`/`versioned_writes` precedent: absent means no optional
  // feature is supported, while a present-but-retyped list is malformed.
  let features: string[] = [];
  if (data.features !== undefined) {
    if (!Array.isArray(data.features) || !data.features.every((feature) => typeof feature === "string")) {
      return { ok: false, reason: "malformed" };
    }
    features = data.features as string[];
  }

  return {
    ok: true,
    capabilities: {
      contractVersion: 1,
      enabled: true,
      operations: data.operations as string[],
      receiptMetadata: "/meta/mutation",
      idempotencyKeyRequiredForOffline: true,
      transactionCreateContext:
        typeof data.transaction_create_context === "string" ? data.transaction_create_context : undefined,
      clientIds: data.client_ids === true,
      versionedWrites: data.versioned_writes === true,
      features,
    },
  };
}

/** True only when the server explicitly advertises the transaction details feature. */
export function transactionDetailsAdvertised(features: readonly string[] | undefined): boolean {
  return Array.isArray(features) && (features as readonly string[]).includes(TRANSACTION_DETAILS_FEATURE);
}

export type TransactionDetailsCapabilityOptions = {
  getSession?: () => SyncCapabilitySession | null;
  fetchImpl?: typeof fetch;
};

export type TransactionDetailsCapabilityResult =
  | { allowed: true; ownerId: string; remindersSupported?: boolean }
  | {
      allowed: false;
      reason:
        | "auth_unavailable"
        | "session_changed"
        | "network_error"
        | "not_supported"
        | "http_error"
        | "malformed"
        | "disabled"
        | "unsupported_version"
        | "unsupported_contract"
        | "transaction_details_unsupported";
    };

/**
 * Fresh authenticated read proving the server advertises
 * `transaction_details_v1` for the current owner. Answers are never cached and
 * fail closed: an absent/omitted feature list, an offline probe, a malformed
 * payload or a session that swapped owners mid-read can never unlock the detail
 * fields. A late answer under a replaced session is discarded (owner/session
 * fence on both the fetch and the body read).
 */
export async function readTransactionDetailsCapability(
  options: TransactionDetailsCapabilityOptions = {},
): Promise<TransactionDetailsCapabilityResult> {
  const getSession = options.getSession ?? (() => {
    const current = readSession();
    return current?.user.id && current.token
      ? { ownerId: current.user.id, token: current.token, sessionInstanceID: current.sessionInstanceID }
      : null;
  });
  const session = safeSession(getSession);
  if (!session) {
    return { allowed: false, reason: "auth_unavailable" };
  }

  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  let response: Response;
  try {
    response = await fetchImpl(`${APP_CONFIG.API_BASE_URL}${SYNC_CAPABILITIES_PATH}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${session.token}`,
        "Cache-Control": "no-store",
        Pragma: "no-cache",
      },
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
    });
  } catch {
    return { allowed: false, reason: "network_error" };
  }

  // The owner/token that started this read must still be the current one.
  const afterFetch = safeSession(getSession);
  if (!afterFetch || afterFetch.ownerId !== session.ownerId || afterFetch.token !== session.token || afterFetch.sessionInstanceID !== session.sessionInstanceID) {
    return { allowed: false, reason: "session_changed" };
  }

  if (response.status === 404) {
    return { allowed: false, reason: "not_supported" };
  }
  if (!response.ok) {
    return { allowed: false, reason: "http_error" };
  }

  const body = await readBody(response);
  const afterBody = safeSession(getSession);
  if (!afterBody || afterBody.ownerId !== session.ownerId || afterBody.token !== session.token || afterBody.sessionInstanceID !== session.sessionInstanceID) {
    return { allowed: false, reason: "session_changed" };
  }

  const parsed = parseJson(body);
  if (parsed === undefined) {
    return { allowed: false, reason: "malformed" };
  }
  const capabilities = parseSyncCapabilities(parsed);
  if (!capabilities.ok) {
    return { allowed: false, reason: capabilities.reason };
  }
  if (!transactionDetailsAdvertised(capabilities.capabilities.features)) {
    return { allowed: false, reason: "transaction_details_unsupported" };
  }
  const remindersSupported = Array.isArray(capabilities.capabilities.features) &&
    capabilities.capabilities.features.includes(TRANSACTION_REMINDERS_FEATURE);
  return {
    allowed: true,
    ownerId: session.ownerId,
    ...(remindersSupported ? { remindersSupported: true } : {}),
  };
}

/** Operation-level check. Transfer deliberately ignores the transaction travel context. */
export function evaluateSyncCapabilityOperation(
  capabilities: SyncCapabilitiesPayload,
  operation: string,
): SyncCapabilityOperationResult {
  if (!isOfflineSyncOperation(operation) || !capabilities.operations.includes(operation)) {
    return { allowed: false, reason: "operation_not_advertised" };
  }
  if (operation === "transaction.create" && capabilities.transactionCreateContext !== "explicit_travel_v1") {
    return { allowed: false, reason: "transaction_context_unsupported" };
  }
  if (
    ((OFFLINE_SYNC_MUTATION_OPERATIONS as readonly string[]).includes(operation))
    && (!capabilities.clientIds || !capabilities.versionedWrites)
  ) {
    return { allowed: false, reason: "versioned_writes_unsupported" };
  }
  return { allowed: true };
}

/**
 * Creates a fresh capability gate. Successful answers are never stored: every
 * caller must verify once per drain. A failed check records a per-owner,
 * per-operation cooldown so a broken/unsupported server is not hammered, but a
 * cooldown only suppresses checks and can never authorize an operation.
 */
export function createSyncCapabilitiesClient(options: SyncCapabilitiesClientOptions = {}): SyncCapabilitiesClient {
  const getSession = options.getSession ?? readOwnerSession;
  const now = options.now ?? (() => Date.now());
  const cooldownMs = resolveCooldownMs(options.cooldownMs);
  const cooldownUntil = new Map<string, number>();

  function recordFailure(ownerId: string, operation: OfflineSyncOperation, reason: SyncCapabilityFailureReason, status?: number): SyncCapabilityDecision {
    cooldownUntil.set(cooldownKey(ownerId, operation), now() + cooldownMs);
    return { allowed: false, operation, reason, status, retryAfterMs: cooldownMs };
  }

  async function check(operation: OfflineSyncOperation): Promise<SyncCapabilityDecision> {
    const session = safeSession(getSession);
    if (!session) {
      return { allowed: false, operation, reason: "auth_unavailable" };
    }

    const key = cooldownKey(session.ownerId, operation);
    const until = cooldownUntil.get(key);
    if (until !== undefined) {
      const remaining = until - now();
      if (remaining > 0) {
        return { allowed: false, operation, reason: "cooldown", retryAfterMs: remaining };
      }
      cooldownUntil.delete(key);
    }

    const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    let response: Response;
    try {
      response = await fetchImpl(`${APP_CONFIG.API_BASE_URL}${SYNC_CAPABILITIES_PATH}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${session.token}`,
          "Cache-Control": "no-store",
          Pragma: "no-cache",
        },
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
      });
    } catch {
      return recordFailure(session.ownerId, operation, "network_error");
    }

    // The owner/token that started this read must still be the current one.
    // A late answer under a replaced session is never accepted.
    const current = safeSession(getSession);
    if (!current || current.ownerId !== session.ownerId || current.token !== session.token) {
      return recordFailure(session.ownerId, operation, "session_changed");
    }

    if (response.status === 404) {
      return recordFailure(session.ownerId, operation, "not_supported", response.status);
    }
    if (!response.ok) {
      return recordFailure(session.ownerId, operation, "http_error", response.status);
    }

    const body = await readBody(response);
    const afterBody = safeSession(getSession);
    if (!afterBody || afterBody.ownerId !== session.ownerId || afterBody.token !== session.token) {
      return recordFailure(session.ownerId, operation, "session_changed");
    }
    const parsed = parseJson(body);
    if (parsed === undefined) {
      return recordFailure(session.ownerId, operation, "malformed", response.status);
    }
    const capabilities = parseSyncCapabilities(parsed);
    if (!capabilities.ok) {
      return recordFailure(session.ownerId, operation, capabilities.reason, response.status);
    }
    const operationResult = evaluateSyncCapabilityOperation(capabilities.capabilities, operation);
    if (!operationResult.allowed) {
      return recordFailure(session.ownerId, operation, operationResult.reason, response.status);
    }

    cooldownUntil.delete(key);
    return {
      allowed: true,
      operation,
      ownerId: session.ownerId,
      capabilities: capabilities.capabilities,
    };
  }

  return {
    check,
    reset() {
      cooldownUntil.clear();
    },
  };
}

/**
 * Owner-bound wake skeleton. It reacts only to browser/foreground signals and
 * delegates all work to the injected drain callback; it never queues or writes
 * financial data itself. An owner switch or logout removes every listener.
 */
export function createSyncWakeController(options: SyncWakeControllerOptions): SyncWakeController {
  const ownerId = options.ownerId?.trim() ?? "";
  if (!ownerId) {
    throw new Error("A sync wake controller requires a bound owner id.");
  }

  const getSession = options.getSession ?? readOwnerSession;
  const windowSource = options.window === undefined ? defaultWindow() : options.window;
  const documentSource = options.document === undefined ? defaultDocument() : options.document;

  let listening = false;
  let stopped = false;

  function ownsCurrentSession(): boolean {
    const session = safeSession(getSession);
    return !!session && session.ownerId === ownerId;
  }

  function trigger(): boolean {
    if (stopped) return false;
    if (!ownsCurrentSession()) {
      stop();
      return false;
    }
    try {
      const result = options.drain();
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      // The drain owns its error presentation; the wake controller stays inert.
    }
    return true;
  }

  function handleOnline(): void {
    trigger();
  }

  function handleVisibilityChange(): void {
    if (!documentIsVisible(documentSource)) return;
    trigger();
  }

  function handleLogin(loginOwnerId: string): void {
    if (loginOwnerId !== ownerId) {
      stop();
      return;
    }
    trigger();
  }

  function retryNow(): void {
    trigger();
  }

  function handleStorage(): void {
    if (!ownsCurrentSession()) stop();
  }

  function start(): void {
    if (stopped || listening) return;
    listening = true;
    windowSource?.addEventListener("online", handleOnline);
    windowSource?.addEventListener("storage", handleStorage);
    documentSource?.addEventListener("visibilitychange", handleVisibilityChange);
  }

  function stop(): void {
    if (listening) {
      windowSource?.removeEventListener("online", handleOnline);
      windowSource?.removeEventListener("storage", handleStorage);
      documentSource?.removeEventListener("visibilitychange", handleVisibilityChange);
      listening = false;
    }
    stopped = true;
  }

  return {
    start,
    stop,
    retryNow,
    handleOnline,
    handleVisibilityChange,
    handleLogin,
    isListening: () => listening,
  };
}

function readOwnerSession(): SyncCapabilitySession | null {
  const session = readSession();
  if (!session || !session.token || !session.user?.id) return null;
  return { ownerId: session.user.id, token: session.token };
}

function defaultWindow(): SyncWakeEventSource | null {
  return typeof window === "undefined" ? null : (window as unknown as SyncWakeEventSource);
}

function defaultDocument(): SyncWakeDocument | null {
  return typeof document === "undefined" ? null : (document as unknown as SyncWakeDocument);
}

function documentIsVisible(source: SyncWakeDocument | null): boolean {
  if (!source) return false;
  if (typeof source.visibilityState === "string" && source.visibilityState) {
    return source.visibilityState === "visible";
  }
  if (typeof source.hidden === "boolean") {
    return !source.hidden;
  }
  return false;
}

function resolveCooldownMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MIN_CAPABILITY_COOLDOWN_MS;
  return Math.max(MIN_CAPABILITY_COOLDOWN_MS, value);
}

function cooldownKey(ownerId: string, operation: OfflineSyncOperation): string {
  return `${ownerId}\u0000${operation}`;
}

function safeSession(read: () => SyncCapabilitySession | null): SyncCapabilitySession | null {
  try {
    const session = read();
    if (!session || !session.ownerId || !session.token) return null;
    return session;
  } catch {
    return null;
  }
}

function isOfflineSyncOperation(value: string): value is OfflineSyncOperation {
  return (OFFLINE_SYNC_OPERATIONS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBody(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

function parseJson(text: string): unknown | undefined {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
