import Foundation
import XCTest
@testable import MyPocketIOS

private struct SyncFixtureKeys: OutboxKeyProviding {
    func key(for namespace: String, createIfMissing: Bool) throws -> Data { Data(repeating: 0x39, count: 32) }
}

private final class SyncOwnerBox: @unchecked Sendable {
    private let lock = NSLock()
    private var current: String

    init(_ current: String) { self.current = current }
    func read() -> String {
        lock.lock(); defer { lock.unlock() }
        return current
    }
    func set(_ value: String) {
        lock.lock(); defer { lock.unlock() }
        current = value
    }
}

private actor SyncBoundary: OfflineSyncAPI {
    var mutations: [OutboxMutation] = []
    var capabilitiesCalls = 0
    var errors: [APIError]
    let supported: Bool
    let holdApply: Bool
    let afterApply: (@Sendable () -> Void)?
    private var releaseSend: CheckedContinuation<Void, Never>?
    private var sendWaiters: [CheckedContinuation<Void, Never>] = []
    init(errors: [APIError] = [], supported: Bool = true, holdApply: Bool = false,
         afterApply: (@Sendable () -> Void)? = nil) {
        self.errors = errors; self.supported = supported; self.holdApply = holdApply; self.afterApply = afterApply
    }
    func waitForSend() async {
        if !mutations.isEmpty { return }
        await withCheckedContinuation { sendWaiters.append($0) }
    }
    func release() { releaseSend?.resume(); releaseSend = nil }
    func syncCapabilities(ownerID: String?) async throws -> OfflineSyncCapabilitiesModel {
        capabilitiesCalls += 1
        return OfflineSyncCapabilitiesModel(contractVersion: 1, enabled: supported, operations: ["transaction.create", "transfer.create"], receiptMetadata: "/meta/mutation", idempotencyKeyRequiredForOffline: true, legacyUnkeyedOnline: true, transactionCreateContext: "explicit_travel_v1")
    }
    func applyOutbox(_ mutation: OutboxMutation) async throws -> [String] {
        mutations.append(mutation)
        if holdApply {
            await withCheckedContinuation { continuation in
                releaseSend = continuation
                for waiter in sendWaiters { waiter.resume() }
                sendWaiters.removeAll()
            }
        }
        if !errors.isEmpty { throw errors.removeFirst() }
        afterApply?()
        return ["server-" + mutation.id.uuidString]
    }
}

private actor SyncInvalidations {
    var owners: [String] = []
    func record(_ owner: String) { owners.append(owner) }
}

final class SyncEngineTests: XCTestCase {
    func testLogoutBlocksLeaseAndIgnoresNoncooperativeLateSuccess() async throws {
        let store = try store(), api = SyncBoundary(holdApply: true), invalidations = SyncInvalidations()
        _ = try await enqueue(store)
        let sync = engine(store, api, invalidations: invalidations)
        let task = Task { try await sync.trigger(accountID: "owner-a", reason: .foreground) }
        await api.waitForSend()
        try await sync.stop(accountID: "owner-a")
        await api.release()
        let result = try await task.value
        XCTAssertEqual(result, .stopped)
        let rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.first?.state, .blockedAuth)
        XCTAssertTrue(rows.first?.serverResourceIDs.isEmpty == true)
        let owners = await invalidations.owners
        XCTAssertTrue(owners.isEmpty)
    }

    func testAuthBlockedQueueRequiresExplicitSameOwnerLoginToResumeOriginalKey() async throws {
        let store = try store(), api = SyncBoundary(errors: [.unauthorized])
        let original = try await enqueue(store)
        let sync = engine(store, api)
        let first = try await sync.trigger(accountID: "owner-a", reason: .foreground)
        XCTAssertEqual(first, .blockedAuth)
        let ordinaryWake = try await sync.trigger(accountID: "owner-a", reason: .network)
        XCTAssertEqual(ordinaryWake, .blockedAuth)
        var sent = await api.mutations
        XCTAssertEqual(sent.count, 1)
        let resumed = try await sync.trigger(accountID: "owner-a", reason: .sameOwnerLogin)
        XCTAssertEqual(resumed, .drained)
        sent = await api.mutations
        XCTAssertEqual(sent.map(\.idempotencyKey), [original.idempotencyKey, original.idempotencyKey])
    }

    func testBackoffIsExponentialJitteredAndCappedAtFifteenMinutes() throws {
        for (attempt, jitter, delay) in [(1, 0.0, 1.0), (2, 0.0, 2.0), (3, 1.0, 5.0), (Int.max, 1.0, 900.0)] {
            guard case .retry(let at, let code) = SyncPolicy.outcome(APIError.http(status: 429), attempt: attempt, now: instant, jitter: jitter) else { return XCTFail("Expected scheduled retry") }
            XCTAssertEqual(at.timeIntervalSince(instant), delay)
            XCTAssertEqual(code, "HTTP_429")
        }
    }
    private let instant = Date(timeIntervalSince1970: 1790000000)
    private func store() throws -> OutboxStore {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("sync-engine-" + UUID().uuidString)
        addTeardownBlock { if FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) } }
        return try OutboxStore(directory: root, serverURL: URL(string: "https://fixture.test/api/v1")!, keys: SyncFixtureKeys())
    }
    private func enqueue(_ store: OutboxStore) async throws -> OutboxMutation {
        try await store.enqueue(accountID: "owner-a", payload: .transaction(TransactionInputModel(walletID: "wallet", categoryID: "category", jarID: nil, type: "expense", amount: 12500, occurredAt: "2026-09-01T03:00:00Z", note: nil, includedInReports: true, travelEventID: nil)), key: UUID(), now: instant)
    }
    private func engine(_ store: OutboxStore, _ api: SyncBoundary, now: Date? = nil, invalidations: SyncInvalidations = SyncInvalidations()) -> SyncEngine {
        let date = now ?? instant
        return SyncEngine(store: store, api: api, owner: { "owner-a" }, now: { date }, jitter: { 0 }, invalidate: { owner, _ in await invalidations.record(owner) })
    }

    func testDrainsFIFOAndInvalidatesOnlyAfterDurableAppliedOutcome() async throws {
        let store = try store(), api = SyncBoundary(), invalidations = SyncInvalidations()
        let first = try await enqueue(store), second = try await enqueue(store)
        let result = try await engine(store, api, invalidations: invalidations).trigger(accountID: "owner-a", reason: .foreground)
        XCTAssertEqual(result, .drained)
        let rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.map(\.state), [.applied, .applied])
        let sent = await api.mutations
        XCTAssertEqual(sent.map(\.id), [first.id, second.id])
        let owners = await invalidations.owners
        XCTAssertEqual(owners, ["owner-a", "owner-a"])
    }

    func testUnsupportedCapabilityPreservesPendingIntentWithoutLeasingOrSending() async throws {
        let store = try store(), api = SyncBoundary(supported: false)
        _ = try await enqueue(store)
        let result = try await engine(store, api).trigger(accountID: "owner-a", reason: .network)
        XCTAssertEqual(result, .unsupported)
        let rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.first?.state, .pending); XCTAssertEqual(rows.first?.attemptCount, 0)
        let sent = await api.mutations
        XCTAssertTrue(sent.isEmpty)
    }

    func testTimeoutPersistsRetryAndReplaysSameIntentAfterDueTime() async throws {
        let store = try store(), api = SyncBoundary(errors: [.transport("private-body-must-not-be-stored")])
        let original = try await enqueue(store)
        let first = try await engine(store, api).trigger(accountID: "owner-a", reason: .foreground)
        XCTAssertEqual(first, .waiting)
        var rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.first?.state, .retryWait)
        XCTAssertEqual(rows.first?.lastErrorCode, "NETWORK_UNAVAILABLE")
        let due = try XCTUnwrap(rows.first?.nextAttemptAt)
        XCTAssertGreaterThan(due, instant)
        let result = try await engine(store, api, now: due).trigger(accountID: "owner-a", reason: .network)
        XCTAssertEqual(result, .drained)
        rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.first?.state, .applied)
        let sent = await api.mutations
        XCTAssertEqual(sent.map(\.idempotencyKey), [original.idempotencyKey, original.idempotencyKey])
        XCTAssertEqual(try sent[0].payload.canonicalData(), try sent[1].payload.canonicalData())
    }

    func testHTTPFailuresBecomeRetryConflictRejectionOrAuthBlockWithoutRawMessage() async throws {
        for (status, expected) in [(408, OutboxState.retryWait), (429, .retryWait), (503, .retryWait), (400, .rejected), (403, .rejected), (404, .rejected), (409, .conflict), (422, .rejected), (401, .blockedAuth)] {
            let store = try store(), api = SyncBoundary(errors: [.http(status: status)])
            _ = try await enqueue(store)
            _ = try await engine(store, api).trigger(accountID: "owner-a", reason: .foreground)
            let rows = try await store.items(accountID: "owner-a")
            XCTAssertEqual(rows.first?.state, expected, "HTTP \(status)")
            XCTAssertNil(rows.first?.leaseID)
            let sent = await api.mutations
            XCTAssertEqual(sent.count, 1)
        }
    }

    func testWrongAccountBlocksQueueAndNeverSends() async throws {
        let store = try store(), api = SyncBoundary()
        _ = try await enqueue(store)
        let engine = SyncEngine(store: store, api: api, owner: { "owner-b" })
        let result = try await engine.trigger(accountID: "owner-a", reason: .foreground)
        XCTAssertEqual(result, .blockedAuth)
        let rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.first?.state, .blockedAuth)
        let sent = await api.mutations
        XCTAssertTrue(sent.isEmpty)
    }

    func testOwnerSwitchAfterTransportCannotPublishLateAcknowledgement() async throws {
        let owners = SyncOwnerBox("owner-a")
        let store = try store()
        _ = try await enqueue(store)
        let api = SyncBoundary(afterApply: { owners.set("owner-b") })
        let invalidations = SyncInvalidations()
        let sync = SyncEngine(store: store, api: api, owner: { owners.read() }, invalidate: { owner, _ in
            await invalidations.record(owner)
        })

        let result = try await sync.trigger(accountID: "owner-a", reason: .foreground)
        XCTAssertEqual(result, .blockedAuth)
        let rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows.first?.state, .blockedAuth)
        XCTAssertTrue(rows.first?.serverResourceIDs.isEmpty == true)
        let published = await invalidations.owners
        XCTAssertTrue(published.isEmpty)
    }
}

// MARK: - Offline travel events

private let travelInstant = Date(timeIntervalSince1970: 1_800_000_000)

private func tripInput(_ name: String = "Đà Lạt", active: Bool = false) -> TravelEventInputModel {
    TravelEventInputModel(name: name, context: nil, startsOn: "2026-12-01", endsOn: "2026-12-05", walletID: nil, active: active, iconKey: "car")
}

private func tripIntent(_ kind: TravelChange.Kind, _ id: String = "trip-1", input: TravelEventInputModel? = nil,
                        state: OutboxState = .pending, at offset: TimeInterval = 0) -> OutboxMutation {
    OutboxMutation(id: UUID(), accountID: "owner-a", idempotencyKey: UUID().uuidString,
                   payload: .travel(TravelChange(kind: kind, eventID: id, input: input ?? (kind == .create || kind == .update ? tripInput() : nil))),
                   createdAt: travelInstant.addingTimeInterval(offset), state: state)
}

private func serverTrip(_ id: String = "trip-1", active: Bool = false, completed: Bool = false) -> TravelEventModel {
    TravelEventModel(id: id, name: "Server", context: nil, startsOn: nil, endsOn: nil, walletID: nil, active: active,
                     createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", completedAt: completed ? "2026-11-02T00:00:00Z" : nil)
}

private func tripExpense(travel: String?, state: OutboxState = .pending, at offset: TimeInterval = 10) -> OutboxMutation {
    OutboxMutation(id: UUID(), accountID: "owner-a", idempotencyKey: UUID().uuidString,
                   payload: .transaction(TransactionInputModel(walletID: "w", categoryID: "c", jarID: nil, type: "expense", amount: 5000,
                                                               occurredAt: "2026-12-02T03:00:00Z", note: nil, includedInReports: true, travelEventID: travel)),
                   createdAt: travelInstant.addingTimeInterval(offset), state: state)
}

final class TravelOfflineProjectionTests: XCTestCase {
    func testCreateAppearsImmediatelyAndMarksPending() {
        let projection = TravelProjection(base: [], intents: [tripIntent(.create)], ownerID: "owner-a")
        XCTAssertEqual(projection.events.map(\.name), ["Đà Lạt"])
        XCTAssertEqual(projection.events.first?.iconKey, "car")
        XCTAssertEqual(projection.pendingIDs, ["trip-1"])
    }

    func testCreateAlreadyOnServerIsNotDuplicated() {
        let projection = TravelProjection(base: [serverTrip()], intents: [tripIntent(.create, state: .applied)], ownerID: "owner-a")
        XCTAssertEqual(projection.events.count, 1)
        XCTAssertEqual(projection.events.first?.name, "Server")
        XCTAssertTrue(projection.pendingIDs.isEmpty)
    }

    func testEditToggleCompleteReopenAndDeleteApplyInOrder() {
        let intents = [
            tripIntent(.create, at: 0),
            tripIntent(.update, input: tripInput("Phú Quốc"), at: 1),
            tripIntent(.activate, at: 2),
        ]
        var projection = TravelProjection(base: [], intents: intents, ownerID: "owner-a")
        XCTAssertEqual(projection.events.first?.name, "Phú Quốc")
        XCTAssertEqual(projection.events.first?.active, true)
        projection = TravelProjection(base: [], intents: intents + [tripIntent(.complete, at: 3)], ownerID: "owner-a")
        XCTAssertEqual(projection.events.first?.isCompleted, true)
        XCTAssertEqual(projection.events.first?.active, false, "completing switches the trip off")
        projection = TravelProjection(base: [], intents: intents + [tripIntent(.complete, at: 3), tripIntent(.reopen, at: 4)], ownerID: "owner-a")
        XCTAssertEqual(projection.events.first?.isCompleted, false)
        projection = TravelProjection(base: [], intents: intents + [tripIntent(.delete, at: 3)], ownerID: "owner-a")
        XCTAssertTrue(projection.events.isEmpty)
    }

    func testCompletedTripCannotBeSwitchedOnLocally() {
        let projection = TravelProjection(base: [serverTrip(completed: true)], intents: [tripIntent(.activate)], ownerID: "owner-a")
        XCTAssertEqual(projection.events.first?.active, false)
    }

    func testFailedAndOtherOwnersIntentsAreIgnored() {
        var other = tripIntent(.create)
        other = OutboxMutation(id: other.id, accountID: "owner-b", idempotencyKey: other.idempotencyKey, payload: other.payload, createdAt: other.createdAt, state: .pending)
        let projection = TravelProjection(base: [], intents: [tripIntent(.create, state: .rejected), tripIntent(.create, "trip-2", state: .conflict), other], ownerID: "owner-a")
        XCTAssertTrue(projection.events.isEmpty)
    }

    func testLocalOnlyListsTripsNotYetCreatedOnServer() {
        XCTAssertEqual(TravelProjection.localOnly([tripIntent(.create), tripIntent(.create, "t2", state: .applied), tripIntent(.update)]), ["trip-1"])
    }

    func testDeletingATripUnlinksItsTransactionsInTheLedgerProjection() {
        var row = TransactionModel(id: "tx", ownerID: "owner-a", walletID: "w", type: "expense", amount: 5000, occurredAt: "2026-12-01T00:00:00Z",
                                   note: nil, includedInReports: true, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", version: 1)
        row.travelEventID = "trip-1"
        let projection = LedgerProjection(base: [row], intents: [tripIntent(.delete)], ownerID: "owner-a")
        XCTAssertNil(projection.rows.first?.travelEventID)
        XCTAssertEqual(projection.balanceDeltas["w"] ?? 0, 0)
    }
}

final class TravelOfflineOrderingTests: XCTestCase {
    func testTransactionWaitsWhenTheTripCreateFailed() {
        let create = tripIntent(.create, state: .rejected), expense = tripExpense(travel: "trip-1"), unrelated = tripExpense(travel: nil)
        let held = OutboxRules.heldIDs([create, expense, unrelated])
        XCTAssertTrue(held.contains(expense.id))
        XCTAssertFalse(held.contains(unrelated.id))
        XCTAssertEqual(OutboxRules.dependents(of: create.id, in: [create, expense, unrelated]), [expense.id])
    }

    func testTransactionKeepsGoingWhenOnlyAnEditToTheTripFailed() {
        let edit = tripIntent(.update, state: .conflict), expense = tripExpense(travel: "trip-1")
        XCTAssertFalse(OutboxRules.heldIDs([edit, expense]).contains(expense.id))
        XCTAssertTrue(OutboxRules.dependents(of: edit.id, in: [edit, expense]).isEmpty)
    }

    func testLaterTripWritesWaitBehindAFailedWriteToTheSameTrip() {
        let create = tripIntent(.create, state: .rejected), activate = tripIntent(.activate)
        XCTAssertEqual(OutboxRules.heldIDs([create, activate]), [activate.id])
        XCTAssertEqual(OutboxRules.nextEligible([create, activate]), nil)
    }

    func testPayloadValidationCodableAndCapabilities() throws {
        XCTAssertThrowsError(try OutboxPayload.travel(TravelChange(kind: .create, eventID: "t", input: tripInput(" "))).validateNewIntent())
        XCTAssertThrowsError(try OutboxPayload.travel(TravelChange(kind: .create, eventID: "t", input: nil)).validateNewIntent())
        XCTAssertThrowsError(try OutboxPayload.travel(TravelChange(kind: .delete, eventID: "")).validateNewIntent())
        XCTAssertNoThrow(try OutboxPayload.travel(TravelChange(kind: .complete, eventID: "t")).validateNewIntent())
        let payload = OutboxPayload.travel(TravelChange(kind: .update, eventID: "t", input: tripInput()))
        let decoded = try JSONDecoder().decode(OutboxPayload.self, from: JSONEncoder().encode(payload))
        XCTAssertEqual(try decoded.canonicalData(), try payload.canonicalData())
        XCTAssertEqual(payload.operation, "travel.update")
        XCTAssertFalse(payload.usesClientIDs)
        XCTAssertTrue(OutboxPayload.travel(TravelChange(kind: .create, eventID: "t", input: tripInput())).usesClientIDs)

        func capabilities(features: [String]?, operations: [String]) -> OfflineSyncCapabilitiesModel {
            OfflineSyncCapabilitiesModel(contractVersion: 1, enabled: true, operations: operations, receiptMetadata: "/meta/mutation",
                                         idempotencyKeyRequiredForOffline: true, legacyUnkeyedOnline: true, transactionCreateContext: "explicit_travel_v1",
                                         clientIDs: true, versionedWrites: true, features: features)
        }
        let all = TravelChange.Kind.allCases.map(\.rawValue)
        XCTAssertTrue(capabilities(features: ["travel_offline_v1"], operations: all).supports(operation: "travel.create"))
        XCTAssertFalse(capabilities(features: [], operations: all).supports(operation: "travel.create"), "older servers must keep the online path")
        XCTAssertFalse(capabilities(features: ["travel_offline_v1"], operations: ["transaction.create"]).supports(operation: "travel.delete"))
    }
}

private actor TravelBoundary: OfflineSyncAPI {
    private(set) var sent: [String] = []
    var failures: [String: Error]
    init(failures: [String: Error] = [:]) { self.failures = failures }
    func syncCapabilities(ownerID: String?) async throws -> OfflineSyncCapabilitiesModel {
        OfflineSyncCapabilitiesModel(contractVersion: 1, enabled: true,
                                     operations: ["transaction.create", "transfer.create"] + TravelChange.Kind.allCases.map(\.rawValue),
                                     receiptMetadata: "/meta/mutation", idempotencyKeyRequiredForOffline: true, legacyUnkeyedOnline: true,
                                     transactionCreateContext: "explicit_travel_v1", clientIDs: true, versionedWrites: true, features: ["travel_offline_v1"])
    }
    func applyOutbox(_ mutation: OutboxMutation) async throws -> [String] {
        let label: String
        switch mutation.payload {
        case .travel(let change): label = change.kind.rawValue + ":" + change.eventID
        case .transaction(let input): label = "transaction:" + (input.travelEventID ?? "-")
        default: label = "other"
        }
        sent.append(label)
        if let failure = failures[label] { throw failure }
        return ["server-" + mutation.id.uuidString]
    }
}

final class TravelOfflineSyncTests: XCTestCase {
    private struct Keys: OutboxKeyProviding {
        func key(for namespace: String, createIfMissing: Bool) throws -> Data { Data(repeating: 0x41, count: 32) }
    }
    private func store() throws -> OutboxStore {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("travel-sync-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return try OutboxStore(directory: root, serverURL: URL(string: "https://fixture.test/api/v1")!, keys: Keys())
    }
    private func send(_ store: OutboxStore, _ payload: OutboxPayload) async throws {
        _ = try await store.enqueue(accountID: "owner-a", payload: payload, key: UUID(), now: travelInstant)
    }
    private func drain(_ store: OutboxStore, _ api: TravelBoundary) async throws -> SyncDrainResult {
        try await SyncEngine(store: store, api: api, owner: { "owner-a" }, now: { travelInstant }, jitter: { 0 })
            .trigger(accountID: "owner-a", reason: .foreground)
    }
    private var expense: OutboxPayload {
        .transaction(TransactionInputModel(walletID: "w", categoryID: "c", jarID: nil, type: "expense", amount: 5000,
                                           occurredAt: "2026-12-02T03:00:00Z", note: nil, includedInReports: true, travelEventID: "trip-1", id: "row-1"))
    }

    func testTripCreatedOfflineIsSentBeforeTheTransactionThatUsesIt() async throws {
        let store = try store(), api = TravelBoundary()
        try await send(store, .travel(TravelChange(kind: .create, eventID: "trip-1", input: tripInput())))
        try await send(store, .travel(TravelChange(kind: .activate, eventID: "trip-1")))
        try await send(store, expense)
        let result = try await drain(store, api)
        let sent = await api.sent
        XCTAssertEqual(result, .drained)
        XCTAssertEqual(sent, ["travel.create:trip-1", "travel.activate:trip-1", "transaction:trip-1"])
    }

    func testTripDeletedElsewhereBecomesAConflictAndHoldsLaterWritesToIt() async throws {
        let store = try store(), api = TravelBoundary(failures: ["travel.update:trip-1": TravelOutboxError.eventGone])
        try await send(store, .travel(TravelChange(kind: .update, eventID: "trip-1", input: tripInput("Mới"))))
        try await send(store, .travel(TravelChange(kind: .activate, eventID: "trip-1")))
        try await send(store, .travel(TravelChange(kind: .create, eventID: "trip-2", input: tripInput("Khác"))))
        _ = try await drain(store, api)
        let rows = try await store.items(accountID: "owner-a")
        XCTAssertEqual(rows[0].state, .conflict)
        XCTAssertEqual(rows[0].lastErrorCode, "TRAVEL_GONE")
        XCTAssertEqual(rows[1].state, .pending, "held behind the conflict, not sent against a missing trip")
        XCTAssertEqual(rows[2].state, .applied, "unrelated trips still sync")
        let sent = await api.sent
        XCTAssertEqual(sent, ["travel.update:trip-1", "travel.create:trip-2"])
    }

    func testActivatingATripCompletedElsewhereIsAConflictNotARetry() async throws {
        let store = try store()
        let api = TravelBoundary(failures: ["travel.activate:trip-1": APIError.http(status: 409)])
        try await send(store, .travel(TravelChange(kind: .activate, eventID: "trip-1")))
        _ = try await drain(store, api)
        let row = try await store.items(accountID: "owner-a").first
        XCTAssertEqual(row?.state, .conflict)
        XCTAssertEqual(row?.lastErrorCode, "HTTP_409")
    }

    func testFailedTripCreateStopsTheTransactionReferencingIt() async throws {
        let store = try store(), api = TravelBoundary(failures: ["travel.create:trip-1": APIError.http(status: 400)])
        try await send(store, .travel(TravelChange(kind: .create, eventID: "trip-1", input: tripInput())))
        try await send(store, expense)
        _ = try await drain(store, api)
        let sent = await api.sent
        XCTAssertEqual(sent, ["travel.create:trip-1"], "the expense must not be sent against a trip that was never created")
    }
}
