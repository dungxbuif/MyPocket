import { ApiError, apiRequest, apiRequestRaw } from "./api";
import { getStoredToken } from "./auth";
import type { Transaction } from "./transactions";

export type TravelEvent = {
  id: string;
  owner_id: string;
  name: string;
  context?: string | null;
  wallet_id?: string | null;
  starts_on?: string | null;
  ends_on?: string | null;
  icon_key?: string | null;
  completed_at?: string | null;
  active: boolean;
  /** Server-computed list aggregates (migration 000061). */
  spent_total?: number;
  transaction_count?: number;
  created_at: string;
  updated_at: string;
};

/**
 * PATCH/create wire input. On PATCH the backend preserves omitted fields; an
 * explicit `""` clears context/dates (`normalizeOptional`), a `null` with the
 * key present clears wallet/icon, and `id` is only read by create where it
 * must be a canonical UUID for the replay-by-id dedupe contract.
 */
export type TravelEventInput = {
  id?: string;
  name: string;
  context?: string | null;
  starts_on?: string | null;
  ends_on?: string | null;
  wallet_id?: string | null;
  icon_key?: string | null;
  active?: boolean;
};

/** Editor draft shape shared by the pure body builders. */
export type TravelEventDraft = {
  name: string;
  context: string;
  iconKey: string;
  walletScope: string;
  startsOn: string;
  endsOn: string;
};

const PATH = "/api/v1/travel/events";

/**
 * The eight native `TravelIcon` choices (mobile-ios FinanceModels.swift).
 * Keys are the stored `icon_key` values; labels are the editor copy.
 */
export const TRAVEL_ICON_METADATA = [
  { key: "airplane", label: "Máy bay" },
  { key: "car", label: "Xe" },
  { key: "beach", label: "Biển" },
  { key: "mountain", label: "Núi" },
  { key: "camping", label: "Cắm trại" },
  { key: "hotel", label: "Khách sạn" },
  { key: "food", label: "Ăn uống" },
  { key: "ferry", label: "Tàu" },
] as const;

/** PATCH wire body: `name` still required when editing, everything else optional. */
export type TravelEventUpdateBody = Partial<TravelEventInput> & { name?: string };

/**
 * PATCH body for one editor save against the stored row. Unchanged fields are
 * omitted (the server preserves them); clearing context/dates sends `""`;
 * moving a scoped trip to all wallets sends an explicit `wallet_id: null`;
 * choosing the default icon sends `icon_key: null`. An unchanged save yields
 * `{}`, which the server treats as a valid no-op. An unknown stored icon key
 * is never rewritten until the picker explicitly changes it.
 */
export function buildTravelEventUpdateBody(previous: TravelEvent, draft: TravelEventDraft): TravelEventUpdateBody {
  const body: Record<string, string | null> = {};
  const name = draft.name.trim();
  if (name !== previous.name) body.name = name;
  if (draft.context !== (previous.context ?? "")) body.context = draft.context;
  if (draft.startsOn !== (previous.starts_on ?? "")) body.starts_on = draft.startsOn;
  if (draft.endsOn !== (previous.ends_on ?? "")) body.ends_on = draft.endsOn;
  if (draft.walletScope !== (previous.wallet_id ?? "")) body.wallet_id = draft.walletScope === "" ? null : draft.walletScope;
  if (draft.iconKey !== (previous.icon_key ?? "")) body.icon_key = draft.iconKey === "" ? null : draft.iconKey;
  return body;
}

/** Create wire body with the frozen client id and null for every blank optional. */
export function buildTravelEventCreateBody(draft: TravelEventDraft, id: string): TravelEventInput & { id: string } {
  return {
    id,
    name: draft.name.trim(),
    context: draft.context.trim() === "" ? null : draft.context,
    starts_on: draft.startsOn === "" ? null : draft.startsOn,
    ends_on: draft.endsOn === "" ? null : draft.endsOn,
    wallet_id: draft.walletScope === "" ? null : draft.walletScope,
    icon_key: draft.iconKey === "" ? null : draft.iconKey,
  };
}

/** A canonical RFC 4122 v4 id for the create replay contract; never Math.random. */
export function newTravelEventID(): string {
  const source = typeof crypto !== "undefined" ? crypto : undefined;
  if (source && typeof source.randomUUID === "function") return source.randomUUID();
  if (!source || typeof source.getRandomValues !== "function") {
    throw new Error("Secure random UUID generation is unavailable; refusing to create a travel retry identity.");
  }
  const bytes = new Uint8Array(16);
  source.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Native `TravelEventSelectionPolicy` grouping: completion is decided by
 * `completed_at`, then `active` splits the rest. Order inside a group follows
 * the API order.
 */
export function groupTravelEvents(events: TravelEvent[]): { active: TravelEvent[]; ended: TravelEvent[]; completed: TravelEvent[] } {
  const active: TravelEvent[] = [];
  const ended: TravelEvent[] = [];
  const completed: TravelEvent[] = [];
  for (const event of events) {
    if (event.completed_at) completed.push(event);
    else if (event.active) active.push(event);
    else ended.push(event);
  }
  return { active, ended, completed };
}

/** Owner fencing: only rows whose owner_id strictly matches may paint. */
export function ownedTravelEvents(events: TravelEvent[], ownerID: string): TravelEvent[] {
  return events.filter(event => event.owner_id === ownerID);
}

export type TravelLedger = {
  event: TravelEvent;
  income_total: number;
  expense_total: number;
  transactions: Transaction[];
};

export function fetchTravelEvents(token: string = getStoredToken()): Promise<TravelEvent[]> {
  return apiRequest<TravelEvent[]>(PATH, {}, token);
}

export function createTravelEvent(input: TravelEventInput, token: string = getStoredToken()): Promise<TravelEvent> {
  return apiRequest<TravelEvent>(PATH, { method: "POST", body: JSON.stringify(input) }, token);
}

export function updateTravelEvent(id: string, input: TravelEventUpdateBody, token: string = getStoredToken()): Promise<TravelEvent> {
  return apiRequest<TravelEvent>(`${PATH}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }, token);
}

export function deleteTravelEvent(id: string, token: string = getStoredToken()): Promise<void> {
  return apiRequest<void>(`${PATH}/${encodeURIComponent(id)}`, { method: "DELETE" }, token);
}

export function setTravelEventActive(id: string, active: boolean, token: string = getStoredToken()): Promise<TravelEvent> {
  return apiRequest<TravelEvent>(`${PATH}/${encodeURIComponent(id)}/${active ? "activate" : "deactivate"}`, { method: "POST" }, token);
}

export function completeTravelEvent(id: string, token: string = getStoredToken()): Promise<TravelEvent> {
  return apiRequest<TravelEvent>(`${PATH}/${encodeURIComponent(id)}/complete`, { method: "POST" }, token);
}

export function reopenTravelEvent(id: string, token: string = getStoredToken()): Promise<TravelEvent> {
  return apiRequest<TravelEvent>(`${PATH}/${encodeURIComponent(id)}/reopen`, { method: "POST" }, token);
}

export function fetchTravelEventLedger(id: string, token: string = getStoredToken()): Promise<TravelLedger> {
  return apiRequest<TravelLedger>(`${PATH}/${encodeURIComponent(id)}/transactions`, {}, token);
}

// ---------------------------------------------------------------------------
// WEB-TRAVEL-MANUAL-LINK-20261210: the online-only existing-row travel link.
// A fresh server-backed ordinary row may attach or remove one trip through a
// keyed Mutation-Contract 2 PATCH. Every pure half (eligibility, the frozen
// body, the receipt validator) lives here so the panel/screen tests pin the
// exact behavior without a browser.
// ---------------------------------------------------------------------------

/**
 * Every trip an existing transaction's wallet may reference: all-wallet trips
 * and wallet-scoped matches, in API order, regardless of active/ended or
 * completed state. The native detail selector offers ended and completed
 * trips too; only the wallet scope restricts a manual link.
 */
export function walletApplicableTravelEvents(events: readonly TravelEvent[], walletID: string): TravelEvent[] {
  return events.filter(event => {
    const scope = event.wallet_id ?? null;
    return scope === null || scope === walletID;
  });
}

export type ExistingTransactionTravelLinkEligibility = {
  /** The session owner that painted the row; empty means no authenticated owner. */
  ownerID: string;
  transaction: Transaction;
  /** True only when the row came from a fresh authenticated server read. */
  fromLiveLedger: boolean;
  /** Rows with a waiting or in-flight queued edit/delete. */
  pendingIDs: ReadonlySet<string>;
  /** Client-ID creates whose server row was only ever projected locally. */
  provisionalCreateIDs: ReadonlySet<string>;
  /** True while the row's create is still only a durable queued intent. */
  provisionalCreate?: boolean;
};

/**
 * Only a fresh server-backed ordinary income/expense row of the current owner
 * with a positive integer version may perform the manual travel link. Cached
 * snapshots, provisional/pending rows and transfer/credit/adjustment rows are
 * never eligible: the write is online-only and must never race the outbox.
 */
export function canLinkExistingTransactionTravel(input: ExistingTransactionTravelLinkEligibility): boolean {
  const { ownerID, transaction, fromLiveLedger, pendingIDs, provisionalCreateIDs } = input;
  if (!ownerID) return false;
  if (input.provisionalCreate) return false;
  if (!fromLiveLedger) return false;
  if (pendingIDs.has(transaction.id)) return false;
  if (provisionalCreateIDs.has(transaction.id)) return false;
  if (transaction.owner_id !== ownerID) return false;
  if (transaction.type !== "income" && transaction.type !== "expense") return false;
  if (transaction.transfer_id != null) return false;
  if (transaction.credit_kind != null) return false;
  return Number.isSafeInteger(transaction.version) && transaction.version > 0;
}

export type TransactionTravelLinkIntent = {
  transactionID: string;
  eventID: string | null;
  expectedVersion: number;
  idempotencyKey: string;
  /** The exact serialized wire bytes, frozen for every retry of this attempt. */
  body: string;
};

const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7e]{1,128}$/;

/**
 * One frozen link attempt: the exact PATCH body (`event_id` then
 * `expected_version`) and its retry key are sealed before the first wire
 * attempt so an ambiguous retry replays byte-identical request. Fails closed
 * on any non-positive version, blank event id, or unusable idempotency key.
 */
export function buildTransactionTravelLinkIntent(input: { transactionID: string; eventID: string | null; expectedVersion: number; idempotencyKey: string }): TransactionTravelLinkIntent {
  if (!input.transactionID) throw new Error("A travel link requires the target transaction id.");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion <= 0) {
    throw new Error("A travel link requires a positive integer server version.");
  }
  if (input.eventID !== null && (typeof input.eventID !== "string" || input.eventID.trim() === "")) {
    throw new Error("A travel link requires a real trip id or an explicit null.");
  }
  if (typeof input.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)) {
    throw new Error("A travel link requires a printable-ASCII idempotency key of 1 to 128 bytes.");
  }
  const eventID = input.eventID === null ? null : input.eventID.trim();
  return {
    transactionID: input.transactionID,
    eventID,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    body: JSON.stringify({ event_id: eventID, expected_version: input.expectedVersion }),
  };
}

export type TransactionTravelLinkReceiptExpectation = {
  ownerID: string;
  transactionID: string;
  eventID: string | null;
  expectedVersion: number;
  idempotencyKey: string;
};

export type TransactionTravelLinkReceiptValidation =
  | { ok: true; replayed: boolean; nextVersion: number }
  | { ok: false; reason: string };

function wireObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * The server receipt is the only success proof: `meta.mutation` must carry the
 * travel operation, this attempt's exact key, an applied status, the replayed
 * boolean and the touched transaction resource with the incremented version;
 * `data` must be the current owner's row with the requested link adopted and
 * the version exactly expected + 1. Anything else is treated as a failure and
 * never claimed as success.
 */
export function validateTransactionTravelLinkReceipt(receipt: unknown, expect: TransactionTravelLinkReceiptExpectation): TransactionTravelLinkReceiptValidation {
  try {
    const root = wireObject(receipt);
    if (!root) return { ok: false, reason: "invalid-envelope" };
    const row = wireObject(root.data);
    const meta = wireObject(root.meta);
    const mutation = wireObject(meta?.mutation);
    if (!row || !mutation) return { ok: false, reason: "invalid-envelope" };
    if (mutation.operation !== "transaction.travel") return { ok: false, reason: "wrong-operation" };
    if (mutation.idempotency_key !== expect.idempotencyKey) return { ok: false, reason: "wrong-key" };
    if (mutation.status !== "applied") return { ok: false, reason: "not-applied" };
    if (typeof mutation.replayed !== "boolean") return { ok: false, reason: "missing-replayed" };
    const resources = mutation.resources;
    if (!Array.isArray(resources)) return { ok: false, reason: "missing-resources" };
    const touched = resources.some(resource => {
      const item = wireObject(resource);
      return item?.type === "transaction"
        && item.id === expect.transactionID
        && Number.isSafeInteger(item.version)
        && item.version === expect.expectedVersion + 1;
    });
    if (!touched) return { ok: false, reason: "resource-version-mismatch" };
    if (row.owner_id !== expect.ownerID) return { ok: false, reason: "wrong-owner" };
    if (row.id !== expect.transactionID) return { ok: false, reason: "wrong-transaction" };
    const adopted = row.travel_event_id === undefined ? null : row.travel_event_id;
    if (adopted !== expect.eventID) return { ok: false, reason: "link-not-adopted" };
    if (!Number.isSafeInteger(row.version) || row.version !== expect.expectedVersion + 1) return { ok: false, reason: "row-version-mismatch" };
    return { ok: true, replayed: mutation.replayed as boolean, nextVersion: row.version as number };
  } catch {
    return { ok: false, reason: "invalid-envelope" };
  }
}

export type TransactionTravelLinkFailureKind = "ambiguous" | "conflict" | "auth" | "rejected";

export class TransactionTravelLinkError extends Error {
  public readonly kind: TransactionTravelLinkFailureKind;
  public readonly status: number;

  constructor(kind: TransactionTravelLinkFailureKind, status: number, message: string) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

const TRAVEL_NETWORK_COPY = "Không rõ kết quả gắn chuyến trên máy chủ.";

const TRANSACTION_API_PATH = "/api/v1/transactions";

function classifyTravelLinkHttpStatus(status: number, code: string): TransactionTravelLinkFailureKind {
  if (status === 401) return "auth";
  // Both 409 answers are terminal for this attempt: a stale version requires
  // a reload, and a reused key can only mean the frozen body was forked.
  if (status === 409) return "conflict";
  if (status === 0 || status === 408 || status === 429 || status >= 500) return "ambiguous";
  return "rejected";
}

export type AppliedTransactionTravelLink = { transaction: Transaction; replayed: boolean; nextVersion: number };

/**
 * Online-only keyed travel apply. The frozen intent crosses the wire exactly:
 * `PATCH /api/v1/transactions/{id}/travel` with `Mutation-Contract: 2` and the
 * attempt's Idempotency-Key. A transport failure or an unverifiable 200 keeps
 * the same intent for retry (the caller must retain it); only a validated
 * receipt returns success.
 */
export async function applyTransactionTravelLink(intent: TransactionTravelLinkIntent, expect: { ownerID: string }, token: string = getStoredToken()): Promise<AppliedTransactionTravelLink> {
  const response = await apiRequestRaw(
    `${TRANSACTION_API_PATH}/${encodeURIComponent(intent.transactionID)}/travel`,
    { method: "PATCH", headers: { "Mutation-Contract": "2", "Idempotency-Key": intent.idempotencyKey }, body: intent.body },
    token,
  ).catch((error: unknown) => {
    if (error instanceof ApiError && (error.code === "NETWORK" || error.status === 0)) {
      throw new TransactionTravelLinkError("ambiguous", 0, TRAVEL_NETWORK_COPY);
    }
    throw error;
  });
  const contentType = response.headers.get("content-type") ?? "";
  const rawText = await response.text();
  let parsed: unknown = null;
  if (contentType.includes("json")) {
    try { parsed = JSON.parse(rawText); } catch { parsed = null; }
  }
  if (!response.ok) {
    const payload = wireObject(parsed) ?? {};
    const code = typeof payload.code === "string" ? payload.code : "";
    const message = typeof payload.detail === "string" ? payload.detail : typeof payload.error === "string" ? payload.error : "";
    throw new TransactionTravelLinkError(classifyTravelLinkHttpStatus(response.status, code), response.status, message || "Không thể cập nhật liên kết chuyến.");
  }
  const validation = validateTransactionTravelLinkReceipt(parsed, {
    ownerID: expect.ownerID,
    transactionID: intent.transactionID,
    eventID: intent.eventID,
    expectedVersion: intent.expectedVersion,
    idempotencyKey: intent.idempotencyKey,
  });
  if (!validation.ok) {
    // A 200 without a verifiable receipt is still an ambiguous outcome: the
    // write may have committed, so the frozen intent is retained for retry
    // and success is never claimed from an unreadable body.
    throw new TransactionTravelLinkError("ambiguous", 200, `${TRAVEL_NETWORK_COPY} Phản hồi máy chủ không thể xác thực.`);
  }
  return { transaction: (parsed as { data: Transaction }).data, replayed: validation.replayed, nextVersion: validation.nextVersion };
}
