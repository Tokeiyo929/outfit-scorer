import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct Problem: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct API {
    let session: URLSession
    let token: String?
    let expired: @Sendable () -> Void

    init(session: URLSession, token: String? = nil, expired: @escaping @Sendable () -> Void = {}) {
        self.session = session
        self.token = token
        self.expired = expired
    }
    static let base = URL(string: "https://outfit.tuqingyu.xyz/api/")!
    private static let worker = URL(string: "https://outfit-worker.keiyokaze.workers.dev/api/")!

    // COS 每次签名都会改变查询参数，换图则会产生全新的对象路径。
    static func photoKey(_ url: URL) -> URL {
        guard url.scheme == "https", let host = url.host, host.contains(".cos."),
              host.hasSuffix(".myqcloud.com"),
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let items = parts.queryItems else { return url }
        let auth = ["q-sign-algorithm", "q-ak", "q-sign-time", "q-key-time",
                    "q-header-list", "q-url-param-list", "q-signature"]
        let remaining = items.filter { !auth.contains($0.name) }
        parts.queryItems = remaining.isEmpty ? nil : remaining
        return parts.url ?? url
    }

    static func decode<T: Decodable>(_ data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }

    func data(_ request: URLRequest, retryServerError: Bool = false) async throws -> Data {
        var request = request
        // 同一个会话也会读取天气与 COS，只向穿搭 API 的两个固定 HTTPS 域名附带登录令牌。
        let internalAPI = request.url?.scheme == "https" && request.url?.port == nil &&
            (request.url?.host == Self.base.host || request.url?.host == Self.worker.host) &&
            request.url?.path.hasPrefix("/api/") == true
        if internalAPI, let token {
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw Problem("无法读取服务器响应") }
        if internalAPI && token != nil && http.statusCode == 401 { expired() }
        if retryServerError && (500...599).contains(http.statusCode) { throw URLError(.badServerResponse) }
        guard (200..<300).contains(http.statusCode) else {
            struct Failure: Decodable { let error: String }
            let message = (try? JSONDecoder().decode(Failure.self, from: data))?.error
            throw Problem(message ?? "请求失败（\(http.statusCode)）")
        }
        return data
    }

    func loginRequest(_ action: String, fields: [String: String] = [:]) async throws -> String? {
        struct LoginReply: Decodable { let ok: Bool; let token: String? }
        var request = URLRequest(url: Self.base.appending(path: "auth/" + action),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        if action != "session" {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(fields)
        }
        let reply: LoginReply = try await Self.decode(data(request))
        guard reply.ok else { throw Problem("登录服务暂不可用") }
        return reply.token
    }

    func get<T: Decodable>(_ path: String, _ query: [String: String] = [:]) async throws -> T {
        func read(_ base: URL, timeout: TimeInterval) async throws -> T {
            var url = base.appending(path: path)
            if !query.isEmpty { url.append(queryItems: query.map { URLQueryItem(name: $0.key, value: $0.value) }) }
            return try await Self.decode(data(URLRequest(url: url, timeoutInterval: timeout)))
        }

        guard ["records", "items", "tryons/person", "tryons", "inspirations"].contains(path) else { return try await read(Self.base, timeout: 30) }
        do {
            return try await read(Self.base, timeout: 20)
        } catch let error as URLError where Self.canSwitchHost(error) {
            try Task.checkCancellation()
            return try await read(Self.worker, timeout: 10)
        }
    }

    private static func canSwitchHost(_ error: URLError) -> Bool {
        switch error.code {
        case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .networkConnectionLost,
             .secureConnectionFailed, .timedOut: return true
        default: return false
        }
    }

    struct Receipt: Decodable {
        let ok: Bool
        let id: Key?
        let photoUrl: URL?
        let createdAt: String?
    }

    @discardableResult
    func write(_ path: String, _ method: String, _ body: [String: Any]? = nil) async throws -> Receipt {
        let payload = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        return try await send(Self.base.appending(path: path), method, payload, timeout: path == "tryons" ? 220 : 45)
    }

    // 这里仅传递签发凭证和确认入库所需的元数据，两个操作均可安全重试。
    func itemRequest<T: Decodable>(_ path: String, _ body: [String: Any]) async throws -> T {
        let payload = try JSONSerialization.data(withJSONObject: body)
        func post(_ host: URL, retry: Bool) async throws -> T {
            var request = URLRequest(url: host.appending(path: "items/" + path),
                                     timeoutInterval: path == "upload" ? 4 : 7)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = payload
            return try await Self.decode(data(request, retryServerError: retry))
        }
        do {
            return try await post(Self.base, retry: true)
        } catch let error as URLError where Self.canSwitchHost(error) || error.code == .badServerResponse {
            try Task.checkCancellation()
            return try await post(Self.worker, retry: false)
        }
    }

    private func send(_ url: URL, _ method: String, _ payload: Data?, timeout: TimeInterval) async throws -> Receipt {
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        if let payload {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = payload
        }
        let result: Receipt = try await Self.decode(data(request))
        guard result.ok, method != "POST" || result.id != nil else { throw Problem("服务器未确认保存结果，请刷新后核对") }
        return result
    }

    func wardrobe() async throws -> [Garment] {
        var all = [Garment]()
        while true {
            let page: ItemsPage = try await get("items", ["limit": "100", "offset": String(all.count)])
            all += page.items
            if !page.hasMore || page.items.isEmpty { return all }
        }
    }
}
