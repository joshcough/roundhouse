import XCTest
@testable import BridgeChat
@testable import BridgeChatDictation

/// An audio session that refuses what the test says, the way iOS does ("Session activation failed", OSStatus '!pri').
@MainActor private final class FakeSession: DictationSessionControl {
    struct Refused: Error, CustomStringConvertible { var description: String { "Session activation failed" } }
    var refuseUsual = 0, refuseMixing = 0
    var refuseOff = 0
    var on = false
    var mode: Bool?
    var calls: [String] = []
    func configure(mixing: Bool) throws {
        calls.append("configure(\(mixing))")
        XCTAssertFalse(on, "the category is never changed while the session is on")
        mode = mixing
    }
    var handsFree = false
    func configureHandsFree() throws {
        calls.append("configure(handsFree)")
        XCTAssertFalse(on, "the category is never changed while the session is on")
        mode = nil; handsFree = true
    }
    func setActive(_ want: Bool) throws {
        calls.append("active(\(want))")
        if !want, refuseOff > 0 { refuseOff -= 1; throw Refused() }
        if want {
            if mode == false, refuseUsual > 0 { refuseUsual -= 1; throw Refused() }
            if mode == true, refuseMixing > 0 { refuseMixing -= 1; throw Refused() }
        }
        on = want
    }
}

/// A bridge that never answers (a hotel link over Tailscale at its worst).
private final class HangingTransport: ChatTransport, @unchecked Sendable {
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        try await Task.sleep(nanoseconds: 60_000_000_000)
        return (200, AsyncThrowingStream { $0.finish() })
    }
}

final class DictationSessionTests: XCTestCase {
    @MainActor func testTheUsualModeIsSetOnceAndReused() throws {
        let f = FakeSession(), s = DictationSession(control: f)
        try s.activate(); s.deactivate()
        try s.activate(); s.deactivate()
        XCTAssertEqual(f.calls, ["configure(false)", "active(true)", "active(false)", "active(true)", "active(false)"],
                       "configured once; Speak after Stop only turns it on again")
    }

    /// Story #323, code review 8: a refused off (the voice still stopping) stays on record as on and is tried again shortly, so
    /// other apps are not left ducked and the next Speak turns it off before it changes the category.
    @MainActor func testARefusedOffIsTriedAgainAndTheNextStartTurnsItOffFirst() async throws {
        let f = FakeSession(), s = DictationSession(control: f)
        try s.activateHandsFree()
        f.refuseOff = 1
        s.deactivate()
        XCTAssertTrue(s.active, "refused: still on")
        try await Task.sleep(nanoseconds: UInt64((DictationSession.retryAfter + 0.3) * 1_000_000_000))
        XCTAssertFalse(s.active, "the retry turned it off")
        XCTAssertFalse(f.on)
        try s.activateHandsFree()
        f.refuseOff = 1
        s.deactivate()
        f.calls = []
        try s.activate()
        XCTAssertEqual(f.calls.prefix(2), ["active(false)", "configure(false)"], "off before the category changes")
        try await Task.sleep(nanoseconds: UInt64((DictationSession.retryAfter + 0.3) * 1_000_000_000))
        XCTAssertTrue(s.active, "a late retry never turns off a session started again")
    }

    /// Story #323, plan review 7: one owner of the session, so plain Speak after hands-free sets its own category again.
    @MainActor func testSpeakAfterHandsFreeConfiguresRecordAgain() throws {
        let f = FakeSession(), s = DictationSession(control: f)
        try s.activate(); s.deactivate()
        try s.activateHandsFree(); s.deactivate()
        try s.activate(); s.deactivate()
        XCTAssertEqual(f.calls, ["configure(false)", "active(true)", "active(false)", "configure(handsFree)", "active(true)", "active(false)",
                                 "configure(false)", "active(true)", "active(false)"])
        XCTAssertEqual(s.mode, .record)
        try s.activateHandsFree()
        XCTAssertEqual(s.mode, .handsFree)
        XCTAssertNil(s.configured)
    }

    @MainActor func testOneRefusalIsRetriedInTheUsualMode() throws {
        let f = FakeSession(); f.refuseUsual = 1
        let s = DictationSession(control: f)
        try s.activate()
        XCTAssertTrue(f.on); XCTAssertEqual(f.mode, false)
        XCTAssertEqual(s.refusals.count, 1)
    }

    @MainActor func testOtherAudioThatWillNotYieldGetsMixedWith() throws {
        let f = FakeSession(); f.refuseUsual = 5
        let s = DictationSession(control: f)
        try s.activate()
        XCTAssertTrue(f.on); XCTAssertEqual(f.mode, true, "records alongside the other audio")
        f.refuseUsual = 0
        s.deactivate()
        try s.activate()
        XCTAssertEqual(f.mode, false, "the next Speak tries the usual mode first again")
    }

    @MainActor func testAFinalRefusalIsPlainWordsAndLeavesTheSessionOff() {
        let f = FakeSession(); f.refuseUsual = 5; f.refuseMixing = 5
        let s = DictationSession(control: f)
        XCTAssertThrowsError(try s.activate()) { e in
            XCTAssertEqual(e as? DictationError, .micBusy)
            XCTAssertEqual(DictationError.words(for: e), "Microphone busy, tap Speak again.")
        }
        XCTAssertFalse(f.on); XCTAssertFalse(s.active)
        XCTAssertEqual(s.refusals.count, 3)
    }

    func testApplesTextNeverReachesHim() {
        struct Apple: Error, LocalizedError { var errorDescription: String? { "Session activation failed" } }
        XCTAssertEqual(DictationError.words(for: Apple()), DictationError.busyWords)
        XCTAssertEqual(DictationError.words(for: DictationError.noMicrophone), DictationError.noMicrophone.errorDescription)
    }

    /// To-do #3047: after Stop the last words are still on their way; `finishing` says so until they are in, or a cancel.
    @MainActor func testFinishingLastsUntilTheLastWordsAreIn() async {
        let e = ScriptedDictation(script: .init(partials: ["install the latest"], every: 0.05, last: "install the latest Game maker app"))
        e.start(audio: SilentDictationAudio())
        for _ in 0..<100 where e.partial.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertFalse(e.finishing)
        e.finish()
        XCTAssertEqual(e.state, .idle); XCTAssertTrue(e.finishing)
        XCTAssertEqual(e.partial, "install the latest", "only the first guess yet")
        for _ in 0..<100 where e.finishing { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertFalse(e.finishing); XCTAssertEqual(e.partial, "install the latest Game maker app")
        e.start(audio: SilentDictationAudio()); e.finish(); e.stop()
        XCTAssertFalse(e.finishing, "a cancel waits for nothing")
    }

    /// The last words never come: the wait ends on its own at its limit, in the fake engine as in the real one.
    @MainActor func testTheWaitForTheLastWordsEndsAtItsLimit() async {
        let e = ScriptedDictation(script: .init(partials: ["install the latest"], every: 0.05, never: true))
        e.start(audio: SilentDictationAudio())
        for _ in 0..<100 where e.partial.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        e.finish()
        let real = SpeechDictation()   // never started: no microphone, no recognizer
        real.partial = "install the latest"
        real.waitForLastWords(Dictation.lastWordsLimit)
        XCTAssertTrue(e.finishing); XCTAssertTrue(real.finishing)
        let t0 = Date()
        for _ in 0..<500 where e.finishing || real.finishing { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertFalse(e.finishing); XCTAssertFalse(real.finishing)
        XCTAssertEqual(Date().timeIntervalSince(t0), Dictation.lastWordsLimit, accuracy: 1)
        XCTAssertEqual(e.partial, "install the latest"); XCTAssertEqual(real.partial, "install the latest", "what was heard stays")
    }

    /// #1881: Speak must start at once whatever the network; the Mac's probe runs behind it.
    @MainActor func testSpeakStartsAtOnceWithTheBridgeHanging() async {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        let r = DictationRefiner(makeClient: { BridgeClient(config: c, transport: HangingTransport()) },
                                 defaults: UserDefaults(suiteName: "session-" + UUID().uuidString)!, onMac: false)
        let e = ScriptedDictation(script: .init(partials: ["open"], every: 0.02, seconds: 1))
        let t0 = Date()
        e.recordsClip = r.begin(allowed: true)
        e.start(audio: SilentDictationAudio())
        XCTAssertLessThan(Date().timeIntervalSince(t0), 0.05, "nothing on Speak waits for the bridge")
        for _ in 0..<50 where e.partial != "open" { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(e.state, .listening)
        XCTAssertEqual(e.partial, "open", "Apple's live words arrive while the probe is still hanging")
        e.finish()
    }
}
