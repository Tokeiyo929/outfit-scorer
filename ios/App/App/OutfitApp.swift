import SwiftUI

@main
struct OutfitApp: App {
    @State private var account = OwnerSession()

    var body: some Scene {
        WindowGroup {
            Group {
                if let store = account.store {
                    RootView().environment(store).id(ObjectIdentifier(store))
                } else {
                    LoginView()
                }
            }
            .environment(account)
            .tint(.indigo)
            .task { await account.restore() }
        }
    }
}

enum Screen: Int, CaseIterable {
    case score, closet, ideas, history
}

@MainActor @Observable
final class Store {
    let api: API
    let weather = WeatherModel()
    var tab = Screen.ideas
    var items = [Garment]()
    var itemError: String?
    var version = 0
    var draft = Draft()
    var source: UIImage?
    let ideas: IdeaLibrary
    let fitting: FittingRoom
    var filter = HistoryFilter()
    var editor: Garment?
    var editingRecord: Outfit?
    var showingStats = false
    var showingSuggestions = false
    var viewing: PhotoLink?
    var previewIdea: Idea?
    var showingFitting = false
    var showingFittingHistory = false
    var addItem = false
    var addIdea = false
    var cropping = false
    var records = [Outfit]()
    var historyPage: ListPageState?
    var stats: Stats?
    var summary: Summary?
    private var generation = 0

    init(client: API) {
        let library = IdeaLibrary(api: client)
        api = client
        ideas = library
        fitting = FittingRoom(api: client, library: library)
    }

    func tryOn(_ idea: Idea) {
        guard !fitting.busy, idea.photoUrl != nil else { return }
        fitting.choose(idea)
        showingFitting = true
    }

    func addConfirmedItem(_ item: Garment) {
        generation += 1
        items.removeAll { $0.id == item.id }
        items.insert(item, at: 0)
    }

    func loadItems() async {
        generation += 1
        let ticket = generation
        do {
            let result = try await api.wardrobe()
            guard ticket == generation else { return }
            items = result
            itemError = nil
        } catch {
            if !Task.isCancelled && ticket == generation { itemError = error.localizedDescription }
        }
    }

    func history(_ id: Key? = nil) {
        filter = HistoryFilter(garment: id)
        tab = .history
    }
}

struct PhotoLink: Identifiable {
    let id: URL
}

struct RootView: View {
    @Environment(Store.self) private var store

    var body: some View {
        @Bindable var store = store
        TabView(selection: $store.tab) {
            NavigationStack { IdeasView() }
                .tabItem { Label("灵感", systemImage: "heart") }.tag(Screen.ideas)
            NavigationStack { ScoreView() }
                .tabItem { Label("打分", systemImage: "camera") }.tag(Screen.score)
            NavigationStack { HistoryView() }
                .tabItem { Label("历史", systemImage: "calendar") }.tag(Screen.history)
            NavigationStack { WardrobeView() }
                .tabItem { Label("衣橱", systemImage: "tshirt") }.tag(Screen.closet)
        }
        .task(id: store.version) { await store.loadItems() }
        .sheet(item: $store.editor) { item in NavigationStack { ItemEditor(item: item) } }
        .sheet(isPresented: $store.addItem) { NavigationStack { ItemEditor(item: nil) } }
        .sheet(isPresented: $store.addIdea) { NavigationStack { IdeaEditor() } }
        .sheet(isPresented: $store.showingFitting) {
            NavigationStack { FittingView() }
                .presentationDetents(store.fitting.result == nil ? [.fraction(0.72), .large] : [.large])
        }
        .sheet(isPresented: $store.showingFittingHistory) {
            NavigationStack { FittingHistory(room: store.fitting) }
        }
        .sheet(item: $store.editingRecord) { record in NavigationStack { RecordEditor(record: record) } }
        .sheet(isPresented: $store.showingStats) { NavigationStack { ReportView() } }
        .sheet(isPresented: $store.showingSuggestions) { NavigationStack { SuggestionsView() } }
        .sheet(item: $store.viewing) { photo in NavigationStack { PhotoViewer(url: photo.id) } }
        .fullScreenCover(isPresented: $store.cropping) {
            if let source = store.source {
                CropView(source: source) { image in
                    store.draft.setImage(image)
                    store.cropping = false
                }
            }
        }
        #if DEBUG
        .task { await Diagnostics.run(store) }
        #endif
    }
}

struct CloseButton: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        Button("关闭", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly)
    }
}

struct LoadError: View {
    let message: String
    let retry: () async -> Void
    var body: some View {
        VStack(alignment: .leading) {
            Label(message, systemImage: "exclamationmark.triangle")
                .font(.callout).foregroundStyle(.secondary)
            Button("重新加载") { Task { await retry() } }
        }
    }
}

struct Notice: Identifiable {
    let id = UUID()
    let message: String
    init(_ message: String) { self.message = message }
}

extension View {
    func notice(_ value: Binding<Notice?>) -> some View {
        alert(item: value) { item in Alert(title: Text(item.message), dismissButton: .default(Text("好"))) }
    }
}
