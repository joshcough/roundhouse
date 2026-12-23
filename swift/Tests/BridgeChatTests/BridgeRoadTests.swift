import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The automatic road (to-do #477; BridgeRoad): the bridge's address while this network reaches it, else the relay, in
/// every app. A fake probe and a fake clock; a real StubBridge for the address that answers and a closed port for one
/// that does not.
final class BridgeRoadTests: XCTestCase {
    final class Clock: @unchecked Sendable { var t = Date(timeIntervalSince1970: 1000) }
    final class Probe: @unchecked Sendable { var up = true; var n = 0 }
    private actor Calls { var list: [NativeRelayCall] = []; func add(_ c: NativeRelayCall) { list.append(c) } }

    private let dead = BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, token: nil, sessionKey: "k")   // nothing listens on 9
    private var saved: BridgeRoad!

    override func setUp() { super.setUp(); saved = NativeRelay.shared.road }
    override func tearDown() { NativeRelay.shared.uninstall(); NativeRelay.shared.road = saved; super.tearDown() }

    /// The background tries (to-do #2328) wait for ever here (until stopped): these tests watch the calls' own probes.
    private func road(_ p: Probe, _ c: Clock) -> BridgeRoad {
        BridgeRoad(probe: { _, _ in p.n += 1; return p.up }, now: { c.t }, sleep: { _ in try? await Task.sleep(nanoseconds: 3_600_000_000_000) })
    }

    func testImpliedModeKeepsSingleRoadProfilesAndMakesPairedOnesAutomatic() {
        XCTAssertEqual(RoadMode.implied(viaRelay: false, paired: false, hasURL: true), .direct)
        XCTAssertEqual(RoadMode.implied(viaRelay: true, paired: false, hasURL: false), .relay)
        XCTAssertEqual(RoadMode.implied(viaRelay: false, paired: true, hasURL: false), .auto, "a direct profile with a pairing")
        XCTAssertEqual(RoadMode.implied(viaRelay: true, paired: true, hasURL: true), .auto, "a relay profile with its own address")
        XCTAssertEqual(RoadMode.implied(viaRelay: true, paired: true, hasURL: false), .relay, "the built-in address may be another Mac")
        let d = UserDefaults(suiteName: "road-\(UUID())")!
        d.set(true, forKey: "boardViaRelay")
        XCTAssertEqual(RoadMode.live(defaults: d, paired: true), .relay)
        d.set("https://mac.test", forKey: "bridgeURL")
        XCTAssertEqual(RoadMode.live(defaults: d, paired: true), .auto)
        d.set("direct", forKey: RoadMode.key)
        XCTAssertEqual(RoadMode.live(defaults: d, paired: true), .direct, "his choice wins")
    }

    /// To-do #1318: Automatic with no address at all (none typed or learned, none built in) takes the relay without a
    /// probe, and stays Automatic: once the bridge has said its address on this Wi-Fi, the next call goes there.
    func testAutomaticWithNoAddressTakesTheRelayAndTheAddressOnceThereIsOne() async {
        let p = Probe(), c = Clock(), r = road(p, c)
        let none = BridgeConfig.fromDefaults(sessionKey: "k", defaultURL: nil, defaults: UserDefaults(suiteName: "road-\(UUID())")!)
        XCTAssertTrue(none.noBridge)
        let got = await r.choose(.auto, paired: true, config: none)
        XCTAssertEqual(got, .relay); XCTAssertEqual(p.n, 0, "nothing to probe")
        r.addressChanged()   // BridgeProfiles.learnAddress: the bridge said where it listens on this network
        let lan = BridgeConfig(baseURL: URL(string: "http://192.168.1.20:8788")!, token: "t", sessionKey: "k")
        let then = await r.choose(.auto, paired: true, config: lan)
        XCTAssertEqual(then, .direct, "same Wi-Fi: the address"); XCTAssertEqual(p.n, 1)
    }

    func testAutoProbesOnceThenKeepsTheAnswerAndFindsOutAgainWhenStale() async {
        let p = Probe(), c = Clock(), r = road(p, c)
        final class Seen: @unchecked Sendable { var roads: [Road] = [] }
        let seen = Seen()
        r.watch { seen.roads.append($0) }
        var got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .direct); XCTAssertEqual(p.n, 1)
        got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(p.n, 1, "a fresh answer is kept")
        p.up = false; c.t += 61
        got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .direct, "a stale answer is used at once")
        for _ in 0..<50 where r.directUp != false { await Task.yield(); try? await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertEqual(p.n, 2, "and found out again behind it")
        got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .relay)
        XCTAssertEqual(seen.roads, [.direct, .relay], "the road in use is told when it changes")
        XCTAssertEqual(r.road, .relay)
    }

    func testFailuresNetworkChangesAndOtherModes() async {
        let p = Probe(), c = Clock(), r = road(p, c)
        r.directFailed(dead)
        XCTAssertEqual(r.guess(.auto, paired: true), .relay)
        XCTAssertEqual(r.guess(.auto, paired: false), .direct, "no pairing: the address is the only road")
        XCTAssertEqual(r.guess(.direct, paired: true), .direct)
        XCTAssertEqual(r.guess(.relay, paired: true), .relay)
        r.networkChanged("wifi-a")      // the first report is only remembered
        XCTAssertEqual(r.directUp, false)
        r.networkChanged("cell")        // another network: forgotten, probed again
        for _ in 0..<50 where r.directUp != true { try? await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertEqual(r.directUp, true)
        XCTAssertEqual(p.n, 1)
        // another address: what the old one did says nothing
        r.directFailed(dead)
        let other = await r.choose(.auto, paired: true, config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:10")!, token: nil, sessionKey: "k"))
        XCTAssertEqual(other, .direct); XCTAssertEqual(p.n, 2)
        let relayOnly = await r.choose(.relay, paired: true, config: dead)
        XCTAssertEqual(relayOnly, .relay)
        XCTAssertEqual(p.n, 2, "one road only: never probed")
    }

    /// The address answers: every call goes there, the relay is never asked.
    func testAutoUsesTheAddressWhileItAnswers() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let cfg = BridgeConfig(baseURL: URL(string: stub.url)!, token: nil, sessionKey: "k")
        let p = Probe(), calls = Calls()
        NativeRelay.shared.road = road(p, Clock())
        NativeRelay.shared.install(mode: { .auto }, paired: { true }, via: { c in await calls.add(c); return nil })
        let before = stub.requests.count
        _ = try await BridgeClient(config: cfg).models()
        XCTAssertEqual(stub.requests.count, before + 1)
        let relayed = await calls.list
        XCTAssertTrue(relayed.isEmpty)
        XCTAssertEqual(NativeRelay.shared.road.road, .direct)
    }

    /// The address does not answer on this network: a read goes again through the relay at once and the next calls go
    /// straight there; a send other than a chat turn is not sent twice.
    func testAutoFallsBackToTheRelayWhenTheAddressDoesNotAnswer() async throws {
        let p = Probe(), calls = Calls()
        NativeRelay.shared.road = road(p, Clock())   // the probe says "up": only the call itself finds the address dead
        NativeRelay.shared.install(mode: { .auto }, paired: { true }, via: { c in
            await calls.add(c)
            return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data(#"{"data":[{"id":"m1"}]}"#.utf8))
        })
        let client = BridgeClient(config: dead)
        let models = try await client.models()
        XCTAssertEqual(models, ["m1"], "the read came back through the relay")
        XCTAssertEqual(NativeRelay.shared.road.road, .relay)
        _ = try await client.postTerminal("hi")
        let got = await calls.list
        XCTAssertEqual(got.map { $0.method + " " + ($0.path ?? "") }, ["GET /v1/models", "POST /v1/terminal"], "the send went straight to the relay")
    }

    func testASendThatFailsOnTheAddressIsNotSentTwice() async throws {
        let p = Probe(), calls = Calls()
        NativeRelay.shared.road = road(p, Clock())
        NativeRelay.shared.install(mode: { .auto }, paired: { true }, via: { c in
            await calls.add(c)
            return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data("{}".utf8))
        })
        let client = BridgeClient(config: dead)
        do { _ = try await client.postTerminal("hi"); XCTFail("the address is dead") } catch { XCTAssertEqual(error as? BridgeError, .unreachable) }
        var got = await calls.list
        XCTAssertTrue(got.isEmpty, "a send is its caller's to check, never sent twice")
        _ = try await client.postTerminal("again")
        got = await calls.list
        XCTAssertEqual(got.map(\.path), ["/v1/terminal"], "the next call takes the relay")
    }

    /// A chat turn (keyed by its job) that cannot reach the address is the relay's: started there, read to the end.
    func testAutoChatTurnFallsBackToTheRelaysJobReads() async throws {
        let p = Probe(), calls = Calls()
        NativeRelay.shared.road = road(p, Clock())
        NativeRelay.jobPollEvery = 0.01
        defer { NativeRelay.jobPollEvery = 1.5 }
        NativeRelay.shared.install(mode: { .auto }, paired: { true }, via: { c in
            await calls.add(c)
            if c.method == "POST" { return PhoneLink.RpcAnswer(status: 202, type: "application/json", body: Data(#"{"job":"j9","status":"running"}"#.utf8)) }
            return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data(#"{"status":"done","text":"hello","result":{"content":"hello"}}"#.utf8))
        })
        var events: [BridgeEvent] = []
        for try await e in BridgeClient(config: dead).stream(body: .object([:]), job: "j9") { events.append(e) }
        XCTAssertEqual(events, [.delta("hello"), .done])
        let got = await calls.list
        XCTAssertEqual(got.first?.path, "/v1/chat/completions"); XCTAssertEqual(got.first?.job, "j9")
        XCTAssertEqual(got.filter { $0.method == "POST" }.count, 1, "one turn, never two")
    }

    /// An iPhone (msgs #743-746): a relay-paired profile on Automatic had settled on the relay (its old address did
    /// not answer); he added this Mac's address in Settings and the next send still went through the relay. A probe of
    /// the old address was in flight and the new address waited on it; the answer about the old one picked the road.
    func testAnAddressAddedAfterTheRelayWasPickedIsTriedFirst() async {
        let old = BridgeConfig(baseURL: URL(string: "http://old.invalid:8788")!, token: nil, sessionKey: "k")
        let mac = BridgeConfig(baseURL: URL(string: "http://192.168.1.20:8788")!, token: "t", sessionKey: "k")
        /// Every probe's host, and the old address's second probe held open until the test lets it end, so "still out"
        /// is a fact here and not a guess about when a background task runs.
        final class Asked: @unchecked Sendable {   // two probes run at once here
            private let l = NSLock(); private var list: [String] = []
            private var opened = false, held: CheckedContinuation<Void, Never>?, ended = false
            func add(_ h: String) -> Int { l.withLock { list.append(h); return list.filter { $0 == h }.count } }
            var hosts: [String] { l.withLock { list } }
            var oldEnded: Bool { l.withLock { ended } }
            func hold() async {
                await withCheckedContinuation { c in
                    let now = l.withLock { () -> Bool in if opened { return true }; held = c; return false }
                    if now { c.resume() }
                }
                l.withLock { ended = true }
            }
            func open() { let c = l.withLock { () -> CheckedContinuation<Void, Never>? in opened = true; defer { held = nil }; return held }; c?.resume() }
        }
        func until(_ what: String, _ ok: () -> Bool) async {   // a condition, not a time: fails only if it never comes
            for _ in 0..<10_000 where !ok() { try? await Task.sleep(nanoseconds: 1_000_000) }
            XCTAssertTrue(ok(), what)
        }
        let asked = Asked(), c = Clock()
        let r = BridgeRoad(probe: { cfg, _ in
            let n = asked.add(cfg.baseURL.host ?? "")
            if cfg.baseURL.host == "old.invalid" { if n > 1 { await asked.hold() }; return false }   // times out
            return true
        }, now: { c.t })
        var got = await r.choose(.auto, paired: true, config: old)
        XCTAssertEqual(got, .relay, "settled on the relay")
        c.t += 61
        got = await r.choose(.auto, paired: true, config: old)   // stale: the old address is probed again behind it
        XCTAssertEqual(got, .relay)
        await until("the old address's probe is out") { asked.hosts.count == 2 }
        // he adds the address now, while that probe is still out (the guard only ends a regression that waits on it,
        // which would otherwise hang here; then the asserts below fail)
        let guardHang = Task { if (try? await Task.sleep(nanoseconds: 5_000_000_000)) != nil { asked.open() } }
        got = await r.choose(.auto, paired: true, config: mac)
        guardHang.cancel()
        XCTAssertEqual(got, .direct, "the new address is asked itself, not answered for by the old one's probe")
        XCTAssertEqual(asked.hosts, ["old.invalid", "old.invalid", "192.168.1.20"])
        XCTAssertFalse(asked.oldEnded, "the old probe was still out")
        asked.open()                                              // the old probe ends: it says nothing about the new address
        await until("the old probe ended") { asked.oldEnded }
        XCTAssertEqual(r.directUp, true)
        got = await r.choose(.auto, paired: true, config: mac)
        XCTAssertEqual(got, .direct)
    }

    /// Settings changed the live address (BridgeProfiles calls addressChanged): nothing the old address did is kept, the
    /// window's guess is the address again, and the next call probes the new one before it picks.
    func testAddressChangedForgetsTheRelayPickedForTheOldAddress() async {
        let old = BridgeConfig(baseURL: URL(string: "http://old.invalid:8788")!, token: nil, sessionKey: "k")
        let mac = BridgeConfig(baseURL: URL(string: "http://192.168.1.20:8788")!, token: "t", sessionKey: "k")
        let p = Probe(), c = Clock(), r = road(p, c)
        r.directFailed(old)
        XCTAssertEqual(r.guess(.auto, paired: true), .relay)
        r.addressChanged()
        XCTAssertNil(r.directUp)
        XCTAssertEqual(r.guess(.auto, paired: true), .direct, "the window loads the board on the address again")
        let got = await r.choose(.auto, paired: true, config: mac)
        XCTAssertEqual(got, .direct); XCTAssertEqual(p.n, 1, "probed first")
        r.directFailed(old)   // a call to the old address that was still out fails late
        XCTAssertEqual(r.directUp, true, "a late answer about the old address says nothing about the new one")
    }

    /// Automatic on the relay keeps asking the address: once the answer is a minute old the next call probes it behind
    /// itself, and the calls after take the address when it answers (the background tries, to-do #2328, are held here).
    func testAutomaticOnTheRelayTriesTheAddressAgainEveryMinute() async {
        let p = Probe(), c = Clock(), r = road(p, c)
        p.up = false
        var got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .relay)
        p.up = true; c.t += 30
        got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .relay); XCTAssertEqual(p.n, 1, "a fresh answer is kept")
        c.t += 31
        got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .relay, "used at once")
        for _ in 0..<50 where r.directUp != true { try? await Task.sleep(nanoseconds: 1_000_000) }
        got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .direct, "the address again")
    }

    /// To-do #2328: the waits between background tries: 2, 4, 8, 16, then every 30 s.
    func testBackgroundTriesBackOffToThirtySeconds() {
        XCTAssertEqual((0..<7).map(BridgeRoad.retryDelay), [2, 4, 8, 16, 30, 30, 30])
        XCTAssertEqual(BridgeRoad.retryDelay(-1), 2); XCTAssertEqual(BridgeRoad.retryDelay(1000), 30)
    }

    /// To-do #2328 ("I'm back in the room right next to my computer"): Automatic on the relay tries the address again by
    /// itself, with no call and no relaunch, each try short, and goes back to the address on its first answer.
    func testAutomaticOnTheRelayTriesTheAddressByItselfAndGoesBackToIt() async {
        final class Waits: @unchecked Sendable { var list: [TimeInterval] = []; var timeouts: [TimeInterval] = []; var tries = 0 }
        let p = Probe(), c = Clock(), w = Waits()
        let r = BridgeRoad(probe: { _, t in p.n += 1; w.timeouts.append(t); return p.up }, now: { c.t },
                           sleep: { d in w.list.append(d); try? await Task.sleep(nanoseconds: 1_000_000) })
        final class Seen: @unchecked Sendable { var roads: [Road] = [] }
        let seen = Seen()
        r.watch { seen.roads.append($0) }
        r.watchTries { w.tries += 1 }
        p.up = false
        r.directFailed(dead)   // a call on the address failed: the relay
        XCTAssertEqual(r.road, .relay); XCTAssertTrue(r.retrying)
        XCTAssertEqual(r.lastDirectTry, c.t)
        for _ in 0..<500 where p.n < 5 { try? await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertGreaterThanOrEqual(p.n, 5)
        XCTAssertEqual(Array(w.list.prefix(5)), [2, 4, 8, 16, 30], "backing off to every 30 s")
        XCTAssertTrue(w.timeouts.allSatisfy { $0 == r.retryTimeout }, "each try short")
        XCTAssertEqual(r.road, .relay, "still nothing: still the relay")
        XCTAssertGreaterThanOrEqual(w.tries, 5, "the header is told after every try")
        p.up = true; c.t += 100   // back on the Mac's Wi-Fi
        for _ in 0..<500 where r.road != .direct { try? await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertEqual(r.road, .direct, "the address again, by itself")
        XCTAssertEqual(r.directUp, true); XCTAssertEqual(r.lastDirectTry, c.t)
        XCTAssertEqual(seen.roads, [.relay, .direct])
        for _ in 0..<100 where r.retrying { try? await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertFalse(r.retrying, "no more tries once it answers")
        let got = await r.choose(.auto, paired: true, config: dead)
        XCTAssertEqual(got, .direct)
    }

    /// To-do #2328: back in front, Automatic on the relay tries the address at once (not at the next wait); Relay only
    /// never tries it.
    func testForegroundTriesTheAddressAtOnceAndRelayOnlyNever() async {
        let p = Probe(), c = Clock(), r = road(p, c)
        p.up = false
        r.directFailed(dead)
        XCTAssertTrue(r.retrying)
        p.up = true
        r.foreground()
        for _ in 0..<200 where r.road != .direct { try? await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertEqual(r.road, .direct); XCTAssertEqual(p.n, 1)
        XCTAssertFalse(r.retrying)
        r.foreground()
        try? await Task.sleep(nanoseconds: 5_000_000)
        XCTAssertEqual(p.n, 1, "on the address already: nothing to try")
        p.up = false
        r.directFailed(dead)
        XCTAssertTrue(r.retrying)
        _ = await r.choose(.relay, paired: true, config: dead)   // he picked Relay only
        XCTAssertFalse(r.retrying, "Relay only: no background tries")
        r.foreground()
        try? await Task.sleep(nanoseconds: 5_000_000)
        XCTAssertEqual(p.n, 1, "nor one on coming back")
    }

    /// To-do #2328: the header's "on this Wi-Fi" comes from the path's kind.
    func testNetworkKindFromThePathSignature() {
        XCTAssertEqual(BridgeRoad.networkKind("satisfied|wifi|en0"), "wifi")
        XCTAssertEqual(BridgeRoad.networkKind("satisfied|cell|pdp_ip0"), "cellular")
        XCTAssertEqual(BridgeRoad.networkKind("satisfied|wifi,cell|en0,pdp_ip0"), "wifi")
        XCTAssertEqual(BridgeRoad.networkKind("satisfied|wired|en1"), "")
        XCTAssertEqual(BridgeRoad.networkKind(nil), ""); XCTAssertEqual(BridgeRoad.networkKind("cell"), "")
        let r = BridgeRoad(probe: { _, _ in true })
        r.networkChanged("satisfied|wifi|en0")
        XCTAssertEqual(r.network, "wifi")
    }

    /// To-do #2328: why the header's road is the relay (the board turns it into words).
    func testWhyTheRoadIsTheRelay() {
        XCTAssertEqual(RoadWatch.relayWhy("direct", mode: .auto, host: "192.168.1.20"), "")
        XCTAssertEqual(RoadWatch.relayWhy("relay", mode: .relay, host: "192.168.1.20"), "chosen")
        XCTAssertEqual(RoadWatch.relayWhy("relay", mode: .auto, host: BridgeConfig.noBridgeHost), "noAddress")
        XCTAssertEqual(RoadWatch.relayWhy("relay", mode: .auto, host: nil), "noAddress")
        XCTAssertEqual(RoadWatch.relayWhy("relay", mode: .auto, host: "192.168.1.20"), "noAnswer")
    }

    func testTheRoadInUseInHisWords() {
        XCTAssertTrue(RoadWatch.words(.relay, mode: .auto).contains("does not answer on this network"))
        XCTAssertTrue(RoadWatch.words(.direct, mode: .auto).contains("this network reaches it"))
        XCTAssertEqual(RoadWatch.words(.direct, mode: .relay), "Using the relay.")
        XCTAssertEqual(RoadMode.allCases.map(\.label), ["Automatic", "Address only", "Relay only"])
    }
}
