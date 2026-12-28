import SwiftUI
import PhotosUI
import AVFoundation

extension UIImage {
    func rendered(maxEdge: CGFloat, crop: CGRect? = nil) -> UIImage {
        let rect = crop ?? CGRect(origin: .zero, size: size)
        let scale = min(1, maxEdge / max(rect.width, rect.height))
        let target = CGSize(width: rect.width * scale, height: rect.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in
            draw(in: CGRect(x: -rect.minX * scale, y: -rect.minY * scale,
                            width: size.width * scale, height: size.height * scale))
        }
    }

    func upload() throws -> String {
        guard let jpeg = rendered(maxEdge: 1600).jpegData(compressionQuality: 0.84), jpeg.count <= 8*1024*1024
        else { throw Problem("图片压缩失败，请更换照片") }
        return "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }

    // 单品图控制在 512 KiB 以内，较小的照片保留原有清晰度。
    func garmentUpload() throws -> String {
        let settings: [(CGFloat, CGFloat)] = [(1600, 0.84), (1280, 0.78), (1024, 0.72), (800, 0.65)]
        for (edge, quality) in settings {
            if let jpeg = rendered(maxEdge: edge).jpegData(compressionQuality: quality), jpeg.count <= 512 * 1024 {
                return "data:image/jpeg;base64," + jpeg.base64EncodedString()
            }
        }
        throw Problem("单品照片压缩失败，请更换照片")
    }

    func pixels() -> Pixels? {
        guard let image = cgImage else { return nil }
        let width = 180, height = 220
        var bytes = [UInt8](repeating: 0, count: width*height*4)
        let ok = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height,
                                          bitsPerComponent: 8, bytesPerRow: width*4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return ok ? Pixels(rgba: bytes, width: width, height: height) : nil
    }
}

extension API {
    func image(_ url: URL) async throws -> UIImage {
        let image = try await PhotoCache.shared.image(url, api: self)
        try Task.checkCancellation()
        return image
    }
}

struct RemotePhoto: View {
    @Environment(Store.self) private var store
    let url: URL?
    var fit = false
    @State private var loaded: (key: URL, image: UIImage)?
    @State private var failedURL: URL?

    var body: some View {
        let key = url.map(API.photoKey)
        let photo = key.flatMap { loaded?.key == $0 ? loaded?.image : PhotoCache.shared.cached($0) }
        return Rectangle().fill(.quaternary)
            .overlay {
                if let photo {
                    Image(uiImage: photo).resizable().aspectRatio(contentMode: fit ? .fit : .fill)
                } else if url == nil || failedURL == url {
                    Image(systemName: "photo").foregroundStyle(.secondary).accessibilityLabel("暂无图片")
                } else { ProgressView() }
            }
            .clipped()
            .clipShape(.rect(cornerRadius: 12))
            .task(id: url) {
                guard let url, let key else { loaded = nil; return }
                if loaded?.key == key { return }
                failedURL = nil
                do { loaded = (key, try await store.api.image(url)) }
                catch { if !Task.isCancelled { failedURL = url } }
            }
    }
}

struct PhotoViewer: View {
    let url: URL
    var body: some View {
        ZoomablePhoto { RemotePhoto(url: url, fit: true) }
    }
}

struct ZoomablePhoto<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @State private var zoom = 1.0
    var body: some View {
        GeometryReader { proxy in
            ScrollView([.horizontal, .vertical]) {
                content()
                    .frame(width: proxy.size.width * zoom, height: proxy.size.height * zoom)
            }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton() }
            ToolbarItem(placement: .primaryAction) {
                Button(zoom > 1 ? "还原" : "放大") { zoom = zoom > 1 ? 1 : 2 }
            }
        }
    }
}

struct PhotoInput: View {
    let onPick: (UIImage) -> Void
    @State private var selection: PhotosPickerItem?
    @State private var camera = false
    @State private var capture: UIImage?
    @State private var notice: Notice?

    var body: some View {
        HStack {
            Button {
                Task {
                    guard UIImagePickerController.isSourceTypeAvailable(.camera),
                          await AVCaptureDevice.requestAccess(for: .video) else {
                        notice = Notice("相机不可用，请检查相机权限或从相册选择")
                        return
                    }
                    camera = true
                }
            } label: { Label("拍照", systemImage: "camera").frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent)
            PhotosPicker(selection: $selection, matching: .images) {
                Label("相册", systemImage: "photo.on.rectangle").frame(maxWidth: .infinity)
            }.buttonStyle(.bordered)
        }
        .controlSize(.large)
        .fullScreenCover(isPresented: $camera, onDismiss: {
            if let capture { onPick(capture.rendered(maxEdge: 2400)) }
            capture = nil
        }) {
            Camera { image in
                capture = image
                camera = false
            }.ignoresSafeArea()
        }
        .task(id: selection) {
            guard let selection else { return }
            do {
                let data: Data?
                do {
                    data = try await selection.loadTransferable(type: Data.self)
                } catch let error as URLError where error.code == .networkConnectionLost {
                    try Task.checkCancellation()
                    data = try await selection.loadTransferable(type: Data.self)
                }
                guard let bytes = data,
                      let image = UIImage(data: bytes) else { throw Problem("无法读取所选照片") }
                try Task.checkCancellation()
                onPick(image.rendered(maxEdge: 2400))
            } catch is URLError {
                if !Task.isCancelled { notice = Notice("从相册读取照片时连接中断，请先在「照片」中打开原图，下载完成后重新选择。") }
            } catch { if !Task.isCancelled { notice = Notice(error.localizedDescription) } }
            if !Task.isCancelled { self.selection = nil }
        }
        .notice($notice)
    }
}

private struct Camera: UIViewControllerRepresentable {
    let finish: (UIImage?) -> Void
    func makeCoordinator() -> Delegate { Delegate(finish) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let controller = UIImagePickerController()
        controller.sourceType = .camera
        controller.delegate = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    final class Delegate: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let finish: (UIImage?) -> Void
        init(_ finish: @escaping (UIImage?) -> Void) { self.finish = finish }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish(info[.originalImage] as? UIImage)
        }
    }
}
