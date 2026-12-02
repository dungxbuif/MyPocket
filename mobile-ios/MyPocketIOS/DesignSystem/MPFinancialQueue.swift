import SwiftUI

private struct MPFinancialQueueKey: EnvironmentKey {
    static let defaultValue: FinancialMutationQueue? = nil
}

extension EnvironmentValues {
    var mpFinancialQueue: FinancialMutationQueue? {
        get { self[MPFinancialQueueKey.self] }
        set { self[MPFinancialQueueKey.self] = newValue }
    }
}

struct MPFinancialQueueStatus: View {
    @ObservedObject var queue: FinancialMutationQueue
    var onEdit: ((OutboxMutation) -> Void)? = nil
    var canEdit: ((OutboxMutation) -> Bool)? = nil
    var onDiscarded: () -> Void = {}
    /// The server's current copy of a conflicting row, for side-by-side comparison.
    var serverSummary: ((OutboxMutation) -> String?)? = nil
    var onReapply: ((OutboxMutation) async -> Bool)? = nil
    @Environment(\.mpFinancialValuesMasked) private var masked
    @State private var discardID: UUID?
    @State private var confirmDiscard = false
    @State private var busyID: UUID?
    @State private var actionError: String?
    @State private var expanded = false

    /// Healthy syncing stays out of the way; anything the owner must act on opens the full list.
    private var needsAttention: Bool {
        queue.errorMessage != nil || actionError != nil || queue.result == .unsupported
            || queue.items.contains { [.conflict, .rejected, .blockedAuth].contains($0.state) }
    }

    var body: some View {
        if !queue.items.isEmpty && !needsAttention && !expanded {
            MPSurfaceCard {
                MPButton(style: .plain, action: { expanded = true }) {
                    HStack(spacing: 8) {
                        Image(systemName: queue.isSyncing ? "arrow.triangle.2.circlepath" : "checkmark.icloud")
                            .foregroundStyle(MPColor.action)
                        Text("Đã lưu trên máy · \(queue.items.count) mục \(queue.isSyncing ? "đang đồng bộ" : "chờ đồng bộ")")
                            .font(MPFont.bodySmall).foregroundStyle(MPColor.secondary)
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.down").foregroundStyle(MPColor.muted)
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("financial-outbox-compact")
        } else if !queue.items.isEmpty {
            MPSurfaceCard {
                VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                    MPText("Chờ xác nhận · \(queue.items.count)", style: .title)
                    MPText("Số dư đang hiển thị là tạm tính. Báo cáo chưa gồm các mục này.", style: .secondary)
                    ForEach(queue.items, id: \.id) { item in
                        HStack(alignment: .top, spacing: MPMetrics.sectionSpacing) {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    MPText(title(item.payload))
                                    Spacer()
                                    if case .travel = item.payload {} else { MPText(MPFormat.money(amount(item.payload), masked: masked)) }
                                }
                                if let note = note(item.payload), !note.isEmpty { MPText(note, style: .secondary) }
                                MPStatusBadge(text: OutboxRules.heldIDs(queue.items).contains(item.id) ? "Chờ thay đổi trước được xử lý" : label(item.state), tone: item.state == .conflict || item.state == .rejected ? .danger : .muted)
                                if let message = travelConflictMessage(item) {
                                    MPText(message, style: .secondary)
                                } else if item.state == .conflict, let summary = serverSummary?(item) {
                                    MPText("Dữ liệu đã đổi ở nơi khác. \(masked ? "" : summary)", style: .secondary)
                                }
                            }
                            if item.state != .sending {
                                MPOverflowMenu(label: "Thao tác bản nháp", actions: actions(for: item))
                                    .disabled(busyID != nil || queue.isSyncing)
                            }
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("outbox-item-\(item.id.uuidString)")
                    }
                    if queue.result == .unsupported {
                        MPStatusMessage(text: "Máy chủ chưa xác nhận hỗ trợ đồng bộ. Bản nháp vẫn được giữ trên thiết bị.")
                    }
                    if let message = queue.errorMessage { MPStatusMessage(text: message, tone: .danger) }
                    if let actionError { MPStatusMessage(text: actionError, tone: .danger) }
                    MPButton("Đồng bộ", style: .secondary, isLoading: queue.isSyncing) {
                        Task { try? await queue.drain(reason: .manualRetry) }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("financial-outbox-section")
            .mpConfirmDialog(isPresented: $confirmDiscard, title: "Bỏ bản nháp trên thiết bị?",
                message: discardWarning + "Nếu lần gửi trước mất kết nối, giao dịch có thể đã được lưu trên máy chủ. Thao tác này chỉ dừng bản nháp, không xóa giao dịch đã lưu. Hãy tải lại dữ liệu để kiểm tra.", confirmTitle: "Bỏ bản nháp") {
                    guard let id = discardID else { return }
                    perform(id) { try await queue.discard(id: id); onDiscarded() }
                }
        }
    }

    private func actions(for item: OutboxMutation) -> [MPOverflowAction] {
        var actions: [MPOverflowAction] = []
        if item.state == .retryWait {
            actions.append(MPOverflowAction(title: "Thử lại ngay") {
                perform(item.id) { try await queue.retryNow(id: item.id) }
            })
        }
        if (item.state == .conflict || item.state == .rejected), let onEdit,
           canEdit?(item) ?? true {
            actions.append(MPOverflowAction(title: "Sửa bản nháp") { onEdit(item) })
        }
        if item.state == .conflict, case .change = item.payload, let onReapply, queue.dependentCount(of: item.id) == 0 {
            actions.append(MPOverflowAction(title: "Áp lại bản của tôi") {
                perform(item.id) { if await onReapply(item) == false { throw OutboxStoreError.invalidState } }
            })
        }
        if item.state != .sending {
            let discardTitle = item.state == .conflict ? "Giữ bản trên server" : "Bỏ bản nháp"
            actions.append(MPOverflowAction(title: discardTitle) {
                discardID = item.id; confirmDiscard = true
            })
        }
        return actions
    }

    private var discardWarning: String {
        let count = discardID.map { queue.dependentCount(of: $0) } ?? 0
        return count > 0 ? "\(count) thay đổi làm sau trên cùng dòng này cũng bị bỏ. " : ""
    }

    private func perform(_ id: UUID, action: @escaping @MainActor () async throws -> Void) {
        guard busyID == nil else { return }
        busyID = id; actionError = nil
        Task { @MainActor in
            defer { busyID = nil }
            do { try await action() }
            catch { actionError = "Trạng thái bản nháp đã thay đổi hoặc chưa thể xử lý. Hãy kiểm tra tài khoản và đồng bộ lại." }
        }
    }

    private func title(_ payload: OutboxPayload) -> String {
        switch payload {
        case .transaction(let input): return input.type == "income" ? "Thu nhập" : "Chi tiêu"
        case .transfer: return "Chuyển ví"
        case .travel(let change):
            switch change.kind {
            case .create: return "Tạo chuyến đi"
            case .update: return "Sửa chuyến đi"
            case .delete: return "Xóa chuyến đi"
            case .activate: return "Bật chuyến đi"
            case .deactivate: return "Tắt chuyến đi"
            case .complete: return "Hoàn tất chuyến đi"
            case .reopen: return "Mở lại chuyến đi"
            }
        case .change(let change):
            switch change.kind {
            case .update: return "Sửa giao dịch"
            case .delete: return "Xóa giao dịch"
            case .travel: return "Gắn chuyến đi"
            case .transferUpdate: return "Sửa chuyển ví"
            case .transferDelete: return "Xóa chuyển ví"
            case .adjustment: return "Điều chỉnh số dư"
            }
        }
    }
    private func amount(_ payload: OutboxPayload) -> Int64 {
        switch payload {
        case .transaction(let input): input.amount
        case .transfer(let input): input.amount
        case .travel: 0
        case .change(let change): change.update?.amount ?? change.transfer?.amount ?? change.adjustment?.amount ?? change.rows.first?.amount ?? 0
        }
    }
    private func note(_ payload: OutboxPayload) -> String? {
        switch payload {
        case .transaction(let input): input.note
        case .transfer(let input): input.note
        case .travel(let change): change.input?.name
        case .change(let change): change.update?.note ?? change.transfer?.note ?? change.adjustment?.note ?? change.rows.first?.note
        }
    }
    /// Why a trip write could not be applied, in the owner's words.
    private func travelConflictMessage(_ item: OutboxMutation) -> String? {
        guard case .travel(let change) = item.payload, item.state == .conflict || item.state == .rejected else { return nil }
        switch item.lastErrorCode {
        case "TRAVEL_GONE", "HTTP_404": return "Chuyến này đã bị xóa ở thiết bị khác. Hãy bỏ bản nháp, hoặc tạo lại chuyến."
        case "HTTP_409" where change.kind == .activate: return "Chuyến đã được hoàn tất ở thiết bị khác nên không bật được. Hãy mở lại chuyến trước."
        case "HTTP_409": return "Mã chuyến đã được dùng cho một chuyến khác. Hãy bỏ bản nháp và tạo lại."
        default: return nil
        }
    }

    private func label(_ state: OutboxState) -> String {
        switch state {
        case .pending: "Đang chờ gửi"
        case .sending: "Đang xác nhận"
        case .retryWait: "Chờ thử lại"
        case .blockedAuth: "Cần đăng nhập lại đúng tài khoản"
        case .conflict: "Có xung đột — chưa tự xử lý"
        case .rejected: "Máy chủ từ chối — cần kiểm tra"
        case .applied: "Đã xác nhận"
        case .cancelled: "Đã bỏ bản nháp"
        }
    }
}
