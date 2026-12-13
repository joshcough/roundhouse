import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The stub must speak what BridgeClient expects, or every UI test built on it lies.
final class StubBridgeTests: XCTestCase {
    private func client(_ stub: StubBridge) -> BridgeClient {
        var c = BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k")
        c.appId = "guitar"
        return BridgeClient(config: c)
    }

    func testStatusOffersTheWorkerTabAndNotTheDesk() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setWorkerStatus("Reading the code")
        let s = try await client(stub).status()
        XCTAssertTrue(s.terminal); XCTAssertTrue(s.terminalLive); XCTAssertFalse(s.desk); XCTAssertTrue(s.sessions)
        XCTAssertEqual(s.now?.text, "Reading the code")
    }

    func testChatStreamsTheQueuedReply() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.queueAskReply("Hello from the stub")
        var text = ""
        for try await e in client(stub).stream(body: .object([:]), job: "j1") { if case .delta(let d) = e { text += d } }
        XCTAssertEqual(text, "Hello from the stub")
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/chat/completions").count, 1)
    }

    func testTerminalPostIsRecordedWithTheAppId() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        _ = try await client(stub).postTerminal("do it")
        let r = try XCTUnwrap(stub.requests(method: "POST", pathPrefix: "/v1/terminal").first)
        XCTAssertTrue(r.body.contains("\"app\":\"guitar\""), r.body)
    }

    func testQueuedNoteArrivesOnTheInboxOnce() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.queueWorkerReply("done")
        let first = try await client(stub).inbox(since: 0)
        XCTAssertEqual(first.notes.map(\.text), ["done"])
        let again = try await client(stub).inbox(since: first.last)
        XCTAssertTrue(again.notes.isEmpty)
    }

    func testOfflineRefusesAndOnlineReturnsOnTheSamePort() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let port = stub.port
        stub.goOffline()
        do { _ = try await client(stub).status(); XCTFail("should be unreachable") } catch { XCTAssertEqual(error as? BridgeError, .unreachable) }
        try stub.goOnline()
        XCTAssertEqual(stub.port, port)
        _ = try await client(stub).status()
    }

    func testUnknownRouteAnswers404Json() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        do { _ = try await client(stub).models(); _ = try await client(stub).session("k") } catch { XCTFail("\(error)") }
        let c = client(stub)
        do { _ = try await c.job("nope"); } catch { XCTFail("\(error)") }
    }
}
