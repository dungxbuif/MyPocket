import { strict as assert } from "node:assert";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  // 1. Router registers /account/settings.
  const { router } = await server.ssrLoadModule("/src/router.tsx");
  const routePaths = router.routeTree.children.map(route => route.path).filter(Boolean);
  assert.ok(routePaths.includes("account/settings"), "route tree must include account/settings");

  // 2. FinancePrototypePage mounts SettingsPanel with ownerID key.
  const fs = await import("node:fs/promises");
  const pageSource = await fs.readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  assert.match(pageSource, /SettingsPanel/, "page must import SettingsPanel");
  assert.match(pageSource, /\/account\/settings/, "page must match /account/settings path");
  assert.match(pageSource, /key=\{auth\.user\?\.id/, "SettingsPanel must be keyed by ownerID for auth transitions");

  // 3. AccountPanel has menu rows for settings and months.
  const accountSource = await fs.readFile(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");
  assert.match(accountSource, /\/account\/settings/, "AccountPanel must have settings menu row");
  assert.match(accountSource, /Cài đặt/, "AccountPanel must have Cài đặt label");
  assert.match(accountSource, /Settings/, "AccountPanel must use Settings icon");
  assert.match(accountSource, /Tháng/, "AccountPanel must have Tháng label");
  assert.match(accountSource, /CalendarDays/, "AccountPanel must use CalendarDays icon");
  assert.match(accountSource, /accountMonthKey/, "AccountPanel must use accountMonthKey for month navigation");

  // 4. AccountMenuRow union type includes /account/settings.
  const menuRowSource = await fs.readFile(new URL("../src/atomic/molecules/AccountMenuRow.tsx", import.meta.url), "utf8");
  assert.match(menuRowSource, /\/account\/settings/, "AccountMenuRow must accept /account/settings");

  // 5. AccountMenuRow supports onClick for dynamic navigation (months).
  assert.match(menuRowSource, /onClick/, "AccountMenuRow must support onClick for dynamic routes");

  // 6. Month route still exists and MonthDetailPanel is still imported.
  assert.ok(routePaths.includes("months/$month"), "route tree must still include months/$month");
  assert.match(pageSource, /MonthDetailPanel/, "page must still import MonthDetailPanel");

  console.log("Settings & months navigation contract passed.");
} finally {
  await server.close();
}
