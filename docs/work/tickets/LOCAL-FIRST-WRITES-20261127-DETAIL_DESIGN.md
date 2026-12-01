---
artifact_type: detail_design
id: LOCAL-FIRST-WRITES-20261127
version: 1
status: in_progress
owner: ai
approval: approved
parent: LOCAL-FIRST-20261103
trace:
  backlog_item: LOCAL-FIRST-WRITES-20261127
  validation_matrix: docs/work/VALIDATION_MATRIX.md
  adrs: [ADR-018, ADR-020, "ADR mới nếu được duyệt"]
  master_docs_touched: [docs/architecture/API.md, docs/architecture/ERD.md, docs/architecture/MOBILE_IOS.md, docs/guides/offline-sync-api.md]
---

# Thiết kế: mọi thao tác ghi lưu trên máy trước, đồng bộ sau

Chủ app duyệt ngày 2026-11-27: **chỉ giai đoạn 0 và 1**, theo các đề xuất ở mục 11.

## 1. Mục tiêu

Người dùng thêm, sửa, xóa thì màn hình đổi ngay. Thao tác được giữ bền trên máy
(tắt app vẫn còn) và tự gửi khi có mạng, không ghi trùng, không âm thầm ghi đè.

Đây là phần còn thiếu của quy tắc 2–4 trong
[LOCAL-FIRST-20261103](LOCAL-FIRST-20261103-DETAIL_DESIGN.md) mà chủ app đã duyệt.

## 2. Hiện trạng (đọc source ngày 2026-11-27)

| Nhóm | Thao tác | Gửi lại có an toàn không |
| --- | --- | --- |
| Có khóa chống trùng, **có** hàng đợi trên máy | tạo giao dịch, tạo chuyển ví | Có |
| Server có khóa, app chưa xếp hàng | tạo ví, danh mục, hũ, ngân sách, khoản vay/nợ, tài sản, lệnh mua bán; tạo/sửa/dừng chu kỳ ngân sách; sửa lệnh đầu tư; sửa/xóa chuyển ví | Cần kiểm từng luồng (mục 8, việc S0) |
| Chỉ có `expected_version` (một phần tùy chọn) | sửa/xóa giao dịch, sửa danh mục, sửa/lưu trữ/gắn trả nợ, đơn vị và nguồn giá tài sản | **Không** |
| Không có gì | điều chỉnh số dư, xóa hàng loạt, gắn du lịch cho giao dịch, sửa/xóa ví, xóa danh mục, ví áp dụng, bật/tắt danh mục, sửa/xóa ngân sách, sửa/gỡ hũ theo tháng, định kỳ, du lịch, ghi chú tháng, **ghi nợ và trả nợ thẻ tín dụng**, sửa tên/giá/xóa tài sản | **Không** |

Các điểm quyết định thiết kế:

1. **Chỉ có phiên bản là chưa đủ.** Sửa giao dịch thành công nhưng mất phản hồi;
   gửi lại với phiên bản cũ nhận 409 giả, dù chính lần sửa đó đã được lưu.
2. **Xóa giao dịch là xóa hẳn.** Gửi lại nhận 404, vì handler tìm bản ghi trước.
   Muốn trả đúng kết quả cũ phải tra biên nhận trước mọi bước kiểm tra.
3. **Không gửi phiên bản thì ghi đè.** Server tự lấy phiên bản hiện tại.
4. **ID do server sinh.** Ví tạo lúc mất mạng chưa có ID để giao dịch trỏ tới.
5. **Hàng đợi bỏ qua mục bị từ chối** và gửi tiếp mục sau. Khi có thao tác phụ
   thuộc nhau, mục con sẽ được gửi dù mục cha đã hỏng.
6. `Wallet`, `Budget`, cấu hình hũ theo tháng, ghi chú tháng, `RecurringSchedule`
   và `TravelEvent` chưa có cột `version`.
7. Bảng `transaction_mutations` đã dùng chung cho nhiều loại tài nguyên, khóa duy
   nhất theo (chủ, thao tác, khóa). Source không có job nào dọn bảng này.

8. Lệnh tạo ví có khóa gửi lại đúng, nhưng phản hồi **không có `meta.mutation`**.
   Hàng đợi của app đòi biên nhận này mới coi là xong, nên endpoint này phải sửa
   trước khi xếp hàng. Các endpoint tạo khác cần kiểm tương tự (S0).

Bản 20261103 ghi "backend contract is ready". Điều đó chỉ đúng cho thao tác tạo.

## 3. Phương án

| Phương án | Ưu | Nhược | Chọn |
| --- | --- | --- | --- |
| A. Mở rộng biên nhận hiện có cho từng endpoint | Dùng lại ADR-018; giữ nguyên kiểm tra nghiệp vụ; phát hành theo từng nhóm | Phải sửa từng repository | **Chọn** |
| B. Middleware lưu phản hồi HTTP | Sửa ít | Biên nhận không nằm cùng transaction DB: sập giữa chừng là ghi trùng | Loại |
| C. Endpoint `/sync/push` gom lô | Ít lượt gọi | Thành đường ghi thứ hai, phải lặp lại toàn bộ kiểm tra | Loại |
| D. Change feed hai chiều hoặc CRDT | Hợp nhiều thiết bị | Quá lớn cho app một chủ; số dư tiền không nên tự trộn | Loại |

## 4. Hợp đồng server

### 4.1 Biên nhận chung

Tách `reserveMutation`/`completeMutation` thành một hàm dùng chung. Mỗi lần ghi:

1. Có `Idempotency-Key`: **tra biên nhận trước** mọi kiểm tra phụ thuộc dữ liệu.
   Đã xong thì trả lại kết quả cũ, `meta.mutation.replayed=true`.
2. Cùng khóa nhưng khác nội dung: 409 `IDEMPOTENCY_KEY_REUSED`. Mã băm phải gồm
   thao tác, ID đích, `expected_version` và nội dung.
3. Chưa có: ghi nghiệp vụ và biên nhận trong **cùng một transaction PostgreSQL**.
   Thao tác xóa lưu ID đã xóa làm kết quả.

Phản hồi có khóa luôn trả `meta.mutation` kèm `resources: [{type,id,version}]`.
Riêng endpoint đang trả 204 sẽ trả 200 kèm biên nhận **chỉ khi có khóa**.

### 4.2 Chống ghi đè

- Sửa/xóa **có khóa** bắt buộc `expected_version`; thiếu thì 400.
- Lệch phiên bản: 409 mã riêng `VERSION_CONFLICT`, kèm bản hiện tại của server.
- Xóa thứ không còn tồn tại: 404; app coi là đã đạt mục tiêu.
- Gọi không khóa giữ nguyên hành vi cũ (web cũ, MCP, trợ lý).

### 4.3 ID do app sinh

Endpoint tạo nhận thêm `id` tùy chọn (UUID). Chuyển ví nhận ID cho hai dòng và
cặp chuyển. Server kiểm định dạng; trùng ID thì 409 và không tiết lộ chủ sở hữu.
`id` nằm trong mã băm. Nhờ vậy thao tác con trỏ được tới cha chưa đồng bộ mà không
phải viết lại nội dung đã xếp hàng.

Phương án bị loại: ID tạm rồi đổi theo biên nhận. Cách này phải sửa nội dung đã
mã hóa của mọi mục phụ thuộc.

### 4.4 Migration `000059` (chỉ thêm, không sửa dữ liệu)

- Thêm `version bigint NOT NULL DEFAULT 1` cho các bảng ở điểm 6.
- **Mọi đường ghi của chủ app** phải tăng phiên bản: HTTP, MCP, trợ lý, AI entry.
- Worker chỉ đổi trường hệ thống (ví dụ ngày chạy kế tiếp của định kỳ) thì
  **không** tăng, để thao tác offline không bị báo xung đột giả. Ghi bằng worker
  chỉ được cập nhật đúng cột hệ thống, không ghi lại cả dòng.
- Giữ biên nhận vô thời hạn. Muốn dọn sau này phải có ADR, vì máy offline lâu
  vẫn có thể gửi lại.

### 4.5 Khả năng hỗ trợ

`GET /sync/capabilities` giữ `contract_version: 1`, thêm tên thao tác mới và cờ
`client_ids`, `versioned_writes`. App bản hiện tại chỉ chấp nhận đúng hai thao
tác cũ, nên không bị ảnh hưởng. App mới chỉ gửi thao tác server liệt kê; thao tác
tạo dùng ID của app còn cần `client_ids`, vì server cũ sẽ lờ `id` và sinh ID khác.

## 5. Phía app

### 5.1 Hàng đợi

Mở rộng `OutboxPayload`, giữ nguyên cách mã hóa của hai loại cũ. Mỗi mục thêm:

- `touches`: các khóa tài nguyên nó tạo, sửa hoặc **tham chiếu**.
- `baseVersion`: phiên bản người dùng đã nhìn thấy khi sửa.

Luật gửi:

1. Gửi tuần tự theo thứ tự tạo, như hiện nay. Lỗi tạm thời ở mục đầu thì cả hàng chờ.
2. Mục bị `conflict`/`rejected`: **giữ lại** mọi mục sau có chung khóa `touches`.
   Mục không liên quan vẫn đi tiếp.
3. Gộp, chỉ với mục **chưa từng gửi**: tạo rồi sửa thành một lệnh tạo; tạo rồi
   xóa thì bỏ cả hai nếu không có mục khác tham chiếu; sửa nhiều lần thành một.
4. Hai lần sửa liên tiếp mà lần đầu đã gửi: lần sau lấy phiên bản từ **biên nhận**
   của lần trước, điền trước khi gửi lần đầu. Không đoán `version + 1`.
5. Đã gửi một lần thì nội dung và khóa bị đóng băng.
6. Bỏ một mục cha thì liệt kê các mục con và hỏi xác nhận một lần.

### 5.2 Hiển thị

`Màn hình = bản đọc nền từ server + áp lần lượt các mục đang chờ`

- Một lớp chiếu dùng chung, gồm các hàm thuần theo từng loại thao tác. Không sửa
  vào cache đọc. Thay cho các đoạn hoàn tác riêng lẻ hiện có ở từng màn.
- **Số dư ví** được tạm tính và ghi nhãn "tạm tính" khi còn mục chờ.
- **Chống cộng hai lần:** chỉ nhận bản đọc mới làm nền khi lúc đọc không có mục
  nào "đã gửi, chưa rõ kết quả" và không có biên nhận nào về giữa chừng. Nếu có,
  giữ nền cũ rồi đọc lại. Quy tắc này đủ cho một thiết bị ghi offline.
- Ngân sách và hũ đã chi được tạm tính cho giao dịch thường. Quy tắc khó tính ở
  máy (cộng dồn, kết chuyển) giữ số server kèm nhãn "chưa gồm thay đổi đang chờ".
- **Báo cáo, Insider và AI không tính mục đang chờ** (quy tắc 6 bản 20261103).

### 5.3 Trạng thái và lỗi

| Trạng thái | Người dùng thấy | Hành động |
| --- | --- | --- |
| Chờ, đang gửi, chờ thử lại | Dấu nhỏ trên dòng, thẻ một dòng | Không cần làm gì |
| Xung đột | "Dữ liệu đã đổi ở nơi khác", bản trên máy cạnh bản server | Giữ bản server, hoặc áp lại bản của tôi (khóa mới, phiên bản mới) |
| Bị từ chối | Lý do từ server, mở lại bản nháp | Sửa rồi gửi, hoặc bỏ |
| Chờ mục cha | "Đang chờ: <tên mục cha>" | Xử lý mục cha |
| Chờ quá 24 giờ | Cảnh báo | Gửi ngay |

Không tự giải quyết xung đột liên quan tới tiền.

## 6. Phạm vi

**Vẫn cần mạng:** đăng nhập, thiết bị, API key; báo cáo, phân tích và trợ lý AI;
xem trước rồi sửa lệnh đầu tư; duyệt thông báo ngân hàng; xóa hàng loạt; phản hồi.
Nút của các luồng này báo rõ "cần mạng".

**Đánh dấu thông báo đã đọc:** lặp lại không gây hại, dùng hàng đợi nhưng không
cần phiên bản.

## 7. Bảo mật và dữ liệu

- Giữ nguyên ADR-020: mã hóa AES-GCM, khóa theo chủ và server, không đồng bộ
  khóa, đổi tài khoản thì chặn gửi.
- Biên nhận gắn theo chủ. Không ghi nội dung tài chính vào log (ADR-019).
- Mọi kiểm tra quyền và nghiệp vụ vẫn chạy ở server tại thời điểm áp dụng.
- Gỡ app hoặc mất khóa làm mất mục chưa gửi. Đăng xuất khi còn mục chờ phải cảnh báo.
- Không cài lùi app sau khi đã xếp hàng loại mới: bản cũ không giải mã được. Theo
  thiết kế hiện tại nó dừng lại và không xóa dữ liệu, nhưng cũng không gửi được.

## 8. Lộ trình

Mỗi giai đoạn theo thứ tự: migration, server, kiểm tra capability, rồi app.

| GĐ | Server | App | Xong khi |
| --- | --- | --- | --- |
| 0 | Hàm biên nhận chung. **S0:** kiểm từng endpoint đã có khóa: tra biên nhận trước kiểm tra, cùng transaction | `touches`, chặn mục phụ thuộc, lớp chiếu, nền số dư | Test hiện có xanh, hành vi cũ không đổi |
| 1 | Sửa/xóa giao dịch, sửa/xóa chuyển ví, điều chỉnh, gắn du lịch; ID do app sinh cho giao dịch | Xếp hàng các thao tác này; số dư tạm tính; màn xung đột | Tắt mạng: thêm, sửa, xóa rồi tắt app, mở lại, bật mạng: khớp đúng một lần |
| 2 | Ví, danh mục (cột phiên bản, ID do app sinh) | Tạo cha và con khi offline | Tạo ví rồi thêm giao dịch khi offline; cha bị từ chối thì con được giữ |
| 3 | Ngân sách, hũ, định kỳ, du lịch, vay/nợ, ghi chú tháng, thông báo | Tương ứng; bỏ `MPBackgroundWrite` | Cùng bộ kiểm tra cho từng loại |
| 4 | **Thẻ tín dụng (hiện không có chống trùng)**, tài sản và lệnh mua bán | Tương ứng | Không có bút toán đôi khi mất phản hồi |

GĐ 1 đem lại lợi ích dùng hằng ngày nhiều nhất và có thể dừng ở đó.

## 9. Kiểm thử

- **Server, PostgreSQL thật, mỗi thao tác:** gửi lại sau khi đã commit; hai request
  cùng khóa chạy song song; cùng khóa khác nội dung; phiên bản cũ; chủ khác;
  lỗi giữa transaction không để lại biên nhận.
- **Không hồi quy:** gọi không khóa cho kết quả như trước; MCP và trợ lý tăng
  phiên bản; worker không gây xung đột giả.
- **App:** gộp, đóng băng, chặn phụ thuộc; chiếu số dư gồm cả trường hợp mất phản
  hồi; tắt app giữa lúc gửi; đổi tài khoản; mục cũ trong hàng đợi vẫn giải mã được.
- **Đầu cuối:** dùng `offline-fault-proxy.mjs` cắt phản hồi sau khi server commit.
- **UAT máy thật:** chế độ máy bay, khóa máy, mạng chập chờn.

## 10. Phát hành và quay lui

- Trước `000059`: backup và thử khôi phục như quy trình phát hành hiện tại.
- Migration chỉ thêm cột nên server cũ vẫn chạy. Khi server cũ chạy, nó **không
  tăng phiên bản** ở bảng mới. Quay lui xong phải coi thao tác sửa đang chờ trên
  các bảng đó là không đáng tin: capability tắt các thao tác này, app giữ hàng đợi.
  Trước khi bật lại, tăng phiên bản toàn bộ các bảng đó để mục cũ thành xung đột
  thay vì ghi đè.
- Tắt từng thao tác bằng cách bỏ tên khỏi capability. App giữ mục, không xóa.

## 11. Quyết định cần chủ app

| # | Câu hỏi | Đề xuất |
| --- | --- | --- |
| 1 | Làm tới đâu trước? | GĐ 0 và 1, dùng thật rồi mới quyết phần sau |
| 2 | Xung đột xử lý thế nào? | Luôn hỏi; không tự "lần ghi sau thắng" |
| 3 | Số dư khi còn mục chờ? | Hiện số tạm tính có nhãn |
| 4 | Thẻ tín dụng và đầu tư có xếp hàng offline không? | Có, nhưng để GĐ 4; trước đó báo "cần mạng". Thay quyết định "giữ online ở GĐ 1" ngày 2026-11-03 |

Riêng việc ghi thẻ tín dụng không có chống trùng là rủi ro **đang tồn tại**: mất
phản hồi rồi bấm lại có thể tạo hai bút toán. Có thể tách phần server này làm sớm.

## 12. Chưa xác minh

- Từng endpoint đã có khóa có tra biên nhận trước kiểm tra nghiệp vụ không (S0).
- Danh sách đầy đủ đường ghi của MCP, trợ lý và AI entry cần tăng phiên bản.
- Dữ liệu production có ID nào không phải UUID không.
- Chưa chạy test nào cho thiết kế này.

## 13. Kết quả triển khai GĐ 0 và 1 (2026-11-27, chưa phát hành)

### Khác với bản đã duyệt

| Mục | Bản duyệt | Đã làm | Lý do |
| --- | --- | --- | --- |
| 4.1, 4.2 | Có `Idempotency-Key` thì bắt buộc phiên bản; 204 đổi thành 200 | Chỉ khi có header `Mutation-Contract: 2` | App đang cài đã gửi khóa cho chuyển ví, không gửi phiên bản và chờ 204 |
| 4.2 | 409 kèm bản hiện tại | 409 `VERSION_CONFLICT`; app đọc lại sổ để so sánh | Không cần thêm dạng phản hồi |
| 4.2 | Vi phạm nghiệp vụ trả 409 | Với contract 2 trả 422 | App phân biệt "bị từ chối" với "xung đột" |
| 4.4 | Migration `000059` | Chưa cần | Giao dịch đã có `version`; cột mới thuộc GĐ 2–3 |
| 5.1 | `touches` gồm cả tham chiếu | Chỉ chặn theo dòng giao dịch bị ghi | Chặn theo ví sẽ giữ cả các mục không liên quan |

App chỉ xếp hàng sửa/xóa khi lần hỏi capability gần nhất báo `versioned_writes`
và `client_ids`. Với server cũ, app giữ đường gọi online như trước.

Sửa thêm trên server: gắn chuyến du lịch và xóa chuyến nay tăng `version`.

### S0: endpoint tạo đã có khóa

Ví, danh mục, hũ, ngân sách, chu kỳ ngân sách, vay/nợ và tài sản: tìm trong
handler không thấy `meta.mutation` và không thấy bước tra biên nhận sớm. **Chưa
xếp hàng được**; phải sửa trong GĐ 2–4. Đây là rà bằng tìm kiếm source, chưa có
test cho từng endpoint.

### Chưa làm so với mục 5 và 7

- Cảnh báo mục chờ quá 24 giờ.
- Cảnh báo đăng xuất khi còn mục chờ.
- Tạm tính ngân sách và hũ đã chi.
- Hiện lý do từ chối do server gửi; hiện chỉ có nhãn trạng thái.
- Sửa lại một thay đổi bị từ chối: chỉ có "bỏ"; tạo mới bị từ chối vẫn sửa được.
- Xóa hàng loạt và sửa giao dịch trong màn chi tiết ví theo đường cũ.

### Bằng chứng

- App: 505 unit test, 0 lỗi (iPhone 16 simulator, iOS 18.5).
- Server: HTTP với `-race`, repository theo 6 lô trên PostgreSQL dùng một lần, và
  các package còn lại: không lỗi; `go vet` sạch ở hai package đã sửa. Chạy cả
  gói repository một lần thì hết kết nối PostgreSQL (test không đóng kết nối, có
  từ trước thay đổi này).
- Đầu cuối với API local bị đóng băng: xóa và sửa hiện ngay, số dư tạm tính đúng;
  tắt app rồi mở lại sau khi server chạy: đúng một DELETE và một PATCH, không
  trùng. Dòng bị đổi phía server: DELETE nhận 409, dữ liệu giữ nguyên, app hiện
  bản server, "Áp lại bản của tôi" thành công.
- Đầu cuối **chưa** gồm: chuyển ví, điều chỉnh số dư, gắn du lịch, mất phản hồi
  sau commit qua `offline-fault-proxy.mjs` (trường hợp này có test HTTP phía
  server), UI test, máy thật, chạy app mới với server cũ.

### Thứ tự phát hành

Server trước, app sau. Không có migration. App cũ không gửi header mới.

### Bản vá thẻ tín dụng (tách khỏi GĐ 4, 2026-11-27)

Phần chống ghi trùng của ghi nợ và trả nợ đã làm xong (xem
[hướng dẫn API](../../guides/offline-sync-api.md)). Xếp hàng offline cho thẻ tín
dụng vẫn thuộc GĐ 4. Câu "route không nhận khóa" ở mục 2 và 11 mô tả trạng thái
trước bản vá.
