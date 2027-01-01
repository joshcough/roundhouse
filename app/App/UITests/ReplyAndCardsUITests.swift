import XCTest
import CryptoKit
@testable import BridgeChat
import BridgeChatTestSupport

/// To-dos #3072 and #3071, in the real page against the StubBridge. #3072: Reply on a touch screen shows what is replied
/// to, with no keyboard over half the screen, and Speak is the next thing to tap. #3071: every Allow, Deny and Retry leads
/// to a place that takes the answer, from one button with one count. Made-up cards; nothing here answers a real one.
final class ReplyAndCardsUITests: XCTestCase {
    private var stub = StubBridge()
    private let note = "The export is ready. Shall I put the summary at the top or at the end?"
    private var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
        for i in 1...9 { stub.queueNote("Step \(i) of the export is done. The next one takes about a minute.") }
        stub.queueNote(note)
    }
    override func tearDown() { stub.stop() }

    // MARK: helpers

    private func shot(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
        if let dir = ProcessInfo.processInfo.environment["REPLY_SHOT_DIR"] {
            let up = UIImage(cgImage: s.image.cgImage!, scale: 1, orientation: wide ? .left : .up)   // a turned iPad's picture upright
            let png = UIGraphicsImageRenderer(size: up.size, format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).pngData { _ in up.draw(at: .zero) }
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent((wide ? "ipad-" : "iphone-") + name + ".png"))
        }
    }
    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail(what) } }
    }
    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }
    private func box(_ app: XCUIApplication) -> String { composer(app).value as? String ?? "" }
    private func web(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }
    private func speak(_ app: XCUIApplication) -> XCUIElement { app.webViews.switches["Speak"].firstMatch }
    private func keyboardUp(_ app: XCUIApplication) -> Bool {
        let k = app.keyboards.firstMatch
        return k.exists && k.frame.height > 120 && k.frame.minY < app.frame.maxY - 100
    }
    private func launch(pairing: String? = nil, hardwareKeyboard: Bool = false, dictation: [String: Any]? = nil, speech: Bool = true) -> XCUIApplication {
        var seed = Seed(defaults: ["dictationUseMac": false], bridge: stub.url, fakeDictation: !speech ? nil : dictation ?? ["partials": ["put it at", "put it at the top"], "every": 0.4])
        seed.pairing = pairing
        if pairing != nil { seed.defaults["bridgeRoad"] = "direct" }
        seed.hardwareKeyboard = hardwareKeyboard
        let app = UITestSupport.launch(seed, orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20))
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        waitFor("the page drew", timeout: 40) { self.composer(app).exists || chat.exists }
        if !composer(app).waitForExistence(timeout: 3) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: 10), "the board's composer")
        XCTAssertTrue(web(app, "Shall I put the summary").waitForExistence(timeout: 20), "Claude's note")
        return app
    }
    /// The Reply under Claude's last note.
    private func reply(_ app: XCUIApplication) -> XCUIElement {
        let all = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Reply to"))
        XCTAssertTrue(all.firstMatch.waitForExistence(timeout: 10), "Reply")
        return all.element(boundBy: all.count - 1)
    }
    /// The bodies of the messages that reached the bridge.
    private var sent: [[String: Any]] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").compactMap { (try? JSONSerialization.jsonObject(with: Data($0.body.utf8))) as? [String: Any] }
    }
    private func assertSentAsReply(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        waitFor("the message reached the bridge") { !self.sent.isEmpty }
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(sent.count, 1, "sent once", file: file, line: line)
        XCTAssertTrue((sent[0]["text"] as? String ?? "").lowercased().contains(words), "\(sent[0])", file: file, line: line)
        XCTAssertNotNil(sent[0]["replyTo"] as? [String: Any], "the reply mark went with it: \(sent[0])", file: file, line: line)
    }

    // MARK: #3072

    func testReplyThenSpeakNeverShowsTheKeyboard() {
        let app = launch()
        let r = reply(app), before = r.frame
        r.tap()
        XCTAssertTrue(web(app, "Cancel the reply").waitForExistence(timeout: 5), "what is replied to")
        Thread.sleep(forTimeInterval: 1.5)
        shot("reply-no-keyboard")
        XCTAssertFalse(keyboardUp(app), "no keyboard")
        XCTAssertLessThan(abs(reply(app).frame.midY - before.midY), 70, "the page stays where it was")
        XCTAssertTrue(speak(app).isHittable, "Speak is ready")
        speak(app).tap()
        waitFor("his words") { self.box(app).lowercased().contains("at the top") }
        XCTAssertFalse(keyboardUp(app), "still no keyboard")
        shot("reply-speaking")
        app.webViews.buttons["Send"].firstMatch.tap()
        assertSentAsReply("put it at the top")
    }

    func testReplyThenATapInTheBoxTypes() {
        let app = launch()
        reply(app).tap()
        XCTAssertTrue(web(app, "Cancel the reply").waitForExistence(timeout: 5))
        composer(app).tap()
        waitFor("the keyboard came up") { self.keyboardUp(app) }
        composer(app).typeText("At the end")
        shot("reply-typing")
        let send = app.webViews.buttons["Send"].firstMatch
        XCTAssertLessThanOrEqual(send.frame.maxY, app.keyboards.firstMatch.frame.minY + 1, "Send is above the keyboard")
        app.webViews.buttons["Send"].firstMatch.tap()
        assertSentAsReply("at the end")
    }

    func testReplyWhileTypingKeepsTheKeyboard() {
        let app = launch()
        composer(app).tap()
        waitFor("the keyboard came up") { self.keyboardUp(app) }
        composer(app).typeText("At")
        reply(app).tap()
        XCTAssertTrue(web(app, "Cancel the reply").waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertTrue(keyboardUp(app), "he was typing: the keyboard stays")
        app.typeText(" the end")
        XCTAssertTrue(box(app).contains("At the end"), box(app))
    }

    /// The app says a hardware keyboard is there: the box takes the focus, as on a Mac.
    func testReplyWithAHardwareKeyboardFocusesTheBox() {
        let app = launch(hardwareKeyboard: true)
        reply(app).tap()
        XCTAssertTrue(web(app, "Cancel the reply").waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        app.typeText("typed")
        XCTAssertTrue(box(app).contains("typed"), "the box had the focus: \(box(app))")
    }

    // MARK: #3096: Reply by voice

    private func voices(_ app: XCUIApplication) -> XCUIElementQuery { app.webViews.buttons.matching(NSPredicate(format: "label == %@", "Reply by voice")) }
    /// The microphone under Claude's last note (`back` 0) or an earlier one.
    private func voice(_ app: XCUIApplication, back: Int = 0) -> XCUIElement {
        XCTAssertTrue(voices(app).firstMatch.waitForExistence(timeout: 10), "Reply by voice")
        return voices(app).element(boundBy: voices(app).count - 1 - back)
    }
    private var sentTo: Int? { (sent.first?["replyTo"] as? [String: Any])?["id"] as? Int }

    /// One tap: what is replied to, and it listens; no keyboard. Then a tap under another note, with words said, changes nothing.
    func testReplyByVoiceListensAtOnceAndKeepsItsMessage() {
        let app = launch()
        let v = voice(app)
        XCTAssertGreaterThanOrEqual(v.frame.width, 43.5); XCTAssertGreaterThanOrEqual(v.frame.height, 43.5)
        XCTAssertFalse(v.frame.insetBy(dx: 1, dy: 1).intersects(reply(app).frame), "clear of Reply")
        shot("voice-chat")
        v.tap()
        XCTAssertTrue(app.webViews.switches["Stop"].firstMatch.waitForExistence(timeout: 5), "it listens")
        XCTAssertTrue(web(app, "Cancel the reply").exists, "what is replied to")
        waitFor("his words") { self.box(app).lowercased().contains("at the top") }
        XCTAssertFalse(keyboardUp(app), "no keyboard")
        voice(app, back: 1).tap()
        XCTAssertTrue(web(app, "Send or clear the message").waitForExistence(timeout: 5), "why nothing changed")
        XCTAssertTrue(web(app, "Replying to Claude: The export is ready").exists, "still this message")
        shot("voice-held")
        app.webViews.buttons["Send"].firstMatch.tap()
        assertSentAsReply("put it at the top")
        XCTAssertEqual(sentTo, 10, "the message he pointed at: \(sent)")
    }

    /// Nothing said yet: the tap under another note moves the reply there, and it still listens.
    func testReplyByVoiceMovesBeforeAWordIsSaid() {
        let app = launch(dictation: ["partials": ["go on"], "every": 9.0])
        voice(app).tap()
        XCTAssertTrue(app.webViews.switches["Stop"].firstMatch.waitForExistence(timeout: 5), "it listens")
        voice(app, back: 1).tap()
        XCTAssertTrue(web(app, "Replying to Claude: Step 9").waitForExistence(timeout: 5), "the reply moved")
        XCTAssertTrue(app.webViews.switches["Stop"].firstMatch.exists, "still listening")
        waitFor("his words") { self.box(app).lowercased().contains("go on") }
        app.webViews.buttons["Send"].firstMatch.tap()
        assertSentAsReply("go on")
        XCTAssertEqual(sentTo, 9, "the second message: \(sent)")
    }

    func testNoMicrophoneBesideReplyWithoutSpeech() {
        let app = launch(speech: false)
        XCTAssertTrue(reply(app).exists)
        XCTAssertEqual(voices(app).count, 0)
    }

    // MARK: #3071

    private let refused: [String: Any] = ["id": "ask-refused", "kind": "blocked", "tool": "Bash", "summary": "npm publish --tag next",
        "what": "Publish the next version", "reason": "It changes something outside this project", "worker": "Release notes", "retry": true,
        "head": "Worker \"Release notes\" was refused", "allow": "Retry", "deny": "Leave it"]
    private func setCard() { stub.setAskCards([refused.merging(["expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000]) { $1 }]) }

    /// Paired, on the Mac's own address, and the bridge takes no decision there: one button, and it leads to the approvals.
    func testPairedEveryWayLeadsToTheApprovals() throws {
        setCard()
        let prompt: [String: Any] = ["ask": "ask-refused", "kind": "blocked", "tool": "Bash", "what": "Publish the next version",
            "command": "npm publish --tag next", "reason": "It changes something outside this project", "repo": "shop-api", "worker": "Release notes",
            "expiresAt": PhoneRelay.nowMs() + 280_000, "allowable": true]
        let sealed = try PhoneRelay.seal(SymmetricKey(data: Data(repeating: 7, count: 32)), .toPhone,
                                         Data(PhoneRelay.json(["v": 1, "type": "prompt", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": prompt]).utf8))
        stub.setRelayMessages("uitest-phone", [sealed])
        let app = launch(pairing: stub.url)
        let bar = app.id("shell.cards")
        XCTAssertTrue(bar.waitForExistence(timeout: 15), "the button")
        Thread.sleep(forTimeInterval: 12)   // the relay's prompt is in too
        shot("card-paired-bar")
        XCTAssertFalse(app.id("shell.relay").exists, "one button, never two for the same card")
        XCTAssertTrue(bar.label.contains("1 card"), bar.label)
        bar.tap()
        XCTAssertTrue(app.buttons["Allow"].firstMatch.waitForExistence(timeout: 15), "the approval that works")
        XCTAssertFalse(app.id(BridgeChatID.askAllow).exists, "not the one the bridge does not take")
        shot("card-paired-sheet")
        app.buttons["Done"].firstMatch.tap()
        let inChat = app.webViews.buttons["Allow or deny in the app"].firstMatch
        XCTAssertTrue(inChat.waitForExistence(timeout: 10), "the card in Chat")
        inChat.tap()
        XCTAssertTrue(app.buttons["Allow"].firstMatch.waitForExistence(timeout: 15), "the same place from Chat")
        XCTAssertFalse(app.id(BridgeChatID.askAllow).exists)
    }

    // MARK: #4150

    private func sealed(_ prompt: [String: Any]) throws -> String {
        try PhoneRelay.seal(SymmetricKey(data: Data(repeating: 7, count: 32)), .toPhone,
                            Data(PhoneRelay.json(["v": 1, "type": "prompt", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": prompt]).utf8))
    }
    private func card(_ id: String, what: String, command: String, cut: Bool, left: Double) -> [String: Any] {
        ["id": id, "kind": "blocked", "tool": "Bash", "summary": command, "what": what, "reason": "It writes outside this project", "worker": "Shop tests", "retry": true,
         "head": "Worker \"Shop tests\" was refused", "allow": "Retry", "deny": "Leave it", "expiresAt": Date().timeIntervalSince1970 * 1000 + 600_000,
         "phone": ["cut": cut, "until": Date().timeIntervalSince1970 * 1000 + left * 1000] as [String: Any]]
    }
    private static let long = "cd ~/shop && cat > Tests/CartTests.swift <<'EOF'\n" + (1...24).map { "func testCart\($0)() { XCTAssertEqual(Cart(\($0)).total, \($0)) }" }.joined(separator: "\n").prefix(950) + " \u{2026} (10000 more characters not shown)"

    /// A card whose text was cut for the phone: no Allow anywhere, why in words, Deny in the sheet, and Leave it clears it.
    func testACardTooLongForThePhonePromisesNoAllow() throws {
        stub.setAskCards([card("ask-long", what: "Write the cart tests", command: Self.long, cut: true, left: 280)])
        stub.setRelayMessages("uitest-phone", [try sealed(["ask": "ask-long", "kind": "blocked", "tool": "Bash", "what": "Write the cart tests", "command": Self.long,
            "reason": "It writes outside this project", "repo": "shop", "worker": "Shop tests", "expiresAt": PhoneRelay.nowMs() + 280_000, "allowable": false])])
        let app = launch(pairing: stub.url)
        let bar = app.id("shell.cards"), leave = app.webViews.buttons["Leave it"].firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 15), "the button")
        XCTAssertTrue(leave.waitForExistence(timeout: 15), "Leave it on the card in Chat")
        Thread.sleep(forTimeInterval: 8)   // the relay's prompt is in too
        XCTAssertTrue(bar.label.contains("1 card for the Mac"), bar.label)
        XCTAssertFalse(app.webViews.buttons["Allow or deny in the app"].firstMatch.exists)
        XCTAssertTrue(web(app, "Only the start of this reaches this").exists, "why")
        shot("card-long-chat")
        app.webViews.buttons["Deny in the app"].firstMatch.tap()
        XCTAssertTrue(app.id("phone.tooLong").waitForExistence(timeout: 15), "why, in the sheet")
        XCTAssertTrue(app.buttons["Deny"].firstMatch.isHittable, "on screen, under a text folded to a few lines")
        XCTAssertTrue(app.id("phone.showAll").isHittable)
        XCTAssertFalse(app.buttons["Allow"].firstMatch.exists, "no Allow that cannot work")
        Thread.sleep(forTimeInterval: 1)
        shot("card-long-sheet")
        app.id("phone.showAll").tap()
        Thread.sleep(forTimeInterval: 1)
        shot("card-long-sheet-open")
        app.swipeUp()
        Thread.sleep(forTimeInterval: 1)
        shot("card-long-sheet-end")
        XCTAssertTrue(app.buttons["Deny"].firstMatch.isHittable, "reached by a scroll")
        app.id("phone.leave").tap()
        app.buttons["Done"].firstMatch.tap()
        waitFor("gone from the bar and from Chat") { !bar.exists && !leave.exists }
        XCTAssertTrue(stub.askDecisions.isEmpty, "nothing was decided")
    }

    /// Its time on the phone is over, beside a short one that can be answered: only the short one is counted and promised.
    func testACardPastItsTimeSaysSoBesideOneThatWorks() throws {
        stub.setAskCards([card("ask-late", what: "Publish the next version", command: "npm publish --tag next", cut: false, left: -60),
                          card("ask-short", what: "Delete the build folder", command: "rm -r build", cut: false, left: 280)])
        stub.setRelayMessages("uitest-phone", [try sealed(["ask": "ask-short", "kind": "blocked", "tool": "Bash", "what": "Delete the build folder", "command": "rm -r build",
            "reason": "It writes outside this project", "repo": "shop", "worker": "Shop tests", "expiresAt": PhoneRelay.nowMs() + 280_000, "allowable": true])])
        let app = launch(pairing: stub.url)
        let bar = app.id("shell.cards")
        XCTAssertTrue(bar.waitForExistence(timeout: 15), "the button")
        XCTAssertTrue(web(app, "Your time to answer on this").waitForExistence(timeout: 15), "why")
        Thread.sleep(forTimeInterval: 8)
        XCTAssertTrue(bar.label.contains("1 card: Allow or Deny"), bar.label)
        XCTAssertEqual(app.webViews.buttons.matching(NSPredicate(format: "label == %@", "Allow or deny in the app")).count, 1, "the short one only")
        shot("card-late-chat")
        bar.tap()
        XCTAssertTrue(app.buttons["Allow"].firstMatch.waitForExistence(timeout: 15), "the short one's")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == %@", "Allow")).count, 1)
        XCTAssertTrue(app.id(BridgeChatID.askCannot).label.contains("is over"), app.id(BridgeChatID.askCannot).label)
        XCTAssertFalse(app.id(BridgeChatID.askAllow).exists)
        Thread.sleep(forTimeInterval: 1)
        shot("card-late-sheet")
    }

    /// Not paired: nothing that cannot work, the reason and the way out in words, and Leave it.
    func testNotPairedSaysWhereToAnswer() {
        setCard()
        let app = launch()
        let bar = app.id("shell.cards")
        XCTAssertTrue(bar.waitForExistence(timeout: 15), "the button")
        let leave = app.webViews.buttons["Leave it"].firstMatch
        XCTAssertTrue(leave.waitForExistence(timeout: 15), "Leave it on the card in Chat")
        shot("card-unpaired-chat")
        XCTAssertFalse(app.webViews.buttons["Allow or deny in the app"].firstMatch.exists)
        XCTAssertTrue(web(app, "isn't paired").exists, "why, and what to do")
        bar.tap()
        XCTAssertTrue(app.id(BridgeChatID.askCannot).waitForExistence(timeout: 10), "why, and what to do")
        XCTAssertFalse(app.id(BridgeChatID.askAllow).exists, "no Retry that cannot work")
        shot("card-unpaired-sheet")
        app.id(BridgeChatID.askDeny).tap()
        app.buttons["Done"].firstMatch.tap()
        waitFor("gone from the bar and from Chat") { !bar.exists && !leave.exists }
        XCTAssertTrue(stub.askDecisions.isEmpty, "nothing was decided")
    }
}
