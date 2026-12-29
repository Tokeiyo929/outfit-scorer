#if DEBUG
import UIKit

final class FixtureProtocol: URLProtocol {
    static let loginToken = String(repeating: "e", count: 64)
    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        return URLSession(configuration: config)
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    static let photo = "https://fixture.invalid/photo"
    static let date = "2026-12-20T21:35:00.000Z"
    static let blue = ["name":"牛仔蓝", "hex":"#5972A0", "hsl":"hsl(219,28,49%)"]
    static let white = ["name":"米白", "hex":"#F3EEE1", "hsl":"hsl(43,43,92%)"]
    static let garments: [[String: Any]] = [
        ["id":"12", "category":"毛衣", "brand":"恒源祥", "color":white, "like_level":2, "wear_count":5,
         "note":"适合叠穿", "created_at":date, "photo_url":photo + "/top"],
        ["id":13, "category":"裤子", "brand":"优衣库", "color":blue, "like_level":1, "wear_count":2, "created_at":date, "photo_url":photo + "/bottom"],
        ["id":14, "category":"外套", "brand":"", "color":blue, "like_level":0, "wear_count":0, "created_at":date]
    ]
    static let record: [String: Any] = [
        "id":"1", "score":88, "top":white, "bottom":blue, "grade":"协调", "sub":"深浅过渡自然",
        "created_at":date, "photo_url":photo, "comment":"针织衫配直筒裤，适合周末出门。\n下次试试配一双浅色鞋。",
        "top_bad":false, "bottom_bad":false, "top_like":true, "bottom_like":false, "garments":Array(garments.prefix(2))
    ]
    static let report: [String: Any] = [
        "total":18, "this_month":7, "avg_score":82, "best_score":96, "streak":3, "month_avg":86, "month_days":6,
        "recent_avg":87, "prior_avg":76, "bad_top":0, "bad_bottom":1, "month_days_list":["2026-12-01","2026-12-20"],
        "recent_scores":[65,80,76,96,88].map { ["d":"12-20","score":$0] as [String: Any] },
        "month_best":["score":96, "date":"12-20", "comment":"很舒服"] as [String: Any],
        "yearly":["year":2026, "total":18, "avg_score":82],
        "top":[["id":"12","name":"毛衣","wear_count":5,"avg_score":85] as [String: Any]], "idle":[], "bad":[],
        "colors":[["name":"牛仔蓝", "n":3, "avg_score":86] as [String: Any]]
    ]

    static func image(_ path: String) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 320, height: 420), format: format).image { ctx in
            UIColor(red: 0.89, green: 0.87, blue: 0.84, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 420))
            func shape(_ points: [(Int,Int)], _ color: UIColor) {
                let path = UIBezierPath()
                for (i, p) in points.enumerated() {
                    let point = CGPoint(x: p.0, y: p.1)
                    if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
                }
                path.close()
                color.setFill()
                path.fill()
            }
            var pants = UIColor(red: 0.24, green: 0.36, blue: 0.59, alpha: 1)
            var shirt = UIColor.white
            switch (path as NSString).lastPathComponent {
            case "idea7", "result": shirt = .systemIndigo; pants = .white
            case "idea8", "2": shirt = .systemBrown; pants = .darkGray
            case "idea9", "3": shirt = .systemTeal
            case "idea10", "4": shirt = .systemPink; pants = .black
            case "idea11", "5": shirt = .systemYellow; pants = .darkGray
            case "idea12", "6": shirt = .black; pants = .white
            default: break
            }
            if path.hasSuffix("result") { ctx.cgContext.translateBy(x: 0, y: 14) }
            if !path.hasSuffix("top") {
                if path.hasSuffix("bottom") { ctx.cgContext.translateBy(x: 0, y: -95) }
                shape([(95,190),(225,190),(231,390),(171,390),(160,263),(149,390),(89,390)], pants)
            }
            if !path.hasSuffix("bottom") {
                if path.hasSuffix("top") { ctx.cgContext.translateBy(x: 0, y: 88) }
                shape([(20,100),(125,32),(160,55),(195,32),(300,100),(267,158),(230,135),(230,216),(90,216),(90,135),(53,158)], shirt)
            }
        }
    }

    override func startLoading() {
        guard let url = request.url else { return }
        let path = url.path
        let json: [String: Any]
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        let summary = query?.first { $0.name == "summary" }?.value
        let protectedPath = path.hasPrefix("/api/") && !["/api/auth/send", "/api/auth/verify"].contains(path)
        let bearer = request.value(forHTTPHeaderField: "Authorization")
        if (bearer == "Bearer " + Self.loginToken) != protectedPath {
            client?.urlProtocol(self, didFailWithError: URLError(.userAuthenticationRequired))
            return
        }
        switch (request.httpMethod, path) {
        case ("POST", "/api/auth/send"), ("GET", "/api/auth/session"), ("POST", "/api/auth/logout"):
            json = ["ok":true]
        case ("POST", "/api/auth/verify"): json = ["ok":true, "token":Self.loginToken]
        case ("GET", "/api/items"), ("POST", "/api/items/upload"), ("POST", "/api/items/complete"):
            if url.host == API.base.host {
                client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
                return
            }
            guard url.host == "outfit-worker.keiyokaze.workers.dev" else {
                client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                return
            }
            if path.hasSuffix("/upload") {
                json = ["ok":true, "upload_url":"https://picture-1308512221.cos.ap-guangzhou.myqcloud.com/outfit/garment-test.jpg",
                        "authorization":"fixture"]
            } else if path.hasSuffix("/complete") {
                json = ["ok":true, "item":Self.garments[0]]
            } else {
                json = ["items":Self.garments, "has_more":false]
            }
        case ("PUT", "/outfit/garment-test.jpg"):
            guard request.value(forHTTPHeaderField: "Content-Type") == "image/jpeg",
                  request.value(forHTTPHeaderField: "Content-MD5")?.count == 24,
                  request.value(forHTTPHeaderField: "x-cos-forbid-overwrite") == "true" else {
                client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                return
            }
            respond(Data(), url)
            return
        case ("GET", "/api/records") where summary == "wear":
            json = ["wear":["n":5, "avg":82, "last":"前天", "best":["score":96,"date":"2026-12-20"] as [String:Any], "mates":[]] as [String:Any]]
        case ("GET", "/api/records") where summary == "1":
            json = ["records":[Self.record], "today_count":1]
        case ("GET", "/api/records"):
            if url.host == API.base.host && query?.contains(where: { $0.name == "offset" }) == true {
                client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
                return
            }
            if url.host != API.base.host {
                guard url.host == "outfit-worker.keiyokaze.workers.dev",
                      query?.contains(URLQueryItem(name: "offset", value: "0")) == true,
                      query?.contains(URLQueryItem(name: "photos", value: "outfit")) == true else {
                    client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                    return
                }
            }
            json = ["records":[Self.record], "has_more":false]
        case ("GET", "/api/stats"): json = Self.report
        case ("GET", "/api/inspirations"):
            let notes = ["通勤搭配", "周末 · 高腰直筒裤与浅色针织", "湖蓝配牛仔", "粉色短袖", "暖黄色上衣", ""]
            let ideas = notes.enumerated().map { i, note in
                ["id":String(i+7), "note":note, "photo_url":Self.photo+"/idea\(i+7)", "created_at":Self.date]
            }
            json = ["has_more":false, "inspirations":ideas]
        case ("DELETE", "/api/inspirations/7"), ("DELETE", "/api/inspirations/9"):
            json = ["ok":true]
        case ("DELETE", "/api/inspirations/8"):
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        case ("GET", "/api/tryons/person"):
            let photos = (1...6).map { index in
                ["id":String(index), "created_at":"2026-12-\(21 - index)T06:00:00Z",
                 "photo_url":Self.photo + "/\(index)"]
            }
            json = ["photo_url":NSNull(), "records":photos, "has_more":false]
        case ("GET", "/api/tryons"):
            if query?.contains(URLQueryItem(name: "offset", value: "4")) == true {
                json = ["has_more":false, "items":[
                    ["id":"87","status":"done","error":"","title":"黑白配","photo_url":Self.photo+"/1"]
                ]]
            } else {
                json = ["has_more":true, "items":[
                    ["id":"91","status":"done","error":"","title":"周末","photo_url":Self.photo+"/2",
                     "inspiration_id":"7","inspiration_photo_url":Self.photo+"/idea7"],
                    ["id":"90","status":"done","error":"","title":"牛仔","photo_url":Self.photo+"/3",
                     "inspiration_id":"8","inspiration_photo_url":Self.photo+"/idea8"],
                    ["id":"89","status":"done","error":"","title":"短袖","photo_url":Self.photo+"/4"],
                    ["id":"88","status":"failed","error":"请选择清晰的单人照","title":"通勤"]
                ]]
            }
        case ("POST", "/api/tryons"):
            json = ["ok":true, "id":"92", "photo_url":Self.photo+"/result"]
        case ("DELETE", "/api/tryons/92"), ("DELETE", "/api/tryons/88"), ("DELETE", "/api/tryons/91"):
            json = ["ok":true]
        case ("DELETE", "/api/tryons/90"):
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        case ("PUT", "/api/tryons/person"):
            json = ["ok":true, "photo_url":Self.photo+"/default"]
        case ("POST", "/api/records"): json = ["ok":true, "id":"40"]
        case ("GET", _) where url.host == "fixture.cos.test.myqcloud.com":
            guard query?.contains(URLQueryItem(name: "q-signature", value: "first")) == true else {
                client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
                return
            }
            respond(Self.image(path).pngData()!, url)
            return
        case ("GET", _) where url.host == "fixture.invalid":
            respond(Self.image(path).pngData()!, url)
            return
        default: client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        respond(try! JSONSerialization.data(withJSONObject: json), url)
    }

    private func respond(_ data: Data, _ url: URL) {
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor enum Diagnostics {
    static var enabled: Bool { CommandLine.arguments.contains("-autoTest") || CommandLine.arguments.contains("-autoSmoke") }
    static let directory = FileManager.default.temporaryDirectory.appending(path: "diagnostics")

    static func login(_ account: OwnerSession) async throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if CommandLine.arguments.contains("-autoSmoke") {
            try await wait("login foreground") { UIApplication.shared.applicationState == .active }
            try await Task.sleep(for: .seconds(3))
            try await shot("login")
        }
        guard await account.login(phone: "13000000000"),
              await account.login(phone: "13000000000", code: "123456") else {
            throw Problem("fixture login")
        }
    }

    static func run(_ store: Store) async {
        guard enabled else { return }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            if CommandLine.arguments.contains("-autoTest") { try await test(store.api) }
            else { try await tour(store) }
            try "pass".write(to: directory.appending(path: "done"), atomically: true, encoding: .utf8)
        } catch {
            try? String(describing: error).write(to: directory.appending(path: "failure"), atomically: true, encoding: .utf8)
        }
    }

    private static func test(_ api: API) async throws {
        _ = try await api.loginRequest("session")
        let cacheURL = "https://fixture.cos.test.myqcloud.com/outfit/\(UUID().uuidString).jpg?q-signature="
        let firstURL = URL(string: cacheURL + "first")!
        let rotated = URL(string: cacheURL + "rotated")!
        let disk = URLCache(memoryCapacity: 0, diskCapacity: 8 * 1024 * 1024,
                            directory: directory.appending(path: "test-cache"))
        let cache = PhotoCache(disk: disk)
        async let first = cache.image(firstURL, api: api)
        async let second = cache.image(firstURL, api: api)
        let (a, b) = try await (first, second)
        let hit = try await cache.image(rotated, api: api)
        guard a === b, a === hit else { throw Problem("photo memory cache") }
        let restored = try await PhotoCache(disk: disk).image(rotated, api: api)
        guard restored.size == a.size else { throw Problem("photo disk cache") }
        let items = try await api.wardrobe()
        let itemPhoto = try FixtureProtocol.image("/photo/top").garmentJPEG()
        let uploader = ItemUpload()
        let added = try await uploader.save(api: api, fields: ["category":"毛衣", "brand":"恒源祥"], jpeg: itemPhoto)
        guard added.id.value == 12, added.title == "恒源祥 · 米白毛衣", items.last?.title == "牛仔蓝外套", uploader.stage.isEmpty else {
            throw Problem("direct item upload and confirmation")
        }
        let page: RecordPage = try await api.get("records")
        guard let record = page.records.first, items.count == 3 else { throw Problem("fixture") }
        let retried: RecordPage = try await api.get("records", ["offset":"0", "photos":"outfit"])
        guard retried.records.first?.id == record.id else { throw Problem("history retry") }
        let portraits: Portrait = try await api.get("tryons/person")
        guard portraits.suggested?.id == record.id, portraits.records.count == 6 else {
            throw Problem("history portrait")
        }
        try await testFitting(api)
        var draft = Draft(record)
        draft.setImage(FixtureProtocol.image("/photo"))
        guard draft.top?.name == "白色", draft.bottom?.rgb.b ?? 0 > 100,
              draft.topID == items[0].id, draft.bottomID == items[1].id, draft.topMark == "喜欢",
              !Suggestion.rank(items: items, records: page.records, feels: 5).isEmpty else { throw Problem("draft or recommendations") }
        let result = try await api.write("records", "POST", draft.createPayload())
        guard result.id?.value == 40 else { throw Problem("create") }
        do {
            let _: Summary = try await api.get("unknown")
            throw Problem("unexpected network fallback")
        } catch is URLError {}
    }

    private static func testFitting(_ api: API) async throws {
        let library = IdeaLibrary(api: api)
        let room = FittingRoom(api: api, library: library)
        await library.load()
        await room.loadPhotos(version: 0)
        guard library.items.count == 6, room.prepare() == nil,
              let photos = room.portraits?.records, photos.count == 6 else { throw Problem("empty selection") }
        room.choose(library.items[0])
        guard let pair = room.prepare() else { throw Problem("prepare") }
        let fields = try pair.payload()
        guard fields["person_record_id"] as? String == "1", fields["person_photo_path"] as? String == "/photo/1",
              fields["inspiration_id"] as? String == "7", fields["inspiration_photo_path"] as? String == "/photo/idea7",
              fields.count == 4 else { throw Problem("history and inspiration payload") }
        room.choose(.history(photos[1]))
        await room.generate(pair)
        guard room.failure != nil, room.result == nil else { throw Problem("stale confirmation") }
        room.choose(nil)
        await room.generate(pair)
        guard room.result?.request?.id == pair.id, room.history.count == 4,
              room.result?.url.path == "/photo/result", !room.busy else { throw Problem("generate") }
        guard let generated = room.result, generated.id.value == 92 else { throw Problem("result id") }
        try await room.remove(room.history[3].id)
        guard room.history.count == 3, room.result?.id == generated.id else { throw Problem("remove failed row") }
        PhotoCache.shared.remember(FixtureProtocol.image("/photo"), for: generated.url)
        try await room.remove(generated.id)
        guard room.result == nil, room.history.count == 3, room.prepare()?.idea.id == pair.idea.id,
              room.person?.matches(pair.person) == true, PhotoCache.shared.cached(generated.url) == nil else {
            throw Problem("remove generated photo")
        }
        room.open(room.history[1])
        do {
            try await room.remove(room.history[1].id)
            throw Problem("unexpected deletion success")
        } catch is URLError {}
        guard room.history.count == 3, room.result?.id.value == 90, !room.busy else { throw Problem("delete offline") }
        room.open(room.history[0])
        guard room.result?.request == nil, room.result?.inspirationPhotoUrl?.path == "/photo/idea7" else {
            throw Problem("historical inspiration comparison")
        }
        try await room.remove(room.history[0].id)
        guard room.result == nil, room.history.map({ $0.id.value }) == [90, 89] else { throw Problem("remove open history") }
        room.choose(library.items[1])
        guard room.person?.matches(pair.person) == true, room.result == nil else { throw Problem("change outfit") }
        room.choose(library.items[0])
        await room.generate(pair)
        guard room.result == nil else { throw Problem("repeated confirmation") }
        room.choose(.upload(FixtureProtocol.image("/photo")))
        try await room.saveDefault()
        let saved = try room.prepare()?.payload()
        guard saved?["default_photo_path"] as? String == "/photo/default", saved?.count == 3 else {
            throw Problem("saved photo")
        }
        guard let next = room.prepare(), let url = next.idea.photoUrl else { throw Problem("missing idea") }
        await room.generate(next)
        let original = room.result?.url
        let loadedAt = library.page?.loadedAt
        do {
            try await room.removeIdea(library.items[1])
            throw Problem("unexpected inspiration deletion")
        } catch is URLError {}
        guard library.items.count == 6, !room.busy else { throw Problem("retain idea offline") }
        try await room.removeIdea(library.items[2])
        guard room.idea?.id == next.idea.id, room.result?.inspirationPhotoUrl == url else { throw Problem("unrelated idea") }
        PhotoCache.shared.remember(FixtureProtocol.image("/photo"), for: url)
        try await room.removeIdea(next.idea)
        guard library.items.map({ $0.id.value }) == [8, 10, 11, 12], library.page?.loadedAt == loadedAt,
              room.idea == nil, room.prepare() == nil, room.person?.matches(next.person) == true,
              room.result?.inspirationPhotoUrl == nil, room.result?.url == original, room.history.count == 4,
              room.history[0].inspirationPhotoUrl == nil, room.history[1].inspirationPhotoUrl != nil,
              PhotoCache.shared.cached(url) == nil, !room.busy else { throw Problem("delete selected inspiration") }
        await room.loadHistory(append: true)
        await room.loadHistory()
        guard !room.hasMoreHistory, room.history.map({ $0.id.value }) == [91, 90, 89, 88, 87] else {
            throw Problem("history pagination and reuse")
        }
    }

    private static func wait(_ name: String, until ready: () -> Bool) async throws {
        for _ in 0..<200 {
            if ready() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw Problem("Timeout: \(name)")
    }

    private static func shot(_ name: String, ready: () -> Bool = { true }) async throws {
        try await wait(name, until: ready)
        try await Task.sleep(for: .milliseconds(850))
        try name.write(to: directory.appending(path: "now-" + name), atomically: true, encoding: .utf8)
        try await wait("ack-" + name) { FileManager.default.fileExists(atPath: directory.appending(path: "ack-" + name).path) }
    }

    private static func tour(_ s: Store) async throws {
        // A cold simulator can still be showing SpringBoard when the first API calls finish.
        try await wait("foreground") {
            UIApplication.shared.applicationState == .active &&
                UIApplication.shared.connectedScenes.contains { $0.activationState == .foregroundActive }
        }
        try await Task.sleep(for: .seconds(4))
        try await shot("ideas") { !s.ideas.items.isEmpty && !s.fitting.history.isEmpty }
        s.tryOn(s.ideas.items[0])
        try await shot("fitting") {
            s.tab == .ideas && s.showingFitting && s.fitting.idea?.id == s.ideas.items.first?.id && s.fitting.person != nil
        }
        s.fitting.selectingPerson = true
        try await shot("picker-person")
        s.fitting.selectingPerson = false
        try await Task.sleep(for: .seconds(1))
        guard let request = s.fitting.prepare() else { throw Problem("missing input") }
        await s.fitting.generate(request)
        try await shot("result") { s.fitting.result != nil }
        s.showingFitting = false
        try await Task.sleep(for: .seconds(1))
        s.fitting.historyExpanded = true
        await s.fitting.loadHistory(append: true)
        try await shot("picker-history") { s.fitting.history.count == 5 }
        s.fitting.historyExpanded = false
        try await Task.sleep(for: .seconds(1))
        s.tab = .score
        try await shot("home") { s.summary != nil && s.items.count == 3 }
        s.showingSuggestions = true
        try await shot("suggestions")
        s.showingSuggestions = false
        try await Task.sleep(for: .seconds(1))
        let image = FixtureProtocol.image("/photo")
        s.source = image
        s.cropping = true
        try await shot("crop")
        s.cropping = false
        s.draft.setImage(image)
        try await shot("analysis")
        s.tab = .closet
        try await shot("wardrobe")
        s.editor = s.items.first
        try await shot("garment")
        s.editor = nil
        try await Task.sleep(for: .seconds(1))
        s.addItem = true
        try await shot("add-item")
        s.addItem = false
        s.tab = .ideas
        try await Task.sleep(for: .seconds(1))
        s.addIdea = true
        try await shot("add-idea")
        s.addIdea = false
        try await Task.sleep(for: .seconds(1))
        s.previewIdea = s.ideas.items[0]
        try await shot("preview")
        s.previewIdea = nil
        try await Task.sleep(for: .seconds(1))
        s.tab = .history
        try await shot("history") { !s.records.isEmpty }
        let ideasLoaded = s.ideas.page?.loadedAt
        let historyLoaded = s.historyPage?.loadedAt
        s.tab = .ideas
        try await Task.sleep(for: .milliseconds(700))
        s.tab = .history
        try await Task.sleep(for: .milliseconds(700))
        guard ideasLoaded != nil, historyLoaded != nil,
              s.ideas.page?.loadedAt == ideasLoaded, s.historyPage?.loadedAt == historyLoaded else {
            throw Problem("list reloaded on tab switch")
        }
        s.editingRecord = s.records.first
        try await shot("edit")
        s.editingRecord = nil
        try await Task.sleep(for: .seconds(1))
        s.showingStats = true
        try await shot("stats") { s.stats != nil }
        s.showingStats = false
    }
}
#endif
