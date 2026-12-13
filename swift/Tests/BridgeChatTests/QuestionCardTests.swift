import XCTest
@testable import BridgeChat

/// Question cards (work-ready plan A2): `cards` in the status, never `asks`; an answer goes to the bridge's own address.
private final class QuestionBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _open = true, _code = 200, _urls: [String] = [], _bodies: [String] = []
    let cardsJSON = "[{\"id\":\"q-12345678\",\"kind\":\"question\",\"app\":\"chat\",\"expiresAt\":4102444800000,\"questions\":[{\"question\":\"Which branch?\",\"header\":\"Branch\",\"multiSelect\":false,\"options\":[{\"label\":\"main\",\"description\":\"the default\"},{\"label\":\"release/2.4\"}]}]},{\"id\":\"p-1\",\"kind\":\"plan\",\"plan\":\"# x\"},{\"id\":\"q-bad\",\"kind\":\"question\",\"questions\":\"nope\"}]"
    var code: Int { get { lock.lock(); defer { lock.unlock() }; return _code } set { lock.lock(); _code = newValue; lock.unlock() } }
    var urls: [String] { lock.lock(); defer { lock.unlock() }; return _urls }
    var bodies: [String] { lock.lock(); defer { lock.unlock() }; return _bodies }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let path = req.url?.path ?? ""
        var code = 200, line = "{}"
        lock.lock()
        if path.hasSuffix("/v1/status") {
            line = "{\"terminal\":true,\"recent\":[],\"asks\":[],\"cards\":" + (_open ? cardsJSON : "[]") + "}"
        } else if path.contains("asks/") && req.httpMethod == "POST" {
            _urls.append(req.url?.absoluteString ?? ""); _bodies.append(req.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? "")
            code = _code
            if code == 200 { _open = false }
            line = code == 200 ? "{\"id\":\"q-12345678\",\"status\":\"answered\",\"decision\":null,\"answers\":{\"Which branch?\":\"release/2.4\"}}" : "{\"error\":{\"message\":\"x\"},\"status\":\"answered\"}"
        }
        lock.unlock()
        return (code, AsyncThrowingStream { c in c.yield(line); c.finish() })
    }
}

@MainActor
final class QuestionCardTests: XCTestCase {
    private func make(_ t: QuestionBridge) -> AIWindowModel {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "q-" + UUID().uuidString)!)
        m.monitor.decideRetryDelay = 0
        return m
    }

    func testCardsDecodeOnlyQuestionsAndNeverBecomeAllowCards() async {
        let t = QuestionBridge(), m = make(t)
        await m.monitor.tick()
        XCTAssertTrue(m.monitor.asks.isEmpty, "a question is never an Allow card")
        XCTAssertEqual(m.monitor.questions.map(\.id), ["q-12345678"], "an unknown kind and a broken card are dropped, the good one kept")
        let q = m.monitor.questions[0]
        XCTAssertEqual(q.questions[0].header, "Branch")
        XCTAssertEqual(q.questions[0].options.map(\.label), ["main", "release/2.4"])
        XCTAssertEqual(q.questions[0].options[0].description, "the default")
        XCTAssertTrue(q.answersOnTap)
        XCTAssertTrue(t.urls.isEmpty, "nothing is answered by itself")
    }

    func testAnOlderStatusWithNoCardsDecodes() throws {
        let s = try JSONDecoder().decode(BridgeStatus.self, from: Data("{\"terminal\":true,\"asks\":[]}".utf8))
        XCTAssertEqual(s.cards, [])
    }

    func testAnswerGoesToTheBridgesOwnAddressWithTheLabelsAndClosesTheCard() async {
        let t = QuestionBridge(), m = make(t)
        await m.monitor.tick()
        await m.monitor.answer(m.monitor.questions[0], ["Which branch?": ["release/2.4"]])
        XCTAssertEqual(t.urls, ["https://h.example/claude/v1/" + "asks/q-12345678"], "the bridge's own address, never a decision listener")
        XCTAssertEqual(t.bodies.count, 1)
        let b = try? JSONSerialization.jsonObject(with: Data(t.bodies[0].utf8)) as? [String: Any]
        XCTAssertEqual(b?["answers"] as? [String: String], ["Which branch?": "release/2.4"])
        XCTAssertEqual(b?["byIndex"] as? [String], ["release/2.4"])
        XCTAssertEqual(b?["app"] as? String, "chat")
        XCTAssertTrue(m.monitor.questions.isEmpty)
        XCTAssertNil(m.monitor.questionError)
    }

    func testMultiSelectSendsAList() async {
        let t = QuestionBridge(), m = make(t)
        await m.monitor.tick()
        await m.monitor.answer(m.monitor.questions[0], ["Which branch?": ["main", "release/2.4"]])
        XCTAssertEqual(t.bodies.count, 1)
        XCTAssertTrue(t.bodies[0].contains("[\"main\",\"release"), t.bodies[0])
    }

    /// Code review of batch 2: two questions with the same words are each answered, by index.
    func testSameWordsTwiceAreAnsweredByIndex() async throws {
        let t = QuestionBridge(), m = make(t)
        await m.monitor.tick()
        var card = m.monitor.questions[0]
        card.questions = [card.questions[0], card.questions[0]]
        await m.monitor.answer(card, byIndex: [0: ["main"], 1: ["main", "release/2.4"]])
        let b = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(t.bodies[0].utf8)) as? [String: Any])
        XCTAssertEqual((b["byIndex"] as? [Any])?.count, 2)
        XCTAssertEqual((b["byIndex"] as? [Any])?.first as? String, "main")
        XCTAssertEqual((b["byIndex"] as? [Any])?.last as? [String], ["main", "release/2.4"])
        XCTAssertEqual(b["answers"] as? [String: String], ["Which branch?": "main"], "an older bridge: the first")
    }

    /// Code review of batch 2: the corner counts down Claude's 30-min wait, not the card's 2 h life.
    func testTheCardSaysHowLongClaudeWaits() throws {
        let json = "{\"id\":\"q-1\",\"kind\":\"question\",\"questions\":[],\"createdAt\":1000000,\"expiresAt\":8201000,\"waitUntil\":2681000}"
        let c = try JSONDecoder().decode(QuestionCard.self, from: Data(json.utf8))
        XCTAssertEqual(c.waitWords(now: 1000000 + 120000), "Claude waits 27 min", "26:01 left: rounded up")
        XCTAssertEqual(c.waitWords(now: 2681000 - 30000), "Claude waits 30 s")
        XCTAssertEqual(c.waitWords(now: 2681000 + 1), "Claude went on with a default; an answer still reaches it")
        var older = c; older.waitUntil = nil
        XCTAssertEqual(older.waitWords(now: 1000000), "Claude waits 30 min", "an older bridge: 30 min from createdAt")
        older.createdAt = nil
        XCTAssertNil(older.waitWords(now: 1000000))
    }

    func testAlreadyAnsweredClosesAndAnOlderBridgeSaysSo() async {
        let t = QuestionBridge(), m = make(t)
        t.code = 409
        await m.monitor.tick()
        await m.monitor.answer(m.monitor.questions[0], ["Which branch?": ["main"]])
        XCTAssertTrue(m.monitor.questions.isEmpty, "answered elsewhere: nothing left to answer")
        let t2 = QuestionBridge(), m2 = make(t2)
        t2.code = 400
        await m2.monitor.tick()
        await m2.monitor.answer(m2.monitor.questions[0], ["Which branch?": ["main"]])
        XCTAssertEqual(m2.monitor.questions.count, 1, "the card stays up")
        XCTAssertEqual(m2.monitor.questionError, "This bridge did not take that answer. Answer at the Mac.")
    }
}
