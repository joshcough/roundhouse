import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

@MainActor private final class FakeNotices: NoticeSystem {
    var auth: PushAuth = .allowed, grants = true, asks = 0, refuse = false
    var posted: [NoticeRequest] = []
    func authorization() async -> PushAuth { auth }
    func requestAuthorization() async -> Bool { asks += 1; auth = grants ? .allowed : .denied; return grants }
    func post(_ r: NoticeRequest) async -> Bool { if refuse { return false }; posted.append(r); return true }
}

@MainActor
final class AgentNoticesTests: XCTestCase {
    private func page(_ last: Int, _ boot: String = "b1", _ ns: [AgentNotice] = []) -> NoticePage { NoticePage(last: last, boot: boot, notices: ns) }

    // MARK: cursor

    func testCursorHeadThenNewThenAck() {
        var c = NoticeCursor()
        XCTAssertEqual(c.query(), "", "first call: the head")
        XCTAssertEqual(c.take(page(4, "b1", [AgentNotice(n: 4, kind: "done")])), [], "nothing old is shown")
        XCTAssertEqual(c.query(), "?since=4&boot=b1&ack=0&wait=25")
        let fresh = c.take(page(6, "b1", [AgentNotice(n: 6, kind: "failed"), AgentNotice(n: 5, kind: "done")]))
        XCTAssertEqual(fresh.map(\.n), [5, 6])
        c.handled(6); c.handled(5)
        XCTAssertEqual(c.query(), "?since=6&boot=b1&ack=6&wait=25", "ack is the highest handled")
    }

    func testCursorBootChangeResets() {
        var c = NoticeCursor()
        _ = c.take(page(9, "b1")); c.handled(9)
        XCTAssertEqual(c.take(page(2, "b2", [AgentNotice(n: 2, kind: "done")])), [], "another start: its head only")
        XCTAssertEqual(c.query(), "?since=2&boot=b2&ack=0&wait=25")
        XCTAssertEqual(c.take(page(3, "b2", [AgentNotice(n: 3, kind: "done")])).map(\.n), [3])
    }

    // MARK: rules

    func testShouldShow() {
        let card = AgentNotice(n: 1, kind: "question", app: "nr", pushed: true)
        XCTAssertFalse(AgentNoticeRules.shouldShow(card, ownApp: "nr", devicePushOn: true), "APNs already showed it")
        XCTAssertTrue(AgentNoticeRules.shouldShow(card, ownApp: "nr", devicePushOn: false), "push off here")
        XCTAssertTrue(AgentNoticeRules.shouldShow(card, ownApp: "other", devicePushOn: true), "another app's card")
        var ask = card; ask.kind = "ask"; ask.pushed = false
        XCTAssertTrue(AgentNoticeRules.shouldShow(ask, ownApp: "nr", devicePushOn: true), "not pushed")
        var noApp = card; noApp.app = nil
        XCTAssertTrue(AgentNoticeRules.shouldShow(noApp, ownApp: "", devicePushOn: true), "no app named")
        for k in ["done", "failed"] {
            XCTAssertTrue(AgentNoticeRules.shouldShow(AgentNotice(n: 1, kind: k, app: "nr", pushed: true), ownApp: "nr", devicePushOn: true))
        }
    }

    func testRequestIdentifierSoundAndAgent() {
        let d = AgentNoticeRules.request(AgentNotice(n: 7, kind: "done", agent: "a1", title: "Done", body: "it built"), boot: "bx")
        XCTAssertEqual(d.id, "nr-notice-bx-7"); XCTAssertEqual(d.title, "Done"); XCTAssertEqual(d.body, "it built")
        XCTAssertEqual(d.userInfo, ["agent": "a1"]); XCTAssertFalse(d.sound)
        for k in ["failed", "question", "ask"] { XCTAssertTrue(AgentNoticeRules.request(AgentNotice(n: 1, kind: k), boot: "b").sound, k) }
        XCTAssertEqual(AgentNoticeRules.request(AgentNotice(n: 1, kind: "ask"), boot: "b").title, "Claude")
    }

    func testPageDecodes() throws {
        let j = #"{"last":3,"boot":"zz","notices":[{"n":3,"at":1,"kind":"question","agent":null,"title":"Claude asks","body":"Which?","ask":"q1","app":"nr","pushed":true}]}"#
        let p = try JSONDecoder().decode(NoticePage.self, from: Data(j.utf8))
        XCTAssertEqual(p.notices.first?.ask, "q1"); XCTAssertEqual(p.notices.first?.pushed, true); XCTAssertEqual(p.boot, "zz")
    }

    // MARK: the loop against StubBridge

    private func loop(_ stub: StubBridge, pushOn: Bool = false) -> (AgentNotices, FakeNotices) {
        let sys = FakeNotices()
        let d = UserDefaults(suiteName: "notices-" + UUID().uuidString)!
        let l = AgentNotices(allowed: true, system: sys, defaults: d, devicePushOn: { pushOn })
        l.backoff = { _ in 0.05 }
        return (l, sys)
    }

    private func config(_ stub: StubBridge) -> () -> BridgeConfig {
        let url = URL(string: stub.url)!
        return { var c = BridgeConfig(baseURL: url, sessionKey: "k"); c.appId = "nr"; return c }
    }

    private func until(_ what: String, _ ok: () -> Bool) async {
        let end = Date().addingTimeInterval(10)
        while !ok() && Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertTrue(ok(), what)
    }

    func testOffNeverPolls() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let (l, _) = loop(stub)
        l.attach(config: config(stub))
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertFalse(l.running)
        XCTAssertTrue(stub.requests(method: "GET", pathPrefix: "/v1/board/notices").isEmpty)
    }

    func testShownOnceAndAckedOnTheNextPoll() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.queueNotice(["kind": "done", "title": "Old", "body": "before"])
        let (l, sys) = loop(stub, pushOn: true)
        l.attach(config: config(stub))
        await l.setOn(true)
        XCTAssertEqual(sys.asks, 0, "already allowed")
        XCTAssertEqual(l.status, .on)
        await until("polling") { stub.requests(method: "GET", pathPrefix: "/v1/board/notices?since=1").count > 1 }
        let n = stub.queueNotice(["kind": "failed", "agent": "a9", "title": "Failed", "body": "tests"])
        let card = stub.queueNotice(["kind": "question", "title": "Claude asks", "body": "Which?", "app": "nr", "pushed": true])
        await until("acked") { stub.noticeAcks.contains(card) }
        try? await Task.sleep(nanoseconds: 100_000_000)
        l.stop()
        XCTAssertEqual(sys.posted.map(\.id), ["nr-notice-\(stub.noticeBoot)-\(n)"], "once; the old one and the pushed card not shown")
        XCTAssertEqual(sys.posted.first?.userInfo["agent"], "a9")
        XCTAssertTrue(stub.requests(method: "GET", pathPrefix: "/v1/board/notices").allSatisfy { $0.headers["x-nr-app"] == "nr" })
    }

    func testRefusedPostIsNotAcked() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let (l, sys) = loop(stub); sys.refuse = true
        l.attach(config: config(stub))
        await l.setOn(true)
        await until("polling") { stub.requests(method: "GET", pathPrefix: "/v1/board/notices?since=0").count > 1 }
        stub.queueNotice(["kind": "done", "title": "Done", "body": "x"])
        await until("past it") { stub.requests(method: "GET", pathPrefix: "/v1/board/notices?since=1").count > 1 }
        l.stop()
        XCTAssertEqual(Set(stub.noticeAcks), [0], "the Mac shows it")
    }

    func testOldBridgeStops() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setNoticesMissing()
        let (l, _) = loop(stub)
        l.attach(config: config(stub))
        await l.setOn(true)
        await until("stopped") { l.status == .needsNewerBridge && !l.running }
        let n = stub.requests(method: "GET", pathPrefix: "/v1/board/notices").count
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/board/notices").count, n, "no more polls")
        XCTAssertEqual(l.status.words, "Needs a newer bridge")
    }

    func testDeniedPermissionNeverPolls() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let (l, sys) = loop(stub); sys.auth = .notDetermined; sys.grants = false
        l.attach(config: config(stub))
        let s = await l.setOn(true)
        XCTAssertEqual(sys.asks, 1, "asked on his switch")
        XCTAssertEqual(s, .deniedInSettings); XCTAssertEqual(s.words, PushStatus.deniedInSettings.words)
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertTrue(stub.requests(method: "GET", pathPrefix: "/v1/board/notices").isEmpty)
    }

    func testIPadInTheBackgroundDoesNotPoll() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let (l, _) = loop(stub); l.isMac = false; l.foreground = false
        l.attach(config: config(stub))
        await l.setOn(true)
        XCTAssertFalse(l.running)
        l.isMac = true; l.sync()
        XCTAssertTrue(l.running, "the Mac build polls while the process runs")
        l.stop()
    }

    func testSharedNeverRunsUnderTests() async {
        AgentNotices.shared.attach { BridgeConfig(baseURL: URL(string: "http://127.0.0.1:1")!, sessionKey: "k") }
        await AgentNotices.shared.setOn(true)
        XCTAssertFalse(AgentNotices.shared.running, "never polls or asks under tests")
        await AgentNotices.shared.setOn(false); UserDefaults.standard.removeObject(forKey: AgentNotices.onKey)
    }
}
