import SwiftUI

struct FittingView: View {
    @Environment(Store.self) private var store
    @State private var pending: TryOnRequest?
    @State private var confirmingDefault = false
    @State private var notice: Notice?
    @State private var deletion: Key?
    @State private var savingResult = false

    private var room: FittingRoom { store.fitting }

    var body: some View {
        @Bindable var fitting = room
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if let result = room.result {
                    FittingResultView(result: result, saving: $savingResult,
                                      next: { room.picker = .idea }, back: { room.compose() })
                        .disabled(room.busy)
                } else {
                    composer
                }
                recentSection
            }
            .frame(maxWidth: 690)
            .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .id(room.result?.id)
        .navigationTitle(room.result == nil ? "试衣" : "试穿效果")
        .navigationBarTitleDisplayMode(room.result == nil ? .large : .inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                if room.deletingID != nil {
                    ProgressView().accessibilityLabel("正在删除试穿记录")
                } else if let result = room.result {
                    Button("删除试穿记录", systemImage: "trash", role: .destructive) {
                        deletion = result.id
                    }.disabled(room.busy || savingResult)
                }
            }
            ToolbarItem(placement: .primaryAction) {
                Button { room.picker = .history } label: {
                    Label("试穿记录", systemImage: "clock.arrow.circlepath").labelStyle(.titleAndIcon)
                }.disabled(room.deletingID != nil || savingResult)
            }
        }
        .task(id: store.version) { await room.loadPhotos(version: store.version) }
        .task { await room.loadHistory() }
        .refreshable {
            guard !room.busy else { return }
            await room.loadPhotos(version: store.version, force: true)
            await room.loadHistory()
        }
        .sheet(item: $fitting.picker) { target in
            NavigationStack {
                switch target {
                case .person: PersonPicker(room: room)
                case .idea: InspirationPicker(room: room)
                case .history: FittingHistory(room: room)
                }
            }
        }
        .confirmationDialog("生成一次试穿效果？",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible, presenting: pending) { input in
                Button("确认生成") { Task { await room.generate(input) } }
                Button("取消", role: .cancel) {}
            } message: { input in
                Text("请确认左边是你本人。两张照片会通过中转服务发送给 GPT Image 2，结果将保存在共享试穿记录中。"
                     + (input.person.isUpload ? "新照片也会设为共享默认身材照。" : ""))
            }
        .fittingDeletion(room: room, target: $deletion, notice: $notice)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                PhotoSlot(title: personTitle, icon: "person.crop.rectangle",
                          empty: "选全身照", loading: room.loadingPhotos && room.person == nil,
                          person: room.person, url: room.person?.remoteURL) { room.picker = .person }
                PhotoSlot(title: "灵感穿搭", icon: "heart", empty: "选灵感图",
                          url: room.idea?.photoUrl) { room.picker = .idea }
            }.disabled(room.busy)
            if room.person?.isUpload == true {
                HStack {
                    Button("设为默认身材照") { confirmingDefault = true }
                        .confirmationDialog("设为共享默认照？其他使用者也能看到并使用这张照片。",
                                            isPresented: $confirmingDefault, titleVisibility: .visible) {
                            Button("上传并设为默认照") { Task { await saveDefault() } }
                        }
                    Spacer()
                    Button("取消更换") { room.choose(nil) }
                }.font(.subheadline).disabled(room.busy)
            }
            if let error = room.portraitError {
                LoadError(message: error) { await room.loadPhotos(version: store.version, force: true) }
            }
            if let error = room.failure {
                Label(error, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(.secondary)
            }
            if let operation = room.operation {
                VStack(spacing: 12) {
                    ProgressView().progressViewStyle(.linear)
                    Text(operation == .generate ? "GPT Image 2 正在试穿，切换页面也会继续" : "正在保存身材照…")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            } else {
                Button {
                    if room.idea == nil { room.picker = .idea }
                    else if room.person == nil { room.picker = .person }
                    else { pending = room.prepare() }
                } label: {
                    Label(actionTitle, systemImage: room.person == nil || room.idea == nil ? "plus" : "sparkles")
                        .frame(maxWidth: .infinity).font(.headline).padding(.vertical, 3)
                }
                .buttonStyle(.borderedProminent).controlSize(.large).disabled(room.busy)
                Text(room.person?.isUpload == true
                     ? "生成时，新照片会成为共享默认身材照。"
                     : "正面站立、从头到脚入镜，试穿比例更自然。")
                    .font(.footnote).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center).frame(maxWidth: .infinity)
            }
        }
    }

    private var personTitle: String {
        switch room.person {
        case .saved: return "共享默认照"
        case .history: return "历史穿搭照"
        case .upload, nil: return "我的照片"
        }
    }

    private var actionTitle: String {
        if room.idea == nil { return "选择想试的穿搭" }
        if room.person == nil { return "选择我的照片" }
        return "生成试穿效果"
    }

    @ViewBuilder private var recentSection: some View {
        let successes = room.history.filter { $0.status == "done" && $0.photoUrl != nil }
        if let error = room.historyError {
            LoadError(message: error) { await room.loadHistory() }
        }
        if !successes.isEmpty {
            Divider()
            VStack(spacing: 14) {
                HStack {
                    Text("最近试穿").font(.title3.bold())
                    Spacer()
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 3), spacing: 12) {
                    ForEach(successes.prefix(6)) { row in
                        Button { room.open(row) } label: {
                            RemotePhoto(url: row.photoUrl).aspectRatio(0.75, contentMode: .fit)
                        }.buttonStyle(.plain).accessibilityLabel(row.title)
                        .contextMenu {
                            Button("删除试穿记录", systemImage: "trash", role: .destructive) {
                                deletion = row.id
                            }
                        }
                        .disabled(room.busy || savingResult)
                    }
                }
            }
        }
    }

    private func saveDefault() async {
        do {
            try await room.saveDefault()
            notice = Notice("已设为默认身材照")
        } catch { notice = Notice(error.localizedDescription) }
    }
}

extension View {
    func fittingDeletion(room: FittingRoom, target: Binding<Key?>, notice: Binding<Notice?>) -> some View {
        alert("删除这条试穿记录？", isPresented: Binding(
            get: { target.wrappedValue != nil },
            set: { if !$0 { target.wrappedValue = nil } }
        ), presenting: target.wrappedValue) { id in
            Button("删除", role: .destructive) {
                Task {
                    do { try await room.remove(id) }
                    catch { notice.wrappedValue = Notice(error.localizedDescription) }
                }
            }
            Button("取消", role: .cancel) {}
        } message: { _ in
            Text("这条记录和生成图会从共享试穿记录中永久删除。身材照、灵感图和已存到相册的照片都会保留。")
        }
        .notice(notice)
    }
}

private struct PhotoSlot: View {
    let title: String
    let icon: String
    let empty: String
    var loading = false
    var person: PersonPhoto?
    let url: URL?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 10) {
                Label(title, systemImage: icon).font(.headline)
                RoundedRectangle(cornerRadius: 18).fill(Color(uiColor: .secondarySystemBackground))
                    .aspectRatio(0.70, contentMode: .fit)
                    .overlay {
                        if case .upload(let image) = person {
                            Image(uiImage: image).resizable().scaledToFit()
                        } else if let url {
                            RemotePhoto(url: url, fit: true)
                        } else if loading {
                            ProgressView()
                        } else {
                            RoundedRectangle(cornerRadius: 18)
                                .strokeBorder(.indigo.opacity(0.5), style: StrokeStyle(lineWidth: 1.2, dash: [5, 5]))
                            VStack(spacing: 10) {
                                Image(systemName: "plus.circle.fill").font(.largeTitle)
                                Text(empty).font(.subheadline.weight(.medium))
                            }.foregroundStyle(.indigo)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 18))
                    .overlay(alignment: .bottomTrailing) {
                        if url != nil || person?.isUpload == true {
                            Label("更换", systemImage: "arrow.triangle.2.circlepath")
                                .font(.caption.weight(.semibold)).padding(.horizontal, 10).padding(.vertical, 7)
                                .background(.regularMaterial, in: Capsule()).padding(8)
                        }
                    }
            }
        }.buttonStyle(.plain)
    }
}
