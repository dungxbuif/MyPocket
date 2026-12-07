import assert from "node:assert/strict";
import test, { after } from "node:test";
import React from "react";
import { createServer } from "vite";
import { renderToStaticMarkup } from "react-dom/server";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });

const previousFetch = globalThis.fetch;
const previousStorage = globalThis.localStorage;
const session = {
  token: "token-123",
  user: { id: "owner-1", name: "Chủ ví", email: "owner@example.com", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" },
};
globalThis.localStorage = {
  getItem: key => (key === "mypocket.auth.session.v1" ? JSON.stringify(session) : null),
  setItem: () => {},
  removeItem: () => {},
};

after(async () => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousStorage;
  await server.close();
});

const service = await server.ssrLoadModule("/src/services/bankNotificationImports.ts");
const panel = await server.ssrLoadModule("/src/atomic/organisms/BankNotificationImportsPanel.tsx");

const TIMEZONE = "Asia/Ho_Chi_Minh";
const pending = {
  id: "import/1",
  request_id: "request-1",
  source_application: "Techcombank",
  account_identifier: "12****34",
  mode: "review",
  status: "pending_review",
  type: "expense",
  amount: 125000,
  occurred_at: "2026-12-05T18:30:00Z",
  wallet_id: "wallet-1",
  category_id: "cat-1",
  included_in_reports: true,
};
const committed = { ...pending, id: "import-2", status: "committed", transaction_id: "txn-1" };
const mapping = {
  id: "mapping-1",
  source_application: "Techcombank",
  account_identifier: "12****34",
  wallet_id: "wallet-1",
  category_id: "cat-1",
  mode: "automatic",
  included_in_reports: true,
};
const wallets = [
  { id: "wallet-1", name: "Tiền mặt", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
  { id: "wallet-credit", name: "Thẻ tín dụng", type: "credit", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true },
];
const categories = [
  { id: "cat-1", kind: "expense", name: "Ăn uống", icon_key: "food", is_system: true, wallet_ids: [], is_active: true },
  { id: "cat-income", kind: "income", name: "Lương", icon_key: "salary", is_system: true, wallet_ids: [], is_active: true },
];

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const noop = () => {};
const json = (data, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { "content-type": "application/json" } });

test("service uses owner-scoped paths, approval overrides and the stored bearer", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options, headers: new Headers(options.headers) });
    return json({});
  };

  await service.fetchBankNotificationImports();
  assert.equal(calls[0].url, "/api/v1/notification-imports?limit=50");
  assert.equal(calls[0].options.method ?? "GET", "GET");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer token-123");

  await service.approveBankNotificationImport("import/1", { walletID: " wallet-1 ", categoryID: "cat-1" }, "approval-key-1");
  assert.equal(calls[1].url, "/api/v1/notification-imports/import%2F1/approve", "the import id is URI-encoded");
  assert.equal(calls[1].options.method, "POST");
  assert.equal(calls[1].headers.get("Authorization"), "Bearer token-123");
  assert.equal(calls[1].headers.get("Idempotency-Key"), "approval-key-1");
  const approvalBody = JSON.parse(calls[1].options.body);
  assert.deepEqual(approvalBody, { wallet_id: "wallet-1", category_id: "cat-1" });
  assert.equal("notification_text" in approvalBody, false, "browser approval never sends raw notification text");
  assert.equal("source_text" in approvalBody, false);
  assert.equal(calls[1].headers.get("X-Request-Hash"), null, "the browser does not invent a source hash");

  await service.rejectBankNotificationImport("import/1");
  assert.equal(calls[2].url, "/api/v1/notification-imports/import%2F1/reject");
  assert.equal(calls[2].options.method, "POST");

  await service.fetchBankNotificationMappings();
  assert.equal(calls[3].url, "/api/v1/notification-imports/mappings");
  await service.createBankNotificationMapping({
    source_application: "Techcombank",
    account_identifier: "19001234567890",
    wallet_id: "wallet-1",
    category_id: "cat-1",
    mode: "review",
    included_in_reports: true,
  });
  assert.equal(calls[4].url, "/api/v1/notification-imports/mappings");
  assert.equal(calls[4].options.method, "POST");
  assert.equal(JSON.parse(calls[4].options.body).account_identifier, "19001234567890");

  await service.deleteBankNotificationMapping("mapping/1");
  assert.equal(calls[5].url, "/api/v1/notification-imports/mappings/mapping%2F1");
  assert.equal(calls[5].options.method, "DELETE");

  session.token = "token-456";
  await service.fetchBankNotificationImports();
  assert.equal(calls[6].headers.get("Authorization"), "Bearer token-456", "the token is read per request");
  session.token = "token-123";
});

test("approval key is stable per import and unchanged draft, and rotates on edit or success", async () => {
  let slots = {};
  slots = service.upsertBankImportApprovalIntent(slots, "import-1", { walletID: "wallet-1", categoryID: "cat-1" });
  const firstKey = slots["import-1"].key;
  assert.ok(firstKey);

  slots = service.upsertBankImportApprovalIntent(slots, "import-1", { walletID: " wallet-1 ", categoryID: "cat-1 " });
  assert.equal(slots["import-1"].key, firstKey, "trimmed unchanged draft reuses the key across a timeout/retry");

  slots = service.upsertBankImportApprovalIntent(slots, "import-2", { walletID: "wallet-1", categoryID: "cat-1" });
  assert.notEqual(slots["import-2"].key, firstKey, "a different import gets an independent key");
  assert.equal(slots["import-1"].key, firstKey, "approving another import never overwrites the first slot");

  slots = service.upsertBankImportApprovalIntent(slots, "import-1", { walletID: "wallet-2", categoryID: "cat-1" });
  assert.notEqual(slots["import-1"].key, firstKey, "editing the wallet override rotates the key");

  const editedKey = slots["import-1"].key;
  slots = service.clearBankImportApprovalIntentSlot(slots, "import-1");
  assert.equal("import-1" in slots, false, "confirmed success clears the consumed key");
  assert.equal(slots["import-2"].key !== editedKey, true);

  const pruned = service.pruneBankImportApprovalIntents(
    { a: { key: "a", importID: "a", draft: { walletID: "w", categoryID: "c" } }, b: { key: "b", importID: "b", draft: { walletID: "w", categoryID: "c" } } },
    [{ id: "a", status: "committed" }, { id: "b", status: "pending_review" }],
  );
  assert.deepEqual(Object.keys(pruned), ["b"], "a reload drops keys for imports no longer awaiting review");
});

test("an ambiguous approval timeout retries with the same key and accepts the server replay", async () => {
  const submittedKeys = [];
  let attempts = 0;
  globalThis.fetch = async (_url, options = {}) => {
    submittedKeys.push(new Headers(options.headers).get("Idempotency-Key"));
    attempts += 1;
    if (attempts === 1) throw new TypeError("network timeout after the server may have committed");
    return json({ ...committed, id: "import-1" });
  };

  let slots = {};
  const draft = { walletID: "wallet-1", categoryID: "cat-1" };
  slots = service.upsertBankImportApprovalIntent(slots, "import-1", draft);
  await assert.rejects(service.approveBankNotificationImport("import-1", draft, slots["import-1"].key));
  assert.equal(slots["import-1"].key, submittedKeys[0]);

  const replay = await service.approveBankNotificationImport("import-1", draft, slots["import-1"].key);
  assert.equal(submittedKeys[1], submittedKeys[0], "the retry reuses the retained key");
  assert.equal(replay.status, "committed");
  assert.equal(replay.transaction_id, "txn-1", "the reply is the original committed row, not a second write");
});

test("owner generation gate rejects slower refreshes and previous-owner responses", () => {
  const gate = new service.BankImportRequestGate("owner-a");
  const first = gate.start("owner-a");
  assert.equal(gate.accepts(first), true);
  const refresh = gate.start("owner-a");
  assert.equal(gate.accepts(first), false, "an earlier same-owner response is stale");
  assert.equal(gate.accepts(refresh), true);
  const switched = gate.start("owner-b");
  assert.equal(gate.accepts(refresh), false, "the previous owner never paints after a switch");
  assert.equal(gate.accepts(switched), true);
  const returned = gate.start("owner-a");
  assert.equal(gate.accepts(switched), false, "switching back still rejects the abandoned request");
  assert.equal(gate.accepts(returned), true);
});

test("view reducer clears owner data and replaces only the confirmed import", () => {
  const initial = panel.initialBankImportsState("owner-1");
  assert.equal(initial.loading, true);
  assert.equal(initial.ownerID, "owner-1");
  const loaded = panel.bankImportsReducer(initial, {
    type: "loaded",
    ownerID: "owner-1",
    imports: [pending, committed],
    wallets,
    categories,
    mappings: [mapping],
  });
  assert.equal(loaded.loading, false);
  assert.equal(loaded.imports.length, 2);
  const replaced = panel.bankImportsReducer(loaded, { type: "import", item: { ...pending, status: "committed", transaction_id: "txn-9" } });
  assert.equal(replaced.imports.find(item => item.id === pending.id).status, "committed");
  assert.equal(replaced.imports.find(item => item.id === committed.id).status, "committed", "other rows are untouched");
  const reset = panel.bankImportsReducer(replaced, { type: "reset", ownerID: "owner-2" });
  assert.deepEqual(reset, { ownerID: "owner-2", imports: [], wallets: [], categories: [], mappings: [], loading: true, error: "" }, "owner switch clears every previous-owner row and mapping");
});

test("status, amount, date and mapping-draft helpers keep native copy and mask safety", () => {
  assert.equal(service.bankImportStatusLabel("pending_review"), "Chờ duyệt");
  assert.equal(service.bankImportStatusLabel("committed"), "Đã ghi");
  assert.equal(service.bankImportStatusLabel("duplicate"), "Trùng");
  assert.equal(service.bankImportStatusLabel("rejected"), "Đã bỏ qua");
  assert.equal(service.bankImportStatusTone("committed"), "success");
  assert.equal(service.bankImportStatusTone("rejected"), "muted");
  assert.equal(service.bankImportTypeLabel("income"), "Thu");
  assert.equal(service.bankImportTypeLabel("expense"), "Chi");
  assert.equal(service.bankImportAmountLabel(undefined), "Chưa đọc được số tiền");
  assert.match(service.bankImportAmountLabel(125000), /^125[.,]000 đ$/);
  assert.equal(service.bankImportDateLabel("2026-12-05T18:30:00Z", TIMEZONE), "06/12/2026");
  assert.equal(service.bankImportDateLabel("not-an-instant", TIMEZONE), "not-an-instant");

  assert.equal(service.EMPTY_BANK_MAPPING_DRAFT.accountIdentifier, "", "the create form starts blank, never from a masked response");
  assert.equal(service.isMaskedBankAccountIdentifier("12****34"), true);
  assert.equal(service.isMaskedBankAccountIdentifier("12••••34"), true);
  assert.equal(service.isMaskedBankAccountIdentifier("19001234567890"), false);

  const masked = service.parseBankMappingDraft({ ...service.EMPTY_BANK_MAPPING_DRAFT, sourceApplication: "Techcombank", accountIdentifier: "12****34", walletID: "wallet-1", categoryID: "cat-1" });
  assert.equal(masked.ok, false);
  assert.match(masked.error, /Không dùng giá trị đã che/);

  const missing = service.parseBankMappingDraft({ ...service.EMPTY_BANK_MAPPING_DRAFT, sourceApplication: "Techcombank", accountIdentifier: "19001234567890" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Chọn ví và danh mục/);

  const valid = service.parseBankMappingDraft({
    sourceApplication: " Techcombank ",
    accountIdentifier: " 19001234567890 ",
    walletID: " wallet-1 ",
    categoryID: " cat-1 ",
    mode: "automatic",
    includedInReports: false,
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.input, {
    source_application: "Techcombank",
    account_identifier: "19001234567890",
    wallet_id: "wallet-1",
    category_id: "cat-1",
    mode: "automatic",
    included_in_reports: false,
  });
});

test("pending rows expose only non-credit wallets, matching categories and approve/reject", () => {
  const html = render(panel.BankImportRow, {
    item: pending,
    wallets,
    categories,
    draft: { walletID: "wallet-1", categoryID: "cat-1" },
    busyAction: null,
    busy: false,
    onDraftChange: noop,
    onApprove: noop,
    onReject: noop,
    timezone: TIMEZONE,
  });
  assert.match(html, /Techcombank/);
  assert.match(html, /Chờ duyệt/);
  assert.match(html, /125[.,]000 đ · Chi/);
  assert.match(html, /TK 12\*\*\*\*34/);
  assert.match(html, /06\/12\/2026/);
  assert.match(html, /Ví/);
  assert.match(html, /Danh mục/);
  assert.match(html, /Duyệt/);
  assert.match(html, /Bỏ qua/);
  assert.match(html, /Tiền mặt/);
  assert.match(html, /Ăn uống/);
  assert.doesNotMatch(html, /Thẻ tín dụng/, "credit wallets are not approval targets");
  assert.doesNotMatch(html, /Lương/, "income categories are hidden for an expense import");
});

test("committed rows are read-only and never offer a second ledger write", () => {
  const html = render(panel.BankImportRow, {
    item: committed,
    wallets,
    categories,
    draft: { walletID: "wallet-1", categoryID: "cat-1" },
    busyAction: null,
    busy: false,
    onDraftChange: noop,
    onApprove: noop,
    onReject: noop,
    timezone: TIMEZONE,
  });
  assert.match(html, /Đã ghi/);
  assert.doesNotMatch(html, />Duyệt</);
  assert.doesNotMatch(html, />Bỏ qua</);
  assert.doesNotMatch(html, /<select/, "a committed import has no override controls");
});

test("malformed and duplicate payloads render safely without inventing data or actions", () => {
  const malformed = { ...pending, amount: undefined, type: undefined, occurred_at: "not-an-instant", account_identifier: undefined };
  const html = render(panel.BankImportRow, {
    item: malformed,
    wallets,
    categories,
    draft: { walletID: "", categoryID: "" },
    busyAction: null,
    busy: false,
    onDraftChange: noop,
    onApprove: noop,
    onReject: noop,
    timezone: TIMEZONE,
  });
  assert.match(html, /Chưa đọc được số tiền/);
  assert.doesNotMatch(html, /125[.,]000/, "a missing amount is never invented");
  assert.match(html, /not-an-instant/, "an unparseable instant falls back to the raw value");
  assert.doesNotMatch(html, /TK /, "a missing masked identifier is not invented");

  const duplicate = render(panel.BankImportRow, {
    item: { ...pending, status: "duplicate" },
    wallets,
    categories,
    draft: { walletID: "wallet-1", categoryID: "cat-1" },
    busyAction: null,
    busy: false,
    onDraftChange: noop,
    onApprove: noop,
    onReject: noop,
    timezone: TIMEZONE,
  });
  assert.match(duplicate, /Trùng/);
  assert.doesNotMatch(duplicate, />Duyệt</, "a duplicate import cannot be approved again");
});

test("loading, empty, error and first paint stay explicit with retry", () => {
  assert.match(render(panel.BankImportsLoadingState, {}), /Đang tải thông báo ngân hàng\.\.\./);
  const empty = render(panel.BankImportsEmptyState, {});
  assert.match(empty, /Chưa có thông báo ngân hàng/);
  assert.match(empty, /Chạy phím tắt Apple để gửi thông báo vào MyPocket\./);
  const error = render(panel.BankImportsErrorState, { message: "Không thể tải thông báo ngân hàng.", onRetry: noop });
  assert.match(error, /Không tải được thông báo ngân hàng/);
  assert.match(error, /Không thể tải thông báo ngân hàng\./);
  assert.match(error, /Thử lại/);

  const firstPaint = render(panel.BankNotificationImportsPanel, { ownerID: "owner-1" });
  assert.match(firstPaint, /Thông báo ngân hàng/);
  assert.match(firstPaint, /Đang tải thông báo ngân hàng\.\.\./);
  assert.doesNotMatch(firstPaint, /Chưa có mapping nhập tự động/, "mapping emptiness is not claimed before the first load resolves");
});

test("mapping list shows only the masked identifier and offers delete, not edit", () => {
  const html = render(panel.BankImportMappingsSection, {
    mappings: [mapping],
    wallets,
    categories,
    onAdd: noop,
    onDelete: noop,
  });
  assert.match(html, /Mapping nhập tự động/);
  assert.match(html, /Techcombank/);
  assert.match(html, /12\*\*\*\*34/);
  assert.match(html, /Tự động/);
  assert.match(html, /Tiền mặt/);
  assert.match(html, /Ăn uống/);
  assert.match(html, /Xóa mapping Techcombank/);
  assert.match(html, /Thêm mapping/);
  assert.match(html, /Phản hồi API luôn che số tài khoản/);
  assert.doesNotMatch(html, /Sửa mapping/, "masked responses cannot drive an edit form");
});

test("the service refuses a masked identifier before any mapping request", () => {
  const original = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return json({});
  };
  try {
    assert.throws(() => service.createBankNotificationMapping({
      source_application: "Techcombank",
      account_identifier: "12****34",
      wallet_id: "wallet-1",
      category_id: "cat-1",
      mode: "review",
      included_in_reports: true,
    }), /masked account identifiers/);
    assert.equal(called, false, "a masked value never reaches the API");
  } finally {
    globalThis.fetch = original;
  }
});

test("mapping create form starts blank, warns about masks and never echoes a masked value", () => {
  const html = render(panel.BankImportMappingCreateForm, {
    draft: service.EMPTY_BANK_MAPPING_DRAFT,
    wallets,
    categories,
    saving: false,
    error: "",
    onChange: noop,
    onSubmit: noop,
    onCancel: noop,
  });
  assert.match(html, /Số tài khoản đầy đủ/);
  assert.match(html, /Nhập số đầy đủ, không dùng giá trị đã che/);
  assert.match(html, /Duyệt trước/);
  assert.match(html, /Tự động \(khi máy chủ cho phép\)/);
  assert.match(html, /Lưu mapping/);
  assert.doesNotMatch(html, /value="12\*\*\*\*34"/, "the form is never prefilled from a masked API value");
  assert.match(html, /value=""/, "the identifier field starts empty");
});

test("mapping delete asks for confirmation and explains the ledger is unchanged", () => {
  const html = render(panel.BankImportMappingDeleteDialog, {
    mapping,
    deleting: false,
    onCancel: noop,
    onConfirm: noop,
  });
  assert.match(html, /Xóa mapping\?/);
  assert.match(html, /Techcombank/);
  assert.match(html, /12\*\*\*\*34/);
  assert.match(html, /Sổ giao dịch không thay đổi/);
  assert.match(html, /Hủy/);
  assert.match(html, /Xóa/);
});

test("the web slice exposes no device authority, submit, secret, token or raw-text surface", () => {
  const exposed = [...Object.keys(service), ...Object.keys(panel)].join(" ").toLowerCase();
  assert.doesNotMatch(exposed, /device|authority|shortcut|secret|token|submit|notificationtext|sourcetext/);

  const tainted = { ...pending, source_text: "SECRET RAW NOTIFICATION", notification_text: "SECRET RAW NOTIFICATION" };
  const html = render(panel.BankImportRow, {
    item: tainted,
    wallets,
    categories,
    draft: { walletID: "wallet-1", categoryID: "cat-1" },
    busyAction: null,
    busy: false,
    onDraftChange: noop,
    onApprove: noop,
    onReject: noop,
    timezone: TIMEZONE,
  });
  assert.doesNotMatch(html, /SECRET RAW NOTIFICATION/, "defensive rendering never includes raw notification text");
  assert.doesNotMatch(html, /device-authority|mpa_/);
});
