import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

/**
 * Regression contract for coordinator browser-QA finding:
 * creating a credit entry moved the shell total, but deleting it updated the
 * credit statement and left the shell total stale until a browser reload.
 *
 * The credit panel already emits onChanged for entry/payment/delete; the
 * /account/credit mount in FinancePrototypePage.tsx was the only analogous
 * account route that dropped the callback, so the parent refresh counter never
 * advanced and the shell total kept its old value.
 */

const pageSource = await readFile(new URL("../src/atomic/pages/FinancePrototypePage.tsx", import.meta.url), "utf8");
const ledgerSource = await readFile(new URL("../src/atomic/organisms/CreditLedgerPanel.tsx", import.meta.url), "utf8");
const walletSource = await readFile(new URL("../src/atomic/organisms/CreditWalletPanel.tsx", import.meta.url), "utf8");

function accountCreditBranch(source) {
  const start = source.indexOf('location.pathname === "/account/credit" ?');
  assert.notEqual(start, -1, "/account/credit branch must exist");
  const end = source.indexOf('location.pathname === "/account/notifications" ?', start);
  assert.notEqual(end, -1, "/account/credit branch must be followed by another account route");
  return source.slice(start, end);
}

test("credit route bumps the parent refresh counter and keeps the owner key", () => {
  const branch = accountCreditBranch(pageSource);
  assert.match(branch, /<CreditLedgerPanel/, "credit route must mount CreditLedgerPanel");
  assert.match(branch, /ownerID=\{auth\.user\?\.id \?\? ""\}/, "credit route must preserve the authenticated owner ID");
  assert.match(branch, /refreshKey=\{transactionRefresh\}/, "credit route must keep consuming the parent refresh counter");
  assert.match(
    branch,
    /onChanged=\{\(\) => setTransactionRefresh\(value => value \+ 1\)\}/,
    "credit route must advance transactionRefresh so the shell total re-reads in the same turn",
  );
});

test("create/payment/delete credit mutations notify the shell refresh callback", () => {
  assert.match(
    ledgerSource,
    /const changed = \(\) => \{ setReload\(value => value \+ 1\); onChanged\?\.\(\); \};/,
    "CreditLedgerPanel must fan panel reload and the parent callback through one change path",
  );
  assert.match(ledgerSource, /onChanged=\{changed\}/, "CreditWalletPanel must receive the combined change path");

  assert.match(
    walletSource,
    /await createCreditEntry\([\s\S]*?\n\s*onChanged\(\);/,
    "a created credit entry must call onChanged after the write succeeds",
  );
  assert.match(
    walletSource,
    /await createCreditPayment\([\s\S]*?\n\s*onChanged\(\);/,
    "a credit card payment must call onChanged after the write succeeds",
  );
  assert.match(
    walletSource,
    /await deleteCreditEntry\([\s\S]*?\n\s*onChanged\(\);/,
    "deleting a credit entry must call onChanged so the shell total stops showing the deleted amount",
  );
});

test("other account routes keep their refresh callbacks", () => {
  for (const route of ["/account/recurring", "/account/obligations", "/account/wallets"]) {
    const start = pageSource.indexOf(`location.pathname === "${route}"`);
    const startsWith = route === "/account/wallets"
      ? pageSource.indexOf(`location.pathname.startsWith("${route}") ? <`)
      : start;
    const index = start !== -1 ? start : startsWith;
    assert.notEqual(index, -1, `${route} route must remain mounted`);
    const window = pageSource.slice(index, index + 400);
    assert.match(window, /onChanged=\{\(\) => setTransactionRefresh/, `${route} must keep its parent refresh callback`);
  }
});

console.log("Credit shell refresh contract passed: create, payment and delete signal the parent refresh counter.");
