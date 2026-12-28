import CryptoKit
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

    // MARK: another address for the same Mac (to-do #3653)

    /// The Mac got another Wi-Fi address and the app learned it: the key goes along, and nobody is asked again.
    func testAPairedAppKeepsItsKeyAtTheMacsNewAddress() async {
        let mac = Mac(key: "k-old-0123456789"), k = BridgeAppKey()
        BridgeAppKey.store.set("k-old-0123456789", for: "http://192.168.1.20:8788")
        let c = mac.client("http://192.168.7.31:8788")
        await k.ensure(c, decideUrl: nil)
        XCTAssertEqual(BridgeAppKey.key(for: c.config.baseURL), "k-old-0123456789")
        XCTAssertEqual(mac.seen.filter { $0.method == "POST" }.count, 0, "no window on the Mac")
        let asked = mac.seen.filter { $0.url.contains("/proof?") }
        XCTAssertEqual(asked.count, 1)
        XCTAssertNil(header(asked[0].headers, "x-nr-app-key")); XCTAssertNil(header(asked[0].headers, "authorization"), "the question gives nothing away")
    }

    /// Somebody else at the address: a bridge that does not know the key, one that passes the question on to the real Mac
    /// (whose answer names the real Mac's address), and one that answers no such question. None is ever sent the key.
    func testAStrangerAtTheAddressNeverGetsTheKey() async {
        for (who, them) in [("another bridge", Mac(key: "k-another-0123456789")), ("passes it on", Mac(key: "k-old-0123456789", answersFor: "192.168.1.20:8788")),
                            ("an older bridge", Mac(key: "k-old-0123456789", knowsProof: false))] {
            BridgeAppKey.store = MemoryAppKeyStore()
            BridgeAppKey.store.set("k-old-0123456789", for: "http://192.168.1.20:8788")
            let c = them.client("http://192.168.7.31:8788"), k = BridgeAppKey()
            await k.ensure(c, decideUrl: nil)
            _ = await k.ask(c, decideUrl: nil)
            XCTAssertNil(BridgeAppKey.key(for: c.config.baseURL), who)
            XCTAssertFalse(them.seen.contains { $0.headers.values.contains { $0.contains("k-old") } || $0.body.contains("k-old") || $0.url.contains("k-old") }, who)
            XCTAssertEqual(BridgeAppKey.key(for: URL(string: "http://192.168.1.20:8788")!), "k-old-0123456789", who + ": the old address keeps it")
        }
    }

    func testAKeyReplacedElsewhereIsFoundAgainAtTheOldAddress() async {
        let mac = Mac(key: "k-new-0123456789")
        BridgeAppKey.store.set("k-old-0123456789", for: "http://192.168.1.20:8788")
        BridgeAppKey.store.set("k-new-0123456789", for: "http://192.168.7.31:8788")
        await BridgeAppKey().ensure(mac.client("http://192.168.1.20:8788"), decideUrl: nil)
        XCTAssertEqual(BridgeAppKey.key(for: URL(string: "http://192.168.1.20:8788")!), "k-new-0123456789")
    }

    /// Paired through the relay: its key comes over that road, and is used at an address only when that is the same Mac.
    func testAKeyOverTheRelayNeedsNoWindow() async {
        for (mine, mac) in [(true, Mac(key: "k-relay-0123456789")), (false, Mac(key: "k-another-0123456789"))] {
            BridgeAppKey.store = MemoryAppKeyStore()
            final class Calls: @unchecked Sendable { var all: [NativeRelayCall] = [] }
            let calls = Calls(), k = BridgeAppKey(), c = mac.client("http://192.168.7.31:8788")
            k.relay = { { call in calls.all.append(call); return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data(#"{"key":"k-relay-0123456789","device":"d","bridge":"bridge-id-0123456789"}"#.utf8)) } }
            await k.ensure(c, decideUrl: nil)
            XCTAssertEqual(calls.all.map(\.path), ["/v1/app-key"])
            XCTAssertTrue(String(decoding: calls.all[0].body ?? Data(), as: UTF8.self).contains(BridgeDevice.id))
            XCTAssertEqual(BridgeAppKey.key(for: c.config.baseURL), mine ? "k-relay-0123456789" : nil)
            XCTAssertEqual(try? BridgeAppKey.store.key(for: "mac:bridge-id-0123456789"), "k-relay-0123456789", "kept for the Mac")
            XCTAssertEqual(mac.seen.contains { $0.method == "POST" }, !mine)
            _ = await k.ask(c, decideUrl: nil)
            XCTAssertEqual(calls.all.count, 1, "asked for once a launch")
        }
    }

    func testAskSaysWhatCameOfItAndDoesNotWaitTenMinutes() async {
        let mac = Mac(key: "k-another-0123456789"), k = BridgeAppKey(), c = mac.client("http://192.168.7.31:8788")
        await k.ensure(c, decideUrl: nil)
        let o = await k.ask(c, decideUrl: nil)
        XCTAssertEqual(o, .refused)
        let posts = mac.seen.filter { $0.method == "POST" }
        XCTAssertEqual(posts.count, 2); XCTAssertFalse(posts[0].body.contains("asked")); XCTAssertTrue(posts[1].body.contains(#""asked":true"#))
    }

    /// The same words as the bridge's (tests/actor.test.mjs has this vector too).
    func testTheProofIsTheBridges() {
        XCTAssertEqual(BridgeClient.keyProof("k-0123456789abcdef", device: "ipad-1", host: "192.168.7.31:8788", nonce: "AAAAAAAAAAAAAAAAAAAAAA"), "asSAMmbvKGu5WvG2K-9mU6WSzNsBXyHDqhtBbfv9QNQ")
        for (u, h) in [("http://192.168.7.31:8788", "192.168.7.31:8788"), ("https://Mac.example/claude", "mac.example"), ("http://[fd12::9]:8788", "[fd12::9]:8788"), ("https://mac.example:443", "mac.example")] {
            XCTAssertEqual(BridgeClient.hostHeader(URL(string: u)!), h)
        }
    }
}

/// A bridge at whatever address it is called, that knows one key's hash. `answersFor`: the address it signs for (nil:
/// the one it was called at), as when somebody at another address passes the question on to the real Mac.
private final class Mac: ChatTransport, @unchecked Sendable {
    struct Call { var method: String, url: String, headers: [String: String], body: String }
    private let lock = NSLock()
    private var calls: [Call] = []
    let hash: String, answersFor: String?, knowsProof: Bool
    init(key: String, answersFor: String? = nil, knowsProof: Bool = true) {
        hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined(); self.answersFor = answersFor; self.knowsProof = knowsProof
    }
    var seen: [Call] { lock.lock(); defer { lock.unlock() }; return calls }
    func client(_ base: String) -> BridgeClient {
        var c = BridgeConfig(baseURL: URL(string: base)!, token: "the-token", sessionKey: "k"); c.appId = "chat"
        return BridgeClient(config: c, transport: self)
    }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let h = req.allHTTPHeaderFields ?? [:], u = req.url!
        note(Call(method: req.httpMethod ?? "", url: u.absoluteString, headers: h, body: String(decoding: req.httpBody ?? Data(), as: UTF8.self)))
        let answer: (Int, String)
        if u.path == "/v1/app-key/proof" {
            let nonce = URLComponents(url: u, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "nonce" }?.value ?? ""
            let host = answersFor ?? "\(u.host!):\(u.port!)"
            let text = ["roundhouse app key", header(h, "x-nr-device") ?? "", host, nonce].joined(separator: "\n")
            let mac = Data(HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: Data(hash.utf8))))
            let proof = mac.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
            answer = knowsProof ? (200, #"{"proof":"\#(proof)"}"#) : (404, #"{"error":{"message":"not found"}}"#)
        } else if req.httpMethod == "GET" {
            let good = header(h, "x-nr-app-key").map { SHA256.hash(data: Data($0.utf8)).map { String(format: "%02x", $0) }.joined() == hash } ?? false
            answer = (200, #"{"paired":\#(good),"pairing":"mac-confirm"}"#)
        } else { answer = (403, #"{"error":{"message":"not allowed on the Mac","code":"pair-refused"}}"#) }
        return (answer.0, AsyncThrowingStream { c in c.yield(answer.1); c.finish() })
    }
    private func note(_ c: Call) { lock.lock(); calls.append(c); lock.unlock() }
}
private func header(_ h: [String: String], _ name: String) -> String? { h.first { $0.key.lowercased() == name }?.value }
