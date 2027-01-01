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

        var left: [String] = []
        p.onSwitch = { left.append($0.name) }   // story #325: the app tells the bridge just left
        defaults.set("http://home2.tail.ts.net:8788", forKey: "bridgeURL")   // edited in Settings while Home is live
        XCTAssertTrue(p.switchTo(work))
        XCTAssertEqual(left, ["Home"], "the switch names the profile just left")
        XCTAssertNil(defaults.string(forKey: "bridgeURL")); XCTAssertNil(defaults.string(forKey: "bridgeToken"))
        XCTAssertTrue(defaults.bool(forKey: "boardViaRelay"))
        XCTAssertEqual(link.paired, stored(1)); XCTAssertEqual(linkStore.saved, stored(1))
        XCTAssertEqual(p.profiles.first { $0.id == home.id }?.url, "http://home2.tail.ts.net:8788", "the edit stayed with Home")
        XCTAssertFalse(p.switchTo(work), "already live")
        XCTAssertEqual(left, ["Home"], "no switch, no call")
        XCTAssertEqual(store.saved?.active, work, "the live profile survives a relaunch")

        let relaunched = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(relaunched.active.name, "Work")
        XCTAssertEqual(relaunched.profiles.map(\.name), ["Work", "Home"])
    }

    /// To-do #1273: the dictation choice is the device's, set once for every bridge. Each bridge keeps only its answer
    /// about the add-on: a new bridge has not been asked (no Mac option), one without the add-on hides it, and switching
    /// back to one with it shows the same pick.
    func testTheDictationChoiceIsTheDevicesAndOnlyTheAddOnIsABridges() throws {
        defaults.set(true, forKey: DictationRefine.offeredKey)
        DictationSetting.set(DictationSetting.macKey, true, defaults)   // on Work: "then your Mac"
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        let work = p.activeID
        func picked() -> [String] {
            DictationSetting.rows(defaults, speech: true, supportsOnDevice: true, device: "iPhone", onMac: false).filter { $0.kind == .choice && $0.on }.map(\.key)
        }
        func keys() -> [String] {
            DictationSetting.rows(defaults, speech: true, supportsOnDevice: true, device: "iPhone", onMac: false).map(\.key)
        }
        XCTAssertEqual(picked(), [DictationSetting.macKey])
        let home = p.addDirect(name: "Home", url: "http://home.tail.ts.net:8788")
        XCTAssertNil(DictationRefine.offered(defaults), "Home not asked yet")
        XCTAssertEqual(keys(), [DictationSetting.headKey], "not asked: a line, no Mac option")
        defaults.set(false, forKey: DictationRefine.offeredKey)   // Home's bridge answers: no add-on
        XCTAssertEqual(keys(), [DictationSetting.headKey], "no add-on: the Mac's option stays hidden")
        XCTAssertFalse(DictationRefine.macRuns(defaults, supportsOnDevice: true))
        XCTAssertEqual(DictationRefine.useMac(defaults, supportsOnDevice: true), true, "the device's choice is unchanged")
        XCTAssertTrue(p.switchTo(work))
        XCTAssertEqual(picked(), [DictationSetting.macKey], "Work has the add-on: the same pick")
        DictationSetting.set(DictationSetting.deviceKey, true, defaults)   // he changes it on Work
        p.capture()
        XCTAssertTrue(p.switchTo(home.id))
        XCTAssertTrue(DictationPrivacy.keepOnDevice(defaults, supportsOnDevice: true), "the change holds on Home too")
        XCTAssertEqual(DictationRefine.offered(defaults), false, "and Home's answer is still Home's")
        XCTAssertEqual(p.profiles.first { $0.id == work }?.dictation, [DictationRefine.offeredKey: true], "a profile keeps only the add-on answer")
        let relaunched = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(relaunched.profiles.first { $0.id == work }?.dictation, [DictationRefine.offeredKey: true], "kept across a relaunch")
    }

    /// To-do #1273, the move: profiles saved before it each held a choice. The live profile's becomes the device's (a
    /// key missing from the live values is taken from its copy), every copy drops the choice and keeps its add-on
    /// answer, it is saved, and a second launch changes nothing.
    func testTheOldPerBridgeChoiceMovesOutOnceTakingTheLiveProfiles() throws {
        let live = UUID(), other = UUID()
        store.saved = BridgeProfileList(profiles: [
            BridgeProfile(id: live, name: "Work", dictation: [DictationPrivacy.keepOnDeviceKey: false, DictationRefine.useMacKey: true, DictationRefine.offeredKey: true]),
            BridgeProfile(id: other, name: "Home", dictation: [DictationPrivacy.keepOnDeviceKey: true, DictationRefine.useMacKey: false, DictationRefine.offeredKey: false]),
        ], active: live)
        defaults.set(false, forKey: DictationPrivacy.keepOnDeviceKey)   // the live keys: Work's, put there by the last switch
        defaults.set(true, forKey: DictationRefine.offeredKey)          // (useMac missing: taken from Work's copy)
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(defaults.object(forKey: DictationPrivacy.keepOnDeviceKey) as? Bool, false)
        XCTAssertEqual(defaults.object(forKey: DictationRefine.useMacKey) as? Bool, true, "the live profile's value")
        XCTAssertEqual(p.profiles.map(\.dictation), [[DictationRefine.offeredKey: true], [DictationRefine.offeredKey: false]])
        XCTAssertEqual(store.saved?.profiles.map(\.dictation), p.profiles.map(\.dictation), "saved")
        XCTAssertTrue(p.switchTo(other))
        XCTAssertEqual(defaults.object(forKey: DictationRefine.useMacKey) as? Bool, true, "Home's old choice is gone, not brought back")
        XCTAssertEqual(defaults.object(forKey: DictationPrivacy.keepOnDeviceKey) as? Bool, false)
        defaults.set(true, forKey: DictationPrivacy.keepOnDeviceKey)
        let again = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(defaults.object(forKey: DictationPrivacy.keepOnDeviceKey) as? Bool, true, "once: a later launch moves nothing")
        XCTAssertEqual(again.profiles.map(\.dictation), [[DictationRefine.offeredKey: true], [DictationRefine.offeredKey: false]])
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
        XCTAssertEqual(p.profiles.first { $0.id == other.id }?.mode, .auto, "nobody chose: Automatic, whatever it is paired with (to-do #4034)")
        p.switchTo(home)
        XCTAssertEqual(defaults.string(forKey: RoadMode.key), "relay", "his choice came back with the profile")
        // a list saved before to-do #477 has no road: Automatic
        let old = #"{"id":"\#(UUID().uuidString)","name":"Old","url":"","token":"","viaRelay":true,"push":true}"#
        let decoded = try JSONDecoder().decode(BridgeProfile.self, from: Data(old.utf8))
        XCTAssertNil(decoded.road); XCTAssertEqual(decoded.mode, .auto)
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

    /// To-do #3632: Delete in a held Mac's menu asks first, by name; only the answer deletes.
    func testDeleteInTheMenuAsksFirst() throws {
        let p = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        p.addDirect(name: "Studio", url: "http://192.0.2.7:8788")
        let other = try XCTUnwrap(p.profiles.first { $0.id != p.activeID }), live = try XCTUnwrap(p.profiles.first { $0.id == p.activeID })
        var asked = 0
        let menu = ProfilesView.menu(of: other, in: p, rename: {}, ask: { asked += 1 })
        try XCTUnwrap(menu.first { $0.title.hasPrefix("Delete") }).action()
        XCTAssertEqual(asked, 1); XCTAssertEqual(p.profiles.count, 2, "nothing is deleted yet")
        XCTAssertFalse(ProfilesView.menu(of: live, in: p, rename: {}, ask: {}).contains { $0.title.hasPrefix("Delete") }, "the one in use stays")
        XCTAssertEqual(ProfilesView.deleteQuestion(BridgeProfile(name: "Desk", url: "http://192.0.2.8:8788")), "Delete Desk? This device stops reaching that Mac.")
        XCTAssertEqual(ProfilesView.deleteQuestion(BridgeProfile(name: "Desk", pairing: stored(1))), "Delete Desk? This device stops reaching that Mac. To use it again, pair again.")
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

    /// To-do #1318: the app deleted and installed again keeps its settings in nothing but the Keychain (profiles and
    /// pairing). The live profile's address, token and road come back where the app reads them: an install never turns
    /// the relay switch, on or off.
    func testAReinstallKeepsTheLiveProfilesRoadAndAddress() {
        linkStore.saved = stored(1)
        let first = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertTrue(first.update(first.activeID, name: "Home", url: "http://192.168.1.20:8788", token: "tok"))
        first.setRoad(.auto)
        let other = BridgeProfile(name: "Work", viaRelay: true, pairing: stored(2), road: .relay)
        store.saved?.profiles.append(other)
        defaults.removePersistentDomain(forName: suite)   // the app's own settings went with it
        let again = BridgeProfiles(store: store, defaults: defaults, link: makeLink())
        XCTAssertEqual(again.active.url, "http://192.168.1.20:8788"); XCTAssertEqual(again.active.token, "tok")
        XCTAssertEqual(again.active.road, .auto); XCTAssertEqual(again.liveMode, .auto)
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.urlKey), "http://192.168.1.20:8788")
        XCTAssertEqual(again.profiles.first { $0.id == other.id }?.road, .relay, "the other profile's choice untouched")
        again.switchTo(other.id)
        XCTAssertEqual(again.liveMode, .relay); again.switchTo(again.profiles[0].id)
        XCTAssertEqual(again.liveMode, .auto, "his Automatic is still his after the round trip")
    }

    /// To-do #1318 ("Why am I going through the relay? We're both on the same Wi-Fi."): a profile paired through the
    /// relay with no address read "Relay only", though nobody chose it. The bridge now says where it listens; the
    /// address it gives fills an empty one (or the one it gave before), so a profile with no choice reads Automatic and
    /// goes direct on the same Wi-Fi. A typed address and a chosen road are never touched; an unpaired profile is not told.
    func testTheBridgesOwnAddressMakesAnUnchosenRelayProfileAutomatic() async throws {
        let link = makeLink()
        let p = BridgeProfiles(store: store, defaults: defaults, link: link)
        _ = p.addRelay(name: "Work")
        XCTAssertFalse(p.learnAddress("http://192.168.1.20:8788", token: "t"), "not paired yet: nothing to ask")
        try await pairLive(link, relayURL: "https://relay-one.test")
        p.capture()
        XCTAssertNil(p.active.road); XCTAssertEqual(p.liveMode, .auto)
        XCTAssertEqual(RoadMode.taken(defaults: defaults), .relay, "before: with no address, the relay carries it")
        XCTAssertTrue(p.learnAddress("http://192.168.1.20:8788", token: "lan-tok"))
        XCTAssertEqual(p.active.url, "http://192.168.1.20:8788"); XCTAssertEqual(p.active.token, "lan-tok")
        XCTAssertEqual(p.active.lan, "http://192.168.1.20:8788")
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.urlKey), "http://192.168.1.20:8788")
        XCTAssertNil(p.active.road, "nothing chosen for him"); XCTAssertEqual(p.liveMode, .auto)
        XCTAssertTrue(p.active.viaRelay, "the relay switch itself is untouched")
        XCTAssertTrue(p.learnAddress("http://192.168.1.31:8788", token: "lan-tok"), "a new lease: the learned address follows")
        XCTAssertEqual(p.active.url, "http://192.168.1.31:8788")
        XCTAssertFalse(p.learnAddress("http://192.168.1.31:8788", token: "lan-tok"), "the same answer: no change")
        p.setRoad(.relay)
        XCTAssertTrue(p.learnAddress("http://192.168.1.40:8788", token: "lan-tok"))
        XCTAssertEqual(p.liveMode, .relay, "Relay only that he chose stays")
        XCTAssertTrue(p.update(p.activeID, name: nil, url: "https://mac.vpn.test:8788", token: "mine"))
        XCTAssertFalse(p.learnAddress("http://192.168.1.50:8788", token: "lan-tok"), "a typed address is his")
        XCTAssertEqual(p.active.url, "https://mac.vpn.test:8788"); XCTAssertEqual(p.active.token, "mine")
        XCTAssertFalse(p.learnAddress("ftp://x", token: ""), "an address the app cannot use")
        XCTAssertEqual(store.saved, p.list)
    }

    func testTheStatusAnswersLanPart() {
        let ok = Data(#"{"now":null,"lan":{"urls":["nonsense","http://192.168.1.20:8788","http://10.0.0.7:8788"],"token":"t"}}"#.utf8)
        XCTAssertEqual(BridgeProfiles.lanAddress(status: ok)?.url, "http://192.168.1.20:8788")
        XCTAssertEqual(BridgeProfiles.lanAddress(status: ok)?.token, "t")
        XCTAssertNil(BridgeProfiles.lanAddress(status: Data(#"{"lan":{"urls":[],"token":"t"}}"#.utf8)), "loopback only: none")
        XCTAssertNil(BridgeProfiles.lanAddress(status: Data(#"{"now":null}"#.utf8)), "an older bridge says nothing")
        XCTAssertNil(BridgeProfiles.lanAddress(status: Data("x".utf8)))
        XCTAssertEqual(BridgeProfiles.lanAddresses(status: ok)?.urls, ["http://192.168.1.20:8788", "http://10.0.0.7:8788"], "to-do #1954: every one, in order")
        XCTAssertNil(BridgeProfiles.lanAddresses(status: Data(#"{"lan":{"urls":["nonsense"],"token":"t"}}"#.utf8)))
    }

    /// To-do #1954 ("my laptop IP changed ... rather than me having to pair again"): an address the app just reached with
    /// the profile's token moves a typed bare LAN address (the hotel's old lease) too; a typed host name stays his, and
    /// an unverified answer still never moves a typed address.
    func testAVerifiedAddressMovesATypedLanAddressButNotAHostName() async throws {
        let link = makeLink()
        let p = BridgeProfiles(store: store, defaults: defaults, link: link)
        _ = p.addRelay(name: "Home")
        try await pairLive(link, relayURL: "https://relay-one.test")
        p.capture()
        XCTAssertTrue(p.update(p.activeID, name: nil, url: "http://192.168.1.20:8788", token: "tok"))
        XCTAssertFalse(p.learnAddress("http://192.168.7.31:8788", token: "tok"), "not verified: a typed address is his")
        XCTAssertTrue(p.learnAddress("http://192.168.7.31:8788", token: "tok", verified: true), "it answered: the new lease replaces the old")
        XCTAssertEqual(p.active.url, "http://192.168.7.31:8788"); XCTAssertEqual(p.active.lan, "http://192.168.7.31:8788")
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.urlKey), "http://192.168.7.31:8788", "saved: the next launch goes direct")
        XCTAssertTrue(p.learnAddress("http://10.0.0.7:8788", token: "tok"), "now a learned address: the next lease follows as before")
        XCTAssertTrue(p.update(p.activeID, name: nil, url: "https://mac.vpn.test:8788", token: "mine"))
        XCTAssertFalse(p.learnAddress("http://192.168.7.31:8788", token: "tok", verified: true), "a host name he typed stays")
        XCTAssertEqual(p.active.url, "https://mac.vpn.test:8788")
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
