import Foundation

final class FinanceAPI: @unchecked Sendable {
    let client: APIClient

    init(client: APIClient = APIClient()) {
        self.client = client
    }

    private func body<T: Encodable>(_ value: T) throws -> Data {
        try JSONEncoder.mypocket.encode(value)
    }

    func login(email: String, password: String) async throws -> LoginOutput {
        try await client.send(
            APIRequest<LoginOutput>(
                path: "/login",
                method: .post,
                body: try body(LoginRequest(email: email, password: password)),
                auth: .none
            )
        )
    }

    func wallets(ownerID: String? = nil) async throws -> [WalletModel] {
        try await client.send(APIRequest(path: "/wallets", expectedOwnerID: ownerID))
    }

    func syncCapabilities(ownerID: String? = nil) async throws -> OfflineSyncCapabilitiesModel {
        try await client.send(APIRequest(path: "/sync/capabilities", expectedOwnerID: ownerID))
    }

    func enrollDevice(password: String, deviceID: String, deviceName: String) async throws -> DeviceEnrollmentResponse {
        struct Input: Encodable { let password: String; let deviceID: String; let deviceName: String }
        return try await client.send(APIRequest(path: "/auth/devices", method: .post, body: try body(Input(password: password, deviceID: deviceID, deviceName: deviceName))))
    }

    func loginWithDevice(id: String, secret: String) async throws -> LoginOutput {
        struct Input: Encodable { let id: String; let secret: String }
        return try await client.send(APIRequest(path: "/auth/device-login", method: .post, body: try body(Input(id: id, secret: secret)), auth: .none))
    }

    func revokeDevice(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/auth/devices/\(id)", method: .delete))
    }

    func logout(refreshToken: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/auth/logout", method: .post, body: try body(RefreshRequest(refreshToken: refreshToken))))
    }

    func notifications() async throws -> [NotificationModel] {
        try await client.send(APIRequest(path: "/notifications"))
    }

    func markNotificationRead(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/notifications/\(id)/read", method: .post))
    }

    func createBankNotificationDeviceAuthority(ttlSeconds: Int = 30 * 24 * 60 * 60, expectedOwnerID: String? = nil) async throws -> BankNotificationDeviceAuthorityModel {
        struct Input: Encodable { let ttlSeconds: Int }
        return try await client.send(APIRequest(path: "/notification-imports/device-authority", method: .post, body: try body(Input(ttlSeconds: ttlSeconds)), expectedOwnerID: expectedOwnerID))
    }

    func revokeBankNotificationDeviceAuthority(id: String, expectedOwnerID: String? = nil) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/notification-imports/device-authority/\(id)", method: .delete, expectedOwnerID: expectedOwnerID))
    }

    func submitBankNotificationImport(_ input: BankNotificationImportInputModel, idempotencyKey: String, auth: APIAuth = .session, expectedOwnerID: String? = nil, expectedSessionOwnerID: String? = nil) async throws -> BankNotificationImportModel {
        try await client.send(APIRequest(path: "/notification-imports", method: .post, body: try body(input), auth: auth, idempotencyKey: idempotencyKey, expectedOwnerID: expectedOwnerID, expectedSessionOwnerID: expectedSessionOwnerID))
    }

    func bankNotificationImports(limit: Int = 50) async throws -> [BankNotificationImportModel] {
        try await client.send(APIRequest(path: "/notification-imports?limit=\(max(1, min(limit, 100)))"))
    }

    func approveBankNotificationImport(id: String, walletID: String? = nil, categoryID: String? = nil, includedInReports: Bool? = nil, idempotencyKey: String) async throws -> BankNotificationImportModel {
        struct Input: Encodable {
            let walletID: String?
            let categoryID: String?
            let includedInReports: Bool?
            enum CodingKeys: String, CodingKey {
                case walletID = "wallet_id"
                case categoryID = "category_id"
                case includedInReports = "included_in_reports"
            }
        }
        return try await client.send(APIRequest(path: "/notification-imports/\(id)/approve", method: .post, body: try body(Input(walletID: walletID, categoryID: categoryID, includedInReports: includedInReports)), idempotencyKey: idempotencyKey))
    }

    func rejectBankNotificationImport(id: String) async throws -> BankNotificationImportModel {
        try await client.send(APIRequest(path: "/notification-imports/\(id)/reject", method: .post))
    }

    /// Registers the current APNs token as owner-scoped metadata. This does
    /// not imply that APNs delivery is configured; the server response only
    /// contains registration metadata and never echoes the provider token.
    func registerPushToken(
        deviceID: String,
        deviceName: String,
        token: String,
        environment: String,
        idempotencyKey: String? = nil
    ) async throws -> PushTokenRegistrationModel {
        struct Input: Encodable {
            let deviceID: String
            let deviceName: String
            let platform: String
            let environment: String
            let token: String
        }
        let input = Input(deviceID: deviceID, deviceName: deviceName, platform: "ios", environment: environment, token: token)
        return try await client.send(APIRequest(
            path: "/notifications/devices",
            method: .post,
            body: try body(input),
            idempotencyKey: idempotencyKey ?? UUID().uuidString
        ))
    }

    func revokePushToken(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/notifications/devices/\(id)", method: .delete))
    }

    func createWallet(_ input: WalletModelInput, idempotencyKey: String? = nil) async throws -> WalletModel {
        try await client.send(APIRequest(path: "/wallets", method: .post, body: try body(input), idempotencyKey: idempotencyKey ?? UUID().uuidString))
    }

    func updateWallet(id: String, input: WalletModelInput) async throws -> WalletModel {
        try await client.send(APIRequest(path: "/wallets/\(id)", method: .patch, body: try body(input)))
    }

    func deleteWallet(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/wallets/\(id)", method: .delete))
    }

    func categories(ownerID: String? = nil) async throws -> [CategoryModel] {
        try await client.send(APIRequest(path: "/categories", expectedOwnerID: ownerID))
    }

    func createCategory(_ input: CategoryModelInput) async throws -> CategoryModel {
        try await client.send(APIRequest(path: "/categories", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func updateCategory(id: String, input: CategoryModelInput) async throws -> CategoryModel {
        try await client.send(APIRequest(path: "/categories/\(id)", method: .patch, body: try body(input)))
    }

    func updateCategoryWallets(id: String, walletIDs: [String]) async throws -> CategoryModel {
        try await client.send(
            APIRequest(
                path: "/categories/\(id)/wallets",
                method: .patch,
                body: try body(["wallet_ids": walletIDs.sorted()])
            )
        )
    }

    func setCategoryActive(id: String, active: Bool) async throws -> CategoryModel {
        try await client.send(
            APIRequest(
                path: "/categories/\(id)/status",
                method: .patch,
                body: try body(["is_active": active])
            )
        )
    }

    func deleteCategory(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/categories/\(id)", method: .delete))
    }

    func transactions(ownerID: String? = nil) async throws -> [TransactionModel] {
        try await client.send(APIRequest(path: "/transactions", expectedOwnerID: ownerID))
    }

    /// Ordinary expenses assigned to one jar, or `jarID == "unassigned"` for expenses without a jar.
    func transactions(jarID: String, ownerID: String? = nil) async throws -> [TransactionModel] {
        let escaped = jarID.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? jarID
        return try await client.send(APIRequest(path: "/transactions?jar_id=\(escaped)", expectedOwnerID: ownerID))
    }

    /// Additive report read. Older deployments may return 404; native callers
    /// should fall back to existing aggregate endpoints, never to a full
    /// ledger read just to draw a chart.
    func monthlyReport(month: String, walletID: String? = nil, granularity: String = "day", ownerID: String? = nil) async throws -> MonthlyReportModel {
        var items = [URLQueryItem(name: "month", value: month), URLQueryItem(name: "granularity", value: granularity)]
        if let walletID { items.append(URLQueryItem(name: "wallet_id", value: walletID)) }
        var components = URLComponents()
        components.queryItems = items
        return try await client.send(APIRequest(path: "/reports/monthly?\(components.percentEncodedQuery ?? "")", expectedOwnerID: ownerID))
    }

    /// Last known report for this scope (disk), shown before the server answers.
    func cachedMonthlyReport(month: String, walletID: String? = nil, granularity: String = "day", ownerID: String? = nil) async -> MonthlyReportModel? {
        var items = [URLQueryItem(name: "month", value: month), URLQueryItem(name: "granularity", value: granularity)]
        if let walletID { items.append(URLQueryItem(name: "wallet_id", value: walletID)) }
        var components = URLComponents()
        components.queryItems = items
        return await client.cached(APIRequest(path: "/reports/monthly?\(components.percentEncodedQuery ?? "")", expectedOwnerID: ownerID))
    }

    func monthlyReportTransactions(month: String, walletID: String? = nil, categoryID: String? = nil, kind: String = "all", offset: Int, ownerID: String?) async throws -> ReportTransactionPageModel {
        var items = [URLQueryItem(name: "month", value: month), URLQueryItem(name: "kind", value: kind), URLQueryItem(name: "limit", value: "50"), URLQueryItem(name: "offset", value: String(offset))]
        if let walletID { items.append(URLQueryItem(name: "wallet_id", value: walletID)) }
        if let categoryID { items.append(URLQueryItem(name: "category_id", value: categoryID)) }
        return try await client.send(APIRequest(path: reportPath("/reports/monthly/transactions", query: items), expectedOwnerID: ownerID))
    }

    func monthlyReportTransactions(snapshotID: String, targetID: String, offset: Int, ownerID: String?) async throws -> ReportTransactionPageModel {
        let items = [URLQueryItem(name: "snapshot_id", value: snapshotID), URLQueryItem(name: "target_id", value: targetID), URLQueryItem(name: "limit", value: "50"), URLQueryItem(name: "offset", value: String(offset))]
        return try await client.send(APIRequest(path: reportPath("/reports/monthly/transactions", query: items), expectedOwnerID: ownerID))
    }

    func requestReportAnalysis(_ input: ReportAnalysisRequestModel) async throws -> ReportAnalysisModel {
        try await client.send(APIRequest(path: "/reports/analyses", method: .post, body: try body(input), idempotencyKey: input.clientRequestID))
    }

    func reportAnalysis(requestID: String) async throws -> ReportAnalysisModel {
        let escaped = requestID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? requestID
        return try await client.send(APIRequest(path: "/reports/analyses/\(escaped)"))
    }

    func latestReportAnalysis(snapshotID: String) async throws -> ReportAnalysisLatestModel {
        let path = reportPath("/reports/analyses/latest", query: [URLQueryItem(name: "snapshot_id", value: snapshotID)])
        return try await client.send(APIRequest(path: path))
    }

    func cancelReportAnalysis(requestID: String) async throws {
        let escaped = requestID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? requestID
        let _: ReportAnalysisModel = try await client.send(APIRequest(path: "/reports/analyses/\(escaped)/cancel", method: .post))
    }

    func applyOutboxReceipt(_ mutation: OutboxMutation) async throws -> OutboxReceipt {
        guard case .change(let change) = mutation.payload else {
            return OutboxReceipt(resourceIDs: try await applyOutbox(mutation))
        }
        guard mutation.state == .sending, mutation.leaseID != nil,
              let expires = mutation.leaseExpiresAt, expires > Date() else {
            throw OutboxAcknowledgementError.invalidLease
        }
        try mutation.payload.validate()
        var request = try contractRequest(change, mutation: mutation)
        request.usesMutationContract = true
        do {
            let response: APIEnvelope<JSONValue> = try await client.sendEnvelope(request)
            return try OutboxAcknowledgement.receipt(mutation, change: change, meta: response.meta)
        } catch let error as APIError where change.kind.removesRows && error.httpStatus == 404 {
            // Already gone: the owner's intent is satisfied.
            return OutboxReceipt(resourceIDs: change.rows.isEmpty ? [change.targetID] : change.rows.map(\.id))
        }
    }

    private func contractRequest(_ change: LedgerChange, mutation: OutboxMutation) throws -> APIRequest<JSONValue> {
        struct Version: Encodable { let expectedVersion: Int64 }
        struct Travel: Encodable { let eventID: String?; let expectedVersion: Int64 }
        struct Transfer: Encodable { let amount: Int64; let occurredAt: String; let note: String?; let expectedVersion: Int64 }
        let target = change.targetID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? change.targetID
        func version() throws -> Int64 {
            guard let value = change.expectedVersion else { throw OutboxStoreError.invalidPayload }
            return value
        }
        let path: String, method: HTTPMethod, payload: Data
        switch change.kind {
        case .update:
            guard var input = change.update else { throw OutboxStoreError.invalidPayload }
            input.expectedVersion = try version(); input.id = nil
            (path, method, payload) = ("/transactions/\(target)", .patch, try outboxBody(input))
        case .delete:
            (path, method, payload) = ("/transactions/\(target)", .delete, try outboxBody(Version(expectedVersion: version())))
        case .travel:
            (path, method, payload) = ("/transactions/\(target)/travel", .patch, try outboxBody(Travel(eventID: change.travelEventID, expectedVersion: version())))
        case .transferUpdate:
            guard let input = change.transfer else { throw OutboxStoreError.invalidPayload }
            (path, method, payload) = ("/transactions/transfer/\(target)", .patch,
                try outboxBody(Transfer(amount: input.amount, occurredAt: input.occurredAt, note: input.note, expectedVersion: version())))
        case .transferDelete:
            (path, method, payload) = ("/transactions/transfer/\(target)", .delete, try outboxBody(Version(expectedVersion: version())))
        case .adjustment:
            guard let input = change.adjustment else { throw OutboxStoreError.invalidPayload }
            (path, method, payload) = ("/transactions/adjustment", .post, try outboxBody(input))
        }
        return APIRequest(path: path, method: method, body: payload, idempotencyKey: mutation.idempotencyKey, expectedOwnerID: mutation.accountID)
    }

    func applyOutbox(_ mutation: OutboxMutation) async throws -> [String] {
        guard mutation.state == .sending, mutation.leaseID != nil,
              let expires = mutation.leaseExpiresAt, expires > Date() else {
            throw OutboxAcknowledgementError.invalidLease
        }
        try mutation.payload.validate()
        switch mutation.payload {
        case .change:
            return try await applyOutboxReceipt(mutation).resourceIDs
        case .travel(let change):
            return try await applyTravel(change, mutation: mutation)
        case .transaction(let input):
            guard input.autoLinkTravel == false else { throw OutboxStoreError.invalidPayload }
            let response: APIEnvelope<TransactionModel> = try await client.sendEnvelope(APIRequest(
                path: "/transactions", method: .post, body: try outboxBody(input),
                idempotencyKey: mutation.idempotencyKey, expectedOwnerID: mutation.accountID))
            return try OutboxAcknowledgement.validate(mutation, resources: [response.data], meta: response.meta)
        case .transfer(let input):
            let response: APIEnvelope<[TransactionModel]> = try await client.sendEnvelope(APIRequest(
                path: "/transactions/transfer", method: .post, body: try outboxBody(input),
                idempotencyKey: mutation.idempotencyKey, expectedOwnerID: mutation.accountID))
            return try OutboxAcknowledgement.validate(mutation, resources: response.data, meta: response.meta)
        }
    }

    /// Trip writes are absolute (or keyed by the client's id), so a retry after a lost reply is harmless.
    /// A trip deleted elsewhere is reported as `TravelOutboxError.eventGone`, except for a delete,
    /// whose goal is already met.
    private func applyTravel(_ change: TravelChange, mutation: OutboxMutation) async throws -> [String] {
        let target = change.eventID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? change.eventID
        func request(_ path: String, _ method: HTTPMethod, body: Data? = nil) -> APIRequest<TravelEventModel> {
            APIRequest(path: path, method: method, body: body, idempotencyKey: mutation.idempotencyKey, expectedOwnerID: mutation.accountID)
        }
        do {
            switch change.kind {
            case .create:
                guard var input = change.input else { throw OutboxStoreError.invalidPayload }
                input.id = change.eventID
                let created: APIEnvelope<TravelEventModel> = try await client.sendEnvelope(request("/travel/events", .post, body: try outboxBody(input)))
                guard created.data.id == change.eventID else { throw OutboxAcknowledgementError.invalidResource }
            case .update:
                guard var input = change.input else { throw OutboxStoreError.invalidPayload }
                input.id = nil
                input.context = input.context ?? ""; input.startsOn = input.startsOn ?? ""; input.endsOn = input.endsOn ?? ""
                let _: APIEnvelope<TravelEventModel> = try await client.sendEnvelope(request("/travel/events/\(target)", .patch, body: try outboxBody(input)))
            case .activate, .deactivate, .complete, .reopen:
                let action = [TravelChange.Kind.activate: "activate", .deactivate: "deactivate", .complete: "complete", .reopen: "reopen"][change.kind] ?? ""
                let _: APIEnvelope<TravelEventModel> = try await client.sendEnvelope(request("/travel/events/\(target)/\(action)", .post))
            case .delete:
                let _: EmptyResponse = try await client.send(APIRequest(path: "/travel/events/\(target)", method: .delete,
                                                                         idempotencyKey: mutation.idempotencyKey, expectedOwnerID: mutation.accountID))
            }
        } catch let error as APIError where error.httpStatus == 404 {
            if change.kind == .delete { return [change.eventID] }
            throw TravelOutboxError.eventGone
        }
        return [change.eventID]
    }

    private func outboxBody<T: Encodable>(_ input: T) throws -> Data {
        let encoder = JSONEncoder.mypocket
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(input)
    }

    func createTransaction(_ input: TransactionInputModel) async throws -> TransactionModel {
        try await client.send(APIRequest(path: "/transactions", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func updateTransaction(id: String, input: TransactionInputModel) async throws -> TransactionModel {
        try await client.send(APIRequest(path: "/transactions/\(id)", method: .patch, body: try body(input)))
    }

    func createObligation(_ input: ObligationInputModel, idempotencyKey: String = UUID().uuidString, expectedOwnerID: String? = nil) async throws -> ObligationModel {
        try await client.send(APIRequest(
            path: "/obligations",
            method: .post,
            body: try body(input),
            idempotencyKey: idempotencyKey,
            expectedOwnerID: expectedOwnerID
        ))
    }

    func obligations() async throws -> [ObligationModel] {
        try await client.send(APIRequest(path: "/obligations"))
    }

    /// Archived (settled or put away) debts with their repayment history.
    func archivedObligations() async throws -> [ObligationModel] {
        try await client.send(APIRequest(path: "/obligations?archived=true"))
    }

    /// Removes the link only; the transaction stays in the ledger.
    func unlinkObligationRepayment(obligationID: String, transactionID: String) async throws -> ObligationModel {
        try await client.send(APIRequest(
            path: "/obligations/\(obligationID)/repayments/\(transactionID)",
            method: .delete
        ))
    }

    func updateObligation(id: String, input: ObligationUpdateInputModel) async throws -> ObligationModel {
        let escaped = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await client.send(APIRequest(path: "/obligations/\(escaped)", method: .patch, body: try body(input)))
    }

    func archiveObligation(id: String, expectedVersion: Int64) async throws {
        let escaped = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let _: EmptyResponse = try await client.send(APIRequest(
            path: "/obligations/\(escaped)/archive",
            method: .post,
            body: try body(ObligationVersionInputModel(expectedVersion: expectedVersion))
        ))
    }

    func linkObligationRepayment(obligationID: String, transactionID: String) async throws -> ObligationModel {
        try await client.send(APIRequest(
            path: "/obligations/\(obligationID)/repayments/\(transactionID)",
            method: .post
        ))
    }

    func updateTransactionTravel(id: String, eventID: String?) async throws -> TransactionModel {
        try await client.send(APIRequest(path: "/transactions/\(id)/travel", method: .patch, body: try body(["event_id": eventID])))
    }

    func deleteTransaction(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/transactions/\(id)", method: .delete))
    }

    func deleteTransactions(ids: [String]) async throws {
        let _: EmptyResponse = try await client.send(
            APIRequest(
                path: "/transactions/bulk-delete",
                method: .post,
                body: try body(BulkDeleteInputModel(transactionIDs: ids))
            )
        )
    }

    func createTransfer(_ input: TransferInputModel) async throws -> [TransactionModel] {
        try await client.send(APIRequest(path: "/transactions/transfer", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func updateTransfer(id: String, input: TransferUpdateInputModel) async throws -> [TransactionModel] {
        try await client.send(APIRequest(path: "/transactions/transfer/\(id)", method: .patch, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func deleteTransfer(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/transactions/transfer/\(id)", method: .delete, idempotencyKey: UUID().uuidString))
    }

    func createAdjustment(_ input: AdjustmentInputModel) async throws -> TransactionModel {
        try await client.send(APIRequest(path: "/transactions/adjustment", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func cachedBudgets(ownerID: String? = nil) async -> BudgetSummaryModel? {
        await client.cached(APIRequest(path: "/budgets", expectedOwnerID: ownerID))
    }

    func cachedJarMonth(month: String) async -> JarMonthSummaryModel? {
        await client.cached(APIRequest(path: "/jars?month=\(month)"))
    }

    func budgets(ownerID: String? = nil) async throws -> BudgetSummaryModel {
        try await client.send(APIRequest(path: "/budgets", expectedOwnerID: ownerID))
    }

    func createBudget(_ input: BudgetInputModel) async throws -> BudgetModel {
        try await client.send(APIRequest(path: "/budgets", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func updateBudget(id: String, input: BudgetInputModel) async throws -> BudgetModel {
        try await client.send(APIRequest(path: "/budgets/\(id)", method: .patch, body: try body(input)))
    }

    func deleteBudget(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/budgets/\(id)", method: .delete))
    }

    func savingsReport(month: String, walletID: String? = nil, ownerID: String?) async throws -> SavingsReportModel {
        var query = [URLQueryItem(name: "month", value: month)]
        if let walletID { query.append(URLQueryItem(name: "wallet_id", value: walletID)) }
        return try await client.send(APIRequest(path: reportPath("/reports/savings", query: query), expectedOwnerID: ownerID))
    }

    func savingsTransactions(month: String, walletID: String? = nil, section: String, kind: String, offset: Int, ownerID: String?) async throws -> ReportTransactionPageModel {
        var query = [URLQueryItem(name: "month", value: month), URLQueryItem(name: "section", value: section), URLQueryItem(name: "kind", value: kind), URLQueryItem(name: "limit", value: "50"), URLQueryItem(name: "offset", value: String(offset))]
        if let walletID { query.append(URLQueryItem(name: "wallet_id", value: walletID)) }
        return try await client.send(APIRequest(path: reportPath("/reports/savings/transactions", query: query), expectedOwnerID: ownerID))
    }

    func budgetReport(id: String, ownerID: String?) async throws -> BudgetReportModel {
        try await client.send(APIRequest(path: "/budgets/\(id)/report", expectedOwnerID: ownerID))
    }

    func budgetSeries(ownerID: String?) async throws -> BudgetSeriesListModel {
        try await client.send(APIRequest(path: "/budget-series", expectedOwnerID: ownerID))
    }

    func createBudgetSeries(_ input: BudgetSeriesCreateInput, idempotencyKey: String, ownerID: String?) async throws -> BudgetSeriesModel {
        try await client.send(APIRequest(path: "/budget-series", method: .post, body: try body(input), idempotencyKey: idempotencyKey, expectedOwnerID: ownerID))
    }

    func updateBudgetSeries(id: String, input: BudgetSeriesUpdateInput, idempotencyKey: String, ownerID: String?) async throws -> BudgetSeriesModel {
        try await client.send(APIRequest(path: "/budget-series/\(id)", method: .patch, body: try body(input), idempotencyKey: idempotencyKey, expectedOwnerID: ownerID))
    }

    func stopBudgetSeries(id: String, version: Int64, idempotencyKey: String, ownerID: String?) async throws -> BudgetSeriesModel {
        struct Input: Encodable { let version: Int64 }
        return try await client.send(APIRequest(path: "/budget-series/\(id)/stop", method: .post, body: try body(Input(version: version)), idempotencyKey: idempotencyKey, expectedOwnerID: ownerID))
    }

    func budgetTransactions(id: String, offset: Int, ownerID: String?) async throws -> ReportTransactionPageModel {
        try await client.send(APIRequest(path: "/budgets/\(id)/transactions?limit=50&offset=\(offset)", expectedOwnerID: ownerID))
    }

    private func reportPath(_ path: String, query: [URLQueryItem]) -> String {
        var components = URLComponents()
        components.queryItems = query
        return path + "?" + (components.percentEncodedQuery ?? "")
    }

    func monthSummary(month: String, ownerID: String? = nil) async throws -> MonthSummaryModel {
        try await client.send(APIRequest(path: "/months/\(month)", expectedOwnerID: ownerID))
    }

    func saveMonthNote(month: String, note: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/months/\(month)/note", method: .put, body: try body(["note": note])))
    }

    func deleteMonthNote(month: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/months/\(month)/note", method: .delete))
    }

    func insider(month: String, walletID: String? = nil, categoryID: String? = nil, ownerID: String? = nil) async throws -> InsiderSummaryModel {
        var query = URLComponents()
        var items = [URLQueryItem(name: "month", value: month)]
        if let walletID { items.append(URLQueryItem(name: "wallet_id", value: walletID)) }
        if let categoryID { items.append(URLQueryItem(name: "category_id", value: categoryID)) }
        query.queryItems = items
        return try await client.send(APIRequest(path: "/reports/insider?\(query.percentEncodedQuery ?? "")", expectedOwnerID: ownerID))
    }

    func jarMonth(month: String) async throws -> JarMonthSummaryModel {
        try await client.send(APIRequest(path: "/jars?month=\(month)"))
    }

    func createJar(_ input: JarConfigInputModel) async throws -> JarConfigModel {
        try await client.send(APIRequest(path: "/jars", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func updateJarMonth(jarID: String, month: String, input: JarConfigInputModel) async throws -> JarConfigModel {
        try await client.send(APIRequest(path: "/jars/\(jarID)/months/\(month)", method: .put, body: try body(input)))
    }

    func removeJarMonth(jarID: String, month: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/jars/\(jarID)/months/\(month)", method: .delete))
    }

    func jarReport(jarID: String, from: String? = nil, to: String? = nil) async throws -> JarCumulativeSummaryModel {
        var components = URLComponents()
        var items: [URLQueryItem] = []
        if let from { items.append(URLQueryItem(name: "from", value: from)) }
        if let to { items.append(URLQueryItem(name: "to", value: to)) }
        components.queryItems = items
        let suffix = components.percentEncodedQuery.flatMap { $0.isEmpty ? nil : "?\($0)" } ?? ""
        return try await client.send(APIRequest(path: "/jars/\(jarID)/report\(suffix)"))
    }

    func recurring() async throws -> [RecurringModel] {
        try await client.send(APIRequest(path: "/recurring"))
    }

    func createRecurring(_ input: RecurringInputModel) async throws -> RecurringModel {
        try await client.send(APIRequest(path: "/recurring", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func updateRecurring(id: String, input: RecurringInputModel) async throws -> RecurringModel {
        try await client.send(APIRequest(path: "/recurring/\(id)", method: .patch, body: try body(input)))
    }

    func deleteRecurring(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/recurring/\(id)", method: .delete))
    }

    func runDueRecurring() async throws -> RunDueRecurringResponse {
        try await client.send(APIRequest(path: "/recurring/run-due", method: .post, idempotencyKey: UUID().uuidString))
    }

    func travelEvents(ownerID: String? = nil) async throws -> [TravelEventModel] {
        try await client.send(APIRequest(path: "/travel/events", expectedOwnerID: ownerID))
    }

    func createTravelEvent(_ input: TravelEventInputModel) async throws -> TravelEventModel {
        try await client.send(APIRequest(path: "/travel/events", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func setTravelEventActive(id: String, active: Bool) async throws -> TravelEventModel {
        try await client.send(APIRequest(path: "/travel/events/\(id)/\(active ? "activate" : "deactivate")", method: .post, idempotencyKey: UUID().uuidString))
    }

    func updateTravelEvent(id: String, input: TravelEventInputModel) async throws -> TravelEventModel {
        // This adapter submits the complete editor, not a sparse PATCH. The
        // existing server preserves omitted/null fields; empty strings clear.
        var fullForm = input
        fullForm.context = input.context ?? ""
        fullForm.startsOn = input.startsOn ?? ""
        fullForm.endsOn = input.endsOn ?? ""
        return try await client.send(APIRequest(path: "/travel/events/\(id)", method: .patch, body: try body(fullForm)))
    }

    func travelLedger(id: String) async throws -> TravelLedgerModel {
        try await client.send(APIRequest(path: "/travel/events/\(id)/transactions"))
    }

    func setTravelEventCompleted(id: String, completed: Bool) async throws -> TravelEventModel {
        try await client.send(APIRequest(path: "/travel/events/\(id)/\(completed ? "complete" : "reopen")", method: .post, idempotencyKey: UUID().uuidString))
    }

    func deleteTravelEvent(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/travel/events/\(id)", method: .delete))
    }

    func portfolioSummary() async throws -> PortfolioSummaryModel {
        try await client.send(APIRequest(path: "/portfolio/summary"))
    }

    func createPortfolioAsset(symbol: String, name: String, unitLabel: String, idempotencyKey: String) async throws -> PortfolioAssetModel {
        try await client.send(APIRequest(path: "/portfolio/assets", method: .post, body: try body(["symbol": symbol, "name": name, "unit_label": unitLabel]), idempotencyKey: idempotencyKey))
    }

    func updatePortfolioAsset(assetID: String, symbol: String, name: String) async throws -> PortfolioAssetModel {
        try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)", method: .patch, body: try body(["symbol": symbol, "name": name])))
    }

    func deletePortfolioAsset(assetID: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)", method: .delete))
    }

    func updatePortfolioPrice(assetID: String, latestPrice: Int64?) async throws -> PortfolioAssetModel {
        try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)/price", method: .patch, body: try body(["latest_price": latestPrice])))
    }

    /// Backend-owned accumulated-assets catalog. The client can only select
    /// returned asset types/units; it does not invent a unit label.
    func marketCatalog() async throws -> PortfolioMarketCatalogModel {
        try await client.send(APIRequest(path: "/portfolio/catalog-config"))
    }

    func confirmAssetUnit(assetID: String, expectedVersion: Int64, unitCode: String) async throws -> PortfolioAssetModel {
        try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)/unit", method: .patch, body: try body(PortfolioAssetUnitConfirmationModel(expectedVersion: expectedVersion, unitLabel: unitCode))))
    }

    func updateAssetPriceSource(assetID: String, source: PortfolioPriceSourceModel) async throws -> PortfolioAssetModel {
        try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)/price-source", method: .patch, body: try body(source)))
    }

    func createPortfolioTrade(assetID: String, input: PortfolioTradeInputModel, idempotencyKey: String) async throws -> PortfolioTradeModel {
        try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)/trades", method: .post, body: try body(input), idempotencyKey: idempotencyKey))
    }

    func portfolioTrades(assetID: String) async throws -> [PortfolioTradeModel] {
        try await client.send(APIRequest(path: "/portfolio/assets/\(assetID)/trades"))
    }

    /// Previews an immutable replace/void revision without reserving or
    /// mutating a server-side correction. The caller must pass the asset
    /// version read with the portfolio summary; the server rejects stale
    /// previews before projecting a result.
    func previewPortfolioTradeCorrection(
        assetID: String,
        input: PortfolioTradeCorrectionInputModel
    ) async throws -> PortfolioTradeCorrectionResultModel {
        try await client.send(APIRequest(
            path: "/portfolio/assets/\(assetID)/trade-corrections/preview",
            method: .post,
            body: try body(input)
        ))
    }

    /// Commits a previously reviewed immutable replace/void revision. A
    /// caller-owned idempotency key is required so a response-loss retry
    /// replays the same receipt rather than appending another revision.
    func correctPortfolioTrade(
        assetID: String,
        input: PortfolioTradeCorrectionInputModel,
        idempotencyKey: String
    ) async throws -> PortfolioTradeCorrectionResultModel {
        try await client.send(APIRequest(
            path: "/portfolio/assets/\(assetID)/trade-corrections",
            method: .post,
            body: try body(input),
            idempotencyKey: idempotencyKey
        ))
    }

    /// Removes one credit entry; a payment is removed with both of its legs.
    func deleteCreditEntry(walletID: String, transactionID: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/credit/wallets/\(walletID)/entries/\(transactionID)", method: .delete))
    }

    func creditStatement(walletID: String, from: String? = nil, to: String? = nil) async throws -> CreditStatementModel {
        var components = URLComponents()
        var items: [URLQueryItem] = []
        if let from { items.append(URLQueryItem(name: "from", value: from)) }
        if let to { items.append(URLQueryItem(name: "to", value: to)) }
        components.queryItems = items
        let suffix = components.percentEncodedQuery.flatMap { $0.isEmpty ? nil : "?\($0)" } ?? ""
        return try await client.send(APIRequest(path: "/credit/wallets/\(walletID)/statement\(suffix)"))
    }

    /// The key belongs to the owner's intent, not to one attempt: pass the same one when retrying.
    /// Returns true when the server had already recorded this intent and created nothing.
    func createCreditEntry(walletID: String, input: CreditEntryInputModel, idempotencyKey: String) async throws -> Bool {
        let response: APIEnvelope<TransactionModel> = try await client.sendEnvelope(APIRequest(
            path: "/credit/wallets/\(walletID)/entries", method: .post, body: try body(input), idempotencyKey: idempotencyKey))
        return Self.wasReplayed(response.meta)
    }

    func createCreditPayment(walletID: String, input: CreditPaymentInputModel, idempotencyKey: String) async throws -> Bool {
        let response: APIEnvelope<[TransactionModel]> = try await client.sendEnvelope(APIRequest(
            path: "/credit/wallets/\(walletID)/payments", method: .post, body: try body(input), idempotencyKey: idempotencyKey))
        return Self.wasReplayed(response.meta)
    }

    static func wasReplayed(_ meta: JSONValue?) -> Bool {
        guard case .object(let fields) = meta, case .object(let mutation) = fields["mutation"],
              case .bool(let replayed) = mutation["replayed"] else { return false }
        return replayed
    }

    func feedback() async throws -> [FeedbackModel] {
        try await client.send(APIRequest(path: "/feedback"))
    }

    func setFeedbackResolution(id: String, resolved: Bool) async throws -> FeedbackModel {
        try await client.send(APIRequest(path: "/feedback/\(id)/resolution", method: .patch, body: try body(["resolved": resolved])))
    }

    func createFeedback(_ input: FeedbackInputModel) async throws -> FeedbackModel {
        try await client.send(APIRequest(path: "/feedback", method: .post, body: try body(input), idempotencyKey: UUID().uuidString))
    }

    func createFeedback(_ input: FeedbackInputModel, screenshot: Data?) async throws -> FeedbackModel {
        guard let screenshot else { return try await createFeedback(input) }
        return try await client.sendMultipart(
            path: "/feedback",
            fields: ["type": input.type, "title": input.title, "description": input.description],
            files: [MultipartFile(fieldName: "screenshot", fileName: "screen.png", mimeType: "image/png", data: screenshot)],
            idempotencyKey: UUID().uuidString
        )
    }

    func changelog() async throws -> [ChangelogModel] {
        try await client.send(APIRequest(path: "/changelog?limit=20", auth: .none))
    }

    func entryCapabilities() async throws -> EntryCapabilitiesModel {
        try await client.send(APIRequest(path: "/ai/entry/capabilities"))
    }

    func entryRequest(id: String) async throws -> EntryProcessModel {
        try await client.send(APIRequest(path: "/ai/entry/requests/\(id)"))
    }

    /// Optional typed-entry task read. Kept separate from the legacy entry
    /// request contract so an older backend can continue to serve OCR/text
    /// proposals without decoding a new envelope.
    func advisorEntryTask(id: String) async throws -> AdvisorEntryTaskModel {
        try await client.send(APIRequest(path: "/ai/advisor/entries/\(id)"))
    }

    func processEntry(requestID: String, text: String, timezone: String, files: [MultipartFile] = []) async throws -> EntryProcessModel {
        try await client.sendMultipart(path: "/ai/entry/process", fields: ["request_id": requestID, "text": text, "timezone": timezone], files: files)
    }

    func decideEntryProposal(id: String, version: Int, decision: String) async throws -> EntryProposalModel {
        try await client.send(APIRequest(path: "/ai/entry/proposals/\(id)/\(decision)", method: .post, body: try body(["version": version]), idempotencyKey: UUID().uuidString))
    }

    func advisorCapabilities() async throws -> AdvisorCapabilitiesModel {
        try await client.send(APIRequest(path: "/ai/advisor/capabilities"))
    }

    func advisorOverview(month: String? = nil) async throws -> AdvisorOverviewModel {
        var path = "/ai/advisor/overview"
        if let month, !month.isEmpty {
            var components = URLComponents()
            components.queryItems = [URLQueryItem(name: "month", value: month)]
            if let query = components.percentEncodedQuery { path += "?\(query)" }
        }
        return try await client.send(APIRequest(path: path))
    }

    func advisorMessages(conversationID: String, beforeSequence: Int? = nil) async throws -> [AdvisorMessageModel] {
        try await advisorHistory(conversationID: conversationID, beforeSequence: beforeSequence).messages
    }

    func advisorHistory(conversationID: String, beforeSequence: Int? = nil) async throws -> AdvisorHistoryPageModel {
        var components = URLComponents()
        components.queryItems = [URLQueryItem(name: "conversation_id", value: conversationID)]
        if let beforeSequence, beforeSequence > 0 {
            components.queryItems?.append(URLQueryItem(name: "before_seq", value: String(beforeSequence)))
        }
        let query = components.percentEncodedQuery ?? ""
        let envelope: APIEnvelope<[AdvisorMessageModel]> = try await client.sendEnvelope(APIRequest(path: "/ai/advisor/conversation/messages?\(query)"))
        return AdvisorHistoryPageModel(
            messages: envelope.data.sorted { $0.seq < $1.seq },
            meta: AdvisorHistoryMetaModel(json: envelope.meta)
        )
    }

    func resetAdvisorConversation(idempotencyKey: String, body: Data = Data()) async throws -> AdvisorResetModel {
        try await client.send(APIRequest(
            path: "/ai/advisor/conversation/reset",
            method: .post,
            body: body.isEmpty ? nil : body,
            idempotencyKey: idempotencyKey
        ))
    }

    func advisorRun(id: String) async throws -> AdvisorRunModel {
        try await client.send(APIRequest(path: "/ai/advisor/runs/\(id)"))
    }

    func beginAdvisorEntry(_ input: AdvisorEntryInputModel, files: [MultipartFile] = []) async throws -> AdvisorEntryTaskModel {
        try await client.sendMultipart(
            path: "/ai/advisor/entries",
            fields: [
                "client_request_id": input.clientRequestID,
                "conversation_id": input.conversationID,
                "generation": String(input.generation),
                "text": input.text,
                "timezone": input.timezone ?? ""
            ],
            files: files,
            idempotencyKey: input.clientRequestID
        )
    }

    func cancelAdvisorEntry(id: String) async throws {
        let escapedID = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let _: EmptyResponse = try await client.send(APIRequest(path: "/ai/advisor/entries/\(escapedID)/cancel", method: .post, idempotencyKey: UUID().uuidString))
    }

    func decideAdvisorEntry(_ input: AdvisorEntryDecisionModel) async throws -> AdvisorEntryTaskModel {
        let escapedTask = input.taskID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? input.taskID
        return try await client.send(APIRequest(path: "/ai/advisor/entries/\(escapedTask)/decisions", method: .post, body: try body(input), idempotencyKey: input.clientRequestID))
    }

    func submitAdvisorMessage(_ input: AdvisorMessageInputModel) async throws -> AdvisorSubmitModel {
        try await client.send(APIRequest(path: "/ai/advisor/messages", method: .post, body: try body(input), idempotencyKey: input.clientRequestID))
    }

    /// Persists one durable advisor run and returns before provider work.
    func beginAdvisorMessage(_ input: AdvisorMessageInputModel) async throws -> AdvisorAsyncSubmitModel {
        try await client.send(APIRequest(
            path: "/ai/advisor/messages/async",
            method: .post,
            body: try body(input),
            idempotencyKey: input.clientRequestID
        ))
    }

    /// Confirms a server-persisted assistant action. Financial fields are
    /// deliberately absent from this request: the backend resolves the
    /// proposal by owner, conversation, generation, and action ID, then
    /// applies its durable idempotency boundary.
    func confirmAdvisorWalletAction(actionID: String, conversationID: String, generation: Int64) async throws -> WalletModel {
        struct Input: Encodable {
            let conversationID: String
            let generation: Int64

            enum CodingKeys: String, CodingKey {
                case conversationID = "conversation_id"
                case generation
            }
        }
        let escapedActionID = actionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionID
        return try await client.send(APIRequest(
            path: "/ai/advisor/actions/\(escapedActionID)/confirm",
            method: .post,
            body: try body(Input(conversationID: conversationID, generation: generation))
        ))
    }

    func confirmAdvisorJarAction(actionID: String, conversationID: String, generation: Int64) async throws -> JarConfigModel {
        struct Input: Encodable {
            let conversationID: String
            let generation: Int64

            enum CodingKeys: String, CodingKey {
                case conversationID = "conversation_id"
                case generation
            }
        }
        let escapedActionID = actionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionID
        return try await client.send(APIRequest(
            path: "/ai/advisor/actions/\(escapedActionID)/confirm",
            method: .post,
            body: try body(Input(conversationID: conversationID, generation: generation))
        ))
    }

    func confirmAdvisorBudgetAction(actionID: String, conversationID: String, generation: Int64) async throws -> BudgetModel {
        struct Input: Encodable {
            let conversationID: String
            let generation: Int64

            enum CodingKeys: String, CodingKey {
                case conversationID = "conversation_id"
                case generation
            }
        }
        let escapedActionID = actionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionID
        return try await client.send(APIRequest(
            path: "/ai/advisor/actions/\(escapedActionID)/confirm",
            method: .post,
            body: try body(Input(conversationID: conversationID, generation: generation))
        ))
    }

    /// Transaction, transfer and category proposals: the response body is not needed.
    func confirmAdvisorAction(actionID: String, conversationID: String, generation: Int64) async throws -> JSONValue {
        struct Input: Encodable {
            let conversationID: String
            let generation: Int64
            enum CodingKeys: String, CodingKey {
                case conversationID = "conversation_id"
                case generation
            }
        }
        let escapedActionID = actionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionID
        return try await client.send(APIRequest(
            path: "/ai/advisor/actions/\(escapedActionID)/confirm",
            method: .post,
            body: try body(Input(conversationID: conversationID, generation: generation))
        ))
    }

    func confirmAdvisorJarAssignmentAction(actionID: String, conversationID: String, generation: Int64) async throws -> JarAssignmentConfirmModel {
        struct Input: Encodable {
            let conversationID: String
            let generation: Int64
        }
        let escapedActionID = actionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionID
        return try await client.send(APIRequest(
            path: "/ai/advisor/actions/\(escapedActionID)/confirm",
            method: .post,
            body: try body(Input(conversationID: conversationID, generation: generation))
        ))
    }

    /// Replaces the editable rows of a pending proposal. The old action is
    /// superseded; the returned view carries the only confirmable action id.
    func replaceAdvisorJarAssignments(actionID: String, edit: JarAssignmentEditBody) async throws -> JSONValue {
        let escapedActionID = actionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? actionID
        return try await client.send(APIRequest(
            path: "/ai/advisor/actions/\(escapedActionID)/replace",
            method: .patch,
            body: try body(edit)
        ))
    }

    func cancelAdvisorRun(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/ai/advisor/runs/\(id)/cancel", method: .post, idempotencyKey: UUID().uuidString))
    }

    func advisorChannels() async throws -> [AdvisorChannelAdapterModel] {
        try await client.send(APIRequest(path: "/ai/advisor/channels"))
    }

    func createAdvisorTelegramChannel(label: String, botToken: String) async throws -> AdvisorChannelAdapterModel {
        try await client.send(APIRequest(
            path: "/ai/advisor/channels/telegram",
            method: .post,
            body: try body(AdvisorTelegramAdapterCreateModel(label: label, botToken: botToken)),
            idempotencyKey: UUID().uuidString
        ))
    }

    func pairAdvisorChannel(id: String) async throws -> AdvisorPairingModel {
        let escapedID = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await client.send(APIRequest(
            path: "/ai/advisor/channels/\(escapedID)/pairings",
            method: .post,
            idempotencyKey: UUID().uuidString
        ))
    }

    func revokeAdvisorChannel(id: String) async throws -> AdvisorChannelRevokeModel {
        let escapedID = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await client.send(APIRequest(path: "/ai/advisor/channels/\(escapedID)", method: .delete))
    }

    func editEntryProposal(id: String, version: Int, draft: EntryDraftModel) async throws -> EntryProposalModel {
        try await client.send(APIRequest(path: "/ai/entry/proposals/\(id)", method: .patch, body: try body(EntryProposalEditBody(version: version, draft: draft))))
    }

    func profile(ownerID: String? = nil) async throws -> ProfileModel {
        try await client.send(APIRequest(path: "/auth/profile", expectedOwnerID: ownerID))
    }

    func updateTimezone(_ timezone: String) async throws -> ProfileModel {
        try await client.send(APIRequest(path: "/auth/profile", method: .patch, body: try body(["timezone": timezone])))
    }

    func apiKeys() async throws -> [APIKeyModel] {
        try await client.send(APIRequest(path: "/api-keys"))
    }

    func createAPIKey(name: String, expiresAt: String? = nil) async throws -> APIKeyCreatedModel {
        try await client.send(APIRequest(path: "/api-keys", method: .post, body: try body(APIKeyCreateBody(name: name, expiresAt: expiresAt)), idempotencyKey: UUID().uuidString))
    }

    func revokeAPIKey(id: String) async throws {
        let _: EmptyResponse = try await client.send(APIRequest(path: "/api-keys/\(id)", method: .delete))
    }
}

struct EmptyResponse: Decodable, Sendable {}

private struct EntryProposalEditBody: Encodable, Sendable {
    var version: Int
    var draft: EntryDraftModel
}

private struct APIKeyCreateBody: Encodable, Sendable {
    var name: String
    var expiresAt: String?
}

struct WalletModelInput: Codable, Sendable {
    var name: String
    var type: String
    var openingBalance: Int64
    var isInTotal: Bool
    var description: String?
    var targetAmount: Int64?
    var targetDate: String?
    var creditLimit: Int64?
    var lastStatementBalance: Int64?
    var statementDay: Int?
    var paymentDueDay: Int?
    var goalNotificationsEnabled: Bool = false
}

struct CategoryModelInput: Encodable, Sendable {
    var name: String
    var kind: String
    var parentID: String?
    var walletIDs: [String]
    var iconKey: String

    private enum CodingKeys: String, CodingKey {
        case name
        case kind
        case parentID
        // JSONEncoder.convertToSnakeCase splits the consecutive capitals in
        // `IDs` as `i_ds`. Use the lower-camel wire stem so it emits wallet_ids.
        case walletIDs = "walletIds"
        case iconKey
    }
}

struct RecurringInputModel: Codable, Sendable {
    var name: String
    var walletID: String
    var categoryID: String?
    var type: String
    var amount: Int64
    var note: String?
    var frequency: String
    var interval: Int
    var nextRunAt: String
    var endsAt: String?
    var active: Bool
}

struct RunDueRecurringResponse: Codable, Sendable {
    var created: Int
}

struct TravelEventInputModel: Codable, Sendable {
    /// Set only when the app creates a trip offline; the server then keeps this id.
    var id: String? = nil
    var name: String
    var context: String?
    var startsOn: String?
    var endsOn: String?
    var walletID: String?
    var active: Bool
    var iconKey: String? = nil

    private enum CodingKeys: String, CodingKey {
        case id, name, context, startsOn = "starts_on", endsOn = "ends_on", walletID = "wallet_id", active, iconKey = "icon_key"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(id, forKey: .id)
        try container.encode(name, forKey: .name)
        try container.encodeIfPresent(context, forKey: .context)
        try container.encodeIfPresent(startsOn, forKey: .startsOn)
        try container.encodeIfPresent(endsOn, forKey: .endsOn)
        // A null wallet_id is meaningful: it changes a scoped event back to all wallets.
        try container.encode(walletID, forKey: .walletID)
        try container.encode(active, forKey: .active)
        try container.encodeIfPresent(iconKey, forKey: .iconKey)
    }
}

struct PortfolioTradeInputModel: Codable, Sendable {
    var side: String
    var quantity: String
    var unitPrice: Int64
    var fee: Int64
    var occurredAt: String
    var note: String?
    var settlement: PortfolioTradeSettlementInputModel?

    init(side: String, quantity: String, unitPrice: Int64, fee: Int64, occurredAt: String, note: String?, settlement: PortfolioTradeSettlementInputModel? = nil) {
        self.side = side
        self.quantity = quantity
        self.unitPrice = unitPrice
        self.fee = fee
        self.occurredAt = occurredAt
        self.note = note
        self.settlement = settlement
    }
}

struct PortfolioTradeSettlementInputModel: Codable, Sendable {
    var walletID: String
    var principalCategoryID: String
    var principalIncludedInReports: Bool
    var feeCategoryID: String?
    var feeIncludedInReports: Bool
}

struct PortfolioTradeCorrectionInputModel: Codable, Sendable {
    var sourceTradeID: String
    var expectedAssetVersion: Int64
    var operation: String
    var reason: String
    var replacement: PortfolioTradeInputModel?
}

struct PortfolioTradeCorrectionResultModel: Codable, Sendable {
    var revisionID: String
    var assetVersion: Int64
    var before: PortfolioPositionModel
    var after: PortfolioPositionModel
    var affectedTradeIDs: [String]
}

struct PortfolioTradeModel: Codable, Identifiable, Sendable {
    let id: String
    var assetID: String
    var side: String
    var quantity: String
    var unitPrice: Int64
    var fee: Int64
    var occurredAt: String
    var note: String?
    var settlement: PortfolioTradeSettlementModel? = nil

    enum CodingKeys: String, CodingKey {
        case id
        case assetID
        case side
        case quantity
        case unitPrice
        case fee
        case occurredAt
        case note
        case settlement
    }
}

struct PortfolioTradeSettlementModel: Codable, Sendable {
    var walletID: String
    var principalTransactionID: String
    var feeTransactionID: String?
    var principalCategoryID: String
    var principalIncludedInReports: Bool
    var feeCategoryID: String?
    var feeIncludedInReports: Bool
}

struct CreditEntryInputModel: Codable, Sendable {
    var kind: String
    var categoryID: String?
    var amount: Int64
    var occurredAt: String?
    var note: String?
}

struct CreditPaymentInputModel: Codable, Sendable {
    var sourceWalletID: String
    var amount: Int64
    var occurredAt: String?
    var note: String?
}

struct AdvisorMessageInputModel: Codable, Sendable {
    var clientRequestID: String
    var text: String
}
