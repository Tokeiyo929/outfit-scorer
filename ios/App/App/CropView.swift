import SwiftUI

struct CropView: View {
    let source: UIImage
    let done: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var zoom = 1.0
    @State private var center = CGPoint(x: 0.5, y: 0.5)
    @GestureState private var drag = CGSize.zero
    @GestureState private var pinch = 1.0

    private func rect(_ zoom: Double, delta: CGSize = .zero, width: CGFloat = 1) -> CGRect {
        let w = source.size.width / zoom, h = source.size.height / zoom
        let scale = w / max(1, width)
        let x = center.x * source.size.width - w/2 - delta.width * scale
        let y = center.y * source.size.height - h/2 - delta.height * scale
        return CGRect(x: min(max(0, x), source.size.width-w), y: min(max(0, y), source.size.height-h), width: w, height: h)
    }

    var body: some View {
        NavigationStack {
            VStack {
                Text("双指缩放，拖动照片调整取景").foregroundStyle(.secondary)
                Color.clear.aspectRatio(source.size.width/source.size.height, contentMode: .fit)
                    .overlay {
                        GeometryReader { proxy in
                            let z = min(5, max(1, zoom * pinch))
                            let crop = rect(z, delta: drag, width: proxy.size.width)
                            let scale = proxy.size.width / crop.width
                            Image(uiImage: source).resizable()
                                .frame(width: proxy.size.width*z, height: proxy.size.height*z)
                                .offset(x: -crop.minX*scale, y: -crop.minY*scale)
                                .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
                                .clipped().contentShape(Rectangle())
                                .gesture(DragGesture().updating($drag) { value, state, _ in state = value.translation }
                                    .onEnded { value in
                                        let box = rect(zoom, delta: value.translation, width: proxy.size.width)
                                        center = CGPoint(x: box.midX/source.size.width, y: box.midY/source.size.height)
                                    })
                                .simultaneousGesture(MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }
                                    .onEnded { value in zoom = min(5, max(1, zoom*value.magnification)) })
                        }
                    }
                Slider(value: $zoom, in: 1...5) { Text("缩放") }
                Button("还原") { center = CGPoint(x: 0.5, y: 0.5); zoom = 1 }
            }
            .padding()
            .navigationTitle("裁剪穿搭")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { done(source.rendered(maxEdge: 1600, crop: rect(zoom))) }
                }
            }
        }
    }
}
