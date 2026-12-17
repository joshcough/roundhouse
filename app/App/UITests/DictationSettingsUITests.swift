import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// To-do #836: Settings, General, Dictation is one choice, "Where your voice goes when you tap Speak": "This iPad only"
/// or "This iPad, then your Mac", each with a line that says what happens. The launch carries the two old switches' saved
/// values, so the first screen is also the migration. SHOT_DIR (TEST_RUNNER_SHOT_DIR to xcodebuild) also writes each
/// screenshot there. -uitest: no microphone, never the real bridge.
final class DictationSettingsUITests: XCTestCase {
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

    private func any(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    private func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 10, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }

    /// Scrolls the page until `e` is on screen (Huge text pushes Dictation down), at most a few swipes.
    private func reveal(_ app: XCUIApplication, _ e: XCUIElement) {
        for _ in 0..<6 where !(e.exists && e.isHittable && app.windows.firstMatch.frame.contains(e.frame)) { app.webViews.firstMatch.swipeUp(velocity: .slow) }
    }

    func testOneChoiceOfWhereTheVoiceGoes() {
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        // the old switches as saved: "Dictation never leaves this iPad" on, "Use my Mac for dictation" off
        let seed = Seed(defaults: ["dictationLocalOnly": true, "dictationUseMac": false, "dictationMacOffered": true, TextSize.key: TextSize.standard.rawValue], bridge: stub.url,
                        fakeDictation: ["partials": ["hello"], "every": 0.4, "seconds": 3])
        let app = UITestSupport.launch(seed, orientation: device == "iPad" ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        let gear = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
        XCTAssertTrue(gear.waitForExistence(timeout: 15), "the board's gear")
        gear.tap()
        let general = any(app, "General")
        if general.waitForExistence(timeout: 10) { general.tap() }

        XCTAssertTrue(webText(app, "Where your voice goes when you tap Speak").waitForExistence(timeout: 10), "the question, in Settings' Dictation")
        let only = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "This \(device) only")).firstMatch
        let mac = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "This \(device), then your Mac")).firstMatch
        XCTAssertTrue(only.waitForExistence(timeout: 10)); XCTAssertTrue(mac.exists)
        XCTAssertEqual(only.value as? String, "1", "the old \"never leaves\" on and \"Use my Mac\" off: this device only")
        XCTAssertEqual(mac.value as? String, "0")
        XCTAssertTrue(webText(app, "nothing leaves it.").exists, "one line says what happens")
        reveal(app, mac)
        shot("dictation-settings-1-this-device")

        // the whole option is the thing to tap: its line of words picks it, not only the ring
        let macLine = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "the recording goes to your own Mac")).firstMatch
        XCTAssertTrue(macLine.waitForExistence(timeout: 5), "the Mac option's line says what happens")
        macLine.tap()
        waitFor("then your Mac is picked, and This device only is not") { mac.value as? String == "1" && only.value as? String == "0" }
        sleep(1)   // the app's rows come back
        shot("dictation-settings-2-then-mac")
        // to-do #1273: the pick was saved by the app, not only drawn (the app once dropped the board's pick): another tab and back
        let connection = any(app, "Connection")
        XCTAssertTrue(connection.waitForExistence(timeout: 5), "the Connection tab")
        connection.tap()
        any(app, "General").tap()
        XCTAssertTrue(mac.waitForExistence(timeout: 10))
        waitFor("then your Mac is still picked after leaving the tab") { mac.value as? String == "1" && only.value as? String == "0" }

        only.tap()
        waitFor("This device only is picked again") { only.value as? String == "1" && mac.value as? String == "0" }
    }

    /// To-do #1273: the dictation choice and the text size are the device's, set once for every bridge; a bridge keeps only
    /// whether it has the Dictation add-on. Two bridges: the first with the add-on, the second without. The pick tapped on
    /// the first holds; the second hides the Mac's option and shows the same text size; back on the first, the same pick.
    func testTheChoiceAndTextSizeHoldAcrossBridgesAndNoAddOnHidesTheMac() throws {
        let other = StubBridge(); try other.start(); defer { other.stop() }
        other.setAppBoard()
        stub.setTranscribe(installed: true); other.setTranscribe(installed: false)
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        let seed = Seed(defaults: [TextSize.key: TextSize.huge.rawValue], bridge: stub.url, fakeDictation: ["partials": ["hello"], "every": 0.4, "seconds": 3])
        let app = UITestSupport.launch(seed, orientation: device == "iPad" ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        let begins = { (l: String) in app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", l)).firstMatch }
        let button = { (l: String) in app.webViews.buttons.matching(NSPredicate(format: "label == %@", l)).firstMatch }
        func tab(_ name: String) { let t = button(name); XCTAssertTrue(t.waitForExistence(timeout: 10), name); t.tap() }
        let gear = begins("Settings")
        XCTAssertTrue(gear.waitForExistence(timeout: 15)); gear.tap()
        tab("General")
        let only = begins("This \(device) only"), mac = begins("This \(device), then your Mac")
        XCTAssertTrue(mac.waitForExistence(timeout: 10), "the first bridge has the add-on: the Mac's option")
        reveal(app, mac)
        mac.tap()
        waitFor("then your Mac is picked") { mac.value as? String == "1" && only.value as? String == "0" }
        sleep(1)

        tab("Connection")   // a second bridge, without the add-on
        let add = button("Add profile")
        XCTAssertTrue(add.waitForExistence(timeout: 10)); reveal(app, add); add.tap()
        let field = { (p: String) in app.webViews.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@", p)).firstMatch }
        let name = field("Like Home or Work"), url = field("http://192.168.1.20:8788")
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap(); name.typeText("Second")
        url.tap(); url.typeText(other.url)
        let relay = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", "Pair through the relay")).firstMatch
        reveal(app, relay); relay.tap()
        XCTAssertTrue(button("Add").waitForExistence(timeout: 5)); button("Add").tap()
        let chipB = button("Profile Second. Switch in Settings")
        XCTAssertTrue(chipB.waitForExistence(timeout: 20), "live on Second"); chipB.tap()
        tab("General")
        XCTAssertTrue(webText(app, "writes the words, and nothing leaves it.").waitForExistence(timeout: 10), "no add-on: one line")
        sleep(2)
        XCTAssertFalse(mac.exists, "no add-on: no Mac option")
        XCTAssertTrue(webText(app, "Now: Huge.").exists, "the text size holds on the second bridge")
        shot("dictation-scope-1-second-no-mac")

        tab("Connection")
        let back = button("Use My Mac")
        XCTAssertTrue(back.waitForExistence(timeout: 10)); reveal(app, back); back.tap()
        let chipA = button("Profile My Mac. Switch in Settings")
        XCTAssertTrue(chipA.waitForExistence(timeout: 20), "live on My Mac"); chipA.tap()
        tab("General")
        XCTAssertTrue(mac.waitForExistence(timeout: 10), "back on the first: the Mac's option")
        waitFor("the same pick") { mac.value as? String == "1" && only.value as? String == "0" }
        XCTAssertTrue(webText(app, "Now: Huge.").exists)
        reveal(app, mac)
        shot("dictation-scope-2-first-same-pick")
    }

    /// Story #240: nothing ever chosen, "This <device> only" is what he gets; the Mac's option shows only once the bridge
    /// says it has the Dictation add-on (Settings asks each time it opens). At Default and Huge text.
    func testNeverChosenIsThisDeviceOnlyAndTheMacShowsOnlyWithTheAddOn() {
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        for huge in [false, true] {
            let size = huge ? "huge" : "default"
            // seeded both ways: an unseeded size is what the last launch left (review round 2)
            let defaults: [String: Any] = [TextSize.key: (huge ? TextSize.huge : TextSize.standard).rawValue]
            for addOn in [false, true] {
                stub.setTranscribe(installed: addOn)
                let seed = Seed(defaults: defaults, bridge: stub.url, fakeDictation: ["partials": ["hello"], "every": 0.4, "seconds": 3])
                let app = UITestSupport.launch(seed, orientation: device == "iPad" ? .landscapeLeft : .portrait)
                XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
                let gear = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
                XCTAssertTrue(gear.waitForExistence(timeout: 15), "the board's gear")
                gear.tap()
                let general = any(app, "General")
                if general.waitForExistence(timeout: 10) { general.tap() }
                let mac = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "This \(device), then your Mac")).firstMatch
                if addOn {
                    XCTAssertTrue(mac.waitForExistence(timeout: 10), "the bridge has the add-on: the Mac's option")
                    let only = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "This \(device) only")).firstMatch
                    XCTAssertEqual(only.value as? String, "1", "never chosen: this device only")
                    XCTAssertEqual(mac.value as? String, "0")
                    reveal(app, mac)
                    shot("dictation-240-\(device)-\(size)-2-add-on")
                } else {
                    XCTAssertTrue(webText(app, "writes the words, and nothing leaves it.").waitForExistence(timeout: 10), "one outcome: a line")
                    sleep(2)   // the ask has answered
                    reveal(app, webText(app, "writes the words, and nothing leaves it."))
                    XCTAssertFalse(mac.exists, "no add-on: no Mac option")
                    shot("dictation-240-\(device)-\(size)-1-no-add-on")
                }
                app.terminate()
            }
        }
    }
}
