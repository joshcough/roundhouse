import XCTest
@testable import BridgeChat

/// "Connect your AI" (paste a key): each AI company's documented wire, played by FakeTransport. No real company, no real key,
/// no cost: the key is the fake "sk-test-not-real".
@MainActor
final class ProviderTests: XCTestCase {
    nonisolated static let key = "sk-test-not-real"

    override func setUp() async throws { ConnectFixture.begin() }
    override func tearDown() async throws { ConnectFixture.end() }

    func cfg(_ url: String, _ provider: String?, key: String? = ProviderTests.key, model: String = "m1") -> BridgeConfig {
        BridgeConfig(baseURL: URL(string: url)!, token: key, model: model, sessionKey: "song-1", providerId: provider)
    }

    func testTheFourCompanies() {
        XCTAssertEqual(AIProvider.all.map(\.id), ["anthropic", "openai", "google", "openrouter"])
        XCTAssertEqual(AIProvider.all.map(\.name), ["Anthropic", "OpenAI", "Google", "OpenRouter"])
        for p in AIProvider.all {
            XCTAssertTrue(p.url.hasPrefix("https://"))
            XCTAssertEqual(p.keyPage.scheme, "https"); XCTAssertEqual(p.pricePage.scheme, "https")
            XCTAssertTrue(p.hosts.contains(URL(string: p.url)!.host!))
        }
        XCTAssertEqual(AIProvider.byId("google")?.name, "Google")
        XCTAssertNil(AIProvider.byId("nope"))
    }

    /// Only a saved company id makes a provider config: a bridge address that happens to be a company's stays the bridge's.
    func testOnlyTheSavedIdMakesAProvider() {
        XCTAssertEqual(cfg("http://127.0.0.1:9", "google").provider?.id, "google")
        XCTAssertNil(cfg("https://api.openai.com/v1", nil).provider)
        XCTAssertNil(BridgeConfig(baseURL: URL(string: "https://mac.example/claude")!, sessionKey: "k").provider)
    }

    func testApiURLAddsV1Once() {
        func u(_ b: String, _ p: String) -> String { AIProvider.apiURL(URL(string: b)!, p).absoluteString }
        XCTAssertEqual(u("https://api.anthropic.com", "/v1/messages"), "https://api.anthropic.com/v1/messages")
        XCTAssertEqual(u("https://api.openai.com/v1/", "/v1/models"), "https://api.openai.com/v1/models")
        XCTAssertEqual(u("https://generativelanguage.googleapis.com/v1beta/openai", "/v1/chat/completions"), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions")
        XCTAssertEqual(u("https://openrouter.ai/api/v1", "/v1/models"), "https://openrouter.ai/api/v1/models")
    }

    func testModelPick() {
        XCTAssertEqual(AIProvider.anthropic.pick(["claude-haiku-4-5", "claude-sonnet-4-6", "claude-sonnet-5-5"], saved: nil), "claude-sonnet-5-5")
        XCTAssertEqual(AIProvider.openai.pick(["text-embedding-3-small", "gpt-4o-audio-preview", "gpt-5-mini", "gpt-5-mini-2025-08-07", "gpt-5"], saved: nil), "gpt-5-mini")
        XCTAssertEqual(AIProvider.google.pick(["gemini-2.0-flash", "gemini-2.5-flash", "gemini-2.5-flash-lite"], saved: nil), "gemini-2.5-flash")
        XCTAssertEqual(AIProvider.openrouter.pick(["anthropic/claude-sonnet-4.5:free", "anthropic/claude-sonnet-4.5"], saved: nil), "anthropic/claude-sonnet-4.5")
        XCTAssertEqual(AIProvider.openai.pick(["gpt-5", "gpt-5-mini"], saved: "gpt-5"), "gpt-5", "a saved model the company still lists stays")
        XCTAssertEqual(AIProvider.openai.pick(["gpt-5-mini"], saved: "gone"), "gpt-5-mini")
        XCTAssertEqual(AIProvider.openai.pick([], saved: nil), "")
    }

    func testWords() {
        XCTAssertTrue(AIProvider.openai.words(status: 401, message: "Incorrect API key provided: sk-te****").contains("refused that key"))
        XCTAssertFalse(AIProvider.openai.words(status: 401, message: "Incorrect API key provided: sk-te****").contains("sk-"), "a company's 401 text (which echoes the key) is never shown")
        XCTAssertTrue(AIProvider.anthropic.words(status: 429, message: "Your credit balance is too low").contains("out of credit"))
        XCTAssertTrue(AIProvider.anthropic.words(status: 429, message: nil).contains("too many requests"))
        XCTAssertTrue(AIProvider.openai.words(status: 503, message: nil).contains("trouble"))
        XCTAssertTrue(BridgeError.unreachable.words(for: .google).contains("Google could not be reached"))
        XCTAssertEqual(BridgeError.unreachable.words(for: nil), BridgeError.unreachable.words)
        for e in [BridgeError.unreachable, .timeout, .interrupted, .http(401, nil), .http(500, nil), .badResponse] {
            let w = e.words(for: .openai).lowercased()
            for bad in ["bridge", "mac", "relay", "tailscale"] { XCTAssertFalse(w.contains(bad), "\(e): \(w)") }
        }
    }

    /// The OpenAI-shaped companies: the path under the company's address, Bearer only, no x-nr-* header, Google's "models/" dropped.
    func testOpenAIShapedCompaniesSendOnlyTheirOwnAuth() async throws {
        for (id, base) in [("openai", "/v1"), ("google", "/v1beta/openai"), ("openrouter", "/api/v1")] {
            let t = FakeTransport { req, _ in
                if req.url!.path.hasSuffix("/models") { return (200, [#"{"data":[{"id":"models/gemini-2.5-flash"},{"id":"gpt-5-mini"}]}"#]) }
                return (200, [content("Hi"), stopChunk, "data: [DONE]"])
            }
            let c = BridgeClient(config: cfg("http://127.0.0.1:9" + base, id), transport: t)
            let ids = try await c.models()
            XCTAssertEqual(ids.first, id == "google" ? "gemini-2.5-flash" : "models/gemini-2.5-flash")
            var text = ""
            for try await e in c.stream(body: c.body(system: "S", messages: [.object(["role": .string("user"), "content": .string("q")])], tools: []), job: "j1") {
                if case .delta(let d) = e { text += d }
            }
            XCTAssertEqual(text, "Hi")
            XCTAssertEqual(t.requests.map { $0.url!.path }, [base + "/models", base + "/chat/completions"])
            for r in t.requests {
                XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer \(Self.key)")
                XCTAssertNil(r.value(forHTTPHeaderField: "x-api-key"))
                XCTAssertFalse((r.allHTTPHeaderFields ?? [:]).keys.contains { $0.lowercased().hasPrefix("x-nr") }, id)
            }
            // a company has none of the bridge's routes: each answers here, with no request at all
            let before = t.requests.count
            let st = try await c.job("j1")
            XCTAssertEqual(st, .notFound)
            await c.stop(job: "j1")
            _ = try? await c.postTerminal("x")
            _ = try? await c.desk(since: 0)
            _ = try? await c.registerPush(Data("{}".utf8))
            XCTAssertEqual(t.requests.count, before, id)
        }
    }

    /// No model chosen yet: the company's own list is read and its preferred one goes in the body.
    func testAnEmptyModelIsPickedFromTheCompanysList() async throws {
        let t = FakeTransport { req, _ in
            req.url!.path.hasSuffix("/models") ? (200, [#"{"data":[{"id":"gpt-5"},{"id":"gpt-5-mini"}]}"#]) : (200, [content("Hi"), stopChunk, "data: [DONE]"])
        }
        let c = BridgeClient(config: cfg("https://api.openai.com/v1", "openai", model: ""), transport: t)
        for try await _ in c.stream(body: c.body(system: "S", messages: [], tools: []), job: "j") {}
        XCTAssertEqual(t.bodies().last?["model"]?.string, "gpt-5-mini")
    }

    func testUnnumberedToolCallsStayApart() {
        var p = SSEParser()
        _ = p.feed(#"data: {"choices":[{"delta":{"tool_calls":[{"id":"a","function":{"name":"f","arguments":"{}"}}]}}]}"#)
        _ = p.feed(#"data: {"choices":[{"delta":{"tool_calls":[{"id":"b","function":{"name":"g","arguments":"{}"}}]}}]}"#)
        let out = p.feed(#"data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#)
        XCTAssertEqual(out, [.toolCalls([ToolCall(id: "a", name: "f", arguments: "{}"), ToolCall(id: "b", name: "g", arguments: "{}")])])
    }

    /// An unnumbered call sent in pieces (the id only on the first) is one call.
    func testUnnumberedPiecesOfOneCallJoin() {
        var p = SSEParser()
        _ = p.feed(#"data: {"choices":[{"delta":{"tool_calls":[{"id":"a","function":{"name":"f","arguments":"{\"x\":"}}]}}]}"#)
        _ = p.feed(#"data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"1}"}}]}}]}"#)
        let out = p.feed(#"data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#)
        XCTAssertEqual(out, [.toolCalls([ToolCall(id: "a", name: "f", arguments: #"{"x":1}"#)])])
    }

    /// Numbered calls (the stream of a bridge from before the pieces): the whole call is its one piece.
    func testNumberedToolCallsUnchanged() {
        let ev = parse([callChunk(args: #"{"a":1}"#), "data: [DONE]"])
        XCTAssertEqual(ev, [.toolCallPiece(ToolCallPiece(index: 0, id: "call_1", name: "act", arguments: #"{"a":1}"#)),
                            .toolCalls([ToolCall(id: "call_1", name: "act", arguments: #"{"a":1}"#)]), .done])
    }

    static func anthropicTurn(_ blocks: [String]) -> [String] {
        ["event: message_start", #"data: {"type":"message_start","message":{"id":"msg_1","role":"assistant","content":[]}}"#] + blocks
            + ["data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"\(blocks.contains { $0.contains("tool_use") } ? "tool_use" : "end_turn")\"}}", #"data: {"type":"message_stop"}"#]
    }

    func testAnthropicParser() {
        var p = AnthropicSSEParser()
        let lines = Self.anthropicTurn([
            #"data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
            #"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}"#,
            #"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}"#,
            #"data: {"type":"content_block_stop","index":0}"#,
        ])
        let ev = lines.flatMap { p.feed($0) }
        XCTAssertEqual(ev, [.delta("Hel"), .delta("lo"), .done])
        XCTAssertTrue(p.finished)

        var e = AnthropicSSEParser()
        XCTAssertEqual(e.feed(#"data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#), [.error("Overloaded"), .done])

        var r = AnthropicSSEParser()
        let refusal = ["event: message_start", #"data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}"#, #"data: {"type":"message_stop"}"#]
        XCTAssertEqual(refusal.flatMap { r.feed($0) }, [.error("The model declined to answer that."), .done])
    }

    func testAnthropicBody() {
        let b = AnthropicWire.body(fromOpenAI: .object([
            "model": .string("claude-x"),
            "messages": .array([
                .object(["role": .string("system"), "content": .string("S")]),
                .object(["role": .string("user"), "content": .array([
                    .object(["type": .string("text"), "text": .string("look")]),
                    .object(["type": .string("image_url"), "image_url": .object(["url": .string("data:image/png;base64,QUJD")])]),
                ])]),
            ]),
            "tools": .array([]),
        ]))
        XCTAssertEqual(b["system"]?.string, "S")
        XCTAssertNil(b["tools"])
        XCTAssertEqual(b["messages"]?[0]?["content"]?[1]?["source"]?["media_type"]?.string, "image/png")
        XCTAssertEqual(b["messages"]?[0]?["content"]?[1]?["source"]?["data"]?.string, "QUJD")
        // the Anthropic-only field never goes to an OpenAI-shaped server
        let s = AnthropicWire.strip(.object(["messages": .array([.object(["role": .string("assistant"), AnthropicWire.blocksKey: .array([])])])]))
        XCTAssertNil(s["messages"]?[0]?[AnthropicWire.blocksKey])
    }

    /// Anthropic's Messages wire through the whole chat loop: x-api-key, system on top, tools as input_schema; the tool round
    /// sends the thinking + tool_use blocks back unchanged and the result as a tool_result. Never the browser-access header.
    func testAnthropicToolRoundThroughChatSession() async throws {
        let round1 = Self.anthropicTurn([
            #"data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}"#,
            #"data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"look"}}"#,
            #"data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig=="}}"#,
            #"data: {"type":"content_block_stop","index":0}"#,
            #"data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}"#,
            #"data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Checking."}}"#,
            #"data: {"type":"content_block_stop","index":1}"#,
            #"data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"act","input":{}}}"#,
            #"data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"do\":"}}"#,
            #"data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\"x\"}"}}"#,
            #"data: {"type":"content_block_stop","index":2}"#,
        ])
        let round2 = Self.anthropicTurn([
            #"data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
            #"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done."}}"#,
            #"data: {"type":"content_block_stop","index":0}"#,
        ])
        let t = FakeTransport { _, n in (200, n == 0 ? round1 : round2) }
        let host = ConnectHost()
        host.results = [.result("ok")]
        ConnectFixture.connect(.anthropic, model: "claude-sonnet-5-5")
        AIConnect.consent(.anthropic)
        let s = ChatSession(host: host, sessionKey: "k", store: ChatStore(directory: tmpDir(), sessionKey: "k"), transport: t,
                            config: { ConnectFixture.noBridge })
        await s.send("hello").value
        XCTAssertEqual(s.messages.last?.text, "Done.")
        XCTAssertEqual(host.ran.map(\.name), ["act"])
        XCTAssertEqual(t.requests.map { $0.url!.absoluteString }, ["https://api.anthropic.com/v1/messages", "https://api.anthropic.com/v1/messages"])
        for r in t.requests {
            XCTAssertEqual(r.value(forHTTPHeaderField: "x-api-key"), Self.key)
            XCTAssertEqual(r.value(forHTTPHeaderField: "anthropic-version"), "2023-06-01")
            XCTAssertNil(r.value(forHTTPHeaderField: "Authorization"))
            XCTAssertNil(r.value(forHTTPHeaderField: "anthropic-dangerous-direct-browser-access"), "a browser-only header: never from the app")
            XCTAssertFalse((r.allHTTPHeaderFields ?? [:]).keys.contains { $0.lowercased().hasPrefix("x-nr") })
        }
        let b = t.bodies()
        XCTAssertEqual(b[0]["model"]?.string, "claude-sonnet-5-5")
        XCTAssertEqual(b[0]["system"]?.string, "SYS")
        XCTAssertEqual(b[0]["max_tokens"]?.int, AnthropicWire.maxTokens)
        XCTAssertEqual(b[0]["tools"]?[0]?["input_schema"], .object(["type": .string("object")]))
        XCTAssertEqual(b[0]["messages"]?[0]?["role"]?.string, "user")
        let msgs = b[1]["messages"]!.array!
        XCTAssertEqual(msgs[1]["role"]?.string, "assistant")
        XCTAssertEqual(msgs[1]["content"]?[0], .object(["type": .string("thinking"), "thinking": .string("look"), "signature": .string("sig==")]))
        XCTAssertEqual(msgs[1]["content"]?[2]?["input"], .object(["do": .string("x")]))
        XCTAssertEqual(msgs[2]["content"]?[0], .object(["type": .string("tool_result"), "tool_use_id": .string("toolu_1"), "content": .string("ok")]))
        let raw = String(data: t.requests[0].httpBody!, encoding: .utf8)!
        XCTAssertTrue(raw.contains("\"max_tokens\":8192"), raw)   // an integer on the wire, not 8192.0
    }

    /// The shared wording, word for word: the consent card, the privacy note, the no-key lines. They name the company and the
    /// app's own words, never a server of ours, and no Settings path.
    func testConnectWordsNameNoServer() {
        AIConnect.payloadWords = "this document's text and comments"
        let w = AIConnect.consentWords(.openai)
        XCTAssertEqual(w.title, "Send to OpenAI?")
        XCTAssertEqual(w.body, "Each message sends your question, plus this document's text and comments, from this device straight to OpenAI, using your key. Nothing goes through us. Asked once.")
        XCTAssertEqual(AIConnect.keyNote(.anthropic), "The key stays on this device, in the Keychain. Each message sends your question, plus this document's text and comments, from this device straight to Anthropic. Nothing goes through us. Set a spending limit on their site.")
        XCTAssertEqual(AIConnect.noKeyWords, "No AI is connected yet.")
        XCTAssertEqual(AIConnect.notSentWords(), "Not sent. No AI is connected yet.")
        XCTAssertEqual(AIProvider.google.words(status: 401, message: nil), "Google refused that key. Check it was pasted whole, or make a new one.")
        for text in [w.title, w.body, AIConnect.noKeyWords, AIConnect.notSentWords(), AIConnect.keyNote(.openai), AIConnect.pointerWords, AIConnect.thisDeviceWords] {
            for bad in ["Mac", "relay", "Relay", "Tailscale", "bridge", "Settings"] { XCTAssertFalse(text.contains(bad), "\(bad) in: \(text)") }
        }
    }
}
