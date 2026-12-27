import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// "Share with my other apps" (Settings, Connection): on at the first start with the other app's Mac in the list, off, and the
/// question when it is turned on again. SHOT_DIR (TEST_RUNNER_SHOT_DIR to xcodebuild) also writes each screenshot there.
final class SharingUITests: XCTestCase {
    private var stub = StubBridge()
    override func setUpWithError() throws { continueAfterFailure = false; try stub.start(); stub.setAppBoard() }
    override func tearDown() { stub.stop() }

    private func shot(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"] {
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }
    private func web(_ app: XCUIApplication, _ begins: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", begins)).firstMatch
    }
    /// Scrolls the page until the element can be tapped.
    private func reach(_ app: XCUIApplication, _ e: XCUIElement) {
        for _ in 0..<6 where !e.isHittable { app.webViews.firstMatch.swipeUp() }
    }

    func testTheSwitchAndItsQuestion() throws {
        let macs = [["name": "Studio Mac", "address": stub.url, "token": "from-the-other-app"], ["name": "Laptop", "address": "http://127.0.0.1:9", "token": "x"]]
        let json = String(decoding: try JSONSerialization.data(withJSONObject: ["app": "Another app", "macs": macs]), as: UTF8.self)
        let app = XCUIApplication()
        app.launchArguments = ["-uitest"]
        app.launchEnvironment = ["NR_BRIDGE_URL": stub.url, "NR_SEED_DEFAULTS": #"{"bridgeToken":"from-here"}"#, "NR_SEED_SHARED": json]
        XCUIDevice.shared.orientation = UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait
        app.launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20), "the board shell")
        let gear = web(app, "Settings")
        XCTAssertTrue(gear.waitForExistence(timeout: 20)); sleep(2)
        gear.tap()
        let tab = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Connection")).firstMatch
        if tab.waitForExistence(timeout: 5), tab.isHittable { tab.tap() }
        XCTAssertTrue(web(app, "Use Laptop").waitForExistence(timeout: 10), "the other app's Mac is in the list")
        shot("share-1-top")
        let share = app.webViews.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Share with my other apps")).firstMatch
        reach(app, share); app.webViews.firstMatch.swipeUp(); sleep(1); shot("share-2-on")
        share.tap(); sleep(1); reach(app, share); shot("share-3-off")
        XCTAssertTrue(web(app, "Off: Roundhouse keeps").waitForExistence(timeout: 5))
        share.tap()
        let mine = web(app, "Use Roundhouse's: The setup in Roundhouse")
        XCTAssertTrue(mine.waitForExistence(timeout: 5), "it asks"); reach(app, web(app, "Keep it off: Not now")); sleep(1); shot("share-4-asks")
        mine.tap()
        XCTAssertTrue(web(app, "Your other apps on this").waitForExistence(timeout: 10), "on again"); XCTAssertFalse(mine.exists)
        reach(app, share); shot("share-5-on-again")
    }
}
