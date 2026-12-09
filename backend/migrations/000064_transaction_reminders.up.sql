-- Per-transaction Web Push reminder queue (ADR-033). One active job per
-- ordinary transaction row, keyed by the row's version (reminder_revision)
-- and the absolute remind_at instant. The queue stores only the instant and
-- delivery state; no display text, no wallet, no counterparty and no other
-- ledger field is copied here. A reschedule, clear or rollback of remind_at
-- cancels the previous job inside the same database transaction as the
-- financial write, and deleting the row removes its jobs through the
-- transaction foreign key. Rows that predate this migration are not
-- backfilled: an already saved native-only reminder must not suddenly reach
-- a registered browser.
CREATE TABLE IF NOT EXISTS transaction_reminder_jobs (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  transaction_id text NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  reminder_revision bigint NOT NULL,
  remind_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  sent_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transaction_reminder_jobs_revision_check CHECK (reminder_revision >= 1),
  CONSTRAINT transaction_reminder_jobs_state_check
    CHECK (state IN ('pending', 'processing', 'retry', 'sent', 'failed', 'expired', 'cancelled')),
  CONSTRAINT transaction_reminder_jobs_attempts_check CHECK (attempts >= 0),
  CONSTRAINT transaction_reminder_jobs_last_error_check CHECK (length(last_error) <= 128)
);

-- Exactly one queue row may be open for a transaction at a time. Cancelling
-- a job (clear, reschedule, expiry) frees the slot for the next write.
CREATE UNIQUE INDEX IF NOT EXISTS transaction_reminder_jobs_transaction_active_unique
  ON transaction_reminder_jobs(transaction_id)
  WHERE state IN ('pending', 'processing', 'retry');

CREATE INDEX IF NOT EXISTS transaction_reminder_jobs_ready_idx
  ON transaction_reminder_jobs(available_at, owner_id)
  WHERE state IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS transaction_reminder_jobs_owner_idx
  ON transaction_reminder_jobs(owner_id, transaction_id);

-- One durable target per active browser subscription for a job. A target
-- that accepted the push stays terminal so a retry never re-alerts the same
-- browser while another browser is still pending.
CREATE TABLE IF NOT EXISTS transaction_reminder_targets (
  job_id text NOT NULL REFERENCES transaction_reminder_jobs(id) ON DELETE CASCADE,
  subscription_id text NOT NULL REFERENCES web_push_subscriptions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, subscription_id),
  CONSTRAINT transaction_reminder_targets_state_check
    CHECK (state IN ('pending', 'retry', 'sent', 'revoked', 'failed', 'cancelled')),
  CONSTRAINT transaction_reminder_targets_attempts_check CHECK (attempts >= 0),
  CONSTRAINT transaction_reminder_targets_last_error_check CHECK (length(last_error) <= 128)
);

CREATE INDEX IF NOT EXISTS transaction_reminder_targets_ready_idx
  ON transaction_reminder_targets(job_id, available_at)
  WHERE state IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS transaction_reminder_targets_subscription_idx
  ON transaction_reminder_targets(subscription_id);
