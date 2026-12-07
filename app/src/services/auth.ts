import { API_ROUTES, APP_ROUTES, STORAGE_KEYS } from "../config/app";
import { DEFAULT_ACCOUNT_TIMEZONE, resolveClientTimezone } from "./accountTime";
import { apiRequest } from "./api";
import { purgeAllOwnerScopes, purgeOwnerScope } from "./ownerScopedStorage";

export type UserProfile = {
  id: string;
  name: string;
  email: string;
  timezone: string;
  timezone_confirmed: boolean;
  created_at: string;
};

export type LoginOutput = {
  token: string;
  expires_at: string;
  refresh_token: string;
  refresh_expires_at: string;
  user: UserProfile;
};

export type HomeOutput = {
  greeting: string;
  stats: {
    wallet_count: number;
    notes_count: number;
  };
  notice: string;
};

export type AuthSession = {
  token: string;
  user: UserProfile;
  expiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
};

function readRawSession(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.AUTH_SESSION);
  } catch {
    return null;
  }
}

function removeRawSession(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.AUTH_SESSION);
  } catch {
    // Private mode can reject storage access; there is nothing else to clear.
  }
}

/**
 * The stored session is the login bootstrap and therefore cannot itself be
 * owner-namespaced (the owner id is only known by reading it). Its token shape
 * and key stay unchanged; the owner-scoped namespaces are derived from it.
 */
export function readSession(): AuthSession | null {
  const raw = readRawSession();
  if (raw === null) {
    return null;
  }
  let parsed: Partial<AuthSession> | null = null;
  try {
    parsed = JSON.parse(raw) as Partial<AuthSession>;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed.token !== "string" || typeof parsed.user?.id !== "string" || !parsed.user.id) {
    // Malformed session: the previous owner is unknown, so no owner-scoped
    // value may remain readable for the next login. Purge, then re-login.
    removeRawSession();
    purgeAllOwnerScopes();
    return null;
  }
  return {
    token: parsed.token,
    user: parsed.user as UserProfile,
    expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : "",
    refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : "",
    refreshExpiresAt: typeof parsed.refreshExpiresAt === "string" ? parsed.refreshExpiresAt : "",
  };
}

export function writeSession(session: AuthSession): void {
  const previousOwnerID = readSession()?.user.id ?? "";
  if (previousOwnerID && previousOwnerID !== session.user.id) {
    // Account switch without an explicit logout: drop the previous owner's
    // assistant pointers/caches before the new identity is persisted.
    purgeOwnerScope(previousOwnerID);
  } else if (!previousOwnerID) {
    // No trustworthy previous identity (first login, externally cleared
    // session, or corrupt session already purged): orphaned scopes cannot be
    // attributed safely, so start the new login clean.
    purgeAllOwnerScopes();
  }
  try {
    localStorage.setItem(STORAGE_KEYS.AUTH_SESSION, JSON.stringify(session));
  } catch {
    // Storage unavailable: keep the caller's in-memory login working.
  }
}

export function clearSession(): void {
  removeRawSession();
  // Logout is the hard isolation boundary: every owner namespace and legacy
  // assistant pointer is removed so no other account can read it.
  purgeAllOwnerScopes();
}

export function getStoredToken(): string {
  return readSession()?.token ?? "";
}

export function isAuthCallbackPath(pathname: string): boolean {
  return pathname === APP_ROUTES.AUTH_CALLBACK_PATH || pathname === API_ROUTES.GOOGLE_CALLBACK;
}

export async function startGoogleLogin(): Promise<LoginOutput | null> {
  const data = await apiRequest<unknown>(API_ROUTES.START_GOOGLE_AUTH, {
    method: "GET",
  });
  if (!data || typeof data !== "object") return null;
  const candidate = data as Partial<LoginOutput>;
  if (typeof candidate.token !== "string" || typeof candidate.user?.email !== "string") {
    return null;
  }
  return {
    token: candidate.token,
    expires_at: typeof candidate.expires_at === "string" ? candidate.expires_at : "",
    refresh_token: typeof candidate.refresh_token === "string" ? candidate.refresh_token : "",
    refresh_expires_at: typeof candidate.refresh_expires_at === "string" ? candidate.refresh_expires_at : "",
    user: {
      id: String(candidate.user.id ?? ""),
      name: String(candidate.user.name ?? ""),
      email: candidate.user.email,
      timezone: resolveClientTimezone(String(candidate.user.timezone ?? "")),
      timezone_confirmed: Boolean(candidate.user.timezone_confirmed),
      created_at: String(candidate.user.created_at ?? ""),
    },
  };
}

export async function loginWithGoogleCode(code: string): Promise<LoginOutput> {
  const url = `${API_ROUTES.GOOGLE_CALLBACK}?code=${encodeURIComponent(code)}`;
  return apiRequest<LoginOutput>(url, {
    method: "GET",
  });
}

/**
 * Email/password login used by the web compatibility gate and native clients.
 * The backend owns password policy and session rotation; the browser only
 * forwards the credentials over the current origin and receives LoginOutput.
 */
export async function loginWithPassword(email: string, password: string): Promise<LoginOutput> {
  return apiRequest<LoginOutput>(API_ROUTES.LOGIN, {
    method: "POST",
    body: JSON.stringify({ email: email.trim(), password }),
  });
}

export async function loginWithGoogleFixture(query: URLSearchParams): Promise<LoginOutput> {
  const subject = query.get("subject")?.trim() ?? "";
  const email = query.get("email")?.trim() ?? "";
  const emailVerified = query.get("email_verified")?.trim() ?? "true";
  const name = query.get("name")?.trim() ?? "";
  const avatarURL = query.get("avatar_url")?.trim() ?? "";

  if (!subject || !email) {
    throw new Error("Thiếu dữ liệu callback cho login giả lập");
  }

  const url = `${API_ROUTES.GOOGLE_CALLBACK}?subject=${encodeURIComponent(subject)}&email=${encodeURIComponent(email)}&email_verified=${encodeURIComponent(emailVerified)}&name=${encodeURIComponent(name)}&avatar_url=${encodeURIComponent(avatarURL)}`;
  return apiRequest<LoginOutput>(url, {
    method: "GET",
  });
}

export function extractFixtureLoginFromQueryParams(query: URLSearchParams): LoginOutput | null {
  const token = query.get("token")?.trim() ?? "";
  if (!token) return null;

  const user: UserProfile = {
    id: query.get("user_id")?.trim() ?? query.get("id")?.trim() ?? "",
    name: query.get("name")?.trim() ?? "",
    email: query.get("email")?.trim() ?? "",
    timezone: DEFAULT_ACCOUNT_TIMEZONE,
    timezone_confirmed: false,
    created_at: query.get("created_at")?.trim() ?? "",
  };

  if (!user.id || !user.email) {
    return null;
  }

  return {
    token,
    expires_at: query.get("expires_at")?.trim() ?? "",
    refresh_token: query.get("refresh_token")?.trim() ?? "",
    refresh_expires_at: query.get("refresh_expires_at")?.trim() ?? "",
    user,
  };
}

export async function fetchProfile(token?: string): Promise<UserProfile> {
  return apiRequest<UserProfile>(API_ROUTES.PROFILE, {}, token);
}

export async function updateAccountTimezone(timezone: string, initializeOnly = false, token?: string): Promise<UserProfile> {
  return apiRequest<UserProfile>(API_ROUTES.PROFILE, {
    method: "PATCH",
    body: JSON.stringify({ timezone, initialize_only: initializeOnly }),
  }, token);
}

export async function initializeAccountTimezone(profile: UserProfile, token: string): Promise<UserProfile> {
  if (profile.timezone_confirmed) return profile;
  const browserTimezone = resolveClientTimezone(profile.timezone);
  try {
    return await updateAccountTimezone(browserTimezone, true, token);
  } catch {
    return profile;
  }
}

export async function fetchHome(token?: string): Promise<HomeOutput> {
  return apiRequest<HomeOutput>(API_ROUTES.HOME, {}, token);
}
