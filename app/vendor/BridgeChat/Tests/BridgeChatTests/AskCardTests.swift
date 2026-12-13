import XCTest
@testable import BridgeChat

/// A bridge with permission cards: the status answer's `asks`, one card's state, and a POST on the decision listener.
private final class AskBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _open = true, _status = "open", _decideCode = 200, _urls: [String] = [], _bodies: [String] = [], _drops = 0, _kind = "permission"
    /// The next N decision POSTs fail on the network (the Mac's listener unreachable).
    var drops: Int { get { lock.lock(); defer { lock.unlock() }; return _drops } set { lock.lock(); _drops = newValue; lock.unlock() } }
    var kind: String { get { lock.lock(); defer { lock.unlock() }; return _kind } set { lock.lock(); _kind = newValue; lock.unlock() } }
    var open: Bool { get { lock.lock(); defer { lock.unlock() }; return _open } set { lock.lock(); _open = newValue; lock.unlock() } }
    var status: String { get { lock.lock(); defer { lock.unlock() }; return _status } set { lock.lock(); _status = newValue; lock.unlock() } }
    var decideCode: Int { get { lock.lock(); defer { lock.unlock() }; return _decideCode } set { lock.lock(); _decideCode = newValue; lock.unlock() } }
    var urls: [String] { lock.lock(); defer { lock.unlock() }; return _urls }
    var bodies: [String] { lock.lock(); defer { lock.unlock() }; return _bodies }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let path = req.url?.path ?? "", full = req.url?.absoluteString ?? ""
        var code = 200, line = "{}"
        lock.lock()
        if path.hasSuffix("/v1/status") {
            let card = "{\"id\":\"ask-12345678\",\"kind\":\"\(_kind)\",\"tool\":\"Bash\",\"summary\":\"git push origin main\",\"repo\":\"proj\",\"expiresAt\":4102444800000}"
            line = "{\"terminal\":true,\"recent\":[],\"decideUrl\":\"http://100.1.2.3:8788\",\"asks\":[" + (_open ? card : "") + "]}"
        } else if path.contains("asks/") && req.httpMethod == "POST" {
            _urls.append(full); _bodies.append(req.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? "")
            if _drops > 0 { _drops -= 1; lock.unlock(); throw URLError(.cannotConnectToHost) }
            code = _decideCode
            if code == 200 { _status = _bodies.last!.contains("\"allow\"") ? "allowed" : "denied"; _open = false }
            line = "{\"status\":\"\(_status)\",\"decision\":null}"
        } else if path.contains("asks/") {
            line = "{\"status\":\"\(_status)\",\"decision\":null}"
        }
        lock.unlock()
        return (code, AsyncThrowingStream { c in c.yield(line); c.finish() })
    }
}

@MainActor
final class AskCardTests: XCTestCase {
    private func make(_ t: AskBridge) -> AIWindowModel {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                             defaults: UserDefaults(suiteName: "ask-" + UUID().uuidString)!)
    }

    func testStatusShowsTheCardAndNothingIsDecidedByItself() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        XCTAssertEqual(m.monitor.asks.map(\.tool), ["Bash"])
        XCTAssertEqual(m.monitor.asks.first?.summary, "git push origin main")
        XCTAssertTrue(t.urls.isEmpty, "a card never decides itself")
    }

    func testAllowPostsToTheDecisionListenerAndCollapsesToOneLine() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertEqual(t.urls, ["http://100.1.2.3:8788/v1/asks/ask-12345678"], "the bridge's decision address, not the proxy")
        XCTAssertEqual(t.bodies, ["{\"app\":\"chat\",\"decision\":\"allow\"}"])
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertEqual(m.monitor.askResults.map(\.text), ["Allowed: Bash git push origin main"])
    }

    func testDenyPostsDeny() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        await m.monitor.decide(m.monitor.asks[0], allow: false)
        XCTAssertTrue(t.bodies[0].contains("\"deny\""))
        XCTAssertEqual(m.monitor.askResults.first?.text, "Denied: Bash git push origin main")
    }

    func testCardGoneFromStatusBecomesItsResult() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        t.open = false; t.status = "expired"       // nobody answered, or the Mac took it
        await m.monitor.tick()
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertEqual(m.monitor.askResults.first?.text, "Expired: Bash git push origin main")
        XCTAssertTrue(t.urls.isEmpty)
    }

    func testLateDecisionIs409AndShowsTheRealOutcome() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        t.decideCode = 409; t.status = "expired"
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertEqual(m.monitor.askResults.first?.text, "Expired: Bash git push origin main")
    }

    // #1316/#1317/#1321: a blocked card whose asker had finished could be neither allowed nor left.

    func testLeaveItClosesTheCardHereEvenWhenTheMacCannotBeReachedAndItStaysClosed() async {
        let t = AskBridge(), m = make(t)
        m.monitor.decideRetryDelay = 0
        t.kind = "blocked"
        await m.monitor.tick()
        t.drops = 2
        await m.monitor.decide(m.monitor.asks[0], allow: false)
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertNil(m.monitor.askError)
        XCTAssertEqual(m.monitor.askResults.first?.text, "Left blocked: Bash git push origin main")
        await m.monitor.tick()                      // the bridge never heard it and still lists the card
        XCTAssertTrue(m.monitor.asks.isEmpty, "a card left here does not come back")
        t.open = false; await m.monitor.tick()      // the bridge closed it (expired): the local note goes too
        t.open = true; await m.monitor.tick()
        XCTAssertEqual(m.monitor.asks.count, 1, "the hidden list holds only cards the bridge still lists")
    }

    func testAllowOnACardWhoseAskerFinishedClosesIt() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        t.decideCode = 409; t.status = "gone"
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertNil(m.monitor.askError)
        XCTAssertEqual(m.monitor.askResults.first?.text, "Already finished: Bash git push origin main")
        await m.monitor.tick()
        XCTAssertTrue(m.monitor.asks.isEmpty, "stays closed even if a stale status lists it once more")
    }

    func testAllowOnACardTheBridgeNoLongerHasClosesIt() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        t.decideCode = 404
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertNil(m.monitor.askError)
        XCTAssertEqual(m.monitor.askResults.first?.text, "Already finished: Bash git push origin main")
    }

    func testAllowRetriesOnceWhenTheNetworkDropsIt() async {
        let t = AskBridge(), m = make(t)
        m.monitor.decideRetryDelay = 0
        await m.monitor.tick()
        t.drops = 1
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertEqual(t.urls.count, 2)
        XCTAssertEqual(m.monitor.askResults.first?.text, "Allowed: Bash git push origin main")
        t.open = true; t.status = "open"; t.drops = 2
        await m.monitor.tick()
        let card = try! JSONDecoder().decode(AskCard.self, from: Data("{\"id\":\"ask-other-1\",\"kind\":\"permission\",\"tool\":\"Bash\",\"summary\":\"x\",\"expiresAt\":4102444800000}".utf8))
        await m.monitor.decide(card, allow: true)
        XCTAssertNotNil(m.monitor.askError, "two drops: say so, keep Allow possible")
    }

    func testRefusedDecisionKeepsTheCardOpen() async {
        let t = AskBridge(), m = make(t)
        await m.monitor.tick()
        t.decideCode = 403
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertEqual(m.monitor.asks.count, 1)
        XCTAssertNotNil(m.monitor.askError)
        XCTAssertTrue(m.monitor.askResults.isEmpty)
    }

    func testAWorkerCardsHeadlineNamesTheWorkerByItsLabel() throws {
        let j = #"{"id":"ask-87654321","kind":"permission","tool":"Bash","summary":"ls","repo":"proj","agent_type":"general-purpose","worker":"Fix the build"}"#
        let w = try JSONDecoder().decode(AskCard.self, from: Data(j.utf8))
        XCTAssertEqual(w.headline, "Claude wants to run: Bash in proj (worker \"Fix the build\")")
        var m = w; m.worker = nil
        XCTAssertEqual(m.headline, "Claude wants to run: Bash in proj (general-purpose)", "an older bridge: the agent type, as before")
        m.agent_type = nil; m.kind = "blocked"
        XCTAssertEqual(m.headline, "Auto mode blocked: Bash in proj")
    }
}
