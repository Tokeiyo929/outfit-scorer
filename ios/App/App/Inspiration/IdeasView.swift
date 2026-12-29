import SwiftUI

struct IdeasView: View {
    @Environment(Store.self) private var store
    @Environment(OwnerSession.self) private var account
    @State private var signingOut = false
    @State private var previewDeletion: Idea?
    @State private var previewNotice: Notice?
    @State private var afterPreview: Action?
    @State private var deletion: Idea?
    @State private var replacement: Idea?
    @State private var busy = false
    @State private var notice: Notice?

    private enum Action { case tryOn(Idea), score(Idea) }

    var body: some View {
        @Bindable var store = store
        IdeaGrid(library: store.ideas, add: { store.addIdea = true }) { idea in
            VStack(alignment: .leading, spacing: 4) {
                Button { store.previewIdea = idea } label: {
                    RemotePhoto(url: idea.photoUrl).aspectRatio(0.75, contentMode: .fit)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("查看灵感，" + idea.caption)
                .disabled(idea.photoUrl == nil)
                .contextMenu { actions(for: idea) }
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
                    Menu { actions(for: idea) } label: {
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
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { store.showingFittingHistory = true } label: {
                    HStack(spacing: 5) {
                        if store.fitting.operation == .generate { ProgressView().controlSize(.small) }
                        Text("试穿记录")
                    }
                }
                Button { store.addIdea = true } label: {
                    Label("收藏灵感", systemImage: "plus").labelStyle(.iconOnly)
                }
            }
        }
        .confirmationDialog("退出穿搭登录？", isPresented: $signingOut, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) { Task { await account.logout() } }
            Button("取消", role: .cancel) {}
        }
        .disabled(busy)
        .overlay { if busy { ProgressView().padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12)) } }
        .sheet(item: $store.previewIdea, onDismiss: {
            if let action = afterPreview { afterPreview = nil; perform(action) }
        }) { idea in
            if let url = idea.photoUrl {
                NavigationStack {
                    PhotoViewer(url: url)
                        .navigationTitle("穿搭灵感").navigationBarTitleDisplayMode(.inline)
                        .safeAreaInset(edge: .bottom) {
                            VStack(alignment: .leading, spacing: 16) {
                                HStack {
                                    Text(idea.caption).font(.headline).lineLimit(4)
                                    Spacer()
                                    Button("删除", systemImage: "trash", role: .destructive) {
                                        previewDeletion = idea
                                    }
                                    .labelStyle(.titleAndIcon).fixedSize()
                                    .disabled(!store.fitting.canRemoveIdea(idea))
                                }
                                HStack {
                                    Button("拿去打分") { afterPreview = .score(idea); store.previewIdea = nil }
                                        .buttonStyle(.bordered)
                                    Button { afterPreview = .tryOn(idea); store.previewIdea = nil } label: {
                                        Label("试穿这套", systemImage: "sparkles").frame(maxWidth: .infinity)
                                    }.buttonStyle(.borderedProminent).disabled(store.fitting.busy)
                                }.controlSize(.large)
                            }.padding(20).background(.bar)
                        }
                }
                .ideaDeletion(room: store.fitting, target: $previewDeletion, notice: $previewNotice) {
                    store.previewIdea = nil
                }
            }
        }
        .confirmationDialog("替换当前打分照片？", isPresented: presented($replacement),
                            titleVisibility: .visible, presenting: replacement) { idea in
            Button("替换") { Task { await useIdea(idea) } }
        }
        .ideaDeletion(room: store.fitting, target: $deletion, notice: $notice)
    }

    @ViewBuilder private func actions(for idea: Idea) -> some View {
        Button("拿去打分", systemImage: "camera") { perform(.score(idea)) }
            .disabled(idea.photoUrl == nil)
        Button("删除灵感", systemImage: "trash", role: .destructive) { deletion = idea }
            .disabled(!store.fitting.canRemoveIdea(idea))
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
}

extension View {
    @MainActor
    func ideaDeletion(room: FittingRoom, target: Binding<Idea?>, notice: Binding<Notice?>,
                      onDeleted: @escaping () -> Void = {}) -> some View {
        disabled(room.removingIdea)
            .interactiveDismissDisabled(room.removingIdea)
            .overlay {
                if room.removingIdea {
                    ProgressView("正在删除…").padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                }
            }
            .alert("删除这张灵感图？", isPresented: Binding(
                get: { target.wrappedValue != nil },
                set: { if !$0 { target.wrappedValue = nil } }
            ), presenting: target.wrappedValue) { item in
                Button("删除", role: .destructive) {
                    Task {
                        do {
                            try await room.removeIdea(item)
                            onDeleted()
                        } catch { notice.wrappedValue = Notice(error.localizedDescription) }
                    }
                }
                Button("取消", role: .cancel) {}
            } message: { _ in
                Text("删除后无法恢复。已生成的试穿效果和手机相册中的照片都会保留。")
            }
            .notice(notice)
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
