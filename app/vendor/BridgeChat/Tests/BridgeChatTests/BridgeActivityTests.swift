import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

private final class RegisterBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock(); private var _bodies: [String] = []
    var failFirst = 0   // that many registrations answer 503 first
    var bodies: [String] { lock.lock(); defer { lock.unlock() }; return _bodies }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        lock.lock(); if (req.url?.path ?? "").hasSuffix("/v1/apns/register") { _bodies.append(String(decoding: req.httpBody ?? Data(), as: UTF8.self)) }; lock.unlock()
        lock.lock(); let fail = failFirst > 0; if fail { failFirst -= 1 }; lock.unlock()
        if fail { return (503, AsyncThrowingStream { c in c.yield("{\"error\":\"busy\"}"); c.finish() }) }
        return (200, AsyncThrowingStream { c in c.yield("{\"ok\":true,\"push\":true}"); c.finish() })
    }
}

/// Story #325: the status's `activity`, the background push's, the hook each status read calls, and `la` in the registration.
@MainActor
final class BridgeActivityTests: XCTestCase {
    func testStatusDecodesActivityAndAnOlderBridgeHasNone() throws {
        let s = try JSONDecoder().decode(BridgeStatus.self, from: Data(#"{"activity":{"working":2,"waiting":1,"cards":1,"questions":0,"forYou":3,"detail":"Working: A"}}"#.utf8))
        XCTAssertEqual(s.activity, BridgeActivity(working: 2, waiting: 1, cards: 1, questions: 0, forYou: 3, detail: "Working: A"))
        XCTAssertNil(try JSONDecoder().decode(BridgeStatus.self, from: Data("{}".utf8)).activity)
        // a bad activity never fails the status
        XCTAssertNotNil(try JSONDecoder().decode(BridgeStatus.self, from: Data(#"{"activity":"x","badge":1}"#.utf8)).badge)
    }

    func testDecodingIsForgiving() throws {
        let a = try JSONDecoder().decode(BridgeActivity.self, from: Data(#"{"working":-1,"detail":"","at":1800000000}"#.utf8))
        XCTAssertEqual(a, BridgeActivity(working: 0, at: 1_800_000_000))
        XCTAssertNil(BridgeActivity(working: 1, detail: "x").withoutDetail.detail)
    }

    func testFromABackgroundPush() {
        let info: [AnyHashable: Any] = ["aps": ["content-available": 1], "activity": ["working": 1, "waiting": 0, "cards": 0, "questions": 0, "forYou": 2, "at": 1_800_000_000]]
        XCTAssertEqual(BridgeActivity.from(push: info), BridgeActivity(working: 1, forYou: 2, at: 1_800_000_000))
        XCTAssertNil(BridgeActivity.from(push: ["aps": [:]]))
    }

    func testEachStatusReadHandsTheActivityToTheHook() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setActivity(["working": 1, "waiting": 2, "cards": 2, "questions": 0, "forYou": 0])
        var seen: [BridgeActivity] = []
        BridgePush.shared.onActivity = { seen.append($0) }
        defer { BridgePush.shared.onActivity = nil }
        let m = BridgeMonitor(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k")) }, defaults: UserDefaults(suiteName: "mon-" + UUID().uuidString)!)
        await m.tick()
        XCTAssertEqual(seen, [BridgeActivity(working: 1, waiting: 2, cards: 2)])
    }

    func testTheRegistrationCarriesLaAndANewLaPostsAgain() async {
        let net = RegisterBridge()
        let p = BridgePush(system: nil, defaults: UserDefaults(suiteName: "la-" + UUID().uuidString)!, bundleId: "com.j.app", environment: "development")
        p.transportFactory = { net }
        var la: [String: Any] = ["on": true, "details": false, "widget": true]
        p.registrationExtra = { la }
        XCTAssertEqual(String(decoding: p.registrationBody(app: "chat", profile: nil, la: la) ?? Data(), as: UTF8.self), "")   // no token yet
        p.tokenArrived("ab12")
        let body = String(decoding: p.registrationBody(app: "chat", profile: nil, la: la) ?? Data(), as: UTF8.self)
        XCTAssertEqual(body, #"{"app":"chat","bundleId":"com.j.app","env":"development","la":{"details":false,"on":true,"widget":true},"token":"ab12"}"#)
        // another profile's bridge never gets it
        let elsewhere = String(decoding: p.registrationBody(app: "chat", profile: PushProfile(id: "p2", label: "Work")) ?? Data(), as: UTF8.self)
        XCTAssertFalse(elsewhere.contains("\"la\""))
        p.defaults.set("http://stub.local", forKey: BridgePush.baseKey)
        await p.registrationChanged()
        XCTAssertEqual(net.bodies.count, 1)
        await p.registrationChanged()
        XCTAssertEqual(net.bodies.count, 1, "unchanged: not again")
        la["token"] = "cd34"
        await p.registrationChanged()
        XCTAssertEqual(net.bodies.count, 2)
        XCTAssertTrue(net.bodies[1].contains(#""token":"cd34""#))
    }

    /// Code review 4: a new activity token whose post fails is sent again (a background wake has no status read to repair it).
    func testAFailedLaPostIsTriedAgain() async {
        let net = RegisterBridge(); net.failFirst = 2
        let p = BridgePush(system: nil, defaults: UserDefaults(suiteName: "la-" + UUID().uuidString)!, bundleId: "com.j.app", environment: "development")
        p.transportFactory = { net }
        p.retryDelay = 0.01
        p.registrationExtra = { ["on": true, "details": false, "widget": true, "token": "ef56"] }
        p.tokenArrived("ab12")
        p.defaults.set("http://stub.local", forKey: BridgePush.baseKey)
        await p.registrationChanged()
        XCTAssertEqual(net.bodies.count, 3, "two refused, the third taken")
        await p.registrationChanged()
        XCTAssertEqual(net.bodies.count, 3, "taken: not again")
    }
}
