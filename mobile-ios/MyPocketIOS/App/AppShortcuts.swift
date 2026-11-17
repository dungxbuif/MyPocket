import AppIntents
import CryptoKit
import Foundation
import Security
import UIKit

struct OpenAITransactionEntryIntent: AppIntent {
    static let title: LocalizedStringResource = "Ghi giao dịch bằng AI"
    static let description = IntentDescription("Mở màn hình AI để nhập và duyệt giao dịch.")
    nonisolated(unsafe) static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        guard let url = URL(string: "mypocket://app/ai-entry"), await UIApplication.shared.open(url) else {
            throw OpenAITransactionEntryIntentError.cannotOpenApp
        }
        return .result()
    }
}

private enum OpenAITransactionEntryIntentError: LocalizedError {
    case cannotOpenApp

    var errorDescription: String? {
        "Không thể mở màn hình ghi giao dịch bằng AI. Hãy mở MyPocket rồi thử lại."
    }
}

enum BankNotificationImportIdentity {
    /// A notification retry must reuse the same request/idempotency identity.
    /// The server still owns canonical parsing and duplicate classification;
    /// this only prevents a lost response from becoming a new request.
    static func requestID(sourceApplication: String, accountIdentifier: String?, notificationText: String) -> String {
        let canonical = [
            sourceApplication.trimmingCharacters(in: .whitespacesAndNewlines),
            (accountIdentifier ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            notificationText.trimmingCharacters(in: .whitespacesAndNewlines),
        ].joined(separator: "\u{0}")
        let digest = SHA256.hash(data: Data(canonical.utf8))
        return "shortcut-" + digest.map { String(format: "%02x", $0) }.joined()
    }
}

enum BankNotificationShortcutAccountGuard {
    static func sessionOwnerMatches(expectedOwnerID: String?, currentOwnerID: String?) -> Bool {
        expectedOwnerID == currentOwnerID
    }
}

/// Stores only the one-time secret for the owner-approved, ingestion-only
/// authority. The item is device-bound and available after the first unlock so
/// a supported background Shortcut can run without exporting credentials.
final class BankNotificationImportAuthorityStore: @unchecked Sendable {
    private static let lock = NSRecursiveLock()
    private let service: String
    private let account: String

    init(service: String = "com.mypocket.ios", account: String = "bank-notification-device-authority") {
        self.service = service
        self.account = account
    }

    func load(ownerID: String? = nil, now: Date = Date()) -> BankNotificationDeviceAuthorityModel? {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return loadUnsafe(ownerID: ownerID, now: now)?.authority
    }

    func storedOwnerID(now: Date = Date()) -> String? {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return loadUnsafe(ownerID: nil, now: now)?.ownerID
    }

    func clear(matchingAuthorityID id: String) {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        guard let stored = loadUnsafe(ownerID: nil, now: Date()), stored.authority.id == id else { return }
        deleteUnsafe()
    }

    private func loadUnsafe(ownerID: String?, now: Date) -> StoredAuthority? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let stored = try? JSONDecoder.mypocket.decode(StoredAuthority.self, from: data),
              stored.authority.secret.hasPrefix("mpa_") else { return nil }
        if let ownerID, stored.ownerID != ownerID { return nil }
        if let expiresAt = stored.authority.expiresAt,
           let expiry = parseISO8601Date(expiresAt),
           expiry <= now {
            deleteUnsafe()
            return nil
        }
        return stored
    }

    private func parseISO8601Date(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    func save(_ value: BankNotificationDeviceAuthorityModel, ownerID: String) throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let payload = try JSONEncoder.mypocket.encode(StoredAuthority(ownerID: ownerID, authority: value))
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [kSecValueData as String: payload]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            item[kSecValueData as String] = payload
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(item as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw KeychainError.status(addStatus) }
        } else if status != errSecSuccess {
            throw KeychainError.status(status)
        }
    }

    func clear() {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        deleteUnsafe()
    }

    private func deleteUnsafe() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }

    private struct StoredAuthority: Codable, Sendable {
        let ownerID: String
        let authority: BankNotificationDeviceAuthorityModel
    }
}

/// Review-first Apple Shortcut action for bank notification payloads.
/// Credentials remain in the signed-in app session, never in the shortcut.
struct ImportBankNotificationIntent: AppIntent {
    static let title: LocalizedStringResource = "Nhập giao dịch từ thông báo ngân hàng"
    static let description = IntentDescription("Gửi thông báo ngân hàng vào MyPocket để phân tích và duyệt.")
    nonisolated(unsafe) static var openAppWhenRun: Bool = false

    @Parameter(title: "Ứng dụng ngân hàng") var sourceApplication: String
    @Parameter(title: "Nội dung thông báo") var notificationText: String
    @Parameter(title: "Mã tài khoản") var accountIdentifier: String?

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let requestID = BankNotificationImportIdentity.requestID(sourceApplication: sourceApplication, accountIdentifier: accountIdentifier, notificationText: notificationText)
        let input = BankNotificationImportInputModel(requestID: requestID, sourceApplication: sourceApplication, accountIdentifier: accountIdentifier, notificationText: notificationText)
        let authorityStore = BankNotificationImportAuthorityStore()
        let signedInOwnerID = KeychainSessionStore().load()?.user.id
        let authority = authorityStore.load(ownerID: signedInOwnerID)
        guard authority != nil || signedInOwnerID != nil else {
            return .result(dialog: IntentDialog(stringLiteral: "Hãy mở MyPocket và đăng nhập trước khi chạy phím tắt này."))
        }
        do {
            let auth: APIAuth = authority.map { .apiKey($0.secret) } ?? .session
            let result = try await FinanceAPI().submitBankNotificationImport(
                input,
                idempotencyKey: requestID,
                auth: auth,
                expectedOwnerID: authority == nil ? signedInOwnerID : nil,
                expectedSessionOwnerID: authority == nil ? nil : signedInOwnerID
            )
            let currentSignedInOwnerID = KeychainSessionStore().load()?.user.id
            guard BankNotificationShortcutAccountGuard.sessionOwnerMatches(
                expectedOwnerID: signedInOwnerID,
                currentOwnerID: currentSignedInOwnerID
            ) else {
                return .result(dialog: IntentDialog(stringLiteral: "Tài khoản đã thay đổi trong lúc gửi. Hãy chạy lại phím tắt."))
            }
            if let authority, authorityStore.load(ownerID: signedInOwnerID)?.id != authority.id {
                return .result(dialog: IntentDialog(stringLiteral: "Quyền nhập nền đã thay đổi. Hãy chạy lại phím tắt sau khi mở MyPocket."))
            }
            let message: String
            switch result.status {
            case "committed": message = "Đã ghi giao dịch từ thông báo ngân hàng."
            case "duplicate": message = "Thông báo giống một giao dịch đã ghi; MyPocket giữ lại để kiểm tra trùng."
            default: message = "Đã nhận thông báo. Hãy duyệt trong MyPocket trước khi ghi sổ."
            }
            return .result(dialog: IntentDialog(stringLiteral: message))
        } catch APIError.missingSession, APIError.unauthorized {
            if let authority { authorityStore.clear(matchingAuthorityID: authority.id) }
            return .result(dialog: IntentDialog(stringLiteral: "Hãy mở MyPocket và đăng nhập trước khi chạy phím tắt này."))
        } catch let APIError.problem(problem) where authority != nil && (problem.status == 401 || problem.status == 403) {
            if let authority { authorityStore.clear(matchingAuthorityID: authority.id) }
            return .result(dialog: IntentDialog(stringLiteral: "Quyền nhập nền đã hết hạn hoặc bị thu hồi. Mở MyPocket để cấp lại."))
        } catch {
            return .result(dialog: IntentDialog(stringLiteral: "Không thể gửi thông báo ngân hàng. Hãy thử lại khi MyPocket đã đăng nhập."))
        }
    }
}

struct MyPocketAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: OpenAITransactionEntryIntent(),
            phrases: [
                "Ghi giao dịch bằng AI với \(.applicationName)",
                "Mở ghi giao dịch AI trong \(.applicationName)",
            ],
            shortTitle: "Ghi giao dịch bằng AI",
            systemImageName: "sparkles"
        )
        AppShortcut(
            intent: ImportBankNotificationIntent(),
            phrases: [
                "Nhập thông báo ngân hàng với \(.applicationName)",
                "Ghi giao dịch từ thông báo bằng \(.applicationName)",
            ],
            shortTitle: "Nhập thông báo ngân hàng",
            systemImageName: "bell.badge"
        )
    }
}
