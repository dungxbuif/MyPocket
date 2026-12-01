# Rà từng màn hình: base component và hành vi tự code

Ngày: 2026-12-01. Phạm vi: working tree chưa commit, `mobile-ios/MyPocketIOS/Features` và `App`
(46 `View`). Phương pháp: tách từng `struct View`, quét mẫu mã nguồn, rồi đọc lại các điểm nghi ngờ.
Đây là rà **tĩnh**: không mở và so ảnh từng màn trên simulator; hành vi dựng gián tiếp qua hàm phụ có thể lọt.

## Lỗi chung, ảnh hưởng nhiều màn

| Mã | Vấn đề | Nơi gặp |
| --- | --- | --- |
| C1 | Hai bộ chọn khác kiểu. `MPWalletSelector` (hộp, mũi tên lên xuống) đang dùng làm bộ chọn enum chung, còn `MPOptionSelector` là hàng có icon. | 13 chỗ, 6 màn/form |
| C2 | Giá trị bật/tắt chọn bằng menu "Có/Không" thay vì `MPCheckboxRow`. | Ví: 2; Định kỳ: 2 |
| C3 | Bắt gõ tay dữ liệu có định dạng bằng `MPTextField`. | Tháng `YYYY-MM` (2 màn), ngày sao kê/đến hạn thẻ, múi giờ IANA |
| C4 | Chữ "Chưa có…" thay cho `MPEmptyView`. | Ngân sách báo cáo, Tổng quan, Tiết kiệm, Tháng, Du lịch, Sổ nợ, Tín dụng, Chi tiết ví, thẻ trợ lý, Tài khoản |
| C5 | **Đính chính 2026-12-01:** bản đầu ghi sai là chỉ 4 màn có "Thử lại". `MPErrorView` đã có sẵn nút thử lại và được dùng ở 18 chỗ. Phần còn lại cần xem: Du lịch dùng tiêu đề "Không tải được" cả cho lỗi lưu, bật/tắt và xoá. | Chưa rà lại hết các màn khác |
| C6 | Kéo để làm mới chỉ có ở 7 màn: Giao dịch, Tổng quan, Ví, Sổ nợ, Tài sản, Thông báo, Phản hồi. | Thiếu ở các màn còn lại |
| C7 | Hành động phá huỷ chạy ngay, không `mpConfirmDialog`. | Thu hồi API key, thu hồi kênh trợ lý, xoá ghi chú tháng |
| C8 | Hai kiểu khung form: `MPEditorScaffold` và `ScrollView` + `MPScreenHeader` nút X tự ráp. | Chuyển tiền, Điều chỉnh số dư dùng kiểu tự ráp |
| C9 | Guard `scripts/check-base-components.sh` không bắt `Toggle`, `Picker`, `Label`; cần `rg` (máy này chỉ có `rg` là shell function nên script bash không thấy). | Toàn app |

## Từng màn

Mức: **Sai** = dùng SwiftUI thô hoặc tự code; **Lệch** = dùng base nhưng sai thành phần/hành vi;
**Không thấy** = quét tĩnh không thấy vi phạm component (vẫn có thể dính C6).

| Màn | Mức | Chi tiết (file:dòng tính tại thời điểm rà) |
| --- | --- | --- |
| Đăng nhập (`AuthView`) | Không thấy | |
| Mở khoá Face ID | Không thấy | |
| Khung tab (`MainTabView`) | Không thấy | animation/toolbar thuộc shell |
| Tổng quan | Lệch | C4 |
| Giao dịch (sổ) | Lệch | `.contextMenu` tự gắn để xoá (`TransactionsView.swift` ~1306), màn khác không có |
| Thêm/sửa giao dịch, Vay/nợ | Đã sửa hôm nay | Tab Vay/nợ chuyển sang cùng hàng với hai tab kia; hàng form vẽ được icon trong bộ của app. Nút AI vẫn hiện ở tab Vay/nợ dù AI không nhập khoản vay |
| Trường soạn giao dịch (`TransactionEditorFields`) | Không thấy | |
| Chi tiết giao dịch | Không thấy | Xem feedback `2548ebeb` |
| Chuyển tiền | Lệch | C8; `MPDateField`/ô có khung, khác form giao dịch (`MPDateStepper` + hàng) |
| Điều chỉnh số dư | Lệch | C8, C1 |
| Ví (danh sách) | Không thấy | |
| Chi tiết ví | Lệch | C4; ô tìm kiếm là `MPTextField` |
| Thêm/sửa ví | Lệch | C1 ×3, C2 ×2, C3 (ngày sao kê, ngày đến hạn là ô chữ) |
| Ngân sách | Không thấy | thiếu C6 |
| Báo cáo ngân sách | Lệch | C4 |
| Báo cáo tháng | Không thấy | thiếu C6 |
| Phân tích báo cáo | Không thấy | |
| Báo cáo tiết kiệm | Lệch | C3 (tháng), C4 |
| Giao dịch trong báo cáo | Không thấy | |
| `ReportsView` | Sai, **không còn nơi gọi** | `Label` làm nút Quay lại, C3. Nên xoá (đang còn UI test tham chiếu `reports-month`) |
| Danh mục | Lệch | Không có trạng thái rỗng |
| Hũ chi tiêu (danh sách, form) | Lệch | C1 (cách phân bổ) |
| Chi tiết hũ | Không thấy | |
| Tháng | Lệch | C4, C7 (xoá ghi chú) |
| Giao dịch định kỳ | Lệch | C1 ×4, C2 ×2; không có `MPLoadingView` |
| Chế độ du lịch | Lệch | Đã mở trên simulator (trạng thái rỗng). Không có `MPLoadingView`, kéo làm mới. Theo code, mỗi dòng có nút Sửa, Xóa **và** menu lặp lại Sửa, Xóa; không bấm vào chuyến để xem giao dịch hay tổng chi được; tiêu đề lỗi sai ngữ cảnh |
| Sổ nợ | Lệch | C4; `MPTextField` cho đối tác trong form sửa, khác form tạo mới |
| Tài sản tích lũy | Sai | `Toggle` thô ×3 (`SecondaryFeatureViews.swift` ~2609–2619), C1 ×2 (mua/bán) |
| Sổ tín dụng | Lệch | C1, C4; không có `MPLoadingView` |
| Thông báo | Không thấy | |
| Mở rộng (Tài khoản tab) | Đã sửa hôm nay | 3 icon: Tháng, Thông báo ngân hàng, Sổ nợ |
| Thông báo ngân hàng | **Sai nặng nhất** | (2 `Picker` thô đã thay ngày 01/12) `Text` thô ×4 của chúng cũng đã bỏ; còn `ProgressView` thô, nút tải lại riêng thay vì kéo làm mới, số tiền ghép chuỗi thay `MPFormat.money` (`MoreView.swift` ~315–384) |
| Tài khoản (hồ sơ, API key) | Lệch | C3 (múi giờ), C4, C7 (thu hồi key) |
| Kênh trợ lý (adapters) | Lệch | C7 |
| Chat trợ lý | Sai | Tự code vuốt cạnh để quay lại (`AssistantViews.swift` ~844) và cử chỉ dừng cuộn theo (~748), `withAnimation` ×2 |
| Thẻ có cấu trúc trong chat | Lệch | C4 |
| Thẻ hành động / gán hũ | Không thấy | |
| Lô giao dịch AI (`AssistantEntryBatchView`) | Sai | `.onTapGesture` trên thẻ (~118): không có phản hồi nhấn, không phải nút với VoiceOver |
| Nhập giao dịch bằng AI | Sai | `Label` thô (~2101), màu đặt trực tiếp ×2 |
| Sửa đề xuất AI | Không thấy | |
| Phản hồi (lớp nổi, danh sách, dòng) | Lệch | C1 (loại phản hồi) |

## Thứ tự sửa đề xuất

1. Thông báo ngân hàng (đưa về base toàn bộ).
2. C7: thêm xác nhận cho ba hành động phá huỷ.
3. C1 + C2: gộp về một bộ chọn hàng và `MPCheckboxRow` (thêm base công tắc nếu cần cho Tài sản).
4. C3: thêm base chọn tháng và dùng ô số cho ngày thẻ.
5. C4 + C6: một khung trạng thái màn hình chung (tải, rỗng, lỗi, kéo làm mới).
6. C8, cử chỉ tự code ở trợ lý, xoá `ReportsView`.
7. C9: mở rộng guard để không tái phạm.

## Cập nhật 2026-12-01: chọn ví

Cả app còn hai thành phần: `MPWalletScopeSelector` (lọc dữ liệu: Giao dịch, Báo cáo, ví mục tiêu,
Báo cáo tiết kiệm, Danh mục, Sổ tín dụng) và `MPWalletField` (chọn ví trong form). Đã xem trên simulator:
Giao dịch, Báo cáo, thêm giao dịch, Chuyển tiền. Các chỗ còn lại mới qua build, chưa xem.
Ô chọn nhiều ví (`MPMultiOptionSelector`) và danh sách ví không đổi. Mục "Báo cáo" trùng trong Tài khoản đã bỏ.

## Cập nhật 2026-12-01: vì sao rà rồi vẫn sót

- Lần rà này chủ yếu bắt **thành phần SwiftUI thô**. Màn chỉ dùng base nhưng tự ráp bố cục vẫn qua phép quét.
  Chuyển tiền được ghi "Lệch (C8)" nhưng không được xếp là lỗi nặng và không được sửa ngay.
- `.gitlab-ci.yml` không có job iOS. `check-base-components.sh` và `verify-project.sh` cần `rg` và không có CI nào gọi.
- Base cho phép nhiều cách làm một việc. Trong Features còn 30 `ScrollView` và 24 `MPScreenHeader` tự ráp,
  so với 17 chỗ dùng `MPEditorScaffold` (không phải mọi chỗ đều là form).
- Đã sửa: Chuyển tiền và Điều chỉnh số dư (C8).

