import SwiftUI
import Combine

/// Stable composition contract for the Stitch wallet-ledger screen.
enum WalletLedgerReferenceSection: String, CaseIterable {
    case header
    case balance
    case summary
    case allTransactions

    static let stitchOrder: [WalletLedgerReferenceSection] = [
        .header,
        .balance,
        .summary,
        .allTransactions
    ]
}

/// Stable composition contract for the Stitch wallet editor form.
enum WalletEditorReferenceSection: String, CaseIterable {
    case header
    case identity
    case type
    case specialized
    case settings
    case save

    static let stitchOrder: [WalletEditorReferenceSection] = [
        .header,
        .identity,
        .type,
        .specialized,
        .settings,
        .save
    ]
}

/// Copy contract for the two populated wallet surfaces: the selector keeps
/// the centered scope title, while management uses the reference-app label.
enum WalletsReferenceCopy {
    static let selectionTitle = "Chọn Ví"
    static let managementTitle = "Ví Của Tôi"

    static func title(isEditing: Bool) -> String {
        isEditing ? managementTitle : selectionTitle
    }
}

@MainActor
final class WalletsViewModel: ObservableObject {
    @Published private(set) var wallets: [WalletModel] = []
    @Published private(set) var isLoading = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var accountTimezone = TimeZone.current.identifier
    @Published private(set) var cachedAt: Date?
    @Published private(set) var overlay: [OutboxMutation] = []
    /// Needed only to work out how queued edits and deletes move a balance.
    private var ledger: [TransactionModel] = []
    private var baseSequence = 0
    private weak var queue: FinancialMutationQueue?
    var shownWallets: [WalletModel] {
        overlay.isEmpty ? wallets : LedgerProjection(base: ledger, intents: overlay, ownerID: ownerID).wallets(wallets)
    }
    func follow(_ queue: FinancialMutationQueue?) {
        self.queue = queue
        let next = queue?.overlay(since: baseSequence) ?? []
        if !next.isEmpty || !overlay.isEmpty { overlay = next }
    }
    private let api: FinanceAPI
    private let ownerID: String?
    private let snapshotCache: FinancialSnapshotCache?

    init(api: FinanceAPI, ownerID: String? = nil, snapshotCache: FinancialSnapshotCache? = nil) {
        self.api = api
        self.ownerID = ownerID
        self.snapshotCache = snapshotCache ?? (try? FinancialSnapshotCache.makeDefault())
    }

    var accountOwnerID: String? { ownerID }

    /// A sync can finish while a read is running; that read may predate it, so run once more.
    private var reloadRequested = false

    func load() async {
        guard !isLoading else { reloadRequested = true; return }
        repeat {
            reloadRequested = false
            await loadOnce()
        } while reloadRequested && !Task.isCancelled
    }

    private func loadOnce() async {
        isLoading = true
        errorMessage = nil
        // Hydrate immediately from the encrypted owner-scoped snapshot so
        // returning to this screen does not flash a blank loading state.
        await restoreCachedSnapshot()
        defer { isLoading = false }
        do {
            let sequence = queue?.ackSequence ?? 0
            async let walletResult = api.wallets(ownerID: ownerID)
            async let profile = api.profile(ownerID: ownerID)
            let readWallets = try await walletResult
            var readLedger = ledger
            if let queue, !queue.overlay(since: sequence).isEmpty, let rows = try? await api.transactions(ownerID: ownerID) { readLedger = rows }
            if wallets.isEmpty || (queue?.acceptsRead(startedAt: sequence) ?? true) {
                wallets = readWallets
                ledger = readLedger
                baseSequence = sequence
                follow(queue)
            }
            if let profile = try? await profile { accountTimezone = profile.timezone }
            cachedAt = nil
            await persistSnapshot()
        }
        catch { await recoverLoad(error) }
    }

    private func restoreCachedSnapshot() async {
        guard wallets.isEmpty, let ownerID, let snapshotCache else { return }
        do {
            guard let snapshot = try await snapshotCache.load(ownerID: ownerID) else { return }
            wallets = snapshot.wallets
            accountTimezone = snapshot.timezone
            if let events = snapshot.travelEvents { await TravelEventContextCache.shared.store(ownerID: ownerID, events: events) }
            cachedAt = snapshot.fetchedAt
        } catch {
            // The server remains authoritative; a corrupt cache is ignored
            // and cannot replace or leak data across owners.
        }
    }

    private func recoverLoad(_ error: Error) async {
        guard FinancialSnapshotCache.allowsFallback(error), let ownerID, let snapshotCache else {
            // Authentication and malformed/authorisation failures must not
            // expose a previous user's data. A transient failure can retain
            // the already-rendered rows until a retry succeeds.
            if wallets.isEmpty { errorMessage = "Không thể tải ví." }
            else { errorMessage = "Đang hiển thị dữ liệu đã tải. Chưa cập nhật từ máy chủ." }
            return
        }
        do {
            guard let snapshot = try await snapshotCache.load(ownerID: ownerID) else {
                throw OutboxStoreError.storageUnavailable
            }
            wallets = snapshot.wallets
            accountTimezone = snapshot.timezone
            if let events = snapshot.travelEvents { await TravelEventContextCache.shared.store(ownerID: ownerID, events: events) }
            cachedAt = snapshot.fetchedAt
            errorMessage = nil
        } catch {
            if wallets.isEmpty { errorMessage = "Không thể tải ví." }
            else { errorMessage = "Đang hiển thị dữ liệu đã tải. Chưa cập nhật từ máy chủ." }
        }
    }

    private func persistSnapshot() async {
        guard let ownerID, let snapshotCache else { return }
        do {
            let previous = try await snapshotCache.load(ownerID: ownerID)
            try await snapshotCache.save(FinancialSnapshot(
                ownerID: ownerID,
                fetchedAt: Date(),
                transactions: previous?.transactions ?? [],
                wallets: wallets,
                categories: previous?.categories ?? [],
                timezone: accountTimezone,
                monthSummary: previous?.monthSummary,
                insider: previous?.insider
            ))
        } catch {
            // Cache is an availability aid; never fail a successful server read.
        }
    }

    func delete(_ wallet: WalletModel) async -> Bool {
        let previous = wallets
        wallets.removeAll { $0.id == wallet.id }
        do {
            try await api.deleteWallet(id: wallet.id)
            await persistSnapshot()
            return true
        } catch {
            wallets = previous
            errorMessage = WalletDeleteFailure.message(for: error)
            return false
        }
    }
}

struct WalletsView: View {
    @StateObject private var model: WalletsViewModel
    let onSelectWallet: (String?) -> Void
    let onBack: (() -> Void)?
    let onAIEntry: (() -> Void)?
    let initialWalletID: String?
    @State private var editorPresentation: WalletEditorPresentation?
    @State private var deleteTarget: WalletModel?
    @State private var selectedWalletID: String?
    @State private var isEditing = false

    init(
        api: FinanceAPI,
        ownerID: String? = nil,
        snapshotCache: FinancialSnapshotCache? = nil,
        initialWalletID: String? = nil,
        onSelectWallet: @escaping (String?) -> Void = { _ in },
        onBack: (() -> Void)? = nil,
        onAIEntry: (() -> Void)? = nil
    ) {
        _model = StateObject(wrappedValue: WalletsViewModel(api: api, ownerID: ownerID, snapshotCache: snapshotCache))
        self.initialWalletID = initialWalletID
        self.onSelectWallet = onSelectWallet
        self.onBack = onBack
        self.onAIEntry = onAIEntry
    }

    var body: some View {
        Group {
            if let editorPresentation {
                WalletEditorView(api: model.apiForChild, wallet: editorPresentation.wallet, timezone: model.accountTimezone, onDelete: {
                    if let wallet = editorPresentation.wallet { deleteTarget = wallet }
                }, onSaved: {
                    self.editorPresentation = nil
                    Task { await model.load() }
                }, onCancel: { self.editorPresentation = nil })
                .background(MPColor.canvas.ignoresSafeArea())
            } else if let selectedWalletID, let selectedWallet = model.wallets.first(where: { $0.id == selectedWalletID }) {
                if selectedWallet.type == "credit" {
                    CreditView(api: model.apiForChild, onBack: { self.selectedWalletID = nil }, preferredWalletID: selectedWallet.id)
                } else {
                    WalletDetailView(
                        api: model.apiForChild,
                        wallet: selectedWallet,
                        ownerID: model.accountOwnerID,
                        onAIEntry: onAIEntry,
                        onSelectWallet: { selection in
                            self.selectedWalletID = WalletSelectionPolicy.goalWalletID(
                                for: selection,
                                wallets: model.wallets
                            )
                        }
                    ) { self.selectedWalletID = nil }
                    .id(selectedWallet.id)
                }
            } else {
                walletList
            }
        }
        .task {
            await model.load()
            if selectedWalletID == nil, let initialWalletID,
               model.wallets.contains(where: { $0.id == initialWalletID }) {
                selectedWalletID = initialWalletID
            }
        }
        .onChange(of: initialWalletID) { _, walletID in
            // A second deep link can arrive while the wallet scene is already
            // mounted; update the detail selection without reloading the API.
            selectedWalletID = walletID
        }
        .refreshable { await model.load() }
        .environment(\.timeZone, TimeZone(identifier: model.accountTimezone) ?? .current)
        .mpConfirmDialog(isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }), title: "Xóa ví?", message: WalletDeleteFailure.confirmMessage, confirmTitle: "Xóa") {
            if let target = deleteTarget {
                Task {
                    _ = await model.delete(target)
                    editorPresentation = nil
                    isEditing = false
                }
            }
            deleteTarget = nil
        }
    }

    private var walletList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                MPSelectionScreenHeader(
                    title: WalletsReferenceCopy.title(isEditing: isEditing),
                    closeTitle: "Đóng",
                    closeAccessibilityLabel: "Quay lại",
                    closeAccessibilityIdentifier: "screen-back",
                    actionTitle: isEditing ? "Xong" : "Sửa",
                    actionAccessibilityIdentifier: "wallet-edit-mode",
                    onClose: onBack.map { back in
                        {
                            isEditing = false
                            back()
                        }
                    },
                    onAction: { isEditing.toggle() }
                )
                if !model.wallets.isEmpty, let errorMessage = model.errorMessage {
                    MPStatusMessage(text: errorMessage, tone: .danger)
                }
                if let cachedAt = model.cachedAt, !model.isLoading {
                    MPStatusMessage(text: "Bản lưu \(cachedAt.mpCachedStamp) · Chưa cập nhật từ máy chủ.", tone: .info)
                }
                if MPLoadingPresentationPolicy.showsBlockingLoader(isLoading: model.isLoading, hasContent: !model.wallets.isEmpty) {
                    MPLoadingView(label: "Đang tải ví...")
                } else if let errorMessage = model.errorMessage, model.wallets.isEmpty {
                    MPErrorView(title: "Không tải được ví", detail: errorMessage) { Task { await model.load() } }
                } else {
                    if model.wallets.isEmpty {
                        MPEmptyView(title: "Chưa có ví", detail: "Tạo ví tiền mặt, tiết kiệm hoặc tín dụng để bắt đầu.")
                    }
                    MPWalletSelectionList(
                        wallets: model.shownWallets,
                        isEditing: isEditing,
                        onSelect: { wallet in
                            isEditing = false
                            onSelectWallet(wallet?.id)
                        },
                        onDetail: { selectedWalletID = $0.id },
                        onEdit: { editorPresentation = .edit($0) },
                        onAdd: { editorPresentation = .create }
                    )
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
    }
}

private enum WalletEditorPresentation: Identifiable {
    case create
    case edit(WalletModel)

    var id: String {
        switch self {
        case .create: return "create"
        case .edit(let wallet): return "edit-\(wallet.id)"
        }
    }

    var wallet: WalletModel? {
        switch self {
        case .create: return nil
        case .edit(let wallet): return wallet
        }
    }
}

private extension WalletsViewModel {
    var apiForChild: FinanceAPI { api }
}

enum WalletQueueEditPolicy {
    static func canEdit(_ payload: OutboxPayload, walletType: String, detailsReady: Bool) -> Bool {
        guard walletType != "credit" else { return false }
        switch payload {
        case .transfer:
            // Transfer editing only needs the wallet list. A transient empty
            // category response must not hide recovery for a savings wallet.
            return true
        case .transaction:
            return detailsReady
        case .change, .travel:
            // A queued change is resolved by keeping the server copy or applying it again.
            return false
        }
    }
}

enum WalletSelectionPolicy {
    static func goalWalletID(for selectionID: String?, wallets: [WalletModel]) -> String? {
        guard let selectionID else { return nil }
        return wallets.first(where: { $0.id == selectionID && $0.type == "goal" })?.id
    }
}

enum WalletDetailTransactionPolicy {
    static func rows(_ transactions: [TransactionModel], walletID: String) -> [TransactionModel] {
        transactions.filter { $0.walletID == walletID }
    }

    static func signedAmount(_ transaction: TransactionModel) -> Int64 {
        MPTransactionPresentation.signedAmount(for: transaction)
    }
}

struct WalletDetailView: View {
    @Environment(\.mpFinancialQueue) private var financialQueue
    let api: FinanceAPI
    let onBack: () -> Void
    let onAIEntry: (() -> Void)?
    let onOpenReports: (() -> Void)?
    @Environment(\.reportScopeSetter) private var reportScopeSetter
    let onSelectWallet: ((String?) -> Void)?
    let embedded: Bool
    let ownerID: String?
    @State private var wallet: WalletModel
    @State private var wallets: [WalletModel] = []
    @State private var transactions: [TransactionModel] = []
    @State private var categories: [CategoryModel] = []
    @State private var statement: CreditStatementModel?
    @State private var loading = false
    @State private var detailsReady = false
    @State private var error: String?
    @State private var editorPresented = false
    @State private var editTarget: TransactionModel?
    @State private var queuedEditTarget: OutboxMutation?
    @State private var selectedTransaction: TransactionModel?
    @State private var transferEditID: String?
    @State private var deleteTarget: TransactionModel?
    @State private var searchQuery = ""
    @State private var searchPresented = false
    @State private var helpPresented = false
    @Environment(\.timeZone) private var timeZone
    @Environment(\.mpFinancialValuesMasked) private var masked

    init(api: FinanceAPI, wallet: WalletModel, embedded: Bool = false, ownerID: String? = nil, onAIEntry: (() -> Void)? = nil, onOpenReports: (() -> Void)? = nil, onSelectWallet: ((String?) -> Void)? = nil, onBack: @escaping () -> Void) {
        self.api = api
        self.onBack = onBack
        self.onAIEntry = onAIEntry
        self.onOpenReports = onOpenReports
        self.onSelectWallet = onSelectWallet
        self.embedded = embedded
        self.ownerID = ownerID
        _wallet = State(initialValue: wallet)
    }

    @ViewBuilder
    var body: some View {
        Group {
            if wallet.type != "credit", let selectedTransaction {
                TransactionDetailView(
                    api: api,
                    transaction: selectedTransaction,
                    allTransactions: transactions,
                    ownerID: ownerID,
                    isCreditWallet: false,
                    onEdit: {
                        editTarget = selectedTransaction
                        self.selectedTransaction = nil
                        editorPresented = true
                    },
                    onEditTransfer: {
                        transferEditID = selectedTransaction.transferID
                        self.selectedTransaction = nil
                    },
                    onDelete: {
                        deleteTarget = selectedTransaction
                        self.selectedTransaction = nil
                    },
                    onDeleteTransfer: {
                        deleteTarget = selectedTransaction
                        self.selectedTransaction = nil
                    },
                    onClose: { self.selectedTransaction = nil }
                )
                .mpHidesShellAdd()
                .background(MPColor.canvas.ignoresSafeArea())
            } else {
                walletContent
            }
        }
        .onReceive(financialQueue?.$revision.dropFirst().eraseToAnyPublisher() ?? Empty<Int, Never>().eraseToAnyPublisher()) { _ in
            Task<Void, Never> { @MainActor in await load() }
        }
        .mpFullScreenCover(isPresented: $editorPresented) { editorContent }
        .mpFullScreenCover(isPresented: Binding(get: { wallet.type != "credit" && transferEditID != nil }, set: { if !$0 { transferEditID = nil } })) {
            if let transferEditID {
                TransferEditorView(
                    api: api,
                    wallets: wallets.isEmpty ? [wallet] : wallets,
                    timezone: timeZone.identifier,
                    transactions: transactions,
                    existingTransferID: transferEditID,
                    onSaved: {
                        self.transferEditID = nil
                        Task { await load() }
                    },
                    onCancel: { self.transferEditID = nil }
                )
                .background(MPColor.canvas.ignoresSafeArea())
            }
        }
    }

    @ViewBuilder
    private var editorContent: some View {
        if let queuedEditTarget, case .transfer = queuedEditTarget.payload {
            TransferEditorView(api: api, wallets: wallets.isEmpty ? [wallet] : wallets, timezone: timeZone.identifier,
                queuedMutation: queuedEditTarget, onSaved: editorSaved, onCancel: closeEditor)
            .background(MPColor.canvas.ignoresSafeArea())
        } else {
            TransactionEditorView(
                api: api,
                wallets: queuedEditTarget == nil ? [wallet] : (wallets.isEmpty ? [wallet] : wallets),
                categories: categories,
                timezone: timeZone.identifier,
                ownerID: ownerID,
                transaction: editTarget,
                queuedMutation: queuedEditTarget,
                onSaved: editorSaved,
                onCancel: closeEditor,
                onAIEntry: aiEntryAction
            )
            .background(MPColor.canvas.ignoresSafeArea())
        }
    }

    private var aiEntryAction: (() -> Void)? {
        guard queuedEditTarget == nil else { return nil }
        return { enterAIEntry() }
    }

    private func editorSaved() {
        closeEditor()
        Task<Void, Never> { @MainActor in await load() }
    }

    private func closeEditor() {
        editorPresented = false; editTarget = nil; queuedEditTarget = nil
    }

    private func enterAIEntry() { closeEditor(); onAIEntry?() }

    @ViewBuilder
    private var pendingQueue: some View {
        if wallet.type != "credit", let financialQueue, !financialQueue.items.isEmpty {
            MPFinancialQueueStatus(queue: financialQueue, onEdit: pendingEditAction,
                canEdit: { WalletQueueEditPolicy.canEdit($0.payload, walletType: wallet.type, detailsReady: detailsReady) },
                onDiscarded: { Task<Void, Never> { @MainActor in await load() } })
        }
    }

    private var pendingEditAction: ((OutboxMutation) -> Void)? {
        return { item in editTarget = nil; queuedEditTarget = item; editorPresented = true }
    }

    @ViewBuilder
    private var walletContent: some View {
        if embedded && wallet.type == "goal" {
            goalLedgerContent
        } else {
            ScrollView {
            VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                if !embedded {
                    MPScreenHeader(title: wallet.name, leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                        .accessibilityIdentifier("wallet-detail-header")
                }
                pendingQueue
                if wallet.type != "goal" {
                    MPSurfaceCard(style: .grouped) {
                        MPGroupedRow {
                            MPMetric(title: "Số dư hiện tại", value: MPFormat.money(wallet.currentBalance, masked: masked))
                        }
                    }
                        .accessibilityIdentifier("wallet-detail-balance")
                }
                if wallet.type == "goal", let target = wallet.targetAmount {
                    MPSavingsSummary(
                        balance: wallet.currentBalance,
                        target: target,
                        targetDate: wallet.targetDate,
                        timeZone: timeZone,
                        layout: .card,
                        masked: masked
                    )
                    .accessibilityIdentifier("wallet-detail-goal-progress")
                }
                if wallet.type == "credit" {
                    if let statement {
                        MPSurfaceCard(style: .grouped) {
                            MPGroupedRow {
                                MPMetricGrid(items: [
                                    MPMetricItem(title: "Dư nợ", value: MPFormat.money(abs(statement.balance), masked: masked)),
                                    MPMetricItem(title: "Khả dụng", value: MPFormat.money(statement.availableCredit, masked: masked)),
                                    MPMetricItem(title: "Hạn mức", value: MPFormat.money(statement.creditLimit, masked: masked)),
                                    MPMetricItem(title: "Đến hạn", value: MPFormat.money(statement.amountDue, masked: masked)),
                                    MPMetricItem(title: "Trạng thái", value: MPSelectionLabels.display(for: statement.paymentStatus))
                                ], masked: false)
                            }
                        }
                        if statement.paymentStatus == "not_configured" {
                            MPText("Chưa cấu hình dư nợ sao kê và ngày đến hạn.", style: .secondary)
                        } else if let dueAt = statement.paymentDueAt {
                            MPText("Hạn thanh toán: \(MPFormat.shortDate(dueAt, timeZone: timeZone))", style: .secondary)
                        }
                        MPText("Giao dịch tín dụng", style: .title)
                            .accessibilityIdentifier("wallet-detail-credit-transactions")
                        transactionCard(statement.items)
                    }
                } else if wallet.type != "goal" {
                    MPSurfaceCard(style: .grouped) {
                        MPGroupedRow {
                            MPMetricGrid(items: [
                                MPMetricItem(title: "Tiền vào", value: MPFormat.money(totalIncome, masked: masked)),
                                MPMetricItem(title: "Tiền ra", value: MPFormat.money(totalExpense, masked: masked))
                            ])
                        }
                    }
                    .accessibilityIdentifier("wallet-detail-summary")
                }
                if wallet.type != "credit" {
                    MPSectionHeader(title: "Tất cả các giao dịch")
                        .accessibilityIdentifier("wallet-detail-all-transactions")
                    if groupedTransactions.isEmpty {
                        MPSurfaceCard(style: .grouped) {
                            MPGroupedRow {
                                MPEmptyView(title: "Chưa có giao dịch", detail: "Các giao dịch của ví sẽ xuất hiện ở đây.")
                            }
                        }
                    } else {
                        ForEach(groupedTransactions, id: \.0) { month, rows in
                            walletTransactionGroup(month: month, rows: rows)
                        }
                    }
                    if !detailsReady, !loading, error == nil {
                        MPStatusMessage(text: "Chưa tải được danh mục giao dịch.", tone: .danger)
                    }
                }
                if MPLoadingPresentationPolicy.showsBlockingLoader(isLoading: loading, hasContent: detailsReady) {
                    MPLoadingView(label: "Đang tải chi tiết...")
                } else if MPLoadingPresentationPolicy.showsInlineProgress(isLoading: loading, hasContent: detailsReady) {
                    MPInlineRefreshProgress(label: "Đang cập nhật chi tiết...")
                }
                if let error { MPErrorView(title: "Không tải được chi tiết ví", detail: error) { Task { await load() } } }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        // Keep the wallet CTA pinned outside the scrollable ledger. The shell
        // owns navigation clearance for this bounded route viewport.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if detailsReady {
                MPButton("Thêm giao dịch") { editTarget = nil; editorPresented = true }
                    .accessibilityIdentifier("wallet-detail-add-transaction")
                    .padding(.horizontal, MPMetrics.pagePadding)
                    .padding(.vertical, MPMetrics.sectionSpacing)
                    .background(MPColor.canvas)
            }
        }
        .task { await load() }
            .mpConfirmDialog(
            isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }),
            title: deleteTarget?.transferID == nil ? "Xóa giao dịch?" : "Xóa cả cặp chuyển ví?",
            message: deleteTarget?.transferID == nil
                ? "Hành động này không thể hoàn tác."
                : "Cả hai dòng của cặp chuyển ví sẽ bị xóa.",
            confirmTitle: "Xóa"
        ) {
            if let target = deleteTarget {
                Task {
                    if target.transferID != nil {
                        await deleteTransfer(target)
                    } else {
                        await deleteTransaction(target)
                    }
                }
            }
            deleteTarget = nil
            }
        }
    }

    @ViewBuilder
    private var goalLedgerContent: some View {
        ScrollView {
            VStack(spacing: MPMetrics.sectionSpacing) {
                goalLedgerHeader
                pendingQueue
                if searchPresented {
                    MPTextField(title: "Tìm kiếm giao dịch", text: $searchQuery, placeholder: "Tên danh mục hoặc ghi chú")
                        .accessibilityIdentifier("wallet-detail-goal-search")
                }
                MPSavingsBalanceBlock(balance: wallet.currentBalance, masked: masked)
                MPSectionHeader(title: "Tất cả các giao dịch")
                    .accessibilityIdentifier("wallet-detail-all-transactions")
                MPSavingsProgressBlock(
                    progress: MPFormat.savingsProgress(balance: wallet.currentBalance, target: wallet.targetAmount ?? 0),
                    deadlineLabel: goalDeadlineLabel,
                    masked: masked
                )
                .accessibilityIdentifier("wallet-detail-goal-progress")
                goalSavingsAdvice
                if let onOpenReports {
                    MPTextLinkButton("Xem báo cáo cho giai đoạn này") {
                        reportScopeSetter?(ReportScopeRequest(month: nil, walletID: wallet.id))
                        onOpenReports()
                    }
                        .accessibilityIdentifier("wallet-detail-goal-report")
                }
                goalLedgerGroups
            }
            .padding(MPMetrics.pagePadding)
            .padding(.bottom, MPMetrics.sectionSpacing)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        // Keep the goal CTA pinned outside the scrollable ledger; the shell
        // owns navigation clearance for this bounded route viewport.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            MPButton("Thêm giao dịch") { editTarget = nil; editorPresented = true }
                .accessibilityIdentifier("wallet-detail-add-transaction")
                .padding(.horizontal, MPMetrics.pagePadding)
                .padding(.vertical, MPMetrics.sectionSpacing)
                .background(MPColor.canvas)
        }
        .task { await load() }
        .mpInfoAlert(
            isPresented: $helpPresented,
            title: "Ví tiết kiệm",
            message: "Theo dõi số dư, tiến độ và các giao dịch đã dành cho mục tiêu này."
        )
        .mpConfirmDialog(
            isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }),
            title: deleteTarget?.transferID == nil ? "Xóa giao dịch?" : "Xóa cả cặp chuyển ví?",
            message: deleteTarget?.transferID == nil
                ? "Hành động này không thể hoàn tác."
                : "Cả hai dòng của cặp chuyển ví sẽ bị xóa.",
            confirmTitle: "Xóa"
        ) {
            if let target = deleteTarget {
                Task {
                    if target.transferID != nil {
                        await deleteTransfer(target)
                    } else {
                        await deleteTransaction(target)
                    }
                }
            }
            deleteTarget = nil
        }
    }

    private var goalLedgerHeader: some View {
        VStack(spacing: MPMetrics.sectionSpacing) {
            MPScreenHeader(title: "", leading: {
                MPHeaderIconButton(systemName: "questionmark", label: "Trợ giúp") { helpPresented = true }
            }, trailing: {
                HStack(spacing: 0) {
                    MPIconButton(systemName: "magnifyingglass", label: "Tìm kiếm") {
                        searchPresented.toggle()
                    }
                    MPOverflowMenu(label: "Tùy chọn ví", actions: [
                        MPOverflowAction(title: "Đồng bộ ví") { Task { await load() } },
                        MPOverflowAction(title: "Chọn ví khác") { onBack() }
                    ])
                }
            })
            MPWalletScopeSelector(
                wallets: wallets.filter { $0.type == "goal" },
                selectionID: Binding(
                    get: { wallet.id },
                    set: { selection in
                        onSelectWallet?(WalletSelectionPolicy.goalWalletID(for: selection, wallets: wallets))
                    }
                )
            )
            .accessibilityIdentifier("wallet-detail-goal-wallet-selector")
        }
    }

    private var goalSavingsAdvice: some View {
        let progress = MPFormat.savingsProgress(balance: wallet.currentBalance, target: wallet.targetAmount ?? 0)
        return Group {
            if progress.remaining > 0 {
                MPSurfaceCard(style: .grouped) {
                    MPGroupedRow {
                        HStack(alignment: .top, spacing: MPMetrics.sectionSpacing) {
                            MPIcon(systemName: "lightbulb", color: MPColor.ink)
                            MPText("Bạn nên tiết kiệm thêm \(MPFormat.money(progress.remaining, masked: masked)) nữa trong tháng này.", style: .body)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .accessibilityIdentifier("wallet-detail-goal-advice")
            }
        }
    }

    private var goalDeadlineLabel: String {
        guard let days = MPFormat.calendarDayDifference(to: wallet.targetDate, timeZone: timeZone) else {
            return "Chưa đặt ngày kết thúc"
        }
        if days < 0 { return "Đã qua hạn \(-days) ngày" }
        if days == 0 { return "Đến hạn hôm nay" }
        return "Còn \(days) ngày"
    }

    @ViewBuilder
    private var goalLedgerGroups: some View {
        if filteredGoalTransactions.isEmpty {
            MPSurfaceCard(style: .grouped) {
                MPGroupedRow {
                    MPEmptyView(title: "Chưa có giao dịch", detail: "Các giao dịch của ví sẽ xuất hiện ở đây.")
                }
            }
        } else {
            ForEach(groupedGoalTransactions, id: \.0) { month, rows in
                walletTransactionGroup(month: month, rows: rows)
            }
        }
    }

    @ViewBuilder
    private func transactionCard(_ rows: [TransactionModel]) -> some View {
        MPSurfaceCard(style: .grouped) {
            if rows.isEmpty {
                MPGroupedRow {
                    MPEmptyView(title: "Chưa có giao dịch", detail: "Các giao dịch của ví sẽ xuất hiện ở đây.")
                }
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                        if index > 0 { MPInsetDivider() }
                        MPGroupedRow { walletTransactionRow(row) }
                    }
                }
            }
        }
    }

    private func walletTransactionGroup(month: String, rows: [TransactionModel]) -> some View {
        MPSurfaceCard(style: .grouped) {
            VStack(spacing: 0) {
                MPGroupedRow {
                    HStack {
                        MPText(monthLabel(month), style: .title)
                            .accessibilityIdentifier("wallet-detail-ledger-\(month)")
                        Spacer()
                        MPText(
                            MPFormat.signedMoney(rows.reduce(0) { $0 + signedAmount($1) }, masked: masked),
                            style: .emphasis
                        )
                    }
                }
                ForEach(rows) { row in
                    MPInsetDivider()
                    MPGroupedRow { walletTransactionRow(row) }
                }
            }
        }
    }

    @ViewBuilder
    private func walletTransactionRow(_ row: TransactionModel) -> some View {
        let category = categories.first(where: { $0.id == row.categoryID })
        let content = MPTransactionRow(transaction: row, category: category, timeZone: timeZone, masked: masked)
        MPButton(style: .plain) {
            selectedTransaction = row
        } label: {
            content
        }
        // Expose the row as one actionable element with its persisted amount
        // in the semantic label. This keeps VoiceOver and UI automation
        // independent from SwiftUI's nested text aggregation.
        .accessibilityIdentifier("wallet-transaction-\(row.id)")
        .accessibilityLabel("\(content.title), \(content.subtitle), \(content.amount)")
    }

    private var walletTransactions: [TransactionModel] {
        WalletDetailTransactionPolicy.rows(transactions, walletID: wallet.id)
    }
    private var filteredGoalTransactions: [TransactionModel] {
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return walletTransactions }
        return walletTransactions.filter { row in
            let category = categories.first(where: { $0.id == row.categoryID })?.name ?? ""
            return category.localizedCaseInsensitiveContains(query)
                || (row.note ?? "").localizedCaseInsensitiveContains(query)
                || row.type.localizedCaseInsensitiveContains(query)
        }
    }
    private var totalIncome: Int64 { walletTransactions.filter { $0.type == "income" }.reduce(0) { $0 + $1.amount } }
    private var totalExpense: Int64 { walletTransactions.filter { $0.type == "expense" }.reduce(0) { $0 + $1.amount } }
    private var groupedTransactions: [(String, [TransactionModel])] {
        let grouped = Dictionary(grouping: walletTransactions) { row in
            MPFormat.accountMonth(of: row.occurredAt, timeZone: timeZone) ?? "unknown"
        }
        return grouped.map { ($0.key, $0.value.sorted { $0.occurredAt > $1.occurredAt }) }.sorted { $0.0 > $1.0 }
    }
    private var groupedGoalTransactions: [(String, [TransactionModel])] {
        let grouped = Dictionary(grouping: filteredGoalTransactions) { row in
            MPFormat.accountMonth(of: row.occurredAt, timeZone: timeZone) ?? "unknown"
        }
        return grouped.map { ($0.key, $0.value.sorted { $0.occurredAt > $1.occurredAt }) }.sorted { $0.0 > $1.0 }
    }

    private func monthLabel(_ value: String) -> String {
        MPFormat.monthLabel(value)
    }

    private func signedAmount(_ row: TransactionModel) -> Int64 {
        WalletDetailTransactionPolicy.signedAmount(row)
    }

    private func deleteTransaction(_ transaction: TransactionModel) async {
        let previous = transactions
        transactions.removeAll { $0.id == transaction.id }
        do {
            if try await queueRemoval(.delete, rows: [transaction], targetID: transaction.id) { return }
            try await api.deleteTransaction(id: transaction.id)
            await load()
        } catch {
            transactions = previous
            self.error = "Không thể xóa giao dịch."
        }
    }

    private func deleteTransfer(_ transaction: TransactionModel) async {
        guard let transferID = transaction.transferID else { return }
        let previous = transactions
        let pair = transactions.filter { $0.transferID == transferID }
        transactions.removeAll { $0.transferID == transferID }
        do {
            // A wallet's own ledger holds one side of the pair; the receipt must cover both.
            if let financialQueue, financialQueue.canQueue(.transferDelete), !pair.isEmpty,
               try await queueRemoval(.transferDelete, rows: pair, targetID: transferID) { return }
            try await api.deleteTransfer(id: transferID)
            await load()
        } catch {
            transactions = previous
            self.error = "Không thể xóa cặp giao dịch chuyển ví."
        }
    }

    private func queueRemoval(_ kind: LedgerChange.Kind, rows: [TransactionModel], targetID: String) async throws -> Bool {
        guard let financialQueue, financialQueue.canQueue(kind), !rows.contains(where: TransactionsViewModel.isLocalOnlyRow) else { return false }
        let change = LedgerChange(kind: kind, targetID: targetID, rows: rows, expectedVersion: LedgerChange.version(of: rows))
        _ = try await financialQueue.submit(.change(change), key: UUID())
        return true
    }

    private func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        if !detailsReady { await APIClient.paintFromDevice { try await fetchDetail() } }
        do {
            try await fetchDetail()
            error = nil
        } catch {
            self.error = "Vui lòng thử lại."
        }
    }

    private func fetchDetail() async throws {
            async let walletResult = api.wallets()
            if wallet.type == "credit" {
                statement = try await api.creditStatement(walletID: wallet.id)
            } else {
                async let transactionResult = api.transactions()
                async let categoryResult = api.categories()
                transactions = try await transactionResult
                categories = try await categoryResult
            }
            if let refreshedWallets = try? await walletResult {
                wallets = refreshedWallets
                if let refreshed = refreshedWallets.first(where: { $0.id == wallet.id }) {
                    wallet = refreshed
                }
            }
            detailsReady = wallet.type == "credit" || !categories.isEmpty
            if wallet.type != "credit", let financialQueue {
                // Reads started now: anything unconfirmed is shown on top of them.
                let projection = LedgerProjection(base: transactions, intents: financialQueue.overlay(since: financialQueue.ackSequence), ownerID: financialQueue.boundOwnerID)
                transactions = projection.rows.sorted { $0.occurredAt > $1.occurredAt }
                wallet = projection.wallets([wallet]).first ?? wallet
            }
    }
}

struct WalletEditorView: View {
    @Environment(\.mpBackgroundWrites) private var writes
    let api: FinanceAPI
    let wallet: WalletModel?
    let timezone: String
    let onDelete: (() -> Void)?
    let onSaved: () -> Void
    let onCancel: () -> Void
    @State private var name: String
    @State private var type: String
    @State private var openingBalance: String
    @State private var targetAmount: String
    @State private var targetDate = Date()
    @State private var targetDateEnabled: String
    @State private var creditLimit: String
    @State private var lastStatementBalance: String
    @State private var statementDay: String
    @State private var paymentDueDay: String
    @State private var description: String
    @State private var isInTotal: String
    @State private var goalNotificationsEnabled: Bool
    @State private var saving = false
    @State private var errorMessage: String?

    init(api: FinanceAPI, wallet: WalletModel?, timezone: String = TimeZone.current.identifier, onDelete: (() -> Void)? = nil, onSaved: @escaping () -> Void, onCancel: @escaping () -> Void) {
        self.api = api
        self.wallet = wallet
        self.timezone = timezone
        self.onDelete = onDelete
        self.onSaved = onSaved
        self.onCancel = onCancel
        _name = State(initialValue: wallet?.name ?? "")
        _type = State(initialValue: wallet?.type ?? "basic")
        _openingBalance = State(initialValue: wallet.map { String($0.openingBalance) } ?? "")
        _targetAmount = State(initialValue: wallet?.targetAmount.map(String.init) ?? "")
        _targetDate = State(initialValue: MPFormat.parseCalendarDate(wallet?.targetDate, timeZone: TimeZone(identifier: timezone) ?? .current) ?? Date())
        _targetDateEnabled = State(initialValue: wallet?.targetDate == nil ? "Không" : "Có")
        _creditLimit = State(initialValue: wallet?.creditLimit.map(String.init) ?? "")
        _lastStatementBalance = State(initialValue: wallet?.lastStatementBalance.map(String.init) ?? "")
        _statementDay = State(initialValue: wallet?.statementDay.map(String.init) ?? "")
        _paymentDueDay = State(initialValue: wallet?.paymentDueDay.map(String.init) ?? "")
        _description = State(initialValue: wallet?.description ?? "")
        _isInTotal = State(initialValue: wallet?.isInTotal == false ? "Không" : "Có")
        _goalNotificationsEnabled = State(initialValue: wallet?.goalNotificationsEnabled ?? false)
    }

    var body: some View {
        MPEditorScaffold(
            title: wallet == nil ? "Thêm ví" : "Sửa ví",
            isBusy: saving,
            onCancel: onCancel
        ) {
            walletIdentityFields
            walletSpecializedFields
            walletSettingsFields
            if let errorMessage { MPStatusMessage(text: errorMessage, tone: .danger) }
        } footer: {
            if wallet != nil, let onDelete {
                MPButton("Xóa ví", style: .destructive, action: onDelete)
                    .accessibilityIdentifier("wallet-editor-delete")
            }
            MPButton("Lưu", isLoading: saving) {
                Task { await save() }
            }
            .accessibilityIdentifier("wallet-editor-save")
            // Keep the established route-test labels while the visible
            // control follows the Stitch copy.
            .accessibilityLabel(wallet == nil ? "Tạo ví" : "Lưu thay đổi")
        }
        .environment(\.timeZone, TimeZone(identifier: timezone) ?? .current)
        .accessibilityIdentifier("wallet-editor-header")
    }

    private var walletIdentityFields: some View {
        MPSurfaceCard(style: .grouped) {
            VStack(spacing: 0) {
                MPGroupedRow {
                    MPTextField(title: "Tên ví", text: $name, placeholder: "Ví tiền mặt", accessibilityIdentifier: "wallet-editor-name")
                }
                MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                if wallet == nil {
                    MPGroupedRow {
                        MPWalletSelector(title: "Loại ví", options: ["basic", "goal", "credit"], selection: $type)
                            .accessibilityIdentifier("wallet-editor-type")
                    }
                    MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                    MPGroupedRow {
                        MPAmountField(title: "Số dư ban đầu", text: $openingBalance)
                            .accessibilityIdentifier("wallet-editor-opening-balance")
                    }
                } else {
                    MPGroupedRow {
                        VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                            MPText("Loại ví: \(type)", style: .secondary)
                            MPText("Số dư ban đầu: \(MPFormat.money(wallet?.openingBalance ?? 0))", style: .secondary)
                        }
                        .accessibilityIdentifier("wallet-editor-type-readonly")
                    }
                }
            }
        }
    }

    private static let dayOfMonthOptions = [MPSelectionOption(id: "", label: "Không đặt")]
        + (1...31).map { MPSelectionOption(id: String($0), label: "Ngày \($0)") }

    @ViewBuilder
    private var walletSpecializedFields: some View {
        if type == "goal" {
            MPSurfaceCard(style: .grouped) {
                VStack(spacing: 0) {
                    MPGroupedRow {
                        MPAmountField(title: "Mục tiêu", text: $targetAmount)
                            .accessibilityIdentifier("wallet-editor-target")
                    }
                    MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                    MPGroupedRow {
                        MPWalletSelector(title: "Có ngày mục tiêu", options: ["Có", "Không"], selection: $targetDateEnabled)
                    }
                    if targetDateEnabled == "Có" {
                        MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                        MPGroupedRow { MPDateField(title: "Ngày mục tiêu", date: $targetDate, timeZone: timezone) }
                    }
                }
            }
        } else if type == "credit" {
            MPSurfaceCard(style: .grouped) {
                VStack(spacing: 0) {
                    MPGroupedRow { MPAmountField(title: "Hạn mức tín dụng", text: $creditLimit) }
                    MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                    MPGroupedRow { MPAmountField(title: "Dư nợ sao kê", text: $lastStatementBalance) }
                    MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                    MPGroupedRow { MPOptionSelector(title: "Ngày sao kê", options: Self.dayOfMonthOptions, selectionID: $statementDay, emptyLabel: "Không đặt", iconName: "calendar", accessibilityIdentifier: "wallet-editor-statement-day") }
                    MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                    MPGroupedRow { MPOptionSelector(title: "Ngày thanh toán", options: Self.dayOfMonthOptions, selectionID: $paymentDueDay, emptyLabel: "Không đặt", iconName: "calendar", accessibilityIdentifier: "wallet-editor-payment-day") }
                }
            }
        }
    }

    private var walletSettingsFields: some View {
        MPSurfaceCard(style: .grouped) {
            VStack(spacing: 0) {
                if type == "goal" {
                    MPGroupedRow {
                        VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                            MPBooleanSelector(title: "Bật thông báo tiến độ", value: $goalNotificationsEnabled)
                            MPText("Thông báo trong ứng dụng sẽ xuất hiện khi có sự kiện phù hợp.", style: .secondary)
                        }
                    }
                    MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                }
                MPGroupedRow {
                    MPCheckboxRow(title: "Không tính vào tổng", isSelected: isInTotal == "Không", accessibilityIdentifier: "wallet-editor-exclude-total") {
                        isInTotal = isInTotal == "Không" ? "Có" : "Không"
                    }
                }
                MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding)
                MPGroupedRow {
                    MPTextField(title: "Mô tả", text: $description, placeholder: "Không bắt buộc", accessibilityIdentifier: "wallet-editor-description")
                }
            }
        }
    }

    private func save() async {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            errorMessage = "Tên ví không được để trống."
            return
        }
        let trimmedTarget = targetAmount.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedCreditLimit = creditLimit.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedStatementBalance = lastStatementBalance.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedStatementDay = statementDay.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedPaymentDueDay = paymentDueDay.trimmingCharacters(in: .whitespacesAndNewlines)
        let parsedOpeningBalance = MPFormat.parseNonNegativeInteger(openingBalance, allowingEmpty: true)
        let parsedTarget = MPFormat.parseNonNegativeInteger(trimmedTarget)
        let parsedCreditLimit = MPFormat.parseNonNegativeInteger(trimmedCreditLimit)
        let parsedStatementBalance = MPFormat.parseNonNegativeInteger(trimmedStatementBalance)
        let parsedStatementDay = trimmedStatementDay.isEmpty ? nil : MPFormat.parseNonNegativeInteger(trimmedStatementDay).flatMap(Int.init(exactly:))
        let parsedPaymentDueDay = trimmedPaymentDueDay.isEmpty ? nil : MPFormat.parseNonNegativeInteger(trimmedPaymentDueDay).flatMap(Int.init(exactly:))
        if wallet == nil, parsedOpeningBalance == nil {
            errorMessage = "Số dư ban đầu phải là số nguyên không âm."
            return
        }
        if (!trimmedTarget.isEmpty && parsedTarget == nil) || (!trimmedCreditLimit.isEmpty && parsedCreditLimit == nil) || (!trimmedStatementBalance.isEmpty && parsedStatementBalance == nil) || (!trimmedStatementDay.isEmpty && parsedStatementDay == nil) || (!trimmedPaymentDueDay.isEmpty && parsedPaymentDueDay == nil) {
            errorMessage = "Các số tiền và ngày thanh toán phải là giá trị hợp lệ."
            return
        }
        if type == "goal", (parsedTarget ?? 0) <= 0 { errorMessage = "Mục tiêu phải lớn hơn 0."; return }
        if type == "credit", (parsedCreditLimit ?? 0) <= 0 { errorMessage = "Hạn mức tín dụng phải lớn hơn 0."; return }
        if type == "credit", (parsedStatementBalance ?? 0) < 0 { errorMessage = "Dư nợ sao kê không được âm."; return }
        if type == "credit", [parsedStatementDay, parsedPaymentDueDay].compactMap({ $0 }).contains(where: { $0 < 1 || $0 > 31 }) { errorMessage = "Ngày sao kê và ngày đến hạn phải từ 1 đến 31."; return }
        saving = true
        defer { saving = false }
        let trimmedDescription = description.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = WalletModelInput(name: name.trimmingCharacters(in: .whitespacesAndNewlines), type: wallet?.type ?? type, openingBalance: wallet?.openingBalance ?? (parsedOpeningBalance ?? 0), isInTotal: isInTotal == "Có", description: trimmedDescription.isEmpty ? nil : trimmedDescription, targetAmount: type == "goal" ? parsedTarget : nil, targetDate: type == "goal" && targetDateEnabled == "Có" ? MPFormat.calendarDateString(targetDate, timeZone: TimeZone(identifier: timezone) ?? .current) : nil, creditLimit: type == "credit" ? parsedCreditLimit : nil, lastStatementBalance: type == "credit" ? parsedStatementBalance : nil, statementDay: type == "credit" ? parsedStatementDay : nil, paymentDueDay: type == "credit" ? parsedPaymentDueDay : nil, goalNotificationsEnabled: type == "goal" ? goalNotificationsEnabled : false)
        let walletID = wallet?.id, api = api, done = onSaved
        writes.submit(failure: "Không thể lưu ví. Kiểm tra thông tin và thử lại.", request: { if let walletID { _ = try await api.updateWallet(id: walletID, input: input) } else { _ = try await api.createWallet(input) } }, onSuccess: { done() })
        onCancel()
    }
}

/// A wallet that still holds transactions cannot be deleted; say so instead of failing vaguely.
enum WalletDeleteFailure {
    static let confirmMessage = "Chỉ xóa được ví không còn giao dịch. Ngân sách, lịch định kỳ và phạm vi nhóm của ví sẽ bị xóa cùng."

    static func message(for error: Error) -> String {
        if case APIError.problem(let problem) = error {
            if problem.code == "WALLET_NOT_EMPTY", let detail = problem.detail, !detail.isEmpty { return detail }
            if problem.code == "WALLET_IN_USE", let detail = problem.detail, !detail.isEmpty { return detail }
        }
        if case APIError.transport = error { return "Không có kết nối nên chưa xóa được ví." }
        return "Không thể xóa ví. Hãy thử lại."
    }
}

