import XCTest
@testable import BridgeChat

// MARK: helpers

func sse(_ obj: String) -> String { "data: " + obj }
func chunk(_ delta: String, finish: String? = nil) -> String {
    sse("{\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":\(delta),\"finish_reason\":\(finish.map { "\"\($0)\"" } ?? "null")}]}")
}
func content(_ s: String) -> String { chunk("{\"content\":\"\(s)\"}") }
func callChunk(args: String, id: String = "call_1") -> String {
    let esc = args.replacingOccurrences(of: "\"", with: "\\\"")
    return chunk("{\"tool_calls\":[{\"index\":0,\"id\":\"\(id)\",\"type\":\"function\",\"function\":{\"name\":\"act\",\"arguments\":\"\(esc)\"}}]}", finish: "tool_calls")
}
let stopChunk = chunk("{}", finish: "stop")

final class FakeTransport: ChatTransport, @unchecked Sendable {
    typealias Reply = (status: Int, lines: [String])
    private let box = Box()
    private final class Box: @unchecked Sendable {
        let lock = NSLock(); var requests: [URLRequest] = []
        func add(_ r: URLRequest) -> Int { lock.lock(); defer { lock.unlock() }; requests.append(r); return requests.count - 1 }
        func all() -> [URLRequest] { lock.lock(); defer { lock.unlock() }; return requests }
    }
    var script: (URLRequest, Int) -> Reply
    init(_ script: @escaping (URLRequest, Int) -> Reply) { self.script = script }
    var requests: [URLRequest] { box.all() }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let n = box.add(req)
        let r = script(req, n)
        return (r.status, AsyncThrowingStream { c in r.lines.forEach { c.yield($0) }; c.finish() })
    }
    func bodies() -> [JSONValue] { requests.compactMap { $0.httpBody.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) } } }
}

@MainActor
final class FakeHost: ChatHost {
    var systemPrompt = "SYS"
    var ctx = "fact: 1"
    var appName = "Test App"
    var termCtx: String?
    func terminalContext() -> String? { termCtx }
    var deskOn = false
    var deskLine = ""
    var earlierKey: String?
    var id = "chat"
    var appId: String { id }
    var deskEnabled: Bool { deskOn }
    func deskLabel() -> String { deskLine }
    var earlierSessionKey: String? { earlierKey }
    var single = false
    var showsDesk = false
    var showsEarlierDesk: Bool { showsDesk }
    var singleAI: Bool { single }
    var hideChat = false
    var offersHideChat: Bool { hideChat }
    var bridgeDefaultURL: String? { "https://h.example/claude" }
    var tools = [ToolSpec(name: "act", description: "d", schema: .object(["type": .string("object")]))]
    var results: [ToolResult] = []
    var ran: [ToolCall] = []
    func context() -> String { ctx }
    func run(_ call: ToolCall) async -> ToolResult {
        ran.append(call)
        return results.isEmpty ? .final("ok") : results.removeFirst()
    }
    /// #1189: the song whose chat the fake app has open, and the hand-offs it took (id, text, song, force). Takes a message for the open song, or any with force.
    var open: String?
    var sent: [(Int, String, String, Bool)] = []
    func forwardChat(_ note: InboxNote, force: Bool) -> Bool {
        guard note.song == open || force else { return false }
        if force { open = note.song }
        sent.append((note.id, note.text, note.song ?? "", force))
        return true
    }
}

func tmpDir() -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent("bc-" + UUID().uuidString)
    try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d
}

func parse(_ lines: [String]) -> [BridgeEvent] {
    var p = SSEParser(); return lines.flatMap { p.feed($0) }
}

let cfg = BridgeConfig(baseURL: URL(string: "https://h.example/claude/")!, token: nil, model: "claude-code-sonnet", sessionKey: "app-a")

// MARK: parser

final class ParserTests: XCTestCase {
    func testContentDeltasAndDone() {
        let ev = parse([content("Hel"), content("lo"), "", stopChunk, "data: [DONE]"])
        XCTAssertEqual(ev, [.delta("Hel"), .delta("lo"), .done])
    }
    func testReasoningIsANote() {
        XCTAssertEqual(parse([chunk("{\"reasoning_content\":\"using Read x \"}")]), [.note("using Read x ")])
    }
    func testWholeToolCallInOneChunk() {
        let ev = parse([callChunk(args: "{\"do\":[]}"), "data: [DONE]"])
        XCTAssertEqual(ev, [.toolCallPiece(ToolCallPiece(index: 0, id: "call_1", name: "act", arguments: "{\"do\":[]}")),
                            .toolCalls([ToolCall(id: "call_1", name: "act", arguments: "{\"do\":[]}")]), .done])
    }
    func testArgumentsSplitByIndex() {
        func part(_ head: String, _ a: String, finish: String? = nil) -> String {
            chunk("{\"tool_calls\":[{\"index\":0\(head),\"function\":{\(head.isEmpty ? "" : "\"name\":\"act\",")\"arguments\":\"\(a)\"}}]}", finish: finish)
        }
        let ev = parse([part(",\"id\":\"c9\"", "{\\\"do\\\""), part("", ":[]"), part("", "}", finish: "tool_calls"), "data: [DONE]"])
        XCTAssertEqual(ev, ["{\"do\"", ":[]", "}"].map { .toolCallPiece(ToolCallPiece(index: 0, id: "c9", name: "act", arguments: $0)) }
                       + [.toolCalls([ToolCall(id: "c9", name: "act", arguments: "{\"do\":[]}")]), .done])
    }
    func testTopLevelErrorThenDone() {
        let ev = parse([sse("{\"error\":{\"message\":\"stopped\"}}"), "data: [DONE]"])
        XCTAssertEqual(ev, [.error("stopped"), .done])
    }
}

// MARK: client

final class ClientTests: XCTestCase {
    func testRequestShape() async throws {
        var c = cfg; c.token = "tok"
        let t = FakeTransport { _, _ in (200, [stopChunk, "data: [DONE]"]) }
        let client = BridgeClient(config: c, transport: t)
        let body = client.body(system: "S", messages: [.object(["role": .string("user"), "content": .string("hi")])],
                               tools: [ToolSpec(name: "act", description: "d", schema: .object([:]))])
        for try await _ in client.stream(body: body, job: "job-1") {}
        let r = t.requests[0]
        XCTAssertEqual(r.url?.absoluteString, "https://h.example/claude/v1/chat/completions")
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-nr-song"), "app-a")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-nr-job"), "job-1")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        let b = t.bodies()[0]
        XCTAssertEqual(b["model"]?.string, "claude-code-sonnet")
        XCTAssertEqual(b["stream"]?.bool, true)
        XCTAssertEqual(b["messages"]?[0]?["role"]?.string, "system")
        XCTAssertEqual(b["messages"]?[1]?["content"]?.string, "hi")
        XCTAssertEqual(b["tools"]?[0]?["function"]?["name"]?.string, "act")
    }
    func testNoAuthHeaderWithoutToken() async throws {
        let t = FakeTransport { _, _ in (200, ["data: [DONE]"]) }
        let client = BridgeClient(config: cfg, transport: t)
        for try await _ in client.stream(body: .object([:]), job: "j") {}
        XCTAssertNil(t.requests[0].value(forHTTPHeaderField: "Authorization"))
    }
    func testNon200ThrowsHTTPWithMessage() async {
        let t = FakeTransport { _, _ in (401, ["{\"error\":{\"message\":\"this bridge wants its token\"}}"]) }
        let client = BridgeClient(config: cfg, transport: t)
        do { for try await _ in client.stream(body: .object([:]), job: "j") {}; XCTFail() }
        catch { XCTAssertEqual(error as? BridgeError, .http(401, "this bridge wants its token")) }
    }
    func testStreamWithoutDoneIsInterrupted() async {
        let t = FakeTransport { _, _ in (200, [content("a")]) }
        let client = BridgeClient(config: cfg, transport: t)
        do { for try await _ in client.stream(body: .object([:]), job: "j") {}; XCTFail() }
        catch { XCTAssertEqual(error as? BridgeError, .interrupted) }
    }
    func testModelsAndJobs() async throws {
        let t = FakeTransport { r, _ in
            if r.url!.path.hasSuffix("/v1/models") { return (200, ["{\"data\":[{\"id\":\"a\"},{\"id\":\"b\"}]}"]) }
            if r.url!.path.hasSuffix("/v1/jobs/gone") { return (404, ["{\"error\":{\"message\":\"no such job\"}}"]) }
            return (200, ["{\"status\":\"done\",\"text\":\"t\",\"result\":{\"tool_calls\":[{\"id\":\"c\",\"function\":{\"name\":\"act\",\"arguments\":\"{}\"}}]}}"])
        }
        let client = BridgeClient(config: cfg, transport: t)
        let ids = try await client.models()
        XCTAssertEqual(ids, ["a", "b"])
        let gone = try await client.job("gone")
        XCTAssertEqual(gone, .notFound)
        let done = try await client.job("x")
        XCTAssertEqual(done, .done(text: "t", calls: [ToolCall(id: "c", name: "act", arguments: "{}")]))
    }
}

// MARK: store

final class StoreTests: XCTestCase {
    func testRoundTrip() throws {
        let d = tmpDir()
        let s = ChatStore(directory: d, sessionKey: "app-a")
        s.messages = [ChatMessage(role: .user, text: "hi"), ChatMessage(role: .assistant, text: "yo")]
        s.pending = PendingTurn(base: "b", round: 1, body: .object(["k": .string("v")]))
        try s.save()
        let s2 = ChatStore(directory: d, sessionKey: "app-a")
        XCTAssertEqual(s2.messages.map(\.text), ["hi", "yo"])
        XCTAssertEqual(s2.pending?.jobId, "b-r1")
    }
    func testCorruptFileIsRenamedNotDeleted() throws {
        let d = tmpDir()
        let f = d.appendingPathComponent("app-a.json")
        try "not json".write(to: f, atomically: true, encoding: .utf8)
        let s = ChatStore(directory: d, sessionKey: "app-a")
        XCTAssertTrue(s.messages.isEmpty)
        let names = try FileManager.default.contentsOfDirectory(atPath: d.path)
        XCTAssertTrue(names.contains { $0.hasPrefix("app-a.json.bad-") }, "\(names)")
    }
    func testWireHistoryKeepsLast12TextRows() {
        var m: [ChatMessage] = (0..<20).map { ChatMessage(role: $0 % 2 == 0 ? .user : .assistant, text: "m\($0)") }
        m.insert(ChatMessage(role: .note, text: "n"), at: 5)
        m.append(ChatMessage(role: .assistant, text: "", toolCalls: [ToolCall(id: "i", name: "act", arguments: "{}")]))
        let h = ChatStore.wireHistory(m)
        XCTAssertEqual(h.count, 12)
        XCTAssertEqual(h.last?["content"]?.string, "m19")
        XCTAssertEqual(h.first?["content"]?.string, "m8")
    }
}

// MARK: session

@MainActor
final class SessionTests: XCTestCase {
    func make(_ host: FakeHost, _ t: FakeTransport, dir: URL = tmpDir()) -> ChatSession {
        ChatSession(host: host, sessionKey: "app-a", store: ChatStore(directory: dir, sessionKey: "app-a"),
                    transport: t, config: { cfg })
    }

    func testAllFinalIsOnePostAndJoinsText() async {
        let host = FakeHost()
        host.results = [.final("Set: A."), .final("Set: B.")]
        let t = FakeTransport { _, _ in
            (200, [content("Sure."), callChunk(args: "{\"do\":[{\"action\":\"x\"}]}"), "data: [DONE]"])
        }
        let s = make(host, t)
        await s.send("set it up").value
        XCTAssertEqual(t.requests.count, 1)
        XCTAssertEqual(s.messages.last?.role, .assistant)
        XCTAssertEqual(s.messages.last?.text, "Sure.\nSet: A.")
        XCTAssertFalse(s.busy)
        XCTAssertFalse(s.hasPending)
        let user = t.bodies()[0]["messages"]?.array?.last?["content"]?.string
        XCTAssertEqual(user, "<context>\nfact: 1\n</context>\n\nset it up")
        XCTAssertEqual(t.bodies()[0]["messages"]?[0]?["content"]?.string, "SYS")
    }

    func testResultGoesBackWithToolMessageAndRoundJob() async {
        let host = FakeHost()
        host.results = [.result("runs: ...")]
        let t = FakeTransport { _, n in
            n == 0 ? (200, [callChunk(args: "{}", id: "call_a"), "data: [DONE]"])
                   : (200, [content("You did fine."), stopChunk, "data: [DONE]"])
        }
        let s = make(host, t)
        await s.send("how did I do").value
        XCTAssertEqual(t.requests.count, 2)
        let base = t.requests[0].value(forHTTPHeaderField: "x-nr-job")!
        XCTAssertEqual(t.requests[1].value(forHTTPHeaderField: "x-nr-job"), base + "-r1")
        let msgs = t.bodies()[1]["messages"]!.array!
        XCTAssertEqual(msgs[msgs.count - 2]["role"]?.string, "assistant")
        XCTAssertEqual(msgs[msgs.count - 2]["tool_calls"]?[0]?["id"]?.string, "call_a")
        XCTAssertEqual(msgs.last?["role"]?.string, "tool")
        XCTAssertEqual(msgs.last?["tool_call_id"]?.string, "call_a")
        XCTAssertEqual(msgs.last?["content"]?.string, "runs: ...")
        XCTAssertEqual(s.messages.last?.text, "You did fine.")
    }

    func testMixedRoundIsNotFinal() async {
        let host = FakeHost()
        host.results = [.final("done a"), .result("data")]
        let two = chunk("{\"tool_calls\":[{\"index\":0,\"id\":\"c0\",\"function\":{\"name\":\"act\",\"arguments\":\"{}\"}},{\"index\":1,\"id\":\"c1\",\"function\":{\"name\":\"act\",\"arguments\":\"{}\"}}]}", finish: "tool_calls")
        let t = FakeTransport { _, n in n == 0 ? (200, [two, "data: [DONE]"]) : (200, [content("ok"), "data: [DONE]"]) }
        let s = make(host, t)
        await s.send("x").value
        XCTAssertEqual(t.requests.count, 2)
        let msgs = t.bodies()[1]["messages"]!.array!
        XCTAssertEqual(msgs.suffix(2).map { $0["content"]?.string }, ["done a", "data"])
    }

    func testMaxRounds() async {
        let host = FakeHost()
        host.results = Array(repeating: .result("r"), count: 10)
        let t = FakeTransport { _, _ in (200, [callChunk(args: "{}"), "data: [DONE]"]) }
        let s = make(host, t)
        await s.send("loop").value
        XCTAssertEqual(t.requests.count, ChatSession.maxRounds)
        XCTAssertTrue(s.messages.last?.text.contains("kept calling tools") ?? false)
    }

    func testStoppedIsAGreyNoteAndKeepsText() async {
        let host = FakeHost()
        let t = FakeTransport { _, _ in (200, [content("partial"), sse("{\"error\":{\"message\":\"stopped\"}}"), "data: [DONE]"]) }
        let s = make(host, t)
        await s.send("x").value
        XCTAssertEqual(s.messages.map(\.role), [.user, .assistant, .note])
        XCTAssertEqual(s.messages[1].text, "partial")
        XCTAssertEqual(s.messages[2].text, "stopped")
    }

    func testDroppedStreamKeepsPendingAndResumeUsesGetFirst() async {
        let host = FakeHost()
        let dir = tmpDir()
        let t1 = FakeTransport { _, _ in (200, [content("par")]) }   // no [DONE]
        let s1 = make(host, t1, dir: dir)
        await s1.send("x").value
        XCTAssertTrue(s1.hasPending)
        let base = t1.requests[0].value(forHTTPHeaderField: "x-nr-job")!

        // running -> GET then re-POST with the same job id
        let t2 = FakeTransport { r, _ in
            r.httpMethod == "GET" ? (200, ["{\"status\":\"running\",\"text\":\"par\"}"])
                                   : (200, [content("par"), content("tial"), "data: [DONE]"])
        }
        let s2 = make(host, t2, dir: dir)
        await s2.resumeIfPending().value
        XCTAssertEqual(t2.requests.map(\.httpMethod), ["GET", "POST"])
        XCTAssertEqual(t2.requests[1].value(forHTTPHeaderField: "x-nr-job"), base)
        XCTAssertEqual(s2.messages.last?.text, "partial")
        XCTAssertFalse(s2.hasPending)
    }

    func testResumeNotFoundNeverRePosts() async {
        let host = FakeHost()
        let dir = tmpDir()
        let t1 = FakeTransport { _, _ in (200, [content("par")]) }
        await make(host, t1, dir: dir).send("x").value
        let t2 = FakeTransport { _, _ in (404, ["{\"error\":{\"message\":\"no such job\"}}"]) }
        let s2 = make(host, t2, dir: dir)
        await s2.resumeIfPending().value
        XCTAssertEqual(t2.requests.map(\.httpMethod), ["GET"])
        XCTAssertTrue(s2.messages.last?.text.contains("ask again") ?? false)
        XCTAssertFalse(s2.hasPending)
    }

    func testResumeDoneWithToolCallsRunsTheLoop() async {
        let host = FakeHost()
        host.results = [.final("Done.")]
        let dir = tmpDir()
        let t1 = FakeTransport { _, _ in (200, [content("par")]) }
        await make(host, t1, dir: dir).send("x").value
        let t2 = FakeTransport { _, _ in
            (200, ["{\"status\":\"done\",\"text\":\"\",\"result\":{\"tool_calls\":[{\"id\":\"c\",\"function\":{\"name\":\"act\",\"arguments\":\"{}\"}}]}}"])
        }
        let s2 = make(host, t2, dir: dir)
        await s2.resumeIfPending().value
        XCTAssertEqual(t2.requests.count, 1)
        XCTAssertEqual(host.ran.count, 1)
        XCTAssertEqual(s2.messages.last?.text, "Done.")
    }

    func testResumeFailedAndDone() async {
        let host = FakeHost()
        let dir = tmpDir()
        await make(host, FakeTransport { _, _ in (200, [content("p")]) }, dir: dir).send("x").value
        let t = FakeTransport { _, _ in (200, ["{\"status\":\"error\",\"error\":\"boom\"}"]) }
        let s = make(host, t, dir: dir)
        await s.resumeIfPending().value
        XCTAssertEqual(s.messages.last?.text, "boom")
        XCTAssertFalse(s.hasPending)
    }

    /// The app came back to the foreground while the old stream was still "busy": the drop surfaces
    /// after resumeIfPending stepped aside, so the turn asks the Mac about the job itself, once.
    func testDroppedStreamResumesItselfOnce() async {
        let host = FakeHost()
        let t = FakeTransport { r, n in
            switch n {
            case 0: return (200, [content("par")])                                  // POST, drops
            case 1: return (200, ["{\"status\":\"running\",\"text\":\"par\"}"])     // GET
            default: return (200, [content("par"), content("tial"), stopChunk, "data: [DONE]"]) // re-POST
            }
        }
        let s = make(host, t)
        await s.send("x").value
        XCTAssertEqual(t.requests.map(\.httpMethod), ["POST", "GET", "POST"])
        XCTAssertEqual(t.requests[2].value(forHTTPHeaderField: "x-nr-job"), t.requests[0].value(forHTTPHeaderField: "x-nr-job"))
        XCTAssertEqual(s.messages.last?.text, "partial")
        XCTAssertFalse(s.hasPending)
        XCTAssertFalse(s.busy)
    }

    func testDropTwiceKeepsMarkerAndOneNote() async {
        let host = FakeHost()
        let t = FakeTransport { r, _ in
            r.httpMethod == "GET" ? (200, ["{\"status\":\"running\",\"text\":\"\"}"]) : (200, [content("p")])
        }
        let s = make(host, t)
        await s.send("x").value
        XCTAssertEqual(t.requests.map(\.httpMethod), ["POST", "GET", "POST"])   // one retry, not a loop
        XCTAssertTrue(s.hasPending)
        XCTAssertEqual(s.messages.filter { $0.role == .note }.count, 1)
        XCTAssertFalse(s.busy)
    }
}

final class StoreSafetyTests: XCTestCase {
    func testUnreadableFileIsNeverWrittenOver() throws {
        let d = tmpDir()
        let f = d.appendingPathComponent("app-a.json")
        try "{\"version\":1,\"messages\":[],\"pending\":null}".write(to: f, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: f.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: f.path) }
        let s = ChatStore(directory: d, sessionKey: "app-a")
        s.messages = [ChatMessage(role: .user, text: "hi")]
        let names = try FileManager.default.contentsOfDirectory(atPath: d.path)
        if s.readOnly {
            XCTAssertThrowsError(try s.save())
            XCTAssertEqual(names, ["app-a.json"])
        } else {
            // The move succeeded: the original sits aside, untouched.
            XCTAssertTrue(names.contains { $0.hasPrefix("app-a.json.bad-") }, "\(names)")
            try s.save()
        }
    }
}
