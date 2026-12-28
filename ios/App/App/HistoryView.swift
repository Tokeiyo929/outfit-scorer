import SwiftUI
import Charts

struct HistoryView: View {
    @Environment(Store.self) private var store
    @State private var loading = false
    @State private var generation = 0
    @State private var expanded = false
    @State private var color = ""
    @State private var failure: (message: String, append: Bool)?

    var body: some View {
        @Bindable var store = store
        List {
            Section {
                DisclosureGroup("筛选与排序", isExpanded: $expanded) {
                    Picker("时间", selection: $store.filter.period) {
                        ForEach(["全部", "按日", "按月"], id: \.self) { Text($0) }
                    }.pickerStyle(.segmented)
                    if store.filter.period != "全部" {
                        DatePicker("日期", selection: $store.filter.date, displayedComponents: .date)
                            .environment(\.timeZone, Beijing.zone)
                    }
                    Picker("单品", selection: $store.filter.garment) {
                        Text("全部").tag(Key?.none)
                        ForEach(store.items) { item in Text(item.title).tag(Optional(item.id)) }
                    }
                    HStack {
                        TextField("颜色名称，如牛仔蓝", text: $color).onSubmit { store.filter.color = color }
                        Button("应用") { store.filter.color = color }.buttonStyle(.borderless)
                    }
                    Toggle("高分优先", isOn: $store.filter.byScore)
                }
                if !store.filter.query.isEmpty {
                    HStack {
                        Text(activeFilters).font(.subheadline)
                        Spacer()
                        Button("清除") { store.filter = HistoryFilter(); color = "" }.buttonStyle(.borderless)
                    }
                }
            }
            if let failure, !failure.append {
                LoadError(message: failure.message) { await load() }
            }
            if store.records.isEmpty && !loading && failure == nil {
                ContentUnavailableView("暂无穿搭", systemImage: "calendar", description: Text("添加穿搭或换一组筛选条件。"))
            }
            ForEach(store.records) { record in
                Button { store.editingRecord = record } label: {
                    HStack(spacing: 14) {
                        RemotePhoto(url: record.photoUrl).frame(width: 100, height: 132)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(Beijing.label(record.createdAt)).font(.footnote).foregroundStyle(.secondary)
                            Text("\(record.score) 分  \(record.grade)").font(.headline)
                            HStack { SwatchDot(color: record.top); Text(record.top.name) }
                            HStack { SwatchDot(color: record.bottom); Text(record.bottom.name) }
                            if !record.comment.isEmpty { Text(record.comment).lineLimit(3) }
                        }.font(.subheadline)
                    }
                }.buttonStyle(.plain)
                .contextMenu {
                    if let url = record.photoUrl {
                        Button("用这张照片试衣", systemImage: "person.crop.square") {
                            store.fittingSource = .history(HistoryPhoto(id: record.id, createdAt: record.createdAt, photoUrl: url))
                            store.tab = .fitting
                        }
                        Button("查看大图") { store.viewing = PhotoLink(id: url) }
                    }
                    Button("筛选上衣颜色") { store.filter.color = record.top.name }
                    Button("筛选裤子颜色") { store.filter.color = record.bottom.name }
                }
            }
            if loading { ProgressView() }
            else if let failure, failure.append {
                LoadError(message: failure.message) { await load(append: true) }
            } else if store.historyPage?.hasMore == true && failure == nil {
                Button("加载更多") { Task { await load(append: true) } }
            }
        }
        .navigationTitle("穿搭历史")
        .toolbar { Button("统计", systemImage: "chart.bar") { store.showingStats = true } }
        .task(id: store.filter) {
            color = store.filter.color
            if failure == nil && store.historyPage?.isFresh(version: store.version, query: store.filter.query) == true { return }
            await load()
        }
        .onChange(of: store.version) { Task { await load() } }
        .refreshable { await load() }
    }

    private var activeFilters: String {
        let filter = store.filter
        let garment = store.items.first { $0.id == filter.garment }?.title
        return [filter.query["day"], filter.query["month"], garment, filter.query["color"], filter.byScore ? "高分优先" : nil]
            .compactMap { $0 }.joined(separator: " · ")
    }

    private func load(append: Bool = false) async {
        generation += 1
        let ticket = generation
        let version = store.version
        let filter = store.filter
        var query = filter.query
        if store.historyPage?.query != query {
            store.records = []
            store.historyPage = nil
        }
        query["offset"] = append ? String(store.records.count) : "0"
        query["photos"] = "outfit"
        failure = nil
        loading = true
        defer { if ticket == generation { loading = false } }
        do {
            let result: RecordPage = try await store.api.get("records", query)
            guard ticket == generation, filter == store.filter, version == store.version else { return }
            store.records = (append ? store.records : []) + result.records
            store.historyPage = ListPageState(version: version, query: filter.query, hasMore: result.hasMore)
        } catch {
            if ticket == generation && filter == store.filter && !Task.isCancelled {
                let message = error is DecodingError ? "穿搭记录格式异常，请稍后重试" : error.localizedDescription
                failure = (message, append)
            }
        }
    }
}

struct RecordEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let record: Outfit
    @State private var draft: Draft
    @State private var photo: UIImage?
    @State private var busy = false
    @State private var confirm = false
    @State private var notice: Notice?

    init(record: Outfit) {
        self.record = record
        _draft = State(initialValue: Draft(record))
    }

    var body: some View {
        Form {
            Section {
                if let photo { Image(uiImage: photo).resizable().scaledToFit() }
                else { RemotePhoto(url: record.photoUrl, fit: true).frame(height: 250) }
                PhotoInput { photo = $0 }
            } footer: { Text("更换照片会保留原有配色分析。") }
            RatingForm(draft: $draft)
            Button("删除穿搭", role: .destructive) { confirm = true }
                .confirmationDialog("删除这条穿搭和照片？", isPresented: $confirm, titleVisibility: .visible) {
                    Button("删除", role: .destructive) { Task { await save(delete: true) } }
                }
        }
        .navigationTitle(Beijing.label(record.createdAt)).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton() }
            ToolbarItem(placement: .confirmationAction) { Button("保存") { Task { await save() } }.disabled(busy) }
        }
        .disabled(busy).interactiveDismissDisabled(busy).notice($notice)
    }

    private func save(delete: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let path = "records/\(record.id)"
            if delete {
                try await store.api.write(path, "DELETE")
                store.records.removeAll { $0.id == record.id }
            } else {
                var body = draft.fields
                let original = Draft(record)
                if draft.topID == original.topID && draft.bottomID == original.bottomID {
                    body.removeValue(forKey: "garments")
                } else {
                    let others = record.garments.filter { $0.id != original.topID && $0.id != original.bottomID }
                    var links = body["garments"] as? [[String: String]] ?? []
                    links += others.map { ["id": $0.id.description, "slot": $0.slot ?? ""] }
                    body["garments"] = links
                }
                body["photo"] = try photo?.upload()
                try await store.api.write(path, "PUT", body)
            }
            if delete || photo != nil {
                if let url = record.photoUrl { PhotoCache.shared.remove(url) }
                if case .history(let chosen) = store.fittingSource, chosen.id == record.id {
                    store.fittingSource = .automatic
                }
            }
            store.version += 1
            dismiss()
        } catch { notice = Notice(error.localizedDescription) }
    }
}

struct ReportView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?

    var body: some View {
        List {
            if let failure { LoadError(message: failure, retry: load) }
            if let stats = store.stats {
                Section("累计 \(stats.total) 套 · 连续记录 \(stats.streak) 天") {
                    Text("平均 \(stats.avgScore) 分 · 最高 \(stats.bestScore) 分")
                    Text("近 7 天均分 \(stats.recentAvg) · 此前 23 天 \(stats.priorAvg)")
                    if !stats.recentScores.isEmpty {
                        Chart(stats.recentScores.indices, id: \.self) { i in
                            BarMark(x: .value("顺序", i), y: .value("分数", stats.recentScores[i].score))
                                .accessibilityLabel(stats.recentScores[i].d)
                        }.chartYScale(domain: 0...100).chartXAxis(.hidden).frame(height: 130)
                    }
                }
                Section("本月 · \(stats.thisMonth) 套 · \(stats.monthDays) 天 · 均分 \(stats.monthAvg)") {
                    best(stats.monthBest)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))]) {
                        ForEach(stats.monthDaysList.sorted(), id: \.self) { day in
                            Button(String(day.suffix(2))) {
                                if let date = Beijing.parse(day + "T12:00:00+08:00") {
                                    store.filter = HistoryFilter(period: "按日", date: date)
                                    dismiss()
                                }
                            }.buttonStyle(.bordered)
                        }
                    }
                }
                let year = stats.yearly
                Section("\(String(year.year)) 年 · \(year.total) 套 · 均分 \(year.avgScore)") {
                    best(year.best)
                    if let top = year.topGarment { Text("最常穿 · \(top.name)") }
                    if let bad = year.badKing { Text("雷点最多 · \(bad.name)") }
                }
                rank("常穿单品", stats.top)
                rank("很少穿", stats.idle)
                rank("雷点 · 上衣 \(stats.badTop) 次 · 裤子 \(stats.badBottom) 次", stats.bad)
                Section("高分颜色") {
                    ForEach(stats.colors, id: \.name) { entry in
                        Button("\(entry.name) · \(entry.n) 次 · 均分 \(entry.avgScore)") {
                            store.filter = HistoryFilter(color: entry.name)
                            dismiss()
                        }
                    }
                }
            } else if failure == nil { ProgressView() }
        }
        .navigationTitle("穿搭统计")
        .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton() } }
        .task { await load() }
    }

    @ViewBuilder private func best(_ item: Stats.Best?) -> some View {
        if let item { Text("最佳 \(item.date) · \(item.score) 分  \(item.comment)") }
    }

    private func rank(_ title: String, _ entries: [Stats.Rank]) -> some View {
        Section(title) {
            if entries.isEmpty { Text("暂无记录").foregroundStyle(.secondary) }
            ForEach(entries) { entry in
                Button {
                    store.history(entry.id)
                    dismiss()
                } label: {
                    LabeledContent(entry.name, value: "\(entry.wearCount ?? entry.badN ?? 0) 次" + (entry.avgScore.map { " · 均分 \($0)" } ?? ""))
                }
            }
        }
    }

    private func load() async {
        do { store.stats = try await store.api.get("stats"); failure = nil }
        catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
}
