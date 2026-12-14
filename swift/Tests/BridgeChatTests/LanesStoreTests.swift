import XCTest
@testable import BridgeChat

/// The lanes store (#2008): loaded from and written to `BridgeChat.lanes.<sessionKey>`, migrated from Hide chat once, the
/// hysteresis across measures, and never a write to the panels' own open state (which drives the compact sheets).
@MainActor
final class LanesStoreTests: XCTestCase {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "lanes-" + UUID().uuidString)! }

    private func model(_ d: UserDefaults, key: String = "chat-app", transport: FakeTransport = FakeTransport { _, _ in (200, ["{}"]) }) -> AIWindowModel {
        let h = FakeHost(); h.single = true; h.hideChat = true
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: key)
        return AIWindowModel(host: h, sessionKey: key, config: { c }, transport: transport, directory: tmpDir(), defaults: d,
                             clock: { Date(timeIntervalSince1970: 1_790_000_100) })
    }

    func testFirstLaunchMigratesAndWrites() {
        let d = defaults()
        let s = LanesStore(sessionKey: "k", defaults: d, chatHidden: nil)
        XCTAssertEqual(s.layout, .default, "everything shown (Q10)")
        XCTAssertNotNil(d.data(forKey: LanesStore.key(for: "k")), "written at once: a later Hide chat key never migrates again")
        let hid = LanesStore(sessionKey: "h", defaults: d, chatHidden: true)
        XCTAssertEqual(hid.layout.hidden, [.chat])
        d.set(false, forKey: "unused")
        XCTAssertEqual(LanesStore(sessionKey: "h", defaults: d, chatHidden: false).layout.hidden, [.chat], "his saved layout wins")
    }

    func testChangesAreSavedAndComeBack() {
        let d = defaults()
        let s = LanesStore(sessionKey: "k", defaults: d, chatHidden: nil)
        s.measure(1500)
        s.hide(.agents, available: Lane.allCases)
        s.move(.chat, right: true)
        s.wide()
        let again = LanesStore(sessionKey: "k", defaults: d, chatHidden: true)
        XCTAssertEqual(again.layout.order, [.todos, .agents, .chat, .mrs], "chat swapped past hidden agents with to do")
        XCTAssertEqual(again.layout.hidden, [.agents])
        XCTAssertEqual(again.layout.widths[.chat], 675)
        again.reset()
        XCTAssertEqual(LanesStore(sessionKey: "k", defaults: d, chatHidden: nil).layout, .default)
        XCTAssertEqual(LanesStore(sessionKey: "other", defaults: d, chatHidden: nil).layout, .default, "per chat")
    }

    func testMeasureKeepsTheHysteresis() {
        let s = LanesStore(sessionKey: "k", defaults: defaults(), chatHidden: nil)
        s.measure(1366); XCTAssertEqual(s.cap, 4)
        s.measure(1230); XCTAssertEqual(s.cap, 4, "resting just under 1240: still four")
        s.measure(1219); XCTAssertEqual(s.cap, 3)
        s.measure(1235); XCTAssertEqual(s.cap, 3, "and back up only at 1240")
        s.measure(0); XCTAssertEqual(s.cap, 3, "an unmeasured width changes nothing")
    }

    func testTogglesAndTheLaneInEachPlace() {
        let s = LanesStore(sessionKey: "k", defaults: defaults(), chatHidden: nil)
        s.measure(834)   // two lanes: chat, agents
        let all = Lane.allCases
        XCTAssertEqual(s.lane(at: 3, available: all), .todos)
        XCTAssertNil(s.lane(at: 4, available: [.chat, .agents, .todos]), "no MRs lane on a bridge with no changes (Q11)")
        s.toggle(.todos, available: all)   // not on screen: shown, in the last place
        XCTAssertEqual(s.onScreen(available: all), [.chat, .todos])
        XCTAssertTrue(s.layout.hidden.isEmpty, "a narrow window never leaves lanes hidden")
        s.toggle(.todos, available: all)   // on screen: hidden
        XCTAssertEqual(s.layout.hidden, [.todos])
    }

    func testRevealShowsTheLaneOnlyWhileTheLanesAreDrawn() {
        let m = model(defaults())
        m.lanes.measure(1500)
        m.lanes.hide(.agents, available: Lane.allCases)
        m.agents.mode = .closed
        m.agents.reveal("a1")
        XCTAssertEqual(m.agents.mode, .open, "no lanes drawn: the panel opens as before (an app's AI panel, a phone)")
        m.agents.mode = .closed
        m.lanes.active = true
        m.agents.reveal("a1")
        XCTAssertEqual(m.agents.mode, .closed, "lanes drawn: the lane shows and the sheet's state stays")
        XCTAssertFalse(m.lanes.layout.isHidden(.agents))
        m.todos.isOpen = false
        m.todos.reveal(4)
        m.todos.show(5)
        XCTAssertFalse(m.todos.isOpen)
        XCTAssertEqual(m.lanes.layout.last, .todos)
        m.changes.reveal("c1")
        XCTAssertEqual(m.lanes.layout.last, .mrs)
        XCTAssertFalse(m.changes.isOpen)
    }

    /// Plan step 2: no lanes change writes AgentsStore.mode, TodosStore.isOpen or ChangesStore.isOpen.
    func testNoLanesChangeTouchesThePanelsOpenState() {
        let d = defaults()
        let m = model(d)
        m.agents.mode = .collapsed; m.todos.isOpen = false; m.changes.isOpen = false
        let l = m.lanes
        l.active = true
        l.measure(1500)
        for lane in Lane.allCases { l.hide(lane, available: Lane.allCases); l.show(lane); l.move(lane, right: true); l.move(lane, right: false) }
        l.wide(); l.wide(); l.resetWidth(.chat); l.toggle(.agents, available: Lane.allCases); l.reset()
        m.setChatHidden(true); m.setChatFolded(true); m.setChatHidden(false); m.setChatFolded(false)
        XCTAssertEqual(m.agents.mode, .collapsed)
        XCTAssertFalse(m.todos.isOpen)
        XCTAssertFalse(m.changes.isOpen)
        XCTAssertEqual(d.string(forKey: AgentsStore.modeKey), AgentsPanelMode.collapsed.rawValue)
    }

    /// Code review of #2008: a column left open by a build before lanes (the keys are the sheets' too) would pop its sheet
    /// the first time the window went compact, and kept a hidden lane on the 3 s poll. The window closes them when it draws
    /// the lanes; a collapsed Agents rail (no sheet) and a host without lanes are left alone.
    func testDrawingTheLanesClosesTheSheets() {
        let d = defaults()
        d.set(AgentsPanelMode.open.rawValue, forKey: AgentsStore.modeKey)
        d.set(true, forKey: TodosStore.openKey)
        d.set(true, forKey: ChangesStore.openKey)
        let m = model(d)
        XCTAssertTrue(m.agents.isOpen && m.todos.isOpen && m.changes.isOpen, "as the build before lanes left them")
        m.lanesDrawn()
        XCTAssertEqual(m.agents.mode, .closed)
        XCTAssertFalse(m.todos.isOpen)
        XCTAssertFalse(m.changes.isOpen)
        XCTAssertEqual(d.string(forKey: AgentsStore.modeKey), AgentsPanelMode.closed.rawValue, "kept: a relaunch in Split View pops nothing either")
        XCTAssertFalse(d.bool(forKey: TodosStore.openKey))
        XCTAssertFalse(d.bool(forKey: ChangesStore.openKey))
        XCTAssertEqual(m.lanes.layout, .default, "the lanes themselves are untouched")
        m.agents.mode = .collapsed
        m.lanesDrawn()
        XCTAssertEqual(m.agents.mode, .collapsed)

        let h = FakeHost(); h.single = true; h.hideChat = false   // an app's AI panel: no lanes, its column stays open
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app")
        let d2 = defaults()
        d2.set(AgentsPanelMode.open.rawValue, forKey: AgentsStore.modeKey); d2.set(true, forKey: TodosStore.openKey)
        let app = AIWindowModel(host: h, sessionKey: "app", config: { c }, transport: FakeTransport { _, _ in (200, ["{}"]) },
                                directory: tmpDir(), defaults: d2, clock: { Date(timeIntervalSince1970: 1_790_000_100) })
        app.lanesDrawn()
        XCTAssertTrue(app.agents.isOpen && app.todos.isOpen)
    }

    /// The Graph opening where `lanes` does not change (two lanes: Chat and the Graph's place) still moves the fast poll
    /// from Agents to To do.
    func testPollingFollowsTheGraphToo() {
        XCTAssertEqual(LanesPolling(lanes: [.chat, .agents], graph: false), LanesPolling(lanes: [.agents], graph: false))
        XCTAssertNotEqual(LanesPolling(lanes: [.chat, .agents], graph: false), LanesPolling(lanes: [.chat, .agents], graph: true))
        let g = LanesPolling(lanes: [.chat, .agents], graph: true)
        XCTAssertFalse(g.agents); XCTAssertTrue(g.todos)
        let l = LanesPolling(lanes: [.chat, .mrs], graph: false)
        XCTAssertFalse(l.agents); XCTAssertFalse(l.todos)
    }

    /// Ask about a row with the Chat lane shown but off screen (moved right in a two-lane window): it takes the last place.
    /// On screen already: `last` keeps the lane he picked.
    func testAskAboutBringsAChatLaneWithNoRoomOnScreen() {
        let m = model(defaults())
        m.lanes.measure(834)   // two lanes
        m.lanes.show(.todos)
        XCTAssertEqual(m.lanes.onScreen(available: [.chat, .agents, .todos]), [.chat, .todos])
        m.ask(about: TodoItem(id: 12, title: "ship it", created: 1))
        XCTAssertEqual(m.lanes.layout.last, .todos, "chat on screen: his pick stays")
        m.lanes.move(.chat, right: true); m.lanes.move(.chat, right: true)   // agents, to do, chat
        XCTAssertFalse(m.lanes.isOnScreen(.chat, available: [.chat, .agents, .todos]))
        m.ask(about: TodoItem(id: 13, title: "next", created: 1))
        XCTAssertTrue(m.lanes.isOnScreen(.chat, available: [.chat, .agents, .todos]))
        XCTAssertTrue(m.lanes.layout.hidden.isEmpty)
    }

    /// Plan step 3: a lane on screen polls on the open cadence (and at once when it comes on screen); a hidden lane slowly.
    func testPollingFollowsLaneVisible() async {
        let t = FakeTransport { _, _ in (200, ["{\"agents\":[],\"last\":0}"]) }
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        let s = AgentsStore(makeClient: { BridgeClient(config: c, transport: t) }, defaults: defaults())
        s.mode = .closed
        let polls = { t.requests.filter { ($0.url?.path ?? "").hasSuffix("/v1/agents") }.count }
        // Driven by tick(at:) with made-up times, as run()'s half-second loop would (to-do #399: no sleeps, no flake).
        let t0 = Date(timeIntervalSince1970: 1_790_000_000)
        func at(_ sec: TimeInterval) -> Date { t0.addingTimeInterval(sec) }
        await s.tick(at: at(0))
        await s.tick(at: at(1))
        XCTAssertEqual(polls(), 1, "closed and no lane: the first poll, then 30 s")
        s.laneVisible = true
        await s.tick(at: at(1.5))
        XCTAssertEqual(polls(), 2, "on screen: at once")
        await s.tick(at: at(4))
        XCTAssertEqual(polls(), 2, "not before 3 s")
        await s.tick(at: at(4.5))
        XCTAssertEqual(polls(), 3, "then every 3 s")
        s.laneVisible = false
        await s.tick(at: at(5))
        XCTAssertEqual(polls(), 3, "hiding does not poll")
        await s.tick(at: at(7.5))
        XCTAssertEqual(polls(), 4, "the poll already due still lands")
        for x in stride(from: 8.0, to: 37.5, by: 0.5) { await s.tick(at: at(x)) }
        XCTAssertEqual(polls(), 4, "hidden: back to the slow rate")
        await s.tick(at: at(37.5))
        XCTAssertEqual(polls(), 5, "and 30 s later the next one")
    }
}
