import Foundation

/// Pure helpers for dictation: merging partial transcripts into the draft, and the stop decision.
public enum DictationText {
    public static func merge(base: String, partial: String) -> String {
        let p = partial.trimmingCharacters(in: .whitespacesAndNewlines)
        var b = base
        while let l = b.last, l.isWhitespace { b.removeLast() }
        if b.isEmpty { return p }
        if p.isEmpty { return b }
        return b + " " + p
    }

    /// After a long pause the recognizer can start a new utterance inside the same task: its next
    /// result is only the new words, not the old ones plus the new (#378 erased the earlier speech).
    /// Text already shown is replaced only by a revision of it: a result that keeps at least half of
    /// its words, in order (a word that grew, "play" to "played", still counts). Anything else is a new
    /// utterance, whatever its length or first word (#398: "I want to fix the board." then "I think"
    /// erased the first sentence).
    public static func isRestart(previous: String, next: String) -> Bool {
        let a = words(previous), b = words(next)
        guard !a.isEmpty, !b.isEmpty else { return false }
        return kept(a, b) * 2 < a.count
    }

    /// How many words of `a` survive in `b`, in order (longest common subsequence).
    private static func kept(_ a: [String], _ b: [String]) -> Int {
        var row = [Int](repeating: 0, count: b.count + 1)
        for x in a {
            var diag = 0
            for (j, y) in b.enumerated() {
                let up = row[j + 1]
                row[j + 1] = same(x, y) ? diag + 1 : max(up, row[j])
                diag = up
            }
        }
        return row[b.count]
    }

    /// Equal, or one grew from the other ("play", "played"); one- and two-letter words must match exactly.
    private static func same(_ x: String, _ y: String) -> Bool {
        x == y || (min(x.count, y.count) >= 3 && (x.hasPrefix(y) || y.hasPrefix(x)))
    }

    private static func words(_ s: String) -> [String] {
        s.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "'" }).map(String.init)
    }

    /// Puts one recognition result of segment `seg` into `segments` (the text in spoken order; `slots[seg]` = the entry that segment writes).
    /// A revision replaces the entry; a restart (a new utterance, see `isRestart`) gets a new entry RIGHT AFTER it, never at the end:
    /// the old segment's late final result arrives while the next segment is already writing, and appended at the end it pushed
    /// the words still being spoken into the middle of the text (#1315: "it starts typing in the middle of my sentence").
    ///
    /// Repeat guard (#1257/#1311/#1315/#1320: a whole block came back word for word): a segment's late final result can
    /// hold only the last stretch it heard; when those words are already in that segment's text it is dropped, not added again. And
    /// a revision that contains an earlier entry of its own segment (the full text came back after a restart) folds it in.
    public static func place(_ text: String, segment seg: Int, segments: inout [String], slots: inout [Int: Int]) {
        guard !text.isEmpty, let at = slots[seg], segments.indices.contains(at) else { return }
        let first = (slots.values.filter { $0 < at }.max() ?? -1) + 1   // this segment's entries are first...at
        guard isRestart(previous: segments[at], next: text) else {
            // only the tail of what is shown, sent again: not a revision (a revision keeps the start), and replacing lost the start
            if words(text).count >= minFold, let i = find(segments[at], text), i > 0 { return }
            segments[at] = keepingStart(of: segments[at], in: text)
            for k in stride(from: at - 1, through: first, by: -1)
            where words(segments[k]).count >= minFold && find(text, segments[k]) != nil {
                segments.remove(at: k)
                for (s, v) in slots where v > k { slots[s] = v - 1 }
            }
            return
        }
        if words(text).count >= minFold, find(segments[first...at].joined(separator: " "), text) != nil { return }
        segments.insert(text, at: at + 1)
        for (k, v) in slots where v > at { slots[k] = v + 1 }
        slots[seg] = at + 1
    }

    /// Shorter results are never dropped or folded by the repeat guard: "Yes." said twice is speech, not a repeat.
    static let minFold = 4

    /// Where `needle`'s words appear in `hay`, in a row (a word that grew still counts, as in `isRestart`): the word index, or nil.
    static func find(_ hay: String, _ needle: String) -> Int? {
        let h = words(hay), n = words(needle)
        guard !n.isEmpty, n.count <= h.count else { return nil }
        return (0...(h.count - n.count)).first { i in n.indices.allSatisfy { same(h[i + $0], n[$0]) } }
    }

    // MARK: no word lost (to-do #2728)

    /// `next` replaces `was`, both about the same speech; when `next` only begins later ("wanna buy a pack" for "I don't wanna
    /// buy"), the words before it are kept in front. Anything else is a revision and stands as it is: so does one that drops a
    /// word said twice ("the the board") or an "um".
    public static func keepingStart(of was: String, in next: String) -> String {
        let a = tokens(was), b = tokens(next)
        guard a.count >= 2, b.count >= 2 else { return next }
        for i in 1..<a.count {
            let n = min(a.count - i, b.count)
            guard n >= 2 || a[i].word.count >= 3, (0..<n).allSatisfy({ same(a[i + $0].word, b[$0].word) }) else { continue }
            let lead = a[..<i].map { $0.word }
            if lead == b.prefix(i).map({ $0.word }) || lead.allSatisfy(fillers.contains) { return next }
            // the words before begin `next` too, said a little differently ("The agent is stuck on the", "The agents stuck on the board")
            guard kept(lead, b.prefix(i + 1).map { $0.word }) * 2 < (n >= 2 ? lead.count : 1) else { return next }
            if !a[i].cap, b[0].cap { return String(was[..<a[i].range.lowerBound]) + b[0].word + String(next[b[0].range.upperBound...]) }
            return String(was[..<a[i].range.lowerBound]) + String(next[b[0].range.lowerBound...])
        }
        return next
    }
    private static let fillers: Set<String> = ["uh", "um", "er", "ah", "hm", "hmm", "mm"]

    /// To-do #3270: `next` replaces `was`, both about the same speech; when `next` only stops earlier (its last three words are in
    /// `was`, with more behind them), the words it lacks are put back. A trailing "um" is not.
    public static func keepingEnd(of was: String, in next: String) -> String {
        guard tokens(next).count >= 3, let more = rest(of: was, after: next), !tokens(more).allSatisfy({ fillers.contains($0.word) }) else { return next }
        var n = next.trimmingCharacters(in: .whitespacesAndNewlines)
        if more.first?.isLowercase == true { while let l = n.last, ".!?…".contains(l) { n.removeLast() } }
        return merge(base: n, partial: more)
    }

    /// The words of `was` after the last ones it shares with `next` (a result that settled only its beginning); nil when none.
    static func rest(of was: String, after next: String) -> String? {
        let a = tokens(was), b = tokens(next).suffix(3).map { $0.word }
        guard !b.isEmpty, a.count > b.count else { return nil }
        for i in stride(from: a.count - b.count, through: 0, by: -1) where b.indices.allSatisfy({ same(a[i + $0].word, b[$0]) }) {
            return i + b.count < a.count ? String(was[a[i + b.count].range.lowerBound...]) : nil
        }
        return nil
    }

    /// `next` without the words it heard again from the end of `before`: the two were given the same second of sound at a hand-over.
    /// A word cut in two there ("ment" of "segment") goes with them.
    static func withoutOverlap(_ next: String, after before: String, most: Int = 6) -> String {
        let a = tokens(before).suffix(most + 1).map { $0.word }, b = tokens(next)
        for cut in [0, 1] {
            guard b.count > cut else { break }
            for k in stride(from: min(most, a.count, b.count - cut), through: 1, by: -1) {
                let tail = Array(a.suffix(k))
                guard (0..<k).allSatisfy({ tail[$0] == b[cut + $0].word }) else { continue }
                if cut == 1 { guard a.count > k, a[a.count - k - 1].hasSuffix(b[0].word) else { continue } }
                return cut + k < b.count ? String(next[b[cut + k].range.lowerBound...]) : ""
            }
        }
        return next
    }

    /// Segments of one dictation in order; an entry in `overlapped` heard the end of the one before it again.
    public static func join(_ segments: [String], overlapped: Set<Int>) -> String {
        segments.indices.reduce("") { merge(base: $0, partial: overlapped.contains($1) ? withoutOverlap(segments[$1], after: $0) : segments[$1]) }
    }

    // MARK: clean-up of the heard text (#1320 plan, phase 1)

    /// A run of this many words or more that appears twice in one dictation is a recognizer repeat, not speech.
    public static let repeatWords = 8

    /// Removes the later copy of every run of `repeatWords`+ identical words (case and punctuation aside) that starts with a capital,
    /// as a recognizer result does. The safety net behind the repeat guard in `place`, applied when a dictation ends (Stop, Send).
    /// His own repeats are shorter or run on mid-sentence: "...black anyway, we don't have to ship immediately. We don't have" (#1311) stays.
    public static func removeRepeats(_ s: String, min: Int = repeatWords) -> String {
        var out = s
        while let cut = firstRepeat(out, min: min) { out.removeSubrange(cut) }
        while let l = out.last, l.isWhitespace { out.removeLast() }
        return out
    }

    /// The character range of the earliest later copy of a repeated run, from its first word up to the next word.
    private static func firstRepeat(_ s: String, min: Int) -> Range<String.Index>? {
        let toks = tokens(s)
        let w = toks.map { $0.word }
        guard w.count >= 2 * min else { return nil }
        for j in min..<w.count where toks[j].cap {
            var best = 0
            for i in 0..<j {
                var n = 0
                while i + n < j, j + n < w.count, w[i + n] == w[j + n] { n += 1 }
                best = max(best, n)
            }
            if best >= min {
                let end = j + best < toks.count ? toks[j + best].range.lowerBound : s.endIndex
                return toks[j].range.lowerBound..<end
            }
        }
        return nil
    }

    private static func tokens(_ s: String) -> [(word: String, range: Range<String.Index>, cap: Bool)] {
        var out: [(String, Range<String.Index>, Bool)] = []
        var i = s.startIndex
        while i < s.endIndex {
            guard isWordChar(s[i]) else { i = s.index(after: i); continue }
            var j = i
            while j < s.endIndex, isWordChar(s[j]) { j = s.index(after: j) }
            out.append((s[i..<j].lowercased(), i..<j, s[i].isUppercase))
            i = j
        }
        return out
    }

    private static func isWordChar(_ c: Character) -> Bool { c.isLetter || c.isNumber || c == "'" }

    public typealias FixUp = (heard: String, meant: String)

    /// Names the recognizer gets wrong, whole words only, any case; dictated text only, never typed text. Kept short so it cannot
    /// rewrite what someone meant. The app's own names come from its host (`ChatHost.dictationFixUps`): this library stays app-neutral.
    public static let fixUps: [FixUp] = [
        ("get hub", "GitHub"), ("git hub", "GitHub"), ("test flight", "TestFlight"), ("cloud code", "Claude Code"),
        ("opus five", "Opus 5"),
    ]

    /// Extra fix-ups a host can change without code: UserDefaults `dictationFixUps`, strings "heard=>meant". Store only.
    public static let userFixUpsKey = "dictationFixUps"
    public static func userFixUps(_ d: UserDefaults = .standard) -> [FixUp] {
        (d.stringArray(forKey: userFixUpsKey) ?? []).compactMap { line in
            let p = line.components(separatedBy: "=>")
            guard p.count == 2 else { return nil }
            let h = p[0].trimmingCharacters(in: .whitespaces), m = p[1].trimmingCharacters(in: .whitespaces)
            return h.isEmpty || m.isEmpty ? nil : (h, m)
        }
    }

    private static func rule(_ f: FixUp) -> (NSRegularExpression, String)? {
        let body = f.heard.split(separator: " ").map { NSRegularExpression.escapedPattern(for: String($0)) }.joined(separator: "\\s+")
        guard !body.isEmpty, let re = try? NSRegularExpression(pattern: "(?<![\\p{L}\\p{N}])" + body + "(?![\\p{L}\\p{N}])", options: [.caseInsensitive])
        else { return nil }
        return (re, NSRegularExpression.escapedTemplate(for: f.meant))
    }

    private static let sharedRules = fixUps.compactMap(rule)
    /// Compiled once per fix-up: `fixUp` runs on every partial result (#1875), and compiling a dozen expressions each time was waste.
    private static let ruleLock = NSLock()
    nonisolated(unsafe) private static var ruleCache: [String: (NSRegularExpression, String)] = [:]
    private static func cachedRule(_ f: FixUp) -> (NSRegularExpression, String)? {
        let key = f.heard + "\u{0}" + f.meant
        ruleLock.lock(); defer { ruleLock.unlock() }
        if let r = ruleCache[key] { return r }
        guard let r = rule(f) else { return nil }
        if ruleCache.count > 500 { ruleCache = [:] }
        ruleCache[key] = r
        return r
    }

    // MARK: "slash" said as a word (to-do #3249)

    /// The recognizer writes the spoken word slash as the sign, and glues it to the word before: "like/was literally going to
    /// be a top hat". Where the word after it can only follow a word (a verb such as "was", or "and"), and in "the/command",
    /// the word comes back: "like slash was". Every other sign stays, for there it may be meant: and/or, his/her, is/was, 24/7,
    /// a date, a fraction, a path, an address, "/clear". Only the sign is ever replaced, so no word can be lost.
    public static func slashWord(_ s: String) -> String {
        guard s.contains("/") else { return s }
        var out = s
        let all = slashSign.matches(in: s, range: NSRange(s.startIndex..., in: s))
        for m in all.reversed() {   // from the end: the ranges before stay right
            guard let sign = Range(m.range(at: 2), in: s), let after = Range(m.range(at: 3), in: s) else { continue }
            let left = Range(m.range(at: 1), in: s).map { plain(s[$0]) } ?? "", right = plain(s[after])
            let verb = slashVerbs.contains(right)
            guard (verb && !slashVerbs.contains(left)) || (right == "and" && left != "or" && left != "and")
                || (articles.contains(left) && (right == "command" || right == "commands")) else { continue }
            let before = s[..<sign.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
            let opens = left.isEmpty && (before.last.map { ".!?".contains($0) } ?? true)   // "/Was a guitar player": it began the sentence
            var word = String(s[after])
            if opens { word = word.prefix(1).lowercased() + word.dropFirst() }
            out.replaceSubrange(sign.lowerBound..<after.upperBound, with: (left.isEmpty ? "" : " ") + (opens ? "Slash " : "slash ") + word)
        }
        return out
    }
    /// One sign between two whole words, or before one: nothing of a path, an address or a number touches either word.
    private static let slashSign = try! NSRegularExpression(
        pattern: "(?<![^\\s\"“(])(\\p{L}[\\p{L}'’]*)?(/)(\\p{L}[\\p{L}'’]*)(?=$|[\\s\"”),;:!?]|\\.(?:\\s|$))")
    /// Verbs that are nothing else (not "can" or "will": a bottle/can, a trust/will).
    private static let slashVerbs: Set<String> = ["was", "is", "were", "are", "has", "have", "had", "would", "could", "should", "did", "does",
        "wasn't", "isn't", "weren't", "aren't", "hasn't", "haven't", "hadn't", "wouldn't", "couldn't", "shouldn't", "didn't", "doesn't", "won't", "can't"]
    private static let articles: Set<String> = ["the", "a", "this", "that"]
    private static func plain(_ w: Substring) -> String { w.lowercased().replacingOccurrences(of: "’", with: "'") }

    /// The host's fix-ups first, then the stored extras, then the shared ones; "slash" as a word before them all.
    public static func fixUp(_ s: String, extra: [FixUp] = [], defaults: UserDefaults = .standard) -> String {
        (extra.compactMap(cachedRule) + userFixUps(defaults).compactMap(cachedRule) + sharedRules).reduce(slashWord(s)) { t, r in
            r.0.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: r.1)
        }
    }

    /// What a finished dictation becomes: repeats removed, then the fix-ups.
    public static func clean(_ s: String, extra: [FixUp] = [], defaults: UserDefaults = .standard) -> String {
        fixUp(removeRepeats(s), extra: extra, defaults: defaults)
    }

    /// Segments of one dictation, in order, empty ones skipped.
    public static func join(_ segments: [String]) -> String {
        segments.reduce("") { merge(base: $0, partial: $1) }
    }
}

public enum DictationTimeout {
    /// Long pauses to think are normal (#377); only a long silence or the hard cap ends listening.
    public static let silence = 30.0, firstWords = 30.0, total = 600.0
    public static func shouldStop(now: Double, started: Double, lastPartial: Double?) -> Bool {
        now - started >= total || (lastPartial.map { now - $0 >= silence } ?? (now - started >= firstWords))
    }
}

/// The phrases the recognizer is told to expect (`SFSpeechRecognitionRequest.contextualStrings`): without them "GitHub" came out
/// "get hub" and the app's own name a different word (#1320). The host adds its names and what is open (`ChatHost.dictationWords`).
public enum DictationWords {
    /// Apple suggests about a hundred phrases at most.
    public static let cap = 100

    public static let shared: [String] = [
        "GitHub", "TestFlight", "Claude", "Claude Code", "Xcode", "iPad", "MIDI", "Superwhisper",   // setup words (Tailscale, Front Desk, Worker) come from the host's dev build: store binaries must not carry them (check-release.sh)
        "arpeggio", "triplet", "tempo", "major", "minor", "diminished", "augmented", "seventh", "major seventh", "suspended",
        "sharp", "flat", "F sharp minor", "C sharp minor", "B flat major", "E flat major",
    ]

    /// Extra words a host can change without code: UserDefaults `dictationWords`.
    public static let userWordsKey = "dictationWords"

    /// The host's words first (what is open now matters most), then the stored extras, then the shared ones; blanks and repeats out, at most `cap`.
    public static func list(host: [String], defaults: UserDefaults = .standard) -> [String] {
        var seen = Set<String>(), out: [String] = []
        for w in host + (defaults.stringArray(forKey: userWordsKey) ?? []) + shared {
            let t = w.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty, seen.insert(t.lowercased()).inserted else { continue }
            out.append(t)
            if out.count == cap { break }
        }
        return out
    }
}
