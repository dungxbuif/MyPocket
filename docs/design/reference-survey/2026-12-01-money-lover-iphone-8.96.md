---
artifact_type: visual_reference_survey
id: MONEY-LOVER-PHYSICAL-20261201
status: partial
owner: shared
artifact_source: physical_device_reference
reference_app: Money Lover
reference_version: 8.96.0
reference_bundle_id: me.moneylover.ios.Money-Lover
updated: 2026-12-01
---

# Money Lover trên iPhone — khảo sát bổ sung 2026-12-01

Tiếp nối [khảo sát 2026-10-16](2026-10-16-money-lover-iphone.md) (bản 8.89.0). Chủ tài khoản tự đăng nhập
và yêu cầu REA trên dữ liệu thật. Chỉ xem và điều hướng: không bấm Lưu, Trả, Đã trả lại, Xóa, không bật
chế độ du lịch. Tài liệu không ghi số tiền, tên người, tên ví; không đưa ảnh chụp vào repo.

Đợt một (ML-D01–D11) dừng vì điện thoại chuyển sang ứng dụng khác trong lúc đang bấm quay lại. Đợt hai
(ML-D12–D17) làm tiếp cùng ngày theo yêu cầu của chủ tài khoản.

## Đã quan sát

| ID | Đường đi | Quan sát |
| --- | --- | --- |
| ML-D01 | Tài khoản → Chế độ du lịch | Sheet có nút đóng và nút xác nhận, một công tắc bật chế độ. Chú thích: trong chế độ du lịch có thể chọn một sự kiện đang chạy làm sự kiện mặc định cho giao dịch mới. Chưa bật nên chưa thấy trạng thái sau khi bật. |
| ML-D02 | Tài khoản → Sổ nợ | Hai khối: chưa tất toán và đã tất toán. Mỗi khối có hai tổng (phía được trả, phía được nhận). Thẻ theo đối tượng: tên, số giao dịch, trạng thái, số tiền. |
| ML-D03 | Sổ nợ → đối tượng chưa trả | Dòng theo loại khoản (đi vay) kèm số còn lại và nút Trả (không bấm). |
| ML-D04 | → dòng loại khoản | Sổ giao dịch đã lọc: tổng còn lại, giao dịch nhóm theo ngày, ghi chú dưới tên loại. |
| ML-D05 | → một khoản | Chi tiết: loại, ghi chú, số tiền, ngày, ví; thanh đã trả / còn lại và nút Đã trả lại (không bấm); nhắc nhở; ghi chú "ẩn khỏi báo cáo"; Sao chép, Xóa; nút Sửa ở góc trên. |
| ML-D06 | → Sửa khoản nợ | Dùng đúng form sửa giao dịch thường (ví, số tiền, nhóm, ghi chú, ngày trước/sau; Với; vị trí, sự kiện, nhắc nhở; ảnh; không tính vào báo cáo). Không thấy trường "ngày đến hạn" riêng; khoản được xem có đặt ngày giờ nhắc nhở. Lưu bị khoá khi chưa đổi. |
| ML-D07 | Sổ giao dịch → bấm một giao dịch chuyển tiền | Mở **chi tiết**, không mở thẳng form. Có mục "Các giao dịch liên quan" trỏ tới vế còn lại; Sao chép, Xóa; nút sửa ở góc trên. |
| ML-D08 | → nút sửa | Sheet "Sửa giao dịch", cùng form như ML-D06; Lưu bị khoá khi chưa đổi. |
| ML-D09 | Sổ giao dịch → menu ba chấm | Khoảng thời gian, Xem theo giao dịch, Xoá nhiều giao dịch, Chuyển tiền đến ví khác, Điều chỉnh số dư, Đồng bộ ví. |
| ML-D10 | → Điều chỉnh số dư | Chọn ví trước. Sau đó có một ô "Nhập số dư hiện tại của ví" điền sẵn số dư đang ghi; công tắc không tính vào báo cáo, mặc định bật; không thấy ô lý do. Lưu bị khoá khi chưa đổi. Chưa mở bàn phím số. |
| ML-D11 | → Chọn ví | Mỗi dòng: icon, tên ví, số dư bên dưới; hiển thị được số dư âm. |
| ML-D12 | Tài khoản → Sự kiện | Chọn phạm vi ví và nút thêm ở header, dòng giải thích (theo dõi chi tiêu cho một sự kiện thật như chuyến đi). Hai nhóm: đang áp dụng, đã kết thúc. Mỗi dòng: icon kèm huy hiệu ví, tên, "đã chi". Một mục trong nhóm đang áp dụng vẫn ghi nhãn đã kết thúc; chưa rõ quy tắc. |
| ML-D13 | → một sự kiện | Chi tiết: icon, tên, phạm vi ví; Đánh dấu hoàn tất (không bấm), Sổ giao dịch, Xóa (không bấm); nút Sửa. Màn chi tiết được xem không hiện tổng chi; tổng nằm ở dòng danh sách. |
| ML-D14 | → Sổ giao dịch của sự kiện | Sự kiện được xem chưa có giao dịch: trạng thái rỗng có hình. Chưa thấy sổ có dữ liệu. |
| ML-D15 | Sự kiện → thêm | Sheet: icon, tên, ngày kết thúc, tiền tệ, phạm vi ví; Lưu bị khoá khi trống. Đã huỷ. |
| ML-D16 | Tài khoản → Ghi giao dịch thông minh | Sheet các lối vào, thấy được: thêm giao dịch bằng AI (gõ hoặc nói), quét hóa đơn, tự thêm từ thông báo biến động số dư, tự nhập từ Apple Pay. Không mở mục con; chưa cuộn để biết còn mục khác không. |
| ML-D17 | Điều chỉnh số dư → ô số dư | Màn "Nhập số tiền" riêng, bàn phím máy tính (C, bốn phép tính, xoá, 000, dấu phẩy). Khi đang có phép tính, nút xác nhận là "=", sau khi tính là "Xong". Nhập thử phép trừ ra **số âm**; form nhận số âm và bật Lưu. Đã bấm Huỷ, không lưu. |
| ML-D18 | Tổng quan | Số dư với mắt, tìm kiếm, chuông; Ví của tôi (Xem tất cả); Money Insider; Báo cáo tháng này (hai trang, Tuần/Tháng); Chi tiêu nhiều nhất; Giao dịch gần đây (Xem tất cả). |
| ML-D19 | → trang xu hướng chi tiêu | Chọn ví, chọn tháng, biểu đồ bị làm mờ kèm mời dùng thử; không bấm đăng ký. |
| ML-D20 | Tab Ngân sách | Tiêu đề "đang áp dụng", chọn ví, trợ giúp, menu; trạng thái rỗng, Tạo ngân sách, Xem dữ liệu mẫu (không bấm). |
| ML-D21 | Nút + | Chi/Thu; ví, số tiền, nhóm, ghi chú, ngày trước/sau, Thêm chi tiết; Lưu và hai nút AI; hàng gợi ý số tiền; bàn phím máy tính nằm sẵn. |
| ML-D22 | → chọn nhóm | Ví tiết kiệm: chỉ Chi/Thu và nhóm chuyển tiền. Ví thanh toán: Chi, Thu, Vay/Nợ; nhóm mới, cây nhóm cha/con, tìm kiếm ở đáy. Vay/Nợ gồm Cho vay, Trả nợ, Đi vay, Thu nợ. |
| ML-D23 | → Đi vay | Form chuyển sang Vay/Nợ; hiện Với, vị trí, sự kiện, nhắc nhở (điền sẵn sau 7 ngày, 08:00), ảnh, không tính vào báo cáo (bật). Đã đóng, không lưu. |
| ML-D24 | Tài khoản → Ví của tôi | Sắp xếp, thêm; khối "Tính vào tổng"; icon, tên, số dư. |
| ML-D25 | → một ví | Sửa; tiền tệ; nhóm áp dụng; người dùng và thêm thành viên; thông báo; không tính vào tổng; lưu trữ; chuyển tiền; điều chỉnh số dư; xoá. Không đổi công tắc nào. |
| ML-D26 | Tài khoản → Cài đặt | Hiển thị: kiểu số tiền, định dạng ngày, ngôn ngữ, tiền tệ ví tổng, ngày đầu tuần, ngày đầu tháng, tháng đầu năm, khoảng thời gian tương lai, chế độ Tổng quan, số dư theo ngày, không tính vào báo cáo. Hệ thống: nhắc hằng ngày, bảo mật. Dữ liệu: xuất CSV, cập nhật tỷ giá. Không đổi mục nào. |
| ML-D27 | Cài đặt → Bảo mật; Xuất file CSV | Bảo mật chỉ thấy "Chọn mã PIN" và chú thích khôi phục. CSV: trang trống với nút Xuất (không bấm). |
| ML-D28 | Công cụ | Tìm ATM, Tìm ngân hàng (không mở), tiền típ, lãi suất (số tiền, %, thời gian, loại lãi, loại thời gian; Tính bị khoá khi trống), thuế TNCN (lương, lương đóng bảo hiểm, người phụ thuộc, Tính). |
| ML-D29 | Ghi giao dịch thông minh | Sheet nửa màn hình có đúng bốn mục như ML-D16. |
| ML-D30 | → Tự thêm từ thông báo | Hướng dẫn nhiều trang dùng phím tắt Apple, ghi "yêu cầu iOS 27 trở lên"; một phím tắt cho mọi app hoặc mỗi app một phím tắt, chọn ví. Không tải phím tắt. |
| ML-D31 | Ví của tôi → ví tín dụng | Thêm hạn mức, ngày sao kê, ngày thanh toán (biểu tượng lịch, nút giải thích); thành viên và ba công tắc như ví thường. |

## Đối chiếu với MyPocket

Bảng đầy đủ: [đối chiếu 1-1](2026-12-01-money-lover-parity-matrix.md).

Đối chiếu dựa trên code và các lần xem MyPocket trước đó, chưa so ảnh cạnh nhau trong lần này.

- **Điều chỉnh số dư:** cả hai nhập số dư thực tế. MyPocket (chưa phát hành) thêm phần xem trước tăng/giảm và
  lý do. Money Lover nhập được số âm (ML-D17). MyPocket đã bổ sung cùng ngày
  (chưa phát hành) bằng nút "±" trên bàn phím số, dấu trừ hiện trên chính số tiền. Money Lover không có ô đánh dấu hay nút này;
  app đó nhập qua bàn phím máy tính.
- **Sổ nợ** (góp ý `c66c51f2`): Money Lover có tách đã tất toán, nhóm theo đối tượng, tiến độ đã trả / còn lại
  và nút trả ngay tại khoản. Đây là gợi ý đầu vào, chưa phải quyết định thiết kế.
- **Bấm vào giao dịch** (góp ý `2548ebeb`): Money Lover mở chi tiết rồi mới sửa. Góp ý của chủ tài khoản muốn
  mở trình sửa; đây là lựa chọn sản phẩm, không lấy app tham chiếu để bác góp ý.
- **Chế độ du lịch:** màn của Money Lover chỉ gán sự kiện mặc định. Theo dõi theo chuyến nằm ở Sự kiện: tổng
  đã chi trên danh sách và sổ giao dịch riêng từng sự kiện. MyPocket gộp trong màn chế độ du lịch và chưa có
  trang xem giao dịch, tổng chi của một chuyến.
- **Cặp chuyển tiền:** liên kết hai vế ngay trong chi tiết là điểm nên đối chiếu với màn chi tiết của MyPocket.

## Phần khảo sát có thao tác — 2026-12-02 (Money Lover 8.96.0, iPhone thật)

Chủ tài khoản cho phép thao tác. Đã tạo một sự kiện thử và một khoản chi 1.000 ₫ gắn vào đó, xem sổ, bật rồi
tắt chế độ du lịch, **rồi xoá hết** (sự kiện, giao dịch; chế độ du lịch về tắt; danh sách sự kiện như cũ). Chỉ mở
form "Đã trả lại" của một khoản nợ để xem rồi đóng, không lưu. Hai lần mở nhầm (Sổ nợ, Giao dịch định kì) chỉ để
xem. Hộp hỏi mức hài lòng đã đóng bằng "Để sau". Không ghi số liệu thật hay ảnh chụp vào tài liệu.

| # | Màn | Quan sát |
| --- | --- | --- |
| ML-D32 | Tài khoản → Sự kiện | Hai nhóm "Đang áp dụng" và "Đã kết thúc". Header: nút lọc ví (hiện "Tổng cộng") và nút thêm. Mỗi dòng: icon có huy hiệu ví, tên, nhãn "Đã kết thúc" (nếu có), "Đã chi" và tổng chi. Một sự kiện nằm ở nhóm đang áp dụng vẫn mang nhãn "Đã kết thúc": nhóm theo cờ hoàn tất, nhãn có lẽ theo ngày kết thúc (chưa kiểm). Tổng "Đã chi" quay về 0 sau khi xoá giao dịch |
| ML-D33 | Sự kiện → thêm | Sheet "Thêm Sự Kiện": chọn icon (lưới biểu tượng, hai tab "Cơ bản" và "Đã tải xuống"), tên, ngày kết thúc (**không bắt buộc**), tiền tệ (mặc định VND), phạm vi ví (mặc định tất cả). **Lưu chỉ bật khi có icon và tên** |
| ML-D34 | Sự kiện → một sự kiện | Icon, tên, phạm vi ví; "Đánh dấu hoàn tất"; "Sổ giao dịch"; "Xóa"; nút sửa ở góc. **"Đánh dấu hoàn tất" chạy ngay, không hỏi**, trở về danh sách, sự kiện sang nhóm đã kết thúc (cuối danh sách, icon xám); nhãn đổi thành "Đánh dấu chưa hoàn tất". "Xóa" hỏi "Bạn có muốn xóa sự kiện này?" |
| ML-D35 | Sự kiện → Sổ giao dịch | Tiêu đề là tên sự kiện (tự viết hoa từng chữ). Dòng tóm tắt "N kết quả" kèm "Khoản chi" và tổng. Nhóm theo ngày: số ngày lớn, "Hôm nay" hoặc thứ, tháng, tổng ngày. Mỗi dòng: icon nhóm có huy hiệu ví, tên nhóm, số tiền đỏ. Rỗng: hình hộp và "Không có giao dịch". Bấm dòng mở chi tiết giao dịch |
| ML-D36 | Form thêm giao dịch | Hàng gợi ý số tiền; **bấm một gợi ý điền thẳng vào ô số tiền**. Ví mặc định là ví dùng lần trước. Đóng form có dữ liệu chưa lưu **không hỏi**. "Thêm chi tiết" hiện: Với, Đặt vị trí, Chọn sự kiện, Đặt nhắc nhở, Thêm Hình Ảnh, và "Không tính vào báo cáo" là **công tắc**, không phải ô tick |
| ML-D37 | Chọn sự kiện / Chọn nhóm | Chọn sự kiện: hai nhóm đang áp dụng và đã kết thúc (cả sự kiện đã kết thúc vẫn chọn được), dòng "Thêm sự kiện" cuối. Chọn nhóm: ba tab Khoản chi, Khoản thu, Vay/Nợ; dòng "Nhóm mới"; nhóm cha kèm nhóm con thụt vào; ô tìm kiếm cố định ở đáy; nút lọc ở góc |
| ML-D38 | Chi tiết giao dịch | Thẻ trên: icon nhóm, số tiền lớn, ngày, ví. Thẻ riêng "Sự kiện" kèm tên. "Sao chép" và "Xóa giao dịch" (hỏi xác nhận kiểu bong bóng). Nút sửa ở góc |
| ML-D39 | Chế độ du lịch | Sheet có nút đóng và dấu tick xác nhận. Công tắc "Bật Chế Độ Du Lịch"; khi bật mới hiện mục "Sự kiện" để chọn. Khi bật: dòng menu hiện icon sự kiện, nút "+" ở thanh tab có thêm hình máy bay, và **giao dịch mới có sẵn sự kiện mặc định** trong "Thêm chi tiết". Tắt thì mất hết các dấu hiệu đó |
| ML-D40 | Sổ nợ | Hai khối: "Chưa được trả / Chưa được nhận" và "Đã trả / Đã nhận", mỗi khối có tổng; nhóm theo người, mỗi dòng ghi số giao dịch và tiền. Bấm người: từng khoản (Đi vay…) với nút "Trả". Form "Đã Trả Lại": người và "Cần thêm", số tiền **điền sẵn đủ số còn nợ**, ghi chú mặc định "Trả cho …", ngày; chỉ ghi khi bấm Lưu |
| ML-D41 | Giao dịch định kì | Rỗng: câu giải thích (giao dịch sẽ tự thêm trong tương lai) và hình hộp |
| ML-D42 | Chọn ví | Danh sách đơn giản có dấu tick ở ví đang chọn, không có "Chi tiết" hay "Sửa" như MyPocket |

## Chưa xem

Xem mục 4 của [đối chiếu 1-1](2026-12-01-money-lover-parity-matrix.md), cùng các mục còn mở trong bảng "Remaining" của tài liệu 2026-10-16.

## Công cụ điều khiển

Device Kit hết hạn profile nên không đọc/bấm được. Đã tạo profile Personal Team mới (hết hạn 2026-12-08),
tải `devicekit-ios-runner.ipa` 0.0.34 từ bản phát hành chính thức, kiểm SHA-256
`a39446db09d998289bd2f0821870bb5d9a73330a9f2a3f1f67546b2dd69370bf`, đổi bundle id, ký lại và cài đè. Sau đó
đọc màn hình và bấm được. Cách làm như [ghi chú cài đặt](../../operations/IOS-AUTOMATION-INSTALL-20261016.md).
Không cài lại MyPocket (chỉ mở một lần khi kiểm tra tin cậy).
