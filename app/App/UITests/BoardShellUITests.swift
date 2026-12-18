import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// The app is the board (native shell steps 2 to 5): every device shows the bundled web board against the StubBridge
/// (appBoard on). The rows come through the relay, a send carries `x-nr-board: app`, push taps land in the page, the
/// board's card buttons and a card's push open the native Allow / Deny sheet, Speak runs the app's (scripted) dictation
/// into the board's box with the native Listening capsule, and a bridge without the app's board gets its own page.
/// -uitest: no audio, no microphone; never the real bridge.
///
/// Every wait on the app's own work (a launch, the page's load, a round trip through the stub) ends the moment it lands;
/// `slow` is only the ceiling a slow CI runner may need, never a pause. PR #337: a send that takes a few seconds here took
/// over 15 s on a GitHub runner, and a fixed 15 s wait failed a test that was right.
private let slow: TimeInterval = 60

final class BoardShellUITests: XCTestCase {
    var stub = StubBridge()

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
        let now = Date().timeIntervalSince1970 * 1000
        stub.setTodos([["id": 7, "title": "Test the Piano build on your phone", "kind": "for-you", "created": now - 900_000, "done": false,
                        "readyAt": now - 5_000, "detail": "Why: the build finished."]])
        stub.setAgents([["id": "w1", "label": "Scroll fix sweep", "model": "sonnet", "state": "running", "startedAt": now - 185_000,
                         "brief": "Fix the scroll jump.", "messages": []]])
    }
    override func tearDown() { stub.stop() }

    var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }

    private func launch(pushTap: [String: Any]? = nil, dictation: [String: Any]? = nil, keepState: Bool = false) -> XCUIApplication {
        var seed = Seed(bridge: stub.url, keepState: keepState, fakeDictation: dictation)
        seed.pushTap = pushTap
        return UITestSupport.launch(seed, orientation: wide ? .landscapeLeft : .portrait)
    }

    private func webText(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch
    }

    /// The board's Speak / Stop (a toggle, aria-pressed: XCUITest calls it a switch).
    private func mic(_ app: XCUIApplication, _ word: String) -> XCUIElement {
        app.webViews.switches[word].firstMatch
    }

    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }

    /// The Chat lane on screen (a wide board may start without it; a phone shows one lane at a time).
    private func showChat(_ app: XCUIApplication) {
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        // the page's load first (its time is the runner's), then the same short look for the box before a tap on Chat
        waitFor("the board's composer or its Chat lane") { self.composer(app).exists || chat.exists }
        if !composer(app).waitForExistence(timeout: 3) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: slow), "the board's composer")
    }

    /// Polls `ok` until it holds (at once when it does) or `slow` runs out; a failure says how long it waited and `detail`.
    private func waitFor(_ what: String, timeout: TimeInterval = slow, detail: @escaping () -> String = { "" }, _ ok: @escaping () -> Bool) {
        let start = Date()
        // XCTWaiter, not waitForExpectations: that one fails on its own with no word of what it waited for (PR #337's log)
        let got = XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in ok() }, object: nil)], timeout: timeout)
        let took = String(format: "%.1f", Date().timeIntervalSince(start))
        print("waitFor \"\(what)\": \(took) s")
        if got != .completed { XCTFail("\(what): not within \(took) s. \(detail())") }
    }

    /// What the stub's /v1/terminal got, for a send's failure message.
    private func terminalPosts() -> String {
        "POSTs to /v1/terminal: \(stub.requests(method: "POST", pathPrefix: "/v1/terminal").map { $0.body })"
    }

    /// msg #750: on a phone the header is one row: the title, the connection label (the dot and how this device reaches
    /// the bridge, never a dot alone on its own row), the gear and ?; a tap on the label opens Settings on Connection.
    func testThePhoneHeaderIsOneRowWithTheConnectionLabel() {
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "the board shell")
        let any = app.webViews.descendants(matching: .any)
        let conn = any.matching(NSPredicate(format: "label BEGINSWITH %@", "Connection: ")).firstMatch
        XCTAssertTrue(conn.waitForExistence(timeout: slow), "the connection label")
        let words = ["Direct", "Direct · VPN", "Relay", "Offline"]
        waitFor("the label says how the app reaches the bridge") { words.contains { conn.label == "Connection: \($0). Open Settings" } }
        let gear = any.matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
        let help = app.webViews.buttons["?"].firstMatch
        XCTAssertTrue(gear.exists && help.exists, "the gear and ?")
        shot("phone-header")
        if !wide {
            for (name, e) in [("the gear", gear), ("?", help)] {
                XCTAssertEqual(e.frame.midY, conn.frame.midY, accuracy: 12, "\(name) on the connection label's row")
            }
            // the web view's title is not one element XCUITest can find: the label sits to its right, near the top
            XCTAssertLessThan(conn.frame.maxY, app.frame.minY + 140, "the label is in the header's first row")
            XCTAssertGreaterThan(conn.frame.minX, app.frame.width * 0.4, "beside the gear, right of the title")
            XCTAssertLessThanOrEqual(conn.frame.maxX, app.frame.maxX, "the label fits on screen")
            XCTAssertLessThanOrEqual(help.frame.maxX, app.frame.maxX, "? fits on screen")
        }
        conn.tap()
        XCTAssertTrue(webText(app, "CONNECTION").waitForExistence(timeout: 10) || webText(app, "Connection").exists, "Settings opens on Connection")
    }

    func testTheBoardShowsTheBridgesRowsAndSendsThroughTheRelay() {
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "the board shell")
        XCTAssertFalse(app.id(BridgeChatID.composer).exists, "no native window")
        if wide {
            XCTAssertTrue(webText(app, "Test the Piano build").waitForExistence(timeout: slow), "the seeded to-do, read out of the web view")
            XCTAssertTrue(webText(app, "Scroll fix sweep").waitForExistence(timeout: slow), "the seeded agent row")
        }
        shot("board-shell")

        showChat(app)
        let box = composer(app)
        box.tap()
        box.typeText("Hello from the board")
        // the page holds the words before Send is tapped: a slow runner's Send must not race the typing
        waitFor("the words are in the board's box", detail: { "box: \(String(describing: box.value))" }) {
            (box.value as? String)?.contains("Hello from the board") == true
        }
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the send reached the bridge", detail: terminalPosts) {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Hello from the board") }
        }
        let h = stub.lastHeaders(path: "/v1/terminal") ?? [:]
        XCTAssertEqual(h["x-nr-board"], "app")
        XCTAssertEqual(h["x-nr-app"], "chat")
        XCTAssertTrue(webText(app, "Hello from the board").waitForExistence(timeout: slow), "it shows in the thread")
    }

    /// The board's Settings button, and a button or field in the page by its label.
    private func webButton(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.webViews.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    /// The board's gear: a popup button (XCUITest may call it Other), its label "Settings" plus a reason when it has a dot.
    private func settingsGear(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
    }
    /// The gear opens Settings on the tab picked last, General the first time (to-do #761), so a test that wants Connection
    /// picks its tab (the page's tab button). The Connection label in the header opens Settings on Connection itself.
    private func openConnectionTab(_ app: XCUIApplication) {
        let tab = webButton(app, "Connection")
        XCTAssertTrue(tab.waitForExistence(timeout: slow), "Settings' Connection tab")
        tab.tap()
    }
    private func webField(_ app: XCUIApplication, _ placeholder: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@", placeholder)).firstMatch
    }

    /// Empties a filled web field and types `text`. A tap in the middle of a page's field may leave the caret at its start
    /// (to-do #586: on an iPhone the deletes then removed nothing and the new address went in front of the old one, so
    /// Save sent an address that is not one): the tap goes at the right end, and the deletes repeat until the field is empty.
    private func replaceText(_ field: XCUIElement, with text: String) {
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        for _ in 0..<3 {
            let now = (field.value as? String) ?? ""
            if now.isEmpty || now == field.placeholderValue { break }
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: now.count + 4))
        }
        field.typeText(text)
    }

    /// Profiles (to-do #307, the board's since #352): the board's Settings adds a second profile by its direct address
    /// and makes it live (the page loads again on it); the header's chip names the live profile, and Use switches back
    /// with no restart. There is no native gear. PROFILE_SHOT_DIR (TEST_RUNNER_PROFILE_SHOT_DIR to xcodebuild) also
    /// writes the screenshots there.
    func testProfilesAddAndSwitch() throws {
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "the board shell")
        XCTAssertFalse(app.id("shell.settings").exists, "no native gear")
        let gear = settingsGear(app)
        XCTAssertTrue(gear.waitForExistence(timeout: slow), "the board's gear")
        gear.tap()
        openConnectionTab(app)
        XCTAssertTrue(webText(app, "My Mac").waitForExistence(timeout: slow), "the connection there was became the first profile")
        webButton(app, "Add profile").tap()
        // to-do #837: one sheet, the relay ticked by default; off, it is a profile by address alone
        XCTAssertTrue(webButton(app, "Add and scan the code").waitForExistence(timeout: slow))
        let name = webField(app, "Like Home or Work"), url = webField(app, "http://192.168.1.20:8788")
        XCTAssertTrue(name.waitForExistence(timeout: slow))
        name.tap(); name.typeText("Home")
        url.tap(); url.typeText(stub.url)
        let relay = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", "Pair through the relay")).firstMatch
        XCTAssertTrue(relay.exists, "Pair through the relay")
        relay.tap()   // its label: the tick goes off
        XCTAssertTrue(webButton(app, "Add").waitForExistence(timeout: slow), "no relay: Add alone")
        save("profiles-settings")
        webButton(app, "Add").tap()
        let chip = webButton(app, "Profile Home. Switch in Settings")
        XCTAssertTrue(chip.waitForExistence(timeout: slow), "two profiles: the board's chip names the live one")
        chip.tap()
        let back = webButton(app, "Use My Mac")
        XCTAssertTrue(back.waitForExistence(timeout: slow), "Settings lists the other profile")
        save("profiles-switcher")
        back.tap()
        XCTAssertTrue(webButton(app, "Profile My Mac. Switch in Settings").waitForExistence(timeout: slow), "the chip names the live profile")
        XCTAssertTrue(app.id("shell.board").exists, "still the board: no restart")
        save("profiles-switched")
    }

    private func save(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
        if let dir = ProcessInfo.processInfo.environment["PROFILE_SHOT_DIR"] {
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }

    func testAYourTurnTapLandsOnTheTodo() {
        let app = launch(pushTap: ["todo": 7])
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        XCTAssertTrue(webText(app, "Test the Piano build").waitForExistence(timeout: slow), "the To do lane, with the row")
        shot("board-shell-push-todo-7")
    }

    func testACardsPushOpensTheSheet() {
        stub.setDecides()
        stub.setAskCards([["id": "ask-push", "kind": "permission", "tool": "Bash", "summary": "git push origin main",
                           "what": "Push the branch", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch(pushTap: ["ask": "ask-push"])
        // The tap waits for the board's page to load (ShellRouter.pending), then the sheet reads the cards. The first
        // test of a cold CI runner took 44 s here and missed a single 20 s wait (PR #288): wait for the shell first, as
        // the other launches do, then give the load and the sheet their own time.
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "the board shell")
        XCTAssertTrue(app.id(BridgeChatID.askAllow).waitForExistence(timeout: slow), "a card's tap: the app's Allow / Deny sheet")
        shot("board-shell-push-card")
    }

    func testTheCapsuleOpensTheCardsInANativeSheet() {
        stub.setAskCards([["id": "ask-board", "kind": "permission", "tool": "Bash", "summary": "git push origin main",
                           "what": "Push the branch", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch()
        let capsule = app.id("shell.cards")
        XCTAssertTrue(capsule.waitForExistence(timeout: slow), "the cards capsule beside the gear")
        XCTAssertTrue(capsule.label.contains("1 card: Allow or Deny"), capsule.label)
        capsule.tap()
        XCTAssertTrue(app.id(BridgeChatID.askAllow).waitForExistence(timeout: slow), "Allow / Deny in the sheet")
        shot("board-shell-cards")
    }

    /// Step 4: the board's own card button opens the app's sheet; Allow there goes to the decision listener. The page
    /// never decides: nothing reaches /v1/asks/<id> through the relay.
    func testTheBoardsCardButtonOpensTheSheetAndAllowIsNative() {
        stub.setDecides()
        stub.setAskCards([["id": "ask-web", "kind": "permission", "tool": "Bash", "summary": "rm -rf build",
                           "what": "Clean the build", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        showChat(app)
        let button = app.webViews.buttons["Allow or deny in the app"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: slow), "the card in the board's chat, with the app's button")
        shot("board-shell-card-in-chat")
        button.tap()
        let allow = app.id(BridgeChatID.askAllow)
        XCTAssertTrue(allow.waitForExistence(timeout: slow), "the app's sheet")
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: "/v1/asks/").filter { $0.headers["x-nr-board"] != nil }.isEmpty,
                      "the page sent no decision")
        allow.tap()
        waitFor("his Allow reached the decision listener") { self.stub.askDecisions.contains { $0.id == "ask-web" && $0.decision == "allow" } }
    }

    /// To-do #410 (msg #585, iPhone): tapping the message box zoomed the page (WebKit zooms in on a text field under
    /// 16 px), so the box ran off the right edge and Send was cut off. After the tap with the keyboard up, the box, Speak
    /// and Send are all inside the screen, and the page is not zoomed (Send's on-screen width is its CSS width).
    func testFocusingTheBoxKeepsSendOnScreen() {
        let app = launch(dictation: ["partials": ["hello"], "every": 0.4, "seconds": 3])   // Speak in the row, as on his phone
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        showChat(app)
        let box = composer(app)
        let send = app.webViews.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: slow))
        let sendBefore = send.frame
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: slow), "the keyboard came up")
        Thread.sleep(forTimeInterval: 1.5)   // let any zoom animation finish
        shot("board-shell-composer-focused")
        let screen = app.windows.firstMatch.frame
        for (name, el) in [("box", box), ("Speak", mic(app, "Speak")), ("Send", send)] {
            let f = el.frame
            XCTAssertTrue(f.minX >= screen.minX - 1 && f.maxX <= screen.maxX + 1, "\(name) inside the screen: \(f) in \(screen)")
        }
        XCTAssertEqual(send.frame.width, sendBefore.width, accuracy: 2, "the page did not zoom when the box got focus")
    }

    /// msgs #657-#660 (iPhone): typing to the box's right edge never moves the page sideways, and the keyboard's Return
    /// is a new line, not a send: one sentence went as three messages when a thumb hit Return. Only Send sends, once.
    func testTypingToTheEdgeKeepsThePageStillAndReturnNeverSends() throws {
        if wide { throw XCTSkip("the phone's keyboard: an iPad keeps Return sends with a trackpad") }
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        showChat(app)
        let box = composer(app)
        let send = app.webViews.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: slow))
        let sendBefore = send.frame
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: slow), "the keyboard came up")
        box.typeText("So the next time we should pass Apple's supercalifragilisticexpialidocious\nsecurity test")
        Thread.sleep(forTimeInterval: 1.5)
        shot("board-shell-composer-typed-to-edge")
        let screen = app.windows.firstMatch.frame
        for (name, el) in [("box", box), ("Send", send)] {
            let f = el.frame
            XCTAssertTrue(f.minX >= screen.minX - 1 && f.maxX <= screen.maxX + 1, "\(name) inside the screen: \(f) in \(screen)")
        }
        XCTAssertEqual(send.frame.minX, sendBefore.minX, accuracy: 2, "the page did not move sideways while typing")
        XCTAssertFalse(stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Apple") }, "Return sent nothing")
        send.tap()
        waitFor("Send sent the whole sentence as one message", detail: terminalPosts) {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Apple") && $0.body.contains("security test") }
        }
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/terminal").filter { $0.body.contains("Apple") }.count, 1, "one message")
    }

    /// Step 4: Speak in the board's composer runs the app's dictation (the scripted engine); its words fill the box, the
    /// native Listening capsule shows while it listens, and Stop (in the page or the capsule) ends it.
    func testSpeakFillsTheBoardsBox() {
        let app = launch(dictation: ["partials": ["open fred", "open fred works on the iPad"], "every": 0.4, "seconds": 3])
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        showChat(app)
        let speak = mic(app, "Speak")
        XCTAssertTrue(speak.waitForExistence(timeout: slow), "the app's dictation is offered in the board")
        speak.tap()
        XCTAssertTrue(app.id("shell.listening").waitForExistence(timeout: slow), "the native Listening capsule")
        waitFor("Apple's words, fixed up, in the board's box") { (self.composer(app).value as? String)?.contains("Kubernetes on the iPad") == true }
        shot("board-shell-dictation")
        mic(app, "Stop").tap()
        waitFor("the capsule went away") { !app.id("shell.listening").exists }
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the dictated words were sent", detail: terminalPosts) {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Kubernetes") }
        }
    }

    /// P3-R1: Send while listening stops the microphone and sends once the Mac's words are in, as the native window did.
    func testSendWhileListeningSendsTheMacsWords() {
        stub.setTranscribe(text: "The Mac heard this clearly.", delay: 0.5)
        let app = launch(dictation: ["partials": ["the mac", "the mac heard this"], "every": 0.4, "seconds": 3])
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        showChat(app)
        mic(app, "Speak").tap()
        waitFor("Apple's words in the box") { (self.composer(app).value as? String)?.contains("heard this") == true }
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the Mac's words were sent", detail: terminalPosts) {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("The Mac heard this clearly.") }
        }
        XCTAssertFalse(app.id("shell.listening").exists)
    }

    func testTheCapsuleStopsListening() {
        let app = launch(dictation: ["partials": ["one", "one two", "one two three", "one two three four"], "every": 1.0, "seconds": 3])
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow))
        showChat(app)
        mic(app, "Speak").tap()
        let capsule = app.id("shell.listening")
        XCTAssertTrue(capsule.waitForExistence(timeout: slow))
        capsule.tap()
        waitFor("stopped from the native capsule") { !capsule.exists }
        XCTAssertTrue(mic(app, "Speak").waitForExistence(timeout: slow), "the page's button says Speak again")
    }

    func testABridgeWithoutTheAppsBoardGetsItsOwnPage() {
        stub.setAppBoard(false)
        let app = launch()
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: slow), "the old-bridge page, not a board of refusals")
        shot("board-shell-old-bridge")
        let retry = app.id("shell.oldBridge.retry")
        XCTAssertTrue(retry.exists, "Retry on the page")
        stub.setAppBoard(true)
        if retry.exists { retry.tap() }   // the page's own 5 s status read may bring the board first
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "the board, once the bridge serves it")
        waitFor("the old-bridge page went") { !app.id("shell.oldBridge").exists }
    }

    // C3-8 (the native-shell plan): three of the gaps the code review left open.

    /// A relaunch decides from the remembered answer (`boardSeen`), with no status read. The bridge is gone on the
    /// second launch: unremembered, the unanswered read would bring the board; only the remembered "no" brings this page.
    func testARelaunchDecidesFromTheRememberedAnswer() {
        stub.setAppBoard(false)
        var app = launch()
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: slow), "the first launch asks and learns: no app board")
        app.terminate()
        stub.goOffline()
        app = launch(keepState: true)
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: slow), "the second launch: the remembered answer, no bridge to ask")
        XCTAssertFalse(app.id("shell.board").exists, "not the board an unanswered read would bring")
        shot("board-shell-relaunch-remembered")
    }

    /// A new address for the live profile in the board's Settings (Edit): the page loads again, against the new bridge
    /// (its rows, NC-3).
    func testANewAddressInSettingsReloadsThePage() throws {
        let other = StubBridge()
        try other.start()
        defer { other.stop() }
        other.setAppBoard()
        other.setTodos([["id": 9, "title": "A row from the other bridge", "kind": "for-you", "created": Date().timeIntervalSince1970 * 1000,
                         "done": false, "detail": "Only the second bridge has it."]])
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "the board")
        waitFor("the page read the first bridge") { self.stub.requests.contains { $0.headers["x-nr-board"] == "app" } }
        XCTAssertFalse(other.requests.contains { $0.headers["x-nr-board"] == "app" }, "nothing from the page at the other bridge yet")
        XCTAssertTrue(settingsGear(app).waitForExistence(timeout: slow), "the board's gear")
        settingsGear(app).tap()
        openConnectionTab(app)
        let edit = webButton(app, "Edit My Mac")
        XCTAssertTrue(edit.waitForExistence(timeout: slow), "Profiles' Edit")
        edit.tap()
        let field = webField(app, "http://192.168.1.20:8788")
        XCTAssertTrue(field.waitForExistence(timeout: slow), "the profile's address")
        replaceText(field, with: other.url)
        XCTAssertEqual(field.value as? String, other.url, "the new address, and nothing of the old one, in the field")
        webButton(app, "Save").tap()
        waitFor("the page loaded again against the new address") { other.requests.contains { $0.headers["x-nr-board"] == "app" } }
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: slow), "still the board")
        // to-do #544: the page comes back on Settings; Close shows the board under it
        let close = webButton(app, "Close settings")
        XCTAssertTrue(close.waitForExistence(timeout: slow), "the page came back on Settings")
        shot("board-shell-settings-new-address-settings")
        close.tap()
        if wide { XCTAssertTrue(webText(app, "A row from the other bridge").waitForExistence(timeout: slow), "the new bridge's row on the page") }
        shot("board-shell-settings-new-address")
    }

    /// P3-R5 on the old-bridge page: the cards capsule shows and opens the app's Allow / Deny sheet.
    func testTheOldBridgePageShowsTheCardsCapsule() {
        stub.setAppBoard(false)
        stub.setAskCards([["id": "ask-old", "kind": "permission", "tool": "Bash", "summary": "git push origin main",
                           "what": "Push the branch", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch()
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: slow), "the old-bridge page")
        let capsule = app.id("shell.cards")
        XCTAssertTrue(capsule.waitForExistence(timeout: slow), "the cards capsule on the old-bridge page")
        XCTAssertTrue(capsule.label.contains("1 card: Allow or Deny"), capsule.label)
        shot("board-shell-old-bridge-cards")
        capsule.tap()
        XCTAssertTrue(app.id(BridgeChatID.askAllow).waitForExistence(timeout: slow), "Allow / Deny in the sheet")
    }
}
