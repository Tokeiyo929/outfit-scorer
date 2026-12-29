import UIKit
import Observation

/// 灵感页和试衣选择器共用同一份分页、选中项和缓存。
@MainActor @Observable
final class IdeaLibrary {
    private let api: API
    private var generation = 0
    private var offset = 0
    private(set) var items = [Idea]()
    private(set) var page: ListPageState?
    private(set) var loading = false
    private(set) var error: String?
    private(set) var choice: Idea?
    var hasMore: Bool { page?.hasMore == true }

    init(api: API) { self.api = api }

    func choose(_ idea: Idea) {
        guard idea.photoUrl != nil else { return }
        choice = idea
    }

    func load(append: Bool = false, force: Bool = false) async {
        if append {
            guard hasMore, !loading else { return }
        } else if !force, error == nil, page?.isFresh(version: 0, query: [:]) == true {
            return
        }
        generation += 1
        let ticket = generation
        let start = append ? offset : 0
        loading = true
        defer { if ticket == generation { loading = false } }
        do {
            let response: IdeaPage = try await api.get("inspirations", ["offset": String(start)])
            guard ticket == generation, !Task.isCancelled else { return }
            var ids = Set<Key>()
            let combined = (append ? items : []) + response.inspirations
            items = combined.filter { ids.insert($0.id).inserted }
            offset = start + response.inspirations.count
            page = ListPageState(version: 0, query: [:], hasMore: response.hasMore && !response.inspirations.isEmpty)
            if let previous = choice {
                if let updated = items.first(where: { $0.id == previous.id }) {
                    choice = updated.photoUrl == nil ? nil : updated
                } else if !hasMore {
                    choice = nil
                }
            }
            error = nil
        } catch {
            if ticket == generation && !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func invalidate() {
        generation += 1
        loading = false
        page = nil
    }

    func add(_ image: UIImage, note: String, select: Bool) async throws {
        let caption = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let saved = try await api.write("inspirations", "POST", ["photo": try image.upload(), "note": caption])
        invalidate()
        if let id = saved.id, let url = saved.photoUrl, let date = saved.createdAt {
            let idea = Idea(id: id, photoUrl: url, note: caption, createdAt: date)
            items.removeAll { $0.id == id }
            items.insert(idea, at: 0)
            if select { choose(idea) }
        }
        await load(force: true)
    }

    func remove(_ idea: Idea) async throws {
        try await api.write("inspirations/\(idea.id)", "DELETE")
        // 作废删除前发起的请求，保留已加载的其他页和当前滚动位置。
        generation += 1
        loading = false
        if let url = idea.photoUrl { PhotoCache.shared.remove(url) }
        if let index = items.firstIndex(where: { $0.id == idea.id }) {
            items.remove(at: index)
            offset = max(0, offset - 1)
        }
        if choice?.id == idea.id { choice = nil }
        if items.isEmpty && hasMore { await load(force: true) }
    }
}

extension Idea {
    var caption: String { note.isEmpty ? Beijing.label(createdAt) : note }
}
