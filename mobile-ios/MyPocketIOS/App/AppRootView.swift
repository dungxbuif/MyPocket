import SwiftUI

struct AppRootView: View {
    @StateObject private var auth: AuthViewModel
    @StateObject private var routeCoordinator: AppRouteCoordinator
    @StateObject private var backgroundWrites = MPBackgroundWriteCenter()
    @State private var activeRoute: AppRoute?
    @Environment(\.scenePhase) private var scenePhase

    init(auth: AuthViewModel = AuthViewModel()) {
        _auth = StateObject(wrappedValue: auth)
        _routeCoordinator = StateObject(wrappedValue: AppRouteCoordinator())
    }

    var body: some View {
        ZStack {
            MPColor.canvas.ignoresSafeArea()
            Group {
                switch auth.phase {
                case .checking:
                    MPLoadingView(label: "Đang kiểm tra phiên...")
                case .unauthenticated:
                    AuthView(model: auth)
                case .locked:
                    BiometricUnlockView(model: auth)
                case .authenticated:
                    MainTabView(auth: auth, externalRoute: activeRoute)
                }
            }
        }
        .font(MPFont.body)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .task { await auth.restore() }
        .onOpenURL { url in
            guard let route = AppRouteParser.parse(url) else { return }
            routeCoordinator.receive(route)
            activeRoute = routeCoordinator.consumeIfAuthenticated(auth.phase)
        }
        .onReceive(PushNotificationCoordinator.shared.$tappedRoute.compactMap { $0 }) { route in
            routeCoordinator.receive(route)
            activeRoute = routeCoordinator.consumeIfAuthenticated(auth.phase)
            PushNotificationCoordinator.shared.tappedRoute = nil
        }
        .onChange(of: auth.phase) { previousPhase, phase in
            switch phase {
            case .authenticated:
                activeRoute = routeCoordinator.consumeIfAuthenticated(phase)
            case .checking, .locked, .unauthenticated:
                // A consumed route must not be replayed after logout or a new
                // login; only a fresh URL may create a new pending route.
                if case .authenticated = previousPhase {
                    routeCoordinator.discardPendingRoute()
                }
                if case .locked = previousPhase {
                    routeCoordinator.discardPendingRoute()
                }
                activeRoute = nil
            }
        }
        .environmentObject(routeCoordinator)
        .environment(\.mpFinancialQueue, auth.financialQueue)
        .environment(\.mpBackgroundWrites, backgroundWrites)
        .task(id: FinancialQueueLifecycle(ownerID: authenticatedOwnerID, foreground: scenePhase == .active)) {
            try? await auth.financialQueue?.updateLifecycle(ownerID: authenticatedOwnerID, isForeground: scenePhase == .active)
            if scenePhase == .active { await auth.financialQueue?.refreshCapabilities() }
        }
        .task(id: authenticatedOwnerID) {
            guard authenticatedOwnerID != nil else { return }
            await PushNotificationCoordinator.shared.activate(api: auth.financeAPI)
        }
    }

    private var authenticatedOwnerID: String? {
        if case .authenticated(let session) = auth.phase { return session.user.id }
        return nil
    }
}

private struct FinancialQueueLifecycle: Hashable {
    let ownerID: String?
    let foreground: Bool
}

#Preview {
    AppRootView()
}
