import { APP_CONFIG, STORAGE_KEYS } from "../config/app";

/**
 * Owner-scoped browser storage foundation (offline parity Slice A).
 *
 * Every persisted value that belongs to an account is namespaced by
 * `server origin + owner id`, so two owners (or the same owner against two
 * different API origins) can never read each other's values. The origin is
 * encoded reversibly (no hashing), so distinct origins always get distinct
 * namespaces. The helper only stores pointers/metadata; financial rows stay
 * server-side.
 *
 * Native parity reference: `OutboxStore`/`MPReadThroughCache` key stores by
 * server-URL hash + accountID. Browsers get the same namespace boundary with
 * plain `localStorage`; there is no at-rest encryption equivalent.
 */

export type OwnerScopeOptions = {
  /** Explicit origin is for tests and future multi-server builds. */
  origin?: string;
  /** Unscoped keys from before Slice A, migrated only for the same owner. */
  legacyKeys?: readonly string[];
};

export const OWNER_SCOPE_KINDS = {
  ADVISOR_CONVERSATION: "advisor.conversation",
} as const;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Access can throw in locked-down privacy modes; fail closed.
    return null;
  }
}

function locationOrigin(): string {
  try {
    if (typeof location !== "undefined" && location.origin) return location.origin;
  } catch {
    // ignore
  }
  return "";
}

/**
 * Normalizes the API base URL to an origin. A relative base (`/api`) or an
 * empty base means "same origin as the app shell", which is how the web app is
 * deployed today.
 */
export function resolveStorageOrigin(baseURL: string = APP_CONFIG.API_BASE_URL): string {
  const raw = (baseURL ?? "").trim();
  const fallback = locationOrigin();
  if (!raw) return fallback || "unknown-origin";
  if (raw.startsWith("/")) return fallback || `origin:${raw}`;
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return raw.replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * Collision-free, reversible storage-key segment for the normalized origin.
 *
 * `encodeURIComponent` is injective (it escapes `%` itself, so decoding is
 * unambiguous) and keeps `/`, `:` and `@` out of the key. Dots are escaped on
 * top so the separators between origin, owner and kind can never be forged,
 * including by an origin with a hand-picked host/path shape. There is no
 * hashing: two distinct origins can never share a namespace, accidentally or
 * deliberately.
 */
function originSegment(origin?: string): string {
  return segment(resolveStorageOrigin(origin));
}

function segment(value: string): string {
  // `encodeURIComponent` leaves dots untouched; escape them so the dot
  // separator between owner and kind can never be forged by an id.
  return encodeURIComponent(value).replace(/\./g, "%2E");
}

function scopeRoot(): string {
  return STORAGE_KEYS.OWNER_SCOPE_ROOT;
}

export function ownerScopePrefix(ownerID: string, origin?: string): string {
  return `${scopeRoot()}${originSegment(origin)}.${segment(ownerID)}.`;
}

export function ownerScopeKey(kind: string, ownerID: string, origin?: string): string {
  return `${ownerScopePrefix(ownerID, origin)}${segment(kind)}`;
}

export function legacyAdvisorConversationKey(ownerID: string): string {
  return `${STORAGE_KEYS.LEGACY_ADVISOR_CONVERSATION}:${ownerID}`;
}

function safeGet(target: Storage | null, key: string): string | null {
  if (!target) return null;
  try {
    return target.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(target: Storage | null, key: string, value: string): boolean {
  if (!target) return false;
  try {
    target.setItem(key, value);
    return true;
  } catch {
    // Quota/security errors must not crash a screen; the caller keeps memory state.
    return false;
  }
}

function safeRemove(target: Storage | null, key: string): void {
  if (!target) return;
  try {
    target.removeItem(key);
  } catch {
    // ignore
  }
}

function allKeys(target: Storage | null): string[] {
  if (!target) return [];
  const keys: string[] = [];
  try {
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index);
      if (typeof key === "string" && key) keys.push(key);
    }
  } catch {
    return keys;
  }
  return keys;
}

function removeKeysWithPrefix(target: Storage | null, prefix: string): number {
  const matches = allKeys(target).filter(key => key.startsWith(prefix));
  for (const key of matches) safeRemove(target, key);
  return matches.length;
}

/**
 * Reads the owner-scoped value. Only migrates a legacy key when the caller
 * supplies one that is already bound to the same owner; a value belonging to
 * another owner is never used as a fallback.
 */
export function readOwnerScopedString(kind: string, ownerID: string, options: OwnerScopeOptions = {}): string | null {
  if (!ownerID) return null;
  const store = storage();
  if (!store) return null;
  const key = ownerScopeKey(kind, ownerID, options.origin);
  const stored = safeGet(store, key);
  if (stored !== null) return stored;

  for (const legacyKey of options.legacyKeys ?? []) {
    if (!legacyKey || legacyKey === key) continue;
    const legacy = safeGet(store, legacyKey);
    if (legacy === null) continue;
    if (safeSet(store, key, legacy)) safeRemove(store, legacyKey);
    return legacy;
  }
  return null;
}

export function writeOwnerScopedString(kind: string, value: string, ownerID: string, options: OwnerScopeOptions = {}): boolean {
  if (!ownerID) return false;
  return safeSet(storage(), ownerScopeKey(kind, ownerID, options.origin), value);
}

export function removeOwnerScopedValue(kind: string, ownerID: string, options: OwnerScopeOptions = {}): void {
  if (!ownerID) return;
  safeRemove(storage(), ownerScopeKey(kind, ownerID, options.origin));
}

/**
 * Reads JSON safely. A corrupt payload is deleted for that owner only and the
 * fallback is returned; it never falls through to another key/owner.
 */
export function readOwnerScopedJSON<T>(kind: string, ownerID: string, fallback: T, options: OwnerScopeOptions = {}): T {
  const raw = readOwnerScopedString(kind, ownerID, options);
  if (raw === null) return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    if (parsed === null || parsed === undefined) {
      removeOwnerScopedValue(kind, ownerID, options);
      return fallback;
    }
    return parsed;
  } catch {
    removeOwnerScopedValue(kind, ownerID, options);
    return fallback;
  }
}

export function writeOwnerScopedJSON(kind: string, value: unknown, ownerID: string, options: OwnerScopeOptions = {}): boolean {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return false;
  }
  return writeOwnerScopedString(kind, serialized, ownerID, options);
}

/**
 * Purges every scoped key for one owner on this device, across origins, plus
 * that owner's legacy (pre-Slice-A) keys.
 *
 * This is pointer-only today: Slice A stores no durable queue. If a future
 * slice adds a durable outbox/receipt journal, it must define an explicit
 * hold-on-logout policy (owner-bound, durable, replayable) instead of relying
 * on this blanket purge, so pending financial work is not silently dropped.
 */
export function purgeOwnerScope(ownerID: string): number {
  if (!ownerID) return 0;
  const store = storage();
  if (!store) return 0;
  const ownerSuffix = `.${segment(ownerID)}.`;
  const root = scopeRoot();
  const matches = allKeys(store).filter(key => key.startsWith(root) && key.includes(ownerSuffix));
  for (const key of matches) safeRemove(store, key);
  safeRemove(store, legacyAdvisorConversationKey(ownerID));
  return matches.length;
}

/**
 * Purges every owner namespace and every legacy owner pointer on this origin.
 * Used on logout and when the stored session is unreadable, because the owner
 * identity is then unknown and no scoped value may survive into a new login.
 *
 * Scope is pointer data only. A future durable outbox must not use this
 * blanket purge: it needs an explicit hold-on-logout policy so queued writes
 * are either held for the same owner or explicitly discarded with owner
 * consent, never dropped as an accidental side effect of logging out.
 */
export function purgeAllOwnerScopes(): number {
  const store = storage();
  if (!store) return 0;
  let removed = removeKeysWithPrefix(store, scopeRoot());
  removed += removeKeysWithPrefix(store, `${STORAGE_KEYS.LEGACY_ADVISOR_CONVERSATION}:`);
  return removed;
}

/** Test/diagnostics helper: lists the scoped keys visible in this browser. */
export function listOwnerScopedKeys(): string[] {
  const store = storage();
  return allKeys(store).filter(key => key.startsWith(scopeRoot()) || key.startsWith(`${STORAGE_KEYS.LEGACY_ADVISOR_CONVERSATION}:`));
}
