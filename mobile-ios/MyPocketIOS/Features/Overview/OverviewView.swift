import SwiftUI
import Combine

/// Stable composition contract for the Stitch overview hierarchy. Keeping the
/// order explicit prevents a later feature card from silently moving the
/// primary wallet/report surfaces below secondary detail content.
enum OverviewReferenceSection: String, CaseIterable {
    case wallets
    case insider
    case report
    case monthSummary
    case recentTransactions

    static let stitchOrder: [OverviewReferenceSection] = [
        .wallets,
        .insider,
        .report,
        .monthSummary,
        .recentTransactions
    ]
}

enum OverviewReferenceCopy {
    static let walletAction = "Xem tất cả"
    static let jarsAction = "Xem hũ tháng"
    static let jarsActionAccessibilityID = "overview-open-jars"
}

enum OverviewPresentation {
    static func money(_ amount: Int64, masked: Bool) -> String {
        masked ? MPFormat.maskedValue : MPFormat.money(amount)
    }
}

@MainActor
final class OverviewViewModel: ObservableObject {
    @Published private(set) var wallets: [WalletModel] = []
    @Published private(set) var transactions: [TransactionModel] = []
    @Published private(set) var categories: [CategoryModel] = []
    @Published private(set) var monthSummary: MonthSummaryModel?
    @Published private(set) var insider: InsiderSummaryModel?
    @Published private(set) var jarSummary: JarMonthSummaryModel?
    @Published private(set) var reportInsights: [ReportInsightModel] = []
    @Published private(set) var isLoading = false
    @Published private(set) var monthLoading = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var monthErrorMessage: String?
    @Published private(set) var accountTimezone = TimeZone.current.identifier
    @Published private(set) var cachedAt: Date?
    @Published private(set) var overlay: [OutboxMutation] = []
    private var baseSequence = 0
    private weak var queue: FinancialMutationQueue?
    private var projection: LedgerProjection { LedgerProjection(base: transactions, intents: overlay, ownerID: ownerID) }
    var shownWallets: [WalletModel] { overlay.isEmpty ? wallets : projection.wallets(wallets) }
    var recentTransactions: [TransactionModel] {
        Array((overlay.isEmpty ? transactions : projection.rows.sorted { $0.occurredAt > $1.occurredAt }).prefix(4))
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

    var timeZone: TimeZone { TimeZone(identifier: accountTimezone) ?? .current }
    var currentMonth: String { MPFormat.currentMonth(timeZone: timeZone) }
    var totalBalance: Int64 { shownWallets.filter(\.isInTotal).reduce(0) { $0 + $1.currentBalance } }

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
        await restoreCachedSnapshot()
        await restoreCachedInsights()
        defer { isLoading = false }
        do {
            let sequence = queue?.ackSequence ?? 0
            async let walletResult = api.wallets()
            async let transactionResult = api.transactions()
            async let categoryResult = api.categories()
            async let profileResult = api.profile()
            let readWallets = try await walletResult
            let readTransactions = try await transactionResult.sorted { $0.occurredAt > $1.occurredAt }
            if wallets.isEmpty || (queue?.acceptsRead(startedAt: sequence) ?? true) {
                wallets = readWallets
                transactions = readTransactions
                baseSequence = sequence
                follow(queue)
            }
            categories = (try? await categoryResult) ?? []
            if let profile = try? await profileResult { accountTimezone = profile.timezone }
        } catch {
            await recoverLoad(error)
            return
        }
        await loadMonthSummary()
        await loadInsider()
        // Jar plan rows are secondary: refresh in the background, never block the screen.
        Task { [weak self] in await self?.loadJarSummary() }
        cachedAt = nil // the server answered; the cached banner no longer applies
        await persistSnapshot()
    }

    private func restoreCachedSnapshot() async {
        guard wallets.isEmpty, let ownerID, let snapshotCache else { return }
        do {
            guard let snapshot = try await snapshotCache.load(ownerID: ownerID) else { return }
            wallets = snapshot.wallets
            transactions = snapshot.transactions.sorted { $0.occurredAt > $1.occurredAt }
            categories = snapshot.categories
            accountTimezone = snapshot.timezone
            monthSummary = snapshot.monthSummary
            insider = snapshot.insider
            jarSummary = snapshot.jarSummary
            cachedAt = snapshot.fetchedAt
        } catch {
            // A bad cache must never block the authoritative server read.
        }
    }

    /// Keeps the insight card in place on launch instead of letting it push the screen down later.
    private func restoreCachedInsights() async {
        guard reportInsights.isEmpty, !wallets.isEmpty,
              let report = await api.cachedMonthlyReport(month: currentMonth, granularity: "day", ownerID: ownerID) else { return }
        reportInsights = Array(report.insights.prefix(3))
    }

    private func recoverLoad(_ error: Error) async {
        guard FinancialSnapshotCache.allowsFallback(error), let ownerID, let snapshotCache else {
            wallets = []; transactions = []; categories = []; monthSummary = nil; insider = nil
            errorMessage = Self.message(for: error)
            return
        }
        do {
            guard let snapshot = try await snapshotCache.load(ownerID: ownerID) else {
                throw OutboxStoreError.storageUnavailable
            }
            wallets = snapshot.wallets
            transactions = snapshot.transactions.sorted { $0.occurredAt > $1.occurredAt }
            categories = snapshot.categories
            accountTimezone = snapshot.timezone
            monthSummary = snapshot.monthSummary
            insider = snapshot.insider
            jarSummary = snapshot.jarSummary
            cachedAt = snapshot.fetchedAt
            errorMessage = nil
            monthErrorMessage = snapshot.monthSummary == nil ? "Chưa có bản lưu tổng kết tháng." : nil
        } catch {
            wallets = []; transactions = []; categories = []; monthSummary = nil; insider = nil; cachedAt = nil
            errorMessage = Self.message(for: error)
        }
    }

    private func persistSnapshot() async {
        guard let ownerID, let snapshotCache else { return }
        do {
            try await snapshotCache.save(FinancialSnapshot(
                ownerID: ownerID,
                fetchedAt: Date(),
                transactions: transactions,
                wallets: wallets,
                categories: categories,
                timezone: accountTimezone,
                monthSummary: monthSummary,
                insider: insider,
                jarSummary: jarSummary
            ))
        } catch {
            // A successful online read remains usable; cache failures are
            // surfaced only if a later offline read needs the cache.
        }
    }

    func loadInsider() async {
        do {
            let report = try await api.monthlyReport(month: currentMonth, granularity: "day", ownerID: ownerID)
            reportInsights = Array(report.insights.prefix(3))
            insider = nil
        } catch {
            reportInsights = []
        }
    }

    func loadMonthSummary() async {
        monthLoading = true
        monthErrorMessage = nil
        defer { monthLoading = false }
        do {
            monthSummary = try await api.monthSummary(month: currentMonth)
        } catch {
            monthErrorMessage = "Không tải được tổng kết tháng."
        }
    }

    func loadJarSummary() async {
        guard let summary = try? await api.jarMonth(month: currentMonth) else { return }
        jarSummary = summary
        await persistSnapshot()
    }

    /// Month-card jar rows (JAR-12/14); hidden until a jar summary exists.
    static func jarRows(_ summary: JarMonthSummaryModel?, masked: Bool) -> [(title: String, value: String)] {
        guard let summary else { return [] }
        var rows: [(String, String)] = []
        if let plan = summary.remainingPlanTotal, summary.items.contains(where: { $0.remainingPlan != nil }) {
            rows.append(("Hũ: còn có thể chi tổng", MPFormat.money(plan, masked: masked)))
        }
        rows.append(("Chưa phân bổ tháng này", MPFormat.money(summary.unassignedSpent, masked: masked)))
        return rows
    }

    static func walletSubtitle(description: String?, type: String) -> String {
        if let description = description?.trimmingCharacters(in: .whitespacesAndNewlines), !description.isEmpty {
            return description
        }
        return MPSelectionLabels.display(for: type)
    }

    var currentWeekTotals: (income: Int64, expense: Int64) {
        MPWeekReportData.totals(transactions: transactions, timeZone: timeZone)
    }

    private static func message(for error: Error) -> String {
        if let apiError = error as? APIError {
            switch apiError {
            case .missingSession: return "Phiên đăng nhập đã hết hạn."
            case .transport: return "Không thể kết nối máy chủ."
            case .problem(let problem): return problem.detail ?? "Không thể tải dữ liệu tài chính."
            default: return "Không thể tải dữ liệu tài chính."
            }
        }
        return "Không thể tải dữ liệu tài chính."
    }
}

/// The categories that took the most money in the current week or month.
enum OverviewTopSpending {
    struct Row: Identifiable, Equatable {
        let id: String
        let name: String
        let amount: Int64
        let percent: Int
    }

    static func rows(transactions: [TransactionModel], categories: [CategoryModel], period: LedgerPeriod,
                     timeZone: TimeZone, now: Date = Date(), limit: Int = 3) -> [Row] {
        let range = period.range(now: now, timeZone: timeZone)
        var totals: [String: Int64] = [:]
        for transaction in transactions {
            // Transfers, adjustments and excluded rows are not spending.
            guard transaction.type == "expense", transaction.includedInReports, transaction.transferID == nil,
                  let date = MPFormat.parseInstant(transaction.occurredAt),
                  date >= range.start, date < range.endExclusive else { continue }
            totals[transaction.categoryID ?? "", default: 0] += transaction.amount
        }
        let sum = totals.values.reduce(0, +)
        guard sum > 0 else { return [] }
        let names = Dictionary(categories.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        return totals
            .sorted { $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value }
            .prefix(limit)
            .map { Row(id: $0.key, name: names[$0.key] ?? "Khác", amount: $0.value, percent: Int((Double($0.value) / Double(sum) * 100).rounded())) }
    }
}

struct OverviewView: View {
    @Environment(\.mpTabIsActive) private var tabIsActive
    @Environment(\.mpFinancialQueue) private var financialQueue
    @StateObject private var model: OverviewViewModel
    @Binding private var masked: Bool
    let onOpenTransactions: () -> Void
    let onOpenWallets: () -> Void
    let onOpenMonth: () -> Void
    var onOpenReports: () -> Void = {}
    var onSearch: (() -> Void)? = nil
    @State private var topSpendingPeriod = "month"
    let onOpenJars: () -> Void
    let onOpenNotifications: () -> Void

    init(
        api: FinanceAPI,
        ownerID: String? = nil,
        snapshotCache: FinancialSnapshotCache? = nil,
        masked: Binding<Bool> = .constant(false),
        onOpenTransactions: @escaping () -> Void,
        onOpenWallets: @escaping () -> Void = {},
        onOpenMonth: @escaping () -> Void = {},
        onOpenReports: @escaping () -> Void = {},
        onOpenJars: @escaping () -> Void = {},
        onOpenNotifications: @escaping () -> Void = {},
        onSearch: (() -> Void)? = nil
    ) {
        _model = StateObject(wrappedValue: OverviewViewModel(api: api, ownerID: ownerID, snapshotCache: snapshotCache))
        _masked = masked
        self.onOpenTransactions = onOpenTransactions
        self.onOpenWallets = onOpenWallets
        self.onOpenMonth = onOpenMonth
        self.onOpenReports = onOpenReports
        self.onOpenJars = onOpenJars
        self.onOpenNotifications = onOpenNotifications
        self.onSearch = onSearch
    }

    var body: some View {
        VStack(spacing: 0) {
            MPBalanceHeader(
                totalBalance: OverviewPresentation.money(model.totalBalance, masked: false),
                masked: masked,
                onToggleMask: { masked.toggle() },
                onSearch: onSearch,
                onNotifications: onOpenNotifications
            )
            ScrollView {
                VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                    if model.isLoading && model.wallets.isEmpty {
                        MPLoadingView(label: "Đang tải tổng quan...")
                    } else if let errorMessage = model.errorMessage, model.wallets.isEmpty {
                        MPErrorView(title: "Không tải được tổng quan", detail: errorMessage) {
                            Task { await model.load() }
                        }
                    } else {
                        if let cachedAt = model.cachedAt, !model.isLoading {
                            MPStatusMessage(text: "Bản lưu \(cachedAt.mpCachedStamp) · Chưa cập nhật từ máy chủ.", tone: .info)
                        }
                        walletsCard
                        if !model.reportInsights.isEmpty {
                            MPReportInsiderCard(insights: model.reportInsights, masked: masked, onOpen: onOpenReports)
                                .accessibilityIdentifier("overview-section-insider")
                        } else if let insider = model.insider {
                            MPMoneyInsiderCard(value: insider, masked: masked, onOpen: onOpenReports)
                                .accessibilityIdentifier("overview-section-insider")
                        }
                        if let summary = model.monthSummary {
                            MPOverviewReportCard(summary: summary, weekIncome: model.currentWeekTotals.income, weekExpense: model.currentWeekTotals.expense, masked: masked, onOpen: onOpenReports)
                                .accessibilityIdentifier("overview-section-report")
                        }
                        topSpendingCard
                        recentTransactionsCard
                        monthSummaryCard
                    }
                }
                .padding(.horizontal, MPMetrics.pagePadding)
                .padding(.top, MPMetrics.sectionSpacing)
                .padding(.bottom, MPMetrics.pagePadding)
            }
            .refreshable { await model.load() }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, model.timeZone)
        .task { model.follow(financialQueue); await model.load() }
        .onReceive(financialQueue?.overlayChanges ?? Empty<Void, Never>().eraseToAnyPublisher()) { _ in model.follow(financialQueue) }
        .mpRefreshOnTabActivation(tabIsActive) { await model.load() }
        .onReceive(financialQueue?.$revision.dropFirst().eraseToAnyPublisher() ?? Empty<Int, Never>().eraseToAnyPublisher()) { _ in
            Task { await model.load() }
        }
    }

    private var topSpendingCard: some View {
        let rows = OverviewTopSpending.rows(
            transactions: model.transactions, categories: model.categories,
            period: LedgerPeriod(rawValue: topSpendingPeriod) ?? .month, timeZone: model.timeZone)
        return MPSurfaceCard(style: .grouped) {
            VStack(alignment: .leading, spacing: 0) {
                MPGroupedRow {
                    MPSectionHeader(title: "Chi tiêu nhiều nhất", actionTitle: "Xem chi tiết", action: onOpenReports)
                }
                MPGroupedRow {
                    MPSegmentedControl(options: [("week", "Tuần"), ("month", "Tháng")], selection: $topSpendingPeriod)
                }
                if rows.isEmpty {
                    MPGroupedRow { MPText("Nhóm chi tiêu nhiều nhất sẽ hiển thị ở đây.", style: .secondary) }
                } else {
                    ForEach(rows) { row in
                        MPInsetDivider()
                        MPGroupedRow {
                            MPMetricRow(title: "\(row.name) · \(row.percent)%", value: MPFormat.money(row.amount, masked: masked), masked: masked, tone: .expense)
                        }
                        .accessibilityIdentifier("overview-top-spending-\(row.id)")
                    }
                }
            }
        }
        .accessibilityIdentifier("overview-section-top-spending")
    }

    private var monthSummaryCard: some View {
        MPSurfaceCard(style: .grouped) {
            VStack(alignment: .leading, spacing: 0) {
                MPGroupedRow {
                    MPSectionHeader(title: "Tổng kết tháng", actionTitle: "Xem chi tiết", action: onOpenMonth)
                }
                MPDivider()
                MPGroupedRow {
                    VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                        if model.monthLoading && model.monthSummary == nil {
                            MPStatusMessage(text: "Đang tải tổng kết tháng.", tone: .info)
                        } else if let monthErrorMessage = model.monthErrorMessage {
                            MPStatusMessage(text: monthErrorMessage, tone: .danger)
                            MPButton("Thử lại", style: .plain, fullWidth: false) {
                                Task { await model.loadMonthSummary() }
                            }
                        } else if let summary = model.monthSummary {
                            MPText(
                                "\(MPFormat.monthLabel(summary.month)) · \(summary.isComplete ? "Đã hoàn tất" : "Đang diễn ra")",
                                style: .secondary
                            )
                            if !summary.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                MPText(summary.note, style: .secondary).lineLimit(2)
                            }
                            ForEach(Array(OverviewViewModel.jarRows(model.jarSummary, masked: masked).enumerated()), id: \.offset) { _, row in
                                MPMetricRow(title: row.title, value: row.value)
                                    .accessibilityIdentifier("overview-jar-row")
                            }
                            MPButton(OverviewReferenceCopy.jarsAction, style: .plain, fullWidth: false, action: onOpenJars)
                                .accessibilityIdentifier(OverviewReferenceCopy.jarsActionAccessibilityID)
                        }
                    }
                }
            }
        }
        .accessibilityIdentifier("overview-section-month-summary")
    }

    private var walletsCard: some View {
        MPSurfaceCard(style: .grouped) {
            VStack(alignment: .leading, spacing: 0) {
                MPGroupedRow {
                    MPSectionHeader(title: "Ví của tôi", actionTitle: OverviewReferenceCopy.walletAction, action: onOpenWallets)
                }
                if model.wallets.isEmpty {
                    MPDivider()
                    MPGroupedRow { MPText("Chưa có ví.", style: .secondary) }
                } else {
                    ForEach(Array(model.shownWallets.prefix(3).enumerated()), id: \.element.id) { index, wallet in
                        if index == 0 { MPDivider() } else { MPInsetDivider() }
                        MPGroupedRow {
                            MPWalletRow(
                                name: wallet.name,
                                type: wallet.type,
                                balance: OverviewPresentation.money(wallet.currentBalance, masked: masked),
                                subtitle: OverviewViewModel.walletSubtitle(description: wallet.description, type: wallet.type),
                                isNegative: wallet.currentBalance < 0
                            )
                        }
                    }
                    if model.wallets.count > 3 {
                        MPDivider()
                        MPGroupedRow {
                            MPButton("Xem tất cả \(model.wallets.count) ví", style: .plain, fullWidth: false, action: onOpenWallets)
                                .accessibilityIdentifier("overview-view-all-wallets")
                        }
                    }
                }
            }
        }
        .accessibilityIdentifier("overview-section-wallets")
    }

    private var recentTransactionsCard: some View {
        MPSurfaceCard(style: .grouped) {
            VStack(alignment: .leading, spacing: 0) {
                MPGroupedRow {
                    MPSectionHeader(title: "Giao dịch gần đây", actionTitle: "Xem tất cả", action: onOpenTransactions)
                }
                if model.recentTransactions.isEmpty {
                    MPDivider()
                    MPGroupedRow { MPText("Chưa có giao dịch.", style: .secondary) }
                } else {
                    ForEach(Array(model.recentTransactions.enumerated()), id: \.element.id) { index, transaction in
                        if index == 0 { MPDivider() } else { MPInsetDivider() }
                        let category = model.categories.first(where: { $0.id == transaction.categoryID })
                        MPGroupedRow {
                            MPTransactionRow(
                                transaction: transaction, category: category,
                                timeZone: model.timeZone, masked: masked
                            )
                            .accessibilityIdentifier("overview-transaction-\(transaction.id)")
                        }
                    }
                }
            }
        }
        .accessibilityIdentifier("overview-section-recent-transactions")
    }
}
