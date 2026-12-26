import XCTest
import SwiftUI
import BridgeChat
@testable import RoundhouseChat

/// Story #323 (docs/plans/2026-12-18-hands-free.md): the app's half of hands-free with the scripted engine, the silent
/// audio and the silent voice. No microphone, no synthesizer, no sound.
@MainActor
final class BoardHandsFreeTests: XCTestCase {
    private var sent: [String] = []
    private var awake: [Bool] = []

    private func make(_ turns: [[String]], speech: FakeSpeech = FakeSpeech(seconds: 0.2), inFront: Bool = true) -> (BoardHandsFree, ScriptedDictation, SilentHandsFreeAudio) {
        let engine = ScriptedDictation(script: .init(partials: [], every: 0.05, turns: turns))
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t")) })
        let d = BoardDictation(engine: engine, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        d.inFront = { inFront }
        let audio = SilentHandsFreeAudio()
        let voice = HandsFreeVoice(silent: true, fake: speech) { XCTFail("no synthesizer in a test"); return SystemSpeech() }
        let h = BoardHandsFree(dictation: d, audio: audio, voice: voice)
        h.inFront = { inFront }
        h.keepAwake = { [weak self] in self?.awake.append($0) }
        h.send = { [weak self] in self?.sent.append($0) }
        sent = []; awake = []
        return (h, engine, audio)
    }

    private func wait(_ what: String, seconds: Double = 5, _ ok: @escaping () -> Bool) async {
        let until = Date().addingTimeInterval(seconds)
        while !ok() && Date() < until { try? await Task.sleep(for: .milliseconds(25)) }
        XCTAssertTrue(ok(), what)
    }

    private func events() -> [String] {
        sent.compactMap { js in
            guard let a = js.range(of: "{detail: "), let b = js.range(of: "}));", options: .backwards) else { return nil }
            let json = String(js[a.upperBound..<b.lowerBound])
            guard let o = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { return nil }
            return [o["event"] as? String, o["text"] as? String, o["id"] as? String, o["why"] as? String].compactMap { $0 }.joined(separator: " ")
        }
    }

    // MARK: AC1: listen, the pause, heard

    func testAPauseSendsTheCleanedWordsHeard() async throws {
        let (h, _, audio) = make([["deploy", "deploy the app"]])
        h.handle(.listen)
        XCTAssertTrue(h.on); XCTAssertTrue(audio.opened)
        await wait("heard after the pause", seconds: 6) { self.events().contains { $0.hasPrefix("heard") } }
        let heard = events().first ?? ""
        XCTAssertTrue(heard.lowercased().hasPrefix("heard deploy the app"), heard)
        XCTAssertEqual(h.phase, .quiet)
        XCTAssertFalse(h.dictation.engine.state == .listening, "the recogniser is off once the words went")
    }

    func testNothingSaidIsSilence() async throws {
        let (h, _, _) = make([[]])
        h.silenceAfter = 0.3
        h.handle(.listen)
        await wait("silence") { self.events() == ["silence"] }
    }

    // MARK: AC3: the recogniser is off while the voice reads; a barge-in stops it and listens

    func testTheEngineIsNotRunningWhileSpeaking() async throws {
        let (h, engine, _) = make([["hello there"]], speech: FakeSpeech(seconds: 0.3))
        h.handle(.listen)
        await wait("listening") { engine.state == .listening }
        h.handle(.speak(id: "n7", text: "**All** done.", bargeIn: true))
        XCTAssertNotEqual(engine.state, .listening, "no recogniser while the voice speaks")
        XCTAssertEqual(h.voice.spoken, ["All done."])
        await wait("spoke") { self.events().contains("spoke n7") }
        XCTAssertEqual(h.phase, .quiet)
    }

    func testBargeInStopsTheVoiceAndListens() async throws {
        let (h, engine, _) = make([["wait"]], speech: FakeSpeech(seconds: 0.4, bargeIn: [1]))
        h.handle(.speak(id: "n7", text: "A long answer.", bargeIn: true))
        await wait("barge-in") { self.events().contains("bargeIn") }
        XCTAssertNil(h.voice.speakingId, "the voice stopped")
        XCTAssertEqual(h.phase, .listening)
        await wait("listening") { engine.state == .listening }
        XCTAssertFalse(events().contains("spoke n7"), "a cut reading never says it was read")
    }

    func testNoBargeInWhenTheSpeakSaysSo() async throws {
        let (h, _, _) = make([], speech: FakeSpeech(seconds: 0.3, bargeIn: [1]))
        h.handle(.speak(id: "qc1", text: "Question. Option 1: Yes.", bargeIn: false))
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertFalse(events().contains("bargeIn"))
        XCTAssertEqual(h.phase, .speaking(id: "qc1", bargeIn: false), "a card's reading is not cut off by a voice")
    }

    // MARK: AC2: lifecycle

    func testTheScreenStaysOnOnlyWhileHandsFreeIsOn() {
        let (h, _, _) = make([])
        h.handle(.listen)
        h.handle(.quiet)
        h.handle(.end)
        XCTAssertEqual(awake, [true, false])
        XCTAssertFalse(h.on)
        h.end(why: "x")
        XCTAssertEqual(awake.last, false)
    }

    func testBackgroundEndsTheSession() {
        let (h, _, audio) = make([])
        h.handle(.listen)
        h.scene(.background)
        XCTAssertFalse(h.on); XCTAssertFalse(audio.opened)
        XCTAssertEqual(events(), ["ended the app left the screen"])
    }

    func testInactiveEndsItOnceListening() async throws {
        let (h, engine, _) = make([["hi"]])
        h.handle(.listen)
        await wait("listening") { engine.state == .listening }
        await wait("started") { !h.dictation.isStarting }
        h.scene(.inactive)
        XCTAssertFalse(h.on)
        XCTAssertNotEqual(engine.state, .listening)
    }

    func testListenIsRefusedWhenNotInFront() {
        let (h, engine, audio) = make([["hi"]], inFront: false)
        h.handle(.listen)
        XCTAssertFalse(h.on); XCTAssertFalse(audio.opened)
        XCTAssertNotEqual(engine.state, .listening)
        h.handle(.speak(id: "n1", text: "x", bargeIn: true))
        XCTAssertTrue(h.voice.spoken.isEmpty, "nothing is read in the background")
        XCTAssertEqual(Set(events()), ["ended the app is not in front"], "code review 2: the page, which shows Listening, is told")
    }

    func testTheCapsulesStopTellsThePageWithNoReason() {
        let (h, _, _) = make([])
        h.handle(.listen)
        h.end(why: "")
        XCTAssertEqual(sent.count, 1)
        XCTAssertTrue(sent[0].contains(#""event":"ended""#) && sent[0].contains(#""why":"""#))
        h.end(why: "again")
        XCTAssertEqual(sent.count, 1, "an ended session says it once")
    }

    /// Code review 3: with hands-free off, a sheet or an audio interruption leaves a plain Speak alone.
    func testEndingWhenOffLeavesAPlainSpeakAlone() async throws {
        let (h, engine, _) = make([["just speak"]])
        h.dictation.start(draft: "", audio: nil, handsFree: false)
        await wait("listening") { engine.state == .listening }
        h.end(why: "a sheet opened")
        XCTAssertEqual(engine.state, .listening)
        XCTAssertTrue(sent.isEmpty)
        h.dictation.cancel()
    }

    /// Code review 7: a note with nothing to say (only code) is done at once.
    func testANoteWithNothingToSayIsDoneAtOnce() {
        let (h, _, _) = make([])
        h.handle(.speak(id: "n9", text: "```\nlet x = 1\n```", bargeIn: true))
        XCTAssertTrue(h.voice.spoken.isEmpty)
        XCTAssertEqual(events(), ["spoke n9"])
        XCTAssertEqual(h.phase, .quiet)
    }

    func testNoAudioBackgroundMode() {
        let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
        XCTAssertFalse(modes.contains("audio"), "the app never keeps listening or speaking in the background")
    }

    // MARK: offered to nobody until it works (to-do #3256)

    func testHandsFreeIsOfferedOnlyWithTheSwitch() {
        let d = UserDefaults(suiteName: "hands-free-offer")!
        defer { d.removePersistentDomain(forName: "hands-free-offer") }
        XCTAssertFalse(BoardHandsFree.ready)
        XCTAssertFalse(BoardHandsFree.offered(d), "nobody is offered it")
        d.set(true, forKey: BoardHandsFree.offerKey)
        XCTAssertEqual(BoardHandsFree.offered(d), BoardDictation.offered, "the switch brings the offer back")
        XCTAssertTrue(BoardNative.featuresScript(dictation: true, handsFree: false).contains("handsFree: false"))
    }

    // MARK: AC5: on-device, silent

    func testHandsFreeNeverRecordsAClipOrUsesTheMac() async throws {
        let (h, engine, _) = make([["hello"]])
        h.handle(.listen)
        await wait("listening") { engine.state == .listening }
        XCTAssertFalse(engine.recordsClip, "no clip: nothing for the Mac, nothing leaves the device")
        XCTAssertTrue(h.dictation.handsFree)
        h.end(why: nil)
    }

    func testTheOnDeviceRefusalEndsItWithItsWords() async throws {
        let (h, engine, _) = make([["x"]])
        h.handle(.listen)
        engine.state = .failed("This iPhone cannot keep dictation on the device.")
        await wait("ended") { !h.on }
        XCTAssertEqual(events(), ["ended This iPhone cannot keep dictation on the device"])
    }

    func testATestLaunchMakesNoVoiceAndNoAudioEngine() {
        XCTAssertTrue(BoardHandsFree.silent, "a test (and any simulator) is silent")
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t")) })
        let d = BoardDictation(engine: Dictation(), audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        let h = BoardHandsFree.make(dictation: d)
        XCTAssertTrue(h.audio is SilentHandsFreeAudio)
        XCTAssertTrue(h.voice.silent)
        h.inFront = { true }
        h.keepAwake = { _ in }
        h.handle(.speak(id: "n1", text: "Hello.", bargeIn: true))
        XCTAssertFalse(h.voice.madeEngine)
        h.end(why: nil)
    }
}
