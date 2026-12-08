DROP TABLE IF EXISTS daily_reminder_worker_heartbeats;
DROP TABLE IF EXISTS daily_reminder_delivery_targets;
DROP INDEX IF EXISTS daily_reminder_claims_ready_idx;
ALTER TABLE daily_reminder_claims
  DROP CONSTRAINT IF EXISTS daily_reminder_claims_state_check,
  DROP CONSTRAINT IF EXISTS daily_reminder_claims_attempts_check,
  DROP CONSTRAINT IF EXISTS daily_reminder_claims_last_error_check,
  DROP COLUMN IF EXISTS state,
  DROP COLUMN IF EXISTS attempts,
  DROP COLUMN IF EXISTS available_at,
  DROP COLUMN IF EXISTS lease_until,
  DROP COLUMN IF EXISTS sent_at,
  DROP COLUMN IF EXISTS last_error,
  DROP COLUMN IF EXISTS updated_at;
