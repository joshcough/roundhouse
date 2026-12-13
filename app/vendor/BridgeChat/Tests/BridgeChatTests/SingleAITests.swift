import XCTest
@testable import BridgeChat

/// One AI, one chat (`ChatHost.singleAI`): the tab is fixed, every note lands in the one chat, a send polls the inbox at once,
/// and a missing reader shows "AI offline since ...". Hosts that leave it false behave as before (TerminalTabTests).
@MainActor
final class SingleAITests: XCTestCase {
    private let readerOn = """
    {"terminal":true,"terminalLive":true,"sessions":true,"recent":[],"aiLive":true,"aiSeenAt":1790000000000}
    """
    private let readerOff = """
    {"terminal":true,"terminalLive":false,"sessions":true,"recent":[],"aiLive":false,"aiSeenAt":1790000000000}
    """

    private func make(single: Bool = true, _ t: FakeTransport, defaults: UserDefaults? = nil) -> (AIWindowModel, FakeHost, UserDefaults) {
        let h = FakeHost(); h.single = single; h.id = "guitar"
        let d = defaults ?? UserDefaults(suiteName: "one-" + UUID().uuidString)!
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: h, sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(), defaults: d,
                              clock: { Date(timeIntervalSince1970: 1_790_000_100) })
        return (m, h, d)
    }

    func testTabIsAlwaysTheTerminalChat() {
        let d = UserDefaults(suiteName: "one-" + UUID().uuidString)!
        d.set("ask", forKey: "aiTab")
        let (m, _, _) = make(FakeTransport { _, _ in (200, ["{}"]) }, defaults: d)   // no status yet: the bridge has offered nothing
        XCTAssertEqual(m.tab, .terminal)
        XCTAssertFalse(m.deskMode)
        XCTAssertNil(m.sessionLine)
        XCTAssertFalse(m.canCompact)
        XCTAssertEqual(d.string(forKey: "aiTab"), "ask", "the saved tab is left alone")
    }

    func testTwoTabHostsKeepTheirTabs() async {
        let (m, _, _) = make(single: false, FakeTransport { _, _ in (200, [self.readerOn]) })
        XCTAssertEqual(m.tab, .ask)
        await m.monitor.tick()
        m.selectTab(.terminal)
        XCTAssertEqual(m.tab, .terminal)
        XCTAssertNil(m.aiOfflineLine, "only single-AI hosts show the line")
    }

    func testEveryNoteLandsInTheOneChat() {
        let (m, _, _) = make(FakeTransport { _, _ in (200, ["{}"]) })
        m.onNotes([InboxNote(id: 1, text: "ack", t: nil, from: "terminal"), InboxNote(id: 2, text: "b", t: nil, from: "bridge"),
                   InboxNote(id: 3, text: "plain", t: nil, from: nil), InboxNote(id: 4, text: "fwd", t: nil, from: "tuner")])
        XCTAssertEqual(m.terminal.messages.map(\.text), ["ack", "b", "plain", "fwd"])
        XCTAssertTrue(m.ask.messages.isEmpty)
        XCTAssertTrue(m.hasUnread)
        m.setVisible(true)
        XCTAssertFalse(m.hasUnread, "the one chat is the one on screen")
    }

    func testNotesStillSplitForTwoTabHosts() {
        let (m, _, _) = make(single: false, FakeTransport { _, _ in (200, ["{}"]) })
        m.onNotes([InboxNote(id: 1, text: "t", t: nil, from: "terminal"), InboxNote(id: 2, text: "a", t: nil, from: "bridge")])
        XCTAssertEqual(m.terminal.messages.map(\.text), ["t"])
        XCTAssertEqual(m.ask.messages.map(\.text), ["a"])
    }

    func testSendPollsTheInboxAtOnceAndShowsTheAck() async {
        let t = FakeTransport { req, _ in
            let p = req.url?.path ?? ""
            if p.hasSuffix("/v1/terminal") { return (200, ["{\"id\":7}"]) }
            if p.hasSuffix("/v1/inbox") { return (200, ["{\"last\":9,\"notes\":[{\"id\":9,\"text\":\"Got it (#7).\",\"t\":1790000050000,\"from\":\"terminal\",\"routine\":true}],\"ticks\":[{\"id\":7,\"receivedAt\":1790000040000}]}"]) }
            return (200, ["{}"])
        }
        let (m, _, _) = make(t)
        m.draft = "hello"
        await m.send()?.value
        XCTAssertEqual(m.terminal.messages.map(\.role), [.user], "the routine ack is a tick, not a note")
        XCTAssertEqual(m.terminal.messages.last?.tick, .sent)
        let paths = t.requests.compactMap { $0.url?.path }
        XCTAssertEqual(paths.filter { $0.hasSuffix("/v1/terminal") }.count, 1)
        XCTAssertEqual(paths.filter { $0.hasSuffix("/v1/inbox") }.count, 1)
        XCTAssertLessThan(paths.firstIndex { $0.hasSuffix("/v1/terminal") }!, paths.firstIndex { $0.hasSuffix("/v1/inbox") }!)
    }

    func testFailedSendDoesNotPoll() async {
        let t = FakeTransport { req, _ in (req.url?.path.hasSuffix("/v1/terminal") == true ? 500 : 200, ["{}"]) }
        let (m, _, _) = make(t)
        m.draft = "hello"
        await m.send()?.value
        XCTAssertFalse(t.requests.contains { $0.url?.path.hasSuffix("/v1/inbox") == true })
    }

    func testTwoTabHostsDoNotPollAfterSend() async {
        let t = FakeTransport { _, _ in (200, [self.readerOn]) }
        let (m, _, _) = make(single: false, t)
        await m.monitor.tick()
        m.selectTab(.terminal)
        m.draft = "hello"
        await m.send()?.value
        XCTAssertFalse(t.requests.contains { $0.url?.path.hasSuffix("/v1/inbox") == true })
    }

    func testOfflineLineWhenNoReader() async {
        let (m, _, _) = make(FakeTransport { _, _ in (200, [self.readerOff]) })
        XCTAssertNil(m.aiOfflineLine, "nothing known yet")
        await m.monitor.tick()
        let line = m.aiOfflineLine
        XCTAssertNotNil(line)
        XCTAssertTrue(line!.hasPrefix("AI offline since "), line!)
        XCTAssertFalse(line!.contains("\u{00B7}"))
    }

    func testNoOfflineLineWhenReaderIsLiveOrBridgeIsOld() async {
        let (m, _, _) = make(FakeTransport { _, _ in (200, [self.readerOn]) })
        await m.monitor.tick()
        XCTAssertNil(m.aiOfflineLine)
        let (old, _, _) = make(FakeTransport { _, _ in (200, ["{\"terminal\":true}"]) })
        await old.monitor.tick()
        XCTAssertNil(old.aiOfflineLine, "a bridge that does not say is not 'offline'")
    }

    func testBusyStateShowsBusyLineNotOffline() async {
        let busy = "{\"terminal\":true,\"recent\":[],\"aiLive\":true,\"aiState\":\"busy\",\"aiSeenAt\":1790000000000}"
        let (m, _, _) = make(FakeTransport { _, _ in (200, [busy]) })
        await m.monitor.tick()
        XCTAssertEqual(m.aiOfflineLine, "Claude is busy")
        XCTAssertEqual(try JSONDecoder().decode(BridgeStatus.self, from: Data(busy.utf8)).aiState, "busy")
    }

    func testOfflineWordsWithoutATime() {
        XCTAssertEqual(AIText.offline(seenAt: nil), "AI offline")
    }

    func testStatusDecodesAiFields() throws {
        let s = try JSONDecoder().decode(BridgeStatus.self, from: Data(readerOff.utf8))
        XCTAssertEqual(s.aiLive, false)
        XCTAssertEqual(s.aiSeenAt, 1790000000000)
        XCTAssertNil(try JSONDecoder().decode(BridgeStatus.self, from: Data("{}".utf8)).aiLive)
    }
}

/// A single-AI host that kept the old Front Desk thread: it shows read-only above the one chat, and replies still addressed to it land there.
@MainActor
final class EarlierDeskTests: XCTestCase {
    private func make(show: Bool) -> AIWindowModel {
        let h = FakeHost(); h.single = true; h.showsDesk = show
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return AIWindowModel(host: h, sessionKey: "app-a", config: { c }, transport: FakeTransport { _, _ in (200, ["{}"]) }, directory: tmpDir(),
                             defaults: UserDefaults(suiteName: "one-" + UUID().uuidString)!, clock: { Date(timeIntervalSince1970: 1_790_000_100) })
    }

    func testEarlierThreadShowsReadOnlyAboveTheChat() {
        let m = make(show: true)
        m.desk.absorb([DeskRow(kind: "msg", id: 1, t: 1_790_000_000_000, src: "app", label: nil, text: "[App] hi", ),
                       DeskRow(kind: "note", id: 2, t: 1_790_000_010_000, from: "bridge", text: "late reply")])
        XCTAssertTrue(m.earlierDeskShown)
        let texts = m.terminalMessages.map(\.text)
        XCTAssertEqual(texts.first, DeskText.earlierOne)
        XCTAssertTrue(texts.contains { $0.contains("late reply") })
        XCTAssertEqual(texts.last, DeskText.dividerOne)
    }

    func testNothingShownWhenThereIsNoThreadOrTheHostDoesNotKeepIt() {
        XCTAssertTrue(make(show: true).terminalMessages.isEmpty)
        let m = make(show: false)
        m.desk.absorb([DeskRow(kind: "note", id: 2, t: 1_790_000_010_000, from: "bridge", text: "x")])
        XCTAssertFalse(m.earlierDeskShown)
        XCTAssertTrue(m.terminalMessages.isEmpty)
    }
}
