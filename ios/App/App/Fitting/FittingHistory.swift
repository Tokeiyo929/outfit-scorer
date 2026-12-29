import SwiftUI

/// 和灵感共用一个纵向滚动区域。默认只占一行，展开后仍留在原处。
struct FittingHistory: View {
    @State private var showingResult = false
    @State private var deletion: Key?
    @State private var notice: Notice?
    let room: FittingRoom

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 9), count: 3)

    var body: some View {
        let photos = room.history.filter { $0.status == "done" && $0.photoUrl != nil }
        let others = room.history.filter { $0.status != "done" || $0.photoUrl == nil }
        let expanded = room.historyExpanded
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("试穿记录").font(.title3.bold())
                Spacer()
                if photos.count > 3 || !others.isEmpty || room.hasMoreHistory {
                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) { room.historyExpanded.toggle() }
                    } label: {
                        HStack(spacing: 5) {
                            Text(expanded ? "收起" : "全部记录")
                            Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption.bold())
                        }.font(.subheadline.weight(.medium))
                    }
                }
            }
            if let error = room.historyError {
                LoadError(message: error) { await room.loadHistory(force: true) }
            }
            if room.operation == .generate && !others.contains(where: { $0.status == "processing" }) {
                ProgressView("正在生成试穿效果…").font(.subheadline)
            }
            if !photos.isEmpty {
                LazyVGrid(columns: columns, spacing: 9) {
                    ForEach(photos.prefix(expanded ? photos.count : 3)) { row in
                        thumbnail(row)
                    }
                }
            }
            if expanded {
                ForEach(others) { row in status(row) }
            } else if let first = others.first, photos.isEmpty || first.id == room.history.first?.id {
                status(first)
            }
            if room.loadingHistory && (expanded || room.history.isEmpty) {
                ProgressView().frame(maxWidth: .infinity)
            } else if expanded && room.hasMoreHistory {
                Button("加载更多记录") { Task { await room.loadHistory(append: true) } }
                    .frame(maxWidth: .infinity)
            } else if room.history.isEmpty && room.historyError == nil && room.operation != .generate {
                Label("在下方选一套灵感试穿，效果会保存在这里。", systemImage: "sparkles")
                    .font(.subheadline).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 14))
            }
        }
        .sheet(isPresented: $showingResult) {
            NavigationStack { FittingView(historyOnly: true) }
        }
        .fittingDeletion(room: room, target: $deletion, notice: $notice)
    }

    private func thumbnail(_ row: Fitting) -> some View {
        Button {
            room.open(row)
            showingResult = room.result?.id == row.id
        } label: {
            RemotePhoto(url: row.photoUrl)
                .aspectRatio(0.75, contentMode: .fit)
                .overlay(alignment: .bottomTrailing) {
                    if let url = row.inspirationPhotoUrl {
                        RemotePhoto(url: url)
                            .frame(width: 32, height: 42)
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(.white, lineWidth: 2))
                            .shadow(radius: 2).padding(6)
                    }
                }
                .overlay { if room.deletingID == row.id { ProgressView() } }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("查看试穿效果，" + row.title)
        .contextMenu {
            Button("删除试穿记录", systemImage: "trash", role: .destructive) { deletion = row.id }
        }
        .disabled(room.busy)
    }

    private func status(_ row: Fitting) -> some View {
        HStack(spacing: 12) {
            if let url = row.inspirationPhotoUrl {
                RemotePhoto(url: url).frame(width: 42, height: 54)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(row.title).font(.subheadline.weight(.medium)).lineLimit(1)
                if row.status == "failed" {
                    Text(row.error.isEmpty ? "生成失败" : row.error).font(.footnote).foregroundStyle(.secondary)
                } else {
                    Label("正在生成，下拉刷新进度", systemImage: "clock").font(.footnote)
                }
            }
            Spacer()
            if room.deletingID == row.id {
                ProgressView()
            } else if row.status == "failed" || row.status == "done" {
                Button("删除试穿记录", systemImage: "trash", role: .destructive) { deletion = row.id }
                    .labelStyle(.iconOnly).disabled(room.busy)
            }
        }
        .padding(12)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 14))
    }
}
