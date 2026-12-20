import XCTest
import AVFoundation
@testable import BridgeChat

/// A bridge whose /v1/transcribe answers what the test scripts: text, a delay, a 503, or nothing at all.
private final class TranscribeStub: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    var text = "Open Kubernetes in Blue Moon."
    var delay = 0.0
    var status = 200
    var offered = true
    var hang = false
    private var _bodies: [Data] = []
    private var _paths: [String] = []
    var bodies: [Data] { lock.lock(); defer { lock.unlock() }; return _bodies }
    var paths: [String] { lock.lock(); defer { lock.unlock() }; return _paths }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let path = req.url?.path ?? ""
        lock.lock(); _paths.append(path); if path.hasSuffix("/v1/transcribe") { _bodies.append(req.httpBody ?? Data()) }; lock.unlock()
        var code = 200, line = "{}"
        if path.hasSuffix("/v1/jobs") { line = "{\"ok\":true,\"transcribe\":\(offered)}" }
        else if path.hasSuffix("/v1/transcribe") {
            if hang { try await Task.sleep(nanoseconds: 60_000_000_000) }
            if delay > 0 { try await Task.sleep(nanoseconds: UInt64(delay * 1e9)) }
            code = status
            line = status == 200 ? "{\"text\":\"\(text)\",\"engine\":\"whisper-large-v3-turbo\",\"ms\":5,\"clip\":\"c1\"}"
                : "{\"error\":{\"message\":\"transcription engine not installed\"},\"install\":true}"
        } else if path.hasSuffix("/v1/status") { line = "{\"terminal\":true,\"terminalLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}" }
        else if path.hasSuffix("/v1/terminal") { line = "{\"ok\":true,\"id\":1}" }
        let l = line
        return (code, AsyncThrowingStream { c in c.yield(l); c.finish() })
    }
}

/// The timer lengths a refiner asked for.
private final class SleepLog: @unchecked Sendable {
    private let lock = NSLock()
    private var _values: [Double] = []
    var values: [Double] { lock.lock(); defer { lock.unlock() }; return _values }
    func add(_ v: Double) { lock.lock(); _values.append(v); lock.unlock() }
}

final class DictationRefineTests: XCTestCase {
    // MARK: the replace rules (review change 10)

    func testMacTextReplacesOnlyTheDictatedPart() {
        var p = DictatedPart(generation: 1, base: "Note:")
        let d1 = p.apple("open fred works", draft: "Note:", ended: false)
        XCTAssertEqual(d1, "Note: open fred works")
        XCTAssertEqual(p.mac("Open Kubernetes.", generation: 1, draft: d1!), "Note: Open Kubernetes.", "the text before Speak is never touched")
    }

    func testMacWinsOverALateAppleFinalInEitherOrder() {
        // Mac first, then Apple's late final result (up to 1 s after Stop)
        var p = DictatedPart(generation: 1, base: "")
        let d = p.apple("open fred works", draft: "", ended: true)!
        let m = p.mac("Open Kubernetes.", generation: 1, draft: d)!
        XCTAssertNil(p.apple("Open fred works.", draft: m, ended: true), "a later Apple result never overwrites the Mac's")
        // Apple's late final first, then the Mac
        var q = DictatedPart(generation: 1, base: "")
        let a = q.apple("open fred works", draft: "", ended: true)!
        let b = q.apple("Open fred works.", draft: a, ended: true)!
        XCTAssertEqual(q.mac("Open Kubernetes.", generation: 1, draft: b), "Open Kubernetes.")
    }

    func testAnEditedBoxKeepsHisEdit() {
        var p = DictatedPart(generation: 1, base: "")
        _ = p.apple("open fred works", draft: "", ended: true)
        XCTAssertNil(p.mac("Open Kubernetes.", generation: 1, draft: "open fred works please"))
        XCTAssertNil(DictationText.replaceDictated(draft: "x", base: "", shown: "y", mac: "z"))
        XCTAssertEqual(DictationText.replaceDictated(draft: "a b", base: "a", shown: "a b", mac: "c"), "a c")
    }

    func testAnOlderDictationsAnswerIsDropped() {
        var p = DictatedPart(generation: 2, base: "")
        let d = p.apple("second one", draft: "", ended: true)!
        XCTAssertNil(p.mac("first one", generation: 1, draft: d))
        XCTAssertNil(p.mac("   ", generation: 2, draft: d), "an empty answer keeps Apple's words")
    }

    // MARK: timeouts (review changes 1 and 5)

    func testTheWaitGrowsWithTheClip() {
        XCTAssertEqual(DictationRefine.wait(seconds: 10), 6.5, accuracy: 0.001)
        XCTAssertEqual(DictationRefine.wait(seconds: 180), 32, accuracy: 0.001)
        XCTAssertEqual(DictationRefine.wait(seconds: 600), 60, accuracy: 0.001)
        XCTAssertEqual(DictationRefine.wait(seconds: -3), 5, accuracy: 0.001)
        // step 0 on the real engine (ms → s): each must fit inside its wait, with room for the upload
        for (clip, took) in [(3.1, 1.4), (48.9, 2.3), (67.9, 9.7), (146.8, 8.8), (479.4, 37.2)] {
            XCTAssertLessThan(took + 2, DictationRefine.wait(seconds: clip), "a \(clip) s clip took \(took) s")
        }
    }

    func testTheRaceGivesUpOnASlowAnswer() async {
        let t0 = Date()
        let slow = await DictationRefine.race(0.1) { try await Task.sleep(nanoseconds: 5_000_000_000); return 1 }
        XCTAssertNil(slow)
        XCTAssertLessThan(Date().timeIntervalSince(t0), 1.0, "the timer wins, the request is cancelled")
        let fast = await DictationRefine.race(2) { 7 }
        XCTAssertEqual(fast, 7)
        let failing: Int? = await DictationRefine.race(2) { throw URLError(.cannotConnectToHost) }
        XCTAssertNil(failing)
    }

    // MARK: the wire (review change 4)

    func testTheBodyIsOneJSONLineThenTheAudio() throws {
        let meta = TranscribeMeta(words: ["Kubernetes", "Für Elise"], apple: "open fred works", app: "chat", seconds: 2)
        let body = BridgeClient.transcribeBody(audio: Data([1, 2, 3]), meta: meta)
        let nl = try XCTUnwrap(body.firstIndex(of: 0x0A))
        let back = try JSONDecoder().decode(TranscribeMeta.self, from: body[..<nl])
        XCTAssertEqual(back, meta, "song titles travel in the JSON, not a header")
        XCTAssertEqual(Array(body[(nl + 1)...]), [1, 2, 3])
    }

    // MARK: the clip (16 kHz mono, AAC)

    func testTheRecorderConvertsToSixteenKilohertzMono() throws {
        let rec = ClipRecorder()
        let f = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 2, interleaved: false))
        for _ in 0..<100 {   // 100 × 960 frames at 48 kHz = 2 s
            let b = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: f, frameCapacity: 960)); b.frameLength = 960
            for c in 0..<2 { for i in 0..<960 { b.floatChannelData![c][i] = sin(Float(i) * 0.05) * 0.3 } }
            rec.append(b)
        }
        let clip = try XCTUnwrap(rec.take())
        XCTAssertEqual(clip.seconds, 2, accuracy: 0.05)
        XCTAssertNil(rec.take(), "handed over once")
        let wav = clip.wav()
        XCTAssertEqual(String(decoding: wav[0..<4], as: UTF8.self), "RIFF")
        XCTAssertEqual(wav.count, 44 + clip.samples.count * 2)
    }

    func testTheRecorderStopsAtItsCap() throws {
        let rec = ClipRecorder(maxSeconds: 0.5)
        let f = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1))
        for _ in 0..<20 { let b = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: 1600)!; b.frameLength = 1600; rec.append(b) }
        XCTAssertEqual(try XCTUnwrap(rec.take()).samples.count, 8000)
    }

    func testAACIsSmallAndAnM4A() throws {
        let clip = DictationClip(samples: (0..<160_000).map { Int16(sin(Double($0) * 0.03) * 8000) })   // 10 s
        let aac = try clip.aac()
        XCTAssertEqual(String(decoding: aac[4..<8], as: UTF8.self), "ftyp", "an MPEG-4 container")
        XCTAssertLessThan(aac.count, 80_000, "≈32 kbps: well under the 320 KB the WAV takes")
        XCTAssertGreaterThan(aac.count, 5_000)
    }

    // MARK: the refiner against a stub bridge

    /// `onMac` false: the refiner acts as on an iPhone or iPad (`swift test` itself runs on a Mac).
    /// Defaults where he picked the Mac and the bridge said it has the add-on (story #240: neither is the default now).
    private static func macPicked() -> UserDefaults {
        let d = UserDefaults(suiteName: "refine-" + UUID().uuidString)!
        d.set(true, forKey: DictationRefine.useMacKey); d.set(true, forKey: DictationRefine.offeredKey)
        return d
    }
    @MainActor private func refiner(_ t: TranscribeStub, _ d: UserDefaults = DictationRefineTests.macPicked(), onMac: Bool = false,
                                   sleep: @escaping @Sendable (Double) async -> Void = DictationRefine.realSleep) -> DictationRefiner {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        return DictationRefiner(makeClient: { BridgeClient(config: c, transport: t) }, defaults: d, onMac: onMac, sleep: sleep)
    }
    private let clip = DictationClip(samples: [Int16](repeating: 0, count: 32_000))   // 2 s

    @MainActor func testStopUploadsAndTheMacTextLands() async {
        let t = TranscribeStub(), r = refiner(t)
        var got: (Int, String)?
        r.onText = { got = ($0, $1) }
        XCTAssertTrue(r.begin(allowed: true))
        r.submit(clip: clip, apple: "open fred works", words: ["Kubernetes"], app: "chat")
        XCTAssertEqual(r.phase, .refining)
        for _ in 0..<200 where got == nil { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(got?.0, r.generation); XCTAssertEqual(got?.1, "Open Kubernetes in Blue Moon.")
        XCTAssertEqual(r.phase, .idle); XCTAssertEqual(r.clipId, "c1")
        let body = try? XCTUnwrap(t.bodies.first)
        XCTAssertEqual(body.flatMap { String(decoding: $0[($0.firstIndex(of: 0x0A)! + 5)..<($0.firstIndex(of: 0x0A)! + 9)], as: UTF8.self) }, "ftyp", "AAC goes up, not WAV")
    }

    @MainActor func testASilentMacFallsBackQuietlyAndOnceItSaysNoNothingIsRecorded() async {
        let t = TranscribeStub(); t.status = 503
        let r = refiner(t)
        XCTAssertTrue(r.begin(allowed: true))
        r.submit(clip: clip, apple: "x", words: [], app: "chat")
        for _ in 0..<200 where r.phase == .refining { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(r.phase, .idle, "not installed: no 'didn't answer' line")
        XCTAssertFalse(r.begin(allowed: true), "a Mac without Whisper: no clip next time")
    }

    /// #723: a Mac that hangs (asleep, off the network) leaves Apple's text and says nothing.
    @MainActor func testAHungMacFallsBackSilently() async {
        let t = TranscribeStub(); t.hang = true
        // A fake timer: the nightly run once slept the Mac 1061 s mid-test and the wall clock failed it. The timer asked for is
        // recorded and fires at once, so the test checks the wait that was chosen, not how long the machine took.
        let asked = SleepLog()
        let r = refiner(t, sleep: { asked.add($0) })
        var got: String?
        r.onText = { _, s in got = s }
        r.begin(allowed: true)
        let short = DictationClip(samples: [Int16](repeating: 0, count: 8_000))   // 0.5 s: wait = 5.075 s
        r.submit(clip: short, apple: "x", words: [], app: "chat")
        for _ in 0..<800 where r.phase == .refining { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(r.phase, .idle, "no 'didn't answer' line")
        XCTAssertNil(got, "Apple's text stays")
        XCTAssertTrue(asked.values.contains(DictationRefine.wait(seconds: 0.5)), "the hang is cut at the clip's wait, not left for the 60 s the Mac takes")
    }

    /// #723: an unreachable Mac (connection refused) is the same: Apple's text, no line, and the next Speak still tries.
    @MainActor func testAnUnreachableMacFallsBackSilently() async {
        let d = Self.macPicked()
        let c = BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")
        let r = DictationRefiner(makeClient: { BridgeClient(config: c) }, defaults: d, onMac: false)
        var got: String?
        r.onText = { _, s in got = s }
        XCTAssertTrue(r.begin(allowed: true), "on an iPad a clip is recorded")
        r.submit(clip: clip, apple: "x", words: [], app: "chat")
        for _ in 0..<800 where r.phase == .refining { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(r.phase, .idle)
        XCTAssertNil(got)
        XCTAssertTrue(r.begin(allowed: true), "unreachable is not 'no Whisper': the next Speak tries again")
    }

    /// #723: on a Mac (Superwhisper there) nothing is recorded or uploaded, whatever the host and the setting say.
    @MainActor func testOnAMacNothingIsRecordedOrUploaded() async {
        let t = TranscribeStub(), r = refiner(t, onMac: true)
        XCTAssertFalse(r.begin(allowed: true))
        r.submit(clip: clip, apple: "x", words: [], app: "chat")
        XCTAssertFalse(r.refining)
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(t.bodies.isEmpty)
    }

    /// #723: on an iPhone or iPad every app's Speak uses the Mac unless its host says no; this test run itself is on a Mac.
    @MainActor func testEveryHostUsesTheMacByDefaultAndTheMacItselfNever() {
        let host = FakeHost()
        XCTAssertTrue(host.dictationUsesMac, "a host that says nothing gets the Mac's pass")
        #if os(macOS)
        XCTAssertTrue(DictationRefine.runsOnMac)
        #endif
    }

    @MainActor func testTheSettingOffOrTheHostNotAskingRecordsNothing() {
        let d = Self.macPicked()
        d.set(false, forKey: DictationRefine.useMacKey)
        XCTAssertFalse(refiner(TranscribeStub(), d).begin(allowed: true))
        // story #240: never picked on a device that recognises speech itself, or a bridge not asked yet: no clip
        XCTAssertFalse(refiner(TranscribeStub(), UserDefaults(suiteName: "refine-" + UUID().uuidString)!).begin(allowed: true))
        let unasked = Self.macPicked(); unasked.removeObject(forKey: DictationRefine.offeredKey)
        XCTAssertFalse(refiner(TranscribeStub(), unasked).begin(allowed: true))
        XCTAssertFalse(refiner(TranscribeStub()).begin(allowed: false))
        // to-do #836: kept on the device, nothing is recorded for the Mac even with the Mac's own switch on
        let kept = Self.macPicked()
        DictationPrivacy.setKeepOnDevice(true, kept)
        XCTAssertFalse(refiner(TranscribeStub(), kept).begin(allowed: true))
        DictationPrivacy.setKeepOnDevice(false, kept)
        XCTAssertTrue(refiner(TranscribeStub(), kept).begin(allowed: true))
    }

    @MainActor func testAnAbandonedDictationNeverUploads() async {
        let t = TranscribeStub(), r = refiner(t)
        r.begin(allowed: true)
        r.cancel()
        r.submit(clip: nil, apple: "x", words: [], app: "chat")
        XCTAssertFalse(r.refining)
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(t.bodies.isEmpty)
    }

    @MainActor func testAClaimedUploadSurvivesTheNextSpeak() async {
        let t = TranscribeStub(); t.delay = 0.3
        let r = refiner(t)
        var landed = false
        r.onText = { _, _ in landed = true }
        r.begin(allowed: true)
        r.submit(clip: clip, apple: "x", words: [], app: "chat")
        let wait = r.claim()
        XCTAssertNotNil(wait); XCTAssertFalse(r.refining)
        r.begin(allowed: true)   // he speaks the next message meanwhile
        let got = await wait?()
        XCTAssertEqual(got?.text, "Open Kubernetes in Blue Moon.")
        XCTAssertEqual(got?.clip, "c1")
        XCTAssertFalse(landed, "a claimed answer goes to the sent message, never into the new box")
    }

    // MARK: Send while refining (review change 2)

    @MainActor func testSendWhileRefiningClearsTheBoxAndPostsTheMacText() async {
        let t = TranscribeStub(); t.delay = 0.3
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "refine-" + UUID().uuidString)!, onMac: false)
        m.selectTab(.terminal)
        await m.monitor.tick()
        m.draft = "open fred works"
        let r = m.refiner
        r.begin(allowed: true)
        r.submit(clip: clip, apple: "open fred works", words: [], app: "chat")
        let wait = r.claim()!
        XCTAssertTrue(m.sendWhenRefined { await wait()?.text })
        XCTAssertEqual(m.draft, "", "the box clears at once: he can speak the next message")
        XCTAssertEqual(m.refiningSends.map(\.text), ["open fred works"], "shown as sending… with Apple's words")
        for _ in 0..<300 where !m.refiningSends.isEmpty || m.terminal.sending { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(m.refiningSends.isEmpty)
        XCTAssertTrue(m.terminal.messages.contains { $0.text.contains("Open Kubernetes in Blue Moon.") }, "the Mac's words were sent")
        XCTAssertFalse(m.terminal.messages.contains { $0.text.contains("open fred works") })
    }

    @MainActor func testSendWhileRefiningWithNoAnswerSendsApplesWords() async {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: TranscribeStub(), directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "refine-" + UUID().uuidString)!)
        m.selectTab(.terminal)
        await m.monitor.tick()
        m.draft = "open fred works"
        XCTAssertTrue(m.sendWhenRefined { nil })
        for _ in 0..<300 where !m.refiningSends.isEmpty || m.terminal.sending { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(m.terminal.messages.contains { $0.text.contains("open fred works") })
    }

    // MARK: the on-device model's training list (step 1, review change 7)

    func testTheModelTrainsOnFixedWordsAndItsVersionIsStable() {
        let d = UserDefaults(suiteName: "lm-" + UUID().uuidString)!
        let host = ["Kubernetes", "Blue Moon", "NR Chat"]
        let a = DictationModelWords.phrases(host: host, defaults: d)
        XCTAssertEqual(a.first, .init(text: "Kubernetes", count: DictationModelWords.hostCount))
        XCTAssertTrue(a.contains { $0.text == "GitHub" && $0.count == DictationModelWords.sharedCount })
        XCTAssertEqual(Set(a.map { $0.text.lowercased() }).count, a.count, "no repeats")
        let p = [DictationPronunciation("Kubernetes", ["f", "r", "E", "t", "w", "3`", "k", "s"])]
        let v1 = DictationModelWords.version(phrases: a, pronunciations: p)
        XCTAssertEqual(v1, DictationModelWords.version(phrases: DictationModelWords.phrases(host: host, defaults: d), pronunciations: p),
                       "the same words, the same version (no recompile): opening another song does not change these")
        d.set(["Waltz in A"], forKey: DictationWords.userWordsKey)
        XCTAssertNotEqual(v1, DictationModelWords.version(phrases: DictationModelWords.phrases(host: host, defaults: d), pronunciations: p),
                          "a stored word changes it")
        XCTAssertEqual(DictationModelWords.carriers(host: ["Kubernetes"]).map(\.text), ["open Kubernetes", "in Kubernetes", "the Kubernetes app", "Kubernetes is"])
    }

    func testBadPhonemesAreDroppedNotFatal() {
        let p = [DictationPronunciation("Kubernetes", ["f", "r", "E"]), DictationPronunciation("Blue Moon", ["n", "aI", "ZZZ"]),
                 DictationPronunciation("", ["f"])]
        let (kept, dropped) = DictationModelWords.checked(p, supported: ["f", "r", "E", "n", "aI"])
        XCTAssertEqual(kept.map(\.word), ["Kubernetes"])
        XCTAssertEqual(dropped.count, 2)
        XCTAssertTrue(dropped[0].contains("ZZZ"))
    }

    // MARK: the fake engine (review change 11)

    @MainActor func testTheScriptedEngineTypesItsWordsAndHandsOverAClip() async {
        let e = ScriptedDictation(script: .init(partials: ["open", "open fred works"], every: 0.02, seconds: 3))
        e.recordsClip = true
        e.start(audio: SilentDictationAudio())
        for _ in 0..<100 where e.partial != "open fred works" { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(e.partial, "open fred works")
        e.finish()
        XCTAssertEqual(e.takeClip()?.seconds ?? 0, 3, accuracy: 0.01)
        XCTAssertNil(e.takeClip())
    }
}
