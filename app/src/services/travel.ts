import { apiRequest } from "./api";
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

export function linkTransactionTravel(transactionID: string, eventID: string | null, token: string = getStoredToken()): Promise<unknown> {
  return apiRequest<unknown>(`/api/v1/transactions/${encodeURIComponent(transactionID)}/travel`, { method: "PATCH", body: JSON.stringify({ event_id: eventID }) }, token);
}
