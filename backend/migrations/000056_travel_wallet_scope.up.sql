DROP INDEX IF EXISTS travel_events_one_active_idx;

ALTER TABLE travel_events
  ADD COLUMN IF NOT EXISTS wallet_id text;

ALTER TABLE travel_events
  DROP CONSTRAINT IF EXISTS travel_events_wallet_fk;

ALTER TABLE travel_events
  ADD CONSTRAINT travel_events_wallet_fk
  FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS travel_events_owner_active_wallet_idx
  ON travel_events(owner_id, active, wallet_id, starts_on, created_at DESC);
