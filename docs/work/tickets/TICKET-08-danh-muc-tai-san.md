---
artifact_type: ticket
id: TICKET-08
status: in_review
owner: human
kind: parent
requirements: [REQ-14]
trace:
  guide: README.md
---

# TICKET-08 — Theo dõi danh mục tài sản

## Mục tiêu

Biết đang giữ bao nhiêu tài sản, giá vốn và lãi/lỗ.

## Ticket con

| Ticket | Phạm vi |
| --- | --- |
| [TICKET-08-01 — Ghi tài sản và lịch sử mua bán](TICKET-08-01-tai-san-mua-ban.md) | Quản lý tài sản, đơn vị/số lượng, mua/bán với giá và phí. |
| [TICKET-08-02 — Xem giá trị và lãi lỗ tài sản](TICKET-08-02-gia-tri-lai-lo.md) | Ghi/cập nhật giá, xem thị giá, giá vốn và lãi/lỗ đã/chưa thực hiện. |

## Hoàn thành khi

- Các ticket con đáp ứng tiêu chí nghiệm thu và được người dùng xác nhận.
- Số liệu và thao tác giữa các ticket con thống nhất với [đặc tả nghiệp vụ](../../requirements/BUSINESS_RULES.md).

Nguồn: [REQ-14](../../requirements/REQUIREMENTS.md). Quy ước trạng thái và liên kết chung: [Danh sách ticket](README.md).

Implementation local hiện đã cover portfolio asset/trade/price/history và
weighted-average P/L. Wallet settlement là lát cắt mới, opt-in và chỉ áp dụng
cho trade tạo mới; trade cũ không backfill. Owner visual/device UAT và
production migration/release vẫn là gate riêng.
