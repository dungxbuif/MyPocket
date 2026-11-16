---
artifact_type: ticket
id: TICKET-02-02
status: implemented_local_in_review
owner: human
parent: TICKET-02
trace:
  parent: TICKET-02-giao-dich.md
  guide: README.md
---

# TICKET-02-02 — Chuyển tiền và điều chỉnh số dư

Ticket lớn: [Ghi chép và quản lý giao dịch](TICKET-02-giao-dich.md).

## Mục tiêu và phạm vi

Chuyển giữa hai ví, ghi phí riêng và điều chỉnh về số dư thực tế.

## Bằng chứng local

- `POST /api/v1/transactions/transfer` creates an atomic two-row pair with a
  shared `transfer_id`; the rows are excluded from income/expense reports and
  jar totals. Owner/credit/same-wallet validation is repeated in the database
  transaction.
- `POST /api/v1/transactions/adjustment` records an immutable signed balance
  correction for basic or goal wallets. Ordinary edit/delete and bulk-delete
  paths reject adjustments so the audit history stays intact.
- Quick Add exposes both flows and the integrated/PostgreSQL/Chromium proofs
  are recorded in the validation matrix.

## Tiêu chí nghiệm thu

- [x] Cả hai ví cập nhật đúng, chuyển nội bộ không làm tăng thu/chi thường.
- [ ] Phí chuyển thể hiện riêng và chỉ tính chi một lần; chưa có API/UI được
  chốt cho khoản phí của một transfer pair.
- [x] Điều chỉnh đưa số dư tới số nhập và có lịch sử để đối chiếu.

Pair edit/delete remains follow-up scope: the current contract intentionally
does not let a single-row editor mutate one leg of a transfer. Owner visual UAT
and the fee decision are still open before marking the ticket complete.
