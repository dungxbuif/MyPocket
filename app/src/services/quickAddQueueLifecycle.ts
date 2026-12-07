/**
 * Owner-bound Quick Add queue lifecycle for the authenticated root page.
 *
 * The page owns the only foreground wake surface: `online`, a visible
 * `visibilitychange`, a manual retry and the initial same-owner resume. This
 * service composes the existing owner-bound runtime and never performs an HTTP
 * write itself. It only drains while the document is visible, schedules a
 * bounded timer for the persisted `nextAttemptAt`, and removes every listener
 * and timer on logout, account switch or unmount.
 *
 * A drain may refresh ledger data only when at least one receipt was verified
 * as applied. Queued/blocked/conflict/rejected intents are never reported as
 * saved by this module or its status component.
 *
 * Contract: docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md.
 */
import { APP_CONFIG } from "../config/app";
import { readSession } from "./auth";
import { openOfflineOutbox } from "./offlineOutbox";
import { purgeQuickAddReadCacheForOwner } from "./quickAddReadCache";
import {
  openQuickAddOfflineRuntime,
  type QuickAddDrainReport,
  type QuickAddIntentStatus,
  type QuickAddOfflineRuntime,
} from "./quickAddOfflineRuntime";
import { resolveStorageOrigin } from "./ownerScopedStorage";

/** Native scheduler ceiling: a foreground retry never waits longer than this. */
export const QUICK_ADD_QUEUE_MAX_TIMER_MS = 15 * 60_000;
/** A pending row without a future retry is re-checked after this bounded pause. */
export const QUICK_ADD_QUEUE_FALLBACK_TIMER_MS = 30_000;
const MIN_TIMER_MS = 1_000;

export type QuickAddQueueSession = {
  ownerId: string;
  token: string;
};

export type QuickAddQueueEventSource = {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
};

export type QuickAddQueueDocument = QuickAddQueueEventSource & {
  visibilityState?: string;
  hidden?: boolean;
};

export type QuickAddQueueScheduler = {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type QuickAddQueueSnapshot = {
  ownerId: string;
  /** `pending` + `sending` + `retryWait`: durable, not server-confirmed. */
  pending: number;
  /** Held at an auth boundary; only the same owner may resume them. */
  blockedAuth: number;
  conflict: number;
  rejected: number;
  draining: boolean;
  storageFailed: boolean;
  /** Earliest foreground retry, or null when no waiting row is scheduled. */
  nextAttemptAt: number | null;
};

export type QuickAddQueueLifecycleOptions = {
  ownerId: string;
  onSnapshot?: (snapshot: QuickAddQueueSnapshot) => void;
  /** Called only when a drain verified at least one applied receipt. */
  onVerified?: (applied: number, report: QuickAddDrainReport) => void;
  getSession?: () => QuickAddQueueSession | null;
  /** Test/future-server seam; production opens the real IndexedDB runtime. */
  openRuntime?: (ownerId: string) => Promise<QuickAddOfflineRuntime>;
  /** Test seam for the logout/switch purge; production uses the read cache. */
  purgeReadCache?: (ownerId: string) => Promise<unknown>;
  window?: QuickAddQueueEventSource | null;
  document?: QuickAddQueueDocument | null;
  scheduler?: QuickAddQueueScheduler;
  now?: () => number;
  maxTimerMs?: number;
  fallbackTimerMs?: number;
};

export type QuickAddQueueLifecycle = {
  readonly ownerId: string;
  start(): Promise<void>;
  stop(): void;
  retryNow(): Promise<void>;
  refresh(): Promise<QuickAddQueueSnapshot>;
  getSnapshot(): QuickAddQueueSnapshot;
  isListening(): boolean;
  /** Logout/switch: stop wake, hold this owner's queue and purge its cache. */
  holdForAuthBoundary(): Promise<void>;
  /** Unmount: stop wake and close the runtime without holding the queue. */
  close(): Promise<void>;
};

export function emptyQuickAddQueueSnapshot(ownerId = ""): QuickAddQueueSnapshot {
  return {
    ownerId,
    pending: 0,
    blockedAuth: 0,
    conflict: 0,
    rejected: 0,
    draining: false,
    storageFailed: false,
    nextAttemptAt: null,
  };
}

export async function openQuickAddQueueLifecycle(
  options: QuickAddQueueLifecycleOptions,
): Promise<QuickAddQueueLifecycle> {
  const ownerId = typeof options?.ownerId === "string" ? options.ownerId.trim() : "";
  if (!ownerId) throw new Error("A queue lifecycle requires a bound owner id.");

  const getSession = options.getSession ?? readOwnerSession;
  const now = options.now ?? (() => Date.now());
  const openRuntime = options.openRuntime ?? ((id: string) => openQuickAddOfflineRuntime({ ownerId: id }));
  const purgeReadCache = options.purgeReadCache ?? purgeQuickAddReadCacheForOwner;
  const windowSource = options.window === undefined ? defaultWindow() : options.window;
  const documentSource = options.document === undefined ? defaultDocument() : options.document;
  const scheduler = options.scheduler ?? defaultScheduler();
  const maxTimerMs = positiveMs(options.maxTimerMs, QUICK_ADD_QUEUE_MAX_TIMER_MS);
  const fallbackTimerMs = Math.min(positiveMs(options.fallbackTimerMs, QUICK_ADD_QUEUE_FALLBACK_TIMER_MS), maxTimerMs);

  const runtime = await openRuntime(ownerId);
  let snapshot = emptyQuickAddQueueSnapshot(ownerId);
  let started = false;
  let closed = false;
  let listening = false;
  let timer: unknown = null;
  let activeDrain: Promise<void> | null = null;

  function emit(): void {
    try {
      options.onSnapshot?.(snapshot);
    } catch {
      // A presentation callback must never break the drain/lifecycle state.
    }
  }

  function setSnapshot(patch: Partial<QuickAddQueueSnapshot>): void {
    snapshot = Object.freeze({ ...snapshot, ...patch });
    emit();
  }

  function ownsCurrentSession(): boolean {
    const session = safeSession(getSession);
    return !!session && session.ownerId === ownerId;
  }

  function isVisible(): boolean {
    return documentIsVisible(documentSource);
  }

  function clearTimer(): void {
    if (timer === null) return;
    scheduler.clearTimeout(timer);
    timer = null;
  }

  function scheduleFrom(rows: QuickAddIntentStatus[]): void {
    clearTimer();
    if (!started || closed || !isVisible()) return;
    const waiting = rows.filter((row) => row.state === "pending" || row.state === "sending" || row.state === "retryWait");
    if (waiting.length === 0) return;
    const earliest = waiting.reduce<number | null>((value, row) => {
      const candidate = row.nextAttemptAt === null ? now() + fallbackTimerMs : row.nextAttemptAt;
      return value === null ? candidate : Math.min(value, candidate);
    }, null);
    if (earliest === null) return;
    const delay = Math.max(MIN_TIMER_MS, Math.min(maxTimerMs, earliest - now()));
    timer = scheduler.setTimeout(() => {
      timer = null;
      if (!started || closed || !isVisible()) return;
      void drainNow();
    }, delay);
  }

  async function refresh(): Promise<QuickAddQueueSnapshot> {
    if (closed) return snapshot;
    if (!ownsCurrentSession()) {
      stop();
      return snapshot;
    }
    let rows: QuickAddIntentStatus[];
    try {
      rows = await runtime.listStatuses();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "session_changed" || code === "auth_unavailable") {
        stop();
        return snapshot;
      }
      setSnapshot({ storageFailed: true, pending: 0, blockedAuth: 0, conflict: 0, rejected: 0, nextAttemptAt: null });
      return snapshot;
    }
    if (closed) return snapshot;
    if (!ownsCurrentSession()) {
      stop();
      return snapshot;
    }
    const pending = rows.filter((row) => row.state === "pending" || row.state === "sending" || row.state === "retryWait").length;
    const blockedAuth = rows.filter((row) => row.state === "blockedAuth").length;
    const conflict = rows.filter((row) => row.state === "conflict").length;
    const rejected = rows.filter((row) => row.state === "rejected").length;
    const nextAttemptAt = rows.reduce<number | null>((value, row) => {
      if (row.state !== "pending" && row.state !== "sending" && row.state !== "retryWait") return value;
      const candidate = row.nextAttemptAt ?? now() + fallbackTimerMs;
      return value === null ? candidate : Math.min(value, candidate);
    }, null);
    setSnapshot({ storageFailed: false, pending, blockedAuth, conflict, rejected, nextAttemptAt });
    scheduleFrom(rows);
    return snapshot;
  }

  async function runDrain(): Promise<void> {
    if (closed) return;
    if (!ownsCurrentSession()) {
      stop();
      return;
    }
    setSnapshot({ draining: true });
    let report: QuickAddDrainReport | null = null;
    try {
      report = await runtime.drain();
    } catch {
      // The runtime/sender never upgrades an uncertain outcome. Keep the rows
      // durable and let the next foreground wake retry.
      report = null;
    }
    // The session may have been replaced while the POST was in flight. A
    // stale drain must not refresh another owner's ledger view.
    if (!closed && report && report.applied > 0 && ownsCurrentSession()) {
      try {
        options.onVerified?.(report.applied, report);
      } catch {
        // Presentation failure is not a financial outcome.
      }
    }
    if (closed) return;
    setSnapshot({ draining: false });
    await refresh();
  }

  function drainNow(): Promise<void> {
    if (closed) return Promise.resolve();
    if (activeDrain) return activeDrain;
    if (!isVisible()) {
      clearTimer();
      return Promise.resolve();
    }
    const run = runDrain();
    activeDrain = run;
    const clear = () => {
      if (activeDrain === run) activeDrain = null;
    };
    run.then(clear, clear);
    return run;
  }

  function trigger(): void {
    if (!started || closed) return;
    if (!ownsCurrentSession()) {
      stop();
      return;
    }
    if (!isVisible()) {
      clearTimer();
      return;
    }
    void drainNow();
  }

  function handleOnline(): void {
    trigger();
  }

  function handleVisibilityChange(): void {
    if (!isVisible()) {
      clearTimer();
      return;
    }
    trigger();
  }

  function handleStorage(): void {
    if (!ownsCurrentSession()) stop();
  }

  function attach(): void {
    if (listening || !windowSource) return;
    listening = true;
    windowSource.addEventListener("online", handleOnline);
    windowSource.addEventListener("storage", handleStorage);
    documentSource?.addEventListener("visibilitychange", handleVisibilityChange);
  }

  function detach(): void {
    if (!listening) return;
    listening = false;
    windowSource?.removeEventListener("online", handleOnline);
    windowSource?.removeEventListener("storage", handleStorage);
    documentSource?.removeEventListener("visibilitychange", handleVisibilityChange);
  }

  function stop(): void {
    clearTimer();
    detach();
    started = false;
  }

  async function start(): Promise<void> {
    if (closed || started) return;
    started = true;
    attach();
    if (!ownsCurrentSession()) {
      stop();
      return;
    }
    // A same-owner mount resumes previously held intents. Resume releases the
    // rows but sends nothing; the visible foreground drain below is separate.
    try {
      await runtime.resumeAuth();
    } catch {
      setSnapshot({ storageFailed: true });
      stop();
      return;
    }
    if (closed) return;
    if (!ownsCurrentSession()) {
      stop();
      return;
    }
    await refresh();
    if (!closed && started && isVisible()) await drainNow();
  }

  async function retryNow(): Promise<void> {
    if (!started || closed) return;
    if (!isVisible()) {
      clearTimer();
      return;
    }
    await drainNow();
  }

  async function holdForAuthBoundary(): Promise<void> {
    if (closed) {
      await purgeReadCache(ownerId).catch(() => undefined);
      return;
    }
    stop();
    closed = true;
    try {
      await runtime.blockAuth();
    } catch {
      // The durable rows remain stored; the next same-owner login can resume.
    }
    try {
      await runtime.close();
    } catch {
      // Already closed or storage torn down.
    }
    await purgeReadCache(ownerId).catch(() => undefined);
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    stop();
    try {
      await runtime.close();
    } catch {
      // Already closed or storage torn down.
    }
  }

  return {
    ownerId,
    start,
    stop,
    retryNow,
    refresh,
    getSnapshot: () => snapshot,
    isListening: () => listening,
    holdForAuthBoundary,
    close,
  };
}

/**
 * Account boundary outside an open lifecycle (logout or owner switch).
 *
 * The outbox is opened without requiring an active session so pending rows are
 * held even after the session is cleared. The read snapshot is purged for the
 * old owner only; another owner's data is never touched.
 */
export async function holdQuickAddOwnerAtAuthBoundary(
  ownerId: string,
  options: { origin?: string; now?: () => number; purgeReadCache?: (id: string) => Promise<unknown> } = {},
): Promise<void> {
  const id = typeof ownerId === "string" ? ownerId.trim() : "";
  if (!id) return;
  const origin = resolveStorageOrigin(options.origin ?? APP_CONFIG.API_BASE_URL);
  const purgeReadCache = options.purgeReadCache ?? purgeQuickAddReadCacheForOwner;
  try {
    const outbox = await openOfflineOutbox({ ownerId: id, origin });
    try {
      await outbox.blockForAuth((options.now ?? (() => Date.now()))());
    } finally {
      await outbox.close();
    }
  } catch {
    // Storage failure must not abort logout; the owner-scoped cache is still
    // purged and the next same-owner login can retry the hold.
  }
  await purgeReadCache(id).catch(() => undefined);
}

function readOwnerSession(): QuickAddQueueSession | null {
  const session = readSession();
  if (!session || !session.token || !session.user?.id) return null;
  return { ownerId: session.user.id, token: session.token };
}

function safeSession(read: () => QuickAddQueueSession | null): QuickAddQueueSession | null {
  try {
    const session = read();
    if (!session || typeof session.ownerId !== "string" || !session.ownerId || typeof session.token !== "string" || !session.token) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function positiveMs(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

function documentIsVisible(source: QuickAddQueueDocument | null): boolean {
  if (!source) return false;
  if (typeof source.visibilityState === "string" && source.visibilityState) {
    return source.visibilityState === "visible";
  }
  if (typeof source.hidden === "boolean") return !source.hidden;
  return false;
}

function defaultWindow(): QuickAddQueueEventSource | null {
  return typeof window === "undefined" ? null : (window as unknown as QuickAddQueueEventSource);
}

function defaultDocument(): QuickAddQueueDocument | null {
  return typeof document === "undefined" ? null : (document as unknown as QuickAddQueueDocument);
}

function defaultScheduler(): QuickAddQueueScheduler {
  if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
    return {
      setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimeout: (handle) => window.clearTimeout(handle as number),
    };
  }
  return {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  };
}
