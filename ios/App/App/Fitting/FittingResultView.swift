import SwiftUI

struct FittingResultView: View {
    let result: FittingResult

    @State private var comparison = Comparison.result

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
            picture(comparison)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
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
        }
        .onChange(of: result.inspirationPhotoUrl) { _, url in
            if url == nil && comparison == .idea { comparison = .result }
        }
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
}
