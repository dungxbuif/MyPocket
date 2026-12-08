-- Durable Web Push daily-reminder delivery queue. Slice 1 inserted an
-- owner+local-date claim at send time; a crash between the insert and the send
-- could lose that day's reminder. This migration turns the claim row into an
-- explicit delivery job with state, attempts, availability and a worker lease,
-- and adds per-subscription targets so a retry never re-sends to a browser that
-- already accepted the reminder. Rows created before this migration are marked
-- expired: they must not be backfilled on the next worker pass.
ALTER TABLE daily_reminder_claims
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'expired',
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- New rows start pending. Existing slice-1 claims keep the 'expired' value and
-- are never sent later.
ALTER TABLE daily_reminder_claims ALTER COLUMN state SET DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_reminder_claims_state_check'
  ) THEN
    ALTER TABLE daily_reminder_claims
      ADD CONSTRAINT daily_reminder_claims_state_check
      CHECK (state IN ('pending', 'processing', 'retry', 'sent', 'failed', 'expired', 'cancelled'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_reminder_claims_attempts_check'
  ) THEN
    ALTER TABLE daily_reminder_claims
      ADD CONSTRAINT daily_reminder_claims_attempts_check CHECK (attempts >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_reminder_claims_last_error_check'
  ) THEN
    ALTER TABLE daily_reminder_claims
      ADD CONSTRAINT daily_reminder_claims_last_error_check
      CHECK (length(last_error) <= 128);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS daily_reminder_claims_ready_idx
  ON daily_reminder_claims(available_at, owner_id)
  WHERE state IN ('pending', 'retry');

-- One row per subscription for an owner/date delivery. A successful target is
-- terminal even when another browser must retry, and a subscription retired by
-- the push service (404/410) is recorded as revoked rather than retried.
CREATE TABLE IF NOT EXISTS daily_reminder_delivery_targets (
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  subscription_id text NOT NULL REFERENCES web_push_subscriptions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, local_date, subscription_id),
  CONSTRAINT daily_reminder_delivery_targets_delivery_fk
    FOREIGN KEY (owner_id, local_date)
    REFERENCES daily_reminder_claims(owner_id, local_date)
    ON DELETE CASCADE,
  CONSTRAINT daily_reminder_delivery_targets_state_check
    CHECK (state IN ('pending', 'retry', 'sent', 'revoked', 'failed', 'cancelled')),
  CONSTRAINT daily_reminder_delivery_targets_attempts_check CHECK (attempts >= 0),
  CONSTRAINT daily_reminder_delivery_targets_last_error_check CHECK (length(last_error) <= 128)
);

CREATE INDEX IF NOT EXISTS daily_reminder_delivery_targets_ready_idx
  ON daily_reminder_delivery_targets(owner_id, local_date, available_at)
  WHERE state IN ('pending', 'retry');

-- Operational activation heartbeat. It proves a sender-capable worker process
-- is deployed and running before the API advertises delivery_available. No
-- owner, endpoint or key material is stored here.
CREATE TABLE IF NOT EXISTS daily_reminder_worker_heartbeats (
  worker_id text PRIMARY KEY,
  heartbeat_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_reminder_worker_heartbeats_worker_check CHECK (length(worker_id) > 0)
);
