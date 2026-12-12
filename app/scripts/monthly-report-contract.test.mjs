import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const service = await readFile(new URL("../src/services/monthlyReports.ts", import.meta.url), "utf8");
const panel = await readFile(new URL("../src/atomic/organisms/ReportsPanel.tsx", import.meta.url), "utf8");

assert.match(service, /\/api\/v1\/reports\/monthly\?\$\{query\.toString\(\)\}/);
assert.match(service, /query\.set\("granularity", filters\.granularity\)/);
assert.match(panel, /useState<"day" \| "week">\("day"\)/);
assert.match(panel, /fetchMonthlyReport\(month, \{ granularity(?:: "day")?, walletID: walletID \|\| undefined \}\)/);
assert.match(panel, /walletID: walletID \|\| undefined/);
assert.match(panel, /<WalletScopeSelector wallets=\{wallets\}/);
assert.match(panel, /report\.totals\.transaction_count/);
assert.match(panel, /report\.series\.map/);
assert.doesNotMatch(panel, /fetchTransactions\(\)/);

console.log("Monthly report source contract passed.");
