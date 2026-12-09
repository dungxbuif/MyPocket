/**
 * Owner-bound foreground drain sender for the durable browser outbox.
 *
 * This service composes three already-verified pieces:
 * - `offlineOutbox`: the IndexedDB lease/CAS store (other tabs arbitrate here),
 * - `syncCapabilities`: a fresh, strict capability decision per operation,
 * - `offlineReceipts`: a pure raw-receipt validator.
 *
 * It never schedules background work, never installs listeners and never sends
 * without a key. A caller in a visible page invokes `drain()`; the method sends
 * at most the FIFO head at a time and settles every outcome through the lease
 * token. A stale session blocks the owner's queue and leaves the frozen key and
 * body for same-owner recovery.
 *
 * Contract: docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md.
 * Native reference: mobile-ios/MyPocketIOS/Core/Offline/SyncEngine.swift.
 */
import { APP_CONFIG } from "../config/app";
import { readSession } from "./auth";
import type { OfflineOutbox, OfflineOutboxClaim, OfflineOutboxOperation, OfflineOutboxRow } from "./offlineOutbox";
import { validateCreateReceipt, validateMutationReceipt } from "./offlineReceipts";
import {
  MIN_CAPABILITY_COOLDOWN_MS,
  type SyncCapabilitiesClient,
  type SyncCapabilityDecision,
  type SyncCapabilityFailureReason,
} from "./syncCapabilities";

/** Create-only path map, kept for existing callers/tests. */
export const OFFLINE_CREATE_PATHS: Readonly<Record<"transaction.create" | "transfer.create", string>> = {
  "transaction.create": "/api/v1/transactions",
  "transfer.create": "/api/v1/transactions/transfer",
};

type OfflineWireRequest = {
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  /** Mutation-Contract 2 is required for versioned edits/deletes. */
  versioned: boolean;
};

/** Exact method/path/target per operation. Edits/deletes carry the row id. */
export function offlineWireRequest(operation: OfflineOutboxOperation, targetId: string | null): OfflineWireRequest {
  if (operation === "transaction.create") {
    return { method: "POST", path: OFFLINE_CREATE_PATHS[operation], versioned: false };
  }
  if (operation === "transfer.create") {
    return { method: "POST", path: OFFLINE_CREATE_PATHS[operation], versioned: false };
  }
  if (!targetId) throw new Error("a versioned mutation requires a frozen target id");
  const path = `/api/v1/transactions/${encodeURIComponent(targetId)}`;
  return { method: operation === "transaction.update" ? "PATCH" : "DELETE", path, versioned: true };
}

/** Native scheduler ceiling: exponential backoff never exceeds 15 minutes. */
export const OFFLINE_SENDER_MAX_RETRY_MS = 900_000;

export type OfflineSenderSession = {
  ownerId: string;
  token: string;
};

export type OfflineSenderStatus = "drained" | "waiting" | "blockedAuth" | "unsupported";

export type OfflineSenderResult = {
  status: OfflineSenderStatus;
  /** Number of network writes attempted by this drain. */
  sent: number;
  /** Number of receipts positively validated and settled as applied. */
  applied: number;
  /** Present when `status` is `unsupported`. */
  capabilityReason?: SyncCapabilityFailureReason;
};

export type OfflineSenderOptions = {
  ownerId: string;
  outbox: OfflineOutbox;
  capabilities: Pick<SyncCapabilitiesClient, "check">;
  /** Injectable current session; defaults to the stored browser session. */
  getSession?: () => OfflineSenderSession | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  jitter?: () => number;
  /** Explicit base URL for tests/future servers; defaults to the app config. */
  apiBaseUrl?: string;
};

export type OfflineSender = {
  /** Foreground-only. Concurrent calls on one instance share the active drain. */
  drain: () => Promise<OfflineSenderResult>;
};

const WAITING_STATES = new Set(["pending", "sending", "retryWait", "blockedAuth"]);

export function createOfflineSender(options: OfflineSenderOptions): OfflineSender {
  const ownerId = typeof options?.ownerId === "string" ? options.ownerId.trim() : "";
  if (!ownerId) throw new Error("An offline sender requires a bound owner id.");
  if (!options.outbox || !options.capabilities) throw new Error("An offline sender requires an outbox and capability client.");

  const outbox = options.outbox;
  const capabilities = options.capabilities;
  const getSession = options.getSession ?? readOwnerSession;
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const jitter = options.jitter ?? (() => Math.random());
  const baseUrl = options.apiBaseUrl ?? APP_CONFIG.API_BASE_URL;

  function randomJitter(): number {
    try {
      const value = jitter();
      return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
    } catch {
      return 0;
    }
  }

  let active: Promise<OfflineSenderResult> | null = null;

  function drain(): Promise<OfflineSenderResult> {
    if (active) return active;
    const run = drainOnce();
    active = run;
    const clear = () => {
      if (active === run) active = null;
    };
    run.then(clear, clear);
    return run;
  }

  async function drainOnce(): Promise<OfflineSenderResult> {
    const initial = safeSession(getSession);
    if (!initial || initial.ownerId !== ownerId || !initial.token) {
      await blockAuth();
      return { status: "blockedAuth", sent: 0, applied: 0 };
    }
    // The session that started this drain is the only one it may settle for.
    const token = initial.token;
    const ownsSession = (): boolean => {
      const current = safeSession(getSession);
      return !!current && current.ownerId === ownerId && current.token === token;
    };

    let sent = 0;
    let applied = 0;

    for (;;) {
      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }

      const claim = await outbox.claimNext(now());
      if (!claim) {
        const status = await idleStatus();
        return { status, sent, applied };
      }
      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }
      if (claim.row.ownerId !== ownerId) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }

      // A fresh answer for this claimed operation is required before every send.
      let decision: SyncCapabilityDecision;
      try {
        decision = await capabilities.check(claim.row.operation);
      } catch {
        if (!ownsSession()) {
          await blockAuth();
          return { status: "blockedAuth", sent, applied };
        }
        await settleRetry(claim, "CAPABILITY_ERROR", MIN_CAPABILITY_COOLDOWN_MS);
        return { status: "waiting", sent, applied };
      }
      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }
      if (!decision.allowed) {
        if (decision.reason === "session_changed" || decision.reason === "auth_unavailable") {
          await blockAuth();
          return { status: "blockedAuth", sent, applied };
        }
        const delay = Math.max(MIN_CAPABILITY_COOLDOWN_MS, decision.retryAfterMs ?? 0);
        await settleRetry(claim, capabilityErrorCode(decision.reason), delay);
        return { status: "unsupported", sent, applied, capabilityReason: decision.reason };
      }
      if (decision.ownerId !== ownerId || decision.operation !== claim.row.operation) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }
      if (claim.row.operation === "transaction.create" && typeof claim.row.body.id === "string" && !decision.capabilities.clientIds) {
        await settleRetry(claim, "CAPABILITY_CLIENT_IDS_UNSUPPORTED", MIN_CAPABILITY_COOLDOWN_MS);
        return { status: "unsupported", sent, applied, capabilityReason: "client_ids_unsupported" };
      }

      let route: OfflineWireRequest;
      try {
        route = offlineWireRequest(claim.row.operation, claim.row.targetId);
      } catch {
        await settle(claim, { type: "rejected", errorCode: "INVALID_TARGET" });
        continue;
      }
      let response: Response;
      try {
        sent += 1;
        response = await fetchImpl(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": claim.row.idempotencyKey,
            ...(route.versioned ? { "Mutation-Contract": "2" } : {}),
          },
          // The exact frozen body and UUID key; never a keyless fallback.
          body: JSON.stringify(claim.row.body),
          credentials: "include",
          redirect: "follow",
          cache: "no-store",
        });
      } catch {
        if (!ownsSession()) {
          await blockAuth();
          return { status: "blockedAuth", sent, applied };
        }
        await settleRetry(claim, "NETWORK_UNAVAILABLE", backoffMs(claim.row.attemptCount, randomJitter()));
        return { status: "waiting", sent, applied };
      }
      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }

      if (response.status === 401) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }
      if (response.status === 409) {
        // VERSION_CONFLICT and a reused key are both conflicts but must stay
        // distinguishable to the owner; never silently overwrite.
        const code = await readProblemCode(response);
        if (!ownsSession()) {
          await blockAuth();
          return { status: "blockedAuth", sent, applied };
        }
        await settle(claim, { type: "conflict", errorCode: code ?? "HTTP_409" });
        continue;
      }
      if (response.status === 408 || response.status === 429 || (response.status >= 500 && response.status <= 599)) {
        await settleRetry(claim, `HTTP_${response.status}`, backoffMs(claim.row.attemptCount, randomJitter()));
        return { status: "waiting", sent, applied };
      }
      if (!response.ok) {
        const code = await readProblemCode(response);
        if (!ownsSession()) {
          await blockAuth();
          return { status: "blockedAuth", sent, applied };
        }
        await settle(claim, { type: "rejected", errorCode: code ?? `HTTP_${Math.max(response.status, 0)}` });
        continue;
      }

      let text: string;
      try {
        text = await response.text();
      } catch {
        if (!ownsSession()) {
          await blockAuth();
          return { status: "blockedAuth", sent, applied };
        }
        await settleRetry(claim, "NETWORK_UNAVAILABLE", backoffMs(claim.row.attemptCount, randomJitter()));
        return { status: "waiting", sent, applied };
      }
      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }

      const raw = parseJson(text);
      const receipt = raw === undefined
        ? { ok: false as const }
        : claim.row.operation === "transaction.update" || claim.row.operation === "transaction.delete"
          ? validateMutationReceipt(
              {
                ownerId: claim.row.ownerId,
                operation: claim.row.operation,
                idempotencyKey: claim.row.idempotencyKey,
                targetId: claim.row.targetId as string,
                body: claim.row.body,
              },
              raw,
            )
          : validateCreateReceipt(
              {
                ownerId: claim.row.ownerId,
                operation: claim.row.operation,
                idempotencyKey: claim.row.idempotencyKey,
                body: claim.row.body,
              },
              raw,
            );
      if (!receipt.ok) {
        await settleRetry(claim, "ACK_UNVERIFIED", backoffMs(claim.row.attemptCount, randomJitter()));
        return { status: "waiting", sent, applied };
      }
      // The last async boundary before local success; a replaced session may
      // not apply the receipt even if the server already committed.
      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }

      const settled = await settle(claim, {
        type: "applied",
        resourceIds: receipt.resourceIds,
        ...("resourceVersion" in receipt && receipt.resourceVersion !== undefined
          ? { resourceVersion: receipt.resourceVersion }
          : {}),
      });
      if (!settled) return { status: "waiting", sent, applied };
      applied += 1;

      if (!ownsSession()) {
        await blockAuth();
        return { status: "blockedAuth", sent, applied };
      }
    }
  }

  async function idleStatus(): Promise<OfflineSenderStatus> {
    const rows: OfflineOutboxRow[] = await outbox.list();
    const waiting = rows.filter((row) => WAITING_STATES.has(row.state));
    if (waiting.some((row) => row.state === "blockedAuth")) return "blockedAuth";
    return waiting.length > 0 ? "waiting" : "drained";
  }

  async function settle(claim: OfflineOutboxClaim, outcome: Parameters<OfflineOutbox["settle"]>[0]["outcome"]): Promise<boolean> {
    try {
      await outbox.settle({ rowId: claim.row.rowId, leaseId: claim.leaseId, outcome });
      return true;
    } catch (error) {
      // A newer tab owns this row now; never overwrite its state.
      if (isLeaseLost(error)) return false;
      throw error;
    }
  }

  async function settleRetry(claim: OfflineOutboxClaim, errorCode: string, delayMs: number): Promise<void> {
    const delay = Math.max(0, Math.min(OFFLINE_SENDER_MAX_RETRY_MS, Math.round(delayMs)));
    await settle(claim, { type: "retry", at: now() + delay, errorCode });
  }

  async function blockAuth(): Promise<void> {
    await outbox.blockForAuth(now());
  }

  return { drain };
}

/** Native parity: 2^(attempt-1), capped at 15 minutes, with up to +25% jitter. */
function backoffMs(attemptCount: number, random: number): number {
  const exponent = Math.min(Math.max(attemptCount - 1, 0), 10);
  const safeRandom = Number.isFinite(random) ? Math.min(Math.max(random, 0), 1) : 0;
  return Math.min(OFFLINE_SENDER_MAX_RETRY_MS, Math.pow(2, exponent) * 1_000 * (1 + safeRandom * 0.25));
}

function capabilityErrorCode(reason: SyncCapabilityFailureReason): string {
  return `CAPABILITY_${reason.toUpperCase()}`;
}

function isLeaseLost(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { code?: unknown }).code === "lease_lost";
}

function readOwnerSession(): OfflineSenderSession | null {
  const session = readSession();
  if (!session || !session.token || !session.user?.id) return null;
  return { ownerId: session.user.id, token: session.token };
}

function safeSession(read: () => OfflineSenderSession | null): OfflineSenderSession | null {
  try {
    const session = read();
    if (!session || !session.ownerId || !session.token) return null;
    return session;
  } catch {
    return null;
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

/**
 * The server problem body is top-level `{code,...}`. A 409/4xx code is kept
 * only when it is a short safe token; otherwise the numeric HTTP code is used.
 */
async function readProblemCode(response: Response): Promise<string | undefined> {
  try {
    const raw = parseJson(await response.text());
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const code = (raw as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Za-z0-9_]{1,128}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}
