---
artifact_type: ticket
id: TICKET-04-03
status: in_progress
owner: human
parent: TICKET-04
trace:
  parent: TICKET-04-hu-chi-tieu.md
  guide: README.md
  detail_design: CORE-03-TIME-JARS-MONTH-DETAIL_DESIGN.md
  validation: ../VALIDATION_MATRIX.md
---

# TICKET-04-03 — Xem hũ cộng dồn

Ticket lớn: [Theo dõi chi tiêu bằng hũ](TICKET-04-hu-chi-tieu.md).

## Mục tiêu và phạm vi

Chọn hũ và khoảng tháng hoặc toàn bộ lịch sử để xem tổng chi và diễn biến.

## Tiêu chí nghiệm thu

- [x] Tổng chi đối chiếu được với giao dịch và từng tháng.
- [x] Có mức phân bổ thì xem thêm tổng/chênh lệch, ghi rõ các tháng thiếu mức.
- [x] Cộng dồn không tăng mức tháng mới và không được gọi là tiền thực có trong ví.
- [x] Đổi tên không mất lịch sử cùng hũ; hai hũ trùng tên không tự nhập chung.

Implementation local đã pass cumulative repository/API/native presentation tests; owner visual/device UAT còn mở.
