import SwiftUI
import Photos

enum FittingSource {
    case automatic
    case history(HistoryPhoto)
    case upload(UIImage)
}

struct FittingView: View {
    @Environment(Store.self) private var store
    @State private var portrait: Portrait?
    @State private var loadingMore = false
    @State private var showUpload = false
    @State private var busy = false
    @State private var confirm = false
    @State private var notice: Notice?
    @State private var failure: String?
    @State private var result: URL?
    @State private var generation = 0
    private var selected: Garment? { store.items.first { $0.id == store.fittingID } }
    private var historyPhoto: HistoryPhoto? {
        switch store.fittingSource {
        case .automatic: return portrait?.suggested
        case .history(let photo): return photo
        case .upload: return nil
        }
    }
    private var hasPhoto: Bool {
        if case .upload = store.fittingSource { return true }
        return historyPhoto != nil || portrait?.photoUrl != nil
    }

    var body: some View {
        @Bindable var store = store
        List {
            if let failure { LoadError(message: failure, retry: load) }
            portraitSection
            Section("试穿单品") {
                if let error = store.itemError { LoadError(message: error) { await store.loadItems() } }
                Picker("从衣橱选择", selection: $store.fittingID) {
                    Text("请选择").tag(Key?.none)
                    ForEach(store.items) { item in Text(item.title).tag(Optional(item.id)) }
                }
                if let selected {
                    if let url = selected.photoUrl { RemotePhoto(url: url, fit: true).frame(height: 165) }
                    else { Button("给这件单品补照片") { store.editor = selected } }
                }
                Button {
                    confirm = true
                } label: {
                    if busy { ProgressView("处理中…") }
                    else { Label("生成试穿效果", systemImage: "sparkles").frame(maxWidth: .infinity) }
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(selected?.photoUrl == nil || !hasPhoto)
                .confirmationDialog("确认消耗一次试穿额度？", isPresented: $confirm, titleVisibility: .visible) {
                    Button("确认生成") { Task { await submit(generate: true) } }
                } message: { Text("请确认选中的是你的照片。身材照和单品照会发送给阿里云 Aidge，结果将保存到共享试衣记录。") }
            }
            if let result {
                Section("试穿效果") {
                    RemotePhoto(url: result, fit: true).frame(height: 380)
                    Button("保存到相册") { Task { await savePhoto(result) } }
                }
            }
            Section("最近试穿") {
                ForEach(store.fittings) { row in
                    Button {
                        if let url = row.photoUrl { result = url; store.viewing = PhotoLink(id: url) }
                    } label: {
                        HStack {
                            RemotePhoto(url: row.photoUrl).frame(width: 70, height: 88)
                            VStack(alignment: .leading) {
                                Text(row.garmentName)
                                Text(Beijing.label(row.createdAt)).font(.caption).foregroundStyle(.secondary)
                                if row.status != "done" { Text(row.error.isEmpty ? "生成中" : row.error).font(.footnote) }
                            }
                        }
                    }.buttonStyle(.plain)
                }
            }
        }
        .navigationTitle("AI 试衣")
        .disabled(busy).notice($notice)
        .task { if !busy { await load() } }
        .refreshable { await load(); await store.loadItems() }
    }

    private var portraitSection: some View {
        Section {
            if case .upload(let image) = store.fittingSource {
                Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 240)
                Button("保存为默认身材照") { Task { await submit(generate: false) } }
                Button("放弃更换", role: .destructive) { store.fittingSource = .automatic }
            } else if let photo = historyPhoto {
                RemotePhoto(url: photo.photoUrl, fit: true).frame(height: 220)
                Label("穿搭历史 · " + Beijing.label(photo.createdAt), systemImage: "calendar")
                    .font(.subheadline).foregroundStyle(.secondary)
            } else if let url = portrait?.photoUrl {
                RemotePhoto(url: url, fit: true).frame(height: 220)
            } else if portrait == nil && failure == nil {
                ProgressView("正在查找穿搭照…")
            }
            if let portrait, !portrait.records.isEmpty || portrait.photoUrl != nil {
                photoStrip(portrait)
            }
            if hasPhoto {
                DisclosureGroup("使用新照片", isExpanded: $showUpload) {
                    uploadButtons
                }
            } else if portrait != nil || failure != nil {
                uploadButtons
            }
        } header: {
            Text("身材照")
        } footer: {
            if case .upload = store.fittingSource {
                Text("保存或生成会将新照片设为共享的默认身材照。")
            } else if portrait?.records.isEmpty == false {
                Text("点选历史照片即可试衣，建议选正面全身照。历史照片不会替换共享默认照。")
            } else if !hasPhoto && portrait != nil {
                Text("还没有穿搭照，请选一张光线充足的正面全身照。")
            }
        }
    }

    private var uploadButtons: some View {
        PhotoInput { image in
            store.fittingSource = .upload(image)
            showUpload = false
        }
    }

    private func photoStrip(_ page: Portrait) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(spacing: 10) {
                if let url = page.photoUrl {
                    thumbnail(url, label: "默认", selected: isDefault) { store.fittingSource = .automatic }
                }
                ForEach(page.records) { photo in
                    thumbnail(photo.photoUrl, label: String(Beijing.label(photo.createdAt).suffix(5)),
                              selected: historyPhoto?.id == photo.id && historyPhoto?.photoUrl.path == photo.photoUrl.path) {
                        store.fittingSource = .history(photo)
                    }
                }
                if loadingMore { ProgressView() }
                else if page.hasMore {
                    Button("加载更多") { Task { await loadMore() } }.buttonStyle(.borderless)
                }
            }
        }
    }

    private var isDefault: Bool {
        if case .automatic = store.fittingSource { return portrait?.photoUrl != nil }
        return false
    }

    private func thumbnail(_ url: URL, label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                RemotePhoto(url: url, fit: true).frame(width: 66, height: 84)
                    .overlay { if selected { RoundedRectangle(cornerRadius: 12).strokeBorder(.indigo, lineWidth: 3) } }
                Text(label).font(.caption).foregroundStyle(selected ? Color.indigo : Color.secondary)
            }
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func loadMore() async {
        guard !loadingMore, let page = portrait, page.hasMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        let ticket = generation
        do {
            let next: Portrait = try await store.api.get("tryons/person", ["offset": String(page.records.count)])
            guard generation == ticket else { return }
            let ids = Set(page.records.map(\.id))
            portrait?.records += next.records.filter { !ids.contains($0.id) }
            portrait?.hasMore = next.hasMore
        } catch {
            if generation == ticket && !Task.isCancelled { notice = Notice(error.localizedDescription) }
        }
    }

    private func load() async {
        generation += 1
        let ticket = generation
        do {
            let person: Portrait = try await store.api.get("tryons/person")
            guard ticket == generation, !confirm else { return }
            portrait = person
            let page: FittingPage = try await store.api.get("tryons", ["limit": "50"])
            guard ticket == generation else { return }
            store.fittings = page.items
            failure = nil
        } catch { if !Task.isCancelled && ticket == generation { failure = error.localizedDescription } }
    }

    private func submit(generate: Bool) async {
        guard !busy else { return }
        busy = true
        generation += 1
        defer { busy = false }
        do {
            if generate {
                guard let id = selected?.id, hasPhoto else { throw Problem("请选择身材照和单品") }
                var payload: [String: Any] = ["garment_id": id.description]
                if let photo = historyPhoto {
                    for (key, value) in photo.tryonFields { payload[key] = value }
                } else if case .upload(let image) = store.fittingSource {
                    payload["person_photo"] = try image.upload()
                } else if let url = portrait?.photoUrl {
                    payload["default_photo_path"] = url.path
                }
                let response = try await store.api.write("tryons", "POST", payload)
                guard let url = response.photoUrl else { throw Problem("未收到图片，请刷新试穿记录") }
                result = url
            } else if case .upload(let image) = store.fittingSource {
                try await store.api.write("tryons/person", "PUT", ["photo": try image.upload()])
            }
            if case .upload = store.fittingSource { store.fittingSource = .automatic }
        } catch { notice = Notice(error.localizedDescription + "，请先刷新记录再重试。") }
        await load()
    }

    private func savePhoto(_ url: URL) async {
        do {
            let image = try await store.api.image(url)
            let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
            guard status == .authorized || status == .limited else { throw Problem("请在设置中允许添加照片") }
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetChangeRequest.creationRequestForAsset(from: image)
            }
            notice = Notice("已保存到相册")
        } catch { notice = Notice(error.localizedDescription) }
    }
}
