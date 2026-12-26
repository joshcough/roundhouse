import XCTest
@testable import BridgeChat

/// Story #323 (docs/plans/2026-12-18-hands-free.md): the app's pure half of hands-free. No microphone, no voice: numbers
/// and strings in, decisions out; the voice under test is the silent one, which never makes a synthesizer.
final class HandsFreeTests: XCTestCase {
    // MARK: end of speech (AC1, AC6)

    func testEndsAfterThePause() {
        var p = PauseDetector(pause: 1.2)
        p.words("deploy", at: 10)
        p.words("deploy the app", at: 11)
        XCTAssertFalse(p.ended(at: 12.1))
        XCTAssertEqual(p.end(at: 12.25), .quiet)
        XCTAssertFalse(p.ending(at: 11.5)); XCTAssertTrue(p.ending(at: 11.7), "the screen says that it is about to send")
    }

    /// To-do #3255: the pause runs from when he said the last word, not from when it was written.
    func testThePauseRunsFromTheLastWordSaid() {
        var p = PauseDetector(pause: 1.2)
        p.words("deploy the app", spokenEnd: 10, at: 10.8)
        XCTAssertFalse(p.ended(at: 11.19), "the words are still settling")
        XCTAssertEqual(p.end(at: 11.31), .quiet)
        p.words("Deploy the app.", at: 11.25)
        XCTAssertEqual(p.end(at: 11.31), .quiet, "a full stop and a capital are no new word")
        p.words("deploy the app now", spokenEnd: 99, at: 11.3)
        XCTAssertEqual(p.end(at: 12.55), .quiet, "a time to come counts as now")
    }

    func testVoiceWithoutNewWordsHoldsItOpen() {
        var p = PauseDetector(pause: 1.2)
        p.words("deploy the", at: 10)
        p.voiced(at: 11)   // still saying a long word the engine has not written yet
        XCTAssertFalse(p.ended(at: 12.1))
        XCTAssertEqual(p.end(at: 12.25), .quiet)
    }

    /// To-do #3255: a room that never gets quiet holds it open only so long after the last word.
    func testANoisyRoomOnlyHoldsItOpenSoLong() {
        var p = PauseDetector(pause: 1.2)
        p.words("deploy the app", at: 10)
        for t in stride(from: 10.0, through: 20.0, by: 0.1) { p.voiced(at: t) }
        XCTAssertFalse(p.ended(at: 12.1))
        XCTAssertEqual(p.end(at: 12.25), .noisyRoom)
    }

    func testNoWordsNeverEnds() {
        var p = PauseDetector(pause: 1.6)
        p.voiced(at: 1)
        XCTAssertFalse(p.ended(at: 100))
        p.words("   ", at: 2)
        XCTAssertFalse(p.ended(at: 100), "blanks are not words")
        p.words("hi", at: 3)
        p.reset()
        XCTAssertFalse(p.ended(at: 100), "a reset forgets the words")
    }

    // MARK: barge-in gate (AC3)

    func testGateNeedsSustainedVoice() {
        for secs in [0.1, 0.0213] {   // an iPad's buffers, and the ones asked for
            var g = VoiceGate(follows: false)
            var t = 0.0
            while !g.feed(db: -20, seconds: secs), t < 2 { t += secs }
            XCTAssertEqual(t + secs, 0.27, accuracy: 0.04, "about a quarter second of voice, whatever the buffer size")
            t = 0
            while g.feed(db: -60, seconds: secs), t < 2 { t += secs }
            XCTAssertLessThan(t, 0.25)
            g.reset()
            XCTAssertFalse(g.voiced)
        }
    }

    func testGateIgnoresAClick() {
        var g = VoiceGate()
        var any = false
        for i in 0..<64 { any = g.feed(db: i % 8 == 0 ? -5 : -60, seconds: 0.02) || any }   // a loud click every 8 buffers, quiet between
        XCTAssertFalse(any)
    }

    /// To-do #3255: the level follows the room: a fan is not his voice, and his voice over it is.
    func testTheGateFollowsTheRoom() {
        for room in [-70.0, -45, -30, -22] {
            var g = VoiceGate()
            for i in 0..<30 { g.feed(db: room + Double(i % 3) - 1, seconds: 0.1) }
            XCTAssertFalse(g.voiced, "room at \(room)")
            for _ in 0..<4 { g.feed(db: max(room + 12, -48), seconds: 0.1) }
            XCTAssertTrue(g.voiced, "a voice in a room at \(room)")
        }
        var barge = VoiceGate(follows: false)
        for _ in 0..<30 { barge.feed(db: -70, seconds: 0.1) }
        for _ in 0..<4 { barge.feed(db: -45, seconds: 0.1) }
        XCTAssertFalse(barge.voiced, "what is left of the app's own voice never cuts it off")
    }

    func testLevelOfABuffer() {
        XCTAssertEqual(VoiceGate.level(rms: 1), 0, accuracy: 0.001)
        XCTAssertEqual(VoiceGate.level(rms: 0.1), -20, accuracy: 0.001)
        XCTAssertEqual(VoiceGate.level(rms: 0), -160)
    }

    // MARK: held audio (plan review 6: the first words of a turn are not lost)

    func testHeldBuffersReachTheSinkFirstAndInOrder() {
        var h = HeldAudio<Int>(maxSeconds: 5)
        for i in 0..<10 { h.add(i, at: Double(i)) }
        XCTAssertEqual(h.take(), [4, 5, 6, 7, 8, 9], "the last 5 s, oldest first")
        XCTAssertEqual(h.take(), [], "taken once")
    }

    func testTheHoldIsEmptiedAfterSpokeAndTrimmedOnABargeIn() {
        var h = HeldAudio<Int>(maxSeconds: 5)
        for i in 0..<10 { h.add(i, at: Double(i) / 10) }
        h.keepLast(0.65, now: 0.9)
        XCTAssertEqual(h.take(), [3, 4, 5, 6, 7, 8, 9])
        h.add(1, at: 1); h.clear()
        XCTAssertEqual(h.take(), [], "after Spoke the hold (the voice's tail) is dropped")
    }

    // MARK: what is read

    func testWordsOfANoteAreItsTextCutWithAMore() {
        XCTAssertEqual(HandsFreeSpeech.words("**Done.** See [the PR](https://x/y)."), "Done. See the PR.")
        let long = String(repeating: "word ", count: 600)
        let w = HandsFreeSpeech.words(long)
        XCTAssertTrue(w.hasSuffix(HandsFreeSpeech.more))
        XCTAssertLessThanOrEqual(w.count, HandsFreeSpeech.maxChars + HandsFreeSpeech.more.count + 2)
    }

    func testStopWordsNormaliseAsThePageDoes() {
        XCTAssertEqual(HandsFreeSpeech.normal("Hands-free off!"), "hands free off")
        XCTAssertEqual(HandsFreeSpeech.normal("  Stop. "), "stop")
    }

    // MARK: silence (AC5)

    @MainActor func testSilentVoiceRecordsWordsAndMakesNoEngine() async throws {
        var made = 0
        let v = HandsFreeVoice(silent: true, fake: FakeSpeech(seconds: 0.05)) { made += 1; return SystemSpeech() }
        let done = expectation(description: "done")
        v.speak(id: "n7", text: "All done.") { done.fulfill() }
        XCTAssertEqual(v.speakingId, "n7")
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(v.spoken, ["All done."])
        XCTAssertNil(v.speakingId)
        XCTAssertFalse(v.madeEngine)
        XCTAssertEqual(made, 0)
    }

    @MainActor func testAStoppedSilentVoiceNeverSaysDone() async throws {
        let v = HandsFreeVoice(silent: true, fake: FakeSpeech(seconds: 0.05)) { SystemSpeech() }
        var said = false
        v.speak(id: "n7", text: "x") { said = true }
        v.stop()
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertFalse(said)
    }

    @MainActor func testTheFakeVoiceCutsTheListedReadingsHalfway() async throws {
        let v = HandsFreeVoice(silent: true, fake: FakeSpeech(seconds: 0.1, bargeIn: [2])) { SystemSpeech() }
        let first = expectation(description: "first read whole"), cut = expectation(description: "second cut")
        v.onFakeBargeIn = { cut.fulfill() }
        v.speak(id: "a", text: "one") { first.fulfill() }
        await fulfillment(of: [first], timeout: 2)
        v.speak(id: "b", text: "two") { XCTFail("a cut reading is not done") }
        await fulfillment(of: [cut], timeout: 2)
    }

    // MARK: fakes for UI tests

    func testScriptedTurnsPlayOnePerStart() throws {
        let s = try JSONDecoder().decode(ScriptedDictation.Script.self, from: Data(#"{"partials": [], "turns": [["a", "a b"], ["c"]]}"#.utf8))
        XCTAssertEqual(s.turns, [["a", "a b"], ["c"]])
        let f = try JSONDecoder().decode(FakeSpeech.self, from: Data(#"{"seconds": 2, "bargeIn": [1]}"#.utf8))
        XCTAssertEqual(f, FakeSpeech(seconds: 2, bargeIn: [1]))
    }
}
