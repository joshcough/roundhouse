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
        ]
        for c in ok { XCTAssertNil(NativeRelay.refusal(c), "\(c.method) \(c.path ?? "nil")") }
        let refused: [NativeRelayCall] = [
            .init(method: "POST", path: "/v1/asks/abcdefgh12", body: json(["decision": "allow"])),   // Allow / Deny is Phone approvals'
            .init(method: "POST", path: nil, body: json(["decision": "allow"])),                      // the decision listener's address
            .init(method: "DELETE", path: "/v1/sessions/s1"),
            .init(method: "POST", path: "/v1/chat/completions", body: json([:])),
            .init(method: "POST", path: "/v1/app-key", body: json(["name": "x"])),
            .init(method: "GET", path: "/v1/board/notices?since=0"),
            .init(method: "GET", path: "/v1/jobs", body: Data("x".utf8)),
            .init(method: "POST", path: "/v1/transcribe", body: Data("{}".utf8)),                     // a clip is never JSON
            .init(method: "POST", path: "/v1/terminal", body: Data("AUDIO".utf8), contentType: NativeRelay.dictationType),
            .init(method: "POST", path: "/v1/transcribe", body: Data(count: PhoneRelay.rpcUploadMax + 1), contentType: NativeRelay.dictationType),
            .init(method: "GET", path: "/v1/todos?since=1#x"),
            .init(method: "GET", path: "/v1/todos?since=<x>"),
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
        do { _ = try await client.models(); XCTFail("the native chat's models stay on the address") }
        catch BridgeError.http(let s, _) { XCTAssertEqual(s, 403) }
        got = await calls.list
        XCTAssertEqual(got.count, 1)
        // no answer from the relay: unreachable, not the address
        do { _ = try await client.transcribeOffered(); XCTFail("no answer") } catch { XCTAssertEqual(error as? BridgeError, .unreachable) }
        XCTAssertEqual(stub.requests.count, before, "nothing went to the bridge's address while the relay was on")
        // relay off: the address as always
        flag.on = false
        _ = try? await client.status()
        XCTAssertEqual(stub.requests.count, before + 1)
        got = await calls.list
        XCTAssertEqual(got.count, 2)
    }
}
