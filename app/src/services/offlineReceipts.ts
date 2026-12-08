/**
 * Pure receipt validation for keyed `transaction.create` / `transfer.create`.
 *
 * A persisted offline intent freezes its owner, operation, idempotency key and
 * exact request body before the first send. This module answers one question:
 * does a raw `{data, meta}` response prove that *this* intent was applied and
 * that the returned ledger rows match what was frozen? It never sends, stores
 * or mutates anything, and every missing/malformed/mismatched field fails
 * closed because a false positive would mark an offline write as committed.
 *
 * Contract: docs/guides/offline-sync-api.md and
 * docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md.
 * Native reference: OutboxAcknowledgement in
 * mobile-ios/MyPocketIOS/Core/Offline/OutboxModels.swift.
 */

export const OFFLINE_CREATE_OPERATIONS = ["transaction.create", "transfer.create"] as const;

export type CreateReceiptOperation = (typeof OFFLINE_CREATE_OPERATIONS)[number];

export type CreateReceiptIntent = {
  ownerId: string;
  operation: CreateReceiptOperation;
  idempotencyKey: string;
  body: unknown;
};

export type CreateReceiptFailureReason = "invalid_intent" | "invalid_receipt" | "invalid_resource";

export type CreateReceiptValidation =
  | { ok: true; resourceIds: string[] }
  | { ok: false; reason: CreateReceiptFailureReason };

type FrozenTransaction = {
  kind: "transaction";
  ownerId: string;
  idempotencyKey: string;
  walletId: string;
  type: "income" | "expense";
  amount: number;
  occurredAt: number;
  categoryId: string | null;
  jarId: string | null;
  travelEventId: string | null;
  includedInReports: boolean;
};

type FrozenTransfer = {
  kind: "transfer";
  ownerId: string;
  idempotencyKey: string;
  sourceWalletId: string;
  destinationWalletId: string;
  amount: number;
  occurredAt: number;
};

type FrozenIntent = FrozenTransaction | FrozenTransfer;

// Strict RFC 3339 instant. Date-only, local times and lenient natural-language
// dates are refused; offsets are accepted because the server serializes the
// same instant in UTC while the frozen form may keep the owner's offset.
const INSTANT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Validates a raw create response against the frozen intent.
 *
 * Returns the verified resource IDs (one transaction id, or source then
 * destination id for a transfer) only when every receipt and row check passes.
 */
export function validateCreateReceipt(
  intent: CreateReceiptIntent,
  response: unknown,
): CreateReceiptValidation {
  const frozen = freezeIntent(intent);
  if (!frozen) return { ok: false, reason: "invalid_intent" };
  if (!matchesReceipt(response, frozen)) return { ok: false, reason: "invalid_receipt" };

  const rows = readRows(response, frozen.kind);
  if (!rows) return { ok: false, reason: "invalid_receipt" };

  const resourceIds =
    frozen.kind === "transaction"
      ? validateTransactionRows(rows, frozen)
      : validateTransferRows(rows, frozen);

  return resourceIds ? { ok: true, resourceIds } : { ok: false, reason: "invalid_resource" };
}

function freezeIntent(intent: unknown): FrozenIntent | null {
  if (!isRecord(intent)) return null;
  if (!identifier(intent.ownerId) || !identifier(intent.idempotencyKey)) return null;
  if (!isCreateOperation(intent.operation) || !isRecord(intent.body)) return null;

  if (intent.operation === "transaction.create") {
    const body = intent.body;
    // Replay must never re-apply travel defaults: the frozen body proves the
    // explicit trip/no-trip choice made when the owner saved the draft.
    if (body.auto_link_travel !== false) return null;
    const walletId = requiredIdentifier(body.wallet_id);
    const type = body.type === "income" || body.type === "expense" ? body.type : null;
    const amount = positiveInteger(body.amount);
    const occurredAt = parseInstant(body.occurred_at);
    const categoryId = nullableIdentifier(body.category_id);
    const jarId = nullableIdentifier(body.jar_id);
    const travelEventId = nullableIdentifier(body.travel_event_id);
    if (
      !walletId ||
      !type ||
      amount === null ||
      occurredAt === null ||
      categoryId === undefined ||
      jarId === undefined ||
      travelEventId === undefined ||
      typeof body.included_in_reports !== "boolean"
    ) {
      return null;
    }
    return {
      kind: "transaction",
      ownerId: intent.ownerId,
      idempotencyKey: intent.idempotencyKey,
      walletId,
      type,
      amount,
      occurredAt,
      categoryId,
      jarId,
      travelEventId,
      includedInReports: body.included_in_reports,
    };
  }

  const body = intent.body;
  const sourceWalletId = requiredIdentifier(body.source_wallet_id);
  const destinationWalletId = requiredIdentifier(body.destination_wallet_id);
  const amount = positiveInteger(body.amount);
  const occurredAt = parseInstant(body.occurred_at);
  if (
    !sourceWalletId ||
    !destinationWalletId ||
    sourceWalletId === destinationWalletId ||
    amount === null ||
    occurredAt === null
  ) {
    return null;
  }
  return {
    kind: "transfer",
    ownerId: intent.ownerId,
    idempotencyKey: intent.idempotencyKey,
    sourceWalletId,
    destinationWalletId,
    amount,
    occurredAt,
  };
}

function matchesReceipt(response: unknown, frozen: FrozenIntent): boolean {
  if (!isRecord(response) || !isRecord(response.meta)) return false;
  const mutation = response.meta.mutation;
  if (!isRecord(mutation)) return false;
  const expectedOperation = frozen.kind === "transaction" ? "transaction.create" : "transfer.create";
  return (
    mutation.operation === expectedOperation &&
    mutation.idempotency_key === frozen.idempotencyKey &&
    mutation.status === "applied" &&
    typeof mutation.replayed === "boolean"
  );
}

function readRows(response: unknown, kind: FrozenIntent["kind"]): unknown[] | null {
  if (!isRecord(response)) return null;
  if (kind === "transaction") return isRecord(response.data) ? [response.data] : null;
  return Array.isArray(response.data) ? response.data : null;
}

function validateTransactionRows(rows: unknown[], intent: FrozenTransaction): string[] | null {
  if (rows.length !== 1) return null;
  const row = readRow(rows[0], intent.ownerId);
  if (!row) return null;

  if (
    row.wallet_id !== intent.walletId ||
    row.type !== intent.type ||
    row.amount !== intent.amount ||
    nullable(row.category_id) !== intent.categoryId ||
    nullable(row.jar_id) !== intent.jarId ||
    nullable(row.travel_event_id) !== intent.travelEventId ||
    row.included_in_reports !== intent.includedInReports ||
    nullable(row.transfer_id) !== null ||
    parseInstant(row.occurred_at) !== intent.occurredAt
  ) {
    return null;
  }
  return [row.id as string];
}

function validateTransferRows(rows: unknown[], intent: FrozenTransfer): string[] | null {
  if (rows.length !== 2) return null;

  const records = rows.map((row) => readRow(row, intent.ownerId));
  if (records.some((row) => row === null)) return null;
  const pairs = records as Record<string, unknown>[];

  const sourceRows = pairs.filter((row) => row.wallet_id === intent.sourceWalletId);
  const destinationRows = pairs.filter((row) => row.wallet_id === intent.destinationWalletId);
  if (sourceRows.length !== 1 || destinationRows.length !== 1) return null;

  const source = sourceRows[0];
  const destination = destinationRows[0];
  if (source.id === destination.id) return null;
  if (source.type !== "expense" || destination.type !== "income") return null;

  const transferId = nullable(source.transfer_id);
  if (!identifier(transferId) || nullable(destination.transfer_id) !== transferId) return null;

  for (const row of [source, destination]) {
    if (
      row.amount !== intent.amount ||
      row.included_in_reports !== false ||
      parseInstant(row.occurred_at) !== intent.occurredAt
    ) {
      return null;
    }
  }
  return [source.id as string, destination.id as string];
}

/**
 * A returned row must be an object with a nonempty unique id and belong to the
 * intent owner. Uniqueness is enforced by the caller over the full row set.
 */
function readRow(row: unknown, ownerId: string): Record<string, unknown> | null {
  if (!isRecord(row)) return null;
  if (!identifier(row.id) || row.owner_id !== ownerId) return null;
  return row;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCreateOperation(value: unknown): value is CreateReceiptOperation {
  return (OFFLINE_CREATE_OPERATIONS as readonly string[]).includes(value as string);
}

/** Nonempty, non-whitespace identifier with no NUL byte. */
function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !value.includes("\u0000");
}

function requiredIdentifier(value: unknown): string | null {
  return identifier(value) ? value : null;
}

/** `null` means absent, a string is the identifier, `undefined` is malformed. */
function nullableIdentifier(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return identifier(value) ? value : undefined;
}

function nullable(value: unknown): unknown {
  return value === undefined || value === null ? null : value;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Parses a strict RFC 3339 instant into epoch milliseconds, or returns null.
 * Components are round-tripped through a UTC Date so rolled-over dates such as
 * 2026-02-31 are rejected instead of silently becoming March 3.
 */
function parseInstant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = INSTANT_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7];
  const offsetSign = match[8];
  const offsetHour = match[9] ? Number(match[9]) : 0;
  const offsetMinute = match[10] ? Number(match[10]) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (offsetHour > 23 || offsetMinute > 59) return null;

  const millis = fraction ? Math.floor(Number(`0.${fraction}`) * 1000) : 0;
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, millis);

  if (
    instant.getUTCFullYear() !== year ||
    instant.getUTCMonth() !== month - 1 ||
    instant.getUTCDate() !== day ||
    instant.getUTCHours() !== hour ||
    instant.getUTCMinutes() !== minute ||
    instant.getUTCSeconds() !== second
  ) {
    return null;
  }

  const offsetMillis = (offsetSign === "-" ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60_000;
  return instant.getTime() - offsetMillis;
}
