import XCTest
@testable import BridgeChat

final class DictationTests: XCTestCase {
    func testMerge() {
        XCTAssertEqual(DictationText.merge(base: "hi ", partial: "play C"), "hi play C")
        XCTAssertEqual(DictationText.merge(base: "", partial: "hello"), "hello")
        XCTAssertEqual(DictationText.merge(base: "hi", partial: ""), "hi")
        XCTAssertEqual(DictationText.merge(base: "a\n", partial: "b"), "a b")
    }
    func testTimeout() {
        XCTAssertFalse(DictationTimeout.shouldStop(now: 29, started: 0, lastPartial: nil))
        XCTAssertTrue(DictationTimeout.shouldStop(now: 30, started: 0, lastPartial: nil))
        XCTAssertFalse(DictationTimeout.shouldStop(now: 40, started: 0, lastPartial: 15))     // a 25 s pause keeps listening
        XCTAssertTrue(DictationTimeout.shouldStop(now: 45.5, started: 0, lastPartial: 15))
        XCTAssertFalse(DictationTimeout.shouldStop(now: 300, started: 0, lastPartial: 299))   // five minutes of talk
        XCTAssertTrue(DictationTimeout.shouldStop(now: 600, started: 0, lastPartial: 599.9))
    }

    func testRestartAfterPause() {
        // the recognizer forgot the first sentence and reports only the new words
        XCTAssertTrue(DictationText.isRestart(previous: "Tune the low string down to D.", next: "Then the high"))
        // ordinary growth and revisions of one utterance are not restarts
        XCTAssertFalse(DictationText.isRestart(previous: "Tune the", next: "Tune the low string"))
        XCTAssertFalse(DictationText.isRestart(previous: "tune the low string to", next: "Tune the low string, two"))
        XCTAssertFalse(DictationText.isRestart(previous: "", next: "Hello"))
        XCTAssertFalse(DictationText.isRestart(previous: "Hello there", next: ""))
    }

    func testJoinSegments() {
        XCTAssertEqual(DictationText.join(["Play the G string.", "", "Then tune it down "]), "Play the G string. Then tune it down")
        XCTAssertEqual(DictationText.join([]), "")
    }

    /// What `Dictation` does with each result of one recognition task: revise the current slot, or open a new one.
    private func feed(_ results: [String]) -> String {
        var segments = [""]
        for r in results {
            if DictationText.isRestart(previous: segments[segments.count - 1], next: r) { segments.append(r) }
            else { segments[segments.count - 1] = r }
        }
        return DictationText.join(segments)
    }

    func testPauseNeverLosesWords() {
        // shorter, different first word
        XCTAssertEqual(feed(["I want to", "I want to fix the", "board"]), "I want to fix the board")
        // the new utterance begins with a word the earlier one also had (#398)
        XCTAssertEqual(feed(["I want to", "I want to fix the board.", "The", "the board is", "The board is loose."]),
                       "I want to fix the board. The board is loose.")
        XCTAssertEqual(feed(["I want to fix the board.", "I", "I think it's the", "I think it's the nut."]),
                       "I want to fix the board. I think it's the nut.")
        // longer than what came before, and unrelated
        XCTAssertEqual(feed(["Tune it down.", "Then play the G string again slowly"]),
                       "Tune it down. Then play the G string again slowly")
        // ordinary growth and revisions still replace
        XCTAssertEqual(feed(["Tune", "Tune the", "June the low", "Tune the low string to", "Tune the low string, two."]),
                       "Tune the low string, two.")
        XCTAssertEqual(feed(["Play", "Played the", "Played the G string"]), "Played the G string")
    }

    /// Two recognition segments (the 50 s roll-over): the old one's late final result is a restart, and the words still being spoken
    /// in the new one must stay at the END of the text (Blue Moon #1315: "it starts typing in the middle of my sentence").
    func testLateResultOfAnOlderSegmentStaysInSpokenOrder() {
        var segments = [""], slots = [0: 0]
        DictationText.place("I want to fix the board.", segment: 0, segments: &segments, slots: &slots)
        segments.append(""); slots[1] = 1   // segment 1 starts
        DictationText.place("Then", segment: 1, segments: &segments, slots: &slots)
        DictationText.place("It is loose.", segment: 0, segments: &segments, slots: &slots)   // segment 0's final: only its last utterance
        DictationText.place("Then tune the low string", segment: 1, segments: &segments, slots: &slots)
        XCTAssertEqual(DictationText.join(segments), "I want to fix the board. It is loose. Then tune the low string")
        XCTAssertEqual(slots, [0: 1, 1: 2])
        // the current segment's own restart still lands at the end
        DictationText.place("Down to D.", segment: 1, segments: &segments, slots: &slots)
        XCTAssertEqual(DictationText.join(segments), "I want to fix the board. It is loose. Then tune the low string Down to D.")
        // a result for a segment with no slot changes nothing
        DictationText.place("stray", segment: 7, segments: &segments, slots: &slots)
        XCTAssertEqual(segments.count, 4)
    }

    // MARK: repeats, fix-ups, word list (#1320 plan, phase 1)

    /// His four messages where a recognizer block came back word for word: the later copy goes, nothing else changes.
    func testRepeatRemovalOnHisMessages() {
        let F = DictationFixtures.self
        XCTAssertEqual(DictationText.removeRepeats(F.m1257), F.m1257Cleaned)
        XCTAssertEqual(DictationText.removeRepeats(F.m1311), F.m1311Cleaned)
        XCTAssertEqual(DictationText.removeRepeats(F.m1315), F.m1315Cleaned)
        XCTAssertEqual(DictationText.removeRepeats(F.m1320), F.m1320Cleaned)
        // #1311's own repeat runs on mid-sentence ("anyway, we don't have to ship immediately. We don't have"): it stays
        XCTAssertTrue(F.m1311Cleaned.contains("black anyway, we don't have to ship immediately. We don't have a game breaking bug after all"))
    }

    func testRepeatRemovalKeepsHisOwnSpeech() {
        let F = DictationFixtures.self
        XCTAssertEqual(DictationText.removeRepeats(F.m1190), F.m1190)
        XCTAssertEqual(DictationText.removeRepeats(F.m1204), F.m1204)
        // seven words twice is speech; eight is a repeat
        XCTAssertEqual(DictationText.removeRepeats("Play the G string down to D. Then Play the G string down to D now"),
                       "Play the G string down to D. Then Play the G string down to D now")
        XCTAssertEqual(DictationText.removeRepeats("Play the low G string down to D. Then Play the low G string down to D. Done"),
                       "Play the low G string down to D. Then Done")
        XCTAssertEqual(DictationText.removeRepeats(""), "")
        XCTAssertEqual(DictationText.clean(F.m1257), DictationText.fixUp(F.m1257Cleaned))
    }

    /// #1320's shape through `place`: segment 0's late final holds only its last stretch, already shown; it must not come back.
    func testLateFinalAlreadyShownIsDropped() {
        var segments = [""], slots = [0: 0]
        let first = "Is there anything we can do about this speech to text? I don't know. I just wasn't working very good either on my iPad."
        DictationText.place(first, segment: 0, segments: &segments, slots: &slots)
        segments.append(""); slots[1] = 1
        DictationText.place("It's just got tons of problems", segment: 1, segments: &segments, slots: &slots)
        DictationText.place("I don't know. I just wasn't working very good either on my iPad.", segment: 0, segments: &segments, slots: &slots)
        DictationText.place("It's just got tons of problems. See, there it goes again", segment: 1, segments: &segments, slots: &slots)
        XCTAssertEqual(DictationText.join(segments), first + " It's just got tons of problems. See, there it goes again")
        XCTAssertEqual(slots, [0: 0, 1: 1])
        // the same, when the re-sent stretch is under half of the segment (a "restart" by word count): still not added again
        var s2 = [""], sl2 = [0: 0]
        let long = first + " But can we like have an advisor or something to look into this"
        DictationText.place(long, segment: 0, segments: &s2, slots: &sl2)
        s2.append(""); sl2[1] = 1
        DictationText.place("It's just got tons of problems", segment: 1, segments: &s2, slots: &sl2)
        DictationText.place("I don't know. I just wasn't working very good either on my iPad.", segment: 0, segments: &s2, slots: &sl2)
        XCTAssertEqual(DictationText.join(s2), long + " It's just got tons of problems")
        // a short late final ("Yes.") is never treated as a repeat
        DictationText.place("Yes.", segment: 1, segments: &segments, slots: &slots)
        DictationText.place("Yes.", segment: 1, segments: &segments, slots: &slots)
        XCTAssertEqual(segments.last, "Yes.")
    }

    /// After a restart the full text can come back as the next result: the earlier entry folds into it, never twice.
    func testFullTextAfterARestartFolds() {
        var segments = [""], slots = [0: 0]
        DictationText.place("I want to fix the board.", segment: 0, segments: &segments, slots: &slots)
        DictationText.place("It is loose", segment: 0, segments: &segments, slots: &slots)          // restart: a new entry
        DictationText.place("I want to fix the board. It is loose now.", segment: 0, segments: &segments, slots: &slots)
        XCTAssertEqual(segments, ["I want to fix the board. It is loose now."])
        XCTAssertEqual(slots, [0: 0])
        // an earlier SEGMENT's entry is never folded away by a later segment
        segments.append(""); slots[1] = 1
        DictationText.place("Then tune it", segment: 1, segments: &segments, slots: &slots)
        DictationText.place("I want to fix the board. It is loose now. Then tune it", segment: 1, segments: &segments, slots: &slots)
        XCTAssertEqual(segments.count, 2)
    }

    func testFixUps() {
        let app: [DictationText.FixUp] = [("nitro", "Blue Moon"), ("night wall", "Blue Moon"), ("blue moan", "Blue Moon"), ("cooper netties", "Kubernetes")]
        XCTAssertEqual(DictationText.fixUp("push it to get hub and blue moan", extra: app), "push it to GitHub and Blue Moon")
        XCTAssertEqual(DictationText.fixUp("Nitro is open. NIGHT WALL too, blue moan's piano", extra: app), "Blue Moon is open. Blue Moon too, Blue Moon's piano")
        XCTAssertEqual(DictationText.fixUp("open cooper netties, then test flight, then cloud code", extra: app), "open Kubernetes, then TestFlight, then Claude Code")
        XCTAssertEqual(DictationText.fixUp("blue moan and git hub"), "blue moan and GitHub", "an app's own names only through its host")
        // whole words only
        XCTAssertEqual(DictationText.fixUp("nitrous nightroles forget hubs", extra: app), "nitrous nightroles forget hubs")
        XCTAssertEqual(DictationText.fixUp("", extra: app), "")
        XCTAssertEqual(DictationText.clean("get hub", extra: [("", "x")]), "GitHub", "a blank entry is skipped")
    }

    func testWordList() {
        let l = DictationWords.list(host: ["The Dreadful Fight", "Final Fantasy IV", " ", "github", "The Dreadful Fight"])
        XCTAssertEqual(Array(l.prefix(3)), ["The Dreadful Fight", "Final Fantasy IV", "github"])
        XCTAssertFalse(l.contains("GitHub"), "one spelling per phrase")
        XCTAssertTrue(l.contains("Xcode"))
        XCTAssertEqual(l.count, Set(l.map { $0.lowercased() }).count)
        XCTAssertEqual(DictationWords.list(host: (0..<300).map { "song \($0)" }).count, DictationWords.cap)
    }

    func testStoredExtrasAndOpus() {
        let d = UserDefaults(suiteName: "dict-test-\(UUID().uuidString)")!
        d.set(["Fred works => Kubernetes", "bad line", "=> x"], forKey: DictationText.userFixUpsKey)
        d.set(["Kubernetes"], forKey: DictationWords.userWordsKey)
        XCTAssertEqual(DictationText.fixUp("open Fred works and opus five", defaults: d), "open Kubernetes and Opus 5")
        XCTAssertEqual(DictationText.fixUp("Fred works", defaults: UserDefaults(suiteName: "dict-empty-\(UUID().uuidString)")!), "Fred works")
        let l = DictationWords.list(host: [], defaults: d)
        XCTAssertEqual(l.first, "Kubernetes")
        let many = UserDefaults(suiteName: "dict-many-\(UUID().uuidString)")!
        many.set((0..<300).map { "w\($0)" }, forKey: DictationWords.userWordsKey)
        XCTAssertEqual(DictationWords.list(host: ["Blue Moon"], defaults: many).count, DictationWords.cap)
        XCTAssertEqual(DictationWords.list(host: ["Blue Moon"], defaults: many).first, "Blue Moon")
    }
}
