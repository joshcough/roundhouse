import XCTest
import CryptoKit
@testable import BridgeChat

/// Profiles (to-do #307): one Mac through the relay, another straight over Tailscale, one tap apart.
@MainActor
final class ProfilesTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!
    private var linkStore: ProfLinkStore!
    private var store: ProfStore!
    private var relay: ProfFakeRelay!
    private var keys: [Data: SoftwareSigner] = [:]

    override func setUp() {
        suite = "profiles-test-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
        linkStore = ProfLinkStore(); store = ProfStore(); relay = ProfFakeRelay(); keys = [:]
    }
    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    private func makeLink() -> PhoneLink {
        PhoneLink(store: linkStore,
                  makeSigner: { [unowned self] _ in let s = SoftwareSigner(); keys[s.key.rawRepresentation] = s; return (s, s.key.rawRepresentation) },
                  loadSigner: { [unowned self] in keys[$0]! }, transport: { [relay] _ in relay! })
    }
    private func stored(_ tag: UInt8) -> PhoneLink.Stored {
        PhoneLink.Stored(relay: "https://relay\(tag).test", channel: PhoneRelay.Channel(key: Data(repeating: tag, count: 32), toPhone: "p\(tag)", toBridge: "b\(tag)", pid: "pid\(tag)"),
                         code: "000\(tag)", deviceKey: Data([tag]), approveKey: Data([tag, tag]), pairedAt: Date(timeIntervalSince1970: 1))
    }

    /// Pairs the live profile through the fake relay, the bridge's side played here (as PhoneRelayTests does).
    private func pairLive(_ link: PhoneLink, relayURL: String) async throws {
        let secret = Data((0..<32).map { UInt8($0) }), bridgeX = Curve25519.KeyAgreement.PrivateKey()
        let code = try await link.pair(scanned: "rhpair1:\(PhoneRelay.b64u(secret)):\(PhoneRelay.b64u(bridgeX.publicKey.rawRepresentation)):\(relayURL)", name: "Phone")
        let pk = PhoneRelay.pairKeys(secret: secret)
        let plain = try XCTUnwrap(PhoneRelay.open(pk.key, .toBridge, relay.topics[pk.topic]!.last!))
        let env = try JSONSerialization.jsonObject(with: plain) as! [String: Any]
        let b = try JSONSerialization.jsonObject(with: Data((env["bodyJson"] as! String).utf8)) as! [String: Any]
        let shared = try bridgeX.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: PhoneRelay.unb64u(b["x"] as! String)!)).withUnsafeBytes { Data($0) }
        let ch = PhoneRelay.channelKeys(shared: shared, secret: secret)
        relay.add(pk.topic, try PhoneRelay.seal(pk.key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "paired", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": ["code": code, "pid": ch.pid]]).utf8)))
        await link.refresh()
        XCTAssertNotNil(link.paired)
    }

    func testMigrationMakesOneProfileFromWhatWasThere() throws {
        defaults.set("https://office.tail1.ts.net:8787", forKey: "bridgeURL")
        defaults.set("tok", forKey: "bridgeToken")
        defaults.set(true, forKey: "boardViaRelay")
        linkStore.saved = stored(1)
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(p.profiles.count, 1)
        let first = p.active
        XCTAssertEqual(first.name, "office")
        XCTAssertEqual(first.url, "https://office.tail1.ts.net:8787"); XCTAssertEqual(first.token, "tok")
        XCTAssertTrue(first.viaRelay); XCTAssertEqual(first.pairing, stored(1))
        XCTAssertEqual(store.saved, p.list, "migrated into the store at once")
        // a second launch reads the store, never migrates again
        let again = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(again.list, p.list)
    }

    func testFirstNames() {
        XCTAssertEqual(BridgeProfiles.firstName(url: "", paired: true), "Relay")
        XCTAssertEqual(BridgeProfiles.firstName(url: "", paired: false), "My Mac")
        XCTAssertEqual(BridgeProfiles.firstName(url: "http://100.64.0.1:8787", paired: false), "My Mac")
        XCTAssertEqual(BridgeProfiles.firstName(url: "http://home.tail.ts.net:8788", paired: true), "home")
    }

    func testStorageRoundTripsEveryField() throws {
        let l = BridgeProfileList(profiles: [BridgeProfile(name: "Work", url: "", token: "", viaRelay: true, pairing: stored(3)),
                                             BridgeProfile(name: "Home", url: "http://home:8788", token: "t")], active: UUID())
        let back = try JSONDecoder().decode(BridgeProfileList.self, from: JSONEncoder().encode(l))
        XCTAssertEqual(back, l)
    }

    /// Work (relay) and Home (direct): a switch swaps the address, token, relay switch and pairing, both ways, keeping
    /// what each had (including an edit made in Settings while it was live).
    func testSwitchSwapsTheLiveConnectionBothWays() throws {
        defaults.set(true, forKey: "boardViaRelay")
        linkStore.saved = stored(1)
        let link = makeLink()
        let p = BridgeProfiles(store: store, defaults: defaults, link: link)
        let work = p.activeID
        p.rename(work, to: "Work")
        let home = p.addDirect(name: "Home", url: " http://home.tail.ts.net:8788 ", token: "secret")
        XCTAssertEqual(p.activeID, home.id)
        XCTAssertEqual(defaults.string(forKey: "bridgeURL"), "http://home.tail.ts.net:8788")
        XCTAssertEqual(defaults.string(forKey: "bridgeToken"), "secret")
        XCTAssertFalse(defaults.bool(forKey: "boardViaRelay"))
        XCTAssertNil(link.paired); XCTAssertNil(linkStore.saved, "Home has no pairing: none is live")
        XCTAssertEqual(p.profiles.first { $0.id == work }?.pairing, stored(1), "Work keeps its pairing")

        defaults.set("http://home2.tail.ts.net:8788", forKey: "bridgeURL")   // edited in Settings while Home is live
        XCTAssertTrue(p.switchTo(work))
        XCTAssertNil(defaults.string(forKey: "bridgeURL")); XCTAssertNil(defaults.string(forKey: "bridgeToken"))
        XCTAssertTrue(defaults.bool(forKey: "boardViaRelay"))
        XCTAssertEqual(link.paired, stored(1)); XCTAssertEqual(linkStore.saved, stored(1))
        XCTAssertEqual(p.profiles.first { $0.id == home.id }?.url, "http://home2.tail.ts.net:8788", "the edit stayed with Home")
        XCTAssertFalse(p.switchTo(work), "already live")
        XCTAssertEqual(store.saved?.active, work, "the live profile survives a relaunch")

        let relaunched = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(relaunched.active.name, "Work")
        XCTAssertEqual(relaunched.profiles.map(\.name), ["Work", "Home"])
    }

    /// Story #240: each bridge keeps its own dictation choice and its own answer about the add-on. A new bridge starts
    /// from the defaults (not asked yet: no Mac option); switching back brings the first one's pick.
    func testEachBridgeKeepsItsOwnDictationChoice() throws {
        defaults.set(true, forKey: DictationRefine.offeredKey)
        DictationSetting.set(DictationSetting.macKey, true, defaults)   // Work: "then your Mac"
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        let work = p.activeID
        func picked() -> [String] {
            DictationSetting.rows(defaults, speech: true, supportsOnDevice: true, device: "iPhone", onMac: false).filter { $0.kind == .choice && $0.on }.map(\.key)
        }
        XCTAssertEqual(picked(), [DictationSetting.macKey])
        let home = p.addDirect(name: "Home", url: "http://home.tail.ts.net:8788")
        XCTAssertNil(DictationRefine.offered(defaults), "Home not asked yet")
        XCTAssertEqual(picked(), [], "one outcome on Home: a line, no Mac option")
        XCTAssertFalse(DictationRefine.macRuns(defaults, supportsOnDevice: true))
        defaults.set(true, forKey: DictationRefine.offeredKey)   // Home's bridge answers: it has the add-on
        XCTAssertEqual(picked(), [DictationSetting.deviceKey], "Home's default: this iPhone only")
        XCTAssertTrue(p.switchTo(work))
        XCTAssertEqual(picked(), [DictationSetting.macKey], "Work's pick is back")
        XCTAssertTrue(p.switchTo(home.id))
        XCTAssertEqual(picked(), [DictationSetting.deviceKey], "and Home's")
        XCTAssertEqual(p.profiles.first { $0.id == work }?.dictation?[DictationRefine.useMacKey], true)
        let relaunched = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(relaunched.profiles.first { $0.id == work }?.dictation, p.profiles.first { $0.id == work }?.dictation, "kept across a relaunch")
    }

    /// A switch drops the old bridge's prompts and pairing under way; nothing of one bridge shows on the other.
    func testSwitchClearsTheOldLinkState() async throws {
        let link = makeLink()
        let p = BridgeProfiles(store: store, defaults: defaults, link: link)
        _ = try await link.pair(scanned: "rhpair1:\(PhoneRelay.b64u(Data(repeating: 1, count: 32))):\(PhoneRelay.b64u(Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation)):https://r.test", name: "P")
        XCTAssertNotNil(link.pairingCode)
        p.addDirect(name: "Home", url: "http://home:8788")
        XCTAssertNil(link.pairingCode); XCTAssertNil(link.paired); XCTAssertTrue(link.prompts.isEmpty)
    }

    /// Pairing with a second bridge adds a profile: the first keeps its pairing, the new one gets its own keys.
    func testPairingASecondBridgeAddsAProfile() async throws {
        let link = makeLink()
        let p = BridgeProfiles(store: store, defaults: defaults, link: link)
        try await pairLive(link, relayURL: "https://relay-one.test")
        p.capture()
        let first = p.active
        XCTAssertNotNil(first.pairing)

        let second = p.addRelay(name: "Work")
        XCTAssertEqual(p.activeID, second.id)
        XCTAssertTrue(defaults.bool(forKey: "boardViaRelay"))
        XCTAssertNil(link.paired, "the new profile starts unpaired; Scan pairs it")
        XCTAssertEqual(p.active.summary, "Relay · not paired yet")
        try await pairLive(link, relayURL: "https://relay-two.test")
        p.capture()
        XCTAssertEqual(p.profiles.count, 2)
        XCTAssertEqual(p.profiles[0].pairing, first.pairing, "the first pairing is untouched")
        XCTAssertEqual(p.profiles[1].pairing?.relay, "https://relay-two.test")
        XCTAssertNotEqual(p.profiles[1].pairing?.deviceKey, first.pairing?.deviceKey, "its own keys")
        XCTAssertEqual(p.active.summary, "Relay · relay-two.test")

        p.switchTo(first.id)
        XCTAssertEqual(link.paired?.relay, "https://relay-one.test")
    }

    /// to-do #477: a profile with both an address and a pairing takes the address on a network that reaches it, else the
    /// relay; his choice is kept per profile and follows a switch; a list from before reads as it did.
    func testTheRoadIsPerProfileAndAPairedOneIsAutomatic() throws {
        defaults.set("https://home.tail1.ts.net:8787", forKey: "bridgeURL")
        linkStore.saved = stored(1)
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(p.active.mode, .auto); XCTAssertEqual(p.liveMode, .auto)
        XCTAssertEqual(p.active.summary, "Auto · home.tail1.ts.net, else relay relay1.test")
        p.setRoad(.relay)
        XCTAssertEqual(defaults.string(forKey: RoadMode.key), "relay"); XCTAssertTrue(defaults.bool(forKey: "boardViaRelay"))
        XCTAssertEqual(p.active.road, .relay); XCTAssertEqual(p.active.summary, "Relay · relay1.test")
        let home = p.activeID
        let other = p.addDirect(name: "Lab", url: "https://lab.test")
        XCTAssertNil(defaults.string(forKey: RoadMode.key), "a profile with no choice: none where the app reads it")
        XCTAssertEqual(p.profiles.first { $0.id == other.id }?.mode, .direct, "no pairing: its one road")
        p.switchTo(home)
        XCTAssertEqual(defaults.string(forKey: RoadMode.key), "relay", "his choice came back with the profile")
        // a list saved before to-do #477 has no road: implied
        let old = #"{"id":"\#(UUID().uuidString)","name":"Old","url":"","token":"","viaRelay":true,"push":true}"#
        let decoded = try JSONDecoder().decode(BridgeProfile.self, from: Data(old.utf8))
        XCTAssertNil(decoded.road); XCTAssertEqual(decoded.mode, .relay)
    }

    func testNamesRenameAndDelete() {
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        let a = p.activeID
        let b = p.addDirect(name: "Home", url: "http://h:1")
        let c = p.addDirect(name: "home", url: "http://h:2")
        XCTAssertEqual(c.name, "home 2", "names stay apart")
        XCTAssertEqual(p.addRelay(name: "  ").name, "Relay")
        p.rename(b.id, to: "Home Mac")
        XCTAssertEqual(p.profiles.first { $0.id == b.id }?.name, "Home Mac")
        p.remove(p.activeID)
        XCTAssertEqual(p.profiles.count, 4, "the live profile cannot be deleted")
        p.remove(a)
        XCTAssertFalse(p.profiles.contains { $0.id == a })
        XCTAssertEqual(store.saved?.profiles.count, 3)
    }

    /// The board's Edit (to-do #352): the live profile's address and token go where the app reads them; another
    /// profile's stay in its copy; nil keeps each.
    func testUpdateEditsTheLiveOneWhereTheAppReadsIt() {
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        let home = p.addDirect(name: "Home", url: "https://home.test:8787", token: "t1")
        XCTAssertTrue(p.update(home.id, name: "House", url: "https://house.test:8787", token: nil), "the live address changed")
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.urlKey), "https://house.test:8787")
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.tokenKey), "t1", "nil keeps the token")
        XCTAssertEqual(p.active.name, "House")
        XCTAssertFalse(p.update(home.id, name: "House", url: nil, token: nil), "nothing changed")
        let first = p.profiles[0]
        XCTAssertFalse(p.update(first.id, name: first.name, url: "https://other.test", token: "t2"), "not the live one")
        XCTAssertEqual(p.profiles[0].url, "https://other.test")
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.urlKey), "https://house.test:8787", "the live address untouched")
        XCTAssertEqual(store.saved, p.list)
    }

    /// An iPhone (msgs #743-746): adding this Mac's address to a relay profile on Automatic makes the road forget the
    /// relay it picked before (the next call probes the address); so does a switch. A rename does not.
    func testANewLiveAddressMakesTheAutomaticRoadAskItFirst() {
        let saved = NativeRelay.shared.road
        defer { NativeRelay.shared.road = saved }
        let r = BridgeRoad(probe: { _, _ in false })
        NativeRelay.shared.road = r
        linkStore.saved = stored(1)
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        p.setRoad(.auto)
        let old = BridgeConfig(baseURL: URL(string: "http://old.invalid:8788")!, token: nil, sessionKey: "k")
        r.directFailed(old)
        XCTAssertFalse(p.update(p.activeID, name: "Home", url: nil, token: nil))
        XCTAssertEqual(r.directUp, false, "a rename keeps what the road knows")
        XCTAssertTrue(p.update(p.activeID, name: nil, url: "http://192.168.1.20:8788", token: "t"))
        XCTAssertNil(r.directUp, "the relay picked before the address existed is forgotten")
        XCTAssertEqual(r.guess(.auto, paired: true), .direct)
        r.directFailed(old)
        XCTAssertTrue(p.update(p.activeID, name: nil, url: nil, token: "t2"), "a new token")
        XCTAssertNil(r.directUp)
        r.directFailed(old)
        let other = p.addDirect(name: "Lab", url: "https://lab.test")
        XCTAssertEqual(p.activeID, other.id)
        XCTAssertNil(r.directUp, "another profile: another address")
    }

    func testABrokenStoreFallsBackToMigration() {
        store.saved = BridgeProfileList(profiles: [], active: UUID())
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(p.profiles.count, 1)
        XCTAssertEqual(p.active.name, "My Mac")
    }
}

private final class ProfStore: BridgeProfileStore {
    var saved: BridgeProfileList?
    func load() -> BridgeProfileList? { saved }
    func save(_ l: BridgeProfileList) throws { saved = l }
}
private final class ProfLinkStore: PhoneLinkStore {
    var saved: PhoneLink.Stored?
    func load() -> PhoneLink.Stored? { saved }
    func save(_ s: PhoneLink.Stored) throws { saved = s }
    func clear() { saved = nil }
}
private final class ProfFakeRelay: RelayTransport, @unchecked Sendable {
    var topics: [String: [String]] = [:]
    func add(_ topic: String, _ body: String) { topics[topic, default: []].append(body) }
    func post(_ topic: String, _ body: String) async throws { add(topic, body) }
    func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] {
        let all = (topics[topic] ?? []).enumerated().map { (id: String(format: "m%06d", $0.offset + 1), message: $0.element) }
        return since.hasPrefix("m") ? all.filter { $0.id > since } : all
    }
}
