---
artifact_type: ticket
id: TICKET-06-02
status: implemented_local_in_review
owner: human
parent: TICKET-06
trace:
  parent: TICKET-06-tiet-kiem-tin-dung-no.md
  guide: README.md
---

# TICKET-06-02 — Theo dõi chi tiêu và hạn mức tín dụng

Ticket lớn: [Tiết kiệm, tín dụng và khoản nợ](TICKET-06-tiet-kiem-tin-dung-no.md).

## Mục tiêu và phạm vi

Ghi mua hàng, hoàn tiền, phí/lãi; xem dư nợ và hạn mức còn.

## Tiêu chí nghiệm thu

- [x] Mua hàng tăng dư nợ, tính chi một lần.
- [ ] Hoàn tiền và phí/lãi có thông tin riêng, truy về nguồn được.
- [x] Dư nợ và hạn mức còn phản ánh hoạt động của ví tín dụng.

## Implementation note — 2026-11-17

Credit entry APIs and web/native credit-wallet surfaces support purchase,
refund, fee and interest rows with explicit `credit_kind`, direction-aware
categories, owner/wallet scope and a reconciled signed balance/available-limit
read model. Credit rows cannot enter through ordinary transaction routes, so a
purchase is counted once. The remaining unchecked item is intentionally kept
open: the current schema identifies refund/fee/interest rows but does not yet
link them to a source transaction or define cross-statement attribution.
Owner UAT and production release remain separate gates.

## Cần chốt

Hoàn tiền qua kỳ, phí/lãi và trường hợp trả dư. Xem các tình huống còn mở trong [quy tắc nghiệp vụ](../../requirements/BUSINESS_RULES.md#các-tình-huống-cần-thống-nhất-tiếp).
