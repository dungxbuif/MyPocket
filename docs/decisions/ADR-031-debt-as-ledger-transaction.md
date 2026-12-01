---
artifact_type: architecture_decision
id: ADR-031
status: accepted
owner: shared
updated: 2026-12-02
---

# ADR-031 — Vay/nợ là giao dịch trong sổ

## Bối cảnh

Chủ sản phẩm yêu cầu theo Money Lover, nơi vay, cho vay, trả và thu nợ là giao dịch làm đổi số dư ví. MyPocket
hiện giữ `obligations` tách khỏi ví. Bốn nhóm hệ thống `kind='debt'` đã seed nhưng chưa giao dịch nào dùng được
vì `categoryValid` bắt `category.kind == transaction.type`.

## Quyết định

Chấp nhận ngày 2026-12-02 (chủ sản phẩm giao cho AI tự chốt; D1, D2 của thiết kế server). Chưa có code.

- Khoản nợ mới có thể kèm giao dịch gốc, tạo nguyên tử; mỗi lần trả/thu là một giao dịch liên kết.
- `transaction.type` vẫn là `income`/`expense`; nhóm `debt` chỉ được dùng qua endpoint nợ.
- `obligations` vẫn là sổ nợ (gốc, đối tượng, hạn, còn lại).
- **Không tạo giao dịch hồi tố** cho khoản nợ cũ.
- Giao dịch nợ mặc định không tính vào báo cáo; không bao giờ tính vào ngân sách và hũ.

## Phương án bị loại

- Giữ nợ tách ví: không khớp Money Lover; số dư ví lệch thực tế khi vay hoặc cho vay.
- Thêm `transaction.type='debt'`: mọi công thức số dư và báo cáo phải học thêm một loại.
- Backfill giao dịch cho nợ cũ: đổi số dư lịch sử; chủ tài khoản có thể đã ghi tiền đó bằng giao dịch thường,
  dẫn tới đếm hai lần.

## Hệ quả

Số dư ví thay đổi khi ghi nợ mới. Sửa, xoá giao dịch gốc phải đi qua endpoint nợ. Mọi truy vấn đọc giao dịch
phải được rà. App phải đọc được `due_on` rỗng **trước** khi server cho phép. Quay lui phải điền lại `due_on`, và
giao dịch nợ đã tạo vẫn ở trong sổ.

## Liên kết

[Thiết kế server, mục 5](../work/tickets/PARITY-SERVER-20261202-DETAIL_DESIGN.md) ·
[Thiết kế MCP](../work/tickets/PARITY-MCP-20261202-DETAIL_DESIGN.md) ·
[Đối chiếu Money Lover](../design/reference-survey/2026-12-01-money-lover-parity-matrix.md). Chưa có code.
