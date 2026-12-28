import SwiftUI

struct WardrobeView: View {
    @Environment(Store.self) private var store
    @State private var category = "全部"
    @State private var order = "常穿优先"
    @State private var idle = false
    @State private var search = ""

    private var filtered: [Garment] {
        store.items.filter {
            (category == "全部" || $0.category == category) && (!idle || $0.idleDays >= 30) &&
            (search.isEmpty || $0.title.localizedStandardContains(search))
        }.sorted { a, b in
            if order == "闲置优先" { return a.idleSince < b.idleSince }
            if order == "常穿优先", a.wearCount != b.wearCount { return (a.wearCount ?? 0) > (b.wearCount ?? 0) }
            return (a.createdAt ?? "") > (b.createdAt ?? "")
        }
    }

    var body: some View {
        List {
            HStack {
                Picker("分类", selection: $category) {
                    ForEach(["全部"] + Garment.categories, id: \.self) { Text($0) }
                }.labelsHidden()
                Spacer()
                Menu {
                    Picker("排序", selection: $order) {
                        ForEach(["常穿优先", "最新加入", "闲置优先"], id: \.self) { Text($0) }
                    }
                    Toggle("仅看闲置 30 天以上", isOn: $idle)
                } label: { Label(idle ? "闲置 30 天以上" : order, systemImage: "line.3.horizontal.decrease.circle") }
            }.buttonStyle(.borderless)
            if let error = store.itemError { LoadError(message: error) { await store.loadItems() } }
            let items = filtered
            if items.isEmpty {
                ContentUnavailableView("暂无单品", systemImage: "tshirt", description: Text("点右上角添加衣物，或调整筛选。"))
            }
            ForEach(items) { item in
                Button { store.editor = item } label: {
                    HStack(spacing: 14) {
                        RemotePhoto(url: item.photoUrl).frame(width: 84, height: 100)
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                SwatchDot(color: item.color)
                                Text(item.title).font(.headline)
                            }
                            Text("穿过 \(item.wearCount ?? 0) 次 · \(Garment.likes[min(2, max(0, item.likeLevel))])")
                                .font(.footnote).foregroundStyle(.secondary)
                            if item.idleDays >= 30 { Text("\(item.idleDays) 天没穿").font(.caption).foregroundStyle(.orange) }
                        }
                    }
                }.buttonStyle(.plain)
                .swipeActions {
                    Button("历史") { store.history(item.id) }.tint(.teal)
                }
            }
        }
        .searchable(text: $search, prompt: "品牌、颜色或分类")
        .navigationTitle("衣橱")
        .toolbar { Button("添加单品", systemImage: "plus") { store.addItem = true } }
        .refreshable { await store.loadItems() }
    }
}

struct ItemEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let item: Garment?
    @State private var brand: String
    @State private var category: String
    @State private var like: Int
    @State private var note: String
    @State private var color: Swatch?
    @State private var image: UIImage?
    @State private var original: UIImage?
    @State private var previewError: String?
    @State private var wear: Wear?
    @State private var upload = ItemUpload()
    @State private var busy = false
    @State private var confirm = false
    @State private var notice: Notice?

    init(item: Garment?) {
        self.item = item
        _brand = State(initialValue: item?.brand ?? "")
        _category = State(initialValue: item?.category ?? "打底")
        _like = State(initialValue: item?.likeLevel ?? 0)
        _note = State(initialValue: item?.note ?? "")
        _color = State(initialValue: item?.color)
    }

    var body: some View {
        Form {
            Section {
                if let preview = image ?? original {
                    Image(uiImage: preview).resizable().scaledToFit()
                        .overlay {
                            GeometryReader { proxy in
                                Color.clear.contentShape(Rectangle()).onTapGesture { point in
                                    color = preview.pixels()?.pick(x: point.x/proxy.size.width, y: point.y/proxy.size.height)
                                }
                            }
                        }.frame(maxWidth: .infinity, maxHeight: 280)
                } else if let previewError {
                    LoadError(message: previewError, retry: loadOriginal)
                } else if item?.photoUrl != nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 240)
                        .accessibilityLabel("加载单品照片")
                }
                PhotoInput { photo in image = photo; color = photo.pixels()?.item() }
                if let color {
                    HStack { SwatchDot(color: color); Text(color.name); Spacer(); Text(color.hex).foregroundStyle(.secondary) }
                }
            } footer: { Text("选图后可点照片重新取色。保存后上传到共享衣橱。") }
            Section {
                Picker("分类", selection: $category) {
                    ForEach(Garment.categories, id: \.self) { Text($0) }
                }
                LabeledContent("品牌") {
                    TextField("选填", text: $brand)
                        .multilineTextAlignment(.trailing).autocorrectionDisabled()
                        .onChange(of: brand) { _, value in
                            if value.count > 64 { brand = String(value.prefix(64)) }
                        }
                }
                Picker("喜欢程度", selection: $like) {
                    ForEach(Garment.likes.indices, id: \.self) { Text(Garment.likes[$0]).tag($0) }
                }.pickerStyle(.segmented)
                TextField("备注", text: $note, axis: .vertical)
            }
            if let item {
                Section("穿着记录") {
                    if let wear {
                        Text("穿过 \(wear.n) 次 · 均分 \(wear.avg) · 最近 \(wear.last)")
                        Text("最高 \(wear.best.score) 分 · \(wear.best.date)")
                        ForEach(wear.mates) { mate in Text("搭配 \(mate.name) · \(mate.n) 次") }
                    }
                    Button("查看历史搭配") { dismiss(); store.history(item.id) }
                }
                Section {
                    Button("删除单品", role: .destructive) { confirm = true }
                        .confirmationDialog("同时移除此单品的穿搭关联？", isPresented: $confirm, titleVisibility: .visible) {
                            Button("删除", role: .destructive) { Task { await save(delete: true) } }
                        }
                }
            }
        }
        .navigationTitle(item == nil ? "添加单品" : "单品详情")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton() }
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    HStack(spacing: 6) {
                        ProgressView()
                        Text(upload.stage.isEmpty ? "保存中" : upload.stage).font(.footnote)
                    }
                } else {
                    Button("保存") { Task { await save() } }.disabled(color == nil)
                }
            }
        }
        .disabled(busy).interactiveDismissDisabled(busy)
        .notice($notice)
        .task {
            guard let item else { return }
            let response: WearResponse? = try? await store.api.get("records", ["summary": "wear", "garment_id": item.id.description])
            wear = response?.wear
        }
        .task(id: item?.photoUrl) { await loadOriginal() }
    }

    private func loadOriginal() async {
        guard let url = item?.photoUrl else { return }
        previewError = nil
        do { original = try await store.api.image(url).rendered(maxEdge: 1600) }
        catch { if !Task.isCancelled { previewError = error.localizedDescription } }
    }

    private func save(delete: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            var fields: [String: Any] = ["brand": brand.trimmingCharacters(in: .whitespacesAndNewlines),
                                         "category": category, "note": note, "likeLevel": like]
            fields["color"] = color?.fields
            if let item {
                if !delete { fields["photo"] = try image?.upload() }
                try await store.api.write("items/\(item.id)", delete ? "DELETE" : "PUT", delete ? nil : fields)
                if (delete || image != nil), let url = item.photoUrl { PhotoCache.shared.remove(url) }
                if delete || category != item.category {
                    if store.draft.topID == item.id { store.draft.topID = nil }
                    if store.draft.bottomID == item.id { store.draft.bottomID = nil }
                }
            } else if let image {
                let jpeg = try image.garmentJPEG()
                let added = try await upload.save(api: store.api, fields: fields, jpeg: jpeg)
                if let url = added.photoUrl, let photo = UIImage(data: jpeg) {
                    PhotoCache.shared.remember(photo, for: url)
                }
                store.addConfirmedItem(added)
            } else { throw Problem("请先选择照片") }
            store.version += 1
            dismiss()
        } catch { notice = Notice(error.localizedDescription) }
    }
}
