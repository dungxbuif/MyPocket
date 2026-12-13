import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";

test("report eligibility excludes included_in_reports=false, transfers, credit payments, and adjustments", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const { isReportableTransaction } = await server.ssrLoadModule("/src/services/transactionLogic.ts");
    const { buildWeekReportTotals } = await server.ssrLoadModule("/src/services/weekReport.ts");
    const { buildReportTrend } = await server.ssrLoadModule("/src/services/reportTrend.ts");

    assert.equal(isReportableTransaction({ type: "expense", included_in_reports: true, transfer_id: null }), true);
    assert.equal(isReportableTransaction({ type: "income", included_in_reports: true, transfer_id: null }), true);
    assert.equal(isReportableTransaction({ type: "expense", included_in_reports: false, transfer_id: null }), false);
    assert.equal(isReportableTransaction({ type: "income", included_in_reports: false, transfer_id: null }), false);
    assert.equal(isReportableTransaction({ type: "expense", included_in_reports: true, transfer_id: "tr-1" }), false);
    assert.equal(isReportableTransaction({ type: "income", included_in_reports: true, transfer_id: "tr-1" }), false);
    assert.equal(isReportableTransaction({ type: "expense", included_in_reports: true, credit_payment_id: "cp-1" }), false);
    assert.equal(isReportableTransaction({ type: "adjustment", included_in_reports: true, transfer_id: null }), false);

    const now = new Date("2026-12-13T12:00:00Z");
    const rows = [
      { type: "income", amount: 5000000, occurred_at: "2026-12-12T05:00:00Z", included_in_reports: true, transfer_id: null },
      { type: "expense", amount: 250000, occurred_at: "2026-12-12T06:00:00Z", included_in_reports: true, transfer_id: null },
      { type: "expense", amount: 13750000, occurred_at: "2026-12-12T07:00:00Z", included_in_reports: false, transfer_id: null },
      { type: "income", amount: 1000000, occurred_at: "2026-12-12T08:00:00Z", included_in_reports: true, transfer_id: "tr-1" },
      { type: "expense", amount: 1000000, occurred_at: "2026-12-12T08:00:00Z", included_in_reports: true, transfer_id: "tr-1" },
    ];
    assert.deepEqual(buildWeekReportTotals(rows, "Asia/Ho_Chi_Minh", now), { income: 5000000, expense: 250000 });
    assert.deepEqual(buildReportTrend(rows, "2026-12", "Asia/Ho_Chi_Minh"), [{ day: "2026-12-12", income: 5000000, expense: 250000 }]);
  } finally {
    await server.close();
  }
});
