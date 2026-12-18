import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// Story #325, AC1 and AC5: the real Live Activity on a silent simulator, from the real path (the stub bridge's status
/// `activity` → the app's status read → LiveActivityHost). The Dynamic Island (app in the background, compact and
/// expanded), the Lock Screen, and the end when both numbers reach zero. Settings' Lock Screen card too. SHOT_DIR
/// (TEST_RUNNER_SHOT_DIR to xcodebuild) also writes each screenshot there. -uitest: never the real bridge.
final class LiveActivityUITests: XCTestCase {
    var stub = StubBridge()
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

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
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }

    private func lock() {
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))   // the simulator's side button
        sleep(2)
        XCUIDevice.shared.press(.home)   // wake: the Lock Screen with the activity
        sleep(3)
    }

    func testTheLiveActivityShowsTheNumbersAndEndsAtZero() throws {
        guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Live Activities: iPhone only") }
        stub.setActivity(["working": 3, "waiting": 1, "cards": 1, "questions": 0, "forYou": 2, "detail": "Worker \"Piano build\" needs your OK"])
        let app = UITestSupport.launch(Seed(bridge: stub.url), orientation: .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20), "the board shell")
        sleep(8)   // a status read or two: the activity starts while the app is in front

        XCUIDevice.shared.press(.home)
        sleep(3)
        shot("la-1-dynamic-island-compact")
        // a long press on the island opens it
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.03)).press(forDuration: 1.5)
        sleep(2)
        shot("la-2-dynamic-island-expanded")
        XCUIDevice.shared.press(.home)
        sleep(1)

        lock()
        // iOS asks once, on the Lock Screen, whether to keep this app's Live Activities: the person's answer, not the app's
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 3) { shot("la-3a-lock-screen-first-time"); allow.tap(); sleep(2) }
        shot("la-3-lock-screen")
        let onLock = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "3 workers running")).firstMatch
        XCTAssertTrue(onLock.waitForExistence(timeout: 5), "the Lock Screen reads the numbers (AC1)")
        XCTAssertFalse(springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Piano build")).firstMatch.exists,
                       "no worker name with the names switch off (AC4)")

        // back in the app; both numbers go to zero: the activity ends (AC1)
        app.activate()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20))
        stub.setActivity(["working": 0, "waiting": 0, "cards": 0, "questions": 0, "forYou": 2])
        sleep(8)
        lock()
        shot("la-4-lock-screen-ended")
        XCTAssertFalse(springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "workers running")).firstMatch.exists,
                       "the activity ended at zero")
        XCUIDevice.shared.press(.home)
    }

    func testSettingsShowsTheLockScreenSwitches() throws {
        guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("the Lock Screen rows: iPhone only") }
        let app = UITestSupport.launch(Seed(bridge: stub.url), orientation: .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20), "the board shell")
        let gear = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
        XCTAssertTrue(gear.waitForExistence(timeout: 15), "the board's gear")
        gear.tap()
        let tab = app.webViews.buttons.matching(NSPredicate(format: "label == %@", "Notifications")).firstMatch
        if tab.waitForExistence(timeout: 10) { tab.tap() }
        let la = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Live Activity on the Lock Screen")).firstMatch
        XCTAssertTrue(la.waitForExistence(timeout: 10), "the Live Activity switch")
        let names = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Show names on the Lock Screen and widgets")).firstMatch
        XCTAssertTrue(names.exists, "the names switch")
        for _ in 0..<4 where !(names.isHittable && app.windows.firstMatch.frame.contains(names.frame)) { app.webViews.firstMatch.swipeUp(velocity: .slow) }
        XCTAssertEqual(names.value as? String, "0", "names are off by default (AC4)")
        shot("la-5-settings-lock-screen")
    }
}
