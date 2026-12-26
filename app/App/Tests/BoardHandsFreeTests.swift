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
        h.log = HandsFreeLog(defaults: Self.scratch)
        sent = []; awake = []
        return (h, engine, audio)
    }

    static let scratch = UserDefaults(suiteName: "hands-free-tests")!
    override func setUp() { Self.scratch.removePersistentDomain(forName: "hands-free-tests") }

    private func wait(_ what: String, seconds: Double = 5, _ ok: @escaping () -> Bool) async {
        let until = Date().addingTimeInterval(seconds)
        while !ok() && Date() < until { try? await Task.sleep(for: .milliseconds(25)) }
        XCTAssertTrue(ok(), what)
    }

    /// What the page was told it is doing (to-do #3255), and everything else.
    private func stages() -> [String] { all().filter { $0.hasPrefix("stage ") }.map { String($0.dropFirst(6)) } }
    private func events() -> [String] { all().filter { !$0.hasPrefix("stage ") } }
    private func logged() -> [String] { HandsFreeLog.sessions(Self.scratch).last?.lines.map(\.what) ?? [] }
    private func all() -> [String] {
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
        XCTAssertEqual(events().count, 1)
        XCTAssertTrue(sent.last!.contains(#""event":"ended""#) && sent.last!.contains(#""why":"""#))
        h.end(why: "again")
        XCTAssertEqual(events().count, 1, "an ended session says it once")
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

    // MARK: to-do #3255: at every moment the page knows what it is doing, and one try leaves a log

    func testEachStageIsToldOnceAndTheLogHasNoWords() async throws {
        let (h, _, _) = make([["", "", "", "", "deploy", "deploy the zebra"]])
        h.handle(.listen)
        await wait("heard", seconds: 6) { self.events().contains { $0.hasPrefix("heard") } }
        XCTAssertEqual(stages(), ["opening", "listening", "hearing", "ending"])
        h.handle(.endBecause("you said stop"))
        XCTAssertFalse(h.on)
        XCTAssertEqual(logged().first, "on"); XCTAssertEqual(logged().last, "off: you said stop")
        XCTAssertTrue(logged().contains { $0.hasPrefix("sentence over: quiet after the last word, 3 words") }, "\(logged())")
        XCTAssertFalse(logged().contains { $0.lowercased().contains("zebra") }, "never what he said")
    }

    func testTheMicrophonesQuestionComesFirstAndDoesNotEndIt() async throws {
        let (h, engine, audio) = make([["hello"]])
        var answer: CheckedContinuation<Bool, Never>?
        var allowed: Bool?
        h.micAllowed = { allowed }
        h.askMic = { await withCheckedContinuation { answer = $0 } }
        h.handle(.listen)
        await wait("asked") { answer != nil }
        XCTAssertEqual(stages(), ["permission"]); XCTAssertFalse(audio.opened)
        h.scene(.inactive)   // the question itself makes the scene inactive
        XCTAssertEqual(events(), [])
        allowed = true; answer?.resume(returning: true)
        await wait("listens once allowed") { engine.state == .listening }
        XCTAssertTrue(audio.opened)
        h.end(why: nil)
    }

    func testARefusedMicrophoneSaysWhereToTurnItOn() {
        let (h, _, audio) = make([["hello"]])
        h.micAllowed = { false }
        h.handle(.listen)
        XCTAssertFalse(audio.opened); XCTAssertFalse(h.on)
        XCTAssertEqual(events(), ["ended " + BoardHandsFree.micOff])
        XCTAssertEqual(logged().last, "off: " + BoardHandsFree.micOff)
    }

    func testAMicrophoneWithNoSoundEndsItAndSaysSo() async throws {
        let (h, engine, audio) = make([[]])
        audio.hearing = false
        h.handle(.listen)
        await wait("listening") { engine.state == .listening }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(stages(), ["opening"], "never Listening while nothing comes in")
        audio.onDead?(HandsFreeAudio.noSound)
        XCTAssertEqual(events(), ["ended " + HandsFreeAudio.noSound]); XCTAssertFalse(h.on)
    }

    func testTheBarMovesOnlyWithTheMicrophone() async throws {
        let (h, _, audio) = make([[]])
        h.handle(.listen)
        XCTAssertFalse(sent.contains { $0.contains("nr-handsfree-level") })
        audio.onLevel?(-15, 0.1)
        XCTAssertEqual(sent.filter { $0.contains("nr-handsfree-level") }, ["window.dispatchEvent(new CustomEvent(\"nr-handsfree-level\", {detail: 1.00}));"])
        h.handle(.speak(id: "n1", text: "Hi.", bargeIn: true))
        audio.onLevel?(-60, 0.1)
        XCTAssertEqual(sent.filter { $0.contains("nr-handsfree-level") }.count, 1, "the voice that reads does not move it")
        XCTAssertTrue(audio.reading, "the microphone is not opened again under the voice")
        h.end(why: nil)
    }

    func testThePagesReasonForTheEndReachesTheLog() {
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "end", "why": "you said stop"] as [String: Any]), .handsFree(.endBecause("you said stop")))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "end"] as [String: Any]), .handsFree(.end))
    }

    func testSettingsCopiesTheLogOnATapOnly() async {
        let l = HandsFreeLog(defaults: Self.scratch); l.begin(about: "test"); l.end("x")
        let host = BoardSettingsHost(defaults: Self.scratch)
        var copied: [String] = []
        host.copy = { copied.append($0) }
        func row() async -> BoardSettings.Pref? { await host.prefs().first { $0.key == BoardSettings.handsFreeLogKey } }
        let before = await row()
        XCTAssertEqual(before?.kind, "button"); XCTAssertEqual(before?.status, "Copy"); XCTAssertTrue(copied.isEmpty)
        await host.setPref(BoardSettings.handsFreeLogKey, true)
        XCTAssertEqual(copied.count, 1); XCTAssertTrue(copied[0].contains("off: x"))
        let after = await row(), later = await row()
        XCTAssertEqual(after?.status, "Copied"); XCTAssertEqual(later?.status, "Copy")
    }

    // MARK: offered by one switch (to-do #3256), and one device can differ

    func testHandsFreeIsOfferedByOneSwitch() {
        let d = UserDefaults(suiteName: "hands-free-offer")!
        defer { d.removePersistentDomain(forName: "hands-free-offer") }
        XCTAssertEqual(BoardHandsFree.offered(d), BoardHandsFree.ready && BoardDictation.offered)
        d.set(true, forKey: BoardHandsFree.offerKey)
        XCTAssertEqual(BoardHandsFree.offered(d), BoardDictation.offered, "one device can have it")
        d.set(false, forKey: BoardHandsFree.offerKey)
        XCTAssertFalse(BoardHandsFree.offered(d), "one device can be without it")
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
