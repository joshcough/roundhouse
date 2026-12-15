import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// The App Store screenshots (docs/app-store/screenshots), taken from the demo a reviewer sees: a fresh store install,
/// Try the demo, then each tab. Runs only when asked: TEST_RUNNER_STORE_SHOT_DIR=<folder> app/tools/uitest.sh StoreShotsUITests
/// on a 6.9-inch iPhone (an iPhone Pro Max: 1320 x 2868) and an iPad Pro 13-inch (2064 x 2752) simulator, status bar set to 9:41
/// (docs/app-store/checklist.md, step 1.4).
final class StoreShotsUITests: XCTestCase {
    var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    var prefix: String { wide ? "ipad" : "iphone" }
    var dir: String? { ProcessInfo.processInfo.environment["STORE_SHOT_DIR"] }

    override func setUpWithError() throws {
        try XCTSkipIf(dir == nil, "store screenshots only when STORE_SHOT_DIR is set")
        continueAfterFailure = true
    }

    private func any(_ app: XCUIApplication) -> XCUIElementQuery { app.webViews.descendants(matching: .any) }
    private func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        any(app).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }
    /// A lane's tab (a phone shows one lane at a time; a wide board has them all, the tab brings it on screen). The tab
    /// is a toggle whose label may carry a count ("Chat3").
    private func lane(_ app: XCUIApplication, _ name: String) {
        let tab = app.webViews.switches.matching(NSPredicate(format: "label == %@ OR label MATCHES %@", name, name + " ?[0-9]+")).firstMatch
        let b = tab.waitForExistence(timeout: 5) ? tab : any(app).matching(NSPredicate(format: "label == %@", name)).firstMatch
        if b.waitForExistence(timeout: 5), b.isHittable { b.tap() }
    }
    /// A wide board: that lane shown or hidden (its tab is a toggle; value "1" while it is on screen).
    private func setLane(_ app: XCUIApplication, _ name: String, on: Bool) {
        let tab = app.webViews.switches.matching(NSPredicate(format: "label == %@ OR label MATCHES %@", name, name + " ?[0-9]+")).firstMatch
        guard tab.waitForExistence(timeout: 5) else { return }
        if ((tab.value as? String) == "1") != on { tab.tap(); sleep(1) }
    }
    private func save(_ name: String) {
        sleep(2)
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
        if let dir { try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(prefix)-\(name).png")) }
    }

    /// A fresh store install in the demo, on the board.
    private func demo() -> XCUIApplication {
        let app = UITestSupport.launch(Seed(bridge: nil, extraArguments: ["-uitest-store-first-run"]), orientation: .portrait)
        XCTAssertTrue(app.id("shell.setup").waitForExistence(timeout: 20))
        app.id("shell.setup.demo").tap()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20))
        return app
    }

    func test1ChatAndApprove() {
        let app = demo()
        if wide { for (n, on) in [("Chat", true), ("Work", true), ("To do", false), ("MRs", false)] { setLane(app, n, on: on) } }
        else { lane(app, "Chat") }
        _ = webText(app, "goes up for review").waitForExistence(timeout: 20)
        let button = app.webViews.buttons["Allow or deny in the app"].firstMatch
        _ = button.waitForExistence(timeout: 15)
        save("1-chat")
        if button.exists && button.isHittable { button.tap() } else { app.id("shell.cards").tap() }
        _ = app.id(BridgeChatID.askAllow).waitForExistence(timeout: 10)
        save(wide ? "3-approve" : "5-approve")
    }

    func test2Lanes() {
        let app = demo()
        _ = webText(app, "Rate limiter build").waitForExistence(timeout: 20)
        if wide {
            sleep(3)
            for n in ["Chat", "Work", "To do", "MRs"] { setLane(app, n, on: true) }
            _ = webText(app, "Flaky login test").waitForExistence(timeout: 10)
            save("2-board")
            return
        }
        lane(app, "Work")
        _ = webText(app, "Flaky login test").waitForExistence(timeout: 10)
        save("2-work")
        lane(app, "To do")
        _ = webText(app, "checkout flow").waitForExistence(timeout: 10)
        save("3-todo")
        lane(app, "MRs")
        _ = webText(app, "Add rate limiter").waitForExistence(timeout: 10)
        save("4-mrs")
    }
}
