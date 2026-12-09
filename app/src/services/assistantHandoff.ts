import { readSession } from "./auth";
import { isMonthKey } from "./monthJarLogic";

/** Owner-scoped Hũ -> Trợ lý handoff identity. Only the month and stable jar id
 *  travel in the URL; every fact is reloaded by the server from that identity. */
export type AssistantHandoff = { month: string; jarID: string };

export type AssistantHandoffSearch = { month?: unknown; jar_id?: unknown };

const SESSION_HANDOFF_KEY = "mypocket.assistant.handoff.v1";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isJarIdentity(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

/** A direct URL can propose any search value; only a well-formed month plus a
 *  stable jar UUID is ever considered, everything else is ignored. */
export function parseAssistantHandoff(search: AssistantHandoffSearch): AssistantHandoff | null {
  const month = typeof search.month === "string" ? search.month.trim() : "";
  const jarID = typeof search.jar_id === "string" ? search.jar_id.trim() : "";
  if (!isMonthKey(month) || !isJarIdentity(jarID)) return null;
  return { month, jarID };
}

export function assistantHandoffPrompt(): string {
  return "Gợi ý hũ cho các khoản chi chưa phân bổ trong tháng này.";
}

export function assistantHandoffIndicator(handoff: AssistantHandoff, masked: boolean, jarName: string | null): string {
  if (masked) return "Đã chọn ngữ cảnh Hũ cho Trợ lý. Nội dung chi tiết được ẩn.";
  const [year, month] = handoff.month.split("-");
  return `Gán hũ · ${jarName ?? "hũ đã chọn"} · ${month}/${year}`;
}

function readBinding(): Record<string, unknown> | null {
  try {
    const raw = sessionStorage.getItem(SESSION_HANDOFF_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function sessionLineage(): { ownerID: string; token: string; refreshToken: string } | null {
  const session = readSession();
  if (!session || !session.user.id || !session.token) return null;
  return { ownerID: session.user.id, token: session.token, refreshToken: session.refreshToken };
}

/** Bind the handoff to the exact owner plus access/refresh token lineage that
 *  created it. A different account, a logout, or a same-owner re-login cannot
 *  reuse the stored handoff. */
export function rememberAssistantHandoff(handoff: AssistantHandoff): boolean {
  const lineage = sessionLineage();
  if (!lineage) return false;
  try {
    sessionStorage.setItem(SESSION_HANDOFF_KEY, JSON.stringify({ ...lineage, month: handoff.month, jarID: handoff.jarID }));
    return true;
  } catch {
    return false;
  }
}

/** Return the URL handoff only when it matches the stored owner/session binding
 *  and the current session lineage. */
export function readBoundAssistantHandoff(handoff: AssistantHandoff | null): AssistantHandoff | null {
  if (!handoff) return null;
  const lineage = sessionLineage();
  const binding = readBinding();
  if (!lineage || !binding) return null;
  const matches = binding.ownerID === lineage.ownerID
    && binding.token === lineage.token
    && binding.refreshToken === lineage.refreshToken
    && binding.month === handoff.month
    && binding.jarID === handoff.jarID;
  return matches ? handoff : null;
}

export function clearAssistantHandoffBinding(): void {
  try {
    sessionStorage.removeItem(SESSION_HANDOFF_KEY);
  } catch {
    // Storage can reject access; the binding is only an optimization fence, and
    // every read still compares the live session lineage.
  }
}
