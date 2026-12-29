import SwiftUI
import Photos

struct FittingResultView: View {
    let result: FittingResult
    @Binding var saving: Bool

    @Environment(Store.self) private var store
    @State private var comparison = Comparison.result
    @State private var zooming = false
    @State private var notice: Notice?

    private enum Comparison: String, CaseIterable {
        case result = "试穿效果", person = "我的原照", idea = "灵感图"
    }

    private var sources: [Comparison] {
        var values: [Comparison] = [.result]
        if result.inspirationPhotoUrl != nil { values.append(.idea) }
        if result.request != nil { values.append(.person) }
        return values
    }

    var body: some View {
        VStack(spacing: 16) {
            Rectangle().fill(.clear).aspectRatio(0.82, contentMode: .fit)
                .frame(maxHeight: 470)
                .overlay { picture(comparison) }
                .overlay(alignment: .bottomTrailing) {
                    if comparison == .result {
                        Button { zooming = true } label: {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .padding(12).background(.regularMaterial, in: Circle())
                        }
                        .accessibilityLabel("放大试穿效果").padding(10)
                    }
                }
            if sources.count > 1 {
                HStack(spacing: 24) {
                    ForEach(sources, id: \.self) { source in
                        Button { comparison = source } label: {
                            VStack(spacing: 5) {
                                picture(source)
                                    .frame(width: 54, height: 64)
                                    .clipShape(RoundedRectangle(cornerRadius: 12))
                                    .overlay {
                                        if comparison == source {
                                            RoundedRectangle(cornerRadius: 12).strokeBorder(.indigo, lineWidth: 2)
                                        }
                                    }
                                Text(source.rawValue).font(.caption.weight(.medium))
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(comparison == source ? .isSelected : [])
                    }
                }
            }
            Button { Task { await save() } } label: {
                if saving { ProgressView().frame(maxWidth: .infinity) }
                else { Label("保存试穿效果", systemImage: "square.and.arrow.down").frame(maxWidth: .infinity) }
            }
            .buttonStyle(.borderedProminent).controlSize(.large).disabled(saving)
        }
        .onChange(of: result.inspirationPhotoUrl) { _, url in
            if url == nil && comparison == .idea { comparison = .result }
        }
        .sheet(isPresented: $zooming) {
            NavigationStack { ZoomablePhoto { picture(.result) } }
        }
        .notice($notice)
    }

    @ViewBuilder private func picture(_ source: Comparison) -> some View {
        switch source {
        case .result:
            RemotePhoto(url: result.url, fit: true)
        case .person:
            if case .upload(let image) = result.request?.person {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                RemotePhoto(url: result.request?.person.remoteURL, fit: true)
            }
        case .idea:
            RemotePhoto(url: result.inspirationPhotoUrl, fit: true)
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let image = try await store.api.image(result.url)
            let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
            guard status == .authorized || status == .limited else { throw Problem("请在设置中允许添加照片") }
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetChangeRequest.creationRequestForAsset(from: image)
            }
            notice = Notice("试穿效果已保存到相册")
        } catch { notice = Notice(error.localizedDescription) }
    }
}
