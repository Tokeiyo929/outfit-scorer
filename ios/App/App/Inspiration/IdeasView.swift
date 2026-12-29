import SwiftUI

struct IdeasView: View {
    @Environment(Store.self) private var store
    @Environment(OwnerSession.self) private var account
    @State private var signingOut = false
    @State private var afterPreview: Idea?
    @State private var deletion: Idea?
    @State private var notice: Notice?

    var body: some View {
        @Bindable var store = store
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                FittingHistory(room: store.fitting)
                collection
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
        }
        .navigationTitle("灵感").navigationBarTitleDisplayMode(.inline)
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
                Button("收藏灵感", systemImage: "plus") { store.addIdea = true }
            }
        }
        .confirmationDialog("退出穿搭登录？", isPresented: $signingOut, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) { Task { await account.logout() } }
            Button("取消", role: .cancel) {}
        }
        .sheet(item: $store.previewIdea, onDismiss: {
            if let idea = afterPreview { afterPreview = nil; store.tryOn(idea) }
        }) { idea in
            IdeaPreview(idea: idea) {
                afterPreview = idea
                store.previewIdea = nil
            }
        }
        .ideaDeletion(room: store.fitting, target: $deletion, notice: $notice)
        .task { await store.ideas.load() }
        .task { await store.fitting.loadHistory() }
        .refreshable {
            async let ideas: Void = store.ideas.load(force: true)
            async let history: Void = store.fitting.loadHistory(force: true)
            _ = await (ideas, history)
        }
    }

    @ViewBuilder private var collection: some View {
        let library = store.ideas
        VStack(alignment: .leading, spacing: 12) {
            Text("收藏灵感").font(.title3.bold())
            if let error = library.error {
                LoadError(message: error) { await library.load(force: true) }
            }
            if library.items.isEmpty && !library.loading && library.error == nil {
                ContentUnavailableView {
                    Label("还没有灵感图", systemImage: "heart")
                } description: {
                    Text("收藏喜欢的穿搭，看看穿在自己身上的效果。")
                } actions: {
                    Button("添加灵感") { store.addIdea = true }.buttonStyle(.borderedProminent)
                }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 138, maximum: 260), spacing: 12)],
                      alignment: .leading, spacing: 16) {
                ForEach(library.items) { idea in
                    ideaCard(idea)
                }
            }
            if library.loading { ProgressView().frame(maxWidth: .infinity) }
            else if library.hasMore {
                Button("加载更多灵感") { Task { await library.load(append: true) } }
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private func ideaCard(_ idea: Idea) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Button { store.previewIdea = idea } label: {
                RemotePhoto(url: idea.photoUrl).aspectRatio(0.75, contentMode: .fit)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("查看灵感，" + idea.caption)
            .contextMenu {
                Button("删除灵感", systemImage: "trash", role: .destructive) { deletion = idea }
                    .disabled(!store.fitting.canRemoveIdea(idea))
            }
            .overlay(alignment: .bottomTrailing) {
                if idea.photoUrl != nil {
                    Button { store.tryOn(idea) } label: {
                        Label("试穿", systemImage: "sparkles")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 13).padding(.vertical, 9)
                            .background(.regularMaterial, in: Capsule())
                    }
                    .buttonStyle(.plain).padding(8)
                    .disabled(store.fitting.busy)
                }
            }
            if !idea.note.isEmpty {
                Text(idea.note).font(.subheadline.weight(.medium)).lineLimit(1)
            }
        }
        .frame(maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct IdeaPreview: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var deletion: Idea?
    @State private var notice: Notice?
    let idea: Idea
    let tryOn: () -> Void

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                RemotePhoto(url: idea.photoUrl, fit: true)
                if !idea.note.isEmpty { Text(idea.note).font(.headline).lineLimit(4) }
                Button(action: tryOn) {
                    Label("试穿这套", systemImage: "sparkles").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(store.fitting.busy || idea.photoUrl == nil)
            }
            .padding(16)
            .navigationTitle("穿搭灵感").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton() }
                ToolbarItem(placement: .primaryAction) {
                    Button("删除灵感", systemImage: "trash", role: .destructive) { deletion = idea }
                        .disabled(!store.fitting.canRemoveIdea(idea))
                }
            }
        }
        .ideaDeletion(room: store.fitting, target: $deletion, notice: $notice) { dismiss() }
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
