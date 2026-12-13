import AVFoundation
import BridgeChat

/// Dictation's microphone: an input engine that runs only while the mic button is on. BridgeChat's `DictationSession` is the one
/// owner of the audio session (#1880): it sets the category once, retries a refused activation, and falls back to recording
/// alongside other audio.
@MainActor
final class ChatAudio: DictationAudio {
    private var engine = AVAudioEngine()
    private let session = DictationSession(control: AppAudioSession())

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
    }

    private func tearDown() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
    }

    func stopDictationAudio() {
        tearDown()
        session.deactivate()
    }
}
