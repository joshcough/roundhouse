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
    /// What it is, for somebody who never heard of it.
    var what: String { "Roundhouse is our free program for your Mac. It runs there out of sight, takes what you ask in this app to Claude Code, and brings the answer back. It needs your Mac to be on. Your Claude plan pays for the answers, so there is nothing extra to pay." }
    /// What Claude Code is, for somebody who only knows the Claude app, and where to get it. What it needs is what its own pages say
    /// (code.claude.com/docs/en/setup, "Authenticate"); how to install it is theirs to say.
    var claudeCode: String, getClaudeCode: URL
    /// The steps on a Mac where it does not run, and what to do once the words are copied.
    var steps: String, pasted: String
    /// Roundhouse is there, but has no Claude to ask.
    var pastedAgain: String
    /// It was set up, and is not running now.
    var stopped: String
    var noClaude: String
    /// Something else answers on its port, or a Roundhouse too old for this app.
    var unknown: String
    /// On an iPad or iPhone, in the order a new person needs them: Claude Code, the words for it, the code to scan.
    var haveIt: String, getIt: String, giveWords: String, copiedHere: String, pair: String
    /// What the person gives Claude Code on this Mac, which installs and starts it for them. `device`: they asked on their iPad or iPhone.
    var wordsForClaude: @Sendable (_ app: String, _ device: String?) -> String

    @usableFromInline init(page: URL, claudeCode: String, getClaudeCode: URL, steps: String, pasted: String, pastedAgain: String, stopped: String, noClaude: String, unknown: String,
                           haveIt: String, getIt: String, giveWords: String, copiedHere: String, pair: String, wordsForClaude: @escaping @Sendable (_ app: String, _ device: String?) -> String) {
        self.page = page; self.claudeCode = claudeCode; self.getClaudeCode = getClaudeCode; self.steps = steps; self.pasted = pasted; self.pastedAgain = pastedAgain; self.stopped = stopped; self.noClaude = noClaude; self.unknown = unknown
        self.haveIt = haveIt; self.getIt = getIt; self.giveWords = giveWords; self.copiedHere = copiedHere; self.pair = pair; self.wordsForClaude = wordsForClaude
    }

    @_alwaysEmitIntoClient public static func standard() -> RoundhouseSetUp {
        let page = "https://github.com/joshcough/roundhouse", claude = "claude.com/product/claude-code"
        let copy = "press \u{201C}Copy the words for Claude Code\u{201D} and paste them in Claude Code on this Mac."
        return RoundhouseSetUp(
            page: URL(string: page)!,
            claudeCode: "This needs Claude Code: a Claude that can set things up on your Mac. It is not the chat in the Claude app. It comes with a paid Claude plan, not with the free one.",
            getClaudeCode: URL(string: "https://" + claude)!,
            steps: "1. Open Claude Code on this Mac. Not there yet? Press \u{201C}Get Claude Code\u{201D}: its page says how.\n2. Press \u{201C}Copy the words for Claude Code\u{201D} and paste them there. It then sets up Roundhouse for you, and asks before it changes anything.\n3. Come back here. As soon as Roundhouse runs, this page shows \u{201C}Use this Mac\u{201D}.",
            pasted: "Now paste them in Claude Code. This page waits for Roundhouse by itself.",
            pastedAgain: "Now paste them in Claude Code. When it is done, press \u{201C}Use this Mac\u{201D}.",
            stopped: "Nothing is lost: it is still set up here. Roundhouse, the program it needs, is not running. Claude Code can start it: " + copy,
            noClaude: "Roundhouse runs on this Mac, but it does not let Claude answer apps yet. Claude Code can switch that on: " + copy,
            unknown: "Roundhouse on this Mac is too old for this app, or another program runs where it should be. Claude Code can put it right: " + copy,
            haveIt: "Is Roundhouse on your Mac already? Start at step 3.",
            getIt: "1. On your Mac, open Claude Code. Not there yet? Get it on your Mac, at \(claude).",
            giveWords: "2. Send the words for Claude Code to your Mac: press \u{201C}Share the words\u{201D} and choose AirDrop, Mail or Notes, or copy them if your Mac uses the same Apple Account. On your Mac, paste them in Claude Code. It then sets up Roundhouse, our free program that lets this app ask Claude, and asks before it changes anything.",
            copiedHere: "Copied. If your Mac uses the same Apple Account, you can paste them there now. If that does not work, press \u{201C}Share the words\u{201D} and send them to your Mac.",
            pair: "3. On your Mac, open the page of Roundhouse: Claude Code opens it for you. Press \u{201C}Pair a device\u{201D} in its Settings, under Connection. It shows a code.\n4. Scan that code here. Claude then answers in this app at home and away.",
            wordsForClaude: { app, device in
                "Please set up Roundhouse on this Mac. It is the free helper program of \(app), and it is here: \(page)\n"
                    + "Show me what you will change, and ask me before you change anything.\n"
                    + "Roundhouse needs the command \u{201C}claude\u{201D}. If this Mac does not have it yet, help me to install it and to log in first.\n"
                    + "Is Roundhouse installed already? Then update it, start it, and leave its port as it is. (My apps look at port 8788 on this Mac. If another program is there, tell me the address to type.) If not, follow the part \u{201C}If Claude is installing this for you\u{201D} in its README.\n"
                    + "Let it answer my apps: its README says how, under \u{201C}Let Roundhouse answer my apps\u{201D}.\n"
                    + (device.map { "I use \(app) on my \($0). Its docs/setup.md says under \u{201C}Phones and iPads\u{201D} what has to be on before I can pair it: tell me what that allows, and help me to switch it on. Then open the page of Roundhouse for me, and show me where I press \u{201C}Pair a device\u{201D}." }
                        ?? "Tell me when it runs, and what its installer says at the end under \u{201C}Apps\u{201D}: that is what I do next in \(app).")
            })
    }
}
