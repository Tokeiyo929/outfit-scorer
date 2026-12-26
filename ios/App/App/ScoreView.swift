import SwiftUI

struct Draft {
    var score = 70.0
    var comment = ""
    var topID, bottomID: Key?
    var topMark = "一般", bottomMark = "一般"
    var image: UIImage?
    var pixels: Pixels?
    var line = 0.52
    var top, bottom: Swatch?

    init(_ record: Outfit? = nil) {
        guard let record else { return }
        score = Double(record.score)
        comment = record.comment
        topID = record.garment("top")?.id
        bottomID = record.garment("bottom")?.id
        topMark = record.topBad ? "雷点" : record.topLike ? "喜欢" : "一般"
        bottomMark = record.bottomBad ? "雷点" : record.bottomLike ? "喜欢" : "一般"
    }

    mutating func setImage(_ photo: UIImage) {
        image = photo
        pixels = photo.pixels()
        line = 0.52
        analyze()
    }

    mutating func analyze() {
        let result = pixels?.analyze(line)
        top = result?.0
        bottom = result?.1
    }

    var fields: [String: Any] {
        var links = [[String: String]]()
        if let topID { links.append(["id": topID.description, "slot": "top"]) }
        if let bottomID { links.append(["id": bottomID.description, "slot": "bottom"]) }
        return ["score": Int(score), "comment": comment.trimmingCharacters(in: .whitespacesAndNewlines),
                "top_bad": topMark == "雷点", "top_like": topMark == "喜欢",
                "bottom_bad": bottomMark == "雷点", "bottom_like": bottomMark == "喜欢", "garments": links]
    }

    func createPayload() throws -> [String: Any] {
        guard let image, let top, let bottom, topID != nil, bottomID != nil else {
            throw Problem("请先识别照片并关联上衣和裤子")
        }
        var record = fields
        record["top"] = top.fields
        record["bottom"] = bottom.fields
        record["boundary"] = line
        let match = top.harmony(bottom)
        record["grade"] = match.title
        record["sub"] = match.detail
        return ["record": record, "photo": try image.upload()]
    }
}

struct ScoreView: View {
    @Environment(Store.self) private var store
    @State private var notice: Notice?
    @State private var busy = false
    @State private var error: String?
    @State private var lastWorn: String?
    @AppStorage("streakShown") private var streakShown = ""

    var body: some View {
        @Bindable var store = store
        List {
            if let image = store.draft.image {
                Section {
                    AnalysisView(image: image, draft: $store.draft)
                    HStack {
                        Button("重新裁剪") { store.cropping = true }
                        Spacer()
                        Button("放弃照片", role: .destructive) { clear() }
                    }.buttonStyle(.borderless)
                }
                RatingForm(draft: $store.draft)
                if let lastWorn { Text("这套搭配上次穿于 \(lastWorn)").font(.callout) }
                Section {
                    Button {
                        Task { await save() }
                    } label: {
                        if busy { ProgressView() }
                        else { Text("保存穿搭").frame(maxWidth: .infinity) }
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(store.draft.topID == nil || store.draft.bottomID == nil || store.draft.top == nil)
                } footer: {
                    Text("关联上衣和裤子后即可保存。照片和记录会上传到共享衣橱。")
                }
            } else {
                Section {
                    VStack(spacing: 18) {
                        Image(systemName: "tshirt.fill").font(.largeTitle).foregroundStyle(.indigo)
                        Text("记录今天的穿搭").font(.title2.bold())
                        Text("选一张全身照，看看上衣和裤子的配色。")
                            .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                        PhotoInput { picked in
                            store.source = picked
                            store.cropping = true
                        }
                    }.padding(.vertical)
                }
                Section {
                    WeatherView(model: store.weather)
                    Button {
                        store.showingSuggestions = true
                    } label: { Label("从衣橱推荐搭配", systemImage: "wand.and.stars") }
                    if let top = store.items.first(where: { $0.id == store.draft.topID }),
                       let bottom = store.items.first(where: { $0.id == store.draft.bottomID }) {
                        Text("已选 \(top.title) · \(bottom.title)")
                    }
                }
                if let error { LoadError(message: error, retry: load) }
                if let summary = store.summary {
                    Section {
                        if !summary.records.isEmpty {
                            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3), spacing: 8) {
                                ForEach(summary.records.prefix(3)) { record in
                                    Button { store.history() } label: {
                                        RemotePhoto(url: record.photoUrl, fit: true)
                                            .aspectRatio(0.75, contentMode: .fit)
                                            .overlay(alignment: .bottomTrailing) {
                                                Text("\(record.score) 分").font(.caption.bold())
                                                    .padding(6).background(.regularMaterial, in: Capsule()).padding(5)
                                            }
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                        Button("查看穿搭历史") { store.history() }
                    } header: {
                        if let count = summary.todayCount { Text("最近穿搭 · 今天已记录 \(count) 套") }
                        else { Text("最近穿搭") }
                    }
                }
            }
        }
        .disabled(busy)
        .navigationTitle("穿搭打分")
        .task(id: store.version) { await load() }
        .task(id: [store.draft.topID, store.draft.bottomID]) {
            lastWorn = nil
            guard let top = store.draft.topID, let bottom = store.draft.bottomID else { return }
            let query = ["garment_id": top.description, "limit": "50", "photos": "none"]
            let page: RecordPage? = try? await store.api.get("records", query)
            if !Task.isCancelled, let match = page?.records.first(where: { $0.garment("bottom")?.id == bottom }) {
                lastWorn = Beijing.label(match.createdAt)
            }
        }
        .refreshable { await load(); await store.loadItems() }
        .notice($notice)
    }

    private func clear() { store.draft = Draft(); store.source = nil }

    private func load() async {
        do {
            store.summary = try await store.api.get("records", ["summary": "1"])
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }

    private func save() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.api.write("records", "POST", store.draft.createPayload())
            clear()
            store.version += 1
            notice = Notice("已保存穿搭")
            Task { await checkStreak() }
        } catch { notice = Notice(error.localizedDescription) }
    }

    private func checkStreak() async {
        guard let stats: Stats = try? await store.api.get("stats"),
              [7, 14, 30, 60, 100, 200, 365].contains(stats.streak) else { return }
        let key = Beijing.key(Date())
        guard streakShown != key else { return }
        streakShown = key
        notice = Notice("已连续记录 \(stats.streak) 天穿搭！")
    }
}

struct AnalysisView: View {
    let image: UIImage
    @Binding var draft: Draft
    @State private var pickTop = true

    var body: some View {
        VStack(spacing: 12) {
            Image(uiImage: image).resizable().scaledToFit()
                .overlay {
                    GeometryReader { proxy in
                        let size = proxy.size
                        Color.clear.contentShape(Rectangle())
                            .onTapGesture { point in
                                let color = draft.pixels?.pick(x: point.x/size.width, y: point.y/size.height)
                                if pickTop { draft.top = color } else { draft.bottom = color }
                            }
                        ZStack {
                            Rectangle().fill(.white).frame(height: 2).shadow(radius: 2)
                            Image(systemName: "arrow.up.and.down").padding(8).background(.regularMaterial, in: Circle())
                        }
                        .frame(height: 44).contentShape(Rectangle())
                        .position(x: size.width/2, y: size.height*draft.line)
                        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .named("photo"))
                            .onChanged { value in draft.line = min(0.8, max(0.25, value.location.y/size.height)) }
                            .onEnded { _ in draft.analyze() })
                        .accessibilityLabel("上下装分界线")
                        .accessibilityAdjustableAction { direction in
                            draft.line = min(0.8, max(0.25, draft.line + (direction == .increment ? 0.02 : -0.02)))
                            draft.analyze()
                        }
                    }.coordinateSpace(name: "photo")
                }.clipShape(.rect(cornerRadius: 12))
            if let top = draft.top, let bottom = draft.bottom {
                Picker("手动取色", selection: $pickTop) {
                    Text("上衣 · \(top.name)").tag(true)
                    Text("裤子 · \(bottom.name)").tag(false)
                }.pickerStyle(.segmented)
                Text("拖动分界线自动识别，或选中部位后点照片取色。")
                    .font(.footnote).foregroundStyle(.secondary)
                let match = top.harmony(bottom)
                HStack {
                    SwatchDot(color: top)
                    SwatchDot(color: bottom)
                    Text(match.title).bold()
                    Text(match.detail).font(.callout)
                }
            }
        }
    }
}

struct SwatchDot: View {
    let color: Swatch
    var body: some View {
        let rgb = color.rgb
        Circle().fill(Color(red: Double(rgb.r)/255, green: Double(rgb.g)/255, blue: Double(rgb.b)/255))
            .overlay(Circle().stroke(.secondary.opacity(0.4))).frame(width: 22, height: 22)
            .accessibilityLabel(color.name)
    }
}

struct RatingForm: View {
    @Environment(Store.self) private var store
    @Binding var draft: Draft

    var body: some View {
        Section("关联单品") {
            if let error = store.itemError { LoadError(message: error) { await store.loadItems() } }
            garmentPicker("上衣", "top", $draft.topID)
            garmentPicker("裤子", "bottom", $draft.bottomID)
            if !store.items.contains(where: { $0.position == "top" }) || !store.items.contains(where: { $0.position == "bottom" }) {
                Text("衣橱里需要至少一件上衣和一条裤子。").font(.footnote)
            }
        }
        Section("我的评价") {
            LabeledContent("评分", value: "\(Int(draft.score)) 分")
            Slider(value: $draft.score, in: 0...100, step: 1) { Text("评分") }
            mark("上衣", $draft.topMark)
            mark("裤子", $draft.bottomMark)
            TextField("这套穿起来怎么样？", text: $draft.comment, axis: .vertical).lineLimit(2...8)
        }
    }

    private func garmentPicker(_ title: String, _ position: String, _ value: Binding<Key?>) -> some View {
        Picker(title, selection: value) {
            Text("未关联").tag(Key?.none)
            ForEach(store.items.filter { $0.position == position }) { item in
                Text("\(item.title) · \(item.color.name)").tag(Optional(item.id))
            }
        }
    }

    private func mark(_ title: String, _ value: Binding<String>) -> some View {
        HStack {
            Text(title)
            Picker(title, selection: value) {
                ForEach(["一般", "喜欢", "雷点"], id: \.self) { Text($0) }
            }.pickerStyle(.segmented)
        }
    }
}
