import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// Story #512: one tap on the board's camera and one on Send, in the app itself: the app takes the picture
/// (BoardNative `capture`, PageScreenshot), the board's sheet shows it with where it is from, nothing goes up before
/// Send, and Cancel leaves nothing behind. Against the StubBridge; never the real bridge, no audio.
final class CaptureUITests: XCTestCase {
    var stub = StubBridge()

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
        let now = Date().timeIntervalSince1970 * 1000
        stub.setAgents([["id": "w1", "label": "Scroll fix sweep", "model": "sonnet", "state": "running", "startedAt": now - 185_000,
                         "brief": "Fix the scroll jump.", "messages": []]])
    }
    override func tearDown() { stub.stop() }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 20, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }
    private var shots: Int { stub.requests(method: "POST", pathPrefix: "/v1/shot").count }

    func testOneTapTakesTheScreenAndOneSendsIt() {
        let app = UITestSupport.launch(Seed(bridge: stub.url), orientation: UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        let web = app.webViews.descendants(matching: .any)
        let work = web.matching(NSPredicate(format: "label BEGINSWITH %@", "Work")).firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 20), "the Work tab")
        if UIDevice.current.userInterfaceIdiom == .phone { work.tap() }
        let camera = app.webViews.buttons["Send a screenshot to Claude"].firstMatch
        XCTAssertTrue(camera.waitForExistence(timeout: 10), "the camera on the tab row")
        XCTAssertGreaterThanOrEqual(camera.frame.width, 43.5); XCTAssertGreaterThanOrEqual(camera.frame.height, 43.5)
        shot("0-work")

        camera.tap()
        let title = web.matching(NSPredicate(format: "label == %@", "Send this screen to Claude")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the sheet, with the app's picture")
        XCTAssertTrue(web.matching(NSPredicate(format: "label BEGINSWITH %@", "The screenshot")).firstMatch.exists, "the picture is in it")
        shot("1-sheet")
        app.webViews.buttons["Cancel"].firstMatch.tap()
        waitFor("Cancel closes it") { !title.exists }
        XCTAssertEqual(shots, 0, "nothing went up")

        camera.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the sheet again")
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the message with its place and its picture") {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("(shot from: ") && $0.body.contains("Work, Now") && $0.body.contains("(screenshot: /") }
        }
        XCTAssertEqual(shots, 1, "one picture")
        shot("2-sent")
    }
}
