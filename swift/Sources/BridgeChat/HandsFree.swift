import Foundation
import AVFoundation
import Observation

// Story #323 (docs/plans/2026-12-18-hands-free.md): the app's half of hands-free. The loop itself (listen, send, speak,
// listen, stop words, cards) is the board's pure state machine; here are the pieces a page cannot do, kept pure where
// they can be so they run in `swift test` with no microphone and no voice.

/// When an utterance is over: with at least one word heard, `pause` seconds after the later of the last change of the
/// words and the last voiced audio (so a slow word still being said holds it open).
public struct PauseDetector: Equatable, Sendable {
    /// Seconds of quiet that end an utterance. UserDefaults `handsFreePause` (0.8 to 5) overrides it on a device.
    public var pause: Double
    private var text = ""
    private var lastChange: Double?
    private var lastVoiced: Double?

    public init(pause: Double = PauseDetector.defaultPause) { self.pause = pause }

    public static let defaultPause = 1.6
    public static var tuned: Double {
        let v = UserDefaults.standard.double(forKey: "handsFreePause")
        return v >= 0.8 && v <= 5 ? v : defaultPause
    }

    public mutating func reset() { text = ""; lastChange = nil; lastVoiced = nil }
    /// The words so far (the whole text, as the engine's partials are).
    public mutating func words(_ t: String, at now: Double) {
        if t != text { text = t; lastChange = now }
    }
    /// A buffer the gate called voice.
    public mutating func voiced(at now: Double) { lastVoiced = now }

    /// Story #323 (code review 9): steady noise (a car, music) keeps the gate open, so the voice only holds an utterance open for
    /// `noiseHold` more seconds after the last new word.
    public static let noiseHold = 2.5
    public func ended(at now: Double) -> Bool {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let c = lastChange else { return false }
        return now - max(c, lastVoiced ?? 0) >= pause || now - c >= pause + Self.noiseHold
    }
}

/// Voice or not, from each microphone buffer's level: voiced when `need` of the last `window` buffers are over
/// `thresholdDb` (about 250 of 340 ms at 1024-frame buffers), so a click or a door is not his voice.
public struct VoiceGate: Equatable, Sendable {
    public var thresholdDb: Double
    public let window: Int
    public let need: Int
    private var recent: [Bool] = []

    public init(thresholdDb: Double = VoiceGate.defaultDb, window: Int = 16, need: Int = 12) {
        self.thresholdDb = thresholdDb; self.window = window; self.need = need
    }

    public static let defaultDb = -35.0
    /// UserDefaults `handsFreeGateDb` (-60 to -10) overrides the level on a device.
    public static var tunedDb: Double {
        let v = UserDefaults.standard.double(forKey: "handsFreeGateDb")
        return v >= -60 && v <= -10 ? v : defaultDb
    }

    public mutating func reset() { recent = [] }

    /// One buffer's level; true while the voice is on.
    @discardableResult
    public mutating func feed(db: Double) -> Bool {
        recent.append(db > thresholdDb)
        if recent.count > window { recent.removeFirst(recent.count - window) }
        return voiced
    }

    public var voiced: Bool { recent.filter { $0 }.count >= need }

    /// A buffer's RMS in dBFS (first channel; float samples). Silence is -160.
    public static func level(_ b: AVAudioPCMBuffer) -> Double {
        guard let ch = b.floatChannelData, b.frameLength > 0 else { return -160 }
        let n = Int(b.frameLength)
        var sum: Float = 0
        let p = ch[0]
        for i in 0..<n { sum += p[i] * p[i] }
        return level(rms: Double((sum / Float(n)).squareRoot()))
    }

    public static func level(rms: Double) -> Double { rms > 0 ? max(-160, 20 * log10(rms)) : -160 }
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
