import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// To-do #3292: Speak in the screenshot sheet of the apps with native screens: the message box's dictation (DictationBox) with the
/// sheet's note as its box. A scripted engine: no microphone, no sound.
@MainActor
final class CaptureSpeakTests: XCTestCase {
    private final class Host: ChatHost {
        var systemPrompt = "SYS"
        var bridgeDefaultURL: String? { nil }
        func context() -> String { "" }
        var tools: [ToolSpec] { [] }
        func run(_ call: ToolCall) async -> ToolResult { .result("") }
        var appName = "Test App"
        var appId = "tuner"
        var singleAI = true
    }
    private var stub: StubBridge!
    override func setUp() async throws { stub = StubBridge(); try stub.start() }
    override func tearDown() async throws { stub.stop() }

    private func model(_ script: ScriptedDictation.Script) -> (AIWindowModel, DictationBox) {
        let name = "capture-speak-" + UUID().uuidString, u = URL(string: stub.url)!
        let m = AIWindowModel(host: Host(), sessionKey: "k", config: { BridgeConfig(baseURL: u, sessionKey: "k") },
                              directory: FileManager.default.temporaryDirectory.appendingPathComponent(name), defaults: UserDefaults(suiteName: name)!)
        m.captureListens(SilentDictationAudio(), engine: { ScriptedDictation(script: script) })
        return (m, m.capture.speech!)
    }
    private var picture: ScreenPicture {
        ScreenPicture(data: Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!, width: 834, height: 1194)
    }
    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").filter { $0.path == "/v1/terminal" }.compactMap { JSONValue.parse($0.body)?["text"]?.string }
    }
    /// The engine heard `words`; the view then shows them, as its onChange does.
    private func heard(_ words: String, _ s: DictationBox) async {
        for _ in 0..<100 where s.engine.partial != words { try? await Task.sleep(for: .milliseconds(10)) }
        s.show()
    }
    private func settled(_ c: CaptureToChat) async { for _ in 0..<200 where c.busy { try? await Task.sleep(for: .milliseconds(25)) } }

    func testTheWordsLandInTheNoteAndSendTakesEveryOne() async {
        let (m, s) = model(.init(partials: ["the chip"], every: 0.02, last: "the chip is cut off", lastAfter: 0.3))
        m.capture.open(picture)
        XCTAssertFalse(s.listening, "nothing listens before a tap")
        s.toggle(); await heard("the chip", s)
        XCTAssertTrue(s.listening)
        XCTAssertEqual(m.capture.note, "the chip"); XCTAssertEqual(m.termDraft, "", "never in the message box"); XCTAssertEqual(m.askDraft, "")
        m.capture.send()
        XCTAssertFalse(s.starting); XCTAssertTrue(sent.isEmpty)
        await settled(m.capture)
        XCTAssertEqual(m.capture.phase, .sent); XCTAssertFalse(s.listening)
        XCTAssertEqual(sent.count, 1); XCTAssertTrue(sent[0].contains("the chip is cut off\n(shot from: "), sent[0])
    }

    func testClosingWhileItListensAsksAndKeepsTheLastWords() async {
        let (m, s) = model(.init(partials: ["one"], every: 0.02, last: "one two", lastAfter: 0.05))
        m.capture.open(picture); s.toggle(); await heard("one", s)
        m.capture.askToClose()
        XCTAssertTrue(m.capture.leaving); XCTAssertTrue(m.capture.isOpen); XCTAssertFalse(s.listening, "the microphone is off")
        await heard("one two", s)
        XCTAssertEqual(m.capture.note, "one two", "the last words still come in")
        m.capture.keepNote(); XCTAssertFalse(m.capture.leaving); XCTAssertEqual(m.capture.note, "one two")
        // spoken after what is there; then thrown away: a late word is in no other note
        s.toggle(); await heard("one", s); XCTAssertEqual(m.capture.note, "one two one")
        m.capture.askToClose(); m.capture.close()
        XCTAssertFalse(m.capture.isOpen)
        m.capture.open(picture); XCTAssertEqual(m.capture.note, "", "a second screenshot starts clean")
        s.engine.partial = "late"; s.show(); XCTAssertEqual(m.capture.note, "")
        m.capture.askToClose(); XCTAssertFalse(m.capture.isOpen, "no words: no question")
        // the same with nothing heard yet in the first
        m.capture.open(picture); s.toggle(); m.capture.askToClose(); XCTAssertFalse(s.listening)
        m.capture.open(picture); s.engine.partial = "later"; s.show(); XCTAssertEqual(m.capture.note, "")
    }

    func testCancelTakesBackASendThatWaitsForWords() async {
        let (m, s) = model(.init(partials: ["one"], every: 0.02, last: "one two", lastAfter: 0.4))
        m.capture.open(picture); s.toggle(); await heard("one", s)
        m.capture.send(); m.capture.askToClose()
        XCTAssertTrue(m.capture.leaving); XCTAssertEqual(m.capture.phase, .ready)
        await heard("one two", s); try? await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(sent.isEmpty); XCTAssertEqual(m.capture.phase, .ready); XCTAssertEqual(m.capture.note, "one two")
    }

    func testNoMicrophoneNoSpeakAndAListeningBoxTakesThePicture() {
        let (m, _) = model(.init(partials: []))
        XCTAssertFalse(m.captureJoins)
        m.selectTab(.terminal); m.dictating = true
        XCTAssertTrue(m.captureJoins, "the message box listens and has heard nothing yet")
        let none = AIWindowModel(host: Host(), sessionKey: "k", config: { BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k") },
                                 directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        none.captureListens(nil, engine: nil); XCTAssertNil(none.capture.speech)
    }
}
