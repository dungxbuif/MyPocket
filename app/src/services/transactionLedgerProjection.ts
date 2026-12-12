/**
 * Pure owner-scoped ledger projection for the cold offline ledger slice.
 *
 * The Transactions screen paints the last authenticated server ledger with the
 * durable outbox's ordinary create/update/delete intents applied
 * on top, so a queued edit is still recognizable after the sheet closes and a
 * queued delete does not masquerade as a live server row. This module performs
 * no IO and owns no state: the root passes one owner-bound read of outbox rows
 * and a server base snapshot, and the same inputs always produce the same
 * output.
 *
 * Overlay rules (WEB-OFFLINE-TRANSACTION-EDIT-DELETE-20261209, cold-ledger
 * follow-up; native reference: `LedgerProjection` in OutboxModels.swift):
 *
 * - Only same-owner ordinary create/update/delete rows apply.
 * - Conflict, rejected and cancelled intents are skipped; every other
 *   non-applied state counts as waiting.
 * - An intent overlays only the exact base version (`expected_version`); a
 *   base that is already newer (or unchanged after the server read landed)
 *   skips the stale intent. An applied intent therefore changes nothing once
 *   the refreshed server row is in the base.
 * - A waiting update overlays the frozen ordinary fields, keeps the server
 *   version and marks the row pending; a waiting delete removes the row and
 *   names it in `pendingDeleteIds`. An applied intent overlays the pre-write
 *   base without pending marks.
 * - Only ordinary rows are editable: transfer legs, adjustments and credit
 *   rows pass through unchanged and can never be projected as edited.
 * - No projected row or balance delta is server-confirmed; the caller labels
 *   provisional state.
 */
import type { Transaction } from "./transactions";
import type { OfflineOutboxRow } from "./offlineOutbox";

export type TransactionLedgerProjection = Readonly<{
  /** Base rows with same-owner ordinary intents applied in sequence. */
  rows: readonly Transaction[];
  /** Row ids whose waiting update is visible but not server-confirmed. */
  pendingIds: ReadonlySet<string>;
  /** Row ids removed by a waiting delete and still named in the queue card. */
  pendingDeleteIds: ReadonlySet<string>;
  /** Wallet id -> provisional balance delta implied by the applied intents. */
  balanceDeltas: ReadonlyMap<string, number>;
  /** True while any waiting create, update or delete is visible here. */
  hasPending: boolean;
}>;

const SKIPPED_INTENT_STATES = new Set(["conflict", "rejected", "cancelled"]);
const CLIENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Income adds, expense subtracts; every other ledger row has no effect here. */
function balanceEffect(row: Transaction): number {
  if (row.type === "income") return row.amount;
  if (row.type === "expense") return -row.amount;
  return 0;
}

/** Only ordinary rows are eligible for the versioned Quick Add editor. */
function isOrdinaryRow(row: Transaction): boolean {
  return (
    (row.type === "income" || row.type === "expense") &&
    !row.transfer_id &&
    !row.credit_kind &&
    !row.credit_payment_id
  );
}

/** The projected rows must carry an exact safe positive version to overlay. */
function safeVersion(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Froze-body overlay fields for `transaction.update`. A body the outbox could
 * never have accepted fails closed as null: no intent is partially overlaid.
 */
function frozenUpdateOverlay(body: Readonly<Record<string, unknown>>): Partial<Transaction> | null {
  const overlay: Partial<Transaction> = {};
  if (!nonEmptyText(body.wallet_id)) return null;
  overlay.wallet_id = body.wallet_id as string;
  if (body.type !== "income" && body.type !== "expense") return null;
  overlay.type = body.type;
  if (!safeVersion(body.amount)) return null;
  overlay.amount = body.amount as number;
  if (typeof body.occurred_at !== "string" || body.occurred_at === "") return null;
  overlay.occurred_at = body.occurred_at;
  if (typeof body.included_in_reports !== "boolean") return null;
  overlay.included_in_reports = body.included_in_reports;
  const categoryId = nonEmptyText(body.category_id);
  if (categoryId === null && body.category_id !== null) return null;
  overlay.category_id = categoryId;
  if (body.jar_id !== undefined && body.jar_id !== null && !nonEmptyText(body.jar_id)) return null;
  overlay.jar_id = body.jar_id === undefined ? null : (body.jar_id as string | null);
  // An update body without a note clears the note, exactly like the frozen wire body.
  overlay.note = nonEmptyText(body.note);
  // S1 detail writes (`transaction_details_v1`): key presence is the write
  // signal — an omitted key preserves the stored value. The writes are
  // validated as one atomic group, so a malformed detail body overlays nothing
  // instead of half. `remind_at` is never a web field and fails the whole
  // overlay fail-closed.
  if (Object.prototype.hasOwnProperty.call(body, "remind_at")) {
    const remind = body.remind_at;
    if (typeof remind !== "string") return null;
    if (remind === "") {
      overlay.remind_at = null;
    } else {
      if (!Number.isFinite(Date.parse(remind))) return null;
      overlay.remind_at = remind;
    }
  }
  const wroteWith = Object.prototype.hasOwnProperty.call(body, "with");
  const wroteLocation = Object.prototype.hasOwnProperty.call(body, "location_label");
  if (wroteWith) {
    const people = body.with;
    if (!Array.isArray(people) || !people.every((name) => typeof name === "string")) return null;
    overlay.with = people;
  }
  if (wroteLocation) {
    const location = body.location_label;
    if (typeof location !== "string") return null;
    overlay.location_label = location.trim() === "" ? null : location;
  }
  return overlay;
}

function addDelta(deltas: Map<string, number>, walletId: string, delta: number): void {
  const next = (deltas.get(walletId) ?? 0) + delta;
  if (next === 0) deltas.delete(walletId);
  else deltas.set(walletId, next);
}

/**
 * Projects same-owner waiting/applied ordinary intents over a server
 * ledger base. Pure: inputs are never mutated and repeated calls with the
 * same inputs return equal results.
 */
export function projectTransactionLedger(
  base: readonly Transaction[],
  intents: readonly OfflineOutboxRow[],
  ownerId: string,
): TransactionLedgerProjection {
  const rows: Transaction[] = base.slice();
  const pendingIds = new Set<string>();
  const pendingDeleteIds = new Set<string>();
  const balanceDeltas = new Map<string, number>();
  const ownerBound = typeof ownerId === "string" && ownerId.trim() !== "";

  for (const intent of intents) {
    if (SKIPPED_INTENT_STATES.has(intent.state)) continue;
    if (!ownerBound || intent.ownerId !== ownerId) continue;
    if (intent.operation === "transaction.create") {
      const body = intent.body;
      const id = body.id;
      if (typeof id !== "string" || !CLIENT_ID_PATTERN.test(id) || rows.some(row => row.id === id)) continue;
      const walletId = nonEmptyText(body.wallet_id);
      const categoryId = nonEmptyText(body.category_id);
      const amount = safeVersion(body.amount);
      const occurredAt = body.occurred_at;
      if (!walletId || !categoryId || !amount ||
        (body.type !== "income" && body.type !== "expense") ||
        typeof occurredAt !== "string" || !Number.isFinite(Date.parse(occurredAt)) ||
        typeof body.included_in_reports !== "boolean") continue;
      const createdInstant = new Date(intent.createdAt);
      const createdAt = Number.isSafeInteger(intent.createdAt) && intent.createdAt >= 0 && Number.isFinite(createdInstant.getTime())
        ? createdInstant.toISOString() : occurredAt;
      const row: Transaction = {
        id, owner_id: ownerId, wallet_id: walletId, category_id: categoryId,
        jar_id: typeof body.jar_id === "string" ? body.jar_id : null,
        type: body.type, amount, occurred_at: occurredAt,
        note: nonEmptyText(body.note), included_in_reports: body.included_in_reports,
        travel_event_id: typeof body.travel_event_id === "string" ? body.travel_event_id : null,
        transfer_id: null, created_at: createdAt, updated_at: createdAt,
        version: intent.state === "applied" && "serverVersion" in intent
          ? safeVersion(intent.serverVersion) ?? 1 : 1,
      };
      // S1 detail writes carried by the create body, validated as one group: a
      // malformed shape drops the whole detail project, never half of it. A
      // web create never carries a reminder.
      if (Object.prototype.hasOwnProperty.call(body, "remind_at")) {
        const remind = body.remind_at;
        if (typeof remind !== "string") continue;
        if (remind === "") {
          row.remind_at = null;
        } else {
          if (!Number.isFinite(Date.parse(remind))) continue;
          row.remind_at = remind;
        }
      }
      const people = body.with;
      const location = body.location_label;
      if (people !== undefined) {
        if (!Array.isArray(people) || !people.every((name) => typeof name === "string")) continue;
        row.with = people;
      }
      if (location !== undefined) {
        if (typeof location !== "string") continue;
        row.location_label = location.trim() === "" ? null : location;
      }
      rows.push(row);
      addDelta(balanceDeltas, walletId, balanceEffect(row));
      if (intent.state !== "applied") pendingIds.add(id);
      continue;
    }
    if (intent.operation !== "transaction.update" && intent.operation !== "transaction.delete") continue;
    if (typeof intent.targetId !== "string" || intent.targetId === "") continue;

    const index = rows.findIndex(row => row.id === intent.targetId);
    if (index < 0) continue;
    const row = rows[index];
    const expectedVersion = safeVersion((intent.body as Readonly<Record<string, unknown>>)?.expected_version);
    if (expectedVersion === null || safeVersion(row.version) !== expectedVersion) continue;

    if (intent.operation === "transaction.update") {
      if (!isOrdinaryRow(row)) continue;
      const overlay = frozenUpdateOverlay(intent.body);
      if (!overlay) continue;
      const appliedVersion =
        intent.state === "applied" && "serverVersion" in intent
          ? safeVersion(intent.serverVersion)
          : null;
      const nextVersion =
        appliedVersion !== null && appliedVersion > row.version
          ? appliedVersion
          : row.version;
      const overlaid: Transaction = { ...row, ...overlay, version: nextVersion };
      rows[index] = overlaid;
      addDelta(balanceDeltas, row.wallet_id, -balanceEffect(row));
      addDelta(balanceDeltas, overlaid.wallet_id, balanceEffect(overlaid));
      if (intent.state !== "applied") pendingIds.add(intent.targetId);
      continue;
    }

    // transaction.delete: the row leaves the list while waiting stays visible
    // in the queue card. Transfer/adjustment/credit rows are never removable
    // through this slice, so a stray intent cannot hide specialized activity.
    if (!isOrdinaryRow(row)) continue;
    if (intent.state !== "applied") pendingDeleteIds.add(intent.targetId);
    addDelta(balanceDeltas, row.wallet_id, -balanceEffect(row));
    rows.splice(index, 1);
  }

  return {
    rows,
    pendingIds,
    pendingDeleteIds,
    balanceDeltas,
    hasPending: pendingIds.size > 0 || pendingDeleteIds.size > 0,
  };
}
