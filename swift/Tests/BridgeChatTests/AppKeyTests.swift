import XCTest
@testable import BridgeChat

/// The app's own proof that a tap is his (AppKey.swift, bridge/actor.mjs): every request carries the key once paired,
/// and pairing asks the bridge first, then POSTs /v1/app-key where the bridge says it pairs.
private final class PairBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _seen: [(method: String, url: String, key: String?)] = []
    var state = #"{"paired":false,"pairing":"mac-confirm"}"#, pairCode = 200
    var seen: [(method: String, url: String, key: String?)] { lock.lock(); defer { lock.unlock() }; return _seen }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        lock.lock(); _seen.append((req.httpMethod ?? "", req.url?.absoluteString ?? "", req.value(forHTTPHeaderField: "x-nr-app-key"))); lock.unlock()
        let (code, body): (Int, String) = req.httpMethod == "GET" ? (200, state) : (pairCode, pairCode == 200 ? #"{"key":"k-123456789012345678901234567890","device":"d"}"# : #"{"error":{"message":"not allowed on the Mac"}}"#)
        return (code, AsyncThrowingStream { c in c.yield(body); c.finish() })
    }
}

@MainActor
final class AppKeyTests: XCTestCase {
    private var saved: AppKeyStore!
    override func setUp() async throws { saved = BridgeAppKey.store; BridgeAppKey.store = MemoryAppKeyStore() }
    override func tearDown() async throws { BridgeAppKey.store = saved }

    private func client(_ net: PairBridge, _ base: String = "https://mac.example/claude/") -> BridgeClient {
        var c = BridgeConfig(baseURL: URL(string: base)!, sessionKey: "k"); c.appId = "chat"
        return BridgeClient(config: c, transport: net)
    }

    func testNoKeyNoHeaderThenEveryRequestCarriesIt() {
        let c = client(PairBridge())
        XCTAssertNil(c.request("POST", "/v1/todos/1/action").value(forHTTPHeaderField: "x-nr-app-key"))
        BridgeAppKey.store.set("secret", for: "https://mac.example/claude")
        XCTAssertEqual(c.request("POST", "/v1/todos/1/action").value(forHTTPHeaderField: "x-nr-app-key"), "secret", "one key per bridge, trailing slash or not")
        XCTAssertNil(client(PairBridge(), "https://other.example/claude").request("GET", "/v1/status").value(forHTTPHeaderField: "x-nr-app-key"), "never sent to another bridge")
    }

    func testPairsOnTheBridgeThenSendsTheKey() async {
        let net = PairBridge(), k = BridgeAppKey(), c = client(net)
        await k.ensure(c, decideUrl: nil)
        XCTAssertEqual(net.seen.map(\.method), ["GET", "POST"])
        XCTAssertEqual(net.seen[1].url, "https://mac.example/claude/v1/app-key")
        XCTAssertEqual(BridgeAppKey.key(for: c.config.baseURL), "k-123456789012345678901234567890")
        XCTAssertEqual(c.request("GET", "/v1/board/notices").value(forHTTPHeaderField: "x-nr-app-key"), "k-123456789012345678901234567890")
        await k.ensure(c, decideUrl: nil)
        XCTAssertEqual(net.seen.count, 2, "checked once a launch")
    }

    func testTailnetBridgePairsOnTheDecisionListener() async {
        let net = PairBridge(); net.state = #"{"paired":false,"pairing":"tailnet"}"#
        await BridgeAppKey().ensure(client(net), decideUrl: "http://100.64.0.10:8790/")
        XCTAssertEqual(net.seen.last?.url, "http://100.64.0.10:8790/v1/app-key")
    }

    /// To-do #3588: a key that cannot be read now is no reason to pair again.
    func testAKeyThatCannotBeReadIsNotPairedOver() async {
        final class Locked: AppKeyStore, @unchecked Sendable {
            var sets = 0
            func key(for bridge: String) throws -> String? { throw AIKeyError(status: errSecInteractionNotAllowed) }
            func set(_ key: String?, for bridge: String) { sets += 1 }
        }
        let store = Locked(), net = PairBridge(), k = BridgeAppKey(); BridgeAppKey.store = store
        await k.ensure(client(net), decideUrl: nil)
        XCTAssertEqual(net.seen.count, 0); XCTAssertEqual(store.sets, 0)
        BridgeAppKey.store = MemoryAppKeyStore()
        await k.ensure(client(net), decideUrl: nil)
        XCTAssertEqual(net.seen.count, 2, "the next poll looks again, at once")
    }

    func testPairedOffOrRefusedAsksNoMore() async {
        let paired = PairBridge(); paired.state = #"{"paired":true,"pairing":"mac-confirm"}"#
        await BridgeAppKey().ensure(client(paired), decideUrl: nil)
        XCTAssertEqual(paired.seen.map(\.method), ["GET"])
        let off = PairBridge(); off.state = #"{"paired":false,"pairing":"off"}"#
        await BridgeAppKey().ensure(client(off), decideUrl: nil)
        XCTAssertEqual(off.seen.map(\.method), ["GET"], "a bridge that pairs nothing is never asked to")
        let no = PairBridge(); no.pairCode = 403
        // A fixed clock: the nightly run once slept the Mac 938 s mid-test, and the wall clock passed the ten minutes.
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        let k = BridgeAppKey(), c = client(no)
        k.clock = { now }
        await k.ensure(c, decideUrl: nil)
        XCTAssertNil(BridgeAppKey.key(for: c.config.baseURL))
        now += BridgeAppKey.retryAfter - 1
        await k.ensure(c, decideUrl: nil)
        XCTAssertEqual(no.seen.count, 2, "a refused pairing is not asked again for ten minutes")
        now += 1
        await k.ensure(c, decideUrl: nil)
        XCTAssertEqual(no.seen.map(\.method), ["GET", "POST", "GET", "POST"], "after ten minutes it asks again")
    }
}
