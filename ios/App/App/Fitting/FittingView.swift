import SwiftUI

struct FittingView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    var historyOnly = false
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
                    FittingResultView(result: result, saving: $savingResult)
                        .disabled(room.busy)
                } else if !historyOnly {
                    composer
                }
            }
            .frame(maxWidth: 690)
            .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .id(room.result?.id)
        .navigationTitle(room.result == nil ? "试穿这套" : "试穿效果")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                CloseButton().disabled(room.deletingID != nil || savingResult)
            }
            ToolbarItem(placement: .primaryAction) {
                if room.deletingID != nil {
                    ProgressView().accessibilityLabel("正在删除试穿记录")
                } else if let result = room.result {
                    Button("删除试穿记录", systemImage: "trash", role: .destructive) {
                        deletion = result.id
                    }.disabled(room.busy || savingResult)
                }
            }
        }
        .interactiveDismissDisabled(room.deletingID != nil || savingResult)
        .onChange(of: room.result?.id) { before, after in
            if before != nil && after == nil { dismiss() }
        }
        .task(id: store.version) {
            if !historyOnly { await room.loadPhotos(version: store.version) }
        }
        .sheet(isPresented: $fitting.selectingPerson) {
            NavigationStack { PersonPicker(room: room) }
        }
        .fittingDeletion(room: room, target: $deletion, notice: $notice)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                PhotoSlot(title: personTitle, icon: "person.crop.rectangle",
                          empty: "选全身照", loading: room.loadingPhotos && room.person == nil,
                          person: room.person, url: room.person?.remoteURL) { room.selectingPerson = true }
                VStack(alignment: .leading, spacing: 10) {
                    Label("灵感穿搭", systemImage: "heart").font(.headline)
                    RemotePhoto(url: room.idea?.photoUrl, fit: true)
                        .aspectRatio(0.70, contentMode: .fit)
                }
            }.disabled(room.busy)
            if room.person?.isUpload == true {
                HStack {
                    Button("设为默认身材照") { confirmingDefault = true }
                        .confirmationDialog("设为默认身材照？",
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
                    Text(operation == .generate ? "正在生成，关闭后可在试穿记录中查看" : "正在保存身材照…")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            } else {
                if room.person == nil {
                    Button("选择本人照片") { room.selectingPerson = true }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                        .frame(maxWidth: .infinity)
                } else {
                    Text("确认后，两张照片将通过中转服务发送给 GPT Image 2，生成图会保存到试穿记录。"
                         + (room.person?.isUpload == true ? "新照片也会设为默认身材照。" : ""))
                        .font(.footnote).foregroundStyle(.secondary)
                    Button {
                        if let request = room.prepare() { Task { await room.generate(request) } }
                    } label: {
                        Label("确认试穿", systemImage: "sparkles")
                            .frame(maxWidth: .infinity).font(.headline).padding(.vertical, 3)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .disabled(room.busy || room.idea?.photoUrl == nil)
                }
            }
        }
    }

    private var personTitle: String {
        switch room.person {
        case .saved: return "默认身材照"
        case .history: return "历史穿搭照"
        case .upload, nil: return "我的照片"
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
