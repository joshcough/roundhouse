import Accounts
import XCTest
@testable import BridgeChat

/// To-do #4034: the road to the Mac (Automatic, Address only, Relay only) changes by a tap of the person and by nothing else.
/// Each test here is one way it did change by itself.
@MainActor
final class RoadStaysTests: XCTestCase {
    private var suite = "", defaults: UserDefaults!, keychain: Keys!

    override func setUp() { suite = "road-stays-\(UUID().uuidString)"; defaults = UserDefaults(suiteName: suite); keychain = Keys() }
    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    private func stored(_ tag: UInt8) -> PhoneLink.Stored {
        PhoneLink.Stored(relay: "https://relay\(tag).test", channel: PhoneRelay.Channel(key: Data(repeating: tag, count: 32), toPhone: "p\(tag)", toBridge: "b\(tag)", pid: "pid\(tag)"),
                         code: "000\(tag)", deviceKey: Data([tag]), approveKey: Data([tag, tag]), pairedAt: Date(timeIntervalSince1970: 1))
    }
    private func launch() -> BridgeProfiles {
        BridgeProfiles(store: KeychainBridgeProfileStore(keychain: keychain), defaults: defaults, link: PhoneLink(store: KeychainPhoneLinkStore(keychain: keychain)))
    }
    /// A Mac with an address and a pairing; nobody chose a road.
    private func paired() throws -> BridgeProfiles {
        try KeychainPhoneLinkStore(keychain: keychain).save(stored(1))
        defaults.set("http://192.168.1.20:8788", forKey: "bridgeURL")
        let p = launch()
        XCTAssertEqual(p.liveMode, .auto)
        return p
    }

    // MARK: nobody chose

    func testAPairingThatCannotBeReadDoesNotShowAddressOnly() throws {
        _ = try paired()
        keychain.refuses = errSecInteractionNotAllowed   // iOS started the app while the device was locked
        let p = launch()
        XCTAssertTrue(p.link.unread)
        XCTAssertEqual(p.liveMode, .auto); XCTAssertEqual(p.active.mode, .auto)
        keychain.refuses = nil
        NotificationCenter.default.post(name: UnlockWatch.names[0], object: nil)
        XCTAssertEqual(p.link.paired, stored(1), "read again at the unlock"); XCTAssertEqual(p.liveMode, .auto)
    }

    func testALostPairingDoesNotShowAddressOnly() throws {
        let p = try paired()
        p.link.forget(); p.capture()
        XCTAssertEqual(p.liveMode, .auto); XCTAssertEqual(p.active.mode, .auto)
        XCTAssertEqual(launch().liveMode, .auto)
    }

    /// The Mac's record in the shared place lost its pairing in another app.
    func testAPairingTakenOutInAnotherAppDoesNotShowAddressOnly() throws {
        let p = try paired()
        XCTAssertTrue(p.take { $0.profiles[0].pairing = nil })
        XCTAssertNil(p.link.paired)
        XCTAssertEqual(p.liveMode, .auto)
    }

    func testAMacFromAnotherAppWithoutAnAddressIsAutomaticBeforeAndAfterItsAddressIsLearned() throws {
        let p = try paired()
        let far = BridgeProfile(name: "Far", viaRelay: true, pairing: stored(2), push: false)
        XCTAssertTrue(p.take { $0.profiles.append(far) })
        XCTAssertTrue(p.switchTo(far.id))
        XCTAssertEqual(p.liveMode, .auto, "nobody chose Relay only")
        XCTAssertTrue(p.learnAddress("http://192.168.1.30:8788", token: "t"))
        XCTAssertEqual(p.liveMode, .auto)
    }

    // MARK: the person chose

    func testAChoiceThatIsMissingInTheSettingsIsNotErasedFromTheMac() throws {
        for m in RoadMode.allCases {
            keychain.items = [:]; defaults.removeObject(forKey: RoadMode.key)
            let p = try paired()
            p.setRoad(m)
            defaults.removeObject(forKey: RoadMode.key)   // the settings were lost in part, or not readable at this start
            p.capture()
            XCTAssertEqual(p.active.road, m); XCTAssertEqual(p.liveMode, m)
            XCTAssertEqual(launch().liveMode, m)
        }
    }

    func testAChoiceSurvivesEverythingThatIsNotATap() throws {
        for m in RoadMode.allCases {
            keychain.items = [:]; keychain.refuses = nil; defaults.removePersistentDomain(forName: suite)
            var p = try paired()
            p.setRoad(m)
            p = launch(); XCTAssertEqual(p.liveMode, m, "a restart")
            keychain.refuses = errSecInteractionNotAllowed
            p = launch(); p.capture(); XCTAssertEqual(p.liveMode, m, "a locked start")
            keychain.refuses = nil; p.capture(); XCTAssertEqual(p.liveMode, m, "the unlock")
            p.update(p.activeID, name: nil, url: "http://192.168.1.99:8788", token: "n"); XCTAssertEqual(p.liveMode, m, "a new address")
            let desk = p.activeID
            p.addDirect(name: "Studio", url: "http://studio:8788"); XCTAssertEqual(p.liveMode, .auto, "a new Mac has its own")
            p.switchTo(desk); XCTAssertEqual(p.liveMode, m, "another Mac and back")
            XCTAssertTrue(p.take { $0.profiles[0].pairing = self.stored(3); $0.profiles[0].url = "http://desk:8788" }); XCTAssertEqual(p.liveMode, m, "from another app")
            XCTAssertTrue(p.take { $0.profiles[0].pairing = nil }); XCTAssertEqual(p.liveMode, m, "unpaired in another app")
            try p.link.adopt(stored(4)); p.capture(); XCTAssertEqual(p.liveMode, m, "paired again")
            defaults.removePersistentDomain(forName: suite)
            XCTAssertEqual(launch().liveMode, m, "deleted and installed again")
        }
    }

    // MARK: the relay cannot be used

    func testTheConnectionLineSaysWhyTheRelayIsNotUsed() throws {
        XCTAssertNil(launch().roadTrouble, "never paired: nothing is missing")
        let p = try paired()
        XCTAssertNil(p.roadTrouble)
        p.setRoad(.direct); XCTAssertEqual(p.roadTrouble, .addressOnly); p.setRoad(.auto)
        keychain.refuses = errSecInteractionNotAllowed
        let q = launch(); XCTAssertEqual(q.roadTrouble, .locked)
        XCTAssertTrue(KeychainPhoneLinkStore(keychain: keychain).mayBePaired); XCTAssertFalse(KeychainPhoneLinkStore(keychain: keychain).isPaired)
        keychain.refuses = nil; q.capture(); XCTAssertNil(q.roadTrouble)
        q.link.forget(); q.capture(); XCTAssertEqual(q.roadTrouble, .unpaired); XCTAssertEqual(launch().roadTrouble, .unpaired, "after a restart too")
        XCTAssertFalse(KeychainPhoneLinkStore(keychain: keychain).mayBePaired)
        try q.link.adopt(stored(5)); q.capture(); XCTAssertNil(q.roadTrouble, "scanned again")
        q.addDirect(name: "Studio", url: "http://studio:8788"); XCTAssertNil(q.roadTrouble, "that one never had a pairing")
    }

    /// He pressed "Forget this Mac": nothing was lost, and nothing asks for the code again.
    func testAPairingForgottenByATapIsNotCalledLost() throws {
        let p = try paired(); p.capture()
        p.link.forgetByTap(); XCTAssertNil(p.roadTrouble)
        p.capture(); XCTAssertNil(p.roadTrouble); XCTAssertNil(launch().roadTrouble); XCTAssertEqual(p.liveMode, .auto)
        try p.link.adopt(stored(7)); p.capture(); p.link.forget(); p.capture()
        XCTAssertEqual(p.roadTrouble, .unpaired, "scanned again, then lost")
    }

    /// Address taken away and given again: Automatic all the way, on the relay while it is the only one.
    func testAnAddressTakenAwayLeavesTheChoice() throws {
        let p = try paired(); p.setRoad(.auto)
        p.update(p.activeID, name: nil, url: "", token: nil); p.setRelayOnly(p.activeID, true)
        XCTAssertEqual(p.liveMode, .auto); XCTAssertEqual(RoadMode.taken(defaults: defaults), .relay)
        p.setRoad(.auto); XCTAssertEqual(RoadMode.taken(defaults: defaults), .relay, "a tap on Automatic goes to no other Mac")
        p.update(p.activeID, name: nil, url: "http://192.168.1.20:8788", token: nil); p.setRelayOnly(p.activeID, false)
        XCTAssertEqual(p.liveMode, .auto); XCTAssertEqual(RoadMode.taken(defaults: defaults), .auto)
    }

    /// The page "Who should answer you?": the words and the one button.
    func testThePageMendsIt() async throws {
        let p = try paired(); p.setRoad(.direct)
        AIConnect.defaults = defaults; AIConnect.keyStore = MemoryAIKeyStore()
        defer { AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore() }
        final class Off: ChatTransport { func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) { throw URLError(.cannotConnectToHost) } }
        let answers = SharedAnswers(accounts: Accounts(store: MemoryAccountsStore(), words: AppWords(app: "One", suite: "Test"), defaults: defaults), defaults: defaults, hasMac: { true }, deviceAnswers: { false })
        answers.start(); try answers.choose(.mac)
        let d = defaults!
        var host = AccountsHost(answers: answers, profiles: p, link: p.link, macConfig: { .fromDefaults(sessionKey: "k", defaults: d) }, deviceTrouble: { "no" }, serves: { _ in "" })
        host.onMac = false
        let m = AccountsModel(host, transport: Off())
        func asked() async { m.check(); for _ in 0..<500 where m.health == .asking { try? await Task.sleep(nanoseconds: 10_000_000) } }
        XCTAssertNil(m.roadSays, "Address only is a choice: nothing to say before the Mac is silent")
        await asked()
        XCTAssertEqual(m.roadSays, .addressOnly); XCTAssertTrue(m.title.contains("can't reach your Mac"), m.title); XCTAssertFalse(m.mendRoad()); XCTAssertEqual(p.liveMode, .auto, "his tap")
        await asked(); XCTAssertNil(m.roadSays)
        p.link.forget(); await asked()
        XCTAssertEqual(m.roadSays, .unpaired); XCTAssertTrue(m.mendRoad(), "the camera opens")
        try p.link.adopt(stored(6)); m.roadScanEnded(); XCTAssertNil(m.roadSays); XCTAssertEqual(p.active.pairing, stored(6), "the same Mac, not a second one")
        XCTAssertEqual(p.profiles.count, 1)
    }
}

/// A keychain in memory that can be locked.
private final class Keys: Keychain, @unchecked Sendable {
    var items: [String: Data] = [:], refuses: OSStatus?
    private func key(_ q: [String: Any]) -> String { "\(q[kSecAttrService as String] ?? "")|\(q[kSecAttrAccount as String] ?? "")" }
    func copy(_ q: [String: Any]) -> (status: OSStatus, data: Data?) { refuses.map { ($0, nil) } ?? items[key(q)].map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil) }
    func add(_ q: [String: Any]) -> OSStatus { if let refuses { return refuses }; items[key(q)] = q[kSecValueData as String] as? Data; return errSecSuccess }
    func update(_ q: [String: Any], _ c: [String: Any]) -> OSStatus {
        if let refuses { return refuses }
        if items[key(q)] == nil { return errSecItemNotFound }
        items[key(q)] = c[kSecValueData as String] as? Data; return errSecSuccess
    }
    func delete(_ q: [String: Any]) -> OSStatus { items.removeValue(forKey: key(q)) == nil ? errSecItemNotFound : errSecSuccess }
}
