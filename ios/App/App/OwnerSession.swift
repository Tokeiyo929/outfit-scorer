import SwiftUI
import Security

private enum OwnerKeychain {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "xyz.tuqingyu.outfit.login",
         kSecAttrAccount as String: "owner"]
    }

    static func read() throws -> String? {
        var q = query
        q[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let token = String(data: data, encoding: .utf8) else {
            throw Problem("无法访问钥匙串，请解锁手机后重试")
        }
        return token
    }

    static func save(_ token: String) throws {
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        clear()
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else {
            throw Problem("无法在此设备保存登录，请检查应用签名和钥匙串权限")
        }
    }

    static func clear() { SecItemDelete(query as CFDictionary) }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor @Observable
final class OwnerSession {
    private(set) var store: Store?
    private(set) var busy = false
    private(set) var checking = true
    private(set) var message: String?
    private var current: UUID?
    private let session: URLSession
    private let simulated: Bool

    init() {
        #if DEBUG
        if Diagnostics.enabled {
            simulated = true
            session = FixtureProtocol.session()
            return
        }
        #endif
        simulated = false
        session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    }

    private func client(_ token: String) -> API {
        let id = UUID()
        current = id
        return API(session: session, token: token) { [weak self] in
            Task { @MainActor in
                guard let self, self.current == id else { return }
                self.forget()
                self.message = "登录已过期，请重新验证手机号"
            }
        }
    }

    private func forget() {
        current = nil
        if !simulated { OwnerKeychain.clear() }
        store = nil
        checking = false
    }

    func restore() async {
        guard !busy, checking else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            #if DEBUG
            if simulated {
                checking = false
                busy = false
                try await Diagnostics.login(self)
                return
            }
            #endif
            guard let token = try OwnerKeychain.read() else { checking = false; return }
            let api = client(token)
            _ = try await api.loginRequest("session")
            store = Store(client: api)
            checking = false
        } catch { message = error.localizedDescription }
    }

    func login(phone: String, code: String? = nil) async -> Bool {
        guard !busy else { return false }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let api = API(session: session)
            var fields = ["phone": "+86" + phone]
            if let code {
                fields["code"] = code
                guard let token = try await api.loginRequest("verify", fields: fields),
                      token.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
                    throw Problem("登录未成功，请重新验证")
                }
                if !simulated { try OwnerKeychain.save(token) }
                store = Store(client: client(token))
            } else {
                _ = try await api.loginRequest("send", fields: fields)
            }
            return true
        } catch { message = error.localizedDescription; return false }
    }

    func logout() async {
        guard let api = store?.api, !busy else { return }
        busy = true
        forget()
        message = nil
        do { _ = try await api.loginRequest("logout") }
        catch { message = "已退出本机登录，未能确认服务器会话是否失效。下次登录会替换旧会话。" }
        busy = false
    }
}

struct LoginView: View {
    @Environment(OwnerSession.self) private var account
    @State private var phone = ""
    @State private var code = ""
    @State private var sentTo = ""
    @State private var retryAt = Date.distantPast
    @FocusState private var enteringCode: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Image(systemName: "tshirt.fill").font(.system(size: 44)).foregroundStyle(.indigo)
                Text("登录穿搭").font(.largeTitle.bold())
                if account.checking {
                    if account.busy { ProgressView("正在验证登录…") }
                    else { Button("重新连接") { Task { await account.restore() } } }
                } else {
                    Text("仅限机主手机号登录").foregroundStyle(.secondary)
                    HStack {
                        Text("+86").foregroundStyle(.secondary)
                        Divider().frame(height: 22)
                        TextField("手机号", text: $phone).keyboardType(.numberPad).textContentType(.telephoneNumber)
                            .onChange(of: phone) { _, value in
                                let digits = value.filter { $0.isASCII && $0.isNumber }
                                phone = String((digits.count == 13 && digits.hasPrefix("86") ? digits.dropFirst(2) : digits[...]).prefix(11))
                                code = ""
                            }
                    }.padding().background(.quaternary, in: RoundedRectangle(cornerRadius: 14))
                    HStack {
                        TextField("六位验证码", text: $code)
                            .keyboardType(.numberPad).textContentType(.oneTimeCode).focused($enteringCode)
                            .onChange(of: code) { _, value in
                                code = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
                            }
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            let left = Int(ceil(retryAt.timeIntervalSince(context.date)))
                            Button(left > 0 ? "\(left) 秒后重发" : "获取验证码") {
                                Task {
                                    if await account.login(phone: phone) {
                                        sentTo = phone
                                        retryAt = Date().addingTimeInterval(60)
                                        enteringCode = true
                                    }
                                }
                            }.disabled(left > 0 || phone.count != 11 || !phone.hasPrefix("1"))
                        }
                    }.padding().background(.quaternary, in: RoundedRectangle(cornerRadius: 14))
                    if sentTo == phone && !sentTo.isEmpty {
                        Text("验证码已发送，5 分钟内有效。").font(.footnote).foregroundStyle(.secondary)
                    }
                    Button {
                        Task { _ = await account.login(phone: phone, code: code) }
                    } label: {
                        Text(account.busy ? "请稍候…" : "登录").font(.headline).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .disabled(phone.count != 11 || code.count != 6)
                }
                if let error = account.message {
                    Text(error).foregroundStyle(.red).font(.callout)
                }
            }
            .disabled(account.busy)
            .frame(maxWidth: 460).padding(.horizontal, 24).padding(.top, 80)
        }.scrollDismissesKeyboard(.interactively)
    }
}
