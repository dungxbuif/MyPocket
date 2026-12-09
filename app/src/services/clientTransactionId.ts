/**
 * Deterministic client row IDs for queued ordinary `transaction.create`
 * intents.
 *
 * Native iOS does not let the server invent a row ID for an offline create.
 * `FinancialMutationQueue.derivedID`
 * (mobile-ios/MyPocketIOS/Core/Offline/FinancialMutationQueue.swift) derives a
 * stable RFC 4122 UUID from the frozen idempotency key and the intent role
 * (`row` for a transaction) so the local row, the queued intent and the
 * committed server row all share one identity across retries. This module
 * reproduces that derivation in the browser:
 *
 * 1. SHA-256 (Web Crypto) over the uppercase UUID key text joined with
 *    `|row`, exactly matching native `key.uuidString + "|" + suffix`;
 * 2. take the first 16 bytes, overwrite the version nibble
 *    (`byte[6] = 0x4?`) and variant bits (`byte[8] = 0x8?`);
 * 3. emit canonical lowercase UUID text.
 *
 * The derivation is pure: it never sends, stores or mutates anything, and the
 * same key always derives the same id. Every malformed key, unavailable or
 * failing digest fails closed with `null`; new-create callers stop before
 * enqueue rather than silently dropping the client ID. Historical durable
 * rows without an ID continue to replay their original frozen body.
 *
 * Contract: docs/work/tickets/WEB-OFFLINE-CREATED-ROW-DEPENDENCIES-20261210-DETAIL_DESIGN.md.
 */

/** Native suffix for the transaction row role of a create intent. */
export const CLIENT_ID_ROW_SUFFIX = "row";

/** Canonical lowercase UUID text, exactly what native `uuidString.lowercased()` emits. */
const CANONICAL_LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Bare UUID text in any hex case; native parity requires uppercase input normalization. */
const ANY_CASE_UUID_TEXT = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * True only for bare canonical lowercase UUID text. The outbox accepts this
 * shape alone when a create body advertises a client ID, matching what the
 * native UUID derivation produces and the server stores.
 */
export function isCanonicalLowercaseUuid(value: unknown): value is string {
  return typeof value === "string" && CANONICAL_LOWERCASE_UUID.test(value);
}

/** Hashes UTF-8 text with SHA-256 and resolves the raw digest bytes. */
export type ClientIdSha256 = (utf8Text: string) => Promise<Uint8Array>;

async function webCryptoSha256(text: string): Promise<Uint8Array> {
  const source = typeof globalThis !== "undefined" ? (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto : undefined;
  const subtle = source?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("Web Crypto SHA-256 is unavailable");
  }
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return new Uint8Array(digest);
}

/**
 * Derives the native-compatible client row UUID for a `transaction.create`
 * idempotency key, or resolves `null` when the key is not bare UUID text or
 * the digest fails. Callers freeze the result as `body.id` before the first
 * enqueue and must never derive a second ID for the same key.
 */
export async function deriveClientTransactionRowId(
  idempotencyKey: string,
  sha256: ClientIdSha256 = webCryptoSha256,
): Promise<string | null> {
  if (typeof idempotencyKey !== "string" || !ANY_CASE_UUID_TEXT.test(idempotencyKey)) return null;

  let digest: Uint8Array;
  try {
    // Native hashes `UUID.uuidString`, which is always uppercase; a lowercase
    // key from the web form must not derive a different identity.
    digest = await sha256(`${idempotencyKey.toUpperCase()}|${CLIENT_ID_ROW_SUFFIX}`);
  } catch {
    return null;
  }
  if (typeof digest?.length !== "number" || digest.length < 16) return null;

  const bytes = Array.from(digest.slice(0, 16));
  // RFC 4122 version 4 and variant bits, applied exactly like native.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return isCanonicalLowercaseUuid(id) ? id : null;
}
