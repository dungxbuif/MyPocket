---
artifact_type: ticket
id: TICKET-08-01
status: implemented_local_in_review
owner: human
parent: TICKET-08
trace:
  parent: TICKET-08-danh-muc-tai-san.md
  guide: README.md
---

# TICKET-08-01 — Ghi tài sản và lịch sử mua bán

Ticket lớn: [Theo dõi danh mục tài sản](TICKET-08-danh-muc-tai-san.md).

## Mục tiêu và phạm vi

Quản lý tài sản, đơn vị/số lượng, mua/bán với giá và phí.

## Tiêu chí nghiệm thu

- [x] Xem được lượng đang giữ và lịch sử mua/bán từng tài sản.
- [x] Mua tính lại giá vốn bình quân; bán dùng giá bình quân ngay trước bán.
- [x] Mua 100.000 và 140.000 mỗi lần một đơn vị, bán một đơn vị 150.000 thì lãi 30.000 khi không phí.

## Cần chốt

Mua/bán có gắn ví thanh toán không; sửa/xóa lịch sử khiến lượng bán sau đó không đủ. Xem các tình huống còn mở trong [quy tắc nghiệp vụ](../../requirements/BUSINESS_RULES.md#các-tình-huống-cần-thống-nhất-tiếp).

Đã chốt trong [portfolio settlement design](PORTFOLIO-WALLET-SETTLEMENT-20261117-DETAIL_DESIGN.md): settlement tùy chọn cho trade mới, principal/fee là các giao dịch riêng và trade cũ không backfill. Automated backend/native proof pass; owner visual/device UAT còn mở.
