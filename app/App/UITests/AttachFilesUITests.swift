import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// Story #277: the attach menu's Choose Files picks any file, not only pictures. A picture goes as a picture; a PDF or a
/// text file is uploaded (POST /v1/file) and shows its type, name and size; one over 10 MB says it is too big and is not
/// sent. The files come from the simulator's Files ("On My iPhone" / "On My iPad"): tools/attach-files-sim.sh puts
/// photo.png, Q3 report (final).pdf, notes.txt and big-video.mov there before the run. -uitest: no audio; never the real
/// bridge (the StubBridge). Each step is a screenshot attachment, for the UI review.
final class AttachFilesUITests: XCTestCase {
    var stub = StubBridge()

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
    }
    override func tearDown() { stub.stop() }

    var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }

    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }
    private func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }
    private func showChat(_ app: XCUIApplication) {
        if composer(app).waitForExistence(timeout: 3) { return }
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        if chat.waitForExistence(timeout: 5) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: 10), "the board's composer")
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 20, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }

    /// The board's paperclip, the app's menu, Choose Files, then the file by its name in On My iPhone / On My iPad.
    private func pick(_ app: XCUIApplication, _ file: String, step: String) {
        let attach = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Attach")).firstMatch
        XCTAssertTrue(attach.waitForExistence(timeout: 10), "the paperclip")
        attach.tap()
        let choose = app.buttons["shell.attach.files"].firstMatch
        XCTAssertTrue(choose.waitForExistence(timeout: 10), "Choose Files in the attach menu")
        shot("\(step)-menu")
        choose.tap()
        // the system's document picker: Browse, then the device's own storage, then the file
        let browse = app.buttons["Browse"].firstMatch
        if browse.waitForExistence(timeout: 8), browse.isHittable { browse.tap() }
        let local = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "On My")).firstMatch
        if local.waitForExistence(timeout: 8), local.isHittable { local.tap() }
        let item = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", file)).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 15), "\(file) in the picker")
        shot("\(step)-picker")
        item.tap()
        let open = app.buttons["Open"].firstMatch
        if open.waitForExistence(timeout: 2), open.isHittable { open.tap() }
    }

    func testAttachAPictureAPdfATextFileAndOneTooBig() {
        let app = UITestSupport.launch(Seed(bridge: stub.url), orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        showChat(app)
        shot("0-chat")

        pick(app, "photo", step: "1-picture")
        waitFor("the picture went as a picture (POST /v1/shot)") { !self.stub.requests(method: "POST", pathPrefix: "/v1/shot").isEmpty }
        shot("1-picture-tray")

        pick(app, "Q3 report", step: "2-pdf")
        XCTAssertTrue(webText(app, "Q3 report (final).pdf").waitForExistence(timeout: 15), "the PDF's chip")
        waitFor("the PDF was uploaded (POST /v1/file)") { self.stub.uploadedFiles.values.contains { $0.starts(with: Data("%PDF".utf8)) } }
        shot("2-pdf-tray")

        pick(app, "notes", step: "3-text")
        XCTAssertTrue(webText(app, "notes.txt").waitForExistence(timeout: 15), "the text file's chip")
        waitFor("the text file was uploaded") { self.stub.uploadedFiles.count >= 2 }
        shot("3-text-tray")

        pick(app, "big-video", step: "4-too-big")
        XCTAssertTrue(webText(app, "too big: a file is at most 10 MB").waitForExistence(timeout: 15), "the too-big line")
        XCTAssertEqual(stub.uploadedFiles.count, 2, "nothing of the big one was sent")
        // story #277 review: the capped tray scrolls to a new item, so the reason is in sight above the box
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertLessThanOrEqual(webText(app, "too big: a file is at most 10 MB").frame.maxY, composer(app).frame.minY + 1,
                                 "the too-big reason is in sight right after the pick")
        shot("4-too-big-tray")

        // take the big one off, then send: the message carries the picture's line and both files' lines
        let removes = app.webViews.buttons.matching(NSPredicate(format: "label == %@", "Take this file off"))
        XCTAssertTrue(removes.firstMatch.waitForExistence(timeout: 5))
        // story #277 review: a full tray scrolls on its own (the box and Send stay on screen); bring the last chip up
        let screen = app.windows.firstMatch.frame
        XCTAssertLessThanOrEqual(composer(app).frame.maxY, screen.maxY, "the message box is on screen with a full tray")
        XCTAssertLessThanOrEqual(app.webViews.buttons["Send"].firstMatch.frame.maxY, screen.maxY, "Send is on screen with a full tray")
        let pdf = webText(app, "Q3 report (final).pdf").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        pdf.press(forDuration: 0.1, thenDragTo: pdf.withOffset(CGVector(dx: 0, dy: -400)))
        shot("4b-tray-scrolled")
        let before = removes.count
        removes.element(boundBy: before - 1).tap()
        waitFor("the too-big file came off") { removes.count == before - 1 }
        let box = composer(app)
        box.tap(); box.typeText("Read these please")
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the message reached the bridge with the files' lines") {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("(file: /tmp/stub-files/") && $0.body.contains("notes.txt") }
        }
        Thread.sleep(forTimeInterval: 2)
        shot("5-sent")
        let sent = stub.requests(method: "POST", pathPrefix: "/v1/terminal").last?.body ?? ""
        XCTAssertTrue(sent.contains("(screenshot: /tmp/2026-12-11T10-20-30-123Z.png)"), "the picture's line went: \(sent)")
        waitFor("his bubble fetched the picture (GET /v1/shots/…)") { !self.stub.requests(method: "GET", pathPrefix: "/v1/shots/").isEmpty }
    }
}
