import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The app's own BridgeClient calls through the phone relay (to-do #305; NativeRelay): the native route table against the
/// shared parity file (bridge/board.mjs APP_NATIVE_RELAY_ROUTES is held to it too), what may go, and that with the relay
/// on nothing goes to the bridge's address.
final class NativeRelayTests: XCTestCase {
    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    override func tearDown() { NativeRelay.shared.uninstall(); super.tearDown() }

    private func rows() throws -> [(method: String, path: String, allowed: Bool)] {
        let f = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.root.appendingPathComponent("tests/fixtures/parity/app-native-routes.json"))) as! [String: Any]
        return (f["routes"] as! [[Any]]).map { ($0[0] as! String, $0[1] as! String, $0[2] as! Bool) }
    }

    private func json(_ o: [String: Any]) -> Data { try! JSONSerialization.data(withJSONObject: o) }

    func testTheParityTableRowByRow() throws {
        let rows = try rows()
        XCTAssertGreaterThan(rows.count, 10)
        for r in rows { XCTAssertEqual(NativeRelay.nativeRouteOk(method: r.method, pathname: r.path), r.allowed, "\(r.method) \(r.path)") }
    }

    func testWhatMayGo() {
        let ok: [NativeRelayCall] = [
            .init(method: "GET", path: "/v1/status?app=chat"),
            .init(method: "GET", path: "/v1/jobs"),
            .init(method: "POST", path: "/v1/apns/register", body: json(["app": "chat", "token": "ab"])),
            .init(method: "POST", path: "/v1/transcribe", body: Data("{}\nAUDIO".utf8), contentType: NativeRelay.dictationType),
            .init(method: "POST", path: "/v1/transcribe/20261214-101010-ab12/sent", body: json(["final": "x", "engine": "mac"])),
            .init(method: "POST", path: "/v1/asks/abcdefgh12", body: json(["answers": ["Which?": "A"]])),
            .init(method: "POST", path: "/v1/terminal", body: json(["text": "hi"])),
            .init(method: "POST", path: "/v1/shot", body: Data([0x89, 0x50]), contentType: "image/png"),
            .init(method: "POST", path: "/v1/chat/completions", body: json([:]), song: "Song: x", job: "j1"),
            .init(method: "POST", path: "/v1/chat/completions", body: json(["messages": String(repeating: "a", count: 300 * 1024)])),   // longer than a board message
            .init(method: "GET", path: "/v1/models"),
            .init(method: "GET", path: "/v1/jobs/1C2B-x_y.r1"),
            .init(method: "GET", path: "/v1/inbox?since=3&app=music"),
            .init(method: "DELETE", path: "/v1/jobs/j1"),                                              // Stop (to-do #369)
            .init(method: "GET", path: "/v1/sessions/\(BridgeClient.escape("Song: x/y.mid"))"),       // a chat's usage line (to-do #369)
            .init(method: "GET", path: "/v1/sessions/song:a?turns=1"),
            .init(method: "GET", path: "/v1/parts"),                                                  // Write part (to-do #443)
            .init(method: "POST", path: "/v1/parts/20261204-141502-a1b2", body: json(["pad": String(repeating: "a", count: 200 * 1024)])),   // a start: up to 256 KB
            .init(method: "GET", path: "/v1/parts/20261204-141502-a1b2?wait=10"),
            .init(method: "DELETE", path: "/v1/parts/20261204-141502-a1b2"),
            .init(method: "POST", path: "/v1/parts/20261204-141502-a1b2/kept", body: json(["take": 1])),
        ]
        for c in ok { XCTAssertNil(NativeRelay.refusal(c), "\(c.method) \(c.path ?? "nil")") }
        let refused: [NativeRelayCall] = [
            .init(method: "POST", path: "/v1/asks/abcdefgh12", body: json(["decision": "allow"])),   // Allow / Deny is Phone approvals'
            .init(method: "POST", path: nil, body: json(["decision": "allow"])),                      // the decision listener's address
            .init(method: "DELETE", path: "/v1/sessions/s1"),
            .init(method: "DELETE", path: "/v1/jobs/j1", body: json([:])),                          // a stop carries no body
            .init(method: "DELETE", path: "/v1/todos/12/action"),
            .init(method: "PUT", path: "/v1/jobs/j1"),
            .init(method: "POST", path: "/v1/sessions/s1/compact", body: json([:])),
            .init(method: "GET", path: "/v1/sessions/.."),
            .init(method: "GET", path: "/v1/sessions/a/b"),
            .init(method: "POST", path: "/v1/terminal", body: json(["text": "hi"]), song: "Song: x"),   // only a chat turn names a song
            .init(method: "POST", path: "/v1/chat/completions", body: json(["x": String(repeating: "a", count: NativeRelay.chatBodyMax)])),
            .init(method: "POST", path: "/v1/app-key", body: json(["name": "x"])),
            .init(method: "GET", path: "/v1/board/notices?since=0"),
            .init(method: "GET", path: "/v1/jobs", body: Data("x".utf8)),
            .init(method: "POST", path: "/v1/transcribe", body: Data("{}".utf8)),                     // a clip is never JSON
            .init(method: "POST", path: "/v1/terminal", body: Data("AUDIO".utf8), contentType: NativeRelay.dictationType),
            .init(method: "POST", path: "/v1/transcribe", body: Data(count: PhoneRelay.rpcUploadMax + 1), contentType: NativeRelay.dictationType),
            .init(method: "GET", path: "/v1/todos?since=1#x"),
            .init(method: "GET", path: "/v1/todos?since=<x>"),
            .init(method: "POST", path: "/v1/parts/20261204-141502-a1b2", body: json(["pad": String(repeating: "a", count: NativeRelay.partBodyMax)])),
            .init(method: "POST", path: "/v1/parts/20261204-141502-a1b2/kept", body: json(["pad": String(repeating: "a", count: 100 * 1024)])),   // only a start is long
            .init(method: "POST", path: "/v1/parts", body: json([:])),
        ]
        for c in refused { XCTAssertNotNil(NativeRelay.refusal(c), "\(c.method) \(c.path ?? "nil")") }
    }

    func testDictationWaitsLongerThroughTheRelay() {
        XCTAssertEqual(DictationRefine.wait(seconds: 10, relay: false), DictationRefine.wait(seconds: 10))
        XCTAssertEqual(DictationRefine.wait(seconds: 10, relay: true), 18, accuracy: 0.001)
        XCTAssertEqual(DictationRefine.wait(seconds: 600, relay: true), 120, accuracy: 0.001)
    }

    private actor Calls { var list: [NativeRelayCall] = []; func add(_ c: NativeRelayCall) { list.append(c) } }

    func testBridgeClientGoesThroughTheRelayWhenItIsOnAndNeverToTheAddress() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        var cfg = BridgeConfig(baseURL: URL(string: stub.url + "/claude")!, token: nil, sessionKey: "k")
        cfg.appId = "chat"
        let client = BridgeClient(config: cfg)
        let calls = Calls()
        final class Flag: @unchecked Sendable { var on = true }
        let flag = Flag()
        NativeRelay.shared.install(on: { flag.on }, via: { c in
            await calls.add(c)
            if c.pathname == "/v1/jobs" { return nil }   // the relay did not answer
            return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data(#"{"ok":true,"push":true,"transcribe":true}"#.utf8))
        })
        let before = stub.requests.count
        let reg = try await client.registerPush(json(["app": "chat", "token": "ab"]))
        XCTAssertTrue(reg.ok); XCTAssertEqual(reg.push, true)
        var got = await calls.list
        XCTAssertEqual(got.last?.path, "/v1/apns/register", "the path under the base URL, its /claude prefix dropped")
        XCTAssertEqual(got.last?.app, "chat")
        // refused here: answered 403, the relay never asked
        do { _ = try await client.decide("abcdefgh12", allow: true, decideUrl: stub.url); XCTFail("a decision never goes this way") }
        catch BridgeError.http(let s, _) { XCTAssertEqual(s, 403) }
        _ = try? await client.models()   // the model list goes through the relay too (to-do #349)
        _ = try? await client.session("Song: s1")   // a chat's usage line goes through the relay too (to-do #369)
        await client.stop(job: "j1")                // and Stop (to-do #369)
        do { _ = try await client.compact("s1", model: nil); XCTFail("compact stays on the address") }
        catch BridgeError.http(let s, _) { XCTAssertEqual(s, 403) }
        got = await calls.list
        XCTAssertEqual(got.count, 4)
        XCTAssertEqual(got[2].method + " " + (got[2].path ?? ""), "GET /v1/sessions/Song:%20s1")
        XCTAssertEqual(got[3].method + " " + (got[3].path ?? ""), "DELETE /v1/jobs/j1")
        // no answer from the relay: unreachable, not the address
        do { _ = try await client.transcribeOffered(); XCTFail("no answer") } catch { XCTAssertEqual(error as? BridgeError, .unreachable) }
        XCTAssertEqual(stub.requests.count, before, "nothing went to the bridge's address while the relay was on")
        // relay off: the address as always
        flag.on = false
        _ = try? await client.status()
        XCTAssertEqual(stub.requests.count, before + 1)
        got = await calls.list
        XCTAssertEqual(got.count, 5)
    }

    func testTheRelayLineSaysWhetherItIsPaired() {
        XCTAssertTrue(BridgeConnectionView.relayWords(nil).hasPrefix("Not paired yet"))
    }

    func testSongKeyIsTheBridgesRule() {
        XCTAssertEqual(NativeRelay.songKey("Song: Waltz.mid"), "Song: Waltz.mid")
        XCTAssertEqual(NativeRelay.songKey("  a<b>é  "), "a_b__")
        XCTAssertNil(NativeRelay.songKey("   "))
        XCTAssertEqual(NativeRelay.songKey(String(repeating: "x", count: 200))?.count, 160)
    }

    /// to-do #349: a chat turn through the relay is started (202 with its job), then its job is read to the end; the text
    /// comes as deltas, the tool calls at the end, and the song key and job id ride the call. Nothing goes to the address.
    func testAChatTurnGoesThroughTheRelayAsStartThenJobReads() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        var cfg = BridgeConfig(baseURL: URL(string: stub.url)!, token: nil, sessionKey: "Song: Test")
        cfg.appId = "music"
        let client = BridgeClient(config: cfg)
        let calls = Calls()
        final class Reads: @unchecked Sendable { var n = 0 }
        let reads = Reads()
        NativeRelay.jobPollEvery = 0.01
        defer { NativeRelay.jobPollEvery = 1.5 }
        NativeRelay.shared.install(on: { true }, via: { c in
            await calls.add(c)
            if c.method == "POST" { return PhoneLink.RpcAnswer(status: 202, type: "application/json", body: Data(#"{"job":"j1","status":"running"}"#.utf8)) }
            reads.n += 1
            let body: String
            switch reads.n {
            case 1: body = #"{"status":"running","text":"one ","notes":["using Read"]}"#
            case 2: return nil   // one slow relay answer: not a drop
            case 3: body = #"{"status":"running","text":"one two ","notes":["using Read"]}"#
            default: body = #"{"status":"done","text":"one two three","result":{"content":"one two three","tool_calls":[{"id":"c1","function":{"name":"seek","arguments":"{\"t\":90}"}}]}}"#
            }
            return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data(body.utf8))
        })
        let before = stub.requests.count
        var events: [BridgeEvent] = []
        for try await e in client.stream(body: .object(["model": .string("m")]), job: "j1") { events.append(e) }
        XCTAssertEqual(events, [.note("using Read"), .delta("one "), .delta("two "), .delta("three"),
                                .toolCalls([ToolCall(id: "c1", name: "seek", arguments: #"{"t":90}"#)]), .done])
        let got = await calls.list
        XCTAssertEqual(got.first?.path, "/v1/chat/completions")
        XCTAssertEqual(got.first?.song, "Song: Test"); XCTAssertEqual(got.first?.job, "j1"); XCTAssertEqual(got.first?.app, "music")
        XCTAssertEqual(got.first?.fields, ["song": "Song: Test", "job": "j1"])
        XCTAssertTrue(got.dropFirst().allSatisfy { $0.path == "/v1/jobs/j1" && $0.song == nil && $0.job == nil })
        XCTAssertEqual(stub.requests.count, before, "nothing went to the bridge's address")
    }

    /// A tool call that grows between two reads comes as pieces, each only what is new, and whole at the end.
    func testAGrowingToolCallComesInPieces() async throws {
        let client = BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, token: nil, sessionKey: "k"))
        final class Reads: @unchecked Sendable { var n = 0 }
        let reads = Reads()
        NativeRelay.jobPollEvery = 0.01
        defer { NativeRelay.jobPollEvery = 1.5 }
        func growing(_ args: String) -> String {
            #"{"status":"running","text":"","growing":[{"index":0,"id":"c1","name":"drafts","arguments":\#(JSONValue.string(args).text)}]}"#
        }
        let bodies = [#"{"status":"running","text":""}"#, growing(#"{"n":"e"#), growing(#"{"n":"e"#), growing("{\"n\":\"e\u{301}\""),
                      #"{"status":"done","text":"","result":{"tool_calls":[{"id":"c1","function":{"name":"drafts","arguments":"{}"}}]}}"#]
        NativeRelay.shared.install(on: { true }, via: { c in
            if c.method == "POST" { return PhoneLink.RpcAnswer(status: 202, type: "application/json", body: Data(#"{"job":"j1","status":"running"}"#.utf8)) }
            reads.n += 1
            return PhoneLink.RpcAnswer(status: 200, type: "application/json", body: Data(bodies[min(reads.n, bodies.count) - 1].utf8))
        })
        var events: [BridgeEvent] = []
        for try await e in client.stream(body: .object([:]), job: "j1") { events.append(e) }
        func p(_ s: String) -> BridgeEvent { .toolCallPiece(ToolCallPiece(index: 0, id: "c1", name: "drafts", arguments: s)) }
        XCTAssertEqual(events, [p(#"{"n":"e"#), p("\u{301}\""), .toolCalls([ToolCall(id: "c1", name: "drafts", arguments: "{}")]), .done])
    }

    func testAChatTurnTheBridgeRefusesSaysWhy() async {
        let client = BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, token: nil, sessionKey: "k"))
        NativeRelay.shared.install(on: { true }, via: { _ in
            PhoneLink.RpcAnswer(status: 403, type: "application/json", body: Data(#"{"error":{"message":"the app's board may not do this","code":"app-board"}}"#.utf8))
        })
        do { for try await _ in client.stream(body: .object([:]), job: "j2") {}; XCTFail("refused") }
        catch BridgeError.http(let s, let m) { XCTAssertEqual(s, 403); XCTAssertEqual(m, "the app's board may not do this") }
        catch { XCTFail("\(error)") }
    }
}
