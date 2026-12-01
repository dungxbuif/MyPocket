DROP INDEX IF EXISTS transactions_owner_remind_idx;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_location_label_check;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_with_people_check;
ALTER TABLE transactions
  DROP COLUMN IF EXISTS remind_at,
  DROP COLUMN IF EXISTS location_label,
  DROP COLUMN IF EXISTS with_people;
