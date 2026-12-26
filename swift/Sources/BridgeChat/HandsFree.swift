import Foundation
import AVFoundation
import Observation

// Story #323 (docs/plans/2026-12-18-hands-free.md): the app's half of hands-free. The loop itself (listen, send, speak,
// listen, stop words, cards) is the board's pure state machine; here are the pieces a page cannot do, kept pure where
// they can be so they run in `swift test` with no microphone and no voice.

/// When an utterance is over, judged by the words the recogniser gives (to-do #3255): with at least one word heard, `pause`
/// seconds after the last word was said, or after his voice when that lasts longer (a slow word still being said). In a
/// noisy room the voice seems never to end, so nothing holds an utterance open longer than `most` beyond that.
public struct PauseDetector: Equatable, Sendable {
    /// Seconds of quiet that end an utterance. UserDefaults `handsFreePause` (0.8 to 5) overrides it on a device.
    public var pause: Double
    private var text = ""
    private var lastWord: Double?      // when his newest word ended
    private var lastChange: Double?    // when the words last changed here (they come a moment after he said them)
    private var lastVoiced: Double?

    public init(pause: Double = PauseDetector.defaultPause) { self.pause = pause }

    /// The words themselves come 0.3 to 0.6 s after they are said, so this is about 1.3 to 1.6 s of quiet (tools/hands-free-replay.sh).
    public static let defaultPause = 1.0
    public static var tuned: Double {
        let v = UserDefaults.standard.double(forKey: "handsFreePause")
        return v >= 0.8 && v <= 5 ? v : defaultPause
    }
    /// The longest an utterance stays open after its last word, whatever the room sounds like, beyond `pause`.
    public static let most = 1.0
    /// Words that changed this recently may still be changing.
    public static let settle = 0.5
    /// From this much quiet on the screen says that it is about to send.
    public static let endingAfter = 0.6

    /// Why an utterance ended (the stage log): quiet, or the last word was long ago while the room stayed loud.
    public enum End: String, Sendable { case quiet, noisyRoom }

    public mutating func reset() { text = ""; lastWord = nil; lastChange = nil; lastVoiced = nil }

    /// The words so far (the whole text, as the engine's partials are). `spokenEnd`: when the newest was said, if the engine
    /// tells. A full stop or a capital that comes after the pause is no new word.
    public mutating func words(_ t: String, spokenEnd: Double? = nil, at now: Double) {
        let n = HandsFreeSpeech.normal(t)
        guard n != text else { return }
        text = n
        lastChange = now
        lastWord = max(lastWord ?? 0, min(spokenEnd ?? now, now))
    }
    /// A buffer the gate called voice.
    public mutating func voiced(at now: Double) { lastVoiced = now }

    public var hasWords: Bool { !text.isEmpty }

    public func end(at now: Double) -> End? {
        guard hasWords, let w = lastWord, let c = lastChange, now - c >= Self.settle else { return nil }
        if now - max(w, lastVoiced ?? 0) >= pause { return .quiet }
        return now - w >= pause + Self.most ? .noisyRoom : nil
    }
    public func ended(at now: Double) -> Bool { end(at: now) != nil }

    /// Quiet after words: it is about to be sent.
    public func ending(at now: Double) -> Bool {
        guard hasWords, let w = lastWord else { return false }
        return now - max(w, lastVoiced ?? 0) >= Self.endingAfter
    }
}

/// Voice or not, from each microphone buffer's level: voiced when at least `need` of the last `window` seconds were over the
/// level, so a click or a door is not his voice. Counted in seconds (to-do #3255): an iPad gives 100 ms buffers whatever
/// size was asked for, and 12 of 16 of those were 1.2 s of shouting, not the 0.25 s meant.
///
/// The level follows the room: it is `overRoom` dB over the quietest tenth of the last seconds. A fixed one called a fan or a
/// car his voice, for ever, and called a soft voice nothing.
public struct VoiceGate: Equatable, Sendable {
    /// The level until the room is known, and the lowest one for a barge-in (what is left of the app's own voice is under it).
    public var thresholdDb: Double
    /// `false`: never under `thresholdDb` (a barge-in).
    public let follows: Bool
    public let window: Double
    public let need: Double
    private struct Bit: Equatable, Sendable { var db: Double; var on: Bool; var seconds: Double }
    private var recent: [Bit] = []
    private var room: [Bit] = []

    public init(thresholdDb: Double = VoiceGate.defaultDb, follows: Bool = true, window: Double = 0.35, need: Double = 0.24) {
        self.thresholdDb = thresholdDb; self.follows = follows; self.window = window; self.need = need
    }

    public static let defaultDb = -35.0
    static let overRoom = 9.0, lowest = -52.0, highest = -12.0, roomSeconds = 8.0, roomKnownAfter = 0.5
    /// UserDefaults `handsFreeGateDb` (-60 to -10) overrides the level on a device.
    public static var tunedDb: Double {
        let v = UserDefaults.standard.double(forKey: "handsFreeGateDb")
        return v >= -60 && v <= -10 ? v : defaultDb
    }

    /// Forgets the voice, not the room.
    public mutating func reset() { recent = [] }

    /// How loud the room is with nobody talking (nil: not known yet).
    public var roomDb: Double? {
        guard room.reduce(0, { $0 + $1.seconds }) >= Self.roomKnownAfter else { return nil }
        let s = room.map(\.db).sorted()
        return s[s.count / 10]
    }
    public var level: Double {
        guard let r = roomDb else { return thresholdDb }
        let l = min(Self.highest, max(Self.lowest, r + Self.overRoom))
        return follows ? l : max(thresholdDb, l)
    }

    /// One buffer's level; true while the voice is on.
    @discardableResult
    public mutating func feed(db: Double, seconds: Double) -> Bool {
        guard seconds > 0 else { return voiced }
        recent.append(Bit(db: db, on: db > level, seconds: seconds))
        while recent.count > 1, recent.dropFirst().reduce(0, { $0 + $1.seconds }) >= window { recent.removeFirst() }
        room.append(Bit(db: db, on: false, seconds: seconds))
        var all = room.reduce(0) { $0 + $1.seconds }
        while all > Self.roomSeconds, room.count > 1 { all -= room.removeFirst().seconds }
        return voiced
    }

    public var voiced: Bool { recent.reduce(0) { $0 + ($1.on ? $1.seconds : 0) } >= need }

    /// A buffer's RMS in dBFS (first channel; float samples). Silence is -160.
    public static func level(_ b: AVAudioPCMBuffer) -> Double {
        guard let ch = b.floatChannelData, b.frameLength > 0 else { return -160 }
        return level(rms: Double(MonoMic.rms(ch[0], Int(b.frameLength), b.stride)))
    }

    public static func level(rms: Double) -> Double { rms > 0 ? max(-160, 20 * log10(rms)) : -160 }

    /// For the little bar on the screen: 0 (silence) to 1 (loud).
    public static func bar(_ db: Double) -> Double { min(1, max(0, (db + 60) / 45)) }
}

/// Buffers held while no recogniser takes them (the recogniser starts a moment after it is asked for: the permission
/// check, the live engine's start), so the first words of a turn are not lost. At most `maxSeconds`.
public struct HeldAudio<Buffer> {
    public let maxSeconds: Double
    public private(set) var items: [(at: Double, buffer: Buffer)] = []

    public init(maxSeconds: Double = 5) { self.maxSeconds = maxSeconds }

    public mutating func add(_ b: Buffer, at now: Double) {
        items.append((now, b))
        if let first = items.firstIndex(where: { now - $0.at <= maxSeconds }), first > 0 { items.removeFirst(first) }
    }
    /// Keep only what came in the last `seconds` (a barge-in keeps the start of his first word).
    public mutating func keepLast(_ seconds: Double, now: Double) { items.removeAll { now - $0.at > seconds } }
    public mutating func clear() { items = [] }
    /// Everything held, oldest first; the hold is empty after.
    public mutating func take() -> [Buffer] { defer { items = [] }; return items.map(\.buffer) }
}

/// A note's words as hands-free reads them: `SpeechText.plain`, at most `maxChars` (cut at a word), then a line that
/// says the rest is on the screen.
public enum HandsFreeSpeech {
    public static let maxChars = 1500
    public static let more = "The rest is on screen."

    public static func words(_ markdown: String) -> String {
        let plain = SpeechText.plain(markdown)
        guard plain.count > maxChars else { return plain }
        var cut = String(plain.prefix(maxChars))
        if let space = cut.lastIndex(where: { $0 == " " || $0 == "\n" }) { cut = String(cut[..<space]) }
        return cut.trimmingCharacters(in: .whitespacesAndNewlines) + "… " + more
    }

    /// The page's stop words, as the page matches them (Component.HandsFree.stopPhrase): the app never sends them either.
    public static func normal(_ s: String) -> String {
        s.lowercased().unicodeScalars.map { CharacterSet.letters.contains($0) || CharacterSet.decimalDigits.contains($0) ? String($0) : " " }
            .joined().split(separator: " ").joined(separator: " ")
    }
}

/// The fake voice of a UI-test launch, `NR_FAKE_SPEECH` = `{"seconds": 2, "bargeIn": [1]}`: each reading "lasts"
/// `seconds`; the readings listed (1 is the first) are cut off halfway by a pretend barge-in.
public struct FakeSpeech: Decodable, Equatable, Sendable {
    public var seconds: Double?
    public var bargeIn: [Int]?
    public init(seconds: Double? = nil, bargeIn: [Int]? = nil) { self.seconds = seconds; self.bargeIn = bargeIn }

    public static func fromLaunch() -> FakeSpeech? {
        guard let json = UITestLaunch.env("NR_FAKE_SPEECH"), let d = json.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(FakeSpeech.self, from: d)
    }
}

/// The voice of hands-free. A silent one (any test or simulator launch) never makes a synthesizer: it records the words
/// and says it is done after `silentSeconds`, and may pretend a barge-in (`FakeSpeech`).
@MainActor @Observable
public final class HandsFreeVoice {
    public let silent: Bool
    public private(set) var speakingId: String?
    /// Silent only: what would have been read, in order.
    public private(set) var spoken: [String] = []
    @ObservationIgnored private let makeEngine: @MainActor () -> SpeechEngine
    @ObservationIgnored private var engine: SpeechEngine?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private let fake: FakeSpeech
    @ObservationIgnored public var silentSeconds: Double
    /// A pretend barge-in of a silent voice (the app treats it as the gate's).
    @ObservationIgnored public var onFakeBargeIn: (@MainActor () -> Void)?

    public init(silent: Bool, fake: FakeSpeech = FakeSpeech(), makeEngine: @escaping @MainActor () -> SpeechEngine) {
        self.silent = silent; self.fake = fake; self.makeEngine = makeEngine
        self.silentSeconds = fake.seconds ?? 1.5
    }

    /// True once a real voice was made (a silent voice never makes one: the tests assert it).
    public var madeEngine: Bool { engine != nil }

    /// Reads `text`; `done` runs once when it finished by itself (never after `stop`).
    public func speak(id: String, text: String, done: @escaping @MainActor () -> Void) {
        stop()
        turn += 1
        let mine = turn
        speakingId = id
        if silent {
            spoken.append(text)
            let n = spoken.count, secs = silentSeconds
            let cut = fake.bargeIn?.contains(n) ?? false
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64((cut ? secs / 2 : secs) * 1_000_000_000))
                guard let self, self.turn == mine else { return }
                if cut { self.onFakeBargeIn?() } else { self.speakingId = nil; done() }
            }
            return
        }
        let e = engine ?? makeEngine()
        engine = e
        e.speak(text) { [weak self] in
            guard let self, self.turn == mine else { return }
            self.speakingId = nil
            done()
        }
    }

    public func stop() {
        turn += 1
        engine?.stop()
        speakingId = nil
    }
}
