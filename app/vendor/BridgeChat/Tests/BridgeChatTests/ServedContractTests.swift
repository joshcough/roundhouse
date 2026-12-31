import XCTest
@testable import BridgeChat

/// The served-rows contract (docs/plans/2026-12-12-convention-audit.md B1, B2, E2; to-do #126): tests/contract/served.json
/// is made by the bridge's own code (tools/served-contract.mjs). The app decodes each `served` page and must draw the
/// `expect` the bridge decided: a to-do's tag and the taps it offers, the For you count, an agent's kind, its taps and the
/// Finished count, a card's head and buttons. A value from a newer bridge it does not know is unknown with no tap.
@MainActor
final class ServedContractTests: XCTestCase {
    static let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()   // swift/Tests/BridgeChatTests
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tests/contract/served.json")

    private func client() -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }
    private func defaults() -> UserDefaults { let n = "served-contract-\(UUID().uuidString)"; return UserDefaults(suiteName: n)! }

    private func load() throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: Self.file)) as? [String: Any])
    }
    private func data(_ v: Any) throws -> Data { try JSONSerialization.data(withJSONObject: v) }
    private func dict(_ j: [String: Any], _ path: String...) -> [String: Any] {
        path.reduce(j) { ($0[$1] as? [String: Any]) ?? [:] }
    }

    func testTodosDrawTheBridgesTagTapsAndCounts() throws {
        let j = try load(), sec = dict(j, "todos")
        let page = try JSONDecoder().decode(TodosPage.self, from: data(sec["served"]!))
        let rows = try XCTUnwrap(page.todos)
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        XCTAssertEqual(rows.count, want.count)
        for (t, w) in zip(rows, want) {
            XCTAssertEqual(t.id, w["id"] as? Int)
            XCTAssertEqual(t.tag, w["tag"] as? String, "#\(t.id)")
            XCTAssertEqual(t.handActions, w["actions"] as? [String], "#\(t.id)")
            XCTAssertEqual(t.ord, w["ord"] as? Int, "#\(t.id)")
        }
        // the live mismatch: a CI row is tagged CI and has no tick box (the bridge refuses the tick)
        let ci = try XCTUnwrap(rows.first { $0.id == 8 })
        XCTAssertEqual(ci.tag, "CI"); XCTAssertFalse(ci.canHandAct)
        let store = TodosStore(makeClient: { self.client() }, defaults: defaults())
        store.apply(page)
        XCTAssertEqual(store.forYouCount, dict(sec, "expect", "counts")["forYou"] as? Int)
        XCTAssertEqual(store.todos.map(\.id), rows.map(\.id), "the bridge's order is kept")
    }

    /// To-do #283: the detail's parts are the served ones; an old run-on row comes cut into them.
    func testTodosDrawTheBridgesParts() throws {
        let sec = dict(try load(), "todos")
        let rows = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(sec["served"]!)).todos)
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        for (t, w) in zip(rows, want) {
            let p = w["parts"] as? [String: Any]
            XCTAssertEqual(t.hasParts, p != nil, "#\(t.id)")
            XCTAssertEqual(t.why, p?["why"] as? String, "#\(t.id)")
            XCTAssertEqual(t.steps, (p?["steps"] as? [String]) ?? [], "#\(t.id)")
            XCTAssertEqual(t.doneWhen, p?["doneWhen"] as? String, "#\(t.id)")
        }
        XCTAssertEqual(rows.filter(\.hasParts).map(\.id), [25, 26, 27])
    }

    /// To-do #295: each step's state and whether his tap ticks them are the served ones.
    func testTodosDrawTheBridgesStepState() throws {
        let sec = dict(try load(), "todos")
        let rows = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(sec["served"]!)).todos)
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        for (t, w) in zip(rows, want) {
            let st = (w["stepState"] as? [[String: Any]]) ?? []
            XCTAssertEqual(t.stepTicks, (w["stepTicks"] as? Bool) ?? false, "#\(t.id)")
            XCTAssertEqual(t.stepState, st.map { TodoStepState(done: ($0["done"] as? Bool) ?? false, tell: ($0["tell"] as? Bool) ?? false, input: $0["input"] as? String, value: $0["value"] as? String, by: $0["by"] as? String) }, "#\(t.id)")
        }
        let r = try XCTUnwrap(rows.first { $0.id == 27 })
        XCTAssertEqual(r.stepsProgress, "3/4")
        XCTAssertEqual(r.stepAt(2).value, "sam_k")
        XCTAssertEqual(r.stepAt(9), TodoStepState(), "a step not served reads unticked")
    }

    /// Story #324: a recurring row draws its repeats chip on its own line (never under "waits on"), offers Pause or Resume
    /// from the served taps, and a tick of a due one stays open (the bridge re-arms it); a finished run is a done row.
    func testTodosDrawTheBridgesRecurringRows() throws {
        let sec = dict(try load(), "todos")
        let rows = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(sec["served"]!)).todos)
        let armed = try XCTUnwrap(rows.first { $0.id == 31 }), due = try XCTUnwrap(rows.first { $0.id == 32 })
        let paused = try XCTUnwrap(rows.first { $0.id == 33 }), run = try XCTUnwrap(rows.first { $0.id == 34 })
        XCTAssertTrue(armed.repeating); XCTAssertFalse(armed.repeatPaused)
        XCTAssertTrue(paused.repeatPaused)
        XCTAssertFalse(run.repeating); XCTAssertEqual(run.runOf, 31)
        XCTAssertEqual(armed.chips.filter(\.repeats).count, 1)
        XCTAssertTrue(armed.chips.first?.text.hasPrefix("daily 07:00 · next ") == true)
        XCTAssertEqual(paused.chips.first?.text, "mon 09:00 · paused")
        XCTAssertTrue(armed.handActions.contains("pause")); XCTAssertFalse(armed.canHandAct, "not due: no tick")
        XCTAssertTrue(paused.handActions.contains("resume"))
        XCTAssertTrue(due.canHandAct)
        XCTAssertTrue(run.done); XCTAssertEqual(run.handActions, ["delete"])
        XCTAssertEqual(run.closesLine, "Run 2 of #31 · daily 07:00 · Dec 13 07:12")
    }

    func testTodosFromANewerBridgeAreUnknownWithNoTap() throws {
        let u = dict(try load(), "unknown")
        let page = try JSONDecoder().decode(TodosPage.self, from: data(u["todos"]!))
        let want = try XCTUnwrap(u["expectTodos"] as? [[String: Any]])
        XCTAssertEqual(page.todos?.map(\.tag), want.map { $0["tag"] as? String ?? "" })
        XCTAssertEqual(page.todos?.map(\.handActions), want.map { $0["actions"] as? [String] ?? ["?"] })
        XCTAssertEqual(page.todos?.first?.canHandAct, false)
    }

    func testAgentsDrawTheBridgesKindTapsAndFinishedCount() throws {
        let sec = dict(try load(), "agents")
        let page = try JSONDecoder().decode(AgentsPage.self, from: data(sec["served"]!))
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        XCTAssertEqual(page.agents.count, want.count)
        for (a, w) in zip(page.agents, want) {
            XCTAssertEqual(a.id, w["id"] as? String)
            XCTAssertEqual(a.shown.kind, w["kind"] as? String, a.id)
            XCTAssertEqual(a.shown.group, w["group"] as? String, a.id)
            XCTAssertEqual(a.taps, w["actions"] as? [String], a.id)
            XCTAssertEqual(a.system, w["system"] as? Bool, a.id)
            XCTAssertTrue(AgentLook.known(a.shown.kind), "the app has an icon for \(a.shown.kind)")
        }
        let store = AgentsStore(makeClient: { self.client() }, defaults: defaults())
        store.apply(page)
        XCTAssertFalse(store.agents.contains { $0.system }, "system jobs are not listed")
        XCTAssertEqual(store.finishedCount, dict(sec, "expect", "counts")["finished"] as? Int)
    }

    func testAnAgentKindFromANewerBridgeIsUnknownWithNoTap() throws {
        let u = dict(try load(), "unknown")
        let page = try JSONDecoder().decode(AgentsPage.self, from: data(u["agents"]!))
        let a = try XCTUnwrap(page.agents.first)
        XCTAssertFalse(AgentLook.known(a.shown.kind))
        XCTAssertEqual(AgentLook.symbol(a.shown.kind), "questionmark.circle")
        XCTAssertEqual(a.taps, [])
    }

    func testCardsDrawTheBridgesHeadAndButtons() throws {
        let sec = dict(try load(), "asks")
        let cards = try JSONDecoder().decode([AskCard].self, from: data(sec["served"]!))
        let want = try XCTUnwrap(sec["expect"] as? [[String: Any]])
        XCTAssertEqual(cards.count, want.count)
        for (c, w) in zip(cards, want) {
            XCTAssertEqual(c.headline, w["head"] as? String, c.id)
            XCTAssertEqual(c.allowLabel, w["allow"] as? String, c.id)
            XCTAssertEqual(c.denyLabel, w["deny"] as? String, c.id)
            XCTAssertEqual(c.isRetry, w["retry"] as? Bool, c.id)
        }
        // the live mismatch: a refused worker's card offers Retry, not "Allow once" on "Auto mode blocked"
        let r = try XCTUnwrap(cards.first { $0.id == "retry" })
        XCTAssertEqual(r.allowLabel, "Retry")
    }

    // MARK: slice 2 (to-do #179)

    private func tabKey(_ t: TodosTab) -> String { switch t { case .open: "open"; case .claude: "claude"; case .later: "later"; case .done: "done" } }
    /// The bridge's tab as this app files it: Catch up rows sit under Done.
    private func appTab(_ served: String) -> String { ["forYou": "open", "forClaude": "claude", "open": "later", "catchUp": "done", "done": "done"][served] ?? "later" }

    func testTodosDrawTheBridgesTabBlockedAndStatus() throws {
        let sec = dict(try load(), "todos")
        let rows = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(sec["served"]!)).todos)
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        for (t, w) in zip(rows, want) {
            XCTAssertEqual(tabKey(t.appTab), appTab(w["tab"] as? String ?? ""), "#\(t.id)")
            XCTAssertEqual(t.isBlocked, w["blocked"] as? Bool, "#\(t.id)")
            let st = w["status"] as? [String: Any]
            XCTAssertEqual(t.status?.text, st?["text"] as? String, "#\(t.id)")
            XCTAssertEqual(t.status?.tone, st?["tone"] as? String, "#\(t.id)")
            XCTAssertEqual(t.questionStatus, st?["text"] as? String, "#\(t.id): the chip is the bridge's words")
        }
        // one wording: Claude's own close reads "Claude decided" everywhere
        XCTAssertEqual(rows.first { $0.id == 16 }?.questionStatus, "Claude decided")
        let u = dict(try load(), "unknown")
        let odd = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(u["todoTabs"]!)).todos)
        let wantOdd = try XCTUnwrap(u["expectTodoTabs"] as? [[String: Any]])
        XCTAssertEqual(odd.map { tabKey($0.appTab) }, wantOdd.map { appTab($0["tab"] as? String ?? "") }, "a tab or kind this app does not know is Later, never For you")
    }

    func testAgentsKeepTheBridgesFinishTimeAndAStatelessRowIsUnknown() throws {
        let sec = dict(try load(), "agents")
        let page = try JSONDecoder().decode(AgentsPage.self, from: data(sec["served"]!))
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        for (a, w) in zip(page.agents, want) { XCTAssertEqual(a.finishedAt, (w["finishedAt"] as? NSNumber)?.doubleValue, a.id) }
        let u = dict(try load(), "unknown")
        let broken = try XCTUnwrap(try JSONDecoder().decode(AgentsPage.self, from: data(u["agentsNoState"]!)).agents.first)
        let w = try XCTUnwrap((u["expectAgentsNoState"] as? [[String: Any]])?.first)
        XCTAssertEqual(broken.state, w["state"] as? String)
        XCTAssertEqual(broken.shown.kind, w["kind"] as? String)
        XCTAssertEqual(broken.shown.group, w["group"] as? String)
    }

    func testTheAIStateLineIsTheBridgesDeafIncludedAndAnUnknownStateIsNeverOffline() throws {
        let j = try load()
        let ai = try XCTUnwrap(j["ai"] as? [[String: Any]])
        XCTAssertEqual(ai.count, 4)
        for x in ai {
            let sv = try XCTUnwrap(x["served"] as? [String: Any]), state = try XCTUnwrap(sv["aiState"] as? String)
            let status = try JSONDecoder().decode(BridgeStatus.self, from: data(sv))
            XCTAssertEqual(status.aiText?.label, (x["expect"] as? [String: Any])?["label"] as? String, state)
            let line = AIText.line(state: status.aiState, text: status.aiText, live: nil, seenAt: 1_700_000_000_000)
            if state == "offline" { XCTAssertNil(AIText.line(state: state, text: status.aiText, live: nil, seenAt: nil), "no session ever listened there: Claude answers by itself") }
            switch state {
            case "live": XCTAssertNil(line)
            case "busy": XCTAssertEqual(line, AIText.busy)
            case "offline": XCTAssertEqual(line?.hasPrefix("AI offline"), true)
            default: XCTAssertEqual(line, status.aiText?.label, "\(state) shows the bridge's words, not offline")
            }
        }
        let deaf = AIText.line(state: "deaf", text: nil, live: false, seenAt: nil)
        XCTAssertEqual(deaf, AIStateText.unknown.label, "deaf from a bridge with no words is unknown, never 'offline'")
        let un = dict(j, "unknown", "ai")
        let want = try XCTUnwrap(un["expect"] as? [String: Any])
        XCTAssertEqual(AIStateText.unknown, AIStateText(label: want["label"] as? String ?? "", tip: want["tip"] as? String ?? "", warning: want["warning"] as? String))
        XCTAssertEqual(AIText.line(state: un["aiState"] as? String, text: nil, live: false, seenAt: nil), AIStateText.unknown.label)
    }

    func testAQuoteNamesTheBridgesWho() throws {
        let j = try load(), sec = dict(j, "replies")
        let refs = try JSONDecoder().decode([ReplyRef].self, from: data(sec["served"]!))
        XCTAssertEqual(refs.map(\.who), sec["expect"] as? [String])
        let odd = try JSONDecoder().decode(ReplyRef.self, from: data(dict(j, "unknown", "reply")["served"]!))
        XCTAssertEqual(odd.who, dict(j, "unknown", "reply")["expect"] as? String)
    }

    func testChangesKeepTheServedRoleAndANoneSentIsUnknown() throws {
        let j = try load(), sec = dict(j, "changes")
        let page = try JSONDecoder().decode(ChangesPage.self, from: data(sec["served"]!))
        let want = try XCTUnwrap(sec["expect"] as? [[String: Any]])
        XCTAssertEqual(page.changes?.map(\.role), want.map { $0["role"] as? String ?? "" })
        XCTAssertEqual(page.changes?.map(\.state), want.map { $0["state"] as? String ?? "" })
        let u = dict(j, "unknown")
        let odd = try XCTUnwrap(try JSONDecoder().decode(ChangesPage.self, from: data(u["changes"]!)).changes?.first)
        let w = try XCTUnwrap((u["expectChanges"] as? [[String: Any]])?.first)
        XCTAssertEqual(odd.role, w["role"] as? String); XCTAssertEqual(odd.state, w["state"] as? String)
        XCTAssertNil(ChangesStore.fixMessage(odd), "nobody's change: no Fix it")
    }

    // MARK: slice 3 (to-do #195)

    func testFixItIsTheBridgesFixText() throws {
        let sec = dict(try load(), "changes")
        let page = try JSONDecoder().decode(ChangesPage.self, from: data(sec["served"]!))
        let want = try XCTUnwrap(sec["expect"] as? [[String: Any]])
        XCTAssertEqual(page.changes?.map { ChangesStore.fixMessage($0) ?? "-" }, want.map { $0["fix"] as? String ?? "-" })
        XCTAssertEqual(want.compactMap { $0["fix"] as? String }.count, 3, "the seed serves three")
    }

    /// The filters' dry run against the shared match table (tests/fixtures/change-filters.json): the app reads the table,
    /// decodes the bridge's answer for each case, and the count it shows is 1 exactly where the table says a filter matches.
    func testTheFiltersDryRunAnswersTheSharedMatchTable() throws {
        let table = Self.file.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("fixtures/change-filters.json")
        let cases = try XCTUnwrap((try JSONSerialization.jsonObject(with: Data(contentsOf: table)) as? [String: Any])?["cases"] as? [[String: Any]])
        let runs = try XCTUnwrap(try load()["changeFilters"] as? [[String: Any]])
        XCTAssertEqual(runs.count, cases.count)
        for (k, d) in zip(cases, runs) {
            let name = k["name"] as? String ?? "?"
            XCTAssertEqual(d["name"] as? String, name)
            let page = try JSONDecoder().decode(ChangeFiltersDryRun.self, from: data(["last": 1, "leave": [d["served"]!]]))
            let leave = try XCTUnwrap(page.leave.first)
            let want = k["want"] as? String
            XCTAssertEqual(leave.leave, want == nil ? 0 : 1, name)
            if want == "repo" { XCTAssertEqual(leave.repo, 1, name) }
            if want == "age" { XCTAssertEqual(leave.age, 1, name) }
        }
    }

    func testWaitChipsAreTheBridgesWordsToneAndJump() throws {
        let j = try load(), sec = dict(j, "todos")
        let rows = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(sec["served"]!)).todos)
        let want = try XCTUnwrap(dict(sec, "expect")["rows"] as? [[String: Any]])
        for (t, w) in zip(rows, want) {
            let chips = (w["chips"] as? [[String: Any]]) ?? []
            XCTAssertEqual(t.chips.map(\.text), chips.map { $0["text"] as? String ?? "" }, "#\(t.id)")
            XCTAssertEqual(t.chips.map(\.warn), chips.map { ($0["tone"] as? String) == "warn" }, "#\(t.id)")
            XCTAssertEqual(t.chips.map(\.unblocks), chips.map { ($0["role"] as? String) == "unblocks" }, "#\(t.id)")
            XCTAssertEqual(t.chips.map(\.jumps), chips.map { ["todo", "agent", "change"].contains($0["kind"] as? String ?? "") }, "#\(t.id)") // a start time (to-do #211) has no row to jump to
        }
        let u = dict(j, "unknown")
        let odd = try XCTUnwrap(try JSONDecoder().decode(TodosPage.self, from: data(u["chips"]!)).todos?.first)
        let w = try XCTUnwrap((u["expectChips"] as? [[String: Any]])?.first)
        XCTAssertEqual(odd.chips.first?.text, w["text"] as? String)
        XCTAssertEqual(odd.chips.first?.warn, (w["tone"] as? String) == "warn")
        XCTAssertEqual(odd.chips.first?.jumps, w["jump"] as? Bool, "a kind this app does not know goes nowhere")
    }

    // ---- slice 3b (to-do #195): one time spec, served errors, a row with no show

    func testTimesFollowTheBridgesOneSpec() throws {
        let cases = try XCTUnwrap(try load()["times"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let ms = try XCTUnwrap(c["ms"] as? NSNumber).doubleValue
            XCTAssertEqual(TimeText.span(ms), c["span"] as? String, "\(ms)")
            XCTAssertEqual(TimeText.ago(ms), c["ago"] as? String, "\(ms)")
            XCTAssertEqual(TimeText.secondsAgo(ms), c["secondsAgo"] as? String, "\(ms)")
            XCTAssertEqual(AgentRun.spanText(ms), c["span"] as? String); XCTAssertEqual(AgentRun.agoText(ms), c["ago"] as? String)
            XCTAssertEqual(ChangesStore.age(0, now: Date(timeIntervalSince1970: ms / 1000)), c["secondsAgo"] as? String)
        }
    }

    func testEveryServedErrorCarriesItsCode() throws {
        let e = dict(try load(), "errors")
        let codes = try XCTUnwrap(e["codes"] as? [String: String])
        for b in try XCTUnwrap(e["served"] as? [[String: Any]]) {
            let status = try XCTUnwrap(b["status"] as? NSNumber).intValue
            let text = try XCTUnwrap(String(data: data(b["body"]!), encoding: .utf8))
            XCTAssertEqual(BridgeClient.errorCode(text), codes[String(status)], "\(status)")
        }
        let open = try XCTUnwrap(String(data: data(dict(e, "alreadyOpen")["body"]!), encoding: .utf8))
        XCTAssertEqual(BridgeClient.errorCode(open), "already-open")
        XCTAssertEqual(Set(try XCTUnwrap(e["named"] as? [String])), ["already-open", "bad-reply"])
    }

    func testARowWithNoShowIsPlacedByItsStateAndSaysUnknownState() throws {
        let u = dict(try load(), "unknown")
        let page = try JSONDecoder().decode(AgentsPage.self, from: data(u["agentsNoShow"]!))
        let want = try XCTUnwrap(u["expectAgentsNoShow"] as? [[String: Any]])
        XCTAssertEqual(page.agents.count, want.count)
        for (a, w) in zip(page.agents, want) {
            XCTAssertEqual(a.id, w["id"] as? String)
            XCTAssertEqual(a.shown.kind, w["kind"] as? String, a.id); XCTAssertEqual(a.shown.group, w["group"] as? String, a.id)
            XCTAssertEqual(a.shown.line, w["line"] as? String, a.id)
        }
    }

    func testHisWordsComeServedStripped() throws {
        let cases = try XCTUnwrap(try load()["shown"] as? [[String: Any]])
        for c in cases {
            let served = try XCTUnwrap(c["served"] as? String)
            XCTAssertEqual(served, served.trimmingCharacters(in: .whitespacesAndNewlines), "the app only trims: the bridge strips")
            XCTAssertFalse(served.hasPrefix("<context>"))
        }
    }
}
