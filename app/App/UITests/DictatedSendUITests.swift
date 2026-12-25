import XCTest
import BridgeChat
import BridgeChatTestSupport

/// To-do #3047: Send pressed while listening, with no Mac pass: the message waits for the recognizer's last words, in the real
/// page against the StubBridge. The words come from the scripted dictation (no microphone).
final class DictatedSendUITests: XCTestCase {
    private var stub = StubBridge()
    private let first = "install the latest", last = "install the latest Game maker app"

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
    }
    override func tearDown() { stub.stop() }

    /// The texts of the messages that reached the bridge.
    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").map { r in
            ((try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any])?["text"] as? String ?? r.body
        }
    }

    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }
    private func box(_ app: XCUIApplication) -> String { composer(app).value as? String ?? "" }
    private func refining(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "refining…")).firstMatch
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }

    /// Launches, taps Speak and waits for the first guess in the box.
    private func dictating(_ more: [String: Any]) -> XCUIApplication {
        var script: [String: Any] = ["partials": [first], "every": 0.3]
        script.merge(more) { $1 }
        let wide = UIDevice.current.userInterfaceIdiom == .pad
        let app = UITestSupport.launch(Seed(defaults: ["dictationUseMac": false], bridge: stub.url, fakeDictation: script), orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        waitFor("the page drew", timeout: 30) { self.composer(app).exists || chat.exists }   // slow on a busy Mac
        if !composer(app).waitForExistence(timeout: 3) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: 10), "the board's composer")
        XCTAssertTrue(app.webViews.switches["Speak"].firstMatch.waitForExistence(timeout: 10), "Speak")
        app.webViews.switches["Speak"].firstMatch.tap()
        waitFor("the first guess in the box") { self.box(app).lowercased().contains(self.first) }
        return app
    }
    private func send(_ app: XCUIApplication) -> XCUIElement { app.webViews.buttons["Send"].firstMatch }

    /// One message, with these words, and no second one in the seconds after it.
    private func assertSentOnce(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        waitFor("a message reached the bridge") { !self.sent.isEmpty }
        Thread.sleep(forTimeInterval: 3)
        XCTAssertEqual(sent.count, 1, "sent once: \(sent)", file: file, line: line)
        XCTAssertEqual(sent.first?.lowercased().trimmingCharacters(in: .punctuationCharacters), words.lowercased(), file: file, line: line)
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/transcribe").count, 0, "no Mac pass", file: file, line: line)
    }

    func testSendWaitsForTheLastWords() {
        let app = dictating(["last": last, "lastAfter": 1.5])
        send(app).tap()
        assertSentOnce(last)
    }

    /// A double tap must not cut the words.
    func testSendTwiceSendsOnceWithTheLastWords() {
        let app = dictating(["last": last, "lastAfter": 2.5])
        let at = send(app).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        at.tap(); at.tap()
        XCTAssertEqual(sent, [], "still waiting after the second press")
        assertSentOnce(last)
    }

    func testSendGoesWithWhatIsThereWhenTheLastWordsNeverCome() {
        let app = dictating(["never": true])
        let t0 = Date()
        send(app).tap()
        waitFor("sent once the wait ran out", timeout: 8) { !self.sent.isEmpty }
        XCTAssertGreaterThan(Date().timeIntervalSince(t0), 1.5, "it waited for them first")
        assertSentOnce(first)
    }

    func testSendThenTheBackgroundStillSendsOnce() {
        let app = dictating(["last": last, "lastAfter": 1.5])
        send(app).tap()
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5) || app.wait(for: .runningBackgroundSuspended, timeout: 5), "in the background")
        Thread.sleep(forTimeInterval: 3)
        app.activate()
        assertSentOnce(last)
    }

    /// After a plain Stop the box is his at once, while "refining…" shows; the late result never writes over his typing.
    func testTypingRightAfterStopIsKept() {
        let app = dictating(["last": last, "lastAfter": 8.0])
        app.webViews.switches["Stop"].firstMatch.tap()
        composer(app).tap()
        composer(app).typeText(" typed")
        XCTAssertTrue(refining(app).exists, "typed while the last words were still on their way")
        XCTAssertTrue(box(app).contains("typed"), "the box took it: \(box(app))")
        let mine = box(app)
        waitFor("the late result came") { !self.refining(app).exists }
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(box(app), mine, "his typing stays")
        XCTAssertEqual(sent, [], "a plain Stop sends nothing")
    }
}
