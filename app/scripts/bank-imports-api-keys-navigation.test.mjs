import { strict as assert } from "node:assert";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  // 1. Router registers /account/bank-imports and /account/api-keys.
  const { router } = await server.ssrLoadModule("/src/router.tsx");
  const routePaths = router.routeTree.children.map(route => route.path).filter(Boolean);
  assert.ok(routePaths.includes("account/bank-imports"), "route tree must include account/bank-imports");
  assert.ok(routePaths.includes("account/api-keys"), "route tree must include account/api-keys");

  // 2. FinancePrototypePage mounts BankNotificationImportsPanel and ApiKeysPanel with ownerID keys.
  const fs = await import("node:fs/promises");
  const pageSource = await fs.readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
  assert.match(pageSource, /BankNotificationImportsPanel/, "page must import BankNotificationImportsPanel");
  assert.match(pageSource, /ApiKeysPanel/, "page must import ApiKeysPanel");
  assert.match(pageSource, /\/account\/bank-imports/, "page must match /account/bank-imports path");
  assert.match(pageSource, /\/account\/api-keys/, "page must match /account/api-keys path");
  assert.match(pageSource, /key=\{auth\.user\?\.id/, "panels must be keyed by ownerID for auth transitions");

  // 3. AccountPanel has menu rows for bank imports and API keys.
  const accountSource = await fs.readFile(new URL("../src/atomic/organisms/AccountPanel.tsx", import.meta.url), "utf8");
  assert.match(accountSource, /\/account\/bank-imports/, "AccountPanel must have bank-imports menu row");
  assert.match(accountSource, /\/account\/api-keys/, "AccountPanel must have api-keys menu row");
  assert.match(accountSource, /Landmark/, "AccountPanel must use Landmark icon");
  assert.match(accountSource, /KeyRound/, "AccountPanel must use KeyRound icon");

  // 4. AccountMenuRow union type includes new paths.
  const menuRowSource = await fs.readFile(new URL("../src/atomic/molecules/AccountMenuRow.tsx", import.meta.url), "utf8");
  assert.match(menuRowSource, /\/account\/bank-imports/, "AccountMenuRow must accept /account/bank-imports");
  assert.match(menuRowSource, /\/account\/api-keys/, "AccountMenuRow must accept /account/api-keys");

  console.log("Bank imports & API keys navigation contract passed.");
} finally {
  await server.close();
}