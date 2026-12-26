import AVFoundation
import Foundation
import Observation
import SwiftUI
import UIKit
import BridgeChat

/// Story #323 (docs/plans/2026-12-18-hands-free.md): the app's half of hands-free. The page's loop (Component.HandsFree)
/// decides; this does what a page cannot: the microphone and recogniser (BoardDictation's, with its own echo-cancelled
/// audio), the end of an utterance (`PauseDetector`), the voice (`HandsFreeVoice`), barge-in (`VoiceGate`), and the
/// session's lifecycle. It never listens or speaks unless the app is in front, keeps the screen awake only while it is
/// on, and ends by itself (telling the page why) when the app leaves the screen, a sheet opens, the audio is
/// interrupted, or the capsule's Stop is pressed. Not offered to anybody for now (`offered`). It has no way to decide an Allow / Deny card.
@MainActor @Observable
final class BoardHandsFree {
    enum Phase: Equatable { case off, quiet, listening, finishing, speaking(id: String, bargeIn: Bool) }

    @ObservationIgnored let dictation: BoardDictation
    @ObservationIgnored var audio: HandsFreeAudioSource
    @ObservationIgnored let voice: HandsFreeVoice
    /// Hands a script to the page (the view sets it).
    @ObservationIgnored var send: (String) -> Void = { _ in }
    @ObservationIgnored var inFront: () -> Bool = { UIApplication.shared.applicationState == .active }
    /// The screen stays awake while hands-free is on (nobody touches it; auto-lock would end the loop). Tests swap it.
    @ObservationIgnored var keepAwake: (Bool) -> Void = { UIApplication.shared.isIdleTimerDisabled = $0 }
    @ObservationIgnored var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    /// Seconds of no words after which a listen ends as silence (the page listens again).
    @ObservationIgnored var silenceAfter = 30.0

    /// The session is open (the native capsule shows when the page's own Stop cannot be seen: MicSign).
    private(set) var on = false
    private(set) var phase: Phase = .off

    @ObservationIgnored private var pause = PauseDetector(pause: PauseDetector.tuned)
    @ObservationIgnored private var gate = VoiceGate(thresholdDb: VoiceGate.tunedDb)
    @ObservationIgnored private var watch: Task<Void, Never>?
    @ObservationIgnored private var listenAt = 0.0
    @ObservationIgnored private var sawListening = false
    @ObservationIgnored private var heldFromVoiceEnd = false
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    init(dictation: BoardDictation, audio: HandsFreeAudioSource, voice: HandsFreeVoice) {
        self.dictation = dictation; self.audio = audio; self.voice = voice
        audio.onLevel = { [weak self] db in self?.level(db) }
        voice.onFakeBargeIn = { [weak self] in self?.bargeIn() }
        let c = NotificationCenter.default
        let why = "the audio was interrupted"
        observers = [
            c.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
                let began = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init) == .began
                MainActor.assumeIsolated { if began { self?.end(why: why) } }
            },
            c.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.end(why: why) }
            },
            c.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] n in
                let gone = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init) == .oldDeviceUnavailable
                MainActor.assumeIsolated { if gone { self?.end(why: why) } }
            },
        ]
    }

    /// To-do #3256: hands-free does not work on a real iPad yet, so nobody is offered it: the page then draws no button, no
    /// words and no room for it. This is the one switch. Whoever repairs it sets `ready` to true, or tries it first on one
    /// device: UserDefaults `handsFreeOffered` (a launch argument, `-handsFreeOffered YES`, works too).
    static let ready = false
    static let offerKey = "handsFreeOffered"

    /// Offered (once ready) on an iPhone or iPad whose app dictates; never on a Mac (no switch there in this story).
    static func offered(_ d: UserDefaults = .standard) -> Bool {
        guard ready || d.bool(forKey: offerKey) else { return false }
        #if targetEnvironment(macCatalyst)
        return false
        #else
        return BoardDictation.offered && !ProcessInfo.processInfo.isiOSAppOnMac
        #endif
    }

    /// Silent (no audio engine, no synthesizer) on any simulator, whatever the launch (its voice and microphone are this
    /// Mac's), and on any test or fake-dictation launch.
    static var silent: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return NoteSpeaker.silentLaunch || ScriptedDictation.fromLaunch() != nil
        #endif
    }

    static func make(dictation: BoardDictation) -> BoardHandsFree {
        let silent = Self.silent
        let audio: HandsFreeAudioSource = silent ? SilentHandsFreeAudio() : HandsFreeAudio()
        let voice = HandsFreeVoice(silent: silent, fake: FakeSpeech.fromLaunch() ?? FakeSpeech()) { SystemSpeech(appSession: true) }
        return BoardHandsFree(dictation: dictation, audio: audio, voice: voice)
    }

    // MARK: the page's asks

    func handle(_ a: BoardNative.HandsFreeAction) {
        switch a {
        case .listen: listen()
        case .speak(let id, let text, let barge): speak(id: id, text: text, bargeIn: barge)
        case .quiet: quiet()
        case .end: end(why: nil)
        }
    }

    /// Code review 2: a refusal on the first ask is still told to the page (it already shows Listening).
    private func open() -> Bool {
        guard inFront() else { end(why: "the app is not in front", always: true); return false }
        if on { return true }
        dictation.cancel()   // code review 6: a plain Speak still running gives up the microphone first
        do { try audio.open() } catch {
            end(why: DictationError.words(for: error), always: true); return false
        }
        on = true
        keepAwake(true)
        return true
    }

    func listen() {
        guard open() else { return }
        voice.stop()
        // code review 14: after a reading ended by itself the hold runs from the voice's end (his first words); otherwise it is stale
        if phase != .listening && !heldFromVoiceEnd { audio.clearHeld() }
        heldFromVoiceEnd = false
        startRecognition()
    }

    func speak(id: String, text: String, bargeIn: Bool) {
        guard open() else { return }
        stopRecognition()
        gate.reset()
        let barge = bargeIn && (audio.echoCancelled || Self.silent)
        let words = HandsFreeSpeech.words(text)
        guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {   // code review 7: nothing to say (only code or a picture)
            voice.stop(); phase = .quiet; send(BoardNative.handsFreeScript("spoke", id: id)); return
        }
        phase = .speaking(id: id, bargeIn: barge)
        voice.speak(id: id, text: words) { [weak self] in
            guard let self, self.phase == .speaking(id: id, bargeIn: barge) else { return }
            self.audio.clearHeld()   // the voice's own tail
            self.heldFromVoiceEnd = true
            self.phase = .quiet
            self.send(BoardNative.handsFreeScript("spoke", id: id))
        }
    }

    func quiet() {
        stopRecognition()
        voice.stop()
        if on { phase = .quiet }
    }

    /// Everything off. `why` nil: the page asked (it already knows); else the page is told why ("" for his own Stop).
    /// Code review 3: when it is already off nothing is touched (a sheet or a route change must not cancel a plain Speak);
    /// `always` tells the page even then (a refused first ask).
    func end(why: String?, always: Bool = false) {
        let was = on || phase != .off
        guard was else {
            if always, let why { send(BoardNative.handsFreeScript("ended", why: why)) }
            return
        }
        watch?.cancel(); watch = nil
        dictation.cancel()
        voice.stop()
        if on { audio.close() }
        on = false
        phase = .off
        keepAwake(false)
        if was, let why { send(BoardNative.handsFreeScript("ended", why: why)) }
    }

    /// The scene changed: background always ends it; inactive ends it while it listens or speaks, but not while a start
    /// waits on the permission alert (that alert makes the scene inactive).
    func scene(_ phase: ScenePhase) {
        guard on else { return }
        switch phase {
        case .background: end(why: "the app left the screen")
        case .inactive where !dictation.isStarting: end(why: "the app left the screen")
        default: break
        }
    }

    // MARK: inside

    private func startRecognition() {
        if dictation.engine.state == .listening { dictation.cancel() }
        pause = PauseDetector(pause: PauseDetector.tuned)
        gate.reset()
        listenAt = now()
        sawListening = false
        phase = .listening
        dictation.start(draft: "", audio: audio, handsFree: true)
        watch?.cancel()
        watch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard let self, !Task.isCancelled, self.phase == .listening else { return }
                self.check()
            }
        }
    }

    private func stopRecognition() {
        watch?.cancel(); watch = nil
        if phase == .listening || phase == .finishing || dictation.engine.state == .listening || dictation.isStarting { dictation.cancel() }
    }

    /// Every 100 ms while listening: a refusal ends it; words then a pause end the utterance; nothing for a while is silence.
    private func check() {
        let e = dictation.engine, t = now()
        switch e.state {
        case .denied, .unavailable, .failed:
            end(why: Self.refusal(e.state)); return
        case .listening: sawListening = true
        case .idle:
            // the engine stopped by itself (its own quiet limit): what it heard is the utterance, or it was silence
            if sawListening { utteranceEnded(); return }
        }
        pause.words(e.partial, at: t)
        if pause.ended(at: t) { utteranceEnded(); return }
        if e.partial.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, t - listenAt >= silenceAfter {
            stopRecognition()
            phase = .quiet
            send(BoardNative.handsFreeScript("silence"))
        }
    }

    static func refusal(_ s: Dictation.State) -> String {
        switch s {
        case .denied: return "Speech recognition is off. Turn it on in Settings"
        case .unavailable: return "Speech recognition is not available right now"
        case .failed(let m): return m.hasSuffix(".") ? String(m.dropLast()) : m
        default: return ""
        }
    }

    /// The pause came: the recogniser gets its last words (finish), then the cleaned words go to the page.
    private func utteranceEnded() {
        watch?.cancel(); watch = nil
        phase = .finishing
        dictation.stop()
        Task { [weak self] in
            guard let self else { return }
            var last = self.dictation.engine.partial, still = 0.0, waited = 0.0
            while (self.dictation.engine.finishing && waited < 13) || (still < 0.4 && waited < 1.5) {   // to-do #2728: not before the engine's last words are in
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard self.phase == .finishing else { return }
                waited += 0.1
                let p = self.dictation.engine.partial
                if p == last { still += 0.1 } else { last = p; still = 0 }
            }
            guard self.phase == .finishing else { return }
            let words = self.dictation.heardText()
            self.dictation.cancel()
            self.phase = .quiet
            self.send(BoardNative.handsFreeScript(words.isEmpty ? "silence" : "heard", text: words.isEmpty ? nil : words))
        }
    }

    /// A buffer's level (main actor): while listening it holds an utterance open; while a reading that allows it plays,
    /// sustained voice is a barge-in.
    private func level(_ db: Double) {
        let voiced = gate.feed(db: db)
        switch phase {
        case .listening where voiced: pause.voiced(at: now())
        case .speaking(_, true) where voiced: bargeIn()
        default: break
        }
    }

    /// His voice over a reading: the voice stops at once, the recogniser starts with the start of his word, the page hears.
    private func bargeIn() {
        guard case .speaking(_, true) = phase else { return }
        voice.stop()
        audio.keepHeld(seconds: 0.6)
        startRecognition()
        send(BoardNative.handsFreeScript("bargeIn"))
    }
}
