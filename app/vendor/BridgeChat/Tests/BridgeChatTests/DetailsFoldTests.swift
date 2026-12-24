import XCTest
@testable import BridgeChat

/// To-do #2666: the proof in a note or a to-do folds under Details, by the same rule as the board (views/details.mjs).
final class DetailsFoldTests: XCTestCase {
    func testEveryCaseTheBoardIsHeldTo() throws {
        struct Case: Decodable { let text, shown, details: String }
        struct Cases: Decodable { let notes, todos: [Case] }
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let all = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: root.appendingPathComponent("tests/fixtures/parity/details-fold.json")))
        XCTAssertGreaterThan(all.notes.count, 5); XCTAssertGreaterThan(all.todos.count, 3)
        for c in all.notes { XCTAssertEqual(DetailsFold.note(c.text), .init(shown: c.shown, details: c.details), c.text) }
        for c in all.todos { XCTAssertEqual(DetailsFold.todo(c.text), .init(shown: c.shown, details: c.details), c.text) }
    }
}
