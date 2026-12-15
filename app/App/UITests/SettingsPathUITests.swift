import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// To-do #544: a phone paired through the relay only (Relay only, no address of its own), the path from the board to
/// the profile's address and its road. SHOT_DIR (TEST_RUNNER_SHOT_DIR to xcodebuild) also writes each screenshot there.
final class SettingsPathUITests: XCTestCase {
    var stub = StubBridge()

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
    }
    override func tearDown() { stub.stop() }

    func shot(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"] {
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }

    func webButton(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    /// The board's gear (its label grows a reason when the gear has a dot).
    func gear(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
    }
    /// An empty composer and no keyboard, as the board looks when he opens the app.
    func calm(_ app: XCUIApplication) {
        let box = app.webViews.textViews.firstMatch
        // an earlier test's draft lives in the page's own storage (WebKit data outlives -uitest)
        if box.waitForExistence(timeout: 3), let t = box.value as? String, !t.isEmpty, t != box.placeholderValue {
            box.tap()
            box.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: t.count + 2))
        }
        let done = app.toolbars.buttons["Done"].firstMatch
        if done.exists { done.tap() }
        sleep(1)
    }
    func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }

    /// A relay-only paired profile with no address, as a phone paired through the relay only has it.
    func launchRelayOnly() -> XCUIApplication {
        var seed = Seed(defaults: ["boardViaRelay": true, RoadMode.key: RoadMode.relay.rawValue], bridge: nil)
        seed.pairing = "http://127.0.0.1:9"
        return UITestSupport.launch(seed, orientation: UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait)
    }

    /// The path (to-do #837): the gear, Connection's profile card (Address: Not set, Relay: Paired), Edit, the address
    /// and Save in the one sheet; the card then shows the address and says Automatic.
    func testARelayOnlyPhoneGetsItsMacsAddressAndGoesAutomatic() {
        let app = launchRelayOnly()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        let g = gear(app)
        XCTAssertTrue(g.waitForExistence(timeout: 15), "the board's gear")
        sleep(2)
        calm(app)
        shot("after-1-main-screen")
        g.tap()
        XCTAssertTrue(webText(app, "CONNECTION").waitForExistence(timeout: 10) || webText(app, "Connection").exists, "Settings opens on Connection")
        XCTAssertTrue(webText(app, "Not set").waitForExistence(timeout: 10), "the card says the address is not set")
        XCTAssertTrue(webText(app, "The relay").exists, "and that its route is the relay")
        XCTAssertFalse(webButton(app, "Relay only").exists, "no road picker on the page")
        let edit = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Edit ")).firstMatch
        XCTAssertTrue(edit.exists, "the profile's Edit")
        shot("after-2-settings")
        edit.tap()
        let field = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@", "http://192.168.1.20:8788")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the address field")
        field.tap()
        field.typeText(stub.url)
        shot("after-3-address")
        webButton(app, "Save").tap()
        let line = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Automatic: the address when it answers")).firstMatch
        if !line.waitForExistence(timeout: 20) { shot("after-failed") }
        XCTAssertTrue(line.exists, "saving the first address made it Automatic, and the card says so")
        XCTAssertTrue(webText(app, stub.url).exists, "the card shows the address")
        XCTAssertFalse(webText(app, "Not set").exists, "both are set")
        shot("after-4-automatic")
    }
}
