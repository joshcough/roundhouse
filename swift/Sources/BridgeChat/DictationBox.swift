import Foundation
import Observation

/// One dictation and the box its words go into (to-do #3292): the message box (AIWindow) and the screenshot sheet's note
/// (CaptureToChat) each have one, over the same code. `read` and `write` are the box. The view calls `show` when the engine's
/// `partial` or `state` changes.
@MainActor @Observable public final class DictationBox {
    @ObservationIgnored let engine: Dictation
    @ObservationIgnored let audio: DictationAudio?
    @ObservationIgnored private let host: ChatHost
    @ObservationIgnored private let refiner: DictationRefiner
    /// May this dictation's sound go to the Mac's Whisper pass (review change 9)?
    @ObservationIgnored private let usesMac: () -> Bool
    @ObservationIgnored private let read: () -> String
    @ObservationIgnored private let write: (String) -> Void
    @ObservationIgnored private var base = ""
    /// The box as dictation last wrote it: a late final result after Stop never overwrites what was typed since.
    @ObservationIgnored private var shown = ""
    /// The dictated part of the box and the Mac's text for it (#1869, `DictatedPart`).
    @ObservationIgnored private var part: DictatedPart?
    /// Send ends the dictation: words the recognizer delivers after it are dropped, never typed back into the emptied box (#395).
    private(set) var sent = false
    /// A Send waits for the last words (`lastWords`).
    private(set) var settling = false

    init(engine: Dictation, audio: DictationAudio?, host: ChatHost, refiner: DictationRefiner, usesMac: @escaping () -> Bool,
         read: @escaping () -> String, write: @escaping (String) -> Void) {
        self.engine = engine; self.audio = audio; self.host = host; self.refiner = refiner; self.usesMac = usesMac; self.read = read; self.write = write
    }

    /// The app's microphone and engine, or a UI test's fake ones (review change 11): scripted words and clip, no microphone, no sound.
    static func source(audio: DictationAudio?, engine: (() -> Dictation)?) -> (audio: DictationAudio?, engine: Dictation) {
        if let fake = ScriptedDictation.fromLaunch() { return (SilentDictationAudio(), fake) }
        return (engine == nil ? nil : audio, engine?() ?? Dictation())
    }

    /// No audio to listen to: no Speak.
    var offered: Bool { audio != nil }
    var listening: Bool { engine.state == .listening }
    /// Speak was tapped and no sound is kept yet: a word said now is lost.
    var starting: Bool { engine.starting && !listening }
    /// The microphone, or its last words, are still at work.
    var busy: Bool { listening || starting || engine.finishing || refiner.refining }
    /// Why it does not listen, in words.
    var refusal: String? {
        switch engine.state {
        case .denied: "Speech recognition is off. Turn it on in Settings."
        case .unavailable: "Speech recognition is not available right now."
        case .failed(let m): m
        default: nil
        }
    }
    /// The Mac's pass is at work on the words in the box: "refining…".
    var refining: Bool { refiner.phase == .refining && !sent }

    /// The button: Speak, or Stop.
    func toggle() { if listening { stop() } else { start() } }

    func start() {
        guard let audio else { return }
        base = read(); shown = base; sent = false
        engine.onAudioEnd = nil
        engine.words = DictationWords.list(host: host.dictationWords())
        engine.recordsClip = refiner.begin(allowed: usesMac())
        part = DictatedPart(generation: refiner.generation, base: base)
        refiner.onText = { [weak self] gen, raw in self?.macText(gen, raw) }   // whoever listens last gets the Mac's words
        engine.start(audio: audio)
    }

    /// The clip is whole only once the microphone is off, a moment after the tap (to-do #2728): then it goes to the Mac.
    func stop() {
        guard listening else { if starting { engine.stop() }; return }
        let gen = refiner.generation
        engine.onAudioEnd = { [weak self] in
            guard let self, self.refiner.generation == gen else { return }
            self.submitClip()
        }
        engine.finish()
    }

    /// The heard text into the box: fix-ups while listening (#1320 plan), repeat removal too once the dictation has ended.
    /// Once the Mac's text is in, Apple's late results never overwrite it (`DictatedPart`).
    func show(ended: Bool? = nil) {
        guard !sent else { return }
        let done = ended ?? !listening
        if done, read() != shown { return }
        let fix = host.dictationFixUps
        let heard = done ? DictationText.clean(engine.partial, extra: fix) : DictationText.fixUp(engine.partial, extra: fix)
        var p = part ?? DictatedPart(generation: -1, base: base)
        if let d = p.apple(heard, draft: read(), ended: done) { write(d); shown = d }
        part = p
    }

    /// The message box's Send stops the mic first, so it cannot keep filling the box with what was already sent (#395). While the
    /// Mac still works on the words: what waits for its better text (#1869), for `AIWindowModel.sendWhenRefined`. nil: send the box.
    func send() -> (@MainActor () async -> String?)? {
        if listening { show(ended: true); sent = true; engine.onAudioEnd = nil; engine.stop(); submitClip() }
        else if engine.finishing { sent = true; engine.onAudioEnd = nil; engine.stop() }
        let r = refiner
        if r.refining, let p = part, p.untouched(read()), let wait = r.claim() {
            let base = p.base, fix = host.dictationFixUps, heard = DictationText.clean(engine.partial, extra: fix)
            return {
                guard let mac = await wait() else { return nil }
                let final = DictationText.merge(base: base, partial: DictationText.fromMac(mac.text, heard: heard, extra: fix))
                r.reportSent(final: final, engine: "mac", clip: mac.clip)
                return final
            }
        }
        if r.refining { r.cancel() }   // he edited the box since Stop: his words go as they are
        else if part?.mac != nil, part?.untouched(read()) == true { r.reportSent(final: read(), engine: "mac") }
        return nil
    }

    /// The longest a message waits for the Mac's correction once the device's own words are in (as the board: BoardDictation.macWait).
    static let macWait = 1.5
    /// A Send that waits for every word (to-do #3270): the microphone off, the device's last words in the box, and the Mac's when they
    /// come soon. Nothing is written to the box after it. The engine bounds its own wait.
    func lastWords() async {
        guard part != nil else { return }   // nothing was dictated
        settling = true
        defer { settling = false }
        if listening || starting { stop() }
        while engine.finishing, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(30)) }
        show(ended: true)
        let until = ContinuousClock.now + .seconds(Self.macWait)
        while refiner.refining, ContinuousClock.now < until, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(30)) }
        guard !Task.isCancelled else { return }   // the sheet took it back: the words may still land
        if refiner.refining { refiner.cancel() }
        else if part?.mac != nil, part?.untouched(read()) == true { refiner.reportSent(final: read(), engine: "mac") }
        sent = true
    }

    /// The dictation was abandoned (tab change, panel closed, Paste): its clip is thrown away, never uploaded.
    /// `boxGone`: its box is another one's from now, so not even the words so far are tidied up in it.
    func abandon(boxGone: Bool = false) {
        let was = busy
        if boxGone { sent = true }
        engine.onAudioEnd = nil
        engine.stop()
        _ = engine.takeClip()
        if was { refiner.cancel() }
    }

    /// Stop or Send: the clip (if one was recorded) goes to the Mac.
    private func submitClip() {
        refiner.submit(clip: engine.takeClip(), apple: engine.partial, words: engine.words, app: host.appId)
    }

    /// The Mac's words for dictation `gen` replace the dictated part, unless he edited the box since (his edit wins).
    private func macText(_ gen: Int, _ raw: String) {
        guard !sent, var p = part else { return }
        let fix = host.dictationFixUps
        let clean = DictationText.fromMac(raw, heard: DictationText.clean(engine.partial, extra: fix), extra: fix)
        if let d = p.mac(clean, generation: gen, draft: read()) { write(d); shown = d }
        part = p
    }
}
