import XCTest
@testable import BridgeChat

/// Tapbacks (#1814/#1817): his on a note goes to POST /v1/inbox/react, toggles, survives a reload and goes back on failure;
/// the AI's on his message arrives with the ticks.
@MainActor
final class ReactionTests: XCTestCase {
    private func chat(_ t: FakeTransport, dir: URL) -> TerminalChat {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k")
        return TerminalChat(host: FakeHost(), sessionKey: "k", store: ChatStore(directory: dir, sessionKey: "k-terminal")) { BridgeClient(config: c, transport: t) }
    }

    func testReactTogglesPostsAndSurvivesReload() async throws {
        let dir = tmpDir(), t = FakeTransport { _, _ in (200, ["{\"ok\":true}"]) }
        let tc = chat(t, dir: dir)
        tc.addNotes([InboxNote(id: 41, text: "Shall I widen it?", from: "terminal")])
        let id = try XCTUnwrap(tc.messages.first?.id)
        let fail = await tc.react(id, emoji: Reaction.heart)
        XCTAssertNil(fail)
        XCTAssertEqual(tc.messages.first?.reaction, Reaction.heart)
        let req = try XCTUnwrap(t.requests.last)
        XCTAssertEqual(req.url?.path, "/claude/v1/inbox/react")
        XCTAssertEqual(t.bodies().last?["emoji"]?.string, Reaction.heart)
        XCTAssertEqual(t.bodies().last?["note"]?.string, "41")
        XCTAssertEqual(chat(t, dir: dir).messages.first?.reaction, Reaction.heart, "saved: a relaunch keeps the badge")
        _ = await tc.react(id, emoji: Reaction.heart)
        XCTAssertNil(tc.messages.first?.reaction, "the same one again takes it off")
        XCTAssertEqual(t.bodies().last?["emoji"]?.string, "")
    }

    func testFailedReactGoesBackAndPlainNotesCannotReact() async throws {
        let tc = chat(FakeTransport { _, _ in (500, ["{\"error\":{\"message\":\"no\"}}"]) }, dir: tmpDir())
        tc.addNotes([InboxNote(id: 5, text: "x", from: "terminal")])
        let id = try XCTUnwrap(tc.messages.first?.id)
        let fail = await tc.react(id, emoji: "\u{1F44D}")
        XCTAssertNotNil(fail)
        XCTAssertNil(tc.messages.first?.reaction)
        let none = await tc.react("nope", emoji: Reaction.heart)
        XCTAssertNotNil(none)
    }

    /// The Mac's long-press menu (#2004) lists each tapback as a row with its word, in the bar's order.
    func testMacMenuTitles() {
        XCTAssertEqual(Reaction.all.map(Reaction.menuTitle),
                       ["\u{2764}\u{FE0F} Love", "\u{1F44D} Like", "\u{1F44E} Dislike", "\u{203C}\u{FE0F} Important", "\u{2753} Question"])
        #if os(macOS)
        XCTAssertTrue(Reaction.listsInMenu)
        #endif
    }

    func testTheAIsReactionRidesTheTicks() async throws {
        let tc = chat(FakeTransport { _, _ in (200, ["{\"id\":7}"]) }, dir: tmpDir())
        _ = await tc.send("make it blue")
        tc.applyTicks([RowTick(id: 7, receivedAt: 1, readAt: 2, reaction: "\u{1F44D}")])
        XCTAssertEqual(tc.messages.first?.reaction, "\u{1F44D}")
        tc.applyTicks([RowTick(id: 7, receivedAt: 1, readAt: 2)])
        XCTAssertNil(tc.messages.first?.reaction, "taken off on the Mac")
        let inbox = try JSONDecoder().decode(Inbox.self, from: Data(#"{"last":1,"notes":[],"ticks":[{"id":7,"receivedAt":1,"reaction":"❤️"}]}"#.utf8))
        XCTAssertEqual(inbox.ticks.first?.reaction, Reaction.heart)
        let old = try JSONDecoder().decode(ChatMessage.self, from: Data(#"{"id":"a","role":"note","text":"hi","at":0}"#.utf8))
        XCTAssertNil(old.reaction)
    }
}
