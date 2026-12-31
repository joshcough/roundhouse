import XCTest
@testable import Accounts
@testable import BridgeChat

/// "Who should answer you?": the shared choice and the page's model. A made-up Mac and a made-up LM Studio; no key is real.
@MainActor
final class AccountsPageTests: XCTestCase {
    private var shared: MemoryAccountsStore!, net: Desk!, suites: [String] = [], apps: [App] = []

    override func setUp() { shared = MemoryAccountsStore(); net = Desk(); suites = []; apps = [] }
    override func tearDown() {
        for s in suites { UserDefaults().removePersistentDomain(forName: s) }
        AIConnect.sharedKey = nil; AIConnect.server = nil; AIConnect.picked = nil; AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore()
    }

    /// One app of the team. AIConnect belongs to the app in front (`front`).
    @MainActor private final class App {
        let accounts: Accounts, defaults: UserDefaults, profiles: BridgeProfiles, answers: SharedAnswers, link: PhoneLink, key = MemoryAIKeyStore()
        var page: AccountsModel!, device = false, forgotten: [String] = []
        init(_ name: String, _ suite: String, _ store: AccountsStore, _ net: ChatTransport, mac: String?, builtIn: Bool, simple: Bool) {
            let d = UserDefaults(suiteName: suite)!
            if let mac { d.set(mac, forKey: "bridgeURL") }
            link = PhoneLink(store: MemoryPhoneLinkStore(nil))
            let l = BridgeProfiles(store: Lists(), defaults: d, link: link), a = Accounts(store: store, words: AppWords(app: name, suite: "Test"), defaults: d)
            defaults = d; profiles = l; accounts = a
            var device: () -> Bool = { false }
            answers = SharedAnswers(accounts: a, defaults: d, hasMac: { builtIn || l.profiles.contains { !$0.url.isEmpty || $0.pairing != nil } }, deviceAnswers: { device() })
            device = { [unowned self] in self.device }
            var h = simple ? AccountsHost(withoutRoundhouse: answers, profiles: l, macConfig: { .fromDefaults(sessionKey: "k", defaultURL: builtIn ? "http://built:8788" : nil, defaults: d) },
                                 deviceTrouble: { [unowned self] in self.device ? nil : "no" }, serves: { "It answers. \($0.rawValue)" })
                : AccountsHost(answers: answers, profiles: l, link: link, macConfig: { .fromDefaults(sessionKey: "k", defaultURL: builtIn ? "http://built:8788" : nil, defaults: d) },
                                 deviceTrouble: { [unowned self] in self.device ? nil : "no" }, serves: { "It answers. \($0.rawValue)" })
            h.builtInMac = builtIn; h.onMac = false; h.forgot = { [unowned self] in forgotten.append($0.name) }
            page = AccountsModel(h, transport: net)
        }
        func front() { AIConnect.defaults = defaults; AIConnect.keyStore = key; AIConnect.sharedKey = nil; AIConnect.server = nil; accounts.reload(); answers.start() }
    }
    private func app(_ name: String, mac: String? = nil, builtIn: Bool = false, simple: Bool = false, device: Bool = false) -> App {
        let s = "accounts-page-\(UUID().uuidString)"; suites.append(s)
        let a = App(name, s, shared, net, mac: mac, builtIn: builtIn, simple: simple)
        a.device = device; apps.append(a); a.front()
        return a
    }
    /// Until no page is still asking: a slow machine needs more than the first 30 ms (at most 5 s).
    private func settle() async {
        for _ in 0..<50 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 30_000_000)
        for _ in 0..<500 where apps.contains(where: { $0.page.health == .asking }) { try? await Task.sleep(nanoseconds: 10_000_000) }
    }

    /// What the device would not keep or take out is said, and "Try again" does the same thing once more.
    func testWhatTheDeviceRefusesIsSaidAndTriedAgain() async throws {
        let store = Refuses(), s = "accounts-page-\(UUID().uuidString)"; suites.append(s)
        let a = App("One", s, store, net, mac: nil, builtIn: false, simple: false); apps.append(a); a.front()
        for e in [AccountsError.locked, .busy] {
            store.error = e; await a.page.connect(address: "http://192.168.1.20:1234", password: ""); XCTAssertEqual(a.page.problem, .notSaved(e)); XCTAssertEqual(a.page.problem?.step, .tryAgain); XCTAssertNil(a.page.who)
        }
        store.error = nil; a.page.tryAgain(); for _ in 0..<300 where a.page.who == nil || a.page.working { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(a.page.who, .server); XCTAssertNil(a.page.problem); await settle()
        store.error = .keychain(-50); a.page.forgetServer()
        XCTAssertEqual(a.page.problem, .notRemoved(.keychain(-50))); XCTAssertEqual(a.page.who, .server, "it is still there"); XCTAssertTrue(a.page.trouble?.contains("remove it") == true); XCTAssertFalse(a.page.trouble?.contains("50") == true)
        store.error = .busy; a.page.forgetServer(); store.error = nil; a.page.tryAgain(); XCTAssertNil(a.page.who); XCTAssertNil(a.page.problem); await settle()
    }

    func testAMacThatAlwaysAnsweredIsSaidToAnswerAndNothingElseIsAsked() async {
        let a = app("One", mac: "http://desk:8788")
        a.page.check(); await settle()
        XCTAssertEqual(a.page.who, .mac); XCTAssertEqual(a.page.title, "Claude on your Mac answers here"); XCTAssertEqual(a.page.health, .answers)
        XCTAssertEqual(a.page.order.main.first, .mac); XCTAssertEqual(a.page.order.other, [.key], "a key comes last")
        XCTAssertEqual(a.accounts.sharedAnswerer, .mac)
        net.down = true; a.page.check(); await settle()
        XCTAssertEqual(a.page.title, "\(a.page.host.onMac ? "Your other Mac" : "Your Mac") does not answer right now")
        guard case .silent(let w) = a.page.health else { return XCTFail() }
        XCTAssertTrue(w.hasPrefix("Nothing is lost"))
        let b = app("Dev", builtIn: true)   // the address built into a build: it answers, and it is named as what it is
        XCTAssertEqual(b.page.who, .mac); XCTAssertEqual(b.page.contents, ["Your Mac, built into this version of the app. It is not shared."])
        b.page.forget(b.profiles.active); XCTAssertEqual(b.page.who, .mac)
    }

    func testTheMacIsOfferedFirstAndAKeyLast() {
        let a = app("One", device: true)
        XCTAssertNil(a.page.who); XCTAssertEqual(a.page.title, "Who should answer you?"); XCTAssertEqual(a.page.order.main, [.mac, .server, .device]); XCTAssertEqual(a.page.order.other, [.key])
        XCTAssertTrue(a.page.line(.mac).contains("Nothing extra to pay when you have a paid Claude plan"), "what it costs, before it is picked")
        a.page.tap(.device)
        XCTAssertEqual(a.page.who, .device); XCTAssertEqual(a.defaults.string(forKey: "aiModel"), BridgeConfig.onDeviceModel)
        XCTAssertEqual(app("Two").page.order.main, [.mac, .server], "a device without an AI of its own never offers one")
    }

    func testTheCompanyIsNamedAsThePersonKnowsIt() throws {
        let a = app("One", mac: "http://desk:8788")
        XCTAssertTrue(a.page.line(.mac).contains("Nothing extra to pay: it uses your own Claude plan"))
        for (p, name) in [(AIProvider.openai, "ChatGPT (OpenAI)"), (.anthropic, "Claude (Anthropic)"), (.google, "Gemini (Google)"), (.openrouter, "OpenRouter")] {
            try AIConnect.save(p, key: "sk-made-up", model: "m")
            XCTAssertEqual(a.page.title, "\(name) answers here"); XCTAssertTrue(a.page.line(.key).hasPrefix("Your \(name) key is here."))
        }
    }

    /// Where the app asks no AI at all (an iPhone) the page speaks of the others.
    func testAnAppThatUsesNoAISaysWhereItAnswers() {
        let a = app("One", mac: "http://desk:8788")
        var h = a.page.host; h.usesAI = false
        XCTAssertEqual(AccountsModel(h, transport: net).title, "Claude on your Mac answers in your other apps")
    }

    func testAnAIServerIsChosenOnceForAllAndIsNeverAMac() async {
        let one = app("One", mac: "http://desk:8788")
        await one.page.connect(address: "192.168.1.20", password: ""); await settle()
        XCTAssertEqual(one.page.who, .server); XCTAssertEqual(one.page.title, "LM Studio on your computer answers here"); XCTAssertNil(one.page.trouble)
        XCTAssertEqual(one.accounts.server?.address, "http://192.168.1.20:1234"); XCTAssertEqual(one.accounts.server?.model, "small-model", "never the one for embedding")
        XCTAssertEqual(one.page.macs.map(\.url), ["http://desk:8788"])
        let two = app("Two", mac: "http://office:8788")
        XCTAssertTrue(two.accounts.answersDifferently, "an app that already had its Mac keeps it at the first meeting"); XCTAssertEqual(two.page.who, .mac)
        two.page.setDifferent(false)
        XCTAssertEqual(two.page.who, .server)
        XCTAssertEqual(app("Three").page.who, .server, "a new app has it at once")
        // only here
        two.front(); two.page.setDifferent(true); two.page.tap(.mac)
        XCTAssertEqual(two.page.who, .mac); XCTAssertEqual(two.accounts.sharedAnswerer, .server)
        two.page.setDifferent(false); two.page.tap(.mac)
        one.front(); XCTAssertEqual(one.page.who, .mac, "chosen in one app, so in the others")
        one.page.pickModel("big-model"); one.page.tap(.server); one.page.forgetServer()
        XCTAssertEqual(one.page.who, .mac, "without the server the Mac goes on")
        await one.page.connect(address: "http://half:1234", password: "")
        XCTAssertEqual(one.accounts.server?.model, "talks", "a model that refuses a test question is passed over")
    }

    func testTheServerGetsNoneOfTheBridgesHeadersAndNoRelay() throws {
        let u = URL(string: "http://192.168.1.20:1234")!
        AIConnect.defaults = UserDefaults(suiteName: "accounts-page-h")!; suites.append("accounts-page-h")
        AIConnect.server = .init(provider: OwnServer.provider(u), password: "pw-made-up", model: "small-model"); AIConnect.useServer()
        var base = BridgeConfig(baseURL: URL(string: "http://desk:8788")!, token: "mac-token", sessionKey: "song"); base.appId = "x"
        let c = try XCTUnwrap(AIConnect.config(base)), r = BridgeClient(config: c).request("POST", "/v1/chat/completions", body: Data())
        XCTAssertEqual(r.url?.absoluteString, "http://192.168.1.20:1234/v1/chat/completions"); XCTAssertEqual(c.model, "small-model")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer pw-made-up")
        XCTAssertEqual((r.allHTTPHeaderFields ?? [:]).keys.filter { $0.lowercased().hasPrefix("x-") }, [])
        XCTAssertTrue(AIConnect.consented(try XCTUnwrap(AIConnect.connected)), "it is their own computer: no company to agree to")
        AIConnect.setInUse(false); XCTAssertNil(AIConnect.config(base))
    }

    func testWhatIsTypedIsTakenForWhatItIs() async {
        let a = app("One")
        a.page.tap(.mac); XCTAssertEqual(a.page.settingUp, .mac)
        await a.page.connect(address: "http://192.168.1.20:1234/v1/", password: "")
        XCTAssertEqual(a.page.who, .server, "an AI server typed as a Mac"); XCTAssertEqual(a.page.macs.count, 0)
        await a.page.connect(address: "http://desk:8788", password: "t")
        XCTAssertEqual(a.page.who, .mac, "a Mac typed as an AI server"); XCTAssertEqual(a.profiles.active.token, "t"); XCTAssertEqual(a.profiles.profiles.count, 1, "the empty entry is gone")
        for (typed, say) in [("", "Type the address"), ("http://ai.example.com:1234", "https://"), ("nobody.local", "Nothing answers at nobody.local"), ("http://locked:1234", "password"), ("http://empty:1234", "no model that can talk"), ("http://mute:1234", "none of its models answered")] {
            await a.page.connect(address: typed, password: "")
            XCTAssertTrue(a.page.trouble?.contains(say) == true, "\(typed): \(a.page.trouble ?? "nothing said")")
            XCTAssertEqual(a.page.who, .mac)
        }
        XCTAssertTrue(a.page.asksPassword, "the box for the password opened by itself")
        a.page.adding = true
        await a.page.connect(address: "nobody.local", password: "")
        XCTAssertTrue(a.page.trouble?.contains("Is Roundhouse running on that Mac") == true, "a Mac is asked for in a Mac's words")
        a.page.adding = false
        XCTAssertNil(a.page.trouble)
        XCTAssertEqual(OwnServer.addresses("https://ai.example.com/v1").map(\.absoluteString), ["https://ai.example.com"])
    }

    func testAShopBuildHasOneBoxForAComputer() async {
        let a = app("Shop", mac: "http://192.168.1.20:1234", simple: true)   // typed before this version
        XCTAssertEqual(a.page.who, .mac); XCTAssertEqual(a.page.title, "The AI on your computer answers here"); XCTAssertEqual(a.page.order.main, [.server])
        await a.page.connect(address: "192.168.1.20", password: "")
        XCTAssertEqual(a.page.who, .server); XCTAssertEqual(a.page.macs, []); XCTAssertEqual(a.forgotten.count, 1)
    }

    func testAKeyIsTheSharedOneAndLeavesEverywhere() throws {
        let one = app("One", mac: "http://desk:8788")
        try AIConnect.save(.openai, key: "sk-made-up-1", model: "m1")
        XCTAssertEqual(one.page.who, .key); XCTAssertNil(one.key.get(), "it is kept in the shared place alone")
        let two = app("Two")
        XCTAssertEqual(two.page.who, .key); XCTAssertEqual(AIConnect.saved, .openai); XCTAssertNil(AIConnect.model)
        XCTAssertEqual(two.page.afterwards(without: .key), ""); one.front(); XCTAssertEqual(one.page.afterwards(without: .key), " Your Mac answers then."); two.front()
        XCTAssertFalse(AIConnect.consented(.openai), "each app asks once before it sends")
        try AIConnect.save(.anthropic, key: "sk-made-up-2", model: "m2")
        one.front()
        XCTAssertEqual(AIConnect.saved, .anthropic); XCTAssertNil(AIConnect.model, "the other company's model is not kept")
        two.front(); two.page.removeKey(); XCTAssertNil(two.page.who)
        one.front(); XCTAssertEqual(one.page.who, .mac); XCTAssertNil(AIConnect.saved)
        for a in [one, two] { XCTAssertFalse("\(a.defaults.dictionaryRepresentation())".contains("made-up")) }
    }

    /// A new address for the Mac that is here: one entry stays, with its pairing, its name and its road. Another Mac is one more.
    func testANewAddressForTheSameMacIsNoSecondMac() async throws {
        let a = app("One", mac: "http://desk:8788"), id = a.profiles.activeID
        try a.link.adopt(PhoneLink.Stored(relay: "https://relay.invalid", channel: PhoneRelay.Channel(key: Data(repeating: 1, count: 32), toPhone: "p", toBridge: "b", pid: "pid"),
                                          code: "AB12-CD34", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date()))
        a.profiles.capture(); a.profiles.rename(id, to: "Studio Mac"); a.profiles.setRoad(.auto)
        a.page.adding = true
        await a.page.connect(address: "http://office:8788", password: "", mac: true)
        XCTAssertEqual(a.page.sameName, "Studio Mac"); XCTAssertEqual(a.profiles.profiles.count, 1, "nothing is made before the answer")
        a.page.typedAnew(); XCTAssertNil(a.page.sameName, "another address is typed: the question is over")
        await a.page.connect(address: "http://office:8788", password: "", mac: true); a.page.answerSame(true); await settle()
        XCTAssertNil(a.page.sameName); XCTAssertTrue(a.page.movedNow); XCTAssertFalse(a.page.adding); XCTAssertEqual(a.profiles.profiles.map(\.url), ["http://office:8788"])
        XCTAssertEqual(a.profiles.activeID, id); XCTAssertNotNil(a.profiles.active.pairing); XCTAssertEqual(a.profiles.active.name, "Studio Mac"); XCTAssertEqual(a.profiles.liveMode, .auto)
        a.page.adding = true
        await a.page.connect(address: "http://desk:8788", password: "", mac: true); a.page.answerSame(false); await settle()
        XCTAssertEqual(a.profiles.profiles.count, 2); XCTAssertEqual(a.profiles.active.url, "http://desk:8788"); XCTAssertNil(a.profiles.active.pairing)
    }

    /// The page closed with the camera open, and the app closed with it open: no empty entry stays.
    func testAScanThatIsCutOffLeavesNoEmptyMac() async {
        let a = app("One", mac: "http://desk:8788"), live = a.profiles.activeID
        a.page.scanStarts(); a.page.pageClosed()
        XCTAssertEqual(a.profiles.profiles.map(\.id), [live]); XCTAssertEqual(a.profiles.activeID, live)
        a.page.scanStarts(); XCTAssertEqual(a.profiles.profiles.count, 2)
        let next = AccountsModel(a.page.host, transport: net)   // the app starts anew
        XCTAssertEqual(a.profiles.profiles.count, 2, "a page that is only made changes nothing: another one may be scanning"); next.pageOpened()
        XCTAssertEqual(a.profiles.profiles.map(\.id), [live]); XCTAssertEqual(a.profiles.activeID, live); XCTAssertEqual(next.who, .mac)
        next.pageOpened(); next.pageClosed(); XCTAssertEqual(a.profiles.profiles.map(\.id), [live])
    }

    /// No green tick before the Mac has answered, and what the code gives is said to somebody who typed an address.
    func testNothingIsSaidToAnswerBeforeItDid() async {
        let a = app("One"); await a.page.connect(address: "http://desk:8788", password: "", mac: true)
        XCTAssertTrue(a.page.notYetKnown); XCTAssertTrue(a.page.title.hasPrefix("Asking "), a.page.title); await settle()
        XCTAssertFalse(a.page.notYetKnown); XCTAssertTrue(a.page.fresh); XCTAssertTrue(a.page.couldPair); XCTAssertTrue(AccountsModel.pairingGives.contains("away from home"))
        var h = a.page.host; h.onMac = true; XCTAssertFalse(AccountsModel(h, transport: net).couldPair, "a Mac scans nothing")
        XCTAssertFalse(app("Shop", mac: "http://desk:8788", simple: true).page.couldPair)
    }

    func testAScanThatIsGivenUpAndAForgottenMac() async {
        let a = app("One", mac: "http://desk:8788"), live = a.profiles.activeID
        a.page.scanStarts(); XCTAssertNotEqual(a.profiles.activeID, live)
        a.page.scanEnded()
        XCTAssertEqual(a.profiles.activeID, live, "looking at the camera costs nobody their Mac"); XCTAssertEqual(a.profiles.profiles.count, 1); XCTAssertEqual(a.page.who, .mac)
        a.page.forget(a.profiles.active)
        XCTAssertNil(a.page.who); XCTAssertEqual(a.page.macs, []); XCTAssertEqual(a.page.contents, []); XCTAssertEqual(a.forgotten.count, 1)
    }

    func testSignOutOfEverything() async {
        let a = app("One", mac: "http://desk:8788")
        await a.page.connect(address: "192.168.1.20", password: "")
        XCTAssertEqual(a.page.contents.count, 2)
        a.page.signOutEverything()
        XCTAssertNil(a.page.who); XCTAssertEqual(a.page.contents, []); XCTAssertNil(a.accounts.server); XCTAssertNil(a.accounts.answerer)
    }
}

private final class Lists: BridgeProfileStore {
    var saved: BridgeProfileList?
    func load() -> BridgeProfileList? { saved }
    func save(_ l: BridgeProfileList) throws { saved = l }
}

/// The network at home: a Mac's bridge on port 8788, an LM Studio at 192.168.1.20:1234, one that wants a password, one with
/// no model. Everything else does not answer.
private final class Desk: ChatTransport, @unchecked Sendable {
    var down = false
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let u = req.url!, at = "\(u.host ?? ""):\(u.port ?? 80)"
        func models(_ ids: [String]) -> (Int, String) { (200, #"{"data":[\#(ids.map { #"{"id":"\#($0)"}"# }.joined(separator: ","))]}"#) }
        var a: (Int, String)
        if u.path.hasSuffix("/chat/completions") {
            let body = String(decoding: req.httpBody ?? Data(), as: UTF8.self)
            if at == "mute:1234" || body.contains("refuses") { a = (400, #"{"error":{"message":"does not support chat"}}"#) }
            else { a = (200, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}") }
            return (a.0, AsyncThrowingStream { $0.yield(a.1); $0.yield(""); $0.yield("data: [DONE]"); $0.yield(""); $0.finish() })
        }
        switch at {
        case _ where down: throw URLError(.cannotConnectToHost)
        case "desk:8788", "office:8788", "built:8788": a = models(["claude-code-sonnet", "claude-code-opus"])
        case "192.168.1.20:1234": a = models(["text-embed-1", "small-model", "big-model"].sorted())
        case "locked:1234": a = (401, "{}")
        case "empty:1234": a = models(["nomic-embed-text"])
        case "mute:1234": a = models(["m1"])
        case "half:1234": a = models(["refuses", "talks"].reversed())
        default: throw URLError(.cannotConnectToHost)
        }
        return (a.0, AsyncThrowingStream { $0.yield(a.1); $0.finish() })
    }
}

/// A device that keeps or removes nothing while `error` is set.
final class Refuses: AccountsStore, @unchecked Sendable {
    var error: AccountsError?, odd = false
    struct Odd: Error {}
    private let inner = MemoryAccountsStore()
    func read(_ s: AccountSlot) throws -> Data? { try inner.read(s) }
    func write(_ s: AccountSlot, _ d: Data) throws { if odd { throw Odd() }; if let error { throw error }; try inner.write(s, d) }
    func remove(_ s: AccountSlot) throws { if odd { throw Odd() }; if let error { throw error }; try inner.remove(s) }
}
