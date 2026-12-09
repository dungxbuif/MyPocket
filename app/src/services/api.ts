import { API_ROUTES, APP_CONFIG, STORAGE_KEYS } from "../config/app";

export type ApiErrorCode = "NETWORK" | "HTTP_ERROR" | "INVALID_RESPONSE" | "UNAUTHORIZED";

export class ApiError extends Error {
  public readonly code: ApiErrorCode;
  public readonly status: number;
  public readonly payload: unknown;

  constructor(code: ApiErrorCode, status: number, message: string, payload: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.payload = payload;
  }
}

export type ApiResult<T> = T;

function buildHeaders(options: RequestInit, token?: string): Headers {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const method = options.method?.toUpperCase() ?? "GET";
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  if (method !== "GET" && method !== "HEAD" && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return headers;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const url = `${APP_CONFIG.API_BASE_URL}${path}`;
  const headers = buildHeaders(options, token);
  let authToken = token;
  // Session binding: capture which stored session this request belongs to at
  // request start so a later refresh or retry can never cross into a session
  // that replaced it (owner switch, logout or token rotation) while in flight.
  const sessionRefreshToken = authToken ? boundSessionRefreshToken(authToken) : "";

  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
      credentials: "include",
      redirect: "follow",
    });
  } catch (error) {
    throw new ApiError("NETWORK", 0, error instanceof Error ? error.message : "Lỗi kết nối", null);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json") || contentType.includes("application/problem+json");
  const rawText = await response.text();
  const body = isJson ? parseJsonResponse(rawText) : rawText;

  // Refresh only while the bound session lineage is still the current one;
  // never refresh or retry a request under another session.
  if (
    !response.ok &&
    response.status === 401 &&
    path !== API_ROUTES.REFRESH &&
    sessionRefreshToken &&
    isSessionLineageCurrent(sessionRefreshToken)
  ) {
    const refreshed = await refreshSessionAccessToken(sessionRefreshToken);
    if (refreshed && isSessionLineageCurrent(refreshed.refreshToken)) {
      authToken = refreshed.token;
      headers.set("Authorization", `Bearer ${refreshed.token}`);
      response = await fetch(url, { ...options, headers, credentials: "include", redirect: "follow" });
      const retryContentType = response.headers.get("content-type") ?? "";
      const retryIsJson = retryContentType.includes("application/json") || retryContentType.includes("application/problem+json");
      const retryRawText = await response.text();
      const retryBody = retryIsJson ? parseJsonResponse(retryRawText) : retryRawText;
      if (response.ok) return unwrapResponse<T>(retryBody, retryRawText, retryIsJson);
      return throwApiError(response, retryBody);
    }
  }

  if (!response.ok) {
    if (response.status === 401) {
      throw new ApiError("UNAUTHORIZED", response.status, extractErrorMessage(body), body);
    }
    throw new ApiError("HTTP_ERROR", response.status, extractErrorMessage(body), body);
  }

  return unwrapResponse<T>(body, rawText, isJson);
}

/**
 * Authenticated request that returns the raw `Response` so a streaming endpoint
 * keeps its body untouched. It shares the same bound-refresh-token lineage and
 * one-retry rule as `apiRequest`, but only inspects the status before the body
 * is consumed: a partially read stream is never retried.
 */
export async function apiRequestRaw(path: string, options: RequestInit = {}, token?: string): Promise<Response> {
  const url = `${APP_CONFIG.API_BASE_URL}${path}`;
  const headers = buildHeaders(options, token);
  const sessionRefreshToken = token ? boundSessionRefreshToken(token) : "";

  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
      credentials: "include",
      redirect: "follow",
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("NETWORK", 0, error instanceof Error ? error.message : "Lỗi kết nối", null);
  }

  // Only a pre-body 401 is eligible: no reader has consumed this response, so
  // discarding it and retrying once cannot duplicate or truncate a stream.
  if (
    !response.ok &&
    response.status === 401 &&
    path !== API_ROUTES.REFRESH &&
    sessionRefreshToken &&
    isSessionLineageCurrent(sessionRefreshToken)
  ) {
    const refreshed = await refreshSessionAccessToken(sessionRefreshToken);
    if (refreshed && isSessionLineageCurrent(refreshed.refreshToken)) {
      void response.body?.cancel().catch(() => undefined);
      headers.set("Authorization", `Bearer ${refreshed.token}`);
      response = await fetch(url, { ...options, headers, credentials: "include", redirect: "follow" });
    }
  }

  return response;
}

function unwrapResponse<T>(body: unknown, rawText: string, isJson: boolean): T {
  if (!isJson) return (rawText.length === 0 ? null : rawText) as T;
  if (body === null) throw new ApiError("INVALID_RESPONSE", 200, "Phản hồi JSON không hợp lệ", body);
  if (typeof body === "object" && body !== null && "data" in body) return (body as { data: T }).data;
  return body as T;
}

function throwApiError(response: Response, body: unknown): never {
  const code: ApiErrorCode = response.status === 401 ? "UNAUTHORIZED" : "HTTP_ERROR";
  throw new ApiError(code, response.status, extractErrorMessage(body), body);
}

type RefreshedSessionLineage = { token: string; refreshToken: string };

const refreshPromisesByLineage = new Map<string, Promise<RefreshedSessionLineage | null>>();

function readStoredSession(): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.AUTH_SESSION);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Bind a request Bearer to the stored session it belongs to; empty when the request carries
 *  no session token (API keys, login flows) or the stored session does not match it. */
function boundSessionRefreshToken(accessToken: string): string {
  const session = readStoredSession();
  if (!session || session.token !== accessToken) return "";
  return typeof session.refreshToken === "string" && session.refreshToken ? session.refreshToken : "";
}

/** True only while the given refresh token is still the one in the current stored session. */
function isSessionLineageCurrent(refreshToken: string): boolean {
  const session = readStoredSession();
  return !!session && session.refreshToken === refreshToken;
}

function refreshSessionAccessToken(refreshToken: string): Promise<RefreshedSessionLineage | null> {
  const inFlight = refreshPromisesByLineage.get(refreshToken);
  if (inFlight) return inFlight;
  const pending = performRefreshAccessToken(refreshToken);
  refreshPromisesByLineage.set(refreshToken, pending);
  void pending.finally(() => {
    if (refreshPromisesByLineage.get(refreshToken) === pending) {
      refreshPromisesByLineage.delete(refreshToken);
    }
  });
  return pending;
}

async function performRefreshAccessToken(refreshToken: string): Promise<RefreshedSessionLineage | null> {
  if (!refreshToken) return null;
  try {
    const response = await fetch(`${APP_CONFIG.API_BASE_URL}${API_ROUTES.REFRESH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("json") ? parseJsonResponse(await response.text()) : null;
    if (!response.ok || !payload || typeof payload !== "object" || !("data" in payload)) return null;
    const next = (payload as { data: Record<string, unknown> }).data;
    if (typeof next.token !== "string" || typeof next.refresh_token !== "string") return null;
    // The owner may have switched, logged out or had the session rotated while
    // the refresh was in flight; never persist over a session that replaced
    // the requesting one.
    if (!isSessionLineageCurrent(refreshToken)) return null;
    const stored = readStoredSession() ?? {};
    localStorage.setItem(STORAGE_KEYS.AUTH_SESSION, JSON.stringify({
      ...stored,
      token: next.token,
      expiresAt: typeof next.expires_at === "string" ? next.expires_at : stored.expiresAt,
      refreshToken: next.refresh_token,
      refreshExpiresAt: typeof next.refresh_expires_at === "string" ? next.refresh_expires_at : stored.refreshExpiresAt,
    }));
    return { token: next.token, refreshToken: next.refresh_token };
  } catch {
    return null;
  }
}

function parseJsonResponse(input: string): unknown {
  if (!input) return null;
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function extractErrorMessage(payload: unknown): string {
  if (!payload) {
    return "Yêu cầu API thất bại";
  }
  if (typeof payload === "object" && payload !== null && "error" in payload) {
    const maybeMessage = (payload as Record<string, unknown>).error;
    if (typeof maybeMessage === "string") {
      return maybeMessage;
    }
  }
  if (typeof payload === "object" && payload !== null && "detail" in payload) {
    const detail = (payload as Record<string, unknown>).detail;
    if (typeof detail === "string") return detail;
  }
  if (typeof payload === "string") return payload;
  return "Yêu cầu API thất bại";
}
