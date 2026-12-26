import AVFoundation
import BridgeChat

/// The app's one audio session owner (plan review 7 of story #323): Speak's microphone and hands-free share it, so the
/// category each needs is set again whenever the other one had it.
@MainActor enum AppSession {
    static let shared = DictationSession(control: AppAudioSession())
}

/// Dictation's microphone: an input engine that runs only while the mic button is on. BridgeChat's `DictationSession` is the one
/// owner of the audio session (#1880): it sets the category once, retries a refused activation, and falls back to recording
/// alongside other audio.
@MainActor
final class ChatAudio: DictationAudio {
    private var engine = AVAudioEngine()
    private var session: DictationSession { AppSession.shared }
    private var listener: (@Sendable (AVAudioPCMBuffer) -> Void)?
    private var stopped: (@MainActor () -> Void)?
    private var watching: NSObjectProtocol?

    func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
        try session.activate()
        // A failed start must not leave the session on: the mic light would stay lit until the next press (#1770).
        do {
            do { try startEngine(onBuffer) }
            catch {
                // An engine left stale by an interruption, a route change or a media-services reset: a fresh one, once.
                tearDown()
                engine = AVAudioEngine()
                try startEngine(onBuffer)
            }
        } catch {
            stopDictationAudio()
            throw error
        }
    }

    private func startEngine(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { throw DictationError.noMicrophone }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buf, _ in onBuffer(buf) }
        engine.prepare()
        try engine.start()
        listener = onBuffer
        // To-do #2728: headphones in or out (or another change of the hardware) stop the engine, and nothing starts it again:
        // the button said Stop and every later word was lost.
        watching = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.listener != nil, !self.engine.isRunning else { return }
                self.stopped?()
            }
        }
    }

    func whenDictationAudioStops(_ f: @escaping @MainActor () -> Void) { stopped = f }

    /// To-do #2728: the same listener on a fresh engine (a stale one keeps the old hardware's format). A call still going on
    /// refuses the session: the dictation tries again for a few seconds, then ends and says so.
    func restartDictationAudio() throws {
        guard let listener else { throw DictationError.notListening }
        tearDown()
        engine = AVAudioEngine()
        try session.activate()
        try startEngine(listener)
    }

    private func tearDown() {
        if let watching { NotificationCenter.default.removeObserver(watching) }
        watching = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
    }

    func stopDictationAudio() {
        listener = nil; stopped = nil
        tearDown()
        session.deactivate()
    }
}

/// Story #323: the microphone and session of a hands-free session, as the loop needs them. `open` / `close` own the
/// session and the engine for the whole session; the recogniser only attaches and detaches its sink
/// (`startDictationAudio` / `stopDictationAudio`, called at every utterance). Every buffer's level goes to `onLevel` (the
/// barge-in gate); buffers no recogniser takes are held (at most 5 s) and handed to the next one first.
@MainActor protocol HandsFreeAudioSource: DictationAudio {
    /// Apple's echo canceller is on (voice processing); without it there is no barge-in by voice (half-duplex).
    var echoCancelled: Bool { get }
    var onLevel: (@MainActor (Double) -> Void)? { get set }
    func open() throws
    func close()
    /// After a reading ends by itself: what was held is the voice's own tail.
    func clearHeld()
    /// On a barge-in: keep only the start of his first word.
    func keepHeld(seconds: Double)
}

/// The buffers between the tap (the audio thread) and the recogniser: held while no sink is attached.
final class HeldBuffers: @unchecked Sendable {
    private let lock = NSLock()
    private var held = HeldAudio<AVAudioPCMBuffer>(maxSeconds: 5)
    private var sink: (@Sendable (AVAudioPCMBuffer) -> Void)?

    func deliver(_ b: AVAudioPCMBuffer, at now: Double) {
        lock.lock(); defer { lock.unlock() }
        if let sink { sink(b) } else { held.add(b, at: now) }
    }
    /// The held buffers go to the sink first, in order, then the live ones (under the same lock: none is lost or reordered).
    func attach(_ s: @escaping @Sendable (AVAudioPCMBuffer) -> Void) {
        lock.lock(); defer { lock.unlock() }
        for b in held.take() { s(b) }
        sink = s
    }
    func detach() { lock.lock(); sink = nil; lock.unlock() }
    func clear() { lock.lock(); held.clear(); lock.unlock() }
    func keepLast(_ seconds: Double, now: Double) { lock.lock(); held.keepLast(seconds, now: now); lock.unlock() }
    func reset() { lock.lock(); sink = nil; held.clear(); lock.unlock() }
}

@MainActor
final class HandsFreeAudio: HandsFreeAudioSource {
    private var engine: AVAudioEngine?
    private let buffers = HeldBuffers()
    private(set) var echoCancelled = false
    var onLevel: (@MainActor (Double) -> Void)?
    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    func open() throws {
        guard engine == nil else { return }
        try AppSession.shared.activateHandsFree()
        let e = AVAudioEngine()
        let input = e.inputNode
        // Voice processing (Apple's echo canceller) is set while the engine is stopped and before the tap; the tap's
        // format is read after it (it changes the format). The synthesizer plays outside this engine, so its ducking of
        // "other audio" is turned down to the least, or the reading would be hard to hear.
        do {
            if UserDefaults.standard.object(forKey: "handsFreeBargeIn") as? Bool ?? true {
                try input.setVoiceProcessingEnabled(true)
                input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
                echoCancelled = true
            }
        } catch { echoCancelled = false }
        e.connect(e.mainMixerNode, to: e.outputNode, format: nil)   // both sides of the voice-processing unit
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { AppSession.shared.deactivate(); throw DictationError.noMicrophone }
        let buffers = self.buffers
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] b, _ in
            buffers.deliver(b, at: Self.now())
            let db = VoiceGate.level(b)
            Task { @MainActor [weak self] in self?.onLevel?(db) }
        }
        e.prepare()
        do { try e.start() } catch {
            input.removeTap(onBus: 0)
            AppSession.shared.deactivate()
            throw error
        }
        engine = e
    }

    func close() {
        if let e = engine {
            e.inputNode.removeTap(onBus: 0)
            e.stop()
        }
        engine = nil
        buffers.reset()
        echoCancelled = false
        AppSession.shared.deactivate()
    }

    func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
        guard engine != nil else { throw DictationError.notListening }
        buffers.attach(onBuffer)
    }
    func stopDictationAudio() { buffers.detach() }
    func clearHeld() { buffers.clear() }
    func keepHeld(seconds: Double) { buffers.keepLast(seconds, now: Self.now()) }
}

/// Story #323: a test or simulator launch's hands-free audio: nothing is opened, no level ever comes.
@MainActor
final class SilentHandsFreeAudio: HandsFreeAudioSource {
    let echoCancelled = false
    var onLevel: (@MainActor (Double) -> Void)?
    private(set) var opened = false
    func open() throws { opened = true }
    func close() { opened = false }
    func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {}
    func stopDictationAudio() {}
    func clearHeld() {}
    func keepHeld(seconds: Double) {}
}
