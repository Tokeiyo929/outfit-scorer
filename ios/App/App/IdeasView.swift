import SwiftUI

struct IdeasView: View {
    @Environment(Store.self) private var store
    @State private var more = false
    @State private var pending: Idea?
    @State private var busy = false
    @State private var notice: Notice?
    @State private var confirmReplace = false
    @State private var candidate: Idea?
    @State private var failure: String?

    var body: some View {
        ScrollView {
            if let failure { LoadError(message: failure) { await load() } }
            if store.ideas.isEmpty && failure == nil {
                ContentUnavailableView("收藏喜欢的搭配", systemImage: "heart", description: Text("点右上角添加照片，再拿去分析配色。"))
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 14)], alignment: .leading, spacing: 18) {
                ForEach(store.ideas) { idea in
                    VStack(alignment: .leading) {
                        Button {
                            if let url = idea.photoUrl { store.viewing = PhotoLink(id: url) }
                        } label: { RemotePhoto(url: idea.photoUrl).aspectRatio(0.78, contentMode: .fit) }
                            .accessibilityLabel("预览灵感")
                        HStack {
                            Text(idea.note.isEmpty ? Beijing.label(idea.createdAt) : idea.note).lineLimit(3)
                            Spacer()
                            Menu("更多", systemImage: "ellipsis.circle") {
                                Button("拿去打分") {
                                    candidate = idea
                                    if store.draft.image == nil { Task { await useIdea() } }
                                    else { confirmReplace = true }
                                }
                                Button("删除", role: .destructive) { pending = idea }
                            }.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                        }.font(.subheadline)
                    }
                }
            }.padding(.horizontal)
            if more { Button("加载更多") { Task { await load(append: true) } } }
        }
        .navigationTitle("灵感")
        .toolbar { Button("收藏灵感", systemImage: "plus") { store.addIdea = true } }
        .task(id: store.version) { await load() }
        .refreshable { await load() }
        .disabled(busy).overlay { if busy { ProgressView() } }
        .alert("删除这张收藏？", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending) { idea in
            Button("删除", role: .destructive) { Task { await remove(idea) } }
            Button("取消", role: .cancel) {}
        }
        .confirmationDialog("替换当前打分照片？", isPresented: $confirmReplace, titleVisibility: .visible) {
            Button("替换") { Task { await useIdea() } }
        }
        .notice($notice)
    }

    private func load(append: Bool = false) async {
        let offset = append ? store.ideas.count : 0
        do {
            let response: IdeaPage = try await store.api.get("inspirations", ["offset": String(offset)])
            if append && store.ideas.count != offset { return }
            store.ideas = (append ? store.ideas : []) + response.inspirations
            more = response.hasMore
            failure = nil
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }

    private func useIdea() async {
        guard let url = candidate?.photoUrl, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            store.source = try await store.api.image(url).rendered(maxEdge: 2400)
            store.tab = .score
            store.cropping = true
        } catch { notice = Notice(error.localizedDescription) }
    }

    private func remove(_ idea: Idea) async {
        do {
            try await store.api.write("inspirations/\(idea.id)", "DELETE")
            await load()
        } catch { notice = Notice(error.localizedDescription) }
    }
}

struct IdeaEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var photo: UIImage?
    @State private var note = ""
    @State private var busy = false
    @State private var notice: Notice?

    var body: some View {
        Form {
            if let photo { Image(uiImage: photo).resizable().scaledToFit() }
            PhotoInput { photo = $0 }
            Section {
                TextField("喜欢这套搭配的哪些地方？", text: $note, axis: .vertical)
            } footer: { Text("保存后其他共享衣橱的使用者也能看到这张照片。") }
        }
        .navigationTitle("收藏灵感")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton() }
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") { Task { await save() } }.disabled(photo == nil || busy)
            }
        }
        .disabled(busy).interactiveDismissDisabled(busy).notice($notice)
    }

    private func save() async {
        guard let photo, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.api.write("inspirations", "POST", ["photo": try photo.upload(), "note": note])
            store.version += 1
            dismiss()
        } catch { notice = Notice(error.localizedDescription) }
    }
}
