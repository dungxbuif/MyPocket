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
 * New ordinary creates may advertise a deterministic client row ID as
 * `body.id` (see ./clientTransactionId.ts). When it is present the returned
 * transaction ID — and therefore the resource ID this validation reports —
 * must equal it, so a server row can never be applied against a create that
 * froze a different identity. A mismatch stays retryable (`ACK_UNVERIFIED` at
 * the sender), never success. Historic create bodies without an ID keep the
 * same contract as before this field existed.
 *
 * Contract: docs/guides/offline-sync-api.md and
 * docs/work/tickets/WEB-OFFLINE-RUNTIME-20261208-DETAIL_DESIGN.md.
 * Native reference: OutboxAcknowledgement in
 * mobile-ios/MyPocketIOS/Core/Offline/OutboxModels.swift.
 */

import { isCanonicalLowercaseUuid } from "./clientTransactionId";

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
  | { ok: true; resourceIds: string[]; resourceVersion?: number }
  | { ok: false; reason: CreateReceiptFailureReason };

type FrozenTransaction = {
  kind: "transaction";
  ownerId: string;
  idempotencyKey: string;
  /** Deterministic client row ID frozen as `body.id`; null keeps the historic no-ID shape. */
  clientId: string | null;
  walletId: string;
  type: "income" | "expense";
  amount: number;
  occurredAt: number;
  categoryId: string | null;
  jarId: string | null;
  travelEventId: string | null;
  includedInReports: boolean;
  /** Effective people the server must have stored ([] when the create wrote none). */
  expectedWith: string[];
  /** Effective place the server must have stored (null when the create wrote none). */
  expectedLocation: string | null;
  /** Effective reminder instant the server must have stored (null when create wrote none). */
  expectedRemindAt: number | null;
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

  if (!resourceIds) return { ok: false, reason: "invalid_resource" };
  if (frozen.kind === "transaction" && frozen.clientId !== null) {
    const row = rows[0];
    const resourceVersion = isRecord(row) ? positiveInteger(row.version) : null;
    if (resourceVersion === null) return { ok: false, reason: "invalid_resource" };
    return { ok: true, resourceIds, resourceVersion };
  }
  return { ok: true, resourceIds };
}

export const OFFLINE_MUTATION_RECEIPT_OPERATIONS = ["transaction.update", "transaction.delete"] as const;
export type MutationReceiptOperation = (typeof OFFLINE_MUTATION_RECEIPT_OPERATIONS)[number];

export type MutationReceiptIntent = {
  ownerId: string;
  operation: MutationReceiptOperation;
  idempotencyKey: string;
  /** Server row id for the exact edit/delete target. */
  targetId: string;
  body: unknown;
};

type FrozenUpdate = {
  kind: "update";
  ownerId: string;
  idempotencyKey: string;
  targetId: string;
  expectedVersion: number;
  walletId: string;
  type: "income" | "expense";
  amount: number;
  occurredAt: number;
  categoryId: string | null;
  jarId: string | null;
  note: string | null;
  includedInReports: boolean;
  /** True when the frozen PATCH wrote `with`; the echoed list must then match. */
  withWritten: boolean;
  withWrite: string[];
  /** True when the frozen PATCH wrote `location_label`; the echoed value must then match. */
  locationWritten: boolean;
  locationWrite: string | null;
  /** True when the frozen PATCH wrote `remind_at`; the echoed instant must then match. */
  remindAtWritten: boolean;
  remindAtWrite: number | null;
};

/** Shape-checks a frozen `transaction_details_v1` / `transaction_reminders_v1` write; undefined = absent, null = malformed. */
function frozenDetailWrites(body: Record<string, unknown>): { with?: string[]; location?: string | null; remindAt?: number | null } | null {
  const writes: { with?: string[]; location?: string | null; remindAt?: number | null } = {};
  if (Object.prototype.hasOwnProperty.call(body, "remind_at")) {
    const remind = body.remind_at;
    if (typeof remind !== "string") return null;
    if (remind === "") {
      writes.remindAt = null;
    } else {
      const parsed = parseInstant(remind);
      if (parsed === null) return null;
      writes.remindAt = parsed;
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, "with")) {
    const people = body.with;
    if (!Array.isArray(people) || !people.every((name) => typeof name === "string")) return null;
    writes.with = people as string[];
  }
  if (Object.prototype.hasOwnProperty.call(body, "location_label")) {
    const location = body.location_label;
    if (typeof location !== "string") return null;
    writes.location = location.trim() === "" ? null : location;
  }
  return writes;
}

/** The reminder instant a response row effectively carries (Go omits it when null). */
function echoedRemindAt(row: Record<string, unknown>): number | null | undefined {
  const value = row.remind_at;
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const parsed = parseInstant(value);
  return parsed === null ? undefined : parsed;
}

/** The `with` list a response row effectively carries (Go omits it when empty). */
function echoedPeople(row: Record<string, unknown>): string[] | null {
  const value = row.with;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((name) => typeof name === "string")) return null;
  return value as string[];
}

/** The place a response row effectively carries (Go omits it when null). */
function echoedLocation(row: Record<string, unknown>): string | null | undefined {
  const value = row.location_label;
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function samePeople(left: readonly string[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

type FrozenDelete = {
  kind: "delete";
  ownerId: string;
  idempotencyKey: string;
  targetId: string;
  expectedVersion: number;
};

type FrozenMutation = FrozenUpdate | FrozenDelete;

/** A resource entry in `meta.mutation.resources`. */
type MutationResource = {
  type: "transaction";
  id: string;
  version: number;
};

/**
 * Validates a keyed Mutation-Contract 2 edit/delete response. A verified update
 * must return the same row at exactly `expected_version + 1`; a verified delete
 * must name the deleted id and its pre-delete version. Anything else is
 * retryable, never success.
 */
export function validateMutationReceipt(
  intent: MutationReceiptIntent,
  response: unknown,
): CreateReceiptValidation {
  const frozen = freezeMutation(intent);
  if (!frozen) return { ok: false, reason: "invalid_intent" };
  if (!matchesOperationReceipt(response, frozen.kind === "update" ? "transaction.update" : "transaction.delete", frozen.idempotencyKey)) {
    return { ok: false, reason: "invalid_receipt" };
  }

  const resources = readMutationResources(response);
  if (!resources) return { ok: false, reason: "invalid_receipt" };

  return frozen.kind === "update"
    ? validateUpdateData(response, resources, frozen)
    : validateDeleteData(response, resources, frozen);
}

function freezeMutation(intent: unknown): FrozenMutation | null {
  if (!isRecord(intent)) return null;
  if (!identifier(intent.ownerId) || !identifier(intent.idempotencyKey) || !identifier(intent.targetId)) return null;
  if (!isRecord(intent.body)) return null;

  if (intent.operation === "transaction.update") {
    const body = intent.body;
    // This slice never changes travel through the ordinary PATCH, so a frozen
    // travel field must fail closed instead of being silently ignored.
    if (Object.prototype.hasOwnProperty.call(body, "travel_event_id")) return null;
    if (Object.prototype.hasOwnProperty.call(body, "auto_link_travel")) return null;
    const expectedVersion = positiveInteger(body.expected_version);
    const walletId = requiredIdentifier(body.wallet_id);
    const type = body.type === "income" || body.type === "expense" ? body.type : null;
    const amount = positiveInteger(body.amount);
    const occurredAt = parseInstant(body.occurred_at);
    const categoryId = nullableIdentifier(body.category_id);
    const jarId = nullableIdentifier(body.jar_id);
    const note = nullableText(body.note);
    if (
      !expectedVersion ||
      !walletId ||
      !type ||
      amount === null ||
      occurredAt === null ||
      categoryId === undefined ||
      jarId === undefined ||
      note === undefined ||
      typeof body.included_in_reports !== "boolean"
    ) {
      return null;
    }
    // Ordinary PATCH detail writes are optional, but a frozen `remind_at` —
    // even a null one — is never a web field and fails the intent.
    const detailWrites = frozenDetailWrites(body);
    if (detailWrites === null) return null;
    return {
      kind: "update",
      ownerId: intent.ownerId,
      idempotencyKey: intent.idempotencyKey,
      targetId: intent.targetId,
      expectedVersion,
      walletId,
      type,
      amount,
      occurredAt,
      categoryId,
      jarId,
      note,
      includedInReports: body.included_in_reports,
      withWritten: Object.prototype.hasOwnProperty.call(detailWrites, "with"),
      withWrite: detailWrites.with ?? [],
      locationWritten: Object.prototype.hasOwnProperty.call(detailWrites, "location"),
      locationWrite: detailWrites.location ?? null,
      remindAtWritten: Object.prototype.hasOwnProperty.call(detailWrites, "remindAt"),
      remindAtWrite: detailWrites.remindAt ?? null,
    };
  }

  if (intent.operation !== "transaction.delete") return null;
  const deleteBody = intent.body;
  const deleteKeys = Object.keys(deleteBody);
  if (deleteKeys.length !== 1 || deleteKeys[0] !== "expected_version") return null;
  const expectedVersion = positiveInteger(deleteBody.expected_version);
  if (!expectedVersion) return null;
  return {
    kind: "delete",
    ownerId: intent.ownerId,
    idempotencyKey: intent.idempotencyKey,
    targetId: intent.targetId,
    expectedVersion,
  };
}

function matchesOperationReceipt(response: unknown, operation: MutationReceiptOperation, key: string): boolean {
  if (!isRecord(response) || !isRecord(response.meta)) return false;
  const mutation = response.meta.mutation;
  if (!isRecord(mutation)) return false;
  return (
    mutation.operation === operation &&
    mutation.idempotency_key === key &&
    mutation.status === "applied" &&
    typeof mutation.replayed === "boolean"
  );
}

function readMutationResources(response: unknown): MutationResource[] | null {
  if (!isRecord(response) || !isRecord(response.meta) || !isRecord(response.meta.mutation)) return null;
  const resources = response.meta.mutation.resources;
  if (!Array.isArray(resources)) return null;
  const parsed: MutationResource[] = [];
  for (const raw of resources) {
    if (!isRecord(raw)) return null;
    if (raw.type !== "transaction") return null;
    if (!identifier(raw.id)) return null;
    const version = positiveInteger(raw.version);
    if (version === null) return null;
    parsed.push({ type: "transaction", id: raw.id, version });
  }
  return parsed;
}

function validateUpdateData(
  response: unknown,
  resources: MutationResource[],
  intent: FrozenUpdate,
): CreateReceiptValidation {
  if (resources.length !== 1) return { ok: false, reason: "invalid_resource" };
  if (!isRecord(response) || !isRecord(response.data)) return { ok: false, reason: "invalid_receipt" };
  const row = response.data;
  if (row.id !== intent.targetId || row.owner_id !== intent.ownerId) {
    return { ok: false, reason: "invalid_resource" };
  }
  const nextVersion = intent.expectedVersion + 1;
  if (positiveInteger(row.version) !== nextVersion) return { ok: false, reason: "invalid_resource" };
  const matches = resources.filter((resource) => resource.id === intent.targetId);
  if (matches.length !== 1 || matches[0].version !== nextVersion) {
    return { ok: false, reason: "invalid_resource" };
  }
  if (
    row.wallet_id !== intent.walletId ||
    row.type !== intent.type ||
    row.amount !== intent.amount ||
    nullable(row.category_id) !== intent.categoryId ||
    nullable(row.jar_id) !== intent.jarId ||
    nullable(row.note) !== intent.note ||
    row.included_in_reports !== intent.includedInReports ||
    nullable(row.transfer_id) !== null ||
    parseInstant(row.occurred_at) !== intent.occurredAt
  ) {
    return { ok: false, reason: "invalid_resource" };
  }
  // Only the detail keys this PATCH wrote are constrained: an omitted key
  // preserved the stored value (including a native-set reminder), so only a
  // dropped or altered echo of an explicit write keeps the edit retryable.
  if (intent.withWritten) {
    const echoedWith = echoedPeople(row);
    if (echoedWith === null || !samePeople(intent.withWrite, echoedWith)) {
      return { ok: false, reason: "invalid_resource" };
    }
  }
  if (intent.locationWritten) {
    const echoedRowLocation = echoedLocation(row);
    if (echoedRowLocation === undefined || echoedRowLocation !== intent.locationWrite) {
      return { ok: false, reason: "invalid_resource" };
    }
  }
  if (intent.remindAtWritten) {
    const echoedRowRemind = echoedRemindAt(row);
    if (echoedRowRemind === undefined || echoedRowRemind !== intent.remindAtWrite) {
      return { ok: false, reason: "invalid_resource" };
    }
  }
  return { ok: true, resourceIds: [intent.targetId], resourceVersion: nextVersion };
}

function validateDeleteData(
  response: unknown,
  resources: MutationResource[],
  intent: FrozenDelete,
): CreateReceiptValidation {
  if (resources.length !== 1) return { ok: false, reason: "invalid_resource" };
  if (!isRecord(response) || !Array.isArray(response.data) || response.data.length !== 1) {
    return { ok: false, reason: "invalid_receipt" };
  }
  const removed = response.data[0];
  if (!isRecord(removed) || removed.id !== intent.targetId) {
    return { ok: false, reason: "invalid_resource" };
  }
  const matches = resources.filter((resource) => resource.id === intent.targetId);
  if (matches.length !== 1 || matches[0].version !== intent.expectedVersion) {
    return { ok: false, reason: "invalid_resource" };
  }
  return { ok: true, resourceIds: [intent.targetId] };
}

function freezeIntent(intent: unknown): FrozenIntent | null {
  if (!isRecord(intent)) return null;
  if (!identifier(intent.ownerId) || !identifier(intent.idempotencyKey)) return null;
  if (!isCreateOperation(intent.operation) || !isRecord(intent.body)) return null;

  if (intent.operation === "transaction.create") {
    const body = intent.body;
    // A frozen client ID is optional but, once advertised, must be the exact
    // canonical lowercase UUID the outbox accepted; anything else fails the
    // intent instead of letting a foreign identity commit under this key.
    // An explicit null keeps the historic no-ID shape.
    const clientId = body.id === undefined || body.id === null ? null : isCanonicalLowercaseUuid(body.id) ? body.id : null;
    if (body.id !== undefined && body.id !== null && clientId === null) return null;
    // Replay must never re-apply travel defaults: the frozen body proves the
    // explicit trip/no-trip choice made when the owner saved the draft.
    if (body.auto_link_travel !== false) return null;
    // A web create never writes a reminder and never carries detail write keys
    // in any other shape; `remind_at` in the frozen body fails the intent.
    const detailWrites = frozenDetailWrites(body);
    if (detailWrites === null) return null;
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
      clientId,
      walletId,
      type,
      amount,
      occurredAt,
      categoryId,
      jarId,
      travelEventId,
      includedInReports: body.included_in_reports,
      // Absent keys mean the server default: empty people, no place, no reminder.
      expectedWith: detailWrites.with ?? [],
      expectedLocation: detailWrites.location ?? null,
      expectedRemindAt: detailWrites.remindAt ?? null,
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

  // When the create advertised a client ID, only the row carrying that exact
  // identity is proof of this intent; any other returned (or resource) ID is a
  // mismatch the sender must keep retryable, never apply as success.
  if (intent.clientId !== null && row.id !== intent.clientId) return null;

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
  // Echoed `remind_at` must match the frozen create write (null when omitted).
  const echoedRowRemind = echoedRemindAt(row);
  if (echoedRowRemind === undefined || echoedRowRemind !== intent.expectedRemindAt) return null;
  // The details the server actually stored must echo the frozen writes; the
  // Go contract omits `with` when empty and `location_label` when null.
  const echoedWith = echoedPeople(row);
  if (echoedWith === null || !samePeople(intent.expectedWith, echoedWith)) return null;
  const echoedRowLocation = echoedLocation(row);
  if (echoedRowLocation === undefined || echoedRowLocation !== intent.expectedLocation) return null;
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

/** `null`/absent note is empty; a string is kept verbatim; anything else fails. */
function nullableText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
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
