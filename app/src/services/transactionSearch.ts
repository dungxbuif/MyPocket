/**
 * Pure search over already loaded MyPocket web transactions.
 *
 * Mirrors native `TransactionsViewModel.search`: the caller passes confirmed,
 * owner-scoped rows that already passed wallet/period filters. This module
 * never calls the server, paginates or persists anything.
 *
 * The module is intentionally dependency-free so it can be imported by both
 * the app bundle and the focused Node tests without pulling in network/auth
 * modules.
 */

export type SearchableCategory = {
  id: string;
  name: string;
};

export type SearchableWallet = {
  id: string;
  name: string;
};

export type SearchableTransaction = {
  owner_id?: string | null;
  wallet_id: string;
  category_id?: string | null;
  type: string;
  amount: number;
  note?: string | null;
  jar_name?: string | null;
  /** Native `with`: counterparties/people attached to a transaction. */
  with?: readonly string[] | null;
  /** Location aliases: the web API may expose snake_case or a plain label. */
  location?: string | null;
  location_label?: string | null;
};

export type TransactionSearchFilters = {
  query?: string;
  /** Exact native type filter: `income`, `expense` or `adjustment`. */
  type?: string;
  /** Exact category id filter. */
  categoryID?: string;
  /**
   * When non-empty, only rows with this owner id are searched. Rows without an
   * owner id are excluded because ownership cannot be verified.
   */
  ownerID?: string | null;
};

export type TransactionSearchCatalogs = {
  categories?: readonly SearchableCategory[];
  wallets?: readonly SearchableWallet[];
};

/**
 * Case- and accent-insensitive fold matching native `vi_VN` folding plus the
 * manual `đ` → `d` mapping (Vietnamese `đ` is a letter, not an accented `d`).
 */
function foldSearchText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");
}

/**
 * Filter already loaded transactions by keyword, type and category.
 *
 * Returns a new array preserving the input order (newest first as supplied).
 * Blank query with no type/category filter returns `[]`; a filter alone lists
 * its matches, matching native semantics. The keyword is treated as plain text.
 */
export function searchTransactions<T extends SearchableTransaction>(
  transactions: readonly T[],
  filters: TransactionSearchFilters = {},
  catalogs: TransactionSearchCatalogs = {},
): T[] {
  const query = (filters.query ?? "").trim();
  const type = filters.type ?? "";
  const categoryID = filters.categoryID ?? "";
  const ownerID = filters.ownerID ?? "";

  if (!query && !type && !categoryID) return [];

  const categoryNames = new Map<string, string>();
  for (const category of catalogs.categories ?? []) {
    categoryNames.set(category.id, category.name);
  }
  const walletNames = new Map<string, string>();
  for (const wallet of catalogs.wallets ?? []) {
    walletNames.set(wallet.id, wallet.name);
  }

  const needle = foldSearchText(query);
  const digitChars = [...query].filter((char) => char >= "0" && char <= "9");
  const nonSeparatorChars = [...query].filter(
    (char) => !/\s/.test(char) && char !== "." && char !== ",",
  );
  const amountQuery =
    digitChars.length > 0 && digitChars.length === nonSeparatorChars.length
      ? digitChars.join("")
      : "";

  const contains = (text?: string | null): boolean =>
    !!text && text.length > 0 && foldSearchText(text).includes(needle);

  return transactions.filter((transaction) => {
    if (ownerID && transaction.owner_id !== ownerID) return false;
    if (type && transaction.type !== type) return false;
    if (categoryID && transaction.category_id !== categoryID) return false;
    if (!query) return true;

    const categoryName = transaction.category_id
      ? categoryNames.get(transaction.category_id)
      : undefined;
    if (
      contains(categoryName) ||
      contains(transaction.note) ||
      contains(transaction.location) ||
      contains(transaction.location_label) ||
      contains(transaction.jar_name) ||
      contains(transaction.wallet_id ? walletNames.get(transaction.wallet_id) : undefined)
    ) {
      return true;
    }

    if ((transaction.with ?? []).some((person) => contains(person))) return true;

    return amountQuery.length > 0 && String(transaction.amount).includes(amountQuery);
  });
}
