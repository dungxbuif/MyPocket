import Foundation
import CryptoKit

struct OfflineSyncCapabilitiesModel: Codable, Equatable, Sendable {
    let contractVersion: Int
    let enabled: Bool
    let operations: [String]
    let receiptMetadata: String
    let idempotencyKeyRequiredForOffline: Bool
    let legacyUnkeyedOnline: Bool
    var transactionCreateContext: String? = nil
    var clientIDs: Bool? = nil
    var versionedWrites: Bool? = nil
    var features: [String]? = nil

    /// An older server ignores unknown fields, so details are offered only when advertised.
    var supportsTransactionDetails: Bool { features?.contains("transaction_details_v1") == true }

    static let createOperations: Set<String> = ["transaction.create", "transfer.create"]

    /// Trip create/edit/delete/switch can be queued (client-chosen trip ids, absolute-state writes).
    var supportsTravelOffline: Bool { features?.contains("travel_offline_v1") == true && clientIDs == true }

    func supports(operation: String) -> Bool {
        guard enabled, contractVersion == 1, idempotencyKeyRequiredForOffline,
              receiptMetadata == "/meta/mutation",
              Self.createOperations.contains(operation)
                || (versionedWrites == true && LedgerChange.Kind(rawValue: operation) != nil)
                || (supportsTravelOffline && TravelChange.Kind(rawValue: operation) != nil) else { return false }
        return operations.contains(operation) && (operation != "transaction.create" || transactionCreateContext == "explicit_travel_v1")
    }
}

struct WalletModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    var name: String
    var type: String
    var currency: String
    var openingBalance: Int64
    var currentBalance: Int64
    var availableCredit: Int64?
    var isInTotal: Bool
    var description: String?
    var targetAmount: Int64?
    var targetDate: String?
    var creditLimit: Int64?
    var lastStatementBalance: Int64?
    var statementDay: Int?
    var paymentDueDay: Int?
    var goalNotificationsEnabled: Bool = false
}

struct NotificationModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let kind: String
    let title: String
    let body: String
    let readAt: String?
    let createdAt: String
}

/// Server metadata for an APNs registration. The provider token is deliberately
/// not represented here: the backend accepts it only for registration and
/// never returns it to the app or persists it in local state.
struct PushTokenRegistrationModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let deviceID: String
    let deviceName: String
    let platform: String
    let environment: String
    let revokedAt: String?
    let createdAt: String
    let updatedAt: String
}

struct CategoryModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    var ownerID: String?
    var parentID: String?
    var kind: String
    var name: String
    var systemKey: String?
    var iconKey: String
    var isSystem: Bool
    var isActive: Bool? = true
    var walletIDs: [String]
}

enum CategoryEditPolicy {
    static func metadataIsReadOnly(_ category: CategoryModel) -> Bool { category.isSystem }
    static func canDelete(_ category: CategoryModel) -> Bool { !category.isSystem }
    static func canArchive(_ category: CategoryModel) -> Bool { !category.isSystem }
    static func canSelect(_ category: CategoryModel) -> Bool { category.isActive != false }
}

struct CategoryListNode: Identifiable, Equatable {
    let item: CategoryModel
    let depth: Int
    let isSelectable: Bool
    let isHierarchyContext: Bool
    var continuesBranch: Bool

    var id: String { item.id }
}

struct CategorySelectionGroup: Identifiable, Equatable {
    let root: CategoryListNode
    var children: [CategoryListNode]

    var id: String { root.id }
    var nodes: [CategoryListNode] { [root] + children }
}

enum CategoryListPresentation {
    static func nodes(
        items: [CategoryModel],
        kind: String,
        walletID: String?,
        search: String,
        selectableIDs: Set<String>? = nil,
        includeInactive: Bool = false
    ) -> [CategoryListNode] {
        let candidates = items.filter { $0.kind == kind }
        let knownIDs = Set(candidates.map(\.id))
        let childPairs = candidates.compactMap { item -> (String, CategoryModel)? in
            guard let parentID = item.parentID, knownIDs.contains(parentID) else { return nil }
            return (parentID, item)
        }
        let childMap = Dictionary(grouping: childPairs, by: { $0.0 }).mapValues { $0.map { $0.1 } }
        let roots = candidates.filter { $0.parentID == nil || !knownIDs.contains($0.parentID ?? "") }
        let normalizedQuery = normalize(search)

        func matchesSearch(_ item: CategoryModel) -> Bool {
            normalizedQuery.isEmpty || normalize(item.name).contains(normalizedQuery)
        }

        func appliesToWallet(_ item: CategoryModel) -> Bool {
            guard let walletID, !walletID.isEmpty else { return true }
            return item.walletIDs.isEmpty || item.walletIDs.contains(walletID)
        }

        func build(_ item: CategoryModel, depth: Int, inheritedSearchMatch: Bool) -> CategoryListNode? {
            let itemMatches = matchesSearch(item)
            let showAllDescendants = inheritedSearchMatch || (normalizedQuery.isEmpty || itemMatches)
            let children = (childMap[item.id] ?? []).compactMap {
                build($0, depth: depth + 1, inheritedSearchMatch: showAllDescendants)
            }
            let statusEligible = includeInactive || CategoryEditPolicy.canSelect(item)
            let eligible = appliesToWallet(item) && statusEligible && (selectableIDs?.contains(item.id) ?? true)
            guard (eligible && showAllDescendants) || !children.isEmpty else { return nil }
            return CategoryListNode(
                item: item,
                depth: depth,
                isSelectable: eligible,
                isHierarchyContext: !eligible || (!normalizedQuery.isEmpty && !itemMatches && !inheritedSearchMatch),
                continuesBranch: false
            )
        }

        func appendChildren(_ nodes: [CategoryListNode], into output: inout [CategoryListNode]) {
            for (index, node) in nodes.enumerated() {
                var node = node
                node.continuesBranch = index < nodes.count - 1
                output.append(node)
                let childNodes = (childMap[node.item.id] ?? []).compactMap {
                    build($0, depth: node.depth + 1, inheritedSearchMatch: normalizedQuery.isEmpty || matchesSearch(node.item))
                }
                appendChildren(childNodes, into: &output)
            }
        }

        var output: [CategoryListNode] = []
        appendChildren(roots.compactMap { build($0, depth: 0, inheritedSearchMatch: false) }, into: &output)
        return output
    }

    private static func normalize(_ value: String) -> String {
        value.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "vi_VN"))
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

enum CategorySelectionPresentation {
    static func subtitle(isSystem: Bool, isSelectable: Bool) -> String {
        guard isSelectable else { return "Không áp dụng cho lựa chọn này" }
        return isSystem ? "Nhóm mặc định" : "Nhóm cá nhân"
    }

    static func nodes(
        items: [CategoryModel],
        kind: String,
        selectableIDs: Set<String>? = nil,
        search: String
    ) -> [CategoryListNode] {
        CategoryListPresentation.nodes(
            items: items,
            kind: kind,
            walletID: nil,
            search: search,
            selectableIDs: selectableIDs
        )
    }

    static func groups(
        items: [CategoryModel],
        kind: String,
        selectableIDs: Set<String>? = nil,
        search: String
    ) -> [CategorySelectionGroup] {
        let nodes = nodes(items: items, kind: kind, selectableIDs: selectableIDs, search: search)
        var groups: [CategorySelectionGroup] = []

        for node in nodes {
            if node.depth == 0 {
                groups.append(CategorySelectionGroup(root: node, children: []))
            } else if !groups.isEmpty {
                groups[groups.count - 1].children.append(node)
            }
        }

        return groups
    }
}

extension CategoryModel {
    func applies(to transactionType: String, walletID: String, walletType: String) -> Bool {
        isActive != false && appliesIgnoringActivity(to: transactionType, walletID: walletID, walletType: walletType)
    }

    func appliesIgnoringActivity(to transactionType: String, walletID: String, walletType: String) -> Bool {
        let savingsTransfer = transactionType == "income"
            ? systemKey == "income_transfer_in" || systemKey == "income_interest"
            : systemKey == "expense_transfer_out"
        return kind == transactionType
            && (walletType != "goal" || savingsTransfer)
            && (walletIDs.isEmpty || walletIDs.contains(walletID))
    }
}

struct TransactionModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let ownerID: String
    var walletID: String
    var categoryID: String?
    var jarID: String?
    var jarName: String?
    var type: String
    var amount: Int64
    var adjustmentDirection: String?
    var creditKind: String?
    var creditPaymentID: String?
    var travelEventID: String?
    var occurredAt: String
    var note: String?
    var includedInReports: Bool
    var transferID: String?
    var createdAt: String
    var updatedAt: String
    /// Server optimistic-lock version; sent back as `expected_version` when editing.
    var version: Int64? = nil
    var with: [String]? = nil
    var locationLabel: String? = nil
    var remindAt: String? = nil
}

struct TransactionInputModel: Codable, Sendable {
    var walletID: String
    var categoryID: String?
    var jarID: String?
    var type: String
    var amount: Int64
    var occurredAt: String
    var note: String?
    var includedInReports: Bool
    var travelEventID: String?
    var autoLinkTravel: Bool? = nil
    /// Set only for edits: the server rejects the write (409) when the row changed meanwhile.
    var expectedVersion: Int64? = nil
    /// Client generated row identifier, sent only when the server honours it.
    var id: String? = nil
    /// Details: nil leaves the stored value, an empty value clears it.
    var with: [String]? = nil
    var locationLabel: String? = nil
    var remindAt: String? = nil
}

/// "Với", place and reminder as the editor holds them.
struct TransactionDetailsDraft: Equatable {
    static let maxPeople = 10
    static let maxPersonLength = 80
    static let maxLocationLength = 200

    var people = ""
    var location = ""
    var remindAt: String? = nil

    init(people: String = "", location: String = "", remindAt: String? = nil) {
        self.people = people
        self.location = location
        self.remindAt = remindAt
    }

    init(with: [String]?, locationLabel: String?, remindAt: String?) {
        self.init(people: (with ?? []).joined(separator: ", "), location: locationLabel ?? "",
                  remindAt: remindAt.flatMap { $0.isEmpty ? nil : $0 })
    }

    /// Comma separated names, trimmed, without case-insensitive repeats.
    var names: [String] {
        var seen = Set<String>()
        return people.split(whereSeparator: { $0 == "," || $0.isNewline })
            .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
            .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
    }

    private var trimmedLocation: String { location.trimmingCharacters(in: .whitespacesAndNewlines) }

    var validationMessage: String? {
        if names.count > Self.maxPeople { return "Mục Với tối đa \(Self.maxPeople) người." }
        if names.contains(where: { $0.unicodeScalars.count > Self.maxPersonLength }) { return "Mỗi tên tối đa \(Self.maxPersonLength) ký tự." }
        if trimmedLocation.unicodeScalars.count > Self.maxLocationLength { return "Địa điểm tối đa \(Self.maxLocationLength) ký tự." }
        return nil
    }

    /// Writes only what differs from `original` (nil when creating), so an untouched value is kept.
    func apply(to input: inout TransactionInputModel, original: TransactionDetailsDraft?) {
        let before = original ?? TransactionDetailsDraft()
        if names != before.names { input.with = names }
        if trimmedLocation != before.trimmedLocation { input.locationLabel = trimmedLocation }
        if remindAt != before.remindAt { input.remindAt = remindAt ?? "" }
    }
}

struct BankNotificationImportInputModel: Codable, Sendable {
    var requestID: String
    var sourceApplication: String
    var accountIdentifier: String?
    var notificationText: String
    var mode: String = "review"
    var walletID: String?
    var categoryID: String?
    var includedInReports: Bool?
    var occurredAt: String?

    enum CodingKeys: String, CodingKey {
        case requestID
        case sourceApplication
        case accountIdentifier
        case notificationText
        case mode
        case walletID
        case categoryID
        case includedInReports
        case occurredAt
    }
}

struct BankNotificationDeviceAuthorityModel: Codable, Equatable, Sendable {
    let id: String
    let secret: String
    let allowedOperations: [String]
    let expiresAt: String?
}

struct BankNotificationImportModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let requestID: String
    let sourceApplication: String
    let accountIdentifier: String?
    let mode: String
    let status: String
    let type: String?
    let amount: Int64?
    let occurredAt: String
    let walletID: String?
    let categoryID: String?
    let transactionID: String?
    let includedInReports: Bool
    let reviewReason: String?
    let createdAt: String
    let updatedAt: String
    let expiresAt: String

    enum CodingKeys: String, CodingKey {
        case id
        case requestID
        case sourceApplication
        case accountIdentifier
        case mode, status, type, amount
        case occurredAt
        case walletID
        case categoryID
        case transactionID
        case includedInReports
        case reviewReason
        case createdAt
        case updatedAt
        case expiresAt
    }
}

struct BankNotificationMappingModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let sourceApplication: String
    let accountIdentifier: String
    let walletID: String
    let categoryID: String
    let mode: String
    let includedInReports: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case sourceApplication
        case accountIdentifier
        case walletID
        case categoryID
        case mode
        case includedInReports
    }
}

struct BulkDeleteInputModel: Codable, Sendable {
    var transactionIDs: [String]

    enum CodingKeys: String, CodingKey {
        case transactionIDs = "transaction_ids"
    }
}

struct TransferInputModel: Codable, Sendable {
    var sourceWalletID: String
    var destinationWalletID: String
    var amount: Int64
    var occurredAt: String
    var note: String?
    var transferID: String? = nil
    var sourceID: String? = nil
    var destinationID: String? = nil
}

struct TransferUpdateInputModel: Codable, Sendable {
    var amount: Int64
    var occurredAt: String
    var note: String?
}

struct AdjustmentInputModel: Codable, Sendable {
    var id: String? = nil
    var walletID: String
    var amount: Int64
    var direction: String
    var occurredAt: String?
    var note: String?
}

struct BudgetModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    var name: String
    var limitAmount: Int64
    var walletID: String?
    var categoryID: String?
    var startDate: String
    var endDate: String
    var spent: Int64
    var daysRemaining: Int
    var ended: Bool
    var seriesID: String? = nil
    var baseLimitAmount: Int64? = nil
    var carryoverAmount: Int64? = nil
    var effectiveLimitAmount: Int64? = nil

    var displayLimitAmount: Int64 { effectiveLimitAmount ?? limitAmount }
    var isSeriesManaged: Bool { seriesID?.isEmpty == false }
}

enum BudgetCadence: String, Codable, CaseIterable, Sendable {
    case weekly, monthly, quarterly, yearly

    var label: String {
        switch self {
        case .weekly: "Hàng tuần"
        case .monthly: "Hàng tháng"
        case .quarterly: "Hàng quý"
        case .yearly: "Hàng năm"
        }
    }

    func canonicalStart(_ date: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        var components = calendar.dateComponents([.year, .month, .day], from: date)
        switch self {
        case .weekly:
            let weekday = calendar.component(.weekday, from: date)
            let monday = calendar.date(byAdding: .day, value: -((weekday + 5) % 7), to: date) ?? date
            return MPFormat.calendarDateString(monday, timeZone: timeZone)
        case .monthly: components.day = 1
        case .quarterly: components.month = (((components.month ?? 1) - 1) / 3) * 3 + 1; components.day = 1
        case .yearly: components.month = 1; components.day = 1
        }
        return MPFormat.calendarDateString(calendar.date(from: components) ?? date, timeZone: timeZone)
    }
}

struct SavingsReportModel: Decodable, Sendable {
    let month: String
    let timezone: String
    let asOf: String
    let goals: SavingsGoalsModel
    let surplus: SavingsSurplusModel
}

struct SavingsGoalsModel: Decodable, Sendable {
    let openingBalance: Int64
    let closingBalance: Int64
    let deposits: Int64
    let withdrawals: Int64
    let adjustments: Int64
    let netChange: Int64
    let internalTransfers: Int64
    let initialBalanceAdded: Int64?
    let items: [SavingsGoalItemModel]
}

struct SavingsGoalItemModel: Decodable, Identifiable, Sendable {
    var id: String { walletID }
    let walletID: String
    let name: String
    let openingBalance: Int64
    let closingBalance: Int64
    let deposits: Int64
    let withdrawals: Int64
    let adjustments: Int64
    let netChange: Int64
    let internalTransfers: Int64
    let initialBalanceAdded: Int64?
    let targetAmount: Int64?
    let targetDate: String?
    let remaining: Int64
    let progressBPS: Int64?
    let reached: Bool
    let transactionCount: Int
}

struct SavingsSurplusModel: Decodable, Sendable {
    let scope: String
    let income: Int64
    let expense: Int64
    let net: Int64
    let savingsRateBPS: Int64?
    let transactionCount: Int
}

struct ReportTransactionPageModel: Decodable, Sendable {
    let items: [TransactionModel]
    let total: Int
    let limit: Int
    let offset: Int
    let month: String?
    let timezone: String?
    let asOf: String?
}

struct BudgetReportModel: Decodable, Sendable {
    let budgetID: String
    let timezone: String
    let asOf: String
    let startDate: String
    let endDate: String
    let baseLimitAmount: Int64
    let carryoverAmount: Int64
    let effectiveLimitAmount: Int64
    let spent: Int64
    let remaining: Int64
    let forecast: BudgetForecastModel
    let daily: [BudgetDailyModel]
}

struct BudgetForecastModel: Decodable, Sendable {
    let status: String
    let method: String
    let elapsedDays: Int
    let totalDays: Int
    let projectedSpent: Int64?
    let projectedRemaining: Int64?
    let overBudget: Bool?

    var statusLabel: String {
        switch status {
        case "estimated": "Ước tính theo nhịp chi hiện tại"
        case "actual": "Đã kết thúc · Chi tiêu thực tế"
        case "not_started": "Chưa bắt đầu · Chưa có dự báo"
        default: "Dự báo chưa khả dụng"
        }
    }
}

struct BudgetDailyModel: Decodable, Identifiable, Sendable {
    var id: String { date }
    let date: String
    let spent: Int64
}

struct BudgetSeriesListModel: Decodable, Sendable {
    let items: [BudgetSeriesModel]
}

struct BudgetSeriesModel: Decodable, Identifiable, Sendable {
    let id: String
    let ownerID: String
    let cadence: BudgetCadence
    let startDate: String
    let active: Bool
    let version: Int64
    let generationError: String?
    let currentConfig: BudgetSeriesConfigModel
    let pendingConfig: BudgetSeriesConfigModel?

    var editableConfig: BudgetSeriesConfigModel { pendingConfig ?? currentConfig }
}

struct BudgetSeriesConfigModel: Decodable, Sendable {
    let effectiveStartDate: String
    let name: String
    let limitAmount: Int64
    let walletID: String?
    let categoryID: String?
    let carryoverEnabled: Bool
}

struct BudgetSeriesCreateInput: Encodable, Sendable {
    let name: String
    let limitAmount: Int64
    let walletID: String?
    let categoryID: String?
    let cadence: BudgetCadence
    let startDate: String
    let carryoverEnabled: Bool
}

struct BudgetSeriesUpdateInput: Encodable, Sendable {
    let version: Int64
    let name: String
    let limitAmount: Int64
    let walletID: String?
    let categoryID: String?
    let carryoverEnabled: Bool
}

struct BudgetSummaryModel: Codable, Sendable {
    var items: [BudgetModel]
    var limitAmount: Int64
    var spent: Int64
}

struct BudgetInputModel: Codable, Sendable {
    var name: String
    var limitAmount: Int64
    var walletID: String?
    var categoryID: String?
    var startDate: String
    var endDate: String
}

struct MonthCategoryTotalModel: Codable, Sendable {
    var stableID: String { "\(type):\(categoryID ?? name)" }
    var categoryID: String?
    var name: String
    var type: String
    var amount: Int64
    var count: Int
}

struct ReportTravelContextModel: Codable, Identifiable, Sendable, Equatable {
    var id: String { eventID }
    var eventID: String
    var name: String
    var context: String?
    var walletID: String?
    var startsOn: String?
    var endsOn: String?
    var transactionCount: Int
    var income: Int64
    var expense: Int64
    var sourceRef: String
}

struct MonthSummaryModel: Codable, Sendable {
    var month: String
    var timezone: String
    var startAt: String
    var nextStartAt: String
    var isCurrent: Bool
    var isComplete: Bool
    var income: Int64
    var expense: Int64
    var net: Int64
    var transactionCount: Int
    var categories: [MonthCategoryTotalModel]
    var note: String
    var jarSummary: JarMonthSummaryModel?
    var travelContexts: [ReportTravelContextModel]? = nil
    var calculatedAt: String
}

struct InsiderCategoryTotalModel: Codable, Sendable {
    var categoryID: String?
    var name: String
    var amount: Int64
    var count: Int
}

struct InsiderExpenseRowModel: Codable, Identifiable, Sendable {
    let id: String
    var walletID: String
    var walletName: String?
    var categoryID: String?
    var categoryName: String?
    var amount: Int64
    var occurredAt: String
    var note: String?
}

struct InsiderSummaryModel: Codable, Sendable {
    var month: String
    var timezone: String
    var startAt: String
    var nextStartAt: String
    var isCurrent: Bool
    var income: Int64
    var expense: Int64
    var net: Int64
    var previousExpense: Int64
    var expenseDelta: Int64
    var expenseChangeBPS: Int64?
    var averageDailyExpense: Int64
    var daysConsidered: Int
    var spendingIncomeRatioBPS: Int64?
    var topCategories: [InsiderCategoryTotalModel]
    var topExpenses: [InsiderExpenseRowModel]
    var estimated: Bool
    var travelContexts: [ReportTravelContextModel]? = nil
}

struct RecurringModel: Codable, Identifiable, Sendable {
    let id: String
    var name: String
    var walletID: String
    var categoryID: String?
    var type: String
    var amount: Int64
    var note: String?
    var frequency: String
    var interval: Int
    var nextRunAt: String
    var endsAt: String?
    var active: Bool
}

struct TravelEventModel: Codable, Identifiable, Sendable {
    let id: String
    var name: String
    var context: String?
    var startsOn: String?
    var endsOn: String?
    var walletID: String?
    var active: Bool
    var createdAt: String
    var updatedAt: String
    // Added by the server in migration 000061; absent from older servers and caches.
    var iconKey: String? = nil
    var completedAt: String? = nil
    var spentTotal: Int64? = nil
    var transactionCount: Int64? = nil

    var isCompleted: Bool { completedAt != nil }
    var glyph: String { TravelIcon.symbol(for: iconKey, fallback: active ? "airplane" : "mappin.and.ellipse") }
}

enum TravelIcon {
    static let options: [(key: String, symbol: String, label: String)] = [
        ("airplane", "airplane", "Máy bay"), ("car", "car.fill", "Xe"), ("beach", "beach.umbrella.fill", "Biển"),
        ("mountain", "mountain.2.fill", "Núi"), ("camping", "tent.fill", "Cắm trại"), ("hotel", "bed.double.fill", "Khách sạn"),
        ("food", "fork.knife", "Ăn uống"), ("ferry", "ferry.fill", "Tàu")
    ]
    static func symbol(for key: String?, fallback: String) -> String {
        options.first { $0.key == key }?.symbol ?? fallback
    }
}

/// Trip detail from GET /travel/events/{id}/transactions.
struct TravelLedgerModel: Codable, Sendable {
    var event: TravelEventModel
    var incomeTotal: Int64
    var expenseTotal: Int64
    var transactions: [TransactionModel]
}

actor TravelEventContextCache {
    static let shared = TravelEventContextCache()
    private var values: [String: [TravelEventModel]] = [:]

    func store(ownerID: String, events: [TravelEventModel]) {
        values[ownerID] = events
    }

    func events(ownerID: String) -> [TravelEventModel] {
        values[ownerID] ?? []
    }
}

enum TravelEventSelectionPolicy {
    static func active(_ events: [TravelEventModel]) -> [TravelEventModel] {
        events.filter { $0.active && !$0.isCompleted }
    }

    static func ended(_ events: [TravelEventModel]) -> [TravelEventModel] {
        events.filter { !$0.active && !$0.isCompleted }
    }

    static func completed(_ events: [TravelEventModel]) -> [TravelEventModel] {
        events.filter(\.isCompleted)
    }

    static func applies(_ event: TravelEventModel, walletID: String) -> Bool {
        event.walletID == nil || event.walletID == walletID
    }
}

struct ObligationModel: Codable, Identifiable, Equatable, Sendable {
    let id: String
    var ownerID: String?
    var direction: String
    var principalAmount: Int64
    var counterparty: String
    var dueOn: String
    var note: String?
    var version: Int64
    var archivedAt: String?
    var repaidAmount: Int64
    var remainingAmount: Int64
    var repaymentTransactionIDs: [String] = []

    enum CodingKeys: String, CodingKey {
        case id
        case ownerID
        case direction
        case principalAmount
        case counterparty
        case dueOn
        case note
        case version
        case archivedAt
        case repaidAmount
        case remainingAmount
        case repaymentTransactionIDs
    }

    init(
        id: String,
        ownerID: String?,
        direction: String,
        principalAmount: Int64,
        counterparty: String,
        dueOn: String,
        note: String?,
        version: Int64,
        archivedAt: String?,
        repaidAmount: Int64,
        remainingAmount: Int64,
        repaymentTransactionIDs: [String] = []
    ) {
        self.id = id
        self.ownerID = ownerID
        self.direction = direction
        self.principalAmount = principalAmount
        self.counterparty = counterparty
        self.dueOn = dueOn
        self.note = note
        self.version = version
        self.archivedAt = archivedAt
        self.repaidAmount = repaidAmount
        self.remainingAmount = remainingAmount
        self.repaymentTransactionIDs = repaymentTransactionIDs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        ownerID = try container.decodeIfPresent(String.self, forKey: .ownerID)
        direction = try container.decode(String.self, forKey: .direction)
        principalAmount = try container.decode(Int64.self, forKey: .principalAmount)
        counterparty = try container.decode(String.self, forKey: .counterparty)
        dueOn = try container.decode(String.self, forKey: .dueOn)
        note = try container.decodeIfPresent(String.self, forKey: .note)
        version = try container.decode(Int64.self, forKey: .version)
        archivedAt = try container.decodeIfPresent(String.self, forKey: .archivedAt)
        repaidAmount = try container.decode(Int64.self, forKey: .repaidAmount)
        remainingAmount = try container.decode(Int64.self, forKey: .remainingAmount)
        repaymentTransactionIDs = try container.decodeIfPresent([String].self, forKey: .repaymentTransactionIDs) ?? []
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encodeIfPresent(ownerID, forKey: .ownerID)
        try container.encode(direction, forKey: .direction)
        try container.encode(principalAmount, forKey: .principalAmount)
        try container.encode(counterparty, forKey: .counterparty)
        try container.encode(dueOn, forKey: .dueOn)
        try container.encodeIfPresent(note, forKey: .note)
        try container.encode(version, forKey: .version)
        try container.encodeIfPresent(archivedAt, forKey: .archivedAt)
        try container.encode(repaidAmount, forKey: .repaidAmount)
        try container.encode(remainingAmount, forKey: .remainingAmount)
        if !repaymentTransactionIDs.isEmpty {
            try container.encode(repaymentTransactionIDs, forKey: .repaymentTransactionIDs)
        }
    }
}

struct ObligationInputModel: Codable, Equatable, Sendable {
    var direction: String
    var principalAmount: Int64
    var counterparty: String
    var dueOn: String
    var note: String?
}

enum ObligationCreateIdentity {
    private struct CanonicalPayload: Codable {
        let ownerID: String
        let direction: String
        let principalAmount: Int64
        let counterparty: String
        let dueOn: String
        let note: String?
    }

    static func fingerprint(ownerID: String, input: ObligationInputModel) -> String {
        let payload = CanonicalPayload(
            ownerID: ownerID.trimmingCharacters(in: .whitespacesAndNewlines),
            direction: input.direction.trimmingCharacters(in: .whitespacesAndNewlines),
            principalAmount: input.principalAmount,
            counterparty: input.counterparty.trimmingCharacters(in: .whitespacesAndNewlines),
            dueOn: input.dueOn.trimmingCharacters(in: .whitespacesAndNewlines),
            note: input.note?.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        var encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = (try? encoder.encode(payload)) ?? Data()
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}

@MainActor
struct ObligationCreateIntentStore {
    static let shared = ObligationCreateIntentStore()
    private let fileURL: URL

    private struct PendingIntent: Codable, Equatable {
        let key: String
        let input: ObligationInputModel
    }

    init(fileURL: URL? = nil) {
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
                .appendingPathComponent("MyPocket", isDirectory: true)
            self.fileURL = directory.appendingPathComponent("obligation-create-intents.json")
        }
    }

    func prepare(ownerID: String, input: ObligationInputModel) -> String? {
        let input = normalized(input)
        var pending = load()
        if let existing = pending[ownerID] {
            guard existing.input == input else { return nil }
            return existing.key
        }
        let key = "obligation-" + UUID().uuidString
        pending[ownerID] = PendingIntent(key: key, input: input)
        return persist(pending) ? key : nil
    }

    func complete(ownerID: String, input: ObligationInputModel, key: String) {
        let input = normalized(input)
        var pending = load()
        guard pending[ownerID] == PendingIntent(key: key, input: input) else { return }
        pending.removeValue(forKey: ownerID)
        persist(pending)
    }

    private func load() -> [String: PendingIntent] {
        guard let data = try? Data(contentsOf: fileURL),
              let pending = try? JSONDecoder().decode([String: PendingIntent].self, from: data) else { return [:] }
        return pending
    }

    private func normalized(_ input: ObligationInputModel) -> ObligationInputModel {
        ObligationInputModel(
            direction: input.direction.trimmingCharacters(in: .whitespacesAndNewlines),
            principalAmount: input.principalAmount,
            counterparty: input.counterparty.trimmingCharacters(in: .whitespacesAndNewlines),
            dueOn: input.dueOn.trimmingCharacters(in: .whitespacesAndNewlines),
            note: input.note?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true
                ? nil
                : input.note?.trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }

    @discardableResult
    private func persist(_ pending: [String: PendingIntent]) -> Bool {
        guard let data = try? JSONEncoder().encode(pending) else { return false }
        do {
            try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: fileURL, options: .atomic)
            return true
        } catch {
            return false
        }
    }
}

struct ObligationUpdateInputModel: Codable, Sendable {
    var direction: String
    var principalAmount: Int64
    var counterparty: String
    var dueOn: String
    var note: String?
    var expectedVersion: Int64

    enum CodingKeys: String, CodingKey {
        case direction
        case principalAmount = "principal_amount"
        case counterparty
        case dueOn = "due_on"
        case note
        case expectedVersion = "expected_version"
    }
}

struct ObligationVersionInputModel: Codable, Sendable {
    var expectedVersion: Int64

    enum CodingKeys: String, CodingKey {
        case expectedVersion = "expected_version"
    }
}

struct PortfolioAssetModel: Codable, Identifiable, Sendable {
    let id: String
    var symbol: String
    var name: String
    /// Server-side optimistic version used by trade-correction preview/commit.
    /// Optional keeps older deployed summaries decodable; correction callers
    /// must refuse to commit when this value is unavailable.
    var version: Int64?
    var latestPrice: Int64?
    var latestPriceAt: String?
    /// Additive accumulated-assets metadata. Legacy portfolio responses omit
    /// these fields and continue to decode with an explicit unknown state.
    var unitLabel: String?
    var unitConfirmed: Bool?
    var priceMode: String?
    var latestPriceSource: String?
    var marketProductID: String?

    enum CodingKeys: String, CodingKey {
        case id
        case symbol
        case name
        case version
        case latestPrice
        case latestPriceAt
        case unitLabel
        case unitConfirmed
        case priceMode
        case latestPriceSource
        case marketProductID
    }

    var marketSourceName: String? { latestPriceSource }
}

struct PortfolioPositionModel: Codable, Identifiable, Sendable {
    var id: String { assetID }
    let assetID: String
    var symbol: String?
    var name: String?
    var quantity: String
    var costBasis: Int64
    var averageCost: Int64
    var realizedPnL: Int64
    var marketValue: Int64?
    var unrealizedPnL: Int64?
    var latestPrice: Int64?
    var unitLabel: String?
    var unitConfirmed: Bool?
    var priceSource: String?
    var priceAsOf: String?
    var priceStatus: String?

    enum CodingKeys: String, CodingKey {
        case assetID
        case symbol
        case name
        case quantity
        case costBasis
        case averageCost
        case realizedPnL
        case marketValue
        case unrealizedPnL
        case latestPrice
        case unitLabel
        case unitConfirmed
        case priceSource
        case priceAsOf
        case priceStatus
    }

    var marketSourceName: String? { priceSource }
    var marketPriceStatus: String? { priceStatus }
    var marketPriceObservedAt: String? { priceAsOf }
}

struct PortfolioSummaryModel: Codable, Sendable {
    var assets: [PortfolioAssetModel]
    var positions: [PortfolioPositionModel]
    var trades: [PortfolioTradeModel]
    var totalCostBasis: Int64
    var totalMarketValue: Int64?
    var totalUnrealizedPnL: Int64?
    var knownMarketValue: Int64?
    var unknownAssetCount: Int? = nil
    var staleAssetCount: Int? = nil

    enum CodingKeys: String, CodingKey {
        case assets
        case positions
        case trades
        case totalCostBasis
        case totalMarketValue
        case totalUnrealizedPnL
        case knownMarketValue
        case unknownAssetCount
        case staleAssetCount
    }
}

struct PortfolioAssetUnitModel: Codable, Identifiable, Sendable, Equatable {
    var id: String { code }
    var code: String
    var label: String
    var automaticPricing: Bool

    enum CodingKeys: String, CodingKey {
        case code
        case label
        case automaticPricing
    }
}

struct PortfolioAssetTypeModel: Codable, Identifiable, Sendable, Equatable {
    var id: String { code }
    var code: String
    var name: String
    var units: [PortfolioAssetUnitModel]
}

struct PortfolioMarketProductModel: Codable, Identifiable, Sendable, Equatable {
    let id: String
    var providerKey: String
    var externalProductID: String
    var name: String
    var kind: String
    var unit: String
    var currency: String
    var valuationSide: String
    var enabled: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case providerKey
        case externalProductID
        case name
        case kind
        case unit
        case currency
        case valuationSide
        case enabled
    }
}

struct PortfolioMarketCatalogModel: Codable, Sendable {
    var assetTypes: [PortfolioAssetTypeModel]
    var products: [PortfolioMarketProductModel]

    var units: [PortfolioAssetUnitModel] {
        assetTypes.first?.units ?? []
    }
}

struct PortfolioPriceSourceModel: Codable, Sendable {
    var expectedVersion: Int64
    var priceMode: String
    var productID: String?

    enum CodingKeys: String, CodingKey {
        case expectedVersion
        case priceMode
        case productID
    }
}

struct PortfolioAssetUnitConfirmationModel: Codable, Sendable {
    var expectedVersion: Int64
    var unitLabel: String

    enum CodingKeys: String, CodingKey {
        case expectedVersion
        case unitLabel
    }
}

struct CreditStatementModel: Codable, Sendable {
    var walletID: String
    var creditLimit: Int64
    var balance: Int64
    var availableCredit: Int64
    var amountDue: Int64
    var paymentStatus: String
    var paymentDueAt: String?
    var items: [TransactionModel]
}

struct JarItemModel: Codable, Identifiable, Sendable {
    var id: String { jarID }
    let jarID: String
    var name: String
    var allocationMode: String
    var allocationAmount: Int64?
    var allocationPercent: Double?
    var calculatedAllocation: Int64?
    var spent: Int64
    var active: Bool
    // Cumulative plan (JAR-12); optional so cached/older payloads still decode.
    var cumulativeAllocated: Int64?
    var cumulativeSpent: Int64?
    var remainingPlan: Int64?
    var allocationMonths: Int?
    var monthsInRange: Int?
    var firstConfigMonth: String?
    var monthVariance: Int64?
}

struct JarMonthSummaryModel: Codable, Sendable {
    var month: String
    var timezone: String
    var actualIncome: Int64
    var totalSpent: Int64
    var unassignedSpent: Int64
    var totalAllocated: Int64
    var totalAllocationPercent: Double
    var overIncome: Bool
    var overOneHundredPercent: Bool
    var jars: [JarIdentityModel]
    var items: [JarItemModel]
    var remainingPlanTotal: Int64?
    var unassignedCumulative: Int64?
    var walletsInTotalBalance: Int64?
    var planExceedsWalletsBy: Int64?
}

struct JarIdentityModel: Codable, Identifiable, Sendable {
    var id: String { jarID }
    let jarID: String
    var name: String
}

struct JarConfigInputModel: Codable, Sendable {
    var month: String
    var name: String
    var allocationMode: String
    var allocationAmount: Int64?
    var allocationPercent: Double?
}

struct JarConfigModel: Codable, Sendable {
    var month: String
    var jarID: String
    var name: String
    var allocationMode: String
    var allocationAmount: Int64?
    var allocationPercent: Double?
    var active: Bool
}

struct JarCumulativeMonthModel: Codable, Sendable {
    var month: String
    var name: String?
    var spent: Int64
    var calculatedAllocation: Int64?
    var allocationCovered: Bool
}

struct JarCumulativeSummaryModel: Codable, Sendable {
    var jarID: String
    var name: String
    var fromMonth: String
    var toMonth: String
    var totalSpent: Int64
    var totalAllocated: Int64
    var allocationMonths: Int
    var monthsInRange: Int
    var allocationVariance: Int64?
    var months: [JarCumulativeMonthModel]
}

struct ProfileModel: Codable, Sendable {
    var id: String
    var name: String
    var email: String
    var timezone: String
    var timezoneConfirmed: Bool
    var createdAt: String
}

struct APIKeyModel: Codable, Identifiable, Sendable {
    let id: String
    var name: String
    var scopes: [String]
    var expiresAt: String?
    var revokedAt: String?
    var lastUsedAt: String?
    var createdAt: String
}

struct APIKeyCreatedModel: Codable, Sendable {
    var id: String
    var name: String
    var scopes: [String]
    var expiresAt: String?
    var secret: String
}

enum APIKeySecretClipboard {
    /// Copies the exact one-time secret only in response to an explicit caller
    /// action. The injected writer keeps the policy deterministic in tests.
    @discardableResult
    static func copy(_ secret: String, write: (String) -> Void) -> Bool {
        guard !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        write(secret)
        return true
    }
}

/// Keeps one idempotency key and one timestamp per unanswered credit write, across closed
/// forms and app restarts, so pressing save again cannot create a second ledger event.
struct CreditSubmissionLedger {
    struct Submission: Codable, Equatable {
        let key: String
        let occurredAt: String
        let createdAt: Date
    }

    /// After this long the owner has had the statement to check; a new key and date are used.
    static let lifetime: TimeInterval = 24 * 60 * 60
    private static let storageKey = "mypocket.credit-submissions"
    let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    /// `intent` lists what the owner typed; only its digest is stored.
    func submission(for intent: [String], now: Date = Date()) -> Submission {
        var pending = load(now: now)
        let digest = Self.digest(intent)
        if let known = pending[digest] { return known }
        let created = Submission(key: UUID().uuidString, occurredAt: MPFormat.instantString(now), createdAt: now)
        pending[digest] = created
        save(pending)
        return created
    }

    /// Call after any definite answer: recorded, already recorded, or refused.
    func resolve(_ intent: [String], now: Date = Date()) {
        var pending = load(now: now)
        pending[Self.digest(intent)] = nil
        save(pending)
    }

    /// True when the server may have recorded the write although no usable answer arrived.
    static func isAmbiguous(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return true }
        switch api {
        case .transport, .decoding: return true
        default:
            guard let status = api.httpStatus else { return false }
            return status == 408 || status == 429 || status >= 500
        }
    }

    private func load(now: Date) -> [String: Submission] {
        guard let data = defaults.data(forKey: Self.storageKey),
              let stored = try? JSONDecoder().decode([String: Submission].self, from: data) else { return [:] }
        return stored.filter { now.timeIntervalSince($0.value.createdAt) < Self.lifetime }
    }

    private func save(_ pending: [String: Submission]) {
        defaults.set(try? JSONEncoder().encode(pending), forKey: Self.storageKey)
    }

    private static func digest(_ intent: [String]) -> String {
        let encoded = (try? JSONEncoder().encode(intent)) ?? Data()
        return SHA256.hash(data: encoded).map { String(format: "%02x", $0) }.joined()
    }
}
