---
artifact_type: ticket
id: TICKET-06-03
status: implemented_local_in_review
owner: human
parent: TICKET-06
trace:
  parent: TICKET-06-tiet-kiem-tin-dung-no.md
  guide: README.md
---

# TICKET-06-03 — Theo dõi sao kê và thanh toán thẻ

Ticket lớn: [Tiết kiệm, tín dụng và khoản nợ](TICKET-06-tiet-kiem-tin-dung-no.md).

## Mục tiêu và phạm vi

Xem sao kê, cần trả/đã trả/còn lại, hạn; ghi trả một phần hoặc toàn bộ.

## Tiêu chí nghiệm thu

- [x] Sao kê có danh sách phát sinh, số còn trả và hạn.
- [x] Trạng thái chưa trả/trả một phần/đã trả/quá hạn phản ánh số thực.
- [x] Thanh toán từ ví tiền cập nhật nợ, không tính chi mua hàng lần hai.

## Implementation note — 2026-11-17

`GET /api/v1/credit/wallets/{wallet_id}/statement` returns statement rows,
signed balance, available credit, configured statement/due days, amount due
and payment status. The dedicated payment endpoint writes one excluded source
expense plus one excluded credit-wallet payment row atomically; the pair is
not counted as a second purchase expense. Native and web credit views render
the same read model and focused/backend integration evidence passes.

Allocation order for overpayments, refunds after statement close and edits to
historical statement rows remain explicit business decisions; the current
implementation rejects invalid/over-limit payment shapes rather than guessing
an allocation policy.

## Cần chốt

Thứ tự phân bổ khoản trả, trả dư, hoàn sau sao kê và sửa giao dịch kỳ cũ. Xem các tình huống còn mở trong [quy tắc nghiệp vụ](../../requirements/BUSINESS_RULES.md#các-tình-huống-cần-thống-nhất-tiếp).
