---
artifact_type: ticket
id: TICKET-06
status: in_review
owner: human
kind: parent
requirements: [REQ-09, REQ-10, REQ-11]
trace:
  guide: README.md
---

# TICKET-06 — Tiết kiệm, tín dụng và khoản nợ

## Mục tiêu

Biết tiến độ để dành và các khoản còn phải trả hoặc phải thu.

## Ticket con

| Ticket | Phạm vi |
| --- | --- |
| [TICKET-06-01 — Theo dõi mục tiêu tiết kiệm](TICKET-06-01-muc-tieu-tiet-kiem.md) | Đặt mục tiêu/hạn cho ví tiết kiệm, nạp/rút và xem tiến độ. |
| [TICKET-06-02 — Theo dõi chi tiêu và hạn mức tín dụng](TICKET-06-02-chi-tieu-tin-dung.md) | Ghi mua hàng, hoàn tiền, phí/lãi; xem dư nợ và hạn mức còn. |
| [TICKET-06-03 — Theo dõi sao kê và thanh toán thẻ](TICKET-06-03-sao-ke-thanh-toan.md) | Xem sao kê, cần trả/đã trả/còn lại, hạn; ghi trả một phần hoặc toàn bộ. |
| [TICKET-06-04 — Quản lý vay và cho vay](TICKET-06-04-vay-cho-vay.md) | Ghi đối tác, gốc, chiều vay/cho vay, hạn và các lần giải ngân/thanh toán. |

## Hoàn thành khi

- Các ticket con đáp ứng tiêu chí nghiệm thu và được người dùng xác nhận.
- Số liệu và thao tác giữa các ticket con thống nhất với [đặc tả nghiệp vụ](../../requirements/BUSINESS_RULES.md).

Nguồn: [REQ-09, REQ-10, REQ-11](../../requirements/REQUIREMENTS.md). Quy ước trạng thái và liên kết chung: [Danh sách ticket](README.md).

## Implementation note — 2026-11-17

Savings, credit and obligation slices now have local API/native/web
implementations and automated evidence. TICKET-06-02 keeps source attribution
for refund/fee/interest open, and TICKET-06-03 keeps statement allocation edge
rules open; therefore the parent remains `in_review` pending owner decisions,
visual/device UAT and production rollout.
