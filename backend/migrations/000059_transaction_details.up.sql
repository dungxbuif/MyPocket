-- Money Lover detail fields on ledger rows (parity S1). Additive only.
-- with_people holds display names only; location_label is free text, never coordinates.
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS with_people jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS location_label text,
  ADD COLUMN IF NOT EXISTS remind_at timestamptz;

ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_with_people_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_with_people_check
  CHECK (jsonb_typeof(with_people) = 'array' AND jsonb_array_length(with_people) <= 10);

ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_location_label_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_location_label_check
  CHECK (location_label IS NULL OR char_length(location_label) BETWEEN 1 AND 200);

CREATE INDEX IF NOT EXISTS transactions_owner_remind_idx
  ON transactions(owner_id, remind_at) WHERE remind_at IS NOT NULL;
