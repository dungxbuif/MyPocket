import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
try {
  const { LedgerPeriodSelector } = await server.ssrLoadModule("/src/atomic/molecules/LedgerPeriodSelector.tsx");
  const week = renderToStaticMarkup(React.createElement(LedgerPeriodSelector, {
    mode: "week", range: { start: "2026-09-21", end: "2026-09-27" }, weekOffset: 0,
    onModeChange() {}, onPreviousWeek() {}, onNextWeek() {}, onEditCustom() {},
  }));
  assert.match(week, /21\/09\/2026/);
  assert.match(week, /27\/09\/2026/);
  assert.match(week, /Tuần sau/);
  assert.match(week, /disabled=""/);
  assert.match(week, /Theo tuần/);
  assert.match(week, /Tùy chọn/);
  assert.doesNotMatch(week, /Tất cả/);

  const fs = await import("node:fs/promises");
  const quickAddSource = await fs.readFile(new URL("../src/atomic/organisms/QuickAddSheet.tsx", import.meta.url), "utf8");
  const transactionSource = await fs.readFile(new URL("../src/atomic/organisms/TransactionsPanel.tsx", import.meta.url), "utf8");
  assert.match(quickAddSource, /duplicateFrom\?: Transaction/);
  assert.match(quickAddSource, /title=\{transaction \? COPY\.editTitle : duplicateFrom \? COPY\.duplicateTitle/);
  assert.match(quickAddSource, /aria-label=\{COPY\.duplicate\}/);
  assert.match(transactionSource, /setDuplicating\(editing\)/);
  assert.match(transactionSource, /duplicateFrom=\{duplicating\}/);
  assert.match(transactionSource, /setBulkResult\(\{ succeeded: attempted, failed: \[\] \}\)/);
  assert.match(transactionSource, /bulkResult\.succeeded\.map\(transactionLabel\)/);
} finally {
  await server.close();
}
