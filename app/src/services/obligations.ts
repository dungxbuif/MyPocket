import { apiRequest, ApiError } from "./api";
import { getStoredToken } from "./auth";
import { createTransaction, type Transaction, type TransactionType } from "./transactions";

/**
 * Owner-scoped obligations client mirroring the native FinanceAPI obligation
 * methods and the Go handler contract in
 * backend/internal/controller/http/obligation_handler.go.
 */

export type ObligationDirection = "borrowed" | "lent";

export type Obligation = {
  id: string;
  owner_id: string;
  direction: ObligationDirection;
  principal_amount: number;
  counterparty: string;
  due_on: string;
  note?: string | null;
  version: number;
  repaid_amount: number;
  remaining_amount: number;
  /** Read-only projection of transactions already linked as repayments. */
  repayment_transaction_ids?: string[];
};

export type ObligationInput = {
  direction: ObligationDirection;
  principal_amount: number;
  counterparty: string;
  due_on: string;
  note?: string | null;
};

export type ObligationUpdateInput = ObligationInput & { expected_version: number };

export type ObligationRepaymentDraft = {
  wallet_id: string;
  category_id: string;
  amount: number;
  occurred_at: string;
  note?: string;
};

export const OBLIGATION_API_PATH = "/api/v1/obligations";
/** Matches backend entity.MaxSafeMoneyAmount for client-side pre-write checks. */
export const MAX_SAFE_OBLIGATION_AMOUNT = 9007199254740991;

export function obligationPath(id: string): string {
  return `${OBLIGATION_API_PATH}/${encodeURIComponent(id)}`;
}

export function obligationRepaymentPath(obligationID: string, transactionID: string): string {
  return `${obligationPath(obligationID)}/repayments/${encodeURIComponent(transactionID)}`;
}

export function fetchObligations(archived = false): Promise<Obligation[]> {
  return apiRequest<Obligation[]>(archived ? `${OBLIGATION_API_PATH}?archived=true` : OBLIGATION_API_PATH, {}, getStoredToken());
}

/**
 * Create with a stable retry identity. The same key + unchanged payload makes
 * the server replay the original create instead of recording a second debt.
 */
export function createObligation(input: ObligationInput, idempotencyKey?: string): Promise<Obligation> {
  const headers: Record<string, string> = {};
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  return apiRequest<Obligation>(OBLIGATION_API_PATH, { method: "POST", headers, body: JSON.stringify(input) }, getStoredToken());
}

export function updateObligation(id: string, input: ObligationUpdateInput): Promise<Obligation> {
  return apiRequest<Obligation>(obligationPath(id), { method: "PATCH", body: JSON.stringify(input) }, getStoredToken());
}

export function archiveObligation(id: string, expectedVersion: number): Promise<void> {
  return apiRequest<void>(`${obligationPath(id)}/archive`, { method: "POST", body: JSON.stringify({ expected_version: expectedVersion }) }, getStoredToken());
}

/** Links an existing transaction as principal repayment; never creates a wallet row. */
export function linkObligationRepayment(obligationID: string, transactionID: string, token?: string): Promise<Obligation> {
  return apiRequest<Obligation>(obligationRepaymentPath(obligationID, transactionID), { method: "POST" }, token ?? getStoredToken());
}

/** Removes the link only; the transaction stays in the ledger. */
export function unlinkObligationRepayment(obligationID: string, transactionID: string): Promise<Obligation> {
  return apiRequest<Obligation>(obligationRepaymentPath(obligationID, transactionID), { method: "DELETE" }, getStoredToken());
}

/**
 * `Ghi trả nợ` / `Ghi khoản được trả`: records exactly one ordinary
 * transaction, then links it. The create carries the caller's retained
 * `Idempotency-Key` so a retry after an ambiguous network timeout replays the
 * server's committed row instead of duplicating the wallet write. When the
 * link fails but the transaction was already created, the created transaction
 * is preserved so callers can retry the link alone without ever creating a
 * second wallet row.
 */
export type RecordObligationRepaymentOutcome =
  | { status: "linked"; obligation: Obligation }
  | { status: "transaction_created"; transaction: Transaction };

export async function recordObligationRepayment(
  obligation: Pick<Obligation, "id" | "direction">,
  input: ObligationRepaymentDraft,
  idempotencyKey?: string,
): Promise<RecordObligationRepaymentOutcome> {
  // One repayment operation owns one session: capture the owner token once so
  // the create and its link can never cross into a session that replaced it
  // (owner switch, logout or rotation) while the create was in flight.
  const token = getStoredToken();
  const note = input.note?.trim();
  const transaction = await createTransaction({
    wallet_id: input.wallet_id,
    category_id: input.category_id,
    jar_id: null,
    type: expectedRepaymentType(obligation),
    amount: input.amount,
    occurred_at: input.occurred_at,
    note: note ? note : undefined,
    included_in_reports: true,
    travel_event_id: null,
  }, idempotencyKey, token);
  try {
    return { status: "linked", obligation: await linkObligationRepayment(obligation.id, transaction.id, token) };
  } catch {
    // A revoked/replaced session rejects the old token; `apiRequest` already
    // binds refresh lineage, so surface the committed transaction instead of
    // retrying the link under the new session's token.
    return { status: "transaction_created", transaction };
  }
}

export type ObligationPayIntent = { key: string; obligationID: string; draft: ObligationRepaymentDraft };

function sameObligationRepaymentDraft(a: ObligationRepaymentDraft, b: ObligationRepaymentDraft): boolean {
  return (
    a.wallet_id === b.wallet_id &&
    a.category_id === b.category_id &&
    a.amount === b.amount &&
    a.occurred_at === b.occurred_at &&
    (a.note?.trim() || "") === (b.note?.trim() || "")
  );
}

/**
 * Retained retry identity for the payment flow. The same obligation and exact
 * submit draft keep the pending key — including across an ambiguous timeout,
 * sheet close and reopen — so resubmitting replays server-side. A changed
 * draft or a different obligation mints a fresh key before the next create;
 * callers drop the intent on confirmed success or when the server confirmed
 * the transaction exists (link-only retries afterwards).
 */
export function nextObligationPayIntent(
  current: ObligationPayIntent | null,
  obligationID: string,
  draft: ObligationRepaymentDraft,
): ObligationPayIntent {
  if (current && current.obligationID === obligationID && sameObligationRepaymentDraft(current.draft, draft)) return current;
  return { key: freshCreateKey("payment"), obligationID, draft };
}

/**
 * Per-obligation pending intents: paying obligation B must never overwrite or
 * consume obligation A's retained key. The panel keeps one slot per
 * obligation id until confirmed success or an owner switch.
 */
export type ObligationPayIntentSlots = Record<string, ObligationPayIntent>;

export function upsertObligationPayIntent(slots: ObligationPayIntentSlots, obligationID: string, draft: ObligationRepaymentDraft): ObligationPayIntent {
  return nextObligationPayIntent(slots[obligationID] ?? null, obligationID, draft);
}

export function clearObligationPayIntentSlot<T extends ObligationPayIntent>(slots: Record<string, T>, obligationID: string): Record<string, T> {
  const next: Record<string, T> = { ...slots };
  delete next[obligationID];
  return next;
}

// --- Pure helpers (shared by the panel and focused tests) ---

export function expectedRepaymentType(obligation: Pick<Obligation, "direction">): TransactionType {
  return obligation.direction === "borrowed" ? "expense" : "income";
}

/**
 * Ordinary candidate transactions for linking: matching direction, positive
 * amount within the remaining principal, no transfer/credit/adjustment
 * semantics, not already linked. `linkedIDs` adds cross-obligation duplicate
 * suppression (the caller passes every repayment id loaded on screen).
 */
export function repaymentCandidates(
  obligation: Pick<Obligation, "direction" | "remaining_amount" | "repayment_transaction_ids"> & { id: string },
  transactions: Transaction[],
  linkedIDs: Iterable<string> = obligation.repayment_transaction_ids ?? [],
): Transaction[] {
  if (!(obligation.remaining_amount > 0)) return [];
  const expected = expectedRepaymentType(obligation);
  const linked = new Set<string>(linkedIDs);
  const seen = new Set<string>();
  const candidates: Transaction[] = [];
  for (const transaction of transactions) {
    if (linked.has(transaction.id) || seen.has(transaction.id)) continue;
    if (transaction.type !== expected || transaction.adjustment_direction) continue;
    if (transaction.transfer_id || transaction.credit_kind) continue;
    const amount = transaction.amount;
    if (!Number.isFinite(amount) || amount <= 0 || amount > obligation.remaining_amount) continue;
    seen.add(transaction.id);
    candidates.push(transaction);
  }
  return candidates.sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
}

/** Linked history in server link order, tolerant of missing ledger rows. */
export function linkedRepaymentTransactions(obligation: Obligation, transactions: Transaction[]): Transaction[] {
  const byID = new Map(transactions.map(transaction => [transaction.id, transaction]));
  return (obligation.repayment_transaction_ids ?? [])
    .map(id => byID.get(id))
    .filter((transaction): transaction is Transaction => Boolean(transaction));
}

/** Optimistic-version conflicts and idempotency-key replays the panel gates on. */
export function isObligationConflictError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 409) return true;
  const payload = error.payload as { code?: unknown } | null;
  return Boolean(
    payload &&
    typeof payload === "object" &&
    (payload.code === "version_conflict" || payload.code === "obligation_conflict" || payload.code === "obligation_repayment_conflict"),
  );
}

function sameObligationInput(a: ObligationInput, b: ObligationInput): boolean {
  return (
    a.direction === b.direction &&
    a.principal_amount === b.principal_amount &&
    a.counterparty.trim() === b.counterparty.trim() &&
    a.due_on.trim() === b.due_on.trim() &&
    (a.note?.trim() || "") === (b.note?.trim() || "")
  );
}

function freshCreateKey(prefix = "int"): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `obligation-${prefix}-${random}`;
}

export type ObligationCreateIntent = { key: string; input: ObligationInput };

/**
 * Reuses the pending key only while the attempted payload is unchanged, so
 * retrying the same create after a timeout/dead response replays server-side
 * while an edited draft safely gets a new identity.
 */
export function nextObligationCreateIntent(current: ObligationCreateIntent | null, input: ObligationInput): ObligationCreateIntent {
  if (current && sameObligationInput(current.input, input)) return current;
  return { key: freshCreateKey(), input };
}

function isRealCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Normalized API payload from form drafts; null when the draft fails validation. */
export function parseObligationDraft(
  direction: string,
  principalAmount: string,
  counterparty: string,
  dueOn: string,
  note: string,
): ObligationInput | null {
  const trimmedDirection = direction.trim();
  if (trimmedDirection !== "borrowed" && trimmedDirection !== "lent") return null;
  if (!/^[\d\s.,]+$/.test(principalAmount)) return null; // signs, exponents, letters are invalid drafts
  const amount = Number(principalAmount.replace(/[^\d]/g, ""));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_SAFE_OBLIGATION_AMOUNT) return null;
  const trimmedCounterparty = counterparty.trim();
  const trimmedDueOn = dueOn.trim();
  if (!trimmedCounterparty || !isRealCalendarDate(trimmedDueOn)) return null;
  const trimmedNote = note.trim();
  return {
    direction: trimmedDirection,
    principal_amount: amount,
    counterparty: trimmedCounterparty,
    due_on: trimmedDueOn,
    note: trimmedNote ? trimmedNote : null,
  };
}
