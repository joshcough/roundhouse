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
    public init() {}

    /// One result; returns everything heard so far.
    public mutating func take(_ text: String, final: Bool) -> String {
        if final { done = Self.join(done, text); volatile = "" } else { volatile = text }
        return shown
    }

    public var shown: String { Self.join(done, volatile) }

    static func join(_ a: String, _ b: String) -> String {
        let x = a.trimmingCharacters(in: .whitespacesAndNewlines), y = b.trimmingCharacters(in: .whitespacesAndNewlines)
        if x.isEmpty { return y }
        if y.isEmpty { return x }
        return x + " " + y
    }
}
