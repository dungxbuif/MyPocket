import { ApiError, apiRequest, apiRequestRaw } from "./api";
import { getStoredToken, readSession } from "./auth";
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

/** A client-only login-instance fence captured when an Advisor run is submitted. */
export type AdvisorSessionFence = { ownerID: string; sessionInstanceID: string };

/** Capture the current owner + login instance. Access-token rotation keeps the
 *  same instance; a new login (even same owner) or logout ends it. */
export function captureAdvisorSessionFence(): AdvisorSessionFence | null {
  const session = readSession();
  if (!session || !session.user.id || !session.token || !session.sessionInstanceID) return null;
  return { ownerID: session.user.id, sessionInstanceID: session.sessionInstanceID };
}

/** Return the current token only while it still belongs to the captured login
 *  instance. A rotated token from the same instance is returned; a replacement
 *  login, logout or owner switch returns null so the old run stops. */
function currentTokenForFence(fence: AdvisorSessionFence): string | null {
  const session = readSession();
  if (!session || !session.token) return null;
  if (session.user.id !== fence.ownerID || session.sessionInstanceID !== fence.sessionInstanceID) return null;
  return session.token;
}

async function readAdvisorRunEvents(runID: string, afterSeq: number, signal: AbortSignal, fence: AdvisorSessionFence): Promise<AdvisorRunEvent[] | null> {
  const query = afterSeq > 0 ? `?after_seq=${encodeURIComponent(afterSeq)}` : "";
  const token = currentTokenForFence(fence);
  if (token === null) return null;
  const headers = new Headers({ Accept: "text/event-stream" });
  const response = await apiRequestRaw(`/api/v1/ai/advisor/runs/${encodeURIComponent(runID)}/events${query}`, { headers, signal }, token);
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

const TERMINAL_RUN_EVENTS = new Set(["run.completed", "run.failed", "run.cancelled", "run.interrupted", "run.purged"]);

export async function followAdvisorRun(
  runID: string,
  onEvent: (event: AdvisorRunEvent) => void,
  signal: AbortSignal,
  fence: AdvisorSessionFence | null = captureAdvisorSessionFence(),
): Promise<void> {
  // No trustworthy login instance means there is no run to follow.
  if (!fence) return;
  let afterSeq = 0;
  const deadline = Date.now() + 240_000;
  for (;;) {
    if (signal.aborted) return;
    if (Date.now() >= deadline) throw new Error("Trợ lý mất quá nhiều thời gian để phản hồi");
    if (currentTokenForFence(fence) === null) return;
    let events: AdvisorRunEvent[] | null;
    try {
      events = await readAdvisorRunEvents(runID, afterSeq, signal, fence);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      // A boundary that landed while the poll was in flight stops the run
      // instead of surfacing the replaced session's error.
      if (currentTokenForFence(fence) === null) return;
      throw error;
    }
    if (events === null) return;
    if (events.length === 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = globalThis.setTimeout(resolve, 500);
        signal.addEventListener("abort", () => { globalThis.clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      });
      continue;
    }
    for (const event of events) {
      // Re-check before delivery: a replacement login or logout that happened
      // while the body was read must not display this run's content.
      if (currentTokenForFence(fence) === null) return;
      afterSeq = Math.max(afterSeq, event.seq);
      onEvent(event);
      if (TERMINAL_RUN_EVENTS.has(event.type)) return;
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

/** A confirm result that preserves the observed HTTP status. Delete success is
 *  proven only by the actual 204, so an empty 2xx body alone is never proof. */
export type AdvisorConfirmObserved = { httpStatus: number; body: unknown };

function advisorErrorMessage(payload: unknown): string {
  if (payload !== null && typeof payload === "object") {
    const candidate = payload as Record<string, unknown>;
    for (const key of ["error", "detail", "title"]) {
      const value = candidate[key];
      if (typeof value === "string" && value.trim()) return value;
    }
  }
  return "Không thể xác nhận đề xuất.";
}

/** Confirm a persisted proposal while preserving the observed HTTP status and
 *  the raw 2xx body (null when the response has none, e.g. a 204). A first
 *  dispatch reuses an ordinary domain handler, so its body is that handler's
 *  resource, not an action status. The request shares the bound-session
 *  refresh lineage of `apiRequest`: a 401 may refresh and retry once only
 *  while the captured session is still current, and the returned status is
 *  always the one actually observed on the final response. */
export async function confirmAdvisorActionObserved(actionID: string, input: { conversation_id: string; generation: number }, token: string): Promise<AdvisorConfirmObserved> {
  const response = await apiRequestRaw(`/api/v1/ai/advisor/actions/${encodeURIComponent(actionID)}/confirm`, { method: "POST", body: JSON.stringify(input) }, token);
  const contentType = response.headers.get("content-type") ?? "";
  const rawText = await response.text();
  let body: unknown = null;
  if (rawText && contentType.includes("json")) {
    try {
      body = JSON.parse(rawText);
    } catch {
      body = null;
    }
    if (body !== null && typeof body === "object" && "data" in (body as Record<string, unknown>)) {
      body = (body as { data: unknown }).data ?? null;
    }
  }
  if (!response.ok) {
    const code = response.status === 401 ? "UNAUTHORIZED" : "HTTP_ERROR";
    throw new ApiError(code, response.status, advisorErrorMessage(body), body);
  }
  return { httpStatus: response.status, body };
}
