import SwiftUI

struct IdeasView: View {
    @Environment(Store.self) private var store
    @Environment(OwnerSession.self) private var account
    @State private var signingOut = false
    @State private var preview: Idea?
    @State private var afterPreview: Action?
    @State private var deletion: Idea?
    @State private var replacement: Idea?
    @State private var busy = false
    @State private var notice: Notice?

    private enum Action { case tryOn(Idea), score(Idea) }

    var body: some View {
        IdeaGrid(library: store.ideas, add: { store.addIdea = true }) { idea in
            VStack(alignment: .leading, spacing: 4) {
                Button { preview = idea } label: {
                    RemotePhoto(url: idea.photoUrl).aspectRatio(0.75, contentMode: .fit)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("查看灵感，" + idea.caption)
                .disabled(idea.photoUrl == nil)
                .overlay(alignment: .bottomTrailing) {
                    if idea.photoUrl != nil {
                        Button { store.tryOn(idea) } label: {
                            Label("试穿", systemImage: "sparkles")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.primary)
                                .padding(.horizontal, 13).padding(.vertical, 8)
                                .background(.regularMaterial, in: Capsule())
                        }
                        .buttonStyle(.plain).padding(9)
                        .disabled(store.fitting.busy)
                    }
                }
                HStack(alignment: .top, spacing: 4) {
                    Text(idea.caption).font(.subheadline.weight(.medium))
                        .lineLimit(2, reservesSpace: true).padding(.top, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Menu {
                        Button("拿去打分", systemImage: "camera") { perform(.score(idea)) }
                            .disabled(idea.photoUrl == nil)
                        Button("删除收藏", systemImage: "trash", role: .destructive) { deletion = idea }
                            .disabled(store.fitting.busy && store.fitting.idea?.id == idea.id)
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 36, height: 36)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("更多操作")
                }
            }
        }
        .navigationTitle("灵感")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Menu {
                    Button("退出登录", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        signingOut = true
                    }
                } label: { Label("账户", systemImage: "person.crop.circle") }
                .disabled(account.busy)
            }
            ToolbarItem(placement: .primaryAction) {
                Button { store.addIdea = true } label: {
                    Label("收藏灵感", systemImage: "plus").labelStyle(.titleAndIcon)
                }
            }
        }
        .confirmationDialog("退出穿搭登录？", isPresented: $signingOut, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) { Task { await account.logout() } }
            Button("取消", role: .cancel) {}
        }
        .disabled(busy)
        .overlay { if busy { ProgressView().padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12)) } }
        .sheet(item: $preview, onDismiss: {
            if let action = afterPreview { afterPreview = nil; perform(action) }
        }) { idea in
            if let url = idea.photoUrl {
                NavigationStack {
                    PhotoViewer(url: url)
                        .navigationTitle("穿搭灵感").navigationBarTitleDisplayMode(.inline)
                        .safeAreaInset(edge: .bottom) {
                            VStack(alignment: .leading, spacing: 16) {
                                Text(idea.caption).font(.headline).lineLimit(4)
                                HStack {
                                    Button("拿去打分") { afterPreview = .score(idea); preview = nil }
                                        .buttonStyle(.bordered)
                                    Button { afterPreview = .tryOn(idea); preview = nil } label: {
                                        Label("试穿这套", systemImage: "sparkles").frame(maxWidth: .infinity)
                                    }.buttonStyle(.borderedProminent).disabled(store.fitting.busy)
                                }.controlSize(.large)
                            }.padding(20).background(.bar)
                        }
                }
            }
        }
        .alert("删除这张收藏？", isPresented: presented($deletion), presenting: deletion) { idea in
            Button("删除", role: .destructive) { Task { await remove(idea) } }
            Button("取消", role: .cancel) {}
        }
        .confirmationDialog("替换当前打分照片？", isPresented: presented($replacement),
                            titleVisibility: .visible, presenting: replacement) { idea in
            Button("替换") { Task { await useIdea(idea) } }
        }
        .notice($notice)
    }

    private func presented(_ idea: Binding<Idea?>) -> Binding<Bool> {
        Binding(get: { idea.wrappedValue != nil }, set: { if !$0 { idea.wrappedValue = nil } })
    }

    private func perform(_ action: Action) {
        switch action {
        case .tryOn(let idea): store.tryOn(idea)
        case .score(let idea):
            if store.draft.image != nil { replacement = idea }
            else { Task { await useIdea(idea) } }
        }
    }

    private func useIdea(_ idea: Idea) async {
        guard let url = idea.photoUrl, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            store.source = try await store.api.image(url).rendered(maxEdge: 2400)
            store.tab = .score
            store.cropping = true
        } catch { notice = Notice(error.localizedDescription) }
    }

    private func remove(_ idea: Idea) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { try await store.ideas.remove(idea) }
        catch { notice = Notice(error.localizedDescription) }
    }
}

struct IdeaGrid<Cell: View>: View {
    let library: IdeaLibrary
    let add: () -> Void
    @ViewBuilder let cell: (Idea) -> Cell

    var body: some View {
        ScrollView {
            if let error = library.error {
                LoadError(message: error) { await library.load(force: true) }.padding()
            }
            if library.items.isEmpty && !library.loading && library.error == nil {
                ContentUnavailableView {
                    Label("收藏第一套穿搭", systemImage: "heart")
                } description: {
                    Text("选一张喜欢的穿搭图，试试穿在自己身上的效果。")
                } actions: {
                    Button("添加灵感", action: add).buttonStyle(.borderedProminent)
                }.padding(.top, 60)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 260), spacing: 14)],
                      alignment: .leading, spacing: 16) {
                ForEach(library.items) { idea in cell(idea) }
            }.padding(.horizontal, 16)
            if library.loading { ProgressView().padding() }
            else if library.hasMore {
                Button("加载更多") { Task { await library.load(append: true) } }.padding()
            }
        }
        .task { await library.load() }
        .refreshable { await library.load(force: true) }
    }
}
