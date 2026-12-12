import { apiRequest, ApiError } from "./api";
import { getStoredToken } from "./auth";
import type { AdjustmentDirection } from "./transactionLogic";
import type { TravelEvent } from "./travel";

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
  /** Monotonic per-row version for Mutation-Contract 2 edits/deletes. */
  version: number;
  /** S1 detail: people ("Với"). Absent means no people; never sent to transfers/adjustments/credit rows. */
  with?: string[];
  /** S1 detail: place label ("Địa điểm"). Absent/null means none. */
  location_label?: string | null;
  /**
   * S1 detail: reminder instant, set only by the native app. Read-only on web:
   * the web has no verified per-transaction browser delivery, so a web edit
   * always preserves it by omission and never writes it.
   */
  remind_at?: string | null;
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
  /**
   * S1 detail writes. The server preserves an omitted key and replaces a
   * present one: an empty array clears "Với", empty/whitespace text clears
   * "Địa điểm". The web never sends `remind_at`; only a native edit may change
   * or clear it.
   */
  with?: string[];
  location_label?: string;
  remind_at?: string | null;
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

/** A new secure retry identity for an edit/delete intent. */
export function freshTransactionIdempotencyKey(): string {
  return freshIdempotencyKey();
}

/** A transport failure may have reached the server; retry the same intent. */
export function isAmbiguousTransactionError(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "NETWORK" || error.status === 0);
}

/**
 * A Travel event may receive ordinary rows when it is active, not completed and
 * not restricted to another wallet. Mirrors native `TravelEventSelectionPolicy`.
 */
export function travelEventApplies(event: Pick<TravelEvent, "wallet_id">, walletID: string): boolean {
  return event.wallet_id === null || event.wallet_id === undefined || event.wallet_id === walletID;
}

/** Active, unfinished Travel events that apply to the selected wallet. */
export function activeApplicableTravelEvents(
  events: readonly TravelEvent[],
  walletID: string,
): TravelEvent[] {
  return events.filter((event) => event.active && !event.completed_at && travelEventApplies(event, walletID));
}

/**
 * A new offline draft freezes exactly one applicable active trip, only when it
 * is unambiguous. Zero or several matches stay unlinked; the user may choose one
 * explicitly in the form. A later event can never change the frozen intent.
 */
export function defaultTravelEventID(
  events: readonly TravelEvent[],
  walletID: string,
): string | null {
  const matches = activeApplicableTravelEvents(events, walletID);
  return matches.length === 1 ? matches[0].id : null;
}

/**
 * Frozen ordinary-create body for the durable outbox. Travel is always explicit
 * and auto-linking is disabled before the first POST so replay can never attach
 * the draft to a different trip that became active later.
 */
export function buildQuickAddTransactionBody(
  input: TransactionInput,
  travelEventID: string | null,
): Record<string, unknown> {
  const note = input.note?.trim() ?? "";
  const body: Record<string, unknown> = {
    wallet_id: input.wallet_id,
    category_id: input.category_id ?? "",
    jar_id: input.jar_id ?? null,
    type: input.type,
    amount: input.amount,
    occurred_at: input.occurred_at,
    included_in_reports: input.included_in_reports,
    travel_event_id: travelEventID,
    auto_link_travel: false,
  };
  if (note) body.note = note;
  // S1 details: a create sends only the nonblank values; the server stores
  // empty people/null place by default. remind_at is never a web field.
  if (Array.isArray(input.with) && input.with.length > 0) body.with = input.with.slice();
  if (input.location_label && input.location_label.trim() !== "") body.location_label = input.location_label.trim();
  if (input.remind_at && input.remind_at.trim() !== "") body.remind_at = input.remind_at.trim();
  return body;
}

/**
 * Frozen ordinary-update body for the durable outbox. The target id stays in
 * the outbox row and the version is the exact server version the edit was based
 * on. Travel is deliberately excluded: this slice never pretends an ordinary
 * PATCH changed a travel link.
 *
 * S1 details: only changed detail keys ride the PATCH (omission preserves the
 * stored value; an explicit empty list/empty text clears it). The web never
 * writes `remind_at`, so a reminder set on native is preserved untouched.
 */
export function buildQuickAddTransactionUpdateBody(
  input: TransactionInput,
  expectedVersion: number,
  detailWrites?: TransactionDetailWrites,
): Record<string, unknown> {
  const note = input.note?.trim() ?? "";
  const body: Record<string, unknown> = {
    wallet_id: input.wallet_id,
    category_id: input.category_id ?? "",
    jar_id: input.jar_id ?? null,
    type: input.type,
    amount: input.amount,
    occurred_at: input.occurred_at,
    included_in_reports: input.included_in_reports,
    expected_version: expectedVersion,
  };
  if (note) body.note = note;
  // S1 details: key presence is the write signal — an omitted key preserves the
  // stored value, an explicit empty array/empty text clears it.
  if (detailWrites) {
    if (Object.prototype.hasOwnProperty.call(detailWrites, "with")) body.with = detailWrites.with;
    if (Object.prototype.hasOwnProperty.call(detailWrites, "location_label")) body.location_label = detailWrites.location_label;
    if (Object.prototype.hasOwnProperty.call(detailWrites, "remind_at")) body.remind_at = detailWrites.remind_at;
  }
  return body;
}

/** Frozen ordinary-delete body: only the expected version crosses the wire. */
export function buildQuickAddTransactionDeleteBody(expectedVersion: number): Record<string, unknown> {
  return { expected_version: expectedVersion };
}

/**
 * S1 transaction detail limits, shared by native `TransactionDetailsDraft` and
 * the server's `transaction_details.go` contract under capability
 * `transaction_details_v1`.
 */
export const MAX_TRANSACTION_PEOPLE = 10;
export const MAX_TRANSACTION_PERSON_RUNES = 80;
export const MAX_TRANSACTION_LOCATION_RUNES = 200;

/** Unicode scalar count — the same measure the server validates. */
function runeCount(value: string): number {
  return Array.from(value).length;
}

/** Full-width whitespace collapse per name, exactly like native's names rule. */
function collapseNameSpaces(value: string): string {
  return value.split(/\s+/).filter((part) => part !== "").join(" ");
}

/**
 * "Với" input normalization, mirroring native `TransactionDetailsDraft.names`:
 * comma/newline separated names, inner whitespace collapsed, blanks dropped and
 * case-insensitive duplicates removed (the first spelling wins).
 */
export function normalizeTransactionPeople(input: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const piece of input.split(",").flatMap((chunk) => chunk.split(/[\n\r\u2028\u2029]/))) {
    const name = collapseNameSpaces(piece);
    if (name === "") continue;
    const folded = name.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    names.push(name);
  }
  return names;
}

/** "Địa điểm" is trimmed; interior spacing is preserved verbatim. */
export function trimmedTransactionLocation(input: string): string {
  return input.trim();
}

/** Native product copy for the 10/80/200 limits; null means the draft is valid. */
export function transactionDetailsValidation(names: readonly string[], location: string): string | null {
  if (names.length > MAX_TRANSACTION_PEOPLE) return `Mục Với tối đa ${MAX_TRANSACTION_PEOPLE} người.`;
  if (names.some((name) => runeCount(name) > MAX_TRANSACTION_PERSON_RUNES)) return `Mỗi tên tối đa ${MAX_TRANSACTION_PERSON_RUNES} ký tự.`;
  if (runeCount(trimmedTransactionLocation(location)) > MAX_TRANSACTION_LOCATION_RUNES) return `Địa điểm tối đa ${MAX_TRANSACTION_LOCATION_RUNES} ký tự.`;
  return null;
}

/** How the editor holds "Với", "Địa điểm", and optional RFC 3339 "Nhắc nhở". */
export type TransactionDetailsDraft = { people: string; location: string; remindAt?: string };

/** The detail draft drawn from a server row; absent values stay empty. */
export function transactionDetailsDraftFromTransaction(
  row: Pick<Transaction, "with" | "location_label" | "remind_at"> | null | undefined,
): TransactionDetailsDraft {
  const draft: TransactionDetailsDraft = {
    people: (row?.with ?? []).join(", "),
    location: row?.location_label ?? "",
  };
  if (row?.remind_at) draft.remindAt = row.remind_at;
  return draft;
}

export type TransactionDetailWrites = { with?: string[]; location_label?: string; remind_at?: string };

function sameInstantText(left: string, right: string): boolean {
  const a = left.trim();
  const b = right.trim();
  if (a === b) return true;
  if (!a || !b) return false;
  const pa = Date.parse(a);
  const pb = Date.parse(b);
  return Number.isFinite(pa) && Number.isFinite(pb) && pa === pb;
}

/**
 * Default local date-time ("YYYY-MM-DDTHH:mm") for a new transaction reminder:
 * seven days ahead at 08:00 in the owner's account timezone, matching iOS
 * `TransactionReminderScheduler`.
 */
export function defaultTransactionReminderLocal(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((item) => item.type === "year")?.value ?? now.getUTCFullYear());
  const month = Number(parts.find((item) => item.type === "month")?.value ?? now.getUTCMonth() + 1);
  const day = Number(parts.find((item) => item.type === "day")?.value ?? now.getUTCDate());
  const target = new Date(Date.UTC(year, month - 1, day + 7, 12, 0, 0));
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, "0");
  const d = String(target.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}T08:00`;
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

/**
 * Native `TransactionDetailsDraft.apply(to:original:)` semantics for the web:
 * write only what differs from `original` (`null` creates, so only nonblank
 * values are sent), so an untouched field is preserved by omission while a
 * clear sends an explicit empty list / empty text. Without a verified
 * `transaction_details_v1` capability the fields are read-only and every value
 * is preserved by writing nothing. `remind_at` is written only when
 * `reminderEditable` is explicitly proved (capability + operational push +
 * registered browser subscription).
 */
export function buildTransactionDetailWrites(
  draft: TransactionDetailsDraft,
  original: TransactionDetailsDraft | null,
  editable: boolean,
  reminderEditable = false,
): TransactionDetailWrites | undefined {
  if (!editable && !reminderEditable) return undefined;
  const names = normalizeTransactionPeople(draft.people);
  const before = original ?? { people: "", location: "", remindAt: "" };
  const beforeNames = normalizeTransactionPeople(before.people);
  const beforeLocation = trimmedTransactionLocation(before.location);
  const location = trimmedTransactionLocation(draft.location);
  const writes: TransactionDetailWrites = {};
  let touched = false;
  if (editable) {
    if (!sameNames(names, beforeNames)) {
      writes.with = names;
      touched = true;
    }
    if (location !== beforeLocation) {
      writes.location_label = location;
      touched = true;
    }
  }
  if (reminderEditable) {
    const nextRemind = (draft.remindAt ?? "").trim();
    const prevRemind = (before.remindAt ?? "").trim();
    if (!sameInstantText(nextRemind, prevRemind)) {
      writes.remind_at = nextRemind;
      touched = true;
    }
  }
  return touched ? writes : undefined;
}

export function buildQuickAddTransferBody(input: TransferInput): Record<string, unknown> {
  const note = input.note?.trim() ?? "";
  const body: Record<string, unknown> = {
    source_wallet_id: input.source_wallet_id,
    destination_wallet_id: input.destination_wallet_id,
    amount: input.amount,
    occurred_at: input.occurred_at,
  };
  if (note) body.note = note;
  return body;
}

/**
 * What a queued intent's persisted state is allowed to mean to the UI.
 * `verified` requires an applied state, which the sender sets only after a valid
 * receipt. Every other state must stay visibly queued or failed; never saved.
 */
export type QuickAddCreateCategory = "verified" | "queued" | "blocked" | "conflict" | "rejected";

export function classifyQuickAddCreateState(state: string | null | undefined): QuickAddCreateCategory {
  if (state === "applied") return "verified";
  if (state === "blockedAuth") return "blocked";
  if (state === "conflict") return "conflict";
  if (state === "rejected" || state === "cancelled") return "rejected";
  return "queued";
}

export function fetchTransactions(): Promise<Transaction[]> {
  return apiRequest<Transaction[]>(TRANSACTION_API_PATH, {}, getStoredToken());
}

/**
 * `token` is optional: callers that own a multi-call operation pass the session
 * captured at its start so the write cannot follow an owner switch mid-flight.
 * Default callers still read the current session at call time.
 */
export function createTransaction(input: TransactionInput, idempotencyKey?: string, token?: string): Promise<Transaction> {
  return apiRequest<Transaction>(TRANSACTION_API_PATH, { method: "POST", headers: writeHeaders(idempotencyKey), body: JSON.stringify(input) }, token ?? getStoredToken());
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
