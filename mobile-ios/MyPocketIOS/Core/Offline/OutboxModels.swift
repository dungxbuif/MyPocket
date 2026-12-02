import Foundation

enum OutboxStoreError: Error, Equatable { case storageUnavailable, keyUnavailable, corruptStore, unsupportedVersion, invalidAccount, invalidPayload, intentConflict, leaseLost, invalidState }
enum OutboxState: String, Codable, Sendable { case pending, sending, applied, retryWait, conflict, rejected, blockedAuth, cancelled }
enum OutboxPayload: Codable, Sendable {
    case transaction(TransactionInputModel)
    case transfer(TransferInputModel)
    case change(LedgerChange)
    case travel(TravelChange)

    var operation: String {
        switch self {
        case .transaction: "transaction.create"
        case .transfer: "transfer.create"
        case .change(let change): change.kind.rawValue
        case .travel(let change): change.kind.rawValue
        }
    }

    /// Rows this intent creates, changes or removes. A later intent touching one of them
    /// waits while an earlier one is in conflict or rejected.
    var writes: Set<String> {
        switch self {
        case .transaction(let input): Set([input.id].compactMap { $0 })
        case .transfer(let input): Set([input.transferID, input.sourceID, input.destinationID].compactMap { $0 })
        case .change(let change): Set([change.targetID] + change.rows.map(\.id))
        case .travel(let change): [change.eventID]
        }
    }

    /// Trips this intent needs to exist. If the intent that creates or removes the trip fails,
    /// this one waits with it instead of being sent against a missing trip.
    var references: Set<String> {
        switch self {
        case .transaction(let input): Set([input.travelEventID].compactMap { $0 })
        case .change(let change): change.kind == .travel ? Set([change.travelEventID].compactMap { $0 }) : []
        case .transfer, .travel: []
        }
    }

    /// Trips whose existence depends on this intent (see `references`).
    var shapesReferences: Set<String> {
        guard case .travel(let change) = self, change.kind == .create || change.kind == .delete else { return [] }
        return [change.eventID]
    }

    var usesClientIDs: Bool {
        switch self {
        case .transaction(let input): input.id != nil
        case .transfer(let input): input.transferID != nil || input.sourceID != nil || input.destinationID != nil
        case .change(let change): change.kind == .adjustment
        case .travel(let change): change.kind == .create
        }
    }

    func frozenForOutbox() -> OutboxPayload {
        switch self {
        case .transaction(var value):
            value.autoLinkTravel = false
            return .transaction(value)
        case .transfer, .change, .travel: return self
        }
    }

    func canonicalData() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    func hasSameContent(as other: OutboxPayload) throws -> Bool {
        func normalized(_ payload: OutboxPayload) throws -> OutboxPayload {
            func instant(_ value: String) throws -> String {
                let formatter = ISO8601DateFormatter()
                formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                var date = formatter.date(from: value)
                if date == nil { formatter.formatOptions = [.withInternetDateTime]; date = formatter.date(from: value) }
                guard let date else { throw OutboxStoreError.invalidPayload }
                return String(date.timeIntervalSince1970)
            }
            switch payload {
            case .transaction(var input): input.occurredAt = try instant(input.occurredAt); return .transaction(input)
            case .transfer(var input): input.occurredAt = try instant(input.occurredAt); return .transfer(input)
            case .change, .travel: return payload
            }
        }
        return try normalized(self).canonicalData() == normalized(other).canonicalData()
    }

    func validateNewIntent() throws {
        try validate()
        if case .transaction(let value) = self, value.categoryID == nil {
            throw OutboxStoreError.invalidPayload
        }
    }

    // Existing frozen intents retain their replay semantics. New drafts must use
    // validateNewIntent; tightening replay can strand legacy rows before HTTP.
    func validate() throws {
        if case .change(let change) = self {
            try change.validate()
            return
        }
        if case .travel(let change) = self {
            try change.validate()
            return
        }
        let amount: Int64
        let timestamp: String
        switch self {
        case .transaction(let value):
            guard ["income", "expense"].contains(value.type), Self.identifier(value.walletID),
                  value.categoryID.map(Self.identifier) ?? true,
                  value.jarID.map(Self.identifier) ?? true,
                  value.travelEventID.map(Self.identifier) ?? true else { throw OutboxStoreError.invalidPayload }
            amount = value.amount
            timestamp = value.occurredAt
        case .transfer(let value):
            guard Self.identifier(value.sourceWalletID), Self.identifier(value.destinationWalletID),
                  value.sourceWalletID != value.destinationWalletID else { throw OutboxStoreError.invalidPayload }
            amount = value.amount
            timestamp = value.occurredAt
        case .change, .travel:
            return
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var instant = formatter.date(from: timestamp)
        if instant == nil {
            formatter.formatOptions = [.withInternetDateTime]
            instant = formatter.date(from: timestamp)
        }
        guard amount > 0, instant != nil else { throw OutboxStoreError.invalidPayload }
    }

    private static func identifier(_ value: String) -> Bool {
        !value.isEmpty && value == value.trimmingCharacters(in: .whitespacesAndNewlines) && !value.contains("\0")
    }
}
struct OutboxMutation: Codable, Sendable {
    let id: UUID
    let accountID: String
    let idempotencyKey: String
    var payload: OutboxPayload
    let createdAt: Date
    var state: OutboxState
    var attemptCount: Int = 0
    var nextAttemptAt: Date?
    var leaseID: UUID?
    var leaseExpiresAt: Date?
    var lastErrorCode: String?
    var serverResourceIDs: [String] = []
    var supersedesID: UUID? = nil
    /// Row versions confirmed by the receipt; later edits of the same row start from them.
    var serverVersions: [String: Int64]? = nil
}

enum OutboxOutcome: Sendable {
    case applied(resourceIDs: [String])
    case retry(at: Date, errorCode: String)
    case conflict(errorCode: String)
    case rejected(errorCode: String)
}

enum OutboxAcknowledgementError: Error, Equatable { case invalidReceipt, invalidResource, invalidLease }

enum OutboxAcknowledgement {
    static func validate(_ mutation: OutboxMutation, resources: [TransactionModel], meta: JSONValue?) throws -> [String] {
        guard mutation.state == .sending, mutation.leaseID != nil, mutation.leaseExpiresAt != nil else {
            throw OutboxAcknowledgementError.invalidLease
        }
        guard case .object(let metadata) = meta, case .object(let receipt) = metadata["mutation"],
              case .string(let key) = receipt["idempotency_key"], key == mutation.idempotencyKey,
              case .string(let operation) = receipt["operation"], operation == mutation.payload.operation,
              case .string("applied") = receipt["status"], case .bool = receipt["replayed"] else {
            throw OutboxAcknowledgementError.invalidReceipt
        }
        guard !resources.isEmpty, resources.allSatisfy({ !$0.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.ownerID == mutation.accountID }),
              Set(resources.map(\.id)).count == resources.count else { throw OutboxAcknowledgementError.invalidResource }
        switch mutation.payload {
        case .change, .travel:
            throw OutboxAcknowledgementError.invalidReceipt
        case .transaction(let input):
            guard input.autoLinkTravel == false, resources.count == 1, let row = resources.first,
                  row.walletID == input.walletID, row.type == input.type, row.amount == input.amount,
                  row.categoryID == input.categoryID, row.jarID == input.jarID,
                  row.travelEventID == input.travelEventID,
                  row.includedInReports == input.includedInReports,
                  row.transferID == nil, sameInstant(row.occurredAt, input.occurredAt) else {
                throw OutboxAcknowledgementError.invalidResource
            }
            return [row.id]
        case .transfer(let input):
            guard resources.count == 2,
                  let source = resources.first(where: { $0.walletID == input.sourceWalletID }),
                  let destination = resources.first(where: { $0.walletID == input.destinationWalletID }),
                  source.id != destination.id, source.type == "expense", destination.type == "income",
                  let pair = source.transferID, !pair.isEmpty, destination.transferID == pair,
                  resources.allSatisfy({ $0.amount == input.amount && !$0.includedInReports && sameInstant($0.occurredAt, input.occurredAt) }) else {
                throw OutboxAcknowledgementError.invalidResource
            }
            return [source.id, destination.id]
        }
    }

    static func receipt(_ mutation: OutboxMutation, change: LedgerChange, meta: JSONValue?) throws -> OutboxReceipt {
        guard case .object(let metadata) = meta, case .object(let receipt) = metadata["mutation"],
              case .string(let key) = receipt["idempotency_key"], key == mutation.idempotencyKey,
              case .string(let operation) = receipt["operation"], operation == mutation.payload.operation,
              case .string("applied") = receipt["status"], case .array(let resources) = receipt["resources"] else {
            throw OutboxAcknowledgementError.invalidReceipt
        }
        var ids: [String] = [], versions: [String: Int64] = [:]
        for resource in resources {
            guard case .object(let fields) = resource, case .string(let id) = fields["id"], !id.isEmpty,
                  let version = fields["version"]?.integerValue else { throw OutboxAcknowledgementError.invalidResource }
            ids.append(id); versions[id] = version
        }
        let expected = change.kind == .adjustment ? [change.targetID] : change.rows.map(\.id)
        guard !ids.isEmpty, Set(expected).isSubset(of: Set(ids)) else { throw OutboxAcknowledgementError.invalidResource }
        return OutboxReceipt(resourceIDs: ids, versions: versions)
    }

    private static func sameInstant(_ lhs: String, _ rhs: String) -> Bool {
        func parse(_ value: String) -> Date? {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let instant = formatter.date(from: value) { return instant }
            formatter.formatOptions = [.withInternetDateTime]
            return formatter.date(from: value)
        }
        guard let first = parse(lhs), let second = parse(rhs) else { return false }
        return first == second
    }
}

/// A version-checked change to existing ledger rows (or a balance adjustment), sent with
/// Mutation-Contract 2. `rows` is what the owner saw when making the change.
struct LedgerChange: Codable, Sendable {
    enum Kind: String, Codable, Sendable, CaseIterable {
        case update = "transaction.update"
        case delete = "transaction.delete"
        case travel = "transaction.travel"
        case transferUpdate = "transfer.update"
        case transferDelete = "transfer.delete"
        case adjustment = "adjustment.create"

        var removesRows: Bool { self == .delete || self == .transferDelete }
    }

    var kind: Kind
    /// Transaction id, transfer id, or the new adjustment's id.
    var targetID: String
    var rows: [TransactionModel] = []
    /// nil means "use the version from the receipt of the previous change to this row".
    var expectedVersion: Int64? = nil
    var update: TransactionInputModel? = nil
    var transfer: TransferUpdateInputModel? = nil
    var adjustment: AdjustmentInputModel? = nil
    var travelEventID: String? = nil

    static func version(of rows: [TransactionModel]) -> Int64? {
        rows.isEmpty ? nil : rows.map { max($0.version ?? 1, 1) }.max()
    }

    func validate() throws {
        guard !targetID.isEmpty, expectedVersion.map({ $0 > 0 }) ?? true else { throw OutboxStoreError.invalidPayload }
        switch kind {
        case .update: guard let update, update.amount > 0 else { throw OutboxStoreError.invalidPayload }
        case .transferUpdate: guard let transfer, transfer.amount > 0 else { throw OutboxStoreError.invalidPayload }
        case .adjustment: guard let adjustment, adjustment.amount > 0, adjustment.id == targetID else { throw OutboxStoreError.invalidPayload }
        case .delete, .transferDelete, .travel: break
        }
    }
}

/// A write to a travel event. Travel rows carry no version: creates use the client's id and every
/// other write sets an absolute state, so replaying one is harmless.
struct TravelChange: Codable, Sendable {
    enum Kind: String, Codable, Sendable, CaseIterable {
        case create = "travel.create"
        case update = "travel.update"
        case delete = "travel.delete"
        case activate = "travel.activate"
        case deactivate = "travel.deactivate"
        case complete = "travel.complete"
        case reopen = "travel.reopen"
    }

    var kind: Kind
    /// For `create` this is chosen by the app, so queued transactions can refer to the new trip.
    var eventID: String
    /// The whole form for `create` and `update`.
    var input: TravelEventInputModel? = nil

    func validate() throws {
        guard !eventID.isEmpty, eventID == eventID.trimmingCharacters(in: .whitespacesAndNewlines), !eventID.contains("\0") else { throw OutboxStoreError.invalidPayload }
        switch kind {
        case .create, .update:
            guard let input, TravelEventDraftValidator.isValid(name: input.name, startsOn: input.startsOn ?? "", endsOn: input.endsOn ?? "") else { throw OutboxStoreError.invalidPayload }
        case .delete, .activate, .deactivate, .complete, .reopen:
            break
        }
    }
}

/// The trip an intent targets no longer exists on the server (deleted on another device).
enum TravelOutboxError: Error, Equatable { case eventGone }

struct OutboxReceipt: Sendable {
    let resourceIDs: [String]
    var versions: [String: Int64] = [:]
}

/// Ordering rules shared by the store, the engine and the screens.
enum OutboxRules {
    private static let waiting: Set<OutboxState> = [.pending, .sending, .retryWait, .blockedAuth]

    /// Intents that must wait because an earlier intent on the same row failed (or waits on one that did).
    static func heldIDs(_ items: [OutboxMutation]) -> Set<UUID> {
        var blocked: Set<String> = []
        var blockedTrips: Set<String> = []
        var held: Set<UUID> = []
        for item in items {
            if item.state == .conflict || item.state == .rejected {
                blocked.formUnion(item.payload.writes)
                blockedTrips.formUnion(item.payload.shapesReferences)
            } else if waiting.contains(item.state),
                      !blocked.isDisjoint(with: item.payload.writes) || !blockedTrips.isDisjoint(with: item.payload.references) {
                held.insert(item.id)
                blocked.formUnion(item.payload.writes)
                blockedTrips.formUnion(item.payload.shapesReferences)
            }
        }
        return held
    }

    static func nextEligible(_ items: [OutboxMutation]) -> Int? {
        let held = heldIDs(items)
        return items.firstIndex { waiting.contains($0.state) && !held.contains($0.id) }
    }

    /// Every later unfinished intent that builds on `id`, directly or through another one.
    static func dependents(of id: UUID, in items: [OutboxMutation]) -> Set<UUID> {
        guard let start = items.firstIndex(where: { $0.id == id }) else { return [] }
        var rows = items[start].payload.writes
        var trips = items[start].payload.shapesReferences
        var found: Set<UUID> = []
        for item in items[(start + 1)...] where waiting.union([.conflict, .rejected]).contains(item.state) {
            guard !rows.isDisjoint(with: item.payload.writes) || !trips.isDisjoint(with: item.payload.references) else { continue }
            found.insert(item.id)
            rows.formUnion(item.payload.writes)
            trips.formUnion(item.payload.shapesReferences)
        }
        return found
    }
}

/// What the screens show: the last server read with the unconfirmed intents applied on top.
/// Pure and idempotent, so an intent the read already contains changes nothing.
struct LedgerProjection {
    static let localIDPrefix = "local-"

    private(set) var rows: [TransactionModel]
    private(set) var balanceDeltas: [String: Int64] = [:]
    private(set) var pendingIDs: Set<String> = []

    init(base: [TransactionModel], intents: [OutboxMutation], ownerID: String?) {
        rows = base
        for intent in intents where intent.accountID == ownerID && ![.conflict, .rejected, .cancelled].contains(intent.state) {
            apply(intent)
        }
    }

    func wallets(_ base: [WalletModel]) -> [WalletModel] {
        guard !balanceDeltas.isEmpty else { return base }
        return base.map { wallet in
            var wallet = wallet
            wallet.currentBalance += balanceDeltas[wallet.id] ?? 0
            return wallet
        }
    }

    static func effect(_ row: TransactionModel) -> Int64 {
        switch row.type {
        case "income": row.amount
        case "expense": -row.amount
        case "adjustment": row.adjustmentDirection == "increase" ? row.amount : -row.amount
        default: 0
        }
    }

    private mutating func add(_ row: TransactionModel, confirmedAs serverIDs: [String], waiting: Bool) {
        guard !rows.contains(where: { $0.id == row.id || serverIDs.contains($0.id) }) else { return }
        rows.append(row)
        balanceDeltas[row.walletID, default: 0] += Self.effect(row)
        if waiting { pendingIDs.insert(row.id) }
    }

    private mutating func change(where matches: (TransactionModel) -> Bool, waiting: Bool, _ edit: (inout TransactionModel) -> Void) {
        for index in rows.indices where matches(rows[index]) {
            let before = rows[index]
            edit(&rows[index])
            balanceDeltas[before.walletID, default: 0] -= Self.effect(before)
            balanceDeltas[rows[index].walletID, default: 0] += Self.effect(rows[index])
            if waiting { pendingIDs.insert(before.id) }
        }
    }

    private mutating func remove(where matches: (TransactionModel) -> Bool) {
        for row in rows where matches(row) { balanceDeltas[row.walletID, default: 0] -= Self.effect(row) }
        rows.removeAll(where: matches)
    }

    private static func applyDetails(_ input: TransactionInputModel, to row: inout TransactionModel) {
        if let with = input.with { row.with = with.isEmpty ? nil : with }
        if let label = input.locationLabel { row.locationLabel = label.isEmpty ? nil : label }
        if let remindAt = input.remindAt { row.remindAt = remindAt.isEmpty ? nil : remindAt }
    }

    private mutating func apply(_ intent: OutboxMutation) {
        let waiting = intent.state != .applied
        let local = Self.localIDPrefix + intent.id.uuidString
        func row(_ id: String, _ wallet: String, _ type: String, _ amount: Int64, _ occurredAt: String, _ note: String?) -> TransactionModel {
            TransactionModel(id: id, ownerID: intent.accountID, walletID: wallet, type: type, amount: amount,
                             occurredAt: occurredAt, note: note, includedInReports: false,
                             createdAt: occurredAt, updatedAt: occurredAt, version: 1)
        }
        switch intent.payload {
        case .transaction(let input):
            var created = row(input.id ?? local, input.walletID, input.type, input.amount, input.occurredAt, input.note)
            created.categoryID = input.categoryID; created.jarID = input.jarID
            created.travelEventID = input.travelEventID; created.includedInReports = input.includedInReports
            Self.applyDetails(input, to: &created)
            add(created, confirmedAs: intent.serverResourceIDs, waiting: waiting)
        case .transfer(let input):
            var source = row(input.sourceID ?? local + "-out", input.sourceWalletID, "expense", input.amount, input.occurredAt, input.note)
            var destination = row(input.destinationID ?? local + "-in", input.destinationWalletID, "income", input.amount, input.occurredAt, input.note)
            source.transferID = input.transferID ?? local; destination.transferID = source.transferID
            add(source, confirmedAs: intent.serverResourceIDs, waiting: waiting)
            add(destination, confirmedAs: intent.serverResourceIDs, waiting: waiting)
        case .travel(let value):
            // Deleting a trip unlinks its rows; the server does the same.
            guard value.kind == .delete else { return }
            change(where: { $0.travelEventID == value.eventID }, waiting: false) { $0.travelEventID = nil }
        case .change(let value):
            switch value.kind {
            case .update:
                guard let input = value.update else { return }
                change(where: { $0.id == value.targetID }, waiting: waiting) { row in
                    row.walletID = input.walletID; row.categoryID = input.categoryID; row.jarID = input.jarID
                    row.type = input.type; row.amount = input.amount; row.occurredAt = input.occurredAt
                    row.note = input.note; row.includedInReports = input.includedInReports
                    Self.applyDetails(input, to: &row)
                }
            case .travel:
                change(where: { $0.id == value.targetID }, waiting: waiting) { $0.travelEventID = value.travelEventID }
            case .transferUpdate:
                guard let input = value.transfer else { return }
                change(where: { $0.transferID == value.targetID }, waiting: waiting) { row in
                    row.amount = input.amount; row.occurredAt = input.occurredAt; row.note = input.note
                }
            case .delete:
                remove(where: { $0.id == value.targetID })
            case .transferDelete:
                remove(where: { $0.transferID == value.targetID })
            case .adjustment:
                guard let input = value.adjustment else { return }
                var created = row(value.targetID, input.walletID, "adjustment", input.amount, input.occurredAt ?? "", input.note)
                created.adjustmentDirection = input.direction
                add(created, confirmedAs: intent.serverResourceIDs, waiting: waiting)
            }
        }
    }
}

/// The trip list the screens show: the last server read with unconfirmed trip intents on top.
/// Pure and idempotent, like `LedgerProjection`.
struct TravelProjection {
    private(set) var events: [TravelEventModel]
    private(set) var pendingIDs: Set<String> = []

    init(base: [TravelEventModel], intents: [OutboxMutation], ownerID: String?, now: Date = Date()) {
        events = base
        for intent in intents where intent.accountID == ownerID && ![.conflict, .rejected, .cancelled].contains(intent.state) {
            guard case .travel(let change) = intent.payload else { continue }
            apply(change, waiting: intent.state != .applied, at: intent.createdAt)
        }
    }

    /// Ids of trips whose creation is still only on this device.
    static func localOnly(_ intents: [OutboxMutation]) -> Set<String> {
        Set(intents.compactMap { item -> String? in
            guard item.state != .applied, item.state != .cancelled, case .travel(let change) = item.payload, change.kind == .create else { return nil }
            return change.eventID
        })
    }

    private mutating func edit(_ id: String, waiting: Bool, _ change: (inout TravelEventModel) -> Void) {
        guard let index = events.firstIndex(where: { $0.id == id }) else { return }
        change(&events[index])
        if waiting { pendingIDs.insert(id) }
    }

    private mutating func apply(_ change: TravelChange, waiting: Bool, at date: Date) {
        let stamp = ISO8601DateFormatter().string(from: date)
        switch change.kind {
        case .create:
            guard let input = change.input, !events.contains(where: { $0.id == change.eventID }) else { return }
            events.append(TravelEventModel(id: change.eventID, name: input.name, context: input.context, startsOn: input.startsOn,
                                           endsOn: input.endsOn, walletID: input.walletID, active: input.active,
                                           createdAt: stamp, updatedAt: stamp, iconKey: input.iconKey, completedAt: nil,
                                           spentTotal: 0, transactionCount: 0))
            if waiting { pendingIDs.insert(change.eventID) }
        case .update:
            guard let input = change.input else { return }
            edit(change.eventID, waiting: waiting) { event in
                event.name = input.name; event.context = input.context; event.startsOn = input.startsOn
                event.endsOn = input.endsOn; event.walletID = input.walletID; event.iconKey = input.iconKey
            }
        case .delete:
            events.removeAll { $0.id == change.eventID }
        case .activate:
            edit(change.eventID, waiting: waiting) { if !$0.isCompleted { $0.active = true } }
        case .deactivate:
            edit(change.eventID, waiting: waiting) { $0.active = false }
        case .complete:
            edit(change.eventID, waiting: waiting) { $0.completedAt = stamp; $0.active = false }
        case .reopen:
            edit(change.eventID, waiting: waiting) { $0.completedAt = nil }
        }
    }
}
