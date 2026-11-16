DROP TABLE IF EXISTS portfolio_trade_cash_links;
ALTER TABLE portfolio_trades DROP CONSTRAINT IF EXISTS portfolio_trades_owner_id_unique;
ALTER TABLE wallets DROP CONSTRAINT IF EXISTS wallets_owner_id_unique;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_owner_id_unique;
