import XCTest
import UniformTypeIdentifiers
@testable import BridgeChat
import BridgeChatTestSupport

/// An app that uses the package for asks: one tool, `drafts`, whose answer is final.
@MainActor
private final class DraftsHost: ChatHost {
    var systemPrompt = "Draw what is asked."
    var appName = "Test App"
    var tools = [ToolSpec(name: "drafts", description: "Hand in the drafts.",
                          schema: .object(["type": .string("object"), "required": .array([.string("items")])]))]
    var ran: [ToolCall] = []
    var grew: [(call: ToolCall, piece: String, ranBefore: Int)] = []
    var results: [ToolResult] = []
    var alone = false
    var attach = true
    func context() -> String { "size: 4 by 2" }
    func run(_ call: ToolCall) async -> ToolResult {
        ran.append(call)
        return results.isEmpty ? .final("2 drafts") : results.removeFirst()
    }
    func callGrew(_ call: ToolCall, piece: String) { grew.append((call, piece, ran.count)) }
    var offersConnect: Bool { true }
    var bridgeDefaultURL: String? { nil }
    var asksAlone: Bool { alone }
    var showsAttach: Bool { attach }
}

/// One tool call, played by the two test servers and carried through the whole ChatSession over real local sockets: the bridge's
/// format and Anthropic's. No AI, no real key; `allowOnlyThisMachine` fails the test on any request that leaves this machine.
@MainActor
final class AskToolTests: XCTestCase {
    enum Path: String, CaseIterable { case bridge, anthropic }

    static let drafts = JSONValue.object(["items": .array([
        .object(["name": .string("Guard \u{1F419} \"one\""), "rows": .array([.string(".11."), .string("1..1")])]),
        .object(["name": .string("Ink"), "rows": .array([.string("2222"), .string("....")]), "mirror": .bool(true)]),
    ])])

    private struct Rig {
        let session: ChatSession
        let host: DraftsHost
        let bridge = StubBridge()
        let company = StubAnthropic()
        let path: Path
        func queue(_ r: StubReply) { path == .bridge ? bridge.queueAsk(r) : company.queue(r) }
        var asks: [StubBridge.Recorded] {
            path == .bridge ? bridge.requests(method: "POST", pathPrefix: "/v1/chat/completions") : company.requests(method: "POST", pathPrefix: "/v1/messages")
        }
        var bodies: [JSONValue] { asks.compactMap { JSONValue.parse($0.body) } }
        /// The messages of an ask, without the system one (Anthropic's is not in the list).
        func turns(_ i: Int) -> [JSONValue] { (bodies[i]["messages"]?.array ?? []).filter { $0["role"]?.string != "system" } }
    }

    override func setUp() async throws { ConnectFixture.begin(); allowOnlyThisMachine() }
    override func tearDown() async throws { AIConnect.addressOverride = nil; ConnectFixture.end() }

    private func rig(_ path: Path) throws -> Rig {
        let host = DraftsHost()
        let box = ConfigBox()
        let s = ChatSession(host: host, sessionKey: "k", store: ChatStore(directory: tmpDir(), sessionKey: "k"), config: { box.config })
        let r = Rig(session: s, host: host, path: path)
        if path == .bridge {
            try r.bridge.start()
            box.config = BridgeConfig(baseURL: URL(string: r.bridge.url)!, sessionKey: "k")
        } else {
            try r.company.start()
            AIConnect.addressOverride = r.company.address
            try AIConnect.save(.anthropic, key: StubAnthropic.key, model: StubAnthropic.model)
            AIConnect.consent(.anthropic)
        }
        addTeardownBlock { r.bridge.stop(); r.company.stop() }
        return r
    }
    private final class ConfigBox { var config = ConnectFixture.noBridge }

    private func each(_ body: (Rig) async throws -> Void) async throws {
        for p in Path.allCases {
            AIConnect.addressOverride = nil
            if p == .bridge { try? AIConnect.disconnect() }
            try await body(try rig(p))
        }
    }

    // MARK: a whole call

    func testADraftsCallGoesEndToEnd() async throws {
        try await each { r in
            r.queue(.tool("drafts", Self.drafts))
            await r.session.send("an octopus").value
            XCTAssertEqual(r.host.ran.map(\.name), ["drafts"], r.path.rawValue)
            XCTAssertEqual(r.host.ran.first.flatMap { JSONValue.parse($0.arguments) }, Self.drafts, r.path.rawValue)
            XCTAssertEqual(r.session.messages.last?.text, "2 drafts")
            XCTAssertEqual(r.session.messages.last?.role, .assistant)
            XCTAssertFalse(r.session.busy)
            XCTAssertEqual(r.asks.count, 1, "a final result needs no second round")
            let tool = r.bodies[0]["tools"]?[0]
            XCTAssertEqual(tool?["function"]?["name"]?.string ?? tool?["name"]?.string, "drafts")
        }
    }

    /// Words before the call, a result that goes back to the model, then the last words.
    func testAResultGoesBackAndTheAnswerComes() async throws {
        try await each { r in
            r.host.results = [.result("draft 2 has no pixels")]
            r.queue(.tool("drafts", Self.drafts, saying: "Drawing."))
            r.queue(.text("Sorry about that."))
            await r.session.send("an octopus").value
            XCTAssertEqual(r.host.ran.count, 1, r.path.rawValue)
            XCTAssertEqual(r.session.messages.last?.text, "Sorry about that.")
            XCTAssertEqual(r.asks.count, 2)
            XCTAssertTrue(r.asks[1].body.contains("draft 2 has no pixels"))
            XCTAssertTrue(r.asks[1].body.contains(r.host.ran[0].id), "the result names its call")
        }
    }

    func testASlowCallArrivesWhole() async throws {
        try await each { r in
            r.queue(.tool("drafts", Self.drafts).slow(pieces: 5, pause: 0.03))
            let t0 = Date()
            await r.session.send("an octopus").value
            XCTAssertGreaterThan(Date().timeIntervalSince(t0), 0.12, r.path.rawValue)
            XCTAssertEqual(r.host.ran.first.flatMap { JSONValue.parse($0.arguments) }, Self.drafts, r.path.rawValue)
        }
    }

    // MARK: a call while it is written

    func testACallIsShownWhileItIsWritten() async throws {
        try await each { r in
            r.queue(.tool("drafts", Self.drafts, saying: "Drawing.").slow(pieces: 6, pause: 0.03).inPieces())
            await r.session.send("an octopus").value
            let name = r.path.rawValue
            XCTAssertGreaterThan(r.host.grew.count, 3, name)
            XCTAssertTrue(r.host.grew.allSatisfy { $0.ranBefore == 0 }, "every piece comes before the whole call: \(name)")
            var soFar = ""
            for g in r.host.grew { soFar += g.piece; XCTAssertEqual(g.call.arguments, soFar, name); XCTAssertEqual(g.call.name, "drafts", name) }
            XCTAssertEqual(r.host.ran.map(\.arguments), [Self.drafts.text], name)
            XCTAssertEqual(soFar, Self.drafts.text, "the pieces are the whole, letter for letter: \(name)")
            XCTAssertEqual(Set(r.host.grew.map(\.call.id)), [r.host.ran[0].id], name)
        }
    }

    /// Cut off or stopped after some pieces: the call never runs.
    func testACallCutOffAfterItsPiecesIsNotRun() async throws {
        for cut in [StubReply.Ending.dropped, .tokenLimit, .refused] {
            try await each { r in
                r.queue(.tool("drafts", Self.drafts).ending(cut).inPieces())
                await r.session.send("an octopus").value
                XCTAssertFalse(r.host.grew.isEmpty, "\(r.path) \(cut)")
                XCTAssertTrue(r.host.ran.isEmpty, "\(r.path) \(cut)")
                XCTAssertEqual(r.session.messages.last?.role, .note, "\(r.path) \(cut)")
            }
        }
        try await each { r in
            r.queue(.tool("drafts", Self.drafts).slow(pieces: 40, pause: 0.05).inPieces())
            let t = r.session.send("an octopus")
            for _ in 0..<300 where r.host.grew.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
            r.session.stop()
            let n = r.host.grew.count
            await t.value
            XCTAssertGreaterThan(n, 0, r.path.rawValue)
            XCTAssertEqual(r.host.grew.count, n, "nothing more after Stop: \(r.path)")
            XCTAssertTrue(r.host.ran.isEmpty, r.path.rawValue)
            XCTAssertEqual(r.session.messages.last?.text, "stopped", r.path.rawValue)
        }
    }

    /// The parser with the bridge's own events: a piece is never counted twice, two calls stay apart, and without the pieces
    /// the rest is what it was.
    func testTheBridgesPiecesBesideTheWholeCalls() {
        func piece(_ i: Int, _ args: String) -> String { chunk(#"{"tool_call_piece":{"index":\#(i),"id":"c\#(i)","name":"f\#(i)","arguments":\#(JSONValue.string(args).text)}}"#) }
        func whole(_ i: Int, _ args: String) -> String { chunk(#"{"tool_calls":[{"index":\#(i),"id":"c\#(i)","function":{"name":"f\#(i)","arguments":\#(JSONValue.string(args).text)}}]}"#) }
        let end = [whole(0, #"{"a":1}"#), whole(1, #"{"b":2}"#), stopChunk, "data: [DONE]"]
        func p(_ i: Int, _ args: String) -> BridgeEvent { .toolCallPiece(ToolCallPiece(index: i, id: "c\(i)", name: "f\(i)", arguments: args)) }
        let calls: [BridgeEvent] = [.toolCalls([ToolCall(id: "c0", name: "f0", arguments: #"{"a":1}"#), ToolCall(id: "c1", name: "f1", arguments: #"{"b":2}"#)]), .done]
        XCTAssertEqual(parse([piece(0, #"{"a":"#), piece(0, "1}"), piece(1, #"{"b":2}"#)] + end), [p(0, #"{"a":"#), p(0, "1}"), p(1, #"{"b":2}"#)] + calls)
        XCTAssertEqual(parse(end), [p(0, #"{"a":1}"#), p(1, #"{"b":2}"#)] + calls)
    }

    func testEffortGoesToTheBridgeAlone() {
        var c = ConnectFixture.bridge
        XCTAssertNil(BridgeClient(config: c).body(system: "S", messages: [], tools: [])["effort"], "not asked for: the body of before")
        c.effort = .low
        XCTAssertEqual(BridgeClient(config: c).body(system: "S", messages: [], tools: [])["effort"], .string("low"))
        c.providerId = "openai"
        XCTAssertNil(BridgeClient(config: c).body(system: "S", messages: [], tools: [])["effort"], "never to an AI company")
    }

    // MARK: nothing changes

    func testStopInTheMiddleChangesNothing() async throws {
        try await each { r in
            r.queue(.tool("drafts", Self.drafts).slow(pieces: 40, pause: 0.05))
            let t = r.session.send("an octopus")
            for _ in 0..<200 where r.asks.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
            try await Task.sleep(nanoseconds: 200_000_000)   // some of the call is here
            XCTAssertTrue(r.session.busy, r.path.rawValue)
            r.session.stop()
            await t.value
            XCTAssertTrue(r.host.ran.isEmpty, r.path.rawValue)
            XCTAssertFalse(r.session.busy)
            XCTAssertEqual(r.session.messages.map(\.role), [.user, .note])
            XCTAssertEqual(r.session.messages.last?.text, "stopped")
            if r.path == .bridge {
                for _ in 0..<200 where r.bridge.requests(method: "DELETE", pathPrefix: "/v1/jobs/").isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
                XCTAssertEqual(r.bridge.requests(method: "DELETE", pathPrefix: "/v1/jobs/").count, 1, "the bridge is told to stop too")
            }
        }
    }

    /// Cut off by a lost connection, by the model's length limit, or by a refusal half way: the host never sees the call.
    func testACutOffCallIsNeverRun() async throws {
        for cut in [StubReply.Ending.dropped, .tokenLimit, .refused] {
            try await each { r in
                r.queue(.tool("drafts", Self.drafts, saying: "Drawing.").ending(cut))
                await r.session.send("an octopus").value
                let name = "\(r.path.rawValue) \(cut)"
                XCTAssertTrue(r.host.ran.isEmpty, name)
                XCTAssertFalse(r.session.busy, name)
                XCTAssertEqual(r.session.messages.last?.role, .note, name)
                if cut == .tokenLimit { XCTAssertEqual(r.session.messages.last?.text, BridgeEvent.cutOffWords, name) }
                if cut == .refused { XCTAssertEqual(r.session.messages.last?.text, BridgeEvent.declinedWords, name) }
                XCTAssertEqual(r.asks.count, 1, name)
            }
        }
    }

    /// The bridge's own cut-off reply (tests/fixtures/cut-off-call.json; tests/tool-call-cut.test.mjs holds the bridge to it),
    /// played through ChatSession; and `StubReply` ends a cut-off call in the same way.
    func testTheBridgesOwnCutOffReplyRunsNothing() async throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let f = try XCTUnwrap(JSONValue.parse(String(contentsOf: root.appendingPathComponent("tests/fixtures/cut-off-call.json"), encoding: .utf8)))
        let events = try XCTUnwrap(f["events"]?.array)
        let t = FakeTransport { _, _ in (200, events.map { "data: " + $0.text } + ["data: [DONE]"]) }
        let host = DraftsHost()
        let s = ChatSession(host: host, sessionKey: "k", store: ChatStore(directory: tmpDir(), sessionKey: "k"), transport: t, config: { ConnectFixture.bridge })
        await s.send("an octopus").value
        XCTAssertTrue(host.ran.isEmpty)
        XCTAssertFalse(s.busy)
        XCTAssertFalse(s.hasPending)
        XCTAssertEqual(s.messages.map(\.role), [.user, .assistant, .note])
        XCTAssertEqual(s.messages.last?.text, BridgeEvent.cutOffWords)
        XCTAssertEqual(t.requests.count, 1)
        let stub = StubReply.tool("drafts", Self.drafts, saying: "Drawing.").ending(.tokenLimit).bridgeEvents(job: "j")
        XCTAssertEqual(stub.suffix(2).first, "data: " + events.last!.text + "\n\n")
        XCTAssertFalse(stub.joined().contains("tool_calls"))
    }

    /// A cut can fall where the text so far happens to be valid JSON: the ending decides, not the text.
    func testACutOffCallThatParsesIsStillNotRun() async throws {
        let whole = #"{"items":[]}"#.replacingOccurrences(of: "\"", with: "\\\"")
        XCTAssertEqual(parse([chunk("{\"tool_calls\":[{\"index\":0,\"id\":\"c\",\"function\":{\"name\":\"drafts\",\"arguments\":\"\(whole)\"}}]}", finish: "length"), "data: [DONE]"]),
                       [.toolCallPiece(ToolCallPiece(index: 0, id: "c", name: "drafts", arguments: #"{"items":[]}"#)), .error(BridgeEvent.cutOffWords), .done])
        var p = AnthropicSSEParser()
        let out = [
            #"data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t","name":"drafts","input":{}}}"#,
            #"data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"items\":[]}"}}"#,
            #"data: {"type":"content_block_stop","index":0}"#,
            #"data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}"#, #"data: {"type":"message_stop"}"#,
        ].flatMap { p.feed($0) }
        XCTAssertEqual(out, [.toolCallPiece(ToolCallPiece(index: 0, id: "t", name: "drafts", arguments: #"{"items":[]}"#)), .error(BridgeEvent.cutOffWords), .done])
    }

    /// Words alone that hit the limit still show, with no note, as before.
    func testCutOffWordsAloneStayAsBefore() async throws {
        try await each { r in
            r.queue(.text("abcdef").ending(.tokenLimit))
            await r.session.send("hi").value
            XCTAssertEqual(r.session.messages.last?.text, "abc", r.path.rawValue)
            XCTAssertEqual(r.session.messages.last?.role, .assistant)
        }
    }

    func testARefusalSaysSo() async throws {
        try await each { r in
            r.queue(.refusal)
            await r.session.send("an octopus").value
            XCTAssertTrue(r.host.ran.isEmpty)
            XCTAssertEqual(r.session.messages.last?.text, BridgeEvent.declinedWords, r.path.rawValue)
        }
    }

    /// A finished call whose JSON is broken reaches the host as it was written (never as an empty `{}`), so the host can refuse it,
    /// and its answer goes back to the model.
    func testABrokenCallReachesTheHostAsWritten() async throws {
        let broken = #"{"items":[{"name":"Guard","rows":[".11."#
        try await each { r in
            r.host.results = [.result("those drafts are not JSON")]
            r.queue(.tool("drafts", raw: broken))
            r.queue(.text("Again."))
            await r.session.send("an octopus").value
            XCTAssertEqual(r.host.ran.map(\.arguments), [broken], r.path.rawValue)
            XCTAssertNil(JSONValue.parse(r.host.ran[0].arguments))
            XCTAssertEqual(r.session.messages.last?.text, "Again.", r.path.rawValue)
        }
    }

    // MARK: host options

    func testTheOptionsAreOffByDefault() {
        let h = FakeHost()
        XCTAssertTrue(h.showsAttach)
        XCTAssertFalse(h.asksAlone)
    }

    func testAnAskCarriesTheEarlierChatUnlessTheHostAsksAlone() async throws {
        try await each { r in
            r.queue(.text("one")); r.queue(.text("two")); r.queue(.text("three"))
            await r.session.send("first").value
            await r.session.send("second").value
            XCTAssertEqual(r.turns(1).count, 3, "\(r.path.rawValue): the default sends the chat so far")
            XCTAssertTrue(r.bridge.requests(method: "DELETE", pathPrefix: "/").isEmpty, "nothing extra is sent")
            r.host.alone = true
            await r.session.send("third").value
            XCTAssertEqual(r.turns(2).count, 1, r.path.rawValue)
            XCTAssertFalse(r.asks[2].body.contains("second"), r.path.rawValue)
            XCTAssertTrue(r.asks[2].body.contains("size: 4 by 2"), "the app's own facts still go")
            XCTAssertEqual(r.session.messages.last?.text, "three")
            if r.path == .bridge {   // the bridge remembers a chat by its key: this ask has another
                XCTAssertEqual(r.asks.prefix(2).map { $0.headers["x-nr-song"] }, ["k", "k"])
                XCTAssertNotEqual(r.asks[2].headers["x-nr-song"], "k")
            }
        }
    }

    /// Alone, the second round of the same ask still has the first one, in the same session on the bridge; the next ask has another.
    func testAskingAloneKeepsItsOwnToolRound() async throws {
        try await each { r in
            r.host.alone = true
            r.host.results = [.result("try again")]
            r.queue(.tool("drafts", Self.drafts)); r.queue(.text("ok"))
            await r.session.send("an octopus").value
            await r.session.send("a crab").value
            XCTAssertEqual(r.turns(1).count, 3, r.path.rawValue)
            XCTAssertEqual(r.turns(2).count, 1, r.path.rawValue)
            guard r.path == .bridge else { return }
            let keys = r.asks.map { $0.headers["x-nr-song"] ?? "" }
            XCTAssertEqual(keys[0], keys[1])
            XCTAssertNotEqual(keys[1], keys[2])
            XCTAssertTrue(keys.allSatisfy { $0.hasPrefix("k-ask-") }, "\(keys)")
            for _ in 0..<200 where r.bridge.requests(method: "DELETE", pathPrefix: "/v1/sessions/").count < 2 { try await Task.sleep(nanoseconds: 10_000_000) }
            XCTAssertEqual(r.bridge.requests(method: "DELETE", pathPrefix: "/v1/sessions/").map(\.path).sorted(),
                           [keys[1], keys[2]].map { "/v1/sessions/" + $0 }.sorted(), "each is forgotten after its ask")
        }
    }

    func testHidingAttachTakesNoPicture() async throws {
        let host = DraftsHost()
        let m = AIWindowModel(host: host, sessionKey: "attach-" + UUID().uuidString, config: { ConnectFixture.noBridge },
                              directory: tmpDir(), defaults: ConnectFixture.defaults)
        XCTAssertTrue(m.takesPictures)
        host.attach = false
        XCTAssertFalse(m.takesPictures)
        let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!
        await m.paste([NSItemProvider(item: png as NSData, typeIdentifier: UTType.png.identifier),
                       NSItemProvider(object: "an octopus" as NSString)])
        XCTAssertEqual(m.draft, "an octopus", "words still paste")
        XCTAssertTrue(m.shots.shots.isEmpty)
        XCTAssertEqual(m.shots.uploading, 0)
    }

    // MARK: the stand-in company

    func testTheStandInRefusesWhatTheRealOneWould() async throws {
        let stub = StubAnthropic(); try stub.start(); defer { stub.stop() }
        func post(_ body: String, key: String? = StubAnthropic.key, version: String? = AnthropicWire.version) async throws -> (Int, JSONValue?) {
            var r = URLRequest(url: URL(string: stub.url + "/v1/messages")!)
            r.httpMethod = "POST"; r.httpBody = Data(body.utf8)
            r.setValue(key, forHTTPHeaderField: "x-api-key"); r.setValue(version, forHTTPHeaderField: "anthropic-version")
            let (d, resp) = try await URLSession.shared.data(for: r)
            return ((resp as! HTTPURLResponse).statusCode, JSONValue.parse(String(decoding: d, as: UTF8.self)))
        }
        let hi = #"{"role":"user","content":"hi"}"#
        func body(_ messages: String, max: String = #""max_tokens":10,"#) -> String { #"{"model":"m","stream":true,\#(max)"messages":[\#(messages)]}"# }
        let noKey = try await post(body(hi), key: nil)
        XCTAssertEqual(noKey.0, 401); XCTAssertEqual(noKey.1?["error"]?["type"]?.string, "authentication_error")
        let otherKey = try await post(body(hi), key: "another-key")
        XCTAssertEqual(otherKey.0, 401, "only the made-up test key is taken")
        let noVersion = try await post(body(hi), version: nil)
        XCTAssertEqual(noVersion.0, 400)
        let noMax = try await post(body(hi, max: ""))
        XCTAssertEqual(noMax.0, 400); XCTAssertEqual(noMax.1?["error"]?["type"]?.string, "invalid_request_error")
        let orphan = try await post(body(hi + #",{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"drafts","input":{}}]},"# + hi))
        XCTAssertEqual(orphan.0, 400, "a tool call with no result after it")
        let good = try await post(body(hi))
        XCTAssertEqual(good.0, 200)
    }

    // MARK: the guard

    func testTheGuardStopsWhatLeavesThisMachine() async throws {
        LocalOnlyGuard.reset()
        // ".invalid" is reserved and never resolves, so even a broken guard sends nothing anywhere.
        let away = URL(string: "https://outside.invalid/v1/messages")!
        for s in [URLSession.shared, URLSession(configuration: .default), URLSession(configuration: .ephemeral)] {
            do { _ = try await s.data(from: away); XCTFail("must fail") } catch {}
        }
        XCTAssertEqual(LocalOnlyGuard.refused, Array(repeating: "outside.invalid", count: 3))
        do { _ = try await URLSessionTransport().send(URLRequest(url: away)); XCTFail("must fail") } catch {}
        XCTAssertEqual(LocalOnlyGuard.refused.count, 4)

        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let (_, resp) = try await URLSession(configuration: .default).data(from: URL(string: stub.url + "/v1/status")!)
        XCTAssertEqual((resp as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertEqual(LocalOnlyGuard.refused.count, 4, "this machine is let through")
        stub.setRedirect("/v1/usage", to: away.absoluteString)
        _ = try? await URLSession(configuration: .default).data(from: URL(string: stub.url + "/v1/usage")!)
        XCTAssertEqual(LocalOnlyGuard.refused.count, 5, "a redirect away from this machine too")
        LocalOnlyGuard.reset()   // these were meant: the teardown fails on any left
    }

    func testWhatCountsAsThisMachine() {
        for u in ["http://127.0.0.1:9", "http://localhost:1/x", "http://[::1]:80/", "ws://127.0.0.2/", "file:///tmp/x", "data:,x"] {
            XCTAssertTrue(LocalOnlyGuard.isLocal(URL(string: u)!), u)
        }
        for u in ["https://api.anthropic.com/v1/messages", "http://127.0.0.1.example.com/", "http://localhost.example.com", "http://192.168.1.2/", "http://10.0.0.1", "http://127.evil.example"] {
            XCTAssertFalse(LocalOnlyGuard.isLocal(URL(string: u)!), u)
        }
    }

    func testTheGuardGoesAway() {
        LocalOnlyGuard.uninstall()
        XCTAssertFalse((URLSessionConfiguration.default.protocolClasses ?? []).contains { $0 == LocalOnlyGuard.self })
        LocalOnlyGuard.install()
        XCTAssertTrue((URLSessionConfiguration.default.protocolClasses ?? []).contains { $0 == LocalOnlyGuard.self })
    }
}
