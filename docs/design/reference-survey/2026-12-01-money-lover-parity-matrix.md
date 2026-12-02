---
artifact_type: parity_matrix
id: MONEY-LOVER-PARITY-20261201
status: draft
owner: shared
reference_app: Money Lover
reference_version: 8.96.0
updated: 2026-12-01
---

# Đối chiếu 1-1 MyPocket ↔ Money Lover

**Quy tắc của chủ sản phẩm (2026-12-01):** Money Lover là chuẩn cho cả chức năng và UI. Chỉ chức năng
MyPocket có riêng mới được khác. Không sao chép hình ảnh, icon hay thương hiệu của Money Lover.

Nguồn: [khảo sát 10-16](2026-10-16-money-lover-iphone.md) (ML-01…77, bản 8.89.0),
[khảo sát 12-01](2026-12-01-money-lover-iphone-8.96.md) (ML-D01…D31).

Cột **Cơ sở** cho phía MyPocket: `sim` = đã thấy trên simulator trong ngày; `code` = đọc/tìm trong code;
`chưa so` = chưa kiểm tra phía MyPocket. Chưa có dòng nào được so ảnh cạnh nhau.

Thiết kế cho phần cần server (bản nháp, chờ duyệt):
[server](../../work/tickets/PARITY-SERVER-20261202-DETAIL_DESIGN.md) ·
[MCP](../../work/tickets/PARITY-MCP-20261202-DETAIL_DESIGN.md) ·
[ADR-031](../../decisions/ADR-031-debt-as-ledger-transaction.md).

## 1. Lệch chắc chắn

| # | Khu vực | Money Lover | MyPocket | Cơ sở | Việc cần làm |
| --- | --- | --- | --- | --- | --- |
| P01 | Thanh tab | Tổng quan, Sổ giao dịch, +, Ngân sách, Tài khoản | **Đã làm 12-01 (chưa phát hành)**; Báo cáo mở từ Tổng quan và Sổ. Màn Ngân sách chưa làm giống ML | sim | So màn Ngân sách |
| P02 | Nhập tiền | Bàn phím máy tính nằm sẵn trong form, hàng gợi ý số tiền, nút Xong | **Đã làm 12-01 (chưa phát hành).** Còn thiếu hàng gợi ý (chưa rõ quy tắc của ML) | sim, unit, UI test | Gợi ý số tiền |
| P03 | Số dư âm | Bấm phép trừ trên máy tính | **Đã làm 12-01:** gõ dấu trừ trên bàn phím chung; bỏ nút `±` | unit | — |
| P04 | Loại giao dịch | Khoản chi / Khoản thu; chọn nhóm có thêm tab Vay/Nợ (Cho vay, Trả nợ, Đi vay, Thu nợ). Chọn nhóm vay/nợ thì form chuyển sang Vay/Nợ. Ví tiết kiệm chỉ có Chi/Thu và nhóm chuyển tiền | Vay/Nợ là tab form riêng, chọn hướng bằng bộ chọn | sim (trước đó), code | Đưa vay/nợ về chọn nhóm |
| P05 | Form vay/nợ | Dùng form giao dịch thường; người liên quan là "Với"; hạn là **nhắc nhở** (mặc định sau 7 ngày, 08:00); mặc định không tính vào báo cáo | Trường đối tác riêng và "Ngày đến hạn" | sim (trước đó), code | Gộp về form chung; đổi hạn thành nhắc nhở. Cần xem API nợ |
| P06 | Chi tiết thêm | Với, vị trí, sự kiện, nhắc nhở, hình ảnh, không tính vào báo cáo | Có Với, địa điểm (chữ), nhắc nhở, không tính vào báo cáo (2026-12-02, chưa phát hành) | code, simulator | Còn thiếu sự kiện (S2) và hình ảnh (S5) |
| P07 | Cờ báo cáo | "Không tính vào báo cáo" (mặc định tắt) | **Đã đổi nhãn và chiều 12-01** | unit | Thử trên máy; ML để thành công tắc trong form |
| P08 | Điều chỉnh số dư | Chọn ví → một ô điền sẵn; công tắc không tính vào báo cáo; Lưu ở góc trên | **12-01:** đã điền sẵn, bỏ xem trước và lý do. Còn thiếu công tắc (server luôn loại khỏi báo cáo); Lưu vẫn ở đáy | sim (không lưu) | Server nhận cờ báo cáo |
| P09 | Sổ nợ | Hai khối chưa/đã tất toán; nhóm theo người; mỗi khoản có đã trả/còn lại và nút trả | Thiếu lịch sử, nhóm, trạng thái đã tất toán, gỡ liên kết | code (rà góp ý) | Làm lại theo ML; góp ý `c66c51f2` |
| P10 | Sự kiện | Danh sách đang áp dụng/đã kết thúc, đã chi, chi tiết, sổ riêng có tóm tắt và nhóm theo ngày, thêm (icon+tên bắt buộc), sửa, hoàn tất một chạm, xoá có hỏi (ML-D32…D35, 2026-12-02) | Không có khái niệm Sự kiện; có "chuyến" trong chế độ du lịch, bấm vào không mở gì, không có sổ và tổng | sim, iPhone thật | Thêm Sự kiện theo S2; chuyến trở thành sự kiện |
| P11 | Chế độ du lịch | Một công tắc; bật mới hiện mục chọn sự kiện mặc định; dấu hiệu ở menu và nút "+"; giao dịch mới có sẵn sự kiện (ML-D39) | Danh sách chuyến có Sửa/Xóa lặp hai chỗ, nút Tắt màu đỏ | sim, iPhone thật | Làm theo ML sau P10 |
| P12 | Tổng quan | Số dư + mắt, tìm kiếm, chuông; Ví; Insider; Báo cáo tháng (2 trang); Chi tiêu nhiều nhất; Giao dịch gần đây | **12-01:** thêm tìm kiếm, Chi tiêu nhiều nhất, sắp lại thứ tự; "Tổng kết tháng" ở cuối. Thẻ báo cáo chưa có hai trang; khối chi nhiều nhất là danh sách đơn giản | sim | So hình thức hai thẻ |
| P13 | Kỳ trong sổ | Dải kỳ cuộn ngang, mặc định theo tháng, theo ngày bắt đầu tháng | **12-01:** đã có dải kỳ và bảng chọn. Chưa có ngày bắt đầu tháng (cần Cài đặt, P18) | sim, unit | Theo P18 |
| P14 | Menu sổ | Khoảng thời gian, Xem theo giao dịch/nhóm, Xoá nhiều, Chuyển tiền, Điều chỉnh, Đồng bộ ví | **12-01:** đổi nhãn "Đồng bộ ví"; thứ tự còn khác nhẹ | sim | — |
| P15 | Chi tiết chuyển tiền | Mục "Giao dịch liên quan" trỏ tới vế kia | **12-01:** có mục hiện vế kia khi sổ đã tải; chưa bấm được để mở; không hiện trong chi tiết ví | build | Thử với hai ví; cho bấm mở |
| P16 | Chi tiết ví | Tiền tệ, nhóm áp dụng, thành viên, thông báo, không tính vào tổng, lưu trữ, chuyển tiền, điều chỉnh, xoá; ví tín dụng chọn ngày bằng lịch | **12-01:** chọn ngày 1–31, ô "Không tính vào tổng". Còn thiếu thành viên, lưu trữ, bố cục màn chi tiết | sim (ô tổng), build | Cần server |
| P17 | Danh sách ví | Sắp xếp, thêm; nhóm "Tính vào tổng"; icon, tên, số dư | Chưa so | chưa so | Kiểm tra |
| P18 | Cài đặt | Kiểu số, định dạng ngày, ngôn ngữ, tiền tệ tổng, ngày đầu tuần/tháng, tháng đầu năm, khoảng tương lai, chế độ Tổng quan, số dư theo ngày, mặc định báo cáo, nhắc hằng ngày, bảo mật (mã PIN), xuất CSV, tỷ giá | Không tìm thấy màn Cài đặt hay các mục tuỳ chọn này; có khoá Face ID | code | Lập màn Cài đặt theo ML |
| P19 | Menu Tài khoản | Quản lý tài khoản; Ví, Nhóm; Liên kết NH; Ghi thông minh; Sự kiện, Định kì, Hoá đơn; Sổ nợ, Công cụ, Du lịch, Xuất; Cửa hàng, Hỗ trợ, Cài đặt | **12-01:** đã theo thứ tự, mục riêng xuống sau. Thiếu mục chưa có chức năng; nhãn "Danh mục" chưa đổi thành "Nhóm"; icon nhập AI chưa giống | sim | Theo P10, P18, P20 |
| P21 | Công cụ | Tìm ATM, tìm ngân hàng, tiền típ, lãi suất, thuế TNCN. Ô số tiền trong công cụ dùng cùng bàn phím máy tính | Không có | code (menu) | Quyết định phạm vi |
| P22 | Tự thêm từ thông báo | Hướng dẫn cài phím tắt Apple (yêu cầu iOS 27+), một phím tắt chung hoặc mỗi app một phím tắt, chọn ví | "Thông báo ngân hàng" cũng dựa trên phím tắt Apple, là hộp chờ duyệt | sim (ML), code | Chức năng cả hai cùng có: nên theo luồng ML |
| P20 | Hoá đơn, Công cụ, Xuất Trang tính | Có | Không thấy trong menu | code | Quyết định có làm không (có cái là dịch vụ ngoài) |

## 2. Giống nhau ở mức đã kiểm tra

- Bấm một giao dịch trong sổ mở **chi tiết**, sửa từ đó. MyPocket cũng mở `TransactionDetailView`. Góp ý
  `2548ebeb` muốn mở thẳng trình sửa, **mâu thuẫn với quy tắc theo ML**; cần chủ sản phẩm chọn.
- Menu sổ giao dịch gần như trùng (xem P14).
- Điều chỉnh số dư đều nhập số dư thực tế (khác chi tiết ở P08).

## 3. Phần riêng của MyPocket (được phép khác, giữ lại)

Hũ chi tiêu, ghi chú tháng, tài sản tích lũy (vàng và giá thị trường), trợ lý tài chính (chat), API key và MCP,
phản hồi trong app, khoá Face ID, hàng chờ ngoại tuyến. Giao diện các phần này vẫn nên dùng cùng base theo ML.

**Cần chủ sản phẩm xếp loại** vì ML có chức năng gần giống: thông báo ngân hàng (ML: tự thêm từ thông báo),
nhập bằng AI (ML: AI và quét hoá đơn), sổ tín dụng (ML: ví tín dụng).

## 4. Chưa xem hoặc chưa so

- **Money Lover, cần chủ tài khoản cho phép vì có thể đổi dữ liệu hoặc quyền:** form Trả nợ (nút có thể ghi
  ngay); bật thử chế độ du lịch rồi huỷ; Tìm ATM/ngân hàng (quyền vị trí); quét hoá đơn (camera, ảnh); tải phím
  tắt thông báo; Liên kết ngân hàng và Xuất Google Trang tính (tài khoản ngoài).
- **Money Lover, chưa mở:** AI và Apple Pay trong Ghi giao dịch thông minh; Cửa hàng, Khám phá, Giới thiệu, Hỗ
  trợ; sổ sự kiện có dữ liệu (sự kiện đã xem trống); ngân sách có dữ liệu thật (tài khoản chưa có). Nội dung sau
  paywall không tính là đã xem.
- **MyPocket:** dòng P17 chưa so; ngân sách, nhóm, định kỳ, báo cáo chưa đối chiếu trong tài liệu này.

## 5. Thứ tự đề xuất

1. **P02 + P03** bàn phím máy tính chung (chỉ app, ảnh hưởng mọi ô tiền).
2. ~~P01, P13, P12, P19~~ đã làm phần chính 12-01.
3. **P07, P08** nhãn và form điều chỉnh (P08 cần server nhận cờ báo cáo).
4. **P04, P05, P09** vay/nợ (app và server).
5. **P10, P11, P06** sự kiện và trường chi tiết (cần thiết kế dữ liệu và server).
6. **P15–P18, P20–P22** sau khi so nốt.
