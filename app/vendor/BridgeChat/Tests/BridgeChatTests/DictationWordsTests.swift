import XCTest
import AVFoundation
@testable import BridgeChat
@testable import BridgeChatDictation

/// To-do #2728: no word is lost. Every place where one was, with a scripted microphone and engine: no real microphone, no
/// permission, no sound.
@MainActor
final class DictationWordsTests: XCTestCase {

    /// A microphone the test speaks into: buffers of a known length, so the engine's side can name each.
    final class Mic: DictationAudio {
        var listener: (@Sendable (AVAudioPCMBuffer) -> Void)?
        var open = false, restarts = 0, broken = false
        private var stopped: (@MainActor () -> Void)?
        func startDictationAudio(_ f: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws { listener = f; open = true }
        func stopDictationAudio() { listener = nil; open = false }
        func restartDictationAudio() throws { restarts += 1; if broken { throw DictationError.micBusy } }
        func whenDictationAudioStops(_ f: @escaping @MainActor () -> Void) { stopped = f }
        func unplugged() { stopped?() }
        func hear(_ n: Int, silent: Bool = false) {
            let b = AVAudioPCMBuffer(pcmFormat: AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!, frameCapacity: 1600)!
            b.frameLength = AVAudioFrameCount(n)
            for i in 0..<n { b.floatChannelData![0][i] = silent ? 0 : 0.1 }
            listener?(b)
        }
    }

    final class Engine: LiveFeed, @unchecked Sendable {
        private let lock = NSLock()
        private var got: [Int] = []
        private(set) var ended = false, cancelled = false
        private let stream: AsyncThrowingStream<LiveResult, Error>, out: AsyncThrowingStream<LiveResult, Error>.Continuation
        init() { (stream, out) = AsyncThrowingStream<LiveResult, Error>.makeStream() }
        var heard: [Int] { lock.lock(); defer { lock.unlock() }; return got }
        func results() -> AsyncThrowingStream<LiveResult, Error> { stream }
        func append(_ b: AVAudioPCMBuffer) { lock.lock(); got.append(Int(b.frameLength)); lock.unlock() }
        func finish() async { ended = true }
        func cancel() { cancelled = true; out.finish() }
        func write(_ t: String, final: Bool = false, _ start: Double = 1, _ end: Double = 2) { out.yield(LiveResult(text: t, final: final, start: start, end: end)) }
        func close() { out.finish() }
        func die() { out.finish(throwing: DictationError.notListening) }
    }

    private func dictation(_ engines: [Engine], after: Double = 0) -> SpeechDictation {
        let d = SpeechDictation()
        d.allowed = { .authorized }
        d.ask = { XCTFail("no test asks a person"); return .denied }
        let left = Left(engines)
        d.makeLive = { _ in try? await Task.sleep(nanoseconds: UInt64(after * 1_000_000_000)); return left.next() }
        return d
    }
    private final class Left: @unchecked Sendable {
        private let lock = NSLock(); private var all: [Engine]
        init(_ e: [Engine]) { all = e }
        func next() -> Engine? { lock.lock(); defer { lock.unlock() }; return all.isEmpty ? nil : all.removeFirst() }
    }
    private func until(_ what: String, seconds: Double = 5, _ ok: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !ok(), Date() < end { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(ok(), what)
    }

    // MARK: the start

    /// "Wanna buy a pack": what he said between the tap and the engine being ready was never recorded.
    func testWhatIsSaidWhileTheEngineLoadsReachesIt() async {
        let e = Engine(), d = dictation([e], after: 0.5), mic = Mic()
        d.start(audio: mic)
        XCTAssertTrue(mic.open, "the microphone is on when the tap returns, before the engine is asked for")
        mic.hear(101); mic.hear(102)
        await until("listening, the engine still loading") { d.state == .listening }
        XCTAssertEqual(e.heard, [])
        mic.hear(103)
        await until("the engine has it all") { e.heard.count == 3 }
        mic.hear(104)
        XCTAssertEqual(e.heard, [101, 102, 103, 104])
        d.stop()
    }

    func testItSaysListeningOnlyOnceSoundIsKept() async throws {
        let d = dictation([Engine()]), mic = Mic()
        d.start(audio: mic)
        XCTAssertTrue(d.starting); XCTAssertEqual(d.state, .idle)
        mic.hear(100, silent: true)   // a microphone still waking up
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertTrue(d.starting, "only zeros so far")
        mic.hear(100)
        await until("listening") { d.state == .listening && !d.starting }
        d.stop()
    }

    func testAMicrophoneThatNeverComesIsARefusal() async {
        let d = dictation([Engine()]), mic = Mic()
        d.start(audio: mic)
        await until("refused", seconds: 8) { d.state == .failed(DictationError.busyWords) }
        XCTAssertFalse(d.starting); XCTAssertFalse(mic.open)
    }

    /// Speech that had begun before the microphone was on: said plainly. A sentence that begins later is not.
    func testATalkerWhoWasFasterIsTold() async {
        for (start, says) in [(0.0, true), (0.4, false)] {
            let e = Engine(), d = dictation([e]), mic = Mic()
            d.start(audio: mic); mic.hear(100)
            await until("listening") { d.state == .listening }
            e.write("Wanna buy a pack", final: true, start, 2)
            await until("the words") { d.partial == "Wanna buy a pack" }
            XCTAssertEqual(!d.missed.isEmpty, says, d.missed)
            d.stop()
        }
    }

    // MARK: the end

    func testStopHearsTheEndOfTheLastWord() async {
        let e = Engine(), d = dictation([e]), mic = Mic()
        var ends = 0
        d.start(audio: mic); mic.hear(101)
        await until("the engine has it") { e.heard == [101] }
        d.onAudioEnd = { ends += 1 }
        d.finish()
        XCTAssertEqual(d.state, .idle); XCTAssertTrue(d.finishing)
        mic.hear(102)   // still on its way when he tapped Stop
        XCTAssertEqual(e.heard, [101, 102])
        XCTAssertEqual(ends, 0, "the clip is not whole yet")
        await until("the engine is told") { e.ended }
        XCTAssertFalse(mic.open); XCTAssertEqual(ends, 1)
        e.write("workers", final: true); e.close()
        await until("done") { !d.finishing }
        XCTAssertEqual(d.partial, "workers")
        XCTAssertEqual(d.missed, "")
    }

    func testStopBeforeTheEngineIsReadyKeepsTheWords() async {
        let e = Engine(), d = dictation([e], after: 0.8), mic = Mic()
        d.start(audio: mic); mic.hear(101)
        await until("listening") { d.state == .listening }
        d.finish()
        await until("the engine came and was told it is over") { e.ended }
        XCTAssertEqual(e.heard, [101])
        XCTAssertTrue(d.finishing, "Send waits for them")
        e.write("Yes please", final: true); e.close()
        await until("done") { !d.finishing }
        XCTAssertEqual(d.partial, "Yes please")
    }

    func testLastWordsThatNeverComeAreBounded() async {
        let e = Engine(), d = dictation([e]), mic = Mic()
        d.start(audio: mic); mic.hear(101)
        await until("the engine has it") { e.heard == [101] }
        e.write("so far")
        await until("words") { d.partial == "so far" }
        d.finish()
        await until("let go", seconds: 5) { !d.finishing }
        XCTAssertEqual(d.partial, "so far", "what was shown stays")
        XCTAssertEqual(d.missed, DictationMissed.end)
    }

    func testNothingLandsAfterACancel() async throws {
        let e = Engine(), d = dictation([e]), mic = Mic()
        d.start(audio: mic); mic.hear(101)
        await until("the engine has it") { e.heard == [101] }
        d.stop()
        e.write("late", final: true)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(d.partial, "")
        XCTAssertTrue(e.cancelled); XCTAssertFalse(mic.open)
    }

    // MARK: in the middle

    /// Headphones in or out stop the microphone; it stayed "Listening" and heard nothing for 30 seconds.
    func testAStoppedMicrophoneIsOpenedAgain() async {
        for noticed in [true, false] {
            let e = Engine(), d = dictation([e]), mic = Mic()
            d.start(audio: mic); mic.hear(101)
            await until("the engine has it") { e.heard == [101] }
            if noticed { mic.unplugged(); XCTAssertEqual(mic.restarts, 1, "at once when the source says so") }
            await until("opened again", seconds: 3) { mic.restarts >= 1 }
            XCTAssertEqual(d.missed, DictationMissed.gap)
            mic.hear(102)
            XCTAssertEqual(e.heard, [101, 102])
            XCTAssertEqual(d.state, .listening)
            d.stop()
        }
    }

    func testAMicrophoneThatStaysAwayEndsItAndSaysSo() async {
        let e = Engine(), d = dictation([e]), mic = Mic()
        d.start(audio: mic); mic.hear(101)
        await until("listening") { d.state == .listening }
        mic.broken = true
        await until("ended", seconds: 10) { d.state == .idle }
        XCTAssertEqual(d.missed, DictationMissed.stopped)
        d.stop()
    }

    func testAnEngineThatDiesHandsOverToAnother() async {
        let a = Engine(), b = Engine(), d = dictation([a, b]), mic = Mic()
        d.start(audio: mic)
        for _ in 0..<20 { mic.hear(1600) }   // 2 s of sound
        await until("the first has it") { a.heard.count == 20 }
        a.write("I do not", 0.5, 1.0)
        await until("words") { d.partial == "I do not" }
        a.die()
        mic.hear(77)
        await until("the second has what the first one's words do not cover") { b.heard.count == 11 }
        XCTAssertEqual(b.heard.last, 77)
        b.write("want this", 0, 1)
        await until("joined") { d.partial == "I do not want this" }
        XCTAssertEqual(d.state, .listening)
        XCTAssertEqual(d.missed, DictationMissed.engine)
        d.stop()
    }

    // MARK: the old engine's hand-over (its requests cannot run here: the sound they are given, and the text)

    func testTheNextSegmentHearsWhatTheLastOneDidNot() {
        let box = RequestBox(), mic = Mic()
        mic.listener = { box.append($0) }
        box.hold(); mic.hear(1600)
        XCTAssertEqual(box.set(SFRequest()), 0, "the first gets the sound from the start")
        for _ in 0..<9 { mic.hear(1600) }
        XCTAssertEqual(box.position, 1.0, accuracy: 0.001)
        XCTAssertEqual(box.set(SFRequest(), from: 0.55), 0.5, accuracy: 0.001, "the next one from the word before on")
        for _ in 0..<100 { mic.hear(1600) }
        XCTAssertEqual(box.set(SFRequest(), from: 0), 11.0 - RequestBox.recentSeconds, accuracy: 0.11, "at most the last seconds")
        XCTAssertEqual(box.set(SFRequest()), 11.0, accuracy: 0.001)
    }

    func testAHandOverDoublesNothing() {
        let j = { (a: String, b: String) in DictationText.join([a, b], overlapped: [1]) }
        XCTAssertEqual(j("Put it on the board", "the board and leave it"), "Put it on the board and leave it")
        XCTAssertEqual(j("Look at the segment", "ment and tell me"), "Look at the segment ment and tell me", "one odd piece is kept, never guessed away")
        XCTAssertEqual(j("Look at the segment the", "ment the board"), "Look at the segment the board")
        XCTAssertEqual(j("Put it on the", "board"), "Put it on the board")
        XCTAssertEqual(DictationText.join(["No.", "No, not that"], overlapped: []), "No. No, not that", "said twice, no overlap: both stay")
    }

    // MARK: a result never takes words away

    func testAResultThatLostTheStartKeepsIt() {
        let k = DictationText.keepingStart
        XCTAssertEqual(k("I don't wanna buy", "Wanna buy a pack"), "I don't wanna buy a pack")
        XCTAssertEqual(k("I don't", "Don't buy it"), "I don't buy it")
        XCTAssertEqual(k("The agent is stuck on the", "The agents stuck on the board"), "The agents stuck on the board", "the start is there, said differently: nothing doubles")
        XCTAssertEqual(k("That is fine I like that", "That's fine, I like that."), "That's fine, I like that.")
        XCTAssertEqual(k("I don't wanna buy a pack I think", "Wanna buy a pack I think"), "I don't wanna buy a pack I think", "a second I later on is not the lost one")
        XCTAssertEqual(k("I wanna buy a pack and I think", "Wanna buy a pack and I think"), "I wanna buy a pack and I think")
        XCTAssertEqual(k("You want that", "That you want"), "That you want")
        XCTAssertEqual(k("I want the board", "I want the blue board"), "I want the blue board", "a revision stands")
        XCTAssertEqual(k("The bored is wrong", "The board is wrong"), "The board is wrong")
        XCTAssertEqual(k("the the board is", "the board is red"), "the board is red", "a word said twice")
        XCTAssertEqual(k("um show me", "show me the list"), "show me the list")
        XCTAssertEqual(k("", "hello there"), "hello there")
        var segments = ["I don't wanna buy"], slots = [0: 0]
        DictationText.place("Wanna buy a pack", segment: 0, segments: &segments, slots: &slots)
        XCTAssertEqual(segments, ["I don't wanna buy a pack"])
    }

    /// To-do #3270: the Mac's text stops before the words he saw in the box did: they stay.
    func testAResultThatLostTheEndKeepsIt() {
        let k = DictationText.keepingEnd
        XCTAssertEqual(k("install the latest build on the iPad", "Install the latest build."), "Install the latest build on the iPad")
        XCTAssertEqual(k("the board is red. Fix it today", "The board is red."), "The board is red. Fix it today")
        XCTAssertEqual(k("open the cloud code page", "Open the Claude Code page."), "Open the Claude Code page.", "a revision stands")
        XCTAssertEqual(k("fix it on the board and tell me on the board", "Fix it on the board and tell me on the board."), "Fix it on the board and tell me on the board.")
        XCTAssertEqual(k("install the latest build um", "Install the latest build."), "Install the latest build.")
        XCTAssertEqual(k("the mac heard this", "The Mac heard this clearly."), "The Mac heard this clearly.")
        XCTAssertEqual(k("", "Hello there now."), "Hello there now.")
        XCTAssertEqual(k("yes please do it", "Yes."), "Yes.", "too short to say where it stopped")
    }

    func testTheLiveTextKeepsWordsNoResultReplaced() {
        var t = DictationLiveText()
        _ = t.take("I do not want it", final: false, start: 0, end: 2)
        XCTAssertEqual(t.take("Never", final: false, start: 4, end: 5), "I do not want it Never", "about later sound: the earlier words stay")
        t = DictationLiveText()
        _ = t.take("I do not want it now", final: false, start: 0, end: 3)
        XCTAssertEqual(t.take("I do not", final: true, start: 0, end: 1), "I do not want it now", "settled the start only")
        t = DictationLiveText()
        _ = t.take("Never", final: false, start: 0, end: 1)
        XCTAssertEqual(t.take("", final: true, start: 0, end: 1), "Never", "a final result with no words")
        t = DictationLiveText()
        _ = t.take("I don't wanna buy a pack", final: false, start: 0, end: 2)
        XCTAssertEqual(t.take("Wanna buy a pack.", final: true, start: 0, end: 2), "I don't wanna buy a pack.")
        t = DictationLiveText()
        _ = t.take("I do not", final: false, start: 0, end: 2)
        _ = t.take("want it", final: false, start: 2, end: 3)
        XCTAssertEqual(t.take("I do not.", final: true, start: 0, end: 2), "I do not. want it", "its own final after later words: replaced, not added")
        XCTAssertEqual(t.take("want it now", final: true, start: 2, end: 3.5), "I do not. want it now")
        t = DictationLiveText()
        _ = t.take("I do not", final: false, start: 0, end: 2)
        _ = t.take("want", final: false, start: 2, end: 3)
        XCTAssertEqual(t.take("I do not want it", final: true, start: 0, end: 3), "I do not want it", "one final for both")
        t = DictationLiveText()
        _ = t.take("install the latest", final: false, start: 0, end: 1)
        XCTAssertEqual(t.take("Install the latest app.", final: true, start: 0, end: 1), "Install the latest app.", "the same sound: the final one wins")
    }

    // MARK: "slash" said as a word (to-do #3249)

    /// What the recognizer wrote (the first two are real ones; the rest came from `say` clips through tools/dictation-replay.sh's test).
    func testSlashStaysAWordInASentence() {
        for (heard, meant) in [
            ("corrupted versions of guitar bosses like/and Paul Gilbert", "corrupted versions of guitar bosses like slash and Paul Gilbert"),
            ("The other one like/was literally going to just be a top hat", "The other one like slash was literally going to just be a top hat"),
            ("/Was a guitar player in the 80s", "Slash was a guitar player in the 80s"),
            ("I saw him. /Is he good?", "I saw him. Slash is he good?"),
            ("Then use the/command and tell me", "Then use the slash command and tell me"),
            ("I think/isn’t that good.", "I think slash isn’t that good."),
            ("like/and Paul, and like/was", "like slash and Paul, and like slash was"),
        ] { XCTAssertEqual(DictationText.slashWord(heard), meant) }
        XCTAssertEqual(DictationText.fixUp("like/was on get hub"), "like slash was on GitHub", "while he talks")
        XCTAssertEqual(DictationText.clean("like/was here"), "like slash was here", "and at the end")
    }

    /// Meant as the sign, or not sure: left as it is.
    func testASlashThatIsASignStays() {
        for s in ["choose red and/or blue", "one or/and the other", "his/her name", "he/she", "It is open 24/7", "on 12/26/2026", "3/4 time", "1/2",
                  "the is/was question", "has/have", "user/home/music", "src/and/or", "/clear to the terminal and then/compact", "/clear", "/is/it", "input/output",
                  "https://example.com/was here", "example.com/and", "docs/was.md", "~/is", "a bottle/can", "a trust/will", "than/play today", "like / was", "AC/DC", "/", "a/", "", "no sign"] { XCTAssertEqual(DictationText.slashWord(s), s) }
    }

    /// Only signs change: every word before is there after, in order, and a second pass changes nothing.
    func testSlashNeverLosesAWord() {
        let bits = ["like", "/", "and", "was", "/Was", "the/command", "the", "24/7", "his/her", ".", "Paul", "isn't", "a/b/c", "“is”"]
        func words(_ s: String) -> [String] { s.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init).filter { $0 != "slash" } }
        for a in bits { for b in bits { for c in bits { for gap in ["", " "] {
            let s = [a, b, c].joined(separator: gap), t = DictationText.slashWord(s)
            XCTAssertEqual(words(t), words(s), s)
            XCTAssertEqual(DictationText.slashWord(t), t, s)
            XCTAssertEqual(s.filter { $0 == "/" }.count, t.filter { $0 == "/" }.count + t.lowercased().components(separatedBy: "slash").count - 1, "each sign is a sign or its word: \(s)")
        } } } }
    }
}

import Speech
private typealias SFRequest = SFSpeechAudioBufferRecognitionRequest
