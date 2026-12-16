import XCTest
import SwiftUI
@testable import BridgeChat

/// The chat sticks to its end unless he scrolled up (#1483, #1484).
final class ChatFollowTests: XCTestCase {
    func testContentGrowingWhileFollowingScrolls() {
        var f = ChatFollow()
        XCTAssertTrue(f.shouldFollow(), "a new note follows the end")
        // The grown log reads "not at the end" before the scroll catches up: that is not him scrolling away.
        f.scrolled(fromY: 900, toY: 900, atEnd: false)
        XCTAssertTrue(f.shouldFollow())
        XCTAssertFalse(f.showsLatest)
    }

    func testDraggingUpLetsGo() {
        var f = ChatFollow()
        _ = f.phase(user: true)
        f.scrolled(fromY: 900, toY: 700, atEnd: false)
        XCTAssertFalse(f.shouldFollow(), "no scroll while he reads")
        XCTAssertTrue(f.showsLatest, "Latest shows")
        XCTAssertFalse(f.phase(user: false), "the fling ending does not scroll him back")
        XCTAssertFalse(f.shouldFollow(), "a note arriving later does not scroll either")
        XCTAssertTrue(f.showsLatest)
    }

    func testNoScrollMidDragEvenWhenFollowing() {
        var f = ChatFollow()
        _ = f.phase(user: true)
        f.scrolled(fromY: 900, toY: 905, atEnd: true)
        XCTAssertFalse(f.shouldFollow(), "a scroll during his drag would fight his finger")
        XCTAssertTrue(f.phase(user: false), "catches up once he lets go at the end")
        XCTAssertTrue(f.shouldFollow())
    }

    func testReturningToTheEndFollowsAgain() {
        var f = ChatFollow()
        _ = f.phase(user: true)
        f.scrolled(fromY: 900, toY: 500, atEnd: false)
        XCTAssertTrue(f.showsLatest)
        f.scrolled(fromY: 500, toY: 900, atEnd: true)
        _ = f.phase(user: false)
        XCTAssertFalse(f.showsLatest)
        XCTAssertTrue(f.shouldFollow())
    }

    func testLatestTakesHold() {
        var f = ChatFollow()
        _ = f.phase(user: true); f.scrolled(fromY: 900, toY: 500, atEnd: false); _ = f.phase(user: false)
        f.reset()
        XCTAssertFalse(f.showsLatest)
        XCTAssertTrue(f.shouldFollow())
    }

    func testBecomingActiveLandsAtTheEnd() {
        var f = ChatFollow()
        _ = f.phase(user: true); f.scrolled(fromY: 900, toY: 500, atEnd: false)
        // Left the app mid-fling; on the way back the keyboard and the notes that came in the background re-lay the log out.
        f.reset()
        XCTAssertFalse(f.showsLatest)
        f.scrolled(fromY: 500, toY: 480, atEnd: false)   // geometry moving with no finger on it
        XCTAssertTrue(f.shouldFollow(), "every layout pass after resume follows the end")
        XCTAssertGreaterThan(ChatFollowResume.passes.count, 1, "one early scroll landed a little up (#1484)")
        XCTAssertGreaterThanOrEqual(ChatFollowResume.passes.last ?? 0, 0.5)
    }

    func testQuoteJumpHoldsBackUntilHeReturns() {
        var f = ChatFollow()
        f.jumpedBack()
        f.reachedEnd()   // the animated jump passes near the end on its way up
        XCTAssertTrue(f.showsLatest)
        XCTAssertFalse(f.shouldFollow())
        _ = f.phase(user: true); f.scrolled(fromY: 500, toY: 900, atEnd: true)
        XCTAssertFalse(f.showsLatest)
    }

    func testIOS17DragFallback() {
        var f = ChatFollow()
        f.dragged(downBy: 3)
        XCTAssertTrue(f.shouldFollow(), "a tiny wobble is not a scroll")
        f.dragged(downBy: 40)
        XCTAssertTrue(f.showsLatest)
        f.reachedEnd()
        XCTAssertFalse(f.showsLatest)
    }

    /// An empty chat opens at its top in every style, so a tall greeting at Huge text is never cut under the session row.
    func testAnEmptyChatOpensAtItsTop() {
        XCTAssertTrue(ChatAnchor.top(empty: true))
        XCTAssertFalse(ChatAnchor.top(empty: false))
    }

    /// Opening, a keyboard or a text size change re-scrolls; in an empty chat it goes to the top, never past the greeting.
    func testAnEmptyChatFollowsItsTopNotItsEnd() {
        XCTAssertEqual(ChatAnchor.target(empty: true), ChatAnchor.topId)
        XCTAssertEqual(ChatAnchor.edge(empty: true), .top)
        XCTAssertEqual(ChatAnchor.target(empty: false), ChatAnchor.endId)
        XCTAssertEqual(ChatAnchor.edge(empty: false), .bottom)
    }
}
