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

    func data(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw Problem("无法读取服务器响应") }
        guard (200..<300).contains(http.statusCode) else {
            struct Failure: Decodable { let error: String }
            let message = (try? JSONDecoder().decode(Failure.self, from: data))?.error
            throw Problem(message ?? "请求失败（\(http.statusCode)）")
        }
        return data
    }

    func get<T: Decodable>(_ path: String, _ query: [String: String] = [:]) async throws -> T {
        func read(_ base: URL, timeout: TimeInterval) async throws -> T {
            var url = base.appending(path: path)
            if !query.isEmpty { url.append(queryItems: query.map { URLQueryItem(name: $0.key, value: $0.value) }) }
            return try await Self.decode(data(URLRequest(url: url, timeoutInterval: timeout)))
        }

        guard ["records", "tryons/person", "tryons", "inspirations"].contains(path) else { return try await read(Self.base, timeout: 30) }
        do {
            return try await read(Self.base, timeout: 20)
        } catch let error as URLError {
            // 仅在读取记录遇到连接故障时切换到同一 Worker 的备用域名。
            switch error.code {
            case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .networkConnectionLost,
                 .secureConnectionFailed, .timedOut:
                try Task.checkCancellation()
                return try await read(Self.worker, timeout: 10)
            default:
                throw error
            }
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
        var request = URLRequest(url: Self.base.appending(path: path), timeoutInterval: path == "tryons" ? 75 : 45)
        request.httpMethod = method
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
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
