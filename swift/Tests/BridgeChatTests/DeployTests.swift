import XCTest
@testable import BridgeChat

/// A bridge with an install state, like POST /v1/deploy + GET /v1/status.
private final class DeployBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _inMs = 0, _hold = false
    private var _posts: [String] = []
    var inMs: Int { get { lock.lock(); defer { lock.unlock() }; return _inMs } set { lock.lock(); _inMs = newValue; lock.unlock() } }
    var hold: Bool { get { lock.lock(); defer { lock.unlock() }; return _hold } set { lock.lock(); _hold = newValue; lock.unlock() } }
    var posts: [String] { lock.lock(); defer { lock.unlock() }; return _posts }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let path = req.url?.path ?? ""
        var line = "{}"
        if path.hasSuffix("/v1/status") {
            lock.lock(); line = "{\"terminal\":true,\"recent\":[]" + (_inMs > 0 ? ",\"deployInMs\":\(_inMs)" : "") + (_hold ? ",\"deployHold\":true" : "") + "}"; lock.unlock()
        } else if path.hasSuffix("/v1/deploy") {
            let b = req.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? ""
            lock.lock(); _posts.append(b); lock.unlock()
        }
        return (200, AsyncThrowingStream { c in c.yield(line); c.finish() })
    }
}

private final class Clock: @unchecked Sendable { var now = Date(timeIntervalSince1970: 1_000_000) }

@MainActor
final class DeployTests: XCTestCase {
    private func make(_ t: DeployBridge, _ clock: Clock) -> AIWindowModel {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        return AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                             defaults: UserDefaults(suiteName: "dep-" + UUID().uuidString)!, clock: { clock.now })
    }

    func testNoDeployNoBanner() async {
        let m = make(DeployBridge(), Clock())
        await m.monitor.tick()
        XCTAssertNil(m.monitor.deployPhase(at: Date()))
        XCTAssertFalse(m.monitor.deployPending)
    }

    func testCountdownCountsDownThenSaysInstalling() async {
        let t = DeployBridge(), clk = Clock(); t.inMs = 20_000
        let m = make(t, clk)
        await m.monitor.tick()
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now), .counting(20))
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now.addingTimeInterval(7.2)), .counting(13))
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now.addingTimeInterval(21)), .installing)
        XCTAssertNil(m.monitor.deployPhase(at: clk.now.addingTimeInterval(20 + BridgeMonitor.deployAfter + 1)), "the install never came: back to normal")
    }

    func testNotNowHoldsAndInstallNowReleasesWithThreeSeconds() async {
        let t = DeployBridge(), clk = Clock(); t.inMs = 20_000
        let m = make(t, clk)
        await m.monitor.tick()
        await m.monitor.deployNotNow()
        XCTAssertEqual(t.posts, ["{\"app\":\"chat\",\"hold\":true,\"inSec\":0}"], "the post names the app: the bridge serves three")
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now), .held)
        t.hold = true; t.inMs = 0                      // the bridge, holding
        await m.monitor.tick()
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now), .held)
        await m.monitor.deployInstallNow()
        XCTAssertEqual(t.posts.last, "{\"app\":\"chat\",\"hold\":false,\"inSec\":3}")
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now), .counting(3))
    }

    func testInstallNowDuringCountdownPostsZeroSecondsWithoutAHold() async {
        let t = DeployBridge(), clk = Clock(); t.inMs = 15_000
        let m = make(t, clk)
        await m.monitor.tick()
        await m.monitor.deployInstallNow()
        XCTAssertEqual(t.posts, ["{\"app\":\"chat\",\"hold\":false,\"inSec\":0}"])
        XCTAssertEqual(m.monitor.deployPhase(at: clk.now), .installing)
    }

    func testACancelledCountdownDisappears() async {
        let t = DeployBridge(), clk = Clock(); t.inMs = 15_000
        let m = make(t, clk)
        await m.monitor.tick()
        t.inMs = 0                                     // someone posted inSec 0
        await m.monitor.tick()
        XCTAssertNil(m.monitor.deployPhase(at: clk.now))
    }

    func testStatusDecodesTheDeployFields() throws {
        let s = try JSONDecoder().decode(BridgeStatus.self, from: Data("{\"deployInMs\":4000,\"deployHold\":true}".utf8))
        XCTAssertEqual(s.deployInMs, 4000); XCTAssertTrue(s.deployHold)
        let n = try JSONDecoder().decode(BridgeStatus.self, from: Data("{}".utf8))
        XCTAssertEqual(n.deployInMs, 0); XCTAssertFalse(n.deployHold)
    }
}
