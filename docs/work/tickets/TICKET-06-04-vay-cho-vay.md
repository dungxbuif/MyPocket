---
artifact_type: ticket
id: TICKET-06-04
status: in_review
owner: human
parent: TICKET-06
trace:
  parent: TICKET-06-tiet-kiem-tin-dung-no.md
  guide: README.md
  detail_design: TICKET-06-04-DETAIL_DESIGN.md
  implementation_plan: ../../superpowers/plans/2026-11-10-obligations-api.md
  validation_matrix: ../VALIDATION_MATRIX.md
  release_notes: ../../releases/CHANGELOG.md
---

# TICKET-06-04 — Quản lý vay và cho vay

Ticket lớn: [Tiết kiệm, tín dụng và khoản nợ](TICKET-06-tiet-kiem-tin-dung-no.md).

## Mục tiêu và phạm vi

Ghi đối tác, gốc, chiều vay/cho vay, hạn và các lần giải ngân/thanh toán.

## Tiêu chí nghiệm thu

- [x] Xem khoản còn phải thu/trả theo đối tác và hạn qua API/MCP.
- [x] Mỗi lần thanh toán liên kết với khoản nợ và cập nhật gốc còn lại.
- [ ] Tiền gốc và lãi được phân biệt trong hoạt động và báo cáo.

## Cần chốt

Phân loại thu hồi gốc/tiền vay khi tính tổng thu thực tế của hũ. Xem các tình huống còn mở trong [quy tắc nghiệp vụ](../../requirements/BUSINESS_RULES.md#các-tình-huống-cần-thống-nhất-tiếp).

## Phạm vi triển khai hiện tại

- Port read/write model khoản vay từ implementation lưu trữ cũ sang backend hiện tại.
- Cung cấp API owner-scoped để tạo, xem, sửa, lưu trữ và liên kết một giao dịch trả gốc.
- Áp dụng optimistic concurrency bằng `expected_version` cho sửa và lưu trữ.
- Mở cùng contract qua MCP owner tools và OpenAPI.
- Không tự động đổi `included_in_reports`, category, hũ hoặc số tiền của giao dịch được liên kết; quy tắc gốc/lãi trong báo cáo vẫn là câu hỏi nghiệp vụ mở.
- UI native nằm ngoài lát cắt backend này và chỉ triển khai sau khi API được xác minh.

## Phê duyệt

Owner yêu cầu “làm luôn” ngày 2026-11-10 sau khi xác nhận module cũ tồn tại nhưng chưa được port. Phê duyệt này bao phủ lát cắt backend/API/MCP mô tả trong [detail design](TICKET-06-04-DETAIL_DESIGN.md).

## Verification và giới hạn

- Domain: 9 obligation tests PASS.
- PostgreSQL disposable: migration `000054` và repository/race tests PASS cho owner isolation, CAS, idempotency, direction, special rows, reuse và overpayment.
- HTTP/OpenAPI/MCP: controller suite PASS 324 tests; catalog có 121 owner tools và năm `obligations.*` operations.
- Independent review phát hiện và regression-cover: list aggregate từng bị bỏ qua bởi GORM, transaction update có thể phá principal/direction, đổi chiều sau repayment và preflight còn ghim `053`; các lỗi quan trọng đã được sửa trong một RED→GREEN pass.
- Backend full suite và `go vet` được ghi trong [validation matrix](../VALIDATION_MATRIX.md).
- Native `Sổ nợ` list, repayment linking, edit và archive đã được triển khai
  cục bộ trong [detail design maintenance](TICKET-06-04-NATIVE-MAINTENANCE-20261117-DETAIL_DESIGN.md)
  và vẫn chờ device/UAT. Assistant proposal/confirmation, interest split,
  report/hũ classification và production release còn mở; ticket giữ
  `in_review`.
