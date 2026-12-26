import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// Story #323 (docs/plans/2026-12-18-hands-free.md): the Hands-free switch in the board's chat, end to end in the app
/// against the StubBridge, with the scripted dictation (`turns`: one per listen) and the silent voice (`NR_FAKE_SPEECH`).
/// No microphone, no sound (-uitest, and every simulator is silent). A screenshot is kept at each state for the review.
final class HandsFreeUITests: XCTestCase {
    var stub = StubBridge()

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
    }
    override func tearDown() { stub.stop() }

    var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    var device: String { wide ? "ipad" : "iphone" }

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = "\(device)-\(name)"; a.lifetime = .keepAlways; add(a)
    }

    /// Claude's answer to each message, after `delay` seconds (so "Waiting for Claude" can be seen).
    private func answer(_ text: String, delay: Double) {
        let s = stub
        stub.onSend = { _ in DispatchQueue.global().asyncAfter(deadline: .now() + delay) { s.queueNote(text) } }
    }

    private func launch(turns: [[String]], speech: [String: Any]) -> XCUIApplication {
        var seed = Seed(bridge: stub.url, fakeDictation: ["partials": [], "every": 0.4, "turns": turns])
        seed.fakeSpeech = speech
        seed.defaults["handsFreeOffered"] = true   // to-do #3256: offered to nobody else until it works on a real iPad
        let app = UITestSupport.launch(seed, orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        return app
    }

    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }

    private func showChat(_ app: XCUIApplication) {
        if composer(app).waitForExistence(timeout: 3) { return }
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        if chat.waitForExistence(timeout: 5) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: 10), "the board's composer")
    }

    private func toggle(_ app: XCUIApplication) -> XCUIElement { app.webViews.switches["Hands-free"].firstMatch }

    private func text(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }

    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }

    private func turnOn(_ app: XCUIApplication) {
        let sw = toggle(app)
        XCTAssertTrue(sw.waitForExistence(timeout: 10), "the Hands-free switch is in the chat")
        waitFor("the switch can come on once the bridge answered", timeout: 20) { sw.isEnabled }
        shot("0-off")
        sw.tap()
        waitFor("the button is on", timeout: 5) { (sw.value as? String) == "1" }   // its own Stop: no native one beside it (MicSign)
    }

    private func sent(_ s: String) -> Bool {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.lowercased().contains(s.lowercased()) }
    }

    /// AC1, AC2 (a stop word): on, it listens; a pause sends what was said; the answer is read; it listens again; "stop"
    /// ends it and is never sent.
    func testTalkSendReadListenAgainThenStopByVoice() {
        answer("Deployed. The build is green.", delay: 4)
        // listens: at switch-on (his message), after the send (while waiting: nothing), after the reading ("stop")
        let app = launch(turns: [["", "", "", "", "deploy", "deploy the app"], [], ["", "", "", "", "stop"]], speech: ["seconds": 4])
        turnOn(app)
        XCTAssertTrue(text(app, "Listening. Talk now.").waitForExistence(timeout: 5))
        shot("1-listening")
        XCTAssertTrue(text(app, "deploy the app").waitForExistence(timeout: 10), "his words fill the box as he speaks")
        shot("2-listening-words")
        waitFor("sent after the pause, with no tap") { self.sent("deploy the app") }
        XCTAssertTrue(text(app, "Waiting for Claude…").waitForExistence(timeout: 5))
        shot("3-waiting")
        XCTAssertTrue(text(app, "Reading the answer").waitForExistence(timeout: 10), "the answer is read aloud")
        shot("4-reading")
        XCTAssertTrue(text(app, "Listening. Talk now.").waitForExistence(timeout: 10), "it listens again with no tap")
        shot("5-listening-again")
        XCTAssertTrue(text(app, "you said stop").waitForExistence(timeout: 10))
        shot("6-stopped-by-voice")
        XCTAssertFalse(sent("stop"), "a stop word is never sent")
        waitFor("the button is off") { (self.toggle(app).value as? String) != "1" }
        XCTAssertFalse(app.id("shell.handsfree").exists)
    }

    /// AC3, AC2 (a tap): his voice over the reading cuts it off ("Stopped reading. Listening…"), what he says is sent; a tap anywhere ends it.
    func testAnInterruptThenATapEndsIt() {
        answer("Here is a long answer about the branch and the tests and what is left.", delay: 1)
        let app = launch(turns: [["status please"], [], ["", "", "", "", "", "use the other branch"]], speech: ["seconds": 4, "bargeIn": [1]])
        turnOn(app)
        waitFor("his first message went") { self.sent("status please") }
        XCTAssertTrue(text(app, "Stopped reading").waitForExistence(timeout: 15), "his voice cut the reading off")
        shot("7-interrupted")
        waitFor("what he said over it was sent") { self.sent("use the other branch") }
        app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        waitFor("a tap anywhere ended it") { (self.toggle(app).value as? String) != "1" }
        XCTAssertTrue(text(app, "you touched the screen").waitForExistence(timeout: 5), "a touch says why it ended")
        shot("8-ended-by-tap")
    }

    /// To-do #3256: without the switch the chat has no hands-free button, and says nothing of it.
    func testItIsNotOfferedWithoutTheSwitch() {
        var seed = Seed(bridge: stub.url, fakeDictation: ["partials": ["one"], "every": 0.4])
        seed.defaults["handsFreeOffered"] = false
        let app = UITestSupport.launch(seed, orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        XCTAssertTrue(app.webViews.switches["Speak"].firstMatch.waitForExistence(timeout: 10), "Speak is there")
        XCTAssertFalse(toggle(app).exists)
        XCTAssertFalse(text(app, "Hands-free").exists)
        shot("13-not-offered")
    }

    /// AC4: a question card is read with its options and answered by saying one.
    func testAQuestionCardIsReadAndAnsweredByVoice() {
        stub.setQuestionCards([["id": "ask-ship-q1", "kind": "question", "questions": [["question": "Ship it now?", "header": "Ship",
            "options": [["label": "Ship it", "description": ""], ["label": "Wait for the tests", "description": ""]]]]]])
        let app = launch(turns: [["option two"]], speech: ["seconds": 4])
        turnOn(app)
        XCTAssertTrue(text(app, "Reading the question").waitForExistence(timeout: 10))
        shot("9-reading-question")
        waitFor("the spoken option answered the card", timeout: 20) { self.stub.openQuestionCards.isEmpty }
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: "/v1/asks/ask-ship-q1").contains { $0.body.contains("Wait for the tests") })
        XCTAssertFalse(sent("option two"), "an answer is not also sent as a message")
        shot("10-answered")
    }

    /// AC4: an Allow / Deny card is read, never decided by voice, and hands-free ends for his tap.
    func testAnAllowDenyCardIsReadThenItEnds() {
        stub.setDecides()
        stub.setAskCards([["id": "ask-hf", "kind": "permission", "tool": "Bash", "summary": "git push origin main",
                           "what": "Push the branch", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch(turns: [["allow"]], speech: ["seconds": 3])
        turnOn(app)
        XCTAssertTrue(text(app, "Reading the permission card").waitForExistence(timeout: 10))
        shot("11-reading-permission")
        XCTAssertTrue(text(app, "Hands-free is off").waitForExistence(timeout: 10))
        shot("12-permission-then-off")
        XCTAssertTrue(stub.askDecisions.isEmpty, "never approved by voice")
        XCTAssertFalse(sent("allow"))
    }
}
