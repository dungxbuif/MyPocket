import SwiftUI

enum MoreDestination: String, CaseIterable, Identifiable, Hashable {
    // Keep account near the top of the menu. The shell owns a persistent
    // bottom tab bar, so placing it last makes its hit target overlap that
    // bar on compact phones.
    case wallets, budgets, reports, categories, jars, months, recurring, travel, obligations, portfolio, credit, aiEntry, account, feedback, notifications, bankImports, assistant, settings

    var id: String { rawValue }
    var title: String {
        switch self {
        case .wallets: return "Ví của tôi"
        case .budgets: return "Ngân sách"
        case .reports: return "Báo cáo"
        case .categories: return "Danh mục"
        case .jars: return "Hũ chi tiêu"
        case .months: return "Tháng"
        case .recurring: return "Giao dịch định kỳ"
        case .travel: return "Chế độ du lịch"
        case .obligations: return "Sổ nợ"
        case .portfolio: return "Tài sản tích lũy"
        case .credit: return "Sổ tín dụng"
        case .notifications: return "Thông báo"
        case .bankImports: return "Thông báo ngân hàng"
        case .assistant: return "Trợ lý tài chính"
        case .aiEntry: return "Nhập giao dịch bằng AI"
        case .feedback: return "Phản hồi & nhật ký thay đổi"
        case .account: return "Tài khoản"
        case .settings: return "Cài đặt"
        }
    }

    var icon: String {
        switch self {
        case .wallets: return MPReferenceIcon.wallet
        case .budgets: return MPIconCatalog.assetName(for: .savings)
        case .reports: return MPIconCatalog.assetName(for: .report)
        case .categories: return MPIconCatalog.assetName(for: .tag)
        case .jars: return MPIconCatalog.assetName(for: .group)
        case .months: return MPReferenceIcon.months
        case .recurring: return MPReferenceIcon.recurring
        case .travel: return MPIconCatalog.assetName(for: .travel)
        case .obligations: return MPIconCatalog.assetName(for: .debt)
        case .portfolio: return MPIconCatalog.assetName(for: .investment)
        case .credit: return MPIconCatalog.assetName(for: .credit)
        case .notifications: return MPIconCatalog.assetName(for: .bell)
        case .bankImports: return MPIconCatalog.assetName(for: .income)
        case .assistant: return MPIconCatalog.assetName(for: .assistant)
        case .aiEntry: return MPIconCatalog.assetName(for: .ledger)
        case .feedback: return MPReferenceIcon.feedback
        case .account: return MPReferenceIcon.account
        case .settings: return MPReferenceIcon.account
        }
    }
}

/// Reference account navigation contract. The More route uses one named
/// grouped surface per section; feature destinations remain unchanged so deep
/// links and owner-scoped secondary routes keep their existing behavior.
enum MoreReferencePresentation {
    struct Section: Identifiable, Equatable {
        let title: String
        let items: [MoreDestination]
        var id: String { title }
    }

    static let sections: [Section] = [
        // Shared features follow the reference app's order; MyPocket's own features come after them.
        Section(title: "Ví", items: [.wallets, .categories]),
        Section(title: "Ghi giao dịch thông minh", items: [.aiEntry, .bankImports]),
        Section(title: "Định kì", items: [.recurring]),
        Section(title: "Tiện ích", items: [.obligations, .travel]),
        Section(title: "Riêng của MyPocket", items: [.jars, .months, .portfolio, .credit, .assistant]),
        Section(title: "Hỗ trợ", items: [.settings, .feedback])
    ]

    static let surfaceStyle: MPSurfaceCardStyle = .grouped
    static let rowSpacing: CGFloat = 0
    static let sectionSpacing: CGFloat = 6
    static let profileBadgeTitle = "TÀI KHOẢN MYPOCKET"
    static let profileAccessibilityIdentifier = "more-profile-account"
    static let logoutAccessibilityIdentifier = "more-logout"
}

struct MoreView: View {
    let api: FinanceAPI
    @ObservedObject var auth: AuthViewModel
    let masked: Bool
    let onOpenTransactions: (String?) -> Void
    let onOpenAIEntry: () -> Void
    let onOpenAssistant: (String) -> Void
    let requestedWalletID: String?
    @Binding private var requestedDestination: MoreDestination?
    @State private var navigationPath: [MoreDestination] = []

    init(
        api: FinanceAPI,
        auth: AuthViewModel,
        masked: Bool = false,
        requestedDestination: Binding<MoreDestination?> = .constant(nil),
        requestedWalletID: String? = nil,
        onOpenTransactions: @escaping (String?) -> Void = { _ in },
        onOpenAIEntry: @escaping () -> Void = {},
        onOpenAssistant: @escaping (String) -> Void = { _ in }
    ) {
        self.api = api
        self.auth = auth
        self.masked = masked
        self.onOpenTransactions = onOpenTransactions
        self.onOpenAIEntry = onOpenAIEntry
        self.onOpenAssistant = onOpenAssistant
        self.requestedWalletID = requestedWalletID
        _requestedDestination = requestedDestination
    }

    var body: some View {
        NavigationStack(path: $navigationPath) {
            ScrollView {
                VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                    MPCenteredScreenHeader(
                        title: "Mở rộng",
                        accessibilityIdentifier: "screen-title-Thêm",
                        trailing: {
                            MPHeaderSupportButton {
                                navigationPath = [.feedback]
                            }
                        }
                    )
                    MPProfileCard(
                        name: accountName,
                        email: accountEmail,
                        badgeTitle: MoreReferencePresentation.profileBadgeTitle,
                        accountSubtitle: "Hồ sơ tài khoản",
                        accessibilityIdentifier: MoreReferencePresentation.profileAccessibilityIdentifier
                    ) {
                        navigationPath = [.account]
                    }
                    ForEach(MoreReferencePresentation.sections) { section in
                        VStack(alignment: .leading, spacing: MPMetrics.rowSpacing) {
                            MPSurfaceCard(style: MoreReferencePresentation.surfaceStyle) {
                                VStack(alignment: .leading, spacing: MoreReferencePresentation.rowSpacing) {
                                    ForEach(Array(section.items.enumerated()), id: \.element) { index, item in
                                        if index > 0 { MPInsetDivider() }
                                        MPGroupedRow {
                                            MPMenuRow(
                                                title: item.title,
                                                systemName: item.icon,
                                                accessibilityIdentifier: "more-destination-\(item.id)"
                                            ) {
                                                if item == .assistant {
                                                    onOpenAssistant("")
                                                } else {
                                                    navigationPath = [item]
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    MPButton("Đăng xuất", style: .destructive, isLoading: auth.isBusy) { Task { await auth.logout() } }
                        .accessibilityIdentifier(MoreReferencePresentation.logoutAccessibilityIdentifier)
                    if let message = auth.errorMessage { MPStatusMessage(text: message, tone: .danger) }
                }
                .padding(MPMetrics.pagePadding)
            }
            .background(MPColor.canvas.ignoresSafeArea())
            .navigationDestination(for: MoreDestination.self) { destination in
                SecondaryScreen(
                    destination: destination,
                    api: api,
                    auth: auth,
                    masked: masked,
                    initialWalletID: requestedWalletID,
                    onOpenJars: {
                        navigationPath = [.jars]
                    },
                    onOpenTransactions: { walletID in
                        navigationPath.removeAll()
                        requestedDestination = nil
                        onOpenTransactions(walletID)
                    },
                    onOpenAIEntry: onOpenAIEntry,
                    onOpenAssistant: onOpenAssistant
                ) {
                    closeDestination()
                }
            }
            .toolbar(.hidden, for: .navigationBar)
        }
        .onAppear {
            if let requestedDestination, navigationPath.last != requestedDestination {
                navigationPath = [requestedDestination]
            }
        }
        .onChange(of: requestedDestination) { _, destination in
            if let destination, navigationPath.last != destination {
                navigationPath = [destination]
            } else if destination == nil {
                if !navigationPath.isEmpty { navigationPath.removeAll() }
            }
        }
        .onChange(of: navigationPath) { _, path in
            let destination = path.last
            if requestedDestination != destination {
                requestedDestination = destination
            }
        }
    }

    private var accountName: String {
        if case .authenticated(let session) = auth.phase, let name = session.user.name, !name.isEmpty { return name }
        return "Tài khoản MyPocket"
    }

    private var accountEmail: String {
        if case .authenticated(let session) = auth.phase { return session.user.email ?? "" }
        return ""
    }

    private func closeDestination() {
        navigationPath.removeAll()
        requestedDestination = nil
    }
}

struct SecondaryScreen: View {
    @State private var interactiveBackBlocked = false
    let destination: MoreDestination
    let api: FinanceAPI
    @ObservedObject var auth: AuthViewModel
    let masked: Bool
    let initialWalletID: String?
    let onOpenJars: () -> Void
    let onOpenTransactions: (String?) -> Void
    let onOpenAIEntry: () -> Void
    let onOpenAssistant: (String) -> Void
    let onBack: () -> Void

    var body: some View {
        Group {
            switch destination {
            case .wallets:
                WalletsView(
                    api: api,
                    ownerID: assistantOwnerID,
                    snapshotCache: auth.financialCache,
                    initialWalletID: initialWalletID,
                    onSelectWallet: { onOpenTransactions($0) },
                    onBack: onBack,
                    onAIEntry: onOpenAIEntry
                )
            case .budgets: BudgetsView(api: api, onBack: onBack, masked: masked, ownerID: assistantOwnerID)
            case .reports: MonthlyReportsView(api: api, onBack: onBack, masked: masked, ownerID: assistantOwnerID, onChatHandoff: onOpenAssistant)
            case .categories: CategoriesView(api: api, onBack: onBack)
            case .jars: JarsView(api: api, onBack: onBack, masked: masked)
            case .months: MonthsView(api: api, onBack: onBack, onOpenJars: onOpenJars, masked: masked)
            case .recurring: RecurringView(api: api, onBack: onBack)
            case .travel: TravelView(api: api, ownerID: assistantOwnerID, snapshotCache: auth.financialCache, onBack: onBack)
            case .obligations: ObligationsView(api: api, onBack: onBack)
            case .portfolio: PortfolioView(api: api, onBack: onBack)
            case .credit: CreditView(api: api, onBack: onBack)
            case .notifications: NotificationsView(api: api, onBack: onBack, timeZone: accountTimeZone)
            case .settings: SettingsView(api: api, onBack: onBack)
            case .bankImports: BankNotificationImportsView(api: api, auth: auth, onBack: onBack, ownerID: assistantOwnerID)
            case .assistant: AssistantView(api: api, onBack: onBack, ownerID: assistantOwnerID, masked: masked)
            case .aiEntry: AIEntryView(api: api, onBack: onBack)
            case .feedback: FeedbackView(api: api, onBack: onBack)
            case .account: AccountView(auth: auth, onBack: onBack)
            }
        }
        // Each secondary screen owns its own scroll position. Without an
        // explicit identity SwiftUI may reuse the previous route's offset,
        // hiding the header/back action after navigating from a long screen.
        .id(destination.id)
        // Secondary routes own the Stitch/web reference back capsule. Do not
        // render a second native navigation bar back button above it.
        .navigationBarBackButtonHidden(true)
        .onPreferenceChange(MPInteractiveBackBlockedKey.self) { interactiveBackBlocked = $0 }
        .background { MPInteractiveBack(isBlocked: interactiveBackBlocked) }
    }

    private var assistantOwnerID: String {
        if case .authenticated(let session) = auth.phase { return session.user.id }
        return "unknown"
    }

    private var accountTimeZone: TimeZone {
        if case .authenticated(let session) = auth.phase {
            return TimeZone(identifier: session.user.timezone ?? "") ?? .current
        }
        return .current
    }
}

struct BankNotificationImportsView: View {
    let api: FinanceAPI
    @ObservedObject var auth: AuthViewModel
    let onBack: () -> Void
    let ownerID: String
    @State private var imports: [BankNotificationImportModel] = []
    @State private var wallets: [WalletModel] = []
    @State private var categories: [CategoryModel] = []
    @State private var selectedWallets: [String: String] = [:]
    @State private var selectedCategories: [String: String] = [:]
    @State private var loading = false
    @State private var busyID: String?
    @State private var errorMessage: String?
    @State private var authority: BankNotificationDeviceAuthorityModel?
    @State private var authorityBusy = false
    private let authorityStore = BankNotificationImportAuthorityStore()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MPMetrics.sectionSpacing) {
                MPScreenHeader(title: "Thông báo ngân hàng", leading: { MPIconButton(systemName: "chevron.left", label: "Quay lại", action: onBack) }, trailing: { MPIconButton(systemName: "arrow.clockwise", label: "Tải lại", action: { Task { await load() } }) })
                if loading && imports.isEmpty {
                    ProgressView().frame(maxWidth: .infinity)
                } else if imports.isEmpty {
                    MPEmptyView(title: "Chưa có thông báo ngân hàng", detail: "Chạy phím tắt Apple để gửi thông báo vào MyPocket.")
                } else {
                    ForEach(imports) { item in
                        importCard(item)
                    }
                }
                authorityCard
                if let errorMessage {
                    MPStatusMessage(text: errorMessage, tone: .danger)
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .task { await load() }
    }

    private var authorityCard: some View {
        MPSurfaceCard(style: .grouped) {
            VStack(alignment: .leading, spacing: 10) {
                MPText("Nhập nền từ thông báo", style: .title)
                MPText(
                    authority == nil
                        ? "Cấp quyền riêng cho phím tắt chạy sau lần mở khóa đầu tiên. Quyền này chỉ được phép gửi thông báo ngân hàng và có thể thu hồi bất cứ lúc nào."
                        : "Phím tắt đã được cấp quyền nhập nền. Không chia sẻ shortcut hoặc secret của thiết bị.",
                    style: .secondary
                )
                if let authority {
                    MPText("Hết hạn: \(authority.expiresAt ?? "không xác định")", style: .secondary)
                    MPButton("Thu hồi quyền nhập nền", style: .secondary, isLoading: authorityBusy, isDisabled: authorityBusy, fullWidth: false) {
                        Task { await revokeAuthority(authority) }
                    }
                    .accessibilityIdentifier("bank-import-revoke-authority")
                } else {
                    MPButton("Bật quyền nhập nền", style: .primary, isLoading: authorityBusy, isDisabled: authorityBusy, fullWidth: false) {
                        Task { await enableAuthority() }
                    }
                    .accessibilityIdentifier("bank-import-enable-authority")
                }
            }
        }
    }

    @ViewBuilder
    private func importCard(_ item: BankNotificationImportModel) -> some View {
        MPSurfaceCard(style: .grouped) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    MPText(item.sourceApplication, style: .title)
                    Spacer()
                    MPText(statusTitle(item.status), style: .secondary)
                }
                MPText(item.amount.map { "\($0) ₫ · \(item.type == "income" ? "Thu" : "Chi")" } ?? "Chưa đọc được số tiền", style: .body)
                if item.status == "pending_review" {
                    MPWalletField(title: "Ví", wallets: wallets.filter { $0.type != "credit" }, selectionID: walletBinding(for: item), isInGroup: true)
                    MPOptionSelector(
                        title: "Danh mục",
                        options: categories.filter { $0.kind == (item.type ?? "expense") && $0.isActive != false }.map { MPSelectionOption(id: $0.id, label: $0.name) },
                        selectionID: categoryBinding(for: item),
                        emptyLabel: "Chọn danh mục",
                        iconName: "tag"
                    )
                    HStack {
                        MPButton("Duyệt", style: .primary, isLoading: busyID == item.id, isDisabled: busyID != nil || walletBinding(for: item).wrappedValue.isEmpty || categoryBinding(for: item).wrappedValue.isEmpty, fullWidth: false) {
                            Task { await approve(item) }
                        }
                        MPButton("Bỏ qua", style: .secondary, isLoading: busyID == item.id, isDisabled: busyID != nil, fullWidth: false) {
                            Task { await reject(item) }
                        }
                    }
                }
            }
        }
    }

    private func walletBinding(for item: BankNotificationImportModel) -> Binding<String> {
        Binding(get: { selectedWallets[item.id] ?? item.walletID ?? "" }, set: { selectedWallets[item.id] = $0 })
    }

    private func categoryBinding(for item: BankNotificationImportModel) -> Binding<String> {
        Binding(get: { selectedCategories[item.id] ?? item.categoryID ?? "" }, set: { selectedCategories[item.id] = $0 })
    }

    private func statusTitle(_ status: String) -> String {
        switch status {
        case "committed": return "Đã ghi"
        case "duplicate": return "Trùng"
        case "rejected": return "Đã bỏ qua"
        default: return "Chờ duyệt"
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        authority = authorityStore.load(ownerID: ownerID)
        if imports.isEmpty {
            await APIClient.paintFromDevice {
                imports = try await api.bankNotificationImports()
                wallets = try await api.wallets()
                categories = try await api.categories()
            }
        }
        do {
            async let importRows = api.bankNotificationImports()
            async let walletRows = api.wallets()
            async let categoryRows = api.categories()
            imports = try await importRows
            wallets = try await walletRows
            categories = try await categoryRows
            errorMessage = nil
        } catch {
            errorMessage = "Không tải được thông báo ngân hàng."
        }
    }

    private func enableAuthority() async {
        authorityBusy = true
        defer { authorityBusy = false }
        do {
            let lifecycleID = auth.authorityLifecycleID
            guard activeOwnerID == ownerID else { return }
            let issued = try await api.createBankNotificationDeviceAuthority(expectedOwnerID: ownerID)
            guard activeOwnerID == ownerID, auth.authorityLifecycleID == lifecycleID else { return }
            try authorityStore.save(issued, ownerID: ownerID)
            authority = issued
            errorMessage = nil
        } catch {
            errorMessage = "Không thể bật quyền nhập nền. Vui lòng thử lại khi đang đăng nhập."
        }
    }

    private func revokeAuthority(_ value: BankNotificationDeviceAuthorityModel) async {
        authorityBusy = true
        defer { authorityBusy = false }
        do {
            guard activeOwnerID == ownerID else { return }
            do {
                try await api.revokeBankNotificationDeviceAuthority(id: value.id, expectedOwnerID: ownerID)
            } catch APIError.http(status: 404) {
                // The server may have completed a prior revoke even when the
                // response was lost.
            } catch APIError.problem(let problem) where problem.status == 404 {
                // The server may have completed a prior revoke even when the
                // response was lost. Treat an already-missing authority as
                // successful cleanup of this matching local record.
            }
            authorityStore.clear(matchingAuthorityID: value.id)
            if authority?.id == value.id { authority = nil }
            errorMessage = nil
        } catch {
            errorMessage = "Không thể thu hồi quyền nhập nền. Vui lòng thử lại."
        }
    }

    private var activeOwnerID: String? {
        guard !auth.isBusy else { return nil }
        switch auth.phase {
        case .authenticated(let session), .locked(let session): return session.user.id
        default: return nil
        }
    }

    private func approve(_ item: BankNotificationImportModel) async {
        busyID = item.id
        defer { busyID = nil }
        do {
            _ = try await api.approveBankNotificationImport(id: item.id, walletID: walletBinding(for: item).wrappedValue, categoryID: categoryBinding(for: item).wrappedValue, idempotencyKey: UUID().uuidString)
            await load()
        } catch {
            errorMessage = "Không duyệt được giao dịch này."
        }
    }

    private func reject(_ item: BankNotificationImportModel) async {
        busyID = item.id
        defer { busyID = nil }
        do {
            _ = try await api.rejectBankNotificationImport(id: item.id)
            await load()
        } catch {
            errorMessage = "Không bỏ qua được thông báo này."
        }
    }
}
