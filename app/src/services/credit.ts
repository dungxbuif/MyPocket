import { apiRequest, ApiError } from "./api";
import { getStoredToken } from "./auth";
import type { Transaction } from "./transactions";

export type CreditKind = "purchase" | "refund" | "fee" | "interest";
export type CreditEntryInput = { kind: CreditKind; category_id?: string; amount: number; occurred_at?: string; note?: string };
export type CreditPaymentInput = { source_wallet_id: string; amount: number; occurred_at?: string; note?: string };
export type CreditStatement = { wallet_id: string; credit_limit: number; balance: number; available_credit: number; last_statement_balance?: number | null; statement_day?: number | null; payment_due_day?: number | null; amount_due: number; payment_status: "not_configured" | "due" | "partial" | "paid" | "overdue"; payment_due_at?: string | null; items: Transaction[] };

export type CreditEntryDraft = Omit<CreditEntryInput, "occurred_at">;
export type CreditPaymentDraft = Omit<CreditPaymentInput, "occurred_at">;
export type CreditCreateDraft =
  | { action: "entry"; input: CreditEntryDraft }
  | { action: "payment"; input: CreditPaymentDraft };

export type CreditCreateIntent = {
  key: string;
  /** Frozen per intent so a retry sends the exact same payload bytes. */
  occurred_at: string;
  draft: CreditCreateDraft;
};

const CREDIT_API_PATH = "/api/v1/credit";

function path(walletID: string, suffix: string) {
  return `${CREDIT_API_PATH}/wallets/${encodeURIComponent(walletID)}/${suffix}`;
}

function writeHeaders(idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  return headers;
}

export function fetchCreditStatement(walletID: string, from?: string, to?: string): Promise<CreditStatement> {
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const query = params.toString();
  return apiRequest<CreditStatement>(`${path(walletID, "statement")}${query ? `?${query}` : ""}`, {}, getStoredToken());
}

/** Same key + unchanged payload replays server-side instead of writing twice. */
export function createCreditEntry(walletID: string, input: CreditEntryInput, idempotencyKey?: string): Promise<Transaction> {
  return apiRequest<Transaction>(path(walletID, "entries"), { method: "POST", headers: writeHeaders(idempotencyKey), body: JSON.stringify(input) }, getStoredToken());
}

/** The server creates both legs; a replay returns the original pair. */
export function createCreditPayment(walletID: string, input: CreditPaymentInput, idempotencyKey?: string): Promise<Transaction[]> {
  return apiRequest<Transaction[]>(path(walletID, "payments"), { method: "POST", headers: writeHeaders(idempotencyKey), body: JSON.stringify(input) }, getStoredToken());
}

/** Removes one credit entry; a payment is removed with both of its legs. */
export function deleteCreditEntry(walletID: string, transactionID: string): Promise<void> {
  return apiRequest<void>(path(walletID, `entries/${encodeURIComponent(transactionID)}`), { method: "DELETE" }, getStoredToken());
}

/** A transport failure may have reached the server; retry the same intent. */
export function isAmbiguousCreditError(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "NETWORK" || error.status === 0);
}

function canonicalDraft(draft: CreditCreateDraft): Record<string, unknown> {
  const note = draft.input.note?.trim() ?? "";
  if (draft.action === "entry") {
    return { action: draft.action, kind: draft.input.kind, category_id: draft.input.category_id ?? "", amount: draft.input.amount, note };
  }
  return { action: draft.action, source_wallet_id: draft.input.source_wallet_id, amount: draft.input.amount, note };
}

function freshCreditKey(): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `credit-${random}`;
}

/**
 * Keeps the retry identity while the draft is unchanged. Changing kind,
 * category, source wallet, amount or note (after trim) mints a new key and a
 * new occurred_at, so a deliberate edit cannot replay the previous write.
 */
export function nextCreditCreateIntent(current: CreditCreateIntent | null, draft: CreditCreateDraft): CreditCreateIntent {
  if (current && JSON.stringify(canonicalDraft(current.draft)) === JSON.stringify(canonicalDraft(draft))) return current;
  return { key: freshCreditKey(), occurred_at: new Date().toISOString(), draft };
}
