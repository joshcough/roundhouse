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

    /// The Work tab's headline in the demo ("Now · 3 agents", as the web board says for the same rows): the stub serves
    /// the bridge's counts (to-do #799: with none the app counted every row kind itself, "Agents 3 / Jobs 0").
    func testTheDemoServesTheWorkCounts() async throws {
        let stub = try seeded(); defer { stub.stop() }
        for path in ["/v1/agents", "/v1/agents?finished=1"] {
            let page = try await get(stub, path)
            let counts = try XCTUnwrap(page["counts"] as? [String: Any], path)
            XCTAssertEqual(counts["finished"] as? Int, 2); XCTAssertEqual(counts["finishedAll"] as? Int, 2)
            XCTAssertEqual(try XCTUnwrap(counts["now"] as? [String: Int]),
                           ["agents": 3, "queued": 0, "needsYou": 0, "jobsOwn": 0, "jobsUnder": 0, "services": 0, "servicesDown": 0])
        }
    }

    /// tests/fixtures/parity/agent-counts.json: the bridge's agentsCounts is held to the same numbers
    /// (tests/agents-counts-parity.test.mjs), so the stub and the bridge count alike.
    func testTheStubCountsLikeTheBridge() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let f = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("tests/fixtures/parity/agent-counts.json"))) as? [String: Any])
        let rows = try XCTUnwrap(f["rows"] as? [[String: Any]]), want = try XCTUnwrap(f["counts"] as? [String: Any])
        var got = StubBridge.agentCounts(rows, archived: try XCTUnwrap(f["archived"] as? Int), now: try XCTUnwrap(f["now"] as? Double))
        XCTAssertNotNil(got.removeValue(forKey: "finishedToday"))
        XCTAssertEqual(got as NSDictionary, want as NSDictionary)
        XCTAssertGreaterThan(rows.count, 15)
    }

    func testFinishedTodayCountsTopLevelAgentsSinceMidnight() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let now = 1_796_310_000_000.0, h = 3_600_000.0   // 13:40 UTC
        let done: (String, Double, [String: Any]) -> [String: Any] = { id, at, more in ["id": id, "state": "done", "finishedAt": at].merging(more) { $1 } }
        let rows = [done("a", now - h, [:]), done("b", now - 20 * h, [:]), done("c", now - h, ["parent": "a"]), done("d", now - h, ["worker": "job"])]
        XCTAssertEqual(StubBridge.agentCounts(rows, now: now, calendar: cal)["finishedToday"] as? Int, 1)
    }

    /// The apps that vendor this file are sold in a store: their release checks scan every string for product and
    /// company names (to-do #804: one such check had to exempt replies[0]).
    func testTheRepliesNameNoProductOrCompany() {
        let words = (DemoBridge.replies + [DemoBridge.card(1, now: 0)["what"] as? String ?? ""]).joined(separator: " ").lowercased()
        for name in ["claude", "anthropic", "openai", "chatgpt", "codex", "copilot", "gemini", "cursor"] {
            XCTAssertFalse(words.contains(name), name)
        }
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
