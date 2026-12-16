import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The Agents panel's store (#1503): decoding the bridge's shape, the order, the ?since= merge, the open/closed mode kept
/// across launches, and a real poll against the StubBridge.
@MainActor
final class AgentsTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "agents-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client(_ url: String) -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k")) }

    /// bridge/agents.mjs's GET /v1/agents answer, as the bridge writes it.
    static let page = """
    {"last": 7, "agents": [
      {"id": "w2", "label": "Scroll fix", "model": "sonnet", "state": "running", "startedAt": 1790000060000, "brief": "Fix it", "status": "swift test",
       "messages": [{"at": 1790000070000, "from": "main", "text": "how far?"}, {"at": 1790000080000, "from": "agent", "text": "tests green"}], "rev": 7},
      {"id": "w1", "label": "Docs", "model": "haiku", "app": "chat", "state": "done", "startedAt": 1790000000000, "endedAt": 1790000245000,
       "brief": "Write docs", "report": "Pushed abc", "messages": [], "rev": 5}
    ]}
    """

    func testDecodesTheBridgeShape() throws {
        let p = try JSONDecoder().decode(AgentsPage.self, from: Data(Self.page.utf8))
        XCTAssertEqual(p.last, 7)
        XCTAssertEqual(p.agents.map(\.id), ["w2", "w1"])
        let w2 = p.agents[0], w1 = p.agents[1]
        XCTAssertTrue(w2.running); XCTAssertEqual(w2.status, "swift test"); XCTAssertNil(w2.endedAt)
        XCTAssertEqual(w2.messages.map(\.fromMain), [true, false])
        XCTAssertEqual(w1.app, "chat"); XCTAssertEqual(w1.report, "Pushed abc")
        XCTAssertEqual(w1.elapsed(now: Date()), 245)
        XCTAssertEqual(AgentRun.elapsedText(w1.elapsed(now: Date())), "4m 05s")
    }

    func testMissingFieldsTakeDefaults() throws {
        let a = try JSONDecoder().decode(AgentRun.self, from: Data(#"{"id": "x"}"#.utf8))
        XCTAssertEqual(a.label, "x"); XCTAssertEqual(a.state, "unknown", "no state: unknown, never running"); XCTAssertEqual(a.shown.kind, "unknown"); XCTAssertEqual(a.messages, []); XCTAssertEqual(a.brief, ""); XCTAssertEqual(a.rev, 0)
    }

    /// A Job or Workflow row is one line until opened: how it ended in place of the elapsed time, and only a failed one's
    /// last output line under it; an agent row is unchanged.
    func testJobRowIsOneLine() throws {
        let row = { (j: String) in try JSONDecoder().decode(AgentRun.self, from: Data(j.utf8)) }
        let running = try row(#"{"id": "j1", "worker": "job", "state": "running", "tail": ["GET / 200", "GET /app.js 200"]}"#)
        XCTAssertNil(running.jobEndText); XCTAssertNil(running.jobFailLine)
        let failed = try row(#"{"id": "j2", "worker": "job", "state": "failed", "exit": 3, "tail": ["ok", "Error: no such file", ""]}"#)
        XCTAssertEqual(failed.jobEndText, "failed \u{00b7} exit 3"); XCTAssertEqual(failed.jobFailLine, "Error: no such file")
        let done = try row(#"{"id": "j3", "worker": "workflow", "state": "done", "exit": 0, "tail": ["fine"]}"#)
        XCTAssertEqual(done.jobEndText, "done \u{00b7} exit 0"); XCTAssertNil(done.jobFailLine)
        XCTAssertEqual(try row(#"{"id": "j4", "worker": "job", "state": "stopped"}"#).jobEndText, "stopped")
        let service = try row(#"{"id": "s1", "worker": "service", "state": "running"}"#)
        XCTAssertEqual(service.workerTag, "Service"); XCTAssertFalse(service.isAgent)
        let agent = try row(#"{"id": "w1", "state": "failed", "tail": ["x"]}"#)
        XCTAssertNil(agent.jobEndText); XCTAssertNil(agent.jobFailLine)
    }

    func testElapsedText() {
        XCTAssertEqual(AgentRun.elapsedText(0), "0s")
        XCTAssertEqual(AgentRun.elapsedText(42.9), "42s")
        XCTAssertEqual(AgentRun.elapsedText(3599), "59m 59s")
        XCTAssertEqual(AgentRun.elapsedText(3720), "1h 02m")
        let running = AgentRun(id: "r", label: "r", startedAt: 1_000_000)
        XCTAssertEqual(running.elapsed(now: Date(timeIntervalSince1970: 1_010)), 10)
    }

    func testApplyMergesRunningFirstThenNewestFinishAndKeepsThemAll() {
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(AgentsPage(last: 2, agents: [AgentRun(id: "a", label: "A", state: "done", startedAt: 1, rev: 1), AgentRun(id: "b", label: "B", startedAt: 2, rev: 2)]))
        XCTAssertEqual(s.agents.map(\.id), ["b", "a"]); XCTAssertEqual(s.runningCount, 1)
        s.apply(AgentsPage(last: 4, agents: [AgentRun(id: "b", label: "B", state: "failed", startedAt: 2, rev: 3), AgentRun(id: "c", label: "C", state: "done", startedAt: 3, rev: 4)]))
        XCTAssertEqual(s.agents.map(\.id), ["c", "b", "a"], "newest first once none runs")
        XCTAssertEqual(s.agents[1].state, "failed"); XCTAssertEqual(s.runningCount, 0); XCTAssertEqual(s.last, 4)
        s.apply(AgentsPage(last: 100, agents: (0..<60).map { AgentRun(id: "n\($0)", label: "n", state: "done", startedAt: Double(100 + $0), rev: 100) }))
        XCTAssertEqual(s.agents.count, 63, "finished rows are never capped (#1644)")
        XCTAssertEqual(s.agents.first?.id, "n59")
        // the bridge started over (a new agents.json): its page is the whole list
        s.apply(AgentsPage(last: 1, agents: [AgentRun(id: "z", label: "Z", startedAt: 5, rev: 1)]))
        XCTAssertEqual(s.agents.map(\.id), ["z"]); XCTAssertEqual(s.last, 1)
    }

    // MARK: Running | Finished tabs (#1644)

    func testTabsSplitLiveFromFinishedNewestFinishFirst() throws {
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(AgentsPage(last: 5, agents: [
            AgentRun(id: "run", label: "R", state: "running", startedAt: 50, rev: 1),
            AgentRun(id: "wait", label: "W", state: "waiting", startedAt: 40, rev: 1),
            AgentRun(id: "pause", label: "P", state: "paused", startedAt: 60, rev: 1),
            AgentRun(id: "early-start-late-finish", label: "E", state: "done", startedAt: 1, endedAt: 900, finishedAt: 900, rev: 2),
            AgentRun(id: "late-start-early-finish", label: "L", state: "stopped", startedAt: 30, endedAt: 500, finishedAt: 500, rev: 3),
            AgentRun(id: "failed-no-finishedAt", label: "F", state: "failed", startedAt: 2, endedAt: 700, rev: 4),
        ], finished: 3))
        XCTAssertEqual(s.liveAgents.map(\.id), ["pause", "run", "wait"])
        XCTAssertEqual(s.finishedAgents.map(\.id), ["early-start-late-finish", "failed-no-finishedAt", "late-start-early-finish"], "the newest finish first; an older bridge's endedAt stands in")
        XCTAssertEqual(s.finishedCount, 3); XCTAssertFalse(s.hasOlder)
        // the running one finishes: it moves to Finished, at the top
        s.apply(AgentsPage(last: 6, agents: [AgentRun(id: "run", label: "R", state: "done", startedAt: 50, endedAt: 1000, finishedAt: 1000, rev: 6)], finished: 4))
        XCTAssertEqual(s.liveAgents.map(\.id), ["pause", "wait"])
        XCTAssertEqual(s.finishedAgents.first?.id, "run"); XCTAssertEqual(s.finishedCount, 4)
        // finishedAt decodes from the bridge's shape
        let a = try JSONDecoder().decode(AgentRun.self, from: Data(#"{"id": "x", "state": "done", "startedAt": 1, "endedAt": 5, "finishedAt": 7}"#.utf8))
        XCTAssertEqual(a.finishedAt, 7); XCTAssertEqual(a.finishTime, 7); XCTAssertTrue(a.finished)
    }

    func testTabIsKeptAcrossLaunches() {
        let d = defaults()
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertEqual(s.tab, .running, "Running by default")
        s.tab = .finished
        XCTAssertEqual(AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).tab, .finished, "reopens what was open")
        s.tab = .running
        XCTAssertEqual(AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).tab, .running)
    }

    /// #441: open rows, their held tier and each tab's top row come back after a relaunch; ids the bridge dropped go.
    func testOpenRowsHoldsAndTopRowAreKeptAcrossLaunchesAndPruned() {
        let d = defaults()
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        s.apply(AgentsPage(last: 2, agents: [AgentRun(id: "a", label: "A", startedAt: 1, rev: 1), AgentRun(id: "b", label: "B", state: "done", startedAt: 2, rev: 2)]))
        s.setExpanded("a", true, rank: 0); s.setExpanded("b", true, rank: 2); s.setExpanded("b", false, rank: 2)
        s.setTopRow("a", for: .running); s.setTopRow("b", for: .finished)
        let r = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertEqual(r.expanded, ["a"], "the open row comes back; the closed one does not")
        XCTAssertEqual(r.held, ["a": 0], "with the tier it had when he opened it")
        XCTAssertEqual(r.topRow(.running), "a"); XCTAssertEqual(r.topRow(.finished), "b")
        // the bridge started over without a or b: both are forgotten, and stay forgotten
        r.apply(AgentsPage(last: 1, agents: [AgentRun(id: "z", label: "Z", startedAt: 5, rev: 1)]))
        XCTAssertEqual(r.expanded, []); XCTAssertEqual(r.held, [:]); XCTAssertNil(r.topRow(.running)); XCTAssertNil(r.topRow(.finished))
        let again = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertEqual(again.expanded, []); XCTAssertNil(again.topRow(.running))
    }

    /// To-do #932: an agent that just left Now says where it went: the agents that finished in the last 10 minutes, newest
    /// first (never a job), with "stopped 2:05 PM".
    func testJustFinishedListsAgentsThatLeftNowInTheLastTenMinutes() {
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        let now = Date(timeIntervalSince1970: 1_796_310_000)
        let t = now.timeIntervalSince1970 * 1000, m = 60_000.0
        let stopped = { (id: String, at: Double, worker: String?) in AgentRun(id: id, label: id, state: "stopped", startedAt: at - 9 * m, endedAt: at, finishedAt: at, rev: 1, show: AgentShow(group: "finished", kind: "stopped", tone: "grey", line: "Stopped \u{b7} {when}", step: false), worker: worker) }
        s.apply(AgentsPage(last: 3, agents: [stopped("s1", t - 2 * m, "agent"), stopped("s2", t - 20 * m, "agent"), stopped("j1", t - m, "job")]))
        XCTAssertEqual(s.justFinished(now: now).map(\.id), ["s1"])
        s.reveal("s1")
        XCTAssertEqual(s.tab, .finished); XCTAssertTrue(s.expanded.contains("s1"), "Show in Finished opens its row")
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        XCTAssertEqual(AgentsStore.endedText(s.justFinished(now: now)[0], now: now, calendar: cal), "stopped 2:58 PM")
    }

    func testFinishedTextShowsDateAndTime() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let now = Date(timeIntervalSince1970: 1_796_342_400)   // 2026-12-04 00:00 UTC
        let ms = { (s: Double) in s * 1000 }
        // to-do #932: the board's one way (AgentsHelpers.clockAt), never "Today 14:05"
        XCTAssertEqual(AgentRun.finishedText(ms(1_796_342_400 + 3600 * 14 + 5 * 60), now: now.addingTimeInterval(3600 * 20), calendar: cal), "2:05 PM")
        XCTAssertEqual(AgentRun.finishedText(ms(1_796_342_400 + 3600 * 9 + 22 * 60), now: now.addingTimeInterval(3600 * 20), calendar: cal), "9:22 AM")
        XCTAssertEqual(AgentRun.finishedText(ms(1_796_342_400 - 3600 * 2), now: now.addingTimeInterval(60), calendar: cal), "Yesterday 10:00 PM")
        XCTAssertEqual(AgentRun.finishedText(ms(1_796_342_400 - 86400 * 2 - 3600 * 2), now: now, calendar: cal), "Dec 1 10:00 PM")
        XCTAssertEqual(AgentRun.finishedText(ms(1_764_633_600), now: now, calendar: cal), "Dec 2 2025 12:00 AM")
        XCTAssertEqual(AgentRun.clockText(ms(1_796_342_400 + 3600 * 12 + 60), calendar: cal), "12:01 PM")
    }

    func testShowOlderPagesTheArchiveFromTheStub() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAgents([["id": "live", "label": "Live", "state": "running", "startedAt": 1.0, "messages": []],
                        ["id": "recent", "label": "Recent", "state": "done", "startedAt": 1.0, "finishedAt": 9_000.0, "report": "R", "messages": []]])
        stub.setArchivedAgents((0..<70).map { ["id": "old\($0)", "label": "Old \($0)", "state": "done", "startedAt": 1.0, "finishedAt": Double(1_000 + $0), "report": "r\($0)", "messages": []] })
        let s = AgentsStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.finishedAgents.map(\.id), ["recent"]); XCTAssertEqual(s.finishedCount, 71); XCTAssertTrue(s.hasOlder)
        await s.loadOlder()
        XCTAssertEqual(s.finishedAgents.count, 51); XCTAssertTrue(s.hasOlder)
        XCTAssertEqual(s.finishedAgents[1].id, "old69")
        await s.loadOlder()
        XCTAssertEqual(s.finishedAgents.count, 71); XCTAssertFalse(s.hasOlder)
        XCTAssertEqual(s.finishedAgents.last?.id, "old0"); XCTAssertEqual(s.finishedAgents.last?.report, "r0")
        XCTAssertEqual(s.liveAgents.map(\.id), ["live"], "paging never touches Running")
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/agents?finished").map(\.path),
                       ["/v1/agents?finished=1&before=9000&limit=50", "/v1/agents?finished=1&before=1020&limit=50"])
    }

    func testModeIsClosedByDefaultAndKeptAcrossLaunches() {
        let d = defaults()
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertEqual(s.mode, .closed); XCTAssertFalse(s.isOpen)
        s.toggle(); XCTAssertEqual(s.mode, .open)
        XCTAssertEqual(AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).mode, .open, "reopens what was open")
        s.mode = .collapsed
        XCTAssertEqual(AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).mode, .collapsed)
        s.toggle(); XCTAssertEqual(s.mode, .closed, "the button closes a collapsed panel too")
        XCTAssertEqual(AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).mode, .closed)
    }

    func testPollsTheStubWithSince() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAgents([["id": "w1", "label": "One", "model": "opus", "state": "running", "startedAt": 1_790_000_000_000.0, "brief": "b", "messages": []]])
        let s = AgentsStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.agents.map(\.label), ["One"]); XCTAssertEqual(s.last, 1); XCTAssertTrue(s.loaded); XCTAssertFalse(s.unsupported)
        await s.poll()
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/agents").map(\.path), ["/v1/agents?since=0", "/v1/agents?since=1"])
        XCTAssertEqual(s.agents.count, 1, "an empty page keeps the list")
    }

    func testAnOlderBridgeWithoutTheRouteSaysSo() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let s = AgentsStore(makeClient: { self.client(stub.url + "/old") }, defaults: defaults())   // the stub answers 404 off its routes
        await s.poll()
        XCTAssertTrue(s.unsupported); XCTAssertTrue(s.agents.isEmpty)
    }

    // MARK: Pause/Resume (#1586)

    func testPausedRowsStayOnTopAndPendingDecodes() throws {
        let a = try JSONDecoder().decode(AgentRun.self, from: Data(#"{"id": "p", "state": "paused", "pending": "resume"}"#.utf8))
        XCTAssertTrue(a.paused); XCTAssertFalse(a.running); XCTAssertEqual(a.pending, "resume")
        let list = AgentsStore.ordered([AgentRun(id: "new-done", label: "d", state: "done", startedAt: 9), AgentRun(id: "old-paused", label: "p", state: "paused", startedAt: 1)])
        XCTAssertEqual(list.map(\.id), ["old-paused", "new-done"])
    }

    // MARK: Working's tier (#1836)

    func testWorkingSortsByRankThenNewestStartAndAnOpenRowKeepsItsTier() throws {
        let json = """
        {"last": 3, "agents": [
          {"id": "grey", "label": "g", "state": "stopped", "startedAt": 50, "rev": 1, "show": {"group": "working", "kind": "stopped-early", "tone": "grey", "line": "x", "rank": 2}},
          {"id": "wait", "label": "w", "state": "waiting", "startedAt": 40, "rev": 1, "show": {"group": "working", "kind": "waiting", "tone": "green", "line": "x", "rank": 1}},
          {"id": "act-old", "label": "o", "state": "running", "startedAt": 10, "rev": 1, "show": {"group": "working", "kind": "working", "tone": "green", "line": "x", "rank": 0}},
          {"id": "act-new", "label": "n", "state": "running", "startedAt": 30, "rev": 1, "show": {"group": "working", "kind": "working", "tone": "green", "line": "x", "rank": 0}},
          {"id": "bad", "label": "b", "state": "running", "startedAt": 5, "rev": 1, "show": {"group": "working", "kind": "working", "tone": "green", "line": "x", "rank": 99}}
        ]}
        """
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:1") }, defaults: defaults())
        s.apply(try JSONDecoder().decode(AgentsPage.self, from: Data(json.utf8)))
        XCTAssertEqual(s.workingAgents.map(\.id), ["act-new", "act-old", "bad", "wait", "grey"], "rank, then the newest start; a bad rank counts as 0")
        // he opened act-new while it was rank 0; it then went to waiting (1) and wait went to working (0)
        let moved = s.agents.map { a -> AgentRun in
            var b = a
            if a.id == "act-new" { b.show?.rank = 1 }
            if a.id == "wait" { b.show?.rank = 0 }
            return b
        }
        let order = AgentsStore.ordered(moved).filter { $0.shown.group == "working" }
        XCTAssertEqual(order.map(\.id), ["wait", "act-old", "bad", "act-new", "grey"])
        XCTAssertEqual(AgentsStore.workingOrder(order, held: ["act-new": 0]).map(\.id), ["wait", "act-new", "act-old", "bad", "grey"], "the open row stays in its tier")
        // an older bridge sends no rank: the newest start, as before
        let old = try JSONDecoder().decode(AgentShow.self, from: Data(#"{"group": "working", "kind": "waiting", "tone": "green", "line": "x"}"#.utf8))
        XCTAssertEqual(old.rank, 0)
    }

    func testPauseAsksTheDecisionListenerShowsRequestedUntilTheStateMoves() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setDecides()
        stub.setAgents([["id": "piano-sync", "label": "Piano sync", "state": "running", "startedAt": 1_790_000_000_000.0, "messages": []]])
        let s = AgentsStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        await s.request(.pause, for: "piano-sync")
        XCTAssertNil(s.actionError)
        XCTAssertEqual(s.agents.first?.pending, "pause", "the row says pause requested at once")
        XCTAssertTrue(s.agents.first?.running ?? false, "asking pauses nothing by itself")
        let posts = stub.requests(method: "POST", pathPrefix: "/v1/agents/")
        XCTAssertEqual(posts.map(\.path), ["/v1/agents/piano-sync/action"])
        XCTAssertEqual(posts.first?.body, #"{"action":"pause"}"#)
        // the main session pauses it (--agent-paused): the bridge drops `pending`
        stub.setAgents([["id": "piano-sync", "label": "Piano sync", "state": "paused", "startedAt": 1_790_000_000_000.0, "messages": []]])
        await s.poll()
        XCTAssertEqual(s.agents.first?.paused, true); XCTAssertNil(s.agents.first?.pending)
        await s.request(.resume, for: "piano-sync")
        XCTAssertEqual(s.agents.first?.pending, "resume")
    }

    func testARefusedOrUnroutableRequestSaysSo() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAgents([["id": "w", "label": "W", "state": "running", "startedAt": 1.0, "messages": []]])
        let s = AgentsStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        await s.request(.pause, for: "w")
        XCTAssertEqual(s.actionError, "This bridge takes no requests from here.", "no decision listener: nothing is sent")
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: "/v1/agents/").isEmpty)
        stub.setDecides(); stub.setAgentActionStatus(403)
        await s.request(.pause, for: "w")
        XCTAssertEqual(s.actionError, "stub refused", "the bridge's own words, never the app's (to-do #195)")
        XCTAssertNil(s.agents.first?.pending)
        stub.setAgentActionStatus(200)
        let viaMonitor = AgentsStore(makeClient: { self.client(stub.url) }, defaults: defaults(), decideUrl: { stub.url })
        await viaMonitor.poll()
        await viaMonitor.request(.pause, for: "w")
        XCTAssertNil(viaMonitor.actionError); XCTAssertEqual(viaMonitor.agents.first?.pending, "pause")
    }

    // MARK: States (#1702): the bridge's `show`

    private func row(_ json: String) throws -> AgentRun { try JSONDecoder().decode(AgentRun.self, from: Data(json.utf8)) }

    func testDecodesShowShipAskUnsavedAndTheTimes() throws {
        let a = try row(#"""
        {"id": "b", "state": "stopped", "startedAt": 1000, "endedAt": 9000, "finishedAt": 9000, "lastAt": 8000, "stateAt": 9000,
         "show": {"group": "look", "kind": "stopped-early", "tone": "orange", "line": "Stopped early, no report. Left 6 unsaved files in chat-app.", "step": false},
         "ship": {"state": "pending", "text": "", "at": 9500}, "unsaved": {"n": 6, "repo": "chat-app"}, "ask": {"id": "c1", "kind": "permission", "what": "Run a shell command"}}
        """#)
        XCTAssertEqual(a.show, AgentShow(group: "look", kind: "stopped-early", tone: "orange", line: "Stopped early, no report. Left 6 unsaved files in chat-app.", step: false))
        XCTAssertEqual(a.lastAt, 8000); XCTAssertEqual(a.stateAt, 9000)
        XCTAssertEqual(a.ship, AgentShip(state: "pending", text: "", at: 9500)); XCTAssertEqual(a.unsaved?.text, "Left 6 unsaved files in chat-app.")
        XCTAssertEqual(a.ask?.what, "Run a shell command")
        XCTAssertTrue(a.ended, "its state ended"); XCTAssertFalse(a.finished, "but it stays under Now until seen")
        XCTAssertEqual(AgentUnsaved(n: 1, repo: "x").text, "Left 1 unsaved file in x.")
        // missing or broken ones: the row still decodes, and shows the fallback
        let bare = try row(#"{"id": "x", "state": "waiting", "show": {"group": 3}, "ship": "soon", "unsaved": [], "lastAt": "x"}"#)
        XCTAssertNil(bare.show); XCTAssertNil(bare.ship); XCTAssertNil(bare.unsaved); XCTAssertNil(bare.ask); XCTAssertNil(bare.lastAt)
        XCTAssertEqual(bare.shown, AgentShow(group: "working", kind: "waiting", tone: "green", line: "Unknown state"))
        let odd = try row(#"{"id": "y", "state": "done", "show": {"group": "nowhere", "line": "?"}}"#)
        XCTAssertEqual(odd.shown.kind, "done", "a group this build does not know falls back to its state"); XCTAssertEqual(odd.shown.line, "Unknown state")
        let partial = try row(#"{"id": "z", "show": {"group": "idle", "line": "Waiting its turn"}}"#)
        XCTAssertEqual(partial.shown, AgentShow(group: "idle", kind: "", tone: "grey", line: "Waiting its turn", step: true))
    }

    /// #1786: a batch job's count. The bar decodes from show.bar; a missing, zero-total or broken one is no bar; the row
    /// still decodes either way, and its sentence fills like any other.
    func testProgressBarDecodesAndClampsAndABadOneIsNone() throws {
        let a = try row(#"""
        {"id": "n64", "label": "N64 regression", "state": "running", "startedAt": 1000, "lastAt": 50000,
         "progress": {"done": 37, "total": 120, "item": "Mario Kart 64 track 5", "unit": "songs", "at": 50000},
         "show": {"group": "working", "kind": "working", "tone": "green", "line": "37 of 120 songs \u00b7 last: Mario Kart 64 track 5 \u00b7 {last-ago}", "step": false, "bar": {"done": 37, "total": 120}}}
        """#)
        XCTAssertEqual(a.shown.bar, AgentBar(done: 37, total: 120))
        XCTAssertEqual(a.shown.bar?.fraction ?? 0, 37.0 / 120.0, accuracy: 1e-9)
        XCTAssertEqual(a.line(now: Date(timeIntervalSince1970: 62)), "37 of 120 songs \u{b7} last: Mario Kart 64 track 5 \u{b7} just now")
        XCTAssertEqual(AgentBar(done: 130, total: 120).fraction, 1, "past the total: full")
        XCTAssertEqual(AgentBar(done: 0, total: 120).fraction, 0)
        for bad in [#""bar": {"done": 3, "total": 0}"#, #""bar": {"done": -1, "total": 9}"#, #""bar": "half""#, #""bar": {"done": "x", "total": 9}"#] {
            let r = try row(#"{"id": "b", "state": "running", "show": {"group": "working", "kind": "working", "tone": "green", "line": "x", "# + bad + "}}")
            XCTAssertNil(r.shown.bar, bad); XCTAssertEqual(r.shown.line, "x", bad)
        }
        XCTAssertNil(try row(#"{"id": "c", "state": "running", "show": {"group": "working", "line": "Working"}}"#).shown.bar, "an older bridge sends none")
    }

    func testFallbackWordsAndTheClockOfARowThatHasNotEnded() {
        let words = ["running", "waiting", "queued", "paused", "done", "failed", "stopped", "napping"].map { AgentRun(id: $0, label: $0, state: $0, startedAt: 1).fallbackShow }
        XCTAssertEqual(words.map(\.group), ["working", "working", "idle", "idle", "finished", "finished", "finished", "idle"], "no show: placed by its state")
        XCTAssertEqual(words.map(\.tone), ["green", "green", "grey", "grey", "grey", "red", "grey", "grey"]); XCTAssertEqual(words.last?.kind, "unknown")
        XCTAssertEqual(Set(words.map(\.line)), ["Unknown state"], "never words of the app's own (to-do #195)")
        let now = Date(timeIntervalSince1970: 10_000)
        XCTAssertEqual(AgentRun(id: "w", label: "w", state: "waiting", startedAt: 10_000_000 - 22 * 60_000).elapsed(now: now), 22 * 60, "a waiting row read 0s")
        XCTAssertEqual(AgentRun(id: "q", label: "q", state: "queued", startedAt: 10_000_000 - 60_000).elapsed(now: now), 60)
        XCTAssertEqual(AgentRun(id: "p", label: "p", state: "paused", startedAt: 1000, endedAt: 61_000).elapsed(now: now), 60, "a paused row's clock stands")
        XCTAssertEqual(AgentRun(id: "s", label: "s", state: "stopped", startedAt: 1000).elapsed(now: now), 0)
    }

    /// tests/fixtures/parity/agents.json: the table web/agents.js is held to as well (tests/parity-text.test.mjs).
    func testTheSharedFixtureGroupToneAndSentence() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let f = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("tests/fixtures/parity/agents.json"))) as! [String: Any]
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: f["tz"] as! String)!
        let now = Date(timeIntervalSince1970: (f["now"] as! Double) / 1000)
        var seen = 0
        for c in (f["rows"] as! [[String: Any]]) + (f["bare"] as! [[String: Any]]) {
            let a = try JSONDecoder().decode(AgentRun.self, from: JSONSerialization.data(withJSONObject: c["row"]!))
            let what = c["what"] as! String
            XCTAssertEqual(a.shown.group, c["group"] as? String, what); XCTAssertEqual(a.shown.tone, c["tone"] as? String, what)
            XCTAssertEqual(a.shown.kind, c["kind"] as? String, what)
            XCTAssertEqual(a.line(now: now, calendar: cal), c["text"] as? String, what)
            let bar = ((c["row"] as? [String: Any])?["show"] as? [String: Any])?["bar"] as? [String: Int]
            XCTAssertEqual(a.shown.bar, bar.map { AgentBar(done: $0["done"]!, total: $0["total"]!) }, what)
            seen += 1
        }
        XCTAssertGreaterThan(seen, 30)
        for c in f["spans"] as! [[String: Any]] {
            let ms = c["ms"] as! Double
            XCTAssertEqual(AgentRun.spanText(ms), c["span"] as? String); XCTAssertEqual(AgentRun.agoText(ms), c["ago"] as? String)
        }
    }

    private func stateRows(_ now: Double = 1_796_310_000_000) -> [AgentRun] {
        let m = 60_000.0
        return [
            AgentRun(id: "card", label: "C", state: "running", startedAt: now - 14 * m, show: AgentShow(group: "look", kind: "card", tone: "orange", line: "Waiting for your OK: Run a shell command")),
            AgentRun(id: "early", label: "E", state: "stopped", startedAt: now - 31 * m, endedAt: now - 5 * m, finishedAt: now - 5 * m, show: AgentShow(group: "look", kind: "stopped-early", tone: "orange", line: "Stopped early, no report.", step: false)),
            AgentRun(id: "work", label: "W", state: "running", startedAt: now - 9 * m, show: AgentShow(group: "working", kind: "working", tone: "green", line: "Working \u{b7} last step {last-ago}"), lastAt: now - m),
            AgentRun(id: "wait", label: "T", state: "waiting", startedAt: now - 22 * m, show: AgentShow(group: "working", kind: "waiting", tone: "green", line: "Working: waiting on its tests or build \u{b7} {state}", step: false), stateAt: now - 8 * m),
            AgentRun(id: "queued", label: "Q", state: "queued", startedAt: now - 60 * m, show: AgentShow(group: "idle", kind: "queued", tone: "grey", line: "Waiting its turn")),
            AgentRun(id: "paused", label: "P", state: "paused", startedAt: now - 90 * m, endedAt: now - 80 * m, show: AgentShow(group: "idle", kind: "paused", tone: "grey", line: "Paused until you resume it.")),
            AgentRun(id: "plan", label: "D", state: "done", startedAt: now - 79 * m, endedAt: now - 68 * m, finishedAt: now - 68 * m, show: AgentShow(group: "finished", kind: "done", tone: "grey", line: "Done \u{b7} {when}", step: false)),
            AgentRun(id: "send", label: "S", state: "done", startedAt: now - 300 * m, endedAt: now - 200 * m, finishedAt: now - 200 * m, show: AgentShow(group: "finished", kind: "to-install", tone: "orange", line: "Done, not on your iPad yet \u{b7} {when}", step: false), ship: AgentShip(state: "pending")),
        ]
    }

    /// To-do #980: the queued rows' group says "Queued", as the board does (it said "Not started").
    func testNowGroupTitlesMatchTheBoard() {
        XCTAssertEqual(AgentsStore.nowGroups.map(\.title), ["Working", "Paused", "Queued"], "to-do #1054: no Needs a look")
        XCTAssertEqual(AgentsStore.groupTitle("idle"), "Queued")
    }

    func testNowHasThreeGroupsAndFinishedListsWorkNotInstalledFirst() {
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(AgentsPage(last: 9, agents: stateRows(), finished: 61))
        XCTAssertEqual(s.lookAgents.map(\.id), ["card", "early"]); XCTAssertEqual(s.workingAgents.map(\.id), ["work", "wait"]); XCTAssertEqual(s.idleAgents.map(\.id), ["queued"]); XCTAssertEqual(s.pausedAgents.map(\.id), ["paused"], "to-do #932: a paused agent is under Paused, not Queued")
        XCTAssertEqual(s.liveAgents.count, 6, "a row that stopped early is under Now, not Finished")
        XCTAssertEqual(s.finishedAgents.map(\.id), ["send", "plan"], "work not on his iPad yet first, though it finished earlier")
        XCTAssertEqual(s.lookCount, 2); XCTAssertEqual(s.runningCount, 2, "a waiting row counts as working")
        XCTAssertEqual(s.finishedCount, 60, "the bridge counts the stopped-early row as finished; the tab does not")
        XCTAssertEqual(s.nowTitle(), "Now 6 \u{b7} 2 need a look"); XCTAssertEqual(s.nowTitle(short: true), "Now 6 \u{26A0}2"); XCTAssertEqual(s.finishedTitle, "Finished 60")
        s.apply(AgentsPage(last: 10, agents: [AgentRun(id: "card", label: "C", state: "running", startedAt: 5, rev: 10, show: AgentShow(group: "working", kind: "working", tone: "green", line: "Working"))]))
        XCTAssertEqual(s.nowTitle(), "Now 6 \u{b7} 1 needs a look")
        let empty = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        XCTAssertEqual(empty.nowTitle(), "Now"); XCTAssertEqual(empty.finishedTitle, "Finished 0")
    }

    /// The Work counts are the bridge's (`counts.now`): agents only, never every unfinished row; Finished has no number.
    func testTheTitlesPrintTheBridgesCounts() throws {
        let s = AgentsStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(AgentsPage(last: 9, agents: stateRows(), finished: 61, counts: AgentCounts(finished: 61, now: AgentNowCounts(agents: 4, queued: 2, needsYou: 1, jobsOwn: 2, jobsUnder: 11, services: 3))))
        XCTAssertEqual(s.nowTitle(), "Now \u{b7} 4 agents \u{b7} 1 needs you \u{b7} 2 queued"); XCTAssertEqual(s.nowTitle(short: true), "Now \u{b7} 4 \u{26A0}1")
        XCTAssertEqual(s.finishedTitle, "Finished")
        XCTAssertEqual(AgentNowCounts(agents: 1).title(), "Now \u{b7} 1 agent"); XCTAssertEqual(AgentNowCounts(agents: 0).title(), "Now \u{b7} idle")
        XCTAssertEqual(AgentNowCounts(agents: 3, needsYou: 2).title(), "Now \u{b7} 3 agents \u{b7} 2 need you")
        let page = try JSONDecoder().decode(AgentsPage.self, from: Data(#"{"last":1,"agents":[],"counts":{"finished":2,"finishedAll":3,"finishedToday":1,"now":{"agents":4,"queued":1,"needsYou":2,"jobsOwn":3,"jobsUnder":5,"services":6,"servicesDown":1}}}"#.utf8))
        XCTAssertEqual(page.counts?.now, AgentNowCounts(agents: 4, queued: 1, needsYou: 2, jobsOwn: 3, jobsUnder: 5, services: 6, servicesDown: 1)); XCTAssertEqual(page.counts?.finishedToday, 1)
        s.apply(AgentsPage(last: 10, agents: [], finished: 61, counts: AgentCounts(finished: 61)))   // an older bridge again: the old titles
        XCTAssertEqual(s.finishedTitle, "Finished 61")
    }

    func testSeenAsksTheDecisionListenerAndTheRowMovesToFinished() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setDecides()
        stub.setAgents([["id": "scroll", "label": "Piano: scroll fix", "state": "stopped", "startedAt": 1_790_000_000_000.0, "endedAt": 1_790_000_100_000.0, "messages": [],
                         "show": ["group": "look", "kind": "stopped-early", "tone": "orange", "line": "Stopped early, no report.", "step": false] as [String: Any]]])
        let s = AgentsStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.lookAgents.map(\.id), ["scroll"]); XCTAssertEqual(s.finishedAgents.count, 0)
        await s.request(.seen, for: "scroll")
        XCTAssertNil(s.actionError)
        let posts = stub.requests(method: "POST", pathPrefix: "/v1/agents/")
        XCTAssertEqual(posts.map(\.path), ["/v1/agents/scroll/action"]); XCTAssertEqual(posts.first?.body, #"{"action":"seen"}"#)
        XCTAssertEqual(s.lookCount, 0); XCTAssertEqual(s.finishedAgents.map(\.id), ["scroll"]); XCTAssertNil(s.agents.first?.pending)
        stub.setAgentActionStatus(403)
        await s.request(.seen, for: "scroll")
        XCTAssertEqual(s.actionError, "stub refused")
    }

    /// #1653: the row's strip shows the newest pictures first, at most four; the bridge keeps them oldest first.
    func testRowPicturesNewestFirstAtMostFour() throws {
        let json = #"{"id": "p", "images": [{"id": "img_1", "w": 800, "h": 600, "at": 1}, {"id": "img_2", "at": 2}, {"id": "img_3", "at": 3}, {"id": "img_4", "at": 4}, {"id": "img_5", "at": 5}, {"id": "img_6", "w": 10, "h": 20, "at": 6}]}"#
        let a = try JSONDecoder().decode(AgentRun.self, from: Data(json.utf8))
        XCTAssertEqual(a.images?.count, 6)
        XCTAssertEqual(a.rowImages.map(\.id), ["img_6", "img_5", "img_4", "img_3"])
        XCTAssertEqual(a.rowImages.first?.aspect, 0.5)
        XCTAssertEqual(AgentRun.rowImagesMax, 4)
        XCTAssertEqual(AgentRun(id: "none", label: "x", startedAt: 0).rowImages, [])
    }
}
