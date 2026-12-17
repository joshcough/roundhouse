import XCTest
import UIKit
import BridgeChat
import BridgeChatTestSupport

/// To-do #1013 (msg #1112): on the iPhone the chat scrolled badly while Claude worked: a drag jumped back, the screen
/// skipped, sometimes it would not scroll at all. A long chat on the StubBridge, notes and status lines arriving every
/// 0.3 s, and his finger on the log: the list moves with his drag, holds there while he touches it and after, and
/// follows the end only when he is at the bottom and not touching. Positions are a note's on-screen y (points).
final class ChatScrollUITests: XCTestCase {
    var stub = StubBridge()
    private var feeding = false
    private var fed = 0

    override func setUpWithError() throws {
        continueAfterFailure = true
        stub = StubBridge()
        try stub.start()
        stub.setAppBoard()
        let now = Date().timeIntervalSince1970 * 1000
        for i in 1...60 {
            stub.queueNote("Scroll line \(i): Claude reports on the build, a line long enough to wrap on a phone.", at: now - Double(61 - i) * 60_000)
        }
    }
    override func tearDown() { feeding = false; stub.stop() }

    private func launch() -> XCUIApplication {
        UITestSupport.launch(Seed(bridge: stub.url), orientation: .portrait)
    }
    private func composer(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textViews.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Message Claude", "Message")).firstMatch
    }
    private func line(_ app: XCUIApplication, _ n: Int) -> XCUIElement {
        app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Scroll line \(n):")).firstMatch
    }
    private func fresh(_ app: XCUIApplication, _ k: Int) -> XCUIElement {
        app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Fresh note \(k) ")).firstMatch
    }
    private func showChat(_ app: XCUIApplication) {
        if composer(app).waitForExistence(timeout: 5) { return }
        let chat = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Chat")).firstMatch
        if chat.waitForExistence(timeout: 5) { chat.tap() }
        XCTAssertTrue(composer(app).waitForExistence(timeout: 10), "the board's composer")
    }
    private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(s)) }
    private func waitFor(_ what: String, timeout: TimeInterval = 20, _ ok: () -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        while !ok() && Date() < end { pause(0.25) }
        XCTAssertTrue(ok(), what)
    }
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }

    /// Claude at work: a note and a new status line every 0.3 s, from the stub's side (his finger stays down meanwhile).
    private func startFeeding() {
        feeding = true
        func next() {
            guard feeding else { return }
            fed += 1
            stub.queueNote("Fresh note \(fed) arrives while he reads.")
            stub.setWorkerStatus("Building step \(fed)")
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.3, execute: next)
        }
        DispatchQueue.global().async(execute: next)
    }

    /// The board at its end with the 60 notes, and where the log's middle is.
    private func atTheEnd() -> (XCUIApplication, XCUICoordinate) {
        let app = launch()
        XCTAssertTrue(app.id("shell.board").waitForExistence(timeout: 20), "the board shell")
        showChat(app)
        let board = app.id("shell.board")
        waitFor("the chat opens at its end") { line(app, 60).exists && line(app, 60).frame.maxY <= composer(app).frame.minY + 2 && line(app, 60).frame.minY > board.frame.minY }
        let mid = board.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: (composer(app).frame.minY - board.frame.minY) * 0.45))
        return (app, mid)
    }

    /// A slow drag down (older notes come into view) held for `hold` s while notes arrive, then released. Returns the
    /// note's y before, right after the drag, and `settle` s after release.
    private func drag(_ app: XCUIApplication, from mid: XCUICoordinate, by dy: CGFloat, hold: TimeInterval, watch n: Int, settle: TimeInterval) -> (Double, Double, Double) {
        let note = line(app, n)
        let y0 = Double(note.frame.minY)
        mid.press(forDuration: 0.05, thenDragTo: mid.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: 300, thenHoldForDuration: hold)
        let y1 = Double(note.frame.minY)
        pause(settle)
        let y2 = Double(note.frame.minY)
        return (y0, y1, y2)
    }

    /// A drag up from the end, held through two polls of new notes: the list moved with the finger and stays there
    /// (a programmatic scroll to the end during or after it was the bug), then a second drag still moves it.
    func testADragHoldsItsPlaceWhileNotesArrive() {
        let (app, mid) = atTheEnd()
        startFeeding()
        let (a0, a1, a2) = drag(app, from: mid, by: 260, hold: 4, watch: 55, settle: 4)
        print("SCROLL-PROOF long drag: line 55 y before \(a0), after the held drag \(a1), 4 s later \(a2) (moved \(a1 - a0), then \(a2 - a1))")
        shot("chat-scroll-1-long-drag")
        XCTAssertGreaterThan(a1 - a0, 150, "the drag moved the list down (older notes in view)")
        XCTAssertLessThan(abs(a2 - a1), 8, "the list held its place after the drag while notes arrived")

        let (b0, b1, b2) = drag(app, from: mid, by: 200, hold: 1, watch: 52, settle: 4)
        print("SCROLL-PROOF second drag: line 52 y before \(b0), after \(b1), 4 s later \(b2) (moved \(b1 - b0), then \(b2 - b1))")
        XCTAssertGreaterThan(b1 - b0, 120, "a second drag moved the list too")
        XCTAssertLessThan(abs(b2 - b1), 8, "and it held")
        feeding = false
    }

    /// To-do #1257: "sometimes I grab with my thumb to pull down or push up and nothing happens". A long chat of rich
    /// notes (lists, code, links: a second's redraw of the board is real work), notes arriving, and quick thumb drags that
    /// each start on one of Claude's notes: every drag moves the list. Each note carried touch listeners the page had to
    /// answer before the scroll could start, so a drag that landed while the page was busy did nothing. A Mac's simulator
    /// is too fast to catch that (this passed before the fix too: board/tools/shots.mjs --scroll is the failing proof);
    /// it stays as the regression check that a drag on a note always scrolls.
    func testEveryQuickDragOnANoteMovesTheListWhileTheBoardIsBusy() {
        let now = Date().timeIntervalSince1970 * 1000
        for i in 1...240 {
            stub.queueNote("Busy line \(i): **Claude** reports with `code`, a [link](https://example.org) and\n- a list item\n- another one long enough to wrap on a phone screen", at: now - 62 * 60_000 - Double(241 - i) * 1000) // older than the 60 Scroll lines
        }
        let (app, mid) = atTheEnd()
        startFeeding()
        var stuck: [String] = []
        for k in 0..<10 {
            let note = line(app, 60) // the newest Scroll line: its y moves by what the list moved
            let y0 = Double(note.frame.minY)
            let dy: CGFloat = k % 3 == 2 ? -110 : 160 // mostly older notes into view, now and then back
            mid.press(forDuration: 0.02, thenDragTo: mid.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: 900, thenHoldForDuration: 0.05)
            let y1 = Double(note.frame.minY)
            print("SCROLL-PROOF quick drag \(k + 1) by \(Int(dy)): line 60 y \(y0) -> \(y1) (moved \(y1 - y0))")
            if abs(y1 - y0) < 40 { stuck.append("drag \(k + 1): moved \(Int(y1 - y0)) pt") }
            pause(Double(k % 4) * 0.23) // drags land at different points of the board's 1 s redraw
        }
        shot("chat-scroll-3-quick-drags")
        XCTAssertTrue(stuck.isEmpty, "every quick drag on a note moved the list; these did not: \(stuck)")
        feeding = false
    }

    /// To-do #1257: the long press moved off the notes' own touch listeners (passive ones on the page now); it still
    /// opens a note's reactions in the app's web view.
    func testALongPressOnANoteStillOpensItsReactions() {
        let (app, _) = atTheEnd()
        let reactions = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Reactions")).firstMatch
        XCTAssertFalse(reactions.exists, "no reactions bar before the press")
        line(app, 59).press(forDuration: 0.9)
        XCTAssertTrue(reactions.waitForExistence(timeout: 5), "a long press on a note opened its reactions")
        shot("chat-scroll-4-long-press")
    }

    /// A short drag from the end (under the 40 px "at the bottom" margin), held while notes arrive: nothing scrolls the log
    /// under his finger. Released, he is at the bottom again, so the log follows the end.
    func testAShortDragFromTheEndIsNotPulledBackWhileTouching() {
        let (app, mid) = atTheEnd()
        startFeeding()
        let note = line(app, 58)
        let y0 = Double(note.frame.minY)
        var during: [Double] = []
        // one short drag held through two polls (every 3 s) that bring new notes, then a tap-length touch
        mid.press(forDuration: 0.05, thenDragTo: mid.withOffset(CGVector(dx: 0, dy: 20)), withVelocity: 100, thenHoldForDuration: 7)
        during.append(Double(note.frame.minY))
        print("SCROLL-PROOF short drag: line 58 y before \(y0), right after the 7 s held drag \(during)")
        shot("chat-scroll-2-short-drag")
        // pulled back to the end while he touched = the notes that came in pushed line 58 UP, above where it started
        for y in during { XCTAssertGreaterThan(y, y0 - 4, "a held drag from the end was not pulled back to the end under his finger") }
        // released at the bottom: it follows the end again
        let k = fed
        waitFor("released at the bottom, the log follows the end") { let f = fresh(app, k); return f.exists && f.frame.maxY <= composer(app).frame.minY + 2 }
        feeding = false
    }
}
