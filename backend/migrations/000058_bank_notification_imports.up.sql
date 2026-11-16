CREATE TABLE IF NOT EXISTS bank_notification_mappings (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  source_application text NOT NULL,
  account_identifier text NOT NULL,
  wallet_id text NOT NULL,
  category_id text NOT NULL,
  mode text NOT NULL DEFAULT 'review' CHECK (mode IN ('review', 'automatic')),
  included_in_reports boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, source_application, account_identifier),
  CONSTRAINT bank_notification_mappings_wallet_fk
    FOREIGN KEY (wallet_id, owner_id) REFERENCES wallets(id, owner_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bank_notification_imports (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  idempotency_key text NOT NULL,
  approval_idempotency_key text,
  source_application text NOT NULL,
  account_identifier text,
  source_hash text NOT NULL,
  source_text text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('review', 'automatic')),
  status text NOT NULL CHECK (status IN ('pending_review', 'committed', 'duplicate', 'rejected')),
  type text,
  amount bigint,
  occurred_at timestamptz NOT NULL,
  wallet_id text,
  category_id text,
  transaction_id text,
  included_in_reports boolean NOT NULL DEFAULT true,
  review_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (owner_id, request_id),
  CONSTRAINT bank_notification_imports_wallet_fk
    FOREIGN KEY (wallet_id, owner_id) REFERENCES wallets(id, owner_id) ON DELETE SET NULL (wallet_id),
  CONSTRAINT bank_notification_imports_transaction_fk
    FOREIGN KEY (transaction_id, owner_id) REFERENCES transactions(id, owner_id) ON DELETE SET NULL (transaction_id)
);

CREATE INDEX IF NOT EXISTS bank_notification_imports_owner_status_idx
  ON bank_notification_imports(owner_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS bank_notification_imports_source_hash_idx
  ON bank_notification_imports(owner_id, source_hash, created_at DESC);
