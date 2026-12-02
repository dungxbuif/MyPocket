import XCTest
import SwiftUI
@testable import MyPocketIOS

final class LocalFirstContractTests: XCTestCase {
    private func input(version: Int64?) -> TransactionInputModel {
        TransactionInputModel(walletID: "w", categoryID: "c", jarID: nil, type: "expense", amount: 1000,
                              occurredAt: "2026-11-02T10:00:00+07:00", note: nil, includedInReports: true,
                              travelEventID: nil, expectedVersion: version)
    }

    func testEditsSendExpectedVersionAndCreatesOmitIt() throws {
        let edit = try String(decoding: JSONEncoder.mypocket.encode(input(version: 3)), as: UTF8.self)
        XCTAssertTrue(edit.contains("\"expected_version\":3"), edit)
        let create = try String(decoding: JSONEncoder.mypocket.encode(input(version: nil)), as: UTF8.self)
        XCTAssertFalse(create.contains("expected_version"), create)
    }

    @MainActor
    func testVersionConflictIsRecognised() {
        XCTAssertTrue(TransactionsViewModel.isVersionConflict(APIError.http(status: 409)))
        XCTAssertFalse(TransactionsViewModel.isVersionConflict(APIError.http(status: 500)))
        XCTAssertFalse(TransactionsViewModel.isVersionConflict(APIError.unauthorized))
    }

    func testCachedStampIsVietnameseAndStable() {
        let stamp = Date(timeIntervalSince1970: 1_793_000_000).mpCachedStamp
        XCTAssertTrue(stamp.contains("thg"), "cached stamp must be Vietnamese, got \(stamp)")
    }

    @MainActor
    func testBackgroundWriteFailureKeepsItemMessageAndServerDetail() async {
        let center = MPBackgroundWriteCenter()
        center.submit(failure: "Không thể lưu danh mục.", request: { throw APIError.http(status: 404) }, onSuccess: {})
        for _ in 0..<50 where center.failures.isEmpty { try? await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(center.pending, 0)
        XCTAssertEqual(center.failures.first?.message, "Không thể lưu danh mục.")
        let failure = try? XCTUnwrap(center.failures.first)
        if let failure { center.dismiss(failure) }
        XCTAssertTrue(center.failures.isEmpty)
    }

    @MainActor
    func testBackgroundWriteStatusShowsProgressWhilePending() async {
        let center = MPBackgroundWriteCenter()
        var release: CheckedContinuation<Void, Never>?
        center.submit(failure: "x", request: { await withCheckedContinuation { release = $0 } }, onSuccess: {})
        for _ in 0..<50 where release == nil { try? await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(center.pending, 1)
        XCTAssertTrue(MPBackgroundWriteStatus.showsProgress(pending: center.pending), "progress row visible while a write is pending")
        release?.resume()
        for _ in 0..<50 where center.pending > 0 { try? await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(center.pending, 0)
        XCTAssertFalse(MPBackgroundWriteStatus.showsProgress(pending: center.pending))
    }
}

@MainActor
final class LocalFirstPresentationTests: XCTestCase {
    func testDeviceOnlyReadNeverReachesTheNetwork() async {
        final class Counter: HTTPTransport, @unchecked Sendable {
            var calls = 0
            func data(for request: URLRequest) async throws -> (Data, URLResponse) { calls += 1; throw URLError(.notConnectedToInternet) }
        }
        let transport = Counter()
        let api = FinanceAPI(client: APIClient(transport: transport, sessionStore: InMemorySessionStore()))
        var painted = false
        await APIClient.paintFromDevice {
            _ = try await api.wallets()
            painted = true
        }
        XCTAssertFalse(painted, "A missing device copy must not paint")
        XCTAssertEqual(transport.calls, 0)
        XCTAssertFalse(APIClient.readsDeviceOnly, "The device-only scope must not leak")
    }

    func testPortfolioQuantityAndChangeAreReadable() {
        XCTAssertEqual(PortfolioReferencePresentation.quantity("1.50000000"), "1,5")
        XCTAssertEqual(PortfolioReferencePresentation.quantity("200.00000000"), "200")
        XCTAssertEqual(PortfolioReferencePresentation.quantity("0.00000000"), "0")
        XCTAssertTrue(PortfolioReferencePresentation.change(-750_000, cost: 22_800_000, masked: false).hasPrefix("Lỗ 750.000"))
        XCTAssertFalse(PortfolioReferencePresentation.change(100, cost: 0, masked: false).contains("%"))
    }

    func testChartAxisAmountsAvoidScientificNotation() {
        XCTAssertEqual(MPFormat.axisAmount(30_000_000), "30 tr")
        XCTAssertEqual(MPFormat.axisAmount(1_500_000_000), "1,5 tỷ")
        XCTAssertEqual(MPFormat.axisAmount(0), "0")
    }
}

final class LocalFirstWriteTests: XCTestCase {
    private struct Keys: OutboxKeyProviding {
        func key(for namespace: String, createIfMissing: Bool) throws -> Data { Data(repeating: 0x31, count: 32) }
    }
    private let owner = "owner-1"

    private func makeStore() throws -> OutboxStore {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return try OutboxStore(directory: directory, serverURL: URL(string: "https://sync.test")!, keys: Keys())
    }
    private func row(_ id: String, amount: Int64 = 1000, version: Int64 = 1, transfer: String? = nil, wallet: String = "w1", type: String = "expense") -> TransactionModel {
        TransactionModel(id: id, ownerID: owner, walletID: wallet, categoryID: "c1", type: type, amount: amount,
                         occurredAt: "2026-11-02T03:00:00Z", includedInReports: true, transferID: transfer,
                         createdAt: "2026-11-02T03:00:00Z", updatedAt: "2026-11-02T03:00:00Z", version: version)
    }
    private func input(_ amount: Int64, id: String? = nil) -> TransactionInputModel {
        TransactionInputModel(walletID: "w1", categoryID: "c1", jarID: nil, type: "expense", amount: amount,
                              occurredAt: "2026-11-02T03:00:00Z", note: nil, includedInReports: true, id: id)
    }
    private func update(_ row: TransactionModel, to amount: Int64) -> OutboxPayload {
        var change = LedgerChange(kind: .update, targetID: row.id, rows: [row], expectedVersion: row.version)
        change.update = input(amount)
        return .change(change)
    }
    private func delete(_ row: TransactionModel) -> OutboxPayload {
        .change(LedgerChange(kind: .delete, targetID: row.id, rows: [row], expectedVersion: row.version))
    }
    private func live(_ store: OutboxStore) async throws -> [OutboxMutation] {
        try await store.items(accountID: owner).filter { $0.state != .cancelled }
    }
    private func change(_ item: OutboxMutation) throws -> LedgerChange {
        guard case .change(let value) = item.payload else { throw OutboxStoreError.invalidState }
        return value
    }

    func testUnsentCreateAbsorbsEditsAndDisappearsWhenDeleted() async throws {
        let store = try makeStore()
        _ = try await store.enqueue(accountID: owner, payload: .transaction(input(1000, id: "t1")), key: UUID())
        _ = try await store.enqueue(accountID: owner, payload: update(row("t1"), to: 2500), key: UUID())
        var items = try await live(store)
        XCTAssertEqual(items.count, 1)
        guard case .transaction(let merged) = items[0].payload else { return XCTFail("must stay a create") }
        XCTAssertEqual(merged.amount, 2500)
        XCTAssertEqual(merged.id, "t1")
        _ = try await store.enqueue(accountID: owner, payload: delete(row("t1")), key: UUID())
        items = try await live(store)
        XCTAssertTrue(items.isEmpty, "a row the server never saw needs no request at all")
    }

    func testUnsentEditsMergeAndDeleteKeepsTheOriginalVersion() async throws {
        let store = try makeStore()
        _ = try await store.enqueue(accountID: owner, payload: update(row("t1", version: 3), to: 2000), key: UUID())
        _ = try await store.enqueue(accountID: owner, payload: update(row("t1", version: 3), to: 4000), key: UUID())
        var items = try await live(store)
        XCTAssertEqual(items.count, 1)
        XCTAssertEqual(try change(items[0]).update?.amount, 4000)
        _ = try await store.enqueue(accountID: owner, payload: delete(row("t1", version: 3)), key: UUID())
        items = try await live(store)
        XCTAssertEqual(items.count, 1)
        XCTAssertEqual(try change(items[0]).kind, .delete)
        XCTAssertEqual(try change(items[0]).expectedVersion, 3)
    }

    func testAnAttemptedEditIsFrozenAndTheNextOneStartsFromItsReceipt() async throws {
        let store = try makeStore()
        _ = try await store.enqueue(accountID: owner, payload: update(row("t1"), to: 2000), key: UUID())
        let firstLease = try await store.leaseNext(accountID: owner)
        let first = try XCTUnwrap(firstLease)
        _ = try await store.enqueue(accountID: owner, payload: update(row("t1"), to: 3000), key: UUID())
        var items = try await live(store)
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(try change(items[0]).update?.amount, 2000)
        XCTAssertNil(try change(items[1]).expectedVersion, "never guess version + 1")
        try await store.markOutcome(accountID: owner, id: first.id, leaseID: try XCTUnwrap(first.leaseID),
                                    outcome: .applied(resourceIDs: ["t1"]), versions: ["t1": 7])
        let secondLease = try await store.leaseNext(accountID: owner)
        XCTAssertEqual(try change(XCTUnwrap(secondLease)).expectedVersion, 7)
        items = try await live(store)
        XCTAssertEqual(items.count, 2)
    }

    func testConflictHoldsLaterChangesOfThatRowOnlyAndDiscardTakesThemAlong() async throws {
        let store = try makeStore()
        let blocked = try await store.enqueue(accountID: owner, payload: update(row("t1"), to: 2000), key: UUID())
        let leased = try await store.leaseNext(accountID: owner)
        _ = try await store.enqueue(accountID: owner, payload: update(row("t1"), to: 3000), key: UUID())
        _ = try await store.enqueue(accountID: owner, payload: update(row("t2"), to: 9000), key: UUID())
        try await store.markOutcome(accountID: owner, id: blocked.id, leaseID: try XCTUnwrap(leased?.leaseID), outcome: .conflict(errorCode: "HTTP_409"))
        var items = try await store.items(accountID: owner)
        XCTAssertEqual(OutboxRules.heldIDs(items), [items[1].id])
        let nextLease = try await store.leaseNext(accountID: owner)
        XCTAssertEqual(try change(XCTUnwrap(nextLease)).targetID, "t2", "unrelated rows keep syncing")
        try await store.discard(accountID: owner, id: blocked.id)
        items = try await live(store)
        XCTAssertEqual(items.map { try? change($0).targetID }, ["t2"])
    }

    func testProjectionMovesBalancesOnceEvenWhenTheReadAlreadyContainsTheChange() {
        let base = [row("t1", amount: 1000)]
        var created = OutboxMutation(id: UUID(), accountID: owner, idempotencyKey: "k1", payload: .transaction(input(500, id: "t2")), createdAt: Date(), state: .pending)
        let edited = OutboxMutation(id: UUID(), accountID: owner, idempotencyKey: "k2", payload: update(base[0], to: 1700), createdAt: Date(), state: .retryWait)
        let projected = LedgerProjection(base: base, intents: [created, edited], ownerID: owner)
        XCTAssertEqual(projected.rows.map(\.amount).sorted(), [500, 1700])
        XCTAssertEqual(projected.balanceDeltas["w1"], -1200)
        XCTAssertEqual(projected.pendingIDs, ["t1", "t2"])
        created.state = .applied
        let again = LedgerProjection(base: projected.rows, intents: [created, edited], ownerID: owner)
        XCTAssertEqual(again.balanceDeltas["w1"] ?? 0, 0)
        XCTAssertEqual(again.rows.count, 2)
    }

    func testProjectionHidesRejectedWorkAndOtherAccounts() {
        let base = [row("t1")]
        let rejected = OutboxMutation(id: UUID(), accountID: owner, idempotencyKey: "k1", payload: delete(base[0]), createdAt: Date(), state: .rejected)
        let foreign = OutboxMutation(id: UUID(), accountID: "someone-else", idempotencyKey: "k2", payload: delete(base[0]), createdAt: Date(), state: .pending)
        let projected = LedgerProjection(base: base, intents: [rejected, foreign], ownerID: owner)
        XCTAssertEqual(projected.rows.count, 1)
        XCTAssertTrue(projected.balanceDeltas.isEmpty)
    }

    func testDeletingATransferRestoresBothBalances() {
        let pair = [row("a", amount: 800, transfer: "p", wallet: "w1"), row("b", amount: 800, transfer: "p", wallet: "w2", type: "income")]
        let intent = OutboxMutation(id: UUID(), accountID: owner, idempotencyKey: "k",
            payload: .change(LedgerChange(kind: .transferDelete, targetID: "p", rows: pair, expectedVersion: 1)), createdAt: Date(), state: .pending)
        let projected = LedgerProjection(base: pair, intents: [intent], ownerID: owner)
        XCTAssertTrue(projected.rows.isEmpty)
        XCTAssertEqual(projected.balanceDeltas, ["w1": 800, "w2": -800])
    }

    func testOnlyAServerThatAdvertisesVersionedWritesReceivesChanges() {
        var capabilities = OfflineSyncCapabilitiesModel(contractVersion: 1, enabled: true,
            operations: ["transaction.create", "transfer.create"], receiptMetadata: "/meta/mutation",
            idempotencyKeyRequiredForOffline: true, legacyUnkeyedOnline: true, transactionCreateContext: "explicit_travel_v1")
        XCTAssertTrue(capabilities.supports(operation: "transaction.create"))
        XCTAssertFalse(capabilities.supports(operation: "transaction.update"))
        capabilities = OfflineSyncCapabilitiesModel(contractVersion: 1, enabled: true,
            operations: ["transaction.update"], receiptMetadata: "/meta/mutation",
            idempotencyKeyRequiredForOffline: true, legacyUnkeyedOnline: true, versionedWrites: true)
        XCTAssertTrue(capabilities.supports(operation: "transaction.update"))
        XCTAssertFalse(capabilities.supports(operation: "transaction.delete"))
    }

    func testCapabilityFieldsDecodeFromTheServerSpelling() throws {
        let json = #"{"contract_version":1,"enabled":true,"operations":[],"receipt_metadata":"/meta/mutation","idempotency_key_required_for_offline":true,"legacy_unkeyed_online":true,"transaction_create_context":"explicit_travel_v1","client_ids":true,"versioned_writes":true}"#
        let value = try JSONDecoder.mypocket.decode(OfflineSyncCapabilitiesModel.self, from: Data(json.utf8))
        XCTAssertEqual(value.clientIDs, true)
        XCTAssertEqual(value.versionedWrites, true)
    }
}

final class CreditSubmissionTests: XCTestCase {
    private func ledger() throws -> CreditSubmissionLedger {
        let suite = "credit-tests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { UserDefaults.standard.removePersistentDomain(forName: suite) }
        return CreditSubmissionLedger(defaults: defaults)
    }
    private let intent = ["payment", "card", "source", "500000", ""]

    func testAnUnansweredIntentKeepsItsKeyAndTimestampEvenAfterRestart() throws {
        let first = try ledger()
        let start = Date()
        let original = first.submission(for: intent, now: start)
        let restarted = CreditSubmissionLedger(defaults: first.defaults)
        XCTAssertEqual(restarted.submission(for: intent, now: start.addingTimeInterval(600)), original)
        XCTAssertNotEqual(restarted.submission(for: ["payment", "card", "source", "500001", ""], now: start).key, original.key)
    }

    func testAResolvedOrExpiredIntentStartsAgain() throws {
        let store = try ledger()
        let start = Date()
        let original = store.submission(for: intent, now: start)
        store.resolve(intent, now: start)
        let next = store.submission(for: intent, now: start)
        XCTAssertNotEqual(next.key, original.key)
        let later = start.addingTimeInterval(CreditSubmissionLedger.lifetime + 1)
        XCTAssertNotEqual(store.submission(for: intent, now: later).key, next.key)
    }

    func testOnlyDefiniteRefusalsReleaseTheKey() {
        XCTAssertTrue(CreditSubmissionLedger.isAmbiguous(APIError.transport("timeout")))
        XCTAssertTrue(CreditSubmissionLedger.isAmbiguous(APIError.decoding("cut off")))
        XCTAssertTrue(CreditSubmissionLedger.isAmbiguous(APIError.http(status: 502)))
        XCTAssertTrue(CreditSubmissionLedger.isAmbiguous(APIError.http(status: 429)))
        XCTAssertFalse(CreditSubmissionLedger.isAmbiguous(APIError.http(status: 400)))
        XCTAssertFalse(CreditSubmissionLedger.isAmbiguous(APIError.http(status: 409)))
    }

    func testRetryingSendsTheSameKeyAndBodyAndReportsTheReplay() async throws {
        final class Transport: HTTPTransport, @unchecked Sendable {
            var requests: [URLRequest] = []
            func data(for request: URLRequest) async throws -> (Data, URLResponse) {
                requests.append(request)
                if requests.count == 1 { throw URLError(.networkConnectionLost) }
                let row = #"{"id":"t","owner_id":"o","wallet_id":"card","type":"expense","amount":5000,"occurred_at":"2026-11-02T03:00:00Z","included_in_reports":true,"created_at":"2026-11-02T03:00:00Z","updated_at":"2026-11-02T03:00:00Z"}"#
                let body = "{\"data\":\(row),\"meta\":{\"mutation\":{\"replayed\":true}}}"
                return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
            }
        }
        let transport = Transport()
        let sessions = InMemorySessionStore()
        try sessions.save(AccessSession(token: "t", expiresAt: "2099-01-01T00:00:00Z", refreshToken: "r", refreshExpiresAt: "2099-01-02T00:00:00Z",
                                        user: AuthUser(id: "o", name: "Owner", email: "o@example.test", timezone: "Asia/Ho_Chi_Minh")))
        let api = FinanceAPI(client: APIClient(transport: transport, sessionStore: sessions))
        let store = try ledger()
        func send() async throws -> Bool {
            let submission = store.submission(for: intent)
            return try await api.createCreditEntry(walletID: "card", input: CreditEntryInputModel(kind: "purchase", categoryID: "c", amount: 5000, occurredAt: submission.occurredAt, note: nil), idempotencyKey: submission.key)
        }
        do { _ = try await send(); XCTFail("the first attempt loses its response") }
        catch { XCTAssertTrue(CreditSubmissionLedger.isAmbiguous(error)) }
        let replayed = try await send()
        XCTAssertTrue(replayed)
        XCTAssertEqual(transport.requests.count, 2)
        XCTAssertEqual(transport.requests[0].value(forHTTPHeaderField: "Idempotency-Key"), transport.requests[1].value(forHTTPHeaderField: "Idempotency-Key"))
        XCTAssertEqual(transport.requests[0].httpBody, transport.requests[1].httpBody)
    }
}

final class MoreMenuIconTests: XCTestCase {
    /// A platform symbol renders far smaller than the bundled set, and a misspelt one renders nothing.
    func testEveryMenuDestinationUsesABundledIconThatLoads() {
        for destination in MoreDestination.allCases {
            XCTAssertTrue(MPIconCatalog.isBundledAssetName(destination.icon), "\(destination): \(destination.icon)")
            XCTAssertNotNil(UIImage(named: destination.icon, in: .main, with: nil), "\(destination): \(destination.icon)")
        }
    }
}

@MainActor
final class MoneyFieldTypingTests: XCTestCase {
    /// SwiftUI updates late while keys are still arriving. If it then has to rewrite the field to add
    /// separators, the keys in flight are lost, so grouping must be finished while handling the key.
    func testAmountIsGroupedWhileHandlingTheKeystroke() {
        var amount = ""
        let coordinator = MPNumberPadTextField.Coordinator(
            text: Binding(get: { amount }, set: { amount = $0 }), presentation: .transactionAmount)
        let field = UITextField()
        var typed = ""
        for digit in "123456789" {
            typed.append(digit)
            field.text = (field.text ?? "") + String(digit)
            coordinator.valueChanged(field)
            XCTAssertEqual(amount, typed)
        }
        XCTAssertEqual(field.text, "123.456.789")
    }

    /// The sign belongs to the number the owner reads; the bound amount stays a magnitude.
    func testTheKeypadPutsTheMinusOnTheAmountItself() {
        var amount = ""
        var negative = false
        let coordinator = MPNumberPadTextField.Coordinator(
            text: Binding(get: { amount }, set: { amount = $0 }), presentation: .transactionAmount,
            isNegative: Binding(get: { negative }, set: { negative = $0 }))
        let field = UITextField()
        for key in ["−", "2", "5", "0", "000"] { coordinator.press(key, in: field) }
        XCTAssertEqual(field.text, "-250.000")
        XCTAssertEqual(amount, "250000")
        XCTAssertTrue(negative)
    }

    /// While a calculation is on screen nothing may be saved: the owner has not seen its result yet.
    func testAPendingCalculationPublishesNoAmountUntilItIsEvaluated() {
        var amount = ""
        let coordinator = MPNumberPadTextField.Coordinator(
            text: Binding(get: { amount }, set: { amount = $0 }), presentation: .transactionAmount)
        let field = UITextField()
        for key in ["5", "000", "+", "2", "000"] { coordinator.press(key, in: field) }
        XCTAssertEqual(field.text, "5.000+2.000")
        XCTAssertEqual(amount, "")
        coordinator.press("=", in: field)
        XCTAssertEqual(field.text, "7.000")
        XCTAssertEqual(amount, "7000")
        coordinator.press("×", in: field)
        coordinator.editingDidEnd(field)
        XCTAssertEqual(amount, "7000")
        XCTAssertEqual(field.text, "7.000")
    }

    func testKeypadEditingRules() {
        var expression = MPAmountExpression(raw: "", isSigned: false)
        for key in ["000", "−", "+", ","] { expression.press(key) }
        XCTAssertEqual(expression.display, "")
        for key in ["0", "5", "+", "×", "9"] { expression.press(key) }
        XCTAssertEqual(expression.display, "5×9")
        expression.press("⌫"); expression.press("⌫")
        XCTAssertEqual(expression.value, 5)
        expression.press("−"); expression.press("9")
        XCTAssertFalse(expression.evaluate())
        XCTAssertEqual(expression.display, "5−9")
        expression.press("C")
        XCTAssertEqual(expression.display, "")
        for key in ["5", "÷", "2"] { expression.press(key) }
        XCTAssertFalse(expression.evaluate())
        XCTAssertNil(expression.value)

        var signed = MPAmountExpression(raw: "-", isSigned: true)
        XCTAssertNil(signed.value)
        for key in ["5", "−", "9"] { signed.press(key) }
        XCTAssertTrue(signed.evaluate())
        XCTAssertEqual(signed.value, -14)
        XCTAssertEqual(signed.display, "-14")
    }

    /// A hardware key during a calculation must extend it, never flatten "5+2" into 52.
    func testHardwareKeysExtendAPendingCalculation() {
        var amount = ""
        let coordinator = MPNumberPadTextField.Coordinator(
            text: Binding(get: { amount }, set: { amount = $0 }), presentation: .transactionAmount)
        let field = UITextField()
        for key in ["5", "+", "2"] { coordinator.press(key, in: field) }
        let end = NSRange(location: 3, length: 0)
        XCTAssertFalse(coordinator.textField(field, shouldChangeCharactersIn: end, replacementString: "3"))
        XCTAssertEqual(field.text, "5+23")
        XCTAssertEqual(amount, "")
    }

    func testOnlyASignedFieldLetsTheCalculatorGoBelowZero() {
        XCTAssertNil(MPAmountCalculator.calculate("0−1000"))
        XCTAssertEqual(MPAmountCalculator.calculate("0−1000", allowingNegative: true), -1_000)
        XCTAssertEqual(MPAmountCalculator.calculate("−1000", allowingNegative: true), -1_000)
        XCTAssertEqual(MPAmountCalculator.calculate("-250000+100", allowingNegative: true), -249_900)
        XCTAssertNil(MPAmountCalculator.calculate("×5", allowingNegative: true))
        XCTAssertNil(MPAmountCalculator.calculate("−", allowingNegative: true))
    }
}

final class BalanceAdjustmentTests: XCTestCase {
    func testTheActualBalanceBecomesTheDifference() {
        XCTAssertEqual(BalanceAdjustment(current: 9_530_000, actualText: "9000000"), BalanceAdjustment(amount: 530_000, direction: "decrease"))
        XCTAssertEqual(BalanceAdjustment(current: 9_530_000, actualText: "10000000"), BalanceAdjustment(amount: 470_000, direction: "increase"))
        // An empty wallet is a real answer, and a negative current balance can be corrected.
        XCTAssertEqual(BalanceAdjustment(current: 500, actualText: "0"), BalanceAdjustment(amount: 500, direction: "decrease"))
        XCTAssertEqual(BalanceAdjustment(current: -200, actualText: "100"), BalanceAdjustment(amount: 300, direction: "increase"))
    }

    func testAnOverdrawnWalletCanBeStatedAsItIs() {
        XCTAssertEqual(BalanceAdjustment(current: 500, actualText: "200", isNegative: true), BalanceAdjustment(amount: 700, direction: "decrease"))
        XCTAssertEqual(BalanceAdjustment(current: -3_000, actualText: "1000", isNegative: true), BalanceAdjustment(amount: 2_000, direction: "increase"))
        XCTAssertEqual(BalanceAdjustment(current: -1_000, actualText: "5000", isNegative: true), BalanceAdjustment(amount: 4_000, direction: "decrease"))
        XCTAssertEqual(BalanceAdjustment(current: -1_000, actualText: "0", isNegative: true), BalanceAdjustment(amount: 1_000, direction: "increase"))
        XCTAssertNil(BalanceAdjustment(current: -1_000, actualText: "1000", isNegative: true))
        XCTAssertNil(BalanceAdjustment(current: 0, actualText: "0", isNegative: true))
        XCTAssertNil(BalanceAdjustment(current: -1_000, actualText: "", isNegative: true))
    }

    func testNothingIsWrittenWithoutARealDifference() {
        XCTAssertNil(BalanceAdjustment(current: 100, actualText: "100"))
        XCTAssertNil(BalanceAdjustment(current: 100, actualText: ""))
        XCTAssertNil(BalanceAdjustment(current: 100, actualText: "12a"))
        XCTAssertNil(BalanceAdjustment(current: Int64.min, actualText: "1"))
    }
}

final class LedgerPeriodTests: XCTestCase {
    private let zone = TimeZone(identifier: "Asia/Ho_Chi_Minh")!
    private func date(_ raw: String) -> Date { MPFormat.parseInstant(raw)! }

    func testRollingPeriodsFollowTheAccountCalendar() {
        let now = date("2026-12-01T10:00:00+07:00")
        let month = LedgerPeriod.month.range(now: now, offset: -1, timeZone: zone)
        XCTAssertEqual(month.start, date("2026-11-01T00:00:00+07:00"))
        XCTAssertEqual(month.endExclusive, date("2026-12-01T00:00:00+07:00"))
        let quarter = LedgerPeriod.quarter.range(now: now, offset: 0, timeZone: zone)
        XCTAssertEqual(quarter.start, date("2026-10-01T00:00:00+07:00"))
        XCTAssertEqual(quarter.endExclusive, date("2027-01-01T00:00:00+07:00"))
        XCTAssertEqual(LedgerPeriod.year.range(now: now, offset: -1, timeZone: zone).start, date("2025-01-01T00:00:00+07:00"))
        // 30 November 23:30 UTC is already 1 December for the account.
        XCTAssertEqual(LedgerPeriod.month.offset(of: date("2026-11-30T23:30:00Z"), now: now, timeZone: zone), 0)
        XCTAssertEqual(LedgerPeriod.month.offset(of: date("2025-12-15T00:00:00Z"), now: now, timeZone: zone), -12)
        XCTAssertEqual(LedgerPeriod.day.offset(of: date("2026-11-28T10:00:00+07:00"), now: now, timeZone: zone), -3)
        XCTAssertEqual(LedgerPeriod.week.offset(of: date("2026-11-23T10:00:00+07:00"), now: now, timeZone: zone), -1)
    }

    func testRailLabelsNameTheNearPeriods() {
        let now = date("2026-12-01T10:00:00+07:00")
        XCTAssertEqual(LedgerPeriod.month.label(now: now, offset: 0, timeZone: zone), "Tháng này")
        XCTAssertEqual(LedgerPeriod.month.label(now: now, offset: -1, timeZone: zone), "Tháng trước")
        XCTAssertEqual(LedgerPeriod.month.label(now: now, offset: -2, timeZone: zone), "10/2026")
        XCTAssertEqual(LedgerPeriod.quarter.label(now: now, offset: -1, timeZone: zone), "Quý 3/2026")
        XCTAssertEqual(LedgerPeriod.day.label(now: now, offset: -1, timeZone: zone), "Hôm qua")
    }
}

final class OverviewTopSpendingTests: XCTestCase {
    private func row(_ id: String, _ category: String, _ amount: Int, type: String = "expense", included: Bool = true,
                     transfer: String? = nil, at: String = "2026-12-01T03:00:00Z") -> TransactionModel {
        TransactionModel(id: id, ownerID: "o", walletID: "w", categoryID: category, jarID: nil, jarName: nil, type: type,
                         amount: Int64(amount), adjustmentDirection: nil, creditKind: nil, creditPaymentID: nil,
                         travelEventID: nil, occurredAt: at, note: nil, includedInReports: included,
                         transferID: transfer, createdAt: at, updatedAt: at)
    }

    func testOnlyRealSpendingOfTheCurrentPeriodIsRanked() throws {
        let rows = [
            row("1", "food", 300), row("2", "fuel", 100), row("3", "food", 100),
            row("4", "food", 999, type: "income"), row("5", "food", 999, included: false),
            row("6", "food", 999, transfer: "pair"), row("7", "fuel", 999, at: "2026-11-01T03:00:00Z")
        ]
        let now = MPFormat.parseInstant("2026-12-01T10:00:00+07:00")!
        let result = OverviewTopSpending.rows(transactions: rows, categories: [], period: .month,
                                              timeZone: TimeZone(identifier: "Asia/Ho_Chi_Minh")!, now: now)
        XCTAssertEqual(result.map(\.id), ["food", "fuel"])
        XCTAssertEqual(result.map(\.amount), [400, 100])
        XCTAssertEqual(result.map(\.percent), [80, 20])
    }
}

final class TransactionDetailsContractTests: XCTestCase {
    private func input() -> TransactionInputModel {
        TransactionInputModel(walletID: "w", categoryID: "c", jarID: nil, type: "expense", amount: 1000,
                              occurredAt: "2026-12-02T08:00:00+07:00", note: nil, includedInReports: true)
    }

    private func wire(_ value: TransactionInputModel) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder.mypocket.encode(value)) as? [String: Any])
    }

    func testUntouchedDetailsAreNotSent() throws {
        let original = TransactionDetailsDraft(with: ["An"], locationLabel: "Chợ", remindAt: nil)
        var value = input()
        original.apply(to: &value, original: original)
        let json = try wire(value)
        XCTAssertNil(json["with"])
        XCTAssertNil(json["location_label"])
        XCTAssertNil(json["remind_at"])
    }

    func testClearedDetailsAreSentAsEmptyValues() throws {
        let original = TransactionDetailsDraft(with: ["An"], locationLabel: "Chợ", remindAt: "2026-12-09T08:00:00+07:00")
        var value = input()
        TransactionDetailsDraft().apply(to: &value, original: original)
        let json = try wire(value)
        XCTAssertEqual(json["with"] as? [String], [])
        XCTAssertEqual(json["location_label"] as? String, "")
        XCTAssertEqual(json["remind_at"] as? String, "")
    }

    func testNamesAreTrimmedAndDeduplicatedAndLimited() {
        XCTAssertEqual(TransactionDetailsDraft(people: " An ,bình, an,, Lê   Nam ").names, ["An", "bình", "Lê Nam"])
        XCTAssertNotNil(TransactionDetailsDraft(people: (1...11).map(String.init).joined(separator: ",")).validationMessage)
        XCTAssertNotNil(TransactionDetailsDraft(location: String(repeating: "a", count: 201)).validationMessage)
        XCTAssertNil(TransactionDetailsDraft(people: "An").validationMessage)
    }

    func testQueuedPayloadWithoutDetailsStillDecodes() throws {
        let old = #"{"walletID":"w","type":"expense","amount":1,"occurredAt":"2026-12-02T08:00:00+07:00","includedInReports":true}"#
        let value = try JSONDecoder().decode(TransactionInputModel.self, from: Data(old.utf8))
        XCTAssertNil(value.with)
        XCTAssertNil(value.remindAt)
    }

    func testDetailsAreOfferedOnlyWhenTheServerAdvertisesThem() throws {
        let base = #"{"contract_version":1,"enabled":true,"operations":[],"receipt_metadata":"/meta/mutation","idempotency_key_required_for_offline":true,"legacy_unkeyed_online":true"#
        let old = try JSONDecoder.mypocket.decode(OfflineSyncCapabilitiesModel.self, from: Data((base + "}").utf8))
        let new = try JSONDecoder.mypocket.decode(OfflineSyncCapabilitiesModel.self, from: Data((base + #","features":["transaction_details_v1"]}"#).utf8))
        XCTAssertFalse(old.supportsTransactionDetails)
        XCTAssertTrue(new.supportsTransactionDetails)
        // The cached copy must survive its own round trip.
        let cached = try JSONDecoder().decode(OfflineSyncCapabilitiesModel.self, from: JSONEncoder().encode(new))
        XCTAssertTrue(cached.supportsTransactionDetails)
    }

    func testRemindersKeepOnlyFutureTimesSoonestFirstWithinTheSystemLimit() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func row(_ id: String, _ offset: TimeInterval?) -> TransactionModel {
            var value = TransactionModel(id: id, ownerID: "o", walletID: "w", type: "expense", amount: 1,
                                         occurredAt: "2026-12-02T08:00:00Z", note: nil, includedInReports: true,
                                         createdAt: "", updatedAt: "")
            value.remindAt = offset.map { ISO8601DateFormatter().string(from: now.addingTimeInterval($0)) }
            return value
        }
        let planned = TransactionReminderScheduler.plan(rows: [row("late", 7200), row("none", nil), row("past", -60), row("soon", 600)], now: now)
        XCTAssertEqual(planned.map(\.identifier), ["soon", "late"].map { TransactionReminderScheduler.prefix + $0 })
        let many = (0..<80).map { row("r\($0)", TimeInterval(60 + $0)) }
        XCTAssertEqual(TransactionReminderScheduler.plan(rows: many, now: now).count, TransactionReminderScheduler.limit)
    }

    func testDetailScreenListsStoredDetails() {
        var value = TransactionModel(id: "t", ownerID: "o", walletID: "w", type: "expense", amount: 1,
                                     occurredAt: "2026-12-02T08:00:00Z", note: nil, includedInReports: true,
                                     createdAt: "", updatedAt: "")
        value.with = ["An", "Bình"]
        value.locationLabel = "Chợ"
        value.remindAt = "2026-12-09T01:00:00Z"
        let rows = TransactionDetailPresentation.rows(transaction: value, categoryName: nil, walletName: nil,
                                                      timeZone: TimeZone(identifier: "Asia/Ho_Chi_Minh")!)
        XCTAssertEqual(rows.first { $0.title == "Với" }?.value, "An, Bình")
        XCTAssertEqual(rows.first { $0.title == "Địa điểm" }?.value, "Chợ")
        XCTAssertEqual(rows.first { $0.title == "Nhắc nhở" }?.value, "08:00, 09/12/2026")
    }
}

final class WalletDeleteContractTests: XCTestCase {
    func testNonEmptyWalletShowsTheServerReasonAndNeverPromisesRecovery() {
        let notEmpty = APIError.problem(ProblemDetails(title: nil, status: 409, detail: "Ví còn 3 giao dịch. Hãy xóa hoặc chuyển các giao dịch đó trước khi xóa ví.", instance: nil, code: "WALLET_NOT_EMPTY", requestID: nil))
        XCTAssertTrue(WalletDeleteFailure.message(for: notEmpty).contains("còn 3 giao dịch"))
        XCTAssertEqual(WalletDeleteFailure.message(for: APIError.http(status: 500)), "Không thể xóa ví. Hãy thử lại.")
        XCTAssertTrue(WalletDeleteFailure.message(for: APIError.transport("offline")).contains("kết nối"))
        XCTAssertFalse(WalletDeleteFailure.confirmMessage.contains("có thể ngăn"))
    }
}



final class TravelLedgerContractTests: XCTestCase {
    func testOldServerEventWithoutNewFieldsStillDecodes() throws {
        let json = #"{"id":"e1","name":"Đà Lạt","active":true,"created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:00Z"}"#
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let event = try decoder.decode(TravelEventModel.self, from: Data(json.utf8))
        XCTAssertNil(event.spentTotal)
        XCTAssertFalse(event.isCompleted)
    }

    func testCompletedEventLeavesActiveAndEndedGroups() {
        func event(_ id: String, active: Bool, completedAt: String?) -> TravelEventModel {
            TravelEventModel(id: id, name: id, context: nil, startsOn: nil, endsOn: nil, walletID: nil, active: active, createdAt: "", updatedAt: "", completedAt: completedAt)
        }
        let events = [event("a", active: true, completedAt: nil), event("b", active: false, completedAt: nil), event("c", active: false, completedAt: "2026-12-02T00:00:00Z")]
        XCTAssertEqual(TravelEventSelectionPolicy.active(events).map(\.id), ["a"])
        XCTAssertEqual(TravelEventSelectionPolicy.ended(events).map(\.id), ["b"])
        XCTAssertEqual(TravelEventSelectionPolicy.completed(events).map(\.id), ["c"])
    }
}


final class ColdStartOfflineSessionTests: XCTestCase {
    func testOfflineOrServerOutageKeepsTheSession() {
        XCTAssertTrue(AuthViewModel.keepsSessionAfterRestoreFailure(APIError.transport("offline")))
        XCTAssertTrue(AuthViewModel.keepsSessionAfterRestoreFailure(APIError.http(status: 503)))
    }

    func testRejectedCredentialsStillSignOut() {
        XCTAssertFalse(AuthViewModel.keepsSessionAfterRestoreFailure(APIError.unauthorized))
        XCTAssertFalse(AuthViewModel.keepsSessionAfterRestoreFailure(APIError.http(status: 401)))
        XCTAssertFalse(AuthViewModel.keepsSessionAfterRestoreFailure(APIError.missingSession))
    }
}

final class AssistantActionProposalTests: XCTestCase {
    func testTransactionTransferAndCategoryProposalsGetAConfirmationCard() {
        for type in ["transaction_creation_proposal", "transaction_delete_proposal", "transaction_recategorize_proposal"] {
            XCTAssertEqual(AssistantCardType.normalized(type), "transaction_confirmation")
        }
        XCTAssertEqual(AssistantCardType.normalized("wallet_transfer_proposal"), "transfer_confirmation")
        XCTAssertEqual(AssistantCardType.normalized("category_update_proposal"), "category_confirmation")
    }

    func testDeleteIsMarkedDestructiveAndShowsWhatChanges() {
        XCTAssertTrue(AssistantActionProposal.copy(for: "delete_transaction").destructive)
        XCTAssertFalse(AssistantActionProposal.copy(for: "create_transaction").destructive)
        let rows = AssistantActionProposal.rows(["type": .string("expense"), "amount": .number(45000), "note": .string("cà phê")], masked: false)
        XCTAssertEqual(rows.map(\.label), ["Loại", "Số tiền", "Ghi chú"])
        XCTAssertEqual(rows.first?.value, "Chi")
    }
}


final class ReportAnalysisNoticeTests: XCTestCase {
    func testKnownCodesExplainThemselves() {
        XCTAssertNotNil(ReportAnalysisNotice.message(for: "no_data", failed: false))
        XCTAssertTrue(ReportAnalysisNotice.message(for: "provider_empty", failed: false)?.contains("AI") == true)
        XCTAssertNil(ReportAnalysisNotice.message(for: nil, failed: false))
        XCTAssertNotNil(ReportAnalysisNotice.message(for: nil, failed: true))
    }

    func testPushRouteIsOnlyTheKnownOne() {
        XCTAssertEqual(PushNotificationCoordinator.route(from: ["mypocket": ["route": "notifications"]]), .notifications)
        XCTAssertNil(PushNotificationCoordinator.route(from: ["mypocket": ["route": "wallets"]]))
        XCTAssertNil(PushNotificationCoordinator.route(from: [:]))
    }
}


final class PortfolioPriceStatusCopyTests: XCTestCase {
    func testStatusIsPlainLanguage() {
        XCTAssertEqual(PortfolioPriceStatusCopy.label("fresh"), "giá mới cập nhật")
        XCTAssertEqual(PortfolioPriceStatusCopy.label("stale"), "giá đã cũ, chưa cập nhật được")
        XCTAssertEqual(PortfolioPriceStatusCopy.label(nil), "chưa xác định")
    }
}


@MainActor final class LedgerSearchTests: XCTestCase {
    private func row(_ id: String, type: String = "expense", amount: Int64, note: String? = nil, with: [String]? = nil, place: String? = nil, category: String? = nil) -> TransactionModel {
        var t = TransactionModel(id: id, ownerID: "o", walletID: "w1", categoryID: category, jarID: nil, jarName: nil, type: type, amount: amount, adjustmentDirection: nil, creditKind: nil, creditPaymentID: nil, travelEventID: nil, occurredAt: "2026-12-01T03:00:00Z", note: note, includedInReports: true, transferID: nil, createdAt: "", updatedAt: "")
        t.with = with; t.locationLabel = place
        return t
    }

    func testSearchMatchesWithPlaceAmountAndIgnoresAccents() {
        let rows = [row("a", amount: 45000, with: ["Lan"]), row("b", amount: 9000, place: "Đà Lạt"), row("c", amount: 120000, note: "cà phê")]
        XCTAssertEqual(TransactionsViewModel.search(rows, query: "lan", categories: []).map(\.id), ["a"])
        XCTAssertEqual(TransactionsViewModel.search(rows, query: "da lat", categories: []).map(\.id), ["b"])
        XCTAssertEqual(TransactionsViewModel.search(rows, query: "120000", categories: []).map(\.id), ["c"])
        XCTAssertEqual(TransactionsViewModel.search(rows, query: "ca phe", categories: []).map(\.id), ["c"])
    }

    func testTypeAndCategoryFiltersWorkWithoutKeyword() {
        let rows = [row("a", type: "income", amount: 1, category: "k1"), row("b", amount: 2, category: "k1"), row("c", amount: 3, category: "k2")]
        XCTAssertEqual(TransactionsViewModel.search(rows, query: "", categories: [], type: "expense", categoryID: "k1").map(\.id), ["b"])
        XCTAssertTrue(TransactionsViewModel.search(rows, query: "", categories: []).isEmpty)
    }
}

final class TransactionCSVTests: XCTestCase {
    func testCSVQuotesAndOrdersRows() {
        var t = TransactionModel(id: "a", ownerID: "o", walletID: "w", categoryID: "c", jarID: nil, jarName: nil, type: "expense", amount: 45000, adjustmentDirection: nil, creditKind: nil, creditPaymentID: nil, travelEventID: nil, occurredAt: "2026-12-01T03:00:00Z", note: "cà phê, \"ngon\"", includedInReports: true, transferID: nil, createdAt: "", updatedAt: "")
        t.with = ["Lan", "Minh"]
        let csv = TransactionCSV.make(transactions: [t], walletNames: ["w": "Ví chính"], categoryNames: ["c": "Ăn uống"], timeZone: TimeZone(identifier: "Asia/Ho_Chi_Minh")!)
        let lines = csv.split(separator: "\n")
        XCTAssertEqual(lines.count, 2)
        XCTAssertEqual(lines[1], "2026-12-01,Chi,Ví chính,Ăn uống,45000,\"cà phê, \"\"ngon\"\"\",Lan; Minh,")
    }
}
