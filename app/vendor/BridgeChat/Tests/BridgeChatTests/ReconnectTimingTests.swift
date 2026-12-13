import XCTest
@testable import BridgeChat

/// #1640: how long the "AI server offline" banner stays after the Mac is reachable again, measured on the real poll loop.
/// `blackhole` is a dead tailnet path: a request hangs for its whole timeout, then times out (what URLSession does when
/// the VPN says connected but nothing comes back). `refused` fails at once (no route).
private final class Net: ChatTransport, @unchecked Sendable {
    enum Mode { case up, blackhole, refused }
    private let lock = NSLock()
    private var _mode = Mode.up
    private var _statusStarts: [Date] = []
    var mode: Mode { get { lock.lock(); defer { lock.unlock() }; return _mode } set { lock.lock(); _mode = newValue; lock.unlock() } }
    var statusStarts: [Date] { lock.lock(); defer { lock.unlock() }; return _statusStarts }

    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let path = req.url?.path ?? ""
        lock.lock(); let m = _mode; if path.hasSuffix("/v1/status") { _statusStarts.append(Date()) }; lock.unlock()
        switch m {
        case .refused: throw URLError(.cannotConnectToHost)
        case .blackhole:
            try await Task.sleep(nanoseconds: UInt64(req.timeoutInterval * 1e9))   // the path stays dead for this request even if the network returns
            throw URLError(.timedOut)
        case .up:
            let body = path.hasSuffix("/v1/status") ? "{\"terminal\":true,\"terminalLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}"
                : path.hasSuffix("/v1/inbox") ? "{\"notes\":[],\"last\":0}" : "{}"
            return (200, AsyncThrowingStream { c in c.yield(body); c.finish() })
        }
    }
}

@MainActor
final class ReconnectTimingTests: XCTestCase {
    private func make(_ n: Net) -> AIWindowModel {
        let d = UserDefaults(suiteName: "reconnect-" + UUID().uuidString)!
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: n, directory: tmpDir(), defaults: d)
    }

    private func waitUntil(_ limit: TimeInterval, _ cond: () -> Bool) async -> TimeInterval? {
        let t0 = Date()
        while Date().timeIntervalSince(t0) < limit {
            if cond() { return Date().timeIntervalSince(t0) }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        return nil
    }

    /// The bridge comes back while a look is stuck on the dead path (the worst moment): the banner must go within ~3 s.
    func testBannerClearsSoonAfterADeadPathComesBack() async {
        let n = Net()
        let m = make(n)
        m.monitor.panelVisible = true
        m.monitor.active = true
        defer { m.monitor.active = false }
        _ = await waitUntil(5) { m.monitor.caps.bridge }
        n.mode = .blackhole
        let toOffline = await waitUntil(30) { m.offline }
        XCTAssertNotNil(toOffline, "never went offline")
        // flip back just after a look has started on the dead path
        let before = n.statusStarts.count
        _ = await waitUntil(30) { n.statusStarts.count > before }
        try? await Task.sleep(nanoseconds: 100_000_000)
        n.mode = .up
        let clear = await waitUntil(40) { !m.offline }
        print(String(format: "#1640 dead path: offline after %.1f s; banner cleared %.1f s after the bridge came back", toOffline ?? -1, clear ?? -1))
        XCTAssertNotNil(clear)
        XCTAssertLessThan(clear ?? 99, 4)
    }

    /// The panel closed (10 s looks while online) and the Mac refusing at once: back within ~1 s of it answering.
    func testBannerClearsSoonWhenRefusedThenUpWithThePanelClosed() async {
        let n = Net()
        let m = make(n)
        m.monitor.active = true
        defer { m.monitor.active = false }
        _ = await waitUntil(5) { m.monitor.caps.bridge }
        n.mode = .refused
        let toOffline = await waitUntil(30) { m.offline }
        XCTAssertNotNil(toOffline)
        let before = n.statusStarts.count
        _ = await waitUntil(30) { n.statusStarts.count > before }
        n.mode = .up
        let clear = await waitUntil(40) { !m.offline }
        print(String(format: "#1640 refused, panel closed: offline after %.1f s; banner cleared %.1f s after the bridge came back", toOffline ?? -1, clear ?? -1))
        XCTAssertNotNil(clear)
        XCTAssertLessThan(clear ?? 99, 2)
    }

    /// A network change (Wi-Fi or the VPN back) looks at once, even while a look is stuck on the old path, and the
    /// stuck look's late failure does not bring the banner back.
    func testANetworkChangeLooksAtOnceAndALateFailureIsIgnored() async {
        let n = Net()
        let m = make(n)
        await m.monitor.tick()
        n.mode = .refused
        await m.monitor.tick()
        XCTAssertTrue(m.offline)
        m.monitor.active = true
        defer { m.monitor.active = false }
        n.mode = .blackhole
        let before = n.statusStarts.count
        _ = await waitUntil(5) { n.statusStarts.count > before }   // a look is now stuck for 3 s
        n.mode = .up
        m.monitor.networkChanged()
        let clear = await waitUntil(5) { !m.offline }
        print(String(format: "#1640 network change: banner cleared %.2f s after the path came back", clear ?? -1))
        XCTAssertLessThan(clear ?? 99, 1)
        try? await Task.sleep(nanoseconds: 3_500_000_000)   // the stuck look fails now
        XCTAssertFalse(m.offline, "a stale failure must not bring the banner back")
    }
}
