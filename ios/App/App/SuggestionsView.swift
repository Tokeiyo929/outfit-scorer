import SwiftUI

struct Suggestion: Identifiable {
    let top, bottom: Garment
    let shoes, coat: Garment?
    let reason: String
    let score: Int
    var id: String { "\(top.id)-\(bottom.id)" }

    static func rank(items: [Garment], records: [Outfit], feels: Double?) -> [Suggestion] {
        var history = [String: [Outfit]]()
        var likes = [Key: Int]()
        for record in records {
            let top = record.garment("top"), bottom = record.garment("bottom")
            if let top, record.topLike { likes[top.id, default: 0] += 1 }
            if let bottom, record.bottomLike { likes[bottom.id, default: 0] += 1 }
            if let top, let bottom { history["\(top.id)-\(bottom.id)", default: []].append(record) }
        }
        func value(_ item: Garment) -> Int {
            let wear = max(0, 10 - 2 * (item.wearCount ?? 0))
            let penalty = min(20, 6 * (item.badN ?? 0))
            return item.likeLevel * 4 + wear - penalty + min(8, (likes[item.id] ?? 0) * 4)
        }
        func extra(_ category: String, with item: Garment) -> Garment? {
            func points(_ other: Garment) -> Int { value(other) + item.color.harmony(other.color).points }
            return items.filter { $0.category == category }.max { points($0) < points($1) }
        }
        let cold = (feels ?? 20) <= 12
        let tops = items.filter { $0.position == "top" }
        let inner = tops.filter { $0.category != "外套" }
        let bottoms = items.filter { $0.position == "bottom" }
        var result = [Suggestion]()
        for top in (cold && !inner.isEmpty ? inner : tops) {
            let thick = top.category != "打底"
            let temperature = feels ?? 20
            let bonus = temperature < 15 ? (thick ? 10 : 3) : temperature >= 25 ? (thick ? 0 : 10) : 4
            for bottom in bottoms {
                let match = top.color.harmony(bottom.color)
                var reasons = [match.title, match.detail]
                var score = value(top) + value(bottom) + match.points + bonus + Int.random(in: 0...9)
                if let prior = history["\(top.id)-\(bottom.id)"] {
                    let average = prior.map(\.score).reduce(0, +) / prior.count
                    let bad = prior.contains { $0.topBad || $0.bottomBad }
                    score += bad ? -15 : average < 60 ? -12 : average < 75 ? -6 : average >= 85 ? 6 : 0
                    reasons.append("穿过 \(prior.count) 次，均分 \(average)" + (bad ? "，有过雷点" : ""))
                }
                if cold { reasons.append("天冷建议叠穿") }
                if temperature >= 25 && !thick { reasons.append("适合热天") }
                if result.count == 4 && score <= result[3].score { continue }
                let coat = cold && top.category != "外套" ? extra("外套", with: top) : nil
                result.append(Suggestion(top: top, bottom: bottom, shoes: extra("鞋子", with: bottom),
                                         coat: coat, reason: reasons.joined(separator: " · "), score: score))
                result.sort { $0.score > $1.score }
                if result.count > 4 { result.removeLast() }
            }
        }
        return result
    }
}

struct SuggestionsView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var records = [Outfit]()
    @State private var suggestions = [Suggestion]()
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        List {
            if loading { ProgressView() }
            if let error { LoadError(message: error, retry: load) }
            if !loading && suggestions.isEmpty {
                ContentUnavailableView("还缺单品", systemImage: "tshirt", description: Text("在衣橱添加上衣和裤子，就可以获得推荐。"))
            }
            ForEach(suggestions) { suggestion in
                Section {
                    HStack {
                        ForEach([suggestion.top, suggestion.bottom]) { item in
                            VStack {
                                RemotePhoto(url: item.photoUrl).frame(height: 135)
                                Text(item.title).font(.headline)
                            }
                        }
                    }
                    Text(suggestion.reason).font(.callout).foregroundStyle(.secondary)
                    ForEach([suggestion.coat, suggestion.shoes].compactMap { $0 }) { extra in
                        Button("搭配\(extra.category) · \(extra.title)") { dismiss(); store.history(extra.id) }
                    }
                    Button("就穿这套") {
                        store.draft.topID = suggestion.top.id
                        store.draft.bottomID = suggestion.bottom.id
                        dismiss()
                    }
                }
            }
        }
        .navigationTitle("今日推荐")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton() }
            ToolbarItem(placement: .primaryAction) { Button("换一批") { shuffle() } }
        }
        .task { await load() }
    }

    private func shuffle() {
        suggestions = Suggestion.rank(items: store.items, records: records, feels: store.weather.feels)
    }

    private func load() async {
        loading = true
        await store.loadItems()
        do {
            let page: RecordPage = try await store.api.get("records", ["limit": "100", "photos": "none"])
            records = page.records
            error = store.itemError
        } catch { self.error = error.localizedDescription }
        shuffle()
        loading = false
    }
}
