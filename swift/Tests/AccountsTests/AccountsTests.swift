import XCTest
@testable import Accounts

/// Plays the keychain: items by group, service and account. It refuses what the real one refuses.
private final class FakeKeychain: Keychain, @unchecked Sendable {
    struct Item { var data: Data; var protection: String }
    private let lock = NSLock()
    var items: [String: Item] = [:]
    var locked: Set<String> = []          // accounts that cannot be read now
    var refusal = errSecInteractionNotAllowed, writesWork = false
    var refusesGroups = false
    var queries: [[String: Any]] = []

    private func key(_ q: [String: Any]) -> String {
        [q[kSecAttrAccessGroup as String], q[kSecAttrService as String], q[kSecAttrAccount as String]].map { $0 as? String ?? "own" }.joined(separator: "|")
    }
    private func refused(_ q: [String: Any], write: Bool = false) -> OSStatus? {
        queries.append(q)
        if refusesGroups, q[kSecAttrAccessGroup as String] != nil { return errSecMissingEntitlement }
        if write, writesWork { return nil }
        return locked.contains(q[kSecAttrAccount as String] as? String ?? "") ? refusal : nil
    }
    func copy(_ q: [String: Any]) -> (status: OSStatus, data: Data?) { lock.withLock {
        if let s = refused(q) { return (s, nil) }
        return items[key(q)].map { (errSecSuccess, $0.data) } ?? (errSecItemNotFound, nil)
    } }
    func add(_ q: [String: Any]) -> OSStatus { lock.withLock {
        if let s = refused(q, write: true) { return s }
        if items[key(q)] != nil { return errSecDuplicateItem }
        items[key(q)] = Item(data: q[kSecValueData as String] as! Data, protection: q[kSecAttrAccessible as String] as! String)
        return errSecSuccess
    } }
    func update(_ q: [String: Any], _ c: [String: Any]) -> OSStatus { lock.withLock {
        if let s = refused(q, write: true) { return s }
        if items[key(q)] == nil { return errSecItemNotFound }
        items[key(q)] = Item(data: c[kSecValueData as String] as! Data, protection: c[kSecAttrAccessible as String] as! String)
        return errSecSuccess
    } }
    func delete(_ q: [String: Any]) -> OSStatus { lock.withLock {
        if let s = refused(q) { return s }
        return items.removeValue(forKey: key(q)) == nil ? errSecItemNotFound : errSecSuccess
    } }
}

/// Another app writing between this one's read and its write: `onRead` runs after each read of the Macs.
private final class RacingStore: AccountsStore, @unchecked Sendable {
    let inner = MemoryAccountsStore()
    var onRead: (() -> Void)?
    func read(_ s: AccountSlot) throws -> Data? { let d = try inner.read(s); if s == .macs { onRead?() }; return d }
    func write(_ s: AccountSlot, _ d: Data) throws { try inner.write(s, d) }
    func remove(_ s: AccountSlot) throws { try inner.remove(s) }
}

private final class FakeNotice: AccountsNotice {
    var posts = 0
    var heard: (@MainActor () -> Void)?
    func post() { posts += 1 }
    func listen(_ h: @escaping @MainActor () -> Void) { heard = h }
}

private func mac(_ address: String, _ token: String = "mac-token", id: UUID = UUID(), at t: TimeInterval = 1) -> MacRecord {
    MacRecord(id: id, name: "Desk", address: address, token: Secret(token), pairing: Data("pair-secret".utf8), changed: Date(timeIntervalSince1970: t))
}

@MainActor
final class AccountsTests: XCTestCase {
    private let group = "TEAM.shared.accounts"
    private var suites: [String] = []
    override func tearDown() { suites.forEach { UserDefaults.standard.removePersistentDomain(forName: $0) } }

    private func settings() -> UserDefaults { let n = "accounts-test-\(UUID().uuidString)"; suites.append(n); return UserDefaults(suiteName: n)! }
    private func open(_ store: AccountsStore, _ app: String = "One", _ d: UserDefaults? = nil, _ notice: AccountsNotice? = nil) -> Accounts {
        Accounts(store: store, words: AppWords(app: app, suite: "Test"), defaults: d ?? settings(), notice: notice)
    }
    private func key(_ k: String, _ company: String = "acme") -> AIAccount { AIAccount(company: company, key: Secret(k), addedIn: "One", added: Date(timeIntervalSince1970: 1)) }
    private func oldAI(_ k: String?, _ company: String = "acme", id: String = "connect") -> OldItems {
        OldItems([.ai(id, addedIn: "One", company: { company }, key: { k })])
    }

    // MARK: secrets

    func testASecretNeverPrints() throws {
        let hidden = ["ai-secret", "gh-secret", "re-secret", "mac-secret", "pair-secret"]
        let ai = key("ai-secret"), gh = GitHubAccount(login: "someone", kind: .app, token: Secret("gh-secret"), refresh: Secret("re-secret"))
        let set = MacSet(macs: [mac("http://desk", "mac-secret")])
        let a = open(MemoryAccountsStore())
        try a.saveAI(ai); try a.putGitHub(gh); try a.changeMacs { $0 = set }
        for v in [ai.key, ai, gh, set, set.macs[0], a, OldPlace.Value.ai(ai), OldPlace.Value.macs(set.macs)] as [Any] {
            var dumped = ""; dump(v, to: &dumped)
            for text in ["\(v)", String(describing: v), String(reflecting: v), dumped] {
                for h in hidden { XCTAssertFalse(text.contains(h), text) }
                XCTAssertFalse(text.contains("112, 97, 105, 114"), "the pairing's bytes")   // "pair" as Data dumps it
            }
        }
        XCTAssertEqual("\(ai.key)", "•••"); XCTAssertEqual(ai.key.reveal(), "ai-secret")
    }

    func testNothingSecretReachesTheSettings() throws {
        let d = settings(), a = open(MemoryAccountsStore(), "One", d)
        a.moveIn(OldItems([.ai("connect", addedIn: "One", company: { "acme" }, key: { "ai-secret" }), .gitHub("token", token: { "gh-secret" }), .macs("list") { [mac("http://desk", "mac-secret")] }]))
        try a.saveAI(key("ai-secret-2")); a.setUse(.ai, false)
        let all = "\(d.persistentDomain(forName: suites[0]) ?? [:])"
        XCTAssertTrue(all.contains("accountsMoved.1.connect"))
        XCTAssertFalse(all.contains("secret"), all)
    }

    // MARK: the store

    func testEverySlotRoundTripsAndEveryCallNamesTheGroup() throws {
        let k = FakeKeychain(), s = KeychainAccountsStore(group: group, keychain: k)
        for slot in AccountSlot.allCases {
            XCTAssertNil(try s.read(slot))
            try s.write(slot, Data("1".utf8)); try s.write(slot, Data(slot.rawValue.utf8))
        }
        for slot in AccountSlot.allCases { XCTAssertEqual(try s.read(slot), Data(slot.rawValue.utf8)); try s.remove(slot); try s.remove(slot); XCTAssertNil(try s.read(slot)) }
        for q in k.queries {
            XCTAssertEqual(q[kSecAttrAccessGroup as String] as? String, group)
            XCTAssertEqual(q[kSecAttrService as String] as? String, "shared.accounts")
            XCTAssertEqual(q[kSecAttrSynchronizable as String] as? Bool, false)
        }
    }

    func testEachAccountKeepsItsProtection() throws {
        let k = FakeKeychain(), a = open(KeychainAccountsStore(group: group, keychain: k), "One", nil, FakeNotice())
        func protection(_ slot: String) -> String? { k.items["\(group)|shared.accounts|\(slot)"]?.protection }
        try a.saveAI(key("k")); try a.changeMacs { $0.macs = [mac("http://desk")] }
        XCTAssertEqual(protection("ai"), kSecAttrAccessibleAfterFirstUnlock as String)
        XCTAssertEqual(protection("macs"), kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        try a.putGitHub(GitHubAccount(login: "", kind: .pasted, token: Secret("t")))
        XCTAssertEqual(protection("github"), kSecAttrAccessibleAfterFirstUnlock as String)
        try a.putGitHub(GitHubAccount(login: "x", kind: .app, token: Secret("t"), refresh: Secret("r")))
        XCTAssertEqual(protection("github"), kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String, "a pasted token's item changes with the sign-in")
    }

    func testWhichStoreAnAppOpens() {
        func pick(_ g: String?, _ args: [String] = [], _ env: [String: String] = [:]) -> AccountsStore { AccountsStores.pick(group: g, arguments: args, environment: env) }
        XCTAssertEqual((pick(group) as? KeychainAccountsStore)?.group, group)
        XCTAssertTrue(pick(group, ["app", "-uitest"]) is MemoryAccountsStore)
        XCTAssertTrue(pick(group, [], ["XCTestConfigurationFilePath": "x"]) is MemoryAccountsStore)
        for g in [nil, "", ".shared.accounts", "shared.accounts", "$(AppIdentifierPrefix)shared.accounts"] {
            let s = pick(g) as? KeychainAccountsStore
            XCTAssertNotNil(s); XCTAssertNil(s?.group, g ?? "nil")
        }
    }

    // MARK: two apps

    func testWhatOneAppSavesTheOtherHas() throws {
        let store = MemoryAccountsStore(), note = FakeNotice(), one = open(store, "One"), two = open(store, "Two", nil, note)
        try one.saveAI(key("k")); try one.changeMacs { $0.macs = [mac("http://desk")] }
        XCTAssertNil(two.ai)
        note.heard?()
        XCTAssertEqual(two.ai, key("k")); XCTAssertEqual(two.macs.macs.count, 1); XCTAssertEqual(two.usedBy, ["One", "Two"])
        XCTAssertEqual(two.selfCheck(), "Shared sign-ins: ready, 2 accounts")

        let posts = note.posts
        two.setUse(.ai, false)
        XCTAssertFalse(two.use(.ai)); XCTAssertTrue(one.use(.ai)); XCTAssertEqual(note.posts, posts, "a switch is this app's own")
        try two.removeAI()
        XCTAssertGreaterThan(note.posts, posts)
        one.reload(); XCTAssertNil(one.ai)
    }

    func testASwitchIsRemembered() {
        let d = settings(), store = MemoryAccountsStore()
        open(store, "One", d).setUse(.macs, false)
        XCTAssertFalse(open(store, "One", d).use(.macs)); XCTAssertTrue(open(store, "One", d).use(.ai))
    }

    func testAMacWrittenByAnotherAppInBetweenIsKept() throws {
        let store = RacingStore(), one = open(store, "One"), two = open(store.inner, "Two")
        var reads = 0
        store.onRead = { reads += 1; if reads == 1 { try? two.changeMacs { $0.macs.append(mac("http://two")) } } }
        try one.changeMacs { $0.macs.append(mac("http://one")) }
        XCTAssertEqual(Set(one.macs.macs.map(\.address)), ["http://one", "http://two"]); XCTAssertEqual(one.macs.count, 2)
        store.onRead = { try? two.changeMacs { $0.macs.append(mac("http://more")) } }
        XCTAssertThrowsError(try one.changeMacs { $0.macs = [] }) { XCTAssertEqual($0 as? AccountsError, .busy) }
    }

    func testSignOutOfEverythingLeavesMarkersForTheMacs() throws {
        let store = MemoryAccountsStore(), a = open(store), m = mac("http://desk")
        try a.saveAI(key("k")); try a.putGitHub(GitHubAccount(login: "x", kind: .pasted, token: Secret("t"))); try a.changeMacs { $0.macs = [m] }
        try a.signOutEverything()
        XCTAssertNil(a.ai); XCTAssertNil(a.github); XCTAssertEqual(a.macs.macs, []); XCTAssertNotNil(a.macs.forgotten[m.id])
        XCTAssertNil(try store.read(.ai)); XCTAssertNil(try store.read(.github))
        XCTAssertEqual(open(store, "Two").moveIn(OldItems([.macs("list") { [m] }]))["list"], .same)
        XCTAssertEqual(open(store, "Three").macs.macs, [], "another app that still had it does not bring it back")
    }

    // MARK: moving in

    func testMoveInToAnEmptyPlaceCopiesOnce() throws {
        let store = MemoryAccountsStore(), d = settings(), a = open(store, "One", d)
        XCTAssertEqual(a.moveIn(oldAI(nil))["connect"], .nothing)
        XCTAssertEqual(a.moveIn(oldAI("k"))["connect"], .copied)
        XCTAssertEqual(a.ai?.key.reveal(), "k"); XCTAssertEqual(a.ai?.company, "acme"); XCTAssertEqual(a.ai?.addedIn, "One")
        try a.removeAI()
        let again = open(store, "One", d)
        XCTAssertEqual(again.moveIn(oldAI("k"))["connect"], .doneBefore)
        XCTAssertNil(again.ai, "a removed key does not come back from its old place")
    }

    func testMoveInOfTheSameKeyDoesNothing() throws {
        let store = MemoryAccountsStore(); try open(store, "Two").saveAI(key("k"))
        let a = open(store), before = try store.read(.ai)
        XCTAssertEqual(a.moveIn(oldAI("k"))["connect"], .same)
        XCTAssertEqual(try store.read(.ai), before); XCTAssertEqual(a.different, [])
    }

    func testMoveInOfAnotherKeyAsks() throws {
        let store = MemoryAccountsStore(), d = settings(); try open(store, "Two").saveAI(key("shared"))
        var a = open(store, "One", d)
        XCTAssertEqual(a.moveIn(oldAI("mine", "other"))["connect"], .different)
        XCTAssertEqual(a.ai?.key.reveal(), "shared")
        XCTAssertEqual(a.different, [OldDifference(id: "connect", slot: .ai, company: "other")])

        // Not answered, and the shared one removed in another app: the old one still does not move in by itself.
        try open(store, "Two").removeAI()
        a = open(store, "One", d)
        XCTAssertEqual(a.moveIn(oldAI("mine", "other"))["connect"], .different); XCTAssertNil(a.ai)

        try a.settle(a.different[0], useOld: true)
        XCTAssertEqual(a.ai?.key.reveal(), "mine"); XCTAssertEqual(a.different, [])
        XCTAssertEqual(open(store, "One", d).moveIn(oldAI("mine", "other"))["connect"], .doneBefore)
    }

    func testKeepTheSharedOne() throws {
        let store = MemoryAccountsStore(), d = settings(); try open(store, "Two").saveAI(key("shared"))
        let a = open(store, "One", d); a.moveIn(oldAI("mine"))
        try a.settle(a.different[0], useOld: false)
        XCTAssertEqual(a.ai?.key.reveal(), "shared")
        XCTAssertEqual(open(store, "One", d).moveIn(oldAI("mine"))["connect"], .doneBefore)
    }

    func testALockedDeviceMovesNothingAndTriesAgain() throws {
        let k = FakeKeychain(), d = settings(), store = KeychainAccountsStore(group: group, keychain: k)
        k.items["own|old|key"] = .init(data: Data("k".utf8), protection: "p")
        let old = OldItems([.ai("connect", addedIn: "One", company: { "acme" }, key: { try OldPlace.keychainText(service: "old", account: "key", keychain: k) })])
        k.locked = ["key"]                               // the old item only
        XCTAssertEqual(open(store, "One", d, FakeNotice()).moveIn(old)["connect"], .notNow)
        k.locked = ["ai", "github", "macs", "apps"]      // the shared ones only
        let a = open(store, "One", d, FakeNotice())
        XCTAssertEqual(a.state, .lockedForNow); XCTAssertEqual(a.moveIn(old)["connect"], .notNow)
        XCTAssertEqual(a.selfCheck(), "Shared sign-ins: not readable now")
        XCTAssertEqual(k.items.count, 2, "the old item and Accounts' own list of app names: \(k.items.keys)")
        k.locked = []
        a.reload(); XCTAssertEqual(a.state, .ready); XCTAssertEqual(a.moveIn(old)["connect"], .copied)
        XCTAssertEqual(k.items["own|old|key"]?.data, Data("k".utf8), "the old item is untouched"); XCTAssertEqual(k.items["own|old|key"]?.protection, "p")

        k.locked = ["ai"]; a.reload()
        XCTAssertEqual(a.state, .lockedForNow); XCTAssertEqual(a.ai?.key.reveal(), "k", "locked is not signed out")
    }

    /// To-do #3588: any failure to read counts, not only a locked device.
    func testAReadThatFailsIsNeverNothing() throws {
        let k = FakeKeychain(), store = KeychainAccountsStore(group: group, keychain: k)
        _ = open(store, "One", nil, FakeNotice()); try open(store, "Two", nil, FakeNotice()).saveAI(AIAccount(company: "acme", key: Secret("k"), addedIn: "Two"))
        let items = k.items.mapValues(\.data)
        k.locked = Set(AccountSlot.allCases.map(\.rawValue)); k.refusal = errSecIO; k.writesWork = true
        let a = open(store, "Three", nil, FakeNotice())
        XCTAssertEqual(a.state, .lockedForNow); XCTAssertEqual(k.items.mapValues(\.data), items, "the other apps' names and the key are as they were")
        XCTAssertThrowsError(try a.changeMacs { $0.macs = [mac("http://desk")] }); a.meetAnswerer(.mac)
        XCTAssertEqual(k.items.mapValues(\.data), items)
        k.locked = []; a.reload()
        XCTAssertEqual(a.usedBy, ["One", "Two", "Three"]); XCTAssertEqual(a.ai?.key.reveal(), "k"); XCTAssertEqual(a.state, .ready)
    }

    func testMoveInJoinsTheMacs() throws {
        let store = MemoryAccountsStore(), id = UUID()
        try open(store, "Two").changeMacs { $0.macs = [mac("http://desk", "old", id: id, at: 1), mac("http://attic", "attic", at: 9)] }
        let a = open(store)
        XCTAssertEqual(a.moveIn(OldItems([.macs("list") { [mac("http://desk", "new", at: 5), mac("http://attic", "older", at: 5), mac("http://shed", at: 5), mac("", at: 5)] }]))["list"], .copied)
        XCTAssertEqual(a.macs.macs.map(\.address), ["http://desk", "http://attic", "http://shed"], "one record per Mac; one without an address is never shared")
        XCTAssertEqual(a.macs.macs[0].token.reveal(), "new"); XCTAssertEqual(a.macs.macs[0].id, id); XCTAssertEqual(a.macs.macs[1].token.reveal(), "attic")
    }

    // MARK: failures

    func testABuildNotSignedForTheGroupKeepsItsOwn() throws {
        let k = FakeKeychain(), d = settings(), store = KeychainAccountsStore(group: group, keychain: k); k.refusesGroups = true
        let a = open(store, "One", d, FakeNotice())
        guard case .privateOnly = a.state else { return XCTFail("\(a.state)") }
        XCTAssertEqual(a.moveIn(oldAI("k"))["connect"], .copied); XCTAssertEqual(a.ai?.key.reveal(), "k")
        XCTAssertTrue(k.items.keys.allSatisfy { $0.hasPrefix("own|private.accounts|") }, "\(k.items.keys)")
        XCTAssertTrue(a.selfCheck().hasPrefix("Shared sign-ins: not used."))

        k.refusesGroups = false                          // the next build is signed for it: the old key moves after all
        let b = open(store, "One", d, FakeNotice())
        XCTAssertEqual(b.state, .ready); XCTAssertEqual(b.moveIn(oldAI("k"))["connect"], .copied)
        XCTAssertEqual(b.selfCheck(), "Shared sign-ins: ready, 1 account")
        XCTAssertFalse(k.items.keys.contains { $0.contains("self-check") }, "the self-check cleans up")
    }

    func testWhatANewerVersionWroteIsNeverOverwrittenByItself() throws {
        let store = MemoryAccountsStore(), newer = Data(#"{"shape":"new","key":"ai-secret"}"#.utf8)
        for slot in AccountSlot.allCases { try store.write(slot, newer) }
        let a = open(store)
        XCTAssertEqual(a.unreadable, Set(AccountSlot.allCases))
        XCTAssertEqual(a.moveIn(OldItems(oldAI("k").places + [.macs("list") { [mac("http://desk")] }])).lines.map(\.outcome), [.notNow, .notNow])
        XCTAssertThrowsError(try a.changeMacs { $0.macs = [] }) { XCTAssertEqual($0 as? AccountsError, .unreadable(.macs)); XCTAssertFalse("\($0) \($0.localizedDescription)".contains("secret")) }
        for slot in AccountSlot.allCases { XCTAssertEqual(try store.read(slot), newer) }
        try a.saveAI(key("k")); XCTAssertEqual(a.unreadable, [.github, .macs, .apps, .server, .answers])
        try a.signOutEverything(); XCTAssertNil(try store.read(.github))
    }

    func testAForgottenMacsMarkerGoesAfter90Days() throws {
        let a = open(MemoryAccountsStore()), old = UUID(), recent = UUID()
        try a.changeMacs { $0.forget(old, now: Date(timeIntervalSinceNow: -91 * 86400)); $0.forget(recent, now: Date(timeIntervalSinceNow: -89 * 86400)) }
        XCTAssertEqual(Array(a.macs.forgotten.keys), [recent])
    }
}
