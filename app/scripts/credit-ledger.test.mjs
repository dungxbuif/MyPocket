import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Focused contract tests for the web credit ledger slice:
 * - app/src/services/credit.ts (owner-scoped statement/entry/payment/delete
 *   routes, retry identity and ambiguous-transport classification)
 * - app/src/atomic/organisms/CreditWalletPanel.tsx (idempotent save, delete
 *   confirmation, owner-scoped statement reload)
 * - app/src/atomic/organisms/CreditLedgerPanel.tsx (wallet/category loading,
 *   owner isolation and credit-wallet selection)
 *
 * Credit mutations never route through ordinary transaction CRUD.
 */

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;

let storedSession = {
  token: "owner-a-token",
  user: { id: "owner-a", name: "A", email: "a@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" },
};
globalThis.localStorage = {
  getItem: () => JSON.stringify(storedSession),
  setItem() {},
  removeItem() {},
};

const calls = [];
let responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });

globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  return responder(url, options);
};

test.after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
});

const api = await server.ssrLoadModule("/src/services/credit.ts");
const { CreditLedgerPanel, creditWalletsFrom, resolveSelectedCreditWalletID } = await server.ssrLoadModule("/src/atomic/organisms/CreditLedgerPanel.tsx");
const { EMPTY_CREDIT_INTENTS, rememberCreditIntent, clearCreditIntent } = await server.ssrLoadModule("/src/atomic/organisms/CreditWalletPanel.tsx");

const wallet = (id, type, name = id) => ({ id, name, type, currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true });
const transaction = (id, creditKind) => ({
  id,
  owner_id: "owner-a",
  wallet_id: "card-1",
  type: creditKind === "refund" ? "income" : "expense",
  amount: creditKind === "payment" ? 7500 : 12000,
  credit_kind: creditKind,
  occurred_at: "2026-12-01T10:00:00Z",
  included_in_reports: false,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
});
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function resetCalls() {
  calls.length = 0;
}

test("credit wallet helpers keep only owned credit wallets and resolve selection deterministically", () => {
  const wallets = [wallet("cash", "basic"), wallet("card-1", "credit"), wallet("goal-1", "goal"), wallet("card-2", "credit")];
  const credit = creditWalletsFrom(wallets);
  assert.deepEqual(credit.map(item => item.id), ["card-1", "card-2"]);

  assert.equal(resolveSelectedCreditWalletID(credit, "card-2", "card-1"), "card-2");
  assert.equal(resolveSelectedCreditWalletID(credit, "", "card-2"), "card-2");
  assert.equal(resolveSelectedCreditWalletID(credit, "deleted-card", "deleted-card"), "card-1");
  assert.equal(resolveSelectedCreditWalletID(credit, "", "not-owned"), "card-1");
  assert.equal(resolveSelectedCreditWalletID([], "card-1", "card-2"), "");
});

test("panel renders the shared header and initial loading state before owner data resolves", () => {
  const markup = renderToStaticMarkup(React.createElement(CreditLedgerPanel, { ownerID: "owner-a" }));
  assert.match(markup, /Sổ tín dụng/);
  assert.match(markup, /Đang tải sổ tín dụng/);
  assert.doesNotMatch(markup, /Dư nợ hiện tại/);
  assert.doesNotMatch(markup, /Chưa có ví tín dụng/);
});

test("statement reads the owner-scoped credit statement route with the stored token", async () => {
  resetCalls();
  responder = () => json({
    data: {
      wallet_id: "card-1",
      credit_limit: 50000000,
      balance: 12000,
      available_credit: 49988000,
      amount_due: 7500,
      payment_status: "due",
      items: [transaction("txn-1", "purchase")],
    },
  });

  const statement = await api.fetchCreditStatement("card-1", "2026-12-01", "2026-12-31");
  assert.equal(calls[0].url, "/api/v1/credit/wallets/card-1/statement?from=2026-12-01&to=2026-12-31");
  assert.equal(calls[0].options.method, undefined);
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(statement.items[0].credit_kind, "purchase");
});

test("credit entry posts to the credit entries route with the supplied idempotency key", async () => {
  resetCalls();
  responder = () => json({ data: transaction("txn-2", "purchase") }, 201);

  await api.createCreditEntry("card-1", { kind: "purchase", category_id: "cat-1", amount: 12000, occurred_at: "2026-12-01T10:00:00Z", note: "Mua hàng" }, "credit-entry-key-1");
  assert.equal(calls[0].url, "/api/v1/credit/wallets/card-1/entries");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), "credit-entry-key-1");
  assert.deepEqual(JSON.parse(calls[0].options.body), { kind: "purchase", category_id: "cat-1", amount: 12000, occurred_at: "2026-12-01T10:00:00Z", note: "Mua hàng" });
  assert.doesNotMatch(calls[0].url, /\/transactions/);
});

test("credit payment posts the paired payment route with the supplied idempotency key", async () => {
  resetCalls();
  responder = () => json({ data: [transaction("txn-3", "payment"), { ...transaction("txn-4", null), wallet_id: "cash", type: "expense" }] }, 201);

  const rows = await api.createCreditPayment("card-1", { source_wallet_id: "cash", amount: 7500, occurred_at: "2026-12-02T10:00:00Z", note: "Trả thẻ" }, "credit-payment-key-1");
  assert.equal(calls[0].url, "/api/v1/credit/wallets/card-1/payments");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), "credit-payment-key-1");
  assert.deepEqual(JSON.parse(calls[0].options.body), { source_wallet_id: "cash", amount: 7500, occurred_at: "2026-12-02T10:00:00Z", note: "Trả thẻ" });
  assert.doesNotMatch(calls[0].url, /\/transactions/);
  assert.equal(rows.length, 2);
});

test("credit entry deletion uses the encoded entry subresource and expects 204", async () => {
  resetCalls();
  responder = () => new Response(null, { status: 204 });

  await api.deleteCreditEntry("card 1", "txn/1");
  assert.equal(calls[0].url, "/api/v1/credit/wallets/card%201/entries/txn%2F1");
  assert.equal(calls[0].options.method, "DELETE");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  assert.equal(calls[0].options.body, undefined);
  assert.doesNotMatch(calls[0].url, /\/transactions/);
});

test("create intent keeps key and occurred_at for the same draft and rotates on any edit", () => {
  const draft = { action: "entry", input: { kind: "purchase", category_id: "cat-1", amount: 12000, note: "Mua" } };
  const first = api.nextCreditCreateIntent(null, draft);
  assert.match(first.key, /^credit-/);

  const retry = api.nextCreditCreateIntent(first, draft);
  assert.equal(retry.key, first.key, "same payload reuses the idempotency key");
  assert.equal(retry.occurred_at, first.occurred_at, "same payload reuses the frozen occurred_at");

  const editedAmount = api.nextCreditCreateIntent(retry, { ...draft, input: { ...draft.input, amount: 13000 } });
  assert.notEqual(editedAmount.key, first.key, "changed amount mints a new key");

  const editedCategory = api.nextCreditCreateIntent(editedAmount, { ...editedAmount.draft, input: { ...editedAmount.draft.input, category_id: "cat-2" } });
  assert.notEqual(editedCategory.key, editedAmount.key, "changed category mints a new key");

  const trimmed = api.nextCreditCreateIntent(editedCategory, { ...editedCategory.draft, input: { ...editedCategory.draft.input, note: " Mua " } });
  assert.equal(trimmed.key, editedCategory.key, "only-trimmed note differences keep the retry identity");

  const payment = api.nextCreditCreateIntent(editedCategory, { action: "payment", input: { source_wallet_id: "cash", amount: 13000 } });
  assert.notEqual(payment.key, editedCategory.key, "switching action mints a new key");
  assert.notEqual(api.nextCreditCreateIntent(null, draft).key, first.key, "a completed/new intent gets a fresh key");
});

test("ambiguous timeout retry reuses key+payload and performs exactly one write", async () => {
  resetCalls();
  const draft = { action: "entry", input: { kind: "purchase", category_id: "cat-1", amount: 12000, note: "Mua" } };
  const intent = api.nextCreditCreateIntent(null, draft);
  const payload = { ...intent.draft.input, occurred_at: intent.occurred_at };
  const recorded = new Map();
  let writes = 0;
  let attempt = 0;
  responder = (_url, options) => {
    attempt += 1;
    if (attempt === 1) throw new TypeError("timeout");
    const key = options.headers.get("Idempotency-Key");
    if (recorded.has(key)) return json({ data: recorded.get(key), meta: { mutation: { replayed: true } } });
    writes += 1;
    recorded.set(key, transaction("txn-entry", "purchase"));
    return json({ data: recorded.get(key) }, 201);
  };

  await assert.rejects(() => api.createCreditEntry("card-1", payload, intent.key), error => {
    assert.equal(api.isAmbiguousCreditError(error), true);
    return true;
  });
  assert.equal(calls.length, 1);

  await api.createCreditEntry("card-1", payload, intent.key);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, calls[1].url);
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), intent.key);
  assert.equal(calls[1].options.headers.get("Idempotency-Key"), intent.key);
  assert.deepEqual(JSON.parse(calls[0].options.body), JSON.parse(calls[1].options.body), "retry sends the exact same payload");
  assert.equal(writes, 1, "the retry never records a second write");

  await api.createCreditEntry("card-1", payload, intent.key);
  assert.equal(writes, 1, "a further replay still writes nothing");
});

test("ambiguous timeout -> close -> reopen -> retry keeps the same key and occurred_at", () => {
  const draft = { action: "entry", input: { kind: "purchase", category_id: "cat-1", amount: 12000, note: "Mua" } };
  const first = rememberCreditIntent(EMPTY_CREDIT_INTENTS, "entry", draft);
  const afterTimeout = first.state;

  // close() and beginAction() must not clear the pending intent.
  const reopened = rememberCreditIntent(afterTimeout, "entry", draft);
  assert.equal(reopened.intent.key, first.intent.key);
  assert.equal(reopened.intent.occurred_at, first.intent.occurred_at);
  assert.deepEqual(
    { ...reopened.intent.draft.input, occurred_at: reopened.intent.occurred_at },
    { ...first.intent.draft.input, occurred_at: first.intent.occurred_at },
    "reopening restores the frozen payload",
  );

  // An explicit edit mints a new intent instead of replaying the old one.
  const edited = rememberCreditIntent(afterTimeout, "entry", { ...draft, input: { ...draft.input, amount: 13000 } });
  assert.notEqual(edited.intent.key, first.intent.key);

  // Only confirmed success clears the action, and a later identical submit is new.
  const cleared = clearCreditIntent(first.state, "entry");
  assert.equal(cleared.entry, null);
  assert.notEqual(rememberCreditIntent(cleared, "entry", draft).intent.key, first.intent.key);

  // A pending payment does not erase the pending entry intent.
  const payment = rememberCreditIntent(first.state, "payment", { action: "payment", input: { source_wallet_id: "cash", amount: 7500 } });
  assert.equal(rememberCreditIntent(payment.state, "entry", draft).intent.key, first.intent.key);
  assert.equal(clearCreditIntent(payment.state, "payment").entry?.key, first.intent.key);
});

test("every request reads the current session token so an owner switch cannot reuse the previous owner", async () => {
  resetCalls();
  responder = () => json({ data: { wallet_id: "card-b", credit_limit: 1, balance: 0, available_credit: 1, amount_due: 0, payment_status: "paid", items: [] } });
  storedSession = { ...storedSession, token: "owner-b-token", user: { ...storedSession.user, id: "owner-b" } };

  await api.fetchCreditStatement("card-b");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-b-token");

  storedSession = { ...storedSession, token: "owner-a-token", user: { ...storedSession.user, id: "owner-a" } };
});

test("CreditLedgerPanel source keeps owner reset, retry, category fallback and reuses CreditWalletPanel", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/atomic/organisms/CreditLedgerPanel.tsx", import.meta.url), "utf8");

  assert.match(source, /fetchWallets\(\)/);
  assert.match(source, /fetchCategories\(\)/);
  assert.match(source, /requestRef/);
  assert.match(source, /dataOwnerKey/);
  assert.match(source, /\[ownerID, refreshKey, reload\]/);
  assert.match(source, /setAllWallets\(\[\]\)/);
  assert.match(source, /setCategories\(\[\]\)/);
  assert.match(source, /setSelectedWalletID\(""\)/);
  assert.match(source, /COPY\.walletError/);
  assert.match(source, /COPY\.categoryError/);
  assert.match(source, /COPY\.empty/);
  assert.match(source, /COPY\.retry/);
  assert.match(source, /<CreditWalletPanel/);
  assert.match(source, /wallets=\{allWallets\}/);
  assert.match(source, /key=\{`\$\{ownerID\}:\$\{refreshKey\}:\$\{selectedWallet\.id\}`\}/);
  assert.doesNotMatch(source, /createCreditEntry|createCreditPayment|deleteCreditEntry|fetchCreditStatement/);
  assert.doesNotMatch(source, /from "\.\.\/\.\.\/services\/credit"/);
});

test("CreditWalletPanel source proves idempotent save, delete confirmation and owner-scoped reload", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/atomic/organisms/CreditWalletPanel.tsx", import.meta.url), "utf8");

  assert.match(source, /nextCreditCreateIntent/);
  assert.match(source, /rememberCreditIntent\(intents, submittingAction, draft\)/);
  assert.match(source, /clearCreditIntent\(current, submittingAction\)/);
  assert.match(source, /setIntents\(EMPTY_CREDIT_INTENTS\)/);
  assert.match(source, /nextIntent\.key/);
  assert.match(source, /occurred_at: nextIntent\.occurred_at/);
  assert.match(source, /pending && pending\.draft\.action === "entry"/);
  assert.match(source, /setAmount\(String\(pending\.draft\.input\.amount\)\)/);
  assert.match(source, /isAmbiguousCreditError/);
  assert.match(source, /deleteCreditEntry\(wallet\.id, target\.id\)/);
  assert.match(source, /COPY\.deleteTitle/);
  assert.match(source, /COPY\.deleteDetail/);
  assert.match(source, /Khoản thanh toán thẻ sẽ bị xóa cùng cả khoản trừ ở ví nguồn/);
  assert.match(source, /onClick=\{\(\) => setDeleteTarget\(item\)\}/);
  assert.match(source, /disabled=\{saving \|\| deleting\}/);
  assert.match(source, /const request = \+\+requestRef\.current/);
  assert.match(source, /if \(request === requestRef\.current\)/);
  assert.match(source, /\[wallet\.id\]/);
  assert.doesNotMatch(source, /deleteTransactions|createTransaction\(/);

  const beginStart = source.indexOf("const beginAction");
  const closeStart = source.indexOf("const close =");
  const saveStart = source.indexOf("const save =");
  assert.ok(beginStart >= 0 && closeStart > beginStart && saveStart > closeStart);
  const beginBlock = source.slice(beginStart, closeStart);
  const closeBlock = source.slice(closeStart, saveStart);
  assert.doesNotMatch(beginBlock, /setIntents|clearCreditIntent/, "opening the sheet must not clear a pending intent");
  assert.doesNotMatch(closeBlock, /setIntents|clearCreditIntent/, "closing the sheet must not clear a pending intent");
});
