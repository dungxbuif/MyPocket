// Web wallet-detail affordance + typed route contract.
//
// Native `MPWalletSelectionList` keeps TWO distinct actions per wallet:
//   - the main row opens the scoped transaction ledger
//   - a trailing "Chi tiết" action opens the wallet detail route
// This suite is the user-visible behavior contract for that split, the typed
// `/account/wallets/$walletId` route, and the reused detail panels. It runs in
// Node against the production modules (no mocks) so a missing route, a merged
// row/detail action, or a second financial write path fails before the browser
// acceptance suites run.
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  // 1. Typed route registration + path parsing.
  const { router } = await server.ssrLoadModule("/src/router.tsx");
  const routePaths = router.routeTree.children.map(route => route.path).filter(Boolean);
  assert.ok(routePaths.includes("account/wallets/$walletId"), "route tree must include account/wallets/$walletId");
  assert.ok(routePaths.includes("account/wallets"), "the wallet list route must stay registered");

  const { walletDetailIDFromPath } = await server.ssrLoadModule("/src/atomic/organisms/WalletDetailRoutePanel.tsx");
  assert.equal(walletDetailIDFromPath("/account/wallets/wallet-1"), "wallet-1");
  assert.equal(walletDetailIDFromPath("/account/wallets/wallet%20one/"), "wallet one");
  assert.equal(walletDetailIDFromPath("/account/wallets"), "");
  assert.equal(walletDetailIDFromPath("/account/wallets/wallet-1/edit"), "");
  assert.equal(walletDetailIDFromPath("/account/credit"), "");

  // 2. Two distinct accessible actions per wallet while the list is not editing.
  const { WalletSelectionList } = await server.ssrLoadModule("/src/atomic/molecules/WalletSelectionList.tsx");
  const wallets = [
    { id: "wallet-a", name: "Tiền mặt A", type: "basic", currency: "VND", opening_balance: 0, current_balance: 125000, is_in_total: true },
    { id: "wallet-b", name: "Thẻ B", type: "credit", currency: "VND", opening_balance: 0, current_balance: -50000, is_in_total: true, available_credit: 450000 },
  ];
  const withDetail = renderToStaticMarkup(React.createElement(WalletSelectionList, {
    wallets,
    selectedID: null,
    editing: false,
    onSelect() {},
    onDetail() {},
  }));
  assert.equal((withDetail.match(/>Chi tiết</g) ?? []).length, wallets.length, "every wallet must expose its own Chi tiết action");
  assert.match(withDetail, /aria-label="Chi tiết Tiền mặt A"/, "the detail action must name its wallet for assistive tech");
  assert.match(withDetail, /aria-label="Chi tiết Thẻ B"/, "the second detail action must be distinct");
  assert.match(withDetail, />Tổng cộng</, "the aggregate row stays");
  assert.match(withDetail, /aria-pressed="false"/, "main rows keep their selected state contract");

  const withoutDetail = renderToStaticMarkup(React.createElement(WalletSelectionList, {
    wallets,
    selectedID: "wallet-a",
    editing: false,
    onSelect() {},
  }));
  assert.doesNotMatch(withoutDetail, />Chi tiết</, "a picker without a detail destination must not invent one");

  const editing = renderToStaticMarkup(React.createElement(WalletSelectionList, {
    wallets,
    selectedID: null,
    editing: true,
    onSelect() {},
    onDetail() {},
  }));
  assert.doesNotMatch(editing, />Chi tiết</, "edit mode opens the wallet editor instead of the detail route");

  // 3. The detail route reuses the existing panels and has no second write path.
  const fs = await import("node:fs/promises");
  const routePanelSource = await fs.readFile(new URL("../src/atomic/organisms/WalletDetailRoutePanel.tsx", import.meta.url), "utf8");
  assert.match(routePanelSource, /WalletDetailPanel/, "basic/goal must reuse WalletDetailPanel");
  assert.match(routePanelSource, /CreditWalletPanel/, "credit must reuse CreditWalletPanel");
  assert.match(routePanelSource, /fetchWallets/, "the target wallet must be loaded from the owner wallet list");
  for (const forbidden of ["createTransaction", "updateTransaction", "deleteTransaction", "createCreditEntry", "createCreditPayment", "deleteCreditEntry"]) {
    assert.ok(!routePanelSource.includes(forbidden), `the route must not introduce a second financial write path (${forbidden})`);
  }

  // 4. List wiring: detail navigates to the typed route; the main row keeps the ledger.
  const managementSource = await fs.readFile(new URL("../src/atomic/organisms/WalletManagementPanel.tsx", import.meta.url), "utf8");
  assert.match(managementSource, /onDetail=/, "WalletManagementPanel must hand the list a detail action");
  assert.match(managementSource, /to: "\/account\/wallets\/\$walletId"/, "detail must navigate to the typed wallet route");
  assert.match(managementSource, /params: \{ walletId: id \}/, "detail must pass the wallet id as a route param");
  assert.match(managementSource, /search: transactionsSearch\(id\)/, "the main row must keep opening the scoped ledger");

  // 5. Page mount: owner-keyed detail route with a back destination.
  const pageSource = await fs.readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  assert.match(pageSource, /WalletDetailRoutePanel/, "the page must mount the wallet detail route panel");
  assert.match(pageSource, /walletDetailIDFromPath/, "the page must parse the wallet detail path");
  assert.match(pageSource, /key=\{auth\.user\?\.id \?\? ""\}/, "the detail route must be keyed by owner id");
  assert.match(pageSource, /to: "\/account\/wallets"/, "detail back must return to the wallet list");

  console.log("Wallet detail navigation contract passed.");
} finally {
  await server.close();
}
