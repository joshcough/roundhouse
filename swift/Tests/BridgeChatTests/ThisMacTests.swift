import XCTest
@testable import Accounts
@testable import BridgeChat

/// An app on a Mac and the Roundhouse on that same Mac: found by itself, one click, never by a code. Everything is made up; no port is asked.
@MainActor
final class ThisMacTests: XCTestCase {
    private var net: Here!, suites: [String] = [], link: PhoneLink!, profiles: BridgeProfiles!

    override func setUp() { net = Here() }
    override func tearDown() {
        for s in suites { UserDefaults().removePersistentDomain(forName: s) }
        AIConnect.sharedKey = nil; AIConnect.server = nil; AIConnect.picked = nil; AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore()
    }

    private func page(mac: String? = nil, onMac: Bool = true, simple: Bool = false) -> AccountsModel {
        let suite = "this-mac-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; suites.append(suite)
        if let mac { d.set(mac, forKey: "bridgeURL") }
        AIConnect.defaults = d; AIConnect.keyStore = MemoryAIKeyStore()
        link = PhoneLink(store: MemoryPhoneLinkStore(nil))
        let l = BridgeProfiles(store: NoLists(), defaults: d, link: link); profiles = l
        let answers = SharedAnswers(accounts: Accounts(store: MemoryAccountsStore(), words: AppWords(app: "One", suite: "Test"), defaults: d), defaults: d,
                                    hasMac: { l.profiles.contains { !$0.url.isEmpty } }, deviceAnswers: { false })
        answers.start()
        let config: () -> BridgeConfig = { .fromDefaults(sessionKey: "k", defaults: d) }
        var h = simple ? AccountsHost(withoutRoundhouse: answers, profiles: l, macConfig: config, deviceTrouble: { "no" }, serves: { _ in "It answers." })
            : AccountsHost(answers: answers, profiles: l, link: link, macConfig: config, deviceTrouble: { "no" }, serves: { _ in "It answers." })
        h.onMac = onMac
        return AccountsModel(h, transport: net)
    }
    private func settle(_ p: AccountsModel) async { for _ in 0..<500 where p.health == .asking { try? await Task.sleep(nanoseconds: 10_000_000) } }

    func testItIsFoundAndOneClickConnects() async {
        let p = page()
        XCTAssertFalse(p.offersThisMac, "nothing is offered before it was seen")
        await p.lookHere()
        XCTAssertEqual(net.asked, ["127.0.0.1:8788/health"], "its health, and nothing else"); XCTAssertTrue(p.offersThisMac)
        XCTAssertEqual(p.name(.mac), "Claude on this Mac"); XCTAssertTrue(p.line(.mac).hasPrefix("It is ready."))
        await p.useThisMac(); await settle(p)
        XCTAssertEqual(p.who, .mac); XCTAssertEqual(p.macs.map(\.url), ["http://127.0.0.1:8788"]); XCTAssertEqual(p.macs.map(\.name), ["This Mac"])
        XCTAssertEqual(p.title, "Claude on this Mac answers here"); XCTAssertEqual(p.health, .answers); XCTAssertTrue(p.fresh); XCTAssertNil(p.trouble)
        XCTAssertFalse(p.wantsThisMac, "it is connected: it is not looked for any more")
        // it stops: what to do, not where it was looked for
        net.runs = false; p.check(); await settle(p)
        XCTAssertEqual(p.title, "Claude on this Mac does not answer right now")
        guard case .silent(let w) = p.health else { return XCTFail() }
        XCTAssertTrue(w.contains("paste them in Claude Code on this Mac"), w); XCTAssertFalse(w.contains("127."))
    }

    func testATapOnTheChoiceIsTheSameClick() async {
        let p = page(); await p.lookHere()
        p.tap(.mac)
        for _ in 0..<300 where p.who != .mac { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(p.who, .mac); XCTAssertNil(p.settingUp)
    }

    func testNotThereSaysWhatToDoAndIsSeenWhenItStarts() async {
        net.runs = false
        let p = page(); await p.lookHere()
        XCTAssertEqual(p.here, .absent); XCTAssertFalse(p.offersThisMac); XCTAssertTrue(p.line(.mac).contains("Roundhouse, our free program"))
        p.tap(.mac); XCTAssertEqual(p.settingUp, .mac, "its steps open")
        await p.useThisMac(); XCTAssertEqual(p.trouble, SetUpError.thisMacSilent.words); XCTAssertNil(p.who)
        let r = RoundhouseSetUp.standard(), say = r.wordsForClaude("One", nil); XCTAssertFalse(say.contains("--port"), "a new install takes the right one by itself"); XCTAssertTrue(say.contains(r.page.absoluteString)); XCTAssertTrue(say.contains("ask me before you change anything"))
        await p.lookHere(again: true); XCTAssertTrue(p.lookedInVain); XCTAssertFalse(p.lookingAgain)
        net.runs = true; await p.lookHere(); XCTAssertTrue(p.offersThisMac)
        net.models = #"{"data":[]}"#; await p.useThisMac(); XCTAssertEqual(p.trouble, r.noClaude); XCTAssertNil(p.who)
        // set up without Claude for apps: it says so, no "It is ready", and the words for Claude ask for it
        XCTAssertTrue(p.claudeIsOff); XCTAssertFalse(p.line(.mac).contains("It is ready")); XCTAssertTrue(r.noClaude.contains("does not let Claude answer apps")); XCTAssertTrue(say.contains("Let it answer my apps"))
        // something else on that port is no Roundhouse
        net.other = true; await p.lookHere(); XCTAssertEqual(p.here, .unknown)
        net.other = false; net.models = #"{"data":[{"id":"claude-code-sonnet"}]}"#; await p.lookHere(); await p.useThisMac(); XCTAssertEqual(p.who, .mac); XCTAssertFalse(p.claudeIsOff)
    }

    func testItWaitsTwoSecondsAtMost() async {
        net.hangs = true
        let start = Date(), found = await ThisMac.look(net)
        XCTAssertEqual(found, .nothing); XCTAssertLessThan(Date().timeIntervalSince(start), ThisMac.limit + 1.5)
    }

    func testOnlyItsOwnPortIsEverLookedAt() async {
        XCTAssertEqual(ThisMac.port, 8788); XCTAssertEqual(ThisMac.address.absoluteString, "http://127.0.0.1:8788")
        for up in [true, false] {
            net.runs = up
            let p = page(); await p.lookHere(); await p.lookHere(again: true); await p.useThisMac(); p.check(); await settle(p)
        }
        XCTAssertFalse(net.asked.isEmpty); XCTAssertEqual(Set(net.asked.map { $0.split(separator: "/")[0] }), ["127.0.0.1:8788"])
        XCTAssertTrue(ThisMac.isIt("localhost:8788/")); XCTAssertFalse(ThisMac.isIt("http://127.0.0.1:8787")); XCTAssertFalse(ThisMac.isIt("http://192.168.1.20:8788"))
    }

    func testAPasswordIsAskedForAndKept() async {
        net.password = "made-up"
        let p = page(); await p.lookHere(); await p.useThisMac()
        XCTAssertNil(p.who); XCTAssertTrue(p.asksPassword); XCTAssertEqual(p.problem, .wantsPassword(whose: .thisMac)); XCTAssertEqual(p.trouble, "Type the password of Roundhouse to connect. It is not the one you log in to the Mac with. You don't know it? Ask Claude Code on this Mac: \u{201C}What is the password of Roundhouse?\u{201D}")
        await p.useThisMac(password: "made-up"); XCTAssertEqual(p.who, .mac); XCTAssertEqual(profiles.active.token, "made-up")
        profiles.addDirect(name: "Office", url: "http://office:8788"); await p.lookHere()
        await p.useThisMac(); XCTAssertTrue(p.liveIsThisMac); XCTAssertEqual(profiles.active.token, "made-up", "a second click does not lose it"); XCTAssertNil(p.trouble)
    }

    func testATypedAddressThatDoesNotAnswerSpeaksOfRoundhouse() async {
        let p = page(); await p.lookHere(); XCTAssertTrue(p.thisMacCard)
        for (typed, say) in [("hello", "An address looks like http://"), ("127.0.0.1:9999", "on this Mac. Ask Claude Code"), ("192.168.1.250:8788", "same Wi-Fi as this one")] {
            await p.connect(address: typed, password: "", mac: true)
            XCTAssertTrue(p.trouble?.contains(say) == true, p.trouble ?? "nothing said"); XCTAssertFalse(p.trouble?.contains("server") == true)
        }
        p.typedAnew(); XCTAssertNil(p.trouble)
    }

    func testAnotherMacThatIsSilentIsNoDeadEnd() async {
        let p = page(mac: "http://office:8788"); p.check(); await settle(p); await p.lookHere()
        XCTAssertTrue(p.isSilent); XCTAssertTrue(p.offersThisMac); XCTAssertEqual(p.name(.mac), "Claude on my Mac")
        await p.useThisMac(); XCTAssertTrue(p.liveIsThisMac); XCTAssertEqual(p.macs.count, 2, "the other one stays in the list")
    }

    func testAnIPadAndAShopBuildLookForNothing() async {
        for p in [page(onMac: false), page(simple: true)] {
            await p.lookHere(); XCTAssertFalse(p.wantsThisMac); XCTAssertFalse(p.offersThisMac)
        }
        XCTAssertEqual(net.asked, [])
        let p = page(onMac: false)
        XCTAssertEqual(p.name(.mac), "Claude on my Mac"); XCTAssertTrue(p.line(.mac).contains("It needs Claude Code and Roundhouse"))
        await p.connect(address: "http://127.0.0.1:8788", password: ""); await settle(p); XCTAssertEqual(p.title, "Claude on your Mac answers here")
    }

    func testSomethingUnknownWhereRoundhouseShouldBe() async {
        // an old Roundhouse, or another program: it is said as it is, and Claude can put it right
        net.other = true
        let p = page(), r = RoundhouseSetUp.standard(); await p.lookHere()
        XCTAssertEqual(p.here, .unknown); XCTAssertFalse(p.offersThisMac); XCTAssertFalse(p.line(.mac).contains("not running"))
        p.tap(.mac); XCTAssertEqual(p.settingUp, .mac); XCTAssertTrue(r.unknown.contains("too old for this app")); XCTAssertTrue(r.wordsForClaude("One", nil).contains("update it, start it"))
        // it looks right, and then does not answer as this app knows it
        net.other = false; net.status = 404; await p.lookHere(); await p.useThisMac()
        XCTAssertEqual(p.problem, .thisMacUnknown(r.unknown)); XCTAssertNil(p.who)
        net.status = 200; await p.useThisMac(); XCTAssertEqual(p.who, .mac)
        net.status = 404; p.check(); await settle(p)
        guard case .silent(let w) = p.health else { return XCTFail() }
        XCTAssertEqual(w, r.unknown); XCTAssertEqual(p.silence, .thisMacUnknown(r.unknown))
    }

    func testRoundhouseThatStoppedJustThenKeepsItsCardOpen() async {
        let p = page(); await p.lookHere(); net.runs = false; await p.useThisMac(); await p.lookHere()
        XCTAssertEqual(p.problem, .thisMacSilent); XCTAssertEqual(p.here, .absent); XCTAssertEqual(p.settingUp, .mac, "the words and Look again stand together")
        net.runs = true; await p.lookHere(); XCTAssertTrue(p.offersThisMac); await p.useThisMac(); XCTAssertEqual(p.who, .mac); XCTAssertNil(p.problem)
    }

    func testAFaultIsAFaultAndTheButtonTriesAgain() async {
        let p = page(); await p.lookHere(); net.status = 500; await p.useThisMac()
        XCTAssertEqual(p.problem, .macBroken(simple: false, thisMac: true)); XCTAssertFalse(p.line(.mac).contains("It is ready"))
        net.status = 200; await p.useThisMac(); XCTAssertEqual(p.who, .mac); XCTAssertNil(p.problem)
    }

    func testRoundhousesAddressInTheBoxForAnAIServer() async {
        let p = page(); await p.lookHere(); net.status = 404
        p.tap(.server); await p.connect(address: "127.0.0.1:8788", password: ""); XCTAssertEqual(p.problem, .noServerThere, "no words about a button that is not there")
        await p.useThisMac(); XCTAssertEqual(p.problem?.kind, .thisMacUnknown, "the click on Use this Mac speaks of Roundhouse")
    }

    func testClaudeForAppsSwitchedOffLaterIsNoticed() async {
        let p = page(); await p.lookHere(); await p.useThisMac(); await settle(p); XCTAssertEqual(p.health, .answers)
        net.models = #"{"data":[]}"#; p.check(); await settle(p)
        XCTAssertEqual(p.silence?.kind, .thisMacClaudeOff); XCTAssertTrue(p.isSilent); XCTAssertEqual(p.silence?.step, .copyWords)
    }

    func testAWrongPasswordIsCalledWrong() async {
        net.password = "made-up"
        let p = page(); await p.lookHere(); await p.useThisMac(); XCTAssertEqual(p.problem, .wantsPassword(whose: .thisMac))
        await p.useThisMac(password: "nonsense"); XCTAssertEqual(p.problem, .wrongPassword(whose: .thisMac)); XCTAssertNil(p.who)
        await p.connect(address: "127.0.0.1:8788", password: "", mac: true); XCTAssertEqual(p.problem, .wantsPassword(whose: .thisMac))
    }

    func testTheConnectedMacSaysOneSentenceAboutItsPassword() async {
        let p = page(); await p.lookHere(); await p.useThisMac(); await settle(p)
        net.password = "made-up"; p.check(); await settle(p)
        XCTAssertEqual(p.silence, .wantsPassword(whose: .thisMac)); XCTAssertFalse(p.refusedPassword)
        p.givePassword("nonsense"); await settle(p)
        XCTAssertEqual(p.silence, .wrongPassword(whose: .thisMac)); XCTAssertEqual(p.health, .silent(SetUpError.wrongPassword(whose: .thisMac).words)); XCTAssertTrue(p.refusedPassword)
        p.check(quiet: true); try? await Task.sleep(nanoseconds: 100_000_000); XCTAssertEqual(p.silence, .wrongPassword(whose: .thisMac), "the page's own look does not take it back")
        p.givePassword("made-up"); await settle(p); XCTAssertEqual(p.health, .answers); XCTAssertFalse(p.refusedPassword)
    }

    /// Somebody with only the Claude app: what Claude Code is, that a free plan is not enough, and where to get it.
    func testClaudeCodeIsExplainedAndLinked() {
        let r = RoundhouseSetUp.standard()
        for w in ["not the chat in the Claude app", "paid Claude plan", "not with the free one"] { XCTAssertTrue(r.claudeCode.contains(w), w) }
        XCTAssertEqual(r.getClaudeCode.absoluteString, "https://claude.com/product/claude-code"); XCTAssertTrue(r.getIt.contains("claude.com/product/claude-code"), "it is typed on the Mac")
        // on an iPad or iPhone the steps stand in order, and the words ask for the pairing too
        XCTAssertTrue(r.getIt.hasPrefix("1.")); XCTAssertTrue(r.giveWords.hasPrefix("2.")); XCTAssertTrue(r.pair.hasPrefix("3.")); XCTAssertTrue(r.pair.contains("\n4. Scan"))
        let here = r.wordsForClaude("One", nil), there = r.wordsForClaude("One", "iPad")
        XCTAssertFalse(here.contains("Pair a device")); XCTAssertTrue(there.contains("I use One on my iPad")); XCTAssertTrue(there.contains("Pair a device")); XCTAssertTrue(there.contains("ask me before you change anything"))
    }
}

private final class NoLists: BridgeProfileStore { func load() -> BridgeProfileList? { nil }; func save(_ l: BridgeProfileList) {} }

/// This Mac: a Roundhouse on its port, or another program, or nothing. It notes who was asked.
private final class Here: ChatTransport, @unchecked Sendable {
    var runs = true, status = 200, other = false, hangs = false, password: String?, models = #"{"data":[{"id":"claude-code-sonnet"}]}"#
    private let lock = NSLock()
    private var log: [String] = []
    var asked: [String] { lock.withLock { log } }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let u = req.url!
        lock.withLock { log.append("\(u.host ?? ""):\(u.port ?? 80)\(u.path)") }
        if hangs { try await Task.sleep(nanoseconds: 60_000_000_000) }
        guard runs, u.host == "127.0.0.1", u.port == 8788 else { throw URLError(.cannotConnectToHost) }
        func say(_ s: Int, _ t: String) -> (status: Int, lines: AsyncThrowingStream<String, Error>) { (s, AsyncThrowingStream { $0.yield(t); $0.finish() }) }
        if u.path == "/health" { return say(200, other ? #"{"ok":true}"# : #"{"ok":true,"commit":"abc","startedAt":"now","watcher":{}}"#) }
        if let password, req.value(forHTTPHeaderField: "Authorization") != "Bearer " + password { return say(401, "{}") }
        return say(status, status == 200 ? models : "{}")
    }
}
