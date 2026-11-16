import AppIntents
import Foundation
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
        let requestID = UUID().uuidString
        let input = BankNotificationImportInputModel(requestID: requestID, sourceApplication: sourceApplication, accountIdentifier: accountIdentifier, notificationText: notificationText)
        do {
            let result = try await FinanceAPI().submitBankNotificationImport(input, idempotencyKey: requestID)
            let message: String
            switch result.status {
            case "committed": message = "Đã ghi giao dịch từ thông báo ngân hàng."
            case "duplicate": message = "Thông báo giống một giao dịch đã ghi; MyPocket giữ lại để kiểm tra trùng."
            default: message = "Đã nhận thông báo. Hãy duyệt trong MyPocket trước khi ghi sổ."
            }
            return .result(dialog: IntentDialog(stringLiteral: message))
        } catch APIError.missingSession, APIError.unauthorized {
            return .result(dialog: IntentDialog(stringLiteral: "Hãy mở MyPocket và đăng nhập trước khi chạy phím tắt này."))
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
