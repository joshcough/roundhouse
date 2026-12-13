import XCTest
@testable import BridgeChat

/// WhatsApp-style ticks: the bridge's row timestamps map to sent / delivered / read, only ever forward; routine acks never reach the chat.
@MainActor
final class TickTests: XCTestCase {
    func testStateMapping() {
        XCTAssertNil(RowTick(id: 1).state)
        XCTAssertEqual(RowTick(id: 1, receivedAt: 1).state, .sent)
        XCTAssertEqual(RowTick(id: 1, receivedAt: 1, deliveredAt: 2).state, .delivered)
        XCTAssertEqual(RowTick(id: 1, receivedAt: 1, deliveredAt: 2, readAt: 3).state, .read)
        XCTAssertEqual(RowTick(id: 1, receivedAt: 1, readAt: 3).state, .read, "read wins even if delivered is missing")
        XCTAssertEqual(TickState.sent.label, "Sent"); XCTAssertEqual(TickState.delivered.label, "Delivered"); XCTAssertEqual(TickState.read.label, "Read")
        XCTAssertLessThan(TickState.sent, .delivered); XCTAssertLessThan(TickState.delivered, .read)
    }

    func testInboxDecodesTicksAndOldBridgesWithout() throws {
        let new = try JSONDecoder().decode(Inbox.self, from: Data(#"{"last":2,"notes":[{"id":2,"text":"Got it (#1).","routine":true}],"ticks":[{"id":1,"receivedAt":5,"deliveredAt":6,"readAt":null}]}"#.utf8))
        XCTAssertEqual(new.ticks, [RowTick(id: 1, receivedAt: 5, deliveredAt: 6, readAt: nil)])
        XCTAssertTrue(new.notes[0].isRoutine)
        let old = try JSONDecoder().decode(Inbox.self, from: Data(#"{"last":0,"notes":[]}"#.utf8))
        XCTAssertEqual(old.ticks, [])
    }

    func testRoutineByWordsForOlderBridges() {
        for s in ["Got it (#12).", "Claude has #3 now.", "Sent to Claude (#7). It'll answer here."] { XCTAssertTrue(InboxNote(id: 1, text: s).isRoutine, s) }
        for s in ["Claude is busy and will see #1 shortly.", "Claude isn't running on the Mac (last seen 3:04 PM). #2 is saved.", "Got it, will do", "Quick answer: x"] {
            XCTAssertFalse(InboxNote(id: 1, text: s).isRoutine, s)
        }
    }

    private func chat(_ t: FakeTransport) -> TerminalChat {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        return TerminalChat(host: FakeHost(), sessionKey: "k", store: ChatStore(directory: tmpDir(), sessionKey: "k-terminal")) { BridgeClient(config: c, transport: t) }
    }

    func testSendGivesOneTickThenTicksOnlyMoveForward() async {
        let t = FakeTransport { _, _ in (200, ["{\"id\":7}"]) }
        let tc = chat(t)
        _ = await tc.send("hello")
        XCTAssertEqual(tc.messages.first?.rowId, 7)
        XCTAssertEqual(tc.messages.first?.tick, .sent)
        tc.applyTicks([RowTick(id: 7, receivedAt: 1, deliveredAt: 2)])
        XCTAssertEqual(tc.messages.first?.tick, .delivered)
        tc.applyTicks([RowTick(id: 7, receivedAt: 1, deliveredAt: 2, readAt: 3)])
        XCTAssertEqual(tc.messages.first?.tick, .read)
        tc.applyTicks([RowTick(id: 7, receivedAt: 1)])
        XCTAssertEqual(tc.messages.first?.tick, .read, "never back")
        tc.applyTicks([RowTick(id: 99, receivedAt: 1, readAt: 3)])   // some other row: nothing changes
        XCTAssertEqual(tc.messages.count, 1)
    }

    func testTickForAReusedRowIdIsIgnored() async {
        let tc = chat(FakeTransport { _, _ in (200, ["{\"id\":7}"]) })
        _ = await tc.send("hello")
        let now = Date().timeIntervalSince1970 * 1000
        tc.applyTicks([RowTick(id: 7, t: now - 3_600_000, receivedAt: 1, readAt: 3)])   // an hour-old row with the same id
        XCTAssertEqual(tc.messages.first?.tick, .sent)
        tc.applyTicks([RowTick(id: 7, t: now, receivedAt: 1, readAt: 3)])
        XCTAssertEqual(tc.messages.first?.tick, .read)
    }

    func testRoutineNotesAreNotAddedButRealOnesAre() {
        let tc = chat(FakeTransport { _, _ in (200, ["{}"]) })
        tc.addNotes([InboxNote(id: 1, text: "Got it (#1).", routine: true), InboxNote(id: 2, text: "Claude isn't running on the Mac."), InboxNote(id: 3, text: "Done.", from: "terminal")])
        XCTAssertEqual(tc.messages.map(\.text), ["Claude isn't running on the Mac.", "Done."])
    }

    func testOldSavedMessagesDecodeWithoutTicks() throws {
        let m = try JSONDecoder().decode(ChatMessage.self, from: Data(#"{"id":"a","role":"user","text":"hi","at":0}"#.utf8))
        XCTAssertNil(m.tick); XCTAssertNil(m.rowId)
    }

    // MARK: web board review R3: a message sent from another device or the board is drawn here too

    private func chat(_ t: FakeTransport, device: String, dir: URL) -> TerminalChat {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        return TerminalChat(host: FakeHost(), sessionKey: "k", store: ChatStore(directory: dir, sessionKey: "k-terminal"), deviceId: device) { BridgeClient(config: c, transport: t) }
    }

    func testABoardMessageIsInsertedOnceByTimeWithItsTicks() {
        let tc = chat(FakeTransport { _, _ in (200, ["{}"]) }, device: "nMINE", dir: tmpDir())
        tc.addNotes([InboxNote(id: 1, text: "an earlier note", t: 1_000), InboxNote(id: 2, text: "the answer", t: 3_000)])
        let row = RowTick(id: 5, t: 2_000, receivedAt: 2_000, text: "typed in the board", device: "board")
        tc.applyTicks([row])
        XCTAssertEqual(tc.messages.map(\.text), ["an earlier note", "typed in the board", "the answer"], "placed by its time")
        XCTAssertEqual(tc.messages[1].role, .user); XCTAssertEqual(tc.messages[1].rowId, 5); XCTAssertEqual(tc.messages[1].tick, .sent)
        tc.applyTicks([row]); tc.applyTicks([RowTick(id: 5, t: 2_000, receivedAt: 2_000, deliveredAt: 2_500, text: "typed in the board", device: "board")])
        XCTAssertEqual(tc.messages.filter { $0.rowId == 5 }.count, 1, "never twice")
        XCTAssertEqual(tc.messages[1].tick, .delivered, "then its ticks move like any of his messages")
    }

    func testOwnSendsAreNeverDuplicatedAndOtherDevicesRowsDrawAsServed() async {
        let tc = chat(FakeTransport { _, _ in (200, ["{\"id\":7}"]) }, device: "nMINE", dir: tmpDir())
        _ = await tc.send("hello")
        let sentAt = tc.messages[0].at.timeIntervalSince1970 * 1000
        tc.applyTicks([RowTick(id: 7, t: sentAt, receivedAt: sentAt, text: "[App] hello", device: "nMINE")])
        tc.applyTicks([RowTick(id: 8, t: sentAt + 10, receivedAt: sentAt + 10, text: "[App] mine again, a later send", device: "nMINE")])
        XCTAssertEqual(tc.messages.map(\.text), ["hello"], "this device's rows are never inserted")
        tc.applyTicks([RowTick(id: 9, t: sentAt + 20, receivedAt: sentAt + 20, text: " from the iPhone\n", device: "nPHONE")])   // served stripped (bridge/served.mjs shownText; to-do #195)
        XCTAssertEqual(tc.messages.map(\.text), ["hello", "from the iPhone"])
    }

    func testNothingInsertedWithoutWordsBeforeClearOrWhileAnUnknownRowMightBeOurs() {
        let dir = tmpDir()
        let tc = chat(FakeTransport { _, _ in (200, ["{}"]) }, device: "nMINE", dir: dir)
        tc.applyTicks([RowTick(id: 1, t: 1_000, receivedAt: 1_000, device: "board")])
        XCTAssertEqual(tc.messages.count, 0, "an older bridge sends no words: nothing to draw")
        XCTAssertNil(tc.clear(now: Date(timeIntervalSince1970: 5)))
        tc.applyTicks([RowTick(id: 2, t: 4_000, receivedAt: 4_000, text: "before the clear", device: "board")])
        XCTAssertEqual(tc.messages.count, 0, "Clear chat stays clear")
        tc.applyTicks([RowTick(id: 3, t: 6_000, receivedAt: 6_000, text: "after the clear", device: "board")])
        XCTAssertEqual(tc.messages.map(\.text), ["after the clear"])
        let again = chat(FakeTransport { _, _ in (200, ["{}"]) }, device: "nMINE", dir: dir)
        again.applyTicks([RowTick(id: 2, t: 4_000, receivedAt: 4_000, text: "before the clear", device: "board")])
        XCTAssertEqual(again.messages.map(\.text), ["after the clear"], "the clear time is saved with the chat")
        XCTAssertNil(TerminalChat.otherDevicesMessage(RowTick(id: 4, t: 7_000, receivedAt: 7_000, text: "no device"), mine: "nMINE", holding: [], clearedAt: nil, sending: true), "a send in flight: an unknown row could be ours")
        XCTAssertNotNil(TerminalChat.otherDevicesMessage(RowTick(id: 4, t: 7_000, receivedAt: 7_000, text: "no device"), mine: "nMINE", holding: [], clearedAt: nil, sending: false))
    }

    func testARowsWordsAreTheServedOnesAndACutRowSaysSo() {
        let board = TerminalChat.otherDevicesMessage(RowTick(id: 4, t: 7_000, receivedAt: 7_000, text: "[todo] buy strings", device: "board"), mine: "nMINE", holding: [], clearedAt: nil, sending: false)
        XCTAssertEqual(board?.text, "[todo] buy strings", "the app never strips: his own brackets stay")
        let phone = TerminalChat.otherDevicesMessage(RowTick(id: 5, t: 7_000, receivedAt: 7_000, text: "[App] from the iPhone", device: "nPHONE"), mine: "nMINE", holding: [], clearedAt: nil, sending: false)
        XCTAssertEqual(phone?.text, "[App] from the iPhone", "the bridge strips the tag before it serves the tick; the app draws what comes")
        let long = String(repeating: "x", count: 4_000)
        let cut = TerminalChat.otherDevicesMessage(RowTick(id: 6, t: 7_000, receivedAt: 7_000, text: long, device: "board", textCut: true), mine: "nMINE", holding: [], clearedAt: nil, sending: false)
        XCTAssertEqual(cut?.text, long + " \u{2026}", "a cut row is still inserted, marked as cut")
        let decoded = try? JSONDecoder().decode(RowTick.self, from: Data(#"{"id":1,"receivedAt":5,"text":"x","textCut":true}"#.utf8))
        XCTAssertEqual(decoded?.textCut, true)
    }

    func testTicksDecodeTheNewFieldsAndOldBridgesWithout() throws {
        let new = try JSONDecoder().decode(RowTick.self, from: Data(#"{"id":1,"t":5,"receivedAt":5,"text":"hi","device":"board","replyTo":{"kind":"note","id":2,"snippet":"s"}}"#.utf8))
        XCTAssertEqual(new.text, "hi"); XCTAssertEqual(new.device, "board"); XCTAssertEqual(new.replyTo?.id, 2)
        let old = try JSONDecoder().decode(RowTick.self, from: Data(#"{"id":1,"receivedAt":5}"#.utf8))
        XCTAssertNil(old.text); XCTAssertNil(old.device)
    }
}
