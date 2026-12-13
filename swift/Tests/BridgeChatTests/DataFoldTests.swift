import XCTest
@testable import BridgeChat

/// A JSON object in a message is folded as data; prose with braces is left alone; a quote never shows raw JSON.
final class DataFoldTests: XCTestCase {
    let real = #"{"id":"aeb25e715244d8ef1","state":"stopped","stateBy":"auto","ended":"parent finished","parent":"ab815adbffc86099c","lastAt":1797049670169} (prompt, ask, quietAt: absent). Context: its parent..."#

    func testRealPeerMessageFoldsDataThenWords() {
        let segs = DataFold.segments(real)
        XCTAssertEqual(segs.count, 2)
        guard case .data(let summary, let pretty) = segs[0] else { return XCTFail("data first") }
        XCTAssertEqual(summary, "data: id, state, stateBy\u{2026}")
        XCTAssertTrue(pretty.hasPrefix("{\n  \"id\": \"aeb25e715244d8ef1\",\n  \"state\": \"stopped\""), pretty)
        XCTAssertEqual(segs[1], .words(" (prompt, ask, quietAt: absent). Context: its parent..."))
    }

    func testWholeBodyAndDataBetweenWords() {
        XCTAssertEqual(DataFold.segments(#"{"a":1}"#), [.data(summary: "data: a", pretty: "{\n  \"a\": 1\n}")])
        XCTAssertEqual(DataFold.segments(#"see {"a":1} and {"b":2} ok"#).count, 5)
    }

    func testProseWithBracesIsLeftAlone() {
        for s in ["use {x} here", "see [1] and {not json: yes} and {}", "plain"] {
            XCTAssertEqual(DataFold.segments(s), [.words(s)], s)
        }
    }

    func testQuoteNeverShowsRawJSON() {
        XCTAssertEqual(DataFold.quoteText(real), "(data) (prompt, ask, quietAt: absent). Context: its parent...")
        XCTAssertEqual(DataFold.quoteText(#"{"id":"aeb25e715244d8ef1","state":"sto"#), "(data)")
        XCTAssertEqual(DataFold.quoteText("use {x} here"), "use {x} here")
        XCTAssertEqual(ReplyRef.snippet(real), "(data) (prompt, ask, quietAt: absent). Context: its parent...")
    }
}
