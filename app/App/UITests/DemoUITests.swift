import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// A fresh App Store install (no built-in address, docs/app-store/review-notes.md): first-run setup, then "Try the demo"
/// runs the app against its own in-app DemoBridge. Every tab has rows, the header says Demo, a message gets a scripted
/// answer, Allow closes the card, and Settings' Connection leads back out. Nothing here starts a stub of its own: the
/// demo is the app's.
final class DemoUITests: XCTestCase {
    var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    override func setUp() { continueAfterFailure = false }

    private func freshStoreInstall() -> XCUIApplication {
        UITestSupport.launch(Seed(bridge: nil, extraArguments: ["-uitest-store-first-run"]), orientation: wide ? .landscapeLeft : .portrait)
    }
    private func any(_ app: XCUIApplication) -> XCUIElementQuery { app.webViews.descendants(matching: .any) }
    private func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        any(app).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }
    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }
    /// A lane's tab (a phone shows one lane at a time; a wide board has them all, the tab brings it on screen).
    /// A lane's tab (a phone shows one lane at a time; a wide board has them all, the tab brings it on screen). The tab
    /// is a toggle whose label may carry a count ("Chat3").
    private func lane(_ app: XCUIApplication, _ name: String) {
        let tab = app.webViews.switches.matching(NSPredicate(format: "label == %@ OR label MATCHES %@", name, name + " ?[0-9]+")).firstMatch
        let b = tab.waitForExistence(timeout: 5) ? tab : any(app).matching(NSPredicate(format: "label == %@", name)).firstMatch
        if b.waitForExistence(timeout: 5), b.isHittable { b.tap() }
    }
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        while !ok() && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
        XCTAssertTrue(ok(), what)
    }

    func testAFreshInstallTriesTheDemoAndSeesEveryTab() {
        let app = freshStoreInstall()
        XCTAssertTrue(app.id("shell.setup").waitForExistence(timeout: 15), "first-run setup, not a board that says the bridge is not answering")
        XCTAssertTrue(app.id("shell.setup.connect").exists, "Connect to your Mac")
        shot("demo-0-setup")
        app.id("shell.setup.demo").tap()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board, on the demo bridge")
        XCTAssertTrue(webText(app, "Demo").waitForExistence(timeout: 15), "the header says Demo")
        XCTAssertFalse(any(app).matching(NSPredicate(format: "label BEGINSWITH %@", "Profile Demo")).firstMatch.exists, "Demo once: no profile chip beside the connection label")

        // Chat: the history, then a message and its scripted answer
        if !composer(app).waitForExistence(timeout: 5) { lane(app, "Chat") }
        XCTAssertTrue(webText(app, "Three workers are running").waitForExistence(timeout: 20), "the chat's history")
        let box = composer(app)
        XCTAssertTrue(box.waitForExistence(timeout: 10))
        box.tap()
        box.typeText("What is this?")
        app.webViews.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(webText(app, "This is the demo, so I am a script").waitForExistence(timeout: 20), "a scripted answer")
        shot("demo-1-chat")

        // the card: Allow in the app's sheet closes it, and the chat says so
        let button = app.webViews.buttons["Allow or deny in the app"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15), "the permission card")
        if button.isHittable { button.tap() } else { app.id("shell.cards").tap() }
        let allow = app.id(BridgeChatID.askAllow)
        XCTAssertTrue(allow.waitForExistence(timeout: 10), "the app's Allow / Deny sheet")
        shot("demo-2-approve")
        allow.tap()
        let done = app.navigationBars.buttons["Done"].firstMatch
        if done.waitForExistence(timeout: 3) { done.tap() }
        XCTAssertTrue(webText(app, "Allowed: the branch is pushed").waitForExistence(timeout: 20), "the demo says the card was allowed")

        // every other tab has its rows
        for (tab, row) in [("Work", "Rate limiter build"), ("To do", "Try the new checkout flow"), ("MRs", "Add rate limiter")] {
            lane(app, tab)
            XCTAssertTrue(webText(app, row).waitForExistence(timeout: 15), "\(tab): \(row)")
            if tab == "Work" { XCTAssertTrue(webText(app, "3 agents").waitForExistence(timeout: 10), "the headline from the demo's counts, as the web board says it") }
            shot("demo-tab-\(tab)")
        }
    }

    /// The demo is left the way it is entered: Settings, Connection, Use on the first profile; with no address that is
    /// first-run setup again. Try the demo there brings it back.
    func testSettingsLeavesTheDemoAndTakesItBack() {
        let app = freshStoreInstall()
        XCTAssertTrue(app.id("shell.setup").waitForExistence(timeout: 15))
        app.id("shell.setup.demo").tap()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        let gear = any(app).matching(NSPredicate(format: "label == %@", "Settings")).firstMatch
        XCTAssertTrue(gear.waitForExistence(timeout: 15), "the board's Settings")
        gear.tap()
        // Settings open on General; the demo's way out is under Connection (the tabs, to-do #761)
        let connection = any(app).matching(NSPredicate(format: "label == %@", "Connection")).firstMatch
        XCTAssertTrue(connection.waitForExistence(timeout: 10), "Settings' Connection tab")
        connection.tap()
        XCTAssertTrue(webText(app, "This is the demo").waitForExistence(timeout: 10), "Settings say how to leave it")
        let use = any(app).matching(NSPredicate(format: "label == %@", "Use My Mac")).firstMatch
        XCTAssertTrue(use.waitForExistence(timeout: 10))
        use.tap()
        XCTAssertTrue(app.id("shell.setup").waitForExistence(timeout: 15), "no address again: first-run setup")
        app.id("shell.setup.connect").tap()
        let again = any(app).matching(NSPredicate(format: "label == %@", "Try the demo")).firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 15), "the board's Settings offer the demo too")
        again.tap()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "back in the demo")
        XCTAssertTrue(webText(app, "Demo").waitForExistence(timeout: 15))
    }
}
