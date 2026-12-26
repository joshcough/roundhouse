import XCTest
import BridgeChat
import BridgeChatTestSupport

/// To-do #3292: he taps Screenshot, taps Speak in its window, talks and taps Send while it listens: one message with every word and
/// the picture, in the real page against the StubBridge. The words come from the scripted dictation (no microphone).
final class ScreenshotSpeakUITests: XCTestCase {
    private var stub = StubBridge()

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
    }
    override func tearDown() { stub.stop() }

    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").map { r in
            ((try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any])?["text"] as? String ?? r.body
        }
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }
    /// The window's own button: the message box behind it may have one of the same name.
    private func inWindow(_ q: XCUIElementQuery, _ name: String) -> XCUIElement {
        let all = q.matching(NSPredicate(format: "label == %@", name))
        return (0..<all.count).map { all.element(boundBy: $0) }.first { $0.isHittable } ?? all.firstMatch
    }

    func testTapScreenshotTalkAndSend() {
        let script: [String: Any] = ["partials": ["the chip"], "every": 0.3, "last": "the chip is cut off", "lastAfter": 1.0]
        let wide = UIDevice.current.userInterfaceIdiom == .pad
        let app = UITestSupport.launch(Seed(defaults: ["dictationUseMac": false], bridge: stub.url, fakeDictation: script), orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        let camera = app.webViews.buttons["Send a screenshot to Claude"].firstMatch
        XCTAssertTrue(camera.waitForExistence(timeout: 30), "the Screenshot button")
        camera.tap()
        let note = app.webViews.textViews["Add a note (optional)"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10), "the window")
        let speak = inWindow(app.webViews.switches, "Speak")
        XCTAssertTrue(speak.waitForExistence(timeout: 5), "Speak in the window")
        speak.tap()
        waitFor("the live words in the window") { (note.value as? String ?? "").lowercased().contains("the chip") }
        XCTAssertFalse(app.buttons["Listening. Stop dictation"].exists, "the window's own Stop is seen, so no second one under the page")
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "speaking-in-the-window"; shot.lifetime = .keepAlways; add(shot)
        inWindow(app.webViews.buttons, "Send").tap()
        waitFor("a message reached the bridge", timeout: 20) { !self.sent.isEmpty }
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(sent.count, 1, "sent once: \(sent)")
        XCTAssertTrue(sent[0].lowercased().hasPrefix("the chip is cut off"), "every word: \(sent[0])")
        XCTAssertTrue(sent[0].contains("(screenshot: "), "with the picture: \(sent[0])")
        XCTAssertFalse(note.exists, "the window is gone")
    }
}
