import Foundation

/// Finding the person's own AI server (LM Studio, Ollama: anything that speaks the OpenAI wire) from what they typed, and
/// telling a Mac's bridge from it: both answer the same question, "which models do you have?".
public enum OwnServer {
    public struct Found: Equatable, Sendable {
        public let address: URL
        public let models: [String]
        /// These are the models of a Mac's bridge: that address is the person's Mac.
        public var isMac: Bool { models.contains { $0.hasPrefix("claude-code") } }
    }
    /// Why it did not work, in words with the next step in them.
    public struct Trouble: Error, Equatable {
        public let words: String
        /// Nothing answered at all.
        var silent = false
        var wantsPassword = false
    }

    static let lmStudioPort = 1234, ollamaPort = 11434

    /// "192.168.1.20", "http://desk.example:1234/v1/" → the addresses to try, the most likely first.
    static func addresses(_ typed: String) -> [URL] {
        var s = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, !s.contains(where: \.isWhitespace) else { return [] }
        if s.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) == nil { s = "http://" + s }
        for tail in ["/", "/chat/completions", "/models", "/v1", "/"] { while s.lowercased().hasSuffix(tail) { s = String(s.dropLast(tail.count)) } }
        guard let u = URL(string: s), let host = u.host, !host.isEmpty else { return [] }
        guard u.port == nil, u.scheme?.lowercased() == "http", u.path.isEmpty else { return [u] }
        return [lmStudioPort, ollamaPort].compactMap { URL(string: s + ":\($0)") } + [u]
    }

    /// An address that cannot work from here, said before anything is sent.
    static func problem(_ u: URL) -> String? {
        let host = (u.host ?? "").lowercased()
        #if !targetEnvironment(simulator)
        if !ThisMac.here, (host == "localhost" || host == "::1" || host.hasPrefix("127.")) {   // on a Mac the AI runs on this very machine
            return "\(host) is this device itself. In LM Studio, turn on \u{201C}Serve on Local Network\u{201D}: it then shows an address that starts with 192.168 or 10."
        }
        #endif
        if u.scheme?.lowercased() == "http", !isLocal(host) {
            return "An address outside your own network has to start with https://."
        }
        return nil
    }
    /// Where a plain http address may be: this network only.
    static func isLocal(_ host: String) -> Bool {
        if host == "localhost" || host == "::1" || !host.contains(".") || host.hasSuffix(".local") { return true }
        let n = host.split(separator: ".", omittingEmptySubsequences: false).map { UInt8($0) }
        guard n.count == 4, !n.contains(nil) else { return false }
        let a = n[0]!, b = n[1]!
        return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) || (a == 169 && b == 254)
    }

    static func name(_ u: URL) -> String { u.port == ollamaPort ? "Ollama" : u.port == lmStudioPort ? "LM Studio" : unnamed }
    static let unnamed = "The AI on your computer"
    /// The models that can talk: one for embedding answers no question.
    static func talking(_ ids: [String]) -> [String] { ids.filter { !$0.lowercased().contains("embed") } }

    static func provider(_ u: URL) -> AIProvider { .ownServer(name: name(u), address: u) }

    /// Asks every likely address at once; the first in order that answers wins.
    static func find(_ typed: String, password: String, transport: ChatTransport? = nil) async -> Result<Found, Trouble> {
        let all = addresses(typed)
        guard let first = all.first else { return .failure(Trouble(words: "Type the address your computer shows, like http://192.168.1.20:1234.")) }
        if let p = problem(first) { return .failure(Trouble(words: p)) }
        let answers = await withTaskGroup(of: (Int, Result<[String], BridgeError>).self) { group in
            for (i, u) in all.enumerated() {
                group.addTask {
                    let c = AIConnect.config(of: .init(provider: provider(u), password: password.isEmpty ? nil : password, model: ""), base: nil)
                    let client = transport.map { BridgeClient(config: c, transport: $0) } ?? BridgeClient(config: c)
                    do { return (i, .success(try await client.models())) } catch { return (i, .failure(error as? BridgeError ?? .unreachable)) }
                }
            }
            return await group.reduce(into: [:]) { $0[$1.0] = $1.1 }
        }
        var worst: (URL, BridgeError)?
        for (i, u) in all.enumerated() {
            switch answers[i] {
            case .success(let ids)?: return .success(Found(address: u, models: ids))
            case .failure(let e)?: if worst == nil || (worst?.1 == .unreachable && e != .unreachable) { worst = (u, e) }
            case nil: break
            }
        }
        let e = worst?.1 ?? .unreachable
        return .failure(Trouble(words: trouble(worst?.0 ?? first, e), silent: e == .unreachable || e == .timeout, wantsPassword: e.wantsPassword))
    }

    /// The model to use: the likeliest that really answers a small question, of at most four. nil: none does.
    static func talker(_ f: Found, password: String, saved: String?, transport: ChatTransport?) async -> String? {
        let ids = talking(f.models), p = provider(f.address), first = p.pick(ids, saved: saved)
        for id in ([first] + ids.filter { $0 != first }).filter({ !$0.isEmpty }).prefix(4) {
            let c = AIConnect.config(of: .init(provider: p, password: password.isEmpty ? nil : password, model: id), base: nil)
            if await answers(transport.map { BridgeClient(config: c, transport: $0) } ?? BridgeClient(config: c)) { return id }
        }
        return nil
    }
    /// A refusal is a no. A large model that is still loading after a while is a yes: the chat waits longer than this page.
    private static func answers(_ client: BridgeClient) async -> Bool {
        await withTaskGroup(of: Bool.self) { g in
            g.addTask {
                let body = client.body(system: "", messages: [.object(["role": .string("user"), "content": .string("Say hi.")])], tools: [])
                do {
                    for try await e in client.stream(body: body, job: UUID().uuidString) { if case .error = e { return false }; return true }
                    return false
                } catch { return false }
            }
            g.addTask { try? await Task.sleep(nanoseconds: 40_000_000_000); return true }
            let r = await g.next() ?? false
            g.cancelAll()
            return r
        }
    }

    static func trouble(_ u: URL, _ e: BridgeError) -> String {
        switch e {
        case .http(401, _), .http(403, _): return "It wants a password. Type it here and try again."
        case .http(let s, _): return "Something answers there, but it is no AI server (error \(s)). Check the address: the program shows it."
        case .badResponse: return "Something answers there, but it is no AI server. Check the address: the program shows it."
        case _ where ThisMac.here && ThisMac.isLoopback(u): return "Nothing answers at \(u.host ?? "")\(u.port.map { ":\($0)" } ?? "") on this Mac. Is that program open here, with its server switched on? Then try again."
        default: return "Nothing answers at \(u.host ?? "that address"). Is the server switched on there, and is this device on the same Wi-Fi? If you were just asked about your local network, choose Allow and try again."
        }
    }
}

extension BridgeError {
    var wantsPassword: Bool { if case .http(let c, _) = self { return c == 401 || c == 403 }; return false }
}
