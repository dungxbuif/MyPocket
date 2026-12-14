# MyPocket trên web

MyPocket web dự kiến chạy tại `https://money.dungxbuif.com/` sau khi bản phát hành được triển khai. Hiện đường dẫn gốc chưa được bật; hãy tiếp tục dùng ứng dụng iPhone cho tới khi thông báo phát hành.

## Các việc có thể làm trên web

- Xem tổng quan, ví, giao dịch, ngân sách, báo cáo, hũ chi tiêu và chi tiết tháng.
- Quản lý sổ nợ, sổ tín dụng, giao dịch định kỳ, chế độ du lịch và tài sản tích lũy.
- Xem thông báo, rà soát giao dịch nhập từ thông báo ngân hàng, quản lý API key trong Tài khoản.
- Xuất CSV giao dịch của tài khoản ở **Tài khoản → Cài đặt**. Tệp dùng UTF-8 và mở được bằng ứng dụng bảng tính.
- Từ biểu tượng kính lúp, tìm giao dịch trong ví và khoảng thời gian đang chọn bằng ghi chú, danh mục, số tiền, loại hoặc danh mục. Có thể mở trực tiếp `/transactions?search=1`.

## Giới hạn cần biết

- Giao dịch tài chính trên web hiện cần kết nối mạng. Cài đặt PWA chỉ giúp mở giao diện; giao dịch chưa có hàng đợi gửi lại khi mất mạng. Nếu nút lưu báo lỗi, kiểm tra mạng rồi thử lại và kiểm tra lịch sử trước khi tạo lần nữa.
- Nếu form thêm giao dịch hoặc chuyển ví báo **không rõ đã lưu hay chưa**, hãy giữ nguyên form và nhấn Lưu lại khi có mạng. Nếu đã đóng form, hãy kiểm tra lịch sử giao dịch trước khi tạo mới.
- Tìm kiếm chỉ lọc các giao dịch đã tải trong phạm vi ví/thời gian đang chọn; số tổng kết kỳ không thay đổi theo từ khóa.
- Nhắc hằng ngày bằng thông báo cục bộ và phím tắt thu thập thông báo ngân hàng là chức năng riêng của iPhone. Bản web không hiển thị công tắc nhắc việc không hoạt động.
- API key mới chỉ hiển thị một lần sau khi tạo. Lưu nó ở nơi an toàn trước khi rời màn hình. Thu hồi key trong Tài khoản nếu không còn dùng.

Đây là tài liệu Markdown công khai, ổn định cho cả người dùng và trợ lý AI. Tài liệu OpenAPI chi tiết được lưu trong mã nguồn tại `backend/docs/swagger.json`; Swagger công khai đã đóng.
