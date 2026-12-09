-- Rollback removes only the derived reminder queue. The send history is not
-- financial data; transactions and push subscriptions are untouched.
DROP TABLE IF EXISTS transaction_reminder_targets;
DROP TABLE IF EXISTS transaction_reminder_jobs;
