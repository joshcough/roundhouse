import XCTest
@testable import BridgeChat

/// The app's demo mode (DemoBridge): every tab has rows, a message gets a scripted answer, and Allow closes the card.
final class DemoBridgeTests: XCTestCase {
    private func seeded() throws -> StubBridge {
        let stub = StubBridge(); try stub.start()
        DemoBridge.seed(stub, now: Date().timeIntervalSince1970 * 1000)
        return stub
    }
    private func client(_ stub: StubBridge) -> BridgeClient {
        var c = BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "demo"); c.appId = "chat"
        return BridgeClient(config: c)
    }
    private func get(_ stub: StubBridge, _ path: String) async throws -> [String: Any] {
        let (d, _) = try await URLSession.shared.data(from: URL(string: stub.url + path)!)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: d) as? [String: Any])
    }

    func testEveryTabHasRowsAndTheStatusServesTheBoard() async throws {
        let stub = try seeded(); defer { stub.stop() }
        let st = try await get(stub, "/v1/status")
        XCTAssertEqual(st["appBoard"] as? Bool, true)
        XCTAssertEqual((st["asks"] as? [[String: Any]])?.count, 1)
        let agents = try await get(stub, "/v1/agents"), todos = try await get(stub, "/v1/todos")
        let changes = try await get(stub, "/v1/changes"), thread = try await get(stub, "/v1/board/thread")
        XCTAssertEqual((agents["agents"] as? [Any])?.count, 5)
        XCTAssertGreaterThan((todos["todos"] as? [Any])?.count ?? 0, 3)
        XCTAssertGreaterThan((changes["changes"] as? [Any])?.count ?? 0, 3)
        let rows = try XCTUnwrap(thread["rows"] as? [[String: Any]])
        XCTAssertEqual(rows.map { $0["kind"] as? String }, ["note", "msg", "note", "note"], "history in time order")
    }

    func testAMessageGetsAScriptedAnswer() async throws {
        let stub = try seeded(); defer { stub.stop() }
        let before = try await client(stub).inbox(since: 0).last
        _ = try await client(stub).postTerminal("Hello?")
        var got: [String] = []
        for _ in 0..<40 where got.isEmpty {
            try await Task.sleep(for: .milliseconds(100))
            got = try await client(stub).inbox(since: before).notes.map(\.text)
        }
        XCTAssertEqual(got, [DemoBridge.replies[0]])
    }

    func testAllowClosesTheCardAndSaysSo() async throws {
        let stub = try seeded(); defer { stub.stop() }
        let before = try await client(stub).inbox(since: 0).last
        var req = URLRequest(url: URL(string: stub.url + "/v1/asks/demo-ask-1")!)
        req.httpMethod = "POST"; req.httpBody = Data(#"{"decision":"allow"}"#.utf8)
        let (_, resp) = try await URLSession.shared.data(for: req)
        XCTAssertEqual((resp as? HTTPURLResponse)?.statusCode, 200)
        let after = try await get(stub, "/v1/status")
        XCTAssertNil(after["asks"])
        var got: [String] = []
        for _ in 0..<20 where got.isEmpty {
            try await Task.sleep(for: .milliseconds(100))
            got = try await client(stub).inbox(since: before).notes.map(\.text)
        }
        XCTAssertTrue(got.first?.hasPrefix("Allowed") == true, "\(got)")
    }

    func testTheSeedNamesNoRealHostOrPerson() {
        let words = DemoBridge.replies.joined(separator: " ")
        XCTAssertFalse(words.contains(".ts.net"))
        XCTAssertTrue(DemoBridge.card(1, now: 0)["summary"] as? String == "git push origin feature/rate-limit")
    }

    func testStartPrefersItsOwnPortAndFallsBackWhenTaken() throws {
        let squatter = StubBridge()
        let took = (try? squatter.start(port: DemoBridge.preferredPort)) != nil
        defer { squatter.stop() }
        let demo = DemoBridge()
        let url = try demo.start(); defer { demo.stub.stop() }
        XCTAssertTrue(url.hasPrefix("http://127.0.0.1:"))
        if took { XCTAssertNotEqual(demo.stub.port, DemoBridge.preferredPort) }
        XCTAssertEqual(try demo.start(), url, "a second start is the same server")
    }
}
