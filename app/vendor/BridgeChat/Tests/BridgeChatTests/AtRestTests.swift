import Observation
import XCTest
@testable import BridgeChat

/// To-do #3995: an open chat to which nothing happens costs next to nothing, and what does happen is seen as soon as before.
private final class StillBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var looks: [(path: String, at: Date)] = [], body: [String: String] = [:], down = false
    func set(_ path: String, _ json: String) { lock.withLock { body[path] = json } }
    func goDown() { lock.withLock { down = true } }
    func at(_ path: String) -> [Date] { lock.withLock { looks.filter { $0.path == path }.map(\.at) } }

    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let path = req.url.map { String($0.path.drop { $0 != "/" }.replacingOccurrences(of: "/claude", with: "")) } ?? ""
        let (gone, text) = lock.withLock { looks.append((path, Date())); return (down, body[path] ?? "{}") }
        if gone { throw URLError(.cannotConnectToHost) }
        return (200, AsyncThrowingStream { c in c.yield(text); c.finish() })
    }
}

@MainActor
final class AtRestTests: XCTestCase {
    private let net = StillBridge()
    private func make() -> AIWindowModel {
        status(seenAt: 1000)
        net.set("/v1/inbox", #"{"notes":[],"last":0}"#)
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let host = FakeHost(); host.single = true   // one AI, one chat, as in the apps
        let m = AIWindowModel(host: host, sessionKey: "app-a", config: { c }, transport: net, directory: tmpDir(), defaults: UserDefaults(suiteName: "rest-" + UUID().uuidString)!)
        m.monitor.panelVisible = true
        return m
    }
    private func status(seenAt: Int, live: Bool = true) {
        net.set("/v1/status", #"{"terminal":true,"terminalLive":true,"sessions":true,"now":null,"recent":[],"aiLive":\#(live),"aiSeenAt":\#(seenAt)}"#)
    }
    private final class Hit: @unchecked Sendable { var n = 0 }
    /// How often a view that reads `read` would be drawn again during `work`.
    private func drawn(_ read: @escaping @MainActor () -> Void, _ work: () async -> Void) async -> Int {
        let h = Hit()
        @MainActor func watch() { withObservationTracking { read() } onChange: { h.n += 1; Task { @MainActor in watch() } } }
        watch(); await work(); await Task.yield()
        return h.n
    }

    func testALookWithNothingNewDrawsNothing() async {
        let m = make()
        await m.monitor.tick()
        let again = await drawn({ _ = m.aiOfflineLine; _ = m.monitor.caps; _ = m.offline; _ = m.monitor.now; _ = m.monitor.recent; _ = m.monitor.asks; _ = m.monitor.questions; _ = m.monitor.answered }) {
            for i in 1...5 { status(seenAt: 1000 + i); await m.monitor.tick() }   // the Mac's AI is there and gives a sign of life all the time
        }
        XCTAssertEqual(again, 0)
        let off = await drawn({ _ = m.aiOfflineLine }) { status(seenAt: 2000, live: false); await m.monitor.tick() }
        XCTAssertGreaterThan(off, 0, "what changes is drawn")
    }
    /// Nobody there: every look found that out anew and drew the window again.
    func testNobodyThereDrawsNothingEither() async {
        let m = make()
        net.goDown()
        await m.monitor.tick()
        let again = await drawn({ _ = m.monitor.caps; _ = m.offline; _ = m.monitor.answered }) { for _ in 1...5 { await m.monitor.tick() } }
        XCTAssertEqual(again, 0)
    }

    private func wait(_ since: Double, _ every: Double, inbox: Double? = nil, _ inboxEvery: Double? = nil, beat: Double = 2) -> Double {
        let t = Date(timeIntervalSince1970: 10_000)
        return BridgeMonitor.wait(now: t, status: t.addingTimeInterval(-since), every: every, inbox: inbox.map { t.addingTimeInterval(-$0) }, inboxEvery: inboxEvery, beat: beat)
    }
    /// The times of the old loop, which woke every 2 s and looked when a look was due.
    func testTheLooksKeepTheirTimes() {
        XCTAssertEqual(wait(0, 5), 6)
        XCTAssertEqual(wait(0, 10), 10)
        XCTAssertEqual(wait(0, 2), 2)
        XCTAssertEqual(wait(0, 1, beat: 0.5), 1)
        XCTAssertEqual(wait(0, 5, inbox: 0, 60), 6)
        XCTAssertEqual(wait(0, 10, inbox: 0, 5), 6, "an answer is waited for")
        XCTAssertEqual(wait(0, 10, inbox: 57, 60), 3)
        XCTAssertEqual(wait(4.9, 5), 1.1, accuracy: 0.001, "woken in between: the next look keeps its time")
        XCTAssertEqual(wait(8, 5), 2, "a slow answer")
        XCTAssertEqual(wait(3, 1, beat: 0.5), 0.5)
    }

    /// The real loop: it wakes for its looks only, and a message he sends, a panel that opens or a countdown wakes it at once.
    func testTheLoopWakesForItsLooksOnly() async throws {
        let m = make(), mon = m.monitor
        mon.active = true
        try await Task.sleep(for: .seconds(6.7))
        XCTAssertEqual(net.at("/v1/status").count, 2)
        XCTAssertLessThanOrEqual(mon.turns, 5, "every 2 s before, whatever was due")
        let inbox = net.at("/v1/inbox").count, t0 = Date()
        mon.terminalSent()   // the inbox was asked 6.7 s ago: now it is due
        try await Task.sleep(for: .seconds(0.3))
        XCTAssertEqual(net.at("/v1/inbox").count, inbox + 1)
        XCTAssertLessThan(net.at("/v1/inbox").last?.timeIntervalSince(t0) ?? 9, 0.3)
        mon.active = false
        let n = net.at("/v1/status").count, turns = mon.turns
        try await Task.sleep(for: .seconds(2.5))
        XCTAssertEqual(net.at("/v1/status").count, n); XCTAssertEqual(mon.turns, turns, "switched off: nothing runs")
    }

    /// The lists beside the chat woke twice a second each. Now they wake to ask, and a window that opens or an app that comes back is not kept waiting.
    func testTheListsSleepUntilTheyAsk() async throws {
        net.set("/v1/agents", #"{"last":0,"agents":[]}"#); net.set("/v1/todos", #"{"last":0,"todos":[]}"#)
        let m = make()
        let loops = [Task { await m.agents.run() }, Task { await m.todos.run() }, Task { await m.changes.run() }]
        defer { for l in loops { l.cancel() }; m.monitor.active = false }
        try await Task.sleep(for: .seconds(0.3))
        XCTAssertEqual(net.at("/v1/agents").count, 0, "the app is not in front")
        m.monitor.active = true
        try await Task.sleep(for: .seconds(0.3))
        XCTAssertEqual(net.at("/v1/agents").count, 1); XCTAssertEqual(net.at("/v1/todos").count, 1)
        try await Task.sleep(for: .seconds(2.2))
        XCTAssertLessThanOrEqual(m.agents.turns, 4); XCTAssertLessThanOrEqual(m.todos.turns, 4); XCTAssertLessThanOrEqual(m.changes.turns, 4)
        m.agents.mode = .open; m.todos.isOpen = true
        try await Task.sleep(for: .seconds(0.3))
        XCTAssertEqual(net.at("/v1/agents").count, 2, "opened: asked at once"); XCTAssertEqual(net.at("/v1/todos").count, 2)
        try await Task.sleep(for: .seconds(3.2))
        XCTAssertEqual(net.at("/v1/agents").count, 3, "and every 3 s from then on"); XCTAssertEqual(net.at("/v1/todos").count, 3)
    }
}
