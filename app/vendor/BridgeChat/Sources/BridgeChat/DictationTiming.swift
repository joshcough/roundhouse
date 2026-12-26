import Foundation

/// One recognition result's timing (story #281), in `ProcessInfo.systemUptime` seconds.
public struct DictationHeard: Equatable, Sendable {
    /// When the result reached the app.
    public var at: Double
    /// When its newest word finished being spoken, only when that moved forward since the last result (a revision of words
    /// already heard, or a final result after a pause, says nothing about lag). nil: no timestamp, or no new word.
    public var spokenEnd: Double?
    /// The first result of a segment after the first: seconds from that segment's start (the cost of a restart).
    public var restart: Double?
    public init(at: Double, spokenEnd: Double? = nil, restart: Double? = nil) { self.at = at; self.spokenEnd = spokenEnd; self.restart = restart }
}

/// Where the time goes between his voice and the box (story #281: "a lot of pauses" on the iPhone). Fed by the host with one
/// clock: each engine result (`heard`) and each time the page has taken an update (`shown`, with the newest result in it).
/// Pure, so the arithmetic runs in tests; the host logs `summary` and keeps it for Settings' line.
public struct DictationTiming: Sendable {
    public struct Summary: Codable, Equatable, Sendable {
        /// Box updates that carried new words with a timestamp.
        public var updates = 0
        /// Voice to box for the first words.
        public var firstWords: Double?
        /// Voice to box over every timed update: the median and the worst (the worst is the longest pause he saw).
        public var typical: Double?
        public var worst: Double?
        /// The worst of each part: voice to the app (Apple's recogniser), the app to the box (ours).
        public var recogniser: Double?
        public var screen: Double?
        /// Segments that ended on their own, and the slowest first result after a restart.
        public var segmentEnds = 0
        public var restart: Double?
        /// Results that carried a timestamp, of all results.
        public var timed = 0, results = 0
        public init() {}
    }

    private var totals: [Double] = []
    private var recognisers: [Double] = []
    private var screens: [Double] = []
    private var restarts: [Double] = []
    private var results = 0
    /// The OLDEST result not yet in a box update the page took (a merged update is as late as its oldest word, review 1).
    private var pendingAt: Double?
    private var pendingSpoken: Double?
    /// What went to the page in the update now on its way, and its number (a late answer for an older one counts nothing).
    private var sent: (spoken: Double?, at: Double, n: Int)?
    private var sends = 0

    public init() {}

    public mutating func heard(_ h: DictationHeard) {
        results += 1
        if let s = h.spokenEnd { recognisers.append(max(0, h.at - s)); if pendingSpoken == nil { pendingSpoken = s } }
        if let r = h.restart { restarts.append(r) }
        if pendingAt == nil { pendingAt = h.at }
    }

    /// An update with the newest words went to the page: its number, for `shown` (nil: no result waiting).
    @discardableResult public mutating func sending() -> Int? {
        guard let at = pendingAt else { return nil }
        sends += 1
        sent = (pendingSpoken, at, sends)
        pendingAt = nil; pendingSpoken = nil
        return sends
    }

    /// The page took update `n` (nil: the one sent last).
    public mutating func shown(at t: Double, n: Int? = nil) {
        guard let s = sent, n == nil || n == s.n else { return }
        sent = nil
        screens.append(max(0, t - s.at))
        if let v = s.spoken { totals.append(max(0, t - v)) }
    }

    public func summary(segmentEnds: Int = 0) -> Summary {
        var s = Summary()
        s.updates = totals.count
        s.firstWords = totals.first
        s.typical = Self.median(totals)
        s.worst = totals.max()
        s.recogniser = recognisers.max()
        s.screen = screens.max()
        s.segmentEnds = segmentEnds
        s.restart = restarts.max()
        s.timed = recognisers.count
        s.results = results
        return s
    }

    static func median(_ a: [Double]) -> Double? {
        guard !a.isEmpty else { return nil }
        let s = a.sorted()
        return s.count % 2 == 1 ? s[s.count / 2] : (s[s.count / 2 - 1] + s[s.count / 2]) / 2
    }

    // MARK: kept for Settings (numbers only, never words)

    public static let lastKey = "dictationLastTiming"

    public static func keep(_ s: Summary, _ defaults: UserDefaults = .standard) {
        guard s.updates > 0, let d = try? JSONEncoder().encode(s) else { return }
        defaults.set(d, forKey: lastKey)
    }

    public static func last(_ defaults: UserDefaults = .standard) -> Summary? {
        defaults.data(forKey: lastKey).flatMap { try? JSONDecoder().decode(Summary.self, from: $0) }
    }

    /// "0.6 seconds", never split across lines.
    static func secs(_ v: Double) -> String { String(format: "%.1f\u{00A0}seconds", v) }

    /// Settings > Dictation's line about the last dictation: what was measured, no verdict. nil before any timed dictation.
    public static func line(_ s: Summary?) -> String? {
        guard let s, s.updates > 0, let first = s.firstWords, let typical = s.typical, let worst = s.worst else { return nil }
        // UI review: two short facts; the split between speech recognition and the app is in the log, not here
        return "Last dictation: your first words showed \(secs(first)) after you said them. Later words usually took \(secs(typical)), \(secs(worst)) at most."
    }

    public static func line(_ defaults: UserDefaults = .standard) -> String? { line(last(defaults)) }

    /// The log line (numbers only).
    public static func logLine(_ s: Summary) -> String {
        func f(_ v: Double?) -> String { v.map { String(format: "%.2f", $0) } ?? "-" }
        return "dictation timing: updates \(s.updates), first \(f(s.firstWords)) s, median \(f(s.typical)) s, worst \(f(s.worst)) s, "
            + "recogniser worst \(f(s.recogniser)) s, screen worst \(f(s.screen)) s, segment ends \(s.segmentEnds), worst restart \(f(s.restart)) s, "
            + "timed \(s.timed) of \(s.results) results"
    }
}

/// One dictation event for the board's page (`BoardNative.script`): the state, and the box's change (`was` to `text`;
/// the page takes it only while its box is still `was`).
public struct DictationPageEvent: Equatable, Sendable {
    public var listening: Bool
    /// To-do #2728: asked to start, and no sound is kept yet: the button says "Wait…".
    public var starting: Bool
    public var refining: Bool
    public var note: String
    public var was: String?
    public var text: String?
    public init(listening: Bool = false, starting: Bool = false, refining: Bool = false, note: String = "", was: String? = nil, text: String? = nil) {
        self.listening = listening; self.starting = starting; self.refining = refining; self.note = note; self.was = was; self.text = text
    }
}

/// Story #281: at most one dictation event on its way to the page. The page draws each one; sent faster than it draws, they
/// queued up in WebKit and the box fell behind his voice, then caught up in a burst. A newer event while one is out waits,
/// merged with any other waiting one (`merge`); the page's answer (`done`) lets the next go. An answer that never comes is
/// let go after `guardSeconds`, so a page that went away cannot stop dictation.
@MainActor public final class DictationPacer {
    public typealias Deliver = (_ event: DictationPageEvent, _ done: @escaping @MainActor () -> Void) -> Void
    public static let guardSeconds = 1.0

    private let deliver: Deliver
    private let now: () -> Double
    private let after: (Double, @escaping @MainActor () -> Void) -> Void
    private var outSince: Double?
    private var seq = 0
    public private(set) var waiting: DictationPageEvent?

    public init(now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
                after: @escaping (Double, @escaping @MainActor () -> Void) -> Void = { s, f in
                    Task { @MainActor in try? await Task.sleep(nanoseconds: UInt64(s * 1_000_000_000)); f() }
                },
                deliver: @escaping Deliver) {
        self.now = now; self.after = after; self.deliver = deliver
    }

    /// The newest state and box change. Never drops held words: a state-only event keeps the waiting change.
    public static func merge(_ waiting: DictationPageEvent, _ newer: DictationPageEvent) -> DictationPageEvent {
        var e = newer
        if newer.text == nil { e.was = waiting.was; e.text = waiting.text }
        else if waiting.text != nil, newer.was == waiting.text { e.was = waiting.was }   // A→B then B→C: A→C
        return e
    }

    public func send(_ e: DictationPageEvent) {
        waiting = waiting.map { Self.merge($0, e) } ?? e
        pump()
    }

    /// The dictation was abandoned (Send, the page going): a waiting change of the box is dropped, its state kept.
    public func dropWords() {
        waiting?.was = nil
        waiting?.text = nil
    }

    private func pump() {
        if let since = outSince, now() - since < Self.guardSeconds { return }
        guard let e = waiting else { outSince = nil; return }
        waiting = nil
        seq += 1
        let mine = seq
        outSince = now()
        deliver(e) { [weak self] in
            guard let self, self.seq == mine, self.outSince != nil else { return }
            self.outSince = nil
            self.pump()
        }
        after(Self.guardSeconds) { [weak self] in
            guard let self, self.seq == mine, self.outSince != nil else { return }
            self.outSince = nil   // no answer: let the next one go
            self.pump()
        }
    }
}
