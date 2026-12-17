import XCTest
@testable import BridgeChat

/// To-do #1321: a long chat draws only its newest page, so opening it (and a relaunch that reopens it) stays quick.
final class LogWindowTests: XCTestCase {
    func testAShortChatIsDrawnWhole() {
        XCTAssertEqual(LogWindow().start(count: 0), 0)
        XCTAssertEqual(LogWindow().start(count: LogWindow.page), 0)
    }

    func testALongChatDrawsItsNewestPageAndMoreOnRequest() {
        var w = LogWindow()
        XCTAssertEqual(w.start(count: 917), 917 - LogWindow.page, "his iPad's 917 messages: the newest page only")
        w.more()
        XCTAssertEqual(w.start(count: 917), 917 - 2 * LogWindow.page)
        for _ in 0..<10 { w.more() }
        XCTAssertEqual(w.start(count: 917), 0, "never below the first message")
    }

    func testANewMessageKeepsThePageSize() {
        let w = LogWindow()
        XCTAssertEqual(w.start(count: 501) - w.start(count: 500), 1, "the window slides; it does not grow")
    }

    func testRevealDrawsDownToAQuotedOriginal() {
        var w = LogWindow()
        w.reveal(index: 10, count: 917)
        XCTAssertLessThanOrEqual(w.start(count: 917), 10)
        XCTAssertEqual(w.start(count: 917), 5, "a few above it for context")
        let before = w
        w.reveal(index: 900, count: 917)
        XCTAssertEqual(w, before, "an original already drawn changes nothing")
    }

    func testOneRowContextReadsTheTabOnce() {
        XCTAssertTrue(LogRow(tab: .terminal, deskMode: false, terminalIds: []).replyable)
        XCTAssertFalse(LogRow(tab: .terminal, deskMode: true, terminalIds: []).replyable)
        XCTAssertFalse(LogRow(tab: .ask, deskMode: false, terminalIds: []).replyable)
    }
}
