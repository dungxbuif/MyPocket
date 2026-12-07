import { apiRequest } from "./api";
import { getStoredToken } from "./auth";
import { DEFAULT_ACCOUNT_TIMEZONE, dateKeyAt, isIanaTimezone } from "./accountTime";
import type { Category } from "./categories";
import type { Wallet } from "./wallets";
import type { Transaction } from "./transactions";

/**
 * Settings CSV export — web port of the native `TransactionCSV`
 * (mobile-ios SecondaryFeatureViews.swift) fed by the existing unpaginated
 * `GET /api/v1/transactions` owner ledger (transaction_handler.go).
 * Page contract: docs/design/pages/account-settings/README.md.
 *
 * This module holds no module-level cache: every export fetches transactions,
 * wallets and categories fresh with the current stored token, so a previous
 * owner's data can never be re-used. The CSV exists only in memory until the
 * Blob download; it is never written to any storage.
 */

/** Columns and order mirror the native TransactionCSV header exactly. */
export const SETTINGS_CSV_HEADER = ["Ngày", "Loại", "Ví", "Danh mục", "Số tiền", "Ghi chú", "Với", "Địa điểm"] as const;

/**
 * S1 optional detail fields. The server includes `with` and `location_label`
 * when present (entity.Transaction `json:"with,omitempty"` / `json:"location_label,omitempty"`),
 * so the columns render empty until the deployed payload carries them.
 */
export type SettingsExportTransaction = Transaction & {
  with?: string[] | null;
  location_label?: string | null;
};

export type OwnerLedgerSnapshot = {
  transactions: SettingsExportTransaction[];
  walletNames: Record<string, string>;
  categoryNames: Record<string, string>;
  timezone: string;
};

const TRANSACTIONS_PATH = "/api/v1/transactions";
const WALLETS_PATH = "/api/v1/wallets";
const CATEGORIES_PATH = "/api/v1/categories";

/** UTF-8 BOM, matching the native `"\u{FEFF}" + csv` file so spreadsheets detect the encoding. */
export const SETTINGS_CSV_UTF8_BOM = "\uFEFF";

export function resolveExportTimezone(timezone: string): string {
  return isIanaTimezone(timezone) ? timezone : DEFAULT_ACCOUNT_TIMEZONE;
}

/** Kind labels mirror the native `kind` helper, including the unknown-type fallback. */
export function transactionKindLabel(transaction: Pick<SettingsExportTransaction, "type" | "adjustment_direction" | "transfer_id">): string {
  if (transaction.transfer_id) return "Chuyển ví";
  switch (transaction.type) {
    case "income":
      return "Thu";
    case "expense":
      return "Chi";
    case "adjustment":
      return transaction.adjustment_direction === "increase" ? "Điều chỉnh tăng" : "Điều chỉnh giảm";
    default:
      return String(transaction.type);
  }
}

/**
 * CSV-injection defusing: free-text cells that a spreadsheet could evaluate
 * (=, +, -, @, tab, CR) get a leading apostrophe like mainstream spreadsheet
 * escape conventions. This is a deliberate web hardening over native, which
 * has no formula guard; date/kind/amount cells never start with these and are
 * never passed through this function.
 */
export function defuseCSVFormula(value: string): string {
  if (value && ["=", "+", "-", "@", "\t", "\r"].includes(value[0])) return `'${value}`;
  return value;
}

/**
 * Escaping matches the native `cell` helper: wrap in double quotes when the
 * value contains a comma, quote or line break, doubling inner quotes. A lone
 * \r also triggers quoting (web hardening: native would emit a corrupt line).
 */
export function escapeCSVCell(value: string): string {
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

export function csvTextCell(value: string): string {
  return escapeCSVCell(defuseCSVFormula(value));
}

function occurredEpochMs(transaction: Pick<SettingsExportTransaction, "occurred_at">): number {
  const epochMs = Date.parse(transaction.occurred_at);
  return Number.isFinite(epochMs) ? epochMs : 0;
}

/**
 * Builds the CSV body (no BOM). Rows are `occurred_at` descending like the
 * native sort; exact timestamp ties fall back to `id` descending so exports
 * are deterministic. An unparseable timestamp renders an empty date — this
 * export refuses to fabricate a date for financial rows (native would print
 * "today"; documented deviation).
 */
export function makeSettingsCSV(
  transactions: SettingsExportTransaction[],
  walletNames: Record<string, string>,
  categoryNames: Record<string, string>,
  timezone: string,
): string {
  const zone = resolveExportTimezone(timezone);
  const ordered = [...transactions].sort(
    (a, b) => occurredEpochMs(b) - occurredEpochMs(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  const header = SETTINGS_CSV_HEADER.join(",");
  const rows = ordered.map(transaction => {
    const cells = [
      dateKeyAt(transaction.occurred_at, zone),
      transactionKindLabel(transaction),
      csvTextCell(walletNames[transaction.wallet_id] ?? ""),
      csvTextCell((transaction.category_id ? categoryNames[transaction.category_id] : undefined) ?? ""),
      String(transaction.amount),
      csvTextCell(transaction.note ?? ""),
      csvTextCell((transaction.with ?? []).join("; ")),
      csvTextCell(transaction.location_label ?? ""),
    ];
    return cells.join(",");
  });
  return [header, ...rows].join("\n") + "\n";
}

/** `mypocket-giao-dich-YYYY-MM-DD.csv`; native names it with the device-local date, web uses the account timezone. */
export function settingsExportFilename(timezone: string, now = new Date()): string {
  return `mypocket-giao-dich-${dateKeyAt(now, resolveExportTimezone(timezone))}.csv`;
}

/**
 * Fetches the whole owner ledger plus wallet/category names in parallel.
 * `signal` is forwarded through the shared transport's `RequestInit` to the
 * underlying fetch so an owner switch can abort the network read mid-flight.
 * Every call re-reads the current session token; no result is cached.
 */
export async function fetchOwnerLedgerSnapshot(timezone: string, signal?: AbortSignal): Promise<OwnerLedgerSnapshot> {
  const [transactions, wallets, categories] = await Promise.all([
    apiRequest<SettingsExportTransaction[]>(TRANSACTIONS_PATH, { signal }, getStoredToken()),
    apiRequest<Wallet[]>(WALLETS_PATH, { signal }, getStoredToken()),
    apiRequest<Category[]>(CATEGORIES_PATH, { signal }, getStoredToken()),
  ]);
  return {
    transactions,
    walletNames: Object.fromEntries(wallets.map(wallet => [wallet.id, wallet.name])),
    categoryNames: Object.fromEntries(categories.map(category => [category.id, category.name])),
    timezone: resolveExportTimezone(timezone),
  };
}

function abortError(): Error {
  const error = new Error("The export was aborted before download.");
  error.name = "AbortError";
  return error;
}

export type SettingsExportOutcome =
  | { status: "exported"; rowCount: number; filename: string }
  | { status: "empty"; rowCount: 0 };

export type SettingsCSVDownload = (content: string, filename: string) => void;

/**
 * Triggers the file download: a `text/csv;charset=utf-8` Blob over the BOM +
 * CSV content through a programmatic anchor click. The created object URL is
 * revoked one tick after the click, once the browser has dereferenced the
 * blob for the download; the URL never lives in longer-lived state.
 */
export function downloadSettingsCSV(content: string, filename: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/**
 * One export run: fetch fresh → discard when the request was aborted after the
 * network completed (owner switched) → build CSV → empty ledger downloads
 * nothing → otherwise download the BOM-prefixed file through `download`
 * (injectable for tests). Nothing is cached or persisted anywhere.
 */
export async function exportOwnerTransactionsCSV(options: {
  timezone: string;
  signal?: AbortSignal;
  now?: Date;
  download?: SettingsCSVDownload;
}): Promise<SettingsExportOutcome> {
  const { timezone, signal, now = new Date(), download = downloadSettingsCSV } = options;
  const snapshot = await fetchOwnerLedgerSnapshot(timezone, signal);
  if (signal?.aborted) throw abortError();
  const rowCount = snapshot.transactions.length;
  if (rowCount === 0) return { status: "empty", rowCount: 0 };
  const csv = makeSettingsCSV(snapshot.transactions, snapshot.walletNames, snapshot.categoryNames, snapshot.timezone);
  const filename = settingsExportFilename(snapshot.timezone, now);
  if (signal?.aborted) throw abortError();
  download(SETTINGS_CSV_UTF8_BOM + csv, filename);
  return { status: "exported", rowCount, filename };
}
