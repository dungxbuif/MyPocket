import { strict as assert } from "node:assert";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  const fs = await import("node:fs/promises");

  // 1. Real router search serialization: values stay plain strings both ways.
  //    The shipped defect was two mismatched encodings: `?search=1` parsed as
  //    JSON number 1 (dropped by validation) while in-app navigation produced
  //    JSON-quoted `?search=%221%22`. See
  //    docs/work/tickets/WEB-MOBILE-PARITY-20261208-DETAIL_DESIGN.md.
  const { router, normalizeTransactionsSearchFlag } = await server.ssrLoadModule("/src/router.tsx");
  const routePaths = router.routeTree.children.map(route => route.path).filter(Boolean);
  assert.ok(routePaths.includes("transactions"), "route tree must include transactions");
  const transactionsRoute = router.routeTree.children.find(route => route.path === "transactions");
  const validateSearch = transactionsRoute?.options?.validateSearch;
  assert.equal(typeof validateSearch, "function", "transactions route must keep validateSearch");
  assert.equal(router.options.parseSearch("?search=1").search, "1", "direct ?search=1 must parse as the string \"1\"");
  assert.equal(router.options.stringifySearch({ search: "1" }), "?search=1", "serializing the flag must not JSON-quote it into ?search=%221%22");
  assert.equal(router.options.stringifySearch({ wallet_id: "wallet-9", search: "1" }), "?wallet_id=wallet-9&search=1", "header-style search must keep wallet_id and serialize plainly");

  // 2. validateSearch keeps the same normalized flag for every encoding that
  //    can reach the URL: direct ?search=1 and the legacy JSON-quoted form.
  assert.equal(typeof normalizeTransactionsSearchFlag, "function", "router must export the search-flag normalizer for normalizing validated route search");
  const directParsed = router.options.parseSearch("?search=1&wallet_id=wallet-9");
  assert.equal(directParsed.search, "1", "?search=1 must not be JSON-coerced to the number 1 before validation");
  assert.deepEqual(
    validateSearch(directParsed),
    { wallet_id: "wallet-9", search: "1" },
    "deep link /transactions?search=1&wallet_id=... must keep both params",
  );
  const legacyParsed = router.options.parseSearch("?search=%221%22");
  assert.equal(legacyParsed.search, '"1"', "the legacy header encoding still parses to a quote-wrapped string");
  assert.equal(validateSearch(legacyParsed).search, "1", "legacy ?search=%221%22 deep links must normalize back to the open flag");
  assert.equal(normalizeTransactionsSearchFlag(1), "1", "JSON-parsed number 1 (old default parser output) must also normalize open");
  for (const bad of ["0", "true", "11", '"0"', "01", true, null, undefined, {}]) {
    assert.equal(normalizeTransactionsSearchFlag(bad), undefined, `only the search-open flag must normalize open, got: ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(
    validateSearch({ search: "0" }),
    { wallet_id: undefined, search: undefined },
    "only search=1 opens search mode; other values are dropped",
  );
  assert.deepEqual(
    validateSearch({ wallet_id: "  " }),
    { wallet_id: undefined, search: undefined },
    "blank wallet_id stays dropped",
  );

  // 3. Header click end to end: the exact header navigation payload builds a
  //    real URL through the actual router (memory history initializes the
  //    store so buildLocation runs the real match/serialization path) with a
  //    readable ?search=1 (no JSON quotes), preserving wallet_id.
  const { createRouter: createTestRouter, createMemoryHistory } = await import("@tanstack/react-router");
  const headerRouter = createTestRouter({
    routeTree: router.routeTree,
    parseSearch: router.options.parseSearch,
    stringifySearch: router.options.stringifySearch,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const walletID = "wallet-9";
  const headerHref = headerRouter.buildLocation({
    to: "/transactions",
    search: { ...(walletID ? { wallet_id: walletID } : {}), search: "1" },
  }).href;
  assert.ok(!headerHref.includes("%221%22"), `header URL must not JSON-quote the flag: ${headerHref}`);
  assert.ok(!headerHref.includes("%22"), `header URL must not quote any search value: ${headerHref}`);
  const headerURL = new URL(headerHref, "https://app.test");
  assert.equal(headerURL.searchParams.get("search"), "1", "header click lands on ?search=1");
  assert.equal(headerURL.searchParams.get("wallet_id"), "wallet-9", "header click preserves wallet_id");
  const roundTripped = router.options.stringifySearch(validateSearch(router.options.parseSearch(headerURL.search)));
  assert.deepEqual(
    roundTripped.replace(/^\?/, "").split("&").sort(),
    "?wallet_id=wallet-9&search=1".replace(/^\?/, "").split("&").sort(),
    "direct load of the header URL must canonicalize to the same params",
  );

  // 4. Panel opens on every real serialized form (direct, header-built and
  //    legacy quoted URLs) and stays closed otherwise, including the close URL.
  const { transactionsSearchOpen } = await server.ssrLoadModule("/src/atomic/organisms/TransactionsPanel.tsx");
  assert.equal(typeof transactionsSearchOpen, "function", "panel must export its URL-driven search-open reader");
  assert.equal(transactionsSearchOpen(headerURL.search), true, "header click URL must open search after refresh");
  assert.equal(transactionsSearchOpen("?search=1"), true, "direct ?search=1 deep link must open search after refresh");
  assert.equal(transactionsSearchOpen("?wallet_id=wallet-9&search=1"), true, "search flag must survive a wallet_id deep link");
  assert.equal(transactionsSearchOpen("?search=%221%22"), true, "legacy JSON-quoted deep link must still open search");
  assert.equal(transactionsSearchOpen("search=1"), true, "a stripped-? search string (typed router value) must still open search");
  assert.equal(transactionsSearchOpen(""), false, "no query means search closed");
  assert.equal(transactionsSearchOpen("?wallet_id=wallet-9"), false, "wallet deep link without the flag stays closed");
  assert.equal(transactionsSearchOpen("?search=0"), false, "search=0 stays closed");
  assert.equal(transactionsSearchOpen("?search=%220%22"), false, "quoted 0 stays closed");
  assert.equal(transactionsSearchOpen("?search=foo"), false, "arbitrary search values stay closed");

  // 5. Close behavior: dropping the flag keeps wallet_id and cannot reopen search.
  const { transactionsSearch } = await server.ssrLoadModule("/src/services/walletNavigation.ts");
  const closeQuery = router.options.stringifySearch({ ...transactionsSearch("wallet-9") });
  assert.equal(closeQuery, "?wallet_id=wallet-9", "closing search keeps wallet_id and drops the flag");
  assert.equal(transactionsSearchOpen(closeQuery), false, "the close URL must not reopen search");
  assert.equal(router.options.stringifySearch({ ...transactionsSearch("") }), "", "closing search from the unfiltered wallet view returns to plain /transactions");

  // 6. AppHeader: the header search button navigates to /transactions?search=1 through the typed router.
  const headerSource = await fs.readFile(new URL("../src/atomic/organisms/AppHeader.tsx", import.meta.url), "utf8");
  assert.match(headerSource, /Tìm kiếm giao dịch/, "header search must have an accessible Vietnamese label");
  assert.match(
    headerSource,
    /navigate\(\{ to: "\/transactions", search: \{ \.\.\.\(walletID \? \{ wallet_id: walletID \} : \{\}\), search: "1" \} \}\)/,
    "header search must navigate to /transactions with search: \"1\", preserving wallet_id",
  );
  assert.match(headerSource, /walletIDFromTransactionsSearch\(location\.searchStr\)/, "header must reuse the wallet_id deep-link parser");
  assert.match(headerSource, /\/account\/notifications/, "header bell navigation to notifications must be preserved");

  // 7. TransactionsPanel: pure client-side search over already loaded owner-scoped rows.
  const transactionSource = await fs.readFile(new URL("../src/atomic/organisms/TransactionsPanel.tsx", import.meta.url), "utf8");
  assert.match(transactionSource, /searchTransactions\(visible, \{ query: searchQuery, type: searchType, categoryID: searchCategoryID, ownerID: ownerID \|\| null \}/, "panel must call the pure searchTransactions helper on the wallet/period-filtered rows with owner scoping");
  assert.doesNotMatch(transactionSource, /\/api\/v1\/transactions\/search/, "no invented server search endpoint");
  assert.doesNotMatch(transactionSource, /transactions\?(q|query)=/, "search must be local, not a server query string");
  // URL-driven open state so a deep-link refresh reopens search; the reader
  // normalizes the same encodings as the router (section 4 proves behavior).
  assert.match(transactionSource, /const searchOpen = transactionsSearchOpen\(location\.searchStr\)/, "search mode must derive from the normalized URL reader");
  // Accessible keyword/type/category filters appear only while search is open.
  assert.match(transactionSource, /searchAvailable = searchOpen \&\& !selectionMode \&\& !isGoalWallet \&\& !isCreditWallet/, "search controls must show only when open and hidden for goal/credit wallets and bulk selection");
  assert.match(transactionSource, /aria-label=\{COPY\.searchField\}/, "keyword input must be accessible");
  assert.match(transactionSource, /aria-label=\{COPY\.searchType\}/, "type filter must be accessible");
  assert.match(transactionSource, /aria-label=\{COPY\.searchCategory\}/, "category filter must be accessible");
  // Clear keeps search open; Close clears filters and drops the URL flag.
  assert.match(transactionSource, /const clearSearch = \(\) => \{ setSearchQuery\(""\); setSearchType\(""\); setSearchCategoryID\(""\); \};/, "clear must reset query, type and category only");
  assert.match(transactionSource, /navigate\(\{ to: "\/transactions", search: \{ \.\.\.transactionsSearch\(walletFilter\) \} \}\)/, "closing search must navigate without the search flag while keeping wallet_id");
  assert.match(transactionSource, /transactionsSearch\(id\), \.\.\.\(searchOpen \? \{ search: "1" \} : \{\}\)/, "changing wallet must preserve the open search flag");
  // Native search states: prompt, empty result, result count; period summary stays unfiltered.
  assert.match(transactionSource, /COPY\.searchPrompt/, "blank filters must show the entry prompt");
  assert.match(transactionSource, /COPY\.searchEmpty/, "no match must show the empty-result state");
  assert.match(transactionSource, /\{searchResults\.length\} kết quả/, "match state must show a result count");
  assert.match(transactionSource, /!searchAvailable && visible\.length === 0/, "the ordinary empty message must be replaced by search states while searching");
  // Wallet_id deep-link compatibility and existing contracts stay intact.
  assert.match(transactionSource, /walletIDFromTransactionsSearch\(location\.searchStr\)/, "wallet_id deep link parsing must be preserved");
  assert.match(transactionSource, /CreditWalletPanel/, "credit panel embedding must be preserved");
  assert.match(transactionSource, /onChanged\(\)/, "credit/ledger onChanged propagation must be preserved");

  // 8. Headline search state is scoped by URL, and the pure helper never calls the server.
  const { searchTransactions } = await server.ssrLoadModule("/src/services/transactionSearch.ts");
  const locatorRows = [
    { id: "tx-a", owner_id: "owner-1", wallet_id: "w1", category_id: "cat-food", type: "expense", amount: 50_000, note: "Cơm trưa" },
    { id: "tx-b", owner_id: "owner-1", wallet_id: "w1", category_id: "cat-food", type: "expense", amount: 25_000, note: "Cơm tối" },
    { id: "tx-c", owner_id: "owner-2", wallet_id: "w1", category_id: "cat-food", type: "expense", amount: 10_000, note: "Cơm nhà" },
  ];
  assert.deepEqual(
    searchTransactions(locatorRows, { query: "com", ownerID: "owner-1" }, { categories: [{ id: "cat-food", name: "Ăn uống" }] }).map(row => row.id),
    ["tx-a", "tx-b"],
    "keyword hit must stay inside the owner scope the panel passes",
  );
  assert.deepEqual(searchTransactions(locatorRows, {}, {}), [], "blank search with no filters stays in the prompt state");

  // 9. FinancePrototypePage keys the panel by owner id and passes ownerID so logout/owner switch
  //    clears stale rows and search state through a remount.
  const pageSource = await fs.readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  assert.match(
    pageSource,
    /TransactionsPanel key=\{auth\.user\?\.id \?\? ""\} ownerID=\{auth\.user\?\.id \?\? ""\}/,
    "TransactionsPanel must be keyed by ownerID for auth transitions",
  );

  console.log("Transactions search + header navigation contract passed.");
} finally {
  await server.close();
}
