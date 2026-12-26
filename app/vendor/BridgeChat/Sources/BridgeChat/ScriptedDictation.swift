import Foundation
import AVFoundation

/// A fake dictation engine (review change 11): fixed partials on a timer and a fixed clip, no microphone, no speech framework,
/// no sound. A UI test launch picks it with `NR_FAKE_DICTATION` (UITestLaunch), JSON `{"partials": [..], "every": 0.3, "seconds": 4}`:
/// each partial is the whole text so far, as Apple's are; `seconds` is the clip length handed to the upload (silence).
@MainActor public final class ScriptedDictation: Dictation {
    public struct Script: Decodable, Sendable {
        public var partials: [String]
        public var every: Double?
        public var seconds: Double?
        /// Story #323: one list of partials per start (hands-free listens again and again); after the last, a start hears nothing.
        public var turns: [[String]]?
        /// To-do #3047: the whole text as the recognizer settles it `every` seconds after a tapped Stop (or `lastAfter`), as the real ones do.
        public var last: String?
        public var lastAfter: Double?
        /// The last words never come: `finishing` ends at `lastWordsLimit` with the words heard so far.
        public var never: Bool?
        public init(partials: [String], every: Double? = nil, seconds: Double? = nil, turns: [[String]]? = nil, last: String? = nil, lastAfter: Double? = nil, never: Bool? = nil) { self.partials = partials; self.every = every; self.seconds = seconds; self.turns = turns; self.last = last; self.lastAfter = lastAfter; self.never = never }
    }
    private let script: Script
    private var timer: Task<Void, Never>?
    private var clip: DictationClip?
    private var startedAt = Date()
    /// Starts so far (story #323: which of `turns` the next start plays).
    public private(set) var starts = 0

    public init(script: Script) { self.script = script; super.init() }

    /// The engine a `NR_FAKE_DICTATION` launch asked for, or nil.
    public static func fromLaunch() -> ScriptedDictation? {
        guard let json = UITestLaunch.env("NR_FAKE_DICTATION"), let d = json.data(using: .utf8),
              let s = try? JSONDecoder().decode(Script.self, from: d) else { return nil }
        return ScriptedDictation(script: s)
    }

    public override func start(audio: DictationAudio) {
        guard state != .listening else { return }
        partial = ""; clip = nil; startedAt = Date(); finishing = false
        state = .listening
        let every = script.every ?? 0.3
        let n = starts
        let parts = script.turns.map { t in t.indices.contains(n) ? t[n] : [] } ?? script.partials
        starts += 1
        timer = Task { [weak self] in
            for p in parts {
                try? await Task.sleep(nanoseconds: UInt64(every * 1_000_000_000))
                guard let self, !Task.isCancelled, self.state == .listening else { return }
                self.partial = p
            }
        }
    }

    private func end() {
        timer?.cancel(); timer = nil
        if state == .listening {
            if recordsClip {
                let secs = script.seconds ?? max(1, Date().timeIntervalSince(startedAt))
                clip = DictationClip(samples: [Int16](repeating: 0, count: Int(secs * DictationClip.rate)))
            }
            state = .idle
        }
    }

    public override func stop() { end(); if finishing { finishing = false } }
    public override func finish() {
        let never = script.never == true
        guard state == .listening, never || script.last != nil else { end(); audioEnded(); return }
        let after = never ? Self.lastWordsLimit : script.lastAfter ?? script.every ?? 0.3
        finishing = true
        end()
        audioEnded()
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(after * 1_000_000_000))
            guard let self, !Task.isCancelled, self.finishing else { return }
            if !never, let last = self.script.last { self.partial = last }
            self.finishing = false
        }
    }
    public override func takeClip() -> DictationClip? { defer { clip = nil }; return clip }
}

/// The fake engine's audio source: nothing is opened.
@MainActor public final class SilentDictationAudio: DictationAudio {
    public init() {}
    public func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {}
    public func stopDictationAudio() {}
}
