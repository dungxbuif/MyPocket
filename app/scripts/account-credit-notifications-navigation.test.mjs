import { strict as assert } from "node:assert";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  // 1. Router registers /account/credit and /account/notifications.
  const { router } = await server.ssrLoadModule("/src/router.tsx");
  const routePaths = router.routeTree.children.map(route => route.path).filter(Boolean);
  assert.ok(routePaths.includes("account/credit"), "route tree must include account/credit");
  assert.ok(routePaths.includes("account/notifications"), "route tree must include account/notifications");

  // 2. FinancePrototypePage mounts CreditLedgerPanel and NotificationsPanel.
  const fs = await import("node:fs/promises");
  const pageSource = await fs.readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  assert.match(pageSource, /CreditLedgerPanel/, "page must import CreditLedgerPanel");
  assert.match(pageSource, /NotificationsPanel/, "page must import NotificationsPanel");
  assert.match(pageSource, /\/account\/credit/, "page must match /account/credit path");
  assert.match(pageSource, /\/account\/notifications/, "page must match /account/notifications path");

  // 3. AccountPanel has menu rows for credit and notifications.
  const accountSource = await fs.readFile(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");
  assert.match(accountSource, /\/account\/credit/, "AccountPanel must have credit menu row");
  assert.match(accountSource, /\/account\/notifications/, "AccountPanel must have notifications menu row");
  assert.match(accountSource, /CreditCard/, "AccountPanel must use CreditCard icon");
  assert.match(accountSource, /Bell/, "AccountPanel must use Bell icon");

  // 4. AppHeader bell navigates to /account/notifications.
  const headerSource = await fs.readFile(new URL("../src/atomic/organisms/AppHeader.tsx", import.meta.url), "utf8");
  assert.match(headerSource, /useNavigate/, "AppHeader must import useNavigate");
  assert.match(headerSource, /\/account\/notifications/, "AppHeader bell must navigate to /account/notifications");

  // 5. AccountMenuRow union type includes new paths.
  const menuRowSource = await fs.readFile(new URL("../src/atomic/molecules/AccountMenuRow.tsx", import.meta.url), "utf8");
  assert.match(menuRowSource, /\/account\/credit/, "AccountMenuRow must accept /account/credit");
  assert.match(menuRowSource, /\/account\/notifications/, "AccountMenuRow must accept /account/notifications");

  console.log("Account credit & notifications navigation contract passed.");
} finally {
  await server.close();
}