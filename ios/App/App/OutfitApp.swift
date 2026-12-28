import SwiftUI

@main
struct OutfitApp: App {
    @State private var store = Store()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .tint(.indigo)
        }
    }
}

enum Screen: Int, CaseIterable {
    case score, closet, ideas, history, fitting
}

@MainActor @Observable
final class Store {
    let api: API
    let weather = WeatherModel()
    var tab = Screen.score
    var items = [Garment]()
    var itemError: String?
    var version = 0
    var draft = Draft()
    var source: UIImage?
    var fittingIdea: Idea?
    var fittingSource = FittingSource.automatic
    var filter = HistoryFilter()
    var editor: Garment?
    var editingRecord: Outfit?
    var showingStats = false
    var showingSuggestions = false
    var viewing: PhotoLink?
    var addItem = false
    var addIdea = false
    var cropping = false
    var records = [Outfit]()
    var historyPage: ListPageState?
    var ideas = [Idea]()
    var ideasPage: ListPageState?
    var ideasVersion = 0
    var ideasError: String?
    var ideasLoading = false
    private var ideasGeneration = 0
    var stats: Stats?
    var fittings = [Fitting]()
    var summary: Summary?
    private var generation = 0

    init() {
        #if DEBUG
        if Diagnostics.enabled {
            api = API(session: FixtureProtocol.session())
            return
        }
        #endif
        api = API(session: .shared)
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

    func loadIdeas(append: Bool = false, force: Bool = false) async {
        if !append && !force && ideasError == nil && ideasPage?.isFresh(version: ideasVersion, query: [:]) == true { return }
        if append && (ideasLoading || ideasPage?.hasMore != true) { return }
        ideasGeneration += 1
        let ticket = ideasGeneration
        let version = ideasVersion
        let offset = append ? ideas.count : 0
        ideasLoading = true
        defer { if ticket == ideasGeneration { ideasLoading = false } }
        do {
            let page: IdeaPage = try await api.get("inspirations", ["offset": String(offset)])
            guard ticket == ideasGeneration, version == ideasVersion else { return }
            let existing: Set<Key> = append ? Set(ideas.map(\.id)) : []
            ideas = (append ? ideas : []) + page.inspirations.filter { !existing.contains($0.id) }
            ideasPage = ListPageState(version: version, query: [:], hasMore: page.hasMore)
            if let choice = fittingIdea {
                if let current = ideas.first(where: { $0.id == choice.id }) { fittingIdea = current }
                else if !page.hasMore { fittingIdea = nil }
            }
            ideasError = nil
        } catch {
            if !Task.isCancelled && ticket == ideasGeneration { ideasError = error.localizedDescription }
        }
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
            NavigationStack { ScoreView() }
                .tabItem { Label("打分", systemImage: "camera") }.tag(Screen.score)
            NavigationStack { WardrobeView() }
                .tabItem { Label("衣橱", systemImage: "tshirt") }.tag(Screen.closet)
            NavigationStack { IdeasView() }
                .tabItem { Label("灵感", systemImage: "heart") }.tag(Screen.ideas)
            NavigationStack { HistoryView() }
                .tabItem { Label("历史", systemImage: "calendar") }.tag(Screen.history)
            NavigationStack { FittingView() }
                .tabItem { Label("试衣", systemImage: "person.crop.square") }.tag(Screen.fitting)
        }
        .task(id: store.version) { await store.loadItems() }
        .sheet(item: $store.editor) { item in NavigationStack { ItemEditor(item: item) } }
        .sheet(isPresented: $store.addItem) { NavigationStack { ItemEditor(item: nil) } }
        .sheet(isPresented: $store.addIdea) { NavigationStack { IdeaEditor() } }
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
