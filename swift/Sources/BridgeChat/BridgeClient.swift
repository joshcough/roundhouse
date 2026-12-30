import Foundation
#if os(macOS)
import SystemConfiguration
#endif

/// This install's id for the bridge (#1189): made once, kept in UserDefaults.standard, sent as `x-nr-device` on every request. The
/// bridge echoes it on a Worker message it hands to a song's chat, and `ChatForwards.isMine` runs only the ones this device sent —
/// every device of an app polls the same inbox. A reinstall makes a new id: hand-offs from before it are then not this device's.
public enum BridgeDevice {
    static let key = "BridgeChat.deviceId"
    public static let id: String = {
        if let s = UserDefaults.standard.string(forKey: key), !s.isEmpty, s.count <= 64 { return s }
        let s = "n" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(20)
        UserDefaults.standard.set(s, forKey: key)
        return s
    }()

    /// What this device is, "iPad", "iPhone" or "Mac" (to-do #3047), whatever its owner called it: sent as `x-nr-device-kind`
    /// on every request to the bridge, and as `deviceKind` in the relay's pairing and sends, so a message says where it came
    /// from. From the hardware's own model, not the window's idiom (an iPhone app on an iPad is on an iPad). nil: not one of them.
    public static let kind: String? = {
        #if os(macOS)
        return "Mac"
        #else
        #if targetEnvironment(simulator)
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? ""
        #else
        var u = utsname()
        uname(&u)
        let model = withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        #endif
        return kind(model: model, onMac: ProcessInfo.processInfo.isiOSAppOnMac || ProcessInfo.processInfo.isMacCatalystApp)
        #endif
    }()
    static let kindHeader = "x-nr-device-kind"
    static func kind(model: String, onMac: Bool) -> String? {
        onMac ? "Mac" : model.hasPrefix("iPad") ? "iPad" : model.hasPrefix("iPhone") ? "iPhone" : nil
    }

    /// This device's own name (story #625), so a message says which of two Macs or phones it came from: on a Mac the name in
    /// System Settings, else the host name (iOS keeps the name its owner gave out of `UIDevice.name`). nil: it has none to say.
    public static let name: String? = {
        #if os(macOS)
        if let s = SCDynamicStoreCopyComputerName(nil, nil) as String?, let n = ownName(s) { return n }
        #endif
        var buf = [CChar](repeating: 0, count: 256)
        if gethostname(&buf, buf.count - 1) == 0, let n = ownName(String(cString: buf)) { return n }
        return ownName(ProcessInfo.processInfo.hostName)
    }()
    /// "localhost" and an address name no device.
    static func ownName(_ s: String) -> String? {
        let n = s.trimmingCharacters(in: .whitespacesAndNewlines)
        let v4 = n.contains(".") && n.allSatisfy { $0.isNumber || $0 == "." }, v6 = n.contains("::") || n.filter { $0 == ":" }.count > 2
        if n.isEmpty || n.lowercased().hasPrefix("localhost") || v4 || v6 { return nil }
        return String(n.prefix(60))
    }
}

/// The app as its icon names it, a test version too ("Tune Lab Dev"), and its version "1.2 (34)" (story #625): sent with
/// a chat message, so it says where it was written and a bug report names its version. An app extension is its app.
public enum BridgeApp {
    public static let name: String? = name(bundle)
    public static let version: String? = version(bundle)

    static let bundle: Bundle = {
        let b = Bundle.main
        guard b.bundleURL.pathExtension == "appex" else { return b }
        var u = b.bundleURL
        while u.pathExtension != "app", u.pathComponents.count > 1 { u.deleteLastPathComponent() }
        return Bundle(url: u) ?? b
    }()
    static func name(_ b: Bundle) -> String? {
        for k in ["CFBundleDisplayName", "CFBundleName"] {
            if let s = b.object(forInfoDictionaryKey: k) as? String, !s.trimmingCharacters(in: .whitespaces).isEmpty { return String(s.prefix(40)) }
        }
        return nil
    }
    static func version(_ b: Bundle) -> String? {
        version(short: b.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, build: b.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
    }
    static func version(short: String?, build: String?) -> String? {
        guard let short, !short.isEmpty else { return build.flatMap { $0.isEmpty ? nil : $0 } }
        guard let build, !build.isEmpty, build != short else { return short }
        return "\(short) (\(build))"
    }
}

/// What a chat message says of where it was written: with POST /v1/terminal alone, the direct road's headers (percent-encoded:
/// a name may hold any letter) and the relay's sealed fields. A device's name goes to its owner's bridge and nowhere else.
enum MessageOrigin {
    static let path = "/v1/terminal"
    static func isMessage(_ method: String, _ path: String) -> Bool { method == "POST" && path == Self.path }
    static func fields(app: String? = BridgeApp.name, version: String? = BridgeApp.version, device: String? = BridgeDevice.name) -> [String: String] {
        ["appName": app, "appVersion": version, "deviceName": device].compactMapValues { $0 }
    }
    static let headers = ["appName": "x-nr-app-name", "appVersion": "x-nr-app-version", "deviceName": "x-nr-device-name"]
    static func headerValue(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")) ?? "" }
}

public final class BridgeClient: Sendable {
    public let config: BridgeConfig
    let transport: ChatTransport
    /// Always this config's own address, never the phone relay the live profile may be on (to-do #329: a call to another
    /// profile's bridge, such as Allow from its notification or its push registration).
    public let direct: Bool

    public init(config: BridgeConfig, transport: ChatTransport = URLSessionTransport(), direct: Bool = false) {
        self.config = config
        self.transport = transport
        self.direct = direct
    }

    // MARK: requests

    func url(_ path: String) -> URL {
        if config.provider != nil { return AIProvider.apiURL(config.baseURL, path) }
        var s = config.baseURL.absoluteString
        while s.hasSuffix("/") { s.removeLast() }
        return URL(string: s + path) ?? config.baseURL
    }

    /// A request to this bridge with the app's headers. Public, with `exchange`, `mapError` and `message`, for an app's own
    /// routes (an app's own uploads): an exchange goes through the relay when the app is on it, as BridgeChat's own calls do.
    public func request(_ method: String, _ path: String, body: Data? = nil, job: String? = nil,
                 timeout: TimeInterval? = nil, contentType: String = "application/json") -> URLRequest {
        var r = URLRequest(url: url(path))
        r.httpMethod = method
        r.httpBody = body
        if body != nil { r.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        if let p = config.provider {
            // An AI company (a pasted key, the direct road): its own auth only. No x-nr-* header (the chat's name and this
            // device's id are the bridge's business) and no app key (that proves a tap to the bridge, nobody else).
            if let t = config.token, !t.isEmpty {
                if p.wire == .anthropic { r.setValue(t, forHTTPHeaderField: "x-api-key"); r.setValue(AnthropicWire.version, forHTTPHeaderField: "anthropic-version") }
                else { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
            }
            if let timeout { r.timeoutInterval = timeout }
            return r
        }
        r.setValue(config.sessionKey, forHTTPHeaderField: "x-nr-song")
        r.setValue(config.appId, forHTTPHeaderField: "x-nr-app")
        r.setValue(BridgeDevice.id, forHTTPHeaderField: "x-nr-device")   // this install's own id: a Worker message handed to a song chat (#1189) runs on the device that sent it, alone
        if let k = BridgeDevice.kind { r.setValue(k, forHTTPHeaderField: BridgeDevice.kindHeader) }   // iPad, iPhone or Mac: the device's name need not say it (#3047)
        if MessageOrigin.isMessage(method, path) {   // story #625; an older bridge does not read them
            for (k, v) in MessageOrigin.fields() { if let h = MessageOrigin.headers[k] { r.setValue(MessageOrigin.headerValue(v), forHTTPHeaderField: h) } }
        }
        if let k = BridgeAppKey.key(for: config.baseURL) { r.setValue(k, forHTTPHeaderField: BridgeAppKey.header) }   // this app's own proof that a tap is his (bridge/actor.mjs; AppKey.swift)
        if let job { r.setValue(job, forHTTPHeaderField: "x-nr-job") }
        if let t = config.token, !t.isEmpty { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        if let timeout { r.timeoutInterval = timeout }
        return r
    }

    /// The chat-completions body. The system message goes first.
    public func body(system: String, messages: [JSONValue], tools: [ToolSpec]) -> JSONValue {
        var o: [String: JSONValue] = ["model": .string(config.model), "stream": .bool(true),
                                      "messages": .array([.object(["role": .string("system"), "content": .string(system)])] + messages),
                                      "tools": .array(tools.map(\.wire))]
        if provider == nil, let e = config.effort { o["effort"] = .string(e.rawValue) }
        return .object(o)
    }

    /// A request that ended because its task was cancelled (the view went away), however it surfaced: never "unreachable".
    public static func isCancellation(_ e: Error) -> Bool {
        if e is CancellationError { return true }
        if let u = e as? URLError, u.code == .cancelled { return true }
        let n = e as NSError
        return n.domain == NSURLErrorDomain && n.code == NSURLErrorCancelled
    }

    public static func mapError(_ e: Error) -> Error {
        if e is CancellationError || e is BridgeError { return e }
        if let u = e as? URLError {
            if u.code == .cancelled { return CancellationError() }
            if u.code == .timedOut { return BridgeError.timeout }
            // A socket iOS closed behind the app's back (backgrounded mid-reply) is a drop, not an unreachable Mac.
            if u.code == .networkConnectionLost { return BridgeError.interrupted }
        }
        return BridgeError.unreachable
    }

    /// One whole (non-stream) exchange: status and the body text.
    public func exchange(_ req: URLRequest) async throws -> (Int, String) {
        if let a = try await relayed(req) { return (a.status, String(decoding: a.body, as: UTF8.self)) }   // the app on the phone relay (NativeRelay); never for an AI company
        if provider != nil { return try await providerExchange(req) }
        do {
            let (status, lines) = try await transport.send(req)
            var out: [String] = []
            for try await l in lines { out.append(l) }
            directAnswered()
            return (status, out.joined(separator: "\n"))
        } catch {
            let e = Self.mapError(error)
            // to-do #477: the address did not answer on this network: the next calls take the relay, and a read (or a
            // chat turn, keyed by its job) goes again through it at once; any other send is its caller's to check
            if directDropped(e), Self.resendable(req), let a = try await relayed(req) { return (a.status, String(decoding: a.body, as: UTF8.self)) }
            throw e
        }
    }

    /// The AI company this client talks to (a pasted key), nil for the bridge or a server of the person's own.
    public var provider: AIProvider? { config.provider }

    /// The direct road to an AI company: never the relay, never the auto road (no probe, no road state). Only its model list
    /// goes out here: the company has none of the bridge's routes (inbox, status, push, terminal, an app's own uploads), so
    /// each answers 404 on this device without a request and every caller's "no such route" handling runs as usual.
    private func providerExchange(_ req: URLRequest) async throws -> (Int, String) {
        guard req.httpMethod ?? "GET" == "GET", req.url?.path.hasSuffix("/models") == true else { return (404, "") }
        do {
            let (status, lines) = try await transport.send(req)
            var out: [String] = []
            for try await l in lines { out.append(l) }
            return (status, out.joined(separator: "\n"))
        } catch { throw Self.mapError(error) }
    }

    /// An auto road (to-do #477) is told the address answered.
    func directAnswered() {
        if !direct, NativeRelay.shared.isAuto { NativeRelay.shared.road.directWorked(config) }
    }
    /// An auto road is told the address did not answer (a network failure, not his Stop); true when it was. A time-out
    /// may be a slow Mac, not a dead address: the address is probed again behind it instead.
    func directDropped(_ e: Error) -> Bool {
        guard !direct, NativeRelay.shared.isAuto, let b = e as? BridgeError else { return false }
        if b == .timeout { NativeRelay.shared.road.reset(); return false }
        guard b == .unreachable else { return false }
        NativeRelay.shared.road.directFailed(config)
        return true
    }
    /// A call that may be sent twice: a read, or a chat turn (the bridge keys it by its x-nr-job, so a second send is the same turn).
    static func resendable(_ req: URLRequest) -> Bool {
        let m = req.httpMethod ?? "GET"
        if m == "GET" { return true }
        return m == "POST" && req.url?.path.hasSuffix(NativeRelay.chatPath) == true && req.value(forHTTPHeaderField: "x-nr-job") != nil
    }

    /// POST /v1/apns/register: hand the bridge this device's push token. `ok` when it took it; `push` is the bridge's
    /// own answer to "is push set up on the Mac" (nil when the reply did not say).
    public func registerPush(_ body: Data) async throws -> (ok: Bool, push: Bool?) {
        let (status, text) = try await exchange(request("POST", "/v1/apns/register", body: body, timeout: 15))
        guard status == 200 else { return (false, nil) }
        return (true, JSONValue.parse(text)?["push"]?.bool)
    }

    public static func message(_ text: String) -> String? {
        JSONValue.parse(text)?["error"]?["message"]?.string
    }
    /// The error's code word (to-do #195: every bridge error carries one; "already-open", "bad-reply", "slow-down", …).
    /// Switch on this, never on the message's words.
    public static func errorCode(_ text: String) -> String? {
        JSONValue.parse(text)?["error"]?["code"]?.string
    }

    // MARK: streaming chat

    /// POST /v1/chat/completions. Throws before the first event on a non-200; ends with `.done`.
    /// A stream that ends without [DONE] throws `.interrupted`.
    public func stream(body: JSONValue, job: String) -> AsyncThrowingStream<BridgeEvent, Error> {
        if let p = provider { return providerStream(body: body, provider: p) }   // the direct road: before any relay or road check
        let data = (try? JSONEncoder().encode(body)) ?? Data()
        let req = request("POST", "/v1/chat/completions", body: data, job: job)
        if !direct, NativeRelay.shared.isAuto { return autoStream(req, job: job) }   // to-do #477: the address, else the relay
        if !direct, NativeRelay.shared.isOn { return relayStream(req, job: job) }   // the app on the phone relay: no stream there (to-do #349)
        return directStream(req)
    }

    /// The auto road's chat turn (to-do #477): the relay's job reads when the address does not answer on this network,
    /// else the address's stream; an address that fails before its first event hands the turn to the relay (the same
    /// job, so never two turns).
    func autoStream(_ req: URLRequest, job: String) -> AsyncThrowingStream<BridgeEvent, Error> {
        AsyncThrowingStream { cont in
            let t = Task {
                let relay = await NativeRelay.shared.via(for: self.config) != nil
                var any = false
                do {
                    for try await e in relay ? self.relayStream(req, job: job) : self.directStream(req) { any = true; cont.yield(e) }
                    cont.finish()
                } catch {
                    guard !relay, !any, self.directDropped(error) else { cont.finish(throwing: error); return }
                    do {
                        for try await e in self.relayStream(req, job: job) { cont.yield(e) }
                        cont.finish()
                    } catch { cont.finish(throwing: error) }
                }
            }
            cont.onTermination = { _ in t.cancel() }
        }
    }

    /// The chat turn's stream from the bridge's address.
    func directStream(_ req: URLRequest) -> AsyncThrowingStream<BridgeEvent, Error> {
        let transport = self.transport
        return AsyncThrowingStream { cont in
            let t = Task {
                do {
                    let (status, lines) = try await transport.send(req)
                    self.directAnswered()
                    if status != 200 {
                        var text: [String] = []
                        for try await l in lines { text.append(l) }
                        throw BridgeError.http(status, Self.message(text.joined(separator: "\n")))
                    }
                    var parser = SSEParser()
                    for try await l in lines {
                        for e in parser.feed(l) { cont.yield(e) }
                        if parser.finished { break }
                    }
                    if parser.finished { cont.finish() } else { cont.finish(throwing: BridgeError.interrupted) }
                } catch { cont.finish(throwing: Self.mapError(error)) }
            }
            cont.onTermination = { _ in t.cancel() }
        }
    }

    /// A chat turn straight to an AI company. Anthropic speaks Messages (`AnthropicWire`), the others chat-completions under
    /// their own path. No model yet: the company's preferred one from its own list.
    func providerStream(body: JSONValue, provider p: AIProvider) -> AsyncThrowingStream<BridgeEvent, Error> {
        let transport = self.transport
        return AsyncThrowingStream { cont in
            let t = Task {
                do {
                    var b = body
                    if (b["model"]?.string ?? "").isEmpty {
                        var o = b.object ?? [:]; o["model"] = .string(p.pick(try await self.models(), saved: nil)); b = .object(o)
                    }
                    let anthropic = p.wire == .anthropic
                    let wire = anthropic ? AnthropicWire.body(fromOpenAI: b) : AnthropicWire.strip(b)
                    let data = (try? JSONEncoder().encode(wire)) ?? Data()
                    let req = self.request("POST", anthropic ? "/v1/messages" : "/v1/chat/completions", body: data)
                    let (status, lines) = try await transport.send(req)
                    if status != 200 {
                        var text: [String] = []
                        for try await l in lines { text.append(l) }
                        throw BridgeError.http(status, Self.message(text.joined(separator: "\n")))
                    }
                    if anthropic {
                        var parser = AnthropicSSEParser()
                        for try await l in lines {
                            for e in parser.feed(l) { cont.yield(e) }
                            if parser.finished { break }
                        }
                        if parser.finished { cont.finish() } else { cont.finish(throwing: BridgeError.interrupted) }
                    } else {
                        var parser = SSEParser()
                        for try await l in lines {
                            for e in parser.feed(l) { cont.yield(e) }
                            if parser.finished { break }
                        }
                        if parser.finished { cont.finish() } else { cont.finish(throwing: BridgeError.interrupted) }
                    }
                } catch { cont.finish(throwing: Self.mapError(error)) }
            }
            cont.onTermination = { _ in t.cancel() }
        }
    }

    // MARK: jobs

    public func job(_ id: String) async throws -> JobStatus {
        if provider != nil { return .notFound }   // an AI company keeps no jobs
        let (status, text) = try await exchange(request("GET", "/v1/jobs/\(id)", timeout: 15))
        return try Self.jobRead(status: status, text: text).status
    }

    /// GET /v1/jobs/:id's answer: the job's state, its newest progress note (jobView's `notes`, last one), and the tool calls
    /// being written, each with all its text so far (`growing`).
    static func jobRead(status: Int, text: String) throws -> (status: JobStatus, note: String?, growing: [ToolCallPiece]) {
        if status == 404 { return (.notFound, nil, []) }
        guard status == 200 else { throw BridgeError.http(status, Self.message(text)) }
        guard let j = JSONValue.parse(text) else { throw BridgeError.badResponse }
        let note = j["notes"]?.array?.last.flatMap { $0.string ?? $0["text"]?.string }
        let growing = (j["growing"]?.array ?? []).enumerated().map { i, g in
            ToolCallPiece(index: g["index"]?.int ?? i, id: g["id"]?.string ?? "", name: g["name"]?.string ?? "", arguments: g["arguments"]?.string ?? "")
        }
        return (try jobStatus(j), note, growing)
    }

    static func jobStatus(_ j: JSONValue) throws -> JobStatus {
        let t = j["text"]?.string ?? ""
        switch j["status"]?.string {
        case "running": return .running(text: t)
        case "error": return .failed(j["error"]?.string ?? j["error"]?["message"]?.string ?? "error")
        case "done":
            var calls: [ToolCall] = []
            for (i, c) in (j["result"]?["tool_calls"]?.array ?? []).enumerated() {
                let f = c["function"] ?? c
                guard let name = f["name"]?.string else { continue }
                var args = "{}"
                if let a = f["arguments"] { args = a.string ?? a.text }
                calls.append(ToolCall(id: c["id"]?.string ?? "call_\(i)", name: name, arguments: args))
            }
            return .done(text: j["result"]?["content"]?.string ?? t, calls: calls)
        default: throw BridgeError.badResponse
        }
    }

    public func stop(job id: String) async {
        if provider != nil { return }   // cancelling the stream is the whole stop
        _ = try? await exchange(request("DELETE", "/v1/jobs/\(id)", timeout: 10))
    }

    // MARK: other endpoints

    /// POST /v1/terminal {text} -> what the bridge answered (`now`: what Claude Code is doing).
    @discardableResult
    public func postTerminal(_ text: String, replyTo: ReplyRef? = nil) async throws -> TerminalPosted {
        struct Body: Encodable { let text: String; let app: String; let replyTo: ReplyRef? }
        let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
        let body = try enc.encode(Body(text: text, app: config.appId, replyTo: replyTo))
        let (status, t) = try await exchange(request("POST", "/v1/terminal", body: body, timeout: 15))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        return (try? JSONDecoder().decode(TerminalPosted.self, from: Data(t.utf8))) ?? TerminalPosted()
    }

    /// POST /v1/inbox/react {note, emoji} (#1814): his tapback on note `note`; "" takes it off. Throws on anything but 200.
    public func react(note: Int, emoji: String) async throws {
        let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
        let body = try enc.encode(["note": String(note), "emoji": emoji])
        let (status, t) = try await exchange(request("POST", "/v1/inbox/react", body: body, timeout: 15))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
    }

    /// POST /v1/terminal {app: "front-desk", src, label, text}: this app's message to the shared Front Desk.
    public func postDesk(_ text: String, label: String) async throws -> DeskPosted {
        let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
        let body = try enc.encode(["text": text, "app": "front-desk", "src": config.appId, "label": label])
        let (status, t) = try await exchange(request("POST", "/v1/terminal", body: body, timeout: 15))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        return (try? JSONDecoder().decode(DeskPosted.self, from: Data(t.utf8))) ?? DeskPosted()
    }

    /// GET /v1/desk?since=<t ms>: the thread's live window (rows with t >= since).
    public func desk(since: Double) async throws -> DeskWindow {
        let (status, t) = try await exchange(request("GET", "/v1/desk?since=\(Int64(max(0, since)))", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let w = try? JSONDecoder().decode(DeskWindow.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return w
    }

    /// A one-off answer while the Front Desk is closed: one resumed session on the bridge, no tools, and the bridge itself
    /// writes the answer into the thread (so the reply is not read here). Waits for the job; errors are the caller's to ignore.
    public func askOneOff(system: String, text: String, deskRow: Int, job: String) async throws {
        let body = JSONValue.object(["model": .string(config.model), "stream": .bool(false),
                                     "messages": .array([.object(["role": .string("system"), "content": .string(system)]),
                                                         .object(["role": .string("user"), "content": .string(text)])])])
        var req = request("POST", "/v1/chat/completions", body: (try? JSONEncoder().encode(body)) ?? Data(), job: job)
        req.setValue("front-desk-oneoff", forHTTPHeaderField: "x-nr-song")
        req.setValue("front-desk", forHTTPHeaderField: "x-nr-app")
        req.setValue(String(deskRow), forHTTPHeaderField: "x-nr-desk")
        let (status, t) = try await exchange(req)
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
    }

    /// GET /v1/models -> the model ids.
    public func models() async throws -> [String] {
        let (status, t) = try await exchange(request("GET", "/v1/models", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let j = JSONValue.parse(t), let d = j["data"]?.array else { throw BridgeError.badResponse }
        let ids = d.compactMap { $0["id"]?.string }
        return provider.map { p in ids.map(p.modelId) } ?? ids
    }
}
