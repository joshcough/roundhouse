import XCTest
import BridgeChat
import BridgeChatTestSupport
@testable import RoundhouseChat

/// O4 (#2006): "Tell Claude" and "What needs me?" against BridgeChat's StubBridge (in-process; never the real bridge).
@MainActor
final class ChatIntentsTests: XCTestCase {
    private var stub: StubBridge!
    private var dir: URL!
    private var saved: ChatIntents.Env!
    private var suite: String!

    override func setUp() async throws {
        stub = StubBridge(); try stub.start()
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("intents-\(UUID().uuidString)")
        saved = ChatIntents.env
        suite = "intents-\(UUID().uuidString)"
    }
    override func tearDown() async throws {
        ChatIntents.env = saved
        UserDefaults().removePersistentDomain(forName: suite)
        stub.stop()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client(_ url: String? = nil) -> BridgeClient {
        var c = BridgeConfig(baseURL: URL(string: url ?? stub.url)!, sessionKey: ChatAppHost.sessionKey)
        c.appId = "chat"
        return BridgeClient(config: c)
    }
    private func terminal(_ url: String? = nil) -> TerminalChat {
        TerminalChat(host: ChatAppHost(), sessionKey: "intents", store: ChatStore(directory: dir, sessionKey: "intents-terminal"),
                     makeClient: { self.client(url) })
    }
    /// Points both intents at the stub, as the app's own config would point them at the Mac.
    private func useStub(_ t: TerminalChat) {
        ChatIntents.env = .init(terminal: { t }, client: { self.client() }, unlocked: { true })
    }
    private var terminalPosts: [StubBridge.Recorded] { stub.requests(method: "POST", pathPrefix: "/v1/terminal") }

    // MARK: Tell Claude

    func testTellSendsLikeTheComposer() async throws {
        let t = terminal()
        let said = await ChatIntents.tell("  look at the build  ", via: t)
        XCTAssertEqual(said, "Sent to Claude (#1).")
        let posts = terminalPosts
        XCTAssertEqual(posts.count, 1)
        let body = try XCTUnwrap(JSONValue.parse(posts[0].body))
        XCTAssertEqual(body["app"]?.string, "chat")
        XCTAssertEqual(body["text"]?.string, "[Roundhouse] look at the build")   // the composer's tag, trimmed words
        XCTAssertEqual(posts[0].headers["x-nr-app"], "chat")
        XCTAssertEqual(t.messages.last?.text, "look at the build")             // in the chat, with its one tick
        XCTAssertEqual(t.messages.last?.rowId, 1)
        XCTAssertEqual(t.messages.last?.tick, .sent)
        // Saved: the chat shows it when it opens next.
        XCTAssertEqual(ChatStore(directory: dir, sessionKey: "intents-terminal").messages.last?.text, "look at the build")
    }

    func testPerformSendsThroughTheChat() async throws {
        let t = terminal()
        useStub(t)
        _ = try await TellClaudeIntent(text: "hello from Siri").perform()
        XCTAssertEqual(terminalPosts.count, 1)
        XCTAssertEqual(t.messages.last?.text, "hello from Siri")
        XCTAssertFalse(TellClaudeIntent.openAppWhenRun)
    }

    /// The app's window model over the stub, in this test's folder and defaults (ChatModel.make, as the app builds it).
    private func windowModel() -> AIWindowModel {
        let url = stub.url
        return ChatModel.make(config: { BridgeConfig(baseURL: URL(string: url)!, sessionKey: ChatAppHost.sessionKey) },
                              directory: dir, defaults: UserDefaults(suiteName: suite)!)
    }
    private func savedTerminal() -> [ChatMessage] {
        ChatStore(directory: dir, sessionKey: ChatAppHost.sessionKey + "-terminal").messages
    }

    // MARK: One record (code review of #2006)

    func testTheIntentsAndTheWindowShareOneRecord() {
        // The app's own env: both go through ChatModel.shared, whichever built it first.
        XCTAssertTrue(saved.terminal() === ChatModel.shared.terminal)
    }

    func testASiriSendSurvivesTheWindowsNextSave() async throws {
        let model = windowModel()
        ChatIntents.env = .through(model, client: { self.client() })
        ChatIntents.env.unlocked = { true }
        _ = try await TellClaudeIntent(text: "from Siri").perform()
        XCTAssertEqual(model.terminal.messages.last?.text, "from Siri")   // in the window's chat at once
        _ = await model.terminal.send("from the composer")                // the window saves next
        XCTAssertEqual(savedTerminal().map(\.text), ["from Siri", "from the composer"])
    }

    func testTwoOverlappingSiriSendsBothLand() async throws {
        let model = windowModel()
        ChatIntents.env = .through(model, client: { self.client() })
        ChatIntents.env.unlocked = { true }
        async let a = TellClaudeIntent(text: "first").perform()
        async let b = TellClaudeIntent(text: "second").perform()
        let said = try await [a.value, b.value]
        XCTAssertEqual(Set(said), ["Sent to Claude (#1).", "Sent to Claude (#2)."])   // the second waited, never refused
        XCTAssertEqual(terminalPosts.count, 2)
        XCTAssertEqual(Set(savedTerminal().map(\.text)), ["first", "second"])
        XCTAssertEqual(savedTerminal().compactMap(\.rowId).sorted(), [1, 2])
    }

    func testASiriSendFollowsUpLikeTheComposer() async throws {
        let model = windowModel()
        ChatIntents.env = .through(model, client: { self.client() })
        ChatIntents.env.unlocked = { true }
        _ = try await TellClaudeIntent(text: "poll after me").perform()
        let paths = stub.requests.map { "\($0.method) " + String($0.path.split(separator: "?")[0]) }
        let post = try XCTUnwrap(paths.firstIndex(of: "POST /v1/terminal"))
        XCTAssertTrue(paths[(post + 1)...].contains("GET /v1/inbox"), "\(paths)")   // the ack is pulled in now, as Send does
    }

    func testAFailedSiriSendDoesNotPoll() async throws {
        var polled = false
        stub.goOffline()
        ChatIntents.env = .init(terminal: { self.terminal() }, client: { self.client() }, unlocked: { true }, afterSent: { polled = true })
        let r = try await TellClaudeIntent(text: "nobody home").perform()
        XCTAssertEqual(r.value, "Not sent. The Mac isn't reachable.")
        XCTAssertFalse(polled)
    }

    // MARK: The unit-test host (code review of #2006)

    func testTheTestHostNeverReachesARealBridge() {
        XCTAssertTrue(ChatAppHost.hostedTests)
        XCTAssertNil(ChatAppHost().bridgeDefaultURL)   // never Secrets.bridgeURL
        let d = UserDefaults(suiteName: suite)!
        d.set("http://100.64.0.7:8787", forKey: "bridgeURL")   // even with an address typed in Settings
        XCTAssertEqual(ChatAppHost.config(defaults: d).baseURL.host, "no-bridge.invalid")
        XCTAssertEqual(ChatIntents.appClient().config.baseURL.host, "no-bridge.invalid")
        XCTAssertTrue(ChatModel.shared.monitor.neverPolls)   // the host app's window never polls
    }

    func testTellWithTheBridgeDown() async {
        stub.goOffline()
        let t = terminal()
        let said = await ChatIntents.tell("anyone there?", via: t)
        XCTAssertEqual(said, "Not sent. The Mac isn't reachable.")
        XCTAssertTrue(t.messages.isEmpty)   // taken back out, as the composer does
    }

    func testTellWithNothingToSay() async {
        let said = await ChatIntents.tell("   ", via: terminal())
        XCTAssertEqual(said, "Not sent. There was nothing to send.")
        XCTAssertTrue(terminalPosts.isEmpty)
    }

    // MARK: Locked device (code review of #2006)

    func testTellClaudeNeedsAnUnlockedDevice() {
        XCTAssertEqual(TellClaudeIntent.authenticationPolicy, .requiresAuthentication)
        XCTAssertEqual(WhatNeedsMeIntent.authenticationPolicy, .alwaysAllowed)   // counts only
    }

    func testALockedRunSendsNothing() async throws {
        let t = terminal()
        ChatIntents.env = .init(terminal: { t }, client: { self.client() }, unlocked: { false })
        let r = try await TellClaudeIntent(text: "rm everything").perform()
        XCTAssertEqual(r.value, "Not sent. Unlock this device first.")
        XCTAssertTrue(stub.requests.isEmpty)       // nothing reached the bridge
        XCTAssertTrue(t.messages.isEmpty)          // nothing in the chat
        XCTAssertTrue(ChatStore(directory: dir, sessionKey: "intents-terminal").messages.isEmpty)   // nothing saved
    }

    func testWhatNeedsMeSaysNoTitlesAndNoBridgeText() async {
        let now = Date().timeIntervalSince1970 * 1000
        stub.setAskCards([["id": "ask-one", "kind": "permission", "tool": "Bash", "summary": "SECRET-PUSH", "expiresAt": now + 600_000]])
        stub.setTodos([["id": 1, "title": "SECRET-TODO", "kind": "for-you"]])
        stub.setAgents([["id": "a", "label": "SECRET-AGENT", "state": "running", "startedAt": 1.0, "messages": []]])
        let said = await ChatIntents.whatNeedsMe(client())
        XCTAssertEqual(said, "1 card, 1 to-do for you, 1 helper working.")
        XCTAssertFalse(said.contains("SECRET"))
    }

    // MARK: What needs me?

    func testSentenceForNoneOneAndMany() {
        typealias N = ChatIntents.Needs
        XCTAssertEqual(ChatIntents.sentence(N()), "Nothing needs you.")
        XCTAssertEqual(ChatIntents.sentence(N(helpers: 1)), "Nothing needs you; 1 helper working.")
        XCTAssertEqual(ChatIntents.sentence(N(cards: 1, todos: 1, helpers: 1)), "1 card, 1 to-do for you, 1 helper working.")
        XCTAssertEqual(ChatIntents.sentence(N(cards: 2, todos: 3, helpers: 4)), "2 cards, 3 to-dos for you, 4 helpers working.")
        XCTAssertEqual(ChatIntents.sentence(N(todos: 2)), "2 to-dos for you.")
    }

    func testCountsFromTheBridge() async throws {
        let now = Date().timeIntervalSince1970 * 1000
        stub.setAskCards([["id": "ask-one", "kind": "permission", "tool": "Bash", "summary": "git push", "expiresAt": now + 600_000]])
        stub.setQuestionCards([["id": "q-one", "kind": "question", "expiresAt": now + 600_000,
                                "questions": [["question": "Which?", "options": [["label": "A"], ["label": "B"]]]]]])
        stub.setTodos([["id": 1, "title": "Try the build", "kind": "for-you"],
                       ["id": 2, "title": "Pick a name", "kind": "for-you"],
                       ["id": 3, "title": "Waits on 1", "kind": "for-you", "waits": [["todo": 1, "title": "Try the build"]]],   // blocked
                       ["id": 4, "title": "Done one", "kind": "for-you", "done": true],
                       ["id": 5, "title": "Claude's", "kind": "for-claude"],
                       ["id": 6, "title": "Someday", "kind": "open"]])
        stub.setAgents([["id": "a", "label": "A", "state": "running", "startedAt": 1.0, "messages": []],
                        ["id": "b", "label": "B", "state": "waiting", "startedAt": 1.0, "messages": []],
                        ["id": "c", "label": "C", "state": "done", "startedAt": 1.0, "endedAt": 2.0, "messages": []]])
        let n = try await ChatIntents.needs(client())
        XCTAssertEqual(n, ChatIntents.Needs(cards: 2, todos: 2, helpers: 2))
        let said = await ChatIntents.whatNeedsMe(client())
        XCTAssertEqual(said, "2 cards, 2 to-dos for you, 2 helpers working.")
    }

    func testEmptyBridgeSaysNothingNeedsYou() async {
        let said = await ChatIntents.whatNeedsMe(client())
        XCTAssertEqual(said, "Nothing needs you.")
    }

    func testWhatNeedsMeWithTheBridgeDown() async {
        stub.goOffline()
        let said = await ChatIntents.whatNeedsMe(client())
        XCTAssertEqual(said, "Couldn't check. The Mac isn't reachable.")
    }

    func testPerformReadsTheThreeRoutes() async throws {
        useStub(terminal())
        _ = try await WhatNeedsMeIntent().perform()
        let gets = stub.requests.filter { $0.method == "GET" }.map { String($0.path.split(separator: "?")[0]) }
        XCTAssertTrue(gets.contains("/v1/status"))
        XCTAssertTrue(gets.contains("/v1/todos"))
        XCTAssertTrue(gets.contains("/v1/agents"))
        XCTAssertTrue(stub.requests.allSatisfy { $0.method == "GET" })   // asking never posts anything
        XCTAssertFalse(WhatNeedsMeIntent.openAppWhenRun)
    }
}
