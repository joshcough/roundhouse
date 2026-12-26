import XCTest
import AVFoundation
@testable import BridgeChat
@testable import BridgeChatDictation

/// To-do #3255: a sentence said to hands-free, in a quiet, a normal and a loud room, through the app's own path: a microphone
/// with 7 channels (voice processing), `HandsFreeAudio`, the live engine, `VoiceGate` and `PauseDetector`. When does the
/// sentence end, and with which words? Test speech from files; nothing is played, no microphone. Skipped unless
/// `NR_HANDSFREE_REPLAY` names a folder of clips; tools/hands-free-replay.sh makes one.
@MainActor
final class HandsFreeReplayTests: XCTestCase {

    final class RoomRig: MicRig {
        let speech: [Float], noise: Double, wave: Bool, channels: Int
        static let rate = 48000.0, before = 1.2
        var running = false
        var onChange: (@MainActor () -> Void)?
        var ends = 0.0   // when the last word was said
        private var feeder: Task<Void, Never>?

        /// `noise`: the room's loudness in dB; the voice is at about -28. `wave`: it swells, as traffic does.
        init(url: URL, noise: Double, wave: Bool, channels: Int) throws {
            let f = try AVAudioFile(forReading: url)
            let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length))!
            try f.read(into: b)
            let all = Array(UnsafeBufferPointer(start: b.floatChannelData![0], count: Int(b.frameLength)))
            let a = all.firstIndex { abs($0) > 0.01 } ?? 0, z = all.lastIndex { abs($0) > 0.01 } ?? all.count - 1
            let cut = Array(all[a...z]), step = f.processingFormat.sampleRate / Self.rate
            let loud = (cut.reduce(Float(0)) { $0 + $1 * $1 } / Float(cut.count)).squareRoot(), gain = Float(pow(10, -28.0 / 20)) / loud
            speech = (0..<Int(Double(cut.count) / step)).map { i in
                let x = Double(i) * step, k = Int(x), y = Float(x - Double(k))
                return gain * (cut[k] * (1 - y) + cut[min(k + 1, cut.count - 1)] * y)
            }
            self.noise = noise; self.wave = wave; self.channels = channels
        }
        func start(echo: Bool, _ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> MicFormat {
            running = true
            let speech = speech, wave = wave, rate = Self.rate, channels = channels, level = Float(pow(10, noise / 20)), from = Int(Self.before * Self.rate)
            let t0 = ProcessInfo.processInfo.systemUptime
            ends = t0 + Self.before + Double(speech.count) / rate
            feeder = Task.detached(priority: .userInitiated) {
                var n = 0, low: Float = 0
                let chunk = 4800
                while !Task.isCancelled {
                    let b = HandsFreeMicTests.buffer(channels: channels, rate: rate, voiceOn: nil, frames: chunk)
                    for i in 0..<chunk {
                        let at = n * chunk + i
                        low = 0.95 * low + 0.05 * Float.random(in: -1...1)   // a rumble under a hiss
                        let swell = wave ? 0.7 + 0.5 * Float(sin(2 * .pi * 0.4 * Double(at) / rate)) : 1
                        let room = level * swell * (low * 7 + Float.random(in: -1...1) * 0.6)
                        b.floatChannelData![0][i] = room + (at >= from && at - from < speech.count ? speech[at - from] : 0)
                    }
                    let wait = t0 + Double((n + 1) * chunk) / rate - ProcessInfo.processInfo.systemUptime
                    if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
                    if Task.isCancelled { return }
                    onBuffer(b)
                    n += 1
                }
            }
            return MicFormat(channels: channels, rate: rate)
        }
        func stop() { feeder?.cancel(); feeder = nil; running = false }
        func close() { stop() }
    }

    func testASentenceEndsSoonAfterItsLastWordInAnyRoom() async throws {
        guard let dir = ProcessInfo.processInfo.environment["NR_HANDSFREE_REPLAY"], !dir.isEmpty else { throw XCTSkip("no NR_HANDSFREE_REPLAY") }
        guard #available(iOS 26, macOS 26, *), await LiveSession.installed() else { throw XCTSkip("no live engine here") }
        let folder = URL(fileURLWithPath: dir)
        let texts = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: folder.appendingPathComponent("texts.json")))
        for (name, text) in texts.sorted(by: { $0.value.count < $1.value.count }) {
            for (room, noise, wave, most) in [("quiet", -65.0, false, 2.2), ("normal", -48, true, 2.2), ("loud", -34, false, 3.0), ("loud, swelling", -34, true, 3.0)] {
                let rig = try RoomRig(url: folder.appendingPathComponent(name + ".aiff"), noise: noise, wave: wave, channels: 7)
                let audio = HandsFreeAudio(rig: rig)
                var gate = VoiceGate(), pause = PauseDetector(), voiced = 0.0
                let now = { ProcessInfo.processInfo.systemUptime }
                audio.onLevel = { db, s in if gate.feed(db: db, seconds: s) { pause.voiced(at: now()); voiced = now() } }
                try audio.open()
                let engine = SpeechDictation()
                engine.allowed = { .authorized }
                engine.start(audio: audio)
                var end: PauseDetector.End?, endAt = 0.0, gap = 0.0, changed = 0.0, was = ""
                while end == nil, now() < rig.ends + 8 {   // as BoardHandsFree.check, every 100 ms
                    try await Task.sleep(nanoseconds: 100_000_000)
                    let t = now()
                    if engine.partial != was { if changed > 0 { gap = max(gap, t - changed) }; changed = t; was = engine.partial }
                    pause.words(engine.partial, spokenEnd: engine.heard?.spokenEnd, at: t)
                    end = pause.end(at: t); endAt = t
                }
                engine.finish()
                let stopped = now()
                while engine.finishing, now() < stopped + 12 { try await Task.sleep(nanoseconds: 50_000_000) }
                let sent = now(), said = DictationReplayTests.words(text), r = DictationReplayTests.missing(said, DictationReplayTests.words(engine.partial))
                print("REPLAY \(name) in a \(room) room: " + String(format: "ended %.2f s after the last word (", endAt - rig.ends) + "\(end?.rawValue ?? "never")" + String(format: "), sent after %.2f s; voice until %.2f s; longest wait for new words %.2f s; gate at %.0f dB", sent - rig.ends, voiced - rig.ends, gap, gate.level) + "; lost \(r.lost.count) of \(said.count)\n   heard: \(engine.partial)")
                XCTAssertNotNil(end); XCTAssertGreaterThan(endAt, rig.ends - 0.1, "\(name), \(room): cut off while he talked")
                XCTAssertLessThan(endAt - rig.ends, most, "\(name), \(room)")
                engine.stop(); audio.close()
            }
        }
    }
}
