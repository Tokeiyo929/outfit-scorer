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
                            SelectionTile(url: url, title: "默认身材照", selected: room.person?.matches(.saved(url)) == true) {
                                select(nil)
                            }
                        }
                        ForEach(page.records) { photo in
                            SelectionTile(url: photo.photoUrl, title: nil,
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

private struct SelectionTile: View {
    let url: URL
    let title: String?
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
                if let title { Text(title).font(.footnote).lineLimit(1) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title ?? "历史穿搭照")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
