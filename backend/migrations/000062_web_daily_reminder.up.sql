-- Owner-scoped daily reminder preference and standards-based Web Push
-- subscriptions. Endpoint and key material stay server-side; the API only
-- returns subscription metadata and the public VAPID key.
CREATE TABLE IF NOT EXISTS daily_reminder_preferences (
  owner_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  minute_of_day integer NOT NULL DEFAULT 1260,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_reminder_preferences_minute_check
    CHECK (minute_of_day BETWEEN 0 AND 1439)
);

CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  endpoint_host text NOT NULL,
  p256dh_key text NOT NULL,
  auth_key text NOT NULL,
  device_label text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  failure_count integer NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_subscriptions_endpoint_check
    CHECK (endpoint LIKE 'https://%' AND length(endpoint) BETWEEN 1 AND 2048),
  CONSTRAINT web_push_subscriptions_keys_check
    CHECK (length(p256dh_key) > 0 AND length(auth_key) > 0),
  CONSTRAINT web_push_subscriptions_failure_count_check
    CHECK (failure_count >= 0)
);

-- A browser Push endpoint identifies exactly one device registration. The
-- same endpoint must never be active for two owners at once, otherwise a
-- sender could deliver owner A's reminder to a device now registered by B.
-- Revoked rows are retained as history and do not participate in the guard.
CREATE UNIQUE INDEX IF NOT EXISTS web_push_subscriptions_active_endpoint_unique
  ON web_push_subscriptions(endpoint)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS web_push_subscriptions_owner_active_idx
  ON web_push_subscriptions(owner_id, created_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS web_push_subscriptions_owner_endpoint_idx
  ON web_push_subscriptions(owner_id, endpoint);

-- One durable claim per owner and account-local date prevents overlapping
-- workers or retries from sending the same daily reminder twice.
CREATE TABLE IF NOT EXISTS daily_reminder_claims (
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  timezone text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, local_date),
  CONSTRAINT daily_reminder_claims_timezone_check CHECK (length(timezone) > 0)
);
