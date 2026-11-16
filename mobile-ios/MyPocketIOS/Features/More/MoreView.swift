import SwiftUI

enum MoreDestination: String, CaseIterable, Identifiable, Hashable {
    // Keep account near the top of the menu. The shell owns a persistent
    // bottom tab bar, so placing it last makes its hit target overlap that
    // bar on compact phones.
    case wallets, budgets, reports, categories, jars, months, recurring, travel, obligations, portfolio, credit, aiEntry, account, feedback, notifications, assistant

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
        case .assistant: return "Trợ lý tài chính"
        case .aiEntry: return "Nhập giao dịch bằng AI"
        case .feedback: return "Phản hồi & nhật ký thay đổi"
        case .account: return "Tài khoản"
        }
    }

    var icon: String {
        switch self {
        case .wallets: return MPReferenceIcon.wallet
        case .budgets: return MPIconCatalog.assetName(for: .savings)
        case .reports: return MPIconCatalog.assetName(for: .report)
        case .categories: return MPIconCatalog.assetName(for: .tag)
        case .jars: return MPIconCatalog.assetName(for: .group)
        case .months: return "calendar"
        case .recurring: return MPReferenceIcon.recurring
        case .travel: return MPIconCatalog.assetName(for: .travel)
        case .obligations: return "person.crop.circle.badge.dollar"
        case .portfolio: return MPIconCatalog.assetName(for: .investment)
        case .credit: return MPIconCatalog.assetName(for: .credit)
        case .notifications: return MPIconCatalog.assetName(for: .bell)
        case .assistant: return MPIconCatalog.assetName(for: .assistant)
        case .aiEntry: return MPIconCatalog.assetName(for: .ledger)
        case .feedback: return MPReferenceIcon.feedback
        case .account: return MPReferenceIcon.account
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
        Section(title: "Phản hồi", items: [.feedback]),
        Section(title: "Tài sản", items: [.wallets, .credit, .portfolio]),
        Section(title: "Kế hoạch", items: [.budgets, .jars, .months]),
        Section(title: "Giao dịch", items: [.categories, .recurring, .travel, .obligations, .reports]),
        Section(title: "Trợ lý", items: [.assistant, .aiEntry])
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
                            MPText(section.title, style: .secondary)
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
