import XCTest
import AVFoundation
@testable import BridgeChat
@testable import BridgeChatDictation

/// To-do #3255: hands-free did nothing on a real iPad. A microphone with voice processing has 3 to 9 channels, and Apple's
/// converter makes silence of them without an error. Buffers made here; no microphone, nothing played.
@MainActor
final class HandsFreeMicTests: XCTestCase {

    nonisolated static func buffer(channels n: Int, rate: Double, voiceOn: Int? = 0, frames: Int = 4800, from: Int = 0, amplitude: Float = 0.3) -> AVAudioPCMBuffer {
        let tag = n == 1 ? kAudioChannelLayoutTag_Mono : n == 2 ? kAudioChannelLayoutTag_Stereo : kAudioChannelLayoutTag_DiscreteInOrder | UInt32(n)
        let f = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, interleaved: false, channelLayout: AVAudioChannelLayout(layoutTag: tag)!)
        let b = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: AVAudioFrameCount(frames))!
        b.frameLength = AVAudioFrameCount(frames)
        for c in 0..<n { for i in 0..<frames { b.floatChannelData![c][i] = c == voiceOn ? amplitude * Float(sin(2 * .pi * 300 * Double(from + i) / rate)) : 0 } }
        return b
    }

    /// Through the engine's own conversion (what LiveSession.append does): the loudness that arrives.
    private func arrives(_ b: AVAudioPCMBuffer) -> Double {
        let r = ClipRecorder()
        r.append(b)
        let s = r.take()?.samples ?? []
        guard !s.isEmpty else { return 0 }
        return (s.reduce(0.0) { $0 + pow(Double($1) / 32768, 2) } / Double(s.count)).squareRoot()
    }

    /// The cause, kept as a fact: without `MonoMic` three or more channels arrive as silence. If Apple changes that, this says so.
    func testAppleConvertsManyChannelsToSilence() {
        XCTAssertGreaterThan(arrives(Self.buffer(channels: 1, rate: 48000)), 0.15)
        for n in [3, 5, 7, 9] { XCTAssertEqual(arrives(Self.buffer(channels: n, rate: 48000)), 0, "\(n) channels") }
    }

    func testEveryChannelCountAndRateReachesTheEngineAndTheGate() throws {
        for n in [1, 2, 3, 5, 7, 9] {
            for rate in [16000.0, 24000, 44100, 48000] {
                let b = try XCTUnwrap(MonoMic(firstOnly: n > 2).take(Self.buffer(channels: n, rate: rate)), "\(n) at \(rate)")
                XCTAssertEqual(b.format.channelCount, 1); XCTAssertEqual(b.format.sampleRate, rate); XCTAssertEqual(b.frameLength, 4800)
                XCTAssertGreaterThan(arrives(b), 0.15, "\(n) channels at \(rate)")
                XCTAssertEqual(VoiceGate.level(b), -13.5, accuracy: 0.5)
            }
        }
    }

    func testAVoiceOnAnotherChannelIsFoundButNotWithVoiceProcessing() throws {
        let any = MonoMic(), first = MonoMic(firstOnly: true)
        var last = -160.0
        for k in 0..<6 { last = VoiceGate.level(try XCTUnwrap(any.take(Self.buffer(channels: 2, rate: 48000, voiceOn: 1, from: k * 4800)))) }
        XCTAssertGreaterThan(last, -20)
        for _ in 0..<6 { XCTAssertEqual(VoiceGate.level(try XCTUnwrap(first.take(Self.buffer(channels: 5, rate: 48000, voiceOn: 3)))), -160) }
        XCTAssertGreaterThan(VoiceGate.level(try XCTUnwrap(any.take(Self.buffer(channels: 2, rate: 48000)))), -20, "back on the first as soon as it has sound")
    }

    // MARK: the microphone that is never listened to in vain

    final class FakeRig: MicRig {
        enum Gives { case sound, zeros, nothing, refuses, badFormat }
        var gives: (Bool) -> Gives
        var starts: [Bool] = [], running = false, closed = 0
        var onChange: (@MainActor () -> Void)?
        private var feeder: Task<Void, Never>?
        init(_ g: @escaping (Bool) -> Gives) { gives = g }
        func start(echo: Bool, _ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> MicFormat {
            starts.append(echo)
            let g = gives(echo), n = echo ? 5 : 1
            if g == .refuses { throw NSError(domain: "test", code: -10868) }
            if g == .badFormat { return MicFormat(channels: 0, rate: 0) }
            running = true
            if g != .nothing {
                feeder = Task.detached { while !Task.isCancelled { onBuffer(HandsFreeMicTests.buffer(channels: n, rate: 48000, voiceOn: g == .sound ? 0 : nil)); try? await Task.sleep(nanoseconds: 100_000_000) } }
            }
            return MicFormat(channels: n, rate: 48000)
        }
        func stop() { feeder?.cancel(); feeder = nil; running = false }
        func close() { stop(); closed += 1 }
    }

    private func open(_ rig: FakeRig) throws -> (HandsFreeAudio, () -> [String], () -> [String]) {
        let a = HandsFreeAudio(rig: rig)
        var notes: [String] = [], dead: [String] = []
        a.onNote = { notes.append($0) }; a.onDead = { dead.append($0) }
        try a.open()
        return (a, { notes }, { dead })
    }
    private func wait(_ seconds: Double, _ ok: () -> Bool) async { let end = Date().addingTimeInterval(seconds); while !ok(), Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) } }

    func testVoiceProcessingThatHearsStays() async throws {
        let rig = FakeRig { _ in .sound }
        let (a, notes, dead) = try open(rig)
        var level = -160.0; a.onLevel = { level = max(level, $0); XCTAssertEqual($1, 0.1, accuracy: 0.001) }
        try await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertEqual(rig.starts, [true]); XCTAssertTrue(a.echoCancelled); XCTAssertTrue(a.hearing); XCTAssertGreaterThan(level, -20)
        XCTAssertEqual(notes().first, "microphone open: voice processing on, 5 channels, 48000 Hz"); XCTAssertEqual(dead(), [])
        a.close(); XCTAssertEqual(rig.closed, 1); XCTAssertFalse(a.hearing)
    }

    func testNoSoundWithVoiceProcessingOpensWithoutIt() async throws {
        for g in [FakeRig.Gives.nothing, .zeros] {
            let rig = FakeRig { $0 ? g : .sound }
            let (a, _, dead) = try open(rig)
            let t = Date()
            await wait(4) { a.hearing }
            XCTAssertTrue(a.hearing); XCTAssertEqual(Date().timeIntervalSince(t), 1.8, accuracy: 0.6)
            XCTAssertEqual(rig.starts, [true, false]); XCTAssertFalse(a.echoCancelled, "half duplex"); XCTAssertEqual(dead(), [])
            a.close()
        }
    }

    func testARefusalOrAnUnusableFormatOpensWithoutItAtOnce() throws {
        for g in [FakeRig.Gives.refuses, .badFormat] {
            let rig = FakeRig { $0 ? g : .sound }
            let (a, _, _) = try open(rig)
            XCTAssertEqual(rig.starts, [true, false]); XCTAssertFalse(a.echoCancelled)
            a.close()
        }
        let rig = FakeRig { _ in .refuses }
        XCTAssertThrowsError(try open(rig)); XCTAssertEqual(rig.closed, 1)
    }

    func testNoSoundAtAllEndsItInPlainWords() async throws {
        let rig = FakeRig { _ in .nothing }
        let (a, _, dead) = try open(rig)
        await wait(5) { !dead().isEmpty }
        XCTAssertEqual(dead(), [HandsFreeAudio.noSound]); XCTAssertEqual(rig.closed, 1); XCTAssertFalse(a.hearing)
    }

    func testAMicrophoneTheSystemStoppedIsOpenedAgainButNotUnderTheVoice() async throws {
        let rig = FakeRig { _ in .sound }
        let (a, _, _) = try open(rig)
        await wait(2) { a.hearing }
        a.reading = true
        rig.stop(); rig.onChange?()
        XCTAssertEqual(rig.starts, [true], "opening it now would cut the voice off")
        a.reading = false
        await wait(3) { rig.starts.count == 2 }
        XCTAssertEqual(rig.starts, [true, true])
        rig.stop(); rig.onChange?()
        XCTAssertEqual(rig.starts, [true, true, true])
        a.close()
    }

    // MARK: the stage log

    func testTheLogKeepsFiveSessionsWithTimesAndNoneOfHisWords() throws {
        let d = UserDefaults(suiteName: "hf-log-\(UUID().uuidString)")!
        var t = 100.0
        XCTAssertNil(HandsFreeLog.text(d))
        for i in 0..<7 {
            let l = HandsFreeLog(defaults: d, now: { t })
            l.begin(about: "app \(i)"); t += 1.5; l.add("stage listening"); l.end("you said stop"); l.add("late: dropped")
        }
        let all = HandsFreeLog.sessions(d)
        XCTAssertEqual(all.map(\.about), ["app 2", "app 3", "app 4", "app 5", "app 6"])
        XCTAssertEqual(all.last?.lines.map(\.what), ["on", "stage listening", "off: you said stop"])
        XCTAssertEqual(all.last?.lines.last?.t, 1.5)
        XCTAssertTrue(try XCTUnwrap(HandsFreeLog.text(d)).contains("   1.50  stage listening"))
        let l = HandsFreeLog(defaults: d, now: { t }); l.begin(about: "long")
        for i in 0..<400 { l.add("line \(i)") }
        XCTAssertEqual(HandsFreeLog.sessions(d).last?.lines.count, HandsFreeLog.maxLines)
        XCTAssertEqual(HandsFreeLog.sessions(d).last?.lines.last?.what, "line 399")
    }
}
