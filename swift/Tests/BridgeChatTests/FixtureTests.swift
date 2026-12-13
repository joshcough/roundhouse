import XCTest
@testable import BridgeChat

final class FixtureTests: XCTestCase {
    private func tmp() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent("fixture-\(UUID().uuidString)") }

    func testChatFixtureRoundTripsThroughTheStore() throws {
        let dir = tmp()
        try ChatStore.writeFixture([ChatMessage(id: "a", role: .user, text: "hi"), ChatMessage(id: "b", role: .assistant, text: "yo")],
                                   sessionKey: "k", directory: dir)
        let store = ChatStore(directory: dir, sessionKey: "k")
        XCTAssertEqual(store.messages.map(\.text), ["hi", "yo"])
        XCTAssertNil(store.pending)
    }

    func testDeskFixtureRoundTripsThroughTheStore() throws {
        let dir = tmp()
        try DeskStore.writeFixture(rows: [DeskRow(kind: "msg", id: 1, t: 5, text: "x")], last: 5, sessionKey: "k", directory: dir)
        let store = DeskStore(directory: dir, sessionKey: "k")
        XCTAssertEqual(store.rows.map(\.text), ["x"])
        XCTAssertEqual(store.last, 5)
    }

    func testMessageIdentifierFormat() {
        XCTAssertEqual(BridgeChatID.message(39), "ai.message.39")
    }
}
