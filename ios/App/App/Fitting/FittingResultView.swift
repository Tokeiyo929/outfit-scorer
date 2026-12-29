import SwiftUI
import Photos

struct FittingResultView: View {
    let result: FittingResult
    @Binding var saving: Bool
    let next: () -> Void
    let back: () -> Void

    @Environment(Store.self) private var store
    @State private var comparison = Comparison.result
    @State private var zooming = false
    @State private var notice: Notice?

    private enum Comparison: String, CaseIterable {
        case result = "试穿效果", person = "我的原照", idea = "灵感图"
    }

    var body: some View {
        VStack(spacing: 14) {
            if result.request != nil {
                Picker("对比照片", selection: $comparison) {
                    ForEach(Comparison.allCases.filter { !result.ideaDeleted || $0 != .idea }, id: \.self) {
                        Text($0.rawValue).tag($0)
                    }
                }.pickerStyle(.segmented)
            }
            Button { zooming = true } label: {
                Rectangle().fill(.clear).aspectRatio(0.85, contentMode: .fit)
                    .frame(maxHeight: 460)
                    .overlay { preview }
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .padding(12).background(.regularMaterial, in: Circle()).padding(12)
                    }
            }
            .buttonStyle(.plain).accessibilityLabel("放大" + comparison.rawValue)
            HStack(spacing: 12) {
                Button { Task { await save() } } label: {
                    if saving { ProgressView().frame(maxWidth: .infinity) }
                    else { Label("保存效果", systemImage: "square.and.arrow.down").frame(maxWidth: .infinity) }
                }.buttonStyle(.bordered)
                Button(action: next) {
                    Label("再试一套", systemImage: "arrow.triangle.2.circlepath").frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).disabled(store.fitting.busy)
            }.controlSize(.large).disabled(saving)
            Button("返回试衣", action: back).disabled(saving)
        }
        .onChange(of: result.ideaDeleted) { _, deleted in
            if deleted && comparison == .idea { comparison = .result }
        }
        .sheet(isPresented: $zooming) {
            NavigationStack { ZoomablePhoto { preview } }
        }
        .notice($notice)
    }

    @ViewBuilder private var preview: some View {
        switch comparison {
        case .result:
            RemotePhoto(url: result.url, fit: true)
        case .person:
            if case .upload(let image) = result.request?.person {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                RemotePhoto(url: result.request?.person.remoteURL, fit: true)
            }
        case .idea:
            RemotePhoto(url: result.ideaDeleted ? result.url : result.request?.idea.photoUrl, fit: true)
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
