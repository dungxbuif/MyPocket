ALTER TABLE portfolio_trades
  ADD CONSTRAINT portfolio_trades_owner_id_unique UNIQUE (owner_id, id);
ALTER TABLE wallets
  ADD CONSTRAINT wallets_owner_id_unique UNIQUE (owner_id, id);
ALTER TABLE transactions
  ADD CONSTRAINT transactions_owner_id_unique UNIQUE (owner_id, id);

CREATE TABLE IF NOT EXISTS portfolio_trade_cash_links (
  owner_id text NOT NULL,
  trade_id text NOT NULL,
  wallet_id text NOT NULL,
  principal_transaction_id text NOT NULL,
  fee_transaction_id text,
  principal_category_id text NOT NULL,
  principal_included_in_reports boolean NOT NULL DEFAULT true,
  fee_category_id text,
  fee_included_in_reports boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, trade_id),
  CONSTRAINT portfolio_trade_cash_links_trade_fk
    FOREIGN KEY (trade_id, owner_id) REFERENCES portfolio_trades(id, owner_id) ON DELETE CASCADE,
  CONSTRAINT portfolio_trade_cash_links_wallet_fk
    FOREIGN KEY (wallet_id, owner_id) REFERENCES wallets(id, owner_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_trade_cash_links_principal_tx_fk
    FOREIGN KEY (principal_transaction_id, owner_id) REFERENCES transactions(id, owner_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_trade_cash_links_fee_tx_fk
    FOREIGN KEY (fee_transaction_id, owner_id) REFERENCES transactions(id, owner_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_trade_cash_links_fee_pair_check
    CHECK ((fee_transaction_id IS NULL AND fee_category_id IS NULL) OR (fee_transaction_id IS NOT NULL AND fee_category_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS portfolio_trade_cash_links_principal_tx_idx
  ON portfolio_trade_cash_links(owner_id, principal_transaction_id);
CREATE UNIQUE INDEX IF NOT EXISTS portfolio_trade_cash_links_fee_tx_idx
  ON portfolio_trade_cash_links(owner_id, fee_transaction_id)
  WHERE fee_transaction_id IS NOT NULL;
