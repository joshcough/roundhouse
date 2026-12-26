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

    /// To-do #3255: may the app use the microphone, and the question to him (tests answer both).
    @ObservationIgnored var micAllowed: () -> Bool? = { BoardHandsFree.silent ? true : BoardHandsFree.microphone() }
    @ObservationIgnored var askMic: () async -> Bool = { await AVAudioApplication.requestRecordPermission() }
    /// What happened, step by step, without a word he said (Settings > Dictation copies it).
    @ObservationIgnored var log = HandsFreeLog()
    /// What the page was last told it is doing (`Stage`).
    @ObservationIgnored private(set) var stage: Stage?
    @ObservationIgnored private var asking: Task<Void, Never>?
    @ObservationIgnored private var beat: Task<Void, Never>?
    @ObservationIgnored private var lastBar = 0.0
    @ObservationIgnored private var barAt = 0.0

    /// The session is open (the native capsule shows when the page's own Stop cannot be seen: MicSign).
    private(set) var on = false
    private(set) var phase: Phase = .off

    @ObservationIgnored private var pause = PauseDetector(pause: PauseDetector.tuned)
    @ObservationIgnored private var gate = VoiceGate(thresholdDb: VoiceGate.tunedDb)
    @ObservationIgnored private var bargeGate = VoiceGate(thresholdDb: VoiceGate.tunedDb, follows: false)
    @ObservationIgnored private var watch: Task<Void, Never>?
    @ObservationIgnored private var listenAt = 0.0
    @ObservationIgnored private var sawListening = false
    @ObservationIgnored private var heldFromVoiceEnd = false
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    init(dictation: BoardDictation, audio: HandsFreeAudioSource, voice: HandsFreeVoice) {
        self.dictation = dictation; self.audio = audio; self.voice = voice
        audio.onLevel = { [weak self] db, seconds in self?.level(db, seconds) }
        audio.onNote = { [weak self] in self?.log.add($0) }
        audio.onDead = { [weak self] why in self?.end(why: why) }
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

    /// To-do #3256: the one switch of the offer. Off, the page draws no button, no words and no room for hands-free. Off
    /// until a real iPad has heard, sent and read with to-do #3255's repair. One device can differ: UserDefaults
    /// `handsFreeOffered` (or the launch argument `-handsFreeOffered YES`).
    static let ready = false
    static let offerKey = "handsFreeOffered"

    /// Offered (once ready) on an iPhone or iPad whose app dictates; never on a Mac (no switch there in this story).
    static func offered(_ d: UserDefaults = .standard) -> Bool {
        guard d.object(forKey: offerKey) == nil ? ready : d.bool(forKey: offerKey) else { return false }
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
        let audio: HandsFreeAudioSource = silent ? SilentHandsFreeAudio()
            : HandsFreeAudio(rig: HandsFreeRig(), wantsEcho: { UserDefaults.standard.object(forKey: "handsFreeBargeIn") as? Bool ?? true })
        let voice = HandsFreeVoice(silent: silent, fake: FakeSpeech.fromLaunch() ?? FakeSpeech()) { SystemSpeech(appSession: true) }
        return BoardHandsFree(dictation: dictation, audio: audio, voice: voice)
    }

    static func microphone() -> Bool? {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .denied: return false
        default: return nil
        }
    }
    static let micOff = "the microphone is off for Roundhouse. In the Settings app open Apps, then Roundhouse, and turn on Microphone"

    // MARK: what it is doing (to-do #3255)

    /// What the page's line says while the app listens (Component.HandsFree.stateLine).
    enum Stage: String { case permission, opening, listening, hearing, ending }

    private func tell(_ s: Stage) {
        guard s != stage else { return }
        stage = s
        log.add("stage \(s.rawValue)")
        send(BoardNative.handsFreeScript("stage", text: s.rawValue))
    }

    /// The little bar beside the line: only what the microphone gives moves it. Ten times a second at most.
    private func bar(_ db: Double) {
        let v = (VoiceGate.bar(db) * 20).rounded() / 20, t = now()
        guard v != lastBar, t - barAt >= 0.09 else { return }
        lastBar = v; barAt = t
        send(BoardNative.handsFreeLevelScript(v))
    }

    private static var about: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?", b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "Roundhouse \(v) (\(b)), \(UIDevice.current.systemName) \(UIDevice.current.systemVersion), \(UIDevice.current.model)"
    }

    // MARK: the page's asks

    func handle(_ a: BoardNative.HandsFreeAction) {
        switch a {
        case .listen: listen()
        case .speak(let id, let text, let barge): speak(id: id, text: text, bargeIn: barge)
        case .quiet: quiet()
        case .end: end(why: nil)
        case .endBecause(let why): log.end(why); end(why: nil)
        }
    }

    /// To-do #3255: the microphone's permission comes first, by itself: iOS's question makes the scene inactive, which ended
    /// hands-free the moment it began. False: not now; `then` runs once he allowed it.
    private func permitted(_ then: @escaping @MainActor () -> Void) -> Bool {
        if asking != nil { return false }
        switch micAllowed() {
        case true?: return true
        case false?:
            begin(); end(why: Self.micOff, always: true)
            return false
        default:
            begin()
            tell(.permission)
            asking = Task { [weak self] in
                guard let self else { return }
                let ok = await self.askMic()
                guard !Task.isCancelled else { return }
                self.log.add("microphone \(ok ? "allowed" : "refused")")
                for _ in 0..<20 where !self.inFront() { try? await Task.sleep(nanoseconds: 100_000_000) }   // the question's own way out
                guard !Task.isCancelled else { return }
                self.asking = nil
                if ok { then() } else { self.end(why: Self.micOff, always: true) }
            }
            return false
        }
    }

    private func begin() { if !log.open { log.begin(about: Self.about) } }

    /// Code review 2: a refusal on the first ask is still told to the page (it already shows Listening).
    private func open() -> Bool {
        guard inFront() else { end(why: "the app is not in front", always: true); return false }
        if on { return true }
        begin()
        stage = nil
        tell(.opening)
        dictation.cancel()   // code review 6: a plain Speak still running gives up the microphone first
        do { try audio.open() } catch {
            end(why: Self.startWords(error), always: true); return false
        }
        on = true
        keepAwake(true)
        beat = Task { [weak self] in   // the stage log: is sound coming, how loud, and what the engine does
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard let self, !Task.isCancelled, self.on else { return }
                self.log.add(self.audio.report() + ", room \(self.gate.roomDb.map { String(Int($0)) } ?? "?") dB, voice over \(Int(self.gate.level)) dB, engine \(self.engineWord), words \(self.wordCount)")
            }
        }
        return true
    }

    private var wordCount: Int { dictation.engine.partial.split(separator: " ").count }
    private var engineWord: String {
        switch dictation.engine.state {
        case .idle: return dictation.engine.starting ? "starting" : "off"
        case .listening: return "listening"
        case .denied: return "refused"
        case .unavailable: return "not available"
        case .failed: return "failed"
        }
    }
    /// Why it could not open, in words of its own (dictation's say "tap Speak again").
    static func startWords(_ e: Error) -> String {
        if case DictationError.noMicrophone? = e as? DictationError { return "there is no microphone to listen with" }
        return "the microphone is busy. Close other apps that use it, then try again"
    }

    func listen() {
        let wasOn = on
        guard permitted({ [weak self] in self?.listen() }), open() else { return }
        voice.stop()
        // code review 14: after a reading ended by itself the hold runs from the voice's end (his first words); otherwise it is stale
        if phase != .listening && !heldFromVoiceEnd { audio.clearHeld() }
        heldFromVoiceEnd = false
        startRecognition(told: !wasOn)
    }

    func speak(id: String, text: String, bargeIn: Bool) {
        guard permitted({ [weak self] in self?.speak(id: id, text: text, bargeIn: bargeIn) }), open() else { return }
        stopRecognition()
        gate.reset(); bargeGate.reset()
        let barge = bargeIn && (audio.echoCancelled || Self.silent)
        let words = HandsFreeSpeech.words(text)
        guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {   // code review 7: nothing to say (only code or a picture)
            voice.stop(); phase = .quiet; send(BoardNative.handsFreeScript("spoke", id: id)); return
        }
        phase = .speaking(id: id, bargeIn: barge)
        audio.reading = true
        stage = nil
        log.add("reading, \(barge ? "his voice may interrupt" : "no interrupting")")
        voice.speak(id: id, text: words) { [weak self] in
            guard let self, self.phase == .speaking(id: id, bargeIn: barge) else { return }
            self.audio.clearHeld()   // the voice's own tail
            self.heldFromVoiceEnd = true
            self.phase = .quiet
            self.audio.reading = false
            self.log.add("read to the end")
            self.send(BoardNative.handsFreeScript("spoke", id: id))
        }
    }

    func quiet() {
        stopRecognition()
        voice.stop()
        audio.reading = false
        stage = nil
        if on { phase = .quiet }
    }

    /// Everything off. `why` nil: the page asked (it already knows); else the page is told why ("" for his own Stop).
    /// Code review 3: when it is already off nothing is touched (a sheet or a route change must not cancel a plain Speak);
    /// `always` tells the page even then (a refused first ask).
    func end(why: String?, always: Bool = false) {
        let was = on || phase != .off || asking != nil
        asking?.cancel(); asking = nil
        beat?.cancel(); beat = nil
        if let why { log.end(why) } else { log.end("the page ended it") }
        stage = nil; lastBar = 0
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
        guard on || asking != nil else { return }
        switch phase {
        case .background: end(why: "the app left the screen")
        case .inactive where !dictation.isStarting && asking == nil: end(why: "the app left the screen")
        default: break
        }
    }

    // MARK: inside

    /// told: open() told the page Opening a moment ago; it is not told twice.
    private func startRecognition(told: Bool = false) {
        if dictation.engine.state == .listening { dictation.cancel() }
        pause = PauseDetector(pause: PauseDetector.tuned)
        gate.reset()
        audio.reading = false
        if !told { stage = nil }
        tell(audio.hearing ? .listening : .opening)   // already open: what he says now is held for the recogniser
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
        case .denied, .unavailable: end(why: Self.refusal(e.state)); return
        case .failed: end(why: audio.hearing ? Self.refusal(e.state) : HandsFreeAudio.noSound); return
        case .listening:
            if !sawListening { sawListening = true; log.add("the recogniser listens (\(String(format: "%.1f", t - listenAt)) s)") }
        case .idle:
            // the engine stopped by itself (its own quiet limit): what it heard is the utterance, or it was silence
            if sawListening { utteranceEnded("the recogniser stopped"); return }
        }
        pause.words(e.partial, spokenEnd: e.heard?.spokenEnd, at: t)
        if let end = pause.end(at: t) { utteranceEnded(end == .quiet ? "quiet after the last word" : "long after the last word in a loud room"); return }
        if sawListening, audio.hearing {
            if pause.ending(at: t) { tell(.ending) }
            else if gate.voiced || pause.hasWords { tell(.hearing) }
            else { tell(.listening) }
        }
        if e.partial.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, t - listenAt >= silenceAfter {
            stopRecognition()
            phase = .quiet
            log.add("no words in \(Int(silenceAfter)) s: listens again")
            send(BoardNative.handsFreeScript("silence"))
        }
    }

    static func refusal(_ s: Dictation.State) -> String {
        switch s {
        case .denied: return "Speech recognition is off. Turn it on in Settings"
        case .unavailable: return "Speech recognition is not available right now"
        case .failed(DictationError.busyWords): return "the microphone is busy. Close other apps that use it, then try again"
        case .failed(let m): return m.hasSuffix(".") ? String(m.dropLast()) : m
        default: return ""
        }
    }

    /// The pause came: the recogniser gets its last words (finish), then the cleaned words go to the page.
    private func utteranceEnded(_ why: String) {
        watch?.cancel(); watch = nil
        phase = .finishing
        log.add("sentence over: \(why), \(wordCount) words")
        if pause.hasWords { tell(.ending) }
        let from = now()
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
            self.stage = nil
            self.log.add(words.isEmpty ? "nothing to send" : "to the page after \(String(format: "%.1f", self.now() - from)) s")
            self.send(BoardNative.handsFreeScript(words.isEmpty ? "silence" : "heard", text: words.isEmpty ? nil : words))
        }
    }

    /// A buffer's level (main actor): while listening it holds an utterance open; while a reading that allows it plays,
    /// sustained voice is a barge-in.
    private func level(_ db: Double, _ seconds: Double) {
        guard on else { return }
        switch phase {
        case .speaking(_, let barge):   // the room is learnt while nobody reads
            if bargeGate.feed(db: db, seconds: seconds), barge { bargeIn() }
        default:
            let voiced = gate.feed(db: db, seconds: seconds)
            if voiced, phase == .listening { pause.voiced(at: now()) }
            bar(db)
        }
    }

    /// His voice over a reading: the voice stops at once, the recogniser starts with the start of his word, the page hears.
    private func bargeIn() {
        guard case .speaking(_, true) = phase else { return }
        voice.stop()
        log.add("his voice cut the reading off")
        audio.keepHeld(seconds: 0.6)
        startRecognition()
        send(BoardNative.handsFreeScript("bargeIn"))
    }
}
