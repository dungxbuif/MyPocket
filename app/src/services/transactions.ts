import { apiRequest, ApiError } from "./api";
import { getStoredToken } from "./auth";
import type { AdjustmentDirection } from "./transactionLogic";

export { categoryAppliesToTransaction, signedTransactionAmount } from "./transactionLogic";

export type TransactionType = "income" | "expense";

export type Transaction = {
  id: string;
  owner_id: string;
  wallet_id: string;
  category_id?: string | null;
  jar_id?: string | null;
  jar_name?: string;
  type: TransactionType | "adjustment";
  amount: number;
  adjustment_direction?: AdjustmentDirection | null;
  credit_kind?: "purchase" | "refund" | "fee" | "interest" | "payment" | null;
  credit_payment_id?: string | null;
  travel_event_id?: string | null;
  occurred_at: string;
  note?: string | null;
  included_in_reports: boolean;
  transfer_id?: string | null;
  created_at: string;
  updated_at: string;
};

export type TransactionInput = {
  wallet_id: string;
  category_id?: string;
  jar_id?: string | null;
  type: TransactionType;
  amount: number;
  occurred_at: string;
  note?: string;
  included_in_reports: boolean;
  travel_event_id?: string | null;
};

export type TransferInput = {
  source_wallet_id: string;
  destination_wallet_id: string;
  amount: number;
  occurred_at: string;
  note?: string;
};

export type AdjustmentInput = {
  wallet_id: string;
  amount: number;
  direction: AdjustmentDirection;
  occurred_at?: string;
  note?: string;
};

export type BulkDeleteInput = { transaction_ids: string[] };

/**
 * One create draft keeps one retry identity. `body` is the exact serialized
 * payload so an unchanged draft always reuses both key and bytes.
 */
export type TransactionCreateIntent = { key: string; body: string };

const TRANSACTION_API_PATH = "/api/v1/transactions";

function writeHeaders(idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  return headers;
}

function freshIdempotencyKey(): string {
  const source = typeof crypto !== "undefined" ? crypto : null;
  if (source && typeof source.randomUUID === "function") return source.randomUUID();
  // Secure-random RFC 4122 v4 fallback. Never use Math.random for a financial
  // replay identity: fail closed if the platform cannot supply secure bytes.
  if (!source || typeof source.getRandomValues !== "function") {
    throw new Error("Secure random UUID generation is unavailable; refusing to create a financial retry identity.");
  }
  const bytes = new Uint8Array(16);
  source.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Keeps the retry identity while the draft payload is identical and rotates it
 * when the form changes. This is online-only: no durable outbox is added.
 */
export function nextTransactionCreateIntent(current: TransactionCreateIntent | null, body: string): TransactionCreateIntent {
  if (current && current.body === body) return current;
  return { key: freshIdempotencyKey(), body };
}

/** A transport failure may have reached the server; retry the same intent. */
export function isAmbiguousTransactionError(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "NETWORK" || error.status === 0);
}

export function fetchTransactions(): Promise<Transaction[]> {
  return apiRequest<Transaction[]>(TRANSACTION_API_PATH, {}, getStoredToken());
}

export function createTransaction(input: TransactionInput, idempotencyKey?: string): Promise<Transaction> {
  return apiRequest<Transaction>(TRANSACTION_API_PATH, { method: "POST", headers: writeHeaders(idempotencyKey), body: JSON.stringify(input) }, getStoredToken());
}

export function updateTransaction(id: string, input: TransactionInput): Promise<Transaction> {
  return apiRequest<Transaction>(`${TRANSACTION_API_PATH}/${id}`, { method: "PATCH", body: JSON.stringify(input) }, getStoredToken());
}

export function deleteTransaction(id: string): Promise<void> {
  return apiRequest<void>(`${TRANSACTION_API_PATH}/${id}`, { method: "DELETE" }, getStoredToken());
}

export function createTransfer(input: TransferInput, idempotencyKey?: string): Promise<Transaction[]> {
  return apiRequest<Transaction[]>(`${TRANSACTION_API_PATH}/transfer`, { method: "POST", headers: writeHeaders(idempotencyKey), body: JSON.stringify(input) }, getStoredToken());
}

export function createAdjustment(input: AdjustmentInput): Promise<Transaction> {
  return apiRequest<Transaction>(`${TRANSACTION_API_PATH}/adjustment`, { method: "POST", body: JSON.stringify(input) }, getStoredToken());
}

export function deleteTransactions(input: BulkDeleteInput): Promise<void> {
  return apiRequest<void>(`${TRANSACTION_API_PATH}/bulk-delete`, { method: "POST", body: JSON.stringify(input) }, getStoredToken());
}
