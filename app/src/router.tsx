import { createRootRoute, createRoute, createRouter, stringifySearchWith } from "@tanstack/react-router";
import { FinancePrototypePage } from "./atomic/pages/FinancePrototypePage";

const rootRoute = createRootRoute({
  component: FinancePrototypePage,
});

// Plain-string search params, end to end. The router defaults JSON-parse
// search values (`?search=1` became the number 1, so `=== "1"` validation
// dropped it; the bundled decoder still coerces digits through qss.toValue)
// and JSON-quote parseable strings when serializing (`"1"` became
// `?search=%221%22`). Values stay exact strings both ways so a deep link and
// an in-app navigation produce one canonical URL. All routes use string
// scalars only. See docs/work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md.
const parsePlainSearch = (searchStr: string): Record<string, unknown> => {
  const result: Record<string, unknown> = {};
  const query = searchStr.startsWith("?") ? searchStr.slice(1) : searchStr;
  for (const [key, value] of new URLSearchParams(query)) if (!(key in result)) result[key] = value;
  return result;
};
const stringifyPlainSearch = stringifySearchWith(JSON.stringify);

// `search=1` opens the Transactions search sheet. Accept every encoding the
// shipped builds could produce — bare `1`, JSON-parsed number 1 and the
// JSON-quoted string `"1"` produced by the former header navigation — so old
// deep links still open search after refresh; anything else stays closed.
// Exported for the focused navigation contract test
// (app/scripts/transactions-search-navigation.test.mjs).
export function normalizeTransactionsSearchFlag(value: unknown): "1" | undefined {
  if (value === 1) return "1";
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const unquoted = trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"") ? trimmed.slice(1, -1) : trimmed;
  return unquoted === "1" ? "1" : undefined;
}

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/" });
const transactionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "transactions",
  validateSearch: (search: Record<string, unknown>): { wallet_id?: string; search?: string } => ({
    wallet_id: typeof search.wallet_id === "string" && search.wallet_id.trim() ? search.wallet_id : undefined,
    search: normalizeTransactionsSearchFlag(search.search),
  }),
});
const budgetsRoute = createRoute({ getParentRoute: () => rootRoute, path: "budgets" });
const accountBudgetsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/budgets" });
const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "assistant",
  validateSearch: (search: Record<string, unknown>): { month?: string; jar_id?: string } => ({
    month: typeof search.month === "string" ? search.month : undefined,
    jar_id: typeof search.jar_id === "string" ? search.jar_id : undefined,
  }),
});
const jarsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "jars",
  validateSearch: (search: Record<string, unknown>) => ({ month: typeof search.month === "string" ? search.month : undefined }),
});
const monthDetailRoute = createRoute({ getParentRoute: () => rootRoute, path: "months/$month" });
const reportsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "reports",
  validateSearch: (search: Record<string, unknown>): { month?: string } => ({ month: typeof search.month === "string" ? search.month : undefined }),
});
const accountRoute = createRoute({ getParentRoute: () => rootRoute, path: "account" });
const groupsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/groups" });
const groupNewRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/groups/new" });
const groupEditRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/groups/$categoryId/edit" });
const walletsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/wallets" });
const walletDetailRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/wallets/$walletId" });
const feedbackRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/feedback" });
const recurringRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/recurring" });
const obligationsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/obligations" });
const travelRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/travel" });
const portfolioRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/portfolio" });
const creditRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/credit" });
const notificationsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/notifications" });
const bankImportsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/bank-imports" });
const apiKeysRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/api-keys" });
const accountSettingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "account/settings" });
const authRoute = createRoute({ getParentRoute: () => rootRoute, path: "auth/google" });
const authCallbackRoute = createRoute({ getParentRoute: () => rootRoute, path: "auth/callback" });

const routeTree = rootRoute.addChildren([
  indexRoute,
  transactionsRoute,
  budgetsRoute,
  accountBudgetsRoute,
  assistantRoute,
  reportsRoute,
  jarsRoute,
  monthDetailRoute,
  // reportsRoute,
  accountRoute,
  groupsRoute,
  groupNewRoute,
  groupEditRoute,
  walletsRoute,
  walletDetailRoute,
  feedbackRoute,
  recurringRoute,
  obligationsRoute,
  travelRoute,
  portfolioRoute,
  creditRoute,
  notificationsRoute,
  bankImportsRoute,
  apiKeysRoute,
  accountSettingsRoute,
  authRoute,
  authCallbackRoute,
]);

export const router = createRouter({
  routeTree,
  parseSearch: parsePlainSearch,
  stringifySearch: stringifyPlainSearch,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
