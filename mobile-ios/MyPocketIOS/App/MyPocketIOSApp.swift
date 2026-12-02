import SwiftUI
import UIKit
import UserNotifications

@main
struct MyPocketIOSApp: App {
    @UIApplicationDelegateAdaptor(PortraitOnlyApplicationDelegate.self)
    private var applicationDelegate

    var body: some Scene {
        WindowGroup {
            AppRootView()
        }
    }
}

/// Keeps the finance app in portrait so compact cards, bottom navigation and
/// keyboard-driven forms cannot be re-laid out into an unsupported landscape
/// presentation. This is intentionally app-wide; individual routes do not
/// opt into a different orientation.
final class PortraitOnlyApplicationDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = PushNotificationCoordinator.shared
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushNotificationCoordinator.shared.received(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PushNotificationCoordinator.shared.registrationFailed(error)
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        .portrait
    }
}

@MainActor
final class PushNotificationCoordinator: NSObject, UNUserNotificationCenterDelegate, ObservableObject {
    static let shared = PushNotificationCoordinator()
    /// Set when the owner taps a push; AppRootView turns it into a navigation.
    @Published var tappedRoute: AppRoute?

    /// Only the fixed routes the server sends are accepted; anything else is ignored.
    nonisolated static func route(from userInfo: [AnyHashable: Any]) -> AppRoute? {
        guard let body = userInfo["mypocket"] as? [String: Any], let route = body["route"] as? String else { return nil }
        return route == "notifications" ? .notifications : nil
    }

    private let registrationIDKey = "mypocket.push.registration.id"
    private let installationIDKey = "mypocket.push.installation.id"
    private var api: FinanceAPI?
    private var pendingToken: String?

    func activate(api: FinanceAPI) async {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains(where: { $0.hasPrefix("-UITest") }) { return }
#endif
        self.api = api
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        var authorized = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        if settings.authorizationStatus == .notDetermined {
            authorized = (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true
        }
        guard authorized else { return }
        UIApplication.shared.registerForRemoteNotifications()
        if let pendingToken { await persist(token: pendingToken) }
    }

    func received(deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        pendingToken = token
        Task { await persist(token: token) }
    }

    func registrationFailed(_ error: Error) {
#if DEBUG
        print("[Push] APNs registration failed: \(error.localizedDescription)")
#endif
    }

    func revoke(api: FinanceAPI) async {
        if let id = UserDefaults.standard.string(forKey: registrationIDKey) {
            try? await api.revokePushToken(id: id)
        }
        UserDefaults.standard.removeObject(forKey: registrationIDKey)
        pendingToken = nil
        self.api = nil
        UIApplication.shared.unregisterForRemoteNotifications()
    }

    private func persist(token: String) async {
        guard let api else { return }
        let defaults = UserDefaults.standard
        let installationID: String
        if let existing = defaults.string(forKey: installationIDKey) {
            installationID = existing
        } else {
            installationID = UUID().uuidString
            defaults.set(installationID, forKey: installationIDKey)
        }
#if DEBUG
        let environment = "sandbox"
#else
        let environment = "production"
#endif
        do {
            let registration = try await api.registerPushToken(
                deviceID: installationID,
                deviceName: UIDevice.current.name,
                token: token,
                environment: environment,
                idempotencyKey: "push-\(installationID)-\(environment)"
            )
            defaults.set(registration.id, forKey: registrationIDKey)
        } catch {
#if DEBUG
            print("[Push] Token persistence failed: \(APIError.diagnosticDescription(error))")
#endif
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .badge]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let route = Self.route(from: response.notification.request.content.userInfo) else { return }
        await MainActor.run { PushNotificationCoordinator.shared.tappedRoute = route }
    }
}

/// Reminders are local notifications rebuilt from the synced ledger; the server only
/// stores the time. The text is generic because it shows on the lock screen.
enum TransactionReminderScheduler {
    struct Reminder: Equatable {
        let identifier: String
        let date: Date
    }

    static let prefix = "mypocket.transaction-reminder."
    /// iOS keeps at most 64 pending local notifications per app.
    static let limit = 60

    static func plan(rows: [TransactionModel], now: Date) -> [Reminder] {
        rows.compactMap { row -> Reminder? in
            guard let raw = row.remindAt, let date = MPFormat.parseInstant(raw), date > now else { return nil }
            return Reminder(identifier: prefix + row.id, date: date)
        }
        .sorted { ($0.date, $0.identifier) < ($1.date, $1.identifier) }
        .prefix(limit)
        .map { $0 }
    }

    static func suggestedDate(now: Date, timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let day = calendar.date(byAdding: .day, value: 7, to: now) ?? now
        return calendar.date(bySettingHour: 8, minute: 0, second: 0, of: day) ?? day
    }

    static func label(for date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "vi_VN")
        formatter.timeZone = timeZone
        formatter.dateFormat = "HH:mm, dd/MM/yyyy"
        return formatter.string(from: date)
    }

    private static var isUITest: Bool {
#if DEBUG
        ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("-UITest") }
#else
        false
#endif
    }

    static func requestPermission() async {
        guard !isUITest else { return }
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }

    /// Replaces this app's pending reminders with the ones the ledger asks for.
    static func reconcile(rows: [TransactionModel], now: Date = Date()) async {
        guard !isUITest else { return }
        let center = UNUserNotificationCenter.current()
        await cancelAll()
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional else { return }
        for reminder in plan(rows: rows, now: now) {
            let content = UNMutableNotificationContent()
            content.title = "MyPocket"
            content.body = "Bạn có một nhắc nhở giao dịch."
            content.sound = .default
            let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: reminder.date)
            try? await center.add(UNNotificationRequest(identifier: reminder.identifier, content: content,
                                                        trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)))
        }
    }

    /// Also used at sign-out so one account's reminders never fire for the next.
    static func cancelAll() async {
        let center = UNUserNotificationCenter.current()
        let ours = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: ours)
    }
}
