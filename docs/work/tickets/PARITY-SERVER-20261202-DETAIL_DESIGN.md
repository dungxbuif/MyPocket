---
artifact_type: detail_design
id: DESIGN-PARITY-SERVER-20261202
status: approved
owner: ai
approval: delegated 2026-12-02
human_fields: [approval, constraints, scope_decisions]
ai_fields: [problem, context_loaded, proposed_approach, api_data_model, security, test_plan]
shared_fields: [status, trace]
trace:
  backlog_item: PARITY-SERVER-20261202
  parity_matrix: docs/design/reference-survey/2026-12-01-money-lover-parity-matrix.md
  mcp_design: docs/work/tickets/PARITY-MCP-20261202-DETAIL_DESIGN.md
  adrs: [ADR-031]
  validation_matrix: chưa cập nhật (chưa có bằng chứng hành vi)
---

# THIẾT KẾ: Phần server để MyPocket theo Money Lover

**Trạng thái:** quyết định D1–D9 đã chốt ngày 2026-12-02 (chủ sản phẩm giao cho AI tự chốt, xem mục 14).
**S1 đã làm phía server** (mục 3.4); S2–S6 chưa viết code. Không đổi production. Việc chốt quyết định không cho phép commit, phát hành, deploy hay
đọc production; mỗi việc đó vẫn cần chủ sản phẩm cho phép riêng (mục 9, 13).

## 0. Tóm tắt một trang

| GĐ | Nội dung | Mục đối chiếu | Migration | Cỡ | Rủi ro chính |
| --- | --- | --- | --- | --- | --- |
| S1 | Trường chi tiết giao dịch: Với, địa điểm, nhắc nhở | P06 | 000059 | nhỏ | PATCH xoá mất trường mới |
| S2 | Sự kiện và chế độ du lịch (kèm bảng tuỳ chọn người dùng) | P10, P11 | 000060 | vừa | đổi luật tự gắn chuyến |
| S3 | Vay/nợ là giao dịch trong sổ | P04, P05, P09 | 000061 | **lớn** | **số dư ví, báo cáo** |
| S4 | Cờ báo cáo cho điều chỉnh số dư; lưu trữ ví | P08, P16 | 000062 | vừa | báo cáo đếm thiếu/thừa; sót đường ghi |
| S5 | Ảnh đính kèm giao dịch | P06 | 000063 | vừa | dọn object, quyền riêng tư |
| S6 | Cài đặt: ngày bắt đầu tháng, tuần, mặc định báo cáo | P18, P13 | 000064 | **lớn** | tổng số lệch giữa các màn |

Ngoài phạm vi: thành viên dùng chung ví, hoá đơn, công cụ tính, xuất Google Trang tính, liên kết ngân hàng
(xem mục 10).

**Điều kiện bắt đầu:** phát hành hoặc commit trước các thay đổi đang chờ (chống ghi tín dụng trùng, local-first
GĐ 0–1). Chúng sửa cùng các tệp ghi giao dịch.

## 1. Sự thật đã kiểm trong code (2026-12-02)

Đọc từ working tree có thay đổi chưa commit. F2 (hợp đồng 2) và một phần F3 thuộc code **chưa commit**.
Production chưa được kiểm.

| # | Sự thật | Nơi |
| --- | --- | --- |
| F1 | PATCH giao dịch **ghi đè** `wallet_id, category_id, jar_id, type, amount, occurred_at, note`. Bỏ `note`/`jar_id` thì bị xoá; **`occurred_at` rỗng thì thành thời điểm hiện tại**. Chỉ `included_in_reports` giữ nguyên khi vắng mặt. | `transaction_handler.go` (`validateTransactionInput`, `UpdateTransaction`, `transactionUpdates`) |
| F2 | Đường PATCH thường: `expected_version` là **tuỳ chọn**; vắng thì lấy version hiện tại, tức không chống ghi đè chéo. Chỉ hợp đồng `Mutation-Contract: 2` bắt buộc. | như trên |
| F3 | Receipt chống ghi trùng băm **JSON của struct input** (`hashMutationInput`). Thêm trường không có `omitempty` sẽ đổi hash của thao tác cũ đang chờ trong outbox. | `transaction_versioned.go` |
| F4 | `categories.kind` gồm `expense, income, debt`; đã seed bốn nhóm hệ thống `debt_lend, debt_repay, debt_loan, debt_collect`. Server bắt `category.kind == transaction.type`, nên **chưa giao dịch nào dùng được** nhóm `debt`. | `000001`, `categoryValid` |
| F5 | `obligations` **không đụng số dư ví**. `due_on` NOT NULL, `counterparty` không được rỗng. Liên kết trả nợ yêu cầu giao dịch đã có, đúng chiều, mỗi giao dịch một khoản, tổng ≤ gốc. | `000055`, `obligation_postgres.go` |
| F6 | Sửa giao dịch đang là lần trả nợ bị chặn nếu sai chiều hoặc vượt gốc. FK `obligation_repayments → transactions` là `ON DELETE CASCADE`. | `validateLinkedObligationMutation` |
| F7 | App hiện tại giải mã `ObligationModel.dueOn` là `String` **không tuỳ chọn**. | `FinanceModels.swift` |
| F8 | `travel_events` có `active` và `wallet_id`; giao dịch mới tự gắn khi **đúng một** chuyến đang bật phù hợp ví. | `000026`, `000056` |
| F9 | Điều chỉnh số dư: server và câu SQL đều ghi cứng `included_in_reports=false`. Ví tín dụng bị từ chối. | `CreateAdjustment` |
| F10 | `transaction_attachments` bắt buộc `session_id` của AI entry và có TTL `delete_after`, nên **không dùng lại được** cho ảnh lâu dài. | `000001` |
| F11 | Xoá ví chỉ xoá hàng `wallets`; dữ liệu liên quan đi theo FK. | `wallet_postgres.go` |
| F12 | Mã tạo/đổi giao dịch nằm ở nhiều nơi: `transaction_postgres`, `recurring_postgres`, `portfolio_settlement_postgres` / `portfolio_postgres`, `bank_notification_postgres`, `ai_entry_postgres`, và hành động trợ lý. | tìm `Create`/`INSERT` |

Chưa kiểm: số liệu thật trên production (mục 9), hành vi cascade đầy đủ khi xoá ví, và code sinh báo cáo ở
từng truy vấn (việc đầu tiên của S3 và S4).

## 2. Nguyên tắc chung (áp cho mọi giai đoạn)

**G1 — Chỉ thêm.** Migration chỉ thêm bảng, cột, index. Ngoại lệ duy nhất là nới ràng buộc ở S3, có quy trình
riêng (mục 5.8).

**G2 — Vắng mặt nghĩa là giữ nguyên.** Mọi trường **mới** trong PATCH: không gửi → không đổi; gửi `null` → xoá.
Vì Go không phân biệt hai trường hợp bằng con trỏ, trường mới khai báo `json.RawMessage` với `omitempty`:

```go
With json.RawMessage `json:"with,omitempty"` // nil = giữ nguyên; "null" = xoá; mảng = thay
```

App cũ không biết trường mới nên sửa giao dịch sẽ **không** làm mất chúng. Không đổi ngữ nghĩa các trường cũ ở
F1 (đổi sẽ phá hợp đồng với client hiện tại); rủi ro F1 xử lý ở lớp MCP và tài liệu.

**G3 — Không đổi hash cũ.** Mọi trường mới trong struct input phải biến mất khỏi JSON khi vắng mặt. Bắt buộc có
**test vàng**: danh sách payload hiện tại → hash cố định, chạy trước và sau mỗi giai đoạn.

**G4 — Quảng bá tính năng.** `GET /api/v1/sync/capabilities` thêm `features: []string`. App chỉ hiện UI mới khi
thấy cờ. App cũ bỏ qua trường lạ. Cờ: `transaction_details_v1`, `events_v1`, `debt_ledger_v1`,
`adjustment_report_flag_v1`, `wallet_archive_v1`, `transaction_photos_v1`, `preferences_v1`.

**G5 — Thao tác ghi mới** đều nhận `Idempotency-Key`, ghi receipt **cùng transaction DB** với dữ liệu, và có
`expected_version` khi sửa hoặc xoá. Lỗi không rõ kết quả thì client gửi lại cùng khoá.

**G6 — Chủ sở hữu.** Mọi truy vấn lọc `owner_id`; FK tới bảng của người dùng dùng cặp `(id, owner_id)` khi bảng
đích có unique đó.

**G7 — Dữ liệu riêng tư mới** (tên người, địa điểm, ảnh): không ghi log, không đưa vào audit payload, **không
gửi cho nhà cung cấp AI** (context báo cáo, trợ lý, nhập AI) trừ khi chủ sản phẩm duyệt riêng.

**G8 — Đồng bộ mặt API.** Mỗi route mới phải có: OpenAPI, tool MCP (hoặc ghi vào danh sách loại trừ), test
parity route, và tài liệu agent (xem thiết kế MCP).

## 3. S1 — Trường chi tiết giao dịch

### 3.1 Dữ liệu (000059)

```sql
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS with_people jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS location_label text,
  ADD COLUMN IF NOT EXISTS remind_at timestamptz;
ALTER TABLE transactions ADD CONSTRAINT transactions_with_people_check
  CHECK (jsonb_typeof(with_people) = 'array' AND jsonb_array_length(with_people) <= 10);
ALTER TABLE transactions ADD CONSTRAINT transactions_location_label_check
  CHECK (location_label IS NULL OR char_length(location_label) BETWEEN 1 AND 200);
CREATE INDEX IF NOT EXISTS transactions_owner_remind_idx
  ON transactions(owner_id, remind_at) WHERE remind_at IS NOT NULL;
```

### 3.2 API

| Trường | Kiểu | Luật |
| --- | --- | --- |
| `with` | mảng chuỗi | ≤ 10 phần tử; mỗi tên cắt khoảng trắng, 1–80 ký tự; bỏ trùng không phân biệt hoa thường |
| `location_label` | chuỗi | 1–200 ký tự. **Chỉ nhãn chữ, không lưu toạ độ** (quyết định D3) |
| `remind_at` | RFC3339 | cùng giới hạn thời gian như `occurred_at` |

Áp cho: `POST /transactions`, `PATCH /transactions/{id}` (theo G2). Không áp cho chuyển tiền, điều chỉnh, tín
dụng ở v1. Nhân bản giao dịch **không** chép `remind_at`.

**Nhắc nhở:** server chỉ lưu. App đặt **thông báo cục bộ** từ dữ liệu đã đồng bộ (đặt lại sau mỗi lần đồng bộ,
huỷ khi xoá). Không dùng push vì cổng APNs còn mở và worker chưa được xác nhận chạy.

Tìm kiếm theo "Với" nằm ngoài v1.

### 3.4 Kết quả S1 (2026-12-02, chưa phát hành)

Đã làm theo 3.1–3.2: migration `000059`, trường `with`, `location_label`, `remind_at` trên tạo và sửa giao
dịch thường (sửa cũ và hợp đồng 2), cờ `transaction_details_v1` trong `features` của capabilities, schema MCP
cho phép `null`. Khác thiết kế: nhãn địa điểm chỉ có khoảng trắng được coi là xoá (giống `note`); tên người được
gộp khoảng trắng thừa. Hash receipt cũ được ghim bằng test vàng. Chưa làm: giao diện app và thông báo nhắc cục bộ.

## 4. S2 — Sự kiện và chế độ du lịch

### 4.1 Mô hình

Money Lover: **Sự kiện** (đang áp dụng / đã kết thúc, tổng đã chi, sổ riêng) và **chế độ du lịch** (một công
tắc, chọn một sự kiện mặc định). MyPocket đã có `travel_events`; **tái dùng bảng**, không tạo bảng mới, không
đổi tên cột `travel_event_id` (outbox và client cũ đang dùng).

```sql
-- 000060
ALTER TABLE travel_events
  ADD COLUMN IF NOT EXISTS icon_key text NOT NULL DEFAULT 'travel',
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS travel_events_id_owner_unique_idx ON travel_events(id, owner_id);

CREATE TABLE IF NOT EXISTS user_preferences (
  owner_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  travel_mode_enabled boolean NOT NULL DEFAULT false,
  travel_default_event_id text,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (travel_default_event_id) REFERENCES travel_events(id) ON DELETE SET NULL
);
```

FK của `travel_default_event_id` chỉ theo `id`, nên handler **phải** kiểm sự kiện thuộc đúng chủ trước khi lưu
(test bắt buộc). FK cặp `(id, owner_id)` với `SET NULL` chỉ riêng một cột cần PostgreSQL 15 trở lên; chưa kiểm
phiên bản production.

Không backfill: mọi sự kiện hiện có `completed_at IS NULL`; cột `active` giữ nguyên.

### 4.2 Luật tự gắn sự kiện cho giao dịch mới (thứ tự ưu tiên)

1. `auto_link_travel=false` hoặc `travel_event_id` được gửi rõ → theo client (như hiện nay).
2. `travel_mode_enabled` và sự kiện mặc định **chưa hoàn tất** và áp được cho ví → gắn sự kiện mặc định.
3. Còn lại → luật cũ F8 (đúng một chuyến `active` phù hợp).

Ở v1, luật 3 vẫn chạy kể cả khi `travel_mode_enabled=false`, cho tới khi app mới thay hẳn nút bật/tắt từng
chuyến, để app cũ không đổi hành vi (quyết định D5). Hệ quả: tắt chế độ du lịch chưa chắc ngừng tự gắn nếu còn
đúng một chuyến `active`; app mới phải hiển thị đúng điều này hoặc tắt `active` khi tắt chế độ.

Sự kiện đã hoàn tất không bao giờ tự gắn; vẫn gắn tay được.

### 4.3 API

| Route | Mô tả |
| --- | --- |
| `GET /travel/events` | thêm `icon_key, completed_at, version, spent_total, income_total, transaction_count` |
| `GET /travel/events/{id}/transactions` | sổ của sự kiện, phân trang `limit, offset` |
| `POST /travel/events/{id}/complete`, `/reopen` | cần `expected_version`; idempotent |
| `GET`, `PATCH /preferences` | `travel_mode_enabled, travel_default_event_id`; PATCH theo G2 + `expected_version` |

`spent_total` = tổng giao dịch `expense` gắn sự kiện, **kể cả** giao dịch loại khỏi báo cáo (con số của sự kiện
trả lời "chuyến này tốn bao nhiêu"). Chuyển tiền và điều chỉnh không gắn được nên không tính.
Xoá sự kiện: FK đặt `NULL` trên giao dịch (như hiện nay); client phải xác nhận.

Hoàn tất sự kiện đang là mặc định → cùng transaction DB: xoá `travel_default_event_id`, tắt chế độ.

### 4.4 Đối chiếu khảo sát 2026-12-02 (chưa sửa thiết kế)

Khảo sát có thao tác ([ML-D32…D39](../../design/reference-survey/2026-12-01-money-lover-iphone-8.96.md)) cho thấy
thiết kế S2 đã đủ icon, hoàn tất, tổng chi và sổ riêng. Cần bổ sung khi làm S2:

- Sổ sự kiện có dòng tóm tắt `transaction_count` và **tổng chi**; `GET /travel/events/{id}/transactions` nên trả
  cả hai để app khỏi tự cộng.
- "Đánh dấu hoàn tất" là thao tác một chạm, có thể đảo (nhãn đổi thành "chưa hoàn tất"): dùng `PATCH` với
  `completed_at` và `expected_version`, không cần xác nhận nhưng phải đảo được.
- Ngày kết thúc **không bắt buộc**; `icon_key` và tên bắt buộc.
- Nhóm "đang áp dụng" theo cờ hoàn tất; nhãn "Đã kết thúc" có lẽ theo ngày kết thúc (cần xác nhận).
- Danh sách chọn sự kiện trong form giao dịch liệt kê cả sự kiện đã hoàn tất.
- Chế độ du lịch khi bật phải có sự kiện mặc định và giao dịch mới có sẵn sự kiện đó, khớp luật 4.2.

## 5. S3 — Vay/nợ là giao dịch trong sổ

> Giai đoạn rủi ro nhất: **đổi số dư ví**. Cần duyệt riêng ADR-031.

### 5.1 Đích

- Đi vay, cho vay, trả nợ, thu nợ là **giao dịch thật**, làm đổi số dư ví, hiện trong sổ.
- `obligations` vẫn là sổ nợ: gốc, đối tượng ("Với"), hạn, đã trả, còn lại.
- **Không backfill.** Khoản nợ cũ (không có giao dịch gốc) giữ nguyên, không đụng số dư. Migration **không được
  tạo bất kỳ giao dịch nào**.

### 5.2 Ánh xạ

| Hướng | Giao dịch gốc | Lần trả/thu |
| --- | --- | --- |
| `borrowed` | `income` + nhóm `debt_loan` | `expense` + `debt_repay` |
| `lent` | `expense` + nhóm `debt_lend` | `income` + `debt_collect` |

`transaction.type` giữ hai giá trị tiền (`income`/`expense`) nên công thức số dư không đổi.

**Luật nhóm:** `categoryValid` cho phép `kind='debt'` **chỉ** khi gọi từ các endpoint nợ, với đúng cặp trong
bảng. `POST/PATCH /transactions` chung **từ chối** nhóm nợ (`400 debt_category_reserved`) để không sinh giao
dịch nợ mồ côi. Nhóm nợ không dùng cho ngân sách, hũ, định kỳ, nhập AI, thông báo ngân hàng.

### 5.3 Dữ liệu (000061)

```sql
ALTER TABLE obligations ADD COLUMN IF NOT EXISTS origin_transaction_id text;
CREATE UNIQUE INDEX IF NOT EXISTS obligations_origin_unique_idx
  ON obligations(owner_id, origin_transaction_id) WHERE origin_transaction_id IS NOT NULL;
ALTER TABLE obligations ADD CONSTRAINT obligations_origin_owner_fk
  FOREIGN KEY (origin_transaction_id, owner_id) REFERENCES transactions(id, owner_id)
  DEFERRABLE INITIALLY DEFERRED;          -- NO ACTION: chặn xoá lẻ, vẫn cho cascade khi xoá tài khoản

ALTER TABLE obligations DROP CONSTRAINT obligations_counterparty_check;   -- cho phép rỗng ("không rõ ai")
-- kèm sửa Obligation.Validate(), hiện cũng từ chối đối tượng rỗng
-- Bước riêng, xem 5.8:
ALTER TABLE obligations ALTER COLUMN due_on DROP NOT NULL;
```

### 5.4 Bất biến (phải có test cho từng dòng)

| # | Bất biến |
| --- | --- |
| I1 | Có `origin_transaction_id` thì `principal_amount == origin.amount`, chiều và nhóm khớp bảng 5.2 |
| I2 | `sum(repayments) ≤ principal_amount`, giữ đúng khi ghi đồng thời (khoá hàng obligation `FOR UPDATE`) |
| I3 | Một giao dịch thuộc tối đa một khoản nợ, và không vừa là gốc vừa là lần trả |
| I4 | `direction` không đổi sau khi tạo |
| I5 | Ví của giao dịch nợ không phải ví tín dụng, ví mục tiêu, ví đã lưu trữ |
| I6 | Tạo, sửa, xoá gốc luôn cập nhật cả hai bản ghi trong **một** transaction DB |
| I7 | Thứ tự khoá thống nhất: obligation trước, rồi transaction, để tránh deadlock. `LinkRepayment` hiện khoá ngược (transaction trước) và phải đổi |

### 5.5 API

| Route | Mô tả | Khoá chống trùng |
| --- | --- | --- |
| `POST /obligations` | thêm `origin: {wallet_id, occurred_at, note?, with?, included_in_reports?}`. Có `origin` → tạo giao dịch + khoản nợ nguyên tử. Không có → hành vi cũ (không đụng ví) | bắt buộc khi có `origin` |
| `PATCH /obligations/{id}` | sửa gốc nguyên tử; `principal_amount` < đã trả → `409 debt_principal_below_repaid` | `expected_version` |
| `POST /obligations/{id}/repayments` | **mới**: `{wallet_id, amount, occurred_at, note?, included_in_reports?, expected_version}` → tạo giao dịch trả/thu và liên kết | bắt buộc |
| `POST /obligations/{id}/repayments/{txn}` | giữ nguyên: liên kết giao dịch thường đã có | — |
| `DELETE /obligations/{id}/repayments/{txn}` | **mới**: gỡ liên kết. Giao dịch nhóm thường: giữ giao dịch. Giao dịch nhóm nợ: xoá cả giao dịch (không để mồ côi) | `expected_version` |
| `POST /obligations/{id}/archive`, `/unarchive` | thêm bỏ lưu trữ | `expected_version` |
| `DELETE /obligations/{id}` | **mới**: không có lần trả → xoá khoản và giao dịch gốc; có → `409 debt_has_repayments` | `expected_version` |
| `GET /obligations` | thêm `origin_transaction_id, status (open\|settled\|archived), repayments:[{transaction_id, amount, occurred_at}]`; tham số `include_archived` | |

`included_in_reports` mặc định **false** cho mọi giao dịch nợ (Money Lover mặc định loại khỏi báo cáo).
`status = settled` khi còn lại bằng 0; khoản đã tất toán vẫn trả về để app làm khối "Đã trả". Nhóm theo người
làm ở app theo `counterparty` đã chuẩn hoá.

Trả quá gốc: từ chối (`409 debt_overpayment`). Lãi nằm ngoài v1.

### 5.6 Đường chung phải chặn

| Thao tác | Với giao dịch **gốc** | Với giao dịch **lần trả** |
| --- | --- | --- |
| PATCH giao dịch | `409 debt_origin_managed` | cho phép như F6; **nhóm nợ không được đổi** |
| DELETE giao dịch | `409 debt_origin_managed` | cho phép; cascade gỡ liên kết |
| Xoá hàng loạt | cả lô bị từ chối | cho phép |
| Đổi ví/loại | chỉ qua `PATCH /obligations` | như F6 |
| Gắn hũ, ngân sách | từ chối | từ chối |
| Xoá ví | từ chối nếu ví còn giao dịch gốc (`409 wallet_has_debts`) | liên kết mất theo cascade |
| MCP, trợ lý, nhập AI | đi qua cùng REST nên chịu cùng luật | |

### 5.7 Báo cáo, ngân sách, hũ

Trước khi viết code S3, **rà từng truy vấn đọc `transactions`** (jar, monthly report, report scope, finance
query, insider, report context, budget, budget series, wallet balance, travel, savings, month handler) và điền
bảng: truy vấn → có lọc `included_in_reports` không → hành vi với giao dịch nợ.

Luật đích: số dư ví **luôn** tính giao dịch nợ; báo cáo thu/chi chỉ tính khi `included_in_reports=true`; ngân
sách và hũ **không bao giờ** tính. `budget_postgres` và `monthly_report_postgres` không nhắc cờ này trong chính
tệp, cần xác nhận bộ lọc nằm ở lớp nào trước khi kết luận.

### 5.8 Tương thích và thứ tự phát hành

`due_on` nullable sẽ làm **app đang cài giải mã lỗi** danh sách nợ (F7). Thứ tự bắt buộc:

1. Phát hành app đọc được `due_on: null` (chưa cần UI mới).
2. Chạy migration và API mới.
3. Bật cờ `debt_ledger_v1`; app hiện UI mới.

Ghi offline cho nợ: **không** ở v1 (chỉ online), thông báo rõ khi mất mạng.

**Quay lui:** image cũ đọc được cột thêm, nhưng gặp `due_on NULL` sẽ lỗi quét. Trước khi quay lui phải điền
`due_on` cho các hàng NULL bằng ngày của giao dịch gốc (script kèm migration down), và các giao dịch nợ đã tạo
**vẫn còn** trong sổ và vẫn tính vào số dư.

## 6. S4 — Cờ báo cáo khi điều chỉnh; lưu trữ ví

### 6.1 Điều chỉnh số dư

- `adjustmentInput` thêm `included_in_reports *bool,omitempty`; mặc định `false` (giữ hành vi cũ; Money Lover
  mặc định bật "không tính", tức cùng nghĩa). Bỏ giá trị ghi cứng ở handler và câu `INSERT`.
- Khi `true`: `increase` tính như thu, `decrease` tính như chi trong **báo cáo thu/chi**. Không tính vào ngân
  sách, hũ (không có nhóm). Báo cáo tiết kiệm đã tách `adjustments`, giữ nguyên cách hiện.
- Việc đầu tiên: bảng rà truy vấn như 5.7. Mọi chỗ cộng theo `type='income'/'expense'` phải dùng **một** biểu
  thức chung "tác động báo cáo", không chép `CASE` rải rác.
- Số dư đích nguyên tử (server tự tính chênh lệch từ số dư thực tế) — đề xuất thêm `target_balance` tuỳ chọn,
  loại trừ với `amount/direction`; server khoá ví, tính chênh lệch, từ chối nếu bằng 0. Việc này đóng giới hạn
  đã ghi trong CHANGELOG (app tính từ số dư đang hiển thị). Với outbox offline vẫn gửi `amount/direction`.
- **Bổ sung `note`**: giữ trường server; app bỏ ô lý do theo Money Lover.

### 6.2 Lưu trữ ví (000062)

`ALTER TABLE wallets ADD COLUMN archived_at timestamptz;` + `POST /wallets/{id}/archive|unarchive`.

Ví đã lưu trữ: **từ chối mọi ghi mới** (`409 wallet_archived`) ở tất cả đường F12: giao dịch thường, chuyển
tiền (cả hai đầu), điều chỉnh, tín dụng và thanh toán, định kỳ (worker bỏ qua và ghi lý do), thanh toán danh
mục đầu tư, thông báo ngân hàng, duyệt nhập AI, hành động trợ lý, nợ. Đặt luật ở **một hàm trong repository**
mà mọi đường gọi; test bảng cho từng đường. Sửa/xoá giao dịch cũ vẫn được.
Số dư ví lưu trữ **vẫn** nằm trong tổng trừ khi ví đặt "không tính vào tổng" (tiền vẫn tồn tại) — quyết định D6.

## 7. S5 — Ảnh đính kèm giao dịch (000063)

Bảng mới `transaction_photos(id, owner_id, transaction_id, object_key unique, mime_type check jpeg|png,
size_bytes ≤ 5 MiB, sha256, created_at, deleted_at)`, FK `(transaction_id, owner_id)`, tối đa 3 ảnh mỗi giao
dịch. Dùng bucket riêng tư và presigned GET như [ADR-006](../../decisions/ADR-006-private-ai-attachments.md),
[ADR-007](../../decisions/ADR-007-aws-s3-presigning.md).

- `POST /transactions/{id}/photos` (multipart, `Idempotency-Key`), `GET .../photos/{photoId}/download` (302),
  `DELETE .../photos/{photoId}`.
- Server **giải mã và mã hoá lại ảnh** để bỏ EXIF (gồm toạ độ GPS) và chặn tệp giả định dạng.
- Xoá giao dịch/tài khoản: đánh dấu rồi job dọn object, có thử lại. **Phụ thuộc worker chạy ổn**; trên
  production từng thấy một worker ở 0/1, phải xác nhận trước.
- Quá hạn mức: từ chối rõ ràng, không cắt ảnh âm thầm.

## 8. S6 — Cài đặt

Mở rộng `user_preferences`: `month_start_day smallint DEFAULT 1 CHECK 1..28`, `week_start smallint DEFAULT 1`,
`default_exclude_from_reports boolean DEFAULT false`.

**Cảnh báo:** "ngày bắt đầu tháng" đổi nghĩa của "tháng" ở: sổ, tổng quan, tổng kết tháng, ghi chú tháng, hũ
(khoá `YYYY-MM`), ngân sách và chuỗi ngân sách, báo cáo và snapshot phân tích, báo cáo tiết kiệm, sổ tín dụng,
trợ lý. Nếu chỉ đổi một phần, cùng một chữ "tháng" sẽ cho hai tổng khác nhau.

Điều kiện làm S6:
1. Một hàm duy nhất `period(ownerPrefs, key) -> [start, end)` ở backend, mọi nơi trên dùng nó.
2. Khoá `YYYY-MM` nghĩa là kỳ **bắt đầu** trong tháng đó.
3. Dữ liệu theo khoá tháng (hũ, ghi chú) không đổi khoá; chỉ đổi khoảng ngày.
4. Test ma trận: ngày 1, 5, 28; múi giờ; chuyển năm; tổng bằng nhau giữa các màn.

`week_start` và `default_exclude_from_reports` rẻ hơn và có thể tách ra làm trước.

## 9. Kiểm trước khi làm (cần chủ sản phẩm cho phép đọc production)

Chỉ đọc, trong `BEGIN READ ONLY … ROLLBACK`, chỉ lấy **số đếm**:
`obligations` (tổng, đã lưu trữ), `obligation_repayments`, `travel_events` (tổng, `active`, có `wallet_id`),
giao dịch có `travel_event_id`, ví theo loại, giao dịch đang dùng nhóm `kind='debt'` (kỳ vọng 0), và trạng thái
replica của worker.

## 10. Đề xuất không làm ở đợt này

| Chức năng | Lý do |
| --- | --- |
| Thành viên dùng chung ví | Mọi truy vấn hiện giả định một `owner_id`. Cần mô hình quyền mới và ADR riêng |
| Hoá đơn | Gần trùng giao dịch định kỳ; cần REA thêm dữ liệu có thật |
| Công cụ (ATM, ngân hàng, tiền típ, lãi, thuế) | Không đụng sổ; ATM cần quyền vị trí; thuế phải cập nhật theo luật |
| Liên kết ngân hàng, xuất Google Trang tính | Dịch vụ và OAuth bên ngoài |

## 11. Bảo mật

Không đổi cách xác thực. API key có quyền đầy đủ của chủ nên có luôn các thao tác mới (ADR-021, ADR-025). Dữ
liệu mới theo G7. Ảnh chỉ truy cập qua URL ký ngắn hạn sau khi kiểm chủ sở hữu.

## 12. Kế hoạch kiểm thử

| Lớp | Nội dung |
| --- | --- |
| Migration | up và down trên PostgreSQL dùng một lần, có dữ liệu mẫu giai đoạn trước (`migrations_test.go`) |
| Hash vàng (G3) | payload hiện tại → hash cố định |
| Client cũ | gửi đúng JSON của app đang phát hành: trường mới được giữ nguyên; giải mã được phản hồi |
| Bất biến nợ | I1–I7, gồm hai lần trả đồng thời và xoá-trong-khi-trả với `-race` + PostgreSQL thật |
| Ví lưu trữ | bảng mọi đường ghi F12 |
| Báo cáo | bộ dữ liệu chuẩn có giao dịch nợ và điều chỉnh bật/tắt cờ; so tổng ở mọi báo cáo |
| Route | parity route ↔ OpenAPI ↔ MCP |
| iOS | giải mã phản hồi mới và cũ; outbox cũ chạy lại được |

`TEST_DATABASE_URL` phải được đặt; các lần chạy `go test ./...` gần đây **không** đặt biến này nên chưa chạy
test PostgreSQL.

## 13. Phát hành mỗi giai đoạn

Sao lưu → migration thủ công (`migrate:production`) → API và worker cùng image → kiểm `capabilities` → phát
hành app. Không gộp hai giai đoạn trong một lần. Mỗi bước cần chủ sản phẩm cho phép riêng.

## 14. Quyết định

Chủ sản phẩm giao "cho tự chốt" ngày 2026-12-02. Cả chín quyết định lấy theo đề xuất; cột "Chốt" ghi lý do.

| ID | Câu hỏi | Chốt |
| --- | --- | --- |
| D1 | Nợ mới làm đổi số dư ví như Money Lover? | **Có.** Khoản nợ cũ giữ nguyên, không tạo giao dịch hồi tố: hồi tố sẽ đổi số dư người dùng đã quen |
| D2 | Cho phép đối tượng rỗng và không có hạn? | **Có**, theo Money Lover. App phải chịu được `due_on` rỗng trước khi server nhận nó |
| D3 | Địa điểm lưu nhãn chữ hay toạ độ? | **Chỉ nhãn chữ.** Toạ độ là dữ liệu nhạy cảm hơn mà màn hình không cần |
| D4 | Ảnh: 3 ảnh, 5 MiB, JPEG/PNG? | **Đồng ý** |
| D5 | Giữ luật tự gắn cũ cho tới khi app mới thay nút từng chuyến? | **Có**, để app đang phát hành không đổi hành vi |
| D6 | Ví lưu trữ còn tính vào tổng? | **Còn**, trừ khi đặt "không tính vào tổng": tiền vẫn tồn tại |
| D7 | Làm "ngày bắt đầu tháng" (S6)? | **Làm cuối**, đủ điều kiện mục 8; `week_start` có thể làm sớm |
| D8 | Bỏ qua thành viên ví, hoá đơn, công cụ, dịch vụ ngoài? | **Bỏ qua** ở đợt này |
| D9 | Đọc số đếm production (mục 9)? | **Có, chỉ số đếm, trước S3.** Chạy lúc bắt đầu S3 và báo trước câu lệnh; không đọc dòng dữ liệu |

## 15. Đối chiếu tài liệu khi làm

Mỗi giai đoạn cập nhật: [API](../../architecture/API.md), OpenAPI, [hướng dẫn agent MCP](../../ai/mcp-api-parity.md),
CHANGELOG, VALIDATION_MATRIX, CONTEXT, BACKLOG, bảng đối chiếu, và ADR liên quan.

Thứ tự đề xuất: **M0 (MCP) → S1 → S2 → S4 → S3 → S5 → S6.** S3 đứng sau S4 để hàm "tác động báo cáo" và bảng
rà truy vấn đã có sẵn.
