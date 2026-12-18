import XCTest
@testable import BridgeChat

/// Story #281: the pacer (one dictation event on its way to the page) and the timing behind Settings' line.
@MainActor final class DictationPacerTests: XCTestCase {
    typealias E = DictationPageEvent

    private final class Rig {
        var clock = 0.0
        var sent: [E] = []
        var dones: [@MainActor () -> Void] = []
        var timers: [(Double, @MainActor () -> Void)] = []
    }

    private func pacer(_ rig: Rig) -> DictationPacer {
        DictationPacer(now: { rig.clock }, after: { s, f in rig.timers.append((rig.clock + s, f)) }) { e, done in
            rig.sent.append(e); rig.dones.append(done)
        }
    }

    /// What the page's box ends as, applying each event as Board.purs does (only while the box is `was`).
    private func apply(_ events: [E], to draft: String) -> String {
        events.reduce(draft) { d, e in
            if let w = e.was, let t = e.text, w == d { return t }
            return d
        }
    }

    func testMergeKeepsTheChainAndTheNewestState() {
        let a = E(listening: true, was: "", text: "so")
        let b = E(listening: true, was: "so", text: "so the")
        XCTAssertEqual(DictationPacer.merge(a, b), E(listening: true, was: "", text: "so the"))
        // a state-only event never drops held words (plan review R1)
        let off = E(listening: false, refining: true)
        XCTAssertEqual(DictationPacer.merge(b, off), E(listening: false, refining: true, was: "so", text: "so the"))
        // a change from a base the waiting one does not end in: the newer one's own
        let other = E(listening: true, was: "Hi.", text: "Hi. new")
        XCTAssertEqual(DictationPacer.merge(b, other), other)
    }

    func testOneInFlightNewerOnesMergedTheBoxEndsRight() {
        let rig = Rig(), p = pacer(rig)
        var shown = ""
        let words = "so the thing I want is for words to show".split(separator: " ").map(String.init)
        for k in 1...words.count {
            let t = words.prefix(k).joined(separator: " ")
            p.send(E(listening: true, was: shown, text: t)); shown = t
        }
        XCTAssertEqual(rig.sent.count, 1, "only the first went while the page was busy")
        rig.dones.removeFirst()()
        XCTAssertEqual(rig.sent.count, 2, "the page's answer let the merged rest go, as one")
        XCTAssertEqual(apply(rig.sent, to: ""), words.joined(separator: " "))
        rig.dones.removeFirst()()
        XCTAssertNil(p.waiting)
        p.send(E(listening: false))
        XCTAssertEqual(rig.sent.count, 3, "nothing out: sent at once")
    }

    func testANeverAnsweredEventIsLetGoAfterTheGuard() {
        let rig = Rig(), p = pacer(rig)
        p.send(E(listening: true, was: "", text: "a"))
        p.send(E(listening: true, was: "a", text: "a b"))
        XCTAssertEqual(rig.sent.count, 1)
        rig.clock = DictationPacer.guardSeconds
        rig.timers.first?.1()
        XCTAssertEqual(rig.sent.count, 2, "the guard let the waiting one go")
        rig.dones.first?()   // a late answer for the first changes nothing
        XCTAssertEqual(rig.sent.count, 2)
        XCTAssertEqual(apply(rig.sent, to: ""), "a b")
    }

    func testDropWordsKeepsOnlyTheState() {
        let rig = Rig(), p = pacer(rig)
        p.send(E(listening: true, was: "", text: "a"))
        p.send(E(listening: true, was: "a", text: "a b"))
        p.dropWords()
        p.send(E(listening: false))
        rig.dones.removeFirst()()
        XCTAssertEqual(rig.sent.last, E(listening: false), "no words after a send (plan review R2)")
    }
}

final class DictationTimingTests: XCTestCase {
    func testVoiceToBoxPerUpdateAndItsParts() {
        var t = DictationTiming()
        // said by 1.0, heard at 1.4, on screen at 1.5
        t.heard(DictationHeard(at: 1.4, spokenEnd: 1.0)); t.sending(); t.shown(at: 1.5)
        // said by 1.2, heard at 1.6; a revision (no new word) at 1.8; both in the update shown at 2.0
        t.heard(DictationHeard(at: 1.6, spokenEnd: 1.2)); t.heard(DictationHeard(at: 1.8)); t.sending(); t.shown(at: 2.0)
        // a restart: the new segment's first result 0.9 s after it began, words said by 4.0 shown at 6.5 (a real pause)
        t.heard(DictationHeard(at: 6.0, spokenEnd: 4.0, restart: 0.9)); t.sending(); t.shown(at: 6.5)
        let s = t.summary(segmentEnds: 1)
        XCTAssertEqual(s.updates, 3)
        XCTAssertEqual(s.firstWords!, 0.5, accuracy: 1e-9)
        XCTAssertEqual(s.typical!, 0.8, accuracy: 1e-9)
        XCTAssertEqual(s.worst!, 2.5, accuracy: 1e-9)
        XCTAssertEqual(s.recogniser!, 2.0, accuracy: 1e-9)
        XCTAssertEqual(s.screen!, 0.5, accuracy: 1e-9)
        XCTAssertEqual(s.restart!, 0.9, accuracy: 1e-9)
        XCTAssertEqual(s.segmentEnds, 1)
        XCTAssertEqual(s.timed, 3); XCTAssertEqual(s.results, 4)
    }

    func testAMergedUpdateIsAsLateAsItsOldestWordAndALateAnswerCountsNothing() {
        var t = DictationTiming()
        t.heard(DictationHeard(at: 1.2, spokenEnd: 1.0)); t.heard(DictationHeard(at: 1.6, spokenEnd: 1.5))
        let first = t.sending()
        t.heard(DictationHeard(at: 2.2, spokenEnd: 2.0))
        let second = t.sending()
        t.shown(at: 3.0, n: first)   // the answer for the first came after the guard let the second go
        t.shown(at: 2.5, n: second)
        let s = t.summary()
        XCTAssertEqual(s.updates, 1)
        XCTAssertEqual(s.worst!, 0.5, accuracy: 1e-9)
        var u = DictationTiming()
        u.heard(DictationHeard(at: 1.2, spokenEnd: 1.0)); u.heard(DictationHeard(at: 1.6, spokenEnd: 1.5))
        u.sending(); u.shown(at: 2.0)
        XCTAssertEqual(u.summary().worst!, 1.0, accuracy: 1e-9, "timed from the oldest word in it")
        XCTAssertEqual(u.summary().screen!, 0.8, accuracy: 1e-9)
    }

    func testAShownWithNothingSentCountsNothing() {
        var t = DictationTiming()
        t.shown(at: 3)
        t.heard(DictationHeard(at: 1))   // no timestamp: screen time only
        t.sending(); t.shown(at: 1.25)
        let s = t.summary()
        XCTAssertEqual(s.updates, 0)
        XCTAssertEqual(s.screen!, 0.25, accuracy: 1e-9)
        XCTAssertNil(DictationTiming.line(s), "no timed words: no line")
    }

    func testSettingsLineKeptAndWorded() throws {
        let d = try XCTUnwrap(UserDefaults(suiteName: "timing-\(UUID().uuidString)"))
        XCTAssertNil(DictationTiming.line(d), "no line before a dictation")
        var s = DictationTiming.Summary()
        s.updates = 4; s.firstWords = 0.62; s.typical = 0.31; s.worst = 1.44; s.recogniser = 1.2; s.screen = 0.08
        DictationTiming.keep(s, d)
        XCTAssertEqual(DictationTiming.line(d),
                       "Last dictation: your first words were on screen 0.6 s after you said them; then words took 0.3 s to appear, 1.4 s at the slowest (speech recognition up to 1.2 s, the app up to 0.1 s).")
        var none = DictationTiming.Summary(); none.updates = 0
        DictationTiming.keep(none, d)
        XCTAssertNotNil(DictationTiming.line(d), "an untimed dictation leaves the last line as it was")
    }
}
