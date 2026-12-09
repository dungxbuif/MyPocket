---
artifact_type: erd_master
id: ERD-MASTER
status: draft
owner: shared
human_fields: [data_ownership_decisions, migration_approval]
ai_fields: [entities, relationships, constraints, migrations, linked_decisions]
shared_fields: [status, trace]
---

# ERD

## Recurring budget series — migration000035 (local candidate)

`budget_series`: owner FK, cadence, first/next calendar dates, active flag,
optimistic version, generation error and timestamps. `budget_series_configs`
stores effective-date revisions with name, positive safe-integer base limit,
wallet/category scope snapshots and optional carryover. Unique revision key:
`(series_id,effective_start_date)`.

`budgets` gains nullable `series_id` and `carryover_enabled` snapshot; a partial
unique index enforces one instance per `(series_id,start_date)`. Series FK is
deferrable so owner cleanup can remove configuration and periods in one
transaction. Scope deletion triggers stop affected series instead of turning
their revisions into all-wallet/all-category configurations. Existing budget
scope cascade behavior remains; transactions are untouched.

Carryover, effective limit, spent, savings reports and forecast remain derived
read fields, not stored counters or financial snapshots.
[ADR-023](../decisions/ADR-023-ledger-savings-recurring-budgets.md),
[design](../superpowers/specs/2026-10-16-savings-budget-design.md).

## Implemented calendar, jar, and month schema — Stage v1 baseline

The Stage v1 baseline adds `user.timezone` and `timezone_confirmed`, converts `wallets.target_date` to `date`, replaces budget timestamp bounds with account-calendar `start_date`/`end_date` date columns, and creates owner-scoped jars, month records, per-month configurations, month notes and nullable `transactions.transfer_id`. A fresh staging database reports migration version 1, `dirty=false`; repository integration tests use PostgreSQL. Month figures are derived from live ledger data; no report snapshot/close table or cron job exists. [ADR-008](../decisions/ADR-008-account-timezone-and-calendar-dates.md) is proposed; [CORE-03](../work/tickets/CORE-03-TIME-JARS-MONTH-DETAIL_DESIGN.md) is in progress pending UAT and reconciliation.

## Implemented AI entry schema — Stage v1 baseline

The Stage v1 baseline creates `ai_entry_sessions`, `ai_entry_messages`, `ai_entry_proposals`, `ai_entry_requests`, `transaction_attachments` and attachment links. The one-shot API uses the owner-scoped session row internally for process/idempotency only; it writes no messages or exposes history. `ai_entry_messages` is legacy and unused. Approval writes links in the same SQL transaction as the ledger row; owner/link-scoped download is implemented. Explicit cleanup command is implemented but not run against bucket contents. Live S3/OCR and browser download UAT remain pending. [ADR-005](../decisions/ADR-005-ai-entry-review.md), [ADR-006](../decisions/ADR-006-private-ai-attachments.md), [AI-ENTRY-02](../work/tickets/AI-ENTRY-02-BATCH-ATTACHMENTS-DETAIL_DESIGN.md).

## Implemented budget schema — Stage v1 baseline

`budgets`: text UUID id, owner_id FK user, name, positive safe-integer limit_amount, nullable wallet_id/category_id FKs, account-calendar `start_date`/`end_date` SQL `date`, timestamps. Owner/period index. Delete owner/wallet/category cascades matching budget configuration; deleting budget never removes transactions. Spent/remaining days/ended are derived fields, not stored counters. The Stage v1 baseline creates the final date-only schema. [ADR-004](../decisions/ADR-004-budget-api-data.md), [ADR-008](../decisions/ADR-008-account-timezone-and-calendar-dates.md), [API design](../work/tickets/API-SCREENS-01-DETAIL_DESIGN.md). No AutoMigrate is used.

## Notification preference and inbox — migration 000029

`wallets.goal_notifications_enabled` is an owner-owned boolean preference and
defaults to `false`. `notifications` stores owner-scoped in-app rows with
`kind`, title/body, a unique per-owner `dedupe_key`, optional `read_at` and
creation time. The inbox is read-only except for idempotent mark-read; worker
generation and push delivery are separate concerns.

## Web daily reminder and Push subscriptions — migration 000062

`daily_reminder_preferences` has one row per owner (`owner_id` primary key,
`ON DELETE CASCADE`) with `enabled`, `minute_of_day` constrained to 0..1439 and
timestamps. The minute is interpreted in the current `user.timezone`; no
timezone copy is stored, so a profile timezone edit applies to the next send.

`web_push_subscriptions` is owner-scoped (`owner_id` FK `user` `ON DELETE
CASCADE`) with an opaque `id`, endpoint and endpoint host, P-256 DH/auth key
material, optional device label/user agent, delivery state (`failure_count`,
`last_success_at`, `revoked_at`) and timestamps. The partial unique index
`web_push_subscriptions_active_endpoint_unique` allows at most one active owner
per endpoint globally, so a Push destination cannot deliver one owner's
reminder after another owner registers it. Re-subscription refreshes the row;
registering an endpoint active for another owner transfers the row and clears
the previous owner's delivery state, disabling that owner when it was their
last destination. `web_push_subscriptions_owner_active_idx` serves active lists
and `web_push_subscriptions_owner_endpoint_idx` serves re-subscription
reactivation. Preference changes, registration/transfer and revocation take a
shared PostgreSQL transaction advisory lock per owner (both owners for a
transfer, in sorted order) so an enable cannot race a last revoke. Endpoint and
key columns are server-only: no API response or log contains them. The endpoint
check requires `https://`; application validation further restricts hosts to
documented push services and rejects private/link-local/loopback resolutions.

`daily_reminder_claims` has a composite primary key `(owner_id, local_date)`
with `owner_id` FK `user` `ON DELETE CASCADE`, the account timezone used when
the row was enqueued and `claimed_at`. Migration `000063` extends the same row
into the durable delivery queue: `state` (`pending`, `processing`, `retry`,
`sent`, `failed`, `expired`, `cancelled`), `attempts`, `available_at`,
`lease_until`, `sent_at` and a bounded `last_error`. A worker claims due rows
with `FOR UPDATE SKIP LOCKED` and a lease; an expired `processing` lease is
reclaimable after a crash, and terminal states prevent a duplicate send. Rows
created by the earlier slice are marked `expired` and are never backfilled.
`daily_reminder_claims_ready_idx` serves due/retry polling.

`daily_reminder_delivery_targets` has a composite primary key `(owner_id,
local_date, subscription_id)` with FKs to the claim and the subscription, both
`ON DELETE CASCADE`. Per-browser `state`, `attempts`, `available_at`, `sent_at`
and bounded `last_error` let a retry skip a destination that already accepted
the reminder; a 404/410 target is `revoked`. The composite claim FK is
`daily_reminder_delivery_targets_delivery_fk`.

`daily_reminder_worker_heartbeats` stores only `worker_id`, `heartbeat_at` and
`updated_at`. The API reports `delivery_available` only while the sender
worker's heartbeat is fresh, so a configured secret alone cannot advertise
delivery. Claims, targets and preferences are separate so the due calculation
stays pure and testable.

## Per-transaction reminder queue — migration 000064

See [ADR-033](../decisions/ADR-033-transaction-reminder-web-push.md).
`transaction_reminder_jobs` is the durable due queue for one ordinary
transaction reminder. It is owner-scoped (`owner_id` FK `user` `ON DELETE
CASCADE`) and bound to its financial row (`transaction_id` FK `transactions`
`ON DELETE CASCADE`), so a delete removes the job in the same statement.
`reminder_revision` records the transaction version the reminder was
scheduled from, `remind_at` stores the absolute instant, and the state
columns mirror the daily queue contract: `state` (`pending`, `processing`,
`retry`, `sent`, `failed`, `expired`, `cancelled`), `attempts`,
`available_at`, `lease_until`, `sent_at` and a bounded `last_error`. The
partial unique index
`transaction_reminder_jobs_transaction_active_unique` allows at most one
open job per transaction: reschedule/clear cancels the previous job inside
the financial write transaction before a new job may exist. The rows store no
ledger field, note or display text; only the instant and delivery state
exist. The transaction repository synchronizes this queue inside create and
versioned update; an edit omitting `remind_at` preserves the current job, a
replayed mutative receipt never reaches the writer, and a same-instant
re-apply cannot reset attempts or reopen a terminal delivery. Rows with a
past or null `remind_at` get no job. No pre-migration `remind_at` is
backfilled.

`transaction_reminder_targets` has primary key `(job_id, subscription_id)`
with both FKs `ON DELETE CASCADE` to jobs and
`web_push_subscriptions`. Per-browser `state` (`pending`, `retry`, `sent`,
`revoked`, `failed`, `cancelled`), `attempts`, `available_at`, `sent_at` and
bounded `last_error` target exactly one browser per job, so a retry never
re-alerts a destination that already accepted the push. The worker-facing
claim/revalidate/lease-fence contracts are a separate slice.

## Field Ownership

- Human owns data ownership and migration approval.
- AI maintains entities, relationships, constraints, migrations, and linked decisions.

## Entities

## ASCII — mô hình ví và nhóm để review

`[E]` = đã có trong Go model/migration hiện tại; `[P]` = đề xuất, chưa có bảng/migration.
`1 --- 0..N` = một bản ghi có thể liên kết không hoặc nhiều bản ghi phía còn lại.
Sơ đồ chỉ liệt kê khoá và các trường cần đọc quan hệ, không phải toàn bộ schema triển khai.

Owner chốt tên bảng là `user`. Entity tài khoản đã có; đổi tên bảng sang `user` chưa được migration, nên sơ đồ đánh dấu `[R]` (rename pending).

```text
                      +----------------------------+
| user [E]                   |
                      | PK id                      |
                      | name, email                |
                      +----------------------------+
                           1                 1
                           |                 |
                        0..N              0..N
                           |                 |
       +---------------------------+  +---------------------------+
       | wallets [E]               |  | categories [E]            |
       | PK id                     |  | PK id                     |
       | FK owner_id -> user       |  | FK owner_id -> user       |
       | name, type, is_in_total   |  | FK parent_id -> categories|
       | currency = VND            |  | name, kind, system_key    |
       +---------------------------+  +---------------------------+
                    1                              1
                    |                              |
                 0..N                           0..N
                    |                              |
                    +--------+           +---------+
                             |           |
                    +----------------------------+
                    | category_wallets [E]       |
                    | FK category_id             |
                    | FK wallet_id               |
                    | UNIQUE(category_id,        |
                    |        wallet_id)          |
                    +----------------------------+

       categories (parent) 0..1 ----- 0..N categories (child)
       Parent: parent_id = NULL. Child: parent_id = parent.id.
       Maximum depth: parent -> child (2 levels).
```

- Ví thuộc một tài khoản. `type` là `basic`, `goal`, `credit`; chưa mở rộng sơ đồ sang sao kê/ledger khi thiết kế phần đó chưa hoàn tất.
- Một nhóm áp dụng cho nhiều ví và một ví dùng nhiều nhóm, qua liên kết `category_wallets`. API validate mọi `wallet_id` thuộc owner của nhóm trước khi thay thế liên kết.
- Đề xuất `categories` chứa bản nhóm theo tài khoản; catalog app cũ là nguồn seed với `system_key` ổn định. Chưa chốt giữa sao chép catalog theo account và catalog chung + override; sơ đồ trình bày phương án theo account để review, không xác nhận đã duyệt kiến trúc seed.
- `kind` là phân loại nghiệp vụ của catalog cũ. Chưa coi đây là ý nghĩa đã chốt của trường UI “category”.
- Khi triển khai phải ràng buộc nhóm, nhóm cha và ví liên kết cùng owner ở use case và DB; hai foreign key riêng lẻ chưa đủ chống liên kết chéo tài khoản. Không tự chọn mình làm cha, không tạo vòng lặp hoặc cấp ba.
- Không có dòng trong `category_wallets` nghĩa là nhóm chưa giới hạn theo ví. Ví mới không tự nhận liên kết từ nhóm hiện có.
- Xoá ví đã chốt xoá thực sau xác nhận. Không tự đặt cascade xoá danh mục toàn account từ liên kết ví; quy tắc xoá nhóm và ảnh hưởng lịch sử phải thiết kế riêng.

Nguồn: [UI Quản lý nhóm](../design/system/DESIGN.md#account--quản-lý-nhóm), [ticket nhóm](../work/tickets/TICKET-01-03-tong-vi-danh-muc.md), [thiết kế ví](../work/tickets/TICKET-01-02-DETAIL_DESIGN.md).

## Danh sách thực thể

| Entity/Table | Purpose | Owner | Notes |
| --- | --- | --- | --- |
| `user` | Authenticated account/user | User | Migration `000001` preserves legacy `app_users` IDs when renaming. |
| `wallets` | User-owned basic/goal/credit wallet | User | Migrated; VND enforced for this stage. |
| `categories` | System or user-owned group | System/User | Migrated; owner-approved system catalog is seeded through `000004`. |
| `category_wallets` | Quan hệ nhóm–ví áp dụng | Cùng user với nhóm/ví | Migrated; owner consistency remains use-case enforced. |
| `transactions` | Owner-scoped income/expense ledger entry | User | Migrated; ordinary income/expense rows belong to one wallet and one visible applicable category. Explicit adjustment rows are the only uncategorized exception. Nullable `transfer_id` links the two rows of an internal transfer. |
| `jars` | Stable owner-scoped jar identity | User | Migration `000014`; month-specific names/allocation live in `jar_month_configs`. |
| `jar_months` | Marks a month whose jar configuration has been initialized | User/month | Migration `000014`; serializes one-time prior-month copy, including empty initialization. |
| `jar_month_configs` | Name, allocation rule and active state for one jar/month | User/month/jar | Migration `000014`; historical rows remain when a later month changes. |
| `month_notes` | User-authored note for one account-local month | User/month | Migration `000015`; independent from calculated report figures. |
| `transaction_attachments` | Private S3 receipt metadata and OCR text/state | User/process | Migration `000011`–`000012`; object key is backend-only; 24-hour unlinked cleanup lifecycle. |
| `transaction_attachment_links` | Approved transaction-to-receipt relation | User via both FKs | Unique transaction/attachment pair; only created inside proposal approval. |
| `notifications` | Owner-scoped in-app notification inbox | User | Migration `000029`; unique `(owner_id, dedupe_key)` and newest-first index. |
| `push_tokens` | Owner-scoped iOS provider addresses for optional push delivery | User | Migration `000036`; token excluded from JSON/logs, unique by `(platform, environment, token)` and owner/device upsert key. The worker reads/revokes tokens server-side only. |
| `push_deliveries` | Durable notification-to-device APNs jobs | User/notification/token | Migration `000039`; unique by `(notification_id, push_token_id, environment)`, lease-fenced status/retry state, app-owned route payload only. |
| `travel_events` | Owner-scoped travel context event | User; optional wallet scope | Migration `000026` plus `000056`; nullable `wallet_id` is validated against the same owner, and wallet deletion resets the scope to all-wallet. Existing transaction links are cleared only when the event itself is deleted. |

## Relationships

| From | To | Relationship | Notes |
| --- | --- | --- | --- |
| `user` | `wallets` | 1-to-many | `wallets.owner_id` references `user.id`. |
| `user` | `categories` | 1-to-many | `categories.owner_id` references `user.id` for personal groups. |
| `categories` | `categories` | Parent 0..1 / children 0..N | Tối đa hai cấp. |
| `categories` | `wallets` | Many-to-many | Qua `category_wallets`; use case xác minh liên kết cùng owner. |
| `user` | `jars`, `month_notes`, `jar_months` | 1-to-many | Rows are owner-scoped; month and note keys use the first calendar day. |
| `jar_months` | `jar_month_configs` | 1-to-many | Composite `(owner_id, month)` FK; a month is copied/initialized once. |
| `jars` | `jar_month_configs` | 1-to-many | Composite `(owner_id, jar_id)` FK prevents cross-owner configuration. |
| `jars` | `transactions` | 1-to-many optional | Composite owner/jar FK; use case additionally validates ordinary-expense kind and month configuration. |
| `transactions` | `transactions` | Paired 1-to-1 by nullable `transfer_id` | Source expense and destination income share a transfer id; both rows are created atomically and excluded from reports/jars. |
| `transactions` | `transaction_attachments` | Many-to-many | Qua `transaction_attachment_links`; transaction owner and attachment owner are both checked before signed download. |
| `user` | `notifications` | 1-to-many | `notifications.owner_id` references `user.id` with cascade delete; all reads/marks scope by owner. |
| `user` | `push_tokens` | 1-to-many | `push_tokens.owner_id` references `user.id` with cascade delete; registration/revocation always uses the authenticated owner. |
| `user` | `travel_events` | 1-to-many | `travel_events.owner_id` references `user.id`; multiple active events are allowed. |
| `wallets` | `travel_events` | 1-to-many optional | `travel_events.wallet_id` references `wallets.id` with `SET NULL`; repository validation requires the wallet owner to equal `travel_events.owner_id`. |

## Constraints

- `user.id` là khoá chính đích, giữ nguyên ID tài khoản hiện có khi đổi tên bảng.
- `wallets.owner_id` is required and indexed; every repository query scopes by owner.
- `wallets.type` accepts `basic`, `goal`, or `credit`.
- `wallets.currency` is fixed to `VND` for the current stage.
- `user.timezone` must be a valid IANA zone. Instants remain UTC `timestamptz`; calendar dates and month keys have no time-of-day or implicit UTC conversion.
- Jar/month configuration and note repositories are owner-scoped. Jar spend, monthly totals and completion state are derived; they are not stored as counters or immutable close snapshots.
- Daily reminder preference, browser push subscriptions and per-local-date claims are all owner-scoped. Endpoint/key material is server-only; only subscription metadata and the public VAPID key may leave the server. A claim is unique per owner/local date and is never backfilled for a missed prior day.
- Xoá thực sau xác nhận đã được owner chốt, kể cả ví có giao dịch. Migration `000003` cascade xoá transaction thuộc ví; không cascade xoá danh mục toàn account từ liên kết ví. Không có unique constraint tên ví. Chi tiết tác động tới ví đối ứng cần thiết kế cùng giao dịch liên kết.

## Migrations

- Versioned SQL migrations are active. [`DATABASE.md`](DATABASE.md) defines the dev/prod command and migration ledger; API startup does not invoke `AutoMigrate`.
- Stage v1 uses one forward baseline, `000001_stage_v1`, and reports version 1 clean on a fresh staging database.
- Rollbacks of `000014`/`000015` refuse to drop user jar/note data. Do not run destructive down migrations against populated environments. `000013` rollback retains account timezone preferences.
- Adjustment ledger, credit/debt semantics, and recurring execution remain separate designs. Paired internal transfers are implemented through migration `000016`; pair edit/delete and replay idempotency remain follow-up work.
- Migration `000062` adds owner reminder preferences, standards-based Web Push subscriptions and owner/local-date due claims; it stores no client-readable secrets and does not enable a sender by itself.
- Migration `000063` turns the claim row into a leased delivery queue, adds per-subscription delivery targets and the sender-worker heartbeat table. Existing claims are marked `expired` so a pre-migration day is never sent later.

## Linked Decisions

- [ADR-032 — Web Push daily reminder boundary](../decisions/ADR-032-web-push-daily-reminder.md) (accepted 2026-12-08; persistence/API and backend sender/worker implemented, browser UI deferred).
- [ADR-008 — Account timezone and calendar dates](../decisions/ADR-008-account-timezone-and-calendar-dates.md) (proposed; implementation evidence recorded, owner decision status remains human-owned).
