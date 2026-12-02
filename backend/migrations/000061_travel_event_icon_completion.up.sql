-- Travel events get an icon and a completion time (Money Lover "Đánh dấu hoàn tất").
-- Completed events stop auto-linking new transactions; their ledger stays readable.
ALTER TABLE travel_events ADD COLUMN IF NOT EXISTS icon_key text;
ALTER TABLE travel_events ADD COLUMN IF NOT EXISTS completed_at timestamptz;
UPDATE travel_events SET active = false WHERE completed_at IS NOT NULL;
