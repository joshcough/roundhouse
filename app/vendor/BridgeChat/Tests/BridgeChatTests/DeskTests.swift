import XCTest
@testable import BridgeChat

private func bridge(_ routes: @escaping (URLRequest) -> (Int, String)) -> FakeTransport {
    FakeTransport { req, _ in let r = routes(req); return (r.0, [r.1]) }
}

private func body(_ req: URLRequest) -> [String: Any] {
    (req.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
}

@MainActor
final class DeskChatTests: XCTestCase {
    private func make(_ t: FakeTransport, host: FakeHost? = nil, dir: URL? = nil, earlier: [ChatMessage] = [])
        -> (DeskChat, FakeHost, URL) {
        let host = host ?? FakeHost()
        host.id = "guitar"; host.appName = "Guitar"
        let dir = dir ?? tmpDir()
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        var cc = c; cc.appId = host.id
        let d = DeskChat(host: host, sessionKey: "app-a", directory: dir, earlier: { earlier },
                         clock: { Date(timeIntervalSince1970: 1_790_000_000) }, makeClient: { BridgeClient(config: cc, transport: t) })
        return (d, host, dir)
    }

    func testSendPostsTheDeskBodyWithSourceAndLabelAndAddsTheRow() async {
        let t = bridge { _ in (200, "{\"id\":5,\"t\":1790000000500,\"live\":true,\"app\":\"front-desk\"}") }
        let host = FakeHost(); host.termCtx = "arpeggio: C major"; host.deskLine = "C major \u{00B7} position 3"
        let (d, _, dir) = make(t, host: host)
        let out = await d.send("which shape?", shots: ["/tmp/a.jpg"])
        XCTAssertEqual(out, .sent(DeskPosted(id: 5, t: 1790000000500, live: true)))
        let b = body(t.requests[0])
        XCTAssertEqual(b["app"] as? String, "front-desk")
        XCTAssertEqual(b["src"] as? String, "guitar")
        XCTAssertEqual(b["label"] as? String, "C major \u{00B7} position 3")
        XCTAssertEqual(b["text"] as? String, "<context>\narpeggio: C major\n</context>\n\n[Guitar \u{00B7} C major \u{00B7} position 3] which shape?\n(screenshot: /tmp/a.jpg)")
        XCTAssertEqual(t.requests[0].url?.path, "/claude/v1/terminal")
        XCTAssertEqual(d.rows.map(\.uid), ["msg#5"])
        XCTAssertNil(d.rows[0].oneoff)
        XCTAssertEqual(t.requests.count, 1, "a live Front Desk gets no one-off")
        // On disk, in the desk file.
        let again = DeskChat(host: host, sessionKey: "app-a", directory: dir, makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a"), transport: t) })
        XCTAssertEqual(again.rows.map(\.uid), ["msg#5"]); XCTAssertEqual(again.last, 1790000000500)
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent("app-a-desk.json").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("app-a.json").path), "the Ask chat's file is never touched")
    }

    func testAFailureAddsNothing() async {
        let t = FakeTransport { _, _ in (503, ["{\"error\":{\"message\":\"busy\"}}"]) }
        let (d, _, _) = make(t)
        guard case .failed(let words) = await d.send("hello") else { return XCTFail("should have failed") }
        XCTAssertTrue(words.hasSuffix("could not do that: busy"), words)   // what the Mac said, no code number
        XCTAssertTrue(d.rows.isEmpty)
    }

    func testWhenNobodyIsReadingTheDeskTheRowIsAOneOffAndOneQuickQuestionGoesOut() async {
        let t = bridge { req in
            req.url?.path.hasSuffix("/v1/terminal") == true ? (200, "{\"id\":8,\"t\":1790000000900,\"live\":false}") : (200, "{\"choices\":[]}")
        }
        let (d, _, _) = make(t)
        _ = await d.send("hello")
        XCTAssertEqual(d.rows.first?.oneoff, true)
        for _ in 0..<40 where t.requests.count < 2 { try? await Task.sleep(nanoseconds: 25_000_000) }
        XCTAssertEqual(t.requests.count, 2)
        let q = t.requests[1]
        XCTAssertEqual(q.url?.path, "/claude/v1/chat/completions")
        XCTAssertEqual(q.value(forHTTPHeaderField: "x-nr-song"), "front-desk-oneoff")
        XCTAssertEqual(q.value(forHTTPHeaderField: "x-nr-app"), "front-desk")
        XCTAssertEqual(q.value(forHTTPHeaderField: "x-nr-desk"), "8")
        XCTAssertTrue((q.value(forHTTPHeaderField: "x-nr-job") ?? "").hasPrefix("desk-"))
        let qb = body(q)
        XCTAssertNil(qb["tools"]); XCTAssertEqual(qb["stream"] as? Bool, false)
        let msgs = qb["messages"] as? [[String: Any]]
        XCTAssertEqual(msgs?.first?["content"] as? String, "SYS")
        XCTAssertEqual(msgs?.last?["content"] as? String, "[Guitar] hello")
    }

    func testPollMergesByTimeAndKindPlusIdAndReasksFromAWaitingOneOff() async {
        var window = "{\"last\":300,\"rows\":[{\"kind\":\"msg\",\"id\":1,\"t\":100,\"oneoff\":true,\"text\":\"q\",\"src\":\"guitar\"}]}"
        let t = bridge { _ in (200, window) }
        let (d, _, _) = make(t)
        var changed = await d.poll()
        XCTAssertTrue(changed); XCTAssertEqual(d.rows.map(\.uid), ["msg#1"])
        changed = await d.poll()
        XCTAssertFalse(changed, "nothing new")
        XCTAssertTrue(t.requests[1].url?.absoluteString.hasSuffix("/v1/desk?since=100") == true, "re-asked from the waiting row's time: \(String(describing: t.requests[1].url))")
        window = "{\"last\":600,\"rows\":[{\"kind\":\"msg\",\"id\":1,\"t\":100,\"oneoff\":true,\"answered\":2,\"text\":\"q\"},{\"kind\":\"note\",\"id\":2,\"t\":600,\"from\":\"one-off\",\"text\":\"a\"},{\"kind\":\"note\",\"id\":1,\"t\":600,\"from\":\"front-desk\",\"text\":\"b\"}]}"
        changed = await d.poll()
        XCTAssertTrue(changed)
        XCTAssertEqual(d.rows.map(\.uid), ["msg#1", "note#1", "note#2"], "time, then kind, then id; msg#1 and note#1 are different rows")
        XCTAssertEqual(d.rows[0].answered, 2, "the newer copy wins")
        XCTAssertEqual(d.last, 600)
        _ = await d.poll()
        XCTAssertTrue(t.requests.last?.url?.absoluteString.hasSuffix("/v1/desk?since=600") == true)
        // Unreachable: nothing changes.
        let down = FakeTransport { _, _ in (503, ["{}"]) }
        let (d2, _, _) = make(down)
        let none = await d2.poll()
        XCTAssertFalse(none); XCTAssertTrue(d2.rows.isEmpty)
    }

    func testMessagesTagOtherAppsAndLabelNotes() {
        let t = bridge { _ in (200, "{}") }
        let old = [ChatMessage(role: .user, text: "old q"), ChatMessage(role: .assistant, text: "old a")]
        let (d, _, _) = make(t, earlier: old)
        d.absorb([
            DeskRow(kind: "msg", id: 1, t: 1_790_000_000_000 - 90_000, src: "guitar", label: "C major", text: "<context>\nbig\n</context>\n\n[Guitar \u{00B7} C major] mine"),
            DeskRow(kind: "msg", id: 2, t: 1_790_000_000_000 - 80_000, src: "tuner", label: "Drop D", text: "[Tuner \u{00B7} Drop D] theirs"),
            DeskRow(kind: "note", id: 1, t: 1_790_000_000_000 - 70_000, from: "front-desk", text: "\u{2192} handed to the Guitar Worker: x"),
            DeskRow(kind: "note", id: 2, t: 1_790_000_000_000 - 60_000, from: "one-off", text: "quick"),
            DeskRow(kind: "msg", id: 3, t: 1_790_000_000_000 - 50_000, fwd: "guitar", text: "done: fixed"),
            DeskRow(kind: "note", id: 3, t: 1_790_000_000_000 - 40_000, from: "terminal", text: "hello"),
            DeskRow(kind: "msg", id: 4, t: 1_790_000_000_000 - 30_000, src: "tuner", text: "[Tuner] asked", oneoff: true),
        ])
        let m = d.messages
        XCTAssertEqual(m.map(\.text), [DeskText.earlier, "old q", "old a", DeskText.divider,
                                       "mine", "Tuner \u{00B7} Drop D: theirs", "\u{2192} handed to the Guitar Worker: x", "quick", "done: fixed", "hello",
                                       "Tuner: asked", DeskText.oneOffComing])
        XCTAssertEqual(m[4].role, .user)
        XCTAssertEqual(m[6].from, "handoff"); XCTAssertEqual(m[7].from, "one-off"); XCTAssertEqual(m[8].from, "Guitar Worker"); XCTAssertEqual(m[9].from, "Front Desk")
        XCTAssertEqual(NoteText.label(from: m[6].from), ""); XCTAssertEqual(NoteText.label(from: m[9].from), "\u{2709} Front Desk: ")
    }

    func testMergeCapsAndDeduplicates() {
        let rows = (1...450).map { DeskRow(kind: "msg", id: $0, t: Double($0), text: "m\($0)") }
        let merged = DeskChat.merge([], rows + rows)
        XCTAssertEqual(merged.count, 400); XCTAssertEqual(merged.first?.id, 51)
    }

    func testStatusDecodesDeskAndAnOldBridgeMeansNone() throws {
        let on = try JSONDecoder().decode(BridgeStatus.self, from: Data("{\"terminal\":true,\"desk\":true,\"deskLive\":false}".utf8))
        XCTAssertTrue(on.desk); XCTAssertFalse(on.deskLive)
        let old = try JSONDecoder().decode(BridgeStatus.self, from: Data("{\"terminal\":true,\"terminalLive\":true}".utf8))
        XCTAssertFalse(old.desk); XCTAssertFalse(old.deskLive)
    }
}

@MainActor
final class DeskWindowModelTests: XCTestCase {
    private let status = "{\"terminal\":true,\"terminalLive\":true,\"desk\":true,\"deskLive\":true,\"sessions\":true,\"now\":null,\"recent\":[]}"
    private func make(_ t: FakeTransport, on: Bool) -> (AIWindowModel, FakeHost) {
        let host = FakeHost(); host.deskOn = on; host.deskLine = "Drop D"
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: host, sessionKey: "app-a", config: { c }, transport: t, directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "desk-" + UUID().uuidString)!, clock: { Date(timeIntervalSince1970: 1_790_000_000) })
        return (m, host)
    }

    func testOptedInWithADeskBridgeTheAskTabSendsToTheDeskNotToTheModel() async {
        let t = bridge { req in
            let p = req.url?.path ?? ""
            if p.hasSuffix("/v1/status") { return (200, self.status) }
            if p.hasSuffix("/v1/terminal") { return (200, "{\"id\":2,\"t\":1790000000100,\"live\":true}") }
            return (200, "{}")
        }
        let (m, _) = make(t, on: true)
        await m.monitor.tick()
        XCTAssertTrue(m.deskMode)
        m.draft = "hi desk"
        await m.send()?.value
        XCTAssertEqual(m.desk.rows.map(\.uid), ["msg#2"])
        XCTAssertTrue(m.ask.messages.isEmpty, "no Ask question was asked")
        XCTAssertFalse(t.requests.contains { $0.url?.path.hasSuffix("/v1/chat/completions") == true })
        XCTAssertEqual(m.draft, ""); XCTAssertEqual(m.notice, "sent")
        XCTAssertNil(m.sessionLine); XCTAssertFalse(m.canCompact)
    }

    func testNotOptedInOrAnOldBridgeKeepsTodaysAsk() async {
        let t = bridge { req in (200, req.url?.path.hasSuffix("/v1/status") == true ? self.status : "{}") }
        let (off, _) = make(t, on: false)
        await off.monitor.tick()
        XCTAssertFalse(off.deskMode, "the host did not opt in")
        let oldBridge = bridge { req in (200, req.url?.path.hasSuffix("/v1/status") == true ? "{\"terminal\":true,\"terminalLive\":true,\"sessions\":true}" : "{}") }
        let (on, _) = make(oldBridge, on: true)
        await on.monitor.tick()
        XCTAssertFalse(on.deskMode, "an old bridge has no desk")
    }
}
