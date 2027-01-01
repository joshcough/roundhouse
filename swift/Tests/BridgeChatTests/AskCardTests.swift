import XCTest
@testable import BridgeChat

/// A bridge with permission cards: the status answer's `asks`, one card's state, and a POST on the decision listener.
private final class AskBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _open = true, _status = "open", _decideCode = 200, _urls: [String] = [], _bodies: [String] = [], _drops = 0, _kind = "permission"
    private var _decides = true
    /// false: the status names no place for decisions (to-do #3071).
    var decides: Bool { get { lock.lock(); defer { lock.unlock() }; return _decides } set { lock.lock(); _decides = newValue; lock.unlock() } }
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
            line = "{\"terminal\":true,\"recent\":[]," + (_decides ? "\"decideUrl\":\"http://100.1.2.3:8788\"," : "") + "\"asks\":[" + (_open ? card : "") + "]}"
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

    /// To-do #3071: where a card is answered, and each card counted once.
    func testTheCardRoadLeadsToTheOneThatWorks() {
        XCTAssertEqual(CardRoad.of(relay: true, decides: true, paired: true), .paired, "the relay never reaches the listener")
        XCTAssertEqual(CardRoad.of(relay: false, decides: true, paired: true), .direct)
        XCTAssertEqual(CardRoad.of(relay: false, decides: false, paired: true), .paired)
        XCTAssertEqual(CardRoad.of(relay: false, decides: false, paired: false), .none)
        func n(_ road: CardRoad, relay: Bool, _ asks: [String], _ prompts: [String]) -> CardRoad.Waiting {
            road.waiting(relay: relay, asks: asks.map { ask($0) }, prompts: prompts.map { prompt($0) })
        }
        XCTAssertEqual(n(.paired, relay: false, ["a", "b"], ["b", "c"]), .init(here: 3))
        XCTAssertEqual(n(.paired, relay: true, ["old"], ["b"]), .init(here: 1))
        XCTAssertEqual(n(.direct, relay: false, ["a"], ["a"]), .init(here: 1))
        XCTAssertEqual(PermissionCardsView.capsuleWords(1, road: .paired), "1 card: Allow or Deny")
        XCTAssertEqual(PermissionCardsView.capsuleWords(2, road: .none), "2 cards waiting")
        XCTAssertNil(PermissionCardsView.capsuleWords(0, road: .none))
        XCTAssertTrue(AskCard.cannot(device: "iPad").hasPrefix("This iPad isn't paired"))
    }

    private func ask(_ id: String, _ phone: String = "") -> AskCard {
        try! JSONDecoder().decode(AskCard.self, from: Data("{\"id\":\"\(id)\",\"kind\":\"blocked\",\"tool\":\"Bash\",\"summary\":\"ls\"\(phone)}".utf8))
    }
    private func prompt(_ ask: String, allowable: Bool = true) -> PhoneRelay.Prompt {
        PhoneRelay.Prompt(ask: ask, kind: "blocked", tool: "Bash", what: "", command: "ls", reason: "", repo: "", worker: "", expiresAt: 1, allowable: allowable, ph: "h")
    }

    /// To-do #4150: a card cut for the phone, or past its time there, is never counted as one to allow, and says why.
    func testACardThePhoneCannotAllowPromisesNothing() {
        let now = Date(timeIntervalSince1970: 4), cut = ask("a", ",\"phone\":{\"cut\":true,\"until\":5000}"), whole = ask("b", ",\"phone\":{\"cut\":false,\"until\":5000}")
        XCTAssertEqual(cut.limit(now: now), .tooLong)
        XCTAssertNil(whole.limit(now: now)); XCTAssertNil(ask("c").limit(now: now), "an older bridge")
        XCTAssertEqual(whole.limit(now: Date(timeIntervalSince1970: 6)), .timeOver); XCTAssertEqual(cut.limit(now: Date(timeIntervalSince1970: 6)), .timeOver)
        XCTAssertEqual(whole.notHereWords(now: now), AskCard.notHereYet)
        XCTAssertTrue(whole.notHereWords(now: Date(timeIntervalSince1970: 6)).contains("is over. Answer it on the Mac."))
        XCTAssertEqual(AskCard.Limit.tooLong.words(device: "iPhone"), "This is too long to read in full on this iPhone, so it can be allowed on the Mac only.")

        XCTAssertEqual(CardRoad.paired.waiting(relay: true, asks: [cut], prompts: [prompt("a", allowable: false)], now: now), .init(here: 0, mac: 1))
        XCTAssertEqual(CardRoad.paired.waiting(relay: false, asks: [cut, whole], prompts: [], now: now), .init(here: 1, mac: 1))
        XCTAssertEqual(CardRoad.paired.waiting(relay: true, asks: [whole], prompts: [], now: Date(timeIntervalSince1970: 6)), .init(here: 0, mac: 1))
        XCTAssertEqual(CardRoad.direct.waiting(relay: false, asks: [cut], prompts: [], now: now), .init(here: 1), "the bridge's own listener takes it")
        XCTAssertEqual(PermissionCardsView.capsuleWords(0, mac: 1, road: .paired), "1 card for the Mac")
        XCTAssertEqual(PermissionCardsView.capsuleWords(1, mac: 2, road: .paired), "1 card: Allow or Deny")
    }

    /// To-do #4150: Leave it on a card only the relay brought: hidden here, also once the status lists it; nobody is told.
    func testLeavingACardByItsIdHidesItBeforeTheStatusListsIt() async {
        let t = AskBridge(), m = make(t)
        m.monitor.hide(id: "ask-12345678")
        await m.monitor.tick()
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertEqual(m.monitor.putAway, ["ask-12345678"])
        XCTAssertTrue(t.urls.isEmpty)
    }

    /// To-do #3071: with no decision listener Leave it puts the card away here and tells nobody; Allow says why it cannot.
    func testWithNoListenerNothingIsSentAndLeaveItPutsTheCardAway() async {
        let t = AskBridge(), m = make(t)
        t.decides = false
        await m.monitor.tick()
        XCTAssertNil(m.monitor.decideUrl)
        await m.monitor.decide(m.monitor.asks[0], allow: true)
        XCTAssertEqual(m.monitor.askError, AskCard.cannot())
        XCTAssertEqual(m.monitor.asks.count, 1)
        m.monitor.hide(m.monitor.asks[0])
        XCTAssertTrue(m.monitor.asks.isEmpty)
        XCTAssertEqual(m.monitor.putAway, ["ask-12345678"])
        XCTAssertTrue(t.urls.isEmpty)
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
