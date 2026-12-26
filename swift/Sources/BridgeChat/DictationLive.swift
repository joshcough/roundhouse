import Foundation

/// Story #281: which recognizer a dictation uses. iOS 26's live engine (SpeechAnalyzer with the keyboard's DictationTranscriber,
/// volatile results) streams words as they are said and runs one session for the whole dictation; the old one
/// (SFSpeechRecognizer) ends a task at a pause or after about a minute, and each new task starts cold, so a sentence went quiet
/// for seconds after every pause. Both stay on the device; the privacy choice and its default do not change with it.
public enum DictationEngine: String, Equatable, Sendable {
    case live, recognizer

    /// UserDefaults `dictationEngine` "recognizer" keeps the old engine (an A/B on the device without a build).
    public static let settingKey = "dictationEngine"

    /// The live engine when the system has it and its English model is on the device; the old one otherwise (a model still
    /// downloading, an older iOS) or when the setting asks for it.
    public static func pick(liveAvailable: Bool, modelInstalled: Bool, setting: String?) -> DictationEngine {
        if setting == DictationEngine.recognizer.rawValue { return .recognizer }
        return liveAvailable && modelInstalled ? .live : .recognizer
    }
}

/// The live engine's text: final stretches stay, the volatile one (the words being said, which the engine still revises)
/// is replaced by each new result and dropped once its final version lands.
public struct DictationLiveText: Equatable, Sendable {
    public private(set) var done = ""
    public private(set) var volatile = ""
    /// The person's own words: one that a later result leaves out is put back (`DictationText.keepingMiddle`).
    public var names: [String] = []
    public init(names: [String] = []) { self.names = names }

    /// Where the volatile words end in the sound (seconds), when the engine said so.
    private var volatileEnd: Double?
    /// Words settled only because later sound was heard: their own final result may still come, and replaces them.
    private var early: (before: String, text: String, end: Double)?

    /// One result; returns everything heard so far. `start` and `end`: the stretch of sound it is about.
    ///
    /// To-do #2728: words on the screen go only when a result about the SAME sound replaces them. A volatile result about later
    /// sound leaves the earlier words; a final one that stops short leaves the words after it; a final one with no words, or
    /// with only the end of what is shown ("wanna buy a pack" for "I don't wanna buy a pack"), does not take the start away.
    public mutating func take(_ text: String, final: Bool, start: Double? = nil, end: Double? = nil) -> String {
        if let s = start, let e = volatileEnd, !volatile.isEmpty, s >= e - 0.05 {
            let mine = (before: done, text: volatile, end: e)
            settle()
            early = mine
        }
        guard final else {
            let was = volatile
            volatile = settled(text, was: was)   // to-do #3330: what is on the screen stays there while the engine still thinks, too
            if text.contains(where: { !$0.isWhitespace }) { volatileEnd = end } else if was.isEmpty { volatileEnd = nil }
            return shown
        }
        if let x = early, let s = start, s < x.end - 0.05 {
            early = nil
            done = x.before
            if let end, end <= x.end + 0.3 {   // about those words alone: the ones being said now stay
                done = Self.join(done, settled(text, was: x.text))
                return shown
            }
            volatile = Self.join(x.text, volatile)
        }
        early = nil   // a final about later sound: the ones before it stand
        let was = volatile, wasEnd = volatileEnd
        volatile = ""; volatileEnd = nil
        done = Self.join(done, settled(text, was: was))
        if let end, let wasEnd, end < wasEnd - 0.3, let rest = DictationText.rest(of: was, after: text) { volatile = rest; volatileEnd = wasEnd }
        return shown
    }

    /// The words being said stay as they are: the engine that would have settled them is gone.
    public mutating func settle() {
        done = Self.join(done, volatile)
        volatile = ""; volatileEnd = nil; early = nil
    }

    private func settled(_ text: String, was: String) -> String {
        guard text.contains(where: { $0.isLetter || $0.isNumber }) else { return was.isEmpty ? text : was }
        return DictationText.keepingStart(of: was, in: DictationText.keepingMiddle(of: was, in: text, names: names))
    }

    public static func == (a: Self, b: Self) -> Bool { a.done == b.done && a.volatile == b.volatile }

    public var shown: String { Self.join(done, volatile) }

    static func join(_ a: String, _ b: String) -> String {
        let x = a.trimmingCharacters(in: .whitespacesAndNewlines), y = b.trimmingCharacters(in: .whitespacesAndNewlines)
        if x.isEmpty { return y }
        if y.isEmpty { return x }
        // the engine begins a new stretch with the full stop of the one before (". The top"): it belongs to the last word
        let stops = y.prefix { ".,!?;:…".contains($0) }
        guard !stops.isEmpty, y.dropFirst(stops.count).first.map(\.isWhitespace) ?? true else { return x + " " + y }
        let rest = y.dropFirst(stops.count).trimmingCharacters(in: .whitespacesAndNewlines)
        let closed = x.last.map { ".,!?;:…".contains($0) } ?? true ? x : x + stops
        return rest.isEmpty ? closed : closed + " " + rest
    }
}
