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
        List {
            if let failure { LoadError(message: failure, retry: load) }
            Section {
                preview
                Button {
                    confirm = true
                } label: {
                    if busy { ProgressView("处理中…") }
                    else { Label("生成试穿效果", systemImage: "sparkles").frame(maxWidth: .infinity) }
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(store.fittingIdea?.photoUrl == nil || !hasPhoto)
                .confirmationDialog("确认消耗一次试穿额度？", isPresented: $confirm, titleVisibility: .visible) {
                    Button("确认生成") { Task { await submit(generate: true) } }
                } message: { Text("请确认左侧是你的照片。身材照和灵感图会发送给阿里云 Aidge，结果将保存到共享试衣记录。") }
            }
            if let result {
                Section("试穿效果") {
                    RemotePhoto(url: result, fit: true).frame(height: 380)
                    Button("保存到相册") { Task { await savePhoto(result) } }
                }
            }
            ideaSection
            portraitSection
            Section("最近试穿") {
                ForEach(store.fittings) { row in
                    Button {
                        if let url = row.photoUrl { result = url; store.viewing = PhotoLink(id: url) }
                    } label: {
                        HStack {
                            RemotePhoto(url: row.photoUrl).frame(width: 70, height: 88)
                            VStack(alignment: .leading) {
                                Text(row.title).lineLimit(2)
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
        .task(id: store.ideasVersion) { await store.loadIdeas() }
        .onChange(of: store.fittingIdea?.id) { result = nil }
        .refreshable { await store.loadIdeas(force: true); await load() }
    }

    private var preview: some View {
        HStack(spacing: 12) {
            VStack {
                Group {
                    if case .upload(let image) = store.fittingSource {
                        Image(uiImage: image).resizable().scaledToFit()
                    } else if let url = historyPhoto?.photoUrl ?? portrait?.photoUrl {
                        RemotePhoto(url: url, fit: true)
                    } else if portrait == nil && failure == nil {
                        ProgressView()
                    } else {
                        Label("添加身材照", systemImage: "person.crop.square")
                    }
                }.frame(maxWidth: .infinity).frame(height: 190)
                Text(historyPhoto.map { "我的穿搭 · " + String(Beijing.label($0.createdAt).suffix(5)) } ?? "身材照")
            }
            VStack {
                Group {
                    if let url = store.fittingIdea?.photoUrl {
                        RemotePhoto(url: url, fit: true)
                    } else {
                        Label("在下方选择", systemImage: "heart")
                    }
                }.frame(maxWidth: .infinity).frame(height: 190)
                Text("灵感穿搭")
            }
        }.font(.subheadline).foregroundStyle(.secondary)
    }

    private var ideaSection: some View {
        Section("从灵感选择") {
            if let error = store.ideasError {
                LoadError(message: error) { await store.loadIdeas(force: true) }
            }
            if store.ideas.isEmpty && !store.ideasLoading {
                Button("收藏一张穿搭灵感", systemImage: "plus") { store.addIdea = true }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 10) {
                        ForEach(store.ideas) { idea in
                            if let url = idea.photoUrl {
                                thumbnail(url, label: idea.note.isEmpty ? String(Beijing.label(idea.createdAt).suffix(5)) : idea.note,
                                          selected: store.fittingIdea?.id == idea.id) {
                                    store.fittingIdea = idea
                                }
                            }
                        }
                        if store.ideasLoading { ProgressView() }
                        else if store.ideasPage?.hasMore == true {
                            Button("加载更多") { Task { await store.loadIdeas(append: true) } }.buttonStyle(.borderless)
                        }
                    }
                }
            }
        }
    }

    private var portraitSection: some View {
        Section {
            if case .upload = store.fittingSource {
                Button("保存为默认身材照") { Task { await submit(generate: false) } }
                Button("放弃更换", role: .destructive) { store.fittingSource = .automatic }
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
                Text(label).font(.caption).lineLimit(1).frame(width: 66).foregroundStyle(selected ? Color.indigo : Color.secondary)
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
                guard let idea = store.fittingIdea, let url = idea.photoUrl, hasPhoto else { throw Problem("请选择身材照和灵感图") }
                var payload: [String: Any] = ["inspiration_id": idea.id.description, "inspiration_photo_path": url.path]
                if let photo = historyPhoto {
                    for (key, value) in photo.tryonFields { payload[key] = value }
                } else if case .upload(let image) = store.fittingSource {
                    payload["person_photo"] = try image.upload()
                } else if let url = portrait?.photoUrl {
                    payload["default_photo_path"] = url.path
                }
                let response = try await store.api.write("tryons", "POST", payload)
                guard let generated = response.photoUrl else { throw Problem("未收到图片，请刷新试穿记录") }
                result = generated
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
