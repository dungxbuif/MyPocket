---
artifact_type: ticket
id: TICKET-05-01
status: implemented_local_in_review
owner: human
parent: TICKET-05
trace:
  parent: TICKET-05-dinh-ky-du-lich.md
  guide: README.md
---

# TICKET-05-01 — Quản lý lịch định kỳ

Ticket lớn: [Giao dịch định kỳ và du lịch](TICKET-05-dinh-ky-du-lich.md).

## Mục tiêu và phạm vi

Tạo/sửa, bật/tạm dừng/xóa lịch với tần suất, nội dung và ngày kết thúc tùy chọn.

## Tiêu chí nghiệm thu

- [x] Xem được lịch đang bật và lần phát sinh tiếp theo.
- [x] Tạm dừng/xóa lịch ngừng các lần sau, giữ giao dịch đã tạo.
- [x] Sửa lịch chỉ thay đổi các lần tiếp theo.

## Implementation note — 2026-11-17

Backend REST và web/native editors đã có CRUD owner-scoped cho lịch, bật/tạm
dừng, xóa lịch và hiển thị `next_run_at` theo múi giờ tài khoản. Cập nhật lịch
giữ nguyên các giao dịch đã materialize; thay đổi ví, nhóm, tần suất hoặc lần
chạy kế tiếp chỉ áp dụng cho lần chạy sau. Backend hiện xác thực và lưu cả
`wallet_id` khi cập nhật (tránh lỗi trước đây chỉ validate nhưng bỏ qua thay
đổi ví), đồng thời chặn category bị giới hạn ở ví khác. HTTP focused tests và
native recurring parity pass.

Owner visual/device UAT, live scheduler/worker cutover và production release
vẫn là gate riêng.

## Cần chốt

Ngày 29–31, đổi múi giờ, chạy bù và ví/hũ của lịch bị xóa. Xem các tình huống còn mở trong [quy tắc nghiệp vụ](../../requirements/BUSINESS_RULES.md#các-tình-huống-cần-thống-nhất-tiếp).
