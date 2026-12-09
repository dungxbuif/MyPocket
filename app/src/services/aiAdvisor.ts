import { apiRequest } from "./api";
import { APP_CONFIG } from "../config/app";
import { getStoredToken } from "./auth";
export { mergeAdvisorMessages } from "./advisorHistory";

export type AdvisorPart = { type: string; text?: string; data?: unknown };
export type AdvisorMessage = { id: string; conversation_id: string; seq: number; role: "user" | "assistant"; parts: AdvisorPart[]; created_at: string };
export type AdvisorRun = { id: string; conversation_id: string; status: string; generation: number; created_at: string; finished_at?: string };
export type AdvisorSubmit = { run_id: string; conversation_id: string; text: string; status: string };
export type AdvisorAsyncSubmit = { run_id: string; conversation_id: string; status: string };
export type AdvisorJarContext = { month: string; jar_id?: string };
export type AdvisorRunEvent = { v: number; run_id: string; seq: number; type: string; payload: unknown };
export type AdvisorCapabilities = { enabled: boolean; write: boolean; parts_version: number; tools: string[]; actions?: string[] };
export type AdvisorOverview = { view_kind: string; view: unknown; source: unknown; status: string };
export type AdvisorJarAssignmentResult = { transaction_id: string; jar_id?: string; status: string; detail?: string };
export type AdvisorJarAssignmentConfirm = {
  status: string;
  applied_count?: number;
  total_count?: number;
  results?: AdvisorJarAssignmentResult[];
  receipt?: { assignment_results?: AdvisorJarAssignmentResult[] };
};
export type AdvisorJarAssignmentReplaceInput = {
  conversation_id: string;
  generation: number;
  revision: number;
  patch: { assignments: { transaction_id: string; jar_id: string }[] };
};

const request = <T>(path: string, options: RequestInit = {}, token = getStoredToken()) => apiRequest<T>(`/api/v1/ai/advisor${path}`, { ...options }, token);

export function fetchAdvisorCapabilities(): Promise<AdvisorCapabilities> {
  return request<AdvisorCapabilities>("/capabilities");
}

export function submitAdvisorMessage(input: { client_request_id: string; text: string }): Promise<AdvisorSubmit> {
  return request<AdvisorSubmit>("/messages", { method: "POST", body: JSON.stringify(input) });
}

export function submitAdvisorMessageAsync(input: { client_request_id: string; text: string; jar_context?: AdvisorJarContext }, token = getStoredToken()): Promise<AdvisorAsyncSubmit> {
  return request<AdvisorAsyncSubmit>("/messages/async", { method: "POST", body: JSON.stringify(input) }, token);
}

async function readAdvisorRunEvents(runID: string, afterSeq: number, signal: AbortSignal): Promise<AdvisorRunEvent[]> {
  const query = afterSeq > 0 ? `?after_seq=${encodeURIComponent(afterSeq)}` : "";
  const headers = new Headers({ Accept: "text/event-stream" });
  const token = getStoredToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${APP_CONFIG.API_BASE_URL}/api/v1/ai/advisor/runs/${encodeURIComponent(runID)}/events${query}`, { headers, credentials: "include", signal });
  if (!response.ok) throw new Error("Không thể kết nối luồng sự kiện trợ lý");
  if (!response.body) return [];

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: AdvisorRunEvent[] = [];
  const consume = (block: string): void => {
    const data = block.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!data) return;
    try {
      const parsed = JSON.parse(data) as AdvisorRunEvent;
      if (typeof parsed.seq === "number" && typeof parsed.type === "string") events.push(parsed);
    } catch {
      // Ignore a malformed event; persisted messages remain the source of truth.
    }
  };
  for (;;) {
    const next = await reader.read();
    buffer += decoder.decode(next.value ?? new Uint8Array(), { stream: !next.done });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      consume(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
    }
    if (next.done) {
      if (buffer.trim()) consume(buffer);
      break;
    }
  }
  return events.sort((left, right) => left.seq - right.seq);
}

export async function followAdvisorRun(runID: string, onEvent: (event: AdvisorRunEvent) => void, signal: AbortSignal): Promise<void> {
  let afterSeq = 0;
  const deadline = Date.now() + 240_000;
  for (;;) {
    if (signal.aborted) return;
    if (Date.now() >= deadline) throw new Error("Trợ lý mất quá nhiều thời gian để phản hồi");
    const events = await readAdvisorRunEvents(runID, afterSeq, signal);
    if (events.length === 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = globalThis.setTimeout(resolve, 500);
        signal.addEventListener("abort", () => { globalThis.clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      });
      continue;
    }
    for (const event of events) {
      afterSeq = Math.max(afterSeq, event.seq);
      onEvent(event);
      if (["run.completed", "run.failed", "run.cancelled", "run.interrupted", "run.purged"].includes(event.type)) return;
    }
  }
}

export function fetchAdvisorOverview(month?: string): Promise<AdvisorOverview> {
  const suffix = month ? `?month=${encodeURIComponent(month)}` : "";
  return request<AdvisorOverview>(`/overview${suffix}`);
}

export function fetchAdvisorMessages(conversationId: string, beforeSeq?: number): Promise<AdvisorMessage[]> {
  const before = beforeSeq && beforeSeq > 0 ? `&before_seq=${encodeURIComponent(beforeSeq)}` : "";
  return request<AdvisorMessage[]>(`/conversation/messages?conversation_id=${encodeURIComponent(conversationId)}${before}`).then(messages => [...messages].sort((left, right) => left.seq - right.seq));
}

export function fetchAdvisorRun(id: string): Promise<AdvisorRun> {
  return request<AdvisorRun>(`/runs/${encodeURIComponent(id)}`);
}

export function cancelAdvisorRun(id: string): Promise<null> {
  return request<null>(`/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

/** Replace only the editable fields of a persisted proposal. The returned view
 *  (or its top-level action_id) is the only identity that may be confirmed next.
 *  `token` must be the session captured when the action started: the caller has
 *  already fenced the owner, and the request must never borrow a newer token. */
export function replaceAdvisorAction(actionID: string, input: AdvisorJarAssignmentReplaceInput, token: string): Promise<unknown> {
  return request<unknown>(`/actions/${encodeURIComponent(actionID)}/replace`, { method: "PATCH", body: JSON.stringify(input) }, token);
}

/** Confirm a persisted proposal. A first call returns per-row results; a replay
 *  returns the stored receipt, so callers must accept both shapes. `token` must
 *  be the same session captured before the first action request. */
export function confirmAdvisorAction(actionID: string, input: { conversation_id: string; generation: number }, token: string): Promise<AdvisorJarAssignmentConfirm> {
  return request<AdvisorJarAssignmentConfirm>(`/actions/${encodeURIComponent(actionID)}/confirm`, { method: "POST", body: JSON.stringify(input) }, token);
}
