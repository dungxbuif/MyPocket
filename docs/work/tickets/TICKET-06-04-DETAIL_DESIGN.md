---
artifact_type: detail_design
id: TICKET-06-04-DETAIL-DESIGN
status: approved
owner: shared
approved_by: owner
approved_on: 2026-11-10
trace:
  ticket: TICKET-06-04-vay-cho-vay.md
  backlog: ../BACKLOG.md
  requirement: ../../requirements/REQUIREMENTS.md
  business_rules: ../../requirements/BUSINESS_RULES.md
  implementation_plan: ../../superpowers/plans/2026-11-10-obligations-api.md
  validation_matrix: ../VALIDATION_MATRIX.md
  release_notes: ../../releases/CHANGELOG.md
---

# TICKET-06-04 — Backend/API quản lý vay và cho vay

## Ý định

Khôi phục nghiệp vụ vay/cho vay đã có trong implementation cũ thành một module chính thức của backend MyPocket hiện tại. App và Finance Assistant dùng cùng API owner-scoped thay vì suy diễn khoản nợ từ category `debt`.

## Mục tiêu

- Lưu chiều `borrowed` hoặc `lent`, tiền gốc VND, đối tác, hạn và ghi chú.
- Trả danh sách với `repaid_amount` và `remaining_amount` được tính từ các giao dịch trả gốc còn tồn tại.
- Liên kết idempotent một giao dịch ordinary cùng owner làm lần trả gốc; không cho một giao dịch trả cho hai khoản nợ.
- Với khoản `borrowed`, giao dịch trả gốc phải là `expense`; với `lent`, giao dịch thu gốc phải là `income`.
- Chặn trả vượt tiền gốc và chặn hạ tiền gốc xuống dưới tổng đã trả.
- Cập nhật/lưu trữ dùng version compare-and-swap; mọi lookup và mutation đều khóa theo owner.
- REST contract được ghi vào OpenAPI và cùng các operation được công bố qua MCP.

## Không thuộc phạm vi

- UI web/native.
- Lãi suất, lịch tính lãi hoặc tách một giao dịch thành phần gốc/lãi.
- Tự tạo giao dịch giải ngân hoặc trả nợ.
- Tự đổi `included_in_reports`, category, hũ, ví hay số tiền của giao dịch liên kết.
- Release/deploy production.

## Cách tiếp cận

1. Bê nguyên repository/router cũ: nhanh nhưng dùng `user_id`, `database/sql` và error contract cũ; không phù hợp kiến trúc hiện tại.
2. Mã hóa khoản nợ bằng category `debt`: không có đối tác, hạn, version hay liên kết repayment; làm sai domain.
3. **Chọn:** port hành vi đã chứng minh, triển khai lại bằng entity/repository/handler/router/MCP conventions hiện tại. Cách này giữ semantics cũ nhưng bảo toàn owner isolation, Problem Details, GORM và route-parity gates.

## Data model

`obligations`:

- `id text` (UUID do ứng dụng tạo), `owner_id text`
- `direction text check (borrowed, lent)`
- `principal_amount bigint > 0`
- `counterparty text non-empty`
- `due_on date`, `note text`
- `version bigint default 1`, `archived_at`, timestamps

`obligation_repayments`:

- `obligation_id`, `owner_id`, `transaction_id`, `created_at`
- primary key `(obligation_id, transaction_id)`
- unique `(owner_id, transaction_id)` để một giao dịch không trả cho nhiều khoản nợ
- composite owner-scoped foreign keys bảo vệ tham chiếu chéo owner ở tầng DB

`repaid_amount` và `remaining_amount` là read-model fields, không lưu trữ.

## REST contract

| Method | Path | Hành vi |
| --- | --- | --- |
| GET | `/api/v1/obligations` | Danh sách active, sắp theo hạn rồi thời điểm tạo |
| POST | `/api/v1/obligations` | Tạo khoản vay/cho vay |
| PATCH | `/api/v1/obligations/{id}` | Replace các trường nghiệp vụ với `expected_version` |
| POST | `/api/v1/obligations/{id}/archive` | Lưu trữ với `expected_version` |
| POST | `/api/v1/obligations/{id}/repayments/{transaction_id}` | Liên kết idempotent giao dịch trả gốc |

Success dùng envelope `{data,meta}` hiện tại. Validation trả `400`; stale version trả `409`; owner-foreign/missing trả `404`; repository/runtime failure trả `500`.

## MCP contract

Thêm năm owner tools tương ứng: `obligations.list`, `obligations.create`, `obligations.update`, `obligations.archive`, `obligations.repayment.link`. Tool không nhận `owner_id`; credential hiện tại cấp owner scope.

## An toàn và cạnh tranh

- Repository query luôn có `owner_id`.
- Link repayment khóa obligation và transaction trong một DB transaction.
- Link và transaction update cùng khóa theo thứ tự transaction → obligation để tránh race/deadlock; transaction edit phải giữ đúng chiều và tổng gốc không vượt principal.
- Tổng đã trả được tính lại dưới lock trước khi insert.
- Link lặp lại đúng obligation/transaction là thành công không nhân đôi.
- Archive không xóa lịch sử; archived obligation không nhận thêm repayment.
- Update/archive dùng `expected_version`; stale request không ghi một phần.
- Khi đã có repayment, update không được đổi chiều `borrowed`/`lent`.

## Verification

- RED/GREEN unit tests cho validation và HTTP mapping.
- PostgreSQL integration tests cho owner isolation, CAS, idempotency, direction, overpayment và one-transaction/one-obligation.
- Route/OpenAPI/MCP catalog and dispatch parity tests.
- `go test ./...`, `go vet ./...`, generated OpenAPI diff và `git diff --check`.

## Known unknowns

- Cách gốc/lãi tác động báo cáo và hũ chưa được owner chốt; module không thay đổi ledger reporting flags.
- UI và Assistant proposal flow chưa nằm trong lát cắt này.
