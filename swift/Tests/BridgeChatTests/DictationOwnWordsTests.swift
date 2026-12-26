import XCTest
@testable import BridgeChat
@testable import BridgeChatDictation

/// To-dos #3328, #3330: the person's own words come from their Mac, reach every engine and the clean-up, and no word already on the
/// screen is taken out of the middle again.
final class DictationOwnWordsTests: XCTestCase {
    private final class Words: ChatTransport, @unchecked Sendable {
        var status = 200, body = "", paths: [String] = [], down = false
        func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            paths.append((req.httpMethod ?? "") + " " + (req.url?.path ?? ""))
            if down { throw URLError(.cannotConnectToHost) }
            let b = body
            return (status, AsyncThrowingStream { c in c.yield(b); c.finish() })
        }
    }
    private func fresh() -> UserDefaults {
        let name = "own-words-\(UUID().uuidString)", d = UserDefaults(suiteName: name)!
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }
    private let own = DictationOwnWords(words: ["Acme Notes", "gadget"], said: [.init(word: "Acme Notes", sounds: ["{", "k", "m", "i"])],
                                        fixUps: [.init(heard: "ack me notes", meant: "Acme Notes")])

    func testTheMacsListIsFetchedAndKeptForWhenTheMacIsAway() async {
        let d = fresh(), t = Words()
        t.body = #"{"own":true,"words":["Acme Notes","gadget"],"said":[{"word":"Acme Notes","sounds":["{","k","m","i"]}],"fixUps":[{"heard":"ack me notes","meant":"Acme Notes"}]}"#
        let r = await DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:1")!, sessionKey: "s"), transport: t) }, defaults: d, onMac: false)
        var changed = await r.learnWords()
        XCTAssertTrue(changed)
        XCTAssertEqual(t.paths, ["GET /v1/transcribe/words"])
        XCTAssertEqual(DictationOwnWords.kept(d), own)
        changed = await r.learnWords()
        XCTAssertFalse(changed, "the same list: no model is made again")
        t.down = true
        _ = await r.learnWords()
        t.down = false; t.status = 404; t.body = "{}"   // an older bridge
        _ = await r.learnWords()
        t.status = 200; t.body = #"{"own":false,"words":[],"said":[],"fixUps":[]}"#   // a Mac without the file
        _ = await r.learnWords()
        XCTAssertEqual(DictationOwnWords.kept(d), own, "kept")
        t.body = #"{"own":true,"words":[],"said":[],"fixUps":[]}"#
        changed = await r.learnWords()
        XCTAssertTrue(changed)
        XCTAssertEqual(DictationOwnWords.kept(d), DictationOwnWords(), "an emptied file empties it")
    }

    func testTheyComeFirstEverywhereAndNoneIsFine() {
        let d = fresh()
        XCTAssertEqual(DictationWords.list(host: ["Host"], defaults: d).first, "Host")
        XCTAssertEqual(DictationText.fixUp("open ack me notes", defaults: d), "open ack me notes")
        own.keep(d)
        XCTAssertEqual(Array(DictationWords.list(host: ["Host", "GADGET"], defaults: d).prefix(3)), ["Acme Notes", "gadget", "Host"])
        XCTAssertEqual(DictationText.fixUp("open Ack me notes and the jet hub", defaults: d), "open Acme Notes and the GitHub")
        XCTAssertEqual(DictationModelWords.phrases(host: ["Host"], defaults: d).prefix(3).map(\.text), ["Acme Notes", "gadget", "Host"])
        XCTAssertEqual(own.pronunciations, [DictationPronunciation("Acme Notes", ["{", "k", "m", "i"])])
        DictationOwnWords(words: (0..<300).map { "w\($0)" }).keep(d)
        XCTAssertEqual(DictationOwnWords.kept(d).words.count, DictationOwnWords.cap, "never a long hint list (#1875)")
        XCTAssertEqual(DictationWords.list(host: ["Host"], defaults: d)[DictationOwnWords.cap], "Host", "the app's own still fit")
    }

    // MARK: nothing said is taken away

    func testANameTheEngineTakesBackStays() {
        let names = ["Acme Notes", "gadget"]
        func keep(_ was: String, _ next: String) -> String { DictationText.keepingMiddle(of: was, in: next, names: names) }
        XCTAssertEqual(keep("When I say Acme Notes sometimes", "When I say sometimes it"), "When I say Acme Notes sometimes it")
        XCTAssertEqual(keep("removes the word acme notes and", "removes the word notes and then"), "removes the word acme notes and then", "half a name")
        XCTAssertEqual(keep("ask the gadget to", "ask the to clean"), "ask the gadget to clean")
        XCTAssertEqual(keep("Put it here. Never there, please go", "Put it here. please go on"), "Put it here. Never there, please go on", "two words or more, whoever's they are")
        XCTAssertEqual(keep("all of Acme Notes was gone and Acme Notes came back", "all of was gone and came back"), "all of Acme Notes was gone and Acme Notes came back")
        // what the engine corrects stays corrected
        XCTAssertEqual(keep("send the the board now", "send the board now"), "send the board now", "one common word")
        XCTAssertEqual(keep("fix the board the board today please", "fix the board today please"), "fix the board today please", "said twice")
        XCTAssertEqual(keep("we have um uh a gadget here", "we have a gadget here"), "we have a gadget here")
        XCTAssertEqual(keep("open act me notes for me", "open Acme Notes for me"), "open Acme Notes for me", "changed, not left out")
        XCTAssertEqual(keep("the washer is on now", "the gadget is on now"), "the gadget is on now")
        XCTAssertEqual(keep("Acme Notes Acme Notes is on", "Acme Notes is on"), "Acme Notes is on")
        XCTAssertEqual(DictationText.keepingMiddle(of: "ask the gadget to", in: "ask the to clean"), "ask the to clean", "one word that is nobody's name")
        XCTAssertEqual(keep("", "one two"), "one two"); XCTAssertEqual(keep("one two three", ""), "")
    }

    func testTheLiveTextHoldsThem() {
        var t = DictationLiveText(names: ["Acme Notes"])
        _ = t.take("when I say Acme Notes", final: false, start: 0, end: 2)
        _ = t.take("when I say Acme Notes sometimes", final: false, start: 0, end: 3)
        XCTAssertEqual(t.take("when I say sometimes it", final: false, start: 0, end: 4), "when I say Acme Notes sometimes it")
        XCTAssertEqual(t.take("When I say sometimes it goes.", final: true, start: 0, end: 5), "When I say Acme Notes sometimes it goes.")
        // an empty guess in between does not wipe the screen
        _ = t.take("Never", final: false, start: 6, end: 7)
        XCTAssertEqual(t.take("", final: false, start: 6, end: 7), "When I say Acme Notes sometimes it goes. Never")
    }

    /// The engine settles about every 30 seconds and starts the next stretch with the full stop: "the view . . In fact".
    func testAFullStopGoesToTheWordBeforeIt() {
        var t = DictationLiveText()
        _ = t.take("I like the view", final: true, start: 0, end: 30)
        XCTAssertEqual(t.take(". In fact", final: false, start: 30, end: 31), "I like the view. In fact")
        XCTAssertEqual(t.take(". In fact.", final: true, start: 30, end: 31), "I like the view. In fact.")
        XCTAssertEqual(t.take(". Yes", final: true, start: 31, end: 32), "I like the view. In fact. Yes", "never two")
        XCTAssertEqual(DictationLiveText.join("it costs", ".5 more"), "it costs .5 more")
        XCTAssertEqual(DictationLiveText.join("done", "."), "done.")
    }

    func testTheMacsPassKeepsWhatTheDeviceHeard() {
        let d = fresh(); own.keep(d)
        XCTAssertEqual(DictationText.fromMac("Please open and look at it.", heard: "please open Acme Notes and look at it now", defaults: d),
                       "Please open Acme Notes and look at it now")
        XCTAssertEqual(DictationText.fromMac("Please open ack me notes.", heard: "please open act notes", defaults: d), "Please open Acme Notes.")
    }
}
