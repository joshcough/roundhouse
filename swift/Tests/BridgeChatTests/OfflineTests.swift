import XCTest
@testable import BridgeChat

/// A bridge that can be switched off like Tailscale: every request throws while `down`.
private final class Switchable: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _down = false
    private var _paths: [String] = []
    var down: Bool { get { lock.lock(); defer { lock.unlock() }; return _down } set { lock.lock(); _down = newValue; lock.unlock() } }
    func count(_ path: String) -> Int { lock.lock(); defer { lock.unlock() }; return _paths.filter { $0 == path }.count }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        lock.lock(); _paths.append(req.url?.path ?? ""); let d = _down; lock.unlock()
        if d { throw URLError(.cannotConnectToHost) }
        let path = req.url?.path ?? ""
        let lines: [String]
        if path.hasSuffix("/v1/status") { lines = ["{\"terminal\":true,\"terminalLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}"] }
        else if path.hasSuffix("/v1/chat/completions") { lines = [content("hi"), stopChunk, "data: [DONE]"] }
        else if path.hasSuffix("/v1/terminal") { lines = ["{\"ok\":true,\"id\":1}"] }
        else { lines = ["{}"] }
        return (200, AsyncThrowingStream { c in lines.forEach { c.yield($0) }; c.finish() })
    }
}

@MainActor
final class OfflineTests: XCTestCase {
    private func make(_ t: Switchable, defaults: UserDefaults? = nil) -> AIWindowModel {
        let d = defaults ?? UserDefaults(suiteName: "off-" + UUID().uuidString)!
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(), defaults: d)
    }

    private func settle(_ m: AIWindowModel) async {
        try? await Task.sleep(nanoseconds: 50_000_000)
        for _ in 0..<200 where m.ask.busy || m.terminal.sending { try? await Task.sleep(nanoseconds: 10_000_000) }
    }

    func testFirstRunGuessIsNeverOffline() async {
        let t = Switchable(); t.down = true
        let m = make(t)
        await m.monitor.tick()
        XCTAssertFalse(m.offline)       // this URL has never answered: could be a wrong address, not a lost VPN
    }

    func testTheDotIsGreenOnlyWhenTheMacAnswered() async {
        let t = Switchable(); t.down = true
        let m = make(t)
        XCTAssertEqual(AIBadge.color(m.monitor), .gray); await m.monitor.tick(); XCTAssertEqual(AIBadge.color(m.monitor), .gray, "never answered")
        t.down = false; await m.monitor.tick(); XCTAssertEqual(AIBadge.color(m.monitor), .green)
        t.down = true; await m.monitor.tick(); XCTAssertEqual(AIBadge.color(m.monitor), .red)
    }

    func testOfflineThenOnlineClearsTheBanner() async {
        let t = Switchable()
        let m = make(t)
        await m.monitor.tick()
        t.down = true
        await m.monitor.tick()
        XCTAssertTrue(m.offline)
        t.down = false
        await m.monitor.tick()
        XCTAssertFalse(m.offline)
    }

    func testAMessageSentOfflineWaitsKeepsItsWordsAndGoesOutOnceOnReconnect() async {
        let t = Switchable()
        let m = make(t)
        await m.monitor.tick()
        t.down = true
        await m.monitor.tick()
        m.draft = "is this a ii-V?"
        m.send()
        XCTAssertEqual(t.count("/claude/v1/chat/completions"), 0)
        XCTAssertEqual(m.draft, "is this a ii-V?")
        XCTAssertEqual(m.waiting, .ask)
        await m.monitor.tick()                       // still down: still waiting
        XCTAssertEqual(t.count("/claude/v1/chat/completions"), 0)
        t.down = false
        await m.monitor.tick()                       // answers: sent
        await settle(m)
        XCTAssertEqual(t.count("/claude/v1/chat/completions"), 1)
        XCTAssertEqual(m.draft, "")
        XCTAssertNil(m.waiting)
        await m.monitor.tick(); await m.monitor.tick()
        XCTAssertEqual(t.count("/claude/v1/chat/completions"), 1)   // never twice
    }

    func testATerminalSendThatFailsOnTheNetworkKeepsTheDraftAndWaits() async {
        let t = Switchable()
        let m = make(t)
        await m.monitor.tick()
        m.selectTab(.terminal)
        XCTAssertEqual(m.tab, .terminal)
        m.draft = "build the thing"
        t.down = true                                // the monitor has not noticed yet
        await m.send()?.value
        XCTAssertEqual(m.draft, "build the thing")   // back in the box
        XCTAssertTrue(m.offline)                     // the failure made it look again
        XCTAssertEqual(m.waiting, .terminal)
        t.down = false
        await m.monitor.tick()
        await settle(m)
        XCTAssertEqual(t.count("/claude/v1/terminal"), 2)   // the failed try + the one reconnect send
        XCTAssertEqual(m.draft, "")
    }
}
