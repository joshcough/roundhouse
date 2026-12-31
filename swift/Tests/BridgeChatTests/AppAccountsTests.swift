import XCTest
@testable import Accounts
@testable import BridgeChat

/// An app of the team ("Two") joins the shared place another one ("One") filled: made-up keychains and a made-up Mac only.
@MainActor
final class AppAccountsTests: XCTestCase {
    private let desk = "http://desk:8788"
    private var suite = "", defaults: UserDefaults!, shared: Shared!, old: Old!, list: ListStore!, asked = 0
    private let key = MemoryAIKeyStore()

    override func setUp() {
        suite = "accounts-join-\(UUID().uuidString)"; defaults = UserDefaults(suiteName: suite)!
        shared = Shared(); old = Old(); list = ListStore(); asked = 0
    }
    override func tearDown() {
        for s in [suite, suite + ".other"] { UserDefaults().removePersistentDomain(forName: s) }
        AIConnect.sharedKey = nil; AIConnect.server = nil; AIConnect.picked = nil; AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore()
    }

    /// The app is opened (again). `device`: the iPad's own AI can answer.
    @discardableResult private func launch(_ store: AccountsStore? = nil, builtIn: Bool = false, simple: Bool = false, device: Bool = false) -> AppAccounts {
        let old = old!, defaults: UserDefaults = defaults!
        AIConnect.defaults = defaults; AIConnect.keyStore = key; AIConnect.sharedKey = nil; AIConnect.server = nil
        let a = AppAccounts(store: store ?? shared, words: AppWords(app: "Two", suite: "Test"), defaults: defaults, places: .init(
            old: [.ai("test.connect", addedIn: "Two", company: { defaults.string(forKey: "aiConnectProvider") }, key: { try old.get("connect") })],
            macListReadable: { _ = try old.get("list") }),
            builtInMac: builtIn, withPairing: !simple, simple: simple, hasMac: { !(defaults.string(forKey: "bridgeURL") ?? "").isEmpty },
            deviceAnswers: { device }, profiles: { [unowned self] in self.asked += 1; return self.profiles() })
        a.macAddress = { defaults.string(forKey: "bridgeURL") ?? "" }
        a.start()
        return a
    }
    private func profiles() -> BridgeProfiles { BridgeProfiles(store: list, defaults: defaults, link: PhoneLink(store: NoPairing())) }
    private func set() throws -> MacSet? { try shared.inner.read(.macs).map { try JSONDecoder().decode(MacSet.self, from: $0) } }
    private func macs() throws -> [MacRecord] { try set()?.macs ?? [] }
    private func other(_ edit: (Accounts) throws -> Void) throws {
        try edit(Accounts(store: shared.inner, words: AppWords(app: "One", suite: "Test"), defaults: UserDefaults(suiteName: suite + ".other")!))
    }
    private func studio() -> MacRecord { MacRecord(name: "Studio", address: "http://studio:8788", token: Secret("tok-studio")) }
    private func settings() -> String {
        "\((defaults.persistentDomain(forName: suite) ?? [:]).filter { !$0.key.hasPrefix("accounts.answers.") }.sorted { $0.key < $1.key })" + (defaults.data(forKey: "sharedMacs.1").map { String(decoding: $0, as: UTF8.self) } ?? "")
    }

    func testTheOldSignInsMoveInOnceAndStayWhereTheyWere() throws {
        old.items = ["connect": "sk-made-up"]
        defaults.set("anthropic", forKey: "aiConnectProvider"); defaults.set(desk, forKey: "bridgeURL"); defaults.set("tok-1", forKey: "bridgeToken")
        var a = launch()
        XCTAssertEqual(a.accounts.ai?.company, "anthropic"); XCTAssertEqual(a.accounts.ai?.key.reveal(), "sk-made-up"); XCTAssertEqual(a.accounts.ai?.addedIn, "Two")
        XCTAssertEqual(try macs().map(\.address), [desk]); XCTAssertEqual(try macs().first?.token.reveal(), "tok-1")
        let n = try set()?.count
        a = launch(); a.heard(); a.heard()
        XCTAssertEqual(try macs().count, 1, "twice in a row: no doubles"); XCTAssertEqual(try set()?.count, n, "and nothing written again")
        XCTAssertEqual(old.items, ["connect": "sk-made-up"]); XCTAssertEqual(defaults.string(forKey: "bridgeURL"), desk)
        XCTAssertFalse(settings().contains("made-up")); XCTAssertNil(a.note, "nothing came from another app")
    }

    func testAListThatCannotBeReadIsLeftAloneUntilItCan() throws {
        list.saved = BridgeProfileList(profiles: [BridgeProfile(name: "Desk", url: desk)], active: UUID())
        list.locked = true
        let was = list.saved
        let a = launch()
        XCTAssertNil(a.macs); XCTAssertEqual(list.saved, was, "nothing is saved over a list nobody read")
        list.locked = false
        a.heard()
        XCTAssertNotNil(a.macs)
        XCTAssertTrue(list.saved?.profiles.contains { $0.name == "Desk" } == true)
    }

    func testTwoAppsWithTheSameMacGiveOneEntry() throws {
        try other { try $0.changeMacs { $0.macs = [MacRecord(name: "Desk", address: self.desk, token: Secret("tok-1"))] } }
        defaults.set(desk + "/", forKey: "bridgeURL"); defaults.set("tok-1", forKey: "bridgeToken")
        launch(); launch()
        XCTAssertEqual(try macs().count, 1); XCTAssertEqual(list.saved?.profiles.count, 1)
    }

    func testAnAppWithNothingTakesTheSharedMacAndSaysSoOnce() throws {
        try other { try $0.changeMacs { $0.macs = [self.studio()] }; try $0.choose(.mac) }
        for builtIn in [false, true] {
            UserDefaults().removePersistentDomain(forName: suite); list = ListStore()
            let a = launch(builtIn: builtIn)
            XCTAssertEqual(defaults.string(forKey: "bridgeURL"), "http://studio:8788", "built in: \(builtIn)"); XCTAssertEqual(a.answers.who, .mac)
            XCTAssertEqual(a.note, "Two uses Claude on your Mac too. Set up in One, nothing to enter again.")
            a.closeNote(); a.heard(); XCTAssertNil(a.note); XCTAssertNil(launch(builtIn: builtIn).note)
        }
        XCTAssertEqual(try macs().count, 1)
    }

    /// A Mac that is off at this app's first start: the chat says so only of one it knows.
    func testASharedMacIsKnownBeforeItAnsweredHere() throws {
        launch(builtIn: true)
        XCTAssertNil(defaults.string(forKey: BridgeMonitor.bridgeSeenKey), "the built-in one: only once it has answered")
        try other { try $0.changeMacs { $0.macs = [self.studio()] }; try $0.choose(.mac) }
        UserDefaults().removePersistentDomain(forName: suite); list = ListStore()
        launch()
        XCTAssertEqual(defaults.string(forKey: BridgeMonitor.bridgeSeenKey), "http://studio:8788")
    }

    func testTheSharedServerAndKeyAnswerHere() throws {
        try other { try $0.saveServer(ServerAccount(name: "LM Studio", address: "http://desk:1234", model: "m", addedIn: "One")); try $0.choose(.server) }
        let a = launch(builtIn: true)
        XCTAssertEqual(a.answers.who, .server, "the built-in Mac is no choice of anybody's")
        XCTAssertEqual(a.note, "Two uses the AI on your computer too. Set up in One, nothing to enter again.")
        try other { try $0.saveAI(AIAccount(company: "openai", key: Secret("sk-made-up"), addedIn: "One")); try $0.choose(.key) }
        a.accounts.reload(); a.heard()
        XCTAssertEqual(a.answers.who, .key); XCTAssertFalse(settings().contains("made-up"))
        // this app out of the sharing: its own answerer, the others keep theirs
        a.answers.setDifferent(true); try a.answers.choose(.server)
        XCTAssertEqual(a.answers.who, .server); XCTAssertEqual(a.accounts.sharedAnswerer, .key)
    }

    func testTheSharedChoiceCountsAlsoWhenAMacCameAlong() throws {
        try other {
            try $0.changeMacs { $0.macs = [self.studio()] }
            try $0.saveServer(ServerAccount(name: "LM Studio", address: "http://desk:1234", model: "m", addedIn: "One")); try $0.choose(.server)
        }
        let a = launch()
        XCTAssertEqual(a.answers.who, .server); XCTAssertFalse(a.accounts.answersDifferently, "nobody chose anything here"); XCTAssertEqual(defaults.string(forKey: "bridgeURL"), "http://studio:8788")
        // one that had its own Mac before goes on with it
        UserDefaults().removePersistentDomain(forName: suite); list = ListStore(); defaults.set(desk, forKey: "bridgeURL")
        let b = launch()
        XCTAssertEqual(b.answers.who, .mac); XCTAssertTrue(b.accounts.answersDifferently)
    }

    func testTakenOutOfTheSharingNothingGoesInOrOut() throws {
        defaults.set(desk, forKey: "bridgeURL")
        let a = launch()
        a.accounts.setUse(.macs, false)
        try other { try $0.changeMacs { $0.macs.append(self.studio()) } }
        a.accounts.reload(); a.heard(); launch()
        XCTAssertEqual(list.saved?.profiles.map(\.url), [desk]); XCTAssertEqual(defaults.string(forKey: "bridgeURL"), desk)
    }

    func testALockedIPadChangesNothingAndTheNextLookDoes() throws {
        old.items = ["connect": "sk-made-up"]; defaults.set("anthropic", forKey: "aiConnectProvider"); defaults.set(desk, forKey: "bridgeURL")
        let before = settings()
        shared.locked = true; old.locked = ["connect", "list"]
        let a = launch()
        XCTAssertEqual(settings(), before); XCTAssertEqual(asked, 0, "a list that cannot be read is never opened: it would be written over"); XCTAssertNil(a.macs)
        shared.locked = false; old.locked = ["list"]; a.accounts.reload(); a.heard()
        XCTAssertEqual(a.accounts.ai?.key.reveal(), "sk-made-up"); XCTAssertEqual(asked, 0)
        old.locked = []; a.heard()
        XCTAssertEqual(try macs().map(\.address), [desk])
    }

    func testABuildThatIsNotSignedForItChangesNothing() throws {
        old.items = ["connect": "sk-made-up"]; defaults.set("anthropic", forKey: "aiConnectProvider"); defaults.set(desk, forKey: "bridgeURL")
        let before = settings(), a = launch(KeychainAccountsStore(group: "TEAM.shared.accounts", keychain: Refusing()))
        a.heard()
        XCTAssertEqual(settings(), before); XCTAssertEqual(old.reads, 0); XCTAssertEqual(asked, 0); XCTAssertNil(a.note)
    }

    /// The page says which app added a Mac, and so does the note.
    func testAMacKnowsTheAppItWasAddedIn() throws {
        defaults.set(desk, forKey: "bridgeURL")
        var a = launch()
        XCTAssertEqual(try macs().map(\.addedIn), ["Two"])
        // an older version of this app put it there without its name: this one adds it, once
        try other { try $0.changeMacs { $0.macs[0].addedIn = nil } }
        a = launch(); let n = try set()?.count
        XCTAssertEqual(try macs().map(\.addedIn), ["Two"]); a.heard(); XCTAssertEqual(try set()?.count, n)
        // one that came from another app is never said to be this app's
        for by in ["One", nil] as [String?] {
            UserDefaults().removePersistentDomain(forName: suite); list = ListStore()
            try other { try $0.changeMacs { var m = self.studio(); m.addedIn = by; $0.macs = [m] }; try $0.choose(.mac) }
            a = launch(); a.heard()
            XCTAssertEqual(try macs().map(\.addedIn), [by])
            XCTAssertEqual(SharedMacs.addedIn(try XCTUnwrap(list.saved?.profiles.first { $0.url.contains("studio") }), a.accounts, defaults), by)
            XCTAssertEqual(a.note, "Two uses Claude on your Mac too. Set up in One, nothing to enter again.")
        }
        let older = #"{"id":"\#(UUID().uuidString)","name":"Old","address":"http://old:8788","token":"t","changed":0}"#
        XCTAssertNil(try JSONDecoder().decode(MacRecord.self, from: Data(older.utf8)).addedIn, "a record of an older version still reads")
    }

    /// An app that keeps its own Mac's password elsewhere, and one that stays on its built-in Mac.
    func testAnAppsOwnWayWithItsMacs() throws {
        try other { try $0.changeMacs { $0.macs = [self.studio()] }; try $0.choose(.mac) }
        let defaults: UserDefaults = defaults!, seen = Seen()
        var p = AppAccounts.Places(macListReadable: {})
        p.leavesBuiltInMac = false
        p.macStore = { inner, _ in seen.inner = inner; return seen }
        AIConnect.defaults = defaults; AIConnect.keyStore = key
        let a = AppAccounts(store: shared, words: AppWords(app: "Two", suite: "Test"), defaults: defaults, places: p, builtInMac: true, withPairing: true, simple: false,
                            hasMac: { false }, deviceAnswers: { false }, profiles: { self.profiles() })
        a.start()
        XCTAssertGreaterThan(seen.reads, 0); XCTAssertEqual(defaults.string(forKey: "bridgeURL") ?? "", "", "the built-in Mac stays")
        XCTAssertEqual(list.saved?.profiles.count, 2); XCTAssertEqual(a.answers.who, .mac); XCTAssertNil(a.note)
        XCTAssertFalse(a.accounts.answersDifferently)
        a.accounts.setUse(.macs, false)
        try other { try $0.changeMacs { $0.macs.append(MacRecord(name: "Third", address: "http://third:8788", token: Secret("t"))) } }
        a.accounts.reload(); a.heard()
        XCTAssertEqual(list.saved?.profiles.count, 2, "switched off counts for the app's own view of the Macs too")
    }

    func testABuildWithNoSharedPlaceStillReadsWhatTheAppReadsFromThereAlone() throws {
        old.items = ["github": "gh-made-up"]
        let old = old!, defaults: UserDefaults = defaults!
        var p = AppAccounts.Places(macListReadable: {})
        p.oldWhenPrivate = [.gitHub("test.github", token: { try old.get("github") })]
        let a = AppAccounts(store: KeychainAccountsStore(group: "TEAM.shared.accounts", keychain: Refusing()), words: AppWords(app: "Two", suite: "Test"), defaults: defaults, places: p,
                            builtInMac: false, withPairing: true, simple: false, hasMac: { false }, deviceAnswers: { false }, profiles: { self.profiles() })
        a.start()
        XCTAssertEqual(a.accounts.github?.token.reveal(), "gh-made-up"); XCTAssertNil(a.macs)
    }
}

/// "Not sent. No AI is connected yet." only while that is so (nr#195): connected, taken out, connected again, by this app or
/// another one, with the Mac off.
@MainActor
final class ConnectedAgainTests: XCTestCase {
    private let suite = "connected-again-\(UUID().uuidString)"
    override func setUp() { ConnectFixture.begin() }
    override func tearDown() { ConnectFixture.end(); for s in [suite, suite + ".other"] { UserDefaults().removePersistentDomain(forName: s) } }

    private func answers(_ store: AccountsStore, mac: Bool = false) -> SharedAnswers {
        let d = ConnectFixture.defaults, a = SharedAnswers(accounts: Accounts(store: store, words: AppWords(app: "Two", suite: "Test"), defaults: d), defaults: d, hasMac: { mac }, deviceAnswers: { false })
        a.start(); return a
    }
    /// One question in a new chat; what the last line says.
    private func ask(_ config: BridgeConfig = ConnectFixture.noBridge) async -> String? {
        AIConnect.consent(.openai); AIConnect.consent(.anthropic)
        let net = FakeTransport { r, _ in
            if r.url?.host == "h.example" { return (503, [#"{"error":{"message":"away"}}"#]) }   // the Mac is off
            if r.url?.host == "api.anthropic.com" { return (200, ProviderTests.anthropicTurn([
                #"data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
                #"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Yes."}}"#, #"data: {"type":"content_block_stop","index":0}"#])) }
            return (200, [#"data: {"choices":[{"delta":{"content":"Yes."}}]}"#, "data: [DONE]"])
        }
        let dir = tmpDir(), s = ChatSession(host: ConnectHost(), sessionKey: "k", store: ChatStore(directory: dir, sessionKey: "k"), transport: net, config: { config })
        await s.send("hello").value
        return s.messages.last?.text
    }

    func testConnectedTakenOutAndConnectedAgain() async throws {
        let store = MemoryAccountsStore(), a = answers(store), none = AIConnect.notSentWords()
        var w = await ask(); XCTAssertEqual(w, none)
        for _ in 0..<2 {
            try AIConnect.save(.openai, key: "sk-made-up", model: "m1"); w = await ask(); XCTAssertEqual(w, "Yes.")
            try AIConnect.disconnect(); w = await ask(); XCTAssertEqual(w, none)
        }
        // another app of the team takes the key out, and puts one in
        let other = Accounts(store: store, words: AppWords(app: "One", suite: "Test"), defaults: UserDefaults(suiteName: suite + ".other")!)
        try AIConnect.save(.openai, key: "sk-made-up", model: "m1")
        try other.removeAI(); a.accounts.reload(); a.heard(); w = await ask(); XCTAssertEqual(w, none)
        try other.saveAI(AIAccount(company: "anthropic", key: Secret("sk-made-up-2"), addedIn: "One")); try other.choose(.key)
        a.accounts.reload(); a.heard(); XCTAssertEqual(a.who, .key)
        AIConnect.defaults.set("m2", forKey: AIConnect.modelKey); w = await ask(); XCTAssertEqual(w, "Yes.")
    }

    func testAnOwnKeyAnswersWhileTheMacIsOff() async throws {
        let a = answers(MemoryAccountsStore(), mac: true); XCTAssertEqual(a.who, .mac)
        var w = await ask(ConnectFixture.bridge); XCTAssertNotEqual(w, "Yes."); XCTAssertNotEqual(w, AIConnect.notSentWords())
        try AIConnect.save(.openai, key: "sk-made-up", model: "m1"); XCTAssertEqual(a.who, .key)
        w = await ask(ConnectFixture.bridge); XCTAssertEqual(w, "Yes.")
    }

    func testTheSharedKeyGoesWithItsOwner() async throws {
        var first: SharedAnswers? = answers(MemoryAccountsStore()); XCTAssertNotNil(AIConnect.sharedKey)
        first = nil; XCTAssertNil(first); XCTAssertNil(AIConnect.sharedKey, "nobody would read it again"); XCTAssertNil(AIConnect.picked)
        try AIConnect.save(.openai, key: "sk-made-up", model: "m1"); var w = await ask(); XCTAssertEqual(w, "Yes.")
        // a new one takes over before the old one is gone: the new one's stays
        try AIConnect.disconnect(); first = answers(MemoryAccountsStore()); let next = answers(MemoryAccountsStore()); first = nil
        XCTAssertNotNil(AIConnect.sharedKey); try AIConnect.save(.openai, key: "sk-made-up", model: "m1"); w = await ask(); XCTAssertEqual(w, "Yes."); XCTAssertEqual(next.who, .key)
    }
}

/// A view of the shared place, as an app with a password of its own has one.
private final class Seen: AccountsStore, @unchecked Sendable {
    var inner: AccountsStore?, reads = 0
    func read(_ s: AccountSlot) throws -> Data? { reads += 1; return try inner?.read(s) }
    func write(_ s: AccountSlot, _ d: Data) throws { try inner?.write(s, d) }
    func remove(_ s: AccountSlot) throws { try inner?.remove(s) }
}
private final class Shared: AccountsStore, @unchecked Sendable {
    let inner = MemoryAccountsStore()
    var locked = false
    func read(_ s: AccountSlot) throws -> Data? { if locked { throw AccountsError.locked }; return try inner.read(s) }
    func write(_ s: AccountSlot, _ d: Data) throws { if locked { throw AccountsError.locked }; try inner.write(s, d) }
    func remove(_ s: AccountSlot) throws { try inner.remove(s) }
}
/// The app's own old keychain items.
private final class Old: @unchecked Sendable {
    var items: [String: String] = [:], locked: Set<String> = [], reads = 0
    func get(_ k: String) throws -> String? { reads += 1; if locked.contains(k) { throw AccountsError.locked }; return items[k] }
}
private final class ListStore: BridgeProfileStore {
    var saved: BridgeProfileList?
    var locked = false
    func load() throws -> BridgeProfileList? { if locked { throw AccountsError.locked }; return saved }
    func save(_ l: BridgeProfileList) throws { saved = l }
}
private struct NoPairing: PhoneLinkStore {
    func load() -> PhoneLink.Stored? { nil }
    func save(_ s: PhoneLink.Stored) throws {}
    func clear() {}
}
/// A keychain that knows no group.
private final class Refusing: Keychain, @unchecked Sendable {
    func answer(_ q: [String: Any]) -> OSStatus { q[kSecAttrAccessGroup as String] == nil ? errSecItemNotFound : errSecMissingEntitlement }
    func copy(_ q: [String: Any]) -> (status: OSStatus, data: Data?) { (answer(q), nil) }
    func add(_ q: [String: Any]) -> OSStatus { q[kSecAttrAccessGroup as String] == nil ? errSecSuccess : errSecMissingEntitlement }
    func update(_ q: [String: Any], _ c: [String: Any]) -> OSStatus { answer(q) }
    func delete(_ q: [String: Any]) -> OSStatus { answer(q) }
}
