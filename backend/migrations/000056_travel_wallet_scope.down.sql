DROP INDEX IF EXISTS travel_events_owner_active_wallet_idx;
DO $$
BEGIN
  IF EXISTS (
    SELECT owner_id
    FROM travel_events
    WHERE active = true
    GROUP BY owner_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'cannot roll back travel wallet scope while multiple active events exist for one owner';
  END IF;
END $$;
ALTER TABLE travel_events DROP CONSTRAINT IF EXISTS travel_events_wallet_fk;
ALTER TABLE travel_events DROP COLUMN IF EXISTS wallet_id;
CREATE UNIQUE INDEX IF NOT EXISTS travel_events_one_active_idx ON travel_events(owner_id) WHERE active = true;
