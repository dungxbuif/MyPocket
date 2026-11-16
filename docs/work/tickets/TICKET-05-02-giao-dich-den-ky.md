---
artifact_type: ticket
id: TICKET-05-02
status: implemented_local_in_review
owner: human
parent: TICKET-05
trace:
  parent: TICKET-05-dinh-ky-du-lich.md
  guide: README.md
---

# TICKET-05-02 — Tự ghi giao dịch đến kỳ

Ticket lớn: [Giao dịch định kỳ và du lịch](TICKET-05-dinh-ky-du-lich.md).

## Mục tiêu và phạm vi

Lịch đã bật tạo giao dịch bình thường để user xem và sửa sau.

## Tiêu chí nghiệm thu

- [x] Mỗi lần đến hạn chỉ tạo một giao dịch dù xử lý lại.
- [x] Note mặc định “Giao dịch định kỳ — {nội dung}”, lấy note hoặc tên lịch.
- [x] Giao dịch sửa/xóa độc lập; xóa không khiến chính lần đó tự xuất hiện lại.
- [x] Recurring không tự gắn Travel Mode.

## Implementation note — 2026-11-17

`POST /api/v1/recurring/run-due` materializes ordinary ledger transactions in
the same transaction as a unique `(schedule_id, due_at)` occurrence marker.
The marker makes retries idempotent, the generated row uses the explicit note
or `Giao dịch định kỳ — {tên lịch}`, and the recurring path leaves
`travel_event_id` empty. The generated transaction is not cascade-owned by the
schedule, so editing/deleting it does not cause the same due occurrence to be
recreated. Category/archive and account-timezone behavior are covered by the
backend integration suite; focused HTTP/native recurring tests pass.

Catch-up policy, day 29–31 semantics, a dedicated shared cron worker and live
delivery remain explicit owner/release decisions; this ticket does not claim a
production scheduler deployment.
