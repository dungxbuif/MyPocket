---
artifact_type: ticket
id: TICKET-02-03
status: implemented_local_in_review
owner: human
parent: TICKET-02
trace:
  parent: TICKET-02-giao-dich.md
  guide: README.md
---

# TICKET-02-03 — Tra cứu, sửa và xóa giao dịch

Ticket lớn: [Ghi chép và quản lý giao dịch](TICKET-02-giao-dich.md).

## Mục tiêu và phạm vi

Tìm/lọc, xem chi tiết, sửa, xóa, nhân bản và thao tác hàng loạt.

## Quyết định triển khai local slice

The first implemented slice keeps duplication as a user-confirmed draft rather
than an immediate server clone. From an ordinary, unlinked income/expense row,
the editor opens a new transaction form prefilled with wallet, category, jar,
type, amount, time, note, and report-inclusion state. The new draft has no
source transaction ID and does not copy `travel_event_id`; saving it therefore
creates one ordinary ledger row and lets the server apply the current Travel
Mode rule once. Transfer pairs, balance adjustments, credit-only rows, and
portfolio-linked rows are not offered this action because their invariants need
an aggregate/correction contract rather than a single-row clone.

This avoids a new backend mutation contract and keeps accidental duplicates
reversible until the user explicitly presses **Lưu**. The existing owner-scoped
edit/delete and bulk-delete paths remain the write authority.

## Tiêu chí nghiệm thu

- [x] Tìm được giao dịch theo ví, thời gian và các nhóm theo dõi liên quan.
- [x] Sửa/xóa cập nhật số dư, budget, hũ và report liên quan, gồm tháng cũ.
- [x] Nhân bản mở một giao dịch mới từ bản nháp; bulk delete hiển thị kết quả từng giao dịch theo kết quả all-or-nothing.

### Bằng chứng local

- `app/src/atomic/organisms/TransactionsPanel.tsx` exposes the edit sheet and
  the duplicate-draft transition for ordinary rows.
- `app/src/atomic/organisms/QuickAddSheet.tsx` keeps duplicate state separate
  from edit state, clears the source travel link, and requires explicit save.
- `app/src/services/transactions.ts` remains unchanged: no clone endpoint or
  client-generated transaction ID is introduced.
- Bulk delete remains all-or-nothing; the UI records the attempted IDs and
  displays each transaction label as succeeded or failed. A richer per-row
  error code is intentionally deferred unless bulk actions expand beyond
  deletion.
- Verification: `npm run typecheck`, `npm run check:design`, and the existing
  transaction/ledger scripts must pass before reconciliation.

## Cần chốt

Xóa giao dịch nhiều vế phải thống nhất với quy tắc xóa liên kết ví. Xem các tình huống còn mở trong [quy tắc nghiệp vụ](../../requirements/BUSINESS_RULES.md#các-tình-huống-cần-thống-nhất-tiếp).
