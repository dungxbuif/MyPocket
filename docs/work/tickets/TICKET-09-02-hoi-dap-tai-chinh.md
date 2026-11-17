---
artifact_type: ticket
id: TICKET-09-02
status: implemented_local_in_review
owner: human
parent: TICKET-09
trace:
  parent: TICKET-09-tro-ly-ai.md
  guide: README.md
---

# TICKET-09-02 — Hỏi đáp tài chính cá nhân

Ticket lớn: [Trợ lý nhập liệu và tư vấn](TICKET-09-tro-ly-ai.md).

Thiết kế và kế hoạch đề xuất: [DESIGN-09-AI](TICKET-09-DETAIL_DESIGN.md), T6/T7. Local implementation is now reconciled with the current Advisor runtime; production/provider and owner UAT remain open.

2026-09-22: [AI-ADVISOR-01](AI-ADVISOR-01-DETAIL_DESIGN.md) và [plan V1](../../superpowers/plans/2026-09-22-finance-assistant-v1.md) cập nhật thiết kế advisor theo yêu cầu tab riêng, một history/account, tool calling và cards. V1 vẫn chỉ đọc; write proposals chỉ ở V2 có xác nhận, không đổi tiêu chí read-only dưới đây. Các miền chưa hoàn chỉnh phải báo unsupported; không coi danh sách phạm vi là năng lực đã có.

## Mục tiêu và phạm vi

Hỏi trợ lý về giao dịch, reports, budget, hũ, nợ và tài sản.

## Tiêu chí nghiệm thu

- [x] Trả lời dùng dữ liệu đúng account, có kỳ/phạm vi và nguồn cho con số. The Advisor tools are owner-scoped, date/filter bounded, and finance cards carry source references.
- [x] Thiếu dữ liệu thì nói rõ, không dùng hội thoại cũ thay số hiện tại. Current reads are refreshed through the finance query service; unsupported domains are explicit and proposal context is not a source of current facts.
- [x] Tư vấn chỉ đọc ở lớp model/provider, không tự sửa tiền, xác nhận giao dịch hoặc thay note user. Mutations are bounded proposals and require a separate owner confirmation API.

### Local delivery note — 2026-11-17

The web panel now uses `POST /api/v1/ai/advisor/messages/async` and reconnects to
the owner-scoped replay endpoint `/runs/{id}/events` with `after_seq`, then
reloads persisted messages after a terminal event. This keeps the UI responsive
while preserving the server as the source of truth. The synchronous endpoint is
left intact for native/compatibility clients.

`get_finance_summary` now also returns a bounded expense category breakdown
(top five categories, uncategorized, and an explicit `Khác` bucket) plus
owner-scoped source facts for those amounts. The aggregate and breakdown share
the same repeatable-read query scope and canonical report predicate.

Local verification: `npm run typecheck`, `npm run test:design`, and `npm run build`.
Configured-provider browser proof, physical-device acceptance, and production
promotion remain open.

Ghi chú: Tổng kết AI tự động theo tháng thuộc TICKET-07-04.
