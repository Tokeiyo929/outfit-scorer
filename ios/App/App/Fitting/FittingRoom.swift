import UIKit
import Observation

enum PersonPhoto {
    case saved(URL)
    case history(HistoryPhoto)
    case upload(UIImage)

    var remoteURL: URL? {
        switch self {
        case .saved(let url): return url
        case .history(let photo): return photo.photoUrl
        case .upload: return nil
        }
    }

    var isUpload: Bool {
        if case .upload = self { return true }
        return false
    }

    func matches(_ other: PersonPhoto) -> Bool {
        switch (self, other) {
        case (.upload(let a), .upload(let b)): return a === b
        case (.saved(let a), .saved(let b)): return API.photoKey(a) == API.photoKey(b)
        case (.history(let a), .history(let b)): return a.id == b.id && a.photoUrl.path == b.photoUrl.path
        default: return false
        }
    }
}

/// 确认弹窗与实际请求使用同一组照片，签名刷新不影响对象路径。
struct TryOnRequest: Identifiable {
    let id = UUID()
    let person: PersonPhoto
    let idea: Idea

    func payload() throws -> [String: Any] {
        guard let url = idea.photoUrl else { throw Problem("请重新选择灵感图") }
        var data: [String: Any] = ["inspiration_id": idea.id.description, "inspiration_photo_path": url.path]
        switch person {
        case .history(let photo):
            for (key, value) in photo.tryonFields { data[key] = value }
        case .saved(let url): data["default_photo_path"] = url.path
        case .upload(let image): data["person_photo"] = try image.upload()
        }
        return data
    }
}

struct FittingResult {
    let id: Key
    let url: URL
    let request: TryOnRequest?
    let inspirationId: Key?
    var inspirationPhotoUrl: URL?
}

@MainActor @Observable
final class FittingRoom {
    enum Operation { case generate, saveDefault }

    let library: IdeaLibrary
    var selectingPerson = false
    private let api: API
    private var overridePhoto: PersonPhoto?
    private var portraitTicket = 0
    private var historyTicket = 0
    private var historyLoaded: Date?
    private var historyOffset = 0
    private(set) var hasMoreHistory = false
    var historyExpanded = false
    private var portraitOffset = 0
    private var portraitVersion: Int?
    private var portraitsLoaded: Date?
    private var submittedID: UUID?
    private var lastGeneration: FittingResult?
    private(set) var portraits: Portrait?
    private(set) var loadingPhotos = false
    private(set) var portraitError: String?
    private(set) var history = [Fitting]()
    private(set) var historyError: String?
    private(set) var loadingHistory = false
    private(set) var operation: Operation?
    private(set) var result: FittingResult?
    private(set) var failure: String?
    private(set) var deletingID: Key?
    private(set) var removingIdea = false
    var busy: Bool { operation != nil || deletingID != nil || removingIdea }
    var idea: Idea? { library.choice }
    var person: PersonPhoto? {
        if let overridePhoto { return overridePhoto }
        if let saved = portraits?.photoUrl { return .saved(saved) }
        return portraits?.suggested.map(PersonPhoto.history)
    }

    init(api: API, library: IdeaLibrary) {
        self.api = api
        self.library = library
    }

    func choose(_ idea: Idea) {
        guard !busy, idea.photoUrl != nil else { return }
        library.choose(idea)
        compose()
    }

    func choose(_ photo: PersonPhoto?) {
        guard !busy else { return }
        overridePhoto = photo
        compose()
    }

    func compose() {
        result = nil
        failure = nil
    }

    func open(_ row: Fitting) {
        guard !busy, let url = row.photoUrl else { return }
        let last = lastGeneration?.id == row.id ? lastGeneration : nil
        result = FittingResult(id: row.id, url: url, request: last?.request,
                               inspirationId: row.inspirationId, inspirationPhotoUrl: row.inspirationPhotoUrl)
        failure = nil
    }

    func canRemoveIdea(_ item: Idea) -> Bool {
        !removingIdea && !(operation == .generate && idea?.id == item.id)
    }

    func removeIdea(_ item: Idea) async throws {
        guard canRemoveIdea(item) else { throw Problem("请等当前操作完成后再删除灵感") }
        removingIdea = true
        defer { removingIdea = false }
        try await library.remove(item)
        historyTicket += 1
        loadingHistory = false
        for index in history.indices where history[index].inspirationId == item.id {
            history[index].inspirationPhotoUrl = nil
        }
        if result?.inspirationId == item.id { result?.inspirationPhotoUrl = nil }
        if lastGeneration?.inspirationId == item.id { lastGeneration?.inspirationPhotoUrl = nil }
    }

    func invalidatePhoto(_ id: Key) {
        if case .history(let selected) = overridePhoto, selected.id == id { overridePhoto = nil }
        portraits?.records.removeAll { $0.id == id }
        portraitsLoaded = nil
        portraitTicket += 1
        loadingPhotos = false
    }

    func loadPhotos(version: Int, append: Bool = false, force: Bool = false) async {
        if append {
            guard !loadingPhotos, portraits?.hasMore == true else { return }
        } else if !force, let date = portraitsLoaded, portraitVersion == version,
                  portraitError == nil, Date().timeIntervalSince(date) < 300 {
            return
        }
        portraitTicket += 1
        let ticket = portraitTicket
        loadingPhotos = true
        defer { if ticket == portraitTicket { loadingPhotos = false } }
        do {
            let params = append ? ["offset": String(portraitOffset)] : [:]
            var page: Portrait = try await api.get("tryons/person", params)
            guard ticket == portraitTicket, !Task.isCancelled else { return }
            let count = page.records.count
            if append, let current = portraits {
                let ids = Set(current.records.map(\.id))
                page.records = current.records + page.records.filter { !ids.contains($0.id) }
            }
            if count == 0 { page.hasMore = false }
            portraitOffset = (append ? portraitOffset : 0) + count
            portraits = page
            if case .history(let selected) = overridePhoto {
                if let fresh = page.records.first(where: { $0.id == selected.id }) {
                    overridePhoto = .history(fresh)
                } else if !page.hasMore { overridePhoto = nil }
            }
            portraitVersion = version
            portraitsLoaded = Date()
            portraitError = nil
        } catch {
            if ticket == portraitTicket && !Task.isCancelled { portraitError = error.localizedDescription }
        }
    }

    func loadHistory(append: Bool = false, force: Bool = false) async {
        if append {
            guard hasMoreHistory, !loadingHistory else { return }
        } else if !force, historyError == nil, let historyLoaded,
                  Date().timeIntervalSince(historyLoaded) < 300,
                  !history.contains(where: { $0.status == "processing" }) {
            return
        }
        historyTicket += 1
        let ticket = historyTicket
        let offset = append ? historyOffset : 0
        loadingHistory = true
        defer { if ticket == historyTicket { loadingHistory = false } }
        do {
            let page: FittingPage = try await api.get("tryons", ["limit": "24", "offset": String(offset)])
            guard ticket == historyTicket, !Task.isCancelled else { return }
            var ids = Set<Key>()
            history = ((append ? history : []) + page.items).filter { ids.insert($0.id).inserted }
            historyOffset = offset + page.items.count
            hasMoreHistory = page.hasMore && !page.items.isEmpty
            historyLoaded = Date()
            historyError = nil
        } catch {
            if ticket == historyTicket && !Task.isCancelled { historyError = error.localizedDescription }
        }
    }

    func remove(_ id: Key) async throws {
        guard !busy else { throw Problem("请等当前操作完成后再删除") }
        deletingID = id
        defer { deletingID = nil }
        try await api.write("tryons/\(id)", "DELETE")

        // 删除前发起的刷新可能还在路上，不能让旧列表恢复已删除的记录。
        historyTicket += 1
        loadingHistory = false
        let photo = history.first { $0.id == id }?.photoUrl
            ?? (result?.id == id ? result?.url : nil)
            ?? (lastGeneration?.id == id ? lastGeneration?.url : nil)
        if let index = history.firstIndex(where: { $0.id == id }) {
            history.remove(at: index)
            historyOffset = max(0, historyOffset - 1)
        }
        if result?.id == id { compose() }
        if lastGeneration?.id == id { lastGeneration = nil }
        if let photo { PhotoCache.shared.remove(photo) }
    }

    func prepare() -> TryOnRequest? {
        guard !busy, let idea, idea.photoUrl != nil, let person else { return nil }
        return TryOnRequest(person: person, idea: idea)
    }

    func generate(_ request: TryOnRequest) async {
        guard !busy, request.id != submittedID else { return }
        guard request.idea.id == idea?.id, request.idea.photoUrl?.path == idea?.photoUrl?.path,
              person?.matches(request.person) == true else {
            failure = "选中的照片已变化，请重新确认。"
            return
        }
        submittedID = request.id
        operation = .generate
        failure = nil
        do {
            let receipt = try await api.write("tryons", "POST", request.payload())
            guard let id = receipt.id, let url = receipt.photoUrl else { throw Problem("未收到图片，请刷新试穿记录") }
            result = FittingResult(id: id, url: url, request: request,
                                   inspirationId: request.idea.id, inspirationPhotoUrl: request.idea.photoUrl)
            lastGeneration = result
            if request.person.isUpload {
                portraitsLoaded = nil
                await loadPhotos(version: portraitVersion ?? 0, force: true)
                if portraitError == nil && portraits?.photoUrl != nil { overridePhoto = nil }
            }
        } catch {
            failure = error is URLError ? "连接中断，生成可能仍在进行。请先查看试穿记录，避免重复生成。" : error.localizedDescription
        }
        operation = nil
        await loadHistory(force: true)
    }

    func saveDefault() async throws {
        guard !busy, case .upload(let image) = overridePhoto else { return }
        operation = .saveDefault
        defer { operation = nil }
        let receipt = try await api.write("tryons/person", "PUT", ["photo": try image.upload()])
        guard let url = receipt.photoUrl else { throw Problem("未收到身材照，请下拉刷新") }
        portraitTicket += 1
        loadingPhotos = false
        portraits = Portrait(photoUrl: url, records: portraits?.records ?? [], hasMore: portraits?.hasMore ?? false)
        overridePhoto = nil
        portraitError = nil
    }
}
