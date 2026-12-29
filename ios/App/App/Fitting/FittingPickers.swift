import SwiftUI

struct PersonPicker: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let room: FittingRoom

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("选一张正面站立、从头到脚都在画面里的照片。半身照容易让腿部比例失真。")
                    .font(.subheadline).foregroundStyle(.secondary)
                PhotoInput { image in select(.upload(image)) }
                if let error = room.portraitError {
                    LoadError(message: error) { await reload() }
                }
                if let page = room.portraits {
                    if page.photoUrl != nil || !page.records.isEmpty {
                        Text("已有照片").font(.headline)
                    }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 100, maximum: 190), spacing: 12)], spacing: 16) {
                        if let url = page.photoUrl {
                            SelectionTile(url: url, title: "共享默认照", selected: room.person?.matches(.saved(url)) == true) {
                                select(nil)
                            }
                        }
                        ForEach(page.records) { photo in
                            SelectionTile(url: photo.photoUrl, title: Beijing.label(photo.createdAt),
                                          selected: room.person?.matches(.history(photo)) == true) {
                                select(.history(photo))
                            }
                        }
                    }
                }
                if room.loadingPhotos {
                    ProgressView().frame(maxWidth: .infinity)
                } else if room.portraits?.hasMore == true {
                    Button("加载更多照片") {
                        Task { await room.loadPhotos(version: store.version, append: true) }
                    }.frame(maxWidth: .infinity)
                }
            }.padding(16)
        }
        .navigationTitle("选择我的照片").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton() } }
        .refreshable { await reload() }
    }

    private func reload() async { await room.loadPhotos(version: store.version, force: true) }

    private func select(_ photo: PersonPhoto?) {
        room.choose(photo)
        dismiss()
    }
}

struct InspirationPicker: View {
    @Environment(\.dismiss) private var dismiss
    @State private var adding = false
    @State private var deletion: Idea?
    @State private var notice: Notice?
    let room: FittingRoom

    var body: some View {
        IdeaGrid(library: room.library, add: { adding = true }) { idea in
            if let url = idea.photoUrl {
                SelectionTile(url: url, title: idea.caption, selected: room.idea?.id == idea.id) {
                    room.choose(idea)
                    dismiss()
                }
                .contextMenu {
                    Button("删除灵感", systemImage: "trash", role: .destructive) { deletion = idea }
                        .disabled(!room.canRemoveIdea(idea))
                }
            }
        }
        .navigationTitle("选择灵感").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton() }
            ToolbarItem(placement: .primaryAction) {
                Button("新收藏", systemImage: "plus") { adding = true }
            }
        }
        .navigationDestination(isPresented: $adding) {
            IdeaEditor(selectAfterSaving: true, onSaved: { room.compose(); dismiss() })
        }
        .ideaDeletion(room: room, target: $deletion, notice: $notice)
    }
}

private struct SelectionTile: View {
    let url: URL
    let title: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 7) {
                RemotePhoto(url: url, fit: true)
                    .aspectRatio(0.75, contentMode: .fit)
                    .overlay(alignment: .topTrailing) {
                        if selected {
                            RoundedRectangle(cornerRadius: 12).strokeBorder(.indigo, lineWidth: 3)
                            Image(systemName: "checkmark.circle.fill")
                                .font(.title2).symbolRenderingMode(.palette).foregroundStyle(.white, .indigo)
                                .padding(8)
                        }
                    }
                Text(title).font(.footnote).lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct FittingHistory: View {
    @Environment(\.dismiss) private var dismiss
    @State private var deletion: Key?
    @State private var notice: Notice?
    let room: FittingRoom

    var body: some View {
        List {
            if let error = room.historyError {
                LoadError(message: error) { await room.loadHistory() }
            }
            ForEach(room.history) { row in
                Button {
                    room.open(row)
                    dismiss()
                } label: {
                    HStack(spacing: 14) {
                        RemotePhoto(url: row.photoUrl, fit: true).frame(width: 80, height: 104)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(row.title).font(.headline).lineLimit(2)
                            Text(Beijing.label(row.createdAt)).font(.footnote).foregroundStyle(.secondary)
                            if row.status == "failed" {
                                Text(row.error.isEmpty ? "生成失败" : row.error).font(.footnote).foregroundStyle(.red)
                            } else if row.status != "done" {
                                Label("正在生成，下拉刷新进度", systemImage: "clock").font(.footnote)
                            }
                        }
                        Spacer()
                        if room.deletingID == row.id { ProgressView() }
                        else if row.photoUrl != nil { Image(systemName: "chevron.right").foregroundStyle(.tertiary) }
                    }.contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(row.photoUrl == nil || room.busy)
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    if !room.busy && (row.status == "done" || row.status == "failed") {
                        Button("删除", systemImage: "trash") { deletion = row.id }.tint(.red)
                    }
                }
            }
        }
        .overlay {
            if room.history.isEmpty && room.historyError == nil {
                if room.loadingHistory { ProgressView() }
                else { ContentUnavailableView("还没有试穿记录", systemImage: "clock") }
            }
        }
        .navigationTitle("试穿记录").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton().disabled(room.deletingID != nil) } }
        .interactiveDismissDisabled(room.deletingID != nil)
        .fittingDeletion(room: room, target: $deletion, notice: $notice)
        .task { await room.loadHistory() }
        .refreshable { await room.loadHistory() }
    }
}
