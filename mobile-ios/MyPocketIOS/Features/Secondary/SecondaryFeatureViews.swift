import SwiftUI
import Combine

struct SecondaryEditorDraftSession: Equatable {
    private(set) var itemID: String?
    private(set) var scopeID: String?
    private(set) var isPresented = false

    mutating func begin(itemID: String, scopeID: String) -> Bool {
        let shouldHydrate = self.itemID != itemID || self.scopeID != scopeID
        self.itemID = itemID
        self.scopeID = scopeID
        isPresented = true
        return shouldHydrate
    }

    mutating func cancel() {
        isPresented = false
    }

    mutating func complete() {
        itemID = nil
        scopeID = nil
        isPresented = false
    }
}

enum BudgetReferencePresentation {
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let summaryAccessibilityKey = "budgets"
}

enum BudgetPresentation {
    static func actionTitle(ended: Bool) -> String { ended ? "Xem / Xóa" : "Sửa" }
    static func isReadOnly(ended: Bool) -> Bool { ended }
}

struct BudgetsView: View {
    @Environment(\.mpBackgroundWrites) private var writes
    let api: FinanceAPI
    let onBack: () -> Void
    let masked: Bool
    var ownerID: String? = nil
    /// False when budgets are a root tab with nothing to go back to.
    var showsBack = true
    @State private var summary: BudgetSummaryModel?
    @State private var loading = false
    @State private var error: String?
    @State private var saving = false
    @State private var name = ""
    @State private var limit = ""
    @State private var startDate = Date()
    @State private var endDate = Date()
    @State private var wallets: [WalletModel] = []
    @State private var categories: [CategoryModel] = []
    @State private var walletScopeID = "__all__"
    @State private var categoryScopeID = "__all__"
    @State private var categoryPickerPresented = false
    @State private var showEditor = false
    @State private var editTarget: BudgetModel?
    @State private var deleteTarget: BudgetModel?
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var series: [BudgetSeriesModel] = []
    @State private var seriesError: String?
    @State private var seriesTarget: BudgetSeriesModel?
    @State private var stopTarget: BudgetSeriesModel?
    @State private var reportTarget: BudgetModel?
    @State private var recurring = false
    @State private var cadenceID = BudgetCadence.monthly.rawValue
    @State private var carryover = false
    @State private var mutationKey = UUID().uuidString
    @State private var mutationPayload: Data?
    @State private var stopKey = UUID().uuidString
    @State private var stopMutationIdentity: String?

    var body: some View {
        Group {
            if let reportTarget {
                BudgetReportView(api: api, budget: reportTarget, ownerID: ownerID, masked: masked, onBack: { self.reportTarget = nil })
            } else if showEditor { editorContent } else { listContent }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await load() }
        .mpConfirmDialog(isPresented: Binding(get: { stopTarget != nil }, set: { if !$0 && !saving { stopTarget = nil } }), title: "Dừng chu kỳ ngân sách?", message: "Không tạo kỳ mới. Các kỳ và giao dịch hiện có được giữ lại.", confirmTitle: "Dừng") {
            if let target = stopTarget {
                let key = stopKey
                Task { await stopSeries(target, idempotencyKey: key) }
            }
        }
        .mpConfirmDialog(isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }), title: "Xóa ngân sách?", message: "Các giao dịch không bị xóa.", confirmTitle: "Xóa") {
            if let target = deleteTarget {
                let previous = summary
                summary?.items.removeAll { $0.id == target.id }
                Task { do { try await api.deleteBudget(id: target.id); await load() } catch { summary = previous; self.error = "Không thể xóa ngân sách." } }
            }
            deleteTarget = nil
        }
        .mpFormBottomSheet(
            isPresented: $categoryPickerPresented,
            title: "Chọn danh mục",
            accessibilityIdentifier: "budget-category-picker-sheet",
            onClose: { categoryPickerPresented = false },
            fields: {
                MPCategoryPicker(
                    categories: categories,
                    kind: "expense",
                    selectableIDs: nil,
                    selectedID: categoryScopeID,
                    clearLabel: "Tất cả danh mục",
                    clearID: "__all__",
                    onSelect: { categoryScopeID = $0; categoryPickerPresented = false }
                )
            },
            footer: {
                MPButton("Đóng", style: .secondary) { categoryPickerPresented = false }
            }
        )
    }

    private var listContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BudgetReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Ngân sách", leading: { if showsBack { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) } }, trailing: {
                    MPButton(BudgetReferenceCopy.addAction, style: .secondary, fullWidth: false) { beginCreating() }
                        .accessibilityIdentifier(BudgetReferenceCopy.addActionAccessibilityID)
                        .disabled(saving || loading)
                })
                MPButton("Cập nhật ngân sách", style: .secondary, isLoading: loading) { Task { await load() } }
                    .disabled(saving)
                if loading && summary == nil { MPLoadingView(label: "Đang tải ngân sách...") }
                else if let error, summary == nil { MPErrorView(title: "Không tải được ngân sách", detail: error) { Task { await load() } } }
                else if let summary {
                    if BudgetReferenceCopy.shouldShowSummary(itemCount: summary.items.count) {
                        MPFinanceSummaryCard(
                            title: "Tổng quan ngân sách",
                            primaryLabel: "Còn lại",
                            primaryValue: MPFormat.money(summary.limitAmount - summary.spent),
                            primaryTone: summary.spent > summary.limitAmount ? .expense : .neutral,
                            masked: masked,
                            accessibilityKey: BudgetReferencePresentation.summaryAccessibilityKey
                        ) {
                            MPBudgetGauge(
                                value: MPFinanceSummaryMath.percentage(numerator: summary.spent, denominator: summary.limitAmount),
                                label: "Đã dùng \(MPFormat.money(summary.spent, masked: masked)) / \(MPFormat.money(summary.limitAmount, masked: masked))"
                            )
                        } content: {
                            MPMetricGrid(items: [
                                MPMetricItem(title: "Ngân sách", value: MPFormat.money(summary.limitAmount), masked: masked),
                                MPMetricItem(title: "Đã chi", value: MPFormat.money(summary.spent), masked: masked),
                                MPMetricItem(title: "Còn lại", value: MPFormat.money(summary.limitAmount - summary.spent), masked: masked)
                            ], masked: false)
                        }
                    }
                    if let error { MPStatusMessage(text: error, tone: .danger) }
                    if summary.items.isEmpty { MPEmptyView(title: "Chưa có ngân sách", detail: "Tạo ngân sách theo ví hoặc danh mục.") }
                    ForEach(summary.items) { budget in
                        MPFinanceCard {
                                MPText(budget.name)
                                MPProgressBar(progress: Double(budget.spent) / Double(max(1, budget.displayLimitAmount)), label: "\(MPFormat.money(budget.spent, masked: masked)) / \(MPFormat.money(budget.displayLimitAmount, masked: masked))")
                                if budget.isSeriesManaged {
                                    MPText("Gốc \(MPFormat.money(budget.baseLimitAmount ?? budget.limitAmount, masked: masked)) + chuyển dư \(budget.carryoverAmount.map { MPFormat.money($0, masked: masked) } ?? "Chưa khả dụng")", style: .secondary)
                                }
                                MPText("\(budget.startDate) → \(budget.endDate) · \(MPBudgetCopy.timing(ended: budget.ended, startDate: budget.startDate, today: MPFormat.todayISO(timeZone: TimeZone(identifier: accountTimezone) ?? .current), daysRemaining: budget.daysRemaining))", style: .secondary)
                                if !budget.ended {
                                    MPText(MPBudgetCopy.dailySuggestion(limit: budget.displayLimitAmount, spent: budget.spent, daysRemaining: budget.daysRemaining, masked: masked), style: .secondary)
                                }
                                if let threshold = MPBudgetCopy.threshold(spent: budget.spent, limit: budget.displayLimitAmount) {
                                    MPStatusBadge(text: threshold.text, tone: threshold.tone == .danger ? .danger : .muted)
                                }
                                MPButton("Báo cáo / Dự báo", style: .secondary) { reportTarget = budget }
                                    .accessibilityIdentifier("budget-report-\(budget.id)")
                                if !budget.isSeriesManaged { HStack {
                                    MPButton(BudgetPresentation.actionTitle(ended: budget.ended), style: .secondary) { beginEditing(budget) }
                                        .accessibilityIdentifier(budget.ended ? "budget-preview-\(budget.id)" : "budget-edit-\(budget.id)")
                                    MPButton("Xóa", style: .destructive) { deleteTarget = budget }
                                        .accessibilityIdentifier("budget-delete-\(budget.id)")
                                } }
                                else if let item = series.first(where: { $0.id == budget.seriesID }), item.active {
                                    MPButton("Sửa chu kỳ", style: .secondary) { beginEditingSeries(item) }
                                } else {
                                    MPText("Kỳ được quản lý bởi chu kỳ; không sửa hoặc xóa riêng.", style: .secondary)
                                }
                        }
                    }
                    if let seriesError {
                        MPStatusMessage(text: seriesError, tone: .danger)
                        MPButton("Tải lại chu kỳ", style: .secondary) { Task { await loadSeries() } }
                    }
                    ForEach(series) { item in
                        MPFinanceCard {
                                MPText(item.currentConfig.name, style: .emphasis)
                                MPText("\(item.cadence.label) · Từ \(item.startDate) · \(item.active ? "Đang lặp" : "Đã dừng")", style: .secondary)
                                MPMetric(title: "Giới hạn mỗi kỳ", value: MPFormat.money(item.currentConfig.limitAmount, masked: masked))
                                MPText(item.currentConfig.carryoverEnabled ? "Chuyển dư dương sang kỳ sau" : "Không chuyển dư", style: .secondary)
                                if let pending = item.pendingConfig {
                                    MPText("Thay đổi từ \(pending.effectiveStartDate): \(pending.name) · \(MPFormat.money(pending.limitAmount, masked: masked))", style: .secondary)
                                }
                                if let failure = item.generationError { MPStatusMessage(text: "Không tạo được kỳ: \(failure)", tone: .danger) }
                                if item.active {
                                    HStack {
                                        MPButton("Sửa chu kỳ", style: .secondary) { beginEditingSeries(item) }
                                        MPButton("Dừng chu kỳ", style: .destructive) {
                                            let identity = "\(item.id):\(item.version)"
                                            if stopMutationIdentity != identity { stopKey = UUID().uuidString; stopMutationIdentity = identity }
                                            stopTarget = item
                                        }
                                    }
                                    .disabled(saving)
                                }
                        }
                    }
                }

            }
            .padding(MPMetrics.pagePadding)
        }
    }

    private var editorContent: some View {
        MPEditorScaffold(title: seriesTarget != nil ? "Sửa chu kỳ ngân sách" : editTarget.map { $0.ended ? "Xem ngân sách" : "Sửa ngân sách" } ?? "Tạo ngân sách", isBusy: saving, onCancel: { showEditor = false }) {
            if let endedBudget = editTarget, endedBudget.ended {
                MPStatusMessage(text: "Ngân sách đã kết thúc; chỉ có thể xem hoặc xóa.", tone: .info)
                MPText(endedBudget.name, style: .emphasis)
                MPText("Giới hạn: \(MPFormat.money(endedBudget.limitAmount, masked: masked))", style: .secondary)
                MPText("Đã chi: \(MPFormat.money(endedBudget.spent, masked: masked))", style: .secondary)
                MPText("Thời gian: \(endedBudget.startDate) → \(endedBudget.endDate)", style: .secondary)
                MPText("Ví: \(walletName(for: endedBudget))", style: .secondary)
                MPText("Danh mục: \(categoryName(for: endedBudget))", style: .secondary)
            } else {
                MPTextField(title: "Tên", text: $name, placeholder: "Ăn uống tháng này")
                MPAmountField(title: "Giới hạn", text: $limit)
                if editTarget == nil && seriesTarget == nil {
                    MPCheckboxRow(title: "Tự lặp theo chu kỳ", isSelected: recurring, accessibilityIdentifier: "budget-recurring-toggle") { recurring.toggle() }
                }
                if recurring {
                    if let seriesTarget {
                        MPText("\(seriesTarget.cadence.label) · Áp dụng từ ranh giới kỳ tiếp theo. Các kỳ hiện có giữ cấu hình gốc.", style: .secondary)
                        if let pending = seriesTarget.pendingConfig { MPText("Thay đổi đang chờ từ \(pending.effectiveStartDate) sẽ được thay thế.", style: .secondary) }
                    } else {
                        MPOptionSelector(title: "Chu kỳ", options: BudgetCadence.allCases.map { MPSelectionOption(id: $0.rawValue, label: $0.label) }, selectionID: $cadenceID, emptyLabel: "Hàng tháng")
                        MPDateField(title: "Ngày trong kỳ bắt đầu", date: $startDate, timeZone: accountTimezone)
                        MPText("Bắt đầu trọn kỳ từ \(selectedCadence.canonicalStart(startDate, timeZone: TimeZone(identifier: accountTimezone) ?? .current)). Không chia nhỏ kỳ.", style: .secondary)
                    }
                    MPCheckboxRow(title: "Chuyển dư dương sang kỳ sau", isSelected: carryover, accessibilityIdentifier: "budget-carryover-toggle") { carryover.toggle() }
                    MPText("Chi vượt không trở thành nợ kỳ sau. Chỉnh giao dịch cũ có thể thay đổi số dư chuyển tiếp.", style: .secondary)
                } else {
                    MPDateField(title: "Ngày bắt đầu", date: $startDate, timeZone: accountTimezone)
                    MPDateField(title: "Ngày kết thúc", date: $endDate, timeZone: accountTimezone)
                }
                MPWalletField(title: "Phạm vi ví", wallets: wallets, selectionID: $walletScopeID, allOption: MPSelectionOption(id: "__all__", label: "Tất cả ví"), emptyLabel: "Tất cả ví")
                MPFormRow(
                    title: "Phạm vi danh mục",
                    iconName: "tag",
                    value: categoryScopeLabel,
                    accessibilityIdentifier: "budget-category-scope-row"
                ) { categoryPickerPresented = true }
            }
            if let error {
                MPStatusMessage(text: error, tone: .danger)
                if seriesTarget != nil {
                    MPButton("Hủy bản nháp và tải lại chu kỳ", style: .secondary) {
                        showEditor = false; seriesTarget = nil; mutationPayload = nil
                        Task { await load() }
                    }
                }
            }
        } footer: {
            if let endedBudget = editTarget, endedBudget.ended {
                MPButton("Xóa", style: .destructive) { deleteTarget = endedBudget; showEditor = false }
            } else {
                MPButton("Lưu", isLoading: saving) { Task { await create() } }
            }
        }
    }

    private func load() async {
        guard !loading else { return }
        let firstLoad = summary == nil
        loading = true; defer { loading = false }
        if firstLoad {
            await APIClient.paintFromDevice {
                summary = try await api.budgets(ownerID: ownerID)
                wallets = try await api.wallets(ownerID: ownerID).filter { $0.type != "credit" }
                categories = try await api.categories(ownerID: ownerID).filter { $0.kind == "expense" }
                series = try await api.budgetSeries(ownerID: ownerID).items
            }
        }
        do {
            async let summaryResult = api.budgets(ownerID: ownerID)
            async let walletResult = api.wallets(ownerID: ownerID)
            async let categoryResult = api.categories(ownerID: ownerID)
            async let profile = api.profile(ownerID: ownerID)
            summary = try await summaryResult
            wallets = (try await walletResult).filter { $0.type != "credit" }
            categories = (try await categoryResult).filter { $0.kind == "expense" }
            if let profile = try? await profile {
                accountTimezone = profile.timezone
                if firstLoad {
                    let currentMonth = MPFormat.currentMonth(timeZone: TimeZone(identifier: accountTimezone) ?? .current)
                    if let range = MPFormat.monthRange(month: currentMonth, timeZone: TimeZone(identifier: accountTimezone) ?? .current) {
                        let zone = TimeZone(identifier: accountTimezone) ?? .current
                        startDate = MPFormat.parseCalendarDate(range.start, timeZone: zone) ?? Date()
                        endDate = MPFormat.parseCalendarDate(range.end, timeZone: zone) ?? Date()
                    }
                }
            }
            self.error = nil
            await loadSeries()
        } catch { self.error = "Không thể tải ngân sách." }
    }

    private func create() async {
        guard !saving, editTarget?.ended != true else { return }
        guard let parsed = MPFormat.parsePositiveInteger(limit), !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { error = "Nhập tên và giới hạn hợp lệ."; return }
        guard recurring || startDate <= endDate else { error = "Khoảng thời gian ngân sách không hợp lệ."; return }
        let zone = TimeZone(identifier: accountTimezone) ?? .current
        let start = MPFormat.calendarDateString(startDate, timeZone: zone)
        let end = MPFormat.calendarDateString(endDate, timeZone: zone)
        saving = true; error = nil; defer { saving = false }
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let walletID = walletScopeID == "__all__" ? nil : walletScopeID
        let categoryID = categoryScopeID == "__all__" ? nil : categoryScopeID
        let request: () async throws -> Void
        if let seriesTarget {
            let input = BudgetSeriesUpdateInput(version: seriesTarget.version, name: cleanName, limitAmount: parsed, walletID: walletID, categoryID: categoryID, carryoverEnabled: carryover)
            guard let idem = try? key(for: input) else { error = "Không thể lưu ngân sách."; return }
            let id = seriesTarget.id, owner = ownerID, api = api
            request = { _ = try await api.updateBudgetSeries(id: id, input: input, idempotencyKey: idem, ownerID: owner) }
        } else if recurring {
            let input = BudgetSeriesCreateInput(name: cleanName, limitAmount: parsed, walletID: walletID, categoryID: categoryID, cadence: selectedCadence, startDate: selectedCadence.canonicalStart(startDate, timeZone: zone), carryoverEnabled: carryover)
            guard let idem = try? key(for: input) else { error = "Không thể lưu ngân sách."; return }
            let owner = ownerID, api = api
            request = { _ = try await api.createBudgetSeries(input, idempotencyKey: idem, ownerID: owner) }
        } else {
            let input = BudgetInputModel(name: cleanName, limitAmount: parsed, walletID: walletID, categoryID: categoryID, startDate: start, endDate: end)
            let targetID = editTarget?.id, api = api
            request = { if let targetID { _ = try await api.updateBudget(id: targetID, input: input) } else { _ = try await api.createBudget(input) } }
        }
        // Local-first: close the editor now, confirm in the background, reload on success.
        showEditor = false; self.editTarget = nil; seriesTarget = nil; recurring = false; carryover = false; mutationPayload = nil; name = ""; limit = ""; walletScopeID = "__all__"; categoryScopeID = "__all__"
        writes.submit(failure: "Không thể lưu ngân sách.", request: request, onSuccess: { Task { await load() } })
    }

    private func beginCreating() {
        if editTarget != nil || seriesTarget != nil {
            name = ""; limit = ""; walletScopeID = "__all__"; categoryScopeID = "__all__"
            let zone = TimeZone(identifier: accountTimezone) ?? .current
            if let range = MPFormat.monthRange(month: MPFormat.currentMonth(timeZone: zone), timeZone: zone) {
                startDate = MPFormat.parseCalendarDate(range.start, timeZone: zone) ?? Date()
                endDate = MPFormat.parseCalendarDate(range.end, timeZone: zone) ?? Date()
            }
        }
        if editTarget != nil || seriesTarget != nil { recurring = false; carryover = false; cadenceID = BudgetCadence.monthly.rawValue; mutationPayload = nil }
        editTarget = nil; seriesTarget = nil; error = nil; showEditor = true
    }

    private func beginEditing(_ budget: BudgetModel) {
        guard !budget.isSeriesManaged else { return }
        seriesTarget = nil; recurring = false; carryover = false
        if editTarget?.id == budget.id {
            editTarget = budget
            showEditor = true
            return
        }
        editTarget = budget
        name = budget.name
        limit = String(budget.limitAmount)
        let zone = TimeZone(identifier: accountTimezone) ?? .current
        startDate = MPFormat.parseCalendarDate(budget.startDate, timeZone: zone) ?? Date()
        endDate = MPFormat.parseCalendarDate(budget.endDate, timeZone: zone) ?? Date()
        walletScopeID = budget.walletID ?? "__all__"
        categoryScopeID = budget.categoryID ?? "__all__"
        showEditor = true
    }

    private func walletName(for budget: BudgetModel) -> String {
        guard let walletID = budget.walletID else { return "Tất cả ví" }
        return wallets.first(where: { $0.id == walletID })?.name ?? "Ví đã xóa"
    }

    private func categoryName(for budget: BudgetModel) -> String {
        guard let categoryID = budget.categoryID else { return "Tất cả danh mục" }
        return categories.first(where: { $0.id == categoryID })?.name ?? "Danh mục đã xóa"
    }

    private var categoryScopeLabel: String {
        guard categoryScopeID != "__all__" else { return "Tất cả danh mục" }
        return categories.first(where: { $0.id == categoryScopeID })?.name ?? "Chọn danh mục"
    }

    private var selectedCadence: BudgetCadence { BudgetCadence(rawValue: cadenceID) ?? .monthly }

    private func beginEditingSeries(_ item: BudgetSeriesModel) {
        guard item.active, !saving else { return }
        if seriesTarget?.id != item.id {
            let config = item.editableConfig
            name = config.name; limit = String(config.limitAmount)
            walletScopeID = config.walletID ?? "__all__"; categoryScopeID = config.categoryID ?? "__all__"
            carryover = config.carryoverEnabled; cadenceID = item.cadence.rawValue
            mutationPayload = nil
        }
        seriesTarget = item; editTarget = nil; recurring = true; error = nil; showEditor = true
    }

    private func key<T: Encodable>(for input: T) throws -> String {
        let encoder = JSONEncoder.mypocket
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(input)
        if data != mutationPayload { mutationKey = UUID().uuidString; mutationPayload = data }
        return mutationKey
    }

    private func loadSeries() async {
        do { series = try await api.budgetSeries(ownerID: ownerID).items; seriesError = nil }
        catch { seriesError = "Không tải được chu kỳ ngân sách. Ngân sách theo khoảng ngày vẫn khả dụng." }
    }

    private func stopSeries(_ target: BudgetSeriesModel, idempotencyKey: String) async {
        guard !saving else { return }
        saving = true; defer { saving = false }
        do {
            _ = try await api.stopBudgetSeries(id: target.id, version: target.version, idempotencyKey: idempotencyKey, ownerID: ownerID)
            stopTarget = nil; await load()
        } catch { self.error = (error as? APIError)?.userMessage ?? "Không thể dừng chu kỳ. Tải lại trước khi thử lại." }
    }
}

/// Stable composition contract for the Stitch reports screen.
enum ReportsReferenceSection: String, CaseIterable {
    case header
    case filter
    case summary
    case trend
    case breakdown
    case activity
    case insider

    static let stitchOrder: [ReportsReferenceSection] = [
        .header,
        .filter,
        .summary,
        .trend,
        .breakdown,
        .activity,
        .insider
    ]
}

enum ReportsReferenceCopy {
    static func summaryAction(month: String) -> String { month }
}

enum ReportsReferencePresentation {
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let summaryAccessibilityKey = "reports"

    static func sectionAccessibilityID(_ section: ReportsReferenceSection) -> String {
        "reports-section-\(section.rawValue)"
    }
}

enum ReportsOfflinePolicy {
    static func accepts(_ snapshot: FinancialSnapshot?, month: String) -> Bool {
        guard let snapshot,
              snapshot.monthSummary?.month == month,
              snapshot.insider?.month == month else { return false }
        return true
    }
}

enum ReportsPresentationPolicy {
    static func isComplete(summary: InsiderSummaryModel?, monthDetail: MonthSummaryModel?) -> Bool {
        summary != nil && monthDetail != nil
    }
}

enum ReportsMonthPolicy {
    static func isValid(_ value: String) -> Bool {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2,
              parts[0].count == 4,
              parts[1].count == 2,
              parts[0].allSatisfy(\.isNumber),
              parts[1].allSatisfy(\.isNumber),
              let year = Int(parts[0]),
              let month = Int(parts[1]) else { return false }
        return year > 0 && (1...12).contains(month)
    }
}

struct ReportsView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    let masked: Bool
    let ownerID: String?
    let snapshotCache: FinancialSnapshotCache?
    @State private var month = MPFormat.currentMonth
    @State private var summary: InsiderSummaryModel?
    @State private var monthDetail: MonthSummaryModel?
    @State private var loading = false
    @State private var error: String?
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var transactions: [TransactionModel] = []
    @State private var cachedAt: Date?
    @State private var showingSavings = false

    init(
        api: FinanceAPI,
        onBack: @escaping () -> Void,
        masked: Bool,
        ownerID: String? = nil,
        snapshotCache: FinancialSnapshotCache? = nil
    ) {
        self.api = api
        self.onBack = onBack
        self.masked = masked
        self.ownerID = ownerID
        self.snapshotCache = snapshotCache
    }

    var body: some View {
        Group {
        if showingSavings {
            SavingsReportsView(api: api, ownerID: ownerID, masked: masked, onBack: { showingSavings = false }, month: month)
        } else {
        ScrollView {
            VStack(alignment: .leading, spacing: ReportsReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Báo cáo", leading: {
                    MPButton(style: .plain, fullWidth: false, action: onBack) {
                        Label("Quay lại", systemImage: "chevron.left")
                    }
                    .accessibilityIdentifier("screen-back")
                }, trailing: { EmptyView() })
                MPButton("Báo cáo tiết kiệm", style: .secondary) { showingSavings = true }
                    .accessibilityIdentifier("reports-open-savings")
                MPFinanceCard {
                        MPTextField(title: "Tháng (YYYY-MM)", text: $month, accessibilityIdentifier: "reports-month")
                        MPButton("Xem báo cáo", isLoading: loading) { Task { await load() } }
                            .accessibilityIdentifier("reports-load-button")
                }
                .accessibilityIdentifier(ReportsReferencePresentation.sectionAccessibilityID(.filter))
                if let summary, ReportsPresentationPolicy.isComplete(summary: summary, monthDetail: monthDetail) {
                    if let cachedAt {
                        MPStatusMessage(text: "Bản lưu \(cachedAt.mpCachedStamp) · Chưa cập nhật từ máy chủ.", tone: .info)
                    }
                    MPFinanceSummaryCard(
                        title: "Tổng quan báo cáo",
                        context: ReportsReferenceCopy.summaryAction(month: month),
                        primaryLabel: "Chênh lệch",
                        primaryValue: MPFormat.signedMoney(summary.net),
                        primaryTone: summary.net < 0 ? .expense : .income,
                        masked: masked,
                        accessibilityKey: ReportsReferencePresentation.summaryAccessibilityKey
                    ) {
                            MPReportComparisonChart(income: summary.income, expense: summary.expense)
                    } content: {
                        MPMetricGrid(items: [
                            MPMetricItem(title: "Chi tiêu", value: MPFormat.money(summary.expense), masked: masked),
                            MPMetricItem(title: "Thu nhập", value: MPFormat.money(summary.income), masked: masked)
                        ], masked: false)
                    }
                    .accessibilityElement(children: .contain)
                    MPFinanceCard {
                        MPText("Xu hướng chi tiêu", style: .emphasis)
                        MPTrendChart(
                            points: MPTrendData.points(
                                transactions: transactions,
                                month: month,
                                timeZone: TimeZone(identifier: accountTimezone) ?? .current
                            ),
                            masked: masked
                        )
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier(ReportsReferencePresentation.sectionAccessibilityID(.trend))
                    MPFinanceCard {
                        MPText("Theo nhóm", style: .emphasis)
                        if let categories = monthDetail?.categories, !categories.isEmpty {
                            ForEach(categories, id: \.stableID) { item in
                                MPMetricRow(
                                    title: "\(item.name) · \(item.type == "income" ? "Thu" : "Chi") · \(item.count) giao dịch",
                                    value: MPFormat.money(item.amount),
                                    masked: masked,
                                    tone: item.type == "income" ? .income : .expense
                                )
                            }
                        } else {
                            MPText("Chưa có giao dịch được tính vào báo cáo.", style: .secondary)
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier(ReportsReferencePresentation.sectionAccessibilityID(.breakdown))
                    MPFinanceCard {
                        MPText("Hoạt động trong tháng", style: .emphasis)
                        MPText("\(monthDetail?.transactionCount ?? 0) giao dịch được tính vào báo cáo. Chuyển ví và điều chỉnh số dư không làm tăng thu/chi.", style: .secondary)
                        MPText("Số liệu được tính lại từ sổ giao dịch theo múi giờ tài khoản.", style: .secondary)
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier(ReportsReferencePresentation.sectionAccessibilityID(.activity))
                    MPReportsInsiderCard(value: summary, masked: masked)
                } else if let error { MPErrorView(title: "Không tải được báo cáo", detail: error) { Task { await load() } } }
                else { MPEmptyView(title: "Chọn tháng để xem báo cáo", detail: "Số liệu luôn được tính theo timezone tài khoản.") }
            }
            .padding(MPMetrics.pagePadding)
        }
        }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await load() }
    }

    private func load() async {
        guard !loading else { return }
        loading = true; defer { loading = false }
        error = nil
        cachedAt = nil
        do {
            if let profile = try? await api.profile() {
                accountTimezone = profile.timezone
                if summary == nil { month = MPFormat.currentMonth(timeZone: TimeZone(identifier: accountTimezone) ?? .current) }
            }
            month = month.trimmingCharacters(in: .whitespacesAndNewlines)
            guard ReportsMonthPolicy.isValid(month) else {
                summary = nil
                monthDetail = nil
                transactions = []
                error = "Nhập tháng theo định dạng YYYY-MM (tháng từ 01 đến 12)."
                return
            }
            // Never leave a previous month's totals visible under a new scope
            // while the three report reads are in flight or when one fails.
            summary = nil
            monthDetail = nil
            transactions = []
            async let insiderResult = api.insider(month: month, ownerID: ownerID)
            async let monthResult = api.monthSummary(month: month, ownerID: ownerID)
            async let transactionResult = api.transactions()
            let loadedSummary = try await insiderResult
            let loadedMonthDetail = try await monthResult
            // Trend data is part of the same verified read scope. If the
            // ledger read fails, do not persist a report with an empty/fake
            // trend; recover the exact cached month instead.
            let loadedTransactions = try await transactionResult
            guard ReportsPresentationPolicy.isComplete(summary: loadedSummary, monthDetail: loadedMonthDetail) else {
                throw APIError.decoding("Incomplete report payload")
            }
            summary = loadedSummary
            monthDetail = loadedMonthDetail
            transactions = loadedTransactions
            await persistSnapshot()
        } catch {
            await recoverFromSnapshot(error)
        }
    }

    private func recoverFromSnapshot(_ failure: Error) async {
        guard FinancialSnapshotCache.allowsFallback(failure), let ownerID, let snapshotCache else {
            summary = nil; monthDetail = nil; transactions = []; self.error = "Không thể tải báo cáo."
            return
        }
        do {
            guard let snapshot = try await snapshotCache.load(ownerID: ownerID),
                  ReportsOfflinePolicy.accepts(snapshot, month: month),
                  let cachedSummary = snapshot.insider,
                  let cachedMonth = snapshot.monthSummary else {
                throw OutboxStoreError.storageUnavailable
            }
            summary = cachedSummary
            monthDetail = cachedMonth
            transactions = snapshot.transactions
            accountTimezone = snapshot.timezone
            cachedAt = snapshot.fetchedAt
            error = nil
        } catch {
            summary = nil; monthDetail = nil; transactions = []; self.error = "Không thể tải báo cáo."
        }
    }

    private func persistSnapshot() async {
        guard let ownerID, let snapshotCache, let summary, let monthDetail else { return }
        do {
            let existing = try await snapshotCache.load(ownerID: ownerID)
            let base = existing ?? FinancialSnapshot(ownerID: ownerID, fetchedAt: Date(), transactions: transactions, wallets: [], categories: [], timezone: accountTimezone)
            try await snapshotCache.save(FinancialSnapshot(
                ownerID: ownerID,
                fetchedAt: Date(),
                transactions: transactions,
                wallets: base.wallets,
                categories: base.categories,
                timezone: accountTimezone,
                monthSummary: monthDetail,
                insider: summary
            ))
        } catch {
            // Online report data remains authoritative even if local storage is unavailable.
        }
    }
}

enum CategoriesReferencePresentation {
    static let surfaceStyle: MPSurfaceCardStyle = .grouped
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let editorSectionSpacing = MPMetrics.sectionSpacing
    static let editorFieldSpacing = MPMetrics.sectionSpacing
    static let editorActionSpacing = MPMetrics.sectionSpacing
    static let treeAccessibilityID = "category-tree"
}

struct CategoriesView: View {
    @Environment(\.mpBackgroundWrites) private var writes
    let api: FinanceAPI
    let onBack: () -> Void
    @State private var items: [CategoryModel] = []
    @State private var loading = false
    @State private var error: String?
    @State private var name = ""
    @State private var kind = "expense"
    @State private var listKind = "expense"
    @State private var showInactiveCategories = false
    @State private var walletScopeID = "__all__"
    @State private var searchText = ""
    @State private var adding = false
    @State private var saving = false
    @State private var editTarget: CategoryModel?
    @State private var deleteTarget: CategoryModel?
    @State private var wallets: [WalletModel] = []
    @State private var selectedWalletIDs: Set<String> = []
    @State private var parentID = ""
    @State private var iconKey = "tag"

    var body: some View {
        Group {
            if adding { categoryEditor }
            else { categoryList }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .task { await load() }
        .mpConfirmDialog(
            isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }),
            title: "Xóa danh mục?",
            message: "Danh mục con sẽ được xử lý theo chính sách máy chủ.",
            confirmTitle: "Xóa"
        ) {
            guard let target = deleteTarget, !saving else { return }
            saving = true
            Task {
                defer { saving = false }
                do {
                    try await api.deleteCategory(id: target.id)
                    cancelEditor()
                    await load()
                } catch {
                    self.error = "Không thể xóa danh mục."
                }
            }
            deleteTarget = nil
        }
    }

    private var categoryList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CategoriesReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Danh mục", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: {
                    MPIconButton(systemName: "plus", label: CategoriesReferenceCopy.addAction, action: beginCreating)
                        .accessibilityIdentifier(CategoriesReferenceCopy.addActionAccessibilityID)
                })
                // One compact filter group mirrors the reference category
                // route while keeping all selection primitives shared.
                MPSurfaceCard(style: CategoriesReferencePresentation.surfaceStyle) {
                    MPGroupedRow {
                    VStack(alignment: .leading, spacing: CategoriesReferencePresentation.sectionSpacing) {
                        MPSegmentedControl(
                            options: [
                                (id: "expense", title: "Khoản chi"),
                                (id: "income", title: "Khoản thu"),
                                (id: "debt", title: "Vay-Nợ")
                            ],
                            selection: $listKind,
                            accessibilityIdentifier: CategoriesReferenceCopy.kindFilterAccessibilityID
                        )
                        MPWalletScopeSelector(wallets: wallets, selectionID: $walletScopeID, allLabel: "Tất cả ví", accessibilityIdentifier: CategoriesReferenceCopy.walletFilterAccessibilityID)
                        MPTextField(
                            title: "Tìm danh mục",
                            text: $searchText,
                            placeholder: "Nhập tên danh mục",
                            accessibilityIdentifier: CategoriesReferenceCopy.searchAccessibilityID
                        )
                        MPButton(showInactiveCategories ? "Nhóm không hoạt động đang hiển thị" : "Hiển thị nhóm không hoạt động", systemName: showInactiveCategories ? "checkmark.circle.fill" : "circle", style: .secondary) {
                            showInactiveCategories.toggle()
                        }
                        .accessibilityIdentifier("category-show-inactive")
                    }
                    }
                }
                if loading && items.isEmpty { MPLoadingView(label: "Đang tải danh mục...") }
                else if let error, items.isEmpty { MPErrorView(title: "Không tải được danh mục", detail: error) { Task { await load() } } }
                else if categoryTreeItems.isEmpty {
                    MPText(
                        searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            ? "Chưa có danh mục phù hợp."
                            : "Không tìm thấy danh mục phù hợp.",
                        style: .secondary
                    ).accessibilityIdentifier("category-empty-filter-result")
                }
                else {
                    MPCategoryTree(items: categoryTreeItems, onSelect: selectCategory)
                        .accessibilityIdentifier(CategoriesReferencePresentation.treeAccessibilityID)
                }
            }
            .padding(MPMetrics.pagePadding)
        }
    }

    private var categoryEditor: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CategoriesReferencePresentation.sectionSpacing) {
                MPScreenHeader(
                    title: editTarget == nil ? "Nhóm mới" : "Sửa nhóm",
                    accessibilityIdentifier: "category-editor-title",
                    leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại") { if !saving { cancelEditor() } } },
                    trailing: {
                        if let editTarget, CategoryEditPolicy.canDelete(editTarget) {
                            MPIconButton(systemName: "trash", label: "Xóa nhóm") { requestDelete(editTarget.id) }
                                .accessibilityIdentifier("category-delete")
                                .disabled(saving)
                        } else {
                            EmptyView()
                        }
                    }
                )
                if let editTarget, CategoryEditPolicy.metadataIsReadOnly(editTarget) {
                    MPSurfaceCard {
                        VStack(alignment: .leading, spacing: CategoriesReferencePresentation.editorSectionSpacing) {
                            MPText(editTarget.name, style: .title)
                            MPText("\(MPSelectionLabels.display(for: editTarget.kind)) · Nhóm hệ thống", style: .secondary)
                        }
                    }
                    MPText("Đây là nhóm của hệ thống. Bạn chỉ có thể chọn ví áp dụng.", style: .secondary)
                } else {
                    MPSurfaceCard {
                        VStack(alignment: .leading, spacing: CategoriesReferencePresentation.editorFieldSpacing) {
                            MPTextField(title: "Tên nhóm", text: $name)
                            MPOptionSelector(
                                title: "Loại nhóm",
                                options: [
                                    MPSelectionOption(id: "expense", label: "Khoản chi"),
                                    MPSelectionOption(id: "income", label: "Khoản thu"),
                                    MPSelectionOption(id: "debt", label: "Vay/Nợ")
                                ],
                                selectionID: Binding(
                                    get: { kind },
                                    set: { nextKind in if kind != nextKind { kind = nextKind; parentID = "" } }
                                ),
                                accessibilityIdentifier: "category-kind-editor"
                            )
                            MPOptionSelector(
                                title: "Nhóm cha",
                                options: availableParentOptions,
                                selectionID: $parentID,
                                emptyLabel: "Không có nhóm cha",
                                accessibilityIdentifier: "category-parent-editor"
                            )
                            MPCategoryIconSelector(title: "Biểu tượng", selection: $iconKey)
                        }
                    }
                }
                MPWalletApplicabilityCard(wallets: wallets, selectedWalletIDs: $selectedWalletIDs)
                if let error { MPStatusMessage(text: error, tone: .danger) }
                HStack(spacing: CategoriesReferencePresentation.editorActionSpacing) {
                    MPButton("Lưu nhóm", isLoading: saving, isDisabled: saving) { Task { await create() } }
                    MPButton("Hủy", style: .secondary, isDisabled: saving) { cancelEditor() }
                }
                if let editTarget, CategoryEditPolicy.canArchive(editTarget) {
                    MPButton(editTarget.isActive == false ? "Khôi phục nhóm" : "Lưu trữ nhóm", style: editTarget.isActive == false ? .secondary : .destructive, isLoading: saving, isDisabled: saving) {
                        Task { await changeActive() }
                    }
                    .accessibilityIdentifier("category-active-toggle")
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .accessibilityIdentifier("category-editor-screen")
        .mpInteractiveBackBlocked()
    }

    private var categoryTreeItems: [MPCategoryTreeItem] {
        CategoryListPresentation.nodes(
            items: items,
            kind: listKind,
            walletID: walletScopeID == "__all__" ? nil : walletScopeID,
            search: searchText,
            includeInactive: showInactiveCategories
        ).map { node in
            let category = node.item
            let glyph = MPTransactionPresentation.glyph(systemKey: category.systemKey ?? category.iconKey, type: category.kind)
            return MPCategoryTreeItem(
                id: category.id,
                title: category.name,
                subtitle: category.isActive == false ? "Đã lưu trữ · \(CategoriesReferenceCopy.scopeSubtitle(walletIDs: category.walletIDs))" : CategoriesReferenceCopy.scopeSubtitle(walletIDs: category.walletIDs),
                systemName: glyph.systemName,
                tone: glyph.tone,
                depth: node.depth,
                isSystem: category.isSystem,
                isSelectable: !node.isHierarchyContext,
                isHierarchyContext: node.isHierarchyContext,
                continuesBranch: node.continuesBranch
            )
        }
    }
    private var availableParentOptions: [MPSelectionOption] {
        let excluded = excludedParentIDs()
        let roots = items.filter { $0.kind == kind && $0.parentID == nil && !excluded.contains($0.id) }
        return [MPSelectionOption(id: "", label: "Không có nhóm cha")] + roots.map { MPSelectionOption(id: $0.id, label: $0.name) }
    }
    private func excludedParentIDs() -> Set<String> {
        guard let editTarget else { return [] }
        var excluded: Set<String> = [editTarget.id]
        var pending = [editTarget.id]
        while let parentID = pending.popLast() {
            for child in items where child.parentID == parentID {
                if excluded.insert(child.id).inserted { pending.append(child.id) }
            }
        }
        return excluded
    }
    private func load() async {
        loading = true; defer { loading = false }
        if items.isEmpty { await APIClient.paintFromDevice { try await fetch() } }
        do { try await fetch(); self.error = nil } catch { self.error = "Không thể tải danh mục." }
    }

    private func fetch() async throws {
        async let categoryResult = api.categories()
        async let walletResult = api.wallets()
        let loaded = try await (categoryResult, walletResult)
        (items, wallets) = loaded
    }
    private func selectCategory(_ id: String) {
        guard let item = items.first(where: { $0.id == id }) else { return }
        beginEditing(item)
    }
    private func requestDelete(_ id: String) {
        deleteTarget = items.first(where: { $0.id == id })
    }
    private func beginCreating() {
        editTarget = nil
        name = ""
        kind = listKind
        parentID = ""
        iconKey = "tag"
        selectedWalletIDs = []
        error = nil
        adding = true
    }
    private func cancelEditor() {
        adding = false
        editTarget = nil
        name = ""
        parentID = ""
        iconKey = "tag"
        selectedWalletIDs = []
        error = nil
    }
    private func create() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        if let editTarget, CategoryEditPolicy.metadataIsReadOnly(editTarget) {
            let id = editTarget.id, ids = Array(selectedWalletIDs), api = api
            adding = false; self.editTarget = nil; selectedWalletIDs = []
            writes.submit(failure: "Không thể lưu ví áp dụng.", request: { _ = try await api.updateCategoryWallets(id: id, walletIDs: ids) }, onSuccess: { Task { await load() } })
            return
        }
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { self.error = "Nhập tên danh mục."; return }
        let input = CategoryModelInput(name: name.trimmingCharacters(in: .whitespacesAndNewlines), kind: kind, parentID: parentID.isEmpty ? nil : parentID, walletIDs: Array(selectedWalletIDs).sorted(), iconKey: iconKey)
        let targetID = editTarget?.id, api = api
        cancelEditor()
        writes.submit(failure: "Không thể lưu danh mục.", request: { if let targetID { _ = try await api.updateCategory(id: targetID, input: input) } else { _ = try await api.createCategory(input) } }, onSuccess: { Task { await load() } })
    }
    private func changeActive() async {
        guard let editTarget, CategoryEditPolicy.canArchive(editTarget), !saving else { return }
        saving = true
        defer { saving = false }
        do {
            _ = try await api.setCategoryActive(id: editTarget.id, active: editTarget.isActive == false)
            cancelEditor()
            await load()
        } catch { self.error = "Không thể cập nhật trạng thái nhóm." }
    }
    private func beginEditing(_ item: CategoryModel) { editTarget = item; name = item.name; kind = item.kind; parentID = item.parentID ?? ""; iconKey = item.iconKey; selectedWalletIDs = Set(item.walletIDs); error = nil; adding = true }
}

enum JarAllocationDraftValidator {
    static let maximumFixedAmount: Int64 = 9_007_199_254_740_991

    static func isValid(mode: String, amount: Int64?, percent: Double?) -> Bool {
        switch mode {
        case "none":
            return amount == nil && percent == nil
        case "fixed":
            return (amount ?? 0) > 0 && (amount ?? 0) <= maximumFixedAmount && percent == nil
        case "percent":
            guard let percent else { return false }
            return percent.isFinite && percent >= 0 && percent <= 100 && (percent * 100).rounded() == percent * 100 && amount == nil
        default:
            return false
        }
    }
}

enum JarsReferencePresentation {
    static let listSurfaceStyle: MPSurfaceCardStyle = .grouped
    static let rowSpacing: CGFloat = 0
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let listAccessibilityID = "jars-month-list"
    static let summaryAccessibilityID = "jars-month-summary"
    static let unassignedAccessibilityID = "jars-month-unassigned"
    static let cumulativeAccessibilityID = "jars-cumulative"

    static func monthContext(month: String, currentMonth: String) -> String {
        "\(MPFormat.monthLabel(month)) · \(month == currentMonth ? "Tháng hiện tại" : "Lịch sử")"
    }

    static func allocation(for item: JarItemModel) -> Int64? {
        guard item.allocationMode != "none" else { return nil }
        return item.calculatedAllocation ?? item.allocationAmount
    }

    static func progress(spent: Int64, allocation: Int64?) -> Double? {
        guard let allocation, allocation > 0 else { return nil }
        return min(max(Double(max(0, spent)) / Double(allocation), 0), 1)
    }

    static func isOverspent(spent: Int64, allocation: Int64?) -> Bool {
        guard let allocation, allocation > 0 else { return false }
        return spent > allocation
    }
}

enum JarsFlowCopy {
    static let monthSelectorTitle = "Tháng đang xem"
    static let summaryTitle = "Tổng quan tháng"
    static let listTitle = "Hũ tháng"
    static let unassignedTitle = "Chi chưa gắn hũ"
    static let cumulativeTitle = "Cộng dồn"
    static let removalTitle = "Gỡ hũ khỏi tháng?"
    static let removalMessage = "Chỉ cấu hình của tháng này sẽ được gỡ. Hũ, giao dịch và lịch sử các tháng khác vẫn được giữ."
    static let removalConfirm = "Gỡ khỏi tháng"
}

struct JarsView: View {
    @Environment(\.mpBackgroundWrites) private var writes
    let api: FinanceAPI
    let onBack: () -> Void
    let masked: Bool
    @State private var summary: JarMonthSummaryModel?
    @State private var month = MPFormat.currentMonth
    @State private var loading = false
    @State private var error: String?
    @State private var saving = false
    @State private var editorSession = SecondaryEditorDraftSession()
    @State private var editTarget: JarItemModel?
    @State private var name = ""
    @State private var mode = "none"
    @State private var amount = ""
    @State private var percent = ""
    @State private var report: JarCumulativeSummaryModel?
    @State private var reportJarID = ""
    @State private var reportLoading = false
    @State private var reportError: String?
    @State private var removalTarget: JarItemModel?
    @State private var removingJarID: String?
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var detailTarget: JarDetailTarget?

    var body: some View {
        Group {
            if editorSession.isPresented { editorContent }
            else if let detailTarget, let summary = currentSummary {
                JarDetailView(
                    api: api, target: detailTarget, summary: summary, month: month, timeZone: accountTimezoneValue, masked: masked,
                    onBack: { self.detailTarget = nil },
                    onEdit: { item in self.detailTarget = nil; beginEditing(item) },
                    onRemove: { item in removalTarget = item }
                )
            } else { listContent }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await load() }
        .onChange(of: month) { _, _ in
            editTarget = nil
            detailTarget = nil
            resetEditor()
            editorSession.complete()
            report = nil
            reportError = nil
            Task { await load() }
        }
        .onChange(of: reportJarID) { _, value in
            guard !value.isEmpty else {
                report = nil
                reportError = nil
                return
            }
            Task { await loadReport(jarID: value) }
        }
        .onChange(of: mode) { _, _ in
            if mode == "fixed" {
                percent = ""
            } else if mode == "percent" {
                amount = ""
            } else {
                amount = ""
                percent = ""
            }
        }
        .mpConfirmDialog(
            isPresented: Binding(
                get: { removalTarget != nil },
                set: { if !$0 && removingJarID == nil { removalTarget = nil } }
            ),
            title: JarsFlowCopy.removalTitle,
            message: JarsFlowCopy.removalMessage,
            confirmTitle: JarsFlowCopy.removalConfirm
        ) {
            guard let removalTarget else { return }
            Task { await remove(removalTarget) }
        }
    }

    private var listContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: JarsReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Hũ chi tiêu", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                MPOptionSelector(title: JarsFlowCopy.monthSelectorTitle, options: MPFormat.monthOptions(around: month, timeZone: TimeZone(identifier: accountTimezone) ?? .current).map { MPSelectionOption(id: $0, label: MPFormat.monthLabel($0)) }, selectionID: $month)
                    .accessibilityIdentifier("jars-month-selector")
                if MPLoadingPresentationPolicy.showsBlockingLoader(isLoading: loading, hasContent: currentSummary != nil) {
                    MPLoadingView(label: "Đang tải hũ tháng này...")
                } else if MPLoadingPresentationPolicy.showsInlineProgress(isLoading: loading, hasContent: currentSummary != nil) {
                    MPInlineRefreshProgress(label: "Đang cập nhật hũ tháng này...")
                }
                if let error, currentSummary != nil {
                    MPStatusMessage(text: error, tone: .danger)
                        .accessibilityIdentifier("jars-error")
                    MPButton("Thử lại", style: .plain, fullWidth: false) {
                        Task { await load() }
                    }
                }
                if let summary = currentSummary {
                    if let reconciliation = JarPlanPresentation.reconciliation(summary, masked: masked) {
                        MPStatusMessage(text: reconciliation.text, tone: reconciliation.exceeds ? .danger : .info)
                            .accessibilityIdentifier("jars-reconciliation")
                    }
                    if summary.overIncome || summary.overOneHundredPercent {
                        MPStatusMessage(text: "Tổng phân bổ vượt thu thực tế. Đây là cảnh báo, không chặn giao dịch.", tone: .danger)
                            .accessibilityIdentifier("jars-allocation-warning")
                    }
                    HStack {
                        MPText(JarsFlowCopy.listTitle, style: .title)
                        Spacer()
                        MPButton(JarsReferenceCopy.addAction, style: .secondary, fullWidth: false) {
                            if editTarget != nil { resetEditor() }
                            editTarget = nil
                            error = nil
                            _ = editorSession.begin(itemID: "__new__", scopeID: month)
                        }
                        .accessibilityIdentifier(JarsReferenceCopy.addActionAccessibilityID)
                    }
                    if summary.items.isEmpty { MPEmptyView(title: "Chưa có hũ cho tháng này", detail: "Chi tiêu vẫn được ghi nhận bình thường.") }
                    MPSurfaceCard(style: JarsReferencePresentation.listSurfaceStyle) {
                        VStack(alignment: .leading, spacing: JarsReferencePresentation.rowSpacing) {
                            ForEach(Array(summary.items.enumerated()), id: \.element.id) { index, item in
                                if index > 0 { MPInsetDivider() }
                                MPGroupedRow {
                                    MPJarPlanRow(
                                        title: item.name,
                                        amount: MPFormat.money(JarPlanPresentation.headlineAmount(item), masked: masked),
                                        amountCaption: JarPlanPresentation.headlineTitle(item),
                                        subtitle: JarPlanPresentation.monthLine(item, masked: masked),
                                        progress: JarPlanPresentation.monthProgress(item),
                                        badge: JarPlanPresentation.isOverMonth(item) ? (text: "Vượt mức", tone: .danger) : (item.active ? nil : (text: "Lịch sử", tone: .muted)),
                                        accessibilityIdentifier: "jar-row-\(item.jarID)"
                                    ) { detailTarget = .jar(item) }
                                }
                            }
                            if !summary.items.isEmpty { MPInsetDivider() }
                            MPGroupedRow {
                                MPJarPlanRow(
                                    title: "Chưa phân bổ",
                                    amount: MPFormat.money(summary.unassignedSpent, masked: masked),
                                    amountCaption: "Chi tháng này",
                                    subtitle: JarPlanPresentation.unassignedLine(summary, masked: masked),
                                    accessibilityIdentifier: "jar-row-unassigned"
                                ) { detailTarget = .unassigned }
                            }
                        }
                    }
                    .accessibilityIdentifier(JarsReferencePresentation.listAccessibilityID)
                    MPText("Số hiển thị là kế hoạch còn lại, không phải số dư ví. Chi tiêu vẫn thuộc ví.", style: .secondary)
                } else if let error { MPErrorView(title: "Không tải được hũ", detail: error) { Task { await load() } } }
                else if !loading { MPEmptyView(title: "Chưa chọn tháng", detail: "Hũ là lớp ngân sách theo tháng và không thay đổi số dư ví.") }

            }
            .padding(MPMetrics.pagePadding)
        }
    }

    private var editorContent: some View {
        MPEditorScaffold(title: editTarget == nil ? "Tạo hũ" : "Sửa hũ", isBusy: saving, onCancel: { editorSession.cancel() }) {
            MPText("Thông tin hũ", style: .emphasis)
            MPText("Mức phân bổ chỉ dùng để so sánh chi tiêu, không thay đổi số dư ví.", style: .secondary)
            MPTextField(title: "Tên", text: $name, placeholder: "Ăn uống")
                .accessibilityIdentifier("jar-name")
            MPWalletSelector(title: "Cách phân bổ", options: ["none", "fixed", "percent"], selection: $mode)
                .accessibilityIdentifier("jar-allocation-mode")
            if mode == "fixed" {
                MPAmountField(title: "Số tiền mỗi tháng", text: $amount)
                    .accessibilityIdentifier("jar-allocation-amount")
            }
            if mode == "percent" {
                MPNumberField(title: "Tỷ lệ (%)", text: $percent, kind: .percentage, placeholder: "20")
                    .accessibilityIdentifier("jar-allocation-percent")
            }
            if let error { MPStatusMessage(text: error, tone: .danger) }
        } footer: {
            MPButton("Lưu", isLoading: saving) { Task { await save() } }
                .accessibilityIdentifier("jar-save")
        }
    }

    private var currentSummary: JarMonthSummaryModel? {
        guard let summary, summary.month == month else { return nil }
        return summary
    }

    private func load() async {
        guard !loading else { return }
        loading = true; defer { loading = false }
        let wasEmpty = summary == nil
        if currentSummary == nil {
            await APIClient.paintFromDevice {
                if wasEmpty, let profile = try? await api.profile() {
                    accountTimezone = profile.timezone
                    month = MPFormat.currentMonth(timeZone: TimeZone(identifier: accountTimezone) ?? .current)
                }
                summary = try await api.jarMonth(month: month)
            }
        }
        do {
            let firstLoad = wasEmpty
            if let profile = try? await api.profile() {
                accountTimezone = profile.timezone
                if firstLoad { month = MPFormat.currentMonth(timeZone: TimeZone(identifier: accountTimezone) ?? .current) }
            }
            summary = try await api.jarMonth(month: month)
            self.error = nil
        } catch { self.error = "Không thể tải hũ chi tiêu." }
    }
    private func resetEditor() { name = ""; mode = "none"; amount = ""; percent = "" }
    private var accountTimezoneValue: TimeZone { TimeZone(identifier: accountTimezone) ?? .current }
    private func beginEditing(_ item: JarItemModel) {
        let shouldHydrate = editorSession.begin(itemID: item.jarID, scopeID: month)
        editTarget = item
        guard shouldHydrate else { return }
        name = item.name; mode = item.allocationMode; amount = item.allocationAmount.map { String($0) } ?? ""; percent = item.allocationPercent.map { String($0) } ?? ""
    }
    private func save() async {
        guard !saving else { return }
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { error = "Nhập tên hũ."; return }
        let parsedAmount = MPFormat.parseNonNegativeInteger(amount)
        let parsedPercent = MPNumberInputKind.percentage.normalized(percent).flatMap(Double.init)
        guard JarAllocationDraftValidator.isValid(mode: mode, amount: parsedAmount, percent: parsedPercent) else { error = "Cách phân bổ không hợp lệ."; return }
        let input = JarConfigInputModel(month: month, name: name.trimmingCharacters(in: .whitespacesAndNewlines), allocationMode: mode, allocationAmount: mode == "fixed" ? parsedAmount : nil, allocationPercent: mode == "percent" ? parsedPercent : nil)
        saving = true; error = nil; defer { saving = false }
        let targetJarID = editTarget?.jarID, api = api, month = month
        editorSession.complete(); editTarget = nil; resetEditor()
        writes.submit(failure: "Không thể lưu hũ.", request: { if let targetJarID { _ = try await api.updateJarMonth(jarID: targetJarID, month: month, input: input) } else { _ = try await api.createJar(input) } }, onSuccess: { Task { await load() } })
    }
    private func remove(_ item: JarItemModel) async {
        guard removingJarID == nil else { return }
        removingJarID = item.jarID
        removalTarget = nil
        error = nil
        defer { removingJarID = nil }
        let previous = summary
        summary?.items.removeAll { $0.jarID == item.jarID }
        do {
            try await api.removeJarMonth(jarID: item.jarID, month: month)
            await load()
        } catch {
            summary = previous
            self.error = "Không thể gỡ hũ khỏi tháng. Hũ và giao dịch vẫn được giữ."
        }
    }
    private func loadReport(jarID: String) async {
        reportLoading = true; reportError = nil
        defer { reportLoading = false }
        do { report = try await api.jarReport(jarID: jarID, to: month) }
        catch { report = nil; reportError = "Chưa có dữ liệu cộng dồn cho hũ này." }
    }
}

enum MonthsPresentation {
    static func timezoneLabel(_ timezone: String) -> String {
        "theo múi giờ tài khoản"
    }

    static func reportPeriod(startAt: String, nextStartAt: String, timeZone: TimeZone) -> String {
        guard
            let start = MPFormat.parseInstant(startAt),
            let nextStart = MPFormat.parseInstant(nextStartAt)
        else { return "Không xác định kỳ báo cáo" }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let inclusiveEnd = calendar.date(byAdding: .day, value: -1, to: nextStart) ?? nextStart
        return "\(MPFormat.shortDate(MPFormat.instantString(start), timeZone: timeZone)) – \(MPFormat.shortDate(MPFormat.instantString(inclusiveEnd), timeZone: timeZone))"
    }
}

enum MonthsReferencePresentation {
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let summaryAccessibilityKey = "month"
}

struct MonthsView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    let onOpenJars: () -> Void
    let masked: Bool
    @State private var month = MPFormat.currentMonth
    @State private var summary: MonthSummaryModel?
    @State private var note = ""
    @State private var savedNote = ""
    @State private var pendingMonth: String?
    @State private var loading = false
    @State private var error: String?
    @State private var accountTimezone = TimeZone.current.identifier

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MonthsReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Tháng", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                MPOptionSelector(title: "Tháng", options: MPFormat.monthOptions(around: month, timeZone: TimeZone(identifier: accountTimezone) ?? .current).map { MPSelectionOption(id: $0, label: MPFormat.monthLabel($0)) }, selectionID: monthSelection)
                if loading && summary == nil { MPLoadingView(label: "Đang tải tổng kết...") }
                if let summary {
                    let reportTimeZone = TimeZone(identifier: summary.timezone) ?? accountTimezoneValue
                    MPFinanceSummaryCard(
                        title: MPFormat.monthLabel(summary.month),
                        context: "\(summary.isComplete ? "Đã hoàn tất" : "Đang diễn ra") · \(MonthsPresentation.timezoneLabel(summary.timezone))",
                        primaryLabel: "Chênh lệch",
                        primaryValue: MPFormat.signedMoney(summary.net),
                        primaryTone: summary.net < 0 ? .expense : .income,
                        masked: masked,
                        accessibilityKey: MonthsReferencePresentation.summaryAccessibilityKey
                    ) {
                        EmptyView()
                    } content: {
                            MPMetricGrid(items: [
                                MPMetricItem(title: "Thu", value: MPFormat.money(summary.income), masked: masked),
                                MPMetricItem(title: "Chi", value: MPFormat.money(summary.expense), masked: masked),
                                MPMetricItem(title: "Giao dịch", value: "\(summary.transactionCount)")
                            ], masked: false)
                            MPText("Kỳ báo cáo: \(MonthsPresentation.reportPeriod(startAt: summary.startAt, nextStartAt: summary.nextStartAt, timeZone: reportTimeZone))", style: .secondary)
                            MPButton("Hũ tháng", style: .secondary, action: onOpenJars)
                    }
                    MPFinanceCard {
                            MPText("Theo nhóm", style: .emphasis)
                        if summary.categories.isEmpty {
                            MPEmptyView(title: "Chưa có giao dịch", detail: "Tháng này chưa có dữ liệu.")
                        } else {
                            ForEach(summary.categories, id: \.stableID) { item in
                                MPMetricRow(
                                    title: "\(item.name) · \(item.type == "income" ? "Thu" : "Chi") · \(item.count) giao dịch",
                                    value: MPFormat.money(item.amount),
                                    masked: masked,
                                    tone: item.type == "income" ? .income : .expense
                                )
                            }
                        }
                    }
                    MPFinanceCard {
                            MPText("Hũ chi tiêu", style: .emphasis)
                        if let jarSummary = summary.jarSummary, !jarSummary.items.isEmpty {
                            ForEach(jarSummary.items) { item in
                                let allocation = item.calculatedAllocation ?? (item.allocationMode == "fixed" ? item.allocationAmount : nil)
                                VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                                    HStack {
                                        MPText(item.name); Spacer()
                                        MPText("\(JarPlanPresentation.headlineTitle(item)) \(MPFormat.money(JarPlanPresentation.headlineAmount(item), masked: masked))", style: .secondary)
                                    }
                                    MPText(JarPlanPresentation.monthLine(item, masked: masked), style: .secondary)
                                    if let allocation {
                                        MPProgressBar(progress: Double(item.spent) / Double(max(1, allocation)), label: "Mức sử dụng hũ")
                                    }
                                }
                            }
                            HStack {
                                MPText("Chưa phân bổ"); Spacer()
                                MPText(MPFormat.money(jarSummary.unassignedSpent, masked: masked), style: .secondary)
                            }
                            .accessibilityIdentifier("month-jar-unassigned")
                        } else {
                            MPEmptyView(title: "Chưa có hũ", detail: "Quản lý hũ cho tháng này nếu cần.")
                        }
                    }
                    if let travelContexts = summary.travelContexts, !travelContexts.isEmpty {
                        MPFinanceCard {
                            MPText("Bối cảnh chuyến đi", style: .emphasis)
                            ForEach(travelContexts) { travel in
                                VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                                    HStack {
                                        MPText(travel.name)
                                        Spacer()
                                        MPText(MPFormat.money(travel.expense, masked: masked), style: .secondary)
                                    }
                                    if let context = travel.context, !context.isEmpty {
                                        MPText(context, style: .secondary)
                                    }
                                    MPText("\(travel.transactionCount) giao dịch · Thu \(MPFormat.money(travel.income, masked: masked))", style: .secondary)
                                }
                                .accessibilityIdentifier("month-travel-\(travel.eventID)")
                            }
                        }
                    }
                    MPFinanceCard {
                            MPText("Ghi chú của tôi", style: .emphasis)
                        MPTextEditor(title: "Ghi chú tháng", text: $note, placeholder: "Điều bạn muốn ghi nhớ về tháng này")
                        HStack {
                            MPButton("Lưu ghi chú", style: .secondary, isDisabled: note == savedNote) { Task { await saveNote() } }
                            MPButton("Bỏ thay đổi", style: .secondary, isDisabled: note == savedNote) { note = savedNote }
                            if !savedNote.isEmpty { MPButton("Xóa ghi chú", style: .destructive) { Task { await deleteNote() } } }
                        }
                    }
                } else if let error {
                    MPErrorView(title: "Không tải được tháng", detail: error) { Task { await load() } }
                } else if !loading {
                    MPEmptyView(title: "Chưa có dữ liệu", detail: "Chọn một tháng để xem tổng kết.")
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await load() }
        .mpInteractiveBackBlocked(noteIsDirty || loading)
        .mpConfirmDialog(isPresented: Binding(get: { pendingMonth != nil }, set: { if !$0 { pendingMonth = nil } }), title: "Bỏ ghi chú đang sửa?", message: "Nội dung chưa lưu sẽ bị bỏ khi chuyển tháng.", confirmTitle: "Chuyển tháng") {
                guard let next = pendingMonth else { return }
                pendingMonth = nil
                month = next
                Task { await load() }
        }
    }

    private var accountTimezoneValue: TimeZone { TimeZone(identifier: accountTimezone) ?? .current }
    private var monthSelection: Binding<String> {
        Binding(get: { month }, set: { selectMonth($0) })
    }
    private var noteIsDirty: Bool { note != savedNote }

    private func selectMonth(_ next: String) {
        guard next != month else { return }
        if noteIsDirty {
            pendingMonth = next
        } else {
            month = next
            Task { await load() }
        }
    }

    private func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        if summary == nil {
            await APIClient.paintFromDevice {
                if let profile = try? await api.profile() {
                    accountTimezone = profile.timezone
                    month = MPFormat.currentMonth(timeZone: TimeZone(identifier: accountTimezone) ?? .current)
                }
                summary = try await api.monthSummary(month: month)
                note = summary?.note ?? ""
                savedNote = note
            }
        }
        do {
            let firstLoad = summary == nil
            if let profile = try? await api.profile() {
                accountTimezone = profile.timezone
                if firstLoad { month = MPFormat.currentMonth(timeZone: TimeZone(identifier: accountTimezone) ?? .current) }
            }
            summary = try await api.monthSummary(month: month)
            note = summary?.note ?? ""
            savedNote = note
            self.error = nil
        } catch { self.error = "Không thể tải tháng." }
    }

    private func saveNote() async {
        do {
            if note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try await api.deleteMonthNote(month: month)
                note = ""
            } else {
                try await api.saveMonthNote(month: month, note: note)
            }
            savedNote = note
            error = nil
        } catch { self.error = "Không thể lưu ghi chú." }
    }

    private func deleteNote() async {
        let previous = (note, savedNote)
        note = ""
        savedNote = ""
        do {
            try await api.deleteMonthNote(month: month)
            error = nil
        } catch {
            (note, savedNote) = previous
            self.error = "Không thể xóa ghi chú."
        }
    }
}

enum RecurringDraftValidator {
    static func positiveInteger(_ value: String) -> Int64? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let groups = trimmed.split(separator: ".", omittingEmptySubsequences: false)
        let grouped = groups.count > 1
        guard groups.allSatisfy({ group in
            let scalars = group.unicodeScalars
            guard scalars.allSatisfy({ $0.value >= 48 && $0.value <= 57 }) else { return false }
            guard !scalars.isEmpty else { return false }
            if !grouped { return true }
            if group != groups.first { return scalars.count == 3 }
            return scalars.count <= 3
        }) else { return nil }

        let digits = groups.joined()
        guard let parsed = MPFormat.parsePositiveInteger(digits) else { return nil }
        return parsed
    }

    static func isValid(
        name: String,
        amount: String,
        interval: String,
        type: String,
        frequency: String,
        nextRunDate: Date,
        endsAtEnabled: Bool,
        endsAtDate: Date
    ) -> Bool {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              positiveInteger(amount) != nil,
              MPFormat.parsePositiveInteger(interval) != nil,
              type == "expense" || type == "income",
              ["daily", "weekly", "monthly", "yearly"].contains(frequency) else { return false }
        return !endsAtEnabled || endsAtDate >= nextRunDate
    }
}

enum RecurringReferencePresentation {
    static let listSurfaceStyle: MPSurfaceCardStyle = .grouped
    static let rowSpacing: CGFloat = 0
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let listAccessibilityID = "recurring-list"

    static func frequencyLabel(_ value: String, interval: Int) -> String {
        let label: String
        switch value {
        case "daily": label = "Hàng ngày"
        case "weekly": label = "Hàng tuần"
        case "monthly": label = "Hàng tháng"
        case "yearly": label = "Hàng năm"
        default: label = value
        }
        return interval == 1 ? label : "Mỗi \(interval) kỳ · \(label.lowercased())"
    }
}

struct RecurringView: View {
    @Environment(\.mpBackgroundWrites) private var writes
    let api: FinanceAPI
    let onBack: () -> Void
    @Environment(\.mpFinancialValuesMasked) private var masked
    @State private var items: [RecurringModel] = []
    @State private var wallets: [WalletModel] = []
    @State private var categories: [CategoryModel] = []
    @State private var editorSession = SecondaryEditorDraftSession()
    @State private var editTarget: RecurringModel?
    @State private var name = ""
    @State private var amount = ""
    @State private var walletID = ""
    @State private var frequency = "monthly"
    @State private var type = "expense"
    @State private var categoryID = ""
    @State private var categoryPickerPresented = false
    @State private var interval = "1"
    @State private var active = "Có"
    @State private var note = ""
    @State private var nextRunDate = Date()
    @State private var endsAtDate = Date()
    @State private var endsAtEnabled = "Không"
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var result: String?
    @State private var error: String?
    @State private var saving = false
    @State private var deleteTarget: RecurringModel?

    var body: some View {
        Group {
            if editorSession.isPresented { editorContent } else { listContent }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await load() }
        .onChange(of: type) { _, _ in
            categoryID = TransactionEditorPolicy.requiredCategoryID(type: type, walletID: walletID, walletType: wallets.first(where: { $0.id == walletID })?.type ?? "basic", categories: categories, currentID: categoryID)
        }
        .mpConfirmDialog(isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }), title: "Xóa lịch định kỳ?", message: "Các giao dịch đã tạo vẫn giữ nguyên trong sổ giao dịch.", confirmTitle: "Xóa") {
            if let target = deleteTarget { Task { await delete(target) } }
            deleteTarget = nil
        }
        .mpFormBottomSheet(
            isPresented: $categoryPickerPresented,
            title: "Chọn danh mục",
            accessibilityIdentifier: "recurring-category-picker-sheet",
            onClose: { categoryPickerPresented = false },
            fields: {
                MPCategoryPicker(
                    categories: categories,
                    kind: type,
                    selectableIDs: Set(categoriesForType.map(\.id)),
                    selectedID: categoryID,
                    clearLabel: nil,
                    clearID: nil,
                    onSelect: { categoryID = $0; categoryPickerPresented = false }
                )
            },
            footer: {
                MPButton("Đóng", style: .secondary) { categoryPickerPresented = false }
            }
        )
    }

    private var categoriesForType: [CategoryModel] {
        TransactionEditorPolicy.applicableCategories(type: type, walletID: walletID, walletType: wallets.first(where: { $0.id == walletID })?.type ?? "basic", categories: categories)
    }
    private func walletName(for id: String) -> String { wallets.first(where: { $0.id == id })?.name ?? "Ví đã xóa" }
    private var listContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RecurringReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Giao dịch định kỳ", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                MPFinanceCard {
                        HStack {
                            MPText("Giao dịch định kỳ", style: .title)
                            Spacer()
                            MPButton(RecurringReferenceCopy.addAction, fullWidth: false) {
                                if editTarget != nil { resetEditor() }
                                editTarget = nil
                                error = nil
                                _ = editorSession.begin(itemID: "__new__", scopeID: "recurring")
                            }
                            .accessibilityIdentifier(RecurringReferenceCopy.addActionAccessibilityID)
                        }
                        MPText("Lịch bật sẽ sinh giao dịch thường theo múi giờ tài khoản. Mỗi kỳ chỉ tạo một lần; giao dịch đã tạo vẫn có thể sửa hoặc xóa như bình thường.", style: .secondary)
                        MPButton("Chạy các giao dịch đến hạn", style: .secondary) { Task { await runDue() } }
                }
                if let result { MPStatusMessage(text: result, tone: .success) }
                if let error { MPStatusMessage(text: error, tone: .danger) }
                if items.isEmpty { MPEmptyView(title: "Chưa có lịch định kỳ", detail: "Lịch định kỳ chỉ tạo giao dịch khi bạn chủ động chạy.") }
                if !items.isEmpty {
                    MPSurfaceCard(style: RecurringReferencePresentation.listSurfaceStyle) {
                        VStack(spacing: RecurringReferencePresentation.rowSpacing) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                                if index > 0 { MPInsetDivider() }
                                MPGroupedRow { recurringRow(item) }
                            }
                        }
                    }
                    .accessibilityIdentifier(RecurringReferencePresentation.listAccessibilityID)
                }

            }
            .padding(MPMetrics.pagePadding)
        }
    }

    /// Compact schedule row shared by the populated list. The overflow action
    /// keeps the Money Lover-style list density without removing CRUD access.
    private func recurringRow(_ item: RecurringModel) -> some View {
        HStack(alignment: .top, spacing: MPMetrics.sectionSpacing) {
            MPTransactionGlyph(
                systemName: item.type == "expense" ? "arrow.down.left" : "arrow.up.right",
                tone: item.type == "expense" ? "categoryRose" : "categoryIncome",
                size: 32
            )
            VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                HStack(alignment: .firstTextBaseline, spacing: MPMetrics.rowSpacing) {
                    MPText(item.name, style: .emphasis)
                        .lineLimit(2)
                    MPStatusBadge(text: item.active ? "Đang bật" : "Tạm dừng", tone: MPStatusBadge.tone(for: item.active))
                }
                MPText("\(item.type == "expense" ? "Khoản chi" : "Khoản thu") · \(RecurringReferencePresentation.frequencyLabel(item.frequency, interval: item.interval))", style: .secondary)
                MPText("\(walletName(for: item.walletID)) · Kỳ tới \(MPFormat.shortDateTime(item.nextRunAt, timeZone: TimeZone(identifier: accountTimezone) ?? .current))", style: .secondary)
                if let note = item.note, !note.isEmpty {
                    MPText(note, style: .secondary).lineLimit(1)
                }
            }
            Spacer(minLength: MPMetrics.rowSpacing)
            VStack(alignment: .trailing, spacing: MPMetrics.rowSpacing) {
                MPText(MPFormat.money(item.amount, masked: masked), style: .emphasis)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                MPOverflowMenu(label: "Tùy chọn \(item.name)", actions: [
                    MPOverflowAction(title: "Sửa") { beginEditing(item) },
                    MPOverflowAction(title: "Xóa") { deleteTarget = item }
                ])
            }
        }
        .frame(maxWidth: .infinity, minHeight: MPMetrics.hitTarget, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("recurring-row-\(item.id)")
    }

    private var editorContent: some View {
        MPEditorScaffold(title: editTarget == nil ? "Tạo lịch" : "Sửa lịch", isBusy: saving, onCancel: { editorSession.cancel() }) {
            MPTextField(title: "Tên", text: $name, accessibilityIdentifier: "recurring-name")
            MPAmountField(title: "Số tiền", text: $amount)
            MPWalletField(title: "Ví", wallets: wallets, selectionID: $walletID)
            MPWalletSelector(title: "Loại", options: ["expense", "income"], selection: $type)
            MPFormRow(
                title: "Danh mục",
                iconName: "tag",
                value: categories.first(where: { $0.id == categoryID }).map { $0.name + ($0.isActive == false ? " (đã lưu trữ)" : "") } ?? "Chọn danh mục",
                accessibilityIdentifier: "recurring-category-row"
            ) { categoryPickerPresented = true }
            MPWalletSelector(title: "Tần suất", options: ["daily", "weekly", "monthly", "yearly"], selection: $frequency)
            MPNumberField(title: "Mỗi bao nhiêu kỳ", text: $interval, kind: .integer)
            MPDateTimeField(title: "Lần chạy kế tiếp", date: $nextRunDate, timeZone: accountTimezone)
            MPWalletSelector(title: "Có ngày kết thúc", options: ["Có", "Không"], selection: $endsAtEnabled)
            if endsAtEnabled == "Có" { MPDateTimeField(title: "Ngày kết thúc", date: $endsAtDate, timeZone: accountTimezone) }
            MPWalletSelector(title: "Trạng thái", options: ["Có", "Không"], selection: $active)
            MPTextField(title: "Ghi chú", text: $note, placeholder: "Không bắt buộc")
            if categories.first(where: { $0.id == categoryID })?.isActive == false {
                MPStatusMessage(text: "Lịch hiện tại giữ nhóm đã lưu trữ; chọn nhóm đang hoạt động để thay đổi.", tone: .info)
            }
            if let error { MPStatusMessage(text: error, tone: .danger) }
        } footer: {
            MPButton("Lưu", isLoading: saving) { Task { await save() } }
        }
    }

    private func load() async {
        if items.isEmpty { await APIClient.paintFromDevice { try await fetch() } }
        do { try await fetch(); self.error = nil } catch { self.error = "Không thể tải lịch định kỳ." }
    }

    private func fetch() async throws { async let schedules = api.recurring(); async let walletList = api.wallets(); async let categoryList = api.categories(); async let profile = api.profile(); items = try await schedules; wallets = (try await walletList).filter { $0.type != "credit" }; categories = try await categoryList; if let profile = try? await profile { accountTimezone = profile.timezone }; if walletID.isEmpty { walletID = wallets.first?.id ?? "" }; categoryID = TransactionEditorPolicy.requiredCategoryID(type: type, walletID: walletID, walletType: wallets.first(where: { $0.id == walletID })?.type ?? "basic", categories: categories, currentID: categoryID) }
    private func runDue() async { do { let response = try await api.runDueRecurring(); result = "Đã tạo \(response.created) giao dịch."; await load() } catch { self.error = "Không thể chạy giao dịch đến hạn." } }
    private func resetEditor() { name = ""; amount = ""; walletID = wallets.first?.id ?? ""; frequency = "monthly"; type = "expense"; categoryID = TransactionEditorPolicy.requiredCategoryID(type: "expense", walletID: wallets.first?.id ?? "", walletType: wallets.first?.type ?? "basic", categories: categories, currentID: ""); interval = "1"; note = ""; nextRunDate = Date(); endsAtDate = Date(); endsAtEnabled = "Không"; active = "Có" }
    private func beginEditing(_ item: RecurringModel) {
        let shouldHydrate = editorSession.begin(itemID: item.id, scopeID: "recurring")
        editTarget = item
        guard shouldHydrate else { return }
        name = item.name; amount = String(item.amount); note = item.note ?? ""; walletID = item.walletID; type = item.type; categoryID = TransactionEditorPolicy.requiredCategoryID(type: item.type, walletID: item.walletID, walletType: wallets.first(where: { $0.id == item.walletID })?.type ?? "basic", categories: categories, currentID: item.categoryID ?? ""); frequency = item.frequency; interval = String(item.interval); nextRunDate = MPFormat.parseInstant(item.nextRunAt) ?? Date(); if let endsAt = item.endsAt, let parsed = MPFormat.parseInstant(endsAt) { endsAtDate = parsed; endsAtEnabled = "Có" } else { endsAtDate = Date(); endsAtEnabled = "Không" }; active = item.active ? "Có" : "Không"
    }
    private func save() async {
        guard !saving else { return }
        guard let wallet = wallets.first(where: { $0.id == walletID }),
              RecurringDraftValidator.isValid(
                  name: name,
                  amount: amount,
                  interval: interval,
                  type: type,
                  frequency: frequency,
                  nextRunDate: nextRunDate,
                  endsAtEnabled: endsAtEnabled == "Có",
                  endsAtDate: endsAtDate
              ),
              let parsed = RecurringDraftValidator.positiveInteger(amount),
              let parsedInterval = MPFormat.parsePositiveInteger(interval).flatMap(Int.init) else {
            self.error = "Nhập đủ tên, ví, nhóm, chu kỳ và số tiền hợp lệ."
            return
        }
        guard let category = categories.first(where: { $0.id == categoryID }),
              category.applies(to: type, walletID: wallet.id, walletType: wallet.type)
                || (editTarget?.categoryID == category.id && category.isActive == false && category.appliesIgnoringActivity(to: type, walletID: wallet.id, walletType: wallet.type)) else {
            self.error = "Hãy chọn nhóm cho lịch định kỳ."
            return
        }
        let trimmedNote = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = RecurringInputModel(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            walletID: wallet.id,
            categoryID: category.id,
            type: type,
            amount: parsed,
            note: trimmedNote.isEmpty ? nil : trimmedNote,
            frequency: frequency,
            interval: parsedInterval,
            nextRunAt: MPFormat.instantString(nextRunDate),
            endsAt: endsAtEnabled == "Có" ? MPFormat.instantString(endsAtDate) : nil,
            active: active == "Có"
        )
        saving = true; error = nil; defer { saving = false }
        let targetID = editTarget?.id, api = api
        editorSession.complete()
        self.editTarget = nil
        resetEditor()
        writes.submit(failure: "Không thể lưu lịch định kỳ.", request: { if let targetID { _ = try await api.updateRecurring(id: targetID, input: input) } else { _ = try await api.createRecurring(input) } }, onSuccess: { Task { await load() } })
    }
    private func delete(_ item: RecurringModel) async {
        let previous = items
        items.removeAll { $0.id == item.id }
        do { try await api.deleteRecurring(id: item.id); await load() }
        catch { items = previous; self.error = "Không thể xóa lịch định kỳ." }
    }
}

enum TravelReferencePresentation {
    static let listSurfaceStyle: MPSurfaceCardStyle = .grouped
    static let rowSpacing: CGFloat = 0
    static let contentSpacing = MPMetrics.sectionSpacing
}

private enum TravelWalletScope {
    static let all = "__all__"
}

struct TravelView: View {
    @Environment(\.mpBackgroundWrites) private var writes
    let api: FinanceAPI
    let ownerID: String?
    let snapshotCache: FinancialSnapshotCache?
    let onBack: () -> Void
    @Environment(\.mpFinancialValuesMasked) private var masked
    @Environment(\.mpFinancialQueue) private var queue
    /// Last server read; unconfirmed trip writes from the queue are applied on top (`events`).
    @State private var serverEvents: [TravelEventModel] = []
    @State private var overlay: [OutboxMutation] = []
    @State private var baseSequence = 0
    @State private var draftID = UUID().uuidString.lowercased()
    @State private var draftKey = UUID()
    @State private var wallets: [WalletModel] = []
    @State private var error: String?
    @State private var saving = false
    @State private var name = ""
    @State private var context = ""
    @State private var adding = false
    @State private var editTarget: TravelEventModel?
    @State private var deleteTarget: TravelEventModel?
    @State private var startsOn = ""
    @State private var endsOn = ""
    @State private var walletScopeID = TravelWalletScope.all
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var detailEvent: TravelEventModel?
    @State private var iconKey = ""

    private var projection: TravelProjection { TravelProjection(base: serverEvents, intents: overlay, ownerID: ownerID) }
    private var events: [TravelEventModel] { projection.events }
    /// Non-nil when this server can replay trip writes, so they may be saved while offline.
    private var offlineQueue: FinancialMutationQueue? { queue?.canQueueTravel == true ? queue : nil }

    var body: some View {
        Group {
            if adding { editorContent }
            else if let detailEvent {
                let live = events.first(where: { $0.id == detailEvent.id }) ?? detailEvent
                TravelLedgerView(api: api, event: live, wallets: wallets, timezone: accountTimezone, localOnly: TravelProjection.localOnly(overlay).contains(live.id),
                                 onBack: { self.detailEvent = nil; Task { await load() } }, onEdit: { beginEditing($0) }, onDelete: { deleteTarget = $0 },
                                 onToggleCompleted: { await toggleCompleted($0) })
            } else { listContent }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .task { await load() }
        .onReceive(queue?.overlayChanges ?? Empty<Void, Never>().eraseToAnyPublisher()) { _ in followQueue() }
        .onReceive(queue?.$revision.dropFirst().eraseToAnyPublisher() ?? Empty<Int, Never>().eraseToAnyPublisher()) { _ in Task { await load() } }
        .mpConfirmDialog(isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }), title: "Xóa chuyến đi?", message: "Giao dịch vẫn được giữ nguyên; chỉ gỡ liên kết chuyến.", confirmTitle: "Xóa") {
            if let target = deleteTarget { Task { await remove(target) } }
            deleteTarget = nil
        }
    }
    private var listContent: some View {
        ScrollView { VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
            MPScreenHeader(title: "Chế độ du lịch", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
            MPSurfaceCard(style: .reference) {
                VStack(alignment: .leading, spacing: TravelReferencePresentation.contentSpacing) {
                    HStack {
                        MPText("Chế độ du lịch", style: .title)
                        Spacer()
                        MPButton(TravelReferenceCopy.addAction, fullWidth: false) {
                            if editTarget != nil { resetEditor() }
                            editTarget = nil
                            error = nil
                            adding = true
                        }
                        .accessibilityIdentifier(TravelReferenceCopy.addActionAccessibilityID)
                    }
                    MPText("Gắn giao dịch thu/chi vào một chuyến để xem bối cảnh. Chuyến không phải là ví và không đổi số dư.", style: .secondary)
                    let activeCount = TravelEventSelectionPolicy.active(events).count
                    Toggle("Bật chế độ du lịch", isOn: Binding(get: { activeCount > 0 }, set: { on in Task { await setTravelMode(on) } }))
                        .accessibilityIdentifier("travel-mode-switch")
                    if activeCount > 0 {
                        MPText("Đang bật \(activeCount) chuyến. Giao dịch mới chỉ tự gắn khi đúng một chuyến phù hợp với ví.", style: .secondary)
                    } else {
                        MPText("Chưa bật chuyến nào. Giao dịch mới sẽ không tự gắn chế độ du lịch.", style: .secondary)
                    }
                }
            }
            if let queue, overlay.contains(where: { if case .travel = $0.payload { true } else { false } }) {
                MPFinancialQueueStatus(queue: queue)
            }
            if let error { MPErrorView(title: "Không tải được chế độ du lịch", detail: error) { Task { await load() } } }
            if events.isEmpty { MPEmptyView(title: "Chưa có chuyến đi", detail: "Tạo một sự kiện để gắn giao dịch du lịch.") }
            let activeEvents = TravelEventSelectionPolicy.active(events)
            let endedEvents = TravelEventSelectionPolicy.ended(events)
            let completedEvents = TravelEventSelectionPolicy.completed(events)
            if !activeEvents.isEmpty {
                MPText("ĐANG ÁP DỤNG", style: .secondary).accessibilityAddTraits(.isHeader)
                eventList(activeEvents)
            }
            if !endedEvents.isEmpty {
                MPText("ĐÃ KẾT THÚC", style: .secondary).accessibilityAddTraits(.isHeader)
                eventList(endedEvents)
            }
            if !completedEvents.isEmpty {
                MPText("ĐÃ HOÀN TẤT", style: .secondary).accessibilityAddTraits(.isHeader)
                eventList(completedEvents)
            }

        }.padding(MPMetrics.pagePadding) }
    }

    private func eventList(_ rows: [TravelEventModel]) -> some View {
        MPSurfaceCard(style: TravelReferencePresentation.listSurfaceStyle) {
            VStack(spacing: TravelReferencePresentation.rowSpacing) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, event in
                    if index > 0 { MPInsetDivider() }
                    MPGroupedRow { travelRow(event) }
                        .contentShape(Rectangle())
                        .onTapGesture { detailEvent = event }
                }
            }
        }
        .accessibilityIdentifier("travel-events-list")
    }

    private func travelRow(_ event: TravelEventModel) -> some View {
        HStack(alignment: .top, spacing: MPMetrics.sectionSpacing) {
            MPTransactionGlyph(
                systemName: event.glyph,
                tone: event.active ? "categoryIncome" : "categoryNeutral",
                size: 32
            )
            VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                HStack(alignment: .firstTextBaseline, spacing: MPMetrics.rowSpacing) {
                    MPText(event.name, style: .emphasis).lineLimit(2)
                    MPStatusBadge(text: event.active ? "Đang bật" : "Đã tắt", tone: event.active ? .success : .muted)
                    if projection.pendingIDs.contains(event.id) { MPStatusBadge(text: "Chờ đồng bộ", tone: .muted) }
                }
                MPText(eventDateLabel(event), style: .secondary)
                if let count = event.transactionCount {
                    MPText(count == 0 ? "Chưa có giao dịch" : "Đã chi \(MPFormat.money(event.spentTotal ?? 0, masked: masked)) · \(count) giao dịch", style: .secondary)
                }
                MPText(event.walletID.map { walletID in wallets.first(where: { $0.id == walletID })?.name ?? "Ví riêng" } ?? "Tất cả ví", style: .secondary)
                if let context = event.context?.trimmingCharacters(in: .whitespacesAndNewlines), !context.isEmpty {
                    MPText(context, style: .secondary).lineLimit(1)
                }
            }
            Spacer(minLength: MPMetrics.rowSpacing)
            VStack(alignment: .trailing, spacing: MPMetrics.rowSpacing) {
                if !event.isCompleted {
                    MPButton(event.active ? "Tắt" : "Bật", style: event.active ? .destructive : .secondary, fullWidth: false) { Task { await toggle(event) } }
                        .accessibilityIdentifier("travel-toggle-\(event.id)")
                }
                HStack(spacing: MPMetrics.rowSpacing) {
                    MPButton("Sửa", style: .plain, fullWidth: false) { beginEditing(event) }
                        .accessibilityIdentifier("travel-edit-\(event.id)")
                    MPButton("Xóa", style: .plain, fullWidth: false) { deleteTarget = event }
                        .accessibilityIdentifier("travel-delete-\(event.id)")
                    MPOverflowMenu(label: "Tùy chọn \(event.name)", actions: [
                        MPOverflowAction(title: "Sửa") { beginEditing(event) },
                        MPOverflowAction(title: "Xóa") { deleteTarget = event }
                    ])
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: MPMetrics.hitTarget, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("travel-row-\(event.id)")
    }

    private var editorContent: some View {
        MPEditorScaffold(title: editTarget == nil ? "Chuyến đi mới" : "Sửa chuyến đi", isBusy: saving, onCancel: { adding = false }) {
            MPText("Chỉ giao dịch thu/chi tạo mới mới tự nhận chuyến đang bật. Giao dịch định kỳ, chuyển ví và điều chỉnh số dư không tự gắn.", style: .secondary)
            MPTextField(title: "Tên", text: $name)
            MPTextEditor(title: "Mô tả", text: $context)
            MPOptionSelector(title: "Biểu tượng", options: TravelIcon.options.map { MPSelectionOption(id: $0.key, label: $0.label) }, selectionID: $iconKey, emptyLabel: "Mặc định", iconName: TravelIcon.symbol(for: iconKey, fallback: "airplane"), accessibilityIdentifier: "travel-icon")
            MPWalletField(title: "Phạm vi ví", wallets: wallets, selectionID: $walletScopeID, allOption: MPSelectionOption(id: TravelWalletScope.all, label: "Tất cả ví"), emptyLabel: "Tất cả ví")
            MPOptionalDateField(title: "Ngày bắt đầu", value: $startsOn, timeZone: accountTimezone, accessibilityIdentifier: "travel-start")
            MPOptionalDateField(title: "Ngày kết thúc", value: $endsOn, timeZone: accountTimezone, accessibilityIdentifier: "travel-end")
            if let error { MPStatusMessage(text: error, tone: .danger) }
        } footer: {
            MPButton("Lưu", isLoading: saving) { Task { await save() } }
        }
    }

    private func followQueue() { overlay = queue?.overlay(since: baseSequence) ?? [] }

    /// Queues a trip write when the server can replay it, otherwise sends it online as before.
    private func submit(_ change: TravelChange, key: UUID = UUID(), online: () async throws -> Void) async throws {
        if let offlineQueue {
            _ = try await offlineQueue.submit(.travel(change), key: key)
            followQueue()
        } else {
            try await online()
        }
    }

    private func load() async {
        if serverEvents.isEmpty { await APIClient.paintFromDevice { try await fetch() } }
        do { try await fetch(); self.error = nil }
        catch { self.error = "Không thể tải sự kiện du lịch." }
    }

    private func fetch() async throws {
            let started = queue?.ackSequence ?? 0
            async let eventList = api.travelEvents(ownerID: ownerID)
            async let walletList = api.wallets()
            async let profile = api.profile()
            let fresh = try await eventList
            wallets = (try? await walletList) ?? []
            if let owner = try? await profile { accountTimezone = owner.timezone }
            // A read that raced a confirmed write could count it twice; keep the older base then.
            if queue?.acceptsRead(startedAt: started) ?? true {
                serverEvents = fresh
                baseSequence = started
            }
            followQueue()
            if let ownerID {
                await TravelEventContextCache.shared.store(ownerID: ownerID, events: events)
                if !APIClient.readsDeviceOnly { await persistTravelEvents(fresh) }
            }
    }
    private func persistTravelEvents(_ events: [TravelEventModel]) async {
        guard let ownerID, let snapshotCache else { return }
        try? await snapshotCache.mergeTravelEvents(ownerID: ownerID, events: events, timezone: accountTimezone)
    }
    private func toggle(_ event: TravelEventModel) async {
        let target = !event.active
        do {
            try await submit(TravelChange(kind: target ? .activate : .deactivate, eventID: event.id)) {
                _ = try await api.setTravelEventActive(id: event.id, active: target); await load()
            }
            await cacheProjection()
        } catch { self.error = "Không thể cập nhật chế độ du lịch." }
    }
    private func cacheProjection() async {
        if let ownerID { await TravelEventContextCache.shared.store(ownerID: ownerID, events: events) }
    }
    private func toggleCompleted(_ event: TravelEventModel) async {
        let target = !event.isCompleted
        do {
            try await submit(TravelChange(kind: target ? .complete : .reopen, eventID: event.id)) {
                _ = try await api.setTravelEventCompleted(id: event.id, completed: target); await load()
            }
            await cacheProjection()
            error = nil
        } catch { self.error = "Không thể cập nhật trạng thái chuyến." }
    }
    /// Off stops every active trip from auto-linking. On needs one unambiguous trip to switch on.
    private func setTravelMode(_ on: Bool) async {
        do {
            if on {
                let open = events.filter { !$0.isCompleted }
                guard open.count == 1, let only = open.first else {
                    error = open.isEmpty ? "Hãy tạo một chuyến đi trước khi bật chế độ du lịch." : "Có nhiều chuyến đi: hãy bật chuyến bạn muốn ở danh sách bên dưới."
                    return
                }
                try await submit(TravelChange(kind: .activate, eventID: only.id)) { _ = try await api.setTravelEventActive(id: only.id, active: true) }
            } else {
                for event in TravelEventSelectionPolicy.active(events) {
                    try await submit(TravelChange(kind: .deactivate, eventID: event.id)) { _ = try await api.setTravelEventActive(id: event.id, active: false) }
                }
            }
            error = nil
            if offlineQueue == nil { await load() } else { await cacheProjection() }
        } catch { self.error = "Không thể cập nhật chế độ du lịch. Cần kết nối mạng." }
    }
    private func resetEditor() { draftID = UUID().uuidString.lowercased(); draftKey = UUID(); iconKey = ""; name = ""; context = ""; startsOn = ""; endsOn = ""; walletScopeID = TravelWalletScope.all }
    private func beginEditing(_ event: TravelEventModel) {
        if editTarget?.id == event.id {
            editTarget = event
            adding = true
            return
        }
        editTarget = event; iconKey = event.iconKey ?? ""; name = event.name; context = event.context ?? ""; startsOn = event.startsOn ?? ""; endsOn = event.endsOn ?? ""; walletScopeID = event.walletID ?? TravelWalletScope.all; adding = true
    }
    private func eventDateLabel(_ event: TravelEventModel) -> String {
        switch (event.startsOn, event.endsOn) {
        case let (start?, end?): return "\(start) → \(end)"
        case let (start?, nil): return "Từ \(start) · Không giới hạn ngày kết thúc"
        case let (nil, end?): return "Đến \(end) · Không giới hạn ngày bắt đầu"
        default: return "Không giới hạn ngày"
        }
    }
    private func save() async {
        guard !saving else { return }
        guard TravelEventDraftValidator.isValid(name: name, startsOn: startsOn, endsOn: endsOn) else {
            error = "Tên chuyến và khoảng ngày không hợp lệ."
            return
        }
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedContext = context.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = TravelEventInputModel(
            name: trimmedName,
            context: trimmedContext.isEmpty ? nil : trimmedContext,
            startsOn: startsOn.isEmpty ? nil : startsOn,
            endsOn: endsOn.isEmpty ? nil : endsOn,
            walletID: walletScopeID == TravelWalletScope.all ? nil : walletScopeID,
            active: editTarget?.active ?? false,
            iconKey: iconKey.isEmpty ? nil : iconKey
        )
        let targetID = editTarget?.id
        saving = true
        defer { saving = false }
        do {
            if let targetID {
                try await submit(TravelChange(kind: .update, eventID: targetID, input: input), key: draftKey) {
                    _ = try await api.updateTravelEvent(id: targetID, input: input)
                }
            } else {
                let id = draftID
                try await submit(TravelChange(kind: .create, eventID: id, input: input), key: draftKey) {
                    _ = try await api.createTravelEvent(input)
                }
            }
            resetEditor()
            editTarget = nil
            adding = false
            if offlineQueue == nil { await load() } else { await cacheProjection() }
        } catch {
            draftID = UUID().uuidString.lowercased(); draftKey = UUID()
            self.error = offlineQueue == nil ? "Không thể lưu chuyến đi. Cần kết nối mạng." : "Không thể lưu chuyến đi trên thiết bị. Hãy thử lại."
        }
    }
    private func remove(_ event: TravelEventModel) async {
        detailEvent = nil
        do {
            try await submit(TravelChange(kind: .delete, eventID: event.id)) { try await api.deleteTravelEvent(id: event.id); await load() }
            await cacheProjection()
        } catch { self.error = "Không thể xóa chuyến đi. Cần kết nối mạng." }
    }
}

/// Trip detail: totals, the ledger of linked transactions grouped by day, and trip actions.
struct TravelLedgerView: View {
    let api: FinanceAPI
    let event: TravelEventModel
    let wallets: [WalletModel]
    let timezone: String
    /// The trip was created on this device and has not reached the server, so it has no ledger yet.
    var localOnly = false
    let onBack: () -> Void
    let onEdit: (TravelEventModel) -> Void
    let onDelete: (TravelEventModel) -> Void
    /// Completes or reopens the trip (queued when offline); the screen reloads its ledger afterwards.
    let onToggleCompleted: (TravelEventModel) async -> Void
    @Environment(\.mpFinancialValuesMasked) private var masked
    @State private var ledger: TravelLedgerModel?
    @State private var categories: [CategoryModel] = []
    @State private var error: String?
    @State private var busy = false

    /// The list's view of the trip, which already includes writes still waiting to sync.
    private var current: TravelEventModel { event }

    var body: some View {
        ScrollView { VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
            MPScreenHeader(title: current.name, leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
            MPSurfaceCard(style: .reference) {
                VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                    MPText(current.isCompleted ? "Đã hoàn tất" : (current.active ? "Đang bật" : "Đã tắt"), style: .secondary)
                    if localOnly { MPText("Chuyến tạo trên máy này, chưa đồng bộ. Giao dịch gắn chuyến sẽ hiện ở đây sau khi đồng bộ.", style: .secondary) }
                    if let ledger {
                        MPText("Đã chi \(MPFormat.money(ledger.expenseTotal, masked: masked))", style: .title)
                        MPText("Thu \(MPFormat.money(ledger.incomeTotal, masked: masked)) · \(ledger.transactions.count) giao dịch", style: .secondary)
                    }
                    HStack {
                        MPButton(current.isCompleted ? "Mở lại" : "Đánh dấu hoàn tất", style: .secondary, fullWidth: false) { Task { await toggleCompleted() } }
                            .accessibilityIdentifier("travel-complete")
                        MPButton("Sửa", style: .plain, fullWidth: false) { onEdit(current) }
                        MPButton("Xóa", style: .plain, fullWidth: false) { onDelete(current) }
                    }
                }
            }
            if let error { MPErrorView(title: "Không tải được sổ giao dịch", detail: error) { Task { await load() } } }
            if let ledger {
                if ledger.transactions.isEmpty {
                    MPEmptyView(title: "Chưa có giao dịch", detail: "Giao dịch gắn với chuyến này sẽ hiện ở đây.")
                } else {
                    ForEach(days(ledger.transactions), id: \.day) { group in
                        MPText(group.day, style: .secondary).accessibilityAddTraits(.isHeader)
                        MPSurfaceCard(style: .reference) {
                            VStack(spacing: MPMetrics.rowSpacing) {
                                ForEach(Array(group.rows.enumerated()), id: \.element.id) { index, row in
                                    if index > 0 { MPInsetDivider() }
                                    MPTransactionRow(transaction: row, category: categories.first { $0.id == row.categoryID }, timeZone: TimeZone(identifier: timezone) ?? .current, masked: masked)
                                }
                            }
                        }
                    }
                }
            }
        }.padding(MPMetrics.pagePadding) }
        .background(MPColor.canvas.ignoresSafeArea())
        .accessibilityIdentifier("travel-ledger")
        .task { await load() }
        .onChange(of: localOnly) { _, _ in Task { await load() } }
    }

    private func days(_ rows: [TransactionModel]) -> [(day: String, rows: [TransactionModel])] {
        var order: [String] = []
        var buckets: [String: [TransactionModel]] = [:]
        for row in rows {
            let key = String(row.occurredAt.prefix(10))
            if buckets[key] == nil { order.append(key) }
            buckets[key, default: []].append(row)
        }
        return order.map { (day: $0, rows: buckets[$0] ?? []) }
    }

    private func load() async {
        guard !localOnly else { ledger = nil; error = nil; return }
        do {
            async let result = api.travelLedger(id: event.id)
            async let cats = api.categories()
            ledger = try await result
            categories = (try? await cats) ?? []
            error = nil
        } catch { self.error = "Không thể tải sổ giao dịch của chuyến." }
    }

    private func toggleCompleted() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await onToggleCompleted(current)
        if !localOnly { await load() }
    }
}

enum TravelEventDraftValidator {
    static func isValid(name: String, startsOn: String, endsOn: String) -> Bool {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        func validDate(_ value: String) -> Bool {
            guard value.isEmpty else {
                guard let parsed = MPFormat.parseCalendarDate(value) else { return false }
                return MPFormat.calendarDateString(parsed) == value
            }
            return true
        }
        guard validDate(startsOn), validDate(endsOn) else { return false }
        return startsOn.isEmpty || endsOn.isEmpty || startsOn <= endsOn
    }
}

enum ObligationReferencePresentation {
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let rowSpacing = MPMetrics.rowSpacing
}

enum ObligationRepaymentPolicy {
    static func expectedTransactionType(for obligation: ObligationModel) -> String {
        obligation.direction == "borrowed" ? "expense" : "income"
    }

    static func candidates(for obligation: ObligationModel, transactions: [TransactionModel]) -> [TransactionModel] {
        guard obligation.remainingAmount > 0 else { return [] }
        return transactions
            .filter {
                !obligation.repaymentTransactionIDs.contains($0.id)
                    && $0.type == expectedTransactionType(for: obligation)
                    && $0.amount > 0
                    && $0.amount <= obligation.remainingAmount
                    && $0.transferID == nil
                    && $0.creditKind == nil
                    && $0.adjustmentDirection == nil
            }
            .sorted { $0.occurredAt > $1.occurredAt }
    }
}

struct ObligationsView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    @State private var obligations: [ObligationModel] = []
    @State private var transactions: [TransactionModel] = []
    @State private var loading = true
    @State private var error: String?
    @State private var repaymentTarget: ObligationModel?
    @State private var selectedTransactionID = ""
    @State private var linking = false
    @State private var editorTarget: ObligationModel?
    @State private var archiveTarget: ObligationModel?
    @State private var showEditor = false
    @State private var saving = false
    @State private var direction = "borrowed"
    @State private var principalAmount = ""
    @State private var counterparty = ""
    @State private var dueDate = Date()
    @State private var note = ""
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var saveBlockedByConflict = false
    @State private var loadGeneration = 0
    @State private var showArchived = false
    @State private var archivedRows: [ObligationModel] = []
    @State private var unlinkTarget: (obligation: ObligationModel, transaction: TransactionModel)?
    @State private var payTarget: ObligationModel?
    @State private var payAmount = ""
    @State private var payWalletID = ""
    @State private var payCategoryID = ""
    @State private var payDate = Date()
    @State private var payNote = ""
    @State private var payWallets: [WalletModel] = []
    @State private var payCategories: [CategoryModel] = []
    @State private var paying = false
    @State private var payError: String?

    var body: some View {
        Group {
            if showEditor {
                editorContent
            } else {
                listContent
            }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .task { await load() }
        .refreshable { await load() }
        .mpConfirmDialog(
            isPresented: Binding(get: { archiveTarget != nil }, set: { if !$0 && !saving { archiveTarget = nil } }),
            title: "Lưu trữ khoản vay?",
            message: "Lịch sử trả gốc được giữ lại. Khoản này sẽ không còn xuất hiện trong danh sách đang theo dõi.",
            confirmTitle: "Lưu trữ"
        ) {
            if let target = archiveTarget { Task { await archive(target) } }
        }
        .mpFormBottomSheet(
            isPresented: Binding(get: { repaymentTarget != nil }, set: { if !$0 && !linking { repaymentTarget = nil } }),
            title: "Gắn giao dịch trả gốc",
            accessibilityIdentifier: "obligation-repayment-editor",
            isDismissDisabled: linking,
            onClose: { if !linking { repaymentTarget = nil } }
        ) {
            if let repaymentTarget {
                MPText(repaymentTarget.counterparty, style: .emphasis)
                MPText("Còn lại \(MPFormat.money(repaymentTarget.remainingAmount)) · \(repaymentTarget.direction == "borrowed" ? "chọn khoản chi" : "chọn khoản thu")", style: .secondary)
                MPOptionSelector(
                    title: "Giao dịch",
                    options: candidateTransactions(for: repaymentTarget).map { MPSelectionOption(id: $0.id, label: transactionLabel($0)) },
                    selectionID: $selectedTransactionID,
                    emptyLabel: "Chọn giao dịch trả gốc",
                    accessibilityIdentifier: "obligation-repayment-transaction"
                )
                if candidateTransactions(for: repaymentTarget).isEmpty {
                    MPText("Chưa có giao dịch phù hợp. Tạo giao dịch thu/chi trước rồi quay lại gắn trả gốc.", style: .secondary)
                }
                if let error { MPStatusMessage(text: error, tone: .danger) }
            }
        } footer: {
            MPButton("Gắn giao dịch", isLoading: linking, isDisabled: selectedTransactionID.isEmpty) { Task { await linkRepayment() } }
        }
        .mpConfirmDialog(
            isPresented: Binding(get: { unlinkTarget != nil }, set: { if !$0 && !saving { unlinkTarget = nil } }),
            title: "Gỡ liên kết trả gốc?",
            message: "Giao dịch vẫn nằm trong sổ; chỉ số tiền còn nợ của khoản này tăng lại.",
            confirmTitle: "Gỡ liên kết"
        ) {
            if let target = unlinkTarget { Task { await unlink(target.obligation, target.transaction) } }
        }
        .mpFormBottomSheet(
            isPresented: Binding(get: { payTarget != nil }, set: { if !$0 && !paying { payTarget = nil } }),
            title: payTarget?.direction == "lent" ? "Ghi khoản được trả" : "Ghi trả nợ",
            accessibilityIdentifier: "obligation-pay-editor",
            isDismissDisabled: paying,
            onClose: { if !paying { payTarget = nil } }
        ) {
            if let payTarget {
                MPText("\(payTarget.counterparty) · còn lại \(MPFormat.money(payTarget.remainingAmount))", style: .emphasis)
                MPAmountField(title: "Số tiền", text: $payAmount, presentation: .transaction)
                MPOptionSelector(title: "Ví", options: payWallets.map { MPSelectionOption(id: $0.id, label: $0.name) }, selectionID: $payWalletID, emptyLabel: "Chọn ví", accessibilityIdentifier: "obligation-pay-wallet")
                MPOptionSelector(title: "Danh mục", options: payCategoryOptions(for: payTarget), selectionID: $payCategoryID, emptyLabel: "Chọn danh mục", accessibilityIdentifier: "obligation-pay-category")
                MPDateField(title: "Ngày", date: $payDate, timeZone: accountTimezone)
                MPTextField(title: "Ghi chú", text: $payNote)
                MPText(payTarget.direction == "lent" ? "Tạo một khoản thu và gắn vào khoản cho vay này." : "Tạo một khoản chi và gắn vào khoản vay này.", style: .secondary)
                if let payError { MPStatusMessage(text: payError, tone: .danger) }
            }
        } footer: {
            MPButton("Ghi và gắn", isLoading: paying, isDisabled: payWalletID.isEmpty || payCategoryID.isEmpty || payAmount.isEmpty) { Task { await pay() } }
        }
    }

    private func payCategoryOptions(for obligation: ObligationModel) -> [MPSelectionOption] {
        let kind = ObligationRepaymentPolicy.expectedTransactionType(for: obligation)
        return payCategories.filter { $0.kind == kind && $0.isActive != false }.map { MPSelectionOption(id: $0.id, label: $0.name) }
    }

    private func beginPay(_ obligation: ObligationModel) {
        payTarget = obligation
        payAmount = String(obligation.remainingAmount)
        payDate = Date()
        payNote = ""
        payError = nil
        Task {
            async let wallets = api.wallets()
            async let categories = api.categories()
            payWallets = TransactionsViewModel.ordinaryTransactionWallets((try? await wallets) ?? [])
            payCategories = (try? await categories) ?? []
            if payWalletID.isEmpty || !payWallets.contains(where: { $0.id == payWalletID }) { payWalletID = payWallets.first?.id ?? "" }
            payCategoryID = ""
        }
    }

    /// Two calls: record the money movement, then link it. If linking fails the transaction already
    /// exists, so the message says so and the owner can link it from "Gắn trả gốc".
    private func pay() async {
        guard let target = payTarget, !paying else { return }
        guard let amount = MPFormat.parsePositiveInteger(payAmount), amount <= target.remainingAmount else {
            payError = "Nhập số tiền lớn hơn 0 và không vượt quá số còn lại."
            return
        }
        paying = true
        defer { paying = false }
        var created: TransactionModel?
        do {
            let transaction = try await api.createTransaction(TransactionInputModel(
                walletID: payWalletID, categoryID: payCategoryID, jarID: nil,
                type: ObligationRepaymentPolicy.expectedTransactionType(for: target), amount: amount,
                occurredAt: MPFormat.instantString(payDate),
                note: payNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : payNote.trimmingCharacters(in: .whitespacesAndNewlines),
                includedInReports: true, travelEventID: nil, autoLinkTravel: false
            ))
            created = transaction
            _ = try await api.linkObligationRepayment(obligationID: target.id, transactionID: transaction.id)
            payTarget = nil
            await load()
        } catch {
            if created != nil {
                payError = "Đã ghi giao dịch nhưng chưa gắn được vào khoản này. Hãy dùng \"Gắn trả gốc\" để gắn lại."
                payTarget = nil
                await load()
            } else {
                payError = (error as? APIError)?.userMessage ?? "Không ghi được giao dịch. Cần kết nối mạng."
            }
        }
    }

    private func unlink(_ obligation: ObligationModel, _ transaction: TransactionModel) async {
        guard !saving else { return }
        saving = true
        defer { saving = false; unlinkTarget = nil }
        do {
            _ = try await api.unlinkObligationRepayment(obligationID: obligation.id, transactionID: transaction.id)
            await load()
        } catch {
            self.error = "Không thể gỡ liên kết. Cần kết nối mạng."
        }
    }

    private func toggleArchived() async {
        showArchived.toggle()
        if showArchived {
            do { archivedRows = try await api.archivedObligations(); error = nil }
            catch { self.error = "Không tải được các khoản đã lưu trữ." }
        }
    }

    private var listContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: ObligationReferencePresentation.sectionSpacing) {
                MPScreenHeader(title: "Sổ nợ", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                MPText("Theo dõi khoản tôi vay và tôi cho vay. Gắn giao dịch trả gốc để cập nhật số còn lại.", style: .secondary)
                if let error, !obligations.isEmpty {
                    MPStatusMessage(text: error, tone: .danger)
                }
                if loading && obligations.isEmpty {
                    MPLoadingView(label: "Đang tải sổ nợ…")
                } else if let error, obligations.isEmpty {
                    MPErrorView(title: "Không tải được sổ nợ", detail: error) { Task { await load() } }
                } else if obligations.isEmpty && !showArchived {
                    MPEmptyView(title: "Chưa có khoản vay/nợ", detail: "Chọn Vay/nợ trong Thêm giao dịch để bắt đầu theo dõi.")
                } else {
                    let rows = showArchived ? archivedRows : obligations
                    if showArchived && rows.isEmpty { MPEmptyView(title: "Chưa có khoản đã lưu trữ", detail: "Khoản đã lưu trữ và lịch sử trả gốc sẽ hiện ở đây.") }
                    MPSurfaceCard(style: .grouped) {
                        VStack(spacing: 0) {
                            ForEach(Array(rows.enumerated()), id: \.element.id) { index, obligation in
                                if index > 0 { MPInsetDivider() }
                                obligationRow(obligation, archived: showArchived)
                            }
                        }
                    }
                }
                MPButton(showArchived ? "Xem khoản đang theo dõi" : "Xem khoản đã lưu trữ", style: .plain, fullWidth: false) { Task { await toggleArchived() } }
                    .accessibilityIdentifier("obligation-toggle-archived")
            }
            .padding(MPMetrics.pagePadding)
        }
    }

    private var editorContent: some View {
        MPEditorScaffold(title: "Sửa khoản vay/nợ", isBusy: saving, onCancel: { if !saving { showEditor = false } }) {
            MPOptionSelector(title: "Chiều khoản vay", options: [MPSelectionOption(id: "borrowed", label: "Tôi vay"), MPSelectionOption(id: "lent", label: "Tôi cho vay")], selectionID: $direction, accessibilityIdentifier: "obligation-edit-direction")
            MPAmountField(title: "Tiền gốc", text: $principalAmount, presentation: .transaction)
            MPTextField(title: "Đối tác", text: $counterparty, accessibilityIdentifier: "obligation-edit-counterparty")
            MPDateField(title: "Ngày đến hạn", date: $dueDate, timeZone: accountTimezone)
                .accessibilityIdentifier("obligation-edit-due-on")
            MPTextEditor(title: "Ghi chú", text: $note, placeholder: "Không bắt buộc")
            MPText("Thay đổi được kiểm tra bằng phiên bản hiện tại; nếu dữ liệu đã đổi ở nơi khác, hãy hủy bản nháp, tải lại rồi mở lại khoản này.", style: .secondary)
            if let error {
                MPStatusMessage(text: error, tone: .danger)
                if saveBlockedByConflict {
                    MPButton("Hủy và tải lại", style: .secondary, isDisabled: saving) {
                        reloadAfterConflict()
                    }
                }
            }
        } footer: {
            MPButton("Lưu", isLoading: saving, isDisabled: saveBlockedByConflict) { Task { await saveEdit() } }
        }
    }

    @ViewBuilder
    private func obligationRow(_ obligation: ObligationModel, archived: Bool = false) -> some View {
        MPGroupedRow {
            VStack(alignment: .leading, spacing: ObligationReferencePresentation.rowSpacing) {
                HStack(alignment: .firstTextBaseline, spacing: ObligationReferencePresentation.rowSpacing) {
                    MPTransactionGlyph(systemName: obligation.direction == "borrowed" ? "arrow.down.left" : "arrow.up.right", tone: obligation.direction == "borrowed" ? "categoryExpense" : "categoryIncome", size: 30)
                    VStack(alignment: .leading, spacing: 2) {
                        MPText(obligation.counterparty, style: .emphasis)
                        MPText(obligation.direction == "borrowed" ? "Tôi vay" : "Tôi cho vay", style: .secondary)
                    }
                    Spacer(minLength: 0)
                    MPText(MPFormat.money(obligation.remainingAmount), style: .emphasis)
                }
                HStack {
                    MPText("Đã trả \(MPFormat.money(obligation.repaidAmount)) / \(MPFormat.money(obligation.principalAmount))", style: .secondary)
                    Spacer(minLength: 0)
                    MPText("Hạn \(obligation.dueOn)", style: .secondary)
                }
                if let note = obligation.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
                    MPText(note, style: .secondary).lineLimit(2)
                }
                repaymentHistory(obligation, archived: archived)
                if !archived {
                    if obligation.remainingAmount > 0 {
                        MPButton(obligation.direction == "lent" ? "Ghi khoản được trả" : "Ghi trả nợ") { beginPay(obligation) }
                            .accessibilityIdentifier("obligation-pay-\(obligation.id)")
                    }
                    MPButton("Gắn trả gốc", style: .secondary) {
                        repaymentTarget = obligation
                        selectedTransactionID = ""
                        error = nil
                    }
                    .accessibilityIdentifier("obligation-link-repayment-\(obligation.id)")
                    HStack(spacing: ObligationReferencePresentation.rowSpacing) {
                        MPButton("Sửa", style: .plain, fullWidth: false) { beginEditing(obligation) }
                            .accessibilityIdentifier("obligation-edit-\(obligation.id)")
                        MPButton("Lưu trữ", style: .plain, fullWidth: false) { archiveTarget = obligation }
                            .accessibilityIdentifier("obligation-archive-\(obligation.id)")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func repaymentHistory(_ obligation: ObligationModel, archived: Bool) -> some View {
        let linked = obligation.repaymentTransactionIDs.compactMap { id in transactions.first(where: { $0.id == id }) }
        if !linked.isEmpty {
            MPText("Lịch sử trả gốc", style: .secondary)
            ForEach(linked) { transaction in
                HStack {
                    MPText("\(MPFormat.shortDate(transaction.occurredAt)) · \(MPFormat.money(transaction.amount))", style: .secondary)
                    Spacer(minLength: 0)
                    if !archived {
                        MPButton("Gỡ", style: .plain, fullWidth: false) { unlinkTarget = (obligation, transaction) }
                            .accessibilityIdentifier("obligation-unlink-\(transaction.id)")
                    }
                }
            }
        }
    }

    private func candidateTransactions(for obligation: ObligationModel) -> [TransactionModel] {
        ObligationRepaymentPolicy.candidates(for: obligation, transactions: transactions)
    }

    private func transactionLabel(_ transaction: TransactionModel) -> String {
        let date = MPFormat.shortDate(transaction.occurredAt)
        let note = transaction.note?.trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(MPFormat.money(transaction.amount)) · \(date)" + (note.map { " · \($0)" } ?? "")
    }

    private func beginEditing(_ obligation: ObligationModel) {
        editorTarget = obligation
        direction = obligation.direction
        principalAmount = String(obligation.principalAmount)
        counterparty = obligation.counterparty
        dueDate = MPFormat.parseCalendarDate(obligation.dueOn, timeZone: accountZone) ?? Date()
        note = obligation.note ?? ""
        error = nil
        saveBlockedByConflict = false
        showEditor = true
    }

    private func saveEdit() async {
        guard let editorTarget, !saving, !saveBlockedByConflict else { return }
        let dueOn = MPFormat.calendarDateString(dueDate, timeZone: accountZone)
        guard DebtDraftPolicy.isValid(direction: direction, amount: principalAmount, counterparty: counterparty, dueOn: dueOn),
              let parsed = MPFormat.parsePositiveInteger(principalAmount) else {
            error = "Nhập chiều vay, tiền gốc, đối tác và ngày đến hạn hợp lệ."
            return
        }
        saving = true
        defer { saving = false }
        do {
            _ = try await api.updateObligation(
                id: editorTarget.id,
                input: ObligationUpdateInputModel(
                    direction: direction,
                    principalAmount: parsed,
                    counterparty: counterparty.trimmingCharacters(in: .whitespacesAndNewlines),
                    dueOn: dueOn.trimmingCharacters(in: .whitespacesAndNewlines),
                    note: note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : note.trimmingCharacters(in: .whitespacesAndNewlines),
                    expectedVersion: editorTarget.version
                )
            )
            showEditor = false
            self.editorTarget = nil
            saveBlockedByConflict = false
            await load()
        } catch {
            if isConflict(error) {
                saveBlockedByConflict = true
                self.error = "Khoản vay đã được thay đổi ở nơi khác. Hãy tải lại phiên bản mới trước khi sửa tiếp."
            } else if let apiError = error as? APIError {
                self.error = apiError.userMessage
            } else {
                self.error = "Không thể sửa khoản vay/nợ. Bạn có thể kiểm tra lại và lưu lại."
            }
        }
    }

    private func reloadAfterConflict() {
        showEditor = false
        editorTarget = nil
        error = nil
        saveBlockedByConflict = false
        Task { await load() }
    }

    private var accountZone: TimeZone {
        TimeZone(identifier: accountTimezone) ?? .current
    }

    private func isConflict(_ error: Error) -> Bool {
        switch error {
        case APIError.http(let status): return status == 409
        case APIError.problem(let problem): return problem.status == 409 || problem.code == "obligation_conflict" || problem.code == "obligation_repayment_conflict"
        default: return false
        }
    }

    private func archive(_ obligation: ObligationModel) async {
        guard !saving else { return }
        saving = true
        defer {
            saving = false
            archiveTarget = nil
        }
        let previous = obligations
        obligations.removeAll { $0.id == obligation.id }
        do {
            try await api.archiveObligation(id: obligation.id, expectedVersion: obligation.version)
            await load()
        } catch {
            obligations = previous
            self.error = "Không thể lưu trữ khoản vay/nợ. Dữ liệu có thể đã thay đổi; hãy tải lại rồi thử lại."
        }
    }

    private func load() async {
        loadGeneration &+= 1
        let generation = loadGeneration
        loading = true
        if obligations.isEmpty {
            await APIClient.paintFromDevice {
                let rows = try await api.obligations()
                let ledger = (try? await api.transactions()) ?? []
                guard generation == loadGeneration else { return }
                obligations = rows
                transactions = ledger
            }
        }
        do {
            async let obligationRows = api.obligations()
            async let transactionRows = api.transactions()
            let fetchedObligations = try await obligationRows
            let fetchedTransactions = (try? await transactionRows) ?? []
            let fetchedProfile = try? await api.profile()
            guard generation == loadGeneration else { return }
            obligations = fetchedObligations
            transactions = fetchedTransactions
            if let fetchedProfile {
                accountTimezone = fetchedProfile.timezone
            }
            error = nil
        } catch {
            guard generation == loadGeneration else { return }
            self.error = "Không thể tải sổ nợ."
        }
        if generation == loadGeneration { loading = false }
    }

    private func linkRepayment() async {
        guard let repaymentTarget, !selectedTransactionID.isEmpty, !linking else { return }
        linking = true
        defer { linking = false }
        do {
            _ = try await api.linkObligationRepayment(obligationID: repaymentTarget.id, transactionID: selectedTransactionID)
            self.repaymentTarget = nil
            await load()
        } catch {
            self.error = "Không thể gắn giao dịch trả gốc. Hãy kiểm tra chiều giao dịch và số còn lại."
        }
    }
}

enum PortfolioReferencePresentation {
    /// "1.50000000" -> "1,5": quantities read the way a person says them.
    static func quantity(_ raw: String?) -> String {
        guard var text = raw, !text.isEmpty else { return "0" }
        if text.contains(".") {
            while text.hasSuffix("0") { text.removeLast() }
            if text.hasSuffix(".") { text.removeLast() }
        }
        return text.replacingOccurrences(of: ".", with: ",")
    }

    static func tone(_ value: Int64?) -> MPTransactionAmountTone {
        guard let value, value != 0 else { return .neutral }
        return value > 0 ? .income : .expense
    }

    /// "Lãi 1.200.000 ₫ (+4,2%)". The percentage is omitted without a positive cost.
    static func change(_ pnl: Int64, cost: Int64, masked: Bool) -> String {
        let word = pnl > 0 ? "Lãi" : (pnl < 0 ? "Lỗ" : "Hòa vốn")
        let amount = pnl == 0 ? "" : " " + MPFormat.money(pnl == Int64.min ? Int64.max : abs(pnl), masked: masked)
        guard cost > 0, pnl != 0 else { return word + amount }
        let percent = String(format: "%+.1f%%", Double(pnl) / Double(cost) * 100).replacingOccurrences(of: ".", with: ",")
        return "\(word)\(amount) (\(percent))"
    }

    struct Hero: Equatable {
        var label: String
        var value: String
        var change: String?
        var changeValue: Int64?
        var footnote: String?
    }

    /// Totals only compare holdings that actually have a price; unknown is never zero.
    static func hero(_ summary: PortfolioSummaryModel, masked: Bool) -> Hero {
        let held = summary.positions.filter { quantity($0.quantity) != "0" }
        let priced = held.filter { $0.marketValue != nil }
        let missing = held.count - priced.count
        guard !priced.isEmpty else {
            return Hero(label: "Tiền vốn đang giữ", value: MPFormat.money(summary.totalCostBasis, masked: masked),
                        footnote: held.isEmpty ? nil : "Nhập giá hôm nay cho từng tài sản để biết đang lãi hay lỗ.")
        }
        let value = priced.reduce(Int64(0)) { $0 + ($1.marketValue ?? 0) }
        let cost = priced.reduce(Int64(0)) { $0 + $1.costBasis }
        let pnl = value - cost
        return Hero(label: missing == 0 ? "Giá trị hôm nay" : "Giá trị hôm nay (phần đã có giá)",
                    value: MPFormat.money(value, masked: masked),
                    change: change(pnl, cost: cost, masked: masked), changeValue: pnl,
                    footnote: missing == 0 ? "Tiền vốn \(MPFormat.money(cost, masked: masked))"
                        : "Còn \(missing) tài sản chưa có giá nên chưa được tính vào tổng.")
    }

    static func summaryItems(_ summary: PortfolioSummaryModel, masked: Bool) -> [MPMetricItem] {
        [
            MPMetricItem(title: "Giá vốn", value: MPFormat.money(summary.totalCostBasis), masked: masked),
            MPMetricItem(
                title: "Giá trị hiện tại",
                value: summary.totalMarketValue.map(MPFormat.money) ?? (summary.knownMarketValue.map { "Biết được \(MPFormat.money($0))" } ?? "Chưa có giá"),
                masked: masked && summary.totalMarketValue != nil
            ),
            MPMetricItem(
                title: "Lãi/lỗ chưa thực hiện",
                value: summary.totalUnrealizedPnL.map(MPFormat.signedMoney) ?? "Chưa có giá",
                masked: masked && summary.totalUnrealizedPnL != nil
            )
        ]
    }
}

struct PortfolioView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    @Environment(\.mpFinancialValuesMasked) private var masked
    @State private var summary: PortfolioSummaryModel?
    @State private var tradeHistory: [PortfolioTradeModel] = []
    @State private var error: String?
    @State private var symbol = ""
    @State private var assetName = ""
    @State private var tradeAssetID = ""
    @State private var tradeSide = "buy"
    @State private var tradeQuantity = ""
    @State private var tradePrice = ""
    @State private var tradeFee = ""
    @State private var tradeDate = Date()
    @State private var ledgerWallets: [WalletModel] = []
    @State private var ledgerCategories: [CategoryModel] = []
    @State private var settleTradeToWallet = false
    @State private var settlementWalletID = ""
    @State private var settlementPrincipalCategoryID = ""
    @State private var settlementFeeCategoryID = ""
    @State private var settlementPrincipalIncludedInReports = false
    @State private var settlementFeeIncludedInReports = false
    @State private var priceByAsset: [String: String] = [:]
    @State private var assetEditorPresented = false
    @State private var assetEditTarget: PortfolioAssetModel?
    @State private var editSymbol = ""
    @State private var editName = ""
    @State private var editError: String?
    @State private var assetTypeCode = "gold"
    @State private var assetUnitCode = ""
    @State private var tradeEditorPresented = false
    @State private var priceTarget: PortfolioAssetModel?
    @State private var unitTarget: PortfolioAssetModel?
    @State private var unitCatalog: PortfolioMarketCatalogModel?
    @State private var selectedUnitCode = ""
    @State private var sourceMode = "manual"
    @State private var sourceProductID = ""
    @State private var unitSourceError: String?
    @State private var deleteTarget: PortfolioAssetModel?
    @State private var correctionTarget: PortfolioTradeModel?
    @State private var correctionOperation = "replace"
    @State private var correctionReason = ""
    @State private var correctionSide = "buy"
    @State private var correctionQuantity = ""
    @State private var correctionPrice = ""
    @State private var correctionFee = ""
    @State private var correctionDate = Date()
    @State private var correctionNote = ""
    @State private var correctionPreview: PortfolioTradeCorrectionResultModel?
    @State private var correctionSaving = false
    @State private var correctionError: String?
    @State private var correctionIdempotencyKey: String?
    @State private var assetCreateKey: String?
    @State private var assetCreateFingerprint: String?
    @State private var tradeCreateKey: String?
    @State private var tradeCreateFingerprint: String?
    @State private var saving = false
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var detailAssetID: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing * 2) {
                if let asset = detailAsset {
                    assetDetail(asset)
                } else {
                    holdingsList
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .refreshable { await load() }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await load() }
        .mpFullScreenCover(isPresented: $assetEditorPresented) {
            MPEditorScaffold(title: "Thêm tài sản", isBusy: saving, onCancel: { assetEditorPresented = false }) {
                if let catalog = unitCatalog, !catalog.assetTypes.isEmpty {
                    MPOptionSelector(
                        title: "Loại tài sản",
                        options: catalog.assetTypes.map { MPSelectionOption(id: $0.code, label: $0.name) },
                        selectionID: $assetTypeCode,
                        emptyLabel: "Chọn loại tài sản",
                        accessibilityIdentifier: "portfolio-asset-type"
                    )
                    let units = catalog.assetTypes.first(where: { $0.code == assetTypeCode })?.units ?? []
                    MPOptionSelector(
                        title: "Đơn vị",
                        options: units.map { MPSelectionOption(id: $0.code, label: $0.label) },
                        selectionID: $assetUnitCode,
                        emptyLabel: "Chọn đơn vị",
                        accessibilityIdentifier: "portfolio-asset-unit"
                    )
                    MPText("Đơn vị dùng để nhập khối lượng và đơn giá. Bạn phải chọn trước khi lưu.", style: .secondary)
                } else {
                    MPStatusMessage(text: "Chưa tải được danh mục loại tài sản.", tone: .danger)
                }
                MPTextField(title: "Tên", text: $assetName, placeholder: "Vàng nhẫn 9999")
                MPTextField(title: "Mã", text: $symbol, placeholder: "Viết tắt, ví dụ SJC")
                if let error { MPStatusMessage(text: error, tone: .danger) }
            } footer: {
                MPButton(PortfolioReferenceCopy.addAssetAction, isLoading: saving, isDisabled: PortfolioAssetDraftValidator.normalized(symbol: symbol, name: assetName) == nil || assetUnitCode.isEmpty) { Task { await createAsset() } }
                    .accessibilityIdentifier(PortfolioReferenceCopy.addAssetActionAccessibilityID)
            }
        }
        .mpFullScreenCover(
            isPresented: Binding(
                get: { assetEditTarget != nil },
                set: { if !$0 && !saving { assetEditTarget = nil } }
            )
        ) {
            MPEditorScaffold(title: "Sửa tài sản", isBusy: saving, onCancel: { assetEditTarget = nil }) {
                MPTextField(title: "Mã", text: $editSymbol, placeholder: "VN30F")
                MPTextField(title: "Tên", text: $editName, placeholder: "Quỹ chỉ số")
                if let editError { MPStatusMessage(text: editError, tone: .danger) }
            } footer: {
                MPButton("Lưu tài sản", isLoading: saving, isDisabled: PortfolioAssetDraftValidator.normalized(symbol: editSymbol, name: editName) == nil) {
                    Task { await updateAsset() }
                }
                .accessibilityIdentifier("portfolio-save-asset")
            }
        }
        .mpFullScreenCover(isPresented: $tradeEditorPresented) {
            MPEditorScaffold(title: "Ghi giao dịch đầu tư", isBusy: saving, onCancel: { resetTradeEditor() }) {
                MPOptionSelector(title: "Tài sản", options: (summary?.assets ?? []).map { MPSelectionOption(id: $0.id, label: "\($0.symbol) · \($0.name)") }, selectionID: $tradeAssetID, emptyLabel: "Chọn tài sản", accessibilityIdentifier: "portfolio-trade-asset")
                MPWalletSelector(title: "Loại", options: ["buy", "sell"], selection: $tradeSide)
                MPNumberField(title: "Số lượng (\(selectedTradeAsset?.unitLabel ?? "đơn vị"))", text: $tradeQuantity, kind: .decimal, placeholder: "1,5")
                MPAmountField(title: "Đơn giá (đ/\(selectedTradeAsset?.unitLabel ?? "đơn vị"))", text: $tradePrice, groupsDigits: true)
                MPAmountField(title: "Phí", text: $tradeFee, groupsDigits: true)
                MPDateField(title: "Ngày", date: $tradeDate, timeZone: accountTimezone)
                Toggle(tradeSide == "buy" ? "Trừ tiền từ ví" : "Cộng tiền vào ví", isOn: $settleTradeToWallet)
                    .tint(MPColor.primaryAccent)
                    .accessibilityIdentifier("portfolio-trade-settlement-toggle")
                if settleTradeToWallet {
                    MPWalletField(title: "Ví VND", wallets: ledgerWallets.filter { $0.type != "credit" && $0.currency == "VND" }, selectionID: $settlementWalletID, emptyLabel: "Chọn ví", accessibilityIdentifier: "portfolio-trade-settlement-wallet")
                    MPOptionSelector(title: tradeSide == "buy" ? "Danh mục vốn mua" : "Danh mục tiền bán", options: settlementPrincipalCategories.map { MPSelectionOption(id: $0.id, label: $0.name) }, selectionID: $settlementPrincipalCategoryID, emptyLabel: "Chọn danh mục", accessibilityIdentifier: "portfolio-trade-settlement-principal-category")
                    Toggle("Tính dòng vốn vào báo cáo", isOn: $settlementPrincipalIncludedInReports)
                        .tint(MPColor.primaryAccent)
                    if let fee = PortfolioTradeDraftValidator.nonNegativeInteger(tradeFee, allowingEmpty: true), fee > 0 {
                        MPOptionSelector(title: "Danh mục phí", options: settlementFeeCategories.map { MPSelectionOption(id: $0.id, label: $0.name) }, selectionID: $settlementFeeCategoryID, emptyLabel: "Chọn danh mục phí", accessibilityIdentifier: "portfolio-trade-settlement-fee-category")
                        Toggle("Tính phí vào báo cáo", isOn: $settlementFeeIncludedInReports)
                            .tint(MPColor.primaryAccent)
                    }
                }
                if let total = PortfolioTradePresentation.draftTotal(quantity: tradeQuantity, unitPrice: tradePrice, fee: tradeFee, side: tradeSide) {
                    MPMetricRow(title: "Tổng dự kiến", value: MPFormat.money(total, masked: masked))
                }
                if let error { MPStatusMessage(text: error, tone: .danger) }
            } footer: {
                MPButton(PortfolioReferenceCopy.saveTradeAction, isLoading: saving, isDisabled: !canSaveTrade) { Task { await saveTrade() } }
                    .accessibilityIdentifier(PortfolioReferenceCopy.saveTradeActionAccessibilityID)
            }
        }
        .mpFormBottomSheet(isPresented: Binding(get: { priceTarget != nil }, set: { if !$0 { priceTarget = nil } }), title: "Cập nhật giá", accessibilityIdentifier: "portfolio-price-editor", isDismissDisabled: saving, onClose: { if !saving { priceTarget = nil } }) {
            if let asset = priceTarget {
                MPText("\(asset.symbol) · \(asset.name)", style: .emphasis)
                MPAmountField(title: "Giá hiện tại", text: Binding(get: { priceByAsset[asset.id] ?? asset.latestPrice.map(String.init) ?? "" }, set: { priceByAsset[asset.id] = $0 }), groupsDigits: true, accessibilityIdentifier: "portfolio-price-\(asset.id)")
                    .disabled(saving)
            }
            if let error { MPStatusMessage(text: error, tone: .danger) }
        } footer: {
            if let asset = priceTarget {
                MPButton("Lưu giá", isLoading: saving) { Task { await updatePrice(asset) } }
                    .accessibilityIdentifier("portfolio-price-save")
            }
        }
        .mpFormBottomSheet(isPresented: Binding(get: { unitTarget != nil }, set: { if !$0 && !saving { unitTarget = nil } }), title: "Đơn vị và nguồn giá", accessibilityIdentifier: "portfolio-unit-source-editor", isDismissDisabled: saving, onClose: { if !saving { unitTarget = nil } }) {
            if let target = unitTarget {
                MPText(target.symbol + " · " + target.name, style: .emphasis)
                let options = unitCatalog?.units.map { MPSelectionOption(id: $0.code, label: $0.label) } ?? []
                MPOptionSelector(title: "Đơn vị", options: options, selectionID: $selectedUnitCode, emptyLabel: "Chọn đơn vị")
                MPOptionSelector(title: "Nguồn giá", options: [MPSelectionOption(id: "manual", label: "Nhập thủ công"), MPSelectionOption(id: "automatic", label: "Giá tự động")], selectionID: $sourceMode)
                if sourceMode == "automatic" {
                    let products = unitCatalog?.products.filter { $0.unit == selectedUnitCode } ?? []
                    if products.isEmpty {
                        MPStatusMessage(text: "Đơn vị này chưa có nguồn giá tự động; hãy chọn Nhập thủ công.", tone: .info)
                    } else {
                        MPOptionSelector(
                            title: "Nguồn giá",
                            options: products.map { MPSelectionOption(id: $0.id, label: "\($0.name) · \($0.unit)") },
                            selectionID: $sourceProductID,
                            emptyLabel: "Chọn nguồn giá"
                        )
                    }
                }
                MPButton("Tải lại danh mục", style: .plain, fullWidth: false) { Task { await loadMarketCatalog() } }
                if let unitSourceError { MPStatusMessage(text: unitSourceError, tone: .danger) }
            }
        } footer: {
            MPButton("Lưu đơn vị / nguồn giá", isLoading: saving, isDisabled: unitTarget == nil || selectedUnitCode.isEmpty || (sourceMode == "automatic" && sourceProductID.isEmpty)) { Task { await saveUnitAndSource() } }
        }
        .onChange(of: selectedUnitCode) { _, newUnit in
            if let selectedProduct = unitCatalog?.products.first(where: { $0.id == sourceProductID }), selectedProduct.unit != newUnit {
                sourceProductID = ""
            }
        }
        .mpFullScreenCover(
            isPresented: Binding(
                get: { correctionTarget != nil },
                set: { if !$0 && !correctionSaving { cancelCorrection() } }
            )
        ) {
            MPEditorScaffold(
                title: correctionPreview == nil ? PortfolioCorrectionPresentation.operationLabel(correctionOperation) : PortfolioCorrectionPresentation.previewTitle,
                isBusy: correctionSaving,
                onCancel: { cancelCorrection() }
            ) {
                if let target = correctionTarget {
                    MPText("Giao dịch gốc: \(Self.tradeSideLabel(target.side)) · \(target.quantity)", style: .emphasis)
                    MPText(Self.tradeSubtitle(target, timeZone: TimeZone(identifier: accountTimezone) ?? .current, masked: masked), style: .secondary)
                        .accessibilityIdentifier("portfolio-correction-source")
                }
                if let preview = correctionPreview {
                    correctionPreviewCard(preview)
                } else {
                    if correctionOperation == "replace" {
                        MPWalletSelector(title: "Loại", options: ["buy", "sell"], selection: $correctionSide)
                        MPNumberField(title: "Khối lượng", text: $correctionQuantity, kind: .decimal, placeholder: "1,5")
                        MPAmountField(title: "Giá đơn vị", text: $correctionPrice, groupsDigits: true)
                        MPAmountField(title: "Phí", text: $correctionFee, groupsDigits: true)
                        MPDateField(title: "Ngày", date: $correctionDate, timeZone: accountTimezone)
                        MPTextField(title: "Ghi chú", text: $correctionNote, placeholder: "Không bắt buộc", accessibilityIdentifier: "portfolio-correction-note")
                    }
                    MPTextEditor(title: PortfolioCorrectionPresentation.reasonLabel, text: $correctionReason, placeholder: "Nêu lý do để đối soát")
                        .accessibilityIdentifier("portfolio-correction-reason")
                }
                if let correctionError { MPStatusMessage(text: correctionError, tone: .danger) }
            } footer: {
                if correctionPreview != nil {
                    HStack(spacing: MPMetrics.sectionSpacing) {
                        MPButton("Quay lại", style: .secondary, isDisabled: correctionSaving, fullWidth: false) { correctionPreview = nil }
                        MPButton(PortfolioCorrectionPresentation.confirmAction, isLoading: correctionSaving, fullWidth: true) { Task { await commitCorrection() } }
                            .accessibilityIdentifier(PortfolioCorrectionPresentation.confirmAccessibilityID)
                    }
                } else {
                    MPButton(PortfolioCorrectionPresentation.previewAction, isLoading: correctionSaving, isDisabled: !correctionDraftIsValid) { Task { await previewCorrection() } }
                        .accessibilityIdentifier(PortfolioCorrectionPresentation.previewAccessibilityID)
                }
            }
        }
        .mpConfirmDialog(
            isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }),
            title: "Xóa tài sản?",
            message: "Chỉ tài sản chưa có giao dịch mới có thể xóa. Lịch sử đầu tư không bị thay đổi.",
            confirmTitle: "Xóa"
        ) {
            if let target = deleteTarget { Task { await deleteAsset(target) } }
            deleteTarget = nil
        }
    }

    private var detailAsset: PortfolioAssetModel? {
        summary?.assets.first(where: { $0.id == detailAssetID })
    }

    private func openAssetEditor() {
        error = nil
        Task {
            await loadMarketCatalog()
            assetEditorPresented = true
        }
    }

    private func openTrade(_ asset: PortfolioAssetModel, side: String) {
        tradeAssetID = asset.id
        tradeSide = side
        tradeQuantity = ""
        tradePrice = asset.latestPrice.map(String.init) ?? ""
        tradeFee = ""
        tradeDate = Date()
        error = nil
        Task {
            await loadLedgerOptions()
            tradeEditorPresented = true
        }
    }

    @ViewBuilder
    private var holdingsList: some View {
        MPScreenHeader(title: "Tài sản tích lũy", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: {
            MPIconButton(systemName: "plus", label: PortfolioReferenceCopy.addAssetAction, action: openAssetEditor)
                .accessibilityIdentifier("portfolio-open-asset-editor")
        })
        if let error, summary != nil { MPStatusMessage(text: error, tone: .danger) }
        if let summary {
            if summary.assets.isEmpty {
                MPEmptyView(title: "Chưa theo dõi tài sản nào", detail: "Dành cho vàng, cổ phiếu, quỹ… 1. Thêm tài sản. 2. Ghi lần mua. 3. Nhập giá hôm nay để biết lãi hay lỗ. Số ở đây không làm thay đổi số dư ví.")
                MPButton(PortfolioReferenceCopy.addAssetAction, action: openAssetEditor)
            } else {
                let hero = PortfolioReferencePresentation.hero(summary, masked: masked)
                MPHeroValueCard(label: hero.label, value: hero.value, change: hero.change,
                                changeTone: PortfolioReferencePresentation.tone(hero.changeValue), footnote: hero.footnote)
                    .accessibilityIdentifier("portfolio-summary")
                MPSurfaceCard(style: .grouped) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(summary.assets.enumerated()), id: \.element.id) { index, asset in
                            if index > 0 { MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding) }
                            holdingRow(asset, position: summary.positions.first(where: { $0.assetID == asset.id }))
                        }
                    }
                }
            }
        } else if let error {
            MPErrorView(title: "Không tải được tài sản", detail: error) { Task { await load() } }
        } else {
            MPLoadingView(label: "Đang tải tài sản…")
        }
    }

    private func holdingRow(_ asset: PortfolioAssetModel, position: PortfolioPositionModel?) -> some View {
        let quantity = PortfolioReferencePresentation.quantity(position?.quantity)
        let unit = asset.unitLabel ?? position?.unitLabel ?? "đơn vị"
        let value: String
        let detail: String
        var tone: MPTransactionAmountTone = .neutral
        if quantity == "0" {
            value = "—"
            detail = (position?.realizedPnL ?? 0) == 0 ? "Chưa mua" : "Đã bán hết"
        } else if let market = position?.marketValue {
            value = MPFormat.money(market, masked: masked)
            let pnl = position?.unrealizedPnL ?? (market - (position?.costBasis ?? 0))
            detail = PortfolioReferencePresentation.change(pnl, cost: position?.costBasis ?? 0, masked: masked)
            tone = PortfolioReferencePresentation.tone(pnl)
        } else {
            value = MPFormat.money(position?.costBasis ?? 0, masked: masked)
            detail = "Tiền vốn · chưa có giá"
        }
        return MPHoldingRow(title: asset.name, subtitle: "\(quantity) \(unit) · \(asset.symbol)",
                            value: value, detail: detail, detailTone: tone,
                            accessibilityIdentifier: "portfolio-asset-\(asset.id)") {
            error = nil
            detailAssetID = asset.id
        }
    }

    private func openUnitSourceEditor(_ asset: PortfolioAssetModel) {
        unitSourceError = nil
        selectedUnitCode = asset.unitLabel ?? ""
        sourceMode = asset.priceMode == "automatic" ? "automatic" : "manual"
        sourceProductID = asset.marketProductID ?? ""
        unitTarget = asset
        Task { await loadMarketCatalog() }
    }

    private func overflowActions(_ asset: PortfolioAssetModel, canDelete: Bool) -> [MPOverflowAction] {
        var actions = [
            MPOverflowAction(title: "Sửa tên và mã") {
                editSymbol = asset.symbol
                editName = asset.name
                editError = nil
                assetEditTarget = asset
            },
            MPOverflowAction(title: "Đơn vị và nguồn giá") { openUnitSourceEditor(asset) }
        ]
        if canDelete {
            actions.append(MPOverflowAction(title: "Xóa tài sản") { error = nil; deleteTarget = asset })
        }
        return actions
    }

    @ViewBuilder
    private func assetDetail(_ asset: PortfolioAssetModel) -> some View {
        let position = summary?.positions.first(where: { $0.assetID == asset.id })
        let trades = Self.tradesForAsset(tradeHistory, assetID: asset.id)
        let quantity = PortfolioReferencePresentation.quantity(position?.quantity)
        let unit = asset.unitLabel ?? position?.unitLabel ?? "đơn vị"
        let isHeld = quantity != "0"

        MPScreenHeader(title: asset.symbol, leading: {
            MPIconButton(systemName: "chevron.left", label: "Về danh sách tài sản") { error = nil; detailAssetID = nil }
        }, trailing: {
            MPOverflowMenu(label: "Tùy chọn tài sản", actions: overflowActions(asset, canDelete: trades.isEmpty))
                .accessibilityIdentifier("portfolio-asset-menu-\(asset.id)")
        })
        if let error { MPStatusMessage(text: error, tone: .danger) }

        if !isHeld {
            MPHeroValueCard(label: asset.name, value: "0 \(unit)",
                            footnote: trades.isEmpty ? "Ghi lần mua đầu tiên để bắt đầu theo dõi." : "Bạn đã bán hết tài sản này.")
        } else if let market = position?.marketValue {
            let pnl = position?.unrealizedPnL ?? (market - (position?.costBasis ?? 0))
            MPHeroValueCard(label: "\(asset.name) · giá trị hôm nay", value: MPFormat.money(market, masked: masked),
                            change: PortfolioReferencePresentation.change(pnl, cost: position?.costBasis ?? 0, masked: masked),
                            changeTone: PortfolioReferencePresentation.tone(pnl))
        } else {
            MPHeroValueCard(label: "\(asset.name) · tiền vốn", value: MPFormat.money(position?.costBasis ?? 0, masked: masked),
                            footnote: "Chưa có giá hôm nay nên chưa tính được lãi hay lỗ.")
        }

        HStack(spacing: MPMetrics.sectionSpacing) {
            MPButton(trades.isEmpty ? "Ghi lần mua đầu tiên" : "Mua thêm") { openTrade(asset, side: "buy") }
                .accessibilityIdentifier("portfolio-open-trade-editor")
            if isHeld {
                MPButton("Bán", style: .secondary) { openTrade(asset, side: "sell") }
                    .accessibilityIdentifier("portfolio-sell-\(asset.id)")
            }
        }
        if asset.priceMode != "automatic" {
            MPButton(position?.latestPrice == nil ? "Nhập giá hôm nay" : "Cập nhật giá", style: .secondary) { error = nil; priceTarget = asset }
                .accessibilityIdentifier("portfolio-price-update-\(asset.id)")
        }

        MPSurfaceCard(style: .reference) {
            VStack(alignment: .leading, spacing: 12) {
                MPMetricRow(title: "Đang giữ", value: "\(quantity) \(unit)")
                if isHeld {
                    MPMetricRow(title: "Giá mua trung bình / \(unit)", value: MPFormat.money(position?.averageCost ?? 0), masked: masked)
                    MPMetricRow(title: "Giá hôm nay / \(unit)", value: position?.latestPrice.map(MPFormat.money) ?? "Chưa có", masked: masked && position?.latestPrice != nil)
                    MPMetricRow(title: "Tiền vốn", value: MPFormat.money(position?.costBasis ?? 0), masked: masked)
                }
                if let realized = position?.realizedPnL, realized != 0 {
                    MPMetricRow(title: "Lãi/lỗ đã chốt khi bán", value: MPFormat.signedMoney(realized), masked: masked, tone: PortfolioReferencePresentation.tone(realized))
                }
                MPMetricRow(title: "Cách lấy giá", value: asset.priceMode == "automatic" ? "Tự động" : "Nhập thủ công")
                if let source = position?.priceSource, !source.isEmpty {
                    MPText("Nguồn giá: \(source) · \(PortfolioPriceStatusCopy.label(position?.priceStatus))", style: .secondary)
                }
                MPButton(asset.priceMode == "automatic" ? "Đổi nguồn giá" : "Dùng giá tự động", style: .plain, fullWidth: false) { openUnitSourceEditor(asset) }
                    .accessibilityIdentifier("portfolio-open-price-source")
            }
            .padding(.vertical, 8)
        }
        .accessibilityIdentifier("portfolio-position-detail")

        if !trades.isEmpty {
            HStack(alignment: .firstTextBaseline) {
                MPText("Lịch sử mua bán", style: .emphasis)
                Spacer(minLength: MPMetrics.sectionSpacing)
                MPText(PortfolioTradePresentation.countLabel(trades.count), style: .secondary)
            }
            MPSurfaceCard(style: .grouped) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(trades.enumerated()), id: \.element.id) { index, trade in
                        if index > 0 { MPInsetDivider(leadingInset: MPMetrics.groupedRowHorizontalPadding) }
                        MPGroupedRow {
                            HStack(spacing: MPMetrics.rowSpacing) {
                                MPTransactionRow(
                                    title: "\(Self.tradeSideLabel(trade.side)) \(PortfolioReferencePresentation.quantity(trade.quantity)) \(unit)",
                                    subtitle: Self.tradeSubtitle(trade, timeZone: TimeZone(identifier: accountTimezone) ?? .current, masked: masked),
                                    amount: PortfolioTradePresentation.totalAmount(trade).map { MPFormat.money($0, masked: masked) } ?? MPFormat.maskedValue,
                                    isIncome: trade.side == "sell"
                                )
                                MPOverflowMenu(
                                    label: "Tác vụ giao dịch \(trade.quantity)",
                                    actions: [
                                        MPOverflowAction(title: PortfolioCorrectionPresentation.replaceAction) { beginCorrection(trade, operation: "replace") },
                                        MPOverflowAction(title: PortfolioCorrectionPresentation.voidAction) { beginCorrection(trade, operation: "void") }
                                    ]
                                )
                                .accessibilityIdentifier(PortfolioCorrectionPresentation.menuAccessibilityID(tradeID: trade.id))
                            }
                        }
                    }
                }
            }
        }
    }

    enum PortfolioTradePresentation {
        static func countLabel(_ count: Int) -> String {
            count == 1 ? "1 giao dịch" : "\(count) giao dịch"
        }

        static func totalAmount(_ trade: PortfolioTradeModel) -> Int64? {
            guard let quantity = Decimal(string: trade.quantity, locale: Locale(identifier: "en_US_POSIX")) else { return nil }
            let gross = NSDecimalNumber(decimal: quantity)
                .multiplying(by: NSDecimalNumber(value: trade.unitPrice))
            let fee = NSDecimalNumber(value: trade.fee)
            let net = trade.side == "sell" ? gross.subtracting(fee) : gross.adding(fee)
            let rounded = net.rounding(accordingToBehavior: NSDecimalNumberHandler(
                roundingMode: .plain, scale: 0, raiseOnExactness: false, raiseOnOverflow: false,
                raiseOnUnderflow: false, raiseOnDivideByZero: false
            ))
            return rounded.int64Value
        }

        static func draftTotal(quantity: String, unitPrice: String, fee: String, side: String) -> Int64? {
            guard let quantity = Decimal(string: quantity.replacingOccurrences(of: ",", with: "."), locale: Locale(identifier: "en_US_POSIX")),
                  let unitPrice = Int64(unitPrice.filter(\.isNumber)),
                  let fee = Int64(fee.filter(\.isNumber).isEmpty ? "0" : fee.filter(\.isNumber)),
                  quantity >= 0, unitPrice >= 0, fee >= 0 else { return nil }
            let gross = NSDecimalNumber(decimal: quantity).multiplying(by: NSDecimalNumber(value: unitPrice))
            let net = side == "sell" ? gross.subtracting(NSDecimalNumber(value: fee)) : gross.adding(NSDecimalNumber(value: fee))
            let rounded = net.rounding(accordingToBehavior: NSDecimalNumberHandler(
                roundingMode: .plain, scale: 0, raiseOnExactness: false, raiseOnOverflow: false,
                raiseOnUnderflow: false, raiseOnDivideByZero: false
            ))
            guard rounded.compare(NSDecimalNumber(value: Int64.max)) != .orderedDescending,
                  rounded.compare(NSDecimalNumber(value: Int64.min)) != .orderedAscending else { return nil }
            return rounded.int64Value
        }
    }

    static func tradesForAsset(_ trades: [PortfolioTradeModel], assetID: String) -> [PortfolioTradeModel] {
        trades
            .filter { $0.assetID == assetID }
            .sorted { $0.occurredAt > $1.occurredAt }
    }

    static func tradeSideLabel(_ side: String) -> String {
        switch side {
        case "buy": return "Mua"
        case "sell": return "Bán"
        default: return "Giao dịch"
        }
    }

    static func tradeSubtitle(_ trade: PortfolioTradeModel, timeZone: TimeZone, masked: Bool = false) -> String {
        let date = MPFormat.shortDate(trade.occurredAt, timeZone: timeZone)
        var parts = [date, "giá \(MPFormat.money(trade.unitPrice, masked: masked))"]
        if trade.fee != 0 { parts.append("phí \(MPFormat.money(trade.fee, masked: masked))") }
        if let note = trade.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty { parts.append(note) }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func correctionPreviewCard(_ preview: PortfolioTradeCorrectionResultModel) -> some View {
        MPSurfaceCard(style: .reference) {
            VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                MPText(PortfolioCorrectionPresentation.confirmationMessage, style: .secondary)
                MPMetricRow(title: "Khối lượng", value: "\(preview.before.quantity) → \(preview.after.quantity)")
                MPMetricRow(title: "Giá vốn", value: "\(MPFormat.money(preview.before.costBasis, masked: masked)) → \(MPFormat.money(preview.after.costBasis, masked: masked))")
                MPMetricRow(title: "Đã thực hiện", value: "\(MPFormat.signedMoney(preview.before.realizedPnL, masked: masked)) → \(MPFormat.signedMoney(preview.after.realizedPnL, masked: masked))")
                MPMetricRow(title: "Phiên bản danh mục", value: "v\(preview.assetVersion)")
                MPText("Ảnh hưởng \(preview.affectedTradeIDs.count) giao dịch trong lịch sử.", style: .secondary)
            }
        }
        .accessibilityIdentifier("portfolio-correction-preview-card")
    }

    private var correctionDraftIsValid: Bool {
        guard correctionTarget != nil,
              summary?.assets.contains(where: { $0.id == correctionTarget?.assetID && ($0.version ?? 0) > 0 }) == true,
              !correctionReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        guard correctionOperation == "replace" else { return true }
        guard let normalizedQuantity = MPNumberInputKind.decimal.normalized(correctionQuantity) else { return false }
        return PortfolioTradeDraftValidator.isValid(side: correctionSide, quantity: normalizedQuantity, unitPrice: correctionPrice, fee: correctionFee)
    }

    private func beginCorrection(_ trade: PortfolioTradeModel, operation: String) {
        correctionTarget = trade
        correctionOperation = operation == "void" ? "void" : "replace"
        correctionReason = ""
        correctionPreview = nil
        correctionError = nil
        correctionIdempotencyKey = nil
        correctionSide = trade.side
        correctionQuantity = trade.quantity
        correctionPrice = String(trade.unitPrice)
        correctionFee = trade.fee == 0 ? "" : String(trade.fee)
        correctionDate = MPFormat.parseInstant(trade.occurredAt) ?? Date()
        correctionNote = trade.note ?? ""
    }

    private func cancelCorrection() {
        guard !correctionSaving else { return }
        resetCorrection()
    }

    private func resetCorrection() {
        correctionTarget = nil
        correctionPreview = nil
        correctionError = nil
        correctionIdempotencyKey = nil
    }

    private func correctionInput() -> PortfolioTradeCorrectionInputModel? {
        guard let target = correctionTarget,
              let asset = summary?.assets.first(where: { $0.id == target.assetID }),
              let version = asset.version, version > 0 else {
            correctionError = "Danh mục chưa có phiên bản để kiểm tra xung đột. Hãy tải lại rồi thử lại."
            return nil
        }
        let replacement: PortfolioTradeInputModel?
        if correctionOperation == "replace" {
            guard let quantity = MPNumberInputKind.decimal.normalized(correctionQuantity),
                  let price = PortfolioTradeDraftValidator.nonNegativeInteger(correctionPrice),
                  let fee = PortfolioTradeDraftValidator.nonNegativeInteger(correctionFee, allowingEmpty: true),
                  PortfolioTradeDraftValidator.isValid(side: correctionSide, quantity: quantity, unitPrice: correctionPrice, fee: correctionFee) else {
                correctionError = "Nhập thông tin thay thế hợp lệ. Khối lượng tối đa 8 chữ số thập phân."
                return nil
            }
            replacement = PortfolioTradeInputModel(
                side: correctionSide,
                quantity: quantity,
                unitPrice: price,
                fee: fee,
                occurredAt: Self.accountLocalNoonTimestamp(correctionDate, timezone: accountTimezone),
                note: correctionNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : correctionNote.trimmingCharacters(in: .whitespacesAndNewlines)
            )
        } else {
            replacement = nil
        }
        let reason = correctionReason.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !reason.isEmpty else {
            correctionError = "Hãy nhập lý do sửa để lưu dấu vết đối soát."
            return nil
        }
        return PortfolioTradeCorrectionInputModel(
            sourceTradeID: target.id,
            expectedAssetVersion: version,
            operation: correctionOperation,
            reason: reason,
            replacement: replacement
        )
    }

    private func previewCorrection() async {
        guard !correctionSaving, let target = correctionTarget, let input = correctionInput() else { return }
        correctionSaving = true
        correctionError = nil
        defer { correctionSaving = false }
        do {
            correctionPreview = try await api.previewPortfolioTradeCorrection(assetID: target.assetID, input: input)
        } catch {
            correctionError = "Không thể tạo bản xem trước. Dữ liệu danh mục có thể đã thay đổi; hãy tải lại."
        }
    }

    private func commitCorrection() async {
        guard !correctionSaving, let target = correctionTarget, correctionPreview != nil, let input = correctionInput() else { return }
        correctionSaving = true
        correctionError = nil
        let key = correctionIdempotencyKey ?? UUID().uuidString
        correctionIdempotencyKey = key
        defer { correctionSaving = false }
        do {
            _ = try await api.correctPortfolioTrade(assetID: target.assetID, input: input, idempotencyKey: key)
            resetCorrection()
            await load()
        } catch {
            correctionError = "Không thể xác nhận sửa giao dịch. Hãy tải lại bản xem trước trước khi thử lại."
        }
    }

    private func load() async {
        if summary == nil { await APIClient.paintFromDevice { try await fetch() } }
        do {
            try await fetch()
            self.error = nil
        } catch { self.error = "Không thể tải danh mục đầu tư." }
    }

    private func fetch() async throws {
        async let summaryResult = api.portfolioSummary()
        async let profile = api.profile()
        let loadedSummary = try await summaryResult
        let api = api
        let loadedTrades = try await withThrowingTaskGroup(of: [PortfolioTradeModel].self) { group in
            for asset in loadedSummary.assets {
                let id = asset.id
                group.addTask { try await api.portfolioTrades(assetID: id) }
            }
            var all: [PortfolioTradeModel] = []
            for try await page in group { all.append(contentsOf: page) }
            return all
        }
        summary = loadedSummary
        tradeHistory = loadedTrades
        if let profile = try? await profile { accountTimezone = profile.timezone }
        if unitCatalog == nil { unitCatalog = try? await api.marketCatalog() }
    }

    private func loadMarketCatalog() async {
        do {
            unitCatalog = try await api.marketCatalog()
            if let firstType = unitCatalog?.assetTypes.first {
                if !firstType.code.isEmpty && !firstType.code.elementsEqual(assetTypeCode) { assetTypeCode = firstType.code }
            }
            unitSourceError = nil
        } catch {
            unitSourceError = "Danh mục loại tài sản chưa khả dụng trên máy chủ hiện tại."
        }
    }

    private func saveUnitAndSource() async {
        guard !saving, let target = unitTarget else { return }
        let unit = selectedUnitCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !unit.isEmpty, let expectedVersion = target.version, expectedVersion > 0 else { unitSourceError = "Tài sản chưa có phiên bản để lưu an toàn. Hãy tải lại."; return }
        if sourceMode == "automatic" && sourceProductID.isEmpty { unitSourceError = "Chọn nguồn giá tự động hoặc chuyển sang nhập thủ công."; return }
        saving = true
        unitSourceError = nil
        defer { saving = false }
        do {
            let confirmed = try await api.confirmAssetUnit(assetID: target.id, expectedVersion: expectedVersion, unitCode: unit)
            let nextVersion = confirmed.version ?? expectedVersion
            _ = try await api.updateAssetPriceSource(assetID: target.id, source: PortfolioPriceSourceModel(
                expectedVersion: nextVersion,
                priceMode: sourceMode,
                productID: sourceMode == "automatic" ? sourceProductID : nil
            ))
            unitTarget = nil
            await load()
        } catch {
            unitSourceError = "Chưa thể lưu đơn vị hoặc nguồn giá. Tài sản hiện vẫn giữ dữ liệu cũ."
        }
    }
    private var selectedTradeAsset: PortfolioAssetModel? {
        summary?.assets.first(where: { $0.id == tradeAssetID })
    }

    private var settlementPrincipalCategories: [CategoryModel] {
        ledgerCategories.filter { $0.kind == (tradeSide == "buy" ? "expense" : "income") && CategoryEditPolicy.canSelect($0) }
    }

    private var settlementFeeCategories: [CategoryModel] {
        ledgerCategories.filter { $0.kind == "expense" && CategoryEditPolicy.canSelect($0) }
    }

    private var canSaveTrade: Bool {
        guard selectedTradeAsset != nil,
              PortfolioTradeDraftValidator.isValid(side: tradeSide, quantity: tradeQuantity, unitPrice: tradePrice, fee: tradeFee) else { return false }
        guard settleTradeToWallet else { return true }
        guard !settlementWalletID.isEmpty, !settlementPrincipalCategoryID.isEmpty else { return false }
        if let fee = PortfolioTradeDraftValidator.nonNegativeInteger(tradeFee, allowingEmpty: true), fee > 0 {
            return !settlementFeeCategoryID.isEmpty
        }
        return true
    }

    private func resetTradeEditor() {
        tradeEditorPresented = false
        settleTradeToWallet = false
        settlementWalletID = ""
        settlementPrincipalCategoryID = ""
        settlementFeeCategoryID = ""
        settlementPrincipalIncludedInReports = false
        settlementFeeIncludedInReports = false
    }

    private func loadLedgerOptions() async {
        do {
            async let loadedWallets = api.wallets()
            async let loadedCategories = api.categories()
            ledgerWallets = try await loadedWallets
            ledgerCategories = try await loadedCategories
            if settlementWalletID.isEmpty { settlementWalletID = ledgerWallets.first(where: { $0.type != "credit" && $0.currency == "VND" })?.id ?? "" }
            if settlementPrincipalCategoryID.isEmpty { settlementPrincipalCategoryID = settlementPrincipalCategories.first?.id ?? "" }
            if settlementFeeCategoryID.isEmpty { settlementFeeCategoryID = settlementFeeCategories.first?.id ?? "" }
        } catch {
            self.error = "Không thể tải ví và danh mục để liên kết dòng tiền."
        }
    }
    private func createAsset() async {
        guard !saving else { return }
        guard let draft = PortfolioAssetDraftValidator.normalized(symbol: symbol, name: assetName) else { error = "Nhập mã và tên tài sản."; return }
        saving = true; error = nil
        defer { saving = false }
        do {
            guard !assetUnitCode.isEmpty else { error = "Chọn loại tài sản và đơn vị."; return }
            let fingerprint = [draft.symbol, draft.name, assetUnitCode].joined(separator: "|")
            if assetCreateFingerprint != fingerprint { assetCreateKey = UUID().uuidString; assetCreateFingerprint = fingerprint }
            let created = try await api.createPortfolioAsset(symbol: draft.symbol, name: draft.name, unitLabel: assetUnitCode, idempotencyKey: assetCreateKey ?? UUID().uuidString)
            tradeAssetID = created.id
            detailAssetID = created.id
            symbol = ""
            assetName = ""
            assetUnitCode = ""
            assetEditorPresented = false
            assetCreateKey = nil
            assetCreateFingerprint = nil
            await load()
        }
        catch { self.error = "Không thể tạo tài sản." }
    }
    private func updateAsset() async {
        guard !saving, let asset = assetEditTarget else { return }
        guard let draft = PortfolioAssetDraftValidator.normalized(symbol: editSymbol, name: editName) else {
            editError = "Nhập mã và tên tài sản."
            return
        }
        saving = true
        editError = nil
        defer { saving = false }
        do {
            _ = try await api.updatePortfolioAsset(assetID: asset.id, symbol: draft.symbol, name: draft.name)
            assetEditTarget = nil
            await load()
        } catch {
            editError = "Không thể sửa tài sản. Kiểm tra mã/tên hoặc mã trùng."
        }
    }
    private func updatePrice(_ asset: PortfolioAssetModel) async {
        guard !saving else { return }
        let draft = (priceByAsset[asset.id] ?? asset.latestPrice.map(String.init) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let parsed: Int64?
        if draft.isEmpty {
            parsed = nil
        } else if let value = MPFormat.parseNonNegativeInteger(draft) {
            parsed = value
        } else {
            error = "Giá hiện tại phải là số nguyên không âm hoặc để trống."
            return
        }
        saving = true; error = nil
        defer { saving = false }
        do { _ = try await api.updatePortfolioPrice(assetID: asset.id, latestPrice: parsed); priceTarget = nil; await load() }
        catch { self.error = "Không thể cập nhật giá." }
    }
    private func deleteAsset(_ asset: PortfolioAssetModel) async {
        guard !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        let previous = summary
        summary?.assets.removeAll { $0.id == asset.id }
        summary?.positions.removeAll { $0.assetID == asset.id }
        do {
            try await api.deletePortfolioAsset(assetID: asset.id)
            await load()
        } catch {
            summary = previous
            self.error = "Không thể xóa tài sản. Tài sản đã có giao dịch sẽ được giữ nguyên."
        }
    }
    private func saveTrade() async {
        guard !saving else { return }
        guard let asset = selectedTradeAsset else {
            error = "Hãy chọn tài sản."
            return
        }
        guard let normalizedQuantity = MPNumberInputKind.decimal.normalized(tradeQuantity),
              PortfolioTradeDraftValidator.isValid(side: tradeSide, quantity: normalizedQuantity, unitPrice: tradePrice, fee: tradeFee),
              let parsedPrice = PortfolioTradeDraftValidator.nonNegativeInteger(tradePrice),
              let parsedFee = PortfolioTradeDraftValidator.nonNegativeInteger(tradeFee, allowingEmpty: true) else {
            error = "Nhập loại, khối lượng, giá và phí hợp lệ. Khối lượng tối đa 8 chữ số thập phân."
            return
        }
        saving = true; error = nil
        defer { saving = false }
        do {
            let occurredAt = Self.accountLocalNoonTimestamp(tradeDate, timezone: accountTimezone)
            if settleTradeToWallet {
                guard !settlementWalletID.isEmpty, !settlementPrincipalCategoryID.isEmpty else {
                    error = "Chọn ví và danh mục cho dòng tiền đầu tư."
                    return
                }
                if parsedFee > 0 && settlementFeeCategoryID.isEmpty {
                    error = "Chọn danh mục phí đầu tư."
                    return
                }
            }
            let settlement: PortfolioTradeSettlementInputModel? = settleTradeToWallet ? PortfolioTradeSettlementInputModel(
                walletID: settlementWalletID,
                principalCategoryID: settlementPrincipalCategoryID,
                principalIncludedInReports: settlementPrincipalIncludedInReports,
                feeCategoryID: parsedFee > 0 ? settlementFeeCategoryID : nil,
                feeIncludedInReports: settlementFeeIncludedInReports
            ) : nil
            let fingerprint = [asset.id, tradeSide, normalizedQuantity, String(parsedPrice), String(parsedFee), occurredAt, settlementWalletID, settlementPrincipalCategoryID, settlementFeeCategoryID, String(settlementPrincipalIncludedInReports), String(settlementFeeIncludedInReports)].joined(separator: "|")
            if tradeCreateFingerprint != fingerprint { tradeCreateKey = UUID().uuidString; tradeCreateFingerprint = fingerprint }
            _ = try await api.createPortfolioTrade(assetID: asset.id, input: PortfolioTradeInputModel(side: tradeSide, quantity: normalizedQuantity, unitPrice: parsedPrice, fee: parsedFee, occurredAt: occurredAt, note: nil, settlement: settlement), idempotencyKey: tradeCreateKey ?? UUID().uuidString)
            tradeQuantity = ""
            tradePrice = ""
            tradeFee = ""
            resetTradeEditor()
            tradeCreateKey = nil
            tradeCreateFingerprint = nil
            await load()
        } catch { self.error = "Không thể ghi nhận giao dịch danh mục." }
    }

    static func accountLocalNoonTimestamp(_ date: Date, timezone: String) -> String {
        let zone = TimeZone(identifier: timezone) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        let localNoon = calendar.date(from: DateComponents(year: components.year, month: components.month, day: components.day, hour: 12)) ?? date
        return MPFormat.instantString(localNoon)
    }
}

enum PortfolioAssetDraftValidator {
    static func normalized(symbol: String, name: String) -> (symbol: String, name: String)? {
        let normalizedSymbol = symbol.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedSymbol.isEmpty, !normalizedName.isEmpty else { return nil }
        return (normalizedSymbol, normalizedName)
    }
}

enum PortfolioTradeDraftValidator {
    static func nonNegativeInteger(_ raw: String, allowingEmpty: Bool = false) -> Int64? {
        MPFormat.parseNonNegativeInteger(raw, allowingEmpty: allowingEmpty)
    }

    static func isValid(side: String, quantity: String, unitPrice: String, fee: String) -> Bool {
        guard side == "buy" || side == "sell" else { return false }
        guard isPositiveQuantity(quantity), nonNegativeInteger(unitPrice) != nil,
              nonNegativeInteger(fee, allowingEmpty: true) != nil else { return false }
        return true
    }

    private static func isPositiveQuantity(_ raw: String) -> Bool {
        guard let value = MPNumberInputKind.decimal.normalized(raw), !value.isEmpty else { return false }
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2, let whole = parts.first, !whole.isEmpty,
              whole.allSatisfy(\.isNumber) else { return false }
        if parts.count == 2 {
            let fraction = parts[1]
            guard !fraction.isEmpty, fraction.count <= 8, fraction.allSatisfy(\.isNumber) else { return false }
        }
        return value.filter(\.isNumber).contains(where: { $0 != "0" })
    }
}

enum CreditLedgerCopy {
    static let emptyStatement = "Chưa có giao dịch tín dụng."
    static let addEntryAction = "Thêm giao dịch"
    static let addEntryActionAccessibilityID = "credit-add-entry"
    static let paymentAction = "Thanh toán thẻ"
    static let paymentActionAccessibilityID = "credit-add-payment"
}

/// Pure presentation rules for the populated credit reference screen. The
/// view owns loading and mutations; this type keeps section labels and
/// compact summaries deterministic and testable without a live API.
enum CreditLedgerPresentation {
    static func statementCountLabel(_ count: Int) -> String {
        count == 1 ? "1 giao dịch" : "\(count) giao dịch"
    }

    static func summaryItems(_ statement: CreditStatementModel, masked: Bool) -> [MPMetricItem] {
        [
            MPMetricItem(title: "Dư nợ", value: MPFormat.money(abs(statement.balance), masked: masked)),
            MPMetricItem(title: "Còn khả dụng", value: MPFormat.money(statement.availableCredit, masked: masked)),
            MPMetricItem(title: "Hạn mức", value: MPFormat.money(statement.creditLimit, masked: masked)),
            MPMetricItem(title: "Kỳ này cần trả", value: MPFormat.money(statement.amountDue, masked: masked))
        ]
    }

    static func supportingSummaryItems(_ statement: CreditStatementModel, masked: Bool) -> [MPMetricItem] {
        [
            MPMetricItem(title: "Còn khả dụng", value: MPFormat.money(statement.availableCredit), masked: masked),
            MPMetricItem(title: "Hạn mức", value: MPFormat.money(statement.creditLimit), masked: masked),
            MPMetricItem(title: "Kỳ này cần trả", value: MPFormat.money(statement.amountDue), masked: masked)
        ]
    }
}

enum CreditLedgerReferenceSection: String, CaseIterable {
    case header
    case walletSelector
    case summary
    case actions
    case statement

    static let stitchOrder: [CreditLedgerReferenceSection] = [
        .header,
        .walletSelector,
        .summary,
        .actions,
        .statement
    ]
}

enum CreditReferencePresentation {
    static let listSurfaceStyle: MPSurfaceCardStyle = .grouped
    static let rowSpacing: CGFloat = 0
    static let sectionSpacing = MPMetrics.sectionSpacing
    static let actionFormSpacing = MPMetrics.sectionSpacing
    static let summaryAccessibilityKey = "credit"
    static let listAccessibilityID = "credit-statement-list"
}

enum CreditActionPolicy {
    static func saveIsDisabled(
        action: String?,
        amount: String,
        categoryID: String,
        applicableCategoryIDs: Set<String>,
        sourceWalletID: String,
        eligibleSourceWalletIDs: Set<String>
    ) -> Bool {
        guard MPFormat.parsePositiveInteger(amount) != nil else { return true }
        if action == "entry" { return !applicableCategoryIDs.contains(categoryID) }
        if action == "payment" { return !eligibleSourceWalletIDs.contains(sourceWalletID) }
        return true
    }
}

struct CreditView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    let preferredWalletID: String?
    @Environment(\.mpFinancialValuesMasked) private var masked
    @State private var wallets: [WalletModel] = []
    @State private var sourceWallets: [WalletModel] = []
    @State private var categories: [CategoryModel] = []
    @State private var selectedID = ""
    @State private var statement: CreditStatementModel?
    @State private var error: String?
    @State private var notice: String?
    @State private var action: String?
    @State private var isChoosingEntryCategory = false
    @State private var saving = false
    @State private var entryKind = "purchase"
    @State private var categoryID = ""
    @State private var entryAmount = ""
    @State private var sourceWalletID = ""
    @State private var note = ""
    @State private var accountTimezone = TimeZone.current.identifier
    @State private var creditDeleteTarget: TransactionModel?

    init(api: FinanceAPI, onBack: @escaping () -> Void, preferredWalletID: String? = nil) {
        self.api = api
        self.onBack = onBack
        self.preferredWalletID = preferredWalletID
        _selectedID = State(initialValue: preferredWalletID ?? "")
    }

    var body: some View {
        ScrollView { VStack(alignment: .leading, spacing: CreditReferencePresentation.sectionSpacing) {
            MPScreenHeader(title: "Sổ tín dụng", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
            if wallets.isEmpty { MPEmptyView(title: "Chưa có ví tín dụng", detail: "Tạo ví loại tín dụng trong mục Ví.") }
            else {
                MPWalletScopeSelector(wallets: wallets, selectionID: Binding(get: { selectedID }, set: { selectedID = $0; categoryID = ""; Task { await loadStatement() } }), allLabel: nil, accessibilityIdentifier: "form-row-Ví tín dụng")
                if let statement {
                    MPFinanceSummaryCard(
                        title: "Tổng quan tín dụng",
                        primaryLabel: "Dư nợ",
                        primaryValue: MPFormat.money(abs(statement.balance)),
                        primaryTone: .expense,
                        masked: masked,
                        accessibilityKey: CreditReferencePresentation.summaryAccessibilityKey
                    ) {
                        EmptyView()
                    } content: {
                            MPMetricGrid(items: CreditLedgerPresentation.supportingSummaryItems(statement, masked: masked), masked: false)
                            if statement.paymentStatus == "not_configured" {
                                MPText("Chưa cấu hình dư nợ sao kê và ngày đến hạn.", style: .secondary)
                            } else {
                                MPText(
                                    paymentStatusText(statement),
                                    style: statement.paymentStatus == "overdue" ? .danger : .secondary
                                )
                            }
                    }
                    HStack {
                        MPButton(CreditLedgerCopy.addEntryAction, style: .secondary) { beginAction("entry") }
                            .accessibilityIdentifier(CreditLedgerCopy.addEntryActionAccessibilityID)
                        MPButton(CreditLedgerCopy.paymentAction) { beginAction("payment") }
                            .accessibilityIdentifier(CreditLedgerCopy.paymentActionAccessibilityID)
                    }
                    if statement.items.isEmpty {
                        MPText("Giao dịch tín dụng", style: .title)
                        MPText(CreditLedgerCopy.emptyStatement, style: .secondary)
                            .accessibilityIdentifier("credit-empty-statement")
                    } else {
                        MPSurfaceCard(style: CreditReferencePresentation.listSurfaceStyle) {
                            VStack(alignment: .leading, spacing: CreditReferencePresentation.rowSpacing) {
                                MPGroupedRow {
                                HStack(alignment: .firstTextBaseline) {
                                    MPText("Giao dịch tín dụng", style: .emphasis)
                                    Spacer(minLength: 8)
                                    MPText(CreditLedgerPresentation.statementCountLabel(statement.items.count), style: .secondary)
                                }
                                }
                                ForEach(Array(statement.items.enumerated()), id: \.element.id) { index, item in
                                    MPInsetDivider()
                                    MPGroupedRow {
                                    MPTransactionRow(
                                        transaction: item,
                                        category: categories.first(where: { $0.id == item.categoryID }),
                                        timeZone: TimeZone(identifier: accountTimezone) ?? .current,
                                        masked: masked
                                    )
                                    .contextMenu {
                                        MPButton("Xóa bút toán", style: .destructive) { creditDeleteTarget = item }
                                    }
                                    }
                                }
                            }
                        }
                        .accessibilityIdentifier(CreditReferencePresentation.listAccessibilityID)
                    }
                }
            }
            if let notice { MPStatusMessage(text: notice, tone: .info).accessibilityIdentifier("credit-notice") }
            if let error { MPStatusMessage(text: error, tone: .danger) }
        }.padding(MPMetrics.pagePadding) }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: accountTimezone) ?? .current)
        .task { await loadWallets() }
        .mpConfirmDialog(
            isPresented: Binding(get: { creditDeleteTarget != nil }, set: { if !$0 { creditDeleteTarget = nil } }),
            title: "Xóa bút toán tín dụng?",
            message: "Dư nợ thẻ thay đổi ngay. Khoản thanh toán thẻ sẽ bị xóa cùng cả khoản trừ ở ví nguồn. Để sửa, hãy xóa rồi ghi lại.",
            confirmTitle: "Xóa"
        ) {
            if let target = creditDeleteTarget { Task { await deleteCreditItem(target) } }
            creditDeleteTarget = nil
        }
        .onChange(of: entryKind) { _, _ in
            if !categoriesForEntry.contains(where: { $0.id == categoryID }) { categoryID = categoriesForEntry.first?.id ?? "" }
        }
        .mpFormBottomSheet(
            isPresented: Binding(get: { action != nil }, set: { if !$0 { cancelAction() } }),
            title: isChoosingEntryCategory ? "Chọn nhóm" : (action == "payment" ? "Thanh toán thẻ" : "Thêm giao dịch tín dụng"),
            accessibilityIdentifier: "credit-action-sheet",
            isDismissDisabled: saving,
            onClose: cancelAction,
            fields: {
                if isChoosingEntryCategory {
                    MPCategoryPicker(
                        categories: categories,
                        kind: entryCategoryKind,
                        selectableIDs: Set(categoriesForEntry.map(\.id)),
                        selectedID: categoryID,
                        clearLabel: nil,
                        clearID: nil,
                        onSelect: { categoryID = $0; isChoosingEntryCategory = false }
                    )
                } else {
                    MPSurfaceCard {
                        VStack(alignment: .leading, spacing: CreditReferencePresentation.actionFormSpacing) {
                            if let error { MPStatusMessage(text: error, tone: .danger) }
                            if action == "entry" {
                                MPWalletSelector(title: "Loại giao dịch", options: ["purchase", "refund", "fee", "interest"], selection: $entryKind)
                                MPFormRow(
                                    title: "Nhóm",
                                    iconName: "tag",
                                    value: categoriesForEntry.first(where: { $0.id == categoryID })?.name ?? "Chọn nhóm",
                                    accessibilityIdentifier: "credit-entry-category"
                                ) { isChoosingEntryCategory = true }
                            } else {
                                MPWalletField(title: "Ví thanh toán", wallets: sourceWallets, selectionID: $sourceWalletID, emptyLabel: "Chọn ví thanh toán")
                            }
                            MPAmountField(title: "Số tiền", text: $entryAmount)
                            MPTextField(title: "Ghi chú", text: $note, placeholder: "Không bắt buộc")
                        }
                    }
                }
            },
            footer: {
                if isChoosingEntryCategory {
                    MPButton("Quay lại", style: .secondary, isDisabled: saving) { isChoosingEntryCategory = false }
                } else {
                    MPButton("Lưu", isLoading: saving, isDisabled: saveIsDisabled) { Task { await saveAction() } }
                }
            }
        )
    }
    private func paymentStatusText(_ statement: CreditStatementModel) -> String {
        let status = MPSelectionLabels.display(for: statement.paymentStatus)
        guard let paymentDueAt = statement.paymentDueAt else { return status }
        return "\(status) · hạn \(MPFormat.shortDate(paymentDueAt, timeZone: TimeZone(identifier: accountTimezone) ?? .current))"
    }

    private var categoriesForEntry: [CategoryModel] {
        let transactionType = entryKind == "refund" ? "income" : "expense"
        return categories.filter { $0.applies(to: transactionType, walletID: selectedID, walletType: "credit") }
    }

    private var entryCategoryKind: String { entryKind == "refund" ? "income" : "expense" }

    private func creditItemSubtitle(_ item: TransactionModel) -> String {
        if let note = item.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty { return note }
        return MPFormat.shortDate(item.occurredAt, timeZone: TimeZone(identifier: accountTimezone) ?? .current)
    }

    private func beginAction(_ value: String) {
        action = value
        isChoosingEntryCategory = false
        error = nil
        entryAmount = ""
        note = ""
        if value == "entry" { categoryID = categoriesForEntry.first?.id ?? "" }
    }

    private func cancelAction() {
        action = nil
        isChoosingEntryCategory = false
        error = nil
        entryAmount = ""
        note = ""
        categoryID = ""
    }

    private func deleteCreditItem(_ item: TransactionModel) async {
        do {
            try await api.deleteCreditEntry(walletID: item.walletID, transactionID: item.id)
            notice = "Đã xóa bút toán."
            error = nil
            await fetchWallets()
        } catch {
            self.error = "Không xóa được bút toán. Cần kết nối mạng."
        }
    }

    private func loadWallets() async {
        if wallets.isEmpty { await APIClient.paintFromDevice { await fetchWallets() } }
        await fetchWallets()
    }

    private func fetchWallets() async {
        do {
            let all = try await api.wallets()
            wallets = all.filter { $0.type == "credit" }
            sourceWallets = all.filter { $0.type != "credit" }
            sourceWalletID = sourceWallets.first?.id ?? ""
            selectedID = preferredWalletID.flatMap { id in
                wallets.contains(where: { $0.id == id }) ? id : nil
            } ?? wallets.first?.id ?? ""
        } catch {
            self.error = "Không thể tải ví tín dụng."
            return
        }

        do {
            categories = try await api.categories()
        } catch {
            // Keep the statement readable if catalog metadata is unavailable;
            // entry creation remains blocked until an applicable category is loaded.
            categories = []
        }

        if let profile = try? await api.profile() {
            accountTimezone = profile.timezone
        }
        await loadStatement()
    }
    private func loadStatement() async {
        guard !selectedID.isEmpty else { return }
        do {
            statement = try await api.creditStatement(walletID: selectedID)
            self.error = nil
        } catch {
            self.error = "Không thể tải sổ tín dụng."
        }
    }
    private func saveAction() async {
        guard action != nil, !saving else { return }
        saving = true
        defer { saving = false }
        if action == "entry" { await addEntry() } else { await pay() }
    }
    private var saveIsDisabled: Bool {
        CreditActionPolicy.saveIsDisabled(
            action: action,
            amount: entryAmount,
            categoryID: categoryID,
            applicableCategoryIDs: Set(categoriesForEntry.map(\.id)),
            sourceWalletID: sourceWalletID,
            eligibleSourceWalletIDs: Set(sourceWallets.map(\.id))
        )
    }
    private func addEntry() async {
        guard !selectedID.isEmpty, let amount = MPFormat.parsePositiveInteger(entryAmount) else { error = "Chọn ví tín dụng và nhập số tiền."; return }
        guard let category = categoriesForEntry.first(where: { $0.id == categoryID }) else { error = "Hãy chọn nhóm cho bút toán tín dụng."; return }
        let walletID = selectedID, kind = entryKind, text = trimmedNote
        await submit(["entry", walletID, kind, category.id, String(amount), text ?? ""], failure: "Không thể ghi nhận bút toán tín dụng.") { submission in
            try await api.createCreditEntry(walletID: walletID, input: CreditEntryInputModel(kind: kind, categoryID: category.id, amount: amount, occurredAt: submission.occurredAt, note: text), idempotencyKey: submission.key)
        }
    }

    private func pay() async {
        guard !selectedID.isEmpty, let amount = MPFormat.parsePositiveInteger(entryAmount), !sourceWalletID.isEmpty else { error = "Chọn nguồn thanh toán và nhập số tiền."; return }
        let walletID = selectedID, source = sourceWalletID, text = trimmedNote
        await submit(["payment", walletID, source, String(amount), text ?? ""], failure: "Không thể tạo thanh toán tín dụng.") { submission in
            try await api.createCreditPayment(walletID: walletID, input: CreditPaymentInputModel(sourceWalletID: source, amount: amount, occurredAt: submission.occurredAt, note: text), idempotencyKey: submission.key)
        }
    }

    private var trimmedNote: String? {
        let value = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }

    private func submit(_ intent: [String], failure: String, write: (CreditSubmissionLedger.Submission) async throws -> Bool) async {
        let ledger = CreditSubmissionLedger()
        notice = nil
        do {
            let alreadyRecorded = try await write(ledger.submission(for: intent))
            ledger.resolve(intent)
            cancelAction()
            if alreadyRecorded {
                notice = "Khoản này đã được ghi ở lần gửi trước nên không tạo thêm. Nếu đây là một khoản mới, hãy nhập và lưu lại."
            }
            await loadStatement()
        } catch {
            if CreditSubmissionLedger.isAmbiguous(error) {
                self.error = "Chưa nhận được phản hồi nên chưa biết đã ghi hay chưa. Hãy kiểm tra sổ trước khi nhập khoản khác."
            } else {
                ledger.resolve(intent)
                self.error = failure
            }
        }
    }
}

enum NotificationsPresentation {
    static let surfaceStyle: MPSurfaceCardStyle = .grouped
    static let rowSpacing: CGFloat = 0
    static let sectionSpacing = MPMetrics.sectionSpacing

    static func unread(_ items: [NotificationModel]) -> [NotificationModel] {
        items.filter { $0.readAt == nil }
    }

    static func read(_ items: [NotificationModel]) -> [NotificationModel] {
        items.filter { $0.readAt != nil }
    }

    static func sectionTitle(unread: Bool, count: Int) -> String {
        unread ? "Chưa đọc · \(count)" : "Đã đọc · \(count)"
    }
}

struct NotificationsView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    let timeZone: TimeZone
    @State private var items: [NotificationModel] = []
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: NotificationsPresentation.sectionSpacing) {
                MPScreenHeader(title: "Thông báo", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                if loading && items.isEmpty {
                    MPLoadingView(label: "Đang tải thông báo...")
                } else if let error, items.isEmpty {
                    MPErrorView(title: "Không tải được thông báo", detail: error) { Task { await load() } }
                } else if items.isEmpty {
                    MPEmptyView(title: "Chưa có thông báo", detail: "Thông báo trong ứng dụng sẽ xuất hiện tại đây.")
                } else {
                    let unreadItems = NotificationsPresentation.unread(items)
                    let readItems = NotificationsPresentation.read(items)
                    if !unreadItems.isEmpty {
                        notificationSection(title: NotificationsPresentation.sectionTitle(unread: true, count: unreadItems.count), items: unreadItems)
                    }
                    if !readItems.isEmpty {
                        notificationSection(title: NotificationsPresentation.sectionTitle(unread: false, count: readItems.count), items: readItems)
                    }
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .task { await load() }
        .refreshable { await load() }
    }

    @ViewBuilder
    private func notificationSection(title: String, items: [NotificationModel]) -> some View {
        VStack(alignment: .leading, spacing: NotificationsPresentation.sectionSpacing) {
            MPText(title, style: .secondary)
                .accessibilityAddTraits(.isHeader)
            MPSurfaceCard(style: NotificationsPresentation.surfaceStyle) {
                VStack(spacing: NotificationsPresentation.rowSpacing) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        if index > 0 { MPInsetDivider() }
                        MPGroupedRow {
                            HStack(alignment: .top, spacing: MPMetrics.sectionSpacing) {
                                MPTransactionGlyph(
                                    systemName: item.readAt == nil ? "bell.badge.fill" : "bell.fill",
                                    tone: item.readAt == nil ? "categoryIncome" : "categoryNeutral",
                                    size: 32
                                )
                                VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                                    HStack(alignment: .firstTextBaseline, spacing: MPMetrics.rowSpacing) {
                                        MPText(item.title, style: .emphasis)
                                        if item.readAt == nil { MPStatusBadge(text: "Mới", tone: .success) }
                                    }
                                    MPText(item.body, style: .secondary)
                                    MPText(MPFormat.shortDate(item.createdAt, timeZone: timeZone), style: .secondary)
                                }
                                Spacer(minLength: 0)
                                if item.readAt == nil {
                                    MPIconButton(systemName: "checkmark", label: "Đánh dấu đã đọc") { Task { await markRead(item) } }
                                        .accessibilityIdentifier("notification-mark-read-\(item.id)")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func load() async {
        if items.isEmpty {
            await APIClient.paintFromDevice { items = try await api.notifications(); loading = false }
        }
        do { items = try await api.notifications(); error = nil }
        catch { self.error = "Không thể tải thông báo." }
        loading = false
    }

    private func markRead(_ item: NotificationModel) async {
        let previous = items
        do {
            if let index = items.firstIndex(where: { $0.id == item.id }) {
                let current = items[index]
                items[index] = NotificationModel(id: current.id, kind: current.kind, title: current.title, body: current.body, readAt: current.readAt ?? MPFormat.instantString(Date()), createdAt: current.createdAt)
            }
            try await api.markNotificationRead(id: item.id)
        } catch { items = previous; self.error = "Không thể cập nhật thông báo." }
    }
}


enum PortfolioPriceStatusCopy {
    static func label(_ status: String?) -> String {
        switch status {
        case "fresh": return "giá mới cập nhật"
        case "stale": return "giá đã cũ, chưa cập nhật được"
        case "manual": return "bạn nhập tay"
        default: return "chưa xác định"
        }
    }
}


/// Plain CSV of the ledger for the owner to keep or open in a spreadsheet.
enum TransactionCSV {
    static let header = ["Ngày", "Loại", "Ví", "Danh mục", "Số tiền", "Ghi chú", "Với", "Địa điểm"]

    static func make(transactions: [TransactionModel], walletNames: [String: String], categoryNames: [String: String], timeZone: TimeZone) -> String {
        func cell(_ value: String) -> String {
            guard value.contains(",") || value.contains("\"") || value.contains("\n") else { return value }
            return "\"" + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
        }
        func kind(_ t: TransactionModel) -> String {
            if t.transferID != nil { return "Chuyển ví" }
            switch t.type {
            case "income": return "Thu"
            case "expense": return "Chi"
            case "adjustment": return t.adjustmentDirection == "increase" ? "Điều chỉnh tăng" : "Điều chỉnh giảm"
            default: return t.type
            }
        }
        var lines = [header.joined(separator: ",")]
        for t in transactions.sorted(by: { $0.occurredAt > $1.occurredAt }) {
            let row = [
                MPFormat.calendarDateString(MPFormat.parseInstant(t.occurredAt) ?? Date(), timeZone: timeZone),
                kind(t), walletNames[t.walletID] ?? "", t.categoryID.flatMap { categoryNames[$0] } ?? "",
                String(t.amount), t.note ?? "", (t.with ?? []).joined(separator: "; "), t.locationLabel ?? ""
            ]
            lines.append(row.map(cell).joined(separator: ","))
        }
        return lines.joined(separator: "\n") + "\n"
    }
}

/// One repeating local reminder to log the day's spending. The text is generic: it shows on the lock screen.
enum DailyReminder {
    static let identifier = "mypocket.daily-reminder"
    static let enabledKey = "mypocket.settings.daily-reminder.enabled"
    static let minutesKey = "mypocket.settings.daily-reminder.minutes"
    static let defaultMinutes = 21 * 60

    static func schedule(minutesFromMidnight: Int) async -> Bool {
        let center = UNUserNotificationCenter.current()
        guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return false }
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
        let content = UNMutableNotificationContent()
        content.title = "MyPocket"
        content.body = "Đến giờ ghi lại chi tiêu hôm nay."
        content.sound = .default
        var parts = DateComponents()
        parts.hour = minutesFromMidnight / 60
        parts.minute = minutesFromMidnight % 60
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: true))
        return (try? await center.add(request)) != nil
    }

    static func cancel() {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [identifier])
    }
}

struct SettingsView: View {
    let api: FinanceAPI
    let onBack: () -> Void
    @State private var reminderOn = UserDefaults.standard.bool(forKey: DailyReminder.enabledKey)
    @State private var reminderTime: Date = {
        let minutes = UserDefaults.standard.object(forKey: DailyReminder.minutesKey) as? Int ?? DailyReminder.defaultMinutes
        return Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: Date()) ?? Date()
    }()
    @State private var message: String?
    @State private var exporting = false
    @State private var exportURL: URL?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                MPScreenHeader(title: "Cài đặt", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { EmptyView() })
                MPSurfaceCard(style: .reference) {
                    VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                        MPText("Nhắc ghi chi tiêu hằng ngày", style: .emphasis)
                        Toggle("Bật nhắc nhở", isOn: Binding(get: { reminderOn }, set: { on in Task { await setReminder(on) } }))
                            .accessibilityIdentifier("settings-daily-reminder")
                        if reminderOn {
                            DatePicker("Giờ nhắc", selection: Binding(get: { reminderTime }, set: { value in reminderTime = value; Task { await setReminder(true) } }), displayedComponents: .hourAndMinute)
                                .accessibilityIdentifier("settings-daily-reminder-time")
                        }
                        MPText("Thông báo chỉ nhắc, không chứa số liệu.", style: .secondary)
                    }
                }
                MPSurfaceCard(style: .reference) {
                    VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                        MPText("Xuất dữ liệu", style: .emphasis)
                        MPText("Tạo tệp CSV gồm toàn bộ giao dịch để lưu hoặc mở bằng bảng tính. Tệp chứa số liệu thật của bạn; hãy chỉ chia sẻ cho nơi tin cậy.", style: .secondary)
                        if let exportURL {
                            ShareLink(item: exportURL) { Label("Chia sẻ tệp CSV", systemImage: "square.and.arrow.up") }
                                .accessibilityIdentifier("settings-share-csv")
                        } else {
                            MPButton("Tạo tệp CSV", isLoading: exporting) { Task { await exportCSV() } }
                                .accessibilityIdentifier("settings-export-csv")
                        }
                    }
                }
                if let message { MPStatusMessage(text: message, tone: .info) }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
    }

    private func setReminder(_ on: Bool) async {
        let defaults = UserDefaults.standard
        if on {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: reminderTime)
            let minutes = (parts.hour ?? 21) * 60 + (parts.minute ?? 0)
            if await DailyReminder.schedule(minutesFromMidnight: minutes) {
                reminderOn = true
                defaults.set(true, forKey: DailyReminder.enabledKey)
                defaults.set(minutes, forKey: DailyReminder.minutesKey)
                message = nil
            } else {
                reminderOn = false
                defaults.set(false, forKey: DailyReminder.enabledKey)
                message = "Chưa bật được nhắc nhở. Hãy cho phép thông báo cho MyPocket trong Cài đặt iPhone."
            }
        } else {
            DailyReminder.cancel()
            reminderOn = false
            defaults.set(false, forKey: DailyReminder.enabledKey)
        }
    }

    private func exportCSV() async {
        exporting = true
        defer { exporting = false }
        do {
            async let transactions = api.transactions()
            async let wallets = api.wallets()
            async let categories = api.categories()
            let profile = try? await api.profile()
            let rows = try await transactions
            let csv = TransactionCSV.make(
                transactions: rows,
                walletNames: Dictionary(uniqueKeysWithValues: ((try? await wallets) ?? []).map { ($0.id, $0.name) }),
                categoryNames: Dictionary(uniqueKeysWithValues: ((try? await categories) ?? []).map { ($0.id, $0.name) }),
                timeZone: TimeZone(identifier: profile?.timezone ?? "") ?? .current
            )
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("mypocket-giao-dich-\(MPFormat.calendarDateString(Date())).csv")
            try ("\u{FEFF}" + csv).write(to: url, atomically: true, encoding: .utf8)
            exportURL = url
            message = "Đã tạo \(rows.count) dòng."
        } catch {
            message = "Không tạo được tệp CSV. Cần kết nối mạng."
        }
    }
}
