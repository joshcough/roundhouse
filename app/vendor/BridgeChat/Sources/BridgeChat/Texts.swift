import Foundation

/// Pure wording, ported 1:1 from web/attach.js and web/window.js; the parity fixtures prove it.

public enum ShotText {
    /// Pictures in one message: the board's maxShots and the bridge's MESSAGE_SHOTS_MAX too (tests/files.test.mjs).
    public static let max = 20

    /// Picking more than fit, in a plain sentence: the board's ShotHelpers.tooMany (kept: how many went in).
    public static func tooMany(_ kept: Int) -> String {
        kept <= 0 ? "This message is full: it takes at most \(max) pictures. Send the rest in another message."
            : "Added only the first \(kept == 1 ? "one" : String(kept)): a message takes at most \(max) pictures. Send the rest in another message."
    }

    /// "(screenshot: <path>)"
    public static func line(_ path: String) -> String { "(screenshot: \(path))" }

    /// What Send sends: the note, then each shot's line. The box never holds any of it. `from`: by path, the inside of the
    /// "(shot from: …)" line of a screenshot that joined the message (to-do #3266), right over its own picture's.
    public static func outgoing(text: String, paths: [String], from: [String: String] = [:]) -> String {
        if paths.isEmpty { return text }
        return (text.isEmpty ? "(screenshot only)" : text) + paths.map { p in (from[p].map { "\n(shot from: \($0))" } ?? "") + "\n" + line(p) }.joined()
    }

    private static let lineRE = try! NSRegularExpression(pattern: "\\n\\(screenshot: [^)]*\\)")

    /// Story #512: "(shot from: Work, Now; 390 by 844)" over a picture's line: where the board took it. Never his words
    /// (the board's ShotHelpers.fromRe, the same pattern; the parity fixture has the cases).
    private static let fromRE = try! NSRegularExpression(pattern: "\\n\\(shot from: [^)\\n]*\\)(?=\\n\\(screenshot: [^)\\n]*\\))")
    private static func withoutFrom(_ text: String) -> String {
        fromRE.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: (text as NSString).length), withTemplate: "")
    }

    /// A bubble shows the lines as camera glyphs, one per shot.
    public static func display(_ sent: String) -> String {
        let text = withoutFrom(sent)
        let ns = text as NSString
        let ms = lineRE.matches(in: text, range: NSRange(location: 0, length: ns.length))
        if ms.isEmpty { return text }
        let total = ms.reduce(0) { $0 + $1.range.length }
        let head = ns.substring(to: ns.length - total)
        let icons = String(repeating: "\u{1F4F7}", count: ms.count)
        return head == "(screenshot only)" ? icons : head + " " + icons
    }

    /// The Mac paths of the shots a sent message carries, in order (#1542).
    public static func paths(_ text: String) -> [String] {
        let ns = text as NSString
        return lineRE.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { m in
            let line = ns.substring(with: m.range)   // "\n(screenshot: <path>)"
            return String(line.dropFirst("\n(screenshot: ".count).dropLast())
        }
    }

    /// A sent bubble's words: the shot lines out (the thumbnails show them), "(screenshot only)" as one camera glyph per shot.
    public static func words(_ sent: String) -> String {
        let text = withoutFrom(sent)
        let n = paths(text).count
        if n == 0 { return text }
        let head = lineRE.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: (text as NSString).length), withTemplate: "")
        return head == "(screenshot only)" ? String(repeating: "\u{1F4F7}", count: n) : head
    }

    /// The name a shot is kept by on the device and fetched by from the bridge (GET /v1/shots/<name>): its file name.
    public static func name(_ path: String) -> String { (path as NSString).lastPathComponent }
}

public enum ClockText {
    nonisolated(unsafe) private static var formatters: [String: DateFormatter] = [:]
    private static let lock = NSLock()
    /// "MMM d" for one calendar + zone, built once (a DateFormatter is slow to make; the Recent list asks per line).
    private static func dayFormatter(_ calendar: Calendar) -> DateFormatter {
        let key = "\(calendar.identifier)|\(calendar.timeZone.identifier)"
        lock.lock(); defer { lock.unlock() }
        if let f = formatters[key] { return f }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "MMM d"
        formatters[key] = f
        return f
    }

    /// When a note (or a terminal message) was sent: today "HH:MM · ", earlier "Sep 30 HH:MM · ". `t` is epoch ms.
    public static func hm(_ t: Double?, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard let t, t != 0 else { return "" }
        let d = Date(timeIntervalSince1970: t / 1000)
        let c = calendar.dateComponents([.hour, .minute], from: d)
        let hm = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        if calendar.isDate(d, inSameDayAs: now) { return hm + " \u{00B7} " }
        let f = dayFormatter(calendar)
        return f.string(from: d) + " " + hm + " \u{00B7} "
    }
}

/// What the status strip calls the thing doing the work. The user's apps keep "Claude Code"; a store build sets its own word at launch
/// (the strip is the only place the package names it).
public enum BridgeWords {
    nonisolated(unsafe) public static var agent = "Claude Code"
    /// What the errors of the chat call the machine that answers: "Your Mac", or "Your computer" where any AI on one can.
    nonisolated(unsafe) public static var computer = "Mac"
}

/// The "Claude Code is working" strip and its Recent list: web wording, same inputs -> same strings
/// (tests/parity-text.test.mjs copies the formulas from the app's own ask code).
public enum StatusText {
    public static let queuedPrefix = "queued \u{2014} the Worker is busy; your message waits. "

    /// No line, an empty line, or one that starts with the word "idle".
    public static func isIdle(_ now: StatusNow?) -> Bool {
        guard let n = now, !n.text.isEmpty else { return true }
        return n.text.range(of: "^idle\\b", options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// A working line older than this is left over from a session that stopped without saying idle.
    public static let staleAfter: TimeInterval = 30 * 60

    /// Not idle, and said recently enough to believe (a line with no time on it is believed).
    public static func isWorking(_ now: StatusNow?, at: Date) -> Bool {
        guard !isIdle(now), let n = now else { return false }
        guard let t = n.t, t != 0 else { return true }
        return at.timeIntervalSince1970 - t / 1000 < staleAfter
    }

    /// "idle", "idle \u{2014} waiting", or "working: <text>".
    public static func line(_ now: StatusNow?) -> String {
        guard !isIdle(now), let n = now else {
            var rest = ""
            if let t = now?.text, t.range(of: "^idle\\W+.", options: [.regularExpression, .caseInsensitive]) != nil {
                rest = " \u{2014} " + t.replacingOccurrences(of: "^idle\\W+", with: "", options: [.regularExpression, .caseInsensitive])
            }
            return "idle" + rest
        }
        return "working: " + n.text
    }

    /// "12s ago", "3m ago", "2h ago", "4d ago": rounded, not floored. The status strip's own, held to web's twin by
    /// tests/fixtures/parity/status.json (not yet the one TimeText spec: to-do #195 left it with its parity pair).
    public static func age(_ t: Double?, now: Date) -> String {
        let s = Swift.max(0, (now.timeIntervalSince1970 - (t ?? 0) / 1000).rounded())
        if s < 60 { return "\(Int(s))s ago" }
        let m = (s / 60).rounded(); if m < 60 { return "\(Int(m))m ago" }
        let h = (m / 60).rounded(); if h < 24 { return "\(Int(h))h ago" }
        return "\(Int((h / 24).rounded()))d ago"
    }

    /// The whole strip. `queued`: the Terminal tab is showing, the bridge offers it, and it is not being read.
    public static func strip(now: StatusNow?, queued: Bool, at: Date) -> String {
        (queued ? queuedPrefix : "") + "\(BridgeWords.agent) " + line(now)
            + ((now?.t ?? 0) != 0 ? " \u{00B7} " + age(now?.t, now: at) : "")
    }

    /// `strip` with the clock in front of the text so a truncated line loses the tail, not the time:
    /// "Claude Code 20:41 \u{00B7} 30s ago \u{00B7} working: text" (#926).
    public static func clockedStrip(now: StatusNow?, queued: Bool, at: Date) -> String {
        let when = (now?.t ?? 0) != 0 ? ClockText.hm(now?.t, now: at) + age(now?.t, now: at) + " \u{00B7} " : ""
        return (queued ? queuedPrefix : "") + "\(BridgeWords.agent) " + when + line(now)
    }

    private static func pctText(_ v: Double) -> String { v == v.rounded() ? String(Int(v)) : String(v) }

    /// "plan usage: 41% this session \u{00B7} 12% this week"; nil when neither half is known.
    public static func quotaLine(_ q: Quota?) -> String? {
        var parts: [String] = []
        if let p = q?.fiveHour?.pct { parts.append(pctText(p) + "% this session") }
        if let p = q?.sevenDay?.pct { parts.append(pctText(p) + "% this week") }
        return parts.isEmpty ? nil : "plan usage: " + parts.joined(separator: " \u{00B7} ")
    }

    /// The Recent list, newest first (the bridge sends oldest first).
    public static func recentLines(_ recent: [StatusNow], at: Date) -> [String] {
        recent.reversed().map { age($0.t, now: at) + " \u{2014} " + $0.text }
    }
}

extension StatusText {
    /// `recentLines` with clock times, newest first: "20:41 \u{00B7} 30s ago \u{2014} text". Consecutive entries with the same text
    /// collapse into one line showing the range: "20:35\u{2013}20:41 \u{00B7} 30s ago \u{2014} text" (age of the newest).
    public static func clockedRecentLines(_ recent: [StatusNow], at: Date, calendar: Calendar = .current) -> [String] {
        func hm(_ t: Double?) -> String { ClockText.hm(t, now: at, calendar: calendar).replacingOccurrences(of: " \u{00B7} ", with: "") }
        var out: [String] = []
        var i = 0
        let newestFirst = Array(recent.reversed())
        while i < newestFirst.count {
            var j = i
            while j + 1 < newestFirst.count && newestFirst[j + 1].text == newestFirst[i].text { j += 1 }
            let newest = newestFirst[i], oldest = newestFirst[j]
            var when = hm(newest.t)
            if j > i, hm(oldest.t) != when { when = hm(oldest.t) + "\u{2013}" + when }
            let ago = newest.t == nil ? "" : age(newest.t, now: at) + " \u{2014} "   // no timestamp: no invented "56y ago"
            out.append((when.isEmpty ? "" : when + " \u{00B7} ") + ago + newest.text)
            i = j + 1
        }
        return out
    }
}

public enum AIText {
    /// The line under the log while the session is alive but not polling (a long command): messages still queue.
    public static let busy = "Claude is busy"
    /// The line under the log for an AI state (to-do #179): offline keeps "AI offline since 14:32"; busy "Claude is busy";
    /// any other state that is not live (deaf, or one a newer bridge adds) shows the bridge's label (aiText), else the
    /// unknown words: never "offline" for a state that is not. nil while Claude is listening or nothing is known.
    public static func line(state: String?, text: AIStateText?, live: Bool?, seenAt: Double?, now: Date = Date()) -> String? {
        switch state {
        case "live": return nil
        case "busy": return busy
        case "offline": return seenAt == nil ? nil : offline(seenAt: seenAt, now: now)   // no session ever listened there: Claude answers by itself, and nothing is off
        case nil: return live == false ? offline(seenAt: seenAt, now: now) : nil   // an older bridge: aiLive only
        default: return (text ?? .unknown).label
        }
    }
    /// The line under the log while no session is reading the one AI's queue: "AI offline since 14:32" (earlier days carry the date).
    public static func offline(seenAt: Double?, now: Date = Date(), calendar: Calendar = .current) -> String {
        let when = ClockText.hm(seenAt, now: now, calendar: calendar)
        guard !when.isEmpty else { return "AI offline" }
        return "AI offline since " + when.replacingOccurrences(of: " \u{00B7} ", with: "")
    }
    public static let placeholder = "Message to Claude"
}

public enum NoteText {
    /// The envelope in front of a note: nothing for the terminal's own replies (#664: "the time is great, the rest can go"),
    /// "\u{2709} <from>: " for others (a forward from another app), nothing for a hand-off.
    public static func label(from: String?) -> String {
        guard let f = from, !f.isEmpty, f != "terminal", f != "handoff" else { return "" }
        return "\u{2709} " + f + ": "
    }
}

/// The Ask tab's session line and the Compact result: web wording (tests/parity-text.test.mjs copies the formulas).
public enum SessionText {
    /// 950 -> "950", 1234 -> "1.2k", 12345 -> "12k".
    public static func k(_ n: Int) -> String {
        n >= 1000 ? fixed(Double(n) / 1000, n >= 10000 ? 0 : 1) + "k" : String(n)
    }

    /// JavaScript's `toFixed`: an exact half rounds up (10.5 -> "11", 0.125 -> "0.13"); `%.Nf` would round it to even.
    static func fixed(_ x: Double, _ digits: Int) -> String {
        let p = pow(10.0, Double(digits))
        return String(format: "%.\(digits)f", (x * p).rounded(.toNearestOrAwayFromZero) / p)
    }

    /// "41 turns · ~80k tokens · $0.40", plus " \u{2014} long, Compact saves tokens" past 40 turns.
    public static func line(_ u: SessionUsage) -> String {
        var s = "\(u.turns) turn" + (u.turns == 1 ? "" : "s") + " \u{00B7} ~" + k(u.tokens) + " tokens"
        if u.cost != 0 { s += " \u{00B7} $" + fixed(u.cost, 2) }
        if u.turns > 40 { s += " \u{2014} long, Compact saves tokens" }
        return s
    }

    /// "compacted: 41 \u{2192} 1 turns \u{00B7} ~80k \u{2192} ~6k tokens".
    public static func compacted(_ r: CompactResult) -> String {
        "compacted: \(r.turnsBefore) \u{2192} \(r.turnsAfter) turns \u{00B7} ~\(k(r.tokensBefore)) \u{2192} ~\(k(r.tokensAfter)) tokens"
    }

    /// The Ask model as the compact route wants it: "claude-code-opus" -> "opus"; anything else nil (key omitted).
    public static func compactModel(_ model: String) -> String? {
        for m in ["opus", "sonnet", "haiku", "fable"] where model == "claude-code-" + m { return m }
        return nil
    }

    /// What the Compact card says.
    public static func compactBody(_ u: SessionUsage?) -> String {
        "Summarize this chat's memory on the bridge and shrink it \u{2014} " + (u.map(line) ?? "this session") + " now. This can't be undone."
    }
}

public extension NoteText {
    struct Part: Equatable, Sendable {
        public var text: String
        public var isQuestion: Bool
    }

    /// Cuts a note at each line that starts with "QUESTION:" (that whole line is a question part). The newlines
    /// around it stay in the plain parts, as the web does with `split(/(^QUESTION:.*$)/m)`.
    static func split(_ text: String) -> [Part] {
        var parts: [Part] = []
        var plain = ""
        let lines = text.components(separatedBy: "\n")
        for (i, l) in lines.enumerated() {
            let nl = i < lines.count - 1 ? "\n" : ""
            if l.hasPrefix("QUESTION:") {
                if !plain.isEmpty { parts.append(Part(text: plain, isQuestion: false)); plain = "" }
                parts.append(Part(text: l, isQuestion: true))
                plain = nl
            } else { plain += l + nl }
        }
        if !plain.isEmpty { parts.append(Part(text: plain, isQuestion: false)) }
        return parts
    }
}

/// How long ago, by the one spec every client follows (bridge/served.mjs spanText, agoText, secondsAgoText; to-do #195).
/// The bridge serves times; each client formats them here, and tests/contract/served.json `times` holds the cases.
public enum TimeText {
    /// "under 1m", "42m", "1h 05m" (under 48 h), "3d".
    public static func span(_ ms: Double) -> String {
        let m = Int(Swift.max(0, ms) / 60000)
        if m < 1 { return "under 1m" }
        if m < 60 { return "\(m)m" }
        if m < 48 * 60 { return String(format: "%dh %02dm", m / 60, m % 60) }
        return "\(m / 1440)d"
    }
    /// "just now" (under a minute), else span + " ago".
    public static func ago(_ ms: Double) -> String { ms < 60000 ? "just now" : span(ms) + " ago" }
    /// "5 s ago" (under a minute), else ago: a "checked …" line, where seconds matter.
    public static func secondsAgo(_ ms: Double) -> String {
        let s = Int(Swift.max(0, ms) / 1000)
        return s < 60 ? "\(s) s ago" : ago(ms)
    }
}
