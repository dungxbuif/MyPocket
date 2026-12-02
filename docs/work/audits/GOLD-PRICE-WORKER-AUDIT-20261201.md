# Rà worker giá vàng — 2026-12-01

Phạm vi: code `backend/internal/infrastructure/marketdata` và `usecase/market_prices.go`; production đọc
`READ ONLY`; chạy chính bộ đọc giá trong code trên hai trang nguồn lúc 15:53 UTC (22:53 giờ VN) bằng test tạm,
User-Agent chung, test đã xoá sau khi chạy. Không đổi code, dữ liệu hay cấu hình.

## Kết quả

Poller chạy đúng lịch 10 phút. 7 ngày: BTMH 1008/1008 lượt hoàn tất; BTMC 1003 hoàn tất, 5 lỗi rải rác.
Hai nguồn trả HTTP 200, khoảng 230 KB (giới hạn 1 MB).

| Sản phẩm | App/production lưu (đ/chỉ) | Bảng trên trang (mua / bán) | Kết luận |
| --- | --- | --- | --- |
| BTMC vàng miếng VRTL | 12.950.000 | 12.950.000 / 13.450.000 | Đúng |
| BTMC nhẫn tròn trơn | 12.950.000 | 12.950.000 / 13.450.000 | Đúng |
| BTMH nhẫn tròn | 12.900.000 | 12.900.000 (một cột) | Khớp |
| BTMH trang sức 24K (999.9) | **13.150.000** | **12.850.000** / 13.350.000 | **Sai, cao hơn 300.000 (khoảng 2,3%)** |

### Lỗi BTMH 24K

`extractBTMHBuy` tìm lần xuất hiện **cuối** của tên sản phẩm trong HTML thô rồi lấy số 7–9 chữ số đầu tiên.
Lần cuối đó nằm trong dữ liệu biểu đồ nhúng trong trang: sau tên là một dãy giá nhiều mốc
(13.150.000, 13.020.000, 12.980.000, …), không phải giá hiện hành. Nhẫn tròn khớp vì cấu trúc của dòng đó
đặt giá hiện hành ngay sau tên; không có gì bảo đảm điều đó giữ nguyên.

Test `gold_sources_test.go` dùng HTML tự dựng theo đúng giả định `"tên",giá,[…]` nên vẫn qua.
Lưu ý: kiểm tra chỉ ở một thời điểm; không có lịch sử quote nên không biết sai từ bao giờ
(`market_quotes` chỉ giữ giá mới nhất).

Hướng sửa: đọc bảng hiển thị (cột Mua vào / Bán ra, đơn vị nghìn đồng/chỉ), lấy test fixture từ cấu trúc trang
thật, và loại giá nếu cấu trúc không còn khớp thay vì đoán số đầu tiên.

### Ngưỡng "giá cũ" không hợp với nguồn

`PortfolioQuoteFreshness = 1 giờ` tính theo giờ **nguồn đăng giá**. Lúc kiểm tra, BTMC đăng lần cuối 14:41 giờ VN,
tức hơn 8 giờ trước, dù đó vẫn là giá đang niêm yết. Tài sản dùng giá tự động theo BTMC sẽ bị gắn "cũ"
suốt buổi tối. Nên tách "lần cuối lấy được" khỏi "giờ nguồn đổi giá".

### Danh mục hiện không dùng giá của worker

Cả hai tài sản đang `price_mode=manual`, chưa gắn sản phẩm thị trường. Giá nhập tay ngày 14/10 vẫn được tính là
mới (xem `PRODUCTION-FEEDBACK-REVIEW-20261201.md`, `dbe97abb`).

| Tài sản | Giá nhập tay 14/10 | Giá mua vào đang niêm yết | Chênh theo số lượng đang ghi |
| --- | --- | --- | --- |
| Nhẫn BTMC (5, đơn vị chưa xác nhận) | 14.330.000 | 12.950.000 | cao hơn khoảng 6,9 triệu, nếu đơn vị là chỉ |
| Nhẫn BTMH (2 chỉ) | 13.890.000 | 12.900.000 | cao hơn khoảng 1,98 triệu |

Vì chưa tài sản nào gắn nguồn giá, lỗi BTMH 24K hiện không làm sai giá trị danh mục đang có.

### Điểm nhỏ

Lượt lỗi chỉ lưu `market provider fetch failed` (cố ý che URL), nên không biết 5 lần lỗi BTMC là do mạng,
HTTP hay cấu trúc trang. Nên lưu thêm mã loại lỗi đã lọc.

## Cập nhật: đã sửa parser BTMH (chưa phát hành)

Test mới tái hiện đúng 13.150.000 trên code cũ. Bản sửa đầu qua test dựng sẵn nhưng **từ chối trang thật** vì
dòng tiêu đề thật không có `role="row"`; fixture đã được sửa theo cấu trúc thật. Sau đó chạy trên trang thật:
BTMC 12.950.000 / 12.950.000, BTMH nhẫn 12.900.000, BTMH 24K 12.850.000. `go test ./...` không đặt
`TEST_DATABASE_URL` qua ở lần chạy trước bản chỉnh tiêu đề; sau bản chỉnh đã chạy lại `marketdata` và `usecase`.

Quote chỉ được ghi đè khi giờ nguồn **mới hơn**. Sau khi triển khai, giá sai còn lại cho tới lần BTMH đăng
bảng mới. Production chưa đổi.

## Thứ tự đề xuất

1. Sửa parser BTMH và fixture.
2. Giá nhập tay cũ phải hiện là cũ; sửa ngưỡng cho giá tự động.
3. Chủ tài khoản xác nhận đơn vị BTMC rồi gắn nguồn giá tự động cho hai tài sản.
4. Phân loại lỗi poll.
