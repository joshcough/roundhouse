import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// Story #512, AC3: a picture in Photos, Share, Roundhouse: it waits in Chat's tray and goes with Send. Against the
/// StubBridge; the simulator's own Photos (its sample pictures), no audio.
final class ShareUITests: XCTestCase {
    var stub = StubBridge()
    override func setUpWithError() throws { continueAfterFailure = false; stub = StubBridge(); try stub.start(); stub.setAppBoard() }
    override func tearDown() { stub.stop() }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 20, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }

    func testAPictureFromAnotherAppsShareSheetWaitsInChat() {
        let app = UITestSupport.launch(Seed(bridge: stub.url), orientation: .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        photos.launch()
        for b in ["Continue", "Not Now", "Get Started", "Done"] where photos.buttons[b].waitForExistence(timeout: 2) { photos.buttons[b].tap() }
        let first = photos.images.matching(identifier: "PXGGridLayout-Info").element(boundBy: 0)
        if !first.waitForExistence(timeout: 10) { shot("photos-none") }
        first.tap()
        let share = photos.buttons["Share"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 10), "Share"); share.tap()
        Thread.sleep(forTimeInterval: 3); shot("0-share-sheet")
        let row = photos.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Roundhouse")).firstMatch
        for k in 0..<4 where !(row.waitForExistence(timeout: 3) && row.isHittable) {   // the row of apps scrolls
            let icon = photos.cells.matching(NSPredicate(format: "label IN %@", ["Reminders", "Messages", "Mail", "Notes", "More"])).firstMatch
            let y = icon.exists ? icon.frame.midY : photos.frame.height * 0.62
            let at = { (x: CGFloat) in photos.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)) }
            at(photos.frame.width * 0.85).press(forDuration: 0.05, thenDragTo: at(photos.frame.width * 0.1))
            Thread.sleep(forTimeInterval: 1); shot("0b-share-sheet-\(k)")
        }
        XCTAssertTrue(row.waitForExistence(timeout: 5), "Roundhouse in the share sheet"); row.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15), "the app comes up")
        waitFor("the picture is in Chat's tray (POST /v1/shot)") { !self.stub.requests(method: "POST", pathPrefix: "/v1/shot").isEmpty }
        shot("1-tray")
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the message with the picture") { self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("(screenshot: /") } }
    }
}
