import XCTest
@testable import BridgeChat

final class FakeLocal: LocalBackend, @unchecked Sendable {
    var availability: LocalAvailability = .available
    var parts = ["Tap ", "the ", "metronome."]
    var hold = false          // never finishes: for Stop
    var failure: String?
    private let lock = NSLock()
    private var _calls: [(system: String, prompt: String)] = []
    var calls: [(system: String, prompt: String)] { lock.lock(); defer { lock.unlock() }; return _calls }
    func reply(system: String, prompt: String) -> AsyncThrowingStream<BridgeEvent, Error> {
        lock.lock(); _calls.append((system, prompt)); lock.unlock()
        let parts = self.parts, hold = self.hold, failure = self.failure
        return AsyncThrowingStream { c in
            let t = Task {
                for p in parts { c.yield(.delta(p)); await Task.yield() }
                if hold { try? await Task.sleep(nanoseconds: 60_000_000_000) }
                if Task.isCancelled { c.finish(throwing: CancellationError()); return }
                if let failure { c.yield(.error(failure)) } else { c.yield(.done) }
                c.finish()
            }
            c.onTermination = { _ in t.cancel() }
        }
    }
}

@MainActor
final class LocalHost: ChatHost {
    var systemPrompt = "SYS"
    var appName = "Test App"
    var tools: [ToolSpec] = []
    var backend: LocalBackend? = FakeLocal()
    var only = false
    var bridgeDefaultURL: String? { only ? nil : "https://h.example/claude" }
    var single = false
    var singleAI: Bool { single }
    var help = "HELPTEXT"
    func context() -> String { "screen: Practice\nlots of other facts" }
    func localContext() -> String { "screen: Practice" }
    func run(_ call: ToolCall) async -> ToolResult { .final("no") }
    var localBackend: LocalBackend? { backend }
    var onDeviceOnly: Bool { only }
    func localHelp(for question: String, maxChars: Int) -> String { help }
}

@MainActor
final class LocalModelTests: XCTestCase {
    private func session(_ h: LocalHost, model: String, _ t: FakeTransport) -> ChatSession {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude/")!, model: model, sessionKey: "k")
        return ChatSession(host: h, sessionKey: "k", store: ChatStore(directory: tmpDir(), sessionKey: "k"), transport: t, config: { c })
    }
    private let silent = FakeTransport { _, _ in (200, ["data: [DONE]"]) }

    func testOnDeviceStreamsWithoutTouchingTheBridge() async {
        let h = LocalHost(), fake = h.backend as! FakeLocal
        let s = session(h, model: BridgeConfig.onDeviceModel, silent)
        await s.send("what does the click do").value
        XCTAssertEqual(s.messages.map(\.text), ["what does the click do", "Tap the metronome."])
        XCTAssertEqual(s.messages.map(\.role), [.user, .assistant])
        XCTAssertFalse(s.busy)
        XCTAssertTrue(silent.requests.isEmpty, "no bridge request")
        XCTAssertTrue(fake.calls[0].system.contains("HELPTEXT"))
        XCTAssertTrue(fake.calls[0].system.contains("screen: Practice"))
        XCTAssertFalse(fake.calls[0].system.contains("lots of other facts"), "the host's short local context, not the whole one")
        XCTAssertTrue(fake.calls[0].system.contains(LocalPrompt.dontKnow))
        XCTAssertTrue(fake.calls[0].prompt.hasSuffix("Question: what does the click do"))
    }

    func testSecondQuestionCarriesHistory() async {
        let h = LocalHost(), fake = h.backend as! FakeLocal
        let s = session(h, model: BridgeConfig.onDeviceModel, silent)
        await s.send("one").value
        await s.send("two").value
        XCTAssertTrue(fake.calls[1].prompt.contains("User: one"))
        XCTAssertTrue(fake.calls[1].prompt.contains("Assistant: Tap the metronome."))
    }

    func testBridgeModelStillUsesTheBridge() async {
        let h = LocalHost()
        let t = FakeTransport { _, _ in (200, ["data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}", "data: [DONE]"]) }
        let s = session(h, model: "claude-code-sonnet", t)
        await s.send("q").value
        XCTAssertEqual(t.requests.count, 1)
        XCTAssertEqual(s.messages.last?.text, "hi")
        XCTAssertEqual((h.backend as! FakeLocal).calls.count, 0)
    }

    func testOnDeviceNameNeverReachesAHostWithoutABackend() async {
        let h = LocalHost(); h.backend = nil
        let t = FakeTransport { _, _ in (200, ["data: [DONE]"]) }
        let s = session(h, model: BridgeConfig.onDeviceModel, t)
        await s.send("q").value
        let body = String(data: t.requests[0].httpBody ?? Data(), encoding: .utf8) ?? ""
        XCTAssertTrue(body.contains(BridgeConfig.defaultModel))
        XCTAssertFalse(body.contains("on-device"))
    }

    func testUnavailableGivesTheReasonAndReturnsTheQuestion() async {
        let h = LocalHost(); let fake = h.backend as! FakeLocal
        fake.availability = .unavailable("Turn on Apple Intelligence in Settings to ask questions here")
        let s = session(h, model: BridgeConfig.onDeviceModel, silent)
        var back: String?
        s.onUnsent = { back = $0 }
        await s.send("hello").value
        XCTAssertEqual(back, "hello")
        XCTAssertEqual(s.messages.map(\.role), [.note])
        XCTAssertTrue(s.messages[0].text.contains("Apple Intelligence"))
        XCTAssertEqual(fake.calls.count, 0)
    }

    func testStopEndsTheReplyKeepingWhatCameIn() async {
        let h = LocalHost(); (h.backend as! FakeLocal).hold = true
        let s = session(h, model: BridgeConfig.onDeviceModel, silent)
        let t = s.send("q")
        for _ in 0..<200 where s.messages.last?.text != "Tap the metronome." { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(s.busy)
        s.stop()
        await t.value
        XCTAssertFalse(s.busy)
        XCTAssertEqual(s.messages.last?.text, "stopped")
        XCTAssertEqual(s.messages.first(where: { $0.role == .assistant })?.text, "Tap the metronome.")
    }

    func testBackendErrorShowsAsANote() async {
        let h = LocalHost(); (h.backend as! FakeLocal).failure = "too long"
        let s = session(h, model: BridgeConfig.onDeviceModel, silent)
        await s.send("q").value
        XCTAssertEqual(s.messages.last?.role, .note)
        XCTAssertEqual(s.messages.last?.text, "too long")
        XCTAssertFalse(s.busy)
    }

    // MARK: default and window gating

    func testModelChoiceAndHostSuppliedBridgeAddress() {
        let d = UserDefaults(suiteName: "ld-" + UUID().uuidString)!
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaults: d).model, BridgeConfig.defaultModel)
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaultURL: "https://a.example/c", defaults: d).baseURL.absoluteString, "https://a.example/c")
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaults: d).baseURL.host, "no-bridge.invalid", "no host address: nothing reachable")
        d.set("https://typed.example/c", forKey: "bridgeURL")
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaultURL: "https://a.example/c", defaults: d).baseURL.host, "typed.example")
        d.set(BridgeConfig.onDeviceModel, forKey: "aiModel")
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaults: d).model, BridgeConfig.onDeviceModel)
        d.set("claude-typed-by-hand", forKey: "aiModel")
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaults: d).model, "claude-typed-by-hand", "a model that is not in the picker still goes through")
        d.set("   ", forKey: "aiModel")
        XCTAssertEqual(BridgeConfig.fromDefaults(sessionKey: "k", defaults: d).model, BridgeConfig.defaultModel, "blank is the default")
    }

    private func window(_ h: LocalHost, model: String, _ t: FakeTransport) -> AIWindowModel {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude/")!, model: model, sessionKey: "k")
        return AIWindowModel(host: h, sessionKey: "k", config: { c }, transport: t, directory: tmpDir(),
                             defaults: UserDefaults(suiteName: "lw-" + UUID().uuidString)!)
    }

    func testOnDeviceOnlyWindowNeverContactsTheBridge() async {
        let h = LocalHost(); h.only = true; h.single = true
        let t = FakeTransport { _, _ in (200, ["{}"]) }
        let m = window(h, model: "claude-code-sonnet", t)
        m.monitor.active = true
        m.setVisible(true)
        m.draft = "typing"
        m.composing(true)
        await m.monitor.tick(); await m.monitor.pollInbox(); await m.monitor.deployNotNow()
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(t.requests.isEmpty, "opening the panel, typing and polling made no request")
        m.draft = ""
        XCTAssertEqual(m.tab, .ask)
        XCTAssertTrue(m.localSelected)
        XCTAssertFalse(m.terminalOffered)
        XCTAssertNil(m.sessionLine)
        m.draft = "what is the click"
        m.send()
        for _ in 0..<200 where m.ask.busy || m.ask.messages.isEmpty { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(m.ask.messages.last?.text, "Tap the metronome.")
        await m.clear()
        XCTAssertTrue(m.ask.messages.isEmpty)
        XCTAssertTrue(t.requests.isEmpty, "no request of any kind reached the bridge")
    }

    func testBlockedReasonShowsAndSingleAIHostPicksTheLocalChat() {
        let h = LocalHost(); h.single = true
        (h.backend as! FakeLocal).availability = .unavailable("This iPad can't run Apple Intelligence.")
        let t = FakeTransport { _, _ in (200, ["{}"]) }
        let local = window(h, model: BridgeConfig.onDeviceModel, t)
        XCTAssertEqual(local.tab, .ask)
        XCTAssertEqual(local.localBlocked, "This iPad can't run Apple Intelligence.")
        let claude = window(h, model: "claude-code-sonnet", t)
        XCTAssertEqual(claude.tab, .terminal, "a one-chat host stays on the Worker chat while a bridge model is picked")
        XCTAssertNil(claude.localBlocked)
    }

    // MARK: prompt and excerpt

    func testPromptStaysInsideTheWindow() {
        let big = String(repeating: "word ", count: 5000)
        let turns = (0..<20).map { LocalTurn(isUser: $0 % 2 == 0, text: big) }
        let b = LocalPrompt.build(appName: "App", help: big, context: big, history: turns, question: big)
        XCTAssertLessThanOrEqual(b.system.count + b.prompt.count, LocalPrompt.totalChars + 200)
        XCTAssertTrue(b.prompt.contains("Question: "))
    }

    func testExcerptPicksTheMatchingSection() {
        let page = "# T\n\n## Metronome\nThe click plays beats.\n\n## Tunings\nStandard tuning and drop D.\n\n## Course\nSteps."
        let out = HelpExcerpt.pick(from: page, question: "what does the metronome do", maxChars: 3000)
        XCTAssertTrue(out.contains("The click plays beats"))
        XCTAssertFalse(out.contains("drop D"))
        let small = HelpExcerpt.pick(from: page, question: "tuning", maxChars: 30)
        XCTAssertLessThanOrEqual(small.count, 30)
        XCTAssertTrue(HelpExcerpt.pick(from: page, question: "zzz", maxChars: 3000).contains("## Metronome"), "no hits: the opening sections")
    }

    func testStreamDelta() {
        XCTAssertEqual(LocalStream.delta(previous: "ab", snapshot: "abcd"), "cd")
        XCTAssertNil(LocalStream.delta(previous: "abcd", snapshot: "abcd"))
        XCTAssertEqual(LocalStream.delta(previous: "abc", snapshot: "abXY"), "XY", "a rewrite adds what follows the common prefix")
        XCTAssertNil(LocalStream.delta(previous: "abc", snapshot: "ab"))
    }

    func testLoopDetector() {
        let loop = """
        Sure, here is how it works.

        **▶ Show me** is for the timing strip's markers' shapes.
        **▶ Show me** is for the timing strip's markers' labels.
        **▶ Show me** is for the timing strip's markers' names.
        **▶ Show me** is for the timing strip's markers' colors.
        """
        XCTAssertTrue(LocalStream.isLooping(loop))
        let cut = LocalStream.loopCutoff(loop)!
        XCTAssertTrue(loop[..<cut].hasSuffix("markers' shapes."), "keeps the first occurrence")
        XCTAssertFalse(LocalStream.isLooping(String(loop.split(separator: "\n").prefix(4).joined(separator: "\n"))), "three is not yet a loop")
    }

    func testLoopDetectorLeavesNormalAnswers() {
        let bullets = """
        To practice a chord:
        - Tap the Chords tab to open the chord list
        - Tap the Play button to hear the chord
        - Tap the Tuner button to check your strings
        - Tap the Metronome button to set a tempo
        - Tap the Record button to hear yourself back
        """
        XCTAssertFalse(LocalStream.isLooping(bullets))
        XCTAssertFalse(LocalStream.isLooping("Open Lab.\n- Tap A\n- Tap B\n- Tap C\n- Tap D\n- Tap E"))
    }
}
