import XCTest
@testable import BridgeChat

/// Story #281: the live engine's choice and its text.
final class DictationLiveTests: XCTestCase {

    func testTheLiveEngineIsUsedWhenTheSystemHasItAndItsModel() {
        XCTAssertEqual(DictationEngine.pick(liveAvailable: true, modelInstalled: true, setting: nil), .live)
        XCTAssertEqual(DictationEngine.pick(liveAvailable: true, modelInstalled: false, setting: nil), .recognizer, "model still downloading")
        XCTAssertEqual(DictationEngine.pick(liveAvailable: false, modelInstalled: false, setting: nil), .recognizer, "an older iOS")
        XCTAssertEqual(DictationEngine.pick(liveAvailable: true, modelInstalled: true, setting: "recognizer"), .recognizer, "the A/B switch")
        XCTAssertEqual(DictationEngine.pick(liveAvailable: true, modelInstalled: true, setting: "anything"), .live)
    }

    /// The words being said show at once (volatile), are replaced by their next version, and stay once final; a pause
    /// (a final result, then new words) never takes the earlier words off the screen.
    func testVolatileWordsShowAtOnceAndFinalOnesStayAcrossAPause() {
        var t = DictationLiveText()
        XCTAssertEqual(t.take("When I", final: false), "When I")
        XCTAssertEqual(t.take("When I stop for", final: false), "When I stop for")
        XCTAssertEqual(t.take("When I stop for a moment,", final: true), "When I stop for a moment,")
        XCTAssertEqual(t.volatile, "")
        XCTAssertEqual(t.take("the words", final: false), "When I stop for a moment, the words")
        XCTAssertEqual(t.take("the words I said", final: false), "When I stop for a moment, the words I said")
        XCTAssertEqual(t.take("the words I said stay.", final: true), "When I stop for a moment, the words I said stay.")
        XCTAssertEqual(t.take(" ", final: false), "When I stop for a moment, the words I said stay.", "an empty volatile result adds nothing")
    }

    func testEveryResultChangesTheTextSoNoUpdateWaitsForAFinal() {
        var t = DictationLiveText()
        var shown: [String] = []
        for w in ["I", "I think", "I think the", "I think the box"] { shown.append(t.take(w, final: false)) }
        XCTAssertEqual(shown, ["I", "I think", "I think the", "I think the box"], "one update per result, none held back")
    }
}
