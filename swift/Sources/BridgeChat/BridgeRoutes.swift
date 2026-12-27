import Accounts
import Foundation

/// The bridge's control routes. A 404 throws `.http(404, …)` so a caller can tell "no such route".
extension BridgeClient {
    private func get<T: Decodable>(_ path: String, _ type: T.Type, timeout: TimeInterval = 8) async throws -> T {
        let (status, t) = try await exchange(request("GET", path, timeout: timeout))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(T.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    private func send<T: Decodable>(_ method: String, _ path: String, body: Data? = nil, _ type: T.Type,
                                    timeout: TimeInterval = 8) async throws -> T {
        let (status, t) = try await exchange(request(method, path, body: body, timeout: timeout))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(T.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    /// `icon`: what the app found on its icon as it came up (to-do #3415), for the bridge's trace; an older bridge ignores it.
    public func status(timeout: TimeInterval = 8, icon: IconFound? = nil) async throws -> BridgeStatus {
        try await get("/v1/status?app=\(Self.escape(config.appId))" + (icon?.query ?? ""), BridgeStatus.self, timeout: timeout)
    }

    /// POST /v1/deploy: `inSec` restarts the install countdown (0 cancels it), `hold` pauses or releases it (nil leaves it).
    /// Names this app: the bridge keeps one countdown per install, and another app's must not show here.
    public func postDeploy(inSec: Int, hold: Bool?) async throws {
        var o: [String: Any] = ["inSec": inSec, "app": config.appId]
        if let hold { o["hold"] = hold }
        let body = try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
        let (status, t) = try await exchange(request("POST", "/v1/deploy", body: body, timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
    }

    static func askPath(_ id: String) -> String { "/v1/asks/" + escape(id) }

    public func ask(_ id: String) async throws -> AskReply { try await get(Self.askPath(id), AskReply.self) }

    /// POST the decision to the bridge's decision listener (`decideUrl` from the status), never the proxy: the bridge takes
    /// decisions only from the tailnet address. Only a person's tap calls this. 403: this device may not decide; 409: already decided or expired.
    public func decide(_ id: String, allow: Bool, decideUrl: String) async throws -> AskReply {
        let body = JSONValue.object(["decision": .string(allow ? "allow" : "deny"), "app": .string(config.appId)]).text
        var r = request("POST", Self.askPath(id), body: Data(body.utf8), timeout: 8)
        var base = decideUrl
        while base.hasSuffix("/") { base.removeLast() }
        guard let u = URL(string: base + Self.askPath(id)) else { throw BridgeError.badResponse }
        r.url = u
        let (status, t) = try await exchange(r)
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(AskReply.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    /// Answer a question card (work-ready plan A2) on the bridge's own address: a question grants nothing, so it never goes
    /// to the decision listener. `answers`: question → the labels picked (several for a multi-select) or the typed text.
    /// 409: already answered or closed; 404: the bridge no longer has it.
    public func answer(_ id: String, answers: [String: [String]]) async throws -> AskReply {
        try await answerBody(id, answers: answers, byIndex: nil)
    }

    /// The same by question index: `byIndex` (a newer bridge reads it, so two questions with the same words are each
    /// answered; code review of batch 2) plus the text-keyed `answers` an older bridge reads (the first of a repeated question).
    public func answer(_ card: QuestionCard, byIndex: [Int: [String]]) async throws -> AskReply {
        var text: [String: [String]] = [:]
        for (i, q) in card.questions.enumerated() where text[q.question] == nil { if let v = byIndex[i], !v.isEmpty { text[q.question] = v } }
        let list = card.questions.indices.map { byIndex[$0] ?? [] }
        return try await answerBody(card.id, answers: text, byIndex: list)
    }

    private func answerBody(_ id: String, answers: [String: [String]], byIndex: [[String]]?) async throws -> AskReply {
        let one = { (v: [String]) -> JSONValue in v.isEmpty ? .null : v.count == 1 ? .string(v[0]) : .array(v.map { .string($0) }) }
        let a = answers.mapValues(one)
        var o: [String: JSONValue] = ["answers": .object(a), "app": .string(config.appId)]
        if let byIndex { o["byIndex"] = .array(byIndex.map(one)) }
        let body = JSONValue.object(o).text
        let (status, t) = try await exchange(request("POST", Self.askPath(id), body: Data(body.utf8), timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(AskReply.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    public func inbox(since: Int) async throws -> Inbox { try await get("/v1/inbox?since=\(since)&app=\(Self.escape(config.appId))", Inbox.self) }

    public func terminalPrefs() async throws -> TerminalPrefs { try await get("/v1/terminal-prefs", TerminalPrefs.self) }

    public func setTerminalPrefs(advisor: String, builder: String) async throws {
        let body = try JSONEncoder().encode(["advisor": advisor, "builder": builder])
        _ = try await send("POST", "/v1/terminal-prefs", body: body, TerminalPrefs.self)
    }

    /// GET /v1/board/notices (app-parity plan 3): the head when `query` is empty, else a long-poll of up to `wait` s that
    /// acks what this device showed. 401/403/404 throw `.http`: an older bridge (the loop stops).
    public func notices(_ query: String) async throws -> NoticePage {
        try await get("/v1/board/notices" + query, NoticePage.self, timeout: 35)
    }

    /// Never 404s: an unknown key answers zeros.
    public func session(_ key: String) async throws -> SessionUsage {
        try await get("/v1/sessions/\(Self.escape(key))", SessionUsage.self)
    }

    public func deleteSession(_ key: String) async {
        _ = try? await exchange(request("DELETE", "/v1/sessions/\(Self.escape(key))", timeout: 8))
    }

    /// `model`: "opus" | "sonnet" | "haiku" | "fable", or nil to let the bridge choose (the key is then omitted).
    public func compact(_ key: String, model: String?) async throws -> CompactResult {
        let body = try JSONEncoder().encode(model.map { ["model": $0] } ?? [:])
        return try await send("POST", "/v1/sessions/\(Self.escape(key))/compact", body: body, CompactResult.self, timeout: 200)
    }

    /// POST /v1/shot with the raw image bytes -> the path on the Mac.
    public func uploadShot(_ data: Data, mime: String) async throws -> String {
        let req = request("POST", "/v1/shot", body: data, timeout: 60, contentType: mime)
        let (status, t) = try await exchange(req)
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let path = JSONValue.parse(t)?["path"]?.string, !path.isEmpty else { throw BridgeError.badResponse }
        return path
    }

    /// GET /v1/images/<id>: a picture the AI sent with a note (#1442), as bytes.
    public func imageData(id: String) async throws -> Data { try await bytes("/v1/images/" + Self.escape(id)) }

    /// GET /v1/shots/<name>: a picture he sent (#1542), by its file name on the Mac.
    public func shotData(name: String) async throws -> Data { try await bytes("/v1/shots/" + Self.escape(name)) }

    private func bytes(_ path: String) async throws -> Data {
        let req = request("GET", path, timeout: 60)
        if let a = try await relayed(req) {   // the app on the phone relay (NativeRelay)
            guard a.status == 200 else { throw BridgeError.http(a.status, a.status == 404 ? "no such image" : nil) }
            return a.body
        }
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await PrivateWeb.session.data(for: req) } catch { throw Self.mapError(error) }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw BridgeError.http(status, status == 404 ? "no such image" : nil) }
        return data
    }

    /// POST /v1/app-state: tells the Mac a person is typing. Fire and forget; errors swallowed.
    public func appState(composing: Bool, mic: Bool) async {
        let body = JSONValue.object(["composing": .bool(composing), "mic": .bool(mic)]).text
        _ = try? await exchange(request("POST", "/v1/app-state", body: Data(body.utf8), timeout: 8))
    }

    static func escape(_ key: String) -> String {
        key.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? key
    }
}
