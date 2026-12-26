import Foundation

/// To-do #3328: the person's own words, so dictation writes them right: the names they say, how those are said, and what the
/// recognizer writes for them. They live in one private file on their own Mac (`<state>/transcribe/words.txt`, docs/transcribe.md),
/// which also feeds the Mac's Whisper pass; the app fetches them (`GET /v1/transcribe/words`) and keeps the last answer for when
/// the Mac is away. None is a normal answer: the code ships no person's names, and everything works with an empty list.
public struct DictationOwnWords: Codable, Equatable, Sendable {
    public struct Said: Codable, Equatable, Sendable { public var word: String; public var sounds: [String] }
    public struct Fix: Codable, Equatable, Sendable { public var heard: String; public var meant: String }

    public var words: [String] = []
    /// X-SAMPA, for the older engine's custom model.
    public var said: [Said] = []
    public var fixUps: [Fix] = []

    /// At most this many words reach an engine, whatever the bridge sent. A long hint list once made the live words late (#1875);
    /// today's live engine was measured with 100 (docs/transcribe.md), and the rest of its list needs room too.
    public static let cap = 60

    public init(words: [String] = [], said: [Said] = [], fixUps: [Fix] = []) { self.words = words; self.said = said; self.fixUps = fixUps }

    /// UserDefaults: the last answer, as JSON.
    public static let key = "dictationOwnWords"
    private static let lock = NSLock()
    nonisolated(unsafe) private static var last: (data: Data, value: DictationOwnWords)?

    /// What is kept; read on every partial result, so the last one read stays decoded.
    public static func kept(_ d: UserDefaults = .standard) -> DictationOwnWords {
        guard let data = d.data(forKey: key) else { return DictationOwnWords() }
        lock.lock(); defer { lock.unlock() }
        if let l = last, l.data == data { return l.value }
        guard var v = try? JSONDecoder().decode(DictationOwnWords.self, from: data) else { return DictationOwnWords() }
        v.words = Array(v.words.prefix(cap))
        last = (data, v)
        return v
    }

    /// Keeps `self`; true when it differs from what was kept.
    @discardableResult
    public func keep(_ d: UserDefaults = .standard) -> Bool {
        guard self != Self.kept(d) else { return false }
        let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
        guard let data = try? enc.encode(self) else { return false }
        d.set(data, forKey: Self.key)
        return true
    }

    public var fixUpPairs: [DictationText.FixUp] { fixUps.map { ($0.heard, $0.meant) } }
    public var pronunciations: [DictationPronunciation] { said.map { DictationPronunciation($0.word, $0.sounds) } }
}

public extension BridgeClient {
    /// GET /v1/transcribe/words: nil when this bridge has no such list (no file, or an older bridge).
    func ownWords() async throws -> DictationOwnWords? {
        struct Answer: Decodable { var own: Bool?; var words: [String]?; var said: [DictationOwnWords.Said]?; var fixUps: [DictationOwnWords.Fix]? }
        let (status, t) = try await exchange(request("GET", "/v1/transcribe/words", timeout: DictationRefine.probeSecondsRelay))
        guard status == 200, let a = try? JSONDecoder().decode(Answer.self, from: Data(t.utf8)), a.own == true else { return nil }
        return DictationOwnWords(words: Array((a.words ?? []).prefix(DictationOwnWords.cap)), said: a.said ?? [], fixUps: a.fixUps ?? [])
    }
}
