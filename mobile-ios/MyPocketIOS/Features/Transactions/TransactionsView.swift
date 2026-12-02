import SwiftUI
import Combine

enum TransactionEditorPolicy {
    static func applicableCategories(type: String, walletID: String, walletType: String, categories: [CategoryModel]) -> [CategoryModel] {
        categories.filter { $0.applies(to: type, walletID: walletID, walletType: walletType) }
    }

    static func requiredCategoryID(type: String, walletID: String, walletType: String, categories: [CategoryModel], currentID: String) -> String {
        let valid = applicableCategories(type: type, walletID: walletID, walletType: walletType, categories: categories)
        if valid.contains(where: { $0.id == currentID }) { return currentID }
        if let retained = categories.first(where: { $0.id == currentID && $0.isActive == false }),
           retained.appliesIgnoringActivity(to: type, walletID: walletID, walletType: walletType) {
            return retained.id
        }
        return valid.first?.id ?? ""
    }

    static func canUseJar(type: String, category: CategoryModel?, walletType: String) -> Bool {
        type == "expense"
            && category?.systemKey != "expense_transfer_out"
            && (walletType == "basic" || walletType == "goal")
    }

    static func jarOptions(
        summary: JarMonthSummaryModel?,
        selectedJarID: String,
        selectedJarName: String?
    ) -> [MPSelectionOption] {
        var options = [MPSelectionOption(id: "", label: "Không chọn")]
        guard let summary else { return options }
        let activeIDs = Set(summary.items.filter(\.active).map(\.jarID))
        options += summary.jars
            .filter { activeIDs.contains($0.jarID) }
            .map { MPSelectionOption(id: $0.jarID, label: $0.name) }
        if !selectedJarID.isEmpty, !activeIDs.contains(selectedJarID) {
            let name = summary.jars.first(where: { $0.jarID == selectedJarID })?.name
                ?? selectedJarName
                ?? "Hũ không có cấu hình tháng"
            options.append(MPSelectionOption(id: selectedJarID, label: "\(name) (đã gỡ khỏi tháng)"))
        }
        return options
    }

    static func hasActiveJar(_ jarID: String, summary: JarMonthSummaryModel?) -> Bool {
        guard !jarID.isEmpty, let summary else { return false }
        return summary.items.contains { $0.jarID == jarID && $0.active }
    }
}

enum DebtDraftPolicy {
    static let maxPrincipalAmount: Int64 = 9_007_199_254_740_991
    static func isDebtMode(_ mode: String) -> Bool { mode == "debt" }

    static func isValid(direction: String, amount: String, counterparty: String, dueOn: String) -> Bool {
        let parsedAmount = MPFormat.parsePositiveInteger(amount) ?? 0
        return ["borrowed", "lent"].contains(direction)
            && parsedAmount > 0 && parsedAmount <= maxPrincipalAmount
            && !counterparty.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && isStrictCalendarDate(dueOn)
    }

    private static func isStrictCalendarDate(_ value: String) -> Bool {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3,
              parts.allSatisfy({ $0.allSatisfy { $0.isNumber } }),
              parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]),
              (1...12).contains(month), (1...31).contains(day) else { return false }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        var components = DateComponents()
        components.calendar = calendar
        components.timeZone = .gmt
        components.year = year
        components.month = month
        components.day = day
        guard let date = calendar.date(from: components) else { return false }
        let actual = calendar.dateComponents([.year, .month, .day], from: date)
        return actual.year == year && actual.month == month && actual.day == day
    }
}

/// The ledger periods that move along a rail. "all" and "custom" are not rolling periods.
enum LedgerPeriod: String, CaseIterable {
    case day, week, month, quarter, year

    static let choices: [(id: String, label: String)] = [
        ("day", "Ngày"), ("week", "Tuần"), ("month", "Tháng"), ("quarter", "Quý"), ("year", "Năm"),
        ("all", "Toàn thời gian"), ("custom", "Tùy chỉnh")
    ]

    private static func calendar(_ timeZone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    private func start(containing date: Date, calendar: Calendar) -> Date {
        let parts = calendar.dateComponents([.year, .month], from: date)
        switch self {
        case .day: return calendar.startOfDay(for: date)
        case .week: return MPFormat.weekRange(now: date, timeZone: calendar.timeZone).start
        case .month: return calendar.date(from: parts) ?? date
        case .quarter:
            let month = ((parts.month ?? 1) - 1) / 3 * 3 + 1
            return calendar.date(from: DateComponents(year: parts.year, month: month, day: 1)) ?? date
        case .year: return calendar.date(from: DateComponents(year: parts.year, month: 1, day: 1)) ?? date
        }
    }

    private var step: (component: Calendar.Component, count: Int) {
        switch self {
        case .day: return (.day, 1)
        case .week: return (.day, 7)
        case .month: return (.month, 1)
        case .quarter: return (.month, 3)
        case .year: return (.year, 1)
        }
    }

    /// Zero is the period containing `now`; negative offsets are earlier periods.
    func range(now: Date = Date(), offset: Int = 0, timeZone: TimeZone) -> (start: Date, endExclusive: Date) {
        let calendar = Self.calendar(timeZone)
        let current = start(containing: now, calendar: calendar)
        let shifted = calendar.date(byAdding: step.component, value: step.count * offset, to: current) ?? current
        return (shifted, calendar.date(byAdding: step.component, value: step.count, to: shifted) ?? shifted)
    }

    func offset(of date: Date, now: Date = Date(), timeZone: TimeZone) -> Int {
        let calendar = Self.calendar(timeZone)
        let difference = calendar.dateComponents([step.component], from: start(containing: now, calendar: calendar), to: start(containing: date, calendar: calendar))
        return (difference.value(for: step.component) ?? 0) / step.count
    }

    /// The latest period that has a row, never in the future.
    func newestOffset(of transactions: [TransactionModel], walletSelection: String, accountTimezone: String, now: Date = Date()) -> Int {
        let timeZone = TimeZone(identifier: accountTimezone) ?? .current
        return transactions
            .filter { walletSelection == "__all__" || $0.walletID == walletSelection }
            .compactMap { MPFormat.parseInstant($0.occurredAt) }
            .map { offset(of: $0, now: now, timeZone: timeZone) }
            .filter { $0 <= 0 }
            .max() ?? 0
    }

    func label(now: Date = Date(), offset: Int, timeZone: TimeZone) -> String {
        let range = range(now: now, offset: offset, timeZone: timeZone)
        let calendar = Self.calendar(timeZone)
        let parts = calendar.dateComponents([.year, .month, .day], from: range.start)
        let year = parts.year ?? 0, month = parts.month ?? 0, day = parts.day ?? 0
        switch self {
        case .day:
            if offset == 0 { return "Hôm nay" }
            if offset == -1 { return "Hôm qua" }
            return String(format: "%02d/%02d/%04d", day, month, year)
        case .week: return MPFormat.weekRangeLabel(start: range.start, endExclusive: range.endExclusive, timeZone: timeZone)
        case .month:
            if offset == 0 { return "Tháng này" }
            if offset == -1 { return "Tháng trước" }
            return String(format: "%02d/%04d", month, year)
        case .quarter: return "Quý \((month - 1) / 3 + 1)/\(year)"
        case .year: return String(year)
        }
    }
}

struct RelatedTransfer: Equatable {
    let title: String
    let amount: Int64
    let isIncoming: Bool

    init?(of transaction: TransactionModel, in loaded: [TransactionModel], walletName: (String) -> String?) {
        guard let pair = transaction.transferID, !pair.isEmpty,
              let other = loaded.first(where: { $0.transferID == pair && $0.id != transaction.id }) else { return nil }
        isIncoming = other.type == "income"
        let name = walletName(other.walletID) ?? "ví khác"
        title = isIncoming ? "Nhận tại \(name)" : "Chuyển đi từ \(name)"
        amount = other.amount
    }
}

enum TransactionDetailPolicy {
    static func canEditOrdinary(_ transaction: TransactionModel, isCreditWallet: Bool) -> Bool {
        !isCreditWallet && transaction.transferID == nil && transaction.type != "adjustment" && transaction.creditKind == nil
    }

    static func canLinkTravel(_ transaction: TransactionModel, isCreditWallet: Bool) -> Bool {
        canEditOrdinary(transaction, isCreditWallet: isCreditWallet)
    }

    static func actionKind(_ transaction: TransactionModel, isCreditWallet: Bool) -> String {
        if isCreditWallet || transaction.creditKind != nil { return "credit" }
        if transaction.transferID != nil { return "transfer" }
        if transaction.type == "adjustment" { return "adjustment" }
        return "ordinary"
    }
}

enum TransactionDetailPresentation {
    struct Row: Equatable {
        let title: String
        let value: String
    }

    static func rows(
        transaction: TransactionModel,
        categoryName: String?,
        walletName: String?,
        timeZone: TimeZone,
        includesContext: Bool = true
    ) -> [Row] {
        let category = categoryName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let wallet = walletName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let note = transaction.note?.trimmingCharacters(in: .whitespacesAndNewlines)
        var rows: [Row] = []
        if includesContext {
            rows.append(Row(title: "Danh mục", value: category.flatMap { $0.isEmpty ? nil : $0 } ?? fallbackCategory(for: transaction)))
            rows.append(Row(title: "Ví", value: wallet.flatMap { $0.isEmpty ? nil : $0 } ?? "Ví đã xóa"))
            if let jar = transaction.jarName?.trimmingCharacters(in: .whitespacesAndNewlines), !jar.isEmpty {
                rows.append(Row(title: "Hũ", value: jar))
            }
        }
        if let note, !note.isEmpty {
            rows.append(Row(title: "Ghi chú", value: note))
        }
        rows.append(Row(title: "Ngày", value: MPFormat.shortDate(transaction.occurredAt, timeZone: timeZone)))
        if let people = transaction.with, !people.isEmpty {
            rows.append(Row(title: "Với", value: people.joined(separator: ", ")))
        }
        if let place = transaction.locationLabel, !place.isEmpty {
            rows.append(Row(title: "Địa điểm", value: place))
        }
        if let raw = transaction.remindAt, let date = MPFormat.parseInstant(raw) {
            rows.append(Row(title: "Nhắc nhở", value: TransactionReminderScheduler.label(for: date, timeZone: timeZone)))
        }
        rows.append(Row(
            title: "Báo cáo",
            value: transaction.includedInReports ? "Được tính vào báo cáo" : "Không tính vào báo cáo"
        ))
        return rows
    }

    private static func fallbackCategory(for transaction: TransactionModel) -> String {
        if transaction.type == "adjustment" { return "Điều chỉnh số dư" }
        if transaction.transferID?.isEmpty == false { return transaction.type == "income" ? "Nhận chuyển ví" : "Chuyển sang ví khác" }
        if let creditKind = transaction.creditKind { return MPSelectionLabels.creditKind(creditKind) }
        return transaction.type == "income" ? "Khoản thu" : "Khoản chi"
    }
}

enum TransactionSearchPresentationState: Equatable {
    case prompt
    case empty
    case results(Int)
}

enum TransactionsPresentation {
    struct DayGroup: Equatable {
        let dayNumber: String
        let weekday: String
        let monthYear: String
    }

    static func scopeBalance(wallets: [WalletModel], selectionID: String) -> Int64? {
        guard !wallets.isEmpty else { return nil }
        if selectionID == "__all__" {
            return MPWalletManagementPolicy.totalBalance(from: wallets)
        }
        return wallets.first(where: { $0.id == selectionID })?.currentBalance
    }

    static func searchState(query: String, resultCount: Int) -> TransactionSearchPresentationState {
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .prompt }
        return resultCount == 0 ? .empty : .results(resultCount)
    }

    static func searchIsAvailable(walletType: String?, selectionMode: Bool) -> Bool {
        !selectionMode && walletType != "goal" && walletType != "credit"
    }

    static func signedAmount(for transaction: TransactionModel) -> Int64 {
        MPTransactionPresentation.signedAmount(for: transaction)
    }

    static func groupTotal(_ transactions: [TransactionModel]) -> Int64 {
        transactions.reduce(0) { $0 + signedAmount(for: $1) }
    }

    static func dayHeading(_ key: String, timeZone: TimeZone, now: Date = Date()) -> String {
        if key == MPFormat.calendarDateString(now, timeZone: timeZone) { return "Hôm nay" }
        return dayGroup(key, timeZone: timeZone)?.weekday ?? key
    }

    static func categoryRowDate(_ occurredAt: String, timeZone: TimeZone, now: Date = Date()) -> String {
        guard let instant = MPFormat.parseInstant(occurredAt) else { return MPFormat.shortDate(occurredAt, timeZone: timeZone) }
        let key = MPFormat.calendarDateString(instant, timeZone: timeZone)
        guard let day = dayGroup(key, timeZone: timeZone) else { return key }
        return "\(day.dayNumber) \(day.monthYear), \(dayHeading(key, timeZone: timeZone, now: now))"
    }

    static func dayGroup(_ key: String, timeZone: TimeZone) -> DayGroup? {
        guard let date = MPFormat.parseCalendarDate(key, timeZone: timeZone) else { return nil }
        func formatter(_ format: String) -> DateFormatter {
            let formatter = DateFormatter()
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.locale = Locale(identifier: "vi_VN")
            formatter.timeZone = timeZone
            formatter.dateFormat = format
            return formatter
        }
        return DayGroup(
            dayNumber: formatter("d").string(from: date),
            weekday: formatter("EEEE").string(from: date),
            monthYear: formatter("MMMM yyyy").string(from: date)
        )
    }

    static func newestWeekOffset(
        transactions: [TransactionModel],
        walletSelection: String,
        accountTimezone: String,
        now: Date = Date()
    ) -> Int {
        let timeZone = TimeZone(identifier: accountTimezone) ?? .current
        let currentWeekStart = MPFormat.weekRange(now: now, timeZone: timeZone).start
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone

        return transactions
            .filter { walletSelection == "__all__" || $0.walletID == walletSelection }
            .compactMap { transaction -> Int? in
                guard let date = MPFormat.parseInstant(transaction.occurredAt) else { return nil }
                let transactionWeekStart = MPFormat.weekRange(now: date, timeZone: timeZone).start
                guard transactionWeekStart <= currentWeekStart else { return nil }
                let days = calendar.dateComponents([.day], from: currentWeekStart, to: transactionWeekStart).day ?? 0
                return min(0, days / 7)
            }
            .max() ?? 0
    }
}

enum MPWalletScopePreference {
    private static let keyPrefix = "mypocket.transaction-wallet-scope."

    static func load(ownerID: String?, defaults: UserDefaults = .standard) -> String? {
        guard let key = preferenceKey(ownerID: ownerID),
              let walletID = defaults.string(forKey: key),
              !walletID.isEmpty,
              walletID != "__all__" else { return nil }
        return walletID
    }

    static func store(_ walletID: String, ownerID: String?, defaults: UserDefaults = .standard) {
        guard let key = preferenceKey(ownerID: ownerID) else { return }
        if walletID.isEmpty || walletID == "__all__" {
            defaults.removeObject(forKey: key)
        } else {
            defaults.set(walletID, forKey: key)
        }
    }

    private static func preferenceKey(ownerID: String?) -> String? {
        guard let ownerID = ownerID?.trimmingCharacters(in: .whitespacesAndNewlines),
              !ownerID.isEmpty else { return nil }
        return keyPrefix + ownerID
    }
}

@MainActor
final class TransactionsViewModel: ObservableObject {
    @Published private(set) var transactions: [TransactionModel] = [] {
        didSet { transactionsRevision &+= 1 }
    }
    private var transactionsRevision = 0
    private var filterMemo: (key: FilterKey, rows: [TransactionModel], income: Int64, expense: Int64)?

    private struct FilterKey: Equatable {
        let revision: Int
        let wallet, period, jar, timezone: String
        let weekOffset: Int
        let customStart, customEnd, today: Date
    }

    /// Unconfirmed changes (and ones confirmed after the displayed read), applied on top of it.
    private var overlay: [OutboxMutation] = []
    private var baseSequence = 0
    private weak var queue: FinancialMutationQueue?
    private var projectionMemo: (revision: Int, value: LedgerProjection)?
    private var conflictIDs: Set<UUID> = []

    var projection: LedgerProjection {
        if let projectionMemo, projectionMemo.revision == transactionsRevision { return projectionMemo.value }
        let value = LedgerProjection(base: transactions, intents: overlay, ownerID: ownerID)
        projectionMemo = (transactionsRevision, value)
        return value
    }
    var shownTransactions: [TransactionModel] { overlay.isEmpty ? transactions : projection.rows }
    var shownWallets: [WalletModel] { overlay.isEmpty ? wallets : projection.wallets(wallets) }
    func isPending(_ id: String) -> Bool { !overlay.isEmpty && projection.pendingIDs.contains(id) }
    /// A row without a server-recognised identifier cannot be changed until it has synced.
    static func isLocalOnlyRow(_ transaction: TransactionModel) -> Bool { transaction.id.hasPrefix(LedgerProjection.localIDPrefix) }

    func follow(_ queue: FinancialMutationQueue?) {
        self.queue = queue
        let next = queue?.overlay(since: baseSequence) ?? []
        guard !next.isEmpty || !overlay.isEmpty else { return }
        let before = projection.pendingIDs
        objectWillChange.send()
        overlay = next
        transactionsRevision &+= 1
        // Show what was just saved: move to its week when another week is on screen.
        let added = projection.rows.filter { projection.pendingIDs.contains($0.id) && !before.contains($0.id) }
        if let period = LedgerPeriod(rawValue: periodSelection), !added.isEmpty, !filteredTransactions.contains(where: { row in added.contains { $0.id == row.id } }) {
            weekOffset = period.newestOffset(of: added, walletSelection: walletSelection, accountTimezone: accountTimezone)
        }
        // A new conflict is compared with the server's current rows, so fetch them.
        let conflicts = Set(next.filter { $0.state == .conflict }.map(\.id))
        if !conflicts.subtracting(conflictIDs).isEmpty { Task { await load() } }
        conflictIDs = conflicts
    }

    /// Queues a change when this server can replay it. False means the caller must go online.
    private func queueChange(_ kind: LedgerChange.Kind, rows: [TransactionModel], build: (inout LedgerChange) -> Void = { _ in }, targetID: String) -> Bool {
        guard let queue, queue.canQueue(kind), !rows.isEmpty, !rows.contains(where: Self.isLocalOnlyRow) else { return false }
        var change = LedgerChange(kind: kind, targetID: targetID, rows: rows, expectedVersion: LedgerChange.version(of: rows))
        build(&change)
        errorMessage = nil
        Task {
            do { _ = try await queue.submit(.change(change), key: UUID()) }
            catch { errorMessage = "Chưa lưu được thay đổi trên thiết bị. Hãy thử lại." }
            follow(queue)
        }
        return true
    }

    /// Resolves a conflict in the owner's favour: the same change, based on the current server rows.
    func reapply(_ item: OutboxMutation) async -> Bool {
        guard let queue, case .change(var change) = item.payload else { return false }
        let current = transactions.filter { $0.id == change.targetID || $0.transferID == change.targetID }
        guard !current.isEmpty else { return false }
        change.rows = current
        change.expectedVersion = LedgerChange.version(of: current)
        do { _ = try await queue.replaceRejected(id: item.id, payload: .change(change), key: UUID()) }
        catch { return false }
        follow(queue)
        return true
    }

    func serverSummary(of item: OutboxMutation) -> String? {
        guard case .change(let change) = item.payload else { return nil }
        guard let row = transactions.first(where: { $0.id == change.targetID || $0.transferID == change.targetID }) else {
            return "Trên server: dòng này không còn nữa."
        }
        let note = row.note.flatMap { $0.isEmpty ? nil : " · " + $0 } ?? ""
        return "Trên server: \(MPFormat.money(row.amount)) · \(MPFormat.shortDate(row.occurredAt))\(note)"
    }

    @Published private(set) var wallets: [WalletModel] = []
    @Published private(set) var categories: [CategoryModel] = []
    @Published private(set) var isLoading = false
    @Published private(set) var isBulkDeleting = false
    @Published private(set) var bulkDeleteErrorMessage: String?
    @Published private(set) var errorMessage: String?
    @Published private(set) var cachedAt: Date?
    @Published private(set) var cacheWarning: String?
    @Published var walletSelection: String {
        didSet { MPWalletScopePreference.store(walletSelection, ownerID: ownerID, defaults: preferences) }
    }
    /// The wallet and month to open the report with; periods other than a custom range show this month.
    func reportScope() -> ReportScopeRequest {
        var month: String?
        if periodSelection == "custom" {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: accountTimezone) ?? .current
            let parts = calendar.dateComponents([.year, .month], from: customStart)
            if let year = parts.year, let value = parts.month { month = String(format: "%04d-%02d", year, value) }
        }
        return ReportScopeRequest(month: month, walletID: walletSelection == "__all__" ? nil : walletSelection)
    }

    @Published var periodSelection = LedgerPeriod.month.rawValue
    @Published var jarSelection = JarLedgerFilter.all
    @Published private(set) var jarSummary: JarMonthSummaryModel?
    @Published var weekOffset = 0
    @Published var groupByCategory = false
    @Published var customStart = Calendar.current.date(byAdding: .day, value: -30, to: Date()) ?? Date()
    @Published var customEnd = Date()
    @Published private(set) var accountTimezone = TimeZone.current.identifier

    private let api: FinanceAPI
    private let ownerID: String?
    private let snapshotCache: FinancialSnapshotCache?
    private let preferences: UserDefaults
    private let bulkDeleteOperation: @Sendable ([String]) async throws -> Void
    private var hasResolvedInitialWeek = false

    init(
        api: FinanceAPI,
        initialWalletID: String? = nil,
        ownerID: String? = nil,
        snapshotCache: FinancialSnapshotCache? = nil,
        preferences: UserDefaults = .standard,
        bulkDeleteOperation: (@Sendable ([String]) async throws -> Void)? = nil
    ) {
        self.api = api
        self.ownerID = ownerID
        self.snapshotCache = snapshotCache
        self.preferences = preferences
        self.bulkDeleteOperation = bulkDeleteOperation ?? { ids in
            try await api.deleteTransactions(ids: ids)
        }
        let routeWalletID = initialWalletID?.isEmpty == false ? initialWalletID : nil
        self.walletSelection = routeWalletID ?? MPWalletScopePreference.load(ownerID: ownerID, defaults: preferences) ?? "__all__"
        if let routeWalletID {
            MPWalletScopePreference.store(routeWalletID, ownerID: ownerID, defaults: preferences)
        }
    }

    var filteredTransactions: [TransactionModel] { filtered.rows }

    /// The view reads the filtered ledger many times per render; filter once per input change.
    private var filtered: (key: FilterKey, rows: [TransactionModel], income: Int64, expense: Int64) {
        let key = FilterKey(revision: transactionsRevision, wallet: walletSelection, period: periodSelection,
                            jar: jarSelection, timezone: accountTimezone, weekOffset: weekOffset,
                            customStart: customStart, customEnd: customEnd,
                            today: Calendar.current.startOfDay(for: Date()))
        if let filterMemo, filterMemo.key == key { return filterMemo }
        let rows = Self.applyFilters(
            shownTransactions,
            walletSelection: walletSelection,
            periodSelection: periodSelection,
            customStart: customStart,
            customEnd: customEnd,
            accountTimezone: accountTimezone,
            weekOffset: weekOffset,
            jarSelection: jarSelection
        )
        var income: Int64 = 0, expense: Int64 = 0
        for row in rows {
            if row.type == "income" { income += row.amount } else if row.type == "expense" { expense += row.amount }
        }
        let memo = (key: key, rows: rows, income: income, expense: expense)
        filterMemo = memo
        return memo
    }

    var jarOptions: [MPSelectionOption] { JarLedgerFilter.options(summary: jarSummary, transactions: transactions) }
    var accountOwnerID: String? { ownerID }

    /// Month of the viewed range (week start, or custom start) in the account timezone.
    var viewedMonth: String {
        let timeZone = TimeZone(identifier: accountTimezone) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let anchor = LedgerPeriod(rawValue: periodSelection)?.range(offset: weekOffset, timeZone: timeZone).start ?? customStart
        let parts = calendar.dateComponents([.year, .month], from: anchor)
        return String(format: "%04d-%02d", parts.year ?? 0, parts.month ?? 0)
    }

    /// Background, non-blocking: jars of the viewed month feed the filter; failures leave the transaction-derived options.
    func loadJars() async {
        let month = viewedMonth
        if let summary = try? await api.jarMonth(month: month), month == viewedMonth { jarSummary = summary }
    }

    static func applyFilters(
        _ transactions: [TransactionModel],
        walletSelection: String,
        periodSelection: String,
        customStart: Date,
        customEnd: Date,
        accountTimezone: String,
        weekOffset: Int = 0,
        jarSelection: String = JarLedgerFilter.all,
        now: Date = Date()
    ) -> [TransactionModel] {
        let walletOnly = walletSelection == "__all__" ? transactions : transactions.filter { $0.walletID == walletSelection }
        let walletFiltered = jarSelection == JarLedgerFilter.all ? walletOnly : walletOnly.filter { JarLedgerFilter.matches($0, selection: jarSelection) }
        if periodSelection == "all" { return walletFiltered.sorted { $0.occurredAt > $1.occurredAt } }
        let timeZone = TimeZone(identifier: accountTimezone) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let start: Date
        let end: Date
        if let period = LedgerPeriod(rawValue: periodSelection) {
            let range = period.range(now: now, offset: weekOffset, timeZone: timeZone)
            start = range.start
            end = range.endExclusive
        } else {
            start = calendar.startOfDay(for: customStart)
            end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: customEnd)) ?? Date()
        }
        guard end > start else { return [] }
        return walletFiltered.filter {
            guard let date = MPFormat.parseInstant($0.occurredAt) else { return false }
            return date >= start && date < end
        }.sorted { $0.occurredAt > $1.occurredAt }
    }

    /// Keyword search over category, note, "Với", place, amount (digits), wallet and jar, narrowed by
    /// optional type and category filters. A filter alone (no keyword) lists the matching rows.
    static func search(
        _ transactions: [TransactionModel],
        query: String,
        categories: [CategoryModel],
        wallets: [WalletModel] = [],
        type: String = "",
        categoryID: String = ""
    ) -> [TransactionModel] {
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedQuery.isEmpty || !type.isEmpty || !categoryID.isEmpty else { return [] }
        let categoryNames = Dictionary(uniqueKeysWithValues: categories.map { ($0.id, $0.name) })
        let walletNames = Dictionary(uniqueKeysWithValues: wallets.map { ($0.id, $0.name) })
        let locale = Locale(identifier: "vi_VN")
        let digits = trimmedQuery.filter(\.isNumber)

        // Vietnamese "đ" is its own letter, not an accented "d", so fold it by hand.
        func fold(_ text: String) -> String {
            text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: locale).replacingOccurrences(of: "đ", with: "d")
        }
        let needle = fold(trimmedQuery)
        func contains(_ text: String?) -> Bool {
            guard let text, !text.isEmpty else { return false }
            return fold(text).contains(needle)
        }

        return transactions.filter { transaction in
            if !type.isEmpty, transaction.type != type { return false }
            if !categoryID.isEmpty, transaction.categoryID != categoryID { return false }
            guard !trimmedQuery.isEmpty else { return true }
            let categoryName = transaction.categoryID.flatMap { categoryNames[$0] }
            if contains(categoryName) || contains(transaction.note) || contains(transaction.locationLabel)
                || contains(walletNames[transaction.walletID]) || contains(transaction.jarName) { return true }
            if (transaction.with ?? []).contains(where: { contains($0) }) { return true }
            return !digits.isEmpty && digits.count == trimmedQuery.filter({ !$0.isWhitespace && $0 != "." && $0 != "," }).count
                && String(transaction.amount).contains(digits)
        }
    }

    var totalExpense: Int64 { filtered.expense }
    var totalIncome: Int64 { filtered.income }
    var periodLabel: String {
        let timeZone = TimeZone(identifier: accountTimezone) ?? .current
        return (LedgerPeriod(rawValue: periodSelection) ?? .month).label(offset: weekOffset, timeZone: timeZone)
    }
    var customRangeIsInvalid: Bool { customEnd < customStart }
    var selectedWalletType: String? {
        guard walletSelection != "__all__" else { return nil }
        return wallets.first(where: { $0.id == walletSelection })?.type
    }
    static func bulkDeleteSelectable(_ transaction: TransactionModel) -> Bool {
        transaction.transferID == nil && transaction.type != "adjustment" && transaction.creditKind == nil
    }

    static func ordinaryTransactionWallets(_ wallets: [WalletModel]) -> [WalletModel] {
        wallets.filter { $0.type != "credit" }
    }
    var groupedTransactions: [(String, [TransactionModel])] {
        groupedTransactions(filteredTransactions)
    }

    func groupedTransactions(_ transactions: [TransactionModel]) -> [(String, [TransactionModel])] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: accountTimezone) ?? .current
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        if groupByCategory {
            return Dictionary(grouping: transactions) { transaction in
                transaction.categoryID ?? transaction.type
            }
            .sorted { $0.key < $1.key }
            .map { ($0.key, $0.value.sorted { $0.occurredAt > $1.occurredAt }) }
        }
        return Dictionary(grouping: transactions) {
            guard let date = MPFormat.parseInstant($0.occurredAt) else { return String($0.occurredAt.prefix(10)) }
            return formatter.string(from: date)
        }
        .sorted { $0.key > $1.key }
        .map { ($0.key, $0.value.sorted { $0.occurredAt > $1.occurredAt }) }
    }

    func groupLabel(_ key: String) -> String {
        if groupByCategory {
            if let category = categories.first(where: { $0.id == key }) { return category.name }
            switch key {
            case "income": return "Khoản thu"
            case "expense": return "Khoản chi"
            case "adjustment": return "Điều chỉnh số dư"
            default: return "Không phân loại"
            }
        }
        let timeZone = TimeZone(identifier: accountTimezone) ?? .current
        let today = MPFormat.todayISO(timeZone: timeZone)
        if key == today { return "Hôm nay" }
        if let todayDate = MPFormat.parseCalendarDate(today) {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            if let yesterday = calendar.date(byAdding: .day, value: -1, to: todayDate), MPFormat.calendarDateString(yesterday) == key { return "Hôm qua" }
        }
        return MPFormat.shortDate(key, timeZone: timeZone)
    }

    func categoryName(for transaction: TransactionModel) -> String? {
        categories.first(where: { $0.id == transaction.categoryID })?.name
    }

    func walletName(for transaction: TransactionModel) -> String {
        wallets.first(where: { $0.id == transaction.walletID })?.name ?? "Ví đã xóa"
    }

    func signedAmount(for transaction: TransactionModel) -> Int64 {
        TransactionsPresentation.signedAmount(for: transaction)
    }

    /// Number of optimistic local changes still being confirmed by the server. A refresh
    /// is skipped meanwhile so it cannot overwrite the local state with stale rows.
    private var pendingBackground = 0

    /// A sync can finish while a read is running; that read may predate it, so run once more.
    private var reloadRequested = false

    func load() async {
        guard !isLoading, pendingBackground == 0 else { reloadRequested = isLoading; return }
        repeat {
            reloadRequested = false
            await loadOnce()
        } while reloadRequested && pendingBackground == 0 && !Task.isCancelled
        // A failed read with nothing on screen must not wipe the scheduled reminders.
        if errorMessage == nil || !shownTransactions.isEmpty {
            await TransactionReminderScheduler.reconcile(rows: shownTransactions)
        }
    }

    private func loadOnce() async {
        isLoading = true
        errorMessage = nil
        cacheWarning = nil
        await restoreCachedSnapshot()
        defer { isLoading = false }
        let sequence = queue?.ackSequence ?? 0
        let readTransactions: [TransactionModel]
        do { readTransactions = try await api.transactions(ownerID: ownerID) } catch {
            await recoverLoad(error, message: "Không thể tải giao dịch.")
            return
        }
        let readWallets: [WalletModel]
        do { readWallets = try await api.wallets(ownerID: ownerID) } catch {
            await recoverLoad(error, message: "Không thể tải danh sách ví.")
            return
        }
        // Rows and balances replace the base together, and only when no write could have
        // landed between the two reads.
        if transactions.isEmpty || (queue?.acceptsRead(startedAt: sequence) ?? true) {
            transactions = readTransactions
            wallets = readWallets
            baseSequence = sequence
            follow(queue)
        }
        if walletSelection != "__all__", !wallets.contains(where: { $0.id == walletSelection }) {
            walletSelection = "__all__"
        }
        var referencesComplete = true
        do {
            self.categories = try await api.categories(ownerID: ownerID)
        } catch {
            if SyncPolicy.isAuthFailure(error) { await recoverLoad(error, message: "Cần đăng nhập lại để tải dữ liệu."); return }
            referencesComplete = false
            // Category labels are supplementary metadata for historical rows; the
            // ordinary editor still requires an applicable category on save.
            self.categories = []
        }
        do {
            let profile = try await api.profile(ownerID: ownerID)
            accountTimezone = profile.timezone
        } catch {
            if SyncPolicy.isAuthFailure(error) { await recoverLoad(error, message: "Cần đăng nhập lại để tải dữ liệu."); return }
            referencesComplete = false
        }
        var latestTravelEvents: [TravelEventModel]?
        if let ownerID, let events = try? await api.travelEvents(ownerID: ownerID) {
            latestTravelEvents = events
            await TravelEventContextCache.shared.store(ownerID: ownerID, events: events)
        }
        cachedAt = nil
        if referencesComplete, let snapshotCache, let ownerID {
            do {
                try await snapshotCache.save(FinancialSnapshot(ownerID: ownerID, fetchedAt: Date(), transactions: transactions,
                    wallets: wallets, categories: categories, timezone: accountTimezone, travelEvents: latestTravelEvents))
            } catch { cacheWarning = "Đã tải dữ liệu, nhưng chưa lưu được bản xem khi mất mạng." }
        }
        resolveInitialWeek()
    }

    private func restoreCachedSnapshot() async {
        guard transactions.isEmpty, let ownerID, let snapshotCache else { return }
        do {
            guard let snapshot = try await snapshotCache.load(ownerID: ownerID) else { return }
            transactions = snapshot.transactions.sorted { $0.occurredAt > $1.occurredAt }
            wallets = snapshot.wallets
            categories = snapshot.categories
            accountTimezone = snapshot.timezone
            if let events = snapshot.travelEvents { await TravelEventContextCache.shared.store(ownerID: ownerID, events: events) }
            cachedAt = snapshot.fetchedAt
            resolveInitialWeek()
        } catch {
            // The server remains authoritative; ignore an unavailable cache.
        }
    }

    private func recoverLoad(_ error: Error, message: String) async {
        if FinancialSnapshotCache.allowsFallback(error), let snapshotCache, let ownerID {
            do {
                if let snapshot = try await snapshotCache.load(ownerID: ownerID) {
                    transactions = snapshot.transactions; wallets = snapshot.wallets; categories = snapshot.categories
                    accountTimezone = snapshot.timezone; cachedAt = snapshot.fetchedAt
                    if let events = snapshot.travelEvents { await TravelEventContextCache.shared.store(ownerID: ownerID, events: events) }
                    errorMessage = nil
                    resolveInitialWeek()
                    return
                }
            } catch { cacheWarning = "Không thể đọc bản dữ liệu đã lưu trên thiết bị." }
        }
        transactions = []; wallets = []; categories = []; cachedAt = nil
        errorMessage = message
    }

    private func resolveInitialWeek() {
        if !hasResolvedInitialWeek, let period = LedgerPeriod(rawValue: periodSelection) {
            weekOffset = period.newestOffset(of:
                transactions,
                walletSelection: walletSelection,
                accountTimezone: accountTimezone
            )
            hasResolvedInitialWeek = true
        }
    }

    static func isVersionConflict(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return false }
        switch api {
        case .http(let status): return status == 409
        case .problem(let problem): return problem.status == 409
        default: return false
        }
    }

    static func signedEffect(_ transaction: TransactionModel) -> Int64 {
        switch transaction.type {
        case "income": return transaction.amount
        case "expense": return -transaction.amount
        case "adjustment": return transaction.adjustmentDirection == "increase" ? transaction.amount : -transaction.amount
        default: return 0
        }
    }

    /// Keeps wallet balances consistent with optimistic row changes (`sign` -1 removes the row's
    /// effect, +1 applies it). The server value replaces this after confirmation.
    private func applyBalance(_ transaction: TransactionModel, sign: Int64) {
        guard let index = wallets.firstIndex(where: { $0.id == transaction.walletID }) else { return }
        wallets[index].currentBalance += sign * Self.signedEffect(transaction)
    }

    /// Local-first edit: apply to the list immediately, confirm in the background,
    /// restore the previous row and surface the error if the server rejects it.
    func submitUpdate(id: String, input: TransactionInputModel) {
        if let row = shownTransactions.first(where: { $0.id == id }),
           queueChange(.update, rows: [row], build: { change in
               change.update = input
               change.expectedVersion = input.expectedVersion ?? change.expectedVersion
           }, targetID: id) { return }
        guard let index = transactions.firstIndex(where: { $0.id == id }) else { return }
        let previous = transactions[index]
        var next = previous
        next.walletID = input.walletID; next.categoryID = input.categoryID; next.jarID = input.jarID
        next.type = input.type; next.amount = input.amount; next.occurredAt = input.occurredAt
        next.note = input.note; next.includedInReports = input.includedInReports
        next.travelEventID = input.travelEventID
        transactions[index] = next
        applyBalance(previous, sign: -1); applyBalance(next, sign: 1)
        errorMessage = nil
        pendingBackground += 1
        Task {
            do { _ = try await api.updateTransaction(id: id, input: input) }
            catch {
                if let current = transactions.firstIndex(where: { $0.id == id }) {
                    applyBalance(transactions[current], sign: -1); applyBalance(previous, sign: 1)
                    transactions[current] = previous
                }
                if Self.isVersionConflict(error) {
                    errorMessage = "Giao dịch đã được thay đổi ở nơi khác. Đã hoàn lại và tải bản mới nhất, hãy sửa lại nếu cần."
                } else {
                    errorMessage = "Không thể lưu thay đổi giao dịch. Đã hoàn lại bản trước."
                }
            }
            pendingBackground -= 1
            await load()
        }
    }

    func delete(_ transaction: TransactionModel) async {
        if queueChange(.delete, rows: [transaction], targetID: transaction.id) { return }
        guard let index = transactions.firstIndex(where: { $0.id == transaction.id }) else { return }
        transactions.remove(at: index)
        applyBalance(transaction, sign: -1)
        pendingBackground += 1
        defer { pendingBackground -= 1 }
        do { try await api.deleteTransaction(id: transaction.id) }
        catch {
            transactions.insert(transaction, at: min(index, transactions.count))
            applyBalance(transaction, sign: 1)
            errorMessage = "Không thể xóa giao dịch. Đã khôi phục."
        }
        Task { await load() }
    }

    func deleteMany(_ ids: [String]) async -> Bool {
        bulkDeleteErrorMessage = nil
        let uniqueIDs = Array(Set(ids))
        guard !uniqueIDs.isEmpty, uniqueIDs.count <= 100 else {
            bulkDeleteErrorMessage = "Chỉ có thể chọn từ 1 đến 100 giao dịch."
            return false
        }
        isBulkDeleting = true
        defer { isBulkDeleting = false }
        do {
            try await bulkDeleteOperation(uniqueIDs.sorted())
            transactions.removeAll { uniqueIDs.contains($0.id) }
            return true
        } catch {
            bulkDeleteErrorMessage = "Không thể xóa hàng loạt. Không dòng nào bị xóa."
            return false
        }
    }

    func deleteTransfer(_ transaction: TransactionModel) async {
        guard let transferID = transaction.transferID else { return }
        if queueChange(.transferDelete, rows: shownTransactions.filter { $0.transferID == transferID }, targetID: transferID) { return }
        let removed = transactions.enumerated().filter { $0.element.transferID == transferID }
        transactions.removeAll { $0.transferID == transferID }
        for item in removed { applyBalance(item.element, sign: -1) }
        pendingBackground += 1
        defer { pendingBackground -= 1 }
        do { try await api.deleteTransfer(id: transferID) }
        catch {
            for item in removed { transactions.insert(item.element, at: min(item.offset, transactions.count)); applyBalance(item.element, sign: 1) }
            errorMessage = "Không thể xóa cặp giao dịch chuyển ví. Đã khôi phục."
        }
        Task { await load() }
    }
}

struct TransactionsView: View {
    @Environment(\.mpTabIsActive) private var tabIsActive
    @Environment(\.mpFinancialQueue) private var financialQueue
    @StateObject private var model: TransactionsViewModel
    @Binding private var addRequested: Bool
    @Binding private var searchRequested: Bool
    @Environment(\.mpFinancialValuesMasked) private var masked
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let onAIEntry: (() -> Void)?
    let onOpenReports: (() -> Void)?
    @Environment(\.reportScopeSetter) private var reportScopeSetter
    let onEditorDismissed: (() -> Void)?
    @State private var editorPresented = false
    @State private var transferPresented = false
    @State private var transferEditID: String?
    @State private var adjustmentPresented = false

    /// Transfer and balance adjustment are modal forms, presented like the transaction editor.
    private var ledgerFormPresented: Binding<Bool> {
        Binding(
            get: { transferPresented || adjustmentPresented || transferEditID != nil },
            set: { if !$0 { closeLedgerForm() } }
        )
    }

    private func closeLedgerForm() {
        transferPresented = false
        adjustmentPresented = false
        transferEditID = nil
    }

    private func finishLedgerForm() {
        closeLedgerForm()
        Task { await model.load() }
    }

    @ViewBuilder private var ledgerForm: some View {
        Group {
            if transferPresented {
                TransferEditorView(api: modelAPI, wallets: model.shownWallets, timezone: model.accountTimezone, onSaved: finishLedgerForm, onCancel: closeLedgerForm)
            } else if adjustmentPresented {
                AdjustmentEditorView(api: modelAPI, wallets: model.shownWallets, timezone: model.accountTimezone, onSaved: finishLedgerForm, onCancel: closeLedgerForm)
            } else if let transferEditID {
                TransferEditorView(api: modelAPI, wallets: model.shownWallets, timezone: model.accountTimezone, transactions: model.shownTransactions, existingTransferID: transferEditID, onSaved: finishLedgerForm, onCancel: closeLedgerForm)
            }
        }
        .background(MPColor.canvas.ignoresSafeArea())
    }
    @State private var selectedTransaction: TransactionModel?
    @State private var editTarget: TransactionModel?
    @State private var queuedEditTarget: OutboxMutation?
    @State private var deleteTarget: TransactionModel?
    @State private var selectionMode = false
    @State private var selectedIDs = Set<String>()
    @State private var periodPickerPresented = false
    @State private var copyTarget: TransactionModel?
    @State private var bulkDeleteConfirmation = false
    @State private var searchPresented = false
    @State private var searchQuery = ""
    @State private var searchType = ""
    @State private var searchCategoryID = ""

    init(api: FinanceAPI, initialWalletID: String? = nil, ownerID: String? = nil, snapshotCache: FinancialSnapshotCache? = nil, addRequested: Binding<Bool> = .constant(false), searchRequested: Binding<Bool> = .constant(false), onAIEntry: (() -> Void)? = nil, onOpenReports: (() -> Void)? = nil, onEditorDismissed: (() -> Void)? = nil) {
        _searchRequested = searchRequested
        _model = StateObject(wrappedValue: TransactionsViewModel(api: api, initialWalletID: initialWalletID, ownerID: ownerID, snapshotCache: snapshotCache))
        _addRequested = addRequested
        self.onAIEntry = onAIEntry
        self.onOpenReports = onOpenReports
        self.onEditorDismissed = onEditorDismissed
    }

    var body: some View {
        let selectedWallet = model.shownWallets.first(where: { $0.id == model.walletSelection })
        let searchResults = TransactionsViewModel.search(
            model.filteredTransactions,
            query: searchQuery,
            categories: model.categories,
            wallets: model.shownWallets,
            type: searchType,
            categoryID: searchCategoryID
        )
        let hasSearchFilter = !searchType.isEmpty || !searchCategoryID.isEmpty
        let searchState = TransactionsPresentation.searchState(query: hasSearchFilter ? (searchQuery.isEmpty ? " x" : searchQuery) : searchQuery, resultCount: searchResults.count)
        Group {
            if let selectedWallet, selectedWallet.type == "goal" {
                // Goal detail owns its own savings-ledger ScrollView and fixed
                // CTA. Keep it out of the transactions screen's outer scroller
                // so its safe-area inset is anchored to the visible viewport.
                AnyView(WalletDetailView(
                    api: modelAPI,
                    wallet: selectedWallet,
                    embedded: true,
                    ownerID: model.accountOwnerID,
                    onAIEntry: onAIEntry,
                    onOpenReports: onOpenReports,
                    onSelectWallet: { model.walletSelection = $0 ?? "__all__" },
                    onBack: { model.walletSelection = "__all__" }
                ))
            } else {
                AnyView(ScrollView {
                    LazyVStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                if let financialQueue {
                    MPFinancialQueueStatus(queue: financialQueue, onEdit: { item in
                        queuedEditTarget = item; editorPresented = true
                    }, canEdit: { item in
                        if case .change = item.payload { return false }
                        return true
                    }, onDiscarded: {
                        model.follow(financialQueue)
                        Task { await model.load() }
                    }, serverSummary: { model.serverSummary(of: $0) }, onReapply: { await model.reapply($0) })
                }
                if model.selectedWalletType != "goal" {
                    MPToolbarRow {
                        MPWalletScopeSelector(wallets: model.shownWallets, selectionID: $model.walletSelection)
                        if !searchPresented, TransactionsPresentation.searchIsAvailable(
                            walletType: model.selectedWalletType,
                            selectionMode: selectionMode
                        ) {
                            MPIconButton(systemName: "magnifyingglass", label: "Tìm giao dịch") {
                                searchPresented = true
                            }
                        }
                        if model.selectedWalletType != "credit" {
                            MPOverflowMenu(label: "Tùy chọn giao dịch", actions: transactionMenuActions)
                        }
                    }
                }
                if model.selectedWalletType != "goal", model.selectedWalletType != "credit" {
                    if searchPresented {
                        HStack(alignment: .bottom, spacing: 8) {
                            MPTextField(
                                title: "Từ khóa",
                                text: $searchQuery,
                                placeholder: "Danh mục, ghi chú, Với, địa điểm, số tiền, ví",
                                accessibilityIdentifier: "transactions-search-field"
                            )
                            MPIconButton(systemName: "xmark", label: "Đóng tìm kiếm") {
                                closeSearch()
                            }
                        }
                        MPOptionSelector(title: "Loại", options: [MPSelectionOption(id: "", label: "Tất cả"), MPSelectionOption(id: "expense", label: "Chi"), MPSelectionOption(id: "income", label: "Thu"), MPSelectionOption(id: "adjustment", label: "Điều chỉnh")], selectionID: $searchType, emptyLabel: "Tất cả", accessibilityIdentifier: "transactions-search-type")
                        MPOptionSelector(title: "Danh mục", options: [MPSelectionOption(id: "", label: "Tất cả")] + model.categories.filter { $0.isActive != false }.map { MPSelectionOption(id: $0.id, label: $0.name) }, selectionID: $searchCategoryID, emptyLabel: "Tất cả", accessibilityIdentifier: "transactions-search-category")
                        MPText("Phạm vi: \(searchScopeLabel(selectedWallet: selectedWallet))", style: .secondary)
                            .accessibilityIdentifier("transactions-search-scope")
                    }
                    if let balance = TransactionsPresentation.scopeBalance(wallets: model.shownWallets, selectionID: model.walletSelection) {
                        MPSurfaceCard(style: .grouped) {
                            MPGroupedRow {
                                MPMetric(title: "Số dư", value: MPFormat.money(balance), masked: masked)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("transactions-scope-balance")
                    }
                    if model.jarOptions.count > 2 || model.jarSelection != JarLedgerFilter.all {
                        MPSurfaceCard(style: .grouped) {
                            MPGroupedRow {
                                MPOptionSelector(
                                    title: "Hũ",
                                    options: model.jarOptions,
                                    selectionID: $model.jarSelection,
                                    emptyLabel: "Tất cả",
                                    iconName: "shippingbox.fill",
                                    accessibilityIdentifier: "transactions-jar-filter"
                                )
                            }
                        }
                    }
                    if let period = LedgerPeriod(rawValue: model.periodSelection) {
                        let timeZone = TimeZone(identifier: model.accountTimezone) ?? .current
                        MPPeriodRail(
                            items: (min(model.weekOffset - 1, -11)...0).map { (offset: $0, label: period.label(offset: $0, timeZone: timeZone)) },
                            selection: $model.weekOffset
                        )
                    }
                }
                if model.selectedWalletType != "goal", model.selectedWalletType != "credit", model.periodSelection == "custom" {
                    MPDateRangePicker(start: $model.customStart, end: $model.customEnd, timeZone: model.accountTimezone)
                    if model.customRangeIsInvalid {
                        MPStatusMessage(text: "Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.", tone: .danger)
                    }
                }
                if let selectedWallet, selectedWallet.type == "credit" {
                    CreditView(api: modelAPI, onBack: { model.walletSelection = "__all__" }, preferredWalletID: selectedWallet.id)
                } else {
                    if selectionMode {
                    MPSurfaceCard(style: .grouped) {
                        MPGroupedRow {
                        VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                            HStack {
                                MPText("Đã chọn \(selectedIDs.count)/100")
                                Spacer()
                                MPButton("Xóa", style: .destructive, isLoading: model.isBulkDeleting, isDisabled: selectedIDs.isEmpty || selectedIDs.count > 100) {
                                    bulkDeleteConfirmation = true
                                }
                            }
                            MPText("Chỉ giao dịch thu/chi thường được chọn; chuyển ví, tín dụng và điều chỉnh số dư phải dùng luồng riêng.", style: .secondary)
                            if let bulkDeleteErrorMessage = model.bulkDeleteErrorMessage {
                                MPStatusMessage(text: bulkDeleteErrorMessage, tone: .danger)
                            }
                            if selectedIDs.count > 100 {
                                MPStatusMessage(text: "Không thể chọn quá 100 giao dịch.", tone: .danger)
                            }
                        }
                        }
                    }
                    }
                    if model.isLoading && model.transactions.isEmpty {
                    MPLoadingView(label: "Đang tải giao dịch...")
                    } else if let errorMessage = model.errorMessage, model.transactions.isEmpty {
                    MPErrorView(title: "Không tải được giao dịch", detail: errorMessage) { Task { await model.load() } }
                    } else {
                    if let cachedAt = model.cachedAt, !model.isLoading {
                        MPStatusMessage(text: "Dữ liệu đã lưu · \(cachedAt.mpCachedStamp). Chưa cập nhật từ máy chủ.")
                            .accessibilityIdentifier("transactions-stale-data")
                        MPButton("Tải lại", style: .secondary, isLoading: model.isLoading) { Task { await model.load() } }
                    }
                    if let warning = model.cacheWarning { MPStatusMessage(text: warning) }
                    MPSurfaceCard(style: .grouped) {
                        VStack(alignment: .leading, spacing: 0) {
                        MPGroupedRow {
                            MPCashflowSummary(income: model.totalIncome, expense: model.totalExpense, masked: masked)
                                .padding(.vertical, 4)
                        }
                        if let onOpenReports {
                            MPDivider()
                            MPGroupedRow {
                                MPTextLinkButton("Xem báo cáo") {
                                    reportScopeSetter?(model.reportScope())
                                    onOpenReports()
                                }
                                    .frame(maxWidth: .infinity)
                                    .accessibilityIdentifier("transactions-open-reports")
                            }
                        }
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("transactions-cashflow-summary")
                    if searchPresented {
                        switch searchState {
                        case .prompt:
                            MPEmptyView(
                                title: "Tìm giao dịch",
                                detail: "Nhập tên danh mục hoặc ghi chú trong phạm vi đang chọn."
                            )
                        case .empty:
                            MPEmptyView(
                                title: "Không có kết quả",
                                detail: "Không có danh mục hoặc ghi chú nào khớp trong phạm vi đang chọn."
                            )
                        case .results(let count):
                            MPText("\(count) kết quả", style: .secondary)
                                .accessibilityIdentifier("transactions-search-count")
                            transactionGroups(searchResults)
                        }
                    } else if model.filteredTransactions.isEmpty {
                        MPEmptyView(title: "Không có giao dịch", detail: "Thử đổi khoảng thời gian hoặc thêm giao dịch mới.")
                    } else {
                        transactionGroups(model.filteredTransactions)
                    }
                }
                }
                }
                .padding(MPMetrics.pagePadding)
                })
            }
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .environment(\.timeZone, TimeZone(identifier: model.accountTimezone) ?? .current)
        .task {
            if addRequested {
                editTarget = nil
                editorPresented = true
                addRequested = false
            }
            model.follow(financialQueue)
            await model.load()
            await model.loadJars()
        }
        .onChange(of: model.viewedMonth) { _, _ in Task { await model.loadJars() } }
        .mpRefreshOnTabActivation(tabIsActive) { await model.load() }
        .onChange(of: model.walletSelection) { _, newValue in
            let selectedType = model.shownWallets.first(where: { $0.id == newValue })?.type
            model.periodSelection = selectedType == "goal" || selectedType == "credit" ? "all" : LedgerPeriod.month.rawValue
            model.weekOffset = LedgerPeriod.month.newestOffset(of:
                model.shownTransactions,
                walletSelection: newValue,
                accountTimezone: model.accountTimezone
            )
            model.groupByCategory = false
            selectedIDs.removeAll()
        }
        .modifier(MPFormBottomSheet(
            isPresented: $periodPickerPresented,
            title: "Khoảng thời gian",
            accessibilityIdentifier: "transactions-period-picker",
            onClose: { periodPickerPresented = false },
            fields: {
                MPSurfaceCard(style: .grouped) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(LedgerPeriod.choices, id: \.id) { choice in
                            MPGroupedRow {
                                MPCheckboxRow(title: choice.label, isSelected: model.periodSelection == choice.id, accessibilityIdentifier: "transactions-period-\(choice.id)") {
                                    model.periodSelection = choice.id
                                    periodPickerPresented = false
                                }
                            }
                        }
                    }
                }
            },
            footer: { EmptyView() }
        ))
        .onChange(of: model.periodSelection) { _, newValue in
            if LedgerPeriod(rawValue: newValue) != nil { model.weekOffset = 0 }
        }
        .onChange(of: searchRequested) { _, requested in
            guard requested else { return }
            searchPresented = true
            searchRequested = false
        }
        .onChange(of: addRequested) { _, requested in
            guard requested else { return }
            editTarget = nil
            editorPresented = true
            addRequested = false
        }
        .onChange(of: editorPresented) { previous, presented in
            if previous && !presented { onEditorDismissed?() }
        }
        // The reference add/edit flow is a modal form surface. Present it
        // above the shell so the persistent bottom navigation cannot occlude
        // the save footer or make the editor look like part of the ledger.
        .mpFullScreenCover(isPresented: $editorPresented) {
            if let queuedEditTarget {
                switch queuedEditTarget.payload {
                case .transaction:
                    TransactionEditorView(api: modelAPI, wallets: model.shownWallets, categories: model.categories, timezone: model.accountTimezone, ownerID: queuedEditTarget.accountID, queuedMutation: queuedEditTarget,
                        onSaved: closeQueuedEditor, onCancel: closeQueuedEditor)
                case .transfer:
                    TransferEditorView(api: modelAPI, wallets: model.shownWallets, timezone: model.accountTimezone, queuedMutation: queuedEditTarget,
                        onSaved: closeQueuedEditor, onCancel: closeQueuedEditor)
                case .change, .travel:
                    EmptyView()
                }
            } else {
            TransactionEditorView(api: modelAPI, wallets: model.shownWallets, categories: model.categories, timezone: model.accountTimezone, ownerID: model.accountOwnerID, transaction: editTarget, copyOf: copyTarget, onSaved: {
                editorPresented = false
                editTarget = nil
                copyTarget = nil
                Task { await model.load() }
            }, onCancel: {
                editorPresented = false
                editTarget = nil
                copyTarget = nil
            }, onAIEntry: {
                editorPresented = false
                editTarget = nil
                copyTarget = nil
                onAIEntry?()
            }, onSubmitUpdate: { id, input in
                model.submitUpdate(id: id, input: input)
            })
            .background(MPColor.canvas.ignoresSafeArea())
            }
        }
        .mpFullScreenCover(isPresented: ledgerFormPresented) { ledgerForm }
        .refreshable { await model.load() }
        .onReceive(financialQueue?.overlayChanges ?? Empty<Void, Never>().eraseToAnyPublisher()) { _ in
            model.follow(financialQueue)
        }
        .onReceive(financialQueue?.$revision.dropFirst().eraseToAnyPublisher() ?? Empty<Int, Never>().eraseToAnyPublisher()) { _ in
            Task { await model.load() }
        }
        .overlay {
            if let selectedTransaction {
                TransactionDetailView(
                    api: modelAPI,
                    transaction: selectedTransaction,
                    categoryName: model.categoryName(for: selectedTransaction),
                    walletName: model.shownWallets.first(where: { $0.id == selectedTransaction.walletID })?.name,
                    isCreditWallet: model.shownWallets.first(where: { $0.id == selectedTransaction.walletID })?.type == "credit",
                    onEdit: {
                    editTarget = selectedTransaction
                    editorPresented = true
                    self.selectedTransaction = nil
                }, onEditTransfer: {
                    transferEditID = selectedTransaction.transferID
                    self.selectedTransaction = nil
                }, onDelete: {
                    deleteTarget = selectedTransaction
                    self.selectedTransaction = nil
                }, onDeleteTransfer: {
                    deleteTarget = selectedTransaction
                    self.selectedTransaction = nil
                }, onClose: { self.selectedTransaction = nil })
                .showing(related: RelatedTransfer(of: selectedTransaction, in: model.shownTransactions) { id in
                    model.shownWallets.first(where: { $0.id == id })?.name
                })
                .mpHidesShellAdd()
                .background(MPColor.canvas.ignoresSafeArea())
            }
        }
        .mpConfirmDialog(isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }), title: "Xóa giao dịch?", message: "Hành động này không thể hoàn tác.", confirmTitle: "Xóa") {
            if let target = deleteTarget { Task { if target.transferID != nil { await model.deleteTransfer(target) } else { await model.delete(target) } } }
            deleteTarget = nil
        }
        .mpConfirmDialog(isPresented: $bulkDeleteConfirmation, title: "Xóa giao dịch đã chọn?", message: "Các dòng hợp lệ sẽ bị xóa nguyên tử; nếu một dòng không hợp lệ, không dòng nào bị xóa.", confirmTitle: "Xóa tất cả") {
            Task {
                if await model.deleteMany(Array(selectedIDs)) {
                    selectionMode = false
                    selectedIDs.removeAll()
                }
            }
        }
    }

    private var modelAPI: FinanceAPI { model.apiForChild }

    private func closeSearch() {
        searchQuery = ""
        searchType = ""
        searchCategoryID = ""
        searchPresented = false
    }

    private func searchScopeLabel(selectedWallet: WalletModel?) -> String {
        let walletName = selectedWallet?.name ?? "Tổng cộng"
        if LedgerPeriod(rawValue: model.periodSelection) != nil {
            return "\(walletName) · \(model.periodLabel)"
        }
        let timeZone = TimeZone(identifier: model.accountTimezone) ?? .current
        let start = MPFormat.calendarDateString(model.customStart, timeZone: timeZone)
        let end = MPFormat.calendarDateString(model.customEnd, timeZone: timeZone)
        return "\(walletName) · \(start) – \(end)"
    }

    @ViewBuilder
    private func transactionGroups(_ rows: [TransactionModel]) -> some View {
        ForEach(model.groupedTransactions(rows), id: \.0) { day, transactions in
            MPSurfaceCard(style: .grouped) {
                VStack(alignment: .leading, spacing: 0) {
                    MPGroupedRow {
                        transactionGroupHeader(day, transactions: transactions)
                    }
                    ForEach(Array(transactions.enumerated()), id: \.element.id) { index, transaction in
                        if index == 0 { MPDivider() } else { MPInsetDivider() }
                        MPGroupedRow {
                            transactionRow(transaction)
                        }
                    }
                }
            }
            .accessibilityIdentifier("transactions-group-\(day)")
        }
    }

    @ViewBuilder
    private func transactionGroupHeader(_ key: String, transactions: [TransactionModel]) -> some View {
        let total = MPFormat.signedMoney(TransactionsPresentation.groupTotal(transactions), masked: masked)
        if model.groupByCategory {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    MPText(model.groupLabel(key), style: .emphasis)
                    MPText("\(transactions.count) giao dịch", style: .secondary)
                }
                Spacer()
                MPText(total, style: .emphasis)
            }
        } else if let group = TransactionsPresentation.dayGroup(key, timeZone: TimeZone(identifier: model.accountTimezone) ?? .current) {
            let heading = TransactionsPresentation.dayHeading(key, timeZone: TimeZone(identifier: model.accountTimezone) ?? .current)
            VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 12) {
                MPText(group.dayNumber, style: .display)
                VStack(alignment: .leading, spacing: 2) {
                    MPText(heading, style: .secondary)
                    MPText(group.monthYear, style: .secondary)
                }
                Spacer()
                if !dynamicTypeSize.isAccessibilitySize { MPText(total, style: .emphasis) }
            }
            if dynamicTypeSize.isAccessibilitySize { MPText(total, style: .emphasis) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(group.weekday), \(group.dayNumber) \(group.monthYear), tổng \(total)")
        } else {
            HStack {
                MPText(key, style: .secondary)
                Spacer()
                MPText(total, style: .secondary)
            }
        }
    }

    private var transactionMenuActions: [MPOverflowAction] {
        var actions: [MPOverflowAction] = []
        if model.selectedWalletType != "goal", model.selectedWalletType != "credit" {
            actions.append(MPOverflowAction(title: model.groupByCategory ? "Xem theo ngày" : "Xem theo nhóm") { model.groupByCategory.toggle() })
            actions.append(MPOverflowAction(title: "Khoảng thời gian") { periodPickerPresented = true })
        }
        actions.append(MPOverflowAction(title: "Đồng bộ ví") { Task { await model.load() } })
        if model.selectedWalletType != "credit" {
            actions.append(MPOverflowAction(title: selectionMode ? "Hủy chọn" : "Xóa nhiều giao dịch") {
                selectionMode.toggle()
                if selectionMode {
                    closeSearch()
                } else {
                    selectedIDs.removeAll()
                }
            })
            actions.append(MPOverflowAction(title: "Chuyển tiền đến ví khác") { transferPresented = true })
            actions.append(MPOverflowAction(title: "Điều chỉnh số dư") { adjustmentPresented = true })
        }
        return actions
    }

    @ViewBuilder
    private func transactionRow(_ transaction: TransactionModel) -> some View {
        let isPending = model.isPending(transaction.id)
        let localOnly = TransactionsViewModel.isLocalOnlyRow(transaction)
        let selectable = !isPending && TransactionsViewModel.bulkDeleteSelectable(transaction)
        let presentedRow = MPTransactionRow(
            transaction: transaction,
            category: model.categories.first(where: { $0.id == transaction.categoryID }),
            timeZone: TimeZone(identifier: model.accountTimezone) ?? .current,
            masked: masked
        )
        let row = model.groupByCategory ? MPTransactionRow(
            title: TransactionsPresentation.categoryRowDate(transaction.occurredAt, timeZone: TimeZone(identifier: model.accountTimezone) ?? .current),
            subtitle: presentedRow.subtitle, amount: presentedRow.amount,
            iconName: presentedRow.iconName, iconTone: presentedRow.iconTone,
            amountTone: presentedRow.amountTone
        ) : presentedRow.badge(isPending ? "Đang đồng bộ…" : JarLedgerFilter.chip(transaction))
        if selectionMode {
            MPButton(style: .plain, isDisabled: !selectable) {
                if selectable {
                    if selectedIDs.contains(transaction.id) { selectedIDs.remove(transaction.id) }
                    else { selectedIDs.insert(transaction.id) }
                }
            } label: {
                HStack(spacing: 8) {
                    MPIcon(
                        systemName: selectedIDs.contains(transaction.id) ? "checkmark.circle.fill" : "circle",
                        label: selectedIDs.contains(transaction.id) ? "Đã chọn" : "Chưa chọn",
                        color: selectable ? MPColor.action : MPColor.secondary
                    )
                    row
                }
            }
            .accessibilityIdentifier("transaction-row-\(transaction.id)")
        } else if localOnly {
            // Not on the server yet: edit or discard it from the sync status card above.
            row.accessibilityIdentifier("transaction-row-pending")
        } else {
            MPButton(style: .plain) {
                selectedTransaction = transaction
            } label: { row }
                .contextMenu {
                    if transaction.transferID == nil, transaction.creditKind == nil, transaction.adjustmentDirection == nil {
                        MPButton("Sao chép") {
                            editTarget = nil
                            copyTarget = transaction
                            editorPresented = true
                        }
                    }
                    MPButton("Xóa giao dịch", style: .destructive) { deleteTarget = transaction }
                }
                .accessibilityIdentifier("transaction-row-\(transaction.id)")
        }
    }

    private func closeQueuedEditor() {
        editorPresented = false; queuedEditTarget = nil
        Task { await model.load() }
    }
}

private extension TransactionsViewModel {
    var apiForChild: FinanceAPI { api }
}

struct TransactionEditorView: View {
    @Environment(\.mpFinancialQueue) private var financialQueue
    @State private var intentKey = UUID()
    let api: FinanceAPI
    let ownerID: String?
    let wallets: [WalletModel]
    let categories: [CategoryModel]
    let timezone: String
    let transaction: TransactionModel?
    let queuedMutation: OutboxMutation?
    let onSaved: () -> Void
    let onCancel: () -> Void
    let onAIEntry: (() -> Void)?
    /// Local-first edit hook: when set, an edit is applied locally and confirmed in the background.
    var onSubmitUpdate: ((String, TransactionInputModel) -> Void)? = nil
    @State private var type = "expense"
    @State private var mode = "expense"
    @State private var amount = ""
    @State private var note = ""
    @State private var debtDirection = "borrowed"
    @State private var debtCounterparty = ""
    @State private var debtDueOn = ""
    @State private var walletID = ""
    @State private var categoryID = ""
    @State private var categoryPickerPresented = false
    @State private var jarID = ""
    @State private var includedInReports = true
    @State private var date = Date()
    @State private var jarSummary: JarMonthSummaryModel?
    @State private var jarsLoading = false
    @State private var jarLoadError: String?
    @State private var travelEvents: [TravelEventModel] = []
    @State private var travelEventID = ""
    @State private var travelEventsLoaded = false
    @State private var addingTrip = false
    @State private var newTripName = ""
    @State private var tripError: String?
    private static let newTripOption = "__new_trip__"

    @State private var isSaving = false
    @State private var errorMessage: String?
    @State private var showDetails = false
    @State private var details: TransactionDetailsDraft
    @State private var reminderDate = Date()

    private var supportsDetails: Bool { financialQueue?.capabilities?.supportsTransactionDetails == true }
    @State private var initialDraft: DraftSnapshot?
    @State private var discardPresented = false
    @State private var exitToAI = false

    private struct DraftSnapshot: Equatable {
        let mode: String
        let type: String
        let amount: String
        let note: String
        let debtDirection: String
        let debtCounterparty: String
        let debtDueOn: String
        let walletID: String
        let categoryID: String
        let jarID: String
        let travelEventID: String
        let includedInReports: Bool
        let date: Date
        let details: TransactionDetailsDraft
    }

    private var draftSnapshot: DraftSnapshot {
        DraftSnapshot(mode: mode, type: type, amount: amount, note: note, debtDirection: debtDirection, debtCounterparty: debtCounterparty, debtDueOn: debtDueOn, walletID: walletID,
                      categoryID: categoryID, jarID: jarID, travelEventID: travelEventID,
                      includedInReports: includedInReports, date: date, details: details)
    }

    private var hasUnsavedChanges: Bool {
        initialDraft.map { $0 != draftSnapshot } ?? false
    }

    private func requestExit(toAI: Bool = false) {
        guard !isSaving else { return }
        exitToAI = toAI
        if hasUnsavedChanges { discardPresented = true }
        else { finishExit() }
    }

    private func finishExit() {
        guard !isSaving else { return }
        if exitToAI { onAIEntry?() }
        else { onCancel() }
    }

    init(api: FinanceAPI, wallets: [WalletModel], categories: [CategoryModel], timezone: String = TimeZone.current.identifier, ownerID: String? = nil, transaction: TransactionModel? = nil, copyOf: TransactionModel? = nil, queuedMutation: OutboxMutation? = nil, onSaved: @escaping () -> Void, onCancel: @escaping () -> Void, onAIEntry: (() -> Void)? = nil, onSubmitUpdate: ((String, TransactionInputModel) -> Void)? = nil) {
        self.onSubmitUpdate = onSubmitUpdate
        self.api = api
        self.ownerID = ownerID
        self.wallets = wallets
        self.categories = categories
        self.timezone = timezone
        self.transaction = transaction
        self.queuedMutation = queuedMutation
        let draft: TransactionInputModel?
        if let queuedMutation, case .transaction(let input) = queuedMutation.payload { draft = input }
        else if let copyOf {
            // "Sao chép": a new row prefilled from an existing one, dated now, with no reminder.
            draft = TransactionInputModel(walletID: copyOf.walletID, categoryID: copyOf.categoryID, jarID: copyOf.jarID, type: copyOf.type, amount: copyOf.amount, occurredAt: MPFormat.instantString(Date()), note: copyOf.note, includedInReports: copyOf.includedInReports, travelEventID: nil, with: copyOf.with, locationLabel: copyOf.locationLabel)
        } else { draft = nil }
        self.onSaved = onSaved
        self.onCancel = onCancel
        self.onAIEntry = onAIEntry
        let initialMode = draft?.type ?? transaction?.type ?? "expense"
        _mode = State(initialValue: initialMode == "debt" ? "expense" : initialMode)
        _type = State(initialValue: initialMode == "debt" ? "expense" : initialMode)
        _amount = State(initialValue: draft.map { String($0.amount) } ?? transaction.map { String($0.amount) } ?? "")
        _note = State(initialValue: draft?.note ?? transaction?.note ?? "")
        let initialWalletID = draft?.walletID ?? transaction?.walletID ?? TransactionsViewModel.ordinaryTransactionWallets(wallets).first?.id ?? ""
        let initialWalletType = wallets.first(where: { $0.id == initialWalletID })?.type ?? "basic"
        _walletID = State(initialValue: initialWalletID)
        _categoryID = State(initialValue: TransactionEditorPolicy.requiredCategoryID(type: draft?.type ?? transaction?.type ?? "expense", walletID: initialWalletID, walletType: initialWalletType, categories: categories, currentID: draft?.categoryID ?? transaction?.categoryID ?? ""))
        _jarID = State(initialValue: draft?.jarID ?? transaction?.jarID ?? "")
        _travelEventID = State(initialValue: draft?.travelEventID ?? transaction?.travelEventID ?? "")
        _includedInReports = State(initialValue: draft?.includedInReports ?? transaction?.includedInReports ?? true)
        _showDetails = State(initialValue: transaction != nil || queuedMutation != nil)
        _details = State(initialValue: TransactionDetailsDraft(
            with: draft?.with ?? transaction?.with,
            locationLabel: draft?.locationLabel ?? transaction?.locationLabel,
            remindAt: draft?.remindAt ?? transaction?.remindAt))
        if let raw = draft?.occurredAt ?? transaction?.occurredAt, let date = MPFormat.parseInstant(raw) { _date = State(initialValue: date) }
        _debtDueOn = State(initialValue: MPFormat.calendarDateString(Date(), timeZone: TimeZone(identifier: timezone) ?? .current))
    }

    var body: some View {
        MPEditorScaffold(
            title: queuedMutation != nil ? "Sửa bản nháp" : transaction == nil ? (isDebtMode ? "Thêm vay/nợ" : "Thêm giao dịch") : "Sửa giao dịch",
            isBusy: isSaving,
            onCancel: { requestExit() }
        ) {
            if queuedMutation != nil {
                MPStatusMessage(text: "Hãy thay đổi thông tin rồi xác nhận. Bản cũ sẽ ngừng gửi; bản sửa dùng key mới và không sửa giao dịch đã có trên máy chủ.")
            }
            MPSurfaceCard(style: .grouped) {
                VStack(alignment: .leading, spacing: 0) {
                    MPGroupedRow {
                        MPSegmentedControl(
                            options: entryModeOptions,
                            selection: Binding(get: { mode }, set: { newValue in
                                mode = newValue
                                if newValue != "debt" { type = newValue }
                            }),
                            accessibilityIdentifier: "transaction-type-selector"
                        )
                    }
                    if isDebtMode { debtFields }
                    else { ordinaryFields }
                }
            }
            if !isDebtMode {
                MPButton(showDetails ? "Ẩn chi tiết" : "Thêm chi tiết", style: .secondary) {
                    showDetails.toggle()
                }
                .accessibilityIdentifier("transaction-details-toggle")
            }
            if showDetails && !isDebtMode {
                MPSurfaceCard(style: .grouped) {
                    VStack(alignment: .leading, spacing: 0) {
                        MPGroupedRow {
                            VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                                MPCheckboxRow(
                                    title: "Không tính vào báo cáo",
                                    isSelected: !includedInReports,
                                    accessibilityIdentifier: "transaction-include-reports-checkbox"
                                ) {
                                    includedInReports.toggle()
                                }
                            }
                        }
                        if supportsDetails {
                            MPInsetDivider()
                            MPGroupedRow {
                                MPTextSheetRow(title: "Với", sheetTitle: "Giao dịch với ai", iconName: "person", emptyValue: "Thêm người", placeholder: "Ví dụ: An, Bình", text: $details.people,
                                               rowIdentifier: "transaction-with-row", sheetIdentifier: "transaction-with-editor", saveTitle: "Lưu", saveIdentifier: "transaction-with-save")
                            }
                            MPInsetDivider()
                            MPGroupedRow {
                                MPTextSheetRow(title: "Địa điểm", sheetTitle: "Địa điểm", iconName: "mappin.and.ellipse", emptyValue: "Thêm địa điểm", placeholder: "Ví dụ: Chợ Bến Thành", text: $details.location,
                                               rowIdentifier: "transaction-location-row", sheetIdentifier: "transaction-location-editor", saveTitle: "Lưu", saveIdentifier: "transaction-location-save")
                            }
                            MPInsetDivider()
                            MPGroupedRow {
                                VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                                    MPCheckboxRow(title: "Nhắc nhở", isSelected: details.remindAt != nil, accessibilityIdentifier: "transaction-reminder-checkbox") { toggleReminder() }
                                    if details.remindAt != nil {
                                        MPDateTimeField(title: "Thời điểm nhắc", date: reminderBinding, timeZone: timezone)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } footer: {
            if let errorMessage {
                MPStatusMessage(text: errorMessage, tone: .danger)
                    .accessibilityIdentifier("transaction-save-error")
            }
            HStack(spacing: MPMetrics.sectionSpacing) {
                MPButton(isSaving ? "Đang lưu…" : queuedMutation != nil ? "Xác nhận bản sửa" : isDebtMode ? "Lưu khoản vay/nợ" : transaction == nil ? "Lưu giao dịch" : "Lưu thay đổi", isLoading: isSaving) {
                    Task { await save() }
                }
                .accessibilityIdentifier("transaction-save-footer")
                if transaction == nil, onAIEntry != nil {
                    MPActionIconButton(systemName: "photo.on.rectangle.angled", label: "Nhập bằng AI từ ảnh hoặc nội dung", action: { requestExit(toAI: true) })
                        .accessibilityIdentifier("transaction-ai-entry-button")
                }
            }
        }
        .environment(\.timeZone, TimeZone(identifier: timezone) ?? .current)
        .interactiveDismissDisabled(isSaving || hasUnsavedChanges)
        .mpConfirmDialog(
            isPresented: $discardPresented,
            title: "Bỏ thay đổi chưa lưu?",
            message: "Thông tin bạn vừa nhập sẽ không được lưu.",
            confirmTitle: "Bỏ thay đổi",
            cancelTitle: "Tiếp tục nhập",
            confirm: { finishExit() }
        )
        .task {
            if walletID.isEmpty { walletID = TransactionsViewModel.ordinaryTransactionWallets(wallets).first?.id ?? "" }
            clearInvalidCategory()
            if let raw = details.remindAt, let value = MPFormat.parseInstant(raw) { reminderDate = value }
            if initialDraft == nil { initialDraft = draftSnapshot }
            await loadJarSummary()
            if queuedMutation != nil {
                do {
                    travelEvents = projectedTravelEvents(try await api.travelEvents(ownerID: ownerID))
                    travelEventsLoaded = true
                } catch {
                    // Offline: offer the last known trips plus those created on this device; the frozen
                    // value stays and retry remains local-first.
                    if let ownerID { travelEvents = projectedTravelEvents(await TravelEventContextCache.shared.events(ownerID: ownerID)) }
                }
            }
        }
        .onChange(of: travelEventID) { old, new in
            guard new == Self.newTripOption else { return }
            travelEventID = old
            newTripName = ""
            addingTrip = true
        }
        .alert("Thêm sự kiện", isPresented: $addingTrip) {
            TextField("Tên sự kiện", text: $newTripName)
            Button("Hủy", role: .cancel) {}
            Button("Tạo") { Task { await createTripFromForm() } }
        } message: {
            Text("Sự kiện mới được gắn cho giao dịch này. Bạn có thể thêm ngày và biểu tượng sau trong Chế độ du lịch.")
        }
        .alert("Không tạo được sự kiện", isPresented: Binding(get: { tripError != nil }, set: { if !$0 { tripError = nil } })) {
            Button("Đóng", role: .cancel) {}
        } message: { Text(tripError ?? "") }
        .onChange(of: type) { _, _ in
            clearInvalidCategory()
            if !canUseJar { jarID = "" }
            Task { await loadJarSummary() }
        }
        .onChange(of: walletID) { _, _ in
            clearInvalidCategory()
            if !canUseJar { jarID = "" }
            Task { await loadJarSummary() }
        }
        .onChange(of: categoryID) { _, _ in
            if !canUseJar { jarID = "" }
        }
        .onChange(of: date) { _, _ in Task { await loadJarSummary() } }
        .mpFormBottomSheet(
            isPresented: $categoryPickerPresented,
            title: "Chọn danh mục",
            accessibilityIdentifier: "transaction-category-picker-sheet",
            onClose: { categoryPickerPresented = false },
            fields: {
                MPCategoryPicker(
                    categories: categories,
                    kind: type,
                    selectableIDs: Set(TransactionEditorPolicy.applicableCategories(
                        type: type,
                        walletID: selectedWallet?.id ?? "",
                        walletType: selectedWallet?.type ?? "basic",
                        categories: categories
                    ).map(\.id)),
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

    private var ordinaryFields: some View {
        Group {
            MPDivider()
            MPGroupedRow { MPWalletField(title: "Ví", wallets: TransactionsViewModel.ordinaryTransactionWallets(wallets), selectionID: $walletID, isInGroup: true, accessibilityIdentifier: "transaction-wallet-row") }
            MPInsetDivider()
            MPGroupedRow { MPAmountField(title: "Số tiền", text: $amount, presentation: .transaction, autoFocus: transaction == nil && amount.isEmpty) }
            MPInsetDivider()
            MPGroupedRow { MPFormRow(title: "Danh mục", iconName: selectedCategoryGlyph, value: selectedCategory?.name ?? "Chọn danh mục", accessibilityIdentifier: "transaction-category-row") { categoryPickerPresented = true } }
            MPInsetDivider()
            MPGroupedRow { noteRow }
            MPInsetDivider()
            MPGroupedRow { MPDateStepper(date: date, timeZone: timezone, onPrevious: { shiftDate(by: -1) }, onNext: { shiftDate(by: 1) }, onSelect: { date = $0 }, accessibilityIdentifier: "transaction-date-stepper") }
            if canUseJar {
                MPInsetDivider()
                MPGroupedRow { MPOptionSelector(title: "Hũ chi tiêu", options: TransactionEditorPolicy.jarOptions(summary: jarSummary, selectedJarID: jarID, selectedJarName: transaction?.jarName), selectionID: $jarID, emptyLabel: jarsLoading ? "Đang tải hũ..." : "Không chọn", iconName: "shippingbox.fill", accessibilityIdentifier: "transaction-jar-row") }
                if let jarLoadError { MPGroupedRow { MPStatusMessage(text: jarLoadError, tone: .danger) } }
                if let hint = jarHint { MPGroupedRow { MPText(hint.text, style: hint.exceeds ? .danger : .secondary).accessibilityIdentifier("transaction-jar-hint") } }
            }
            if queuedMutation != nil {
                MPInsetDivider()
                MPGroupedRow {
                    MPOptionSelector(
                        title: "Chuyến đi",
                        options: travelEventOptions,
                        selectionID: $travelEventID,
                        emptyLabel: "Không gắn chuyến",
                        iconName: "airplane",
                        accessibilityIdentifier: "transaction-travel-row"
                    )
                }
            }
        }
    }

    private var debtFields: some View {
        Group {
            MPDivider()
            MPGroupedRow { MPOptionSelector(title: "Chiều khoản vay", options: [MPSelectionOption(id: "borrowed", label: "Tôi vay"), MPSelectionOption(id: "lent", label: "Tôi cho vay")], selectionID: $debtDirection, iconName: "arrow.left.arrow.right", accessibilityIdentifier: "debt-direction-selector") }
            MPInsetDivider()
            MPGroupedRow { MPAmountField(title: "Tiền gốc", text: $amount, presentation: .transaction) }
            MPInsetDivider()
            MPGroupedRow {
                MPTextSheetRow(title: "Đối tác", sheetTitle: "Đối tác", iconName: "person", emptyValue: "Thêm người hoặc tổ chức", placeholder: "Ví dụ: Anh Nam", text: $debtCounterparty,
                               rowIdentifier: "debt-counterparty-row", sheetIdentifier: "debt-counterparty-editor", saveTitle: "Lưu đối tác", saveIdentifier: "debt-counterparty-save")
            }
            MPInsetDivider()
            MPGroupedRow { noteRow }
            MPInsetDivider()
            MPGroupedRow { MPDateStepper(date: debtDueDate, timeZone: timezone, onPrevious: { shiftDebtDueDate(by: -1) }, onNext: { shiftDebtDueDate(by: 1) }, onSelect: { setDebtDueDate($0) }, accessibilityIdentifier: "debt-due-on", title: "Ngày đến hạn") }
            MPGroupedRow { MPText("Khoản vay/nợ chỉ tạo sổ theo dõi, không làm thay đổi số dư ví.", style: .secondary) }
        }
    }

    private var reminderBinding: Binding<Date> {
        Binding(get: { reminderDate }, set: { value in
            reminderDate = value
            details.remindAt = Self.timestamp(from: value, timezone: timezone)
        })
    }

    /// Turning it on suggests 08:00 a week from today and asks for notification permission.
    private func toggleReminder() {
        guard details.remindAt == nil else { details.remindAt = nil; return }
        reminderBinding.wrappedValue = TransactionReminderScheduler.suggestedDate(now: Date(), timeZone: accountZone)
        Task { await TransactionReminderScheduler.requestPermission() }
    }

    /// The same note row and sheet on all three entry tabs.
    private var noteRow: some View {
        MPTextSheetRow(title: "Ghi chú", sheetTitle: "Ghi chú giao dịch", emptyValue: "Thêm ghi chú", placeholder: "Ví dụ: Ăn trưa", text: $note,
                       rowIdentifier: "transaction-note-row", sheetIdentifier: "transaction-note-editor", saveTitle: "Lưu ghi chú", saveIdentifier: "transaction-note-save")
    }

    /// The draft keeps the server's calendar-date string; the stepper edits it in the account timezone.
    private var accountZone: TimeZone { TimeZone(identifier: timezone) ?? .current }

    private var debtDueDate: Date {
        MPFormat.parseCalendarDate(debtDueOn, timeZone: accountZone) ?? Date()
    }

    private func setDebtDueDate(_ value: Date) {
        debtDueOn = MPFormat.calendarDateString(value, timeZone: accountZone)
    }

    private func shiftDebtDueDate(by days: Int) {
        let calendar = MPCalendarGrid.calendar(timeZone: accountZone)
        if let next = calendar.date(byAdding: .day, value: days, to: debtDueDate) { setDebtDueDate(next) }
    }

    private var entryModeOptions: [(id: String, title: String)] {
        if transaction == nil && queuedMutation == nil {
            return [("expense", "Khoản chi"), ("income", "Khoản thu"), ("debt", "Vay/nợ")]
        }
        return [("expense", "Khoản chi"), ("income", "Khoản thu")]
    }

    private func save() async {
        guard !isSaving else { return }
        if isDebtMode {
            guard DebtDraftPolicy.isValid(direction: debtDirection, amount: amount, counterparty: debtCounterparty, dueOn: debtDueOn), let parsed = MPFormat.parsePositiveInteger(amount) else {
                errorMessage = "Nhập chiều vay, tiền gốc, đối tác và ngày đến hạn hợp lệ."
                return
            }
            guard let ownerID else {
                errorMessage = "Không xác định được tài khoản đang đăng nhập."
                return
            }
            let normalizedInput = ObligationInputModel(
                direction: debtDirection,
                principalAmount: parsed,
                counterparty: debtCounterparty.trimmingCharacters(in: .whitespacesAndNewlines),
                dueOn: debtDueOn.trimmingCharacters(in: .whitespacesAndNewlines),
                note: note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : note.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            guard let idempotencyKey = ObligationCreateIntentStore.shared.prepare(ownerID: ownerID, input: normalizedInput) else {
                errorMessage = "Một khoản vay/nợ khác đang chờ xác nhận. Giữ nguyên nội dung đã gửi để thử lại."
                return
            }
            isSaving = true
            errorMessage = nil
            defer { isSaving = false }
            do {
                _ = try await api.createObligation(normalizedInput, idempotencyKey: idempotencyKey, expectedOwnerID: ownerID)
                ObligationCreateIntentStore.shared.complete(ownerID: ownerID, input: normalizedInput, key: idempotencyKey)
                onSaved()
            } catch {
                errorMessage = "Không thể lưu khoản vay/nợ."
            }
            return
        }
        guard let wallet = wallets.first(where: { $0.id == walletID }), let parsed = MPFormat.parsePositiveInteger(amount) else {
            errorMessage = "Chọn ví và nhập số tiền hợp lệ."
            return
        }
        guard let selectedCategory = categories.first(where: { $0.id == categoryID }) else {
            errorMessage = "Hãy chọn nhóm cho giao dịch."
            return
        }
        if !selectedCategory.applies(to: type, walletID: wallet.id, walletType: wallet.type) {
            errorMessage = "Danh mục không phù hợp với loại giao dịch hoặc ví đã chọn."
            return
        }
        if !jarID.isEmpty {
            guard canUseJar else {
                errorMessage = "Hũ chỉ áp dụng cho khoản chi thường hoặc ví tiết kiệm."
                return
            }
            guard TransactionEditorPolicy.hasActiveJar(jarID, summary: jarSummary) else {
                errorMessage = "Hũ đã gỡ khỏi tháng này. Hãy bỏ chọn hoặc chọn hũ đang hoạt động."
                return
            }
        }
        if queuedMutation != nil, travelEventsLoaded, !travelEventID.isEmpty,
           !travelEvents.contains(where: { $0.id == travelEventID && TravelEventSelectionPolicy.applies($0, walletID: wallet.id) }) {
            errorMessage = "Chuyến đã chọn không áp dụng cho ví này. Hãy chọn chuyến khác hoặc gỡ liên kết."
            return
        }
        if supportsDetails, let message = details.validationMessage {
            errorMessage = message
            return
        }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        do {
            // Keep ordinary saves local-first: do not perform a blocking Travel Mode
            // lookup before enqueueing. Resolve from the last owner-scoped cache,
            // freeze the selected/no-trip result, and replay with
            // auto_link_travel=false so a later active event cannot change intent.
            var selectedTravelEventID: String? = queuedMutation != nil
                ? (travelEventID.isEmpty ? nil : travelEventID)
                : transaction?.travelEventID
            var autoLinkTravel: Bool? = queuedTransactionInput?.autoLinkTravel
            if transaction == nil && queuedMutation == nil {
                let cachedEvents: [TravelEventModel]
                if let ownerID { cachedEvents = await TravelEventContextCache.shared.events(ownerID: ownerID) }
                else { cachedEvents = [] }
                let matches = cachedEvents.filter { $0.active && TravelEventSelectionPolicy.applies($0, walletID: wallet.id) }
                selectedTravelEventID = matches.count == 1 ? matches[0].id : nil
                autoLinkTravel = false
            }
            let originalTravelEventID = queuedTransactionInput?.travelEventID
            let travelSelectionChanged = queuedMutation != nil && selectedTravelEventID != originalTravelEventID
            autoLinkTravel = travelSelectionChanged
                ? false
                : autoLinkTravel
            let occurredAt = queuedTransactionInput.flatMap { MPFormat.parseInstant($0.occurredAt) == date ? $0.occurredAt : nil } ?? Self.timestamp(from: date, timezone: timezone)
            var input = TransactionInputModel(walletID: wallet.id, categoryID: selectedCategory.id, jarID: jarID.isEmpty ? nil : jarID, type: type, amount: parsed, occurredAt: occurredAt, note: note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : note.trimmingCharacters(in: .whitespacesAndNewlines), includedInReports: includedInReports, travelEventID: selectedTravelEventID, autoLinkTravel: autoLinkTravel)
            if supportsDetails {
                // A stored row keeps untouched values; a new row or replaced draft states them all.
                details.apply(to: &input, original: transaction.map { TransactionDetailsDraft(with: $0.with, locationLabel: $0.locationLabel, remindAt: $0.remindAt) })
            }
            if let transaction {
                var versioned = input
                versioned.expectedVersion = transaction.version
                if let onSubmitUpdate { onSubmitUpdate(transaction.id, versioned) }
                else { _ = try await api.updateTransaction(id: transaction.id, input: versioned) }
            }
            else if let queuedMutation {
                guard let financialQueue else { throw APIError.missingSession }
                _ = try await financialQueue.replaceRejected(id: queuedMutation.id, payload: .transaction(input), key: intentKey)
            }
            else if let financialQueue { _ = try await financialQueue.submit(.transaction(input), key: intentKey) }
            else { _ = try await api.createTransaction(input) }
            onSaved()
        } catch {
            errorMessage = queuedMutation == nil ? "Không thể lưu giao dịch." : "Hãy thay đổi thông tin hợp lệ và kiểm tra đúng tài khoản trước khi xác nhận bản sửa."
        }
    }

    private var selectedCategory: CategoryModel? { categories.first(where: { $0.id == categoryID }) }
    private var queuedTransactionInput: TransactionInputModel? {
        guard let queuedMutation, case .transaction(let input) = queuedMutation.payload else { return nil }
        return input
    }
    private var selectedWallet: WalletModel? { wallets.first(where: { $0.id == walletID }) }
    private var jarHint: JarPlanPresentation.EditorHint? {
        guard canUseJar, !jarID.isEmpty else { return nil }
        let same = transaction.flatMap { $0.jarID == jarID && String($0.occurredAt.prefix(7)) == jarSummary?.month ? $0.amount : nil } ?? 0
        return JarPlanPresentation.editorHint(
            summary: jarSummary, jarID: jarID,
            amount: MPFormat.parsePositiveInteger(amount) ?? 0, existingAmount: same
        )
    }

    private var canUseJar: Bool {
        !isDebtMode && TransactionEditorPolicy.canUseJar(type: type, category: selectedCategory, walletType: selectedWallet?.type ?? "")
    }
    private var isDebtMode: Bool { transaction == nil && queuedMutation == nil && DebtDraftPolicy.isDebtMode(mode) }
    private static func timestamp(from date: Date, timezone: String) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ssXXXXX"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: timezone) ?? .current
        return formatter.string(from: date)
    }


    private func loadJarSummary() async {
        guard canUseJar else {
            jarSummary = nil
            jarsLoading = false
            jarLoadError = nil
            return
        }
        let month = String(MPFormat.calendarDateString(date, timeZone: TimeZone(identifier: timezone) ?? .current).prefix(7))
        guard month.count == 7 else { return }
        jarsLoading = true
        jarLoadError = nil
        defer { jarsLoading = false }
        do {
            jarSummary = try await api.jarMonth(month: month)
        } catch {
            jarSummary = nil
            jarLoadError = "Không thể tải hũ của tháng này."
        }
    }

    private func createTripFromForm() async {
        let name = newTripName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        let input = TravelEventInputModel(name: name, context: nil, startsOn: nil, endsOn: nil, walletID: nil, active: false)
        do {
            if let financialQueue, financialQueue.canQueueTravel {
                // Saved on this device first; the transaction that uses it is sent after it.
                let id = UUID().uuidString.lowercased()
                _ = try await financialQueue.submit(.travel(TravelChange(kind: .create, eventID: id, input: input)), key: UUID())
                travelEvents = projectedTravelEvents(travelEvents)
                travelEventID = id
            } else {
                let created = try await api.createTravelEvent(input)
                travelEvents.append(created)
                travelEventsLoaded = true
                travelEventID = created.id
            }
        } catch {
            tripError = financialQueue?.canQueueTravel == true ? "Không lưu được sự kiện trên thiết bị. Hãy thử lại." : "Cần kết nối mạng để tạo sự kiện mới."
        }
    }

    /// The server's trips with trip writes still waiting on this device applied on top.
    private func projectedTravelEvents(_ base: [TravelEventModel]) -> [TravelEventModel] {
        guard let financialQueue else { return base }
        return TravelProjection(base: base, intents: financialQueue.overlay(since: 0), ownerID: financialQueue.boundOwnerID).events
    }

    private var travelEventOptions: [MPSelectionOption] {
        let applicable = travelEvents.filter { TravelEventSelectionPolicy.applies($0, walletID: walletID) && (!$0.isCompleted || $0.id == travelEventID) }
        var options = [MPSelectionOption(id: "", label: "Không gắn chuyến")] + applicable.map { MPSelectionOption(id: $0.id, label: $0.name) }
        if !travelEventID.isEmpty && !options.contains(where: { $0.id == travelEventID }) {
            let label = travelEventsLoaded ? "Chuyến không áp dụng — hãy gỡ hoặc chọn lại" : "Chuyến hiện tại (đang kiểm tra)"
            options.append(MPSelectionOption(id: travelEventID, label: label))
        }
        options.append(MPSelectionOption(id: Self.newTripOption, label: "+ Thêm sự kiện"))
        return options
    }
    private var selectedCategoryGlyph: String {
        guard !categoryID.isEmpty else { return "circle.fill" }
        let category = categories.first(where: { $0.id == categoryID })
        return MPTransactionPresentation.glyph(
            systemKey: category?.systemKey ?? category?.iconKey,
            type: type
        ).systemName
    }

    private func shiftDate(by dayDelta: Int) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timezone) ?? .current
        if let shifted = calendar.date(byAdding: .day, value: dayDelta, to: date) {
            date = shifted
        }
    }

    private func clearInvalidCategory() {
        guard let selectedWallet else { return }
        categoryID = TransactionEditorPolicy.requiredCategoryID(type: type, walletID: selectedWallet.id, walletType: selectedWallet.type, categories: categories, currentID: categoryID)
    }
}

struct TransactionDetailView: View {
    @Environment(\.mpFinancialQueue) private var financialQueue
    let api: FinanceAPI
    let transaction: TransactionModel
    let ownerID: String?
    let categoryName: String?
    let walletName: String?
    let includesContextRows: Bool
    let isCreditWallet: Bool
    let onEdit: () -> Void
    let onEditTransfer: () -> Void
    let onDelete: () -> Void
    let onDeleteTransfer: () -> Void
    let onClose: () -> Void
    @State private var travelEvents: [TravelEventModel] = []
    @State private var travelEventID = ""
    @State private var travelError: String?
    /// The other leg of a transfer, when the screen that opened this detail has it loaded.
    var related: RelatedTransfer? = nil
    @Environment(\.timeZone) private var timeZone
    @Environment(\.mpFinancialValuesMasked) private var masked

    init(
        api: FinanceAPI,
        transaction: TransactionModel,
        ownerID: String? = nil,
        categoryName: String?,
        walletName: String?,
        includesContextRows: Bool = true,
        isCreditWallet: Bool,
        onEdit: @escaping () -> Void,
        onEditTransfer: @escaping () -> Void,
        onDelete: @escaping () -> Void,
        onDeleteTransfer: @escaping () -> Void,
        onClose: @escaping () -> Void
    ) {
        self.api = api
        self.transaction = transaction
        self.ownerID = ownerID
        self.categoryName = categoryName
        self.walletName = walletName
        self.includesContextRows = includesContextRows
        self.isCreditWallet = isCreditWallet
        self.onEdit = onEdit
        self.onEditTransfer = onEditTransfer
        self.onDelete = onDelete
        self.onDeleteTransfer = onDeleteTransfer
        self.onClose = onClose
    }

    init(
        api: FinanceAPI,
        transaction: TransactionModel,
        allTransactions: [TransactionModel],
        ownerID: String? = nil,
        isCreditWallet: Bool,
        onEdit: @escaping () -> Void,
        onEditTransfer: @escaping () -> Void,
        onDelete: @escaping () -> Void,
        onDeleteTransfer: @escaping () -> Void,
        onClose: @escaping () -> Void
    ) {
        self.init(
            api: api,
            transaction: transaction,
            ownerID: ownerID,
            categoryName: nil,
            walletName: nil,
            includesContextRows: false,
            isCreditWallet: isCreditWallet,
            onEdit: onEdit,
            onEditTransfer: onEditTransfer,
            onDelete: onDelete,
            onDeleteTransfer: onDeleteTransfer,
            onClose: onClose
        )
    }

    func showing(related: RelatedTransfer?) -> TransactionDetailView {
        var copy = self
        copy.related = related
        return copy
    }

    var body: some View {
        MPEditorScaffold(isBusy: false) {
            MPReferenceScreenHeader(
                title: "Chi tiết giao dịch",
                closeLabel: "Đóng",
                onClose: onClose
            )
        } fields: {
            MPSurfaceCard(style: .grouped) {
                MPGroupedRow {
                    MPMetric(
                        title: transaction.type == "income" ? "Thu nhập" : "Chi tiêu",
                        value: MPFormat.money(transaction.amount),
                        masked: masked
                    )
                }
            }
            MPSurfaceCard(style: .grouped) {
                VStack(alignment: .leading, spacing: 0) {
                    let rows = TransactionDetailPresentation.rows(
                        transaction: transaction,
                        categoryName: categoryName,
                        walletName: walletName,
                        timeZone: timeZone,
                        includesContext: includesContextRows
                    )
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                        if index > 0 { MPInsetDivider() }
                        MPGroupedRow {
                            MPMetricRow(title: row.title, value: row.value)
                        }
                    }
                    if TransactionDetailPolicy.canLinkTravel(transaction, isCreditWallet: isCreditWallet) {
                        MPInsetDivider()
                        MPGroupedRow {
                        MPOptionSelector(
                            title: "Chế độ du lịch",
                            options: [MPSelectionOption(id: "", label: "Không gắn chuyến")] + travelEvents.filter { TravelEventSelectionPolicy.applies($0, walletID: transaction.walletID) }.map { MPSelectionOption(id: $0.id, label: $0.name) },
                            selectionID: $travelEventID,
                            emptyLabel: "Không gắn chuyến"
                        )
                        }
                        MPInsetDivider()
                        MPGroupedRow {
                        MPButton("Lưu liên kết chuyến", style: .secondary) {
                            Task {
                                let eventID = travelEventID.isEmpty ? nil : travelEventID
                                do {
                                    if let financialQueue, financialQueue.canQueue(.travel), !TransactionsViewModel.isLocalOnlyRow(transaction) {
                                        var change = LedgerChange(kind: .travel, targetID: transaction.id, rows: [transaction], expectedVersion: LedgerChange.version(of: [transaction]))
                                        change.travelEventID = eventID
                                        _ = try await financialQueue.submit(.change(change), key: UUID())
                                    } else {
                                        _ = try await api.updateTransactionTravel(id: transaction.id, eventID: eventID)
                                    }
                                    travelError = nil
                                }
                                catch { travelError = "Không thể cập nhật liên kết chuyến." }
                            }
                        }
                        }
                        if let travelError {
                            MPGroupedRow { MPStatusMessage(text: travelError, tone: .danger) }
                        }
                    }
                }
            }
            if let related {
                MPSurfaceCard(style: .grouped) {
                    VStack(alignment: .leading, spacing: 0) {
                        MPGroupedRow { MPText("Giao dịch liên quan", style: .secondary) }
                        MPInsetDivider()
                        MPGroupedRow {
                            MPMetricRow(title: related.title, value: MPFormat.money(related.amount), masked: masked,
                                        tone: related.isIncoming ? .income : .expense)
                        }
                        .accessibilityIdentifier("transaction-detail-related")
                    }
                }
            }
            if TransactionDetailPolicy.canEditOrdinary(transaction, isCreditWallet: isCreditWallet) {
            } else if transaction.type == "adjustment" {
                MPStatusMessage(text: "Điều chỉnh số dư không sửa được. Hãy xóa nó (số dư quay về như trước) hoặc ghi một điều chỉnh mới.", tone: .info)
            } else if isCreditWallet {
                MPStatusMessage(text: "Bút toán tín dụng được xóa trong Sổ tín dụng (nhấn giữ dòng, chọn Xóa bút toán). Để sửa, hãy xóa rồi ghi lại.", tone: .info)
            } else {
                MPStatusMessage(text: "Đây là cặp chuyển ví; sửa/xóa phải áp dụng cho cả hai giao dịch.", tone: .info)
            }
        } footer: {
            if TransactionDetailPolicy.canEditOrdinary(transaction, isCreditWallet: isCreditWallet) {
                VStack(spacing: MPMetrics.rowSpacing) {
                    MPButton("Sửa giao dịch", style: .secondary, action: onEdit)
                    MPButton("Xóa giao dịch", style: .destructive, action: onDelete)
                }
            } else if transaction.type == "adjustment" {
                MPButton("Xóa điều chỉnh", style: .destructive, action: onDelete)
                    .accessibilityIdentifier("transaction-detail-delete-adjustment")
            } else if transaction.transferID != nil {
                VStack(spacing: MPMetrics.rowSpacing) {
                    MPButton("Sửa cả cặp chuyển ví", style: .secondary, action: onEditTransfer)
                    MPButton("Xóa cả cặp chuyển ví", style: .destructive, action: onDeleteTransfer)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("transaction-detail-overlay")
        .task {
            guard TransactionDetailPolicy.canLinkTravel(transaction, isCreditWallet: isCreditWallet) else { return }
            do {
                let loaded = try await api.travelEvents(ownerID: ownerID)
                travelEvents = financialQueue.map { TravelProjection(base: loaded, intents: $0.overlay(since: 0), ownerID: $0.boundOwnerID).events } ?? loaded
                travelEventID = transaction.travelEventID ?? ""
            } catch { travelError = "Không thể tải chế độ du lịch." }
        }
    }
}

struct TransferEditorView: View {
    @Environment(\.mpFinancialQueue) private var financialQueue
    @State private var intentKey = UUID()
    let api: FinanceAPI
    let wallets: [WalletModel]
    let timezone: String
    let transactions: [TransactionModel]
    let existingTransferID: String?
    let queuedMutation: OutboxMutation?
    let onSaved: () -> Void
    let onCancel: () -> Void
    @State private var sourceID = ""
    @State private var destinationID = ""
    @State private var amount = ""
    @State private var note = ""
    @State private var date = Date()
    @State private var saving = false
    @State private var error: String?

    init(api: FinanceAPI, wallets: [WalletModel], timezone: String = TimeZone.current.identifier, transactions: [TransactionModel] = [], existingTransferID: String? = nil, queuedMutation: OutboxMutation? = nil, onSaved: @escaping () -> Void, onCancel: @escaping () -> Void) {
        self.api = api
        self.wallets = wallets
        self.timezone = timezone
        self.transactions = transactions
        self.existingTransferID = existingTransferID
        self.queuedMutation = queuedMutation
        let draft: TransferInputModel?
        if let queuedMutation, case .transfer(let input) = queuedMutation.payload { draft = input } else { draft = nil }
        self.onSaved = onSaved
        self.onCancel = onCancel
        let source = transactions.first(where: { $0.transferID == existingTransferID && $0.type == "expense" })
        let destination = transactions.first(where: { $0.transferID == existingTransferID && $0.type == "income" })
        let eligibleWallets = Self.transferWallets(wallets)
        _sourceID = State(initialValue: draft?.sourceWalletID ?? source?.walletID ?? eligibleWallets.first?.id ?? "")
        _destinationID = State(initialValue: draft?.destinationWalletID ?? destination?.walletID ?? eligibleWallets.dropFirst().first?.id ?? eligibleWallets.first?.id ?? "")
        _amount = State(initialValue: draft.map { String($0.amount) } ?? source.map { String($0.amount) } ?? "")
        _note = State(initialValue: draft?.note ?? source?.note ?? "")
        _date = State(initialValue: draft.flatMap { MPFormat.parseInstant($0.occurredAt) } ?? source.flatMap { MPFormat.parseInstant($0.occurredAt) } ?? Date())
    }

    var body: some View {
        MPEditorScaffold(
            title: queuedMutation != nil ? "Sửa bản nháp chuyển ví" : existingTransferID == nil ? "Chuyển tiền" : "Sửa chuyển tiền",
            isBusy: saving,
            onCancel: onCancel
        ) {
            if queuedMutation != nil {
                MPStatusMessage(text: "Hãy thay đổi thông tin rồi xác nhận bản sửa với key mới. Không sửa cặp giao dịch đã có trên máy chủ.")
            }
            MPSurfaceCard(style: .grouped) {
                VStack(alignment: .leading, spacing: 0) {
                    MPGroupedRow { MPWalletField(title: "Từ ví", wallets: Self.transferWallets(wallets), selectionID: $sourceID, isInGroup: true, isEnabled: existingTransferID == nil, accessibilityIdentifier: "transfer-source-wallet") }
                    MPInsetDivider()
                    MPGroupedRow { MPWalletField(title: "Đến ví", wallets: Self.transferWallets(wallets), selectionID: $destinationID, isInGroup: true, isEnabled: existingTransferID == nil, accessibilityIdentifier: "transfer-destination-wallet") }
                    MPInsetDivider()
                    MPGroupedRow { MPAmountField(title: "Số tiền", text: $amount, presentation: .transaction) }
                    MPInsetDivider()
                    MPGroupedRow {
                        MPTextSheetRow(title: "Ghi chú", sheetTitle: "Ghi chú chuyển tiền", emptyValue: "Thêm ghi chú", text: $note,
                                       rowIdentifier: "transfer-note-row", sheetIdentifier: "transfer-note-editor", saveTitle: "Lưu ghi chú", saveIdentifier: "transfer-note-save")
                    }
                    MPInsetDivider()
                    MPGroupedRow {
                        MPDateStepper(date: date, timeZone: timezone, onPrevious: { shiftDate(by: -1) }, onNext: { shiftDate(by: 1) }, onSelect: { date = $0 }, accessibilityIdentifier: "transfer-date-stepper", title: "Ngày chuyển")
                    }
                }
            }
            MPText("Chuyển tiền tạo hai giao dịch đi và đến cùng lúc; không tính vào báo cáo.", style: .secondary)
        } footer: {
            if let error { MPStatusMessage(text: error, tone: .danger) }
            MPButton(queuedMutation != nil ? "Xác nhận bản sửa" : existingTransferID == nil ? "Xác nhận chuyển" : "Lưu thay đổi", isLoading: saving) { Task { await save() } }
                .accessibilityIdentifier("transfer-save-footer")
        }
        .environment(\.timeZone, TimeZone(identifier: timezone) ?? .current)
        .interactiveDismissDisabled(saving)
        .task {
            let eligibleWallets = Self.transferWallets(wallets)
            if sourceID.isEmpty { sourceID = eligibleWallets.first?.id ?? "" }
            if destinationID.isEmpty { destinationID = eligibleWallets.dropFirst().first?.id ?? eligibleWallets.first?.id ?? "" }
        }
    }

    private func shiftDate(by days: Int) {
        let calendar = MPCalendarGrid.calendar(timeZone: TimeZone(identifier: timezone) ?? .current)
        date = calendar.date(byAdding: .day, value: days, to: date) ?? date
    }

    private func save() async {
        guard !saving else { return }
        guard let from = wallets.first(where: { $0.id == sourceID }), let to = wallets.first(where: { $0.id == destinationID }), from.id != to.id, let parsed = MPFormat.parsePositiveInteger(amount) else { error = "Chọn hai ví khác nhau và nhập số tiền hợp lệ."; return }
        saving = true; defer { saving = false }
        do {
            var occurredAt = Self.timestamp(date, timezone: timezone)
            if let queuedMutation, case .transfer(let draft) = queuedMutation.payload, let original = MPFormat.parseInstant(draft.occurredAt) {
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = TimeZone(identifier: timezone) ?? .current
                if calendar.isDate(original, inSameDayAs: date) { occurredAt = draft.occurredAt }
            }
            let trimmedNote = note.trimmingCharacters(in: .whitespacesAndNewlines)
            if let existingTransferID {
                let update = TransferUpdateInputModel(amount: parsed, occurredAt: occurredAt, note: trimmedNote.isEmpty ? nil : trimmedNote)
                let pair = transactions.filter { $0.transferID == existingTransferID }
                if let financialQueue, financialQueue.canQueue(.transferUpdate), pair.count == 2, !pair.contains(where: TransactionsViewModel.isLocalOnlyRow) {
                    var change = LedgerChange(kind: .transferUpdate, targetID: existingTransferID, rows: pair, expectedVersion: LedgerChange.version(of: pair))
                    change.transfer = update
                    _ = try await financialQueue.submit(.change(change), key: intentKey)
                } else {
                    _ = try await api.updateTransfer(id: existingTransferID, input: update)
                }
            }
            else {
                let input = TransferInputModel(sourceWalletID: from.id, destinationWalletID: to.id, amount: parsed, occurredAt: occurredAt, note: trimmedNote.isEmpty ? nil : trimmedNote)
                if let queuedMutation {
                    guard let financialQueue else { throw APIError.missingSession }
                    _ = try await financialQueue.replaceRejected(id: queuedMutation.id, payload: .transfer(input), key: intentKey)
                } else if let financialQueue { _ = try await financialQueue.submit(.transfer(input), key: intentKey) }
                else { _ = try await api.createTransfer(input) }
            }
            onSaved()
        }
        catch { self.error = queuedMutation == nil ? "Không thể chuyển tiền. Số dư hoặc ví có thể không hợp lệ." : "Hãy thay đổi thông tin hợp lệ và kiểm tra đúng tài khoản trước khi xác nhận bản sửa." }
    }
    static func transferWallets(_ wallets: [WalletModel]) -> [WalletModel] { wallets.filter { $0.type != "credit" } }
    static func timestamp(_ date: Date, timezone: String) -> String {
        let zone = TimeZone(identifier: timezone) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        let localNoon = calendar.date(bySettingHour: 12, minute: 0, second: 0, of: calendar.date(from: components) ?? date) ?? date
        return MPFormat.instantString(localNoon)
    }
}

/// The owner states what the wallet really holds; the ledger records the difference.
struct BalanceAdjustment: Equatable {
    let amount: Int64
    let direction: String

    init(amount: Int64, direction: String) {
        self.amount = amount
        self.direction = direction
    }

    /// Nil when there is nothing valid to record: no entry, or no change.
    /// The amount field keeps the magnitude and its sign apart, because the number pad has no minus key.
    init?(current: Int64, actualText: String, isNegative: Bool = false) {
        guard let magnitude = MPFormat.parseNonNegativeInteger(actualText) else { return nil }
        let actual = isNegative ? -magnitude : magnitude
        let (difference, overflow) = actual.subtractingReportingOverflow(current)
        guard !overflow, difference != 0, difference != Int64.min else { return nil }
        self.init(amount: abs(difference), direction: difference > 0 ? "increase" : "decrease")
    }
}

struct AdjustmentEditorView: View {
    @Environment(\.mpFinancialQueue) private var financialQueue
    @State private var intentKey = UUID()
    @State private var occurredAt = Date()
    let api: FinanceAPI
    let wallets: [WalletModel]
    let timezone: String
    let onSaved: () -> Void
    let onCancel: () -> Void
    @State private var walletID = ""
    @State private var actualBalance = ""
    @State private var isOverdrawn = false
    @State private var saving = false
    @State private var error: String?

    init(api: FinanceAPI, wallets: [WalletModel], timezone: String = TimeZone.current.identifier, onSaved: @escaping () -> Void, onCancel: @escaping () -> Void) {
        self.api = api
        self.wallets = wallets
        self.timezone = timezone
        self.onSaved = onSaved
        self.onCancel = onCancel
    }

    var body: some View {
        MPEditorScaffold(title: "Điều chỉnh số dư", isBusy: saving, onCancel: onCancel) {
            MPSurfaceCard(style: .grouped) {
                VStack(alignment: .leading, spacing: 0) {
                    MPGroupedRow { MPWalletField(title: "Ví", wallets: ledgerWallets, selectionID: $walletID, isInGroup: true) }
                    MPInsetDivider()
                    MPGroupedRow { MPAmountField(title: "Nhập số dư hiện tại của ví", text: $actualBalance, presentation: .transaction, accessibilityIdentifier: "adjustment-actual-balance", isNegative: $isOverdrawn) }
                }
            }
        } footer: {
            if let error { MPStatusMessage(text: error, tone: .danger) }
            MPButton("Lưu điều chỉnh", isLoading: saving, isDisabled: change == nil) { Task { await save() } }
                .accessibilityIdentifier("adjustment-save-footer")
        }
        .interactiveDismissDisabled(saving)
        .task { if walletID.isEmpty { walletID = ledgerWallets.first?.id ?? "" } }
        // The field starts at the recorded balance; the owner overwrites it with what the wallet really holds.
        .onChange(of: walletID) { _, _ in prefill() }
    }
    private func prefill() {
        let balance = selectedWallet?.currentBalance ?? 0
        isOverdrawn = balance < 0
        actualBalance = selectedWallet == nil ? "" : String(balance.magnitude)
    }
    private var ledgerWallets: [WalletModel] { wallets.filter { $0.type != "credit" } }
    private var selectedWallet: WalletModel? { ledgerWallets.first(where: { $0.id == walletID }) }
    private var change: BalanceAdjustment? {
        selectedWallet.flatMap { BalanceAdjustment(current: $0.currentBalance, actualText: actualBalance, isNegative: isOverdrawn) }
    }
    private func save() async { guard let selected = selectedWallet, let change else { error = "Chọn ví và nhập số dư thực tế khác số dư đang ghi."; return }; saving = true; defer { saving = false }
        var input = AdjustmentInputModel(walletID: selected.id, amount: change.amount, direction: change.direction, occurredAt: Self.timestamp(occurredAt, timezone: timezone), note: nil)
        do {
            if let financialQueue, financialQueue.canQueue(.adjustment) {
                let id = intentKey.uuidString.lowercased()
                input.id = id
                var change = LedgerChange(kind: .adjustment, targetID: id)
                change.adjustment = input
                _ = try await financialQueue.submit(.change(change), key: intentKey)
            } else {
                _ = try await api.createAdjustment(input)
            }
            onSaved()
        } catch { self.error = "Không thể điều chỉnh số dư." }
    }

    static func timestamp(_ date: Date, timezone: String) -> String {
        let zone = TimeZone(identifier: timezone) ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        let localNoon = calendar.date(bySettingHour: 12, minute: 0, second: 0, of: calendar.date(from: components) ?? date) ?? date
        return MPFormat.instantString(localNoon)
    }
}
