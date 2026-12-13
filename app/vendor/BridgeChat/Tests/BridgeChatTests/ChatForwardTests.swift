import XCTest
@testable import BridgeChat

/// #1189: a Worker message the bridge handed to a song's own chat (`InboxNote.kind == "chat"`). The host sends when the song is
/// open; otherwise the message waits in the Worker chat (Send now / Dismiss) and goes out when the song opens. Each note id once.
@MainActor
final class ChatForwardTests: XCTestCase {
    private typealias ForwardHost = FakeHost   // its `open` / `sent` / `forwardChat` live in BridgeChatTests.swift

    private func chat(_ id: Int, _ song: String, _ text: String, tag: String? = "Test App") -> InboxNote {
        InboxNote(id: id, text: text, t: 1_790_000_000_000 + Double(id), from: "terminal", kind: "chat", song: song, songTitle: String(song.split(separator: "/").last ?? ""), tag: tag, row: id * 10)
    }

    private func rig(open: String?, defaults: UserDefaults? = nil) -> (ChatForwards, ForwardHost, UserDefaults) {
        let h = ForwardHost(); h.open = open
        let d = defaults ?? UserDefaults(suiteName: "fwd-" + UUID().uuidString)!
        return (ChatForwards(host: h, sessionKey: "app-a", defaults: d), h, d)
    }

    func testNoteDecodesTheHandOffFields() throws {
        let json = #"{"last":9,"notes":[{"id":9,"t":1,"app":"chat","from":"terminal","text":"put a C in bar 4","kind":"chat","song":"a/x.mid","songTitle":"X","tag":"Test App","row":12}]}"#
        let box = try JSONDecoder().decode(Inbox.self, from: Data(json.utf8))
        let n = box.notes[0]
        XCTAssertTrue(n.isChat)
        XCTAssertEqual([n.kind, n.song, n.songTitle, n.tag], ["chat", "a/x.mid", "X", "Test App"]); XCTAssertEqual(n.row, 12)
        XCTAssertFalse(InboxNote(id: 1, text: "plain").isChat)
        XCTAssertFalse(InboxNote(id: 1, text: "x", kind: "chat").isChat, "no song, no hand-off")
    }

    func testOpenSongIsSentOnceAndNeverShownAndAnotherClientsTagIsDropped() {
        let (f, h, _) = rig(open: "a/x.mid")
        let shown = f.take([InboxNote(id: 1, text: "hello", from: "terminal"), chat(2, "a/x.mid", "put a C in bar 4"), chat(3, "a/x.mid", "for the web", tag: nil)])
        XCTAssertEqual(shown.map(\.id), [1], "only the plain note is left to show")
        XCTAssertEqual(h.sent.map { [$0.1, $0.2] }, [["put a C in bar 4", "a/x.mid"]])
        XCTAssertEqual(h.sent[0].3, false)
        XCTAssertTrue(f.pending.isEmpty)
        _ = f.take([chat(2, "a/x.mid", "put a C in bar 4")])
        XCTAssertEqual(h.sent.count, 1, "the same note again (a second poll) sends nothing")
        XCTAssertFalse(f.isMine(chat(4, "s", "t", tag: "Other App")))
        XCTAssertTrue(f.isMine(chat(4, "s", "t", tag: "Test App")))
    }

    func testAnotherSongsMessageWaitsPersistsAndGoesOutWhenThatSongOpens() {
        let (f, h, d) = rig(open: "a/x.mid")
        XCTAssertEqual(f.take([chat(5, "b/y.mid", "bars 9 through 12 in E minor")]), [])
        XCTAssertTrue(h.sent.isEmpty)
        XCTAssertEqual(f.pending.map { [$0.id, $0.row] }, [[5, 50]])
        XCTAssertEqual(f.pending[0].songTitle, "y.mid")
        XCTAssertEqual(f.retry(), 0, "x is still the open song")
        h.open = "b/y.mid"
        XCTAssertEqual(f.retry(), 1)
        XCTAssertEqual(h.sent.map(\.0), [5]); XCTAssertTrue(f.pending.isEmpty)
        XCTAssertEqual(f.retry(), 0)
        // a second book over the same defaults (a relaunch) knows it was done
        let (f2, h2, _) = rig(open: "b/y.mid", defaults: d)
        _ = f2.take([chat(5, "b/y.mid", "bars 9 through 12 in E minor")])
        XCTAssertTrue(h2.sent.isEmpty)
        // and a waiting one survives the relaunch
        _ = f.take([chat(6, "c/z.mid", "slower")])
        let (f3, _, _) = rig(open: nil, defaults: d)
        XCTAssertEqual(f3.pending.map(\.id), [6])
    }

    func testSendNowForcesTheHostAndDismissDropsForGood() {
        let (f, h, _) = rig(open: nil)
        _ = f.take([chat(7, "c/z.mid", "a second voice under the tune"), chat(8, "c/z.mid", "slower, 90 bpm")])
        XCTAssertEqual(f.pending.map(\.id), [7, 8])
        XCTAssertTrue(f.sendNow(7))
        XCTAssertEqual(h.sent.map(\.0), [7]); XCTAssertEqual(h.sent.map(\.3), [true])
        XCTAssertEqual(h.open, "c/z.mid")
        XCTAssertFalse(f.sendNow(7), "gone from the list")
        XCTAssertTrue(f.dismiss(8)); XCTAssertFalse(f.dismiss(8))
        XCTAssertTrue(f.pending.isEmpty)
        _ = f.take([chat(8, "c/z.mid", "slower, 90 bpm")])
        XCTAssertTrue(f.pending.isEmpty, "a dismissed note does not come back")
    }

    func testTheSendingDeviceOwnsTheHandOffAndAnOlderNoteFallsBackToTheTag() {
        let (f, h, _) = rig(open: "a/x.mid")
        XCTAssertEqual(BridgeDevice.id, BridgeDevice.id); XCTAssertFalse(BridgeDevice.id.isEmpty)
        var mine = chat(1, "a/x.mid", "mine"); mine.device = BridgeDevice.id
        var theirs = chat(2, "a/x.mid", "another iPad's"); theirs.device = "n0123456789abcdef0123"   // same app, same tag, another install
        XCTAssertTrue(f.isMine(mine)); XCTAssertFalse(f.isMine(theirs), "the tag matches, the device does not: not ours")
        XCTAssertTrue(f.isMine(chat(3, "a/x.mid", "an older bridge: no device, our tag")))
        XCTAssertEqual(f.take([mine, theirs, chat(3, "a/x.mid", "old")]), [])
        XCTAssertEqual(h.sent.map(\.0), [1, 3])
    }

    func testAHandOffKeptWaitingByABusyChatGoesOutOnTheMonitorsTick() {
        let h = ForwardHost(); h.single = true; h.open = nil
        let d = UserDefaults(suiteName: "fwd-" + UUID().uuidString)!
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: h, sessionKey: "app-a", config: { c }, transport: FakeTransport { _, _ in (200, ["{}"]) }, directory: tmpDir(), defaults: d)
        m.onNotes([chat(2, "a/x.mid", "put a C in bar 4")])
        XCTAssertEqual(m.forwards.pending.map(\.id), [2])
        m.monitor.onTick?()
        XCTAssertTrue(h.sent.isEmpty, "still not the open song")
        h.open = "a/x.mid"   // the host would now take it (a chat no longer busy, a take over, the song in): the next status tick sends it
        m.monitor.onTick?()
        XCTAssertEqual(h.sent.map(\.0), [2]); XCTAssertTrue(m.forwards.pending.isEmpty)
    }

    func testWindowModelRoutesHandOffsAwayFromTheNotesAndLightsTheDotWhileOneWaits() {
        let h = ForwardHost(); h.single = true; h.open = nil
        let d = UserDefaults(suiteName: "fwd-" + UUID().uuidString)!
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: h, sessionKey: "app-a", config: { c }, transport: FakeTransport { _, _ in (200, ["{}"]) }, directory: tmpDir(), defaults: d)
        m.onNotes([InboxNote(id: 1, text: "a real note", from: "terminal"), chat(2, "a/x.mid", "put a C in bar 4")])
        XCTAssertEqual(m.terminal.messages.map(\.text), ["a real note"], "the hand-off is not a note")
        XCTAssertEqual(m.forwards.pending.map(\.id), [2])
        XCTAssertTrue(m.hasUnread)
        h.open = "a/x.mid"
        m.songOpened()
        XCTAssertEqual(h.sent.map(\.0), [2]); XCTAssertTrue(m.forwards.pending.isEmpty)
    }
}
