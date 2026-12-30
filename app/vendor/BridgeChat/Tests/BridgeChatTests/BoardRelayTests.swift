import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The native side of the bundled board's transport (docs/plans/2026-12-11-native-shell.md, step 2, done-test 3): the
/// route table against the shared parity file (bridge/board.mjs APP_BOARD_ROUTES is held to it too), what leaves the
/// device and what never does.
final class BoardRelayTests: XCTestCase {
    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    private static let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])

    private func parityRows() throws -> [(method: String, path: String, allowed: Bool)] {
        let f = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.root.appendingPathComponent("tests/fixtures/parity/app-board-routes.json"))) as! [String: Any]
        return (f["routes"] as! [[Any]]).map { ($0[0] as! String, $0[1] as! String, $0[2] as! Bool) }
    }

    /// The request the board would send for this route: a picture for POST /v1/shot, an answer for an ask, `{}` otherwise.
    private func request(_ method: String, _ path: String, id: String = "b1") -> BoardRequest {
        guard method == "POST" else { return BoardRequest(id: id, method: method, path: path) }
        if path == "/v1/shot" { return BoardRequest(id: id, method: method, path: path, body: Self.png.base64EncodedString(), bodyType: "image/png", bodyBase64: true) }
        if path.split(separator: "?").first == "/v1/file" { return BoardRequest(id: id, method: method, path: path, body: Self.png.base64EncodedString(), bodyType: BoardRelay.fileType, bodyBase64: true) }   // story #277
        let body = path.hasPrefix("/v1/asks/") ? #"{"answers":{"Which?":"A"}}"# : "{}"
        return BoardRequest(id: id, method: method, path: path, body: body, bodyType: "application/json")
    }

    private func config(_ base: String, token: String? = nil) -> @Sendable () -> BridgeConfig {
        var c = BridgeConfig(baseURL: URL(string: base)!, token: token, sessionKey: "k")
        c.appId = "chat"
        let cfg = c
        return { cfg }
    }

    // MARK: the table

    func testTheParityTableRowByRow() throws {
        let rows = try parityRows()
        XCTAssertGreaterThan(rows.count, 50)
        for r in rows {
            let why = BoardRelay.refusal(request(r.method, r.path))
            if r.allowed { XCTAssertNil(why, "\(r.method) \(r.path) should pass: \(why ?? "")") }
            else { XCTAssertNotNil(why, "\(r.method) \(r.path.debugDescription) should be refused") }
        }
    }

    /// SEC-3's awkward paths, named here as well so a row dropped from the shared file is still caught.
    func testTheAwkwardPathsAreRefused() {
        let awkward: [(String, String)] = [
            ("GET", "/v1/todos\n"), ("POST", "/v1/todos/7/action\n"), ("GET", "/v1/Todos"), ("get", "/v1/todos"), ("GET", "//v1/todos"),
            ("GET", "/v1/todos/../board/notices"), ("POST", "/v1/agents/../wrong"), ("POST", "/v1/agents/./wrong"),
            ("POST", "/v1/agents/a%2Fb/wrong"), ("POST", "/v1/todos/\u{FF17}/action"), ("GET", "/v1/todos;x"),
            ("GET", "http://example.invalid/v1/todos"), ("GET", "/v1/todos?since=1?x=2"), ("GET", "/v1/todos?since=1#x"),
            ("GET", "/v1/board/notices"), ("POST", "/v1/agents/w1/action"), ("GET", "/v1/shots/\u{0661}\u{0662}\u{0663}\u{0664}-12-11T10-20-30-123Z.png"),
            ("POST", "/v1/agents/\u{00E9}/wrong"), ("GET", "/v1/todos\r"),
        ]
        for (m, p) in awkward { XCTAssertNotNil(BoardRelay.refusal(request(m, p)), "\(m) \(p.debugDescription)") }
        XCTAssertNil(BoardRelay.refusal(request("POST", "/v1/agents/a..b/wrong")), "a real agent id may hold ..")
        XCTAssertNil(BoardRelay.refusal(request("POST", "/v1/agents/.../wrong")), "only . and .. themselves are dot segments")
    }

    func testEveryRefusedRowSendsNothingAndEveryAllowedRowArrivesAsIs() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let relay = BoardRelay(config: config(stub.url))
        for (i, r) in try parityRows().enumerated() {
            let before = stub.requests.count
            let reply = await relay.send(request(r.method, r.path, id: "b\(i)"))
            XCTAssertEqual(reply.id, "b\(i)")
            if r.allowed {
                XCTAssertNotEqual(reply.status, 0, "\(r.path) reached the stub")
                let got = try XCTUnwrap(stub.requests.last, r.path)
                XCTAssertEqual(stub.requests.count, before + 1, r.path)
                XCTAssertEqual(got.method, r.method); XCTAssertEqual(got.path, r.path, "the path goes as it is, never re-encoded")
                XCTAssertEqual(got.headers[BoardRelay.header], "app")
            } else {
                XCTAssertEqual(reply.status, 403, r.path.debugDescription)
                XCTAssertEqual(stub.requests.count, before, "nothing sent for \(r.path.debugDescription)")
                let err = JSONValue.parse(reply.body)?["error"]
                XCTAssertEqual(err?["code"]?.string, "app-board")
                XCTAssertFalse((err?["message"]?.string ?? "").isEmpty)
            }
        }
    }

    // MARK: what goes out

    func testTheHeadersWithAToken() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let reply = await BoardRelay(config: config(stub.url, token: "s3cret")).send(request("GET", "/v1/board/thread"))
        XCTAssertEqual(reply.status, 200)
        let h = try XCTUnwrap(stub.lastHeaders(path: "/v1/board/thread"))
        XCTAssertEqual(h["x-nr-board"], "app")
        XCTAssertEqual(h["x-nr-app"], "chat")
        XCTAssertEqual(h["x-nr-device"], BridgeDevice.id)
        XCTAssertEqual(h["x-nr-device-kind"], "Mac", "to-do #3047: these tests run on a Mac")
        XCTAssertEqual(h["authorization"], "Bearer s3cret")
        XCTAssertNil(h["origin"]); XCTAssertNil(h["sec-fetch-site"]); XCTAssertNil(h["cookie"])
        XCTAssertNil(h["x-board-key"])
    }

    /// Story #625: a message, and nothing else, names its app, version and device.
    func testAMessageNamesItsAppAndDeviceAndNothingElseDoes() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let relay = BoardRelay(config: config(stub.url, token: nil))
        _ = await relay.send(request("GET", "/v1/board/thread"))
        let read = try XCTUnwrap(stub.lastHeaders(path: "/v1/board/thread"))
        for k in MessageOrigin.headers.values { XCTAssertNil(read[k], k) }
        _ = await relay.send(BoardRequest(id: "m", method: "POST", path: "/v1/terminal", body: "{\"text\":\"hi\"}", bodyType: "application/json"))
        let said = try XCTUnwrap(stub.lastHeaders(path: "/v1/terminal"))
        XCTAssertEqual(said["x-nr-app-name"]?.removingPercentEncoding, BridgeApp.name)
        XCTAssertEqual(said["x-nr-app-version"]?.removingPercentEncoding, BridgeApp.version)
        XCTAssertEqual(said["x-nr-device-name"]?.removingPercentEncoding, BridgeDevice.name)
        XCTAssertNotNil(BridgeDevice.name, "these tests run on a Mac, which has a name")
    }

    func testTheWordsOfAnOrigin() {
        XCTAssertEqual(BridgeApp.version(short: "1.2", build: "34"), "1.2 (34)")
        XCTAssertEqual(BridgeApp.version(short: "1.2", build: "1.2"), "1.2")
        XCTAssertEqual(BridgeApp.version(short: nil, build: "34"), "34"); XCTAssertNil(BridgeApp.version(short: "", build: ""))
        XCTAssertEqual(BridgeDevice.ownName(" Sam\u{2019}s Mac "), "Sam\u{2019}s Mac")
        for none in ["", " ", "localhost", "localhost.localdomain", "192.168.1.20", "fe80::1%en0"] { XCTAssertNil(BridgeDevice.ownName(none), none) }
        XCTAssertEqual(MessageOrigin.headerValue("Sam\u{2019}s Mac\n"), "Sam%E2%80%99s%20Mac%0A", "one plain header line, whatever the name holds")
        XCTAssertEqual(MessageOrigin.fields(app: "Tune Lab", version: nil, device: nil), ["appName": "Tune Lab"], "what is not known is not said")
    }

    func testTheKindIsTheHardwaresNotTheName() {   // to-do #3047
        XCTAssertEqual(BridgeDevice.kind(model: "iPad14,3", onMac: false), "iPad")
        XCTAssertEqual(BridgeDevice.kind(model: "iPhone16,1", onMac: false), "iPhone")
        XCTAssertEqual(BridgeDevice.kind(model: "iPad8,6", onMac: true), "Mac", "the iPad app on a Mac")
        XCTAssertNil(BridgeDevice.kind(model: "AudioAccessory5,1", onMac: false), "never a guess")
    }

    func testTheHeadersWithoutAToken() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        _ = await BoardRelay(config: config(stub.url)).send(request("GET", "/v1/todos?since=7"))
        let h = try XCTUnwrap(stub.lastHeaders(path: "/v1/todos"))
        XCTAssertEqual(h["x-nr-board"], "app"); XCTAssertEqual(h["x-nr-app"], "chat")
        XCTAssertNil(h["authorization"])
    }

    func testTheClaudePrefixIsKept() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        _ = await BoardRelay(config: config(stub.url + "/claude/")).send(request("POST", "/v1/agents/agent-a1.b:2/wrong"))
        XCTAssertEqual(stub.requests.last?.path, "/claude/v1/agents/agent-a1.b:2/wrong")
        let u = BoardRelay.url(base: URL(string: "https://mac.tail.ts.net/claude")!, path: "/v1/todos?since=7")
        XCTAssertEqual(u?.absoluteString, "https://mac.tail.ts.net/claude/v1/todos?since=7")
    }

    func testAJsonBodyGoesAsJson() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let r = BoardRequest(id: "b1", method: "POST", path: "/v1/terminal", body: #"{"text":"hi","app":"other"}"#, bodyType: "application/json")
        let reply = await BoardRelay(config: config(stub.url)).send(r)
        XCTAssertEqual(reply.status, 200)
        XCTAssertFalse(reply.base64)
        XCTAssertEqual(JSONValue.parse(reply.body)?["id"]?.int, 1)
        let got = try XCTUnwrap(stub.requests(method: "POST", pathPrefix: "/v1/terminal").last)
        XCTAssertEqual(got.body, #"{"text":"hi","app":"other"}"#, "the body is the bridge's to narrow, not the relay's")
        XCTAssertEqual(got.headers["content-type"], "application/json")
    }

    func testAPictureGoesAsBytesAndComesBackBase64() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let relay = BoardRelay(config: config(stub.url))
        let up = await relay.send(request("POST", "/v1/shot"))
        XCTAssertEqual(up.status, 200)
        let got = try XCTUnwrap(stub.requests(method: "POST", pathPrefix: "/v1/shot").last)
        XCTAssertEqual(got.rawBody, Self.png); XCTAssertEqual(got.headers["content-type"], "image/png")

        stub.setImage("img_abc123", Self.png)
        let down = await relay.send(BoardRequest(id: "b2", method: "GET", path: "/v1/images/img_abc123", want: "bytes"))
        XCTAssertEqual(down.status, 200); XCTAssertTrue(down.base64)
        XCTAssertEqual(Data(base64Encoded: down.body), Self.png)
        let missing = await relay.send(BoardRequest(id: "b3", method: "GET", path: "/v1/images/img_zzz999", want: "bytes"))
        XCTAssertNotEqual(missing.status, 200); XCTAssertFalse(missing.base64, "only a 200 is bytes")
    }

    // MARK: what never goes out

    func testADecisionIsNeverSent() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAskCards([["id": "perm-0001", "kind": "permission", "tool": "Bash", "summary": "rm -rf"]])
        let relay = BoardRelay(config: config(stub.url))
        for body in [#"{"decision":"allow"}"#, #"{"decision":"deny","answers":{}}"#, #"{"answers":{},"decision":null}"#, "[]", "\"allow\"", "nope"] {
            let reply = await relay.send(BoardRequest(id: "b1", method: "POST", path: "/v1/asks/perm-0001", body: body, bodyType: "application/json"))
            XCTAssertEqual(reply.status, 403, body)
        }
        let none = await relay.send(BoardRequest(id: "b1", method: "POST", path: "/v1/asks/perm-0001"))
        XCTAssertEqual(none.status, 403, "an answer with no body is refused too")
        XCTAssertTrue(stub.requests.isEmpty, "nothing reached the bridge")
        XCTAssertTrue(stub.askDecisions.isEmpty)
    }

    /// Story #277: a file from Files: its bytes base64 as application/octet-stream, at most 10 MB on the address; through
    /// the relay never shrunk, so at most 1 MB (relayUpload), and over that a clear refusal and nothing sent.
    func testAFileItsTypeAndItsCaps() {
        let b64 = Data("%PDF-1.7".utf8).base64EncodedString()
        XCTAssertNil(BoardRelay.refusal(method: "POST", path: "/v1/file?name=a.pdf", body: b64, bodyType: BoardRelay.fileType, bodyBase64: true))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/file?name=a.pdf", body: b64, bodyType: "image/png", bodyBase64: true))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/file?name=a.pdf", body: b64, bodyType: BoardRelay.fileType))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/file?name=a(b).pdf", body: b64, bodyType: BoardRelay.fileType, bodyBase64: true), "the query is the relay's characters")
        XCTAssertNil(BoardRelay.refusal(method: "POST", path: "/v1/file", body: Data(count: BoardRelay.fileMax).base64EncodedString(), bodyType: BoardRelay.fileType, bodyBase64: true))
        XCTAssertEqual(BoardRelay.refusal(method: "POST", path: "/v1/file", body: Data(count: BoardRelay.fileMax + 1).base64EncodedString(), bodyType: BoardRelay.fileType, bodyBase64: true), "too big: a file is at most 10 MB")
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/board/paths", body: "{}", bodyType: "application/json"), "the Mac's path lookup is never the app's")
        let fits = Data(repeating: 7, count: PhoneRelay.rpcUploadMax)
        let up = BoardRelay.relayUpload(BoardRequest(id: "f", method: "POST", path: "/v1/file?name=a.zip", body: fits.base64EncodedString(), bodyType: BoardRelay.fileType, bodyBase64: true))
        XCTAssertEqual(up?.data, fits, "as it is, never shrunk"); XCTAssertEqual(up?.type, BoardRelay.fileType)
        let over = BoardRequest(id: "g", method: "POST", path: "/v1/file?name=a.zip", body: Data(count: PhoneRelay.rpcUploadMax + 1).base64EncodedString(), bodyType: BoardRelay.fileType, bodyBase64: true)
        XCTAssertNil(BoardRelay.relayUpload(over))
        XCTAssertEqual(BoardRelay.relayUploadRefusal(over), "too big to send through the relay (at most 1 MB)")
        XCTAssertNil(NativeRelay.refusal(NativeRelayCall(method: "POST", path: "/v1/file?name=a.pdf", body: fits, contentType: BoardRelay.fileType)))
        XCTAssertEqual(NativeRelay.refusal(NativeRelayCall(method: "POST", path: "/v1/file?name=a.pdf", body: Data(count: PhoneRelay.rpcUploadMax + 1), contentType: BoardRelay.fileType)), "too big to send through the relay (at most 1 MB)")
        XCTAssertNotNil(NativeRelay.refusal(NativeRelayCall(method: "POST", path: "/v1/file", body: fits, contentType: "image/png")))
    }

    func testTheCaps() {
        let max = String(repeating: "x", count: BoardRelay.jsonBodyMax - 11)   // {"text":"…"} is exactly 64 KB
        XCTAssertNil(BoardRelay.refusal(method: "POST", path: "/v1/terminal", body: #"{"text":"\#(max)"}"#, bodyType: "application/json"))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/terminal", body: #"{"text":"\#(max)x"}"#, bodyType: "application/json"))
        let big = Data(count: BoardRelay.pictureMax + 1).base64EncodedString()
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/shot", body: big, bodyType: "image/png", bodyBase64: true))
        let ok = Data(count: BoardRelay.pictureMax).base64EncodedString()
        XCTAssertNil(BoardRelay.refusal(method: "POST", path: "/v1/shot", body: ok, bodyType: "image/jpeg", bodyBase64: true))
        // the wrong type, or not base64
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/shot", body: Self.png.base64EncodedString(), bodyType: "text/plain", bodyBase64: true))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/shot", body: "not base64!", bodyType: "image/png", bodyBase64: true))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/shot", body: Self.png.base64EncodedString(), bodyType: "image/png"))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/terminal", body: "{}", bodyType: "image/png", bodyBase64: true))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/terminal", body: "{}", bodyType: "text/plain"))
        XCTAssertNotNil(BoardRelay.refusal(method: "POST", path: "/v1/terminal", body: "{}", bodyType: nil))
        // bytes only for a picture; a read carries no body; want is one of two words
        XCTAssertNotNil(BoardRelay.refusal(method: "GET", path: "/v1/todos", body: nil, bodyType: nil, want: "bytes"))
        XCTAssertNil(BoardRelay.refusal(method: "GET", path: "/v1/shots/2026-12-11T10-20-30-123Z.png", body: nil, bodyType: nil, want: "bytes"))
        XCTAssertNotNil(BoardRelay.refusal(method: "GET", path: "/v1/todos", body: "{}", bodyType: "application/json"))
        XCTAssertNotNil(BoardRelay.refusal(method: "GET", path: "/v1/todos", body: nil, bodyType: nil, want: "text"))
    }

    func testUnreachableIsStatusZero() async throws {
        let stub = StubBridge(); try stub.start()
        let url = stub.url
        stub.stop()
        let reply = await BoardRelay(config: config(url)).send(request("GET", "/v1/status"))
        XCTAssertEqual(reply.status, 0); XCTAssertEqual(reply.id, "b1")
    }

    func testARedirectIsNotFollowed() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setRedirect("/v1/todos", to: stub.url + "/v1/agents")
        let reply = await BoardRelay(config: config(stub.url, token: "s3cret")).send(request("GET", "/v1/todos"))
        XCTAssertEqual(reply.status, 302)
        XCTAssertEqual(stub.requests.map(\.path), ["/v1/todos"], "the token never followed the redirect")
    }

    // MARK: the message

    func testTheMessageShape() {
        let m: [String: Any] = ["v": 1, "id": "b7", "method": "POST", "path": "/v1/shot", "want": "json",
                                "body": "AAA=", "bodyType": "image/png", "bodyBase64": true]
        XCTAssertEqual(BoardRequest(message: m), BoardRequest(id: "b7", method: "POST", path: "/v1/shot", body: "AAA=", bodyType: "image/png", bodyBase64: true))
        var get = m; get["method"] = "GET"; get["path"] = "/v1/todos"; get["body"] = NSNull(); get["bodyType"] = NSNull(); get["bodyBase64"] = false
        XCTAssertEqual(BoardRequest(message: get), BoardRequest(id: "b7", method: "GET", path: "/v1/todos"))
        for (k, v) in [("v", 2 as Any), ("v", true as Any), ("id", 3 as Any), ("path", NSNull() as Any), ("body", 5 as Any), ("bodyBase64", "yes" as Any)] {
            var bad = m; bad[k] = v
            XCTAssertNil(BoardRequest(message: bad), "\(k) = \(v)")
        }
        var noPath = m; noPath["path"] = nil
        XCTAssertNil(BoardRequest(message: noPath))
        XCTAssertNil(BoardRequest(message: "not a dictionary"))
        let reply = BoardReply(id: "b7", status: 0).message
        XCTAssertEqual(reply["status"] as? Int, 0); XCTAssertEqual(reply["id"] as? String, "b7"); XCTAssertEqual(reply["base64"] as? Bool, false)
    }

    // MARK: status, the setting, the cards capsule

    func testStatusDecodesAppBoard() throws {
        func status(_ s: String) throws -> BridgeStatus { try JSONDecoder().decode(BridgeStatus.self, from: Data(s.utf8)) }
        XCTAssertEqual(try status(#"{"appBoard":true}"#).appBoard, true)
        XCTAssertEqual(try status(#"{"appBoard":false}"#).appBoard, false)
        XCTAssertNil(try status("{}").appBoard, "an older bridge says nothing")
        XCTAssertNil(try status(#"{"appBoard":"yes"}"#).appBoard, "a value of another type is dropped, not fatal")
    }

    @MainActor
    func testTheMonitorCarriesAppBoard() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let m = BridgeMonitor(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k")) },
                              defaults: UserDefaults(suiteName: "relay-" + UUID().uuidString)!)
        await m.tick()
        XCTAssertTrue(m.caps.bridge); XCTAssertFalse(m.caps.appBoard, "off unless the bridge says so")
        stub.setAppBoard()
        await m.tick()
        XCTAssertTrue(m.caps.appBoard)
    }

    func testBoardChoice() {
        let d = UserDefaults(suiteName: "board-" + UUID().uuidString)!
        XCTAssertEqual(BoardChoice.current(d), .native, "native until the step is proved")
        XCTAssertEqual(BoardChoice.current(d, fallback: .web), .web)
        d.set("web", forKey: BoardChoice.key); XCTAssertEqual(BoardChoice.current(d), .web)
        d.set("native", forKey: BoardChoice.key); XCTAssertEqual(BoardChoice.current(d, fallback: .web), .native)
        d.set("Web", forKey: BoardChoice.key); XCTAssertEqual(BoardChoice.current(d), .native, "another word is the fallback")
    }

    func testCapsuleWords() {
        XCTAssertNil(PermissionCardsView.capsuleWords(0))
        XCTAssertEqual(PermissionCardsView.capsuleWords(1), "1 card: Allow or Deny")
        XCTAssertEqual(PermissionCardsView.capsuleWords(3), "3 cards: Allow or Deny")
    }

    func testTheStubServesTheThread() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let relay = BoardRelay(config: config(stub.url))
        stub.queueWorkerReply("On it.")
        _ = await relay.send(BoardRequest(id: "b1", method: "POST", path: "/v1/terminal", body: #"{"text":"hello"}"#, bodyType: "application/json"))
        let first = await relay.send(request("GET", "/v1/board/thread"))
        let j = try XCTUnwrap(JSONValue.parse(first.body))
        let rows = try XCTUnwrap(j["rows"]?.array)
        XCTAssertEqual(Set(rows.compactMap { $0["text"]?.string }), ["On it.", "hello"])
        let rev = try XCTUnwrap(j["rev"]?.string)
        let again = await relay.send(request("GET", "/v1/board/thread?since=\(rev)"))
        XCTAssertEqual(JSONValue.parse(again.body)?["unchanged"]?.bool, true)
    }
}
