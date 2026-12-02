# Phân loại backlog — 2026-12-01

Nguồn: [BACKLOG.md](../BACKLOG.md) (tiêu đề và ghi chú trạng thái các mục đầu file, bảng hàng đợi). Đây là
phân loại theo **trạng thái ghi trong backlog**, chưa kiểm chứng lại từng mục. Không đổi trạng thái mục nào.

## A. Chờ duyệt phát hành (cần chủ sản phẩm cho phép: commit, deploy, migration production)

- Chống ghi tín dụng trùng (server trước, app sau).
- Local-first ghi, giai đoạn 0–1. Giai đoạn 2–4 chưa duyệt.
- Sửa parser giá vàng BTMH và toàn bộ thay đổi app ngày 12-01 (chưa nằm trong BACKLOG).
- GitLab CI/CD: chờ job manifest/receipt ở `homelab-ops` và runner, tag, credential.
- Migration thủ công trên production; dọn tệp đính kèm (`baca2415`).
- Báo cáo/Insider và phân tích AI lưu lại; nhập XLSX (còn đánh giá model thật và review).
- MCP/API parity và đợt sửa review cuối.

## B. Chờ nghiệm thu của chủ tài khoản hoặc máy thật

- Thông báo ngân hàng qua phím tắt (cổng máy thật). APNs (giao nhận trên máy thật).
- Tra/sửa/xoá/nhân bản giao dịch; mua bán tài sản gắn ví; thẻ nợ và Sổ nợ; chế độ du lịch theo ví.
- Local-first đọc/ghi: thời gian trên máy thật, dark mode.
- Hũ như ví và AI gán hũ; UX polish (dark mode các màn còn lại); an toàn bản nháp; dữ liệu mẫu phong phú.
- AI nhập một lần với PDF/S3; CORE-03 (múi giờ, hũ, tổng kết tháng); trợ lý tài chính và dịch vụ mới.
- Tạo hũ qua trợ lý (`824dea29`); các feedback `8eeb848f`, `5ff74529`, `aa6ca3cf`, `1db32af3`.

Nhiều mục trong nhóm này sẽ đổi theo đối chiếu Money Lover (Sổ nợ, du lịch, thông báo ngân hàng). Nghiệm thu
bản cũ trước khi làm lại thì dễ phải làm hai lần.

## C. Hoãn hoặc cần quyết định, không được tự làm

- Tài khoản đầu tư theo số dư (`fc8cae65`): chủ sản phẩm yêu cầu chưa làm.
- WORKER-01 (cron riêng): mới ghi nhận. AI-ENTRY-03 (chọn provider/model): chỉ thiết kế, không bật provider.
- Hai luồng AI (DESIGN-09-AI): chỉ kế hoạch. Điều hướng native: bản nháp kế hoạch, phần lớn bị thay bởi
  quy tắc theo Money Lover.
- Theo ghi chú 10-19: phải đổi credential production do từng bị in ra output. Chưa rõ đã làm chưa.

## D. Làm được trong code, chưa xong

- Đối chiếu Money Lover: xem [bảng](../../design/reference-survey/2026-12-01-money-lover-parity-matrix.md).
  P12–P14, P16 (một phần) và P19 đã làm 12-01, còn chênh nhỏ ghi trong bảng. Cần thiết kế dữ liệu và server: P04, P05, P06, P08
  (cờ báo cáo), P09, P10, P11. Cần quyết phạm vi: P18, P20–P22.
- [Rà base component](NATIVE-BASE-COMPONENT-SCREEN-AUDIT-20261201.md): C2–C9, đáng chú ý C7 (ba hành động xoá
  không hỏi lại).
- 4 góp ý production còn mở ([rà](PRODUCTION-FEEDBACK-REVIEW-20261201.md)).
- UI test còn trỏ tới luồng cũ (Báo cáo trong Tài khoản, ngân sách trong Tài khoản, ô chuyển tiền cũ); mới
  chạy lại một bài.
