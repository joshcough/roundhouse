import Foundation

/// The Roundhouse on the very Mac this app runs on: found by itself, so nobody scans a code or types an address there.
/// Finding it gives no rights: the bridge asks the person before an app may act for them, on this Mac as anywhere else.
public enum ThisMac {
    /// The one port that is looked at by itself, and the one a new install takes (APP_PORT in tools/install-lib.mjs). Every other address is used only when the person types it: another port on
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

    /// What is on Roundhouse's port here: it, something this app does not know (an old Roundhouse, another program), or nothing.
    enum Seen: Sendable { case roundhouse, unknown, nothing }
    /// One question about its health: no password, no name of this app, nothing that waits for the person.
    static func look(_ transport: ChatTransport? = nil) async -> Seen {
        var r = URLRequest(url: address.appendingPathComponent("health"))
        r.timeoutInterval = limit
        r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let t = transport ?? URLSessionTransport(), q = r
        return await DictationRefine.race(limit) {
            let (status, lines) = try await t.send(q)
            guard status == 200 else { return .unknown }
            var text = ""
            for try await l in lines { text += l; if text.count > 20_000 { return .unknown } }
            // another program may use the port: Roundhouse also says which version of it runs
            guard let j = JSONValue.parse(text) else { return .unknown }
            return j["ok"]?.bool == true && j["commit"] != nil && j["startedAt"] != nil ? .roundhouse : .unknown
        } ?? .nothing
    }
}

/// What the settings page says and links to while Roundhouse is set up. Only an app that can talk to Roundhouse hands it in
/// (`AccountsHost`): one that cannot (a shop build) never names it, and then these words are not in its file. That holds because `standard`
/// and the init that takes it are `@_alwaysEmitIntoClient`: compiled into the app that calls them, not into this package. (The linker
/// can't do it: Xcode joins a package into one object file in which every public name is kept.) So every word about installing
/// Roundhouse belongs in here. An app's own release check can look for them in the build it sells.
public struct RoundhouseSetUp: Sendable {
    var page: URL
    /// The steps on a Mac where it does not run, and what to do once the words are copied.
    var steps: String, pasted: String
    /// Roundhouse is there, but has no Claude to ask.
    var pastedAgain: String
    /// It was set up, and is not running now.
    var stopped: String
    var noClaude: String
    /// Something else answers on its port, or a Roundhouse too old for this app.
    var unknown: String
    /// On an iPad or iPhone: how it gets on the Mac.
    var elsewhere: String
    /// What the person gives Claude on this Mac, who installs and starts it for them.
    var wordsForClaude: @Sendable (_ app: String) -> String

    @usableFromInline init(page: URL, steps: String, pasted: String, pastedAgain: String, stopped: String, noClaude: String, unknown: String, elsewhere: String, wordsForClaude: @escaping @Sendable (_ app: String) -> String) {
        self.page = page; self.steps = steps; self.pasted = pasted; self.pastedAgain = pastedAgain; self.stopped = stopped; self.noClaude = noClaude; self.unknown = unknown; self.elsewhere = elsewhere; self.wordsForClaude = wordsForClaude
    }

    @_alwaysEmitIntoClient public static func standard() -> RoundhouseSetUp {
        let page = "https://github.com/joshcough/roundhouse"
        return RoundhouseSetUp(
            page: URL(string: page)!,
            steps: "1. Open Claude Code, the Claude you already use on this Mac.\n2. Press \u{201C}Copy the words for Claude\u{201D} and paste them there. Claude then sets up Roundhouse for you, and asks before it changes anything.\n3. Come back here. As soon as Roundhouse runs, this page shows \u{201C}Use this Mac\u{201D}.",
            pasted: "Now paste them in Claude Code. This page waits for Roundhouse by itself.",
            pastedAgain: "Now paste them in Claude Code. When Claude is done, press \u{201C}Use this Mac\u{201D}.",
            stopped: "Nothing is lost: it is still set up here. Roundhouse, the program it needs, is not running. Claude can start it: press \u{201C}Copy the words for Claude\u{201D} and paste them in Claude Code on this Mac.",
            noClaude: "Roundhouse runs on this Mac, but Claude does not answer apps here yet. Copy the words for Claude and paste them in Claude Code on this Mac: it switches that on for you.",
            unknown: "Something answers on this Mac where Roundhouse should, but this app does not know it. It may be an old Roundhouse, or another program. Claude can put it right: press \u{201C}Copy the words for Claude\u{201D} and paste them in Claude Code on this Mac.",
            elsewhere: "No Roundhouse on your Mac yet? Claude can set it up. In Claude Code on your Mac, type: \u{201C}Please set up Roundhouse from github.com/joshcough/roundhouse and let it answer my apps.\u{201D} Then come back here.",
            wordsForClaude: { app in
                "Please set up Roundhouse on this Mac. It is the free helper program of \(app), and it is here: \(page)\n"
                    + "Show me what you will change, and ask me before you change anything.\n"
                    + "Is it installed already? Then update it, start it, and leave its port as it is. (My apps look at port 8788 on this Mac. If another program is there, tell me the address to type.) If not, follow the part \u{201C}If Claude is installing this for you\u{201D} in its README.\n"
                    + "Let it answer my apps: its README says how, under \u{201C}Let Roundhouse answer my apps\u{201D}.\n"
                    + "Tell me when it runs, and what its installer says at the end under \u{201C}Apps\u{201D}: that is what I do next in \(app)."
            })
    }
}
