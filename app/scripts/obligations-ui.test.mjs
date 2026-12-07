import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { createServer } from "vite";
import { renderToStaticMarkup } from "react-dom/server";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const { readFileSync } = await import("node:fs");

const panel = await server.ssrLoadModule("/src/atomic/organisms/ObligationsPanel.tsx");
const service = await server.ssrLoadModule("/src/services/obligations.ts");

const TIMEZONE = "Asia/Ho_Chi_Minh";
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));

const borrowedObligation = {
  id: "debt-1",
  owner_id: "owner-1",
  direction: "borrowed",
  principal_amount: 1000000,
  counterparty: "Ngân hàng ABC",
  due_on: "2026-12-31",
  note: "Tiền học",
  version: 3,
  repaid_amount: 200000,
  remaining_amount: 800000,
  repayment_transaction_ids: ["txn-linked"],
};

const lentObligation = {
  ...borrowedObligation,
  id: "debt-2",
  direction: "lent",
  counterparty: "Bạn Bình",
  note: "",
  version: 1,
  repaid_amount: 0,
  remaining_amount: 500000,
  repayment_transaction_ids: [],
};

const settledObligation = { ...borrowedObligation, id: "debt-3", repaid_amount: 1000000, remaining_amount: 0 };

const baseTransaction = {
  id: "txn-1",
  owner_id: "owner-1",
  wallet_id: "cash",
  type: "expense",
  amount: 100000,
  occurred_at: "2026-12-05T04:00:00Z",
  included_in_reports: true,
  created_at: "2026-12-05T04:00:00Z",
  updated_at: "2026-12-05T04:00:00Z",
};

const linkedTransaction = { ...baseTransaction, id: "txn-linked", amount: 200000, occurred_at: "2026-12-01T04:00:00Z", note: "Trả trước" };

const noop = () => {};

const rowProps = {
  linkedTransactions: [linkedTransaction],
  archived: false,
  timezone: TIMEZONE,
  onEdit: noop,
  onArchive: noop,
  onBeginLink: noop,
  onBeginPay: noop,
  onUnlink: noop,
};

test("active borrowed row shows direction, remaining money, history and every action", () => {
  const html = render(panel.ObligationRowCard, { obligation: borrowedObligation, ...rowProps });
  assert.match(html, /Ngân hàng ABC/);
  assert.match(html, /Tôi vay/);
  assert.match(html, /800\.000 đ/);
  assert.match(html, /Đã trả 200\.000 đ \/ 1\.000\.000 đ/);
  assert.match(html, /Hạn 2026-12-31/);
  assert.match(html, /Tiền học/);
  assert.match(html, /Lịch sử trả gốc/);
  assert.match(html, /01\/12\/2026 11:00 · 200\.000 đ/);
  assert.match(html, /Ghi trả nợ/);
  assert.match(html, /Gắn trả gốc/);
  assert.match(html, /Sửa/);
  assert.match(html, />Lưu trữ</);
  assert.match(html, /Gỡ/);
  assert.doesNotMatch(html, /Ghi khoản được trả/);
});

test("active lent row labels the received-money action and full repayment hides pay actions", () => {
  const lent = render(panel.ObligationRowCard, { obligation: lentObligation, linkedTransactions: [], ...rowProps });
  assert.match(lent, /Tôi cho vay/);
  assert.match(lent, /Ghi khoản được trả/);
  assert.doesNotMatch(lent, /Ghi trả nợ/);

  const settled = render(panel.ObligationRowCard, { obligation: settledObligation, linkedTransactions: [], ...rowProps });
  assert.doesNotMatch(settled, /Ghi trả nợ/);
  assert.doesNotMatch(settled, /Ghi khoản được trả/);
  assert.match(settled, /Gắn trả gốc/);
});

test("archived rows keep read-only repayment history without mutation actions", () => {
  const html = render(panel.ObligationRowCard, { obligation: borrowedObligation, ...rowProps, archived: true });
  assert.match(html, /Lịch sử trả gốc/);
  assert.match(html, /200\.000 đ/);
  assert.doesNotMatch(html, /Ghi trả nợ/);
  assert.doesNotMatch(html, /Gắn trả gốc/);
  assert.doesNotMatch(html, /Sửa/);
  assert.doesNotMatch(html, /Lưu trữ/);
  assert.doesNotMatch(html, /Gỡ/);
});

test("empty and error states explain themselves without fake success", () => {
  assert.match(render(panel.ObligationsEmptyState, { archived: false }), /Chưa có khoản vay\/nợ/);
  assert.match(render(panel.ObligationsEmptyState, { archived: true }), /Chưa có khoản đã lưu trữ/);
  const error = render(panel.ObligationsErrorState, { message: "Không tải được sổ nợ.", onRetry: noop });
  assert.match(error, /Không tải được sổ nợ\./);
  assert.match(error, /Thử lại/);
});

test("conflicted editor blocks saving and offers reload", () => {
  const draft = { direction: "borrowed", principal: "1000000", counterparty: "Ngân hàng ABC", dueOn: "2026-12-31", note: "" };
  const conflict = render(panel.ObligationEditorSheet, {
    mode: "edit", draft, conflict: true, error: "Khoản vay đã được thay đổi ở nơi khác. Hãy tải lại phiên bản mới trước khi sửa tiếp.",
    onClose: noop, onDraftChange: noop, onSave: noop,
  });
  assert.match(conflict, /Sửa khoản vay\/nợ/);
  assert.match(conflict, /Khoản vay đã được thay đổi ở nơi khác/);
  assert.match(conflict, /Hủy và tải lại/);
  assert.match(conflict, /disabled=""/);
  assert.match(conflict, />Lưu</);

  const create = render(panel.ObligationEditorSheet, { mode: "create", draft, onClose: noop, onDraftChange: noop, onSave: noop });
  assert.match(create, /Thêm khoản vay\/nợ/);
  assert.doesNotMatch(create, /Hủy và tải lại/);
});

test("repayment link sheet suppresses duplicate candidates and explains emptiness", () => {
  const candidates = service.repaymentCandidates(borrowedObligation, [
    baseTransaction,
    linkedTransaction,
    { ...baseTransaction, id: "txn-income", type: "income" },
    { ...baseTransaction, id: "txn-over", amount: 900000 },
    { ...baseTransaction, id: "txn-transfer", transfer_id: "tr-1" },
  ]);
  assert.deepEqual(candidates.map(row => row.id), ["txn-1"]);

  const html = render(panel.RepaymentLinkSheet, {
    obligation: borrowedObligation, candidates, selectedID: "", timezone: TIMEZONE,
    onClose: noop, onSelect: noop, onLink: noop,
  });
  assert.match(html, /Gắn giao dịch trả gốc/);
  assert.match(html, /100\.000 đ · 05\/12\/2026 11:00/);
  assert.doesNotMatch(html, /txn-income/);
  assert.match(html, /disabled=""/, "link submit stays disabled without a selection");

  const empty = render(panel.RepaymentLinkSheet, {
    obligation: settledObligation, candidates: [], selectedID: "", timezone: TIMEZONE,
    onClose: noop, onSelect: noop, onLink: noop,
  });
  assert.match(empty, /Chưa có giao dịch phù hợp/);
  assert.match(empty, /disabled=""/, "link submit stays disabled without a selection");
});

test("pay sheet directions, wallet and category filtering mirror the native policy", () => {
  const wallets = [
    { id: "cash", name: "Tiền mặt", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
    { id: "card-1", name: "Thẻ tín dụng", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: false },
  ];
  const categories = [
    { id: "cat-pay", kind: "expense", name: "Trả nợ", icon_key: "expense_debt", is_system: true, wallet_ids: [] },
    { id: "cat-salary", kind: "income", name: "Lương", icon_key: "income_salary", is_system: true, wallet_ids: [] },
    { id: "cat-inactive", kind: "expense", name: "Đã ngừng", icon_key: "expense_food", is_system: true, is_active: false, wallet_ids: [] },
    { id: "cat-cash-only", kind: "expense", name: "Chỉ ví tiền mặt", icon_key: "expense_food", is_system: true, wallet_ids: ["cash"] },
  ];
  const draft = { amount: "800000", walletID: "cash", categoryID: "cat-pay", occurredAt: "2026-12-08T09:00", note: "" };

  assert.deepEqual(panel.payWalletOptions(wallets).map(wallet => wallet.id), ["cash"], "credit wallets never receive repayment money");
  assert.deepEqual(panel.payCategoryOptions(categories, "expense", "cash", "basic").map(category => category.id), ["cat-pay", "cat-cash-only"], "kind, active state and wallet applicability apply");
  assert.deepEqual(panel.payCategoryOptions(categories, "income", "cash", "basic").map(category => category.id), ["cat-salary"], "a lent repayment offers only income categories");

  const borrowed = render(panel.PayObligationSheet, {
    obligation: borrowedObligation, wallets: panel.payWalletOptions(wallets), categories, draft, loading: false,
    onClose: noop, onDraftChange: noop, onSubmit: noop,
  });
  assert.match(borrowed, /Ghi trả nợ/);
  assert.match(borrowed, /còn lại 800\.000 đ/);
  assert.match(borrowed, /Tạo một khoản chi và gắn vào khoản vay này\./);
  assert.match(borrowed, /Tiền mặt/);
  assert.match(borrowed, /Trả nợ/);
  assert.doesNotMatch(borrowed, /Thẻ tín dụng/, "credit wallet is not offered");
  assert.doesNotMatch(borrowed, /Lương/, "income categories are not offered for a borrowed debt");
  assert.doesNotMatch(borrowed, /Đã ngừng/, "inactive categories are not offered");

  const lent = render(panel.PayObligationSheet, {
    obligation: lentObligation, wallets: panel.payWalletOptions(wallets), categories, draft, loading: false,
    onClose: noop, onDraftChange: noop, onSubmit: noop,
  });
  assert.match(lent, /Ghi khoản được trả/);
  assert.match(lent, /Tạo một khoản thu và gắn vào khoản cho vay này\./);
});

test("route, navigation and owner-isolation wiring stay owned by the shared contracts", () => {
  const routerSource = readFileSync(new URL("../src/router.tsx", import.meta.url), "utf8");
  const pageSource = readFileSync(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  const accountSource = readFileSync(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");
  const panelSource = readFileSync(new URL("../src/atomic/organisms/ObligationsPanel.tsx", import.meta.url), "utf8");

  assert.match(routerSource, /account\/obligations/);
  assert.match(accountSource, /account\/obligations/);
  assert.match(accountSource, /Sổ nợ/);
  assert.match(pageSource, /ObligationsPanel/);
  assert.match(pageSource, /key=\{auth\.user\?\.id \?\? ""\}/, "owner switch remounts the panel so old rows cannot repaint");
  assert.match(pageSource, /ownerID=\{auth\.user\?\.id \?\? ""\}/);

  assert.match(panelSource, /ownerRef\.current !== ownerID/, "owner changes reset every cached row and dialog");
  assert.match(panelSource, /generationRef/, "stale loads never paint after a refresh or owner switch");
  assert.equal((panelSource.match(/await recordObligationRepayment\(/g) ?? []).length, 1, "exactly one payment write path exists");
  assert.match(panelSource, /linkObligationRepayment\(pending\.obligationID, pending\.transactionID\)/, "the retained retry only re-links the created transaction");
  assert.match(panelSource, /archiveObligation\(target\.id, target\.version\)/, "archive keeps the optimistic version");
  assert.match(panelSource, /updateObligation\(target\.id, \{ \.\.\.parsed, expected_version: target\.version \}\)/, "edit sends expected_version");
  assert.match(panelSource, /await recordObligationRepayment\(target, payloadDraft, intent\.key\)/, "pay submits carry the per-obligation retained key");
});

test("ambiguous create and A→B→A payment intents stay retained, never reset on reopen", () => {
  const panelSource = readFileSync(new URL("../src/atomic/organisms/ObligationsPanel.tsx", import.meta.url), "utf8");
  assert.match(panelSource, /setDraft\(createIntent \? createIntent\.ui : initialCreateDraft\(timezone\)\)/, "reopening after an ambiguous create restores the pending frozen draft");
  const beginCreateSource = panelSource.slice(panelSource.indexOf("const beginCreate"), panelSource.indexOf("const beginEdit"));
  assert.doesNotMatch(beginCreateSource, /setCreateIntent\(null\)/, "opening the editor never drops the pending create key");
  assert.match(panelSource, /if \(mode === "create"\) setCreateIntent\(null\);/, "a pending create intent clears only on confirmed create success");
  assert.match(panelSource, /payIntents\[obligation\.id\]/, "retained pay drafts are looked up per obligation on reopen");
  assert.match(panelSource, /upsertObligationPayIntent\(payIntents, payTarget\.id, payloadDraft\)/, "a submit reuses or mints that obligation's own slot");
  assert.match(panelSource, /clearObligationPayIntentSlot\(current, target\.id\)/, "confirmed outcomes clear only the paying obligation's slot");
  assert.match(panelSource, /setPayIntents\(\{\}\);/, "an owner switch clears every pending slot");
});

test("shared row base keeps the obligations destination typed without casts", () => {
  const menuRowSource = readFileSync(new URL("../src/atomic/molecules/AccountMenuRow.tsx", import.meta.url), "utf8");
  const accountSource = readFileSync(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");
  assert.match(menuRowSource, /"\/account\/obligations"/, "AccountMenuRow's route union includes the obligations literal");
  assert.match(accountSource, /to="\/account\/obligations"/, "the account menu link uses the real literal");
  assert.doesNotMatch(accountSource, /as "\/account\/wallets"/, "no route cast remains");
});

await server.close();
