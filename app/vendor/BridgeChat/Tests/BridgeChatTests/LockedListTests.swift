import Accounts
import Combine
import XCTest
@testable import BridgeChat

/// The keychain while the device is locked (to-do #3588): iOS can start the app then, for the icon's number. It refuses to
/// read, add and change such an item, but it does delete one.
private final class LockableKeychain: Keychain, @unchecked Sendable {
    var items: [String: Data] = [:]
    /// What every read, add and update answers while it is set.
    var refuses: OSStatus?
    var calls: [String] = []
    private func key(_ q: [String: Any]) -> String { "\(q[kSecAttrService as String] ?? "")|\(q[kSecAttrAccount as String] ?? "")" }
    func copy(_ q: [String: Any]) -> (status: OSStatus, data: Data?) {
        if let refuses { return (refuses, nil) }
        return items[key(q)].map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil)
    }
    func add(_ q: [String: Any]) -> OSStatus {
        calls.append("add"); if let refuses { return refuses }
        if items[key(q)] != nil { return errSecDuplicateItem }
        items[key(q)] = q[kSecValueData as String] as? Data; return errSecSuccess
    }
    func update(_ q: [String: Any], _ c: [String: Any]) -> OSStatus {
        calls.append("update"); if let refuses { return refuses }
        if items[key(q)] == nil { return errSecItemNotFound }
        items[key(q)] = c[kSecValueData as String] as? Data; return errSecSuccess
    }
    func delete(_ q: [String: Any]) -> OSStatus {
        calls.append("delete"); return items.removeValue(forKey: key(q)) == nil ? errSecItemNotFound : errSecSuccess
    }
}

private final class LockedKey: AIKeyStore, @unchecked Sendable {
    func get() throws -> String? { throw AIKeyError(status: errSecInteractionNotAllowed) }
    func set(_ value: String) throws {}
    func remove() throws {}
}

/// The person's Macs are never lost to a keychain that could not be read (to-do #3588).
@MainActor
final class LockedListTests: XCTestCase {
    private var suite = "", defaults: UserDefaults!, keychain: LockableKeychain!

    override func setUp() {
        suite = "locked-list-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite); keychain = LockableKeychain()
    }
    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    private func stored(_ tag: UInt8) -> PhoneLink.Stored {
        PhoneLink.Stored(relay: "https://relay\(tag).test", channel: PhoneRelay.Channel(key: Data(repeating: tag, count: 32), toPhone: "p\(tag)", toBridge: "b\(tag)", pid: "pid\(tag)"),
                         code: "000\(tag)", deviceKey: Data([tag]), approveKey: Data([tag, tag]), pairedAt: Date(timeIntervalSince1970: 1))
    }
    private func launch() -> BridgeProfiles {
        BridgeProfiles(store: KeychainBridgeProfileStore(keychain: keychain), defaults: defaults, link: PhoneLink(store: KeychainPhoneLinkStore(keychain: keychain)))
    }
    /// Two Macs, the live one paired.
    private func twoMacs() throws -> BridgeProfileList {
        try KeychainPhoneLinkStore(keychain: keychain).save(stored(1))
        defaults.set("http://desk:8788", forKey: "bridgeURL"); defaults.set("t", forKey: "bridgeToken")
        let p = launch()
        let desk = p.activeID
        p.addDirect(name: "Studio", url: "http://studio:8788", token: "s"); p.switchTo(desk)
        XCTAssertEqual(p.profiles.count, 2); XCTAssertEqual(p.active.pairing, stored(1))
        return p.list
    }

    func testALockedStartSavesNothingOverTheMacs() throws {
        for status in [errSecInteractionNotAllowed, errSecNotAvailable, errSecAuthFailed, errSecIO] {
            keychain.items = [:]; keychain.refuses = nil
            let before = try twoMacs(), items = keychain.items
            keychain.refuses = status
            let p = launch()
            p.capture(); p.capture()
            XCTAssertEqual(keychain.items, items, "locked (\(status)): both items are as they were")
            keychain.refuses = nil
            p.capture()   // unlocked: the app is still running
            XCTAssertEqual(p.list, before, "\(status)"); XCTAssertEqual(keychain.items.count, 2)
            XCTAssertEqual(launch().list, before, "\(status)")
        }
    }

    func testTheUnlockAloneBringsTheMacsBack() throws {
        let before = try twoMacs()
        keychain.refuses = errSecInteractionNotAllowed
        let p = launch(); var told = 0
        let w = p.wasRead.sink { told += 1 }
        XCTAssertTrue(p.unread); XCTAssertTrue(p.link.unread)
        NotificationCenter.default.post(name: UnlockWatch.names[0], object: nil)
        XCTAssertTrue(p.unread, "still locked"); XCTAssertEqual(told, 0)
        keychain.refuses = nil
        NotificationCenter.default.post(name: UnlockWatch.names[0], object: nil)
        XCTAssertFalse(p.unread); XCTAssertEqual(p.list, before); XCTAssertEqual(p.link.paired, stored(1)); XCTAssertEqual(told, 1)
        w.cancel()
    }

    func testNothingTheAppDoesWhileLockedChangesTheMacs() throws {
        let before = try twoMacs(), items = keychain.items, live = defaults.string(forKey: "bridgeURL")
        keychain.refuses = errSecInteractionNotAllowed
        let p = launch(), other = before.profiles[1].id
        XCTAssertFalse(p.switchTo(other)); p.remove(other); p.rename(p.activeID, to: "X"); p.setPush(p.activeID, on: false)
        XCTAssertFalse(p.take { $0.profiles.removeAll() })
        let shed = p.addDirect(name: "Shed", url: "http://shed:8788")
        XCTAssertNotNil(p.error); XCTAssertNotEqual(p.activeID, shed.id, "it cannot become live yet")
        XCTAssertEqual(keychain.items, items); XCTAssertEqual(defaults.string(forKey: "bridgeURL"), live)
        keychain.refuses = nil; p.capture()
        XCTAssertEqual(p.profiles, before.profiles + [shed], "the one added meanwhile is kept, the stand-in is not"); XCTAssertEqual(p.activeID, before.active)
        XCTAssertNil(p.error); XCTAssertEqual(launch().list, p.list)
    }

    func testAPairingThatCannotBeReadIsNotTakenOutOfTheList() throws {
        let before = try twoMacs()
        keychain.refuses = errSecInteractionNotAllowed
        let link = PhoneLink(store: KeychainPhoneLinkStore(keychain: keychain))
        keychain.refuses = nil   // unlocked between the two reads
        let p = BridgeProfiles(store: KeychainBridgeProfileStore(keychain: keychain), defaults: defaults, link: link)
        XCTAssertEqual(p.list, before); XCTAssertEqual(link.paired, stored(1))
    }

    /// The device is locked while the app runs: what it had read stays, and what it saves replaces nothing by nothing.
    func testLockedWhileRunning() throws {
        _ = try twoMacs()
        let p = launch(), items = keychain.items, other = p.profiles[1].id
        keychain.refuses = errSecInteractionNotAllowed
        p.capture(); XCTAssertNil(p.error)
        XCTAssertFalse(p.switchTo(other), "not kept in part"); XCTAssertEqual(defaults.string(forKey: "bridgeURL"), "http://desk:8788")
        XCTAssertThrowsError(try p.link.adopt(stored(2))); XCTAssertEqual(p.link.paired, stored(1))
        p.setPush(other, on: false)
        XCTAssertEqual(keychain.items, items)
        keychain.refuses = nil; p.capture()
        XCTAssertNil(p.error); XCTAssertEqual(launch().profiles[1].push, false, "saved once it can be")
    }

    func testASaveChangesTheItemAndNeverDeletesIt() throws {
        let l = try twoMacs()
        keychain.calls = []
        try KeychainBridgeProfileStore(keychain: keychain).save(l); try KeychainPhoneLinkStore(keychain: keychain).save(stored(2))
        let k = KeychainAppKeyStore(keychain: keychain); k.set("one", for: "b"); k.set("two", for: "b")
        XCTAssertEqual(keychain.calls, ["update", "update", "update", "add", "update"]); XCTAssertEqual(try k.key(for: "b"), "two")
    }

    /// A newer app's list, or a broken one, is not "no Macs" either. A build with no keychain at all has nothing to lose.
    func testAListOfAnUnknownShapeStaysAndABuildWithoutAKeychainWorks() throws {
        _ = try twoMacs()
        let odd = Data("{}".utf8); keychain.items["roundhouse.profiles|profiles"] = odd
        let p = launch(); p.addDirect(name: "Shed", url: "http://shed:8788")
        XCTAssertTrue(p.unread); XCTAssertNotNil(p.error); XCTAssertEqual(keychain.items["roundhouse.profiles|profiles"], odd)

        keychain.items = [:]; keychain.refuses = errSecMissingEntitlement
        let q = launch(), shed = q.addDirect(name: "Shed", url: "http://shed:8788")
        XCTAssertFalse(q.unread); XCTAssertEqual(q.activeID, shed.id)
    }

    func testAListThatNamesNoLiveMacKeepsItsMacs() throws {
        let l = try twoMacs()
        try KeychainBridgeProfileStore(keychain: keychain).save(BridgeProfileList(profiles: l.profiles, active: UUID()))
        XCTAssertEqual(Array(launch().profiles.prefix(2)), l.profiles)
    }

    func testAnAIKeyThatCannotBeReadStaysInUse() throws {
        ConnectFixture.begin(); defer { ConnectFixture.end() }
        let p = try XCTUnwrap(AIProvider.byId("anthropic"))
        ConnectFixture.connect(p)
        AIConnect.keyStore = LockedKey()
        XCTAssertNil(AIConnect.connected, "not now")
        AIConnect.setInUse(true)
        AIConnect.keyStore = ConnectFixture.store
        XCTAssertEqual(AIConnect.connected?.id, p.id)
        try AIConnect.disconnect(); AIConnect.setInUse(true)
        XCTAssertFalse(ConnectFixture.defaults.bool(forKey: AIConnect.inUseKey), "with no key there is nothing to use")
    }
}
