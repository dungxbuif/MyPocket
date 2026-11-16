import AppIntents
import Foundation
import UIKit

/// The shortcut opens the existing review-first AI entry flow. It intentionally
/// carries no wallet/category identifiers and cannot write a ledger row by
/// itself; the authenticated app still owns proposal review and approval.
struct OpenAITransactionEntryIntent: AppIntent {
    static let title: LocalizedStringResource = "Ghi giao dịch bằng AI"
    static let description = IntentDescription("Mở màn hình AI để nhập và duyệt giao dịch.")
    nonisolated(unsafe) static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        await UIApplication.shared.open(URL(string: "mypocket://app/ai-entry")!)
        return .result()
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
    }
}
