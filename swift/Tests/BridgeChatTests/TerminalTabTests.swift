import XCTest
@testable import BridgeChat

private func fixture(_ name: String) -> JSONValue {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    let data = try! Data(contentsOf: root.appendingPathComponent("tests/fixtures/parity/\(name)"))
    return try! JSONDecoder().decode(JSONValue.self, from: data)
}

private func statusNow(_ v: JSONValue?) -> StatusNow? {
    guard let v, v.object != nil else { return nil }
    return StatusNow(text: v["text"]?.string ?? "", t: v["t"]?.double)
}

private func decode<T: Decodable>(_ type: T.Type, _ v: JSONValue) -> T {
    try! JSONDecoder().decode(T.self, from: JSONEncoder().encode(v))
}

/// Answers each route from a table; records requests (FakeTransport).
private func bridge(_ routes: @escaping (URLRequest) -> (Int, String)) -> FakeTransport {
    FakeTransport { req, _ in let r = routes(req); return (r.0, [r.1]) }
}

private let statusJSON = """
{"now":{"text":"building the tuner","t":1790000000000},"recent":[{"text":"a","t":1789999000000}],"terminal":true,"terminalLive":true,"sessions":true,"quota":{"fiveHour":{"pct":41}},"deployInMs":0,"deployHold":false}
"""

final class StatusWordingTests: XCTestCase {
    func testAgeFixtures() {
        let f = fixture("status.json")
        let now = Date(timeIntervalSince1970: f["now"]!.double! / 1000)
        for c in f["age"]!.array! {
            XCTAssertEqual(StatusText.age(c["t"]!.double, now: now), c["expected"]!.string!, "\(c)")
        }
    }
    func testStripFixtures() {
        let f = fixture("status.json")
        let now = Date(timeIntervalSince1970: f["now"]!.double! / 1000)
        for c in f["strip"]!.array! {
            XCTAssertEqual(StatusText.strip(now: statusNow(c["statusNow"]), queued: c["queued"]!.bool!, at: now),
                           c["expected"]!.string!, "\(c)")
        }
        for c in f["idle"]!.array! { XCTAssertEqual(StatusText.isIdle(statusNow(c["statusNow"])), c["expected"]!.bool!, "\(c)") }
    }
    /// The strip's own row is for work in progress: idle, no line, or a working line gone stale hides it.
    func testIsWorkingNeedsAFreshNonIdleLine() {
        let at = Date(timeIntervalSince1970: 1_790_000_000)
        let ms = at.timeIntervalSince1970 * 1000
        XCTAssertTrue(StatusText.isWorking(StatusNow(text: "building", t: ms - 60_000), at: at))
        XCTAssertTrue(StatusText.isWorking(StatusNow(text: "building"), at: at), "no time on the line: believed")
        XCTAssertFalse(StatusText.isWorking(StatusNow(text: "building", t: ms - 31 * 60_000), at: at), "stale")
        XCTAssertFalse(StatusText.isWorking(StatusNow(text: "idle", t: ms), at: at))
        XCTAssertFalse(StatusText.isWorking(StatusNow(text: "Idle \u{2014} waiting", t: ms), at: at))
        XCTAssertFalse(StatusText.isWorking(StatusNow(text: "", t: ms), at: at))
        XCTAssertFalse(StatusText.isWorking(nil, at: at))
    }
    func testQuotaAndRecentFixtures() {
        let f = fixture("status.json")
        let now = Date(timeIntervalSince1970: f["now"]!.double! / 1000)
        for c in f["quota"]!.array! {
            let q: Quota? = c["quota"]!.object == nil ? nil : decode(Quota.self, c["quota"]!)
            XCTAssertEqual(StatusText.quotaLine(q), c["expected"]!.string, "\(c)")
        }
        let list = f["recent"]!["list"]!.array!.map { StatusNow(text: $0["text"]!.string!, t: $0["t"]!.double) }
        XCTAssertEqual(StatusText.recentLines(list, at: now), f["recent"]!["expected"]!.array!.map { $0.string! })
    }
    func testNoteLabelFixtures() {
        for c in fixture("inbox.json")["label"]!.array! {
            XCTAssertEqual(NoteText.label(from: c["from"]!.string), c["expected"]!.string!, "\(c)")
        }
    }
    func testInboxAndTerminalPostDecode() {
        let inbox = decode(Inbox.self, fixture("inbox.json")["response"]!)
        XCTAssertEqual(inbox.last, 14)
        XCTAssertEqual(inbox.notes.map(\.id), [12, 13, 14])
        XCTAssertEqual(inbox.notes[1].from, nil)
        let f = fixture("terminal-post.json")
        let posted = decode(TerminalPosted.self, f["response"]!)
        XCTAssertEqual(posted.id, f["expected"]!["id"]!.int)
        XCTAssertEqual(posted.now?.text, f["expected"]!["nowText"]!.string)
        XCTAssertNil(decode(TerminalPosted.self, f["idleResponse"]!).now)
    }
}

@MainActor
final class MonitorTests: XCTestCase {
    private func make(_ t: FakeTransport, clock: @escaping () -> Date = { Date(timeIntervalSince1970: 1_790_000_000) },
                      defaults: UserDefaults? = nil, token: String? = "tok") -> (BridgeMonitor, UserDefaults) {
        let d = defaults ?? UserDefaults(suiteName: "mon-" + UUID().uuidString)!
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, token: token, model: "claude-code-sonnet", sessionKey: "app-a")
        return (BridgeMonitor(makeClient: { BridgeClient(config: c, transport: t) }, clock: clock, defaults: d), d)
    }

    func testStatusFillsCapsAndAsksWithHeadersAndTimeout() async {
        let t = bridge { _ in (200, statusJSON) }
        let (m, _) = make(t)
        await m.tick()
        XCTAssertEqual(m.caps, BridgeMonitor.Caps(bridge: true, terminal: true, terminalLive: true, sessions: true))
        XCTAssertEqual(m.now?.text, "building the tuner")
        XCTAssertTrue(m.working)
        XCTAssertEqual(m.quota?.fiveHour?.pct, 41)
        let r = t.requests[0]
        XCTAssertEqual(r.httpMethod, "GET")
        XCTAssertEqual(r.url?.path, "/claude/v1/status")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-nr-song"), "app-a")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertEqual(r.timeoutInterval, 8)
    }

    func testUnreachableKeepsTheTerminalTab() async {
        var up = true
        let t = FakeTransport { _, _ in up ? (200, [statusJSON]) : (500, ["{}"]) }
        let (m, _) = make(t)
        await m.tick()
        up = false
        await m.tick()      // a 500 is not "not a bridge": the tab stays, the terminal just is not being read
        XCTAssertTrue(m.caps.bridge && m.caps.terminal)
        XCTAssertFalse(m.caps.terminalLive)
    }

    func testTransportFailureMarksTerminalNotLive() async {
        final class Down: ChatTransport, @unchecked Sendable {
            var fail = false
            func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
                if fail { throw URLError(.cannotConnectToHost) }
                return (200, AsyncThrowingStream { c in c.yield(statusJSON); c.finish() })
            }
        }
        let d = Down()
        let cfgv = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        let m = BridgeMonitor(makeClient: { BridgeClient(config: cfgv, transport: d) },
                              defaults: UserDefaults(suiteName: "mon-" + UUID().uuidString)!)
        await m.tick()
        d.fail = true
        await m.tick()
        XCTAssertTrue(m.caps.bridge && m.caps.terminal)
        XCTAssertFalse(m.caps.terminalLive)
    }

    func testACancelledPollIsNoVerdict() async {
        final class Cancelling: ChatTransport, @unchecked Sendable {
            var cancel = false
            func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
                if cancel { throw URLError(.cancelled) }   // the app backgrounded mid-poll: the loop was cancelled
                return (200, AsyncThrowingStream { c in c.yield(statusJSON); c.finish() })
            }
        }
        let tr = Cancelling()
        let cfgv = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        let m = BridgeMonitor(makeClient: { BridgeClient(config: cfgv, transport: tr) },
                              defaults: UserDefaults(suiteName: "mon-" + UUID().uuidString)!)
        await m.tick()
        tr.cancel = true
        await m.tick()
        XCTAssertTrue(m.caps.terminalLive)   // not "unreachable": nothing was learned
    }

    func test404StopsPollingThatURL() async {
        let t = bridge { _ in (404, "{}") }
        let (m, _) = make(t)
        await m.tick()
        XCTAssertFalse(m.caps.bridge)
        await m.tick()
        XCTAssertEqual(t.requests.count, 1)       // the second tick asked nothing
        await m.pollInbox(); await m.pollInbox()
        XCTAssertEqual(t.requests.count, 2)       // the inbox is told the same once
        m.rearm()
        await m.tick()
        XCTAssertEqual(t.requests.count, 3)
    }

    func test401HaltsUntilTheTokenChanges() async {
        let t = bridge { _ in (401, "{\"error\":{\"message\":\"no\"}}") }
        let d = UserDefaults(suiteName: "mon-" + UUID().uuidString)!
        var token: String? = "bad"
        let m = BridgeMonitor(makeClient: {
            BridgeClient(config: BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, token: token, sessionKey: "k"), transport: t)
        }, defaults: d)
        await m.tick()
        XCTAssertEqual(m.halt, .token)
        await m.tick()
        XCTAssertEqual(t.requests.count, 1)
        token = "new"
        await m.tick()
        XCTAssertEqual(t.requests.count, 2)   // Settings saved: asks again
    }

    /// A Mac that wanted its password and then goes silent is a silent Mac: the banner about the password does not stay.
    func testAMacThatWantsItsPasswordAndGoesSilentIsSilent() async {
        final class Net: ChatTransport, @unchecked Sendable {
            var say: (Int, String)? = (401, "{}"), asked = 0
            func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
                asked += 1
                guard let a = say else { throw URLError(.cannotConnectToHost) }
                return (a.0, AsyncThrowingStream { $0.yield(a.1); $0.finish() })
            }
        }
        var now = Date(timeIntervalSince1970: 1_790_000_000)
        let net = Net(), c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, token: "old", sessionKey: "k")
        let m = BridgeMonitor(makeClient: { BridgeClient(config: c, transport: net) }, clock: { now }, defaults: UserDefaults(suiteName: "mon-" + UUID().uuidString)!)
        func later() async { now += BridgeMonitor.haltEvery; await m.tick() }
        await m.tick(); XCTAssertEqual(m.halt, .token); XCTAssertFalse(m.offline)
        await m.tick(); XCTAssertEqual(net.asked, 1, "a refused password is not sent again and again")
        await later(); XCTAssertEqual(net.asked, 2); XCTAssertEqual(m.halt, .token, "still locked")
        net.say = nil; await later(); XCTAssertNil(m.halt); XCTAssertTrue(m.offline)
        net.say = (401, "{}"); await m.tick(); XCTAssertEqual(m.halt, .token, "back, and it still wants it"); XCTAssertFalse(m.offline)
        net.say = (200, "{\"terminal\":true,\"recent\":[]}"); await later(); XCTAssertNil(m.halt, "the password was taken off at the Mac"); XCTAssertTrue(m.caps.bridge)
        net.say = (401, "{}"); await m.tick(); XCTAssertEqual(m.halt, .token)
        net.say = (404, "{}"); await later(); XCTAssertNil(m.halt, "another program answers there now")
    }

    func testInboxRoutesAndKeepsTheSeenId() async {
        let body = "{\"last\":14,\"notes\":[{\"id\":13,\"text\":\"to term\",\"t\":1789999900000},{\"id\":14,\"text\":\"to ask\",\"t\":1789999950000,\"from\":\"tuner\"}]}"
        let t = bridge { _ in (200, body) }
        let (m, d) = make(t)
        var got: [InboxNote] = []
        m.onNotes = { got = $0 }
        await m.pollInbox()
        XCTAssertEqual(got.map(\.id), [13, 14])
        XCTAssertEqual(d.object(forKey: "aiInboxSeen") as? Int, 14)
        XCTAssertEqual(t.requests[0].url?.query, "since=0&app=chat")
        await m.pollInbox()
        XCTAssertEqual(t.requests[1].url?.query, "since=14&app=chat")
        XCTAssertEqual(t.requests[1].timeoutInterval, 8)
    }

    func testFirstEverPollKeepsOnlyTheLastSixHours() async {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let old = 1_790_000_000_000.0 - 7 * 3600 * 1000, fresh = 1_790_000_000_000.0 - 3600 * 1000
        let body = "{\"last\":9,\"notes\":[{\"id\":8,\"text\":\"old\",\"t\":\(old)},{\"id\":9,\"text\":\"fresh\",\"t\":\(fresh)}]}"
        let (m, d) = make(bridge { _ in (200, body) }, clock: { now })
        var got: [InboxNote] = []
        m.onNotes = { got = $0 }
        await m.pollInbox()
        XCTAssertEqual(got.map(\.text), ["fresh"])
        // Not the first poll any more: an old note is kept.
        d.set(5, forKey: "aiInboxSeen")
        got = []
        await m.pollInbox()
        XCTAssertEqual(got.map(\.text), ["old", "fresh"])
    }

    func testFastPollWindowAfterATerminalSend() {
        var now = Date(timeIntervalSince1970: 1_790_000_000)
        let (m, _) = make(bridge { _ in (200, "{}") }, clock: { now })
        XCTAssertFalse(m.fastPolling)
        m.terminalSent()
        XCTAssertTrue(m.fastPolling)
        now = now.addingTimeInterval(14 * 60)
        XCTAssertTrue(m.fastPolling)
        now = now.addingTimeInterval(2 * 60)
        XCTAssertFalse(m.fastPolling)
    }

    func testBackgroundedMonitorPollsNothing() async {
        let t = bridge { _ in (200, statusJSON) }
        let (m, _) = make(t)
        m.active = true
        m.active = false
        try? await Task.sleep(nanoseconds: 100_000_000)
        let n = t.requests.count
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(t.requests.count, n)
    }
}

@MainActor
final class TerminalChatTests: XCTestCase {
    private func make(_ t: FakeTransport, host: FakeHost? = nil) -> (TerminalChat, FakeHost, URL) {
        let host = host ?? FakeHost()
        let dir = tmpDir()
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let tc = TerminalChat(host: host, sessionKey: "app-a", store: ChatStore(directory: dir, sessionKey: "app-a-terminal"),
                              makeClient: { BridgeClient(config: c, transport: t) })
        return (tc, host, dir)
    }

    func testSendPostsPrefixOnceAndStoresTheRawWords() async {
        let t = bridge { _ in (200, "{\"id\":3,\"text\":\"x\",\"now\":{\"text\":\"busy\",\"t\":1}}") }
        let host = FakeHost(); host.termCtx = "state: x"
        let (tc, _, dir) = make(t, host: host)
        let out = await tc.send("fix the needle", shots: ["/tmp/a.jpg"])
        XCTAssertEqual(out, .sent(TerminalPosted(id: 3, now: StatusNow(text: "busy", t: 1))))
        let body = t.bodies()[0]["text"]!.string!
        XCTAssertEqual(body, "<context>\nstate: x\n</context>\n\n[Test App] fix the needle\n(screenshot: /tmp/a.jpg)")
        XCTAssertEqual(tc.messages.map(\.text), ["fix the needle\n(screenshot: /tmp/a.jpg)"])
        XCTAssertEqual(t.requests[0].url?.path, "/claude/v1/terminal")
        XCTAssertEqual(t.requests[0].timeoutInterval, 15)
        // On disk, in the terminal file.
        let again = ChatStore(directory: dir, sessionKey: "app-a-terminal")
        XCTAssertEqual(again.messages.count, 1)
        XCTAssertTrue(again.fileURL.lastPathComponent == "app-a-terminal.json")
    }

    func testAFailureTakesTheMessageBackOut() async {
        let t = FakeTransport { _, _ in (503, ["{\"error\":{\"message\":\"busy\"}}"]) }
        let (tc, _, dir) = make(t)
        let out = await tc.send("hello")
        guard case .failed(let words) = out else { return XCTFail("should have failed") }
        XCTAssertTrue(words.hasSuffix("could not do that: busy"), words)
        XCTAssertTrue(tc.messages.isEmpty)
        XCTAssertTrue(ChatStore(directory: dir, sessionKey: "app-a-terminal").messages.isEmpty)
    }

    func testAReplyCarriesItsQuoteAndANoteKeepsItsId() async {
        let t = bridge { _ in (200, "{\"id\":7}") }
        let (tc, _, dir) = make(t)
        tc.addNotes([InboxNote(id: 3190, text: "Images work now,\n try one", t: 1_790_000_000_000, from: "terminal",
                               replyTo: ReplyRef(kind: "msg", id: 6, snippet: "send me a picture"))])
        XCTAssertEqual(tc.messages[0].noteId, 3190)
        XCTAssertEqual(tc.messages[0].replyTo?.snippet, "send me a picture")
        let r = ReplyRef.to(tc.messages[0])!
        XCTAssertEqual(r, ReplyRef(kind: "note", id: 3190, snippet: "Images work now, try one"))
        _ = await tc.send("yes", replyTo: r)
        let body = t.bodies()[0]
        XCTAssertEqual(body["replyTo"]?["id"]?.int, 3190)
        XCTAssertEqual(body["replyTo"]?["kind"]?.string, "note")
        XCTAssertEqual(tc.messages[1].replyTo, r)
        XCTAssertEqual(tc.original(of: r)?.id, tc.messages[0].id, "the quote finds its original")
        XCTAssertEqual(ReplyRef.to(tc.messages[1])?.id, 7, "his message is quoted by its row")
        XCTAssertEqual(ChatStore(directory: dir, sessionKey: "app-a-terminal").messages[1].replyTo, r, "saved with the message")
        XCTAssertEqual(ReplyRef.snippet(String(repeating: "a", count: 100)).count, 100, "two lines' worth stays whole (#1779)")
        XCTAssertEqual(ReplyRef.snippet(String(repeating: "a", count: 300)).count, ReplyRef.snippetLimit)
    }

    /// #1779: three questions, three answers each quoting its own question; a plain note quotes nothing.
    func testEachAnswerFindsItsOwnQuestion() async {
        let t = bridge { req in   // each question gets its own row, as the bridge's POST /v1/terminal answers
            let body = String(data: req.httpBody ?? Data(), encoding: .utf8) ?? ""
            return (200, "{\"id\":\(body.contains("B part") ? 1 : body.contains("count-in") ? 2 : 3)}")
        }
        let (tc, _, _) = make(t)
        for q in ["why is the B part quiet?", "can you add a count-in?", "what tempo is it?"] { _ = await tc.send(q) }
        XCTAssertEqual(tc.messages.map(\.rowId), [1, 2, 3])
        let json = """
        {"last":4,"notes":[
         {"id":11,"t":1790000000000,"from":"terminal","text":"tempo is 96","replyTo":{"kind":"msg","id":3,"snippet":"what tempo is it?"}},
         {"id":12,"t":1790000001000,"from":"terminal","text":"the B part is quiet because...","replyTo":{"kind":"msg","id":1,"snippet":"why is the B part quiet?"}},
         {"id":13,"t":1790000002000,"from":"terminal","text":"count-in added","replyTo":{"kind":"msg","id":2,"snippet":"can you add a count-in?"}},
         {"id":14,"t":1790000003000,"from":"terminal","text":"all three done"}]}
        """
        let inbox = try! JSONDecoder().decode(Inbox.self, from: Data(json.utf8))
        tc.addNotes(inbox.notes)
        let answers = tc.messages.suffix(4)
        XCTAssertEqual(answers.map { $0.replyTo.flatMap { tc.original(of: $0)?.text } }, ["what tempo is it?", "why is the B part quiet?", "can you add a count-in?", nil])
        XCTAssertNil(answers.last?.replyTo, "a plain --say note has no quote")
    }

    func testNotesCarryTheSenderAndTime() {
        let (tc, _, _) = make(bridge { _ in (200, "{}") })
        tc.addNotes([InboxNote(id: 1, text: "hi", t: 1_790_000_000_000, from: nil)])
        XCTAssertEqual(tc.messages[0].role, .note)
        XCTAssertEqual(tc.messages[0].from, "terminal")
        XCTAssertEqual(tc.messages[0].at, Date(timeIntervalSince1970: 1_790_000_000))
    }
}

@MainActor
final class WindowModelTests: XCTestCase {
    private func make(_ t: FakeTransport, defaults: UserDefaults? = nil, dir: URL? = nil, host: FakeHost? = nil)
        -> (AIWindowModel, UserDefaults, URL) {
        let host = host ?? FakeHost()
        let d = defaults ?? UserDefaults(suiteName: "win-" + UUID().uuidString)!
        let dir = dir ?? tmpDir()
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return (AIWindowModel(host: host, sessionKey: "app-a", config: { c }, transport: t, directory: dir, defaults: d), d, dir)
    }
    private let terminalStatus = "{\"terminal\":true,\"terminalLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}"

    func testSavedTerminalTabShowsBeforeTheBridgeAnswersAndIsNeverOverwritten() async {
        let t = bridge { _ in (200, self.terminalStatus) }
        let d = UserDefaults(suiteName: "win-" + UUID().uuidString)!
        d.set("terminal", forKey: "aiTab")
        let (m, _, _) = make(t, defaults: d)
        XCTAssertEqual(m.tab, .terminal)                  // the tab on screen last time stays, bridge or not
        XCTAssertEqual(d.string(forKey: "aiTab"), "terminal")   // the choice is kept
        await m.monitor.tick()
        XCTAssertEqual(m.tab, .terminal)
        m.selectTab(.ask)
        XCTAssertEqual(d.string(forKey: "aiTab"), "ask")
    }

    func testWorkerTabShowsForItsHistoryWhileTheBridgeIsUnreachable() {
        let (m, _, _) = make(bridge { _ in (404, "{}") })
        XCTAssertFalse(m.terminalOffered)
        m.onNotes([InboxNote(id: 1, text: "t", t: nil, from: "terminal")])
        XCTAssertTrue(m.terminalOffered)
    }

    func testNotesRouteByFromAndLightTheDotUntilShown() {
        let (m, _, _) = make(bridge { _ in (200, "{}") })
        m.onNotes([InboxNote(id: 1, text: "t", t: nil, from: "terminal"), InboxNote(id: 2, text: "a", t: nil, from: "tuner")])
        XCTAssertEqual(m.terminal.messages.map(\.text), ["t"])
        XCTAssertEqual(m.ask.messages.map(\.text), ["a"])
        XCTAssertTrue(m.hasUnread)
        m.setVisible(true)                    // Ask is showing: only its note is read
        XCTAssertTrue(m.hasUnread)
        m.setVisible(false)
        // A note landing while the Ask tab is on screen is read at once.
        m.setVisible(true)
        m.onNotes([InboxNote(id: 3, text: "b", t: nil, from: "tuner")])
        XCTAssertTrue(m.hasUnread)            // the terminal note is still waiting
    }

    func testOnlyTheShownChatClearsTheDot() async {
        let t = bridge { _ in (200, self.terminalStatus) }
        let (m, _, _) = make(t)
        await m.monitor.tick()
        m.selectTab(.terminal)
        m.setVisible(true)
        m.onNotes([InboxNote(id: 1, text: "t", t: nil, from: "terminal")])
        XCTAssertFalse(m.hasUnread)           // on screen
        m.setVisible(false)
        m.onNotes([InboxNote(id: 2, text: "t2", t: nil, from: "terminal")])
        XCTAssertTrue(m.hasUnread)
        m.setVisible(true)
        XCTAssertFalse(m.hasUnread)
    }

    func testDraftsPerTabSurviveANewModel() async {
        let t = bridge { _ in (200, self.terminalStatus) }
        let (m, d, dir) = make(t)
        m.draft = "ask words"
        await m.monitor.tick(); m.selectTab(.terminal)
        m.draft = "terminal words"
        m.termShots.restore(["/tmp/x.jpg"])
        m.saveDrafts()
        let (m2, _, _) = make(t, defaults: d, dir: dir)
        XCTAssertEqual(m2.askDraft, "ask words")
        XCTAssertEqual(m2.termDraft, "terminal words")
        XCTAssertEqual(m2.termShots.paths, ["/tmp/x.jpg"])
        XCTAssertNil(m2.termShots.shots.first?.thumbnail)
    }

    func testAskSendCarriesTheShotLines() async {
        let t = FakeTransport { _, _ in (200, [content("ok"), stopChunk, "data: [DONE]"]) }
        let (m, _, _) = make(t)
        m.askShots.restore(["/tmp/a.jpg"])
        m.draft = "what do you see?"
        m.send()
        try? await Task.sleep(nanoseconds: 300_000_000)
        let sent = t.bodies()[0]["messages"]!.array!.last!["content"]!.string!
        XCTAssertTrue(sent.hasSuffix("what do you see?\n(screenshot: /tmp/a.jpg)"))
        XCTAssertEqual(m.draft, "")
        XCTAssertTrue(m.askShots.shots.isEmpty)
    }

    func testTerminalSendFailureBringsWordsAndPicturesBack() async {
        let t = FakeTransport { req, _ in
            req.url?.path.hasSuffix("/status") == true ? (200, ["{\"terminal\":true,\"terminalLive\":true}"]) : (500, ["{}"])
        }
        let (m, _, _) = make(t)
        await m.monitor.tick(); m.selectTab(.terminal)
        m.termShots.restore(["/tmp/a.jpg"])
        m.draft = "build it"
        await m.send()?.value
        XCTAssertEqual(m.draft, "build it")
        XCTAssertEqual(m.termShots.paths, ["/tmp/a.jpg"])
        XCTAssertTrue(m.notice?.hasPrefix("not sent") == true)
        XCTAssertTrue(m.terminal.messages.isEmpty)
    }

    func testTerminalSendSuccessClearsAndNotesWhatClaudeCodeIsDoing() async {
        let t = FakeTransport { req, _ in
            req.url?.path.hasSuffix("/status") == true ? (200, ["{\"terminal\":true,\"terminalLive\":true}"])
                : (200, ["{\"id\":1,\"now\":{\"text\":\"building\",\"t\":1}}"])
        }
        let (m, _, _) = make(t)
        await m.monitor.tick(); m.selectTab(.terminal)
        m.termShots.restore(["/tmp/a.jpg"])
        m.draft = "go"
        await m.send()?.value
        XCTAssertEqual(m.draft, "")
        XCTAssertTrue(m.termShots.shots.isEmpty)
        XCTAssertEqual(m.notice, "sent", "the status shows once, at the top (#398)")
        XCTAssertEqual(m.terminal.messages.count, 1)
        XCTAssertTrue(m.monitor.fastPolling)
    }

    func testComposingIsThrottledAndFalseOnlyAfterTrue() async {
        var now = Date(timeIntervalSince1970: 1_790_000_000)
        let t = bridge { _ in (200, "{}") }
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "win-" + UUID().uuidString)!, clock: { now })
        func posts() async -> [String] {
            try? await Task.sleep(nanoseconds: 100_000_000)
            return t.requests.filter { $0.url?.path.hasSuffix("/app-state") == true }.compactMap { String(data: $0.httpBody ?? Data(), encoding: .utf8) }
        }
        m.composing(false)
        var p = await posts(); XCTAssertEqual(p.count, 0)               // nothing was sent: no false
        m.composing(true); m.composing(true)
        p = await posts(); XCTAssertEqual(p.count, 1)
        XCTAssertTrue(p[0].contains("\"composing\":true"))
        now = now.addingTimeInterval(21)
        m.composing(true)
        p = await posts(); XCTAssertEqual(p.count, 2)
        m.composing(true, mic: true)                                   // the mic changed: at once
        p = await posts(); XCTAssertEqual(p.count, 3)
        m.composing(false)
        p = await posts(); XCTAssertEqual(p.count, 4)
        XCTAssertTrue(p[3].contains("\"composing\":false"))
        XCTAssertEqual(t.requests.last?.timeoutInterval, 8)
    }

    func testConfirmWaitsForAButton() async {
        let (m, _, _) = make(bridge { _ in (200, "{}") })
        let task = Task { await m.confirmAsk(title: "Clear", body: "b", ok: "Clear", cancel: "Keep") }
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(m.confirm?.title, "Clear")
        m.answerConfirm(true)
        let yes = await task.value
        XCTAssertTrue(yes)
        XCTAssertNil(m.confirm)
    }

    func testPrefsPostBothChoices() async {
        let t = bridge { req in
            req.httpMethod == "GET" ? (200, "{\"advisor\":\"opus\",\"builder\":\"sonnet\"}") : (200, "{}")
        }
        let (m, _, _) = make(t)
        await m.monitor.tick()
        await m.setPrefs(builder: "haiku")
        XCTAssertEqual(m.prefs, TerminalPrefs(advisor: "opus", builder: "haiku"))
        let post = t.bodies().last!
        XCTAssertEqual(post["advisor"]?.string, "opus")
        XCTAssertEqual(post["builder"]?.string, "haiku")
    }
}

final class OldChatFilesTests: XCTestCase {
    func testAV1FileWithoutFromStillLoadsAndResaves() throws {
        let dir = tmpDir()
        let old = """
        {"version":1,"messages":[{"id":"u1","role":"user","text":"hi","at":"2026-10-01T10:00:00Z"},
        {"id":"a1","role":"assistant","text":"hello","at":"2026-10-01T10:00:05Z","toolCallId":null},
        {"id":"n1","role":"note","text":"stopped","at":"2026-10-01T10:00:09Z"}]}
        """
        try old.write(to: dir.appendingPathComponent("tuner-app.json"), atomically: true, encoding: .utf8)
        let s = ChatStore(directory: dir, sessionKey: "tuner-app")
        XCTAssertEqual(s.messages.map(\.id), ["u1", "a1", "n1"])
        XCTAssertTrue(s.messages.allSatisfy { $0.from == nil })
        try s.save()
        let again = ChatStore(directory: dir, sessionKey: "tuner-app")
        XCTAssertEqual(again.messages.map(\.text), ["hi", "hello", "stopped"])
        XCTAssertEqual(again.messages.map(\.at), s.messages.map(\.at))
    }
}

// MARK: step 3 - session line, Compact, Clear, bubbles

final class SessionWordingTests: XCTestCase {
    func testSessionLineFixtures() {
        for c in fixture("session.json")["line"]!.array! {
            let u = decode(SessionUsage.self, c["usage"]!)
            XCTAssertEqual(SessionText.line(u), c["expected"]!.string!, "\(c)")
        }
    }
    func testSessionResponseDecodes() {
        let f = fixture("session.json")
        let u = decode(SessionUsage.self, f["response"]!)
        XCTAssertEqual([u.turns, u.tokens], [41, 80000])
        XCTAssertEqual(decode(SessionUsage.self, f["unknownKey"]!).turns, 0)
    }
    func testCompactFixtures() {
        let f = fixture("compact.json")
        XCTAssertEqual(SessionText.compacted(decode(CompactResult.self, f["response"]!)), f["expected"]!.string!)
        XCTAssertEqual(SessionText.compacted(decode(CompactResult.self, f["small"]!["response"]!)), f["small"]!["expected"]!.string!)
        for c in f["model"]!.array! {
            let m = SessionText.compactModel(c["ask"]!.string!)
            XCTAssertEqual(m.map { JSONValue.object(["model": .string($0)]) } ?? .object([:]), c["body"]!, "\(c)")
        }
    }
    func testCompactBodyNamesTheSession() {
        let u = SessionUsage.make(turns: 12, tokens: 12345, cost: 0.4)
        XCTAssertEqual(SessionText.compactBody(u),
                       "Summarize this chat's memory on the bridge and shrink it \u{2014} 12 turns \u{00B7} ~12k tokens \u{00B7} $0.40 now. This can't be undone.")
    }
    func testQuestionLinesSplitOut() {
        let p = NoteText.split("built it\nQUESTION: ship?\nthanks")
        XCTAssertEqual(p, [.init(text: "built it\n", isQuestion: false), .init(text: "QUESTION: ship?", isQuestion: true),
                           .init(text: "\nthanks", isQuestion: false)])
        XCTAssertEqual(NoteText.split("QUESTION: only"), [.init(text: "QUESTION: only", isQuestion: true)])
        XCTAssertEqual(NoteText.split("no question here QUESTION: mid"), [.init(text: "no question here QUESTION: mid", isQuestion: false)])
        XCTAssertEqual(NoteText.split("").count, 0)
        XCTAssertEqual(NoteText.split(p.map(\.text).joined()).map(\.text).joined(), "built it\nQUESTION: ship?\nthanks")
    }
    func testWebAddressesBecomeLinks() {
        XCTAssertEqual(BubbleText.urls(in: "see https://example.com/a?b=1 and mail me@x.org or http://h.example"),
                       ["https://example.com/a?b=1", "http://h.example"])
        let a = BubbleText.attributed(prefix: "\u{2709} from the Worker: ", body: "go https://example.com\nQUESTION: ok?", questions: true)
        XCTAssertEqual(String(a.characters), "\u{2709} from the Worker: go https://example.com\nQUESTION: ok?")
        XCTAssertEqual(a.runs.compactMap(\.link).map(\.absoluteString), ["https://example.com"])
    }
}

private extension SessionUsage {
    static func make(turns: Int, tokens: Int, cost: Double) -> SessionUsage {
        decode(SessionUsage.self, .object(["turns": .number(Double(turns)), "tokens": .number(Double(tokens)), "cost": .number(cost)]))
    }
}

@MainActor
final class ClearCompactTests: XCTestCase {
    private func make(_ t: FakeTransport, dir: URL? = nil, model: String = "claude-code-opus")
        -> (AIWindowModel, URL) {
        let dir = dir ?? tmpDir()
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, model: model, sessionKey: "app-a")
        let d = UserDefaults(suiteName: "cc-" + UUID().uuidString)!
        return (AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: dir, defaults: d), dir)
    }
    private let status = "{\"terminal\":true,\"terminalLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}"
    private func routes(compactStatus: Int = 200) -> FakeTransport {
        FakeTransport { req, _ in
            let p = req.url?.path ?? ""
            if p.hasSuffix("/v1/status") { return (200, [self.status]) }
            if p.hasSuffix("/compact") {
                return compactStatus == 200
                    ? (200, ["{\"turnsBefore\":41,\"turnsAfter\":1,\"tokensBefore\":80000,\"tokensAfter\":6000}"])
                    : (compactStatus, ["{\"error\":{\"message\":\"no session yet for this chat \u{2014} nothing to compact\"}}"])
            }
            if p.contains("/v1/sessions/") { return (200, ["{\"turns\":41,\"tokens\":80000,\"cost\":0.4,\"lastCompact\":null}"]) }
            return (200, ["{}"])
        }
    }
    /// Taps the card's button once it shows.
    private func answer(_ m: AIWindowModel, _ yes: Bool) async {
        for _ in 0..<200 { if m.confirm != nil { break }; try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertNotNil(m.confirm)
        m.answerConfirm(yes)
    }

    func testChatStoreArchiveMovesTheFileAndEmptiesTheStore() throws {
        let dir = tmpDir()
        let s = ChatStore(directory: dir, sessionKey: "k")
        s.messages = [ChatMessage(role: .user, text: "hi")]
        try s.save()
        try s.archive(now: Date(timeIntervalSince1970: 1_790_000_000))
        XCTAssertTrue(s.messages.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: s.fileURL.path))
        let kept = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasPrefix("k.json.cleared-") }
        XCTAssertEqual(kept.count, 1)
        let old = try String(contentsOf: dir.appendingPathComponent(kept[0]))
        XCTAssertTrue(old.contains("\"hi\""))
        // a second clear in the same second does not overwrite the first archive
        s.messages = [ChatMessage(role: .user, text: "again")]
        try s.save()
        try s.archive(now: Date(timeIntervalSince1970: 1_790_000_000))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.contains(".cleared-") }.count, 2)
    }

    func testClearOnAskArchivesTheFileAndDeletesTheBridgeSession() async throws {
        let t = routes()
        let (m, dir) = make(t)
        await m.monitor.tick()
        m.ask.addNotes([InboxNote(id: 1, text: "old words", t: nil, from: "tuner")])
        await m.clearTapped()                       // arms
        XCTAssertTrue(m.clearArmed)
        XCTAssertEqual(m.ask.messages.map(\.text), ["old words"], "one tap clears nothing")
        XCTAssertNil(m.confirm, "no card (#1010)")
        await m.clearTapped()                       // the second tap clears, at once
        XCTAssertFalse(m.clearArmed)
        XCTAssertTrue(m.ask.messages.isEmpty)
        XCTAssertNotNil(m.notice)
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        let kept = files.filter { $0.hasPrefix("app-a.json.cleared-") }
        XCTAssertEqual(kept.count, 1)
        XCTAssertTrue(try String(contentsOf: dir.appendingPathComponent(kept[0])).contains("old words"))
        let live = try String(contentsOf: dir.appendingPathComponent("app-a.json"))
        XCTAssertFalse(live.contains("old words"))
        XCTAssertTrue(t.requests.contains { $0.httpMethod == "DELETE" && $0.url?.path == "/claude/v1/sessions/app-a" })
    }

    /// A stray tap arms the button and nothing else; left alone it disarms itself and the chat is untouched.
    func testOneTapArmsThenDisarmsAndLeavesTheChatAlone() async {
        let t = routes()
        let (m, _) = make(t)
        m.clearArmSeconds = 0.05
        m.ask.addNotes([InboxNote(id: 1, text: "stay", t: nil, from: "tuner")])
        await m.clearTapped()
        XCTAssertTrue(m.clearArmed)
        XCTAssertNil(m.confirm)
        XCTAssertEqual(m.ask.messages.map(\.text), ["stay"])
        for _ in 0..<100 { if !m.clearArmed { break }; try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertFalse(m.clearArmed, "the armed button gives up on its own")
        XCTAssertEqual(m.ask.messages.map(\.text), ["stay"])
        XCTAssertFalse(t.requests.contains { $0.httpMethod == "DELETE" })
        // A late second tap only arms again.
        await m.clearTapped()
        XCTAssertTrue(m.clearArmed)
        XCTAssertEqual(m.ask.messages.map(\.text), ["stay"])
    }

    /// Armed on one tab, a tab change disarms: the other chat is never the one that gets cleared.
    func testTabChangeDisarmsClear() async {
        let (m, _) = make(routes())
        await m.monitor.tick()
        m.ask.addNotes([InboxNote(id: 1, text: "ask stays", t: nil, from: "tuner")])
        m.terminal.addNotes([InboxNote(id: 2, text: "term stays", t: nil, from: "terminal")])
        await m.clearTapped()
        XCTAssertTrue(m.clearArmed)
        m.selectTab(.terminal)
        XCTAssertFalse(m.clearArmed)
        await m.clearTapped()                        // arms the terminal chat's button, clears nothing
        XCTAssertEqual(m.terminal.messages.map(\.text), ["term stays"])
        XCTAssertEqual(m.ask.messages.map(\.text), ["ask stays"])
        m.setVisible(false)
        XCTAssertFalse(m.clearArmed, "closing the panel disarms")
    }

    func testClearOnTerminalArchivesItsOwnFileAndTouchesNoSession() async throws {
        let t = routes()
        let (m, dir) = make(t)
        await m.monitor.tick()
        m.selectTab(.terminal)
        m.terminal.addNotes([InboxNote(id: 1, text: "from mac", t: nil, from: "terminal")])
        m.ask.addNotes([InboxNote(id: 2, text: "ask stays", t: nil, from: "tuner")])
        await m.clearTapped(); await m.clearTapped()
        XCTAssertTrue(m.terminal.messages.isEmpty)
        XCTAssertEqual(m.ask.messages.map(\.text), ["ask stays"])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasPrefix("app-a-terminal.json.cleared-") }.count, 1)
        XCTAssertFalse(t.requests.contains { $0.httpMethod == "DELETE" })
    }

    func testClearRefusedWhileAReplyIsRunning() async throws {
        // A reply that never finishes: text arrives, the stream stays open.
        final class Hang: ChatTransport, @unchecked Sendable {
            func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
                (200, AsyncThrowingStream { c in c.yield(content("partial")) })
            }
        }
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: Hang(), directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "cc-" + UUID().uuidString)!)
        m.draft = "hello"
        m.send()
        for _ in 0..<200 { if m.ask.busy { break }; try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(m.ask.busy)
        await m.clearTapped()
        XCTAssertFalse(m.clearArmed, "the first tap says why instead of arming")
        XCTAssertNil(m.confirm)
        XCTAssertEqual(m.notice, "wait for the reply to finish (or Stop it) first")
        XCTAssertFalse(m.ask.messages.isEmpty)
        await m.clear()
        XCTAssertFalse(m.ask.messages.isEmpty, "a direct clear is refused the same way")
        m.stop()
    }

    func testCompactAsksFirstThenPostsTheShortModelName() async throws {
        let t = routes()
        let (m, _) = make(t, model: "claude-code-opus")
        await m.monitor.tick()
        await m.refreshSession()
        XCTAssertEqual(m.sessionLine, "41 turns \u{00B7} ~80k tokens \u{00B7} $0.40 \u{2014} long, Compact saves tokens")
        XCTAssertTrue(m.canCompact)
        let c = Task { await m.compact() }
        await answer(m, true)
        await c.value
        let post = try XCTUnwrap(t.requests.first { $0.url?.path.hasSuffix("/compact") == true })
        XCTAssertEqual(post.httpMethod, "POST")
        XCTAssertEqual(post.url?.path, "/claude/v1/sessions/app-a/compact")
        XCTAssertEqual(post.timeoutInterval, 200)
        XCTAssertEqual(JSONValue.parse(String(data: post.httpBody!, encoding: .utf8)!), .object(["model": .string("opus")]))
        XCTAssertEqual(m.notice, "compacted: 41 \u{2192} 1 turns \u{00B7} ~80k \u{2192} ~6.0k tokens")
    }

    func testCompactOmitsTheModelWhenNotAClaudeCodeId() async throws {
        let t = routes()
        let (m, _) = make(t, model: "claude-code")
        await m.monitor.tick(); await m.refreshSession()
        let c = Task { await m.compact() }
        await answer(m, true)
        await c.value
        let post = try XCTUnwrap(t.requests.first { $0.url?.path.hasSuffix("/compact") == true })
        XCTAssertEqual(String(data: post.httpBody!, encoding: .utf8), "{}")
    }

    func testCancelledCompactSendsNothing() async {
        let t = routes()
        let (m, _) = make(t)
        await m.monitor.tick(); await m.refreshSession()
        let c = Task { await m.compact() }
        await answer(m, false)
        await c.value
        XCTAssertFalse(t.requests.contains { $0.url?.path.hasSuffix("/compact") == true })
    }

    func testCompactFailureSaysTheBridgesWords() async {
        let t = routes(compactStatus: 404)
        let (m, _) = make(t)
        await m.monitor.tick(); await m.refreshSession()
        let c = Task { await m.compact() }
        await answer(m, true)
        await c.value
        XCTAssertEqual(m.notice, "\u{26A0} Compact failed \u{2014} no session yet for this chat \u{2014} nothing to compact")
    }

    func testCompactIsOffWithoutTurnsOrOnTheTerminalTab() async {
        let t = FakeTransport { req, _ in
            req.url?.path.hasSuffix("/v1/status") == true ? (200, [self.status]) : (200, ["{\"turns\":0,\"tokens\":0,\"cost\":0}"])
        }
        let (m, _) = make(t)
        await m.monitor.tick(); await m.refreshSession()
        XCTAssertFalse(m.canCompact)
        XCTAssertEqual(m.sessionLine, "0 turns \u{00B7} ~0 tokens")
        m.selectTab(.terminal)
        XCTAssertNil(m.sessionLine)
    }
}

/// An Agents row he asks about (#1842): long-press → Ask about this quotes it above the box; double-tap sends at once. Either
/// way the message carries the agent's id (the watcher prints "[about agent <id>: …]").
@MainActor
final class AskAboutAgentTests: XCTestCase {
    private let terminalStatus = "{\"terminal\":true,\"terminalLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}"
    private func make(_ t: FakeTransport) -> AIWindowModel {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                             defaults: UserDefaults(suiteName: "agent-ask-" + UUID().uuidString)!)
    }
    private let agent = AgentRun(id: "a-77", label: "Rebel Army fix", state: "running", startedAt: 1_000_000,
                                 show: AgentShow(group: "working", kind: "working", tone: "green", line: "Working"))

    func testTheQuoteNamesTheAgentByIdLabelAndState() {
        let q = ReplyRef.about(agent)
        XCTAssertEqual(q, ReplyRef(kind: "agent", id: 0, snippet: "Rebel Army fix \u{b7} Working", agent: "a-77"))
        XCTAssertTrue(q.isAgent); XCTAssertFalse(q.isMine); XCTAssertEqual(q.who, "Agent")
        XCTAssertEqual(ReplyRef.question(about: agent), "What's going on with \"Rebel Army fix\"?")
        let old = try! JSONDecoder().decode(ReplyRef.self, from: Data("{\"kind\":\"note\",\"id\":3,\"snippet\":\"s\"}".utf8))
        XCTAssertNil(old.agent, "a quote saved before #1842 still reads")
    }

    func testLongPressQuotesTheRowAndWaitsForHisWords() async {
        let t = bridge { _ in (200, self.terminalStatus) }
        let m = make(t)
        await m.monitor.tick()
        m.draft = "half a thought"
        m.agents.onAsk?(agent, false)
        XCTAssertEqual(m.tab, .terminal, "the Worker chat takes it")
        XCTAssertEqual(m.replyingTo?.agent, "a-77")
        XCTAssertEqual(m.focusBox, 1, "the cursor goes in the box")
        XCTAssertTrue(t.bodies().filter { $0["text"] != nil }.isEmpty, "nothing is sent until he sends")
    }

    func testDoubleTapSendsTheQuestionWithTheAgentsId() async {
        let t = bridge { r in r.httpMethod == "POST" ? (200, "{\"id\":9}") : (200, self.terminalStatus) }
        let m = make(t)
        await m.monitor.tick()
        m.selectTab(.terminal)
        m.draft = "his own words"
        m.agents.onAsk?(agent, true)
        try? await Task.sleep(nanoseconds: 300_000_000)
        let sent = t.bodies().filter { $0["text"] != nil }
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?["text"]?.string?.hasSuffix("What's going on with \"Rebel Army fix\"?"), true)
        XCTAssertEqual(sent.first?["replyTo"]?["kind"]?.string, "agent")
        XCTAssertEqual(sent.first?["replyTo"]?["agent"]?.string, "a-77")
        XCTAssertEqual(sent.first?["replyTo"]?["snippet"]?.string, "Rebel Army fix \u{b7} Working")
        XCTAssertEqual(m.terminal.messages.last?.replyTo?.agent, "a-77", "the bubble shows the quote")
        XCTAssertEqual(m.draft, "his own words", "what he was typing stays")
        XCTAssertNil(m.replyingTo)
    }
}
