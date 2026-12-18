import XCTest
@testable import BridgeChat

/// The typing dots (#1439): only after his own message once the AI has seen it (blue ticks, #1501), gone when a reply lands, never older than an hour.
final class TypingTests: XCTestCase {
    func testShowsOnlyAfterHisMessageTheAIHas() {
        let now = Date()
        XCTAssertFalse(TypingRule.shows(after: nil, now: now))
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .user, text: "hi", at: now, tick: .sent), now: now), "one tick: the bridge has it, the AI does not yet")
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .user, text: "hi", at: now), now: now))
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .user, text: "hi", at: now, tick: .delivered), now: now), "two grey ticks: not seen yet (#1501)")
        XCTAssertTrue(TypingRule.shows(after: ChatMessage(role: .user, text: "hi", at: now, tick: .read), now: now))
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .note, text: "done", at: now, from: "terminal"), now: now), "a reply ends it")
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .user, text: "hi", at: now.addingTimeInterval(-3700), tick: .read), now: now))
    }

    /// #1830: `--react n ❤️` answers his row with a tapback and no note, so "a reply ends it" never fired and the dots
    /// stayed for the full hour. The AI's reaction on his last message is its answer.
    func testTheAIsReactionEndsTheDots() {
        let now = Date()
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .user, text: "hi", at: now, tick: .read, reaction: Reaction.heart), now: now))
    }

    /// #1554: `--read n --no-reply` reads his message and sends no words: the dots end at once, not after the hour.
    func testReadWithNoReplyEndsTheDots() {
        let now = Date()
        XCTAssertFalse(TypingRule.shows(after: ChatMessage(role: .user, text: "thanks", at: now, tick: .read, noReply: true), now: now))
    }
}
