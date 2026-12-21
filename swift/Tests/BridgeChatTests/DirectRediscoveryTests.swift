import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// To-do #1954 ("my laptop IP changed [and] I'm on the relay"): on the relay the app asks the bridge where it listens
/// now, tries each address straight from here and keeps the first that answers. A fake probe for the order and the
/// timing; a real StubBridge and a closed port for the probe itself.
final class DirectRediscoveryTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1000)

    func testDueEveryMinuteOnTheRelayAndEveryFiveOtherwise() {
        XCTAssertTrue(DirectRediscovery.due(now: t0, last: nil, onRelay: false), "never asked: ask")
        XCTAssertFalse(DirectRediscovery.due(now: t0.addingTimeInterval(59), last: t0, onRelay: true))
        XCTAssertTrue(DirectRediscovery.due(now: t0.addingTimeInterval(60), last: t0, onRelay: true), "on the relay: every 60 s")
        XCTAssertFalse(DirectRediscovery.due(now: t0.addingTimeInterval(120), last: t0, onRelay: false), "on the address: every 5 minutes")
        XCTAssertTrue(DirectRediscovery.due(now: t0.addingTimeInterval(300), last: t0, onRelay: false))
        XCTAssertFalse(DirectRediscovery.due(now: t0.addingTimeInterval(5), last: t0, onRelay: true, force: true), "a forced ask still waits 10 s")
        XCTAssertTrue(DirectRediscovery.due(now: t0.addingTimeInterval(10), last: t0, onRelay: false, force: true))
    }

    func testOrderPutsTheSavedAddressFirstOnlyWhenTheBridgeStillListsIt() {
        let urls = ["http://192.168.7.31:8788", "nonsense", "http://10.0.0.7:8788", "http://192.168.7.31:8788"]
        XCTAssertEqual(DirectRediscovery.order(urls, prefer: "http://10.0.0.7:8788"), ["http://10.0.0.7:8788", "http://192.168.7.31:8788"])
        XCTAssertEqual(DirectRediscovery.order(urls, prefer: "http://192.168.1.20:8788"), ["http://192.168.7.31:8788", "http://10.0.0.7:8788"], "the old lease is not tried")
        XCTAssertEqual(DirectRediscovery.order([], prefer: "http://192.168.1.20:8788"), [])
    }

    func testPickKeepsTheFirstThatAnswersInTheBridgesOrderWithTheProfilesToken() async {
        final class Seen: @unchecked Sendable { let lock = NSLock(); var tokens: [String?] = []; var timeouts: [TimeInterval] = [] }
        let seen = Seen()
        let probe: DirectRediscovery.Probe = { c, timeout in
            seen.lock.withLock { seen.tokens.append(c.token); seen.timeouts.append(timeout) }
            switch c.baseURL.host {
            case "192.168.7.31": try? await Task.sleep(nanoseconds: 150_000_000); return true   // slower, but first in order
            case "10.0.0.7": return true
            default: return false
            }
        }
        let urls = ["http://192.168.1.20:8788", "http://192.168.7.31:8788", "http://10.0.0.7:8788"]
        let got = await DirectRediscovery.pick(urls: urls, token: " lan-tok ", probe: probe)
        XCTAssertEqual(got, "http://192.168.7.31:8788", "the earlier address wins even when a later one answers first")
        XCTAssertEqual(Set(seen.tokens.compactMap { $0 }), ["lan-tok"], "the same token as every direct call")
        XCTAssertTrue(seen.timeouts.allSatisfy { $0 == DirectRediscovery.probeTimeout })
        let none = await DirectRediscovery.pick(urls: ["http://192.168.1.20:8788"], token: "t", probe: { _, _ in false })
        XCTAssertNil(none, "another network: none answers, the relay stays")
        let empty = await DirectRediscovery.pick(urls: [], token: "t", probe: { _, _ in true })
        XCTAssertNil(empty)
        let saved = await DirectRediscovery.pick(urls: ["http://192.168.7.31:8788", "http://10.0.0.7:8788"], token: "t", prefer: "http://10.0.0.7:8788", probe: { _, _ in true })
        XCTAssertEqual(saved, "http://10.0.0.7:8788", "a saved address that still answers is kept")
    }

    func testTheProbeNeedsAJSONStatusFromTheAddressItself() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let live = BridgeConfig(baseURL: URL(string: stub.url)!, token: "t", sessionKey: "k")
        let up = await DirectRediscovery.verifiedProbe(live, 2)
        XCTAssertTrue(up)
        let dead = BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, token: "t", sessionKey: "k")   // nothing listens on 9
        let down = await DirectRediscovery.verifiedProbe(dead, 1)
        XCTAssertFalse(down)
        let got = await DirectRediscovery.pick(urls: ["http://127.0.0.1:9", stub.url], token: "t", timeout: 2)
        XCTAssertEqual(got, stub.url, "the real probe: the dead address fails, the live one is kept")
    }

    func testLanLiteralIsABareLanAddressOnly() {
        for s in ["http://192.168.1.20:8788", "http://10.0.0.7:8788", "http://172.20.3.4:8788", "http://169.254.1.2:8788", "http://[fd12:3456::9]:8788", "http://[fe80::1]:8788"] {
            XCTAssertTrue(DirectRediscovery.lanLiteral(s), s)
        }
        for s in ["https://mac.vpn.test:8788", "http://100.101.102.103:8788", "http://8.8.8.8:8788", "http://172.32.0.1:8788", "http://[2001:db8::20]:8788", "", "http://999.1.1.1:8788"] {
            XCTAssertFalse(DirectRediscovery.lanLiteral(s), s)
        }
    }
}
