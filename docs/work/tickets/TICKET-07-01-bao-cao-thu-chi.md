---
artifact_type: ticket
id: TICKET-07-01
status: implemented_local_in_review
owner: human
parent: TICKET-07
trace:
  parent: TICKET-07-bao-cao-tong-ket.md
  guide: README.md
---

# TICKET-07-01 — Xem báo cáo tổng quan và thu chi

Ticket lớn: [Báo cáo, Money Insider và tổng kết tháng](TICKET-07-bao-cao-tong-ket.md).

## Mục tiêu và phạm vi

Tổng quan, dòng tiền, danh mục và xu hướng; chọn ví, kỳ, xem giao dịch chi tiết.

## Quyết định triển khai local slice

The web Reports route now consumes the owner-scoped monthly report read model
(`GET /api/v1/reports/monthly?month=YYYY-MM&granularity=day`) for totals,
category allocation, transaction count, and trend points. This keeps web and
native reports on the same snapshot/rule-versioned source instead of combining
the older month summary, advisor overview, and unfiltered transaction list.
Money Insider remains a separate deterministic card and keeps its own endpoint.

This slice keeps the existing account-local current-month view and adds the
shared wallet scope selector. Both the monthly report and Money Insider request
carry the selected owner wallet filter. Arbitrary day/week/quarter/year
selectors and report transaction drill-down remain follow-up work because the
current web route has no approved interaction contract for those flows.

## Tiêu chí nghiệm thu

- [x] Số thu, chi, ròng và số giao dịch dùng monthly report snapshot đúng tháng tài khoản.
- [x] Danh mục report dùng breakdown server đã gộp cha/con; không còn cộng lại từ danh sách giao dịch không lọc.
- [ ] Có các kỳ ngày/tuần/tháng/quý/năm/toàn bộ/tùy chọn phù hợp report; web slice hiện chỉ có tháng hiện tại.
- [x] Nguồn lỗi/thiếu dữ liệu hiển thị rõ; report không rơi về dữ liệu unfiltered khi monthly snapshot lỗi.

Owner visual/UAT, arbitrary periods, and drill-down actions remain open gates
for the full ticket.
