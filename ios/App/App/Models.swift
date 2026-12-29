import Foundation

// Neon BIGSERIAL arrives as a decimal string. Update responses can use numbers.
struct Key: Codable, Hashable, CustomStringConvertible {
    let value: Int64
    var description: String { String(value) }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        let number = (try? c.decode(Int64.self)) ?? (try? c.decode(String.self)).flatMap(Int64.init)
        guard let number, number > 0 else {
            throw DecodingError.dataCorruptedError(in: c, debugDescription: "无效编号")
        }
        value = number
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(description)
    }
}

enum Beijing {
    static let zone = TimeZone(identifier: "Asia/Shanghai")!
    static func key(_ date: Date, month: Bool = false) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = zone
        f.dateFormat = month ? "yyyy-MM" : "yyyy-MM-dd"
        return f.string(from: date)
    }

    static func parse(_ value: String) -> Date? {
        (try? Date(value, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
            ?? (try? Date(value, strategy: .iso8601))
    }

    static func label(_ value: String) -> String {
        parse(value).map { key($0) } ?? String(value.prefix(10))
    }
}

struct Garment: Decodable, Identifiable {
    static let categories = ["打底", "毛衣", "外套", "裤子", "鞋子", "袜子", "内着", "配饰"]
    static let likes = ["偏喜欢", "很喜欢", "超喜欢"]
    let id: Key
    let brand, category: String
    let color: Swatch
    let likeLevel: Int
    let slot, note, createdAt, lastWornAt: String?
    let photoUrl: URL?
    let wearCount, badN: Int?

    var title: String { (brand.isEmpty ? "" : brand + " · ") + color.name + category }
    var position: String {
        if let slot, !slot.isEmpty { return slot }
        if category == "裤子" { return "bottom" }
        return Self.categories.prefix(3).contains(category) ? "top" : ""
    }
    var idleSince: String { lastWornAt ?? createdAt ?? "" }
    var idleDays: Int { max(0, Int(-(Beijing.parse(idleSince)?.timeIntervalSinceNow ?? 0) / 86400)) }
}

struct Outfit: Decodable, Identifiable {
    let id: Key
    let createdAt: String
    let photoUrl: URL?
    let score: Int
    let top, bottom: Swatch
    let comment, grade, sub: String
    let topBad, bottomBad, topLike, bottomLike: Bool
    let garments: [Garment]

    func garment(_ position: String) -> Garment? {
        garments.first { $0.position == position }
    }
}

struct Idea: Decodable, Identifiable {
    let id: Key
    let photoUrl: URL?
    let note, createdAt: String
}

struct Fitting: Decodable, Identifiable {
    let id: Key
    let photoUrl: URL?
    let inspirationId: Key?
    var inspirationPhotoUrl: URL?
    let title, status, error: String
}

struct Summary: Decodable {
    struct Recent: Decodable, Identifiable {
        let id: Key
        let score: Int
        let photoUrl: URL?
    }
    let todayCount: Int
    let records: [Recent]
}

struct Stats: Decodable {
    struct Rank: Decodable, Identifiable {
        let id: Key
        let name: String
        let wearCount, avgScore, badN: Int?
    }
    struct ColorRank: Decodable {
        let name: String
        let n, avgScore: Int
    }
    struct Best: Decodable {
        let score: Int
        let date, comment: String
    }
    struct Year: Decodable {
        let year, total, avgScore: Int
        let best: Best?
        let topGarment, badKing: Rank?
    }
    struct Entry: Decodable {
        let d: String
        let score: Int
    }
    let total, thisMonth, avgScore, bestScore, streak, monthAvg, monthDays: Int
    let recentAvg, priorAvg, badTop, badBottom: Int
    let recentScores: [Entry]
    let monthBest: Best?
    let monthDaysList: [String]
    let yearly: Year
    let top, idle, bad: [Rank]
    let colors: [ColorRank]
}

struct Wear: Decodable {
    struct Best: Decodable { let score: Int; let date: String }
    struct Mate: Decodable, Identifiable { let id: Key; let name: String; let n: Int }
    let n, avg: Int
    let last: String
    let best: Best
    let mates: [Mate]
}

struct ItemsPage: Decodable { let items: [Garment]; let hasMore: Bool }
struct RecordPage: Decodable { let records: [Outfit]; let hasMore: Bool }
struct IdeaPage: Decodable { let inspirations: [Idea]; let hasMore: Bool }
struct FittingPage: Decodable {
    let items: [Fitting]
    let hasMore: Bool
}
struct HistoryPhoto: Decodable, Identifiable {
    let id: Key
    let createdAt: String
    let photoUrl: URL

    var tryonFields: [String: String] {
        ["person_record_id": id.description, "person_photo_path": photoUrl.path]
    }
}

struct Portrait: Decodable {
    let photoUrl: URL?
    var records: [HistoryPhoto]
    var hasMore: Bool

    var suggested: HistoryPhoto? { photoUrl == nil ? records.first : nil }
}
struct WearResponse: Decodable { let wear: Wear? }

struct ListPageState {
    let version: Int
    let query: [String: String]
    let hasMore: Bool
    var loadedAt = Date()

    func isFresh(version: Int, query: [String: String], now: Date = Date()) -> Bool {
        self.version == version && self.query == query && (0.0..<300.0).contains(now.timeIntervalSince(loadedAt))
    }
}

struct HistoryFilter: Equatable {
    var period = "全部"
    var date = Date()
    var color = ""
    var garment: Key?
    var byScore = false

    var query: [String: String] {
        var q = [String: String]()
        if period == "按日" { q["day"] = Beijing.key(date) }
        if period == "按月" { q["month"] = Beijing.key(date, month: true) }
        if !color.isEmpty { q["color"] = color }
        q["garment_id"] = garment?.description
        if byScore { q["sort"] = "score" }
        return q
    }
}
