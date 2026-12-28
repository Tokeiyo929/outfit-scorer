import SwiftUI

struct IdeaEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    var selectAfterSaving = false
    var onSaved: (() -> Void)?
    @State private var photo: UIImage?
    @State private var note = ""
    @State private var busy = false
    @State private var notice: Notice?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let photo {
                    Image(uiImage: photo).resizable().scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: 360)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                } else {
                    VStack(spacing: 12) {
                        Image(systemName: "photo.on.rectangle.angled").font(.largeTitle)
                        Text("添加穿搭图").font(.headline)
                        Text("选衣服清晰的单人照，截图建议先裁掉工具栏。")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    .multilineTextAlignment(.center).padding(24)
                    .frame(maxWidth: .infinity, minHeight: 230)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 18))
                }
                PhotoInput { photo = $0 }
                TextField("写下喜欢的配色或搭配细节（选填）", text: $note, axis: .vertical)
                    .lineLimit(2...5).padding(14).background(.quaternary, in: RoundedRectangle(cornerRadius: 14))
                Label("收藏后，共享衣橱的其他使用者也能看到这张照片。", systemImage: "person.2")
                    .font(.footnote).foregroundStyle(.secondary)
            }.padding(20)
        }
        .navigationTitle("收藏灵感").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                if !selectAfterSaving { CloseButton() }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(selectAfterSaving ? "收藏并选用" : "收藏") { Task { await save() } }
                    .disabled(photo == nil || busy)
            }
        }
        .overlay { if busy { ProgressView("正在收藏…").padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14)) } }
        .disabled(busy).interactiveDismissDisabled(busy).notice($notice)
    }

    private func save() async {
        guard let photo, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.ideas.add(photo, note: note, select: selectAfterSaving)
            if let onSaved { onSaved() } else { dismiss() }
        } catch { notice = Notice(error.localizedDescription) }
    }
}
