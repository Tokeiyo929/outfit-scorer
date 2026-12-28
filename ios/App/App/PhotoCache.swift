import UIKit

@MainActor
final class PhotoCache {
    static let shared = PhotoCache()
    private let memory = NSCache<NSURL, UIImage>()
    private let disk: URLCache
    private var pending = [URL: Task<UIImage, Error>]()

    init(disk: URLCache = URLCache(memoryCapacity: 0, diskCapacity: 192 * 1024 * 1024,
                                   directory: URL.cachesDirectory.appending(path: "OutfitPhotos"))) {
        self.disk = disk
        memory.totalCostLimit = 64 * 1024 * 1024
    }

    func cached(_ key: URL) -> UIImage? {
        memory.object(forKey: key as NSURL)
    }

    func remember(_ image: UIImage, for url: URL) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        memory.setObject(image, forKey: API.photoKey(url) as NSURL, cost: cost)
    }

    func remove(_ url: URL) {
        let key = API.photoKey(url)
        pending[key]?.cancel()
        memory.removeObject(forKey: key as NSURL)
        disk.removeCachedResponse(for: URLRequest(url: key))
    }

    func image(_ url: URL, api: API) async throws -> UIImage {
        let key = API.photoKey(url)
        if let hit = cached(key) { return hit }
        if let task = pending[key] { return try await task.value }

        // 切换标签取消的是单个视图任务，其他视图仍可等待同一张图。
        let task = Task { try await Self.read(url, key: key, api: api, disk: self.disk) }
        pending[key] = task
        defer { pending[key] = nil }
        let image = try await task.value
        guard !task.isCancelled else { throw CancellationError() }
        remember(image, for: key)
        return image
    }

    private nonisolated static func read(_ url: URL, key: URL, api: API, disk: URLCache) async throws -> UIImage {
        let lookup = URLRequest(url: key)
        if let entry = disk.cachedResponse(for: lookup) {
            if let saved = entry.userInfo?["saved"] as? Date, Date().timeIntervalSince(saved) < 7 * 86400,
               let image = UIImage(data: entry.data) { return image }
            disk.removeCachedResponse(for: lookup)
        }
        // 仅网络请求使用完整签名。缓存中保留原始压缩图，供大图、打分和保存共用。
        let bytes = try await api.data(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        guard let image = UIImage(data: bytes) else { throw Problem("无法读取图片") }
        try Task.checkCancellation()
        if let response = HTTPURLResponse(url: key, statusCode: 200, httpVersion: "HTTP/1.1",
                                          headerFields: ["Cache-Control": "private, max-age=604800"]) {
            let entry = CachedURLResponse(response: response, data: bytes, userInfo: ["saved": Date()], storagePolicy: .allowed)
            disk.storeCachedResponse(entry, for: lookup)
        }
        return image
    }
}
