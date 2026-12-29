import XCTest
import CryptoKit
#if canImport(UserNotifications)
import UserNotifications
#endif
@testable import BridgeChat
import BridgeChatTestSupport

/// To-do #329 (push from every profile, labelled, each with its own switch) and #337 (Allow / Deny on a relay card's
/// notification opens the app on that card and starts the answer, which the approve key signs behind Face ID).
@MainActor
final class PushProfilesTests: XCTestCase {
    @MainActor private final class Sys: PushSystem {
        var badgeNow: Int? { nil }
        var notices: [[String: String]] = []
        func authorization() async -> PushAuth { .allowed }
        func requestAuthorization() async -> Bool { true }
        func registerForRemoteNotifications() {}
        func unregisterForRemoteNotifications() {}
        var isRegistered: Bool? { nil }
        func keepBadge(_ n: Int?, done: @escaping @MainActor () -> Void) { done() }
        func removeStrangers(known: Set<String>) async {}
        func setBadge(_ n: Int, done: @escaping @MainActor (String?) -> Void) { done(nil) }
        func noticeNumbers(live: String?) async -> [NoticeNumber] { [] }
        func dropWaitingNumbers() async {}
        func notify(title: String, body: String, userInfo: [String: String]) { notices.append(userInfo) }
    }
    private final class Net: ChatTransport, @unchecked Sendable {
        private let lock = NSLock(); private var _reqs: [URLRequest] = []
        var reqs: [URLRequest] { lock.lock(); defer { lock.unlock() }; return _reqs }
        var bodies: [String] { reqs.filter { ($0.url?.path ?? "").hasSuffix("/v1/apns/register") }.map { String(decoding: $0.httpBody ?? Data(), as: UTF8.self) } }
        func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            lock.lock(); _reqs.append(req); lock.unlock()
            return (200, AsyncThrowingStream { c in c.yield(#"{"ok":true,"push":true}"#); c.finish() })
        }
    }

    private func push(_ net: Net = Net()) -> (BridgePush, Sys, Net) {
        let sys = Sys()
        let p = BridgePush(system: sys, defaults: UserDefaults(suiteName: "pp-" + UUID().uuidString)!, bundleId: "com.j.chat", environment: "development")
        p.transportFactory = { net }; p.decideRetryDelay = 0
        p.enableForTest()
        return (p, sys, net)
    }
    private func client(_ url: String = "https://work.example", net: Net) -> BridgeClient {
        var c = BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k"); c.appId = "chat"
        return BridgeClient(config: c, transport: net)
    }
    private func json(_ s: String) -> [String: Any] { (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] ?? [:] }

    // MARK: #329 registration

    func testRegistrationNamesTheProfileItsLabelAndRoad() async {
        let (p, _, net) = push()
        var live = PushProfile(id: "A-1", label: "Work", on: true, relay: true)
        p.profile = { live }
        p.tokenArrived("ab12")
        await p.tick(client(net: net), wanted: true)
        XCTAssertEqual(net.bodies, [#"{"app":"chat","bundleId":"com.j.chat","env":"development","label":"Work","profile":"A-1","road":"relay","token":"ab12"}"#])
        // his switch for this profile off: the bridge keeps the device and pushes nothing to it
        live.on = false
        await p.profileChanged(now: true)
        XCTAssertEqual(json(net.bodies.last!)["muted"] as? Bool, true)
        // renamed: the bridge hears the new label at once
        live.on = true; live.label = "Office"
        await p.profileChanged(now: true)
        XCTAssertEqual(json(net.bodies.last!)["label"] as? String, "Office")
        XCTAssertNil(json(net.bodies.last!)["muted"])
        XCTAssertEqual(net.bodies.count, 3)
    }

    func testAnotherProfileGoingLiveNeverRegistersWithTheOldBridgeUnderItsName() async {
        let (p, _, net) = push()
        var live = PushProfile(id: "A-1", label: "Work")
        p.profile = { live }
        p.tokenArrived("ab12")
        await p.tick(client(net: net), wanted: true)
        live = PushProfile(id: "B-2", label: "Home")   // switched: the last poll was Work's bridge
        await p.profileChanged(now: true)
        XCTAssertEqual(net.bodies.count, 1, "Home's name never goes to Work's bridge")
        await p.tick(client("https://home.example", net: net), wanted: true)
        XCTAssertEqual(net.bodies.count, 2)
        XCTAssertEqual(net.reqs.last?.url?.host, "home.example")
        XCTAssertEqual(json(net.bodies.last!)["label"] as? String, "Home")
    }

    func testTheAppSwitchStillMutesEveryProfileAndForgetSaysOnlyForget() async {
        let (p, _, _) = push()
        p.tokenArrived("ab12")
        await p.setNotifications(on: false)
        let body = String(decoding: p.registrationBody(app: "chat", profile: PushProfile(id: "A", label: "Work"))!, as: UTF8.self)
        XCTAssertEqual(json(body)["muted"] as? Bool, true)
        let gone = String(decoding: p.registrationBody(app: "chat", profile: PushProfile(id: "A", label: "Work"), forget: true)!, as: UTF8.self)
        XCTAssertEqual(gone, #"{"app":"chat","bundleId":"com.j.chat","env":"development","forget":true,"token":"ab12"}"#)
        XCTAssertNil(BridgePush(system: Sys(), defaults: UserDefaults(suiteName: "pp-" + UUID().uuidString)!, bundleId: "x.y.z", environment: "development")
            .registrationBody(app: "chat", profile: nil), "no token yet: nothing to send")
    }

    func testRegisterElsewhereSendsThatProfilesBodyOnItsOwnRoad() async {
        let (p, _, _) = push()
        p.tokenArrived("ab12")
        var sent: [String] = []
        let ok = await p.register(elsewhere: PushProfile(id: "B-2", label: "Home", on: false)) { body in
            sent.append(String(decoding: body, as: UTF8.self)); return (true, true)
        }
        XCTAssertTrue(ok)
        XCTAssertEqual(json(sent[0])["profile"] as? String, "B-2"); XCTAssertEqual(json(sent[0])["muted"] as? Bool, true)
        XCTAssertEqual(json(sent[0])["road"] as? String, "direct")
        XCTAssertEqual(json(sent[0])["icon"] as? Bool, false, "to-do #3668: the icon is the live Mac's, this one's pushes carry no number")
        p.disableForTest()
        let off = await p.register(elsewhere: PushProfile(id: "B-2", label: "Home")) { _ in XCTFail("push is off"); return (true, nil) }
        XCTAssertFalse(off)
    }

    /// To-do #3120: a deleted profile's bridge is told to forget this phone after the profile has left the list. Looked up by
    /// its id there was no road any more, so it was never told and kept pushing its own number to the icon.
    func testADeletedProfilesBridgeIsStillTold() async throws {
        let (p, _, net) = push(); p.tokenArrived("ab12")
        let gone = BridgeProfile(name: "Work", url: "https://work.example", token: "t")   // in no list any more
        let road = try XCTUnwrap(BridgeProfiles.pushRoad(of: gone, transport: { net }))
        let told = await p.register(elsewhere: gone.pushProfile, forget: true, send: road)
        XCTAssertTrue(told)
        XCTAssertEqual(net.reqs.last?.url?.host, "work.example")
        XCTAssertEqual(json(net.bodies.last!)["forget"] as? Bool, true)
    }

    /// To-do #3668: two profiles may be one bridge, which now has this phone as "not live": the live one says otherwise at once.
    func testTheLiveProfileRegistersAgainAfterAnotherWasTold() async {
        let (p, _, net) = push(); p.tokenArrived("ab12")
        p.profile = { PushProfile(id: "A-1", label: "Home") }
        await p.tick(client(net: net), wanted: true)
        _ = await p.register(elsewhere: PushProfile(id: "B-2", label: "Same Mac")) { _ in (true, true) }
        XCTAssertEqual(net.bodies.count, 2)
        XCTAssertNil(json(net.bodies.last!)["icon"], "the live Mac's pushes keep their number")
        XCTAssertEqual(json(net.bodies.last!)["profile"] as? String, "A-1")
    }

    func testAfterAForgetTheLiveProfileRegistersAgain() async {
        let (p, _, net) = push(); p.tokenArrived("ab12")
        p.profile = { PushProfile(id: "A-1", label: "Home") }
        await p.tick(client(net: net), wanted: true); await p.tick(client(net: net), wanted: true)
        XCTAssertEqual(net.bodies.count, 1)
        _ = await p.register(elsewhere: PushProfile(id: "B-2", label: "Same Mac"), forget: true) { _ in (true, true) }
        await p.tick(client(net: net), wanted: true)
        XCTAssertEqual(net.bodies.count, 2, "both profiles may be one bridge, which has just dropped this phone")
    }

    // MARK: #337 the buttons

    #if canImport(UserNotifications)
    func testTheRelayCategoryOpensTheAppForBothButtons() {
        let c = BridgePush.askAppCategory
        XCTAssertEqual(c.identifier, "NR_ASK_APP")
        XCTAssertEqual(c.actions.map(\.identifier), ["NR_ALLOW_APP", "NR_DENY_APP"])
        XCTAssertEqual(c.actions.map(\.title), ["Allow", "Deny"])
        XCTAssertTrue(c.actions.allSatisfy { $0.options.contains(.foreground) }, "the approve key's Face ID needs the app in front")
        XCTAssertTrue(c.actions[0].options.contains(.authenticationRequired))
        XCTAssertTrue(c.actions[1].options.contains(.destructive))
    }
    #endif

    func testInAppButtonsMapToADecisionTheAppMakes() {
        let a = PushAction.decision(actionId: "NR_ALLOW_APP", userInfo: ["ask": "ask-1"])
        XCTAssertEqual(a?.allow, true); XCTAssertEqual(a?.inApp, true)
        XCTAssertEqual(PushAction.decision(actionId: "NR_DENY_APP", userInfo: ["ask": "ask-1"])?.allow, false)
        XCTAssertEqual(PushAction.decision(actionId: "NR_ALLOW", userInfo: ["ask": "ask-1"])?.inApp, false)
        XCTAssertNil(PushAction.decision(actionId: "NR_ALLOW_APP", userInfo: [:]))
        XCTAssertEqual(PushAction.profile(["profile": "P-1"]), "P-1"); XCTAssertNil(PushAction.profile(["profile": ""])); XCTAssertNil(PushAction.profile([:]))
    }

    func testAllowOnARelayCardOpensTheAppOnItAndSendsNothing() async {
        let (p, sys, net) = push()
        var heard: [String: Any]?
        let o = NotificationCenter.default.addObserver(forName: BridgePush.openAINotification, object: nil, queue: nil) { n in
            heard = n.userInfo as? [String: Any]
        }
        defer { NotificationCenter.default.removeObserver(o) }
        await p.handle(actionId: "NR_ALLOW_APP", userInfo: ["ask": "ask-r-1", "profile": "P-9"])
        XCTAssertEqual(heard?["ask"] as? String, "ask-r-1"); XCTAssertEqual(heard?["profile"] as? String, "P-9")
        XCTAssertTrue(net.reqs.isEmpty, "no decision listener, no bridge address: the app decides it")
        XCTAssertTrue(sys.notices.isEmpty, "never \"Couldn't send\"")
        XCTAssertEqual(p.takeOpenCard(), PushOpenCard(ask: "ask-r-1", allow: true, profile: "P-9"))
        XCTAssertNil(p.takeOpenCard(), "taken once")
        await p.handle(actionId: "NR_DENY_APP", userInfo: ["ask": "ask-r-2"])
        XCTAssertEqual(p.takeOpenCard(), PushOpenCard(ask: "ask-r-2", allow: false, profile: nil))
    }

    func testOpenCardStepAnswersWaitsOrSendsAnAllowToTheMac() {
        func prompt(_ ask: String, allowable: Bool) -> PhoneRelay.Prompt {
            PhoneRelay.Prompt(ask: ask, kind: "permission", tool: "Bash", what: "", command: "ls", reason: "", repo: "", worker: "", expiresAt: 1, allowable: allowable, ph: "h")
        }
        let allow = PushOpenCard(ask: "a1", allow: true), deny = PushOpenCard(ask: "a1", allow: false)
        XCTAssertEqual(allow.step([]), .wait, "not through the relay yet")
        XCTAssertEqual(allow.step([prompt("a0", allowable: true)]), .wait)
        XCTAssertEqual(allow.step([prompt("a1", allowable: true)]), .answer(prompt("a1", allowable: true), allow: true))
        XCTAssertEqual(allow.step([prompt("a1", allowable: false)]), .allowOnMac(prompt("a1", allowable: false)), "cut text: never allowed here")
        XCTAssertEqual(deny.step([prompt("a1", allowable: false)]), .answer(prompt("a1", allowable: false), allow: false), "a cut card can still be denied")
    }

    // MARK: #329 Allow from another profile's notification

    func testAllowFromAnotherDirectProfileGoesToThatBridgeEvenWhileTheLiveOneIsOnTheRelay() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setDecides(true)
        stub.setAskCards([["id": "ask-home-1", "kind": "permission", "tool": "Bash", "summary": "ls"]])
        let sys = Sys()
        let p = BridgePush(system: sys, defaults: UserDefaults(suiteName: "pp-" + UUID().uuidString)!, bundleId: "com.j.chat", environment: "development")
        p.decideRetryDelay = 0; p.enableForTest()
        var cfg = BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "push"); cfg.appId = "chat"
        p.profileConfig = { $0 == "HOME" ? cfg : nil }
        let relayed = Count()
        NativeRelay.shared.install(on: { true }, via: { _ in relayed.add(); return nil })   // the live profile rides the relay
        defer { NativeRelay.shared.uninstall() }
        await p.handle(actionId: "NR_ALLOW", userInfo: ["ask": "ask-home-1", "profile": "HOME"])
        XCTAssertEqual(stub.askDecisions.map { "\($0.id)=\($0.decision)" }, ["ask-home-1=allow"])
        XCTAssertEqual(relayed.n, 0, "never through the live profile's relay")
        XCTAssertTrue(sys.notices.isEmpty)
        // a profile the app cannot reach directly (nil config): the live one's bridge, its usual road; with none saved, the notice
        await p.handle(actionId: "NR_ALLOW", userInfo: ["ask": "ask-x", "profile": "GONE"])
        XCTAssertEqual(sys.notices.last, ["ask": "ask-x", "profile": "GONE"], "its tap opens the card on that profile")
    }
}

/// Profiles (to-do #329): the switch, what push needs, and the road to a profile that is not the live one.
@MainActor
final class ProfilesPushTests: XCTestCase {
    private final class Store: BridgeProfileStore {
        var saved: BridgeProfileList?
        func load() -> BridgeProfileList? { saved }
        func save(_ l: BridgeProfileList) throws { saved = l }
    }
    private final class LinkStore: PhoneLinkStore {
        var saved: PhoneLink.Stored?
        func load() -> PhoneLink.Stored? { saved }
        func save(_ s: PhoneLink.Stored) throws { saved = s }
        func clear() { saved = nil }
    }
    private final class Relay: RelayTransport, @unchecked Sendable {
        var topics: [String: [String]] = [:]
        func post(_ topic: String, _ body: String) async throws { topics[topic, default: []].append(body) }
        func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] { [] }
    }
    private final class Net: ChatTransport, @unchecked Sendable {
        private let lock = NSLock(); private var _urls: [URL] = []
        var urls: [URL] { lock.lock(); defer { lock.unlock() }; return _urls }
        func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            lock.lock(); _urls.append(req.url!); lock.unlock()
            return (200, AsyncThrowingStream { c in c.yield(#"{"ok":true,"push":false}"#); c.finish() })
        }
    }

    private func profiles() -> (BridgeProfiles, Store) {
        let store = Store(), d = UserDefaults(suiteName: "ppt-" + UUID().uuidString)!
        return (BridgeProfiles(store: store, defaults: d, link: PhoneLink(store: LinkStore())), store)
    }
    private func stored(_ tag: UInt8, signer: SoftwareSigner) -> PhoneLink.Stored {
        PhoneLink.Stored(relay: "https://relay\(tag).test", channel: PhoneRelay.Channel(key: Data(repeating: tag, count: 32), toPhone: "p\(tag)", toBridge: "b\(tag)", pid: "pid\(tag)"),
                         code: "000\(tag)", deviceKey: signer.key.rawRepresentation, approveKey: Data([tag]), pairedAt: Date(timeIntervalSince1970: 1))
    }

    func testAListSavedBeforeTheSwitchReadsAsOn() throws {
        let old = #"{"profiles":[{"id":"6F1C2D3E-AAAA-BBBB-CCCC-0123456789AB","name":"Work","url":"","token":"","viaRelay":true}],"active":"6F1C2D3E-AAAA-BBBB-CCCC-0123456789AB"}"#
        let l = try JSONDecoder().decode(BridgeProfileList.self, from: Data(old.utf8))
        XCTAssertEqual(l.profiles[0].push, true)
        XCTAssertEqual(l.profiles[0].pushProfile, PushProfile(id: "6F1C2D3E-AAAA-BBBB-CCCC-0123456789AB", label: "Work", on: true, relay: true))
        let again = try JSONDecoder().decode(BridgeProfileList.self, from: JSONEncoder().encode(l))
        XCTAssertEqual(again, l)
    }

    func testTheSwitchIsKeptPerProfile() {
        let (ps, store) = profiles()
        let home = ps.addDirect(name: "Home", url: "https://home.example:8787", token: "t0k")
        XCTAssertTrue(ps.setPush(home.id, on: false))
        XCTAssertFalse(ps.setPush(home.id, on: false), "no change, nothing to tell")
        XCTAssertEqual(store.saved?.profiles.first { $0.id == home.id }?.push, false)
        XCTAssertEqual(ps.profiles.filter { $0.push }.count, 1, "the other profile keeps its notifications")
        XCTAssertFalse(ps.setPush(UUID(), on: true))
    }

    func testDirectConfigOnlyForADirectProfileWithAnAddress() {
        let (ps, _) = profiles()
        let home = ps.addDirect(name: "Home", url: "https://home.example:8787", token: "t0k")
        let c = ps.directConfig(home.id)
        XCTAssertEqual(c?.baseURL.absoluteString, "https://home.example:8787"); XCTAssertEqual(c?.token, "t0k"); XCTAssertEqual(c?.appId, "chat")
        let work = ps.addRelay(name: "Work")
        XCTAssertNil(ps.directConfig(work.id), "a relay profile is reached through its pairing only")
        XCTAssertNil(ps.pushRoad(work.id), "not paired yet: no road")
    }

    func testTheRoadToADirectProfileIsItsOwnAddressNeverTheRelay() async throws {
        let (ps, _) = profiles()
        let home = ps.addDirect(name: "Home", url: "https://home.example:8787")
        _ = ps.addRelay(name: "Work")   // live now, on the relay
        let net = Net()
        let relayed = Count()
        NativeRelay.shared.install(on: { true }, via: { _ in relayed.add(); return nil })
        defer { NativeRelay.shared.uninstall() }
        let road = try XCTUnwrap(ps.pushRoad(home.id, transport: { net }))
        let r = try await road(Data("{}".utf8))
        XCTAssertEqual(r.ok, true); XCTAssertEqual(r.push, false)
        XCTAssertEqual(net.urls.map(\.absoluteString), ["https://home.example:8787/v1/apns/register"])
        XCTAssertEqual(relayed.n, 0)
    }

    func testTheRoadToARelayProfileIsItsOwnPairingsChannel() async throws {
        let (ps, store) = profiles()
        let signer = SoftwareSigner(), relay = Relay()
        let work = ps.addRelay(name: "Work")
        _ = ps.addDirect(name: "Home", url: "https://home.example")   // Home is live
        var l = try XCTUnwrap(store.saved); let i = l.profiles.firstIndex { $0.id == work.id }!
        l.profiles[i].pairing = stored(7, signer: signer)
        store.saved = l
        let (ps2, _) = (BridgeProfiles(store: store, defaults: UserDefaults(suiteName: "ppt-" + UUID().uuidString)!, link: PhoneLink(store: LinkStore())), store)
        let road = try XCTUnwrap(ps2.pushRoad(work.id, makeLink: { s in
            let link = PhoneLink(store: MemoryPhoneLinkStore(s), makeSigner: { _ in (signer, Data()) }, loadSigner: { _ in signer }, transport: { _ in relay })
            link.rpcTimeout = 0.3; link.rpcPollEvery = 0.05
            return link
        }))
        do { _ = try await road(Data(#"{"token":"ab"}"#.utf8)); XCTFail("no bridge answers in this test") } catch {}
        let posted = try XCTUnwrap(relay.topics["b7"]?.first, "the call went out on Work's own channel")
        let plain = try XCTUnwrap(PhoneRelay.open(SymmetricKey(data: Data(repeating: 7, count: 32)), .toBridge, posted))
        let env = try XCTUnwrap(try JSONSerialization.jsonObject(with: plain) as? [String: Any])
        XCTAssertEqual(env["type"] as? String, "rpc")
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data((env["bodyJson"] as! String).utf8)) as? [String: Any])
        XCTAssertEqual(body["path"] as? String, "/v1/apns/register"); XCTAssertEqual(body["method"] as? String, "POST")
        XCTAssertEqual(body["body"] as? String, #"{"token":"ab"}"#)
    }
}

private final class Count: @unchecked Sendable {
    private let lock = NSLock(); private var _n = 0
    var n: Int { lock.lock(); defer { lock.unlock() }; return _n }
    func add() { lock.lock(); _n += 1; lock.unlock() }
}
