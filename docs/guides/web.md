# MyPocket trên web

Mở **https://money.dungxbuif.com/** và đăng nhập bằng tài khoản MyPocket. Đường
dẫn này cũng phục vụ API cho ứng dụng iPhone; trang web và API dùng cùng dữ liệu
tài khoản. Trên trình duyệt hỗ trợ cài ứng dụng web, nút **Cài MyPocket** có thể
xuất hiện. Nếu không thấy nút, vẫn dùng trang web bình thường trong trình duyệt.

## Tìm chức năng

Thanh điều hướng có **Tổng quan**, **Giao dịch**, **Ngân sách** và **Tài khoản**;
nút **+** ở giữa mở biểu mẫu thêm giao dịch. Nhấn giữ nút **+** để mở nhập bằng
AI. Trong **Tài khoản** có **Ví của tôi**, **Nhóm**, **Ngân sách**, **Tháng**,
**Giao dịch định kỳ**, **Travel Mode**, **Danh mục đầu tư**, **Sổ nợ**,
**Sổ tín dụng**, **Thông báo**, **Nhập thông báo ngân hàng**, **API Keys**,
**Cài đặt**, **Báo cáo**, **Phản hồi** và **Trợ lý tài chính**. Từ Tổng quan,
**Hũ tháng** mở quản lý hũ. Trợ lý mở trong màn riêng; nút quay
lại đưa bạn về Tài khoản. Bạn có thể lưu đường dẫn của một màn, chẳng hạn
`/budgets` hoặc `/account/settings`, để mở lại sau khi đăng nhập.

**Tìm giao dịch:** mở kính lúp từ Tổng quan hoặc vào Giao dịch. Từ khóa, loại
và nhóm chỉ lọc các giao dịch đã tải trong ví và kỳ đang chọn; kết quả trống
không xóa dữ liệu. **Xuất dữ liệu:** vào Tài khoản → Cài đặt → Xuất dữ liệu để
tải CSV; hãy giữ tệp ở nơi riêng tư vì nó chứa giao dịch của tài khoản.

## Người và địa điểm của giao dịch

Trong bản web đang phát triển, khi máy chủ hỗ trợ thông tin chi tiết, mở
**Thêm chi tiết** trong biểu mẫu thu/chi để ghi **Với** (các tên ngăn bằng dấu
phẩy hoặc xuống dòng) và **Địa điểm**. Có thể ghi tối đa 10 người, mỗi tên tối
đa 80 ký tự Unicode; địa điểm tối đa 200 ký tự. Khi sửa, để nguyên giá trị sẽ
giữ dữ liệu cũ; xóa nội dung rồi lưu sẽ gỡ trường đó. **Sao chép** giao dịch
giữ người và địa điểm, nhưng không sao chép giờ nhắc. Nếu máy chủ chưa báo hỗ
trợ hoặc không kiểm tra được khi mất mạng, web chỉ cho xem giá trị hiện có và
vẫn giữ chúng khi lưu các trường khác.

Giờ **Nhắc nhở** do iPhone đặt được hiển thị để tham khảo. Web chưa cho đặt hay
gửi nhắc theo từng giao dịch; cài đặt nhắc chi tiêu hằng ngày là chức năng
khác. Luồng người/địa điểm đã qua kiểm thử trình duyệt cục bộ; nghiệm thu có
đăng nhập trên host và thử với API thật còn mở.

Tham chiếu cho AI agent: `GET /api/v1/sync/capabilities` phải có
`features: ["transaction_details_v1", ...]` trước khi web cho sửa chi tiết.
Giao dịch thường dùng `with: string[]` (tối đa 10 tên, mỗi tên tối đa 80 Unicode
scalars), `location_label: string|null` (tối đa 200 scalars), và
`remind_at: RFC3339|null` chỉ đọc trên web. Khi PATCH, bỏ qua key nghĩa là giữ
giá trị cũ; `with: []` và `location_label: ""` xóa đúng trường. Web không ghi
`remind_at`, kể cả null. Outbox và mutation receipt kiểm chứng các detail key
đã ghi trước khi báo giao dịch được xác nhận.

## Theo dõi chuyến đi bằng Travel Mode

Trong bản web đang phát triển, mở **Tài khoản → Travel Mode** để tạo một chuyến,
chọn biểu tượng và phạm vi **Tất cả ví** hoặc một ví. Danh sách chia chuyến đang
áp dụng, đã kết thúc và đã hoàn tất. Chọn **Chi tiết** để xem giao dịch đã gắn,
tổng thu và tổng chi; chế độ che số dư cũng che số tiền ở đây. Có thể bật nhiều
chuyến, nhưng giao dịch mới chỉ tự gắn khi đúng một chuyến đang bật phù hợp với
ví. **Đánh dấu hoàn tất** dừng tự gắn. **Mở lại** không tự bật chuyến; hãy bấm
**Bật** nếu muốn áp dụng tiếp. Xóa chuyến chỉ gỡ liên kết, giữ giao dịch và số
dư. Chỉnh sửa chuyến cần mạng; nếu lưu lỗi, nội dung nhập vẫn ở biểu mẫu để thử
lại. Với giao dịch thu/chi thường đã được máy chủ xác nhận, mở trình sửa và
dùng mục **Chuyến đi** riêng để gắn hoặc bỏ gắn. Chọn chuyến phù hợp với ví;
chuyến đã tắt hoặc hoàn tất vẫn chọn được. Hãy lưu các chỉnh sửa giao dịch
khác trước khi gắn chuyến. Nếu mạng mất sau khi bấm, dùng **Thử gắn lại** để
kiểm tra cùng yêu cầu; đừng chọn chuyến khác khi chưa rõ kết quả. Hàng giao
dịch đang chờ đồng bộ không có thao tác này. Web chưa lưu thay đổi Travel khi
offline. Luồng này mới qua kiểm thử trình duyệt cục bộ; nghiệm thu
có đăng nhập trên host còn mở.

Tham chiếu cho AI agent (web Travel): `GET/POST/PATCH/DELETE
/api/v1/travel/events`; `GET /api/v1/travel/events/{id}/transactions` trả
`{event,income_total,expense_total,transactions}`; `POST
/api/v1/travel/events/{id}/{activate|deactivate|complete|reopen}` đổi trạng
thái. `wallet_id:null` nghĩa là mọi ví; bỏ qua `wallet_id` trên PATCH nghĩa là
giữ nguyên. Muốn xóa `context`, `starts_on` hoặc `ends_on` trên PATCH, gửi chuỗi
rỗng `""` (null hoặc bỏ qua sẽ giữ nguyên). Create có thể mang `id` UUID để
retry cùng ID; nếu sửa payload sau một phản hồi mất, server có thể trả 409 và
cần đọc lại danh sách trước khi tạo tiếp. Web hiện gửi Travel trực tuyến, không
có outbox cho các route này. Gắn/gỡ chuyến cho giao dịch cũ dùng `PATCH
/api/v1/transactions/{id}/travel`, `Mutation-Contract: 2`, một
`Idempotency-Key` và body `{event_id: string|null, expected_version: number}`.
Lần thử lại giữ nguyên key và body. Chỉ `meta.mutation` hợp lệ cùng
`data.travel_event_id`/version khớp mới xác nhận thành công; sau đó tải lại
ledger trước lần sửa tiếp.

## Đề xuất ngân sách trong Trợ lý

Trong bản web đang phát triển, khi Trợ lý đề xuất tạo hoặc cập nhật ngân sách,
thẻ **Đề xuất ngân sách** cho bạn xem tên, hạn mức, khoảng ngày và phạm vi ví
hoặc danh mục trước khi quyết định. Mở thẻ không thay đổi ngân sách. Chỉ nút
**Xác nhận tạo ngân sách** hoặc **Xác nhận cập nhật ngân sách** mới gửi yêu cầu
cho máy chủ. Nếu trang báo đề xuất đã bị từ chối hoặc trạng thái chưa rõ, hãy
tải lại lịch sử Trợ lý để kiểm tra trước khi thử tiếp. Chế độ che số dư cũng
che hạn mức trên thẻ. Luồng này đã qua kiểm thử trình duyệt cục bộ với dữ liệu
giả lập; bản production 0.0.12 chưa có và nghiệm thu có đăng nhập trên host
vẫn còn mở.

Tham chiếu cho AI agent: part `budget_confirmation` (kể cả alias
`budget_creation_proposal`/`budget_update_proposal`) dùng
`POST /api/v1/ai/advisor/actions/{action_id}/confirm` với
`{conversation_id, generation}` từ thẻ đã lưu. Lần xác nhận đầu có thể trả
resource ngân sách; lần phát lại trả `status:applied`. Không suy ra thành công
chỉ từ HTTP 200; `status:rejected` là trạng thái không áp dụng.

## Đề xuất gán hũ trong Trợ lý

Ở bản web đang chuẩn bị phát hành, khi Trợ lý đề xuất gán giao dịch vào hũ, thẻ
**Đề xuất gán hũ** sẽ hiện từng khoản chi, lý do và hũ được gợi ý. Bạn có thể
chọn hũ khác, chọn **Bỏ gán hũ** hoặc bỏ một khoản khỏi đề xuất. Chỉ nút
**Áp dụng** mới gửi yêu cầu xác nhận; mở thẻ hoặc đổi lựa chọn chưa làm thay đổi
sổ giao dịch. Sau khi áp dụng, thẻ hiện kết quả cho từng khoản. Nếu mạng bị
ngắt khi lưu chỉnh sửa, tải lại lịch sử Trợ lý để kiểm tra trạng thái trước khi
thử tiếp; đừng bấm lặp khi chưa biết lần trước đã được máy chủ nhận hay chưa.
Chế độ che số dư cũng che số tiền trên thẻ này. Tính năng hiện mới qua kiểm thử
trình duyệt cục bộ; bản web production 0.0.12 chưa có và nghiệm thu có đăng
nhập trên host vẫn còn mở.

## Phân loại hũ bằng Trợ lý

Ở bản web đang chuẩn bị phát hành, từ **Hũ tháng** (mở từ Tổng quan) và chọn
tháng, mỗi hũ đang dùng có nút **Phân loại bằng Trợ lý**. Bấm nút này để mở Trợ
lý với ngữ cảnh của hũ đó: một thẻ **Ngữ cảnh Hũ** hiện phía trên, cho biết tên
hũ và tháng sau khi kiểm tra, cùng câu hỏi được điền sẵn như trên mobile;
bạn có thể sửa câu hỏi trước khi gửi hoặc bấm **Bỏ** để bỏ ngữ cảnh.
Trợ lý không tự gửi — chỉ khi bạn bấm **Gửi** thì ngữ cảnh hũ mới được gửi kèm
một lần. Đường dẫn chỉ chứa tháng và mã hũ, không chứa tên hũ, số tiền hay ghi
chú.

Nếu hũ không còn dùng trong tháng, không thuộc tài khoản của bạn hoặc phiên đăng
nhập đã đổi, ngữ cảnh sẽ bị bỏ và có thông báo để bạn chọn lại hũ. Khi bật chế độ
che số dư, thẻ ngữ cảnh dùng câu mô tả chung và không hiện tên hũ hay số tiền.
Nếu không kiểm tra được hũ do lỗi kết nối, Trợ lý cũng bỏ ngữ cảnh; bạn vẫn có
thể gửi một câu hỏi thông thường không kèm hũ.
Trong bản đang phát triển, nếu phiên đăng nhập chỉ cần làm mới token khi Trợ
lý đang trả lời, luồng sẽ tự thử lại một lần và tiếp tục từ sự kiện đã nhận.
Ngữ cảnh Hũ cũng còn hiệu lực qua lần làm mới đó. Đăng xuất hoặc đăng nhập lại
(kể cả cùng tài khoản) sẽ dừng luồng cũ. Nếu kết nối vẫn lỗi, mở lại lịch sử
Trợ lý để kiểm tra câu trả lời đã được máy chủ lưu trước khi gửi lại.
Tính năng này mới qua kiểm thử trình duyệt cục bộ; bản web production 0.0.12 chưa
có và nghiệm thu có đăng nhập trên host vẫn còn mở.

## Khi mất mạng

Sau khi trang đã được tải và service worker đã hoạt động (`mypocket-web-v2` lưu
sẵn tài liệu gốc `/`, manifest, icon và các gói `/assets/*` có mã băm mà tài liệu
gốc tham chiếu — không bao giờ lưu `/api/` hay dữ liệu chủ tài khoản vào
CacheStorage), trình duyệt có thể mở lại phần vỏ ứng dụng và tải lại đường dẫn
sâu như `/transactions` khi mất mạng toàn phần để xem bản chụp gần nhất theo chủ
tài khoản từ IndexedDB. Điều đó chưa chứng minh dữ liệu tài chính
được cập nhật hoặc mọi thao tác đều dùng được ngoại tuyến. Biểu mẫu thêm giao
dịch/chuyển ví có thể báo **đang chờ đồng bộ**: khoản đó đã lưu trên thiết bị
nhưng **chưa được máy chủ xác nhận**. Dùng **Thử đồng bộ lại** và kiểm tra sổ
giao dịch sau khi kết nối trở lại; đừng coi trạng thái chờ là số dư cuối cùng.
Trình duyệt có thể xóa dữ liệu lưu cục bộ, nên đừng xóa dữ liệu trang khi còn
khoản đang chờ. Nhập bằng AI và tệp đính kèm cần kết nối mạng.

Bản web đang phát triển cũng đưa **sửa và xóa giao dịch thường** vào cùng hàng
đợi này. Bạn có thể mở giao dịch đã có trong sổ lưu gần nhất khi mất mạng để
sửa hoặc xóa; giao dịch vừa tạo nhưng chưa có xác nhận từ máy chủ cũng có thể
sửa nội dung trước khi đồng bộ. Thay đổi chờ được hiển thị ngay trong sổ cùng
trạng thái chờ, nhưng chưa làm thay đổi số dư đã được máy chủ xác nhận. Khi có
mạng, ứng dụng gửi yêu cầu có mã chống trùng và chỉ báo đã lưu sau khi nhận xác
nhận khớp giao dịch và phiên bản. Nếu giao dịch đã bị sửa ở nơi khác, ứng dụng
báo xung đột, không tự ghi đè và yêu cầu tải lại sổ giao dịch. Có thể hủy thao
tác đang chờ trong hàng đợi; hãy kiểm tra trạng thái trước khi thử lại nếu kết
nối bị ngắt đúng lúc gửi. Chức năng này đã qua kiểm thử cục bộ với API thử
nghiệm; nghiệm thu có đăng nhập trên host production vẫn còn mở.

Trong bản web đang phát triển, **Tài khoản → Cài đặt → Nhắc ghi chi tiêu hằng
ngày** cho chọn giờ theo múi giờ tài khoản. Khi máy chủ đã bật dịch vụ nhắc,
trình duyệt hỗ trợ và bạn bấm bật, trang mới xin quyền thông báo, đăng ký thiết
bị, rồi bật nhắc. Có thể tắt nhắc hoặc thu hồi tất cả trình duyệt đã đăng ký.
Trên iPhone/iPad, cần thêm MyPocket vào Màn hình chính và mở từ biểu tượng đó;
Safari ở tab thường không bật được. Nếu trang báo máy chủ chưa sẵn sàng, chưa
thể bật nhắc. Thông báo chỉ có lời nhắc chung, không có số liệu; giờ đến có thể
trễ tùy mạng và thiết bị.

**Bản production 0.0.12 chưa có nút bật này.** Máy chủ production vẫn tắt Web
Push; cần cấu hình gửi, thử nhận thông báo trên thiết bị thật và nghiệm thu có
đăng nhập trước khi phát hành. Xem [ma trận parity](../work/tickets/WEB-MOBILE-PARITY-20261208-MATRIX.md)
và [kiểm toán offline](../work/tickets/WEB-OFFLINE-PARITY-20261208-AUDIT.md).

## Tham chiếu cho AI agent và tích hợp

### Xác nhận đề xuất của Trợ lý (bản web đang phát triển)

Trong cuộc trò chuyện, Trợ lý có thể đề xuất thêm, sửa, xóa hoặc đổi danh mục
giao dịch; chuyển tiền giữa hai ví; hoặc thêm, sửa danh mục. Kiểm tra số tiền,
thời điểm, loại và các ví/danh mục được chọn trên thẻ trước khi bấm **Xác nhận**.
Thời điểm có thể vắng mặt trong một đề xuất tạo giao dịch hợp lệ; nếu
không có thời điểm, máy chủ dùng thời gian hiện tại. **Với đề xuất sửa giao
dịch, chưa nên xác nhận thẻ thiếu thời điểm hoặc ghi chú:** bản đang phát
triển có thể chuyển ngày sang hiện tại và xóa ghi chú dù thẻ không báo.
Tương tự, chưa nên xác nhận thẻ sửa danh mục nếu thẻ không cho kiểm tra phạm
vi ví, danh mục cha và biểu tượng; các giá trị đó có thể bị xóa hoặc đặt lại.
Chúng tôi đang xử lý [lỗi này](../work/bugs/WEB-ASSISTANT-OMITTED-FIELDS-20261210.md).
Giao dịch cần một danh mục
hợp lệ. Danh mục có thể thuộc loại
thu, chi hoặc nợ. Thẻ xóa giao dịch có cảnh báo riêng. Không có thay đổi nào được gửi khi chỉ mở
thẻ. Nếu kết quả chưa rõ, tải lại lịch sử trò chuyện để xem trạng thái mới nhất
trước khi thử lại. Chức năng này đã qua kiểm thử cục bộ nhưng chưa có trong bản
production 0.0.12; thử nghiệm trên máy chủ có đăng nhập vẫn còn mở.

| Mục | Contract hiện tại |
| --- | --- |
| Gốc web | `https://money.dungxbuif.com/` |
| API | `https://money.dungxbuif.com/api/v1`; tài liệu tại `/api/v1/docs/index.html` và [API reference](../architecture/API.md) |
| Route chính | `/`, `/transactions`, `/budgets`, `/account`, `/assistant` |
| Route tài khoản | `/account/wallets`, `/account/groups`, `/account/budgets`, `/account/recurring`, `/account/travel`, `/account/portfolio`, `/account/obligations`, `/account/credit`, `/account/notifications`, `/account/bank-imports`, `/account/api-keys`, `/account/settings` |
| Xác thực | Các route tài chính cần phiên chủ tài khoản; dùng contract tại [Auth API](../architecture/AUTH_API.md). Không đưa token/API key vào URL hoặc nội dung công khai. |
| Ghi giao dịch | Trạng thái hàng đợi local không phải receipt máy chủ. Tạo mới dùng `POST /api/v1/transactions` hoặc `POST /api/v1/transactions/transfer`; sửa/xóa giao dịch thường dùng `PATCH`/`DELETE /api/v1/transactions/{id}` với `Mutation-Contract: 2`, `Idempotency-Key` và `expected_version` đã đóng băng, chỉ sau khi capability quảng bá thao tác cùng `client_ids`/`versioned_writes`. Contract đầy đủ tại [Offline Sync API](offline-sync-api.md); chỉ báo đã lưu khi có phản hồi được kiểm chứng. |
| Nhắc hằng ngày trên web | Client đang phát triển dùng `GET/PUT /api/v1/notifications/daily-reminder` và `POST/DELETE /api/v1/notifications/web-push-subscriptions`; chỉ hiện nút bật khi capability từ máy chủ và Push API cho phép. Đăng ký trước, bật preference sau. `/sw.js` hiển thị lời nhắc chung, bỏ qua payload. Production 0.0.12 chưa phát hành client và `WEB_PUSH_ENABLED=false`; xem [thiết kế](../work/tickets/WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md). |
| Thẻ Trợ lý gán hũ | `jar_assignment_confirmation` trong lịch sử; chỉnh đề xuất qua `PATCH /api/v1/ai/advisor/actions/{id}/replace`, sau đó xác nhận `POST /api/v1/ai/advisor/actions/{returned_id}/confirm`. Đây là tính năng chưa phát hành ở web 0.0.12; xem [thiết kế và giới hạn retry](../work/tickets/WEB-ASSISTANT-JAR-ASSIGNMENT-20261209-DETAIL_DESIGN.md). |
| Thẻ Trợ lý giao dịch/chuyển ví/danh mục | Bảy alias `transaction_*_proposal`, `wallet_transfer_proposal`, `category_*_proposal` trong lịch sử; chỉ xác nhận action đã lưu bằng `POST /api/v1/ai/advisor/actions/{id}/confirm` với `conversation_id` và `generation`. Dispatch đầu trả resource, chuyển ví trả hai dòng, xóa thành công trả HTTP 204; replay trả `status=applied`. Client không gửi CRUD trực tiếp từ thẻ. Chưa phát hành ở web 0.0.12; xem [thiết kế](../work/tickets/WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210-DETAIL_DESIGN.md). |
| Ngữ cảnh Hũ → Trợ lý | Từ **Hũ tháng**, nút **Phân loại bằng Trợ lý** mở `/assistant?month=YYYY-MM&jar_id=<id>`; Trợ lý điền sẵn câu hỏi, hiện thẻ **Ngữ cảnh Hũ** có thể bỏ, và chỉ gửi `jar_context: {month, jar_id}` một lần khi bấm **Gửi** (tin thường không kèm). Đây là tính năng chưa phát hành ở web 0.0.12; xem [thiết kế](../work/tickets/WEB-JAR-ASSISTANT-HANDOFF-20261209-DETAIL_DESIGN.md). |
| SSE của Trợ lý khi token hết hạn | Client đang phát triển dùng `GET /api/v1/ai/advisor/runs/{id}/events?after_seq=N`, refresh một lần khi nhận 401 trước khi đọc body, rồi đọc tiếp bằng token mới của cùng login instance. Một lần đăng nhập mới hoặc logout dừng run cũ; không gửi mã phiên cục bộ lên API. Production 0.0.12 chưa có thay đổi này; xem [thiết kế](../work/tickets/WEB-ADVISOR-SSE-REFRESH-20261209-DETAIL_DESIGN.md). |
| Mức chứng cứ | Release `prod-0.0.12` xác nhận host, shell, API công khai và điều hướng tháng ở Báo cáo; [release note](../releases/REL-0.0.12-20261209.md) ghi rõ UAT có đăng nhập và parity tài chính còn mở. |

Trang này mô tả cách dùng và trạng thái đã kiểm chứng; OpenAPI là nguồn chuẩn
cho chi tiết request/response, còn page specs trong `docs/design/pages/` là
nguồn chuẩn cho hành vi màn hình.
