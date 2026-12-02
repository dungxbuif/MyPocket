-- A wallet can no longer be deleted while it still has transactions. The old CASCADE erased the
-- money rows silently. NO ACTION is checked at the end of the statement, so deleting a user (which
-- cascades to both wallets and transactions in one statement) still works.
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_wallet_id_fkey;
ALTER TABLE transactions
  ADD CONSTRAINT transactions_wallet_id_fkey
  FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON DELETE NO ACTION;
