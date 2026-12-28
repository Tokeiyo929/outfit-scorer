import CryptoKit
import Foundation
import Observation

@MainActor @Observable
final class ItemUpload {
    private struct Ticket: Decodable {
        let uploadUrl: URL
        let authorization: String
    }

    private struct Confirmation: Decodable {
        let ok: Bool
        let item: Garment
    }

    private let id = UUID()
    private var uploaded: Data?
    private(set) var stage = ""

    func save(api: API, fields: [String: Any], jpeg: Data) async throws -> Garment {
        let transfer = Task { try await self.transfer(api: api, fields: fields, jpeg: jpeg) }
        // URLRequest.timeoutInterval 只限制空闲时间，另设整次操作的上限。
        let timer = Task {
            try await Task.sleep(for: .seconds(18))
            transfer.cancel()
        }
        defer { timer.cancel(); stage = "" }
        do {
            return try await transfer.value
        } catch is CancellationError {
            throw Problem("\(stage)超时，请再点保存核对结果，不会重复添加。")
        } catch is URLError {
            throw Problem("\(stage)未收到确认，请再点保存，不会重复添加。")
        }
    }

    private func transfer(api: API, fields: [String: Any], jpeg: Data) async throws -> Garment {
        // COS 使用 Content-MD5 校验上传字节，授权签名由 Worker 生成。
        let md5 = Data(Insecure.MD5.hash(data: jpeg)).base64EncodedString()
        var metadata: [String: Any] = ["request_id": id.uuidString, "size": jpeg.count, "md5": md5]
        if uploaded != jpeg {
            stage = "准备上传"
            let ticket: Ticket = try await api.itemRequest("upload", metadata)
            guard ticket.uploadUrl.scheme == "https",
                  ticket.uploadUrl.host == "picture-1308512221.cos.ap-guangzhou.myqcloud.com",
                  ticket.uploadUrl.path.hasPrefix("/outfit/garment-") else {
                throw Problem("单品照片上传地址无效")
            }
            stage = "上传照片"
            var request = URLRequest(url: ticket.uploadUrl, timeoutInterval: 8)
            request.httpMethod = "PUT"
            request.setValue(ticket.authorization, forHTTPHeaderField: "Authorization")
            request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
            request.setValue(md5, forHTTPHeaderField: "Content-MD5")
            request.setValue("true", forHTTPHeaderField: "x-cos-forbid-overwrite")
            do {
                let (_, response) = try await api.session.upload(for: request, from: jpeg)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                // 同一草稿的同一张照片已经存在时，仍需服务端验证并确认单品。
                guard status == 200 || status == 409 else {
                    throw Problem("照片上传失败（\(status)），请重新保存。")
                }
                uploaded = jpeg
            } catch let error as URLError where error.code == .networkConnectionLost || error.code == .timedOut {
                // 回执丢失时先核对已上传的文件，不重复发送照片。
                try Task.checkCancellation()
            }
        }
        try Task.checkCancellation()
        stage = "确认入库"
        metadata["item"] = fields
        do {
            let confirmation: Confirmation = try await api.itemRequest("complete", metadata)
            guard confirmation.ok else { throw Problem("未能确认入库，请再点保存。") }
            return confirmation.item
        } catch let error as Problem {
            uploaded = nil
            throw error
        }
    }
}
