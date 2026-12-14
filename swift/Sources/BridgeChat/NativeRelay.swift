import Foundation

/// One BridgeClient call as it would go through the phone relay (NativeRelay).
public struct NativeRelayCall: Sendable, Equatable {
    public var method: String
    /// The path and query under the bridge's base URL; nil when the request goes to another address (the decision
    /// listener's decideUrl), which the relay never reaches.
    public var path: String?
    public var body: Data?
    public var contentType: String
    /// x-nr-app (BridgeConfig.appId).
    public var app: String

    public init(method: String, path: String?, body: Data? = nil, contentType: String = "application/json", app: String = "chat") {
        self.method = method; self.path = path; self.body = body; self.contentType = contentType; self.app = app
    }

    public var pathname: String? { path.map { String($0.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0]) } }
}

/// BridgeClient's second road (to-do #305; docs/phone-approvals.md "The app over the relay"): with the app on the phone
/// relay, every BridgeClient call (the status read behind push registration and the badge, push registration itself,
/// dictation's Whisper pass, Siri's reads and sends, a question card's answer) goes through the relay instead of to the
/// bridge's address, as the board's own calls do (BoardRelay.ViaRelay). The app installs it once at launch; until then,
/// and in every other app, `active` is nil and every call goes to the bridge's address as always.
///
/// What may go is checked here (`refusal`) before the app's closure sees it: the board's own routes (BoardRelay.routeOk)
/// and the app's native ones (`routes`, the Swift copy of bridge/board.mjs APP_NATIVE_RELAY_ROUTES and _ID_ROUTES). A
/// refused call is answered 403 here and nothing is sent anywhere: with the relay on, the bridge's address is never used.
/// The bridge checks again (bridge/phonerelay.mjs rpcCheck, then its app-board gate). Never a decision: Allow / Deny
/// over the relay is Phone approvals' (the approve key and Face ID).
public final class NativeRelay: @unchecked Sendable {
    /// The relay's answer, or nil when it did not answer in time.
    public typealias Via = @Sendable (NativeRelayCall) async -> PhoneLink.RpcAnswer?
    public static let shared = NativeRelay()

    private let lock = NSLock()
    private var on: (@Sendable () -> Bool)?
    private var via: Via?

    public init() {}

    /// `on`: is the app on the relay now (read at every call); `via`: sends a checked call.
    public func install(on: @escaping @Sendable () -> Bool, via: @escaping Via) {
        lock.lock(); defer { lock.unlock() }
        self.on = on; self.via = via
    }
    public func uninstall() {
        lock.lock(); defer { lock.unlock() }
        on = nil; via = nil
    }
    /// The closure that sends, when the app is on the relay now; nil: the bridge's address.
    public var active: Via? {
        lock.lock(); let o = on, v = via; lock.unlock()
        guard let o, let v, o() else { return nil }
        return v
    }
    public var isOn: Bool { active != nil }

    /// bridge/board.mjs APP_NATIVE_RELAY_ROUTES, written out (tests/fixtures/parity/app-native-routes.json holds both to it).
    static let routes: Set<String> = ["GET /v1/jobs", "POST /v1/apns/register", "POST /v1/transcribe"]
    /// bridge/board.mjs APP_NATIVE_RELAY_ID_ROUTES, whole-string, ASCII only (as BoardRelay.idRoutes).
    static let idRoutes: [(method: String, re: NSRegularExpression)] = [
        ("POST", #"\A/v1/transcribe/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}/sent\z"#),
    ].map { ($0.0, try! NSRegularExpression(pattern: $0.1)) }

    public static func nativeRouteOk(method: String, pathname: String) -> Bool {
        if routes.contains(method + " " + pathname) { return true }
        let ns = pathname as NSString
        return idRoutes.contains { $0.method == method && $0.re.firstMatch(in: pathname, options: [.anchored], range: NSRange(location: 0, length: ns.length)) != nil }
    }

    public static let dictationType = "application/x-nr-dictation"

    /// Why this call may not go through the relay, or nil when it may. Pure: nothing is sent either way.
    public static func refusal(_ c: NativeRelayCall) -> String? {
        guard c.method == "GET" || c.method == "POST" else { return "only reads (GET) and sends (POST) go through the relay" }
        guard let path = c.path, path.hasPrefix("/"), !path.contains("#"), let pathname = c.pathname else {
            return "this call goes to another address, which the relay never reaches"
        }
        if path.count > pathname.count {
            let q = String(path.dropFirst(pathname.count + 1)), ns = q as NSString
            if BoardRelay.queryRe.firstMatch(in: q, options: [.anchored], range: NSRange(location: 0, length: ns.length)) == nil { return "the app may not do this through the relay" }
        }
        guard BoardRelay.routeOk(method: c.method, pathname: pathname) || nativeRouteOk(method: c.method, pathname: pathname) else {
            return "the app may not do this through the relay"
        }
        if c.method == "GET" { return c.body == nil ? nil : "a read carries no body" }
        let type = c.contentType.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        switch pathname {
        case "/v1/transcribe":
            guard type == dictationType, let b = c.body, !b.isEmpty else { return "a dictation clip is " + dictationType }
            guard b.count <= PhoneRelay.rpcUploadMax else { return "too long to send through the relay" }
            return nil
        case "/v1/shot":
            guard type == "image/png" || type == "image/jpeg", c.body != nil else { return "a picture is a PNG or a JPEG" }
            return nil
        default:
            guard let b = c.body else { return nil }
            guard type == "application/json" else { return "the app sends JSON through the relay" }
            guard b.count <= BoardRelay.jsonBodyMax else { return "a message is at most 64 KB" }
            guard let o = (try? JSONSerialization.jsonObject(with: b)) as? [String: Any] else { return "the app sends a JSON object" }
            if pathname.hasPrefix("/v1/asks/"), o["decision"] != nil { return "Allow / Deny through the relay is Phone approvals' (Face ID)" }
            return nil
        }
    }

    static func refused(_ why: String) -> PhoneLink.RpcAnswer {
        let o: [String: Any] = ["error": ["message": why, "code": "app-board"]]
        return PhoneLink.RpcAnswer(status: 403, type: "application/json",
                                   body: (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{}".utf8))
    }
}

extension BridgeClient {
    /// The call as the relay sees it: its path under this client's base URL (nil for any other address).
    func relayCall(_ req: URLRequest) -> NativeRelayCall {
        var base = config.baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        let u = req.url?.absoluteString ?? ""
        let path = u.hasPrefix(base + "/") ? String(u.dropFirst(base.count)) : nil
        return NativeRelayCall(method: req.httpMethod ?? "GET", path: path, body: req.httpBody,
                               contentType: req.value(forHTTPHeaderField: "Content-Type") ?? "application/json", app: config.appId)
    }

    /// With the app on the relay (NativeRelay): the bridge's answer through it (403 here for a call that may not go),
    /// else nil and the caller goes to the bridge's address. Throws unreachable when the relay did not answer.
    func relayed(_ req: URLRequest) async throws -> PhoneLink.RpcAnswer? {
        guard let via = NativeRelay.shared.active else { return nil }
        let call = relayCall(req)
        if let why = NativeRelay.refusal(call) { return NativeRelay.refused(why) }
        guard let a = await via(call) else { throw BridgeError.unreachable }
        return a
    }
}
