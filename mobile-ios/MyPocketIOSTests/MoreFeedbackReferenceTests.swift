import XCTest
@testable import MyPocketIOS

@MainActor
final class MoreFeedbackReferenceTests: XCTestCase {
    func testMoreReferenceSectionsKeepAccountGroupsAndDestinationOrder() {
        XCTAssertEqual(
            MoreReferencePresentation.sections.map(\.title),
            ["Ví", "Ghi giao dịch thông minh", "Định kì", "Tiện ích", "Riêng của MyPocket", "Hỗ trợ"]
        )
        XCTAssertEqual(MoreReferencePresentation.sections[0].items, [.wallets, .categories])
        XCTAssertEqual(MoreReferencePresentation.sections[4].items, [.jars, .months, .portfolio, .credit, .assistant])
    }

    func testMoreReferenceSectionsUseNamedGroupedSurfaceAndCompactRowRhythm() {
        XCTAssertEqual(MoreReferencePresentation.surfaceStyle, .grouped)
        XCTAssertEqual(MoreReferencePresentation.rowSpacing, 0)
    }

    func testMoreReferenceSectionsKeepSingleAssistantAIEntryAndNoDuplicateNotifications() {
        let visibleItems = MoreReferencePresentation.sections.flatMap(\.items)

        XCTAssertEqual(visibleItems.filter { $0 == .assistant }.count, 1)
        XCTAssertFalse(visibleItems.contains(.notifications))
        // Reports open from the overview and the ledger; budgets have their own tab.
        XCTAssertFalse(visibleItems.contains(.budgets))
        XCTAssertFalse(visibleItems.contains(.reports))
        XCTAssertEqual(visibleItems.filter { $0 == .aiEntry }.count, 1)
    }

    func testAccountReferenceAnatomyKeepsProfileBadgeAndCompactRows() {
        XCTAssertEqual(MoreReferencePresentation.profileBadgeTitle, "TÀI KHOẢN MYPOCKET")
        XCTAssertEqual(MPMetrics.groupedRowVerticalPadding, 6)
        XCTAssertEqual(MoreReferencePresentation.logoutAccessibilityIdentifier, "more-logout")
        XCTAssertEqual(MoreReferencePresentation.profileAccessibilityIdentifier, "more-profile-account")
    }

    func testFeedbackListUsesOneReferenceGroupAndKeepsResolutionCopyExplicit() {
        XCTAssertEqual(FeedbackReferencePresentation.surfaceStyle, .reference)
        XCTAssertEqual(FeedbackReferencePresentation.dividerSpacing, 0)
        XCTAssertEqual(
            FeedbackReferencePresentation.resolutionHint,
            "Tick khi bạn xác nhận đã hết lỗi. Bỏ tick nếu vấn đề xuất hiện lại."
        )
    }

    func testAuthAndFeedbackSurfacesUseSharedReferenceContracts() {
        XCTAssertEqual(AuthReferencePresentation.cardStyle, .reference)
        XCTAssertEqual(AuthReferencePresentation.contentSpacing, MPMetrics.sectionSpacing)
        XCTAssertEqual(FeedbackReferencePresentation.surfaceStyle, .reference)
    }

    func testAIEntryAndAccountUseReferenceSurfacesWithoutLocalSpacing() {
        XCTAssertEqual(AIEntryReferencePresentation.proposalSurfaceStyle, .reference)
        XCTAssertEqual(AIEntryReferencePresentation.contentSpacing, MPMetrics.sectionSpacing)
        XCTAssertFalse(AIEntryReferencePresentation.saveAllButtonFullWidth)
        XCTAssertEqual(AIEntryReferencePresentation.saveAllSystemName, "checkmark")
        XCTAssertEqual(AccountReferencePresentation.sectionSurfaceStyle, .reference)
        XCTAssertEqual(AccountReferencePresentation.contentSpacing, MPMetrics.sectionSpacing)
    }

    func testAIEntryProposalMetadataKeepsReviewTypeAndAccountLocalDateExplicit() {
        let timeZone = TimeZone(identifier: "Asia/Ho_Chi_Minh")!
        let occurredAt = "2026-10-07T08:00:00+07:00"
        let known = proposal(type: "expense", occurredAt: occurredAt)
        let unknown = proposal(type: "unknown", occurredAt: occurredAt)
        let expectedDate = MPFormat.shortDate(occurredAt, timeZone: timeZone)

        XCTAssertEqual(
            AIEntryProposalReview.reviewMetadata(for: known, timeZone: timeZone),
            "Loại: Chi tiêu · Ngày: \(expectedDate)"
        )
        XCTAssertEqual(
            AIEntryProposalReview.reviewMetadata(for: unknown, timeZone: timeZone),
            "Ngày: \(expectedDate)"
        )
        XCTAssertEqual(
            AIEntryProposalReview.reviewMetadata(for: proposal(type: "unknown", occurredAt: ""), timeZone: timeZone),
            "Ngày: Chưa chọn"
        )
    }

    func testFeedbackDockUsesStableTrailingAnchorAndIgnoresScrollingObstacles() {
        let viewport = CGRect(x: 0, y: 0, width: 320, height: 60)
        let obstacle = CGRect(x: 250, y: 0, width: 60, height: 60)

        XCTAssertEqual(
            MPFeedbackBubbleLayout.frame(in: viewport, clearance: 0, obstacles: []),
            MPFeedbackBubbleLayout.frame(in: viewport, clearance: 0, obstacles: [obstacle])
        )
    }

    func testReferenceIconRegistryUsesBundledSemanticAssets() {
        XCTAssertEqual(MPReferenceIcon.account, MPIconCatalog.assetName(for: .account))
        XCTAssertEqual(MPReferenceIcon.wallet, MPIconCatalog.assetName(for: .wallet))
        XCTAssertEqual(MPReferenceIcon.group, MPIconCatalog.assetName(for: .group))
        XCTAssertEqual(MPReferenceIcon.bankLink, MPIconCatalog.assetName(for: .bankLink))
        XCTAssertEqual(MPReferenceIcon.recurring, MPIconCatalog.assetName(for: .recurring))
        XCTAssertEqual(MPReferenceIcon.feedback, MPIconCatalog.assetName(for: .feedback))
        XCTAssertTrue(MPReferenceIcon.account.hasPrefix("mp-icon-"))
    }

    private func proposal(type: String, occurredAt: String) -> EntryProposalModel {
        EntryProposalModel(
            id: "proposal-\(type)",
            processID: "process",
            version: 1,
            status: "pending",
            draft: EntryDraftModel(
                type: type,
                amount: 45_000,
                walletID: "wallet",
                categoryID: nil,
                jarID: nil,
                occurredAt: occurredAt,
                note: "Bữa sáng",
                includedInReports: true
            ),
            questions: [],
            transactionID: nil
        )
    }
}
