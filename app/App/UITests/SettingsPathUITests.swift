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
    func dump(_ app: XCUIApplication) {
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"] {
            try? app.debugDescription.write(toFile: dir + "/tree.txt", atomically: true, encoding: .utf8)
        }
    }
    /// The board's gear (its label grows a reason when the gear has a dot).
    func gear(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
    }
    /// An empty composer and no keyboard, as the board looks when he opens the app.
    func calm(_ app: XCUIApplication) {
        let box = app.webViews.textViews.firstMatch
        if box.waitForExistence(timeout: 3), let t = box.value as? String, !t.isEmpty, box.hasFocus || app.keyboards.count > 0 {
            box.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: t.count + 2))
        }
        let done = app.toolbars.buttons["Done"].firstMatch
        if done.exists { done.tap() }
        sleep(1)
    }
    func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }

    /// A relay-only paired profile with no address, as Josh's iPhone had it.
    func launchRelayOnly() -> XCUIApplication {
        var seed = Seed(defaults: ["boardViaRelay": true, RoadMode.key: RoadMode.relay.rawValue], bridge: nil)
        seed.pairing = "http://127.0.0.1:9"
        return UITestSupport.launch(seed, orientation: UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait)
    }

    /// The path after the tidy: the gear, Connection's "Add this Mac's address", the address and Save; Road is then
    /// Automatic on the same screen, with the address in the profile's line.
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
        let relayOnly = webButton(app, "Relay only")
        XCTAssertTrue(relayOnly.waitForExistence(timeout: 10), "the live profile's road, in Connection")
        XCTAssertEqual(relayOnly.value as? String, "1", "Relay only is the road now")
        let add = webButton(app, "Add this Mac's address")
        XCTAssertTrue(add.exists, "a relay profile with no address offers one")
        shot("after-2-settings")
        add.tap()
        let field = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@", "http://192.168.1.20:8788")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the address field")
        field.tap()
        field.typeText(stub.url)
        shot("after-3-address")
        webButton(app, "Save").tap()
        XCTAssertTrue(webText(app, "Auto · 127.0.0.1").waitForExistence(timeout: 20), "the profile's line says Automatic, with the address")
        let auto = webButton(app, "Automatic")
        XCTAssertTrue(auto.waitForExistence(timeout: 10))
        XCTAssertEqual(auto.value as? String, "1", "saving the first address set Road to Automatic")
        XCTAssertFalse(webButton(app, "Add this Mac's address").exists, "no second offer")
        shot("after-4-automatic")
    }
}
