import XCTest
import BridgeChat
import BridgeChatTestSupport

/// Story #527 AC5: the message box that shows formatting, in the app's own web view with the system's keyboard: a word it
/// corrects, two spaces, a paste, the bar's Undo, the scripted dictation (no microphone), Send, and a draft that outlives
/// the app. What was typed is read from what Send sends (the exact Markdown); the box's own value reads as it looks.
/// A simulator that once saw a hardware key puts its keyboard away while a test types ("failed to scroll to visible"):
/// `xcrun simctl spawn <udid> defaults write com.apple.keyboard.preferences AutomaticMinimizationEnabled -bool NO`.
final class MessageBoxUITests: XCTestCase {
    private var stub = StubBridge()
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
    }
    override func tearDown() { stub.stop() }

    private var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private var box: XCUIElement { app.webViews.textViews.matching(NSPredicate(format: "label == %@", "Message")).firstMatch }
    private var text: String { box.value as? String ?? "" }
    private var send: XCUIElement { app.webViews.buttons["Send"].firstMatch }
    private var keyboard: XCUIElement { app.keyboards.firstMatch }

    private func shot(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["SHOT_DIR"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(dir)/\(wide ? "ipad" : "phone")-\(name).png"))
    }
    private func pause(_ s: TimeInterval = 0.6) { Thread.sleep(forTimeInterval: s) }
    private func waitFor(_ what: String, timeout: TimeInterval = 15, _ ok: @escaping () -> Bool) {
        expectation(for: NSPredicate { _, _ in ok() }, evaluatedWith: nil)
        waitForExpectations(timeout: timeout) { e in if e != nil { XCTFail("\(what); the box: \(self.text.debugDescription)") } }
    }

    private func open(keepState: Bool = false, dictation: [String: Any]? = nil) {
        // the board's text at Extra large; nothing says which message box: this is the one it starts with
        let seed = Seed(defaults: keepState ? [:] : ["boardDevicePrefs": ["textSize": "extraLarge"], "dictationUseMac": false], bridge: stub.url, keepState: keepState, fakeDictation: dictation)
        app = UITestSupport.launch(seed, orientation: wide ? .landscapeLeft : .portrait)
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20))
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        waitFor("the page drew", timeout: 30) { self.box.exists || chat.exists }
        if !box.waitForExistence(timeout: 3) { chat.tap() }
        XCTAssertTrue(box.waitForExistence(timeout: 10), "the message box")
    }
    private func focus() {
        box.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8), "the keyboard came up")
        let go = app.buttons["Continue"]   // the keyboard's own first-time tip
        if go.exists { go.tap() }
        pause(1)
    }
    /// Taps the keys on the screen, which is what the keyboard corrects.
    private func keys(_ s: String) {
        for c in s {
            let k = app.keyboards.keys
            let names = c == " " ? ["space"] : [String(c), String(c).uppercased()]
            if let hit = names.map({ k[$0] }).first(where: { $0.exists }) { hit.tap() }
            else if c == "\n" { app.keyboards.buttons.matching(NSPredicate(format: "label ==[c] %@", "return")).firstMatch.tap() }
            else { box.typeText(String(c)) }
        }
        pause()
    }
    /// Undo or Redo: the bar over an iPad's keyboard. An iPhone has none (a shake or three fingers, which a test cannot make).
    private func undo(_ again: Bool = false) {
        let b = app.buttons.matching(NSPredicate(format: "label ==[c] %@", again ? "redo" : "undo")).firstMatch
        XCTAssertTrue(b.waitForExistence(timeout: 5) && b.isEnabled, "\(again ? "Redo" : "Undo") can be tapped; the box: \(text.debugDescription)")
        b.tap()
        pause()
    }
    /// The menu over the text (Select All, Cut, Paste).
    private func menu(_ item: String) {
        if !app.menuItems[item].exists { box.press(forDuration: 0.8); pause() }
        if !app.menuItems[item].exists { box.tap() }
        XCTAssertTrue(app.menuItems[item].waitForExistence(timeout: 5), "\(item) in the menu: \(app.menuItems.allElementsBoundByIndex.map(\.label))")
        app.menuItems[item].tap(); pause()
    }
    private func paste() {
        if wide { app.buttons.matching(NSPredicate(format: "label == %@", "Paste")).firstMatch.tap() } else { menu("Paste") }
        pause(1)
    }
    /// Everything in the box, to this simulator's own clipboard, and the box emptied.
    private func cutAll() { menu("Select All"); menu("Cut") }

    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").map { r in
            ((try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any])?["text"] as? String ?? r.body
        }
    }
    private func assertSends(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        let n = sent.count
        send.tap()
        waitFor("Send reached the bridge") { self.sent.count > n }
        XCTAssertEqual(sent.last, words, file: file, line: line)
        XCTAssertEqual(text.trimmingCharacters(in: .newlines), "", "the box is empty after a send", file: file, line: line)
    }
    /// The box and Send are over the keyboard, whole, and the page did not move (Send only up and down, with the box).
    private func assertInView(_ x: CGFloat, file: StaticString = #filePath, line: UInt = #line) {
        let top = keyboard.frame.minY + 1, window = app.windows.firstMatch.frame
        XCTAssertLessThanOrEqual(box.frame.maxY, top, "the box is above the keyboard", file: file, line: line)
        XCTAssertLessThanOrEqual(send.frame.maxY, top, "Send is above the keyboard", file: file, line: line)
        XCTAssertGreaterThanOrEqual(box.frame.minY, window.minY, "the box's top is on the screen", file: file, line: line)
        XCTAssertEqual(send.frame.maxX, x, accuracy: 2, "the page did not move sideways", file: file, line: line)
    }

    func testTheKeyboardCorrectsWordsAndTheMarkdownIsSent() {
        open(); focus()
        let x = send.frame.maxX
        keys("teh cat  adn dog\n")
        box.typeText("**bold** and `code`, then ")
        keys("adn \n")   // (a capital: typeText leaves the keyboard's Shift on, in a plain text box too)
        box.typeText("- ")
        keys("teh one\ntwo")
        shot("typed"); assertInView(x)
        assertSends("The cat. And dog\n**bold** and `code`, then And \n- The one\n- Two")
        keys("teh next")   // the keyboard stays, and he types on
        shot("after-send")
        assertSends("The next")   // corrected, with its capital: the keyboard knows the box was emptied
    }

    func testCodeStaysAsTyped() {
        open(); focus()
        keys("see\n"); box.typeText("```"); keys("\n")
        keys("teh = 'a' -- b\nadn ")   // the keyboard's capitals stay: the page cannot turn them off for one line
        shot("code")
        assertSends("See\n```\nTeh = 'a' -- b\nAdn \n```")
    }

    func testAPasteAndUndo() {
        open(); focus()
        let x = send.frame.maxX, output = "$ ls -l\ntotal 8\n  -rw a.txt"
        box.typeText(output); cutAll()
        XCTAssertEqual(text.trimmingCharacters(in: .newlines), "", "cut")
        paste()
        XCTAssertEqual(text, output, "pasted with its lines and spaces")
        shot("pasted")
        let make = app.webViews.buttons["Make it a code block"].firstMatch
        XCTAssertTrue(make.waitForExistence(timeout: 3), "the offer")
        XCTAssertGreaterThanOrEqual(make.frame.height, 44)
        make.tap(); pause(1)
        shot("pasted-code"); assertInView(x)
        guard wide else { return assertSends("```\n\(output)\n```") }
        undo(); undo()
        XCTAssertEqual(text.trimmingCharacters(in: .newlines), "", "two undos: no block, no paste")
        undo(true); undo(true)
        keys("done")
        assertSends("```\n\(output)\n```\nDone")
    }

    func testUndoTakesBackEveryStep() throws {
        if !wide { throw XCTSkip("no Undo on an iPhone's keyboard; the box's code is the same") }
        open(); focus()
        keys("one "); box.typeText("**two**"); pause(); keys(" x\nmore"); pause(1)
        for _ in 0..<5 { undo() }   // "more", the Return, " x", the look of the two stars, the rest
        XCTAssertEqual(text.trimmingCharacters(in: .newlines), "", "Undo reaches the start")
        for _ in 0..<5 { undo(true) }
        assertSends("One **two** x\nMore")
    }

    func testALongMessageKeepsTheCaretAboveTheKeyboard() {
        open(); focus()
        let x = send.frame.maxX
        for i in 1...12 { box.typeText("line \(i) of a long one"); keys("\n") }
        keys("lastword")
        shot("long"); assertInView(x)
        let last = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "lastword")).firstMatch
        XCTAssertTrue(last.exists)
        XCTAssertTrue(last.frame.maxY <= box.frame.maxY && last.frame.minY >= box.frame.minY, "the line he is on shows: \(last.frame) in \(box.frame)")
    }

    func testDictationThenTyping() {
        open(dictation: ["partials": ["please check", "please check the build", "please check the build and send me the log"], "every": 0.5, "seconds": 3])
        app.webViews.switches["Speak"].firstMatch.tap()
        waitFor("the words in the box") { self.text.lowercased().contains("send me the log") }
        shot("dictating")
        let stop = app.webViews.switches["Stop"].firstMatch
        if stop.exists { stop.tap() }
        waitFor("it stopped") { !stop.exists }
        pause(2)
        let said = text
        focus()
        box.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.9)).tap(); pause(1)   // after the last word
        box.typeText(" **now**")
        shot("dictated-typed")
        assertSends(said + " **now**")
    }

    func testATapAtTheLinesEndWritesOnAfterTheMark() {
        open(); focus()
        box.typeText("run `npm test`")
        box.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).tap(); pause(1)
        box.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap(); pause(1)
        box.typeText(" now")
        assertSends("run `npm test` now")
    }

    func testTheDraftOutlivesTheApp() {
        open(); focus()
        box.typeText("half a **thought**\n- item")
        pause(3)
        app.terminate()
        open(keepState: true)
        waitFor("the draft is back") { self.text.contains("half a") }
        shot("draft")
        focus()
        assertSends("half a **thought**\n- item")
    }
}
