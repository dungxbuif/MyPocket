# Environments

| Environment | Purpose | URL | Owner | Notes |
| --- | --- | --- | --- | --- |
| local | Development and automated tests | `http://localhost:4173` | shared | Uses disposable local services and `.env.local`. |
| production | Owner-operated MyPocket release | `https://money.dungxbuif.com` | project owner | Docker Swarm services run on `vm100-prod`; PostgreSQL database is `mypocket`. |

## Secrets

Document secret names only. Do not store secret values.

Production secret names are supplied to the `mypocket-api` service by the
deployment environment. They include `DATABASE_URL`, `REDIS_URL`, JWT and
refresh-token secrets, AI/OCR provider keys, Google OAuth credentials, S3
storage credentials, feedback-agent credentials, and Web Push VAPID keys.

Web Push daily reminders are shipped disabled: set `WEB_PUSH_ENABLED=true` and
provide `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` (or
`WEB_PUSH_VAPID_PRIVATE_KEY_FILE`) and `WEB_PUSH_VAPID_SUBJECT` to the API and
worker. The API reports `delivery_available` only while the sender worker's
heartbeat in `daily_reminder_worker_heartbeats` is fresh; a configured secret
alone does not advertise delivery.
