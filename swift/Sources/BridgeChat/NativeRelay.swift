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
    /// A chat turn's x-nr-song (the chat's session key) and x-nr-job (to-do #349): the relay carries them as fields of
    /// the call, and only for POST /v1/chat/completions (bridge/phonerelay.mjs rpcCheck).
    public var song: String?
    public var job: String?

    public init(method: String, path: String?, body: Data? = nil, contentType: String = "application/json", app: String = "chat",
                song: String? = nil, job: String? = nil) {
        self.method = method; self.path = path; self.body = body; self.contentType = contentType; self.app = app
        self.song = song; self.job = job
    }

    /// The rpc's extra fields (song, job), for PhoneLink.rpc.
    public var fields: [String: String] {
        var f: [String: String] = [:]
        if let song { f["song"] = song }
        if let job { f["job"] = job }
        return f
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
    private var mode: (@Sendable () -> RoadMode)?
    private var paired: (@Sendable () -> Bool)?
    private var via: Via?
    /// The choice between the address and the relay (to-do #477): the app's one BridgeRoad; a test sets its own.
    public var road = BridgeRoad.shared

    public init() {}

    /// `on`: is the app on the relay now (read at every call); `via`: sends a checked call. One road or the other, never
    /// automatic: the form from before to-do #477 (tests, an app that keeps its own switch).
    public func install(on: @escaping @Sendable () -> Bool, via: @escaping Via) {
        install(mode: { on() ? .relay : .direct }, paired: { true }, via: via)
    }
    /// `mode`: the live profile's road (read at every call); `paired`: whether the app has a pairing now; `via`: sends a
    /// checked call. With "auto", BridgeRoad picks per call.
    public func install(mode: @escaping @Sendable () -> RoadMode, paired: @escaping @Sendable () -> Bool, via: @escaping Via) {
        lock.lock(); defer { lock.unlock() }
        self.mode = mode; self.paired = paired; self.via = via
    }
    public func uninstall() {
        lock.lock(); defer { lock.unlock() }
        mode = nil; paired = nil; via = nil
    }
    private var parts: (mode: RoadMode, paired: Bool, via: Via)? {
        lock.lock(); let m = mode, p = paired, v = via; lock.unlock()
        guard let m, let p, let v else { return nil }
        return (m(), p(), v)
    }
    /// The closure that sends, when the app is on the relay now (without waiting: what the address did last); nil: the
    /// bridge's address.
    public var active: Via? {
        guard let p = parts, road.guess(p.mode, paired: p.paired) == .relay else { return nil }
        return p.via
    }
    /// The relay of the live profile's pairing, whichever road its calls take now (to-do #3653: the app's key is asked for
    /// over it); nil: no pairing.
    var pairedVia: Via? { parts.flatMap { $0.paired ? $0.via : nil } }
    public var isOn: Bool { active != nil }
    /// The live profile picks its road per call (auto, with a pairing): a call that fails on the address may go again
    /// through the relay.
    public var isAuto: Bool { parts.map { $0.mode == .auto && $0.paired } ?? false }
    /// The closure that sends, when a call to `config` takes the relay now (auto: one short probe when nothing is known).
    public func via(for config: BridgeConfig) async -> Via? {
        guard let p = parts else { return nil }
        return await road.choose(p.mode, paired: p.paired, config: config) == .relay ? p.via : nil
    }

    /// bridge/board.mjs APP_NATIVE_RELAY_ROUTES, written out (tests/fixtures/parity/app-native-routes.json holds both to it).
    /// The native chat window's (to-do #349): a chat turn, its job's reads, the model list, the Worker inbox, the Front Desk.
    static let routes: Set<String> = ["GET /v1/jobs", "POST /v1/apns/register", "POST /v1/transcribe", "GET /v1/transcribe/words",
                                      "POST /v1/chat/completions", "GET /v1/models", "GET /v1/inbox", "GET /v1/desk", "GET /v1/parts", "POST /v1/app-key"]
    /// bridge/board.mjs APP_NATIVE_RELAY_ID_ROUTES, whole-string, ASCII only (as BoardRelay.idRoutes).
    static let idRoutes: [(method: String, re: NSRegularExpression)] = [
        ("POST", #"\A/v1/transcribe/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}/sent\z"#),
        ("GET", #"\A/v1/jobs/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\z"#),
        ("DELETE", #"\A/v1/jobs/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\z"#),     // Stop: the chat job ends on the Mac too (to-do #369)
        ("GET", #"\A/v1/sessions/(?!\.\.?\z)[A-Za-z0-9._~%!$&'()*+,;=:@-]{1,480}\z"#),   // a chat's usage line (to-do #369)
        ("GET", partsJob), ("POST", partsJob), ("DELETE", partsJob),          // Write part (to-do #443): a job's read, start, cancel
        ("POST", #"\A/v1/parts/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}/kept\z"#),       // and the take kept from a finished job
    ].map { ($0.0, try! NSRegularExpression(pattern: $0.1)) }

    static let partsJob = #"\A/v1/parts/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}\z"#
    /// bridge/phonerelay.mjs RPC_WRITE_PART_MAX: a Write part start's JSON (the other parts' notes, the bars as text).
    public static let partBodyMax = 256 * 1024
    public static let chatPath = "/v1/chat/completions"
    /// bridge/phonerelay.mjs RPC_CHAT_MAX: a chat turn's JSON (the whole conversation and the tool list).
    public static let chatBodyMax = PhoneRelay.rpcUploadMax
    /// How often a chat turn's job is read through the relay while it runs (BridgeClient.relayStream).
    public static var jobPollEvery: TimeInterval = 1.5

    public static func nativeRouteOk(method: String, pathname: String) -> Bool {
        if routes.contains(method + " " + pathname) { return true }
        let ns = pathname as NSString
        return idRoutes.contains { $0.method == method && $0.re.firstMatch(in: pathname, options: [.anchored], range: NSRange(location: 0, length: ns.length)) != nil }
    }

    public static let dictationType = "application/x-nr-dictation"

    /// x-nr-song as the bridge keys a session (server.mjs sanitizeSongKey: any other character becomes "_", trimmed, at
    /// most 160), so a chat keeps its one session on the bridge whichever road it takes; nil when nothing is left.
    public static func songKey(_ raw: String) -> String? {
        let ok = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./:@ -")
        let s = String(String(raw.map { ok.contains($0) ? $0 : "_" }).trimmingCharacters(in: .whitespaces).prefix(160))
            .trimmingCharacters(in: .whitespaces)
        return s.isEmpty ? nil : s
    }

    /// The app's relay road for every BridgeClient call, over this pairing (to-do #349: every app, not only Roundhouse).
    /// `on`: is the app on the relay now (read at every call; the link must also be paired). A picture is shrunk to fit
    /// the relay first (BoardRelay.relayPicture); a long body goes in pieces. Call once at launch.
    public func install(link: PhoneLink, on: @escaping @Sendable () -> Bool) {
        install(link: link, mode: { on() ? .relay : .direct }, paired: { true })
    }
    /// The same with the live profile's road (to-do #477): `mode` and `paired` read at every call; "auto" takes the
    /// address while this network reaches it, else the relay, and the network is watched so a change is found out.
    public func install(link: PhoneLink, mode: @escaping @Sendable () -> RoadMode, paired: @escaping @Sendable () -> Bool) {
        road.watchNetwork()
        install(mode: mode, paired: paired, via: { c in
            let l: PhoneLink? = await MainActor.run { link.readAgain(); return link.paired != nil ? link : nil }
            guard let l, let path = c.path else { return nil }
            guard let body = c.body, !c.contentType.lowercased().hasPrefix("application/json") else {
                return try? await l.rpc(method: c.method, path: path, app: c.app, body: c.body.map { String(decoding: $0, as: UTF8.self) }, fields: c.fields)
            }
            var bytes = body, type = c.contentType
            if c.pathname == "/v1/shot" {   // a picture: shrunk to fit the relay, as the board's own (BoardRelay.relayPicture)
                guard let pic = BoardRelay.relayPicture(body) else {
                    return PhoneLink.RpcAnswer(status: 413, type: "application/json", body: Data(#"{"error":{"message":"that picture is too big to send through the relay"}}"#.utf8))
                }
                bytes = pic.data; type = pic.type
            }
            return try? await l.rpc(method: c.method, path: path, app: c.app, bytes: bytes, type: type, fields: c.fields)
        })
    }

    /// Why this call may not go through the relay, or nil when it may. Pure: nothing is sent either way.
    public static func refusal(_ c: NativeRelayCall) -> String? {
        guard c.method == "GET" || c.method == "POST" || c.method == "DELETE" else { return "only reads (GET), sends (POST) and a job's Stop (DELETE) go through the relay" }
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
        if c.method != "POST" { return c.body?.isEmpty ?? true ? nil : c.method == "GET" ? "a read carries no body" : "a stop carries no body" }
        let type = c.contentType.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        switch pathname {
        case "/v1/transcribe":
            guard type == dictationType, let b = c.body, !b.isEmpty else { return "a dictation clip is " + dictationType }
            guard b.count <= PhoneRelay.rpcUploadMax else { return "too long to send through the relay" }
            return nil
        case "/v1/shot":
            guard type == "image/png" || type == "image/jpeg", c.body != nil else { return "a picture is a PNG or a JPEG" }
            return nil
        case "/v1/file":   // story #277: a file is never shrunk, so one over the relay's cap is refused here, nothing sent
            guard type == BoardRelay.fileType, let b = c.body, !b.isEmpty else { return "a file is " + BoardRelay.fileType }
            guard b.count <= PhoneRelay.rpcUploadMax else { return "too big to send through the relay (at most 1 MB)" }
            return nil
        default:
            if (c.song != nil || c.job != nil) && pathname != chatPath { return "only a chat turn names a song or a job" }
            guard let b = c.body else { return nil }
            guard type == "application/json" else { return "the app sends JSON through the relay" }
            let part = pathname.range(of: partsJob, options: .regularExpression) != nil
            guard b.count <= (pathname == chatPath ? chatBodyMax : part ? partBodyMax : BoardRelay.jsonBodyMax) else {
                return pathname == chatPath ? "this conversation is too long to send through the relay: start a new chat"
                    : part ? "this part's request is too long to send through the relay (at most 256 KB): pick fewer bars" : "a message is at most 64 KB"
            }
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
        let method = req.httpMethod ?? "GET", chat = method == "POST" && path == NativeRelay.chatPath
        return NativeRelayCall(method: method, path: path, body: req.httpBody,
                               contentType: req.value(forHTTPHeaderField: "Content-Type") ?? "application/json", app: config.appId,
                               song: chat ? req.value(forHTTPHeaderField: "x-nr-song").flatMap(NativeRelay.songKey) : nil,
                               job: chat ? req.value(forHTTPHeaderField: "x-nr-job") : nil)
    }

    /// A chat turn through the relay (to-do #349): the relay carries no stream, so the turn is started (the bridge answers
    /// at once with its job) and its job is read every NativeRelay.jobPollEvery until it ends, the new text handed on as
    /// deltas, the newest note as a note, a growing tool call's new text as a piece and the tool calls at the end: the same events as the streamed road. A relay
    /// that stops answering mid-turn ends it `.interrupted`, as a dropped stream does (the chat then asks for the job again).
    func relayStream(_ req: URLRequest, job: String) -> AsyncThrowingStream<BridgeEvent, Error> {
        AsyncThrowingStream { cont in
            let t = Task {
                do {
                    guard let a = try await self.relayed(req) else { throw BridgeError.unreachable }
                    guard a.status == 202 || a.status == 200 else {
                        throw BridgeError.http(a.status, Self.message(String(decoding: a.body, as: UTF8.self)))
                    }
                    var shown = "", note = "", misses = 0
                    var grown: [Int: String] = [:]
                    while true {
                        try Task.checkCancellation()
                        let read: (status: JobStatus, note: String?, growing: [ToolCallPiece])
                        do {
                            let (status, text) = try await self.exchange(self.request("GET", "/v1/jobs/\(job)", timeout: 15))
                            read = try Self.jobRead(status: status, text: text); misses = 0
                        } catch BridgeError.unreachable where misses < 2 {   // one slow relay answer is not a drop
                            misses += 1; continue
                        } catch BridgeError.unreachable { throw BridgeError.interrupted }
                        if let n = read.note, !n.isEmpty, n != note { note = n; cont.yield(.note(n)) }
                        for var g in read.growing {   // by bytes: a letter's accent can come in the next read
                            let had = grown[g.index] ?? "", all = g.arguments
                            guard all.utf8.count > had.utf8.count, all.utf8.starts(with: had.utf8) else { continue }
                            g.arguments = String(decoding: all.utf8.dropFirst(had.utf8.count), as: UTF8.self)
                            grown[g.index] = all
                            cont.yield(.toolCallPiece(g))
                        }
                        switch read.status {
                        case .notFound: throw BridgeError.interrupted
                        case .failed(let m): cont.yield(.error(m)); cont.finish(); return
                        case .running(let text):
                            if text.hasPrefix(shown), text.count > shown.count { cont.yield(.delta(String(text.dropFirst(shown.count)))); shown = text }
                        case .done(let text, let calls):
                            if text.hasPrefix(shown), text.count > shown.count { cont.yield(.delta(String(text.dropFirst(shown.count)))) }
                            if !calls.isEmpty { cont.yield(.toolCalls(calls)) }
                            cont.yield(.done); cont.finish(); return
                        }
                        try await Task.sleep(nanoseconds: UInt64(NativeRelay.jobPollEvery * 1_000_000_000))
                    }
                } catch { cont.finish(throwing: Self.mapError(error)) }
            }
            cont.onTermination = { _ in t.cancel() }
        }
    }

    /// With the app on the relay (NativeRelay): the bridge's answer through it (403 here for a call that may not go),
    /// else nil and the caller goes to the bridge's address. Throws unreachable when the relay did not answer.
    func relayed(_ req: URLRequest) async throws -> PhoneLink.RpcAnswer? {
        // An AI company (a pasted key) is never reached through the relay: its request carries the key.
        guard !direct, config.provider == nil, let via = await NativeRelay.shared.via(for: config) else { return nil }
        let call = relayCall(req)
        if let why = NativeRelay.refusal(call) { return NativeRelay.refused(why) }
        guard let a = await via(call) else { throw BridgeError.unreachable }
        return a
    }
}
