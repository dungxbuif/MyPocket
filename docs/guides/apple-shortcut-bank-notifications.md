# Nhập thông báo ngân hàng bằng Apple Shortcuts

MyPocket nhận thông báo giao dịch ngân hàng qua App Intent
`Nhập giao dịch từ thông báo ngân hàng`. Shortcut không chứa JWT, API key hay
bot token; nó chạy bằng phiên đăng nhập đã lưu trong MyPocket.

## Tạo shortcut

1. Mở MyPocket một lần và đăng nhập đúng tài khoản muốn ghi sổ.
2. Mở Shortcuts → Automation → tạo automation từ thông báo của ứng dụng ngân
   hàng bạn dùng.
3. Chọn hành động MyPocket **Nhập thông báo ngân hàng**, truyền tên ứng dụng và
   toàn bộ nội dung thông báo. Mã tài khoản là tùy chọn; nên truyền dạng đã
   che như `03****37`.
4. Tắt hỏi trước khi chạy nếu bạn đã kiểm tra bộ lọc ứng dụng và muốn nhận tự
   động. Apple Pay không nằm trong luồng này.

## Bật nhập nền có thể thu hồi

Trong MyPocket → Mở rộng → Thông báo ngân hàng, bấm **Bật quyền nhập nền**.
MyPocket cấp một quyền `mpa_` chỉ được phép gửi thông báo vào inbox, lưu secret
trong Keychain của thiết bị và không đưa secret vào file shortcut. Quyền mặc
định hết hạn sau 30 ngày (tối đa 90 ngày); bấm **Thu hồi quyền nhập nền** để
vô hiệu hóa ngay. Chỉ phiên đăng nhập hiện tại mới được phép cấp/thu hồi quyền;
user API key và MCP không thể làm việc này. Đăng xuất cũng xóa quyền cục bộ và
best-effort thu hồi trên server. Nếu chưa bật quyền này, shortcut chỉ dùng
được phiên app đang đăng nhập (không tự mở app); hãy mở MyPocket trước khi
chạy trong trường hợp thiết bị chưa có quyền nền.

Mỗi payload chuẩn hóa tạo một `request_id` và `Idempotency-Key` ổn định. Nếu
mạng mất sau khi server đã ghi, lần retry dùng lại đúng identity; server vẫn
nhận diện replay theo owner và source hash, không tạo thêm ledger row. Nội dung không đọc được chắc chắn sẽ vào trạng thái
`pending_review`, không tự ghi.

## Duyệt trong MyPocket

Mở rộng → Giao dịch → **Thông báo ngân hàng**. Với bản ghi chờ duyệt, chọn
ví VND không phải thẻ tín dụng và danh mục đúng loại Thu/Chi, sau đó bấm Duyệt
hoặc Bỏ qua. Mọi thao tác ghi sổ đi qua transaction writer và có thể retry an
toàn.

Chế độ tự động bị khóa mặc định ở server. Chỉ bật
`BANK_NOTIFICATION_AUTOMATIC_ENABLED=true` sau khi đã hoàn tất UAT trên iPhone
thật (payload thông báo, máy khóa, mạng mất, phiên hết hạn, thu hồi và đổi tài
khoản). Khi bật, vẫn phải cấu hình mapping ứng dụng + tài khoản → ví + danh
mục ở backend; caller không thể ghi đè mapping đó.

## Giới hạn an toàn

- Payload tối đa 4096 ký tự; số tiền phải có đúng một giá trị hợp lệ và không
  vượt giới hạn tiền an toàn của MyPocket.
- Source text không xuất hiện trong API response và được worker xóa sau 30
  ngày; hash và trạng thái audit được giữ lại để phát hiện retry.
- Không coi mã tài khoản là yếu tố xác thực. Đổi tài khoản phải đăng xuất
  MyPocket và kiểm tra lại automation trước khi bật chạy nền.
