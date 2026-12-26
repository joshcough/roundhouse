import Foundation
import AVFoundation
import Observation

/// The host's audio source for dictation: a tap on its already-running input engine.
@MainActor public protocol DictationAudio: AnyObject {
    /// Delivers input buffers (any thread) until `stopDictationAudio`. Throws when nothing is listening
    /// or no microphone input exists (a guitar cable hears no voice).
    func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws
    func stopDictationAudio()
    /// The dictation is over for the window: `sent` true when its text was sent (Send), false when the mic was abandoned
    /// (the panel closed or the tab changed). A host that paused something for the microphone may resume it here. Default: nothing.
    func dictationEnded(sent: Bool)
    /// To-do #2728: the system stopped the microphone (headphones in or out, a call): open it again for the same listener.
    /// Throws while it cannot. Default: it cannot.
    func restartDictationAudio() throws
    /// `f` is called when this source notices itself that its microphone stopped. Default: it never does (the listener notices
    /// that no sound comes, a moment later).
    func whenDictationAudioStops(_ f: @escaping @MainActor () -> Void)
}

public extension DictationAudio {
    func dictationEnded(sent: Bool) {}
    func restartDictationAudio() throws { throw DictationError.notListening }
    func whenDictationAudioStops(_ f: @escaping @MainActor () -> Void) {}
}

public enum DictationError: LocalizedError {
    case notListening, noMicrophone, micBusy
    public var errorDescription: String? {
        switch self {
        case .notListening: return "Not listening yet."
        case .noMicrophone: return "Dictation needs the iPad microphone; none is available."
        case .micBusy: return Self.busyWords
        }
    }
    /// What any start failure that is not ours says (#1880): Apple's own text ("Session activation failed") never reaches him.
    public static let busyWords = "Microphone busy, tap Speak again."
    /// The words shown for a failed start: ours as they are, anything else (AVAudioSession, AVAudioEngine) as `busyWords`.
    public static func words(for error: Error) -> String {
        (error as? DictationError)?.errorDescription ?? busyWords
    }
}

/// The seam the window talks to. This base does nothing (no speech framework in this library); the BridgeChatDictation
/// product's `SpeechDictation` is the real one. An app that does not link it has no microphone button.
@MainActor @Observable open class Dictation {
    public enum State: Equatable { case idle, listening, denied, unavailable, failed(String) }
    /// `listening` means sound is really being kept (to-do #2728): whatever is said from then on is in the words.
    public var state: State = .idle
    /// To-do #2728: asked to start, and no sound is kept yet (the permission, the microphone opening).
    public var starting = false
    /// To-do #2728: plain words when some of what was said may not be in the text ("" when all is well).
    public var missed = ""
    /// To-do #2728: called once when the microphone is off after `finish` and the clip is whole (`takeClip`): a tapped Stop
    /// hears a moment more, so the last word is not cut.
    @ObservationIgnored public var onAudioEnd: (() -> Void)?
    public func audioEnded() { let f = onAudioEnd; onAudioEnd = nil; f?() }
    /// To-do #3047: a tapped Stop (`finish`) is still waiting for the last words' final result, so `partial` may be cut short
    /// or hold a guess; false again once it is in (or the wait ran out). An engine that never waits leaves it false.
    public var finishing = false
    /// The longest wait for those last words after Stop, in seconds (the live engine's; the older one waits less).
    public static let lastWordsLimit = 2.0
    /// Everything heard since `start`, all segments joined.
    public var partial = ""
    /// Story #281: when the newest `partial` came and how far behind the voice it was (nil: an engine that does not say).
    public var heard: DictationHeard?
    /// Story #281: recognition segments that ended on their own this dictation (a pause, the time limit), each a new task.
    public var segmentEnds = 0
    /// Phrases to expect (`DictationWords.list`), read when listening starts.
    public var words: [String] = []
    /// Set before `start`: also keep the audio (16 kHz mono) for the Mac's Whisper pass (#1869). Off: nothing is recorded.
    public var recordsClip = false
    public init() {}
    /// The audio of the dictation that just ended (after `stop` or `finish`), handed over once. Default: none.
    open func takeClip() -> DictationClip? { nil }
    /// At launch, in the background: build the on-device custom language model for the host's fixed names (#1869 step 1). Default: nothing.
    open func prepare(modelWords: [String], pronunciations: [DictationPronunciation]) {}
    open func start(audio: DictationAudio) { state = .unavailable }
    /// Idempotent. The text heard so far is kept; anything still on its way is dropped (Send, #395).
    open func stop() {}
    /// A tapped Stop: listening ends at once, but the recognizer's last result for the final words may still land in `partial`
    /// for a moment (the corrected last words used to be lost). Default: `stop()`.
    open func finish() { stop(); audioEnded() }
}
