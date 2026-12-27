import Foundation
import ImageIO
import UniformTypeIdentifiers
import os

/// One call from the app's bundled board (docs/plans/2026-12-11-native-shell.md, step 2, "The message format"): the page
/// has no network, so each bridge call is a `nrBridge` message, `{v: 1, id, method, path, want, body, bodyType,
/// bodyBase64}`. A JSON body is its text; a picture is base64.
public struct BoardRequest: Sendable, Equatable {
    public var id: String
    public var method: String
    public var path: String
    /// "json" or "bytes" (a picture's bytes, answered base64).
    public var want: String
    public var body: String?
    public var bodyType: String?
    public var bodyBase64: Bool

    public init(id: String, method: String, path: String, want: String = "json", body: String? = nil, bodyType: String? = nil, bodyBase64: Bool = false) {
        self.id = id; self.method = method; self.path = path; self.want = want; self.body = body; self.bodyType = bodyType; self.bodyBase64 = bodyBase64
    }

    /// The message as WebKit hands it over (a dictionary of strings, numbers and NSNull); nil when it is not this shape (v 1,
    /// every field of its type), and the page's promise is then rejected.
    public init?(message: Any) {
        guard let m = message as? [String: Any],
              let v = m["v"] as? NSNumber, v.intValue == 1, CFGetTypeID(v) != CFBooleanGetTypeID(),
              let id = m["id"] as? String, let method = m["method"] as? String, let path = m["path"] as? String,
              let want = m["want"] as? String else { return nil }
        func optString(_ k: String) -> String?? {
            switch m[k] {
            case nil, is NSNull: return .some(nil)
            case let s as String: return .some(s)
            default: return nil
            }
        }
        guard let body = optString("body"), let bodyType = optString("bodyType") else { return nil }
        let b64: Bool
        switch m["bodyBase64"] {
        case nil, is NSNull: b64 = false
        case let n as NSNumber where CFGetTypeID(n) == CFBooleanGetTypeID(): b64 = n.boolValue
        case let b as Bool: b64 = b
        default: return nil
        }
        self.init(id: id, method: method, path: path, want: want, body: body, bodyType: bodyType, bodyBase64: b64)
    }
}

/// The relay's answer: `{id, status, type, body, base64}`. Status 0: the bridge was not reached (down, timed out,
/// cancelled). A relay refusal is 403 with `{"error":{"message":…,"code":"app-board"}}`.
public struct BoardReply: Sendable, Equatable {
    public var id: String
    public var status: Int
    public var type: String
    public var body: String
    public var base64: Bool

    public init(id: String, status: Int, type: String = "", body: String = "", base64: Bool = false) {
        self.id = id; self.status = status; self.type = type; self.body = body; self.base64 = base64
    }

    /// What the reply handler hands back to the page.
    public var message: [String: Any] { ["id": id, "status": status, "type": type, "body": body, "base64": base64] }

    static func refused(_ id: String, _ why: String) -> BoardReply {
        let o: [String: Any] = ["error": ["message": why, "code": "app-board"]]
        let text = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return BoardReply(id: id, status: 403, type: "application/json", body: text)
    }
}

/// The native side of the bundled board's transport (step 2, "The native side"; D2, D3, SEC-3). Every call is checked
/// against the app's board route list (the Swift copy of bridge/board.mjs APP_BOARD_ROUTES and BOARD_ID_ROUTES, held to
/// it by tests/fixtures/parity/app-board-routes.json) before anything leaves the device; a decision is never sent and
/// `decideUrl` is never used. What passes goes to `config.baseURL` (its `/claude` prefix kept) with the app's own headers
/// (x-nr-app, x-nr-device, the token when Settings hold one) plus `x-nr-board: app`, on an ephemeral session that keeps no
/// cookies or cache and follows no redirect (so the token never follows one). The bridge narrows the bodies itself.
public final class BoardRelay: Sendable {
    public static let header = "x-nr-board"
    public static let headerValue = "app"
    /// The bridge's BOARD_BODY_MAX and BOARD_SHOT_MAX (it checks again).
    public static let jsonBodyMax = 64 * 1024
    public static let pictureMax = 10 * 1024 * 1024
    /// Story #277: a file from Files (POST /v1/file), as the bridge takes it (bridge/files.mjs FILE_MAX, FILE_TYPE).
    public static let fileMax = 10 * 1024 * 1024, fileType = "application/octet-stream"
    /// 15 s for JSON, 60 s for a picture either way; the page keeps its own 75 s guard.
    public static let jsonTimeout: TimeInterval = 15
    public static let pictureTimeout: TimeInterval = 60

    /// bridge/board.mjs APP_BOARD_ROUTES, written out (BOARD_ROUTES without GET /v1/board/notices, plus POST /v1/pacing). Exact strings: a
    /// trailing slash, another case or a line break matches nothing.
    static let routes: Set<String> = [
        "GET /v1/agents", "GET /v1/todos", "GET /v1/todos/graph", "GET /v1/changes", "GET /v1/jira", "GET /v1/stories", "GET /v1/status", "GET /v1/board/thread",
        "POST /v1/terminal", "POST /v1/inbox/react", "POST /v1/shot", "POST /v1/file", "POST /v1/todos/seen", "POST /v1/todos/later", "GET /v1/bridge/settings", "GET /v1/watchers", "GET /v1/processes", "GET /v1/addons", "GET /v1/tokens",
        "GET /v1/board/search", // story #326: search everything
        "POST /v1/installs", // to-do #3300: when new versions go on, and Install
        "POST /v1/board/tabs", "POST /v1/board/dismissed", "POST /v1/board/seen", // to-do #2424: the chat seen (the icon's unread badge)
        "POST /v1/board/star", "GET /v1/board/stars", // story #212: star a chat message; the Starred list
        "GET /v1/board/pictures", // story #592: every picture of the chat, paged
        "GET /v1/board/transcript", // story #152: Save transcript
        "GET /v1/diff", // story #322: Changes on a Work or MRs row
        "POST /v1/session/compact", // to-do #516, #1492: Compact
        "POST /v1/session/clear", "POST /v1/session/restart", // to-do #1834: Clear and Restart; the bridge takes them from a paired device only, as Compact
        "POST /v1/pacing", // to-do #2489: the usage popover's Pacing; the bridge takes it from a paired device only
        "POST /v1/stories/order", "POST /v1/todos/order", // to-do #2494: moving a story or a to-do on the Plan; the bridge takes them from a paired device only
    ]
    /// bridge/board.mjs BOARD_ID_ROUTES, all nine, matched against the whole string (`\A…\z`: NSRegularExpression's `$`
    /// also matches before a last line break), ASCII classes only (ICU's `\w` and `\d` take every script's letters and
    /// digits; JavaScript's do not), case-sensitive (SEC-3).
    static let idRoutes: [(method: String, re: NSRegularExpression)] = [
        ("POST", #"\A/v1/todos/[1-9][0-9]{0,8}/action\z"#),
        ("POST", #"\A/v1/asks/[A-Za-z0-9_-]{8,64}\z"#),
        ("GET", #"\A/v1/images/img_[a-z0-9]{6,40}\z"#),
        ("POST", #"\A/v1/agents/([A-Za-z0-9_.:-]{1,64})/wrong\z"#),
        ("POST", #"\A/v1/agents/([A-Za-z0-9_.:-]{1,64})/react\z"#),
        ("GET", #"\A/v1/agents/([A-Za-z0-9_.:-]{1,64})/output\z"#), // story #306: Show output on an agent row
        ("POST", #"\A/v1/processes/[A-Za-z0-9_.-]{1,100}/stop\z"#), // story #569: Stop on a row of the Processes list
        ("GET", #"\A/v1/watchers/[a-z0-9][a-z0-9_-]{0,39}\z"#),
        ("POST", #"\A/v1/watchers/own-[a-z0-9][a-z0-9-]{0,35}\z"#), // story #432: your own watcher on or off (the bridge takes only {on} from the app)
        ("GET", #"\A/v1/shots/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z(-[1-9][0-9]?)?\.(png|jpg)\z"#),
    ].map { ($0.0, try! NSRegularExpression(pattern: $0.1)) }
    /// A query's characters: cursors, limits and times (`since=AbC_dEf-123`, `finished=1&limit=50&before=…`). No `?`, `#`,
    /// space, `<`, `/` or line break.
    static let queryRe = try! NSRegularExpression(pattern: #"\A[A-Za-z0-9._~%&=+:,-]*\z"#)

    private static func whole(_ re: NSRegularExpression, _ s: String) -> NSTextCheckingResult? {
        let ns = s as NSString
        return re.firstMatch(in: s, options: [.anchored], range: NSRange(location: 0, length: ns.length))
    }

    /// The bridge's appBoardRouteOk, plus SEC-3's one extra: an agent id that is exactly `.` or `..` (the bridge's URL
    /// parser would fold it away, so it would reach another path there).
    public static func routeOk(method: String, pathname: String) -> Bool {
        if routes.contains(method + " " + pathname) { return true }
        for (m, re) in idRoutes where m == method {
            guard let hit = whole(re, pathname) else { continue }
            if hit.numberOfRanges > 1, hit.range(at: 1).location != NSNotFound {
                let id = (pathname as NSString).substring(with: hit.range(at: 1))
                if id == "." || id == ".." { return false }
            }
            return true
        }
        return false
    }

    /// Why the relay will not send this call, or nil when it may. Pure: nothing is sent either way.
    public static func refusal(method: String, path: String, body: String?, bodyType: String?,
                               want: String = "json", bodyBase64: Bool = false) -> String? {
        guard method == "GET" || method == "POST" else { return "the app's board only reads (GET) and sends (POST)" }
        guard path.hasPrefix("/"), !path.contains("#") else { return "the app's board may not do this" }
        let parts = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let pathname = String(parts[0])
        if parts.count > 1, whole(queryRe, String(parts[1])) == nil { return "the app's board may not do this" }
        guard routeOk(method: method, pathname: pathname) else { return "the app's board may not do this" }

        let picture = pathname.hasPrefix("/v1/images/") || pathname.hasPrefix("/v1/shots/")
        switch want {
        case "json": break
        case "bytes": guard picture else { return "only a picture is fetched as bytes" }
        default: return "the app's board may not do this"
        }

        if method == "GET" {
            guard body == nil, bodyType == nil, !bodyBase64 else { return "a read carries no body" }
            return nil
        }
        if pathname == "/v1/shot" {
            guard let body, bodyBase64, bodyType == "image/png" || bodyType == "image/jpeg" else { return "a picture is a PNG or a JPEG, base64" }
            guard let bytes = Data(base64Encoded: body) else { return "a picture is a PNG or a JPEG, base64" }
            guard bytes.count <= pictureMax else { return "a picture is at most 10 MB" }
            return nil
        }
        if pathname == "/v1/file" {   // story #277: any file from Files, its bytes base64 (bridge/files.mjs)
            guard let body, bodyBase64, bodyType == fileType, let bytes = Data(base64Encoded: body), !bytes.isEmpty else { return "a file is its bytes, base64, as \(fileType)" }
            guard bytes.count <= fileMax else { return "too big: a file is at most 10 MB" }
            return nil
        }
        if let body {
            guard bodyType == "application/json", !bodyBase64 else { return "the app's board sends JSON" }
            guard body.utf8.count <= jsonBodyMax else { return "a board message is at most 64 KB" }
        } else if bodyType != nil || bodyBase64 {
            return "the app's board sends JSON"
        }
        if pathname.hasPrefix("/v1/asks/") {
            // An answer to a question card. Allow / Deny never goes through the board: only the native cards decide.
            guard let body, let o = (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any] else {
                return "an answer is a JSON object"
            }
            if o["decision"] != nil { return "the app's board never decides a card" }
        }
        return nil
    }

    public static func refusal(_ r: BoardRequest) -> String? {
        refusal(method: r.method, path: r.path, body: r.body, bodyType: r.bodyType, want: r.want, bodyBase64: r.bodyBase64)
    }

    /// The address a checked path goes to: the base URL (its `/claude` prefix kept, trailing slashes dropped) and the path
    /// appended as text, never re-encoded, so an agent id's `:` stays a `:`. nil when that does not parse (nothing is sent).
    static func url(base: URL, path: String) -> URL? {
        var s = base.absoluteString
        while s.hasSuffix("/") { s.removeLast() }
        guard let u = URL(string: s + path), u.absoluteString == s + path else { return nil }
        return u
    }

    private static let log = Logger(subsystem: "BridgeChat", category: "board-relay")
    private let config: @Sendable () -> BridgeConfig
    private let session: URLSession
    /// The second transport (docs/phone-approvals.md, "The app over the relay"): a checked call goes through the phone
    /// relay instead of to the bridge's address. It answers nil when the app is not set to use the relay (then the call
    /// goes to `config.baseURL` as always). The bridge checks the same route list again (bridge/phonerelay.mjs rpcCheck).
    /// It gets the checked call whole: a picture (`bodyBase64`) goes in pieces, shrunk first by `relayPicture`.
    public typealias ViaRelay = @Sendable (_ r: BoardRequest) async -> PhoneLink.RpcAnswer??
    private let viaRelay: ViaRelay?

    /// `config` is read at each call, so a token or address changed in Settings applies to the next one.
    public init(config: @escaping @Sendable () -> BridgeConfig, viaRelay: ViaRelay? = nil) {
        self.config = config
        self.viaRelay = viaRelay
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCredentialStorage = nil
        c.waitsForConnectivity = false
        c.timeoutIntervalForResource = Self.pictureTimeout
        session = URLSession(configuration: c, delegate: NoRedirects(), delegateQueue: nil)
    }

    /// The request that would be sent for a call the relay passes (nil when it refuses, or the address does not parse).
    func urlRequest(_ r: BoardRequest) -> URLRequest? {
        guard Self.refusal(r) == nil else { return nil }
        let cfg = config()
        guard let u = Self.url(base: cfg.baseURL, path: r.path) else { return nil }
        let picture = r.bodyBase64 || r.want == "bytes"
        let data: Data? = r.body.flatMap { r.bodyBase64 ? Data(base64Encoded: $0) : Data($0.utf8) }
        var q = BridgeClient(config: cfg).request(r.method, r.path, body: data,
                                                  timeout: picture ? Self.pictureTimeout : Self.jsonTimeout,
                                                  contentType: r.bodyType ?? "application/json")
        q.url = u
        q.setValue(Self.headerValue, forHTTPHeaderField: Self.header)
        q.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        q.httpShouldHandleCookies = false
        return q
    }

    /// Checks the call, sends it if it may go, and answers the page. Never throws: unreachable is status 0. The answer to
    /// "he read the chat" also carries the icon's number (to-do #3120).
    public func send(_ r: BoardRequest) async -> BoardReply {
        guard r.method == "POST", r.path == "/v1/board/seen" else { return await sent(r) }
        let who = await BridgePush.shared.liveProfile
        let a = await sent(r)
        await BridgePush.shared.chatRead(status: a.status, body: a.body, asked: who)
        return a
    }

    private func sent(_ r: BoardRequest) async -> BoardReply {
        if let why = Self.refusal(r) {
            Self.log.notice("app board call refused \(r.id, privacy: .public) \(r.method, privacy: .public) \(r.path, privacy: .public): \(why, privacy: .public)")
            return .refused(r.id, why)
        }
        if let viaRelay, let answer = await viaRelay(Self.relayRequest(r)) { return Self.reply(r, answer) }
        guard let q = urlRequest(r) else {
            Self.log.notice("app board call refused \(r.id, privacy: .public): the address does not parse")
            return .refused(r.id, "the app's board may not do this")
        }
        let auto = viaRelay != nil && NativeRelay.shared.isAuto, cfg = config()
        do {
            let (data, resp) = try await session.data(for: q)
            guard let http = resp as? HTTPURLResponse else { return BoardReply(id: r.id, status: 0) }
            if auto { NativeRelay.shared.road.directWorked(cfg) }
            let type = http.value(forHTTPHeaderField: "Content-Type") ?? ""
            if r.want == "bytes", http.statusCode == 200 {
                return BoardReply(id: r.id, status: 200, type: type, body: data.base64EncodedString(), base64: true)
            }
            return BoardReply(id: r.id, status: http.statusCode, type: type, body: String(decoding: data, as: UTF8.self))
        } catch {
            // to-do #477: the address did not answer on this network: the next calls take the relay, and a read goes
            // again through it at once (a send is the page's to check, as on any dropped call)
            guard auto, BridgeClient.mapError(error) as? BridgeError == .unreachable else { return BoardReply(id: r.id, status: 0) }
            NativeRelay.shared.road.directFailed(cfg)
            if r.method == "GET", let viaRelay, let answer = await viaRelay(Self.relayRequest(r)) { return Self.reply(r, answer) }
            return BoardReply(id: r.id, status: 0)
        }
    }

    /// The relay's answer to the page (nil: the relay did not answer, status 0).
    static func reply(_ r: BoardRequest, _ answer: PhoneLink.RpcAnswer?) -> BoardReply {
        guard let a = answer else { return BoardReply(id: r.id, status: 0) }
        if r.want == "bytes", a.status == 200 { return BoardReply(id: r.id, status: 200, type: a.type, body: a.body.base64EncodedString(), base64: true) }
        return BoardReply(id: r.id, status: a.status, type: a.type, body: String(decoding: a.body, as: UTF8.self))
    }
}

extension BoardRelay {
    /// The call as it goes through the relay (to-do #321): a picture the board shows (a GET of /v1/shots/… or
    /// /v1/images/… as bytes, with no query of its own) asks for the bridge's thumbnail, `?thumb=1` (a JPEG at most 1024
    /// on the long edge), since every 1.8 KB through the relay is one relay message. Anything else goes as it is.
    public static func relayRequest(_ r: BoardRequest) -> BoardRequest {
        guard r.method == "GET", r.want == "bytes", !r.path.contains("?"),
              r.path.hasPrefix("/v1/shots/") || r.path.hasPrefix("/v1/images/") else { return r }
        var t = r
        t.path += "?thumb=1"
        return t
    }

    /// A board upload (`bodyBase64`) as it goes through the relay: a picture shrunk to fit (relayPicture); a file (story
    /// #277, POST /v1/file) as it is, never shrunk, so one over the bridge's relay cap (PhoneRelay.rpcUploadMax) is
    /// refused here with its reason and nothing is sent. Either the bytes and their type, or the refusal.
    public static func relayUpload(_ r: BoardRequest) -> (data: Data, type: String)? {
        guard let raw = r.body.flatMap({ Data(base64Encoded: $0) }) else { return nil }
        if r.path == "/v1/file" || r.path.hasPrefix("/v1/file?") {
            return raw.count <= PhoneRelay.rpcUploadMax ? (raw, fileType) : nil
        }
        return relayPicture(raw)
    }
    /// Why relayUpload gave nothing, as the page shows it.
    public static func relayUploadRefusal(_ r: BoardRequest) -> String {
        r.path == "/v1/file" || r.path.hasPrefix("/v1/file?") ? "too big to send through the relay (at most 1 MB)" : "that picture is too big to send through the relay"
    }

    /// The most a picture is through the relay: the bridge takes up to 1 MB (bridge/phonerelay.mjs RPC_UPLOAD_MAX), and
    /// every 1.8 KB is one relay message (at most 10 a second on the relay), so a picture is kept well under that.
    public static let relayPictureMax = 400 * 1024

    /// A picture as it goes through the relay: as it is when it is a PNG or a JPEG of at most `max` bytes, else drawn
    /// again as a JPEG (its orientation applied), smaller at each try until it fits. nil when it cannot be read or never fits.
    public static func relayPicture(_ d: Data, max: Int = relayPictureMax) -> (data: Data, type: String)? {
        let png = d.starts(with: [0x89, 0x50]), jpg = d.starts(with: [0xFF, 0xD8])
        if d.count <= max, png || jpg { return (d, png ? "image/png" : "image/jpeg") }
        guard let src = CGImageSourceCreateWithData(d as CFData, nil), CGImageSourceGetCount(src) > 0 else { return nil }
        for (side, q) in [(2048, 0.8), (1600, 0.7), (1280, 0.6), (1024, 0.55), (800, 0.5), (600, 0.5)] {
            let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                         kCGImageSourceThumbnailMaxPixelSize: side]
            guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
            let out = NSMutableData()
            guard let dst = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(dst, img, [kCGImageDestinationLossyCompressionQuality: q] as CFDictionary)
            guard CGImageDestinationFinalize(dst) else { return nil }
            if out.length <= max { return (out as Data, "image/jpeg") }
        }
        return nil
    }
}

/// Refuses every redirect: the 3xx itself is the answer, and the token never goes to another address.
private final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}
