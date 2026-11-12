CREATE TABLE IF NOT EXISTS obligations (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  direction text NOT NULL,
  principal_amount bigint NOT NULL,
  counterparty text NOT NULL,
  due_on date NOT NULL,
  note text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT obligations_direction_check CHECK (direction IN ('borrowed', 'lent')),
  CONSTRAINT obligations_principal_check CHECK (principal_amount > 0 AND principal_amount <= 9007199254740991),
  CONSTRAINT obligations_counterparty_check CHECK (char_length(trim(counterparty)) > 0),
  CONSTRAINT obligations_version_check CHECK (version > 0),
  CONSTRAINT obligations_owner_fk FOREIGN KEY (owner_id) REFERENCES "user"(id) ON DELETE CASCADE,
  UNIQUE (id, owner_id)
);

CREATE INDEX IF NOT EXISTS obligations_owner_active_due_idx
  ON obligations(owner_id, due_on, created_at DESC)
  WHERE archived_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS transactions_id_owner_unique_idx
  ON transactions(id, owner_id);

CREATE TABLE IF NOT EXISTS obligation_repayments (
  obligation_id text NOT NULL,
  owner_id text NOT NULL,
  transaction_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (obligation_id, transaction_id),
  CONSTRAINT obligation_repayments_one_debt_per_transaction UNIQUE (owner_id, transaction_id),
  CONSTRAINT obligation_repayments_obligation_owner_fk
    FOREIGN KEY (obligation_id, owner_id) REFERENCES obligations(id, owner_id) ON DELETE CASCADE,
  CONSTRAINT obligation_repayments_transaction_owner_fk
    FOREIGN KEY (transaction_id, owner_id) REFERENCES transactions(id, owner_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS obligation_repayments_owner_obligation_idx
  ON obligation_repayments(owner_id, obligation_id);
