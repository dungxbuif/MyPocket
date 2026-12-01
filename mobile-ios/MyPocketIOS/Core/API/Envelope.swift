import Foundation

enum JSONValue: Decodable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    var prettyDescription: String {
        switch self {
        case .string(let value): return value
        case .number(let value):
            if let exact = Int(exactly: value) { return String(exact) }
            return String(value)
        case .bool(let value): return value ? "Có" : "Không"
        case .null: return "—"
        case .array(let values): return values.map(\.prettyDescription).joined(separator: ", ")
        case .object(let values): return values.sorted { $0.key < $1.key }.map { "\($0.key): \($0.value.prettyDescription)" }.joined(separator: " · ")
        }
    }
}

struct APIEnvelope<Payload: Decodable>: Decodable {
    let data: Payload
    let meta: JSONValue?
}

extension APIEnvelope: Sendable where Payload: Sendable {}

enum HTTPMethod: String, Sendable {
    case get = "GET"
    case post = "POST"
    case patch = "PATCH"
    case put = "PUT"
    case delete = "DELETE"
}

enum APIAuth: Sendable {
    case session
    case none
    case apiKey(String)
}

struct APIRequest<Response: Decodable & Sendable>: Sendable {
    let path: String
    let method: HTTPMethod
    let body: Data?
    let auth: APIAuth
    let idempotencyKey: String?
    let expectedOwnerID: String?
    let expectedSessionOwnerID: String?
    let timeoutInterval: TimeInterval?
    /// Sends Mutation-Contract 2: the server must replay this write safely and check versions.
    var usesMutationContract = false

    init(
        path: String,
        method: HTTPMethod = .get,
        body: Data? = nil,
        auth: APIAuth = .session,
        idempotencyKey: String? = nil,
        expectedOwnerID: String? = nil,
        expectedSessionOwnerID: String? = nil,
        timeoutInterval: TimeInterval? = nil
    ) {
        self.path = path
        self.method = method
        self.body = body
        self.auth = auth
        self.idempotencyKey = idempotencyKey
        self.expectedOwnerID = expectedOwnerID
        self.expectedSessionOwnerID = expectedSessionOwnerID
        self.timeoutInterval = timeoutInterval
    }
}

extension JSONValue {
    var integerValue: Int64? {
        if case .number(let value) = self, value.rounded() == value, abs(value) < 9e15 { return Int64(value) }
        return nil
    }
}
