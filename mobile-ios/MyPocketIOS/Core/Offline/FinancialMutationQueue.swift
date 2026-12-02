import Foundation
import Combine
import Network
import CryptoKit

enum FinancialSubmission: Equatable, Sendable { case applied, queued }

@MainActor
final class FinancialMutationQueue: ObservableObject {
    @Published private(set) var items: [OutboxMutation] = []
    @Published private(set) var revision = 0
    @Published private(set) var errorMessage: String?
    @Published private(set) var result: SyncDrainResult?
    @Published private(set) var isSyncing = false
    /// Counts receipts received in this session. A screen remembers the value at the start of
    /// the read it displays and keeps overlaying anything confirmed after it.
    @Published private(set) var ackSequence = 0
    private var acknowledgedIntents: [(sequence: Int, intent: OutboxMutation)] = []
    /// Last capability answer from this server, so the app knows what may be queued while offline.
    private(set) var capabilities: OfflineSyncCapabilitiesModel?
    private var capabilityDefaults: UserDefaults?
    private static var capabilityKey: String { "mypocket.sync-capabilities." + EnvironmentConfig.apiBaseURL.absoluteString }

    static func makeDefault(api: FinanceAPI, sessions: any SessionStore) throws -> FinancialMutationQueue {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let store = try OutboxStore(directory: support.appendingPathComponent("MyPocket/outbox", isDirectory: true),
            serverURL: EnvironmentConfig.apiBaseURL, keys: KeychainOutboxKeyProvider(service: "com.mypocket.outbox.keys"))
        let queue = FinancialMutationQueue(store: store, api: api, sessions: sessions)
        queue.capabilityDefaults = .standard
        queue.capabilities = UserDefaults.standard.data(forKey: capabilityKey)
            .flatMap { try? JSONDecoder().decode(OfflineSyncCapabilitiesModel.self, from: $0) }
        queue.isForeground = false
        queue.networkAvailable = false
        queue.reachability = FinancialReachability { [weak queue] available in
            Task { @MainActor in try? await queue?.networkChanged(isAvailable: available) }
        }
        return queue
    }

    private let store: OutboxStore
    private let api: any OfflineSyncAPI
    private let sessions: any SessionStore
    private let now: @Sendable () -> Date
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    private var ownerID: String?
    private var epoch: UInt64 = 0
    private var drainEpoch: UInt64?
    private var drainID: UUID?
    private var wakeID: UUID?
    private var wakeTask: Task<Void, Never>?
    private var reachability: FinancialReachability?
    private var isForeground = true
    private var networkAvailable = true
    private var resumeAuthPending = false
    private lazy var engine = SyncEngine(store: store, api: api, owner: { [sessions] in sessions.load()?.user.id }, now: now,
        invalidate: { [weak self] owner, ids in await self?.acknowledged(owner: owner, resourceIDs: ids) })

    init(store: OutboxStore, api: any OfflineSyncAPI, sessions: any SessionStore,
         now: @escaping @Sendable () -> Date = { Date() },
         sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) {
        self.store = store; self.api = api; self.sessions = sessions
        self.now = now; self.sleep = sleep
    }

    /// Fires after the overlay has changed (not while it is about to).
    var overlayChanges: AnyPublisher<Void, Never> {
        $items.map { _ in () }.merge(with: $ackSequence.map { _ in () })
            .receive(on: DispatchQueue.main).eraseToAnyPublisher()
    }
    var boundOwnerID: String? { ownerID }

    func adopt(_ capabilities: OfflineSyncCapabilitiesModel) {
        self.capabilities = capabilities
        if let data = try? JSONEncoder().encode(capabilities) { capabilityDefaults?.set(data, forKey: Self.capabilityKey) }
    }

    /// Best effort: offline keeps the previous answer.
    func refreshCapabilities() async {
        guard let ownerID, let latest = try? await api.syncCapabilities(ownerID: ownerID) else { return }
        adopt(latest)
    }

    /// Edits and deletes are queued only when this server has said it can replay them safely.
    /// Otherwise the caller keeps the online request.
    func canQueue(_ kind: LedgerChange.Kind) -> Bool {
        ownerID != nil && capabilities?.supports(operation: kind.rawValue) == true && capabilities?.clientIDs == true
    }

    /// Trip writes are queued only when the server advertised `travel_offline_v1`.
    var canQueueTravel: Bool { ownerID != nil && capabilities?.supportsTravelOffline == true && capabilities?.supports(operation: TravelChange.Kind.create.rawValue) == true }

    /// Unconfirmed intents plus those confirmed after the displayed read, oldest first.
    func overlay(since sequence: Int) -> [OutboxMutation] {
        let confirmed = acknowledgedIntents.filter { $0.sequence > sequence }.map(\.intent)
        let confirmedIDs = Set(confirmed.map(\.id))
        return (confirmed + items.filter { !confirmedIDs.contains($0.id) }).sorted { $0.createdAt < $1.createdAt }
    }

    /// A read may replace the displayed base only if no write could have landed while it ran;
    /// otherwise an unconfirmed change might be counted twice.
    func acceptsRead(startedAt sequence: Int) -> Bool {
        sequence == ackSequence && !items.contains { $0.attemptCount > 0 && [.sending, .retryWait, .blockedAuth].contains($0.state) }
    }

    func dependentCount(of id: UUID) -> Int { OutboxRules.dependents(of: id, in: items).count }

    /// The same key and ids for the same intent, so retrying a save never forks it.
    private static func derivedID(_ key: UUID, _ suffix: String) -> String {
        var bytes = Array(SHA256.hash(data: Data((key.uuidString + "|" + suffix).utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x40
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        let uuid = bytes.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
        return uuid.uuidString.lowercased()
    }

    private func identified(_ payload: OutboxPayload, key: UUID) -> OutboxPayload {
        guard capabilities?.clientIDs == true else { return payload }
        switch payload {
        case .transaction(var input):
            input.id = input.id ?? Self.derivedID(key, "row")
            return .transaction(input)
        case .transfer(var input):
            input.transferID = input.transferID ?? Self.derivedID(key, "pair")
            input.sourceID = input.sourceID ?? Self.derivedID(key, "source")
            input.destinationID = input.destinationID ?? Self.derivedID(key, "destination")
            return .transfer(input)
        case .change, .travel:
            return payload
        }
    }

    func updateLifecycle(ownerID: String?, isForeground: Bool) async throws {
        guard !Task.isCancelled else { return }
        let wasForeground = self.isForeground
        self.isForeground = isForeground
        if !isForeground { pausePublication() }
        await engine.setSuspended(!self.isForeground || !networkAvailable)
        guard !Task.isCancelled, self.isForeground == isForeground else { return }
        if self.ownerID != ownerID {
            try await activate(ownerID: ownerID)
        } else if isForeground && !wasForeground, let ownerID {
            let run = epoch
            try await refresh(owner: ownerID, epoch: run)
            if matches(owner: ownerID, epoch: run), !items.isEmpty { try await drain() }
        }
    }

    func networkChanged(isAvailable: Bool) async throws {
        let changed = networkAvailable != isAvailable
        networkAvailable = isAvailable
        if !isAvailable { pausePublication() }
        await engine.setSuspended(!isForeground || !networkAvailable)
        guard !Task.isCancelled, networkAvailable == isAvailable else { return }
        if changed && isAvailable && isForeground && !items.isEmpty {
            try await drain(reason: .network)
        }
    }

    deinit { wakeTask?.cancel() }

    func activate(ownerID: String?) async throws {
        guard !Task.isCancelled else { return }
        let previous = self.ownerID
        epoch &+= 1
        let activation = epoch
        cancelWake()
        self.ownerID = nil; items = []; errorMessage = nil; result = nil
        if previous != ownerID { acknowledgedIntents = [] }
        if let previous, previous != ownerID { try await engine.stop(accountID: previous) }
        guard epoch == activation, !Task.isCancelled else { return }
        guard let ownerID else { return }
        guard sessions.load()?.user.id == ownerID else { throw APIError.accountMismatch }
        self.ownerID = ownerID
        resumeAuthPending = true
        try await refresh(owner: ownerID, epoch: activation)
        if !items.isEmpty { try await drain(reason: .sameOwnerLogin) }
    }

    private var backgroundDrains: [Task<Void, Never>] = []

    /// Waits for every background sync started by `submit` so far (tests and shutdown).
    func settle() async {
        let pending = backgroundDrains
        backgroundDrains.removeAll()
        for task in pending { await task.value }
    }

    func submit(_ payload: OutboxPayload, key: UUID) async throws -> FinancialSubmission {
        guard let ownerID else { throw APIError.missingSession }
        guard sessions.load()?.user.id == ownerID else { throw APIError.accountMismatch }
        let submission = epoch
        let mutation = try await store.enqueue(accountID: ownerID, payload: identified(payload, key: key), key: key)
        return try await finishPersisted(mutation, owner: ownerID, submission: submission)
    }

    private func finishPersisted(_ mutation: OutboxMutation, owner ownerID: String, submission: UInt64) async throws -> FinancialSubmission {
        guard matches(owner: ownerID, epoch: submission) else { throw APIError.accountMismatch }
        try await refresh(owner: ownerID, epoch: submission)
        // Local-first: the save is complete once the mutation is durable on this device.
        // Sync runs in the background and publishes through `items`/`revision`; no online
        // fallback/new key is permitted for a persisted mutation.
        // Not chained: a hung transport for one owner must never delay another owner's sync.
        let task = Task { [weak self] in
            guard let self else { return }
            do { try await self.drain() }
            catch {
                guard self.matches(owner: ownerID, epoch: submission) else { return }
                self.errorMessage = "Bản nháp đã lưu trên thiết bị, nhưng chưa thể đồng bộ."
            }
        }
        backgroundDrains.append(task)
        return .queued
    }

    func drain(reason: SyncTriggerReason = .foreground) async throws {
        guard !Task.isCancelled, isForeground, networkAvailable, !items.isEmpty else { return }
        guard drainEpoch != epoch else { return }
        guard let ownerID else { return }
        guard sessions.load()?.user.id == ownerID else { throw APIError.accountMismatch }
        let run = epoch
        let id = UUID()
        cancelWake()
        drainID = id
        drainEpoch = run
        isSyncing = true
        var completed = false
        defer {
            if drainID == id {
                drainID = nil; drainEpoch = nil; isSyncing = false
                if completed { scheduleNextWake() }
            }
        }
        errorMessage = nil
        await engine.observeCapabilities { [weak self] value in await self?.adopt(value) }
        let result = try await engine.trigger(accountID: ownerID, reason: resumeAuthPending ? .sameOwnerLogin : reason)
        guard matches(owner: ownerID, epoch: run), drainID == id else { return }
        if result != .stopped { resumeAuthPending = false }
        self.result = result
        try await refresh(owner: ownerID, epoch: run)
        completed = true
    }

    func retryNow(id: UUID) async throws {
        let owner = try boundOwner(), run = epoch
        try await store.retryNow(accountID: owner, id: id)
        guard matches(owner: owner, epoch: run) else { throw APIError.accountMismatch }
        try await refresh(owner: owner, epoch: run)
        try await drain(reason: .manualRetry)
    }
    func discard(id: UUID) async throws {
        let owner = try boundOwner(), run = epoch
        try await store.discard(accountID: owner, id: id)
        guard matches(owner: owner, epoch: run) else { throw APIError.accountMismatch }
        try await refresh(owner: owner, epoch: run)
        scheduleNextWake()
    }
    func replaceRejected(id: UUID, payload: OutboxPayload, key: UUID) async throws -> FinancialSubmission {
        let owner = try boundOwner(), run = epoch
        let child = try await store.replaceRejected(accountID: owner, id: id, payload: payload, key: key)
        return try await finishPersisted(child, owner: owner, submission: run)
    }

    private func boundOwner() throws -> String {
        guard let ownerID else { throw APIError.missingSession }
        guard sessions.load()?.user.id == ownerID else { throw APIError.accountMismatch }
        return ownerID
    }

    func stop() async throws {
        let previous = ownerID
        epoch &+= 1
        cancelWake()
        drainID = nil; drainEpoch = nil; isSyncing = false
        ownerID = nil; items = []; result = nil; errorMessage = nil
        if let previous { try await engine.stop(accountID: previous) }
    }

    private func cancelWake() {
        wakeID = nil
        wakeTask?.cancel(); wakeTask = nil
    }

    private func pausePublication() {
        cancelWake()
        drainID = nil; drainEpoch = nil; isSyncing = false
    }

    private func scheduleNextWake() {
        cancelWake()
        guard isForeground, networkAvailable, drainID == nil, let ownerID,
              matches(owner: ownerID, epoch: epoch),
              let head = OutboxRules.nextEligible(items).map({ items[$0] }),
              head.state != .blockedAuth else { return }
        let due: Date
        switch head.state {
        case .sending: guard let at = head.leaseExpiresAt else { return }; due = at
        case .retryWait: guard let at = head.nextAttemptAt else { return }; due = at
        default: due = now()
        }
        var delay = max(0.25, due.timeIntervalSince(now()))
        if result == .unsupported { delay = max(30, delay) }
        guard delay.isFinite else { return }
        let id = UUID(), run = epoch, sleep = self.sleep
        wakeID = id
        wakeTask = Task { [weak self] in
            do { try await sleep(delay) } catch { return }
            guard !Task.isCancelled, let self, self.wakeID == id,
                  self.matches(owner: ownerID, epoch: run), self.isForeground, self.networkAvailable else { return }
            self.wakeID = nil; self.wakeTask = nil
            do { try await self.drain() }
            catch {
                if self.matches(owner: ownerID, epoch: run) {
                    self.errorMessage = "Bản nháp vẫn được giữ; chưa thể đồng bộ. Hãy thử lại."
                }
            }
        }
    }

    private func matches(owner: String, epoch: UInt64) -> Bool {
        self.epoch == epoch && ownerID == owner && sessions.load()?.user.id == owner
    }

    private func refresh(owner: String, epoch: UInt64) async throws {
        let rows = try await store.items(accountID: owner)
        guard matches(owner: owner, epoch: epoch) else { return }
        items = rows.filter { $0.state != .applied && $0.state != .cancelled }
    }

    private func acknowledged(owner: String, resourceIDs: [String]) async {
        guard ownerID == owner, sessions.load()?.user.id == owner else { return }
        let known = Set(acknowledgedIntents.map(\.intent.id))
        let confirmed = (try? await store.items(accountID: owner))?.last {
            $0.state == .applied && $0.serverResourceIDs == resourceIDs && !known.contains($0.id)
        }
        guard ownerID == owner else { return }
        if let confirmed {
            ackSequence += 1
            acknowledgedIntents.append((ackSequence, confirmed))
            if acknowledgedIntents.count > 200 { acknowledgedIntents.removeFirst() }
        }
        revision &+= 1
    }
}

/// SDK reachability is a wake hint only; capability/auth/receipt remain authoritative.
private final class FinancialReachability: @unchecked Sendable {
    private let monitor = NWPathMonitor()
    init(onChange: @escaping @Sendable (Bool) -> Void) {
        monitor.pathUpdateHandler = { path in onChange(path.status == .satisfied) }
        monitor.start(queue: DispatchQueue(label: "com.mypocket.offline.reachability"))
    }
    deinit { monitor.cancel() }
}
