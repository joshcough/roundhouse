import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// The app is the board (native shell steps 2 to 5): every device shows the bundled web board against the StubBridge
/// (appBoard on). The rows come through the relay, a send carries `x-nr-board: app`, push taps land in the page, the
/// board's card buttons and a card's push open the native Allow / Deny sheet, Speak runs the app's (scripted) dictation
/// into the board's box with the native Listening capsule, and a bridge without the app's board gets its own page.
/// -uitest: no audio, no microphone; never the real bridge.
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

    private func launch(pushTap: [String: Any]? = nil, dictation: [String: Any]? = nil, keepState: Bool = false, defaults: [String: Any] = [:]) -> XCUIApplication {
        var seed = Seed(defaults: defaults, bridge: stub.url, keepState: keepState, fakeDictation: dictation)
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
        if composer(app).waitForExistence(timeout: 3) { return }
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        if chat.waitForExistence(timeout: 5) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: 10), "the board's composer")
    }

    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }

    /// msg #750: on a phone the header is one row: the title, the connection label (the dot and how this device reaches
    /// the bridge, never a dot alone on its own row), the gear and search (? on an iPad: since to-do #2010, PR #422, a touch
    /// phone does not draw the keys sheet's ?, which is for a keyboard). A tap on the label says what its word means (a
    /// popover), and its "Connection settings" opens Settings on Connection.
    func testThePhoneHeaderIsOneRowWithTheConnectionLabel() {
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        let any = app.webViews.descendants(matching: .any)
        let conn = any.matching(NSPredicate(format: "label BEGINSWITH %@", "Connection: ")).firstMatch
        XCTAssertTrue(conn.waitForExistence(timeout: 20), "the connection label")
        let words = ["Direct", "Direct · VPN", "Relay", "Offline"]
        waitFor("the label says how the app reaches the bridge") { words.contains { conn.label == "Connection: \($0). What it means" } }
        let gear = any.matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
        // the header's last button: ? on an iPad; on a phone search (no ? there, #2010)
        let help = wide ? app.webViews.buttons["?"].firstMatch : app.webViews.buttons["Search"].firstMatch
        let helpName = wide ? "?" : "search"
        XCTAssertTrue(gear.exists && help.exists, "the gear and \(helpName)")
        if !wide { XCTAssertFalse(app.webViews.buttons["?"].firstMatch.exists, "no keys ? on a touch phone") }
        shot("phone-header")
        if !wide {
            for (name, e) in [("the gear", gear), (helpName, help)] {
                XCTAssertEqual(e.frame.midY, conn.frame.midY, accuracy: 12, "\(name) on the connection label's row")
            }
            // the web view's title is not one element XCUITest can find: the label sits to its right, near the top
            XCTAssertLessThan(conn.frame.maxY, app.frame.minY + 140, "the label is in the header's first row")
            // Right of the title: a third of the width, not 0.4. The header's right side keeps gaining buttons (search,
            // story #326), and on an iPhone 17 Pro (402 pt) the label now starts at 159 pt, still clear of the title.
            XCTAssertGreaterThan(conn.frame.minX, app.frame.width / 3, "right of the title")
            XCTAssertLessThanOrEqual(conn.frame.maxX, gear.frame.minX, "beside the gear, on its left")
            XCTAssertLessThanOrEqual(conn.frame.maxX, app.frame.maxX, "the label fits on screen")
            XCTAssertLessThanOrEqual(help.frame.maxX, app.frame.maxX, "\(helpName) fits on screen")
        }
        conn.tap()
        let settings = app.webViews.buttons["Connection settings"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "the label's popover says what it means, with Connection settings")
        settings.tap()
        XCTAssertTrue(webText(app, "CONNECTION").waitForExistence(timeout: 10) || webText(app, "Connection").exists, "Settings opens on Connection")
    }

    func testTheBoardShowsTheBridgesRowsAndSendsThroughTheRelay() {
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        XCTAssertFalse(app.id(BridgeChatID.composer).exists, "no native window")
        if wide {
            XCTAssertTrue(webText(app, "Test the Piano build").waitForExistence(timeout: 20), "the seeded to-do, read out of the web view")
            XCTAssertTrue(webText(app, "Scroll fix sweep").waitForExistence(timeout: 10), "the seeded agent row")
        }
        shot("board-shell")

        showChat(app)
        let box = composer(app)
        box.tap()
        box.typeText("Hello from the board")
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the send reached the bridge") {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Hello from the board") }
        }
        let h = stub.lastHeaders(path: "/v1/terminal") ?? [:]
        XCTAssertEqual(h["x-nr-board"], "app")
        XCTAssertEqual(h["x-nr-app"], "chat")
        XCTAssertTrue(webText(app, "Hello from the board").waitForExistence(timeout: 10), "it shows in the thread")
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
        XCTAssertTrue(tab.waitForExistence(timeout: 10), "Settings' Connection tab")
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
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        XCTAssertFalse(app.id("shell.settings").exists, "no native gear")
        let gear = settingsGear(app)
        XCTAssertTrue(gear.waitForExistence(timeout: 15), "the board's gear")
        gear.tap()
        openConnectionTab(app)
        XCTAssertTrue(webText(app, "My Mac").waitForExistence(timeout: 10), "the connection there was became the first profile")
        webButton(app, "Add profile").tap()
        // to-do #837: one sheet, the relay ticked by default; off, it is a profile by address alone
        XCTAssertTrue(webButton(app, "Add and scan the code").waitForExistence(timeout: 5))
        let name = webField(app, "Like Home or Work"), url = webField(app, "http://192.168.1.20:8788")
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap(); name.typeText("Home")
        url.tap(); url.typeText(stub.url)
        let relay = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", "Pair through the relay")).firstMatch
        XCTAssertTrue(relay.exists, "Pair through the relay")
        relay.tap()   // its label: the tick goes off
        XCTAssertTrue(webButton(app, "Add").waitForExistence(timeout: 5), "no relay: Add alone")
        save("profiles-settings")
        webButton(app, "Add").tap()
        let chip = webButton(app, "Profile Home. Switch in Settings")
        XCTAssertTrue(chip.waitForExistence(timeout: 20), "two profiles: the board's chip names the live one")
        chip.tap()
        let back = webButton(app, "Use My Mac")
        XCTAssertTrue(back.waitForExistence(timeout: 10), "Settings lists the other profile")
        save("profiles-switcher")
        back.tap()
        XCTAssertTrue(webButton(app, "Profile My Mac. Switch in Settings").waitForExistence(timeout: 20), "the chip names the live profile")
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
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        XCTAssertTrue(webText(app, "Test the Piano build").waitForExistence(timeout: 20), "the To do lane, with the row")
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
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board shell")
        XCTAssertTrue(app.id(BridgeChatID.askAllow).waitForExistence(timeout: 30), "a card's tap: the app's Allow / Deny sheet")
        shot("board-shell-push-card")
    }

    func testTheCapsuleOpensTheCardsInANativeSheet() {
        stub.setDecides()
        stub.setAskCards([["id": "ask-board", "kind": "permission", "tool": "Bash", "summary": "git push origin main",
                           "what": "Push the branch", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch()
        let capsule = app.id("shell.cards")
        XCTAssertTrue(capsule.waitForExistence(timeout: 15), "the cards capsule beside the gear")
        XCTAssertTrue(capsule.label.contains("1 card: Allow or Deny"), capsule.label)
        capsule.tap()
        XCTAssertTrue(app.id(BridgeChatID.askAllow).waitForExistence(timeout: 10), "Allow / Deny in the sheet")
        shot("board-shell-cards")
    }

    /// Step 4: the board's own card button opens the app's sheet; Allow there goes to the decision listener. The page
    /// never decides: nothing reaches /v1/asks/<id> through the relay.
    func testTheBoardsCardButtonOpensTheSheetAndAllowIsNative() {
        stub.setDecides()
        stub.setAskCards([["id": "ask-web", "kind": "permission", "tool": "Bash", "summary": "rm -rf build",
                           "what": "Clean the build", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        let button = app.webViews.buttons["Allow or deny in the app"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15), "the card in the board's chat, with the app's button")
        shot("board-shell-card-in-chat")
        button.tap()
        let allow = app.id(BridgeChatID.askAllow)
        XCTAssertTrue(allow.waitForExistence(timeout: 10), "the app's sheet")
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
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        let box = composer(app)
        let send = app.webViews.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 10))
        let sendBefore = send.frame
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard came up")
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
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        let box = composer(app)
        let send = app.webViews.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 10))
        let sendBefore = send.frame
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard came up")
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
        waitFor("Send sent the whole sentence as one message") {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Apple") && $0.body.contains("security test") }
        }
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/terminal").filter { $0.body.contains("Apple") }.count, 1, "one message")
    }

    /// Step 4: Speak in the board's composer runs the app's dictation (the scripted engine); its words fill the box, the
    /// page's Stop ends it. To-do #3256: with that Stop on the screen the app adds none of its own, and nothing moves: the
    /// board is as high while it listens as before and after, down to the end of the safe area.
    func testSpeakFillsTheBoardsBox() {
        let app = launch(dictation: ["partials": ["open fred", "open fred works on the iPad"], "every": 0.4, "seconds": 3])
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        let speak = mic(app, "Speak")
        XCTAssertTrue(speak.waitForExistence(timeout: 10), "the app's dictation is offered in the board")
        let board = app.id("shell.board").frame
        XCTAssertGreaterThan(board.maxY, app.windows.firstMatch.frame.maxY - 36, "nothing under the board but the home bar's room: \(board)")
        shot("board-shell-at-rest")
        speak.tap()
        XCTAssertTrue(mic(app, "Stop").waitForExistence(timeout: 5), "the page's Stop")
        waitFor("Apple's words, fixed up, in the board's box") { (self.composer(app).value as? String)?.contains("Kubernetes on the iPad") == true }
        shot("board-shell-dictation")
        XCTAssertFalse(app.id("shell.listening").exists, "one Stop is enough")
        XCTAssertEqual(app.id("shell.board").frame, board, "nothing moved when dictation began")
        mic(app, "Stop").tap()
        XCTAssertTrue(mic(app, "Speak").waitForExistence(timeout: 5))
        XCTAssertEqual(app.id("shell.board").frame, board, "nor when it ended")
        app.webViews.buttons["Send"].firstMatch.tap()
        waitFor("the dictated words were sent") {
            self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").contains { $0.body.contains("Kubernetes") }
        }
    }

    /// He picked the Mac for dictation, on a bridge that has the add-on (story #240: neither is the default any more).
    private static let macPicked: [String: Any] = ["dictationUseMac": true, "dictationMacOffered": true]
    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").compactMap { ((try? JSONSerialization.jsonObject(with: Data($0.body.utf8))) as? [String: Any])?["text"] as? String }
    }
    private var clips: Int { stub.requests(method: "POST", pathPrefix: "/v1/transcribe").count }

    /// Speaks "the mac heard this" and taps Send while it still listens; then one message goes, once, and the box is empty.
    private func sendWhileListening(_ defaults: [String: Any]) -> TimeInterval {
        let app = launch(dictation: ["partials": ["the mac", "the mac heard this"], "every": 0.4, "seconds": 3], defaults: defaults)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        mic(app, "Speak").tap()
        waitFor("Apple's words in the box") { (self.composer(app).value as? String)?.contains("heard this") == true }
        app.webViews.buttons["Send"].firstMatch.tap()
        let t = Date()
        waitFor("a message was sent") { !self.sent.isEmpty }
        let took = Date().timeIntervalSince(t)
        Thread.sleep(forTimeInterval: 4)   // a slow Mac has answered by now
        XCTAssertEqual(sent.count, 1, "sent once: \(sent)")
        XCTAssertFalse((composer(app).value as? String)?.lowercased().contains("heard") == true, "no late words in the empty box")
        XCTAssertFalse(app.id("shell.listening").exists)
        return took
    }

    /// P3-R1: Send while listening stops the microphone and sends once the Mac's words are in, as the native window did.
    func testSendWhileListeningSendsTheMacsWords() {
        stub.setTranscribe(text: "The Mac heard this clearly.", delay: 0.5)
        _ = sendWhileListening(Self.macPicked)
        XCTAssertEqual(sent, ["The Mac heard this clearly."])
    }

    /// To-do #3270: a slow connection to the Mac does not hold the message; it goes with the device's own words.
    func testSendWhileListeningDoesNotWaitForASlowMac() {
        stub.setTranscribe(text: "Too late.", delay: 4)
        let took = sendWhileListening(Self.macPicked)
        XCTAssertEqual(sent.first?.lowercased(), "the mac heard this")
        XCTAssertEqual(clips, 1, "the Mac was asked")
        XCTAssertLessThan(took, 3.5)
    }

    /// To-do #3270: the Mac not picked (the default): nothing goes to it, and the message holds the device's words.
    func testSendWhileListeningWithoutTheMacSendsTheDevicesWords() {
        stub.setTranscribe(text: "The Mac heard this clearly.", delay: 0.5)
        _ = sendWhileListening([:])
        XCTAssertEqual(sent.first?.lowercased(), "the mac heard this")
        XCTAssertEqual(clips, 0, "no clip left the device")
    }

    /// To-do #3256: Settings over the chat hides the page's Stop while the microphone is on: now the app shows its own.
    func testTheCapsuleStopsListeningWhenThePagesStopIsCovered() {
        let app = launch(dictation: ["partials": ["one", "one two", "one two three", "one two three four"], "every": 3.0, "seconds": 3])
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15))
        showChat(app)
        mic(app, "Speak").tap()
        let capsule = app.id("shell.listening")
        XCTAssertTrue(mic(app, "Stop").waitForExistence(timeout: 5))
        XCTAssertFalse(capsule.waitForExistence(timeout: 2), "the page's Stop is on the screen")
        settingsGear(app).tap()
        XCTAssertTrue(capsule.waitForExistence(timeout: 6), "it is covered: the native Stop")
        shot("board-shell-native-stop")
        capsule.tap()
        waitFor("stopped from the native capsule") { !capsule.exists }
        webButton(app, "Close settings").tap()
        XCTAssertTrue(mic(app, "Speak").waitForExistence(timeout: 5), "the page's button says Speak again")
    }

    func testABridgeWithoutTheAppsBoardGetsItsOwnPage() {
        stub.setAppBoard(false)
        let app = launch()
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: 15), "the old-bridge page, not a board of refusals")
        shot("board-shell-old-bridge")
        let retry = app.id("shell.oldBridge.retry")
        XCTAssertTrue(retry.exists, "Retry on the page")
        stub.setAppBoard(true)
        if retry.exists { retry.tap() }   // the page's own 5 s status read may bring the board first
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20), "the board, once the bridge serves it")
        waitFor("the old-bridge page went") { !app.id("shell.oldBridge").exists }
    }

    // C3-8 (the native-shell plan): three of the gaps the code review left open.

    /// A relaunch decides from the remembered answer (`boardSeen`), with no status read. The bridge is gone on the
    /// second launch: unremembered, the unanswered read would bring the board; only the remembered "no" brings this page.
    func testARelaunchDecidesFromTheRememberedAnswer() {
        stub.setAppBoard(false)
        var app = launch()
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: 15), "the first launch asks and learns: no app board")
        app.terminate()
        stub.goOffline()
        app = launch(keepState: true)
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: 10), "the second launch: the remembered answer, no bridge to ask")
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
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 15), "the board")
        waitFor("the page read the first bridge") { self.stub.requests.contains { $0.headers["x-nr-board"] == "app" } }
        XCTAssertFalse(other.requests.contains { $0.headers["x-nr-board"] == "app" }, "nothing from the page at the other bridge yet")
        XCTAssertTrue(settingsGear(app).waitForExistence(timeout: 15), "the board's gear")
        settingsGear(app).tap()
        openConnectionTab(app)
        let edit = webButton(app, "Edit My Mac")
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "Profiles' Edit")
        edit.tap()
        let field = webField(app, "http://192.168.1.20:8788")
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the profile's address")
        replaceText(field, with: other.url)
        XCTAssertEqual(field.value as? String, other.url, "the new address, and nothing of the old one, in the field")
        webButton(app, "Save").tap()
        waitFor("the page loaded again against the new address") { other.requests.contains { $0.headers["x-nr-board"] == "app" } }
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 10), "still the board")
        // to-do #544: the page comes back on Settings; Close shows the board under it
        let close = webButton(app, "Close settings")
        XCTAssertTrue(close.waitForExistence(timeout: 15), "the page came back on Settings")
        shot("board-shell-settings-new-address-settings")
        close.tap()
        if wide { XCTAssertTrue(webText(app, "A row from the other bridge").waitForExistence(timeout: 20), "the new bridge's row on the page") }
        shot("board-shell-settings-new-address")
    }

    /// P3-R5 on the old-bridge page: the cards capsule shows and opens the app's Allow / Deny sheet.
    func testTheOldBridgePageShowsTheCardsCapsule() {
        stub.setAppBoard(false)
        stub.setDecides()
        stub.setAskCards([["id": "ask-old", "kind": "permission", "tool": "Bash", "summary": "git push origin main",
                           "what": "Push the branch", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]])
        let app = launch()
        XCTAssertTrue(app.id("shell.oldBridge").waitForExistence(timeout: 15), "the old-bridge page")
        let capsule = app.id("shell.cards")
        XCTAssertTrue(capsule.waitForExistence(timeout: 15), "the cards capsule on the old-bridge page")
        XCTAssertTrue(capsule.label.contains("1 card: Allow or Deny"), capsule.label)
        shot("board-shell-old-bridge-cards")
        capsule.tap()
        XCTAssertTrue(app.id(BridgeChatID.askAllow).waitForExistence(timeout: 10), "Allow / Deny in the sheet")
    }
}
