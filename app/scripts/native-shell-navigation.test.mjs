import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom", optimizeDeps: { noDiscovery: true } });
try {
  const { BottomNavigation } = await server.ssrLoadModule("/src/atomic/organisms/BottomNavigation.tsx");
  const nav = renderToStaticMarkup(
    React.createElement(BottomNavigation, { tab: "overview", onTabChange() {}, onAdd() {} }),
  );

  test("bottom navigation mirrors the native shell order", () => {
    const labels = ["Tổng quan", "Giao dịch", "Ngân sách", "Tài khoản"];
    const positions = labels.map((label) => nav.indexOf(label));
    for (const [index, position] of positions.entries()) {
      assert.ok(position >= 0, `${labels[index]} must be a primary destination`);
    }
    assert.deepEqual(positions, [...positions].sort((left, right) => left - right), "nav order must be overview, transactions, budgets, account");
    assert.doesNotMatch(nav, /Trợ lý/, "Assistant must not be a primary bottom-nav destination");
    assert.match(nav, /aria-label="Thêm giao dịch"/, "the centered Add action must remain");
    assert.match(nav, /grid-cols-5/, "the four destinations plus Add keep the five-slot grid");
  });

  const accountSource = await readFile(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");
  test("account exposes Assistant as a discoverable secondary row", () => {
    assert.match(accountSource, /to="\/assistant"/, "the account menu must link to the typed /assistant route");
    assert.match(accountSource, /label="Trợ lý tài chính"/, "the account row must be labelled Trợ lý tài chính");
  });

  const shellSource = await readFile(new URL("../src/atomic/templates/MobileAppShell.tsx", import.meta.url), "utf8");
  const pageSource = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  test("assistant is an immersive route with a shared back header", () => {
    assert.match(shellSource, /immersive/, "the shell must accept an immersive route state");
    assert.match(pageSource, /PageBackHeader/, "the assistant route must reuse the shared back header");
    assert.match(pageSource, /backTo="\/account"/, "Back from the assistant must land on Account");
    assert.match(pageSource, /tab === "assistant"/, "the assistant tab must be the route that gets the immersive treatment");
    assert.match(pageSource, /immersive=\{tab === "assistant"\}/, "the page must pass the flipped immersive state to the shell");
  });
} finally {
  await server.close();
}

console.log("Native shell navigation contract passed: budgets tab, assistant account row, immersive back route.");
