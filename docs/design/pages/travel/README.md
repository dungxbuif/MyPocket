# Travel Mode — sự kiện gắn giao dịch

Status: native implemented; owner/device UAT vẫn cần xác nhận.
Entry: Tài khoản → Travel Mode. The native screen remains the visual authority;
the web `/account/travel` route is active for functional parity under
[WEB-TRAVEL-VISIBLE-PARITY-20261210](../../../work/tickets/WEB-TRAVEL-VISIBLE-PARITY-20261210-DETAIL_DESIGN.md).

## Web functional parity contract — implemented locally 2026-12-10

`TravelModePanel` composes the existing `SurfaceCard`, `Heading`/`Text`,
`StatusMessage`, `StatusBadge`, `IconBadge`, `Divider`, `BaseButton`,
`BaseBottomSheet`, `FormField`, `BaseTextInput` and `BaseSelect` bases. Its
owner-bound list groups trips as **ĐANG ÁP DỤNG**, **ĐÃ KẾT THÚC** and
**ĐÃ HOÀN TẤT**; each row shows native-equivalent state, date, spent/count,
wallet scope and context, then opens a trip detail. Actions remain separate
buttons, never a clickable wrapper. More than one trip may be active. The
detail shows server totals, account-local linked ledger and complete/reopen;
reopening does not reactivate.

The editor offers the eight native icon options and the current owner's wallet
scope or **Tất cả ví**. A clear on PATCH sends `""` for context/dates, explicit
`null` for a changed wallet scope to all, and omits untouched optional fields.
It retains the draft on error and identifies network failure as online-only.
The root keys the panel by owner; stale list, wallet, ledger or mutation
responses from a prior owner/session cannot paint or issue a new-owner read.
Amounts obey the shell privacy mask. Empty/loading/error states are named.

The real Chromium route harness passes 7/7 at 375 px, with owner switching,
exact PATCH bodies, server ledger, masked totals, completion/reopening and a
frozen create UUID across an edited retry. The pure wire contract test, Go
Travel handler test, design gates and build pass locally. Offline Travel
writes, real API UI acceptance and
authenticated deployed-host UAT remain open; full native parity is not claimed.

The local [manual Travel linking](../../../work/tickets/WEB-TRAVEL-MANUAL-LINK-20261210-DETAIL_DESIGN.md)
adds a separate online-only action on a fresh ordinary transaction edit sheet.
Eligible trips include inactive and completed trips when their wallet scope
matches. The action must use the existing versioned mutation contract and
reload the ledger before another ordinary edit.
The root-page Chromium suite passes 11/11 with fixture HTTP; real API and
authenticated deployed-host UAT remain open.

Travel Mode là một chiều ngữ cảnh của giao dịch, không phải loại ví. Màn hình
dùng `MPSurfaceCard`, `MPButton`, `MPTextField`, `MPTextEditor`,
`MPOptionalDateField`, `MPEditorScaffold` và `MPStatusMessage` hiện có.
Thêm/sửa mở editor riêng thay danh sách, với Hủy trên đầu và Lưu ghim dưới.
Đang lưu khóa thao tác lặp; lỗi giữ editor/nội dung. Ngày là tùy chọn, bật để
chọn bằng lịch theo múi giờ tài khoản; tắt để xóa. Không nhập chuỗi ngày thủ công.
Hủy không lưu; mở lại cùng chuyến trong màn hiện tại giữ nháp input, nhưng cập
nhật trạng thái bật/tắt từ dữ liệu mới. Chọn chuyến khác/tạo mới tách nháp. Lưu
thành công xóa nháp; chưa cam kết giữ nháp khi thoát màn hoặc khởi động lại app.

Danh sách Task 6 dùng một `MPSurfaceCard(style: .grouped)` với
`MPGroupedRow` và `MPInsetDivider`. Glyph, badge, nút bật/tắt và overflow action
đều là shared bases; khoảng cách dùng `MPMetrics`, không có màu, radius, header
hoặc row clone cục bộ. Hành vi create/edit/delete/activate và timezone không đổi.
Danh sách chia `ĐANG ÁP DỤNG`, `ĐÃ KẾT THÚC` và `ĐÃ HOÀN TẤT`; mỗi dòng hiển thị phạm vi
`Tất cả ví` hoặc ví được chọn.

## Hành vi

- Tạo, sửa, xóa chuyến; ngày bắt đầu/kết thúc là ngày thuần `YYYY-MM-DD`.
- Có thể bật nhiều chuyến; mỗi chuyến áp dụng cho tất cả ví hoặc một ví owner.
  Tắt/đổi chuyến không sửa các liên kết lịch sử.
- Giao dịch thu/chi thường tạo mới khi không truyền `travel_event_id` và không
  tắt `auto_link_travel` chỉ nhận chuyến khi đúng một event đang bật phù hợp
  với ví. Zero hoặc nhiều event phù hợp sẽ để trống để user chọn rõ ràng.
  Recurring, chuyển ví, điều chỉnh và AI approval không tự gắn chuyến.
- Event explicit phải phù hợp với ví của giao dịch; `wallet_id` khác sẽ bị từ
  chối trước khi ghi ledger.
- API riêng `PATCH /api/v1/transactions/{id}/travel` cho phép gắn hoặc gỡ
  giao dịch thường. Credit, transfer và adjustment bị từ chối.
- Xóa chuyến chỉ gỡ `travel_event_id`; không xóa giao dịch, không đổi số dư,
  và không đổi cờ tính vào báo cáo.

## API

`GET/POST/PATCH/DELETE /api/v1/travel/events`,
`POST /api/v1/travel/events/{id}/activate`,
`POST /api/v1/travel/events/{id}/deactivate`, và
`PATCH /api/v1/transactions/{id}/travel`.

Create/update event nhận `wallet_id` tùy chọn. Gửi `null` để áp dụng tất cả ví;
PATCH bỏ qua field này để giữ scope hiện tại. Migration `000056` bổ sung cột
nullable và cho phép nhiều event active. Xóa ví chỉ đưa event về all-wallet,
không xóa event hay các liên kết lịch sử.

## Gaps

AI-agent PATCH reference: bỏ qua hoặc gửi null cho `context`, `starts_on`,
`ends_on` sẽ giữ giá trị cũ. Gửi chuỗi rỗng để xóa. Native full-form update
thực hiện chuyển đổi này; không đổi hành vi partial PATCH của backend.
Actual local API UI proof: `/tmp/mypocket-travel-selection-20261014.xcresult`
1/1, tạo và xóa mô tả/ngày với server readback. Device UAT vẫn mở.
Gate mới `/tmp/mypocket-draft-retention-final-20261014.xcresult`188/188 giữ
regression ngày/mô tả và kiểm chứng hủy không ghi, mở lại cùng chuyến giữ nháp.

Báo cáo tháng chưa dựng narrative riêng theo chuyến; đây là phần của Money
Insider. Offline/backfill và lựa chọn chuyến cho AI draft vẫn giữ nguyên link
thủ công theo thời điểm duyệt.

## Delayed transaction context — 2026-10-14

New local create contract accepts `auto_link_travel=false` to retain an explicit
selected trip or no trip. Ordinary native creates remain local-first and use
the persisted owner-scoped Travel snapshot fetched with `expectedOwnerID` when available; the selected/no-trip
result is frozen before queueing and replay never re-evaluates a later active
event. Explicit trips remain owner- and wallet-validated, while completed
receipt replay returns the original result without resurrecting links.
[Contract/proof](../../../work/tickets/OFFLINE-FROZEN-TRAVEL-20261014.md).
