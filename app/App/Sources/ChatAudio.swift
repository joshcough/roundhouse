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

/// Story #323, to-do #3255: the engine of a hands-free session (`HandsFreeAudio` decides how it is opened, and opens it
/// again when it brings nothing).
@MainActor
final class HandsFreeRig: MicRig {
    private var engine: AVAudioEngine?
    private var watching: NSObjectProtocol?
    var onChange: (@MainActor () -> Void)?
    var running: Bool { engine?.isRunning ?? false }

    func start(echo: Bool, _ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> MicFormat {
        stop()
        try AppSession.shared.activateHandsFree(echo: echo)
        let e = AVAudioEngine()
        let input = e.inputNode
        if echo {
            // Voice processing (Apple's echo canceller) is set while the engine is stopped, and every format is read after it
            // (it changes them). The synthesizer plays outside this engine, so the ducking of "other audio" is turned down to
            // the least, or the reading would be hard to hear. The engine joins its mixer to the output itself, in the
            // output's own format: connecting them by hand used the mixer's, which need not be the same.
            try input.setVoiceProcessingEnabled(true)
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
            _ = e.mainMixerNode
        }
        let format = input.outputFormat(forBus: 0)
        let mic = MicFormat(channels: Int(format.channelCount), rate: format.sampleRate)
        guard mic.usable else { return mic }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { b, _ in onBuffer(b) }
        e.prepare()
        do { try e.start() } catch {
            input.removeTap(onBus: 0)
            throw error
        }
        engine = e
        // The system stops the engine when the hardware changes (channels, rate), and nothing starts it again by itself.
        watching = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: e, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.onChange?() }
        }
        return mic
    }

    func stop() {
        if let watching { NotificationCenter.default.removeObserver(watching) }
        watching = nil
        if let e = engine {
            e.inputNode.removeTap(onBus: 0)
            e.stop()
        }
        engine = nil
    }

    func close() {
        stop()
        AppSession.shared.deactivate()
    }
}
