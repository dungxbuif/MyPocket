import { apiRequest, ApiError } from "./api";
import { getStoredToken } from "./auth";

/**
 * Owner-scoped API-key client mirroring the native FinanceAPI API-key methods
 * and the Go handler contract in
 * backend/internal/controller/http/api_key_handler.go.
 *
 * The create endpoint is NOT idempotent and returns the secret exactly once.
 * Callers must never auto-retry an ambiguous create and never claim a secret
 * exists when the response was not received.
 */

export type APIKey = {
  id: string;
  owner_id: string;
  name: string;
  /** Deprecated metadata only; every key has full same-owner access. */
  scopes: string[] | null;
  expires_at?: string | null;
  revoked_at?: string | null;
  last_used_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type CreatedAPIKey = {
  id: string;
  name: string;
  scopes: string[] | null;
  expires_at?: string | null;
  /** One-time secret; handled in transient memory only. */
  secret: string;
};

export const API_KEY_API_PATH = "/api/v1/api-keys";

export function apiKeyPath(id: string): string {
  return `${API_KEY_API_PATH}/${encodeURIComponent(id)}`;
}

/** `GET /api/v1/api-keys` — metadata only; the response never contains a secret. */
export function fetchAPIKeys(): Promise<APIKey[]> {
  return apiRequest<APIKey[]>(API_KEY_API_PATH, {}, getStoredToken());
}

/** Active-key list: revoked metadata is filtered client-side, like the native list. */
export function activeAPIKeys(keys: APIKey[]): APIKey[] {
  return keys.filter(key => !key.revoked_at);
}

/** An expiring key that is past `expires_at` no longer authorizes anything. */
export function isAPIKeyExpired(key: Pick<APIKey, "expires_at">, now = new Date()): boolean {
  if (!key.expires_at) return false;
  const epoch = Date.parse(key.expires_at);
  return Number.isFinite(epoch) && epoch <= now.getTime();
}

/** Mirrors backend ErrAPIKeyNameInvalid: trimmed, non-empty, at most 80 chars. */
export function parseAPIKeyName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 80) return null;
  return trimmed;
}

/**
 * `POST /api/v1/api-keys` with `{ name }` only. Deliberately no
 * `Idempotency-Key`: the backend create has no replay contract, so a retry
 * could create a second key. Treat a network failure as ambiguous (see
 * isAmbiguousCreateFailure) instead of retrying.
 */
export function createAPIKey(name: string): Promise<CreatedAPIKey> {
  // Trim mirrors the backend's own normalization so the wire payload is exactly
  // the panel-validated value.
  return apiRequest<CreatedAPIKey>(API_KEY_API_PATH, { method: "POST", body: JSON.stringify({ name: name.trim() }) }, getStoredToken());
}

/** `DELETE /api/v1/api-keys/{id}` — 204 on success. */
export function revokeAPIKey(id: string): Promise<void> {
  return apiRequest<void>(apiKeyPath(id), { method: "DELETE" }, getStoredToken());
}

/**
 * True when the create request never received an HTTP response (network
 * timeout/abort). The outcome is unknown: the key may or may not exist, and
 * the secret was definitely not received. HTTP-status failures are NOT
 * ambiguous — the server answered and rejected the request.
 */
export function isAmbiguousCreateFailure(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NETWORK" && error.status === 0;
}
