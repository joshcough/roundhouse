import XCTest
import SwiftUI
@testable import BridgeChat

/// Every Connect test's own settings and key store: nothing touches the real UserDefaults or the Keychain.
@MainActor
enum ConnectFixture {
    nonisolated static let key = "sk-test-not-real"
    static var defaults = UserDefaults(suiteName: "connect-none")!
    static var store = MemoryAIKeyStore()
    private static var savedKeyStore: AIKeyStore?
    private static var savedDefaults: UserDefaults?
    private static var savedPayload = ""
    private static var savedDeviceWords = ""
    private static var savedAppKeys: AppKeyStore?

    /// A store-build config: no bridge address at all.
    nonisolated static var noBridge: BridgeConfig { BridgeConfig(baseURL: URL(string: "https://\(BridgeConfig.noBridgeHost)/")!, sessionKey: "k") }
    nonisolated static var bridge: BridgeConfig { BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, token: "bridge-token", sessionKey: "k") }

    static func begin() {
        savedKeyStore = AIConnect.keyStore; savedDefaults = AIConnect.defaults; savedPayload = AIConnect.payloadWords
        savedDeviceWords = AIConnect.thisDeviceWords
        savedAppKeys = BridgeAppKey.store
        defaults = UserDefaults(suiteName: "connect-" + UUID().uuidString)!
        store = MemoryAIKeyStore()
        AIConnect.defaults = defaults
        AIConnect.keyStore = store
        BridgeAppKey.store = MemoryAppKeyStore()
    }
    static func end() {
        if let savedKeyStore { AIConnect.keyStore = savedKeyStore }
        if let savedDefaults { AIConnect.defaults = savedDefaults }
        if let savedAppKeys { BridgeAppKey.store = savedAppKeys }
        AIConnect.payloadWords = savedPayload
        AIConnect.thisDeviceWords = savedDeviceWords
        NativeRelay.shared.uninstall()
    }
    /// A key saved and in use, as a good Test leaves it.
    static func connect(_ p: AIProvider, model: String = "m1") {
        try! AIConnect.save(p, key: key, model: model)
    }
}

/// A host that offers Connect your AI, with an optional on-device model.
@MainActor
final class ConnectHost: ChatHost {
    var systemPrompt = "SYS"
    var appName = "Test App"
    var tools = [ToolSpec(name: "act", description: "d", schema: .object(["type": .string("object")]))]
    var results: [ToolResult] = []
    var ran: [ToolCall] = []
    var offers = true
    var words: String?
    var backend: LocalBackend?
    var single = false
    var defaultURL: String?
    func context() -> String { "fact: 1" }
    func run(_ call: ToolCall) async -> ToolResult { ran.append(call); return results.isEmpty ? .final("ok") : results.removeFirst() }
    var offersConnect: Bool { offers }
    var connectWords: String? { words }
    var localBackend: LocalBackend? { backend }
    var singleAI: Bool { single }
    var bridgeDefaultURL: String? { defaultURL }
    var only = false
    var onDeviceOnly: Bool { only }
    var server: (() -> Void)?
    var serverSettings: (() -> Void)? { server }
}

/// A transport that can fail like a network that is not there, per request.
final class NetTransport: ChatTransport, @unchecked Sendable {
    typealias Reply = (status: Int, lines: [String])
    private let lock = NSLock()
    private var _requests: [URLRequest] = []
    let script: (URLRequest) throws -> Reply
    init(_ script: @escaping (URLRequest) throws -> Reply) { self.script = script }
    var requests: [URLRequest] { lock.lock(); defer { lock.unlock() }; return _requests }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        lock.lock(); _requests.append(req); lock.unlock()
        let r = try script(req)
        return (r.status, AsyncThrowingStream { c in r.lines.forEach { c.yield($0) }; c.finish() })
    }
    func to(_ host: String) -> [URLRequest] { requests.filter { $0.url?.host == host } }
}

let companyHi = [content("Hi"), stopChunk, "data: [DONE]"]

@MainActor
final class ConnectTests: XCTestCase {
    let key = ConnectFixture.key
    override func setUp() async throws { ConnectFixture.begin() }
    override func tearDown() async throws { ConnectFixture.end() }

    private func session(_ host: ConnectHost, _ t: ChatTransport, dir: URL = tmpDir(), config: BridgeConfig = ConnectFixture.noBridge) -> ChatSession {
        ChatSession(host: host, sessionKey: "k", store: ChatStore(directory: dir, sessionKey: "k"), transport: t, config: { config })
    }
    private func everyValue(_ d: UserDefaults) -> String {
        d.dictionaryRepresentation().map { "\($0.key)=\($0.value)" }.joined(separator: "\n")
    }
    private func headerText(_ r: URLRequest) -> String {
        (r.allHTTPHeaderFields ?? [:]).map { "\($0.key): \($0.value)" }.joined(separator: "\n")
    }

    // MARK: AC4: storage

    /// Test saves the key in the key store only; the company, the model and the in-use flag in keys of their own; the
    /// bridge's keys (address, token, model) are never written.
    func testKeyLivesOnlyInTheKeyStore() async {
        let t = FakeTransport { req, _ in
            req.value(forHTTPHeaderField: "Authorization") == "Bearer \(ConnectFixture.key)"
                ? (200, [#"{"data":[{"id":"gpt-5"},{"id":"gpt-5-mini"}]}"#]) : (401, [#"{"error":{"message":"bad"}}"#])
        }
        let m = ConnectAIModel(transport: t)
        m.provider = .openai
        m.key = "  \(key)\n"
        await m.test()
        XCTAssertTrue(m.ok, m.status)
        XCTAssertEqual(m.status, "Works. Connected to OpenAI, using gpt-5-mini.")
        XCTAssertEqual(m.result, .works)
        XCTAssertEqual(m.connectedLine, "Connected to OpenAI")
        XCTAssertEqual(m.key, "", "never kept in the view once saved")
        XCTAssertEqual(ConnectFixture.store.get(), key)
        let d = ConnectFixture.defaults
        XCTAssertEqual(d.string(forKey: AIConnect.providerKey), "openai")
        XCTAssertEqual(d.string(forKey: AIConnect.modelKey), "gpt-5-mini")
        XCTAssertTrue(d.bool(forKey: AIConnect.inUseKey))
        XCTAssertEqual([AIConnect.providerKey, AIConnect.modelKey, AIConnect.inUseKey], ["aiConnectProvider", "aiConnectModel", "aiConnectInUse"])
        for k in ["bridgeURL", "bridgeToken", "aiModel"] { XCTAssertNil(d.object(forKey: k), k) }
        XCTAssertFalse(everyValue(d).contains(key), "the key is never in UserDefaults")
        XCTAssertEqual(AIConnect.connected?.id, "openai")
        // the real store is the app's own Keychain item, not synchronized, not the bridge token's
        let kc = KeychainAIKeyStore()
        XCTAssertTrue(kc.service.hasSuffix(".ai-connect"), kc.service)
        XCTAssertEqual(kc.account, "key")
    }

    /// A key the company refuses is never saved, and the company's own words (which may echo it) are not shown.
    func testARefusedKeyIsNotSaved() async {
        let t = FakeTransport { _, _ in (401, [#"{"error":{"message":"Incorrect API key provided: sk-te****real"}}"#]) }
        let m = ConnectAIModel(transport: t)
        m.provider = .openai
        m.key = key
        await m.test()
        XCTAssertFalse(m.ok)
        XCTAssertEqual(m.status, "OpenAI refused that key. Check it was pasted whole, or make a new one.")
        XCTAssertEqual(m.result, .failed)
        XCTAssertNil(m.connectedLine)
        XCTAssertFalse(m.status.contains("sk-"))
        XCTAssertNil(ConnectFixture.store.get())
        XCTAssertNil(AIConnect.connected)
        XCTAssertNil(ConnectFixture.defaults.string(forKey: AIConnect.providerKey))
    }

    /// Remove key: the first tap asks; Cancel keeps it; "Remove key" takes the key, the company and the flag away.
    func testRemoveKeyAsksFirst() {
        ConnectFixture.connect(.google)
        let m = ConnectAIModel()
        XCTAssertEqual(m.connected?.id, "google")
        m.askRemove()
        XCTAssertTrue(m.confirmingRemove)
        m.cancelRemove()
        XCTAssertFalse(m.confirmingRemove)
        XCTAssertEqual(ConnectFixture.store.get(), key)
        m.askRemove()
        m.remove()
        XCTAssertNil(ConnectFixture.store.get())
        XCTAssertNil(AIConnect.connected)
        XCTAssertNil(AIConnect.saved)
        for k in [AIConnect.providerKey, AIConnect.modelKey, AIConnect.inUseKey] { XCTAssertNil(ConnectFixture.defaults.object(forKey: k), k) }
        XCTAssertEqual(m.status, "Key removed from this device.")
        XCTAssertEqual(m.result, .removed)
        XCTAssertNil(m.connectedLine)
    }

    // MARK: AC4: the direct road

    /// A company request carries only the company's auth (no x-nr-*, no app key), and never goes through the relay,
    /// whether the app is on it or on the automatic road.
    func testProviderRequestsNeverTakeTheRelay() async throws {
        let relayed = RelayCount()
        for mode in [RoadMode.relay, .auto] {
            NativeRelay.shared.install(mode: { mode }, paired: { true }, via: { _ in relayed.add(); return nil })
            let t = FakeTransport { req, _ in
                req.url!.path.hasSuffix("/models") ? (200, [#"{"data":[{"id":"gpt-5-mini"}]}"#]) : (200, companyHi)
            }
            ConnectFixture.connect(.openai, model: "gpt-5-mini")
            AIConnect.consent(.openai)
            let c = BridgeClient(config: AIConnect.config(ConnectFixture.bridge)!, transport: t)
            BridgeAppKey.store.set("app-key-secret", for: BridgeAppKey.account(c.config.baseURL))
            _ = try await c.models()
            for try await _ in c.stream(body: c.body(system: "S", messages: [], tools: []), job: "j") {}
            let host = ConnectHost()
            let s = session(host, t, config: ConnectFixture.bridge)
            await s.send("hello").value
            XCTAssertEqual(s.messages.last?.text, "Hi")
            XCTAssertEqual(t.requests.count, 3, "\(mode)")
            for r in t.requests {
                XCTAssertEqual(r.url?.host, "api.openai.com")
                let h = headerText(r).lowercased()
                XCTAssertFalse(h.contains("x-nr"), h)
                XCTAssertFalse(h.contains("app-key"), h)
                XCTAssertFalse(h.contains("bridge-token"), h)
                XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer \(key)")
            }
        }
        XCTAssertEqual(relayed.n, 0, "never through the relay")
    }

    /// Everything else (status, inbox, the Worker chat, push) keeps the bridge settings: no request to the bridge carries the
    /// key, and a config read from the bridge's own keys has neither the key nor a company.
    func testBridgeClientsNeverCarryTheKey() async {
        ConnectFixture.connect(.openai, model: "gpt-5-mini")
        AIConnect.consent(.openai)
        let d = UserDefaults(suiteName: "bridge-" + UUID().uuidString)!
        d.set("https://h.example/claude", forKey: "bridgeURL")
        d.set("bridge-token", forKey: "bridgeToken")
        let fromDefaults = BridgeConfig.fromDefaults(sessionKey: "k", defaults: d)
        XCTAssertNil(fromDefaults.provider)
        XCTAssertEqual(fromDefaults.token, "bridge-token")
        let t = NetTransport { req in
            if req.url?.host == "api.openai.com" { return (200, companyHi) }
            if req.url!.path.hasSuffix("/v1/status") { return (200, [#"{"terminal":true,"terminalLive":true}"#]) }
            if req.url!.path.hasSuffix("/v1/terminal") { return (200, [#"{"ok":true,"id":1}"#]) }
            return (200, ["{}"])
        }
        let host = ConnectHost()
        let m = AIWindowModel(host: host, sessionKey: "app-a", config: { BridgeConfig.fromDefaults(sessionKey: "", defaults: d) },
                              transport: t, directory: tmpDir(), defaults: UserDefaults(suiteName: "w-" + UUID().uuidString)!)
        await m.monitor.tick()
        await m.monitor.pollInbox()
        _ = await m.terminal.send("to the worker")
        m.draft = "to the company"
        m.send()
        for _ in 0..<200 where m.ask.busy || t.to("api.openai.com").isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertFalse(t.to("h.example").isEmpty)
        XCTAssertEqual(t.to("api.openai.com").count, 1, "the Ask chat went to the company")
        for r in t.to("h.example") {
            XCTAssertFalse(headerText(r).contains(key), r.url!.path)
            XCTAssertFalse(String(data: r.httpBody ?? Data(), encoding: .utf8)!.contains(key))
        }
    }

    // MARK: F2: no marker for a company turn

    func testACompanyTurnLeavesNoPendingMarker() async {
        ConnectFixture.connect(.openai)
        AIConnect.consent(.openai)
        let dir = tmpDir()
        var pendingAtSend: PendingTurn?? = nil
        let t = FakeTransport { _, _ in
            pendingAtSend = .some(ChatStore(directory: dir, sessionKey: "k").pending)
            return (200, [content("par")])   // dropped: no [DONE]
        }
        let s = session(ConnectHost(), t, dir: dir)
        var back: [String] = []
        s.onUnsent = { back.append($0) }
        await s.send("question").value
        XCTAssertEqual(pendingAtSend, .some(nil), "no marker while the company streams")
        XCTAssertNil(ChatStore(directory: dir, sessionKey: "k").pending)
        XCTAssertFalse(s.hasPending)
        XCTAssertTrue(s.messages.last!.text.contains("The connection to OpenAI dropped"), s.messages.last!.text)
        XCTAssertEqual(back, ["question"])
        XCTAssertEqual(t.requests.count, 1, "no job read, no resume")
        await s.resumeIfPending().value
        XCTAssertEqual(t.requests.count, 1)
    }

    /// A company turn that failed outright: the company's words, the question back in the box.
    func testACompanyFailureSaysWhatHappened() async {
        ConnectFixture.connect(.anthropic)
        AIConnect.consent(.anthropic)
        let t = NetTransport { _ in throw URLError(.notConnectedToInternet) }
        let s = session(ConnectHost(), t)
        var back: [String] = []
        s.onUnsent = { back.append($0) }
        await s.send("question").value
        XCTAssertEqual(s.messages.last?.text, "Anthropic could not be reached. Check that this device is online, then try again.")
        XCTAssertEqual(back, ["question"])
        XCTAssertFalse(s.busy)
    }

    /// An old marker from a company turn is dropped, with no request; a bridge marker is still picked up as before.
    func testAnOldCompanyMarkerIsDroppedWithNoRequest() async {
        ConnectFixture.connect(.openai)
        let dir = tmpDir()
        let st = ChatStore(directory: dir, sessionKey: "k")
        st.messages = [ChatMessage(role: .user, text: "old question")]
        st.pending = PendingTurn(base: "b1", round: 0, body: .object([:]), provider: true)
        try! st.save()
        let t = FakeTransport { _, _ in (200, companyHi) }
        let s = session(ConnectHost(), t, dir: dir)
        var back: [String] = []
        s.onUnsent = { back.append($0) }
        XCTAssertTrue(s.hasPending)
        await s.resumeIfPending().value
        XCTAssertEqual(t.requests.count, 0)
        XCTAssertFalse(s.hasPending)
        XCTAssertNil(ChatStore(directory: dir, sessionKey: "k").pending)
        XCTAssertEqual(back, ["old question"])
        XCTAssertTrue(s.messages.last!.text.contains("Ask again"), s.messages.last!.text)
        // an old file without the field reads as a bridge marker
        let old = #"{"version":1,"messages":[],"pending":{"base":"b2","round":0,"body":{}}}"#
        try! Data(old.utf8).write(to: dir.appendingPathComponent("old.json"))
        XCTAssertEqual(ChatStore(directory: dir, sessionKey: "old").pending?.provider, false)
    }

    // MARK: consent

    func testConsentIsAskedOncePerCompany() async throws {
        ConnectFixture.connect(.openai)
        let t = FakeTransport { _, _ in (200, companyHi) }
        let s = session(ConnectHost(), t)
        var back: [String] = []
        s.onUnsent = { back.append($0) }
        await s.send("first").value
        XCTAssertEqual(s.consentAsk?.provider.id, "openai")
        XCTAssertEqual(s.messages.count, 0)
        XCTAssertEqual(t.requests.count, 0)
        s.answerConsent(false)
        XCTAssertNil(s.consentAsk)
        XCTAssertEqual(back, ["first"])
        await s.send("again").value
        XCTAssertNotNil(s.consentAsk)
        await s.answerConsent(true)?.value
        XCTAssertEqual(t.requests.count, 1)
        await s.send("third").value
        XCTAssertNil(s.consentAsk)
        XCTAssertEqual(t.requests.count, 2)
        // another company asks again
        ConnectFixture.connect(.google)
        await s.send("fourth").value
        XCTAssertEqual(s.consentAsk?.provider.id, "google")
        XCTAssertEqual(t.requests.count, 2)
    }

    // MARK: F3: the in-use flag

    /// Connected needs the key, the company and the in-use flag; picking this device clears only the flag (the key stays),
    /// and then nothing goes to the company.
    func testPickingThisDeviceAfterConnectingSendsNothingOut() async {
        ConnectFixture.connect(.openai)
        AIConnect.consent(.openai)
        let local = FakeLocal()
        let host = ConnectHost(); host.backend = local
        var c = ConnectFixture.noBridge; c.model = BridgeConfig.onDeviceModel
        let t = FakeTransport { _, _ in (200, companyHi) }
        let s = session(host, t, config: c)
        await s.send("one").value
        XCTAssertEqual(t.requests.count, 1, "a connected key wins over the on-device default")
        XCTAssertTrue(local.calls.isEmpty)

        let m = ConnectAIModel()
        m.useThisDevice()
        XCTAssertNil(AIConnect.connected)
        XCTAssertEqual(AIConnect.saved?.id, "openai", "the key is kept")
        XCTAssertEqual(ConnectFixture.store.get(), key)
        await s.send("two").value
        XCTAssertEqual(t.requests.count, 1, "nothing leaves")
        XCTAssertEqual(local.calls.count, 1)

        m.useKey()
        XCTAssertEqual(AIConnect.connected?.id, "openai")
        await s.send("three").value
        XCTAssertEqual(t.requests.count, 2)
    }

    func testConnectedNeedsKeyCompanyAndFlag() {
        XCTAssertNil(AIConnect.connected)
        ConnectFixture.connect(.openai)
        XCTAssertEqual(AIConnect.connected?.id, "openai")
        AIConnect.setInUse(false)
        XCTAssertNil(AIConnect.connected)
        XCTAssertNil(AIConnect.config(ConnectFixture.bridge))
        AIConnect.setInUse(true)
        try! ConnectFixture.store.remove()
        XCTAssertNil(AIConnect.connected, "no key, no connection")
        AIConnect.setInUse(true)
        XCTAssertFalse(ConnectFixture.defaults.bool(forKey: AIConnect.inUseKey), "nothing to use without a saved key")
    }

    /// A host that does not offer Connect never sends to a company, key or not.
    func testAHostThatDoesNotOfferConnectStaysOnTheBridge() async {
        ConnectFixture.connect(.openai)
        AIConnect.consent(.openai)
        let host = ConnectHost(); host.offers = false
        let t = FakeTransport { _, _ in (200, companyHi) }
        let s = session(host, t, config: ConnectFixture.bridge)
        await s.send("hi").value
        XCTAssertEqual(t.requests.map { $0.url!.host }, ["h.example"])
        XCTAssertFalse(headerText(t.requests[0]).contains(key))
    }

    // MARK: AC5: no key, no bridge

    func testNoKeyAndNoBridgeSaysHowToConnect() async {
        let t = FakeTransport { _, _ in (200, companyHi) }
        let s = session(ConnectHost(), t)
        var back: [String] = []
        s.onUnsent = { back.append($0) }
        await s.send("hello?").value
        XCTAssertEqual(s.messages.map(\.role), [.note])
        XCTAssertEqual(s.messages.last?.text, "Not sent. No AI is connected yet.")
        XCTAssertEqual(s.messages.last?.id, ChatSession.notSentNoteId)
        XCTAssertFalse(s.messages.last!.text.lowercased().contains("unreachable"))
        await s.send("hello again?").value
        XCTAssertEqual(s.messages.count, 1, "one note, never stacked")
        XCTAssertEqual(back, ["hello?", "hello again?"])
        XCTAssertEqual(t.requests.count, 0)
        XCTAssertFalse(s.busy)
    }

    func testTheHostsOwnConnectWords() async {
        let host = ConnectHost(); host.words = "Open Settings, then AI, to connect."
        let s = session(host, FakeTransport { _, _ in (200, companyHi) })
        await s.send("hello?").value
        XCTAssertEqual(s.messages.last?.text, "Not sent. Open Settings, then AI, to connect.")
    }

    /// A typed address that does not answer, with no key: the usual words plus the pointer.
    func testAnUnreachableAddressWithNoKeyAddsThePointer() async {
        let t = NetTransport { _ in throw URLError(.cannotConnectToHost) }
        let s = session(ConnectHost(), t, config: ConnectFixture.bridge)
        await s.send("hello?").value
        let last = s.messages.last!.text
        XCTAssertTrue(last.contains(BridgeError.unreachable.words), last)
        XCTAssertTrue(last.contains(AIConnect.pointerWords), last)
    }

    // MARK: F1: the window lets a connected key through

    private func window(_ host: ConnectHost, config: @escaping () -> BridgeConfig, _ t: ChatTransport) -> AIWindowModel {
        AIWindowModel(host: host, sessionKey: "app-a", config: config, transport: t, directory: tmpDir(),
                      defaults: UserDefaults(suiteName: "w-" + UUID().uuidString)!)
    }
    private func onDeviceNoBridge() -> BridgeConfig { var c = ConnectFixture.noBridge; c.model = BridgeConfig.onDeviceModel; return c }

    /// An on-device model that cannot run (this iPad has no Apple Intelligence, or the host's "needs a server" stand-in):
    /// with a key connected, Send is not blocked and the turn reaches the company.
    func testAConnectedKeyIsNotBlockedByAnUnavailableLocalModel() async {
        ConnectFixture.connect(.openai)
        AIConnect.consent(.openai)
        for single in [false, true] {
            let local = FakeLocal(); local.availability = .unavailable("This iPad can't run Apple Intelligence.")
            let host = ConnectHost(); host.backend = local; host.single = single
            let t = FakeTransport { _, _ in (200, companyHi) }
            let m = window(host, config: onDeviceNoBridge, t)
            XCTAssertTrue(m.connectActive)
            XCTAssertFalse(m.localSelected)
            XCTAssertNil(m.localBlocked, "Send is not blocked")
            XCTAssertNil(m.blockedLine)
            XCTAssertEqual(m.tab, .ask, "single=\(single): the chat that sends to the company")
            XCTAssertFalse(m.sends(), "an empty box: nothing went")
            m.draft = "question"
            XCTAssertTrue(m.sends(), "it went: the keys go away and the answer is in sight")
            for _ in 0..<200 where m.ask.busy || t.requests.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
            XCTAssertEqual(t.requests.map { $0.url!.host }, ["api.openai.com"])
            XCTAssertEqual(m.ask.messages.last?.text, "Hi")
            XCTAssertTrue(local.calls.isEmpty)
        }
    }

    /// Not connected: the blocked line carries the connect words, and the empty chat offers Connect your AI.
    func testTheBlockedLineCarriesTheConnectWords() {
        let local = FakeLocal(); local.availability = .unavailable("This iPad can't run Apple Intelligence.")
        let host = ConnectHost(); host.backend = local
        let m = window(host, config: onDeviceNoBridge, FakeTransport { _, _ in (200, companyHi) })
        XCTAssertFalse(m.connectActive)
        XCTAssertNotNil(m.localBlocked)
        XCTAssertEqual(m.blockedLine, "No AI is connected yet.", "short, so it never cuts off; the button says the rest")
        XCTAssertFalse(m.showsNoKeyLine, "the blocked line carries it: never twice")
        XCTAssertTrue(m.connectOffered)
        host.offers = false
        XCTAssertEqual(m.blockedLine, "This iPad can't run Apple Intelligence.")
        XCTAssertFalse(m.connectOffered)
    }

    /// The bridge went away (seen once, then not): the Ask chat still sends to a connected company, no "waiting" hold.
    func testAConnectedKeySkipsTheOfflineHold() async {
        ConnectFixture.connect(.openai)
        AIConnect.consent(.openai)
        let down = Flag()
        let t = NetTransport { req in
            if req.url?.host == "api.openai.com" { return (200, companyHi) }
            if down.on { throw URLError(.cannotConnectToHost) }
            return (200, [#"{"terminal":false}"#])
        }
        let m = window(ConnectHost(), config: { ConnectFixture.bridge }, t)
        await m.monitor.tick()
        down.on = true
        await m.monitor.tick()
        XCTAssertTrue(m.offline)
        XCTAssertEqual(m.tab, .ask)
        m.draft = "question"
        m.send()
        for _ in 0..<200 where m.ask.busy || t.to("api.openai.com").isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertNil(m.waiting)
        XCTAssertEqual(t.to("api.openai.com").count, 1)
        XCTAssertEqual(m.ask.messages.last?.text, "Hi")
    }

    /// Not connected and the bridge gone: the hold's line points at Connect your AI.
    func testTheHoldPointsAtConnect() async {
        let down = Flag()
        let t = NetTransport { _ in if down.on { throw URLError(.cannotConnectToHost) }; return (200, [#"{"terminal":false}"#]) }
        let m = window(ConnectHost(), config: { ConnectFixture.bridge }, t)
        await m.monitor.tick()
        down.on = true
        await m.monitor.tick()
        m.draft = "question"
        m.send()
        XCTAssertEqual(m.waiting, .ask)
        XCTAssertTrue(m.notice?.contains(AIConnect.pointerWords) == true, m.notice ?? "")
    }

    /// The empty chat's button: offered with no address and no key, or when connected; not with a bridge and no key.
    func testTheEmptyChatOffersConnect() {
        let host = ConnectHost()
        var cfg = ConnectFixture.noBridge
        let m = window(host, config: { cfg }, FakeTransport { _, _ in (200, companyHi) })
        XCTAssertTrue(m.connectOffered)
        XCTAssertTrue(m.showsNoKeyLine)
        XCTAssertEqual(m.noKeyLine, "No AI is connected yet.")
        host.words = "Nothing answers yet."
        XCTAssertEqual(m.noKeyLine, "Nothing answers yet.")
        host.words = nil
        cfg = ConnectFixture.bridge
        XCTAssertFalse(m.connectOffered)
        XCTAssertFalse(m.showsNoKeyLine)
        ConnectFixture.connect(.openai)
        XCTAssertTrue(m.connectOffered)
        XCTAssertEqual(m.connectLabel, "Connected to OpenAI")
        AIConnect.setInUse(false)
        XCTAssertEqual(m.connectLabel, "Connect your AI\u{2026}")
    }

    // MARK: the sheet's states (snapshot hook) and the app's words

    /// Every preview state is what the sheet shows for it, and a preview reads and writes nothing.
    func testPreviewStates() {
        for st in ConnectAIPreview.allCases {
            let m = ConnectAIModel.preview(st, provider: .anthropic, model: "claude-sonnet-5-5")
            XCTAssertEqual(m.opensOnPaste, st != .choices && st != .choicesConnected, st.rawValue)
            switch st {
            case .choices, .pasteEmpty: XCTAssertNil(m.provider); XCTAssertEqual(m.result, .none)
            case .choicesConnected, .connected: XCTAssertEqual(m.connectedLine, "Connected to Anthropic"); XCTAssertFalse(m.confirmingRemove)
            case .pastePicked: XCTAssertEqual(m.provider, .anthropic); XCTAssertEqual(m.result, .none); XCTAssertNil(m.connectedLine)
            case .testing: XCTAssertEqual(m.result, .testing); XCTAssertEqual(m.status, "Testing\u{2026}")
            case .works: XCTAssertEqual(m.status, "Works. Connected to Anthropic, using claude-sonnet-5-5.")
            case .failed: XCTAssertEqual(m.status, "Anthropic refused that key. Check it was pasted whole, or make a new one.")
            case .removeQuestion: XCTAssertTrue(m.confirmingRemove); XCTAssertTrue(m.hasSavedKey)
            }
        }
        XCTAssertNil(ConnectFixture.store.get())
        XCTAssertTrue(ConnectFixture.defaults.dictionaryRepresentation().keys.allSatisfy { !$0.hasPrefix("aiConnect") })
        // a preview's view builds in each state
        for st in ConnectAIPreview.allCases { _ = ConnectAIView(onDevice: {}, otherServer: {}, model: .preview(st)).body }
    }

    /// The Testing line shows while the company is asked, then the result replaces it.
    func testTheResultLineWhileTesting() async {
        let gate = Flag()
        let t = NetTransport { req in
            while !gate.on { usleep(2_000) }
            return (200, [#"{"data":[{"id":"gpt-5-mini"}]}"#])
        }
        let m = ConnectAIModel(transport: t)
        m.provider = .openai
        m.key = key
        let run = Task { await m.test() }
        for _ in 0..<200 where m.result != .testing { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(m.result, .testing)
        XCTAssertEqual(m.status, "Testing\u{2026}")
        gate.on = true
        await run.value
        XCTAssertEqual(m.result, .works)
    }

    /// Nothing to test: one line that says what to do.
    func testTestWithNothingToTest() async {
        let m = ConnectAIModel(transport: FakeTransport { _, _ in (200, []) })
        await m.test()
        XCTAssertEqual(m.status, "Pick the company first.")
        m.provider = .google
        await m.test()
        XCTAssertEqual(m.status, "Paste the key first.")
        XCTAssertEqual(m.result, .failed)
        XCTAssertNil(ConnectFixture.store.get())
    }

    /// The This device row's words and the Settings status line come from the app and the state.
    func testThisDeviceWordsAndSettingsStatus() {
        XCTAssertEqual(AIConnect.thisDeviceWords, "Free. Answers questions about the app on this device.")
        AIConnect.thisDeviceWords = "Free. Answers questions about the app on this device. It can't change your work."
        XCTAssertTrue(AIConnect.thisDeviceWords.hasSuffix("It can't change your work."))
        XCTAssertEqual(AIConnect.settingsStatus(usingThisDevice: false), "Not connected")
        XCTAssertEqual(AIConnect.settingsStatus(usingThisDevice: true), "Using this device")
        ConnectFixture.connect(.openrouter)
        XCTAssertEqual(AIConnect.settingsStatus(usingThisDevice: true), "Connected to OpenRouter")
        let m = ConnectAIModel()
        m.useThisDevice()
        XCTAssertEqual(AIConnect.settingsStatus(usingThisDevice: true), "Using this device")
    }

    /// A first open picks no company; a saved one is picked.
    func testNoCompanyIsPickedOnFirstOpen() {
        XCTAssertNil(ConnectAIModel().provider)
        ConnectFixture.connect(.google)
        XCTAssertEqual(ConnectAIModel().provider, .google)
    }

    // MARK: round 3: what the chat shows

    /// The on-device model answers: no no-key warning; a quiet line and an optional Connect button.
    func testNoWarningWhileTheOnDeviceModelAnswers() async {
        let local = FakeLocal()
        let host = ConnectHost(); host.backend = local
        let m = window(host, config: onDeviceNoBridge, FakeTransport { _, _ in (200, companyHi) })
        XCTAssertTrue(m.localAnswers)
        XCTAssertFalse(m.showsNoKeyLine)
        XCTAssertNil(m.blockedLine)
        XCTAssertEqual(m.onDeviceLine, "Answers run on this device.")
        m.ask.send("what is this?")
        for _ in 0..<200 where m.ask.busy { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(m.ask.messages.last?.text, "Tap the metronome.", "the on-device model answered")
        XCTAssertFalse(m.ask.messages.contains { $0.id == ChatSession.notSentNoteId })
        // the model can't run: the no-key words, on the blocked line only
        local.availability = .unavailable("No model here.")
        XCTAssertFalse(m.localAnswers)
        XCTAssertNil(m.onDeviceLine)
        XCTAssertEqual(m.blockedLine, "No AI is connected yet.")
        XCTAssertFalse(m.showsNoKeyLine)
        // a host that does not offer Connect shows no line at all
        local.availability = .available
        host.offers = false
        XCTAssertNil(m.onDeviceLine)
    }

    /// After a send with nothing to answer: one "Not sent" note, and the only Connect button is on it.
    func testOneConnectButtonAfterASend() async {
        let local = FakeLocal(); local.availability = .unavailable("No model here.")
        let host = ConnectHost(); host.backend = local
        let m = window(host, config: onDeviceNoBridge, FakeTransport { _, _ in (200, companyHi) })
        XCTAssertTrue(m.blockedLineOffersConnect, "before a send the blocked line carries the button")
        XCTAssertFalse(m.notSentShown)
        m.ask.send("hello?")
        XCTAssertEqual(m.ask.messages.map(\.text), ["Not sent. No AI is connected yet."])
        XCTAssertTrue(m.notSentShown)
        XCTAssertFalse(m.blockedLineOffersConnect, "the note carries it: one button only")
        XCTAssertNotNil(m.blockedLine, "the line itself stays")
        XCTAssertEqual(m.askDraft, "hello?", "the words stay in the box")
    }

    /// A pass line says "Connected"; the connected card waits for the next opening.
    func testThePassLineIsNotDuplicated() async {
        let t = FakeTransport { _, _ in (200, [#"{"data":[{"id":"gpt-5-mini"}]}"#]) }
        let m = ConnectAIModel(transport: t)
        m.provider = .openai; m.key = key
        await m.test()
        XCTAssertEqual(m.result, .works)
        XCTAssertNotNil(m.connectedLine)
        XCTAssertFalse(m.showsConnectedCard)
        XCTAssertTrue(ConnectAIModel().showsConnectedCard, "reopened: the connected card with Remove key")
        XCTAssertFalse(ConnectAIModel.preview(.works).showsConnectedCard)
        XCTAssertTrue(ConnectAIModel.preview(.connected).showsConnectedCard)
        XCTAssertTrue(ConnectAIModel.preview(.removeQuestion).showsConnectedCard)
    }

    /// Other server: the host's own settings when it has them, else the window's; never on an on-device-only host.
    func testOtherServerRow() {
        let host = ConnectHost()
        let m = window(host, config: { ConnectFixture.noBridge }, FakeTransport { _, _ in (200, []) })
        XCTAssertNil(m.connectOtherServer(windowSettings: nil))
        var opened = ""
        XCTAssertNotNil(m.connectOtherServer(windowSettings: { opened = "window" }))
        host.server = { opened = "host" }
        m.connectOtherServer(windowSettings: { opened = "window" })?()
        XCTAssertEqual(opened, "host")
        host.only = true
        XCTAssertNil(m.connectOtherServer(windowSettings: { opened = "window" }))
    }

    /// Full screen at accessibility text sizes (an iPad form sheet stays small), a large sheet otherwise.
    func testThePresenterGoesFullScreenAtAccessibilitySizes() {
        XCTAssertEqual(ConnectAIPresentation.style(for: .large), .sheet)
        XCTAssertEqual(ConnectAIPresentation.style(for: .xxxLarge), .sheet)
        for s in [DynamicTypeSize.accessibility1, .accessibility3, .accessibility5] { XCTAssertEqual(ConnectAIPresentation.style(for: s), .fullScreen) }
        var shown = true
        _ = Text("x").connectAISheet(isPresented: Binding(get: { shown }, set: { shown = $0 })) { ConnectAIView(model: .preview(.choices)) }
    }

    /// The consent card builds with its two answers; Cancel puts the words back, Send sends.
    func testTheConsentCard() async {
        ConnectFixture.connect(.openai)
        let t = FakeTransport { _, _ in (200, companyHi) }
        let s = session(ConnectHost(), t)
        await s.send("first").value
        XCTAssertNotNil(s.consentAsk)
        _ = AIConsentCard(session: s).body
        await s.answerConsent(true)?.value
        XCTAssertEqual(t.requests.count, 1)
    }

    /// All three steps show with no company picked, as on the web: step 2 names "the company" until one is picked.
    func testStepTwoBeforeAndAfterACompanyIsPicked() {
        let m = ConnectAIModel()
        m.provider = nil
        XCTAssertEqual(m.stepTwo, "2. Get a key at the company and copy it")
        m.provider = AIProvider.byId("anthropic")
        XCTAssertEqual(m.stepTwo, "2. Get a key at Anthropic and copy it")
    }

    /// The result symbol: a word and a symbol, the symbol tinted ok on a pass and bad on a failure, as the web does.
    func testResultSymbolsAreTinted() {
        XCTAssertEqual(ConnectResult.works.symbol, "checkmark.circle.fill")
        XCTAssertEqual(ConnectResult.failed.symbol, "exclamationmark.triangle.fill")
        XCTAssertEqual(ConnectResult.testing.symbol, "hourglass")
        XCTAssertEqual(Night.tint(for: .works), Night.ok)
        XCTAssertEqual(Night.tint(for: .removed), Night.ok)
        XCTAssertEqual(Night.tint(for: .failed), Night.bad)
        XCTAssertEqual(Night.tint(for: .testing), Night.text)
        XCTAssertNotEqual(Night.ok, Night.bad)
    }

    // MARK: #992 (nr#2 follow-ups)

    /// Test and save is Disabled (and says why) until a company is picked and a key pasted, or that company's key is saved.
    func testTestAndSaveIsDisabledUntilACompanyAndAKey() async {
        let m = ConnectAIModel(transport: FakeTransport { _, _ in (200, []) })
        XCTAssertFalse(m.canTest)
        XCTAssertEqual(m.testNeeds, "Pick the company and paste the key first.")
        m.key = "   "
        XCTAssertEqual(m.testNeeds, "Pick the company and paste the key first.", "spaces are no key")
        m.key = ConnectFixture.key
        XCTAssertEqual(m.testNeeds, "Pick the company first.")
        XCTAssertFalse(m.canTest)
        m.key = ""
        m.provider = .openai
        XCTAssertEqual(m.testNeeds, "Paste the key first.")
        XCTAssertFalse(m.canTest)
        m.key = ConnectFixture.key
        XCTAssertNil(m.testNeeds)
        XCTAssertTrue(m.canTest)
        XCTAssertFalse(ConnectAIModel.preview(.testing).canTest, "not while a test runs")
        XCTAssertNil(ConnectAIModel.preview(.testing).testNeeds, "and no hint then")
        ConnectFixture.connect(.google)
        let saved = ConnectAIModel()
        XCTAssertTrue(saved.canTest, "a saved key for the picked company can be tested again with nothing pasted")
        saved.provider = .anthropic
        XCTAssertEqual(saved.testNeeds, "Paste the key first.", "another company needs its own key")
        _ = ConnectAIView(model: .preview(.pasteEmpty)).body
    }

    /// The consent card: a dimmer backdrop, a wider margin at accessibility sizes so the dimmed chat shows around it,
    /// and "More below" only while the end of the words is under the box they scroll in.
    func testTheConsentCardsBackdropAndScrollHint() {
        XCTAssertGreaterThanOrEqual(AIConsentCard.backdrop, 0.6)
        XCTAssertEqual(AIConsentCard.margin(.large), 16)
        XCTAssertGreaterThan(AIConsentCard.margin(.accessibility5), AIConsentCard.margin(.large))
        XCTAssertTrue(AIConsentCard.showsMore(end: 900, box: 400))
        XCTAssertFalse(AIConsentCard.showsMore(end: 401, box: 400), "the end is on screen")
        XCTAssertFalse(AIConsentCard.showsMore(end: 300, box: 400))
        XCTAssertFalse(AIConsentCard.showsMore(end: 900, box: 0), "not measured yet")
    }

    /// The empty chat's Connect button sits above the composer from xxxLarge up (it was cut by the composer there).
    func testTheEmptyChatsConnectButtonIsPinnedAtTheLargestSizes() {
        XCTAssertFalse(ConnectPin.pinned(.large))
        XCTAssertFalse(ConnectPin.pinned(.xxLarge))
        for s in [DynamicTypeSize.xxxLarge, .accessibility1, .accessibility5] { XCTAssertTrue(ConnectPin.pinned(s)) }
    }
}

final class RelayCount: @unchecked Sendable {
    private let lock = NSLock(); private var _n = 0
    var n: Int { lock.lock(); defer { lock.unlock() }; return _n }
    func add() { lock.lock(); _n += 1; lock.unlock() }
}

final class Flag: @unchecked Sendable {
    private let lock = NSLock(); private var _on = false
    var on: Bool { get { lock.lock(); defer { lock.unlock() }; return _on } set { lock.lock(); _on = newValue; lock.unlock() } }
}
