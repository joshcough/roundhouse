import Foundation

/// The Roundhouse on the very Mac this app runs on: found by itself, so nobody scans a code or types an address there.
/// Finding it gives no rights: the bridge asks the person before an app may act for them, on this Mac as anywhere else.
public enum ThisMac {
    /// The one port that is looked at by itself. Every other address is used only when the person types it: another port on
    /// a Mac can belong to somebody else.
    public static let port = 8788
    /// It answers at once or it is not there.
    static let limit = 2.0

    /// This app runs on a Mac, in any of its shapes.
    public static var here: Bool { DictationRefine.runsOnMac }

    static var address: URL {
        var p = port
        #if DEBUG   // a walk looks at a made-up Roundhouse of its own instead of the person's
        if let s = ProcessInfo.processInfo.environment["NR_THIS_MAC_PORT"], let n = Int(s), n != 8787 { p = n }
        #endif
        return URL(string: "http://127.0.0.1:\(p)")!
    }

    static func isLoopback(_ u: URL?) -> Bool {
        guard let h = u?.host?.lowercased() else { return false }
        return h == "localhost" || h == "::1" || h.hasPrefix("127.")
    }
    /// The address of the Roundhouse this page finds by itself, however it was written.
    static func isIt(_ typed: String) -> Bool { let u = url(typed); return isLoopback(u) && u?.port == address.port }
    /// What the person typed, with or without its http://.
    static func url(_ typed: String) -> URL? { let s = typed.trimmingCharacters(in: .whitespaces); return URL(string: s.contains("://") ? s : "http://" + s) }

    /// Is Roundhouse running here? One question about its health: no password, no name of this app, nothing that waits for the person.
    static func runs(_ transport: ChatTransport? = nil) async -> Bool {
        var r = URLRequest(url: address.appendingPathComponent("health"))
        r.timeoutInterval = limit
        r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let t = transport ?? URLSessionTransport(), q = r
        return await DictationRefine.race(limit) {
            let (status, lines) = try await t.send(q)
            guard status == 200 else { return false }
            var text = ""
            for try await l in lines { text += l; if text.count > 20_000 { return false } }
            // another program may use the port: Roundhouse also says which version of it runs
            guard let j = JSONValue.parse(text) else { return false }
            return j["ok"]?.bool == true && j["commit"] != nil && j["startedAt"] != nil
        } ?? false
    }

    public static let page = URL(string: "https://github.com/joshcough/roundhouse")!
    /// What the person gives Claude on this Mac, who installs and starts it for them.
    static func wordsForClaude(_ app: String) -> String {
        "Please set up Roundhouse on this Mac. It is the free helper program of \(app), and it is here: \(page.absoluteString)\n"
            + "Show me what you will change, and ask me before you change anything.\n"
            + "Is it installed already? Then only start it. If not, follow the part \u{201C}If Claude is installing this for you\u{201D} in its README and add --port \(port) to the install command: \(app) looks for it there. "
            + "If it runs on another port, leave it there and tell me its address.\n"
            + "Tell me when it runs, then I go back to \(app)."
    }
}
