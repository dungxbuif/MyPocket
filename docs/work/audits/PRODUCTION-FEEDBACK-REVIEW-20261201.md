# Feedback production chưa giải quyết — 2026-12-01

Đọc production trong transaction `READ ONLY` (schema 58, sạch). Không sửa feedback hay dữ liệu.
Không tải ảnh chụp màn hình đính kèm. Đối chiếu với working tree; chưa kiểm tra mã nguồn của đúng image đang chạy.

Tổng: 59 bản ghi. 55 `resolved` (05/10–31/10), 4 chưa giải quyết. Cả 59 còn `status=open`.
Lưu ý: theo BACKLOG (2026-11-01), 55 bản ghi được đánh `resolved` hàng loạt theo yêu cầu test của chủ tài khoản,
nên cờ này không chứng minh từng lỗi đã sửa. Đợt này không rà lại 55 bản ghi đó.

| ID | Ngày | Nội dung | Kết luận |
| --- | --- | --- | --- |
| `2548ebeb` | 30/11 | Bấm giao dịch nên vào thẳng màn sửa | **Chưa làm** |
| `dbe97abb` | 07/11 | Sai giá vốn vàng (đơn giá bị lưu thành phí) | **Sửa một phần dữ liệu, lỗi gốc còn** |
| `c66c51f2` | 07/11 | Rà vay/nợ end-to-end | **Có phần lõi, chưa đủ** |
| `f6950738` | 01/11 | Trợ lý AI tạo hũ thất bại | **Chưa chứng minh đã sửa** |

## 2548ebeb — vào thẳng màn sửa

Hàng giao dịch vẫn gán `selectedTransaction` và mở `TransactionDetailView`; phải bấm "Sửa" thêm một lần.
Chi tiết ví cũng vậy. Khi làm cần giữ đường xem cho chuyển ví, thẻ tín dụng và gắn chuyến đi
(các thao tác hiện nằm ở màn chi tiết).

## dbe97abb — giá vốn vàng

Dữ liệu hiện tại:

- Nhẫn BTMC: đã có bản sửa ngày 26/11 (đơn giá nhân số lượng 5, phí 0). Tài sản vẫn chưa có đơn vị
  (`unit_confirmed=false`), giá định giá nhập tay ngày 14/10.
- Nhẫn BTMH: giao dịch cũ ngày 14/10 **vẫn** đơn giá 0 và phí bằng cả khoản tiền. Feedback yêu cầu chủ tài khoản
  xác nhận trước khi sửa, nên không tự sửa.

Code:

- App và server vẫn nhận đơn giá = 0 kèm phí lớn (`PortfolioTradeDraftValidator.isValid`,
  `portfolio_handler.go` chỉ chặn số âm). Form đã tách "Đơn giá", "Phí" và có "Tổng dự kiến" nhưng không cảnh báo.
- Giá nhập tay luôn được coi là `fresh` (`portfolio_postgres.go`, chỉ chế độ `auto` mới xét tuổi giá),
  đúng như feedback nêu.

## c66c51f2 — vay/nợ

Đã có: tạo (chống tạo trùng), danh sách, sửa theo phiên bản, lưu trữ, gắn giao dịch trả gốc,
server tính đã trả và còn lại (trả một phần được).

Chưa thấy: bỏ gắn lần trả đã gắn nhầm (không có route), khôi phục khoản đã lưu trữ (không có route),
lịch sử các lần trả, gom theo người, trạng thái tất toán/quá hạn, ghi một lần thu/trả trực tiếp từ sổ nợ.
Form tạo khoản vay không đụng số dư ví nên tiền giải ngân phải ghi riêng.
Chưa rà phần báo cáo/tính trùng chi tiêu và chưa gọi MCP trên production.

Hôm nay mới sửa **giao diện** tab tạo vay/nợ; không đổi nghiệp vụ.

## f6950738 — trợ lý tạo hũ

- Code có `propose_create_jar`, thẻ xác nhận và test; ghi chú `FEEDBACK-824dea29` vẫn mở vì thiếu UAT với provider thật.
- Production: không có biên nhận `jar.create` nào. Bảy lượt chat ngày 01/11 đã ở trạng thái `purged`,
  không còn nội dung để biết thẻ có hiện hay không. Từ sau ngày đó không có lượt chat nào khác.
- `mypocket-assistant_finance-assistant-worker` đang `0/1` bản chạy. Chưa kiểm tra nguyên nhân hay việc
  service này có tham gia luồng tạo hũ hiện tại; không được coi là nguyên nhân.

Cần: tái hiện trên bản đang chạy bằng một yêu cầu chỉ tới bước thẻ xác nhận, rồi đọc log.

Cập nhật 2026-12-02: đánh giá với model thật cho thấy mọi model đều hỏi lại tháng thay vì ra thẻ khi yêu cầu không nêu tháng, do luật trong công cụ. Đã đổi sang mặc định tháng hiện tại (chưa phát hành). Chưa xác nhận đây là nguyên nhân trên production.

## Thứ tự đề xuất

1. `dbe97abb`: cảnh báo/chặn đơn giá 0 khi phí lớn; giá nhập tay cũ phải là `stale`; chủ tài khoản xác nhận BTMH.
2. `2548ebeb`: nhỏ, chỉ ở app.
3. `f6950738`: tái hiện trước khi sửa.
4. `c66c51f2`: cần thiết kế nghiệp vụ trước.
