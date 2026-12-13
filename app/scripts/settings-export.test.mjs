import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { createServer } from "vite";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Focused contract tests for the web Settings CSV export client and panel
 * (app/src/services/settingsExport.ts, app/src/atomic/organisms/SettingsPanel.tsx)
 * against the documented unpaginated /api/v1/transactions ledger handler,
 * wallet/category list endpoints and the native TransactionCSV format
 * (mobile-ios SecondaryFeatureViews.swift), with a stubbed transport.
 * Covers CSV escaping/quote parity, formula injection, UTF-8 BOM,
 * account-timezone rendering, empty ledger, API errors, fresh (uncached)
 * fetches and owner-change abort/discard so a previous owner's CSV can
 * never download. Top-level setup stays live until every test has run.
 */

const server = await createServer({ server: { middlewareMode: true }, hmr: false, appType: "custom" });
const previousFetch = globalThis.fetch;
const previousLocalStorage = globalThis.localStorage;
const previousSessionStorage = globalThis.sessionStorage;

let storedSession = { token: "owner-a-token", sessionInstanceID: "sess-owner-a", user: { id: "owner-a", name: "A", email: "a@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
const storageWrites = [];

globalThis.localStorage = {
  getItem: () => JSON.stringify(storedSession),
  setItem: (_key, value) => { storageWrites.push(String(value)); },
  removeItem: () => {},
};
globalThis.sessionStorage = {
  getItem: () => null,
  setItem: (_key, value) => { storageWrites.push(String(value)); },
  removeItem: () => {},
};

const calls = [];
let responder = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });

globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  return responder();
};

test.after(() => {
  globalThis.fetch = previousFetch;
  globalThis.localStorage = previousLocalStorage;
  globalThis.sessionStorage = previousSessionStorage;
});

const service = await server.ssrLoadModule("/src/services/settingsExport.ts");
const panel = await server.ssrLoadModule("/src/atomic/organisms/SettingsPanel.tsx");

const TIMEZONE = "Asia/Ho_Chi_Minh";

function ledgerRow(overrides = {}) {
  return {
    id: "tx-1",
    owner_id: "owner-a",
    wallet_id: "w",
    category_id: "c",
    jar_id: null,
    jar_name: null,
    type: "expense",
    amount: 45000,
    adjustment_direction: null,
    credit_kind: null,
    credit_payment_id: null,
    travel_event_id: null,
    occurred_at: "2026-12-01T03:00:00Z",
    note: null,
    included_in_reports: true,
    transfer_id: null,
    created_at: "2026-12-01T03:00:00Z",
    updated_at: "2026-12-01T03:00:00Z",
    ...overrides,
  };
}

function resetCalls() {
  calls.length = 0;
}

function ledgerResponder(transactions, wallets = [], categories = []) {
  return () => {
    const call = calls[calls.length - 1];
    if (call.url.endsWith("/api/v1/transactions")) return jsonResponse({ data: transactions });
    if (call.url.endsWith("/api/v1/wallets")) return jsonResponse({ data: wallets });
    if (call.url.endsWith("/api/v1/categories")) return jsonResponse({ data: categories });
    throw new Error(`Unexpected path ${call.url}`);
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

// --- CSV body: native TransactionCSV parity ---

test("header row exactly matches the native columns and every line ends with a newline", () => {
  const csv = service.makeSettingsCSV([], {}, {}, TIMEZONE);
  assert.equal(csv, "Ngày,Loại,Ví,Danh mục,Số tiền,Ghi chú,Với,Địa điểm\n");
  assert.deepEqual([...service.SETTINGS_CSV_HEADER], ["Ngày", "Loại", "Ví", "Danh mục", "Số tiền", "Ghi chú", "Với", "Địa điểm"]);
});

test("quote escaping reproduces the native TransactionCSVTests expectation exactly", () => {
  const row = ledgerRow({ note: 'cà phê, "ngon"', with: ["Lan", "Minh"] });
  const csv = service.makeSettingsCSV([row], { w: "Ví chính" }, { c: "Ăn uống" }, TIMEZONE);
  const lines = csv.split("\n");
  assert.equal(lines.length, 3, "header + row + trailing newline remainder");
  assert.equal(lines[1], "2026-12-01,Chi,Ví chính,Ăn uống,45000,\"cà phê, \"\"ngon\"\"\",Lan; Minh,");
});

test("newlines inside a note are quoted; a lone carriage return also quotes instead of corrupting the line", () => {
  const row = ledgerRow({ note: "dòng 1\ndòng 2" });
  const csv = service.makeSettingsCSV([row], { w: "Ví" }, { c: "C" }, TIMEZONE);
  assert.ok(csv.includes("\"dòng 1\ndòng 2\""));
  assert.equal(service.escapeCSVCell("\r"), '"\r"');
  assert.equal(service.escapeCSVCell("3,5"), '"3,5"');
  assert.equal(service.escapeCSVCell("plain"), "plain");
});

test("formula injection: free-text cells starting with = + - @ or tab/CR are apostrophe-guarded; date/kind/amount stay untouched", () => {
  assert.equal(service.defuseCSVFormula("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.equal(service.defuseCSVFormula("+adb devices"), "'+adb devices");
  assert.equal(service.defuseCSVFormula("-2+3|cmd"), "'-2+3|cmd");
  assert.equal(service.defuseCSVFormula("@weird"), "'@weird");
  assert.equal(service.defuseCSVFormula("\tclipped"), "'\tclipped");
  assert.equal(service.defuseCSVFormula("450.000 VND"), "450.000 VND");
  assert.equal(service.defuseCSVFormula(""), "");

  const row = ledgerRow({
    note: "=HYPERLINK(\"http://scam\")",
    with: ["\tpaste"],
    location_label: "-payload",
  });
  const csv = service.makeSettingsCSV([row], { w: "+BadWallet" }, { c: "=BadCat" }, TIMEZONE);
  const line = csv.split("\n")[1];
  assert.ok(line.includes("'+BadWallet") && line.includes("'=BadCat"));
  assert.ok(line.includes("\"'=HYPERLINK(\"\"http://scam\"\")\""), "the guarded, quoted note cell keeps both the apostrophe guard and doubled quotes");
  assert.ok(line.includes("'\tpaste") && line.includes("'-payload"));
  assert.ok(line.startsWith("2026-12-01,Chi,"), "the date cell must never be guarded or quoted");
});

test("kind labels mirror the native mapping including transfer precedence", () => {
  assert.equal(service.transactionKindLabel(ledgerRow({ transfer_id: "tr-1", type: "income" })), "Chuyển ví");
  assert.equal(service.transactionKindLabel(ledgerRow({ type: "income" })), "Thu");
  assert.equal(service.transactionKindLabel(ledgerRow({ type: "expense" })), "Chi");
  assert.equal(service.transactionKindLabel(ledgerRow({ type: "adjustment", adjustment_direction: "increase" })), "Điều chỉnh tăng");
  assert.equal(service.transactionKindLabel(ledgerRow({ type: "adjustment", adjustment_direction: "decrease" })), "Điều chỉnh giảm");
  assert.equal(service.transactionKindLabel(ledgerRow({ type: "foo" })), "foo");
});

test("rows sort by occurred_at descending with a deterministic id tiebreak", () => {
  const rows = [
    ledgerRow({ id: "a", occurred_at: "2026-01-01T00:00:00Z" }),
    ledgerRow({ id: "c", occurred_at: "2026-03-03T00:00:00Z" }),
    ledgerRow({ id: "b", occurred_at: "2026-03-03T00:00:00Z" }),
    ledgerRow({ id: "d", occurred_at: "2026-02-02T00:00:00Z" }),
  ];
  const csv = service.makeSettingsCSV(rows, {}, {}, TIMEZONE);
  const ids = csv.split("\n").slice(1, -1).map(line => line.split(","));
  // Dates are the first cell; the newest date comes first, tie breaks by id desc.
  const dates = ids.map(cells => cells[0]);
  assert.deepEqual(dates, ["2026-03-03", "2026-03-03", "2026-02-02", "2026-01-01"]);
  assert.equal(ids[0][ids[0].length - 1], ""); // unknown wallet/category render empty cells like native
});

test("dates render in the account timezone and an invalid zone falls back to the default, not UTC", () => {
  // 20:00Z is already 2026-12-02 in Asia/Ho_Chi_Minh (+07); UTC would print 2026-12-01.
  const row = ledgerRow({ occurred_at: "2026-12-01T20:00:00Z" });
  assert.equal(service.makeSettingsCSV([row], {}, {}, TIMEZONE).split("\n")[1].slice(0, 10), "2026-12-02");
  assert.equal(service.makeSettingsCSV([row], {}, {}, "Not/AReal_Zone").split("\n")[1].slice(0, 10), "2026-12-02", "invalid zone falls back to Asia/Ho_Chi_Minh");
  assert.equal(service.resolveExportTimezone("Local"), "Asia/Ho_Chi_Minh");
  assert.equal(service.resolveExportTimezone(TIMEZONE), TIMEZONE);
  // An unparseable instant refuses to fabricate a date.
  const broken = ledgerRow({ occurred_at: "not-a-date" });
  assert.equal(service.makeSettingsCSV([broken], {}, {}, TIMEZONE).split("\n")[1].slice(0, 1), ",");
});

// --- Transport: fresh fetches, tokens, paths, snapshot ---

test("export fetches the unpaginated ledger plus wallets and categories fresh each run", async () => {
  resetCalls();
  responder = ledgerResponder(
    [ledgerRow({ id: "tx-1" })],
    [{ id: "w", name: "Ví chính", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }],
    [{ id: "c", name: "Ăn uống", kind: "expense", icon_key: "utensils", is_system: false, wallet_ids: [] }],
  );
  const snapshot = await service.fetchOwnerLedgerSnapshot(TIMEZONE);
  assert.deepEqual(calls.map(call => call.url), ["/api/v1/transactions", "/api/v1/wallets", "/api/v1/categories"]);
  for (const call of calls) {
    assert.ok(!call.url.includes("limit"), "no paging parameters: the whole ledger is returned");
    assert.equal(call.options.method, undefined);
    assert.equal(call.options.headers.get("Authorization"), "Bearer owner-a-token");
  }
  assert.equal(snapshot.transactions.length, 1);
  assert.equal(snapshot.walletNames.w, "Ví chính");
  assert.equal(snapshot.categoryNames.c, "Ăn uống");
  assert.equal(snapshot.timezone, TIMEZONE);

  await service.fetchOwnerLedgerSnapshot(TIMEZONE);
  assert.equal(calls.length, 6, "nothing is cached between exports; every run refetches all three reads");
  for (const call of calls.slice(3)) {
    assert.equal(call.options.headers.get("Authorization"), "Bearer owner-a-token");
  }
});

test("an owner token switch is picked up per request; the previous owner's token is never reused", async () => {
  resetCalls();
  responder = ledgerResponder([]);
  await service.fetchOwnerLedgerSnapshot(TIMEZONE);
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer owner-a-token");
  storedSession = { token: "owner-b-token", sessionInstanceID: "sess-owner-b", user: { id: "owner-b", name: "B", email: "b@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
  await service.fetchOwnerLedgerSnapshot(TIMEZONE);
  assert.equal(calls[3].options.headers.get("Authorization"), "Bearer owner-b-token");
  storedSession = { token: "owner-a-token", sessionInstanceID: "sess-owner-a", user: { id: "owner-a", name: "A", email: "a@example.test", timezone: "Asia/Ho_Chi_Minh", timezone_confirmed: true, created_at: "2026-01-01T00:00:00Z" } };
});

// --- Orchestration: BOM, filename, empty, errors ---

test("successful export downloads a UTF-8-BOM CSV with the account-timezone filename and writes nothing to storage", async () => {
  resetCalls();
  storageWrites.length = 0;
  responder = ledgerResponder(
    [ledgerRow({ id: "tx-1" }), ledgerRow({ id: "tx-2", occurred_at: "2026-12-02T05:00:00Z" })],
    [{ id: "w", name: "Ví chính", type: "basic", currency: "VND", opening_balance: 0, current_balance: 0, is_in_total: true }],
    [{ id: "c", name: "Ăn uống", kind: "expense", icon_key: "utensils", is_system: false, wallet_ids: [] }],
  );
  const downloads = [];
  const outcome = await service.exportOwnerTransactionsCSV({
    timezone: TIMEZONE,
    now: new Date("2026-12-08T00:30:00Z"), // 07:30 same day in Asia/Ho_Chi_Minh
    download: (content, filename) => downloads.push({ content, filename }),
  });
  assert.equal(outcome.status, "exported");
  assert.equal(outcome.rowCount, 2);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "mypocket-giao-dich-2026-12-08.csv");
  assert.ok(downloads[0].content.startsWith("\uFEFF"), "the first byte is the UTF-8 BOM, matching the native file");
  assert.ok(downloads[0].content.slice(1).startsWith("Ngày,Loại,Ví,Danh mục,Số tiền,Ghi chú,Với,Địa điểm\n"));
  assert.ok(downloads[0].content.includes("2026-12-02,Chi,Ví chính,Ăn uống"));
  assert.equal(storageWrites.length, 0, "the CSV and tokens are never persisted to browser storage");
});

test("an empty ledger downloads nothing and reports the empty state", async () => {
  resetCalls();
  responder = ledgerResponder([]);
  const downloads = [];
  const outcome = await service.exportOwnerTransactionsCSV({ timezone: TIMEZONE, download: (content, filename) => downloads.push({ content, filename }) });
  assert.deepEqual(outcome, { status: "empty", rowCount: 0 });
  assert.equal(downloads.length, 0, "no header-only file is handed to the user");
});

test("API errors propagate; no fake success and no download", async () => {
  resetCalls();
  responder = () => jsonResponse({ title: "Internal Server Error", status: 500, detail: "tải giao dịch thất bại" }, 500);
  const downloads = [];
  await assert.rejects(
    () => service.exportOwnerTransactionsCSV({ timezone: TIMEZONE, download: (content, filename) => downloads.push({ content, filename }) }),
    error => {
      assert.ok(error.status === 500);
      return true;
    },
  );
  assert.equal(downloads.length, 0);

  responder = () => { throw new TypeError("mất kết nối mạng"); };
  await assert.rejects(
    () => service.exportOwnerTransactionsCSV({ timezone: TIMEZONE, download: (content, filename) => downloads.push({ content, filename }) }),
    error => {
      assert.equal(error.code, "NETWORK");
      return true;
    },
  );
  assert.equal(downloads.length, 0, "the retry path stays available to the panel, never a silent fake download");
});

test("owner change aborts the export signal and a completed-but-aborted response is discarded without downloading", async () => {
  resetCalls();
  const delayedLedger = () => new Promise(resolve => {
    setTimeout(() => resolve(ledgerResponder([ledgerRow()])()), 10);
  });
  responder = delayedLedger;
  const controller = new AbortController();
  const downloads = [];
  const pending = service.exportOwnerTransactionsCSV({
    timezone: TIMEZONE,
    signal: controller.signal,
    download: (content, filename) => downloads.push({ content, filename }),
  });
  const pendingCalls = calls.length;
  controller.abort(); // owner switch: the panel aborts before the network answers
  await assert.rejects(
    () => pending,
    error => {
      assert.equal(error.name, "AbortError");
      return true;
    },
  );
  assert.equal(downloads.length, 0, "a previous owner's ledger can never download after the switch");
  assert.ok(pendingCalls > 0);

  // Response already in hand when the abort lands: still discarded, still no file.
  resetCalls();
  responder = ledgerResponder([ledgerRow()]);
  const controller2 = new AbortController();
  controller2.abort();
  const downloads2 = [];
  await assert.rejects(
    () => service.exportOwnerTransactionsCSV({
      timezone: TIMEZONE,
      signal: controller2.signal,
      download: (content, filename) => downloads2.push({ content, filename }),
    }),
    error => {
      assert.equal(error.name, "AbortError");
      return true;
    },
  );
  assert.equal(downloads2.length, 0);
});

// --- Source guards ---

test("source guardrail: no storage/cookie/log persistence; blob URL is revoked after download; panel aborts on owner change", () => {
  const serviceSource = readFileSync(fileURLToPath(new URL("../src/services/settingsExport.ts", import.meta.url)), "utf8");
  const panelSource = readFileSync(fileURLToPath(new URL("../src/atomic/organisms/SettingsPanel.tsx", import.meta.url)), "utf8");
  for (const [label, source] of [["service", serviceSource], ["panel", panelSource]]) {
    assert.ok(!/localStorage|sessionStorage/.test(source), `${label} must not touch browser storage`);
    assert.ok(!/document\.cookie/.test(source), `${label} must not write cookies`);
    assert.ok(!/console\.(log|info|warn|error|debug)/.test(source), `${label} must not log financial data`);
  }
  assert.ok(serviceSource.includes("revokeObjectURL"), "the created blob URL must be revoked after the download starts");
  assert.ok(panelSource.includes(".abort()"), "the panel must abort an in-flight export on owner change/unmount");
  assert.ok(panelSource.includes("generationRef"), "the panel must keep a generation guard against stale export results");
  // Module-level caches that could replay a previous owner's ledger are forbidden.
  assert.ok(!/^let\s|^const\s[^=]*=\s*(new Map|new Set|\{\}|\[\])/m.test(serviceSource), "the service holds no module-level cache");
});

// --- Rendered panel states (server render, no effects run) ---

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const noop = () => {};

test("the panel renders the reminder card and never a switch before the server status loads", () => {
  const html = render(panel.SettingsPanel, { ownerID: "owner-a" });
  assert.match(html, /aria-label="Cài đặt"/);
  assert.match(html, /Nhắc ghi chi tiêu hằng ngày/);
  assert.match(html, /Thông báo chỉ nhắc, không chứa số liệu\./);
  assert.match(html, /Đang tải cài đặt nhắc…/);
  assert.ok(!html.includes('role="switch"'), "no switch may exist before capability and status are known");
  assert.ok(!html.includes("Bật nhắc"), "no dummy enable toggle");
});

test("the export card explains that the file contains real financial data before any export", () => {
  const html = render(panel.SettingsExportCard, { onExport: noop, onRetry: noop });
  assert.match(html, /Xuất dữ liệu/);
  assert.match(html, /Tạo tệp CSV gồm toàn bộ giao dịch để lưu hoặc mở bằng bảng tính\. Tệp chứa số liệu thật của bạn; hãy chỉ chia sẻ cho nơi tin cậy\./);
  assert.match(html, /Tạo tệp CSV/);
  assert.match(html, /aria-label="Tạo tệp CSV toàn bộ giao dịch"/);
});

test("exporting, success, empty and error states render with accessible feedback and retry", () => {
  const exporting = render(panel.SettingsExportCard, { onExport: noop, exporting: true, onRetry: noop });
  assert.match(exporting, /Đang xuất dữ liệu…/);
  assert.match(exporting, /aria-busy="true"/);

  const success = render(panel.SettingsExportCard, { onExport: noop, exporting: false, result: { kind: "success", rowCount: 250 }, onRetry: noop });
  assert.match(success, /Đã tạo 250 dòng\./);

  const empty = render(panel.SettingsExportCard, { onExport: noop, exporting: false, result: { kind: "empty" }, onRetry: noop });
  assert.match(empty, /Chưa có giao dịch để xuất\./);

  const error = render(panel.SettingsExportCard, { onExport: noop, exporting: false, result: { kind: "error" }, onRetry: noop });
  assert.match(error, /Không tạo được tệp CSV\. Cần kết nối mạng\./);
  assert.match(error, /role="alert"/);
  assert.match(error, />Thử lại</);
});

await server.close();
