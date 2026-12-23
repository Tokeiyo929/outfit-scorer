import SwiftUI
import Photos

struct FittingView: View {
    @Environment(Store.self) private var store
    @State private var portrait: URL?
    @State private var newPhoto: UIImage?
    @State private var busy = false
    @State private var confirm = false
    @State private var notice: Notice?
    @State private var failure: String?
    @State private var result: URL?
    @State private var generation = 0
    private var selected: Garment? { store.items.first { $0.id == store.fittingID } }

    var body: some View {
        @Bindable var store = store
        List {
            if let failure { LoadError(message: failure, retry: load) }
            Section {
                if let newPhoto {
                    Image(uiImage: newPhoto).resizable().scaledToFit().frame(maxHeight: 260)
                    Button("保存为默认身材照") { Task { await submit(generate: false) } }
                    Button("放弃更换", role: .destructive) { self.newPhoto = nil }
                } else if let portrait {
                    RemotePhoto(url: portrait, fit: true).frame(height: 220)
                }
                PhotoInput { newPhoto = $0 }
            } header: { Text("身材照") }
              footer: { Text("请选光线充足的正面全身照。保存或生成会将新照片设为共享的默认身材照。") }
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
                .disabled(selected?.photoUrl == nil || (portrait == nil && newPhoto == nil))
                .confirmationDialog("确认消耗一次试穿额度？", isPresented: $confirm, titleVisibility: .visible) {
                    Button("确认生成") { Task { await submit(generate: true) } }
                } message: { Text("身材照和单品照会发送给阿里云 Aidge，结果将保存到共享试衣记录。") }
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

    private func load() async {
        generation += 1
        let ticket = generation
        do {
            let person: Portrait = try await store.api.get("tryons/person")
            guard ticket == generation else { return }
            portrait = person.photoUrl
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
            if generate, let id = selected?.id {
                let payload: [String: Any] = ["garment_id": id.description, "person_photo": try newPhoto?.upload() ?? ""]
                let response = try await store.api.write("tryons", "POST", payload)
                guard let url = response.photoUrl else { throw Problem("未收到图片，请刷新试穿记录") }
                result = url
            } else if let newPhoto {
                let response = try await store.api.write("tryons/person", "PUT", ["photo": try newPhoto.upload()])
                portrait = response.photoUrl
            }
            newPhoto = nil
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
