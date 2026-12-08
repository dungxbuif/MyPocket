import assert from "node:assert/strict";
import test from "node:test";

import { searchTransactions } from "../src/services/transactionSearch.ts";

const categories = [
  { id: "cat-food", name: "Ăn uống" },
  { id: "cat-salary", name: "Lương" },
  { id: "cat-move", name: "Đi lại" },
];

const wallets = [
  { id: "wallet-cash", name: "Tiền mặt" },
  { id: "wallet-bank", name: "Ngân hàng" },
];

const rows = [
  {
    id: "tx-lunch",
    owner_id: "owner-a",
    wallet_id: "wallet-cash",
    category_id: "cat-food",
    type: "expense",
    amount: 50_000,
    occurred_at: "2026-12-08T04:00:00Z",
    note: "Cơm trưa",
    with: ["Anh Minh"],
    location: "Quận 1",
    jar_name: "Hũ ăn uống tháng 12",
  },
  {
    id: "tx-salary",
    owner_id: "owner-a",
    wallet_id: "wallet-bank",
    category_id: "cat-salary",
    type: "income",
    amount: 15_000_000,
    occurred_at: "2026-12-01T04:00:00Z",
    note: null,
  },
  {
    id: "tx-dinner",
    owner_id: "owner-b",
    wallet_id: "wallet-bank",
    category_id: "cat-food",
    type: "expense",
    amount: 25_000,
    occurred_at: "2026-12-07T04:00:00Z",
    note: "Cơm tối",
  },
  {
    id: "tx-no-owner",
    wallet_id: "wallet-cash",
    category_id: "cat-move",
    type: "adjustment",
    amount: 5_000,
    occurred_at: "2026-11-30T04:00:00Z",
    note: "Điều chỉnh quỹ cơm",
  },
];

const ids = (rows) => rows.map((row) => row.id);

test("keyword matches note, category, with, location, wallet, jar and amount", () => {
  // Note, accent-insensitive.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "com", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  // Category display name.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "AN UONG", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  // "Với" counterparty.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "minh", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  // Location.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "quan 1", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  // Wallet name.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "ngan hang", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-salary"],
  );
  // Jar name.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "hu an uong", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  // Amount digits with separators ignored; `15000000` is the only match.
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "15.000.000", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-salary"],
  );
});

test("keyword miss returns no rows and preserves input order on hit", () => {
  assert.deepEqual(searchTransactions(rows, { query: "pizza" }, { categories, wallets }), []);
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "com" }, { categories, wallets })),
    ["tx-lunch", "tx-dinner", "tx-no-owner"],
  );
  assert.deepEqual(ids(searchTransactions(rows, {}, { categories, wallets })), []);
});

test("type and category filters combine with keyword as AND", () => {
  assert.deepEqual(
    ids(
      searchTransactions(
        rows,
        { query: "com", type: "expense", categoryID: "cat-food", ownerID: "owner-a" },
        { categories, wallets },
      ),
    ),
    ["tx-lunch"],
  );
  assert.deepEqual(
    searchTransactions(
      rows,
      { query: "com", type: "income", categoryID: "cat-food", ownerID: "owner-a" },
      { categories, wallets },
    ),
    [],
  );
});

test("a filter alone lists matching rows without a keyword", () => {
  assert.deepEqual(
    ids(searchTransactions(rows, { type: "income", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-salary"],
  );
  assert.deepEqual(
    ids(searchTransactions(rows, { categoryID: "cat-food", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  assert.deepEqual(
    ids(searchTransactions(rows, { type: "adjustment" }, { categories, wallets })),
    ["tx-no-owner"],
  );
});

test("blank query with no filters is empty, including whitespace only", () => {
  assert.deepEqual(searchTransactions(rows, { query: "" }, { categories, wallets }), []);
  assert.deepEqual(searchTransactions(rows, { query: "   " }, { categories, wallets }), []);
  assert.deepEqual(searchTransactions([], { query: "com" }, { categories, wallets }), []);
});

test("amount matching only accepts digit queries and matches substrings", () => {
  const amountRows = [
    { id: "amount-a", owner_id: "owner-a", wallet_id: "w", type: "expense", amount: 12_345 },
    { id: "amount-b", owner_id: "owner-a", wallet_id: "w", type: "expense", amount: 99 },
  ];
  assert.deepEqual(
    ids(searchTransactions(amountRows, { query: "234", ownerID: "owner-a" })),
    ["amount-a"],
  );
  assert.deepEqual(
    ids(searchTransactions(amountRows, { query: "12.345", ownerID: "owner-a" })),
    ["amount-a"],
  );
  assert.deepEqual(
    ids(searchTransactions(amountRows, { query: "99", ownerID: "owner-a" })),
    ["amount-b"],
  );
  // "50000abc" is not a numeric query, so it cannot match by amount.
  assert.deepEqual(
    searchTransactions(amountRows, { query: "123abc", ownerID: "owner-a" }),
    [],
  );
});

test("owner scoping excludes other owners and unowned rows", () => {
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "com", ownerID: "owner-a" }, { categories, wallets })),
    ["tx-lunch"],
  );
  assert.deepEqual(
    ids(searchTransactions(rows, { query: "com", ownerID: "owner-b" }, { categories, wallets })),
    ["tx-dinner"],
  );
  // tx-no-owner has no owner_id and must not leak when an owner is supplied.
  assert.deepEqual(
    searchTransactions(rows, { query: "quy", ownerID: "owner-a" }, { categories, wallets }),
    [],
  );
});

test("malicious text is treated as plain text, never as a pattern or query", () => {
  const injection = "'; DROP TABLE transactions; --";
  assert.deepEqual(searchTransactions(rows, { query: injection }, { categories, wallets }), []);

  const regexish = ".*";
  assert.deepEqual(searchTransactions(rows, { query: regexish }, { categories, wallets }), []);

  const unmatchedBracket = "com[";
  assert.deepEqual(searchTransactions(rows, { query: unmatchedBracket }, { categories, wallets }), []);

  const nastyNote = [
    {
      id: "tx-nasty",
      owner_id: "owner-a",
      wallet_id: "wallet-cash",
      type: "expense",
      amount: 1_000,
      note: "<script>alert(1)</script> OR 1=1",
    },
  ];
  assert.deepEqual(
    ids(searchTransactions(nastyNote, { query: "<script>", ownerID: "owner-a" })),
    ["tx-nasty"],
  );
});

test("rows with missing optional fields never throw", () => {
  const sparse = [
    { owner_id: "owner-a", wallet_id: "wallet-cash", type: "expense", amount: 1_000 },
    { owner_id: "owner-a", wallet_id: "wallet-cash", type: "expense", amount: 2_000, note: undefined },
  ];
  assert.deepEqual(ids(searchTransactions(sparse, { query: "1000", ownerID: "owner-a" })), [
    undefined,
  ]);
  assert.deepEqual(searchTransactions(sparse, { query: "note", ownerID: "owner-a" }), []);
});
